// ============================================================
//  ОНЛАЙН-ПРОСМОТР (Kodik).
//  Плеер Kodik открывается в iframe прямо в приложении.
//  Слева — плеер, справа — выбор озвучки и серии.
//
//  Адрес: #/watch/<id Shikimori>/<озвучка>/<сезон>/<серия>
// ============================================================

import { getAnime } from '../api/shikimori.js';
import { loadKodik, kodikError } from '../api/kodik.js';
import * as store from '../store.js';
import { esc, titleOf, toast, plural, airedEpisodes, attachSeekGestures } from '../utils.js';
import { animeFromEntry } from './anime.js';
import { setPlaying } from '../api/presence.js'; // ДОБАВЛЕНО В 1.6.3: статус в Discord при онлайн-просмотре

// Кеш ответов Kodik: id тайтла + токен → список озвучек
const cache = new Map();
const VOICE_USAGE_KEY = 'tsuzuki.kodik.voice-usage.v1';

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
      root.innerHTML = `<div class="empty"><div class="empty-big">⚠</div>Не удалось загрузить тайтл:<br>
        <span class="faint">${esc(err.message)}</span><br><br>
        <a class="btn btn-ghost" href="#/anime/${esc(id)}">Назад</a></div>`;
      return;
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
      <a class="btn btn-ghost" href="#/anime/${esc(id)}">Назад к тайтлу</a></div>`;
    return;
  }

  const token = store.getPrefs().kodikToken || '';
  const title = titleOf(anime);
  const cacheKey = `${id}:${token}:${title}`;
  let translations = cache.get(cacheKey);

  if (!translations) {
    try {
      translations = await loadKodik(id, token, title);
      cache.set(cacheKey, translations);
    } catch (err) {
      root.innerHTML = errorHtml(id, kodikError(err));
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
      <a class="btn btn-ghost" href="#/anime/${esc(id)}">Назад к тайтлу</a></div>`;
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
  let autoMapped = false; // удалось ли честно сопоставить номер с серией озвучки

  if (String(seasonParam) === 'auto' && epParam) {
    // Клик по серии на странице тайтла: плеер сам сопоставляет плоский номер
    // Shikimori с сезоном/серией Kodik. Сезон 0 (спешлы/бонусы) в нумерацию
    // Shikimori не входит, поэтому считаем по основным сезонам (1, 2, ...).
    autoEpisode = Number(epParam) || null;
    if (autoEpisode) {
      const found = currentTr.episodes.find(e => tracked(e) === autoEpisode);
      if (found) {
        currentEp = found;
        autoMapped = true;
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

  // Отмечаем ту серию, которую реально нашли. Только при честном сопоставлении
  // по плоскому номеру, иначе можно отметить не то.
  if (autoEpisode && autoMapped && !store.isWatched(id, autoEpisode)) {
    store.setEpisodeWatched(anime, autoEpisode, true);
  }

  const movie = anime.kind === 'movie' || currentTr.episodes.length === 1 && anime.kind !== 'tv';
  let presenceStart = Date.now(); // ДОБАВЛЕНО В 1.6.3: сколько смотрим в Discord

  // ---------- Разметка ----------
  // ДОБАВЛЕНО В 1.8.0: телефонная версия — озвучки и серии открываются
  // нижней шторкой (как в Anixart/AnimeOn), а не тесной колонкой справа.
  const phone = window.__deviceType === 'phone';
  root.innerHTML = `
    <div class="player-page">
      <div class="player-main">
        <div class="player-top">
          <a class="btn btn-sm btn-ghost" href="#/anime/${esc(id)}">← К тайтлу</a>
          <a class="t ttl" href="#/anime/${esc(id)}" title="Открыть страницу тайтла">${esc(titleOf(anime))}</a>
          <span class="grow"></span>
          ${phone ? '<button class="chip" data-act="open-tr">🎙 Озвучки</button><button class="chip" data-act="open-ep">▤ Серии</button>' : ''}
          ${window.api && window.api.openPlayer ? `<button class="btn btn-sm btn-ghost" data-act="external">${window.api.manualInstall ? 'Плеер на весь экран ↗' : 'Открыть в окне ↗'}</button>` : ''}
        </div>

        <div class="online-player">
          <div class="online-loading" id="loading"><div class="spinner"></div></div>
          <video id="kodik-video" class="video-js vjs-default-skin" controls playsinline></video>
          <iframe id="kodik" title="Kodik" allowfullscreen hidden
                  allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
                  referrerpolicy="no-referrer"></iframe>
          <div class="tap-seek" id="kodik-tap-seek" aria-hidden="true">
            <button type="button" data-overlay-seek="-10" aria-label="Назад на 10 секунд">−10 с</button>
            <button type="button" data-overlay-seek="10" aria-label="Вперёд на 10 секунд">+10 с</button>
          </div>
        </div>
        <div class="kodik-tools" id="kodik-tools" hidden>
          <select class="select" data-kodik-quality title="Качество"></select>
          <button class="btn btn-sm btn-accent" data-kodik-download>⤓ Скачать</button>
          <button class="btn btn-sm btn-ghost" data-kodik-fallback title="Запасной вариант через плеер Kodik">Через Kodik</button>
          <span class="faint grow" id="kodik-download-status"></span>
        </div>
        <p class="gesture-hint">Двойной тап по видео: слева −10 с, справа +10 с, по центру — пауза</p>

        <div class="player-bar">
          <button class="btn btn-sm" id="prev" data-act="prev">⏮ Пред.</button>
          <button class="btn btn-sm" id="next" data-act="next">След. ⏭</button>
          <button class="btn btn-sm" id="mark" data-act="mark"></button>
          <span class="grow"></span>
          <span class="faint" id="ep-label"></span>
        </div>
      </div>

      <aside class="player-side">
        ${phone ? `<div class="sheet-grip"></div>
        <div class="sheet-head">
          <div class="sheet-tabs"><button class="sheet-tab on" data-tab="tr">Озвучки <span class="faint" id="tr-count"></span></button><button class="sheet-tab" data-tab="ep">Серии</button></div>
          <button class="sheet-close" data-act="close-sheet" aria-label="Закрыть">✕</button>
        </div>
        <input class="input sheet-search" id="tr-search" type="search" placeholder="Поиск озвучки">` : `<h3>Озвучки <span class="faint" id="tr-count"></span></h3>`}
        <div id="translations"></div>
        <h3 id="episodes-title">Серии</h3>
        <div id="episodes"></div>
        ${phone ? '<div class="sheet-foot"><button class="btn btn-accent" data-act="external">▶ Плеер на весь экран ↗</button></div>' : ''}
      </aside>
    </div>`;

  const page = root.querySelector('.player-page');
  const iframe = page.querySelector('#kodik');
  const loading = page.querySelector('#loading');
  // ДОБАВЛЕНО В 1.9.0: свой плеер Kodik — без рекламы, со скачиванием
  const kodikVideoEl = page.querySelector('#kodik-video');
  const onlinePlayer = page.querySelector('.online-player');
  const tapSeek = page.querySelector('#kodik-tap-seek');
  const kodikTools = page.querySelector('#kodik-tools');
  let kodikPlayer = null;
  let kodikQualities = [];
  let kodikQuality = 0;
  let tapSeekTimer = null;
  const seekBy = (delta) => {
    const clamp = (value) => Math.max(0, Number(value) || 0);
    if (kodikPlayer) kodikPlayer.currentTime(clamp(kodikPlayer.currentTime() + delta));
    else kodikVideoEl.currentTime = clamp(kodikVideoEl.currentTime + delta);
    showTapSeek();
  };
  const showTapSeek = () => {
    if (!tapSeek || iframe && !iframe.hidden) return;
    tapSeek.classList.add('on');
    clearTimeout(tapSeekTimer);
    tapSeekTimer = setTimeout(() => tapSeek.classList.remove('on'), 2200);
  };
  // ИЗМЕНЕНО: двойной тап по видео — ±10 секунд; кнопки живут поверх плеера.
  const detachSeekGestures = attachSeekGestures(onlinePlayer || kodikVideoEl, {
    getTime: () => (kodikPlayer ? kodikPlayer.currentTime() : kodikVideoEl.currentTime),
    setTime: (value) => {
      if (kodikPlayer) kodikPlayer.currentTime(value);
      else kodikVideoEl.currentTime = value;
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
  setTimeout(showTapSeek, 900);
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
    if (!currentTr || !currentEp) return;
    if (!progressLoaded && !userSeeked) return;
    if (iframe && !iframe.hidden) return; // iframe ничего не отдаёт — оставляем ручное продолжение
    const playback = currentPlayback();
    if (!playback) return;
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
    lastProgressSave = Date.now();
  }

  function applyPendingSeek() {
    if (!Number.isFinite(pendingSeekMs) || pendingSeekMs < 1000) return;
    const seconds = pendingSeekMs / 1000;
    try {
      if (kodikPlayer) kodikPlayer.currentTime(seconds);
      else kodikVideoEl.currentTime = seconds;
      progressStarted = true;
    } catch { /* источник может быть ещё не готов */ }
    pendingSeekMs = null;
  }

  function bindProgressEvents() {
    if (progressEventsBound) return;
    progressEventsBound = true;
    const media = kodikPlayer || kodikVideoEl;
    if (!media) return;
    const on = (name, fn) => media.on ? media.on(name, fn) : media.addEventListener(name, fn);
    on('loadedmetadata', () => {
      progressLoaded = true;
      setTimeout(applyPendingSeek, 0);
      setTimeout(applyPendingSeek, 250);
    });
    on('timeupdate', () => {
      if (Date.now() - lastProgressSave >= 3000) saveWatchProgress();
    });
    on('pause', () => saveWatchProgress(true));
    on('seeked', () => { userSeeked = true; saveWatchProgress(true); });
    on('ended', () => saveWatchProgress(true));
  }
  const saveOnLeave = () => saveWatchProgress(true);
  window.addEventListener('beforeunload', saveOnLeave);


  // ДОБАВЛЕНО В 1.8.0: шторка «Озвучки/Серии» на телефоне
  const phoneMode = (mode) => {
    if (!phone) return;
    const side = page.querySelector('.player-side');
    if (!side) return;
    side.classList.toggle('mode-tr', mode === 'tr');
    side.classList.toggle('mode-ep', mode === 'ep');
    page.querySelectorAll('.sheet-tab').forEach((b) => b.classList.toggle('on', b.dataset.tab === mode));
  };
  const closeSheet = () => page.classList.remove('sheet-open');

  // ДОБАВЛЕНО В 1.9.0: обработчики своего плеера Kodik
  if (kodikTools) {
    kodikTools.querySelector('[data-kodik-fallback]')?.addEventListener('click', () => kodikFallback(currentEp.link));
    kodikTools.querySelectorAll('[data-kodik-seek]').forEach((button) => {
      button.addEventListener('click', () => {
        const delta = Number(button.dataset.kodikSeek) || 0;
        if (kodikPlayer) kodikPlayer.currentTime(Math.max(0, kodikPlayer.currentTime() + delta));
        else if (kodikVideoEl) kodikVideoEl.currentTime = Math.max(0, kodikVideoEl.currentTime + delta);
      });
    });
    kodikTools.querySelector('[data-kodik-quality]')?.addEventListener('change', (event) => {
      kodikPlayInline(Number(event.target.value) || 0);
    });
    kodikTools.querySelector('[data-kodik-download]')?.addEventListener('click', () => kodikDownload());
  }

  // ---------- Отрисовка ----------
  function drawTranslations() {
    page.querySelector('#tr-count').textContent = `(${translations.length})`;
    page.querySelector('#translations').innerHTML = translations
      .map((t) => {
        const active = t === currentTr;
        return `<div class="file ${active ? 'current' : ''}" data-tr="${esc(trKey(t))}" title="${esc(t.title)}">
          <span class="num">${t.type === 'voice' ? '🎙' : '💬'}</span>
          <span class="fname">${esc(t.title)}</span>
          <span class="tr-meta">${t.episodes.length} ${plural(t.episodes.length, ['сер.', 'сер.', 'сер.'])}${t.quality ? ` · ${esc(t.quality)}` : ''}</span>
        </div>`;
      })
      .join('');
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
            return `<button class="ep ${watched ? 'watched' : ''} ${active ? 'current' : ''}"
              data-ep="${ep.season}:${ep.episode}" title="${esc(ep.title || '')}">${movie ? '▶' : ep.episode}</button>`;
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
    page.querySelector('#prev').disabled = idx <= 0;
    page.querySelector('#next').disabled = idx >= currentTr.episodes.length - 1;

    const mark = page.querySelector('#mark');
    mark.disabled = !tracked(currentEp);
    mark.textContent = watched ? '✓ Просмотрена' : 'Отметить просмотренной';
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

  function kodikPlayInline(index) {
    const quality = kodikQualities[index];
    if (!quality) return;
    kodikQuality = index;
    loading.style.display = 'none';
    iframe.hidden = true;
    kodikVideoEl.style.display = '';
    if (window.videojs) {
      if (!kodikPlayer) {
        kodikPlayer = window.videojs(kodikVideoEl, {
          controls: true, autoplay: true, fluid: false, fill: true,
          playsinline: true, preload: 'metadata', responsive: false,
        });
      }
      kodikPlayer.src({ src: quality.url, type: 'application/x-mpegURL' });
      kodikPlayer.play()?.catch(() => {});
    } else {
      kodikVideoEl.src = quality.url;
      kodikVideoEl.play().catch(() => {});
    }
    kodikFillQualities();
    bindProgressEvents();
    setTimeout(applyPendingSeek, 100);
    showTapSeek();
  }

  function kodikFallback(link) {
    loading.style.display = 'none';
    kodikShowTools(false);
    tapSeek?.classList.remove('on');
    if (kodikVideoEl) kodikVideoEl.style.display = 'none';
    iframe.hidden = false;
    iframe.src = link;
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

  async function loadKodikAdFree(link) {
    if (!(window.api && window.api.kodikVideo)) return kodikFallback(link);
    loading.style.display = 'flex';
    kodikShowTools(false);
    try {
      const data = await window.api.kodikVideo(link);
      if (!data || !Array.isArray(data.qualities) || !data.qualities.length) throw new Error('Kodik не отдал ссылки');
      kodikQualities = data.qualities;
      kodikQuality = 0;
      if (window.api.manualInstall && window.api.openDirectVideo) {
        // Android: наш ExoPlayer — без рекламы, со скачиванием
        loading.style.display = 'none';
        const label = `${titleOf(anime)}${currentTr ? ' · ' + currentTr.title : ''}${movie ? '' : ' · серия ' + currentEp.episode}`;
        window.api.openDirectVideo(kodikQualities[0].url, {
          title: label,
          qualities: kodikQualities.map((quality) => ({ label: quality.label, url: quality.url })),
        });
        return;
      }
      kodikPlayInline(0);
      kodikShowTools(true);
    } catch (err) {
      kodikFallback(link);
      toast('Без рекламы не получилось: ' + (err && err.message ? err.message : err), 'error');
    }
  }

  async function kodikDownload() {
    const quality = kodikQualities[kodikQuality] || kodikQualities[0];
    if (!quality || !(window.api && window.api.downloadHls)) return toast('Скачивание недоступно', 'error');
    const status = page.querySelector('#kodik-download-status');
    if (status) status.textContent = 'Скачивание…';
    const off = window.api.onDownloadProgress
      ? window.api.onDownloadProgress((progress) => {
        if (!status) return;
        if (progress.phase === 'progress') status.textContent = `Скачиваю: ${Math.round((progress.done / progress.total) * 100)}%`;
        if (progress.phase === 'done') status.textContent = 'Скачано: ' + progress.file;
      })
      : null;
    try {
      const suffix = movie ? '' : ` - серия ${currentEp.episode}`;
      const trTitle = currentTr ? ' [' + currentTr.title + ']' : '';
      const res = await window.api.downloadHls({
        url: quality.url,
        quality: quality.label,
        suggested: `${titleOf(anime)}${suffix}${trTitle}`,
      });
      if (res && res.canceled) { if (status) status.textContent = ''; }
      else if (res) toast('Скачано: ' + res.path, 'ok');
    } catch (err) {
      if (status) status.textContent = '';
      toast('Не удалось скачать: ' + (err && err.message ? err.message : err), 'error');
    } finally {
      if (off) off();
    }
  }
  function select(tr, index) {
    currentTr = tr;
    currentEp = tr.episodes[Math.max(0, Math.min(index, tr.episodes.length - 1))];
    watchProgressKey = makeProgressKey(tr, currentEp);
    watchSourceKey = makeSourceKey(tr);
    const saved = store.getOnlineState(id);
    const sameEpisode = saved && saved.episodeKey === watchProgressKey && saved.sourceKey === watchSourceKey;
    pendingSeekMs = sameEpisode && Number.isFinite(Number(saved.positionMs)) && Number(saved.positionMs) > 1000
      ? Number(saved.positionMs) : null;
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
      positionMs: sameEpisode ? saved.positionMs : null,
      durationMs: sameEpisode ? saved.durationMs : null,
      progressAt: sameEpisode ? saved.progressAt : new Date().toISOString(),
    });

    loading.style.display = 'flex';
    loadKodikAdFree(currentEp.link);
    history.replaceState(null, '', `#/watch/${encodeURIComponent(id)}/${encodeURIComponent(trKey(tr))}/${currentEp.season}/${currentEp.episode}`);

    drawTranslations();
    drawEpisodes();
    drawBar();
    page.querySelector('.file.current')?.scrollIntoView({ block: 'nearest' });

    // ДОБАВЛЕНО В 1.6.3: статус в Discord — название и «Серия N из M»
    presenceStart = Date.now();
    setPlaying(movie
      ? { title: titleOf(anime), episode: 0, total: 0, startedAt: presenceStart }
      : { title: titleOf(anime), episode: currentEp.episode, total: anime.episodes || 0, startedAt: presenceStart });
  }

  function go(delta) {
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
    if (!page.isConnected || !tracked(currentEp) || event.source !== iframe.contentWindow || event.origin !== new URL(iframe.src).origin) return;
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
  page.querySelectorAll('[data-act="external"]').forEach((btn) => btn.addEventListener('click', () => {
    // ДОБАВЛЕНО В 1.6.4: на Android отдельного окна плеера нет — кнопка скрыта
    // Прямую ссылку Kodik открывать в окне нельзя (404), поэтому открываем
    // локальную обёртку с тем же iframe — см. src/renderer/player-window.html
    if (iframe.src) window.api.openPlayer(iframe.src, titleOf(anime));
  }));

  // ДОБАВЛЕНО В 1.8.0: телефонная шторка (открытие, вкладки, поиск озвучки)
  if (phone) {
    page.querySelector('[data-act="open-tr"]')?.addEventListener('click', () => { page.classList.add('sheet-open'); phoneMode('tr'); });
    page.querySelector('[data-act="open-ep"]')?.addEventListener('click', () => { page.classList.add('sheet-open'); phoneMode('ep'); });
    page.querySelectorAll('[data-act="close-sheet"]').forEach((btn) => btn.addEventListener('click', closeSheet));
    page.querySelectorAll('.sheet-tab').forEach((btn) => btn.addEventListener('click', () => phoneMode(btn.dataset.tab)));
    page.querySelector('#tr-search')?.addEventListener('input', (event) => {
      const query = event.target.value.trim().toLowerCase();
      page.querySelectorAll('#translations .file').forEach((row) => {
        row.hidden = !!query && !row.textContent.toLowerCase().includes(query);
      });
    });
    phoneMode('tr');
  }

  // ---------- Старт ----------
  const startIndex = Math.max(0, currentTr.episodes.indexOf(currentEp));
  select(currentTr, startIndex);

  return () => {
    saveWatchProgress(true);
    window.removeEventListener('beforeunload', saveOnLeave);
    detachSeekGestures();
    clearTimeout(tapSeekTimer);
    channel?.close();
    window.removeEventListener('message', onPlayback);
    iframe.src = 'about:blank';
    setPlaying(null); // ДОБАВЛЕНО В 1.6.3: убираем статус при уходе с страницы
  };
}

function errorHtml(id, message) {
  const noToken = /не задан токен|нет рабочих публичных токенов|список публичных токенов/i.test(message || '');
  const badToken = /неверный токен/i.test(message || '');
  const tokenIssue = noToken || badToken;

  return `<div class="empty">
    <div class="empty-big">${tokenIssue ? '🔑' : '⚠'}</div>
    ${badToken
      ? `Kodik не принял токен. Проверь его в «Настройках».`
      : noToken
        ? `Для онлайн-просмотра нужен токен Kodik API.<br>
           <span class="faint">Вставь свой токен в «Настройках».<br>
           Также можно задать переменную окружения KODIK_TOKEN.</span>`
        : `Не удалось загрузить Kodik:<br><span class="faint">${esc(message)}</span>`}
    <br><br>
    <a class="btn btn-accent" href="#/settings">Открыть настройки</a>
    <a class="btn" href="#/streams/${esc(id)}">Другие плееры</a>
      <a class="btn btn-ghost" href="#/anime/${esc(id)}">Назад к тайтлу</a>
  </div>`;
}
