import { bindIntroAssist, bindArrows, jump, openingTarget, matchOpeningCut, readMyOpening, attachOpeningEditor } from '../seek-input.js';
import { bindInlinePip } from '../inline-pip.js';
// ============================================================
//  ОНЛАЙН-ПРОСМОТР (Kodik).
//  Управляемый поток открывается в Video.js или на Android. Резерв — iframe.
//  Слева — плеер, справа — выбор озвучки и серии.
//
//  Адрес: #/watch/<id Shikimori>/<озвучка>/<сезон>/<серия>
// ============================================================

import { getAnime } from '../api/shikimori.js';
import { loadKodik, kodikError, failureKind, within } from '../api/kodik.js';
import * as store from '../store.js';
import { esc, titleOf, toast, airedEpisodes, attachSeekGestures } from '../utils.js';
import { animeFromEntry } from './anime.js';
import { setPlaying } from '../api/presence.js'; // ДОБАВЛЕНО В 1.6.3: статус в Discord при онлайн-просмотре
import { allowSource } from '../components/source-notice.js';

// Кеш ответов Kodik: id тайтла + токен → список озвучек
const cache = new Map();
const VOICE_USAGE_KEY = 'tsuzuki.kodik.voice-usage.v1';
const KODIK_POSITIONS_KEY = 'tsuzuki.kodik.positions.v1';
const KODIK_POSITIONS_MAX = 20;

