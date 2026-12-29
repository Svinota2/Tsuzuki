// ============================================================
//  Точка входа интерфейса и «маршрутизатор».
//  Адрес вида #/anime/52991 → вызывается нужный раздел из views/.
//  Чтобы добавить раздел: создай views/мой-раздел.js с функцией
//  render(root, params) и допиши его в ROUTES.
// ============================================================

// ------------------------------------------------------------
//  ИЗМЕНЕНО В 1.1 (02.11.2026):
//  - applyCustom() при запуске
//  - backfillMeta — дозаполняет франшизу и оценку Shikimori у старых записей
// ------------------------------------------------------------

import { isConnectionReset } from './api/catalog-recovery.js';
import { initStore, onChange, countByStatus, listEntries, getPrefs, getState, setAchievements, entriesMissingMeta, applyMeta, markMetaAttempted } from './store.js';
import { checkAchievements } from './achievements.js';
import { applyCustom } from './custom.js';
import { getAnimesByIds } from './api/shikimori.js';
import { installStudio } from './atelier.js';
import { setPref as savePreference } from './store.js';
import { applyAccent } from './theme.js';
import { esc, toast } from './utils.js';
import { installCardMenu } from './components/card-menu.js';
import { isBlocked, refreshBlocklist } from './api/blocklist.js';
import { checkNewEpisodes } from './api/notifications.js';
import { startAutoSync } from './api/shikimori-sync.js';
import { startCloudSync } from './api/cloud-sync.js'; // ИЗМЕНЕНО В 1.9.5: общая библиотека ПК/ТВ/телефон
import { initUpdater } from './api/updater.js';
import { onRoute as presenceOnRoute } from './api/presence.js'; // ДОБАВЛЕНО В 1.6.2: статус в Discord во всём приложении
import { startTelemetry, showConsent, needsConsent } from './api/telemetry.js';


// 2.1.0: экраны загружаются лениво. При старте парсится только текущий раздел,
// а не все 20+ модулей сразу — это заметно ускоряет холодный запуск на телефоне.
const DEVICE = window.__deviceType === 'phone' ? 'phone' : window.__deviceType === 'tv' ? 'tv' : 'desktop';
const PHONE = DEVICE === 'phone';
const COMPACT_NAV = DEVICE !== 'desktop';
const ROUTES = {
  home: () => import('./views/phone-home.js'),
  profile: () => import('./views/phone-home.js').then((view) => ({ render: view.renderProfile })),
  account: () => import('./views/account.js'),
  'watch-party': () => import('./views/watch-party.js'),
  manga: () => import('./views/manga.js'),
  streams: () => import('./views/streams.js'),
  terms: () => import('./views/terms.js'),
  rights: () => import('./views/rights.js'),
  reader: () => import('./views/reader.js'),
  catalog: () => import('./views/catalog.js'),
  anime: () => import('./views/anime.js'),
  library: () => import('./views/library.js'),
  history: () => import('./views/history.js'),
  calendar: () => import('./views/calendar.js'),
  stats: () => import('./views/stats.js'),
  add: () => import('./views/add.js'),
  player: () => import('./views/player.js'),
  watch: () => import('./views/watch.js'),
  services: () => import('./views/services.js'),
  settings: () => import('./views/settings.js'),
  privacy: () => import('./views/privacy.js'),
  discover: () => import('./views/discover.js'),
  people: () => import('./views/people.js'),
  recap: () => import('./views/recap.js'),
  autoscan: () => import('./views/autoscan.js'),
};
const DEFAULT_LOADER = ROUTES.home;
let root = document.getElementById('view');
let cleanup = null; // функция, которую текущий раздел просит вызвать при уходе
let navToken = 0;
let previousRoute = null;

// Android: suppress only unintended text-entry autofocus on a newly mounted route.
// A real action on that route hands focus control back to the user immediately.
let mobileInteraction = 0;
if (window.__deviceType === 'phone') {
  const rememberInteraction = event => {
    if (event.isTrusted) mobileInteraction++;
  };
  for (const type of ['pointerdown', 'touchstart', 'keydown', 'click', 'beforeinput']) {
    window.addEventListener(type, rememberInteraction, { capture: true, passive: true });
  }
}
function suppressTransientKeyboard(token, interactionAtStart) {
  if (window.__deviceType !== 'phone') return;
  const hide = () => {
    if (token !== navToken || mobileInteraction !== interactionAtStart) return;
    const active = document.activeElement;
    // Selects and modal controls never need the text keyboard suppressed. In
    // particular, closing a themed choice sheet must leave focus on its opener.
    if (active?.closest('select, dialog[open], [role="dialog"][aria-modal="true"]')) return;
    const textEntry = active?.isContentEditable || active?.matches('textarea, input:not([type]), input:is([type="text"], [type="search"], [type="email"], [type="password"], [type="tel"], [type="url"], [type="number"])');
    if (textEntry) {
      try { active.blur(); } catch { /* ignore */ }
    }
    try { window.api && window.api.hideKeyboard && window.api.hideKeyboard(); } catch { /* ignore */ }
  };
  for (const delay of [0, 120, 420, 1000]) setTimeout(hide, delay);
}   // защита от гонки: медленный раздел не должен рисоваться поверх нового

