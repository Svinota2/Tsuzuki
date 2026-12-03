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

import { initStore, onChange, countByStatus, listEntries, getPrefs, getState, setAchievements, entriesMissingMeta, applyMeta, markMetaAttempted } from './store.js';
import { checkAchievements } from './achievements.js';
import { applyCustom } from './custom.js';
import { getAnimesByIds } from './api/shikimori.js';
import { applyAccent } from './theme.js';
import { esc, toast } from './utils.js';
import * as streams from './views/streams.js';
import * as manga from './views/manga.js';
import * as reader from './views/reader.js'; // ДОБАВЛЕНО В 1.8.0: читалка манги
import { installCardMenu } from './components/card-menu.js';
import * as catalog from './views/catalog.js';
import * as anime from './views/anime.js';
import * as library from './views/library.js';
import * as history from './views/history.js';
import * as calendar from './views/calendar.js';
import * as stats from './views/stats.js';
import * as add from './views/add.js';
import * as player from './views/player.js';
import * as watch from './views/watch.js';
import * as services from './views/services.js';
import * as settings from './views/settings.js';
import * as terms from './views/terms.js';
import { isBlocked, refreshBlocklist } from './api/blocklist.js';
import * as rights from './views/rights.js';
import * as privacy from './views/privacy.js';
import * as discover from './views/discover.js';
import * as people from './views/people.js';
import * as recap from './views/recap.js'; // ДОБАВЛЕНО В 1.5
import * as autoscan from './views/autoscan.js'; // ДОБАВЛЕНО В 1.5
import { checkNewEpisodes } from './api/notifications.js';
import { startAutoSync } from './api/shikimori-sync.js';
import { startCloudSync } from './api/cloud-sync.js'; // ИЗМЕНЕНО В 1.9.5: общая библиотека ПК/ТВ/телефон
import { initUpdater } from './api/updater.js';
import { onRoute as presenceOnRoute } from './api/presence.js'; // ДОБАВЛЕНО В 1.6.2: статус в Discord во всём приложении
import { startTelemetry, showConsent, needsConsent } from './api/telemetry.js';

import * as account from './views/account.js';

const ROUTES = {
  account,
  manga, streams, terms, rights,
  reader,    // #/reader/<mangaDexId>/<chapterId> — читалка манги (1.8.0)
  catalog,   // #/catalog
  anime,     // #/anime/<id>
  library,   // #/library/<статус>
  history,   // #/history
  calendar,  // #/calendar
  stats,     // #/stats
  add,       // #/add/<id своей записи>
  player,    // #/player/<id>/<номер файла>
  watch,     // #/watch/<id>/<озвучка>/<сезон>/<серия>
  services,  // #/services
  settings,  // #/settings
  privacy,   // #/privacy — политика конфиденциальности
  discover,  // #/discover — «Для тебя» (1.3)
  people,    // #/people и #/people/<id> — люди Shikimori (1.4)
  recap,     // #/recap/<год> — итоги года (1.5)
  autoscan,  // #/autoscan — автораскладка папки с аниме (1.5)
};

let root = document.getElementById('view');
let cleanup = null; // функция, которую текущий раздел просит вызвать при уходе
let navToken = 0;

// Android: не даём WebView самовольно открыть клавиатуру при смене раздела.
let lastMobilePointerAt = 0;
let lastMobilePointerTarget = null;
if (window.__deviceType === 'phone') {
  const rememberPointer = (event) => {
    lastMobilePointerAt = Date.now();
    lastMobilePointerTarget = event.target;
  };
  document.addEventListener('pointerdown', rememberPointer, true);
  document.addEventListener('touchstart', rememberPointer, { capture: true, passive: true });
}

function suppressTransientKeyboard(token) {
  if (window.__deviceType !== 'phone') return;
  const hide = () => {
    if (token !== navToken) return;
    const active = document.activeElement;
    const isField = active && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName);
    if (isField) {
      const recent = Date.now() - lastMobilePointerAt < 800;
      const target = lastMobilePointerTarget;
      const sameField = target === active || (target && active.contains(target));
      const sameForm = target && target.closest && active.closest && target.closest('form') === active.closest('form');
      if (recent && (sameField || sameForm)) return; // пользователь сам нажал поле
      try { active.blur(); } catch (e) { /* ignore */ }
    }
    try { window.api && window.api.hideKeyboard && window.api.hideKeyboard(); } catch (e) { /* ignore */ }
  };
  setTimeout(hide, 0);
  setTimeout(hide, 120);
  setTimeout(hide, 420);
  setTimeout(hide, 1000);
}   // защита от гонки: медленный раздел не должен рисоваться поверх нового

async function navigate() {
  const token = ++navToken;
  const [name = 'catalog', ...params] = location.hash.replace(/^#\/?/, '').split('/');
  const view = ROUTES[name] || catalog;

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
    const parent = { anime: 'catalog', reader: 'manga', recap: 'stats', autoscan: 'settings', privacy: 'settings' }[name];
    a.classList.toggle('active', a.dataset.route === name || a.dataset.route === parent);
  });

  try {
    if (['anime', 'watch', 'player', 'streams'].includes(name) && isBlocked(params[0])) { root.innerHTML = '<div class="empty">Доступ к тайтлу ограничен. <a href="#/rights">Подробнее</a></div>'; return; }
    const result = await view.render(root, params.map(decodeURIComponent));
    if (token !== navToken) {
      // Пока грузился этот раздел, пользователь ушёл в другой — убираем за собой
      if (typeof result === 'function') result();
      return;
    }
    cleanup = result;
    // ДОБАВЛЕНО В 1.6.2: статус в Discord — что сейчас открыто (см. api/presence.js)
    presenceOnRoute(name, params.map(decodeURIComponent), root);
    // ДОБАВЛЕНО В 1.4: плавное появление раздела и карточек
    suppressTransientKeyboard(token);
    animateEnter();
  } catch (err) {
    if (token !== navToken) return;
    console.error(err);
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

async function start() {
  await initStore();
  refreshBlocklist().then(() => { if (location.hash) navigate(); }).catch(() => {});
  installCardMenu();
  // Блокировка рекламы включена по умолчанию (можно выключить в «Настройках»)
  window.api.setAdblock(getPrefs().adblock !== false).catch(() => {});
  applyAccent();
  applyCustom(); // тема, размеры, настройки из «Внешний вид и поведение»
  renderSidebarStats();
  onChange(renderSidebarStats);
  // ДОБАВЛЕНО В 1.4: проверяем достижения при запуске и после изменений
  onChange(runAchievements);
  setTimeout(runAchievements, 1500);
  window.addEventListener('hashchange', navigate);
  window.addEventListener('unhandledrejection', (e) => toast(e.reason?.message || 'Ошибка', 'error'));
  if (!location.hash) location.hash = '#/catalog';
  else navigate();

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