function readKodikPositions() {
  try {
    const parsed = JSON.parse(localStorage.getItem(KODIK_POSITIONS_KEY) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
}

// Локальная история позиций Kodik: до 20 записей на тайтл, ключ — озвучка + сезон + серия.
// Хранилище отдельное от облачной карточки «Продолжить», поэтому старые клиенты его не затирают.
function newestPosition(local, cloud, episodeKey, sourceKey) {
  if (!cloud || cloud.episodeKey !== episodeKey || cloud.sourceKey !== sourceKey ||
      !Number.isFinite(cloud.positionMs) || cloud.positionMs < 0) return local;
  const updatedAt = Date.parse(cloud.progressAt || cloud.at);
  if (!Number.isFinite(updatedAt) || (local && local.updatedAt >= updatedAt)) return local;
  return {positionMs:cloud.positionMs,durationMs:cloud.durationMs,updatedAt};
}

function getKodikPosition(titleId, tr, season, episode) {
  const rows = readKodikPositions()[String(titleId)];
  if (!Array.isArray(rows)) return null;
  return rows.find((row) => String(row.tr) === String(tr)
    && Number(row.season) === Number(season) && Number(row.episode) === Number(episode)) || null;
}

function saveKodikPosition(titleId, tr, trTitle, season, episode, positionMs, durationMs) {
  const time = Number(positionMs);
  if (!Number.isFinite(time) || time < 1000) return null;
  const duration = Number(durationMs);
  const row = {
    tr: String(tr),
    trTitle: String(trTitle || ''),
    season: Number(season) || 0,
    episode: Number(episode) || 0,
    positionMs: Math.max(0, Math.round(time)),
    durationMs: Number.isFinite(duration) && duration > 0 ? Math.round(duration) : 0,
    updatedAt: Date.now(),
  };
  if (row.durationMs) row.positionMs = Math.min(row.positionMs, row.durationMs);
  try {
    const all = readKodikPositions();
    const key = String(titleId);
    const previous = Array.isArray(all[key]) ? all[key] : [];
    const rows = [row, ...previous.filter((old) => !(String(old.tr) === row.tr
      && Number(old.season) === row.season && Number(old.episode) === row.episode))]
      .sort((a, b) => Number(b.updatedAt) - Number(a.updatedAt))
      .slice(0, KODIK_POSITIONS_MAX);
    all[key] = rows;
    localStorage.setItem(KODIK_POSITIONS_KEY, JSON.stringify(all));
  } catch { /* localStorage может быть недоступен */ }
  return row;
}

function fmtPosition(ms) {
  const total = Math.max(0, Math.round(Number(ms) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

function voiceUsage() {
  try { return JSON.parse(localStorage.getItem(VOICE_USAGE_KEY) || '{}') || {}; }
  catch { return {}; }
}

function noteVoiceUsage(title) {
  const key = String(title || '').trim();
  if (!key) return;
  try {
    const usage = voiceUsage();
    usage[key] = (Number(usage[key]) || 0) + 1;
    const top = Object.entries(usage).sort((a, b) => b[1] - a[1]).slice(0, 80);
    localStorage.setItem(VOICE_USAGE_KEY, JSON.stringify(Object.fromEntries(top)));
  } catch { /* localStorage может быть недоступен */ }
}

function sortTranslationsByUsage(list) {
  const usage = voiceUsage();
  return [...list].sort((a, b) => {
    const ua = Number(usage[String(a.title || '')]) || 0;
    const ub = Number(usage[String(b.title || '')]) || 0;
    if (ua !== ub) return ub - ua;
    if (a.type !== b.type) return a.type === 'voice' ? -1 : 1;
    if (b.episodes.length !== a.episodes.length) return b.episodes.length - a.episodes.length;
    return String(a.title || '').localeCompare(String(b.title || ''), 'ru');
  });
}

export async function render(root, [id, trParam, seasonParam, epParam]) {
  root.scrollTop = 0;
  root.innerHTML = '<div class="spinner"></div>';

  const stored = store.getEntry(id);
  const manual = stored?.manual ? stored : null;
  let anime;

  if (manual) {
    anime = animeFromEntry(manual);
  } else {
    try {
      anime = await getAnime(id);
    } catch (err) {
      if (stored?.title && (err.code === 'SHIKI_PUBLIC_TIMEOUT' || err.code === 'SHIKI_CONNECTION_RESET' || /^Нет соединения: /.test(err.message))) anime = animeFromEntry(stored);
      else {
      root.innerHTML = `<div class="empty"><div class="empty-big">⚠</div>Не удалось загрузить тайтл:<br>
        <span class="faint">${esc(err.message)}</span><br><br>
<a class="btn btn-ghost" href="#/anime/${esc(id)}" data-back-title="${esc(id)}">Назад</a></div>`;
      return;
      }
    }
  }

  if (!anime) {
    root.innerHTML = `<div class="empty"><div class="empty-big">∅</div>Тайтл не найден.<br><br>
      <a class="btn btn-ghost" href="#/catalog">В каталог</a></div>`;
    return;
  }

  // ИЗМЕНЕНО В 1.9.8: не даём открыть онлайн-просмотр у анонса/тайтла без вышедших серий.
  const aired = airedEpisodes(anime);
  if (anime.status === 'anons' || (aired === 0 && anime.status !== 'released')) {
    root.innerHTML = `<div class="empty"><div class="empty-big">⏳</div>
      <b>${esc(titleOf(anime))}</b> ещё не вышел.<br>
      <span class="faint">Онлайн-просмотр появится после премьеры.</span><br><br>
<a class="btn btn-ghost" href="#/anime/${esc(id)}" data-back-title="${esc(id)}">Назад к тайтлу</a></div>`;
    return;
  }

  // Gate the actual playback route, including Resume/deep links, before the
  // provider search, presence, player setup and episode tracking.
  const gateRoute = location.hash;
  if (!await allowSource(root, 'kodik:' + id, 'Kodik')) {
    if (root.isConnected && gateRoute === location.hash) {
      root.innerHTML = `<div class="empty"><p>Сторонний плеер не открыт.</p>
        <a class="btn" href="#/anime/${esc(id)}" data-back-title="${esc(id)}">К тайтлу</a>
        <button type="button" class="btn btn-ghost" data-reconsider>Открыть Kodik…</button></div>`;
      root.querySelector('[data-reconsider]').onclick = () => window.dispatchEvent(new Event('hashchange'));
      root.querySelector('[data-back-title]').focus();
    }
    return;
  }
  if (!root.isConnected || gateRoute !== location.hash) return;
  const token = store.getPrefs().kodikToken || '';
  const title = titleOf(anime);
  const cacheKey = `${id}:${token}:${title}`;
  let translations = cache.get(cacheKey);

  if (!translations) {
    try {
      translations = await within(loadKodik(id, token, title));
      cache.set(cacheKey, translations);
    } catch (err) {
      if (!root.isConnected) return;
      root.innerHTML = errorHtml(id, kodikError(err));
      root.querySelector('[data-kodik-search-retry]')?.addEventListener('click', () => {
        if (root.isConnected) window.dispatchEvent(new Event('hashchange'));
      }, { once: true });
      return;
    }
  }

  if (!translations.length) {
    root.innerHTML = `<div class="empty"><div class="empty-big">🔍</div>
      Kodik не нашёл этот тайтл.<br>
      <span class="faint">${manual
        ? 'Поиск шёл по названию из своей записи. Проверь название или добавь оригинальное.'
        : 'Возможно, для него ещё нет озвучек или он привязан к другому id Shikimori.'}</span><br><br>
      ${manual ? `<a class="btn btn-ghost" href="#/add/${esc(id)}">Редактировать запись</a>` : ''}
      <a class="btn" href="#/streams/${esc(id)}">Другие плееры</a>
<a class="btn btn-ghost" href="#/anime/${esc(id)}" data-back-title="${esc(id)}">Назад к тайтлу</a></div>`;
    return;
  }

  // ---------- Выбор озвучки и серии ----------
  // Приоритет: адрес → последняя озвучка/серия из трекера → первая серия.
  const saved = store.getOnlineState(id);
  const trKey = (t) => String(t.id ?? t.title);
  translations = sortTranslationsByUsage(translations);
  let currentTr = translations.find((t) => trKey(t) === String(trParam))
    || (saved ? translations.find((t) => trKey(t) === String(saved.tr)) : null)
    || translations[0];
  let currentEp = null;
  // Номера серий повторяются в каждом сезоне. Считаем смещение по всем озвучкам.
  const lengths = new Map();
  for (const tr of translations) for (const ep of tr.episodes) {
    lengths.set(ep.season, Math.max(lengths.get(ep.season) || 0, ep.episode));
  }
  function tracked(ep) {
    if (ep.season === 0 && lengths.size > 1) return null;
    let number = ep.episode;
    for (const [season, length] of lengths) if (season > 0 && season < ep.season) number += length;
    return number;
  }

  let autoEpisode = null; // плоский номер Shikimori при переходе кликом по серии

  if (String(seasonParam) === 'auto' && epParam) {
    // Клик по серии на странице тайтла: плеер сам сопоставляет плоский номер
    // Shikimori с сезоном/серией Kodik. Сезон 0 (спешлы/бонусы) в нумерацию
    // Shikimori не входит, поэтому считаем по основным сезонам (1, 2, ...).
    autoEpisode = Number(epParam) || null;
    if (autoEpisode) {
      const found = currentTr.episodes.find(e => tracked(e) === autoEpisode);
      if (found) {
        currentEp = found;
      } else {
        // запасной вариант — серия с таким номером в любом сезоне
        currentEp = currentTr.episodes.find((e) => e.episode === autoEpisode) || null;
      }
    }
  } else if (seasonParam && epParam) {
    currentEp = currentTr.episodes.find(
      (e) => e.season === Number(seasonParam) && e.episode === Number(epParam)
    ) || null;
  }

  if (!currentEp && saved && String(saved.tr) === trKey(currentTr)) {
    currentEp = currentTr.episodes.find(
      (e) => e.season === Number(saved.season) && e.episode === Number(saved.episode)
    ) || null;
  }

  if (!currentEp) currentEp = currentTr.episodes[0];


  const movie = anime.kind === 'movie' || currentTr.episodes.length === 1 && anime.kind !== 'tv';
  let presenceStart = Date.now(); // ДОБАВЛЕНО В 1.6.3: сколько смотрим в Discord

  // ---------- Разметка ----------
  // ДОБАВЛЕНО В 1.8.0: телефонная версия — озвучки и серии открываются
  // нижней шторкой (как в Anixart/AnimeOn), а не тесной колонкой справа.
  if (!root.isConnected) return;
  const phone = window.__deviceType === 'phone';
  root.innerHTML = `
    <div class="player-page watch-page ts-player">
      <section class="player-main" aria-label="Просмотр">
        <header class="player-top">
<a class="btn btn-sm btn-ghost ts-player-back" href="#/anime/${esc(id)}" data-back-title="${esc(id)}">← К тайтлу</a>
          <div class="ts-player-title"><span>KODIK · ОНЛАЙН</span>
<h1 class="t ttl"><a href="#/anime/${esc(id)}" data-back-title="${esc(id)}">${esc(titleOf(anime))}</a></h1>
          </div>
          <a class="btn btn-sm btn-ghost ts-player-source" href="#/streams/${esc(id)}">Другие источники</a>
        </header>

        <div class="online-player" aria-label="Область видео">
          <div class="online-loading" id="loading" role="status"><div class="spinner" aria-hidden="true"></div><span>Загружаем видео…</span></div>
          <video id="kodik-video" class="video-js vjs-default-skin" controls playsinline></video>
          <iframe id="kodik" title="Плеер Kodik" allowfullscreen hidden
                  allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
                  referrerpolicy="no-referrer"></iframe>
          <div class="ts-inline-actions" aria-label="Действия плеера" role="group">
            <button type="button" class="btn" data-inline-opening hidden>Пропустить опенинг</button>
            <button type="button" class="btn" data-inline-next hidden>Следующая серия</button>
          </div>
          <div class="ts-native-stage" data-native-stage hidden>
            <button type="button" class="btn btn-accent ts-native-play" data-act="external">
              <svg aria-hidden="true" viewBox="0 0 24 24" width="21" height="21"><path fill="currentColor" d="M8 5v14l11-7z"/></svg><span data-native-label>Смотреть серию</span>
            </button>
            <span class="ts-native-sub" data-native-sub>Плеер Tsuzuki</span>
          </div>
          <div class="tap-seek" id="kodik-tap-seek" aria-hidden="true">
            <button type="button" tabindex="-1" data-overlay-seek="-10" aria-label="Назад на 10 секунд">−10 с</button>
            <button type="button" tabindex="-1" data-overlay-seek="10" aria-label="Вперёд на 10 секунд">+10 с</button>
          </div>
        </div>

        <div class="ts-playback-caption">
          <span class="ts-player-episode" id="ep-label"></span><span class="ts-player-voice" id="voice-label"></span>
          <span class="ts-playback-mode" data-playback-mode></span>
        </div>
        <div class="player-bar" aria-label="Управление серией">
          <button type="button" class="btn btn-sm" id="prev" data-act="prev" aria-label="Предыдущая серия">‹ Назад</button>
          <button type="button" class="btn btn-sm ts-player-next" id="next" data-act="next" aria-label="Следующая серия">Дальше ›</button>
          <button type="button" class="btn btn-sm" id="mark" data-act="mark"></button>
          ${phone ? '<button type="button" class="btn btn-sm" data-act="open-tr" aria-controls="ts-player-picker" aria-expanded="false">Озвучки</button><button type="button" class="btn btn-sm" data-act="open-ep" aria-controls="ts-player-picker" aria-expanded="false">Серии</button>' : ''}
          <button type="button" class="btn btn-sm btn-ghost ts-expand" data-act="external" hidden>На весь экран</button>
        </div>
        <div class="kodik-tools" id="kodik-tools" hidden aria-label="Настройки видео">
          <label class="ts-quality">Качество <select class="select" data-kodik-quality aria-label="Качество видео"></select></label>
          <button type="button" class="btn btn-sm btn-accent" data-kodik-download>⤓ Скачать</button>
          <button type="button" class="btn btn-sm btn-ghost" data-kodik-fallback title="Запасной вариант через встроенный плеер Kodik">Плеер Kodik</button>
          <span class="faint grow" id="kodik-download-status" role="status"></span>
        </div>
        <div data-kodik-recovery hidden>
          <p role="status" data-kodik-status></p>
          <button type="button" class="btn btn-sm" data-kodik-retry>Повторить подключение</button>
          <button type="button" class="btn btn-sm" data-kodik-embed>Открыть плеер Kodik</button>
          <a class="btn btn-sm" href="#/streams/${esc(id)}">Выбрать другой источник</a>
        </div>
        <p class="gesture-hint" hidden></p>
        <div class="ts-resume-bar" data-resume-bar hidden>
          <span data-resume-text></span>
          <button type="button" class="btn btn-sm btn-accent" data-act="resume">Продолжить</button>
        </div>
        <button type="button" class="btn" data-native-fallback hidden>Запасной плеер Kodik</button>
      <details class="ts-op-editor" data-opening-editor hidden><summary>Моя отметка опенинга</summary>
          <p>Если для этой версии нет точной отметки, укажи интервал вручную. Он не применяется к другим сериям и озвучкам.</p>
          <form><label>Начало <input class="input" name="begin" placeholder="0:00" required maxlength="7"></label>
          <label>Конец <input class="input" name="end" placeholder="1:30" required maxlength="7"></label>
          <label>Длительность серии <input class="input" name="runtime" placeholder="23:45" required maxlength="7"></label>
          <button type="submit" class="btn btn-sm">Сохранить</button><button type="button" class="btn btn-sm btn-ghost" data-forget hidden>Удалить отметку</button>
          <span class="faint" role="status" aria-live="polite"></span></form></details>
      </section>

      ${phone ? '<button type="button" class="ts-player-scrim" data-act="close-sheet" aria-label="Закрыть выбор серии или озвучки" tabindex="-1" hidden></button>' : ''}
      <aside class="player-side" id="ts-player-picker" aria-label="Серии и озвучки" ${phone ? 'inert' : ''}>
        ${phone ? `<div class="sheet-grip" aria-hidden="true"></div>
        <div class="sheet-head">
          <div class="sheet-tabs" aria-label="Выбор">
            <button type="button" class="sheet-tab on" data-tab="tr" aria-pressed="true">Озвучки <span class="faint" id="tr-count"></span></button>
            <button type="button" class="sheet-tab" data-tab="ep" aria-pressed="false">Серии</button>
          </div>
          <button type="button" class="sheet-close" data-act="close-sheet" aria-label="Закрыть">✕</button>
        </div>` : `<h2 class="ts-pane-head">Озвучки <span class="faint" id="tr-count"></span></h2>`}
        <input class="input sheet-search" id="tr-search" type="search" aria-label="Поиск озвучки" placeholder="Поиск озвучки">
        <div id="translations"></div><p class="ts-no-voices" id="ts-no-voices" role="status" hidden>Озвучки не найдены.</p>
        <h2 id="episodes-title">Серии</h2>
        <div id="episodes"></div>
      </aside>
    </div>`;

  const page = root.querySelector('.player-page');
  const theatreStage = window.TsuzukiStage?.bind(page);
  const iframe = page.querySelector('#kodik');
  const loading = page.querySelector('#loading');
  // ДОБАВЛЕНО В 1.9.0: свой плеер Kodik — без рекламы, со скачиванием
  const kodikVideoEl = page.querySelector('#kodik-video');
  const onlinePlayer = page.querySelector('.online-player');
  const tapSeek = page.querySelector('#kodik-tap-seek');
  const kodikTools = page.querySelector('#kodik-tools');
  const nativeStage = page.querySelector('[data-native-stage]');
  const modeLabel = page.querySelector('[data-playback-mode]');
  const expand = page.querySelector('.ts-expand');
  const gestureHint = page.querySelector('.gesture-hint');
  const translationsEl = page.querySelector('#translations');
  const episodesEl = page.querySelector('#episodes');
  const search = page.querySelector('#tr-search');
  let frameRetryTimer;
  let framePlaying = false;
  let playbackMode = 'loading';
  let requestVersion = 0;
  let streamGeneration = 0;
  let nativeRequest = 0;
  let disposed = false;
  const resumeBar = page.querySelector('[data-resume-bar]');
  const resumeText = page.querySelector('[data-resume-text]');
  const resumeButton = page.querySelector('[data-act="resume"]');
  const nativeLabel = page.querySelector('[data-native-label]');
  const nativeSub = page.querySelector('[data-native-sub]');
  function currentLocalPosition() {
    if (!currentTr || !currentEp) return null;
    return getKodikPosition(id, trKey(currentTr), currentEp.season, currentEp.episode);
  }
  function drawResumeBar() {
    if (!resumeBar) return;
    const saved = currentLocalPosition();
    const position = Number(saved?.positionMs);
    const duration = Number(saved?.durationMs);
    const show = Number.isFinite(position) && position > 1000
      && (!(duration > 0) || position < duration - 1000);
    const singlePhoneAction = phone && playbackMode === 'native';
    resumeBar.hidden = !show || singlePhoneAction;
    if (nativeLabel) nativeLabel.textContent = singlePhoneAction && show ? 'Продолжить' : 'Смотреть серию';
    if (nativeSub) nativeSub.textContent = singlePhoneAction && show
      ? 'С ' + fmtPosition(position) + (duration > 0 ? ' из ' + fmtPosition(duration) : '') : 'Плеер Tsuzuki';
    resumeButton.hidden = !['inline', 'native'].includes(playbackMode);
    if (show) {
      resumeText.textContent = `Остановились на ${fmtPosition(position)}${duration > 0 ? ' · ' + fmtPosition(duration) : ''}`;
      resumeButton.dataset.resumeMs = String(position);
    }
  }
  function setPlaybackMode(mode) {
    if (mode !== 'inline') leaveUpscale();
    clearTimeout(frameRetryTimer);
    playbackMode = mode;
    introAssist?.draw();
    const edit=page.querySelector('[data-opening-editor]');if(edit)edit.hidden=movie||!['inline','native'].includes(mode);
    if (mode !== 'inline') { inlineOpening.hidden = true; inlineNext.hidden = true; pip.clear(); }
    page.querySelector('[data-kodik-recovery]').hidden = true;
    page.dataset.playback = mode;
    modeLabel.textContent = { loading: 'Загрузка', native: 'Tsuzuki · Android', inline: 'Tsuzuki', iframe: 'Kodik', error: 'Ошибка загрузки' }[mode];
    nativeStage.hidden = mode !== 'native';
    expand.hidden = mode !== 'inline' && mode !== 'iframe';
    expand.title = mode === 'inline' && phone ? 'Полноэкранный плеер Tsuzuki с режимом «В окне»' : '';
    expand.textContent = mode === 'iframe' && !window.api?.manualInstall ? 'В отдельном окне ↗' : 'На весь экран ↗';
    gestureHint.hidden = !['inline','native','iframe'].includes(mode);
    gestureHint.textContent = mode === 'iframe'
      ? 'Перемоткой управляет встроенная страница Kodik. Точная позиция и жесты Tsuzuki здесь недоступны. Режим «В окне» и пропуск опенинга доступны только в собственном плеере при наличии поддержки и точных таймингов.'
      : 'Двойное касание по краям: ±10 секунд.';
    page.querySelector('[data-native-fallback]').hidden = mode !== 'native';
    page.querySelector('[data-kodik-download]').hidden = typeof window.api?.downloadHls !== 'function';
    drawResumeBar();
  }
  const inlineOpening = page.querySelector('[data-inline-opening]');
  const inlineNext = page.querySelector('[data-inline-next]');
  let cueEpisode = null, cueTranslation = null, cuePromise = null, inlineCues = [];
  let openingNative = false, cueRetryAfter = 0, cueRetryTimer;
  function nextContiguous() {
    const index = currentTr.episodes.indexOf(currentEp), next = currentTr.episodes[index + 1];
    return !movie && tracked(currentEp) > 0 && index >= 0 && next?.link &&
      next.season === currentEp.season && next.episode === currentEp.episode + 1;
  }
  async function episodeCues(startEp, startTr) {
    if (startEp === cueEpisode && startTr === cueTranslation && cuePromise && Date.now()<cueRetryAfter) return cuePromise;
    cueEpisode = startEp; cueTranslation = startTr;
    cueRetryAfter=Infinity;
    cuePromise = readCues(startEp, startTr).then(rows=>{
      if(cueEpisode===startEp && cueTranslation===startTr)cueRetryAfter=Date.now()+(rows.length?1800000:10000);
      return rows;
    });
    return cuePromise;
  }
  async function readCues(startEp, startTr) {
    if (window.api.episodeActions && !manual && !movie && Number(anime.malId) > 0 &&
        startEp.cueTitleId === String(id) && startTr.episodes.every(ep => ep.season === 1) && startEp.season === 1 && startEp.episode > 0 &&
        startEp.episode <= Number(anime.episodes || anime.episodesAired)) {
      try {
        const {fetchEpisodeCueCandidates} = await import('../api/episode-cues.js');
        return await fetchEpisodeCueCandidates({malId:Number(anime.malId),episode:startEp.episode,verifiedMapping:true});
      } catch { /* Optional metadata. */ }
    }
    return [];
  }
  function drawInlineActions() {
    const v = ownVideo();
    // A buffered seekable range is necessary for an exact intro seek, not for
    // advancing to a known next episode. VHS can briefly report no seekable range.
    const eligible = canStep() && v && !liveInline() && !v.seeking &&
      Number.isFinite(v.duration) && v.duration > 0 && Number.isFinite(v.currentTime) && v.currentTime >= 0;
    const ms = eligible ? v.currentTime * 1000 : NaN, duration = eligible ? v.duration * 1000 : NaN;
    const cue=eligible?matchOpeningCut(nativeCuts(inlineCues),duration):null;
    const target = cue?.openStartMs != null && cue.openEndMs != null ?
      openingTarget(v, {start:cue.openStartMs / 1000, stop:cue.openEndMs / 1000}) : null;
    inlineOpening.hidden = target == null;
    const ending = cue?.endingStartMs != null ? (ms >= cue.endingStartMs && ms <= duration) :
      ms >= duration - Math.min(90000, duration * 0.1);
    inlineNext.hidden = !eligible || !nextContiguous() || !ending || target != null;
    return target;
  }
  inlineOpening.onclick = e => {
    e.stopPropagation();
    const target = drawInlineActions();
    if (target != null) jump(ownVideo(), target, {exact:true, live:liveInline()});
  };
  inlineNext.onclick = e => {
    e.stopPropagation(); drawInlineActions();
    if (!inlineNext.hidden) go(1);
  };
  let kodikPlayer = null;
  let detachUpscale = null;
  function leaveUpscale() { detachUpscale?.(); detachUpscale = null; }
  let streamErrorListener=null;
  let kodikQualities = [];
  let kodikQuality = 0;
  let wantPlayback=true;
  let tapSeekTimer = null;
  const ownVideo = () => onlinePlayer.querySelector('video');
  const opKey=()=>JSON.stringify([String(id),String(trKey(currentTr)),currentEp.season,currentEp.episode]);
  let myOpening=null;
  const editor=page.querySelector('[data-opening-editor]');
  const resetEditor=attachOpeningEditor(editor,{key:opKey,
    seconds:()=>playbackMode==='inline' && progressLoaded ? ownVideo()?.duration : NaN,
    changed:row=>{myOpening=row;drawInlineActions();}});
  // A personal OP is explicit and scoped to this cut. Other runtimes stay untouched.
  const nativeCuts=rows=>{
    rows=[...rows,...(introAssist?.rows()||[])];
    if(!myOpening)return rows;
    const chosen=myOpening, d=chosen.durationMs, same=matchOpeningCut(rows,d);
    return [{personal:true,durationMs:d,openStartMs:chosen.openStartMs,openEndMs:chosen.openEndMs,endingStartMs:same?.endingStartMs??null,endingEndMs:same?.endingEndMs??null},
      ...rows.filter(r=>Math.abs(r.durationMs-d)>1000)];
  };
  const liveInline = () => !!kodikPlayer?.liveTracker?.isLive?.();
  const canStep = () => playbackMode === 'inline' && progressLoaded && !disposed;
  const cueLookup=()=> !manual && !movie && Number.isSafeInteger(Number(anime.malId)) && Number(anime.malId)>0 &&
    currentEp.cueTitleId===String(id) && currentEp.season===1 && currentTr.episodes.every(e=>e.season===1) &&
    Number.isSafeInteger(currentEp.episode) && currentEp.episode>0 && currentEp.episode<=Number(anime.episodes||anime.episodesAired)
    ? {malId:Number(anime.malId),episode:currentEp.episode,verifiedMapping:true}:null;
  const introAssist=bindIntroAssist(page,page.querySelector('.player-bar'),{
    media:ownVideo,ready:()=>!movie && canStep(),live:liveInline,key:opKey,rows:()=>inlineCues,
    known:()=>matchOpeningCut(nativeCuts(inlineCues),ownVideo().duration*1000)?.openEndMs!=null,
    query:async d=>{const q=cueLookup();if(!q)return [];
      const {fetchEpisodeCueCandidates}=await import('../api/episode-cues.js');
      return fetchEpisodeCueCandidates({...q,durationSeconds:d});},onRows:drawInlineActions
  });

  const pip = bindInlinePip({
    page, video:ownVideo,
    ready:() => canStep() && iframe.hidden && !openingNative,
    save:() => saveWatchProgress(true),
    routeMatches:() => location.hash === `#/watch/${encodeURIComponent(id)}/${encodeURIComponent(trKey(currentTr))}/${currentEp.season}/${currentEp.episode}`,
  });
  const detachKeys = bindArrows(onlinePlayer,ownVideo,{ready:canStep, live:liveInline,bodyFallback:true});
  const seekBy = (delta) => { const v=ownVideo(); if (canStep() && v && jump(v,v.currentTime+delta,{live:liveInline()})) showTapSeek(); };
  const showTapSeek = () => {
    if (!tapSeek || playbackMode !== 'inline') return;
    tapSeek.classList.add('on');
    clearTimeout(tapSeekTimer);
    tapSeekTimer = setTimeout(() => tapSeek.classList.remove('on'), 2200);
  };
  // ИЗМЕНЕНО: двойной тап по видео — ±10 секунд; кнопки живут поверх плеера.
  const detachSeekGestures = attachSeekGestures(onlinePlayer || kodikVideoEl, {
    enabled: () => playbackMode === 'inline' && progressLoaded && !disposed,
    duration: () => kodikPlayer ? kodikPlayer.duration() : kodikVideoEl.duration,
    touchSingle: () => { showTapSeek(); kodikPlayer?.userActive?.(true); },
    getTime: () => (kodikPlayer ? kodikPlayer.currentTime() : kodikVideoEl.currentTime),
    setTime: (value) => {
      if (canStep()) jump(ownVideo(), value, {live:liveInline()});
    },
    toggle: () => {
      if (kodikPlayer) { if (kodikPlayer.paused()) kodikPlayer.play().catch(() => {}); else kodikPlayer.pause(); }
      else if (kodikVideoEl.paused) kodikVideoEl.play().catch(() => {});
      else kodikVideoEl.pause();
    },
  });
  tapSeek?.querySelectorAll('[data-overlay-seek]').forEach((button) => {
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      seekBy(Number(button.dataset.overlaySeek) || 0);
    });
  });
  onlinePlayer?.addEventListener('pointermove', showTapSeek, { passive: true });
  onlinePlayer?.addEventListener('touchstart', showTapSeek, { passive: true });

  // 2.0.3: кросс-девайс тайм-код. Позиция живёт в отдельном metadata-ключе,
  // старые клиенты не знают её и не затирают карточку continue.
  let watchProgressKey = '';
  let watchSourceKey = '';
  let pendingSeekMs = null;
  let userSeeked = false;
  let progressStarted = false;
  let progressLoaded = false;
  let progressEventsBound = false;
  let lastProgressSave = 0;

  const makeProgressKey = (tr, ep) => `${id}:${trKey(tr)}:${Number(ep?.season) || 0}:${Number(ep?.episode) || 0}`;
  const makeSourceKey = (tr) => `kodik:${trKey(tr)}`;

  function currentPlayback() {
    try {
      if (!iframe.hidden) return null;
      if (kodikPlayer) {
        const time = Number(kodikPlayer.currentTime()) * 1000;
        const duration = Number(kodikPlayer.duration()) * 1000;
        return Number.isFinite(time) && Number.isFinite(duration) ? { time, duration } : null;
      }
      const v = kodikVideoEl;
      if (!v || !Number.isFinite(Number(v.currentTime)) || !Number.isFinite(Number(v.duration))) return null;
      return { time: Number(v.currentTime) * 1000, duration: Number(v.duration) * 1000 };
    } catch { return null; }
  }

  function saveWatchProgress(force = false) {
    if (disposed || !currentTr || !currentEp || playbackMode !== 'inline') return;
    if (!progressLoaded || pendingSeekMs != null) return;
    if (iframe && !iframe.hidden) return; // iframe ничего не отдаёт — оставляем ручное продолжение
    const playback = currentPlayback();
    if (!playback || playback.duration <= 0) return;
    if (playback.time > 500) progressStarted = true;
    if (!force && playback.time < 500 && !userSeeked && !progressStarted) return;
    if (!progressStarted && !userSeeked) return;
    const now = new Date().toISOString();
    store.setOnlineState(id, {
      tr: trKey(currentTr), trTitle: currentTr.title,
      season: currentEp.season, episode: currentEp.episode,
      title: titleOf(anime), poster: anime.poster?.mainUrl || '',
      kind: anime.kind, animeStatus: anime.status,
      episodeKey: watchProgressKey, sourceKey: watchSourceKey, sourceKind: 'kodik',
      positionMs: Math.max(0, Math.round(playback.time)),
      durationMs: Math.max(0, Math.round(playback.duration)),
      progressAt: now,
    });
    saveKodikPosition(id, trKey(currentTr), currentTr.title, currentEp.season, currentEp.episode, playback.time, playback.duration);
    drawResumeBar();
    lastProgressSave = Date.now();
  }

  function applyPendingSeek() {
    if (playbackMode !== 'inline' || !progressLoaded || !Number.isFinite(pendingSeekMs) || pendingSeekMs < 0) return;
    const seconds = Math.min(pendingSeekMs / 1000, (currentPlayback()?.duration || Infinity) / 1000);
    try {
      if (kodikPlayer) kodikPlayer.currentTime(seconds);
      else kodikVideoEl.currentTime = seconds;
      progressStarted = true;
      pendingSeekMs = null;
    } catch { /* ждём готовности текущего источника */ }
  }

  function bindProgressEvents() {
    if (progressEventsBound) return;
    progressEventsBound = true;
    const media = kodikPlayer || kodikVideoEl;
    if (!media) return;
    const on = (name, fn) => media.on ? media.on(name, fn) : media.addEventListener(name, fn);
    on('loadedmetadata', () => {
      if (disposed || playbackMode !== 'inline') return;
      progressLoaded = true;
      applyPendingSeek();
    });
    for (const event of ['loadedmetadata','timeupdate','seeking','seeked','ended','durationchange','canplay']) on(event, drawInlineActions);
    for (const event of ['loadedmetadata','play','playing','pause','ended','resize','canplay','emptied','error','seeked']) on(event,pip.refresh);
    on('timeupdate', () => {
      if (Date.now() - lastProgressSave >= 3000) saveWatchProgress();
    });
    on('pause', () => saveWatchProgress(true));
    on('seeked', () => { userSeeked = true; saveWatchProgress(true); });
    on('ended', () => { if (progressLoaded && playbackMode === 'inline' && !disposed) {saveWatchProgress(true);finished();} });
  }
  const saveOnLeave = () => saveWatchProgress(true);
  window.addEventListener('beforeunload', saveOnLeave);


  const side = page.querySelector('.player-side');
  const scrim = page.querySelector('.ts-player-scrim');
  const openers = [...page.querySelectorAll('[data-act="open-tr"], [data-act="open-ep"]')];
  let sheetOpener = null;
  let sheetMode = 'tr';
  function phoneMode(mode) {
    if (!phone) return;
    sheetMode = mode;
    side.classList.toggle('mode-tr', mode === 'tr');
    side.classList.toggle('mode-ep', mode === 'ep');
    page.querySelectorAll('.sheet-tab').forEach((btn) => {
      const active = btn.dataset.tab === mode;
      btn.classList.toggle('on', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    filterTranslations();
  }
  function openSheet(mode, opener) {
    sheetOpener = opener;
    page.classList.add('sheet-open');
    side.inert = false;
    scrim.hidden = false;
    openers.forEach((btn) => btn.setAttribute('aria-expanded', 'true'));
    phoneMode(mode);
    page.querySelector(`.sheet-tab[data-tab="${mode}"]`)?.focus({ preventScroll: true });
  }
  function closeSheet() {
    if (!phone || !page.classList.contains('sheet-open')) return;
    sheetOpener?.focus({ preventScroll: true });
    page.classList.remove('sheet-open');
    side.inert = true;
    scrim.hidden = true;
    openers.forEach((btn) => btn.setAttribute('aria-expanded', 'false'));
  }
  function filterTranslations() {
    const query = search.value.trim().toLocaleLowerCase('ru');
    let shown = 0;
    translationsEl.querySelectorAll('[data-tr]').forEach((row) => {
      row.hidden = !!query && !row.dataset.name.toLocaleLowerCase('ru').includes(query);
      if (!row.hidden) shown++;
    });
    page.querySelector('#ts-no-voices').hidden = (phone && sheetMode !== 'tr') || shown !== 0;
  }

  // ДОБАВЛЕНО В 1.9.0: обработчики своего плеера Kodik
  if (kodikTools) {
    kodikTools.querySelector('[data-kodik-fallback]')?.addEventListener('click', () => kodikFallback(currentEp.link));
    kodikTools.querySelectorAll('[data-kodik-seek]').forEach((button) => {
      button.addEventListener('click', () => {
        const delta = Number(button.dataset.kodikSeek) || 0;
        seekBy(delta);
      });
    });
    kodikTools.querySelector('[data-kodik-quality]')?.addEventListener('change', (event) => {
      const playback = currentPlayback();
      if (progressLoaded) {
        saveWatchProgress(true);
        pendingSeekMs = playback?.time >= 1000 ? playback.time : null;
      }
      detachSeekGestures.reset();
      const paused = progressLoaded ? (kodikPlayer ? kodikPlayer.paused() : kodikVideoEl.paused) : !wantPlayback;
      progressLoaded = false;
      kodikPlayInline(Number(event.target.value) || 0, !paused);
    });
    kodikTools.querySelector('[data-kodik-download]')?.addEventListener('click', () => kodikDownload());
  }

  // ---------- Отрисовка ----------
  function drawTranslations() {
    page.querySelector('#tr-count').textContent = `(${translations.length})`;
    translationsEl.innerHTML = translations.map((t) => {
      const active = t === currentTr;
      return `<button type="button" class="file ${active ? 'current' : ''}" data-tr="${esc(trKey(t))}" data-name="${esc(t.title)}" aria-pressed="${active}" title="${esc(t.title)}">
        <span class="num" aria-hidden="true">${t.type === 'voice' ? '◉' : '▤'}</span>
        <span class="fname">${esc(t.title)}</span>
        <span class="tr-meta">${t.episodes.length} сер.${t.quality ? ` · ${esc(t.quality)}` : ''}</span>
      </button>`;
    }).join('');
    filterTranslations();
  }

  function drawEpisodes() {
    const groups = new Map();
    for (const ep of currentTr.episodes) {
      if (!groups.has(ep.season)) groups.set(ep.season, []);
      groups.get(ep.season).push(ep);
    }
    const manySeasons = groups.size > 1;

    page.querySelector('#episodes-title').textContent = movie ? 'Фильм' : 'Серии';

    page.querySelector('#episodes').innerHTML = [...groups.entries()]
      .map(([season, eps]) => `
        ${manySeasons ? `<div class="season-label">Сезон ${season}</div>` : ''}
        <div class="episodes online-episodes">
          ${eps.map((ep) => {
            const watched = store.isWatched(id, tracked(ep));
            const active = ep.season === currentEp.season && ep.episode === currentEp.episode;
            return `<button type="button" class="ep ${watched ? 'watched' : ''} ${active ? 'current' : ''}"
              data-ep="${ep.season}:${ep.episode}" aria-pressed="${active}" aria-label="${movie ? 'Фильм' : `Серия ${ep.episode}`}${watched ? ', отмечена просмотренной' : ''}" title="${esc(ep.title || '')}">${movie ? '▶' : ep.episode}</button>`;
          }).join('')}
        </div>`)
      .join('');
  }

  function drawBar() {
    const idx = currentTr.episodes.indexOf(currentEp);
    const watched = store.isWatched(id, tracked(currentEp));

    page.querySelector('#ep-label').textContent = movie
      ? 'Фильм'
      : `${currentTr.episodes.some((e) => e.season !== currentEp.season) ? `Сезон ${currentEp.season} · ` : ''}Серия ${currentEp.episode}`;
    page.querySelector('#voice-label').textContent = currentTr.title;
    page.querySelector('#prev').disabled = idx <= 0;
    page.querySelector('#next').disabled = idx >= currentTr.episodes.length - 1;

    const mark = page.querySelector('#mark');
    mark.disabled = !tracked(currentEp);
    mark.textContent = watched ? '✓ Просмотрена' : 'Отметить просмотренной';
    mark.setAttribute('aria-pressed', String(watched));
    mark.classList.toggle('btn-accent', watched);
  }

  // ---------- Переключение ----------
  // ---------- Свой плеер Kodik (без рекламы) ----------
  function kodikShowTools(show) {
    if (kodikTools) kodikTools.hidden = !show;
  }

  function kodikFillQualities() {
    const select = kodikTools && kodikTools.querySelector('[data-kodik-quality]');
    if (!select) return;
    select.innerHTML = kodikQualities.map((quality, index) => `<option value="${index}" ${index === kodikQuality ? 'selected' : ''}>${esc(quality.label)}</option>`).join('');
  }

  function kodikPlayInline(index, autoplay = true) {
    const quality = kodikQualities[index];
    if (!quality) return;
    wantPlayback=autoplay;
    pip.clear();
    kodikQuality = index;
    setPlaybackMode('inline');
    loading.style.display = 'none';
    iframe.hidden = true;
    kodikVideoEl.style.display = '';
    const qualityVersion = requestVersion;
    const generation = ++streamGeneration;
    if (window.videojs) {
      if (!kodikPlayer) {
        kodikPlayer = window.videojs(kodikVideoEl, {
          controls: true, autoplay: false, fluid: false, fill: true,
          ...(phone && window.api?.openDirectVideo ? {controlBar:{fullscreenToggle:false,pictureInPictureToggle:false}, disablePictureInPicture:true} : {}),
          playsinline: true, preload: 'metadata', responsive: false,
        });
      }
      if (kodikPlayer.one) {
        if(streamErrorListener)kodikPlayer.off?.('error',streamErrorListener);
        streamErrorListener=()=>{
          if (!disposed && qualityVersion === requestVersion && generation === streamGeneration && playbackMode === 'inline' && kodikPlayer.error()) {
            const err = kodikPlayer.error();
            inlineFailure(err);
          }
        };
        kodikPlayer.one('error',streamErrorListener);
      }
      bindProgressEvents();
      kodikPlayer.autoplay?.(autoplay);
      kodikPlayer.src({ src: quality.url, type: /\.mp4$/i.test(new URL(quality.url).pathname) ? 'video/mp4' : 'application/x-mpegURL' });
      if (autoplay) kodikPlayer.play()?.catch(() => {});
      else kodikPlayer.pause();
    } else {
      bindProgressEvents();
      kodikVideoEl.onerror = () => {
        if (!disposed && generation === streamGeneration && qualityVersion === requestVersion && playbackMode === 'inline') inlineFailure(kodikVideoEl.error);
      };
      kodikVideoEl.src = quality.url;
      if (autoplay) kodikVideoEl.play().catch(() => {});
    }
    kodikFillQualities();
    if (!detachUpscale) {
      const activeVideo = kodikPlayer?.el?.()?.querySelector('video') || kodikVideoEl;
      detachUpscale = window.TsuzukiUpscale?.attach({video:activeVideo,tools:kodikTools,mobile:true});
    }
    const ep=currentEp,tr=currentTr;
    clearTimeout(cueRetryTimer);
    const updateCues=async(retry=false)=>{
      const rows=await episodeCues(ep,tr);
      if(disposed||qualityVersion!==requestVersion||generation!==streamGeneration||currentEp!==ep||currentTr!==tr)return;
      inlineCues=rows;drawInlineActions();
      if(!retry&&!rows.length&&window.api?.episodeActions&&playbackMode==='inline')
        cueRetryTimer=setTimeout(()=>{if(!disposed&&generation===streamGeneration&&qualityVersion===requestVersion&&playbackMode==='inline')void updateCues(true);},10150);
    };
    void updateCues();
    showTapSeek();
  }

  function inlineFailure(err) {
    const failure = err?.status ? 'HTTP ' + err.status : err;
    const kind = failureKind(failure);
    // WebView may not decode the stream. Offer the native renderer, never
    // auto-launch it or replace a denied/restricted URL with an alternate.
    if (phone && window.api?.openDirectVideo && kind === 'unknown') {
      saveWatchProgress(true);
      setPlaybackMode('native'); kodikShowTools(false);
      nativeSub.textContent = 'Этот поток не открылся в мини-плеере. Открыть на весь экран?';
    } else handleKodikFailure(failure, currentEp.link);
  }
  async function nativeFromPage() {
    if (openingNative || disposed || !['inline','native'].includes(playbackMode)) return;
    const inline = playbackMode === 'inline';
    const version = requestVersion;
    const inlinePlayback = inline && progressLoaded ? currentPlayback() : null;
    const beforeQuality=kodikQuality;
    if (inline) {
      saveWatchProgress(true);
      setPlaybackMode('native');
      kodikShowTools(false);
      if (kodikPlayer) kodikPlayer.pause(); else kodikVideoEl.pause();
    }
    openingNative = true;
    try { await openNative(inlinePlayback ? inlinePlayback.time : undefined); }
    catch (err) {
      if(!disposed&&version===requestVersion)toast('Не удалось открыть плеер: '+(err?.message||err),'error');
    } finally {
      openingNative = false;
      if (inline && !disposed && version === requestVersion && playbackMode === 'native') {
        if(beforeQuality!==kodikQuality){progressLoaded=false;kodikPlayInline(kodikQuality,false);kodikShowTools(true);return;}
        setPlaybackMode('inline'); kodikShowTools(true);
        // Returning from PiP/fullscreen never starts a second audio track.
        if (progressLoaded && Number.isFinite(pendingSeekMs) && pendingSeekMs >= 0 && pendingSeekMs < 1000) {
          const v = ownVideo();
          if (v) { v.currentTime = pendingSeekMs / 1000; pendingSeekMs = null; }
        }
        applyPendingSeek(); drawInlineActions();
      }
    }
  }
  page.querySelector('[data-native-fallback]').onclick = () => kodikFallback(currentEp.link);
  function showRecovery(message, retry) {
    const hint = page.querySelector('[data-kodik-recovery]');
    hint.hidden = false;
    hint.querySelector('[data-kodik-status]').textContent = message;
    hint.querySelector('[data-kodik-retry]').hidden = !retry;
    hint.querySelector('[data-kodik-retry]').textContent = 'Повторить подключение';
    hint.querySelector('[data-kodik-embed]').hidden = !retry;
  }
  function stopWithError(kind) {
    saveWatchProgress(true);
    ++requestVersion;
    setPlaybackMode('error');
    loading.style.display = 'none';
    kodikShowTools(false);
    iframe.hidden = true;
    iframe.removeAttribute('src');
    try { if (kodikPlayer) kodikPlayer.pause(); else kodikVideoEl.pause(); } catch {}
    kodikVideoEl.style.display = 'none';
    showRecovery(kind === 'restricted' ? 'Kodik ограничил показ этой серии.' :
      kind === 'denied' ? 'Kodik отказал в доступе к этой серии.' :
      'Не удалось соединиться с Kodik. Серия и озвучка сохранены.', kind === 'network');
  }
  const retry = page.querySelector('[data-kodik-retry]');
  retry.onclick = () => {
    if (disposed || !page.isConnected || retry.hidden) return;
    if (playbackMode === 'iframe' && !framePlaying) {
      iframe.src = currentEp.link;
      scheduleFrameRetry();
      return;
    }
    if (playbackMode !== 'error') return;
    select(currentTr, currentTr.episodes.indexOf(currentEp));
  };
  page.querySelector('[data-kodik-embed]').onclick = e => {
    if (!disposed && page.isConnected && playbackMode === 'error' && !e.currentTarget.hidden) kodikFallback(currentEp.link);
  };
  function scheduleFrameRetry() {
    clearTimeout(frameRetryTimer);
    framePlaying = false;
    retry.hidden = true;
    frameRetryTimer = setTimeout(() => {
      if (disposed || !page.isConnected || playbackMode !== 'iframe' || framePlaying) return;
      retry.textContent = 'Обновить плеер';
      retry.hidden = false;
    }, 10000);
  }
  function kodikFallback(link) {
    if (playbackMode === 'iframe' && iframe.getAttribute('src') === link) return;
    saveWatchProgress(true);
    detachSeekGestures.reset();
    requestVersion++;
    setPlaybackMode('iframe');
    loading.style.display = 'none';
    kodikShowTools(false);
    try { if (kodikPlayer) kodikPlayer.pause(); else kodikVideoEl.pause(); } catch { /* best effort */ }
    tapSeek?.classList.remove('on');
    if (kodikVideoEl) kodikVideoEl.style.display = 'none';
    iframe.hidden = false;
    iframe.src = link;
    showRecovery('Если видео не запускается в плеере Kodik, выбери другой источник для этого тайтла.', false);
    scheduleFrameRetry();
    // iframe не умеет отдавать позицию — карточка остаётся ручным продолжением.
    if (currentTr && currentEp) {
      store.setOnlineState(id, {
        tr: trKey(currentTr), trTitle: currentTr.title,
        season: currentEp.season, episode: currentEp.episode,
        title: titleOf(anime), poster: anime.poster?.mainUrl || '',
        kind: anime.kind, animeStatus: anime.status,
        episodeKey: watchProgressKey, sourceKey: watchSourceKey, sourceKind: 'kodik-iframe',
      });
    }
  }

  async function openNative(fromInlineMs) {
    const quality = kodikQualities[kodikQuality] || kodikQualities[0];
    if (!quality || !window.api?.openDirectVideo) return;
    const label = `${titleOf(anime)} · ${currentTr.title}${movie ? '' : ' · серия ' + currentEp.episode}`;
    const seq = ++nativeRequest;
    const startVersion = requestVersion;
    const startKey = watchProgressKey;
    const startTr = currentTr;
    const startEp = currentEp;
    const localSaved = getKodikPosition(id, trKey(startTr), startEp.season, startEp.episode);
    const cloudSaved = store.getOnlineState(id);
    const startPosition = Number.isFinite(fromInlineMs) && fromInlineMs >= 0 ? Math.round(fromInlineMs)
      : newestPosition(localSaved,cloudSaved,startKey,makeSourceKey(startTr))?.positionMs ?? 0;

    const nextIndex = startTr.episodes.indexOf(startEp) + 1;
    const candidate = startTr.episodes[nextIndex];
    const canNext = !!(!movie && tracked(startEp) > 0 && candidate?.link && nextIndex > 0 &&
      candidate.season === startEp.season && candidate.episode === startEp.episode + 1);
    const cues = window.api.episodeActions ? await episodeCues(startEp,startTr) : [];
    if (disposed || seq !== nativeRequest || startVersion !== requestVersion || startEp !== currentEp) return;
    const result = await window.api.openDirectVideo(quality.url, {
      canNext, cues:nativeCuts(cues), cueLookup:window.api.episodeActions || window.api.openingActions ? cueLookup():null,
      trackProgress: true,
      positionMs: startPosition,
      title: label,
      qualities: kodikQualities.map(({ label, url }) => ({ label, url })),
    });
    // Поздний ответ от старого запуска/серии/озвучки не должен менять позицию и UI.
    if (disposed || seq !== nativeRequest || startVersion !== requestVersion || startKey !== watchProgressKey
      || startTr !== currentTr || startEp !== currentEp || playbackMode !== 'native' || !result) return;
    const resultDuration = Number(result.durationMs);
    const resultPosition = Number(result.positionMs);
    if (resultDuration > 0 && Number.isFinite(resultPosition) && resultPosition >= 0 && !(result.error && resultPosition === 0)) {
      const now = new Date().toISOString();
      const position = Math.min(resultPosition, resultDuration);
      saveKodikPosition(id, trKey(currentTr), currentTr.title, currentEp.season, currentEp.episode, position, resultDuration);
      store.setOnlineState(id, {
        tr: trKey(currentTr), trTitle: currentTr.title,
        season: currentEp.season, episode: currentEp.episode,
        title: titleOf(anime), poster: anime.poster?.mainUrl || '',
        kind: anime.kind, animeStatus: anime.status,
        episodeKey: watchProgressKey, sourceKey: watchSourceKey, sourceKind: 'kodik',
        positionMs: position, durationMs: resultDuration, progressAt: now,
      });
      pendingSeekMs = position;
      drawResumeBar();
    }
    if (result.nextEpisode === true && !result.error && canNext && startTr.episodes[nextIndex] === candidate) {
      go(1);
      return;
    }
    if(!result.error&&typeof result.qualityLabel==='string'){
      const matches=kodikQualities.reduce((a,q,i)=>q.label===result.qualityLabel?[...a,i]:a,[]);
      if(matches.length===1)kodikQuality=matches[0];
    }
    if (result.error) handleKodikFailure(result.error, currentEp.link);
  }

  page.querySelectorAll('[data-act="resume"]').forEach((button) => button.addEventListener('click', async () => {
    const savedCurrent = currentLocalPosition();
    if (!savedCurrent || !(Number(savedCurrent.positionMs) > 1000)) return;
    if (playbackMode === 'native') {
      await nativeFromPage();
      return;
    }
    pendingSeekMs = Number(savedCurrent.positionMs);
    progressStarted = true;
    if (playbackMode === 'inline') {
      applyPendingSeek();
      try {
        if (kodikPlayer?.play) await kodikPlayer.play();
        else await kodikVideoEl.play();
      } catch { /* автовоспроизведение может требовать жест */ }
    }
  }));

  function handleKodikFailure(err, link) {
    const kind = failureKind(err);
    if (kind === 'unknown') kodikFallback(link);
    else stopWithError(kind);
  }

  async function loadKodikAdFree(link, version) {
    if (disposed || version !== requestVersion) return;
    // Other approved hosts are provider-selected embed URLs. The legacy native
    // stream bridge targets kodikplayer.com; do not send these links through it.
    if (!window.api?.kodikVideo || new URL(link).hostname !== 'kodikplayer.com') return kodikFallback(link);
    loading.style.display = 'flex';
    kodikShowTools(false);
    try {
      const data = await within(window.api.kodikVideo(link));
      if (disposed || !page.isConnected || version !== requestVersion) return;
      if (!data || !Array.isArray(data.qualities) || !data.qualities.length) throw new Error('Kodik не отдал ссылки');
      kodikQualities = data.qualities.filter(q=>q && typeof q.url === 'string' && /^https:\/\//i.test(q.url));
      if (!kodikQualities.length) throw new Error('Нет HTTPS-потоков');
      const preferred = kodikQualities.findIndex(q => /^720p?$/i.test(String(q.label).trim()));
      kodikQuality = preferred < 0 ? 0 : preferred;
      if (!phone && window.api.manualInstall && window.api.openDirectVideo) {
        setPlaybackMode('native');
        loading.style.display = 'none';
        tapSeek?.classList.remove('on');
        await openNative();
        return;
      }
      kodikPlayInline(kodikQuality);
      if (version === requestVersion) kodikShowTools(true);
    } catch (err) {
      if (disposed || !page.isConnected || version !== requestVersion) return;
      handleKodikFailure(err, link);
    }
  }

  let activeDownload;
  async function kodikDownload() {
    const quality = kodikQualities[kodikQuality] || kodikQualities[0];
    if (!quality || !(window.api && window.api.downloadHls)) return toast('Скачивание недоступно', 'error');
    if(disposed || activeDownload || playbackMode!=='inline')return;
    const button=page.querySelector('[data-kodik-download]'), status=page.querySelector('#kodik-download-status');
    const downloadId=globalThis.crypto?.randomUUID?.()||`download-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const version=requestVersion, operation={id:downloadId,off:null};
    const current=()=>!disposed&&page.isConnected&&version===requestVersion&&activeDownload===operation;
    activeDownload=operation;
    if(button)button.disabled=true;
    if(status)status.textContent='Скачивание…';
    try {
      operation.off=window.api.onDownloadProgress?.(progress=>{
        if(!current()||progress?.downloadId!==downloadId||!status)return;
        if(progress.phase==='progress'&&progress.total>0)status.textContent=`Скачиваю: ${Math.round((progress.done/progress.total)*100)}%`;
      });
      const suffix=movie?'':` - серия ${currentEp.episode}`;
      const trTitle=currentTr?' ['+currentTr.title+']':'';
      const res=await window.api.downloadHls({url:quality.url,quality:quality.label,
        suggested:`${titleOf(anime)}${suffix}${trTitle}`,downloadId});
      if(!disposed&&res&&!res.canceled)toast('Скачано: '+res.path,'ok');
      if(current()&&status)status.textContent=res?.canceled?'':res?'Скачано: '+res.path:'';
    } catch(err) {
      if(!disposed)toast('Не удалось скачать: '+(err?.message||err),'error');
      if(current()&&status)status.textContent='';
    } finally {
      operation.off?.();operation.off=null;
      if(activeDownload===operation){activeDownload=null;if(!disposed&&button)button.disabled=false;
        if(version!==requestVersion&&!disposed&&status)status.textContent='';}
    }
  }
  function select(tr, index) {
    saveWatchProgress(true);
    detachSeekGestures.reset();
    clearTimeout(cueRetryTimer);
    const version = ++requestVersion;
    const downloadStatus=page.querySelector('#kodik-download-status');
    if(downloadStatus)downloadStatus.textContent=activeDownload?'Скачивается другая серия…':'';
    const restoreTranslation = translationsEl.contains(document.activeElement);
    const restoreEpisode = episodesEl.contains(document.activeElement);
    setPlaybackMode('loading');
    try { if (kodikPlayer) kodikPlayer.pause(); else kodikVideoEl.pause(); } catch { /* best effort */ }
    iframe.hidden = true;
    if (iframe.getAttribute('src')) iframe.removeAttribute('src');
    tapSeek?.classList.remove('on');
    kodikQualities = [];
    inlineCues = [];
    currentTr = tr;
    currentEp = tr.episodes[Math.max(0, Math.min(index, tr.episodes.length - 1))];
    myOpening=readMyOpening(opKey());resetEditor();
    watchProgressKey = makeProgressKey(tr, currentEp);
    watchSourceKey = makeSourceKey(tr);
    const saved = store.getOnlineState(id);
    const sameEpisode = saved && saved.episodeKey === watchProgressKey && saved.sourceKey === watchSourceKey;
    const localSaved = newestPosition(getKodikPosition(id, trKey(tr), currentEp.season, currentEp.episode),saved,watchProgressKey,watchSourceKey);
    const savedPosition = localSaved?.positionMs
      ?? (sameEpisode && Number.isFinite(Number(saved.positionMs)) ? Number(saved.positionMs) : null);
    pendingSeekMs = Number(savedPosition) > 1000 ? Number(savedPosition) : null;
    userSeeked = false;
    progressStarted = false;
    progressLoaded = false;

    // Запоминаем выбор: при следующем входе откроется эта же озвучка и серия
    store.setOnlineState(id, {
      tr: trKey(tr),
      trTitle: tr.title,
      season: currentEp.season,
      episode: currentEp.episode,
      title: titleOf(anime),
      poster: anime.poster?.mainUrl || '',
      kind: anime.kind,
      animeStatus: anime.status,
      episodeKey: watchProgressKey,
      sourceKey: watchSourceKey,
      sourceKind: 'kodik',
      positionMs: savedPosition,
      durationMs: localSaved?.durationMs || (sameEpisode ? saved.durationMs : null),
      progressAt: localSaved ? new Date(localSaved.updatedAt).toISOString() : (sameEpisode ? saved.progressAt : new Date().toISOString()),
    });

    loading.style.display = 'flex';
    loadKodikAdFree(currentEp.link, version);
    history.replaceState(null, '', `#/watch/${encodeURIComponent(id)}/${encodeURIComponent(trKey(tr))}/${currentEp.season}/${currentEp.episode}`);

    drawTranslations();
    drawEpisodes();
    drawBar();
    drawResumeBar();
    if (restoreTranslation && !phone) translationsEl.querySelector('.current:not([hidden])')?.focus({ preventScroll: true });
    if (restoreEpisode && !phone) episodesEl.querySelector('.current')?.focus({ preventScroll: true });
    if (!phone) page.querySelector('.file.current:not([hidden])')?.scrollIntoView({ block: 'nearest' });

    // ДОБАВЛЕНО В 1.6.3: статус в Discord — название и «Серия N из M»
    presenceStart = Date.now();
    setPlaying(movie
      ? { title: titleOf(anime), episode: 0, total: 0, startedAt: presenceStart }
      : { title: titleOf(anime), episode: currentEp.episode, total: anime.episodes || 0, startedAt: presenceStart });
  }

  function go(delta) {
    if (disposed || playbackMode==='loading') return;
    const idx = currentTr.episodes.indexOf(currentEp);
    const next = idx + delta;
    if (next < 0 || next >= currentTr.episodes.length) return;

    // «Следующая» — значит текущую досмотрели: отмечаем её в трекере
    if (delta > 0 && !store.isWatched(id, tracked(currentEp))) {
      store.setEpisodeWatched(anime, tracked(currentEp), true);
      toast(`${currentEp.episode} серия отмечена просмотренной`, 'ok');
    }
    select(currentTr, next);
  }

  // ---------- События ----------
  const finished = () => {
    if (!page.isConnected || !tracked(currentEp)) return;
    store.setEpisodeWatched(anime, tracked(currentEp));
    drawEpisodes();
    drawBar();
  };
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('tsuzuki-player-ended') : null;
  if (channel) channel.onmessage = event => {
    if (event.data === iframe.src) finished();
  };
  const onPlayback = event => {
    if (!page.isConnected || playbackMode !== 'iframe' || !iframe.getAttribute('src') || !tracked(currentEp) || event.source !== iframe.contentWindow || event.origin !== new URL(iframe.src).origin) return;
    if (event.data?.key === 'kodik_player_play') { framePlaying = true; clearTimeout(frameRetryTimer); retry.hidden = true; }
    if (event.data?.key === 'kodik_player_video_ended') finished();
  };
  window.addEventListener('message', onPlayback);
  iframe.addEventListener('load', () => {
    if (iframe.src && iframe.src !== 'about:blank') loading.style.display = 'none';
  });

  page.querySelector('#translations').addEventListener('click', (e) => {
    const row = e.target.closest('[data-tr]');
    if (!row) return;
    const tr = translations.find((t) => trKey(t) === row.dataset.tr);
    if (!tr || tr === currentTr) return;
    noteVoiceUsage(tr.title);

    // при смене озвучки пытаемся остаться на той же серии
    const same = tr.episodes.findIndex((ep) => ep.season === currentEp.season && ep.episode === currentEp.episode);
    select(tr, same >= 0 ? same : 0);
    phoneMode('ep'); // шторка: после выбора озвучки показываем серии
    if (phone) page.querySelector('.sheet-tab[data-tab="ep"]')?.focus({ preventScroll: true });
  });

  page.querySelector('#episodes').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-ep]');
    if (!btn) return;
    const [season, episode] = btn.dataset.ep.split(':').map(Number);
    const idx = currentTr.episodes.findIndex((ep) => ep.season === season && ep.episode === episode);
    if (idx >= 0) select(currentTr, idx);
    if (phone) closeSheet(); // выбрали серию — шторку закрываем
  });

  page.querySelector('[data-act="prev"]').addEventListener('click', () => go(-1));
  page.querySelector('[data-act="next"]').addEventListener('click', () => go(1));
  page.querySelector('[data-act="mark"]').addEventListener('click', () => {
    store.toggleEpisode(anime, tracked(currentEp));
    drawEpisodes();
    drawBar();
  });
  page.querySelectorAll('[data-act="external"]').forEach((btn) => btn.addEventListener('click', async () => {
    try {
      if (playbackMode === 'native' || (playbackMode === 'inline' && phone && window.api?.openDirectVideo)) await nativeFromPage();
      else if (playbackMode === 'iframe' && window.api?.openPlayer && iframe.getAttribute('src')) await window.api.openPlayer(iframe.src, titleOf(anime));
      else if (playbackMode === 'inline' && kodikPlayer?.requestFullscreen) kodikPlayer.requestFullscreen();
      else if (onlinePlayer.requestFullscreen) await onlinePlayer.requestFullscreen();
    } catch {
      toast('Не удалось открыть плеер. Попробуй ещё раз или выбери другой источник.', 'error');
    }
  }));
  search.addEventListener('input', filterTranslations);
  function closeOnEscape(event) {
    if (event.key === 'Escape' && page.classList.contains('sheet-open')) {
      event.preventDefault();
      event.stopImmediatePropagation();
      closeSheet();
    }
  }
  if (phone) {
    openers.forEach((btn) => btn.addEventListener('click', () => openSheet(btn.dataset.act === 'open-ep' ? 'ep' : 'tr', btn)));
    page.querySelectorAll('[data-act="close-sheet"]').forEach((btn) => btn.addEventListener('click', closeSheet));
    page.querySelectorAll('.sheet-tab').forEach((btn) => btn.addEventListener('click', () => phoneMode(btn.dataset.tab)));
    document.addEventListener('keydown', closeOnEscape, true);
    phoneMode('tr');
  }

  // ---------- Старт ----------
  const startIndex = Math.max(0, currentTr.episodes.indexOf(currentEp));
  select(currentTr, startIndex);

  return () => {
    theatreStage?.destroy();
    introAssist.stop();
    saveWatchProgress(true);
    disposed = true;
    leaveUpscale();
    activeDownload?.off?.(); if(activeDownload)activeDownload.off=null;
    pip.destroy();clearTimeout(cueRetryTimer);
    clearTimeout(frameRetryTimer);
    requestVersion++;
    if (phone) document.removeEventListener('keydown', closeOnEscape, true);
    window.removeEventListener('beforeunload', saveOnLeave);
    detachKeys();
    detachSeekGestures();
    clearTimeout(tapSeekTimer);
    channel?.close();
    window.removeEventListener('message', onPlayback);
    iframe.src = 'about:blank';
    try { if (kodikPlayer) kodikPlayer.dispose(); else {kodikVideoEl.pause();kodikVideoEl.removeAttribute('src');kodikVideoEl.load?.();} } catch { /* already stopped */ }
    setPlaying(null); // ДОБАВЛЕНО В 1.6.3: убираем статус при уходе с страницы
  };
}

function errorHtml(id, message) {
  const noToken = /не задан токен|нет рабочих публичных токенов|список публичных токенов/i.test(message || '');
  const badToken = /неверный токен/i.test(message || '');
  const tokenIssue = noToken || badToken;
  const kind = failureKind(message);
  const detail = kind === 'restricted' ? 'Kodik ограничил доступ к этому видео.' :
    kind === 'denied' ? 'Kodik отклонил запрос.' :
    kind === 'network' ? 'Не удалось соединиться с Kodik.' : 'Список озвучек сейчас недоступен.';

  return `<div class="empty">
    <div class="empty-big">${tokenIssue ? '🔑' : '⚠'}</div>
    ${badToken
      ? `Kodik не принял токен. Проверь его в «Настройках».`
      : noToken
        ? `Для онлайн-просмотра нужен токен Kodik API.<br>
           <span class="faint">Вставь свой токен в «Настройках».<br>
           Также можно задать переменную окружения KODIK_TOKEN.</span>`
        : `${detail}`}
    <br><br>
    ${tokenIssue ? '<a class="btn btn-accent" href="#/settings">Открыть настройки</a>' : kind === 'network' ? '<button type="button" class="btn btn-accent" data-kodik-search-retry>Повторить подключение</button>' : ''}
    <a class="btn" href="#/streams/${esc(id)}">Другие плееры</a>
      <a class="btn btn-ghost" href="#/anime/${esc(id)}" data-back-title="${esc(id)}">Назад к тайтлу</a>
  </div>`;
}