async function navigate() {
  const token = ++navToken;
  const interactionAtStart = mobileInteraction;
  const [requestedName, ...params] = location.hash.replace(/^#\/?/, '').split('/');
  const name = requestedName || 'home';
  const loadView = ROUTES[name] || DEFAULT_LOADER;

  // Игрок открывается из карточки тайтла одной записью истории: переключение
  // серий и озвучек использует replaceState, поэтому «К тайтлу» должен
  // возвращать именно на тайтл, а не создавать петлю «тайтл → плеер → назад».
  const routeId = String(params[0] || '');
  const playerRoutes = ['watch', 'player', 'streams'];
  try {
    if (previousRoute?.name === 'anime' && playerRoutes.includes(name) && previousRoute.id === routeId) {
      sessionStorage.setItem('tsuzuki.titleReturn', JSON.stringify({ id: routeId }));
    } else if (previousRoute && !playerRoutes.includes(previousRoute.name)) {
      sessionStorage.removeItem('tsuzuki.titleReturn');
    }
  } catch { /* private mode */ }
  previousRoute = { name, id: routeId };

  // ДОБАВЛЕНО В 1.8.4: при переходе убираем фокус с поля — иначе на телефоне
  // остаётся открытая клавиатура поверх раздела.
  try { document.activeElement && document.activeElement.blur && document.activeElement.blur(); } catch (e) { /* ignore */ }
  // ИЗМЕНЕНО В 1.9.12: на Android WebView одного blur мало — прячем системную клавиатуру.
  try { window.api && window.api.hideKeyboard && window.api.hideKeyboard(); } catch (e) { /* ignore */ }
  if (typeof cleanup === 'function') cleanup();
  cleanup = null;
  const nextRoot = root.cloneNode(false);
  root.replaceWith(nextRoot);
  root = nextRoot;

  document.querySelectorAll('.nav a').forEach((a) => {
    // ИЗМЕНЕНО В 1.5: подразделы подсвечивают «родителя» в меню
    const parent = (COMPACT_NAV ? {
      anime: 'catalog', watch: 'catalog', streams: 'catalog', manga: 'catalog', discover: 'catalog', reader: 'catalog',
      ...(PHONE ? { calendar: 'home' } : {}), 'watch-party': 'home', add: 'library', account: 'profile', history: 'profile',
      settings: 'profile', stats: 'profile', people: 'profile', recap: 'profile', autoscan: 'profile', privacy: 'profile',
    } : { anime: 'catalog', watch: 'catalog', player: 'catalog', streams: 'catalog', reader: 'manga', recap: 'stats', autoscan: 'settings', privacy: 'settings', 'watch-party': 'home' })[name];
    const active = a.dataset.route === name || a.dataset.route === parent;
    a.classList.toggle('active', active);
    if (active) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });

  try {
    if (['anime', 'watch', 'player', 'streams'].includes(name) && isBlocked(params[0])) { root.innerHTML = '<div class="empty">Доступ к тайтлу ограничен. <a href="#/rights">Подробнее</a></div>'; return; }
    root.innerHTML = '<div class="spinner"></div>';
    const view = await loadView();
    // A cached restriction refresh can trigger navigation during the first import.
    // Never mount an obsolete view into the newer route and then dispose its UI.
    if (token !== navToken) return;
    const result = await view.render(nextRoot, params.map(decodeURIComponent));
    if (token !== navToken) {
      // Пока грузился этот раздел, пользователь ушёл в другой — убираем за собой
      if (typeof result === 'function') result();
      return;
    }
    cleanup = result;
    // ДОБАВЛЕНО В 1.6.2: статус в Discord — что сейчас открыто (см. api/presence.js)
    presenceOnRoute(name, params.map(decodeURIComponent), root);
    // ДОБАВЛЕНО В 1.4: плавное появление раздела и карточек
    if (PHONE && name === 'catalog' && params[0] === 'search') {
      root.querySelector('#q')?.focus();
      history.replaceState(history.state,'','#/catalog');
    } else suppressTransientKeyboard(token, interactionAtStart);
    animateEnter();
  } catch (err) {
    if (token !== navToken) return;
    console.error(err);
    if (isConnectionReset(err)) {
      const shownHash = location.hash;
      const message = err.code === 'SHIKI_CONNECTION_RESET'
        ? 'Не удалось получить данные тайтлов от Shikimori.'
        : 'Соединение прервалось, пока открывалась страница.';
      root.innerHTML = `<div class="empty" role="alert"><div class="empty-big">⚠</div>${message}<br><span class="faint">Можно повторить запрос или открыть свою библиотеку.</span>
        <div class="row" style="justify-content:center;margin-top:12px"><button type="button" class="btn btn-accent" id="retry-route">Повторить</button><a class="btn" href="#/library">Библиотека</a></div></div>`;
      root.querySelector('#retry-route').addEventListener('click', () => {
        if (token === navToken && location.hash === shownHash) navigate();
      }, {once:true});
      return;
    }
    root.innerHTML = `<div class="empty"><div class="empty-big">⚠</div>Что-то пошло не так:<br><span class="faint">${esc(err.message)}</span></div>`;
  }
}

// ДОБАВЛЕНО В 1.4: плавное появление нового раздела (и лёгкая «лесенка» карточек)
let enterTimer = null;
function animateEnter() {
  const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduce) return;
  root.classList.remove('view-enter');
  // принудительный перезапуск анимации
  void root.offsetWidth;
  root.classList.add('view-enter');
  clearTimeout(enterTimer);
  enterTimer = setTimeout(() => root.classList.remove('view-enter'), 700);
}

// ДОБАВЛЕНО В 1.4: проверка достижений (после изменений, с задержкой)
let achTimer = null;
function runAchievements() {
  clearTimeout(achTimer);
  achTimer = setTimeout(() => {
    try {
      const { fresh, map } = checkAchievements(getState());
      if (!fresh.length) return;
      setAchievements(map);
      if (fresh.length === 1) toast(`Достижение: ${fresh[0].title}`, 'ok');
      else toast(`Новые достижения: ${fresh.slice(0, 3).map((a) => a.title).join(', ')}${fresh.length > 3 ? ` и ещё ${fresh.length - 3}` : ''}`, 'ok');
    } catch (err) {
      console.warn('Достижения:', err);
    }
  }, 1200);
}

// Счётчики внизу бокового меню
function renderSidebarStats() {
  const counts = countByStatus();
  const all = listEntries('all');
  const episodes = all.reduce((sum, e) => sum + (e.watched?.length || 0), 0);
  const minutes = all.reduce((sum, e) => sum + (e.watched?.length || 0) * (Number(e.duration) || 24), 0);
  const hours = minutes / 60;
  const hoursLabel = hours >= 1 ? (hours >= 10 ? Math.round(hours) : Math.round(hours * 10) / 10) : (hours > 0 ? '<1' : '0');
  document.getElementById('sidebar-stats').innerHTML =
    `Смотрю: <b>${counts.watching}</b><br>Просмотрено: <b>${counts.completed}</b><br>Серий всего: <b>${episodes}</b><br><span title="Оценка по длительности просмотренных серий">Часов: <b>${hoursLabel}</b></span>`;
}

function mountNavigation() {
  document.body.classList.add(`ts-${DEVICE}-v2`);
  const nav = document.querySelector('.nav');
  const links = new Map(Array.from(nav.querySelectorAll('a')).map((a) => [a.dataset.route, a]));
  const home = `<a href="#/home" data-route="home"><span class="nav-ico"><svg viewBox="0 0 24 24"><path d="m3 11 9-7 9 7v9h-6v-6H9v6H3z"/></svg></span>Главная</a>`;
  const profile = `<a href="#/profile" data-route="profile"><span class="nav-ico"><svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="3.3"/><path d="M4.5 20c0-3.8 3.4-6.2 7.5-6.2s7.5 2.4 7.5 6.2"/></svg></span>Профиль</a>`;
  const get = (...routes) => routes.map((route) => links.get(route)?.outerHTML || '').join('');
  nav.setAttribute('aria-label', 'Разделы Tsuzuki');
  if (COMPACT_NAV) {
    nav.innerHTML = home + get('catalog', 'library') + (PHONE ? '' : get('calendar')) + profile;
  } else {
    nav.innerHTML = home + get('catalog', 'discover', 'library', 'calendar', 'manga')
      + '<div class="ts-nav-separator" role="presentation"></div>' + get('history', 'account', 'stats', 'people', 'settings');
  }
  const logo = document.querySelector('.logo');
  if (logo) { logo.setAttribute('href', '#/home'); logo.setAttribute('title', 'На главную'); }
}

async function start() {
  mountNavigation();
  await initStore();
  refreshBlocklist().then(() => {
    const [route, id] = location.hash.replace(/^#\/?/, '').split('/');
    if (['anime', 'watch', 'player', 'streams'].includes(route) && isBlocked(id)) {
      // Only a newly blocked detail screen needs synchronous replacement.
      // Refreshing allowed screens mid-gesture drops their scroll position.
      navigate();
    } else {
      for (const card of root.querySelectorAll('.card[data-open], .season[data-goto], .cal-item[data-open]')) {
        const cardId = card.dataset.open || card.dataset.goto;
        if (cardId && isBlocked(cardId)) card.remove();
      }
    }
  }).catch(() => {});
  installCardMenu();
  // Блокировка рекламы включена по умолчанию (можно выключить в «Настройках»)
  window.api.setAdblock(getPrefs().adblock !== false).catch(() => {});
  installStudio(() => ({...getPrefs().custom,accent:getPrefs().accent}), ({accent,...custom}) => {
    savePreference('accent',accent);
    savePreference('custom',{...getPrefs().custom,...custom});
    applyCustom();
    window.dispatchEvent(new Event('studio-saved'));
  });
  applyAccent();
  applyCustom(); // тема, размеры, настройки из «Внешний вид и поведение»
  renderSidebarStats();
  onChange(renderSidebarStats);
  // ДОБАВЛЕНО В 1.4: проверяем достижения при запуске и после изменений
  onChange(runAchievements);
  setTimeout(runAchievements, 1500);
window.addEventListener('hashchange', navigate);

document.addEventListener('click', (event) => {
  const link = event.target.closest?.('a[data-back-title]');
  if (!link) return;
  event.preventDefault();
  const id = link.dataset.backTitle;
  let marker = null;
  try { marker = JSON.parse(sessionStorage.getItem('tsuzuki.titleReturn') || 'null'); } catch { /* ignore */ }
  if (marker && String(marker.id) === String(id) && history.length > 1) {
    try { sessionStorage.removeItem('tsuzuki.titleReturn'); } catch { /* ignore */ }
    history.back();
    return;
  }
  // Прямой вход в плеер: заменяем запись, чтобы «Назад» с тайтла не вернул в плеер.
  location.replace(`#/anime/${encodeURIComponent(id)}`);
});
  window.addEventListener('unhandledrejection', (e) => toast(e.reason?.message || 'Ошибка', 'error'));
  if (!location.hash) {
    // Landing is not a second history entry: Android TV's Back can leave the app.
    try { history.replaceState(null, '', '#/home'); }
    catch { location.hash = '#/home'; }
  }
  navigate();

  // Проверяем новые серии в фоне, чтобы не задерживать запуск
  setTimeout(checkNewEpisodes, 1200);
  // Дозаполняем франшизу и оценку Shikimori у старых записей (для склейки сезонов и статистики)
  setTimeout(backfillMeta, 4000);

  // ---------- НОВОЕ В 1.3 ----------
  // Синхронизация с Shikimori: вход уже сохранён — синхронизируем при запуске и по изменениям
  startAutoSync();
  // ИЗМЕНЕНО В 1.9.5: статусы и серии синхронизируются между устройствами через аккаунт.
  startCloudSync();
  window.addEventListener('tsuzuki:cloud-sync', () => {
    if (document.hidden) return;
    if (/^#\/library(\/|$)/.test(location.hash) || /^#\/catalog(\/|$)/.test(location.hash)) navigate();
  });
  // Автообновление: слушаем статус и показываем плашку
  initUpdater();
  // Анонимная статистика: экран согласия при первом запуске, иначе одно событие в сутки
  if (needsConsent()) showConsent();
  else startTelemetry();
  // Клик по системному уведомлению о новой серии открывает страницу тайтла
  if (window.api.onNavigate) {
    window.api.onNavigate((id) => { if (id) location.hash = `#/anime/${id}`; });
  }
}

async function backfillMeta() {
  const missing = entriesMissingMeta();
  if (!missing.length) return;
  try {
    const list = await getAnimesByIds(missing.map((e) => e.id));
    applyMeta(list);
    // Если на Shikimori тайтла нет — помечаем попытку, чтобы не спрашивать
    // его при каждом запуске.
    const found = new Set((list || []).map((a) => String(a.id)));
    markMetaAttempted(missing.filter((e) => !found.has(String(e.id))).map((e) => e.id));
  } catch (err) {
    console.warn('Не удалось дозаполнить сведения о тайтлах:', err);
  }
}

start();
