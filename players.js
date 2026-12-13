// ============================================================
//  Все плееры сайта Tsuzuki (1.9.1)
//  Источники: AniLibria (без рекламы), Kodik (iframe), свои файлы,
//  своя ссылка (HLS/MP4). Управление как в приложении:
//  ±10 секунд, пропуск опенинга, качество, скорость.
// ============================================================
import { attachSeekGestures } from './gestures.js';
import {
  searchReleases, releaseTitle, releaseYear, releaseEpisodes,
  episodeLabel, episodeQualities, episodeOpening,
} from './anilibria.js';

const $ = (id) => document.getElementById(id);
let player = null;
let idleMarkup = null;
let currentObjectUrl = null;
let playbackKey = 0;
let hls = null;
let initialized = false;
let activeSource = 'anilibria';
let qualities = [];
let opening = null;
let currentRelease = null;
let episodes = [];
let currentEpisode = null;
let currentQuality = 0;
let currentQuery = '';
let currentOriginal = '';
let currentShikimoriId = 0;
let expectedEpisodes = 0;
let fallbackVisible = false;
let qualitySwitching = false;
let playerToolsTimer = null;
let detachGestures;
let savePosition;
// Never persist filenames, playback URLs or query strings as storage keys.
function resumeKey(identity) {
  let h=2166136261;
  for (let i=0; i<identity.length; i++) h=Math.imul(h ^ identity.charCodeAt(i),16777619);
  return 'tsuzuki.resume.v1.' + (h>>>0).toString(36);
}
function trackMedia(art, identity, key) {
  const storageKey=resumeKey(identity);
  let restored=false, lastWrite=0;
  const save=()=>{
    const video=art.video;
    if (!restored || !video?.readyState || !Number.isFinite(video.duration) || video.duration<=0) return;
    try {
      if (video.ended || video.currentTime >= video.duration-.5) localStorage.removeItem(storageKey);
      else if (video.currentTime > .1) localStorage.setItem(storageKey, String(video.currentTime));
      else if (video.seeking) localStorage.removeItem(storageKey);
      lastWrite=Date.now();
    } catch { /* private mode */ }
  };
  savePosition=save;
  art.on('video:loadedmetadata',()=>{
    if(restored || key!==playbackKey) return;
    restored=true;
    try {
      const seconds=Number(localStorage.getItem(storageKey));
      if(seconds>0 && seconds<art.video.duration-.5) art.video.currentTime=seconds;
    } catch { /* storage is optional */ }
  });
  for (const name of ['pause','seeked','ended','timeupdate']) art.on('video:'+name,()=>{
    if (key===playbackKey && (name!=='timeupdate' || Date.now()-lastWrite>=3000)) save();
  });
}
window.addEventListener('pagehide',()=>savePosition?.());
let kodikTokenCandidates = null;
let kodikTokenAt = 0;
let kodikWorkingToken = '';
let lastKodikQuery = '';
let lastKodikId = 0;
let kodikRevision = 0;
let aniRevision = 0;
let releaseRevision = 0;

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function escapeHtml(value) {
  return String(value || '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[char]));
}

function setStatus(text) {
  const node = $('player-status');
  if (node) node.textContent = text || '';
}

function destroyPlayer() {
  savePosition?.();
  savePosition=null;
  detachGestures?.();
  detachGestures=null;
  ++playbackKey;
  hidePlayerTools();
  if (hls) { try { hls.destroy(); } catch { /* ignore */ } hls = null; }
  if (player) { try { player.destroy(false); } catch { /* ignore */ } player = null; }
  const holder = $('video');
  if (holder) holder.replaceChildren();
  if (currentObjectUrl) {
    URL.revokeObjectURL(currentObjectUrl);
    currentObjectUrl = null;
  }
}

function restoreIdle() {
  const idle = idleMarkup?.cloneNode(true);
  if (!idle) return;
  $('video').replaceChildren(idle);
  $('player-tools').hidden = true;
  $('player-skip').hidden = true;
  const messages = {
    file: 'Выбери видео на этом устройстве. Оно не загружается на сервер.',
    link: 'Вставь HTTPS-ссылку на видеопоток HLS или MP4.',
    anilibria: 'Найди тайтл ниже и выбери серию.',
  };
  idle.querySelector('p').textContent = messages[activeSource] || messages.anilibria;
  idle.querySelector('button').hidden = activeSource !== 'anilibria';
}

function attachHls(video, src, art) {
  if (hls) { try { hls.destroy(); } catch { /* ignore */ } hls = null; }
  if (window.Hls && Hls.isSupported()) {
    const instance = new Hls({ enableWorker: true });
    hls = instance;
    instance.loadSource(src);
    instance.attachMedia(video);
    instance.on(Hls.Events.ERROR, (_event, data) => {
      if (hls !== instance || !data || !data.fatal) return;
      if (hls === instance) { try { instance.destroy(); } catch { /* ignore */ } hls = null; }
      setStatus('Поток не открылся: ' + (data.details || 'HLS error'));
      if (activeSource === 'anilibria' && !qualitySwitching) handlePlaybackError();
      else if (activeSource === 'anilibria') showFallback('Видео не открылось. Попробуй другую озвучку или Kodik.', currentQuery);
    });
    art.once('destroy', () => {
      if (hls === instance) { try { instance.destroy(); } catch { /* ignore */ } hls = null; }
    });
  } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
    video.src = src;
  } else {
    setStatus('Браузер не поддерживает HLS.');
  }
}

function showPlayerTools() {
  const tools = $('player-tools');
  if (!tools) return;
  tools.classList.add('show');
  clearTimeout(playerToolsTimer);
  playerToolsTimer = setTimeout(() => tools.classList.remove('show'), 2600);
}

function hidePlayerTools() {
  const tools = $('player-tools');
  if (tools) tools.classList.remove('show');
  clearTimeout(playerToolsTimer);
}

function seekPlayerBy(delta) {
  if (!player) return;
  const duration = Number(player.duration) || 0;
  const max = duration > 0 ? duration - 0.25 : Number.POSITIVE_INFINITY;
  player.currentTime = Math.max(0, Math.min(max, (Number(player.currentTime) || 0) + delta));
  showPlayerTools();
}

function bindPlayerGestures(art) {
  const stage=$('player-stage');
  if (!stage.dataset.tapBound) {
    stage.dataset.tapBound='1';
    stage.addEventListener('pointermove', showPlayerTools, { passive:true });
  }
  detachGestures = attachSeekGestures($('video'), {
    host:art.video.closest('.art-video-player') || $('video'),
    enabled:()=>player===art && activeSource!=='kodik' && !!art.video.readyState,
    getTime:()=>art.video.currentTime,
    setTime:value=>{art.video.currentTime=value;showPlayerTools();},
    toggle:()=>{if(art.video.paused) art.video.play().catch(()=>{}); else art.video.pause();},
    touchSingle:()=>{art.controls.show=!art.controls.show;showPlayerTools();}
  });
}

function playUrl(url, type, identity) {
  showStage('video');
  destroyPlayer();
  if (url.startsWith('blob:')) currentObjectUrl = url;
  const key = ++playbackKey;
  const holder = $('video');
  if (!holder) return;
  if (!window.Artplayer) { setStatus('Плеер не загрузился: ArtPlayer.'); return; }
  const isHls = /mpegurl|m3u8/i.test(String(type || '')) || /\.m3u8(\?|$)/i.test(url);
  const qualityList = isHls && qualities.length > 1
    ? qualities.map((quality, index) => ({ html: quality.label, url: quality.url, default: index === currentQuality }))
    : [];
  try {
    player = new Artplayer({
      container: holder,
      url,
      type: isHls ? 'm3u8' : 'mp4',
      autoplay: false,
      playsinline: true,
      theme: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#74e3ca',
      setting: true,
      playbackRate: true,
      aspectRatio: true,
      fullscreen: true,
      fullscreenWeb: true,
      pip: true,
      miniProgressBar: true,
      mutex: true,
      backdrop: true,
      lang: 'ru',
      quality: qualityList,
      customType: { m3u8: (video, src, art) => attachHls(video, src, art) },
    });
    trackMedia(player,identity || 'ani:'+currentRelease?.id+':'+(currentEpisode?.id || currentEpisode?.ordinal || url),key);
    player.on('video:timeupdate', updateSkipButton);
    player.on('video:seeked', updateSkipButton);
    player.on('video:loadedmetadata', () => {
      if(key!==playbackKey) return;
      qualitySwitching = false;
      updateSkipButton();
    });
    player.on('video:error', () => {
      if (key !== playbackKey) return;
      if (activeSource === 'anilibria') handlePlaybackError();
      else setStatus('Это видео не открылось. Проверь ссылку, формат и поддержку кодека браузером.');
    });
    $('player-tools').hidden = false;
    bindPlayerGestures(player);
    showPlayerTools();
  } catch (error) {
    setStatus('Не удалось открыть плеер: ' + (error?.message || error));
  }
}

function showStage(kind) {
  const video = $('video');
  if (video) video.style.display = kind === 'video' ? '' : 'none';
  const kodikHost = $('kodik-host');
  if (kodikHost) kodikHost.hidden = kind !== 'kodik';
  $('player-stage')?.classList.toggle('kodik-stage', kind === 'kodik');
}

function clearKodik() {
  const host = $('kodik-host');
  if (host) host.replaceChildren(el('div', 'Найди тайтл ниже или вставь ссылку на Kodik.', 'kodik-empty'));
}

function setSource(name) {
  if (activeSource !== name) {
    ++kodikRevision;
    ++aniRevision;
    ++releaseRevision;
    ++playbackKey;
    destroyPlayer();
    setStatus('');
    activeSource = name;
    opening=null;
    qualities=[];
    currentEpisode=null;
    qualitySwitching=false;
    restoreIdle();
  }
  activeSource = name;
  document.querySelectorAll('.source').forEach((button) => {
    const active = button.dataset.source === name;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', active ? 'true' : 'false');
    button.tabIndex = active ? 0 : -1;
  });
  document.querySelectorAll('.source-panel').forEach((panel) => {
    panel.hidden = panel.id !== 'panel-' + name;
  });
  if (name !== 'kodik' || !$('kodik-host')?.childElementCount) clearKodik();
  if (name === 'kodik' && player) player.pause();
  showStage(name === 'kodik' ? 'kodik' : 'video');
  if (name !== 'anilibria') {
    const tools = $('player-tools');
    if (tools) tools.hidden = true;
    hidePlayerTools();
  }
}

function updateSkipButton() {
  const button = $('player-skip');
  if (!button) return;
  if (!opening || !player) { button.hidden = true; return; }
  const time = Number(player.currentTime) || 0;
  button.hidden = !(opening.start >= 0 && time >= opening.start && time < opening.stop);
}

function hideFallback() {
  const host = $('anilibria-fallback');
  if (host) { host.hidden = true; host.replaceChildren(); }
  fallbackVisible = false;
}

function updateKodikHelp(title) {
  const value = String(title || currentQuery || releaseTitle(currentRelease) || '').trim();
  const copy = $('kodik-copy-title');
  if (copy) copy.dataset.title = value;
}


// ============================================================
//  Kodik API в браузере (1.9.12)
//  Публичные токены AnimeParsers пробуем по очереди: Kodik API
//  доступен с CORS, но конкретный токен может протухнуть.
// ============================================================
const KODIK_TOKENS_URL = 'https://raw.githubusercontent.com/YaNesyTortiK/AnimeParsers/refs/heads/main/kdk_tokns/tokens.json';

function base64Utf8(value) {
  const binary = atob(value);
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function decodeKodikToken(encoded) {
  const mid = Math.floor(encoded.length / 2);
  const tail = base64Utf8(encoded.slice(0, mid).split('').reverse().join(''));
  const head = base64Utf8(encoded.slice(mid).split('').reverse().join(''));
  return head + tail;
}

async function loadKodikTokens() {
  if (kodikTokenCandidates && Date.now() - kodikTokenAt < 10 * 60 * 1000) return kodikTokenCandidates;
  const response = await fetch(KODIK_TOKENS_URL, { cache: 'no-store', signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error('не удалось получить список токенов Kodik');
  const list = await response.json();
  const tokens = [];
  for (const group of ['stable', 'unstable']) {
    for (const item of list?.[group] || []) {
      try {
        const token = decodeKodikToken(String(item?.tokn || ''));
        if (token && !tokens.includes(token)) tokens.push(token);
      } catch { /* следующий токен */ }
    }
  }
  if (!tokens.length) throw new Error('нет доступных токенов Kodik');
  kodikTokenCandidates = tokens;
  kodikTokenAt = Date.now();
  return tokens;
}

async function kodikSearchRequest(token, title, timeout = 7000, shikimoriId = 0) {
  const params = new URLSearchParams({
    token,
    limit: '24',
    with_episodes: 'true',
    types: 'anime,anime-serial',
  });
  if (Number(shikimoriId) > 0) params.set('shikimori_id', String(shikimoriId));
  else params.set('title', title);
  const response = await fetch('https://kodik-api.com/search?' + params, {
    cache: 'no-store',
    signal: AbortSignal.timeout(timeout),
  });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  const data = await response.json();
  if (data?.error) throw new Error(data.error);
  return Array.isArray(data?.results) ? data.results : [];
}

async function searchKodik(title, shikimoriId) {
  const value = String(title || currentQuery || currentOriginal || '').trim();
  if (!value) throw new Error('нет названия для поиска');
  const tokens = await loadKodikTokens();
  const ordered = kodikWorkingToken
    ? [kodikWorkingToken, ...tokens.filter((token) => token !== kodikWorkingToken)]
    : tokens;
  const attempts = await Promise.all(ordered.slice(0, 4).map(async (token) => {
    try { return { token, results: await kodikSearchRequest(token, value, 7000, shikimoriId) }; }
    catch { return null; }
  }));
  const hit = attempts.find(attempt => attempt?.results?.length) || attempts.find(Boolean);
  if (hit) {
    kodikWorkingToken = hit.token;
    return hit.results;
  }
  kodikTokenCandidates = null;
  throw new Error('Kodik не ответил — попробуй ещё раз');
}

function renderKodikResults(results, title, shikimoriId) {
  const host = $('kodik-results');
  if (!host) return;
  host.hidden = false;
  host.replaceChildren();
  const card = el('div', null, 'fallback-card');
  card.append(
    el('strong', 'Kodik — выбери озвучку'),
    el('p', 'Выбери озвучку здесь, а серию — в самом плеере Kodik.', 'hint')
  );
  const list = el('div', null, 'kodik-results');
  const filter = el('input', null, 'kodik-filter');
  filter.type = 'search';
  filter.placeholder = 'Фильтр по озвучке';
  filter.setAttribute('aria-label', 'Фильтр по озвучке');
  const empty = el('p', 'Озвучки по этому фильтру не найдены.', 'hint');
  empty.hidden = true;
  if (results.length > 1) card.append(filter);
  for (const result of results) {
    const row = el('div', null, 'kodik-result-row');
    const button = el('button', null, 'kodik-result');
    button.type = 'button';
    const label = String(result.title || title || 'Без названия');
    const translation = result.translation?.title ? ' · ' + result.translation.title : '';
    const meta = [];
    if (result.year) meta.push(result.year);
    if (result.episodes_count) meta.push(result.episodes_count + ' сер.');
    button.append(
      el('span', label + translation, 'kodik-result-title'),
      el('span', meta.join(' · ') || 'Kodik', 'kodik-result-meta')
    );
    const linkValue = String(result.link || '');
    const link = validKodikUrl(linkValue.startsWith('//') ? 'https:' + linkValue : linkValue);
    if (!link) continue;
    row.dataset.voice = String(result.translation?.title || label).toLowerCase();
    button.onclick = () => {
      openKodik(link.href, result.translation?.title || label);
      $('kodik-host')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    };
    const external = el('a', '↗', 'kodik-result-open');
    external.href = link.href;
    external.target = '_blank';
    external.rel = 'noopener noreferrer';
    external.title = 'Открыть Kodik в новой вкладке';
    external.setAttribute('aria-label', 'Открыть в новой вкладке: ' + (result.translation?.title || label));
    row.append(button, external);
    list.append(row);
  }
  if (!list.childElementCount) {
    host.replaceChildren(el('p', 'Не найдено доступной ссылки на Kodik.', 'hint'));
    setStatus('Можно вставить ссылку вручную.');
    return;
  }
  filter.addEventListener('input', () => {
    const query = filter.value.trim().toLowerCase();
    let count = 0;
    for (const row of list.children) {
      row.hidden = !row.dataset.voice.includes(query);
      if (!row.hidden) count++;
    }
    empty.hidden = count > 0;
  });
  card.append(list, empty);
  const retry = el('button', 'Повторить поиск', 'fallback-button ghost');
  retry.type = 'button';
  retry.onclick = () => findOnKodik(title, shikimoriId);
  card.append(retry);
  host.append(card);
  lastKodikQuery = String(title || currentQuery || '').trim();
  lastKodikId = shikimoriId;
  setStatus('Kodik: найдено озвучек — ' + list.childElementCount + '.');
}

async function findOnKodik(title, shikimoriId = currentShikimoriId) {
  const query = String(title || currentQuery || currentOriginal || '').trim();
  const host = $('kodik-results');
  if (!query) {
    if (host) {
      host.hidden = false;
      host.replaceChildren(el('p', 'Сначала найди тайтл на AniLibria или введи название в поиске выше.', 'hint'));
    }
    setStatus('Сначала найди тайтл на AniLibria.');
    return;
  }
  setSource('kodik');
  const revision = ++kodikRevision;
  lastKodikQuery = '';
  clearKodik();
  const search = $('kodik-search');
  if (search) search.elements.q.value = query;
  updateKodikHelp(query);
  if (host) {
    host.hidden = false;
    host.replaceChildren(el('p', 'Ищу на Kodik…', 'hint'));
  }
  setStatus('Ищу на Kodik…');
  try {
    const results = await searchKodik(query, shikimoriId);
    if (revision !== kodikRevision || activeSource !== 'kodik') return;
    if (!results.length) {
      if (host) {
        host.replaceChildren(el('p', 'Kodik ничего не нашёл. Вставь прямую ссылку на плеер вручную ниже.', 'hint'));
      }
      setStatus('Kodik ничего не нашёл.');
      return;
    }
    renderKodikResults(results, query, shikimoriId);
  } catch (error) {
    if (revision !== kodikRevision || activeSource !== 'kodik') return;
    if (host) {
      host.replaceChildren(el('p', 'Kodik не ответил: ' + (error?.message || 'ошибка') + '. Вставь прямую ссылку вручную.', 'hint'));
    }
    setStatus('Kodik не ответил.');
  }
}

function showFallback(reason, title) {
  const host = $('anilibria-fallback');
  if (!host) return;
  host.replaceChildren();
  const card = el('div', null, 'fallback-card');
  card.append(
    el('strong', 'На AniLibria это не открылось'),
    el('p', reason || 'Тайтл может быть недоступен по лицензии или у релиза нет видео.', 'hint')
  );
  const actions = el('div', null, 'fallback-actions');
  const kodik = el('button', 'Найти на Kodik', 'fallback-button');
  kodik.type = 'button';
  kodik.onclick = () => findOnKodik(title);
  const paste = el('button', 'Вставить ссылку Kodik', 'fallback-button ghost');
  paste.type = 'button';
  paste.onclick = () => {
    setSource('kodik');
    updateKodikHelp(title || currentQuery);
    const manual = $('kodik-manual');
    if (manual) manual.open = true;
    const form = $('kodik-form');
    if (form) {
      form.hidden = false;
      form.elements.url?.focus();
      form.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  };
  actions.append(kodik, paste);
  card.append(actions);
  host.append(card);
  host.hidden = false;
  fallbackVisible = true;
}

function handlePlaybackError() {
  if (activeSource !== 'anilibria' || !currentEpisode) return;
  if (currentQuality < qualities.length - 1) {
    currentQuality += 1;
    qualitySwitching = true;
    const quality = qualities[currentQuality];
    setStatus('Поток не открылся, пробую ' + quality.label + '…');
    hideFallback();
    playUrl(quality.url, 'application/x-mpegURL');
    return;
  }
  const code = player?.video?.error?.code;
  const codec = Number(code) === 4 ? 'Кодек или формат потока не поддерживается браузером.' : 'Браузер не смог декодировать поток AniLibria.';
  setStatus('AniLibria: ' + codec);
  showFallback(codec + ' Можно посмотреть этот тайтл через Kodik.', currentQuery);
}

function playEpisode(episode, index) {
  currentRelease = currentRelease || null;
  currentEpisode = episode;
  qualities = episodeQualities(episode);
  opening = episodeOpening(episode);
  currentQuality = 0;
  qualitySwitching = false;
  if (!qualities.length) {
    setStatus('У этой серии нет видео в AniLibria.');
    showFallback('У релиза нет доступного HLS-потока. Открой его через Kodik.', currentQuery);
    return;
  }
  hideFallback();
  showStage('video');
  const tools = $('player-tools');
  if (tools) tools.hidden = false;
  setStatus(`${releaseTitle(currentRelease)} · ${episodeLabel(episode, index)}`);
  playUrl(qualities[0].url, 'application/x-mpegURL');
  updateSkipButton();
}

function renderEpisodes(list) {
  const host = $('anilibria-episodes');
  if (!host) return;
  host.replaceChildren();
  if (!list.length) {
    host.append(el('p', 'У релиза пока нет серий.', 'hint'));
    return;
  }
  list.forEach((episode, index) => {
    const button = el('button', episodeLabel(episode, index), 'episode');
    button.type = 'button';
    button.onclick = () => playEpisode(episode, index);
    host.append(button);
  });
}

function renderReleases(list) {
  const host = $('anilibria-releases');
  if (!host) return;
  host.replaceChildren();
  if (!list.length) {
    host.append(el('p', 'Ничего не нашлось. Попробуй другое название.', 'hint'));
    return;
  }
  list.forEach((release) => {
    const meta = [release.type?.description, releaseYear(release), release.episodes_total ? release.episodes_total + ' сер.' : '']
      .filter(Boolean).join(' · ');
    const button = el('button', '', 'release');
    button.type = 'button';
    const strong = el('strong', releaseTitle(release));
    const small = el('small', meta || 'AniLibria');
    button.append(strong, small);
    button.onclick = () => loadRelease(release);
    host.append(button);
  });
}

async function loadRelease(release) {
  if (activeSource !== 'anilibria') return;
  const revision = ++releaseRevision;
  currentRelease = release;
  currentEpisode = null;
  ++playbackKey;
  destroyPlayer();
  restoreIdle();
  $('anilibria-episodes')?.replaceChildren();
  hideFallback();
  setStatus('Загружаю серии «' + releaseTitle(release) + '»…');
  try {
    const next = await releaseEpisodes(release.id);
    if (revision !== releaseRevision || activeSource !== 'anilibria') return;
    episodes = next;
    renderEpisodes(episodes);
    if (!episodes.length) {
      setStatus(`${releaseTitle(release)} · у релиза нет серий.`);
      showFallback('У этого релиза AniLibria нет серий. Открой тайтл через Kodik.', currentQuery);
      return;
    }
    setStatus(`${releaseTitle(release)} · ${episodes.length} сер.`);
  } catch (error) {
    if (revision !== releaseRevision || activeSource !== 'anilibria') return;
    setStatus(error.message || 'Не удалось загрузить серии.');
    showFallback('Не удалось получить серии из AniLibria. Попробуй Kodik.', currentQuery);
  }
}

function normalizeTitle(value) {
  return String(value || '').toLowerCase().replace(/[^a-zа-яё0-9]+/g, '');
}

async function searchAnilibria(query, alternate = '', shikimoriId = 0) {
  const revision = ++aniRevision;
  ++releaseRevision;
  const text = String(query || '').trim();
  currentQuery = text;
  currentOriginal = String(alternate || '').trim();
  currentShikimoriId = Number(shikimoriId) || 0;
  if (!text) { setStatus('Введи название тайтла.'); return; }
  hideFallback();
  currentRelease = null;
  currentEpisode = null;
  ++playbackKey;
  destroyPlayer();
  restoreIdle();
  setStatus('Ищу в AniLibria…');
  const episodesHost = $('anilibria-episodes');
  if (episodesHost) episodesHost.replaceChildren();
  $('anilibria-releases')?.replaceChildren();
  try {
    const wantedTitles = [text, currentOriginal]
      .filter(Boolean)
      .map(normalizeTitle)
      .filter((value, index, list) => value && list.indexOf(value) === index);
    const queries = [text];
    if (currentOriginal && normalizeTitle(currentOriginal) !== normalizeTitle(text)) queries.push(currentOriginal);
    const releases = [];
    const seen = new Set();
    for (const value of queries) {
      const rows = await searchReleases(value);
      if (revision !== aniRevision || activeSource !== 'anilibria') return;
      for (const release of rows) {
        if (release && !seen.has(release.id)) { seen.add(release.id); releases.push(release); }
      }
    }
    // ИЗМЕНЕНО: показываем только реально подходящие релизы, а не весь мусор из поиска.
    const scored = releases.map((release) => {
      const names = [
        releaseTitle(release),
        release?.name?.english,
        release?.name?.alternative,
        release?.alias,
      ].map(normalizeTitle).filter(Boolean);
      let score = 0;
      for (const name of names) {
        for (const wanted of wantedTitles) {
          if (name === wanted) score = Math.max(score, 100);
          else if (name.startsWith(wanted) || wanted.startsWith(name)) score = Math.max(score, 80);
          else if (name.includes(wanted) || wanted.includes(name)) score = Math.max(score, 60);
        }
      }
      return { release, score };
    });
    const relevant = scored.filter((item) => item.score >= 60).sort((a, b) => b.score - a.score);
    if (!relevant.length) {
      const host = $('anilibria-releases');
      if (host) host.replaceChildren();
      setStatus('На AniLibria этого тайтла нет.');
      showFallback('Подходящего релиза на AniLibria нет — скорее всего, тайтл недоступен по лицензии. Можно открыть его через Kodik.', text);
      return;
    }
    renderReleases(relevant.map((item) => item.release));
    const best = relevant[0].release;
    const isMovie = best?.type?.value === 'MOVIE';
    if (isMovie && expectedEpisodes > 1) {
      setStatus(`На AniLibria есть только фильм «${releaseTitle(best)}». Сериала в AniLibria нет.`);
      showFallback('Сериал недоступен на AniLibria по лицензии — доступен только фильм. Открой тайтл через Kodik.', text);
      return;
    }
    await loadRelease(best);
  } catch (error) {
    if (revision !== aniRevision || activeSource !== 'anilibria') return;
    setStatus(error.message || 'AniLibria недоступна.');
    showFallback('AniLibria не ответила. Можно попробовать Kodik.', text);
  }
}

function validateHttps(value) {
  try {
    const url = new URL(String(value || ''));
    return url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

function validKodikUrl(value) {
  const url = validateHttps(value);
  return url && !url.username && !url.password && /(^|\.)(kodikplayer\.com|kodik\.info|kodik\.biz)$/i.test(url.hostname) ? url : null;
}

function openKodik(value, voice = '') {
  const url = validKodikUrl(value);
  const host = $('kodik-host');
  if (!url || !host) { setStatus('Нужна HTTPS-ссылка на плеер Kodik.'); return; }
  setSource('kodik');
  ++kodikRevision;
  host.replaceChildren();
  const frame = document.createElement('iframe');
  frame.src = url.href;
  frame.title = voice ? 'Плеер Kodik: ' + voice : 'Плеер Kodik';
  frame.allowFullscreen = true;
  frame.setAttribute('allow', 'autoplay; fullscreen; encrypted-media; picture-in-picture');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  const toolbar = el('div', null, 'kodik-toolbar');
  toolbar.append(el('strong', voice || 'Kodik'));
  const openExternal = document.createElement('a');
  openExternal.href = url.href;
  openExternal.target = '_blank';
  openExternal.rel = 'noopener noreferrer';
  openExternal.className = 'kodik-open-external';
  openExternal.textContent = 'Открыть в новой вкладке ↗';
  toolbar.append(openExternal);
  host.append(toolbar, frame);
  setStatus('Серией и перемоткой управляет Kodik. Двойной тап Tsuzuki доступен для своего видео и AniLibria.');
  showStage('kodik');
}

export function openPlayer(title, original = '', episodeCount = 0, shikimoriId = 0) {
  initPlayer();
  location.hash = 'player';
  setSource('anilibria');
  ++playbackKey;
  destroyPlayer();
  restoreIdle();
  expectedEpisodes = Number(episodeCount) || 0;
  currentShikimoriId = Number(shikimoriId) || 0;
  const form = $('anilibria-search');
  if (form && form.elements.q) form.elements.q.value = title || '';
  if (title) searchAnilibria(title, original, currentShikimoriId);
  else setStatus('Найди тайтл по названию.');
}

export function enterPlayer() {
  initPlayer();
}

export function pausePlayer() {
  detachGestures?.reset();
  if (player) player.pause();
  ++kodikRevision;
  ++aniRevision;
  ++releaseRevision;
  if (activeSource === 'kodik') {
    clearKodik();
    if (!lastKodikQuery) $('kodik-results').hidden = true;
    setStatus('');
  }
}

export function initPlayer() {
  if (initialized) return;
  initialized = true;
  document.querySelectorAll('.source').forEach((button) => {
    button.addEventListener('click', () => {
      setSource(button.dataset.source);
      if (button.dataset.source === 'kodik') {
        const title = currentQuery || releaseTitle(currentRelease) || currentOriginal;
        if (title && (title !== lastKodikQuery || currentShikimoriId !== lastKodikId)) findOnKodik(title);
        else updateKodikHelp(title);
      }
    });
  });
  const tabs = [...document.querySelectorAll('.source')];
  $('tab-anilibria')?.parentElement?.addEventListener('keydown', (event) => {
    const index = tabs.indexOf(event.target);
    if (index < 0 || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
      : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    tabs[next].click();
    tabs[next].focus();
  });
  $('kodik-search')?.addEventListener('submit', (event) => {
    event.preventDefault();
    findOnKodik(event.currentTarget.elements.q.value, 0);
  });
  const search = $('anilibria-search');
  if (search) {
    search.addEventListener('submit', (event) => {
      event.preventDefault();
      expectedEpisodes = 0;
      currentOriginal = '';
      searchAnilibria(search.elements.q.value);
    });
  }
  idleMarkup = $('player-idle')?.cloneNode(true);
  const idleContainer = $('video');
  if (idleContainer) {
    idleContainer.addEventListener('click', (event) => {
      if (!event.target.closest('#player-idle-search')) return;
      setSource('anilibria');
      search?.elements.q?.focus();
      search?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  }
  const seekHost = $('player-tools');
  if (seekHost) {
    seekHost.addEventListener('click', (event) => {
      const seek = event.target.closest('[data-seek]');
      if (seek && player) {
        seekPlayerBy(Number(seek.dataset.seek));
        return;
      }
      if (event.target.closest('[data-skip]') && opening && player &&
          player.currentTime >= opening.start && player.currentTime < opening.stop) {
        $('player-skip').hidden = true;
        player.currentTime = opening.stop;
      }
    });
  }
  const kodik = $('kodik-form');
  if (kodik) {
    kodik.addEventListener('submit', (event) => {
      event.preventDefault();
      openKodik(kodik.elements.url.value);
    });
  }
  const kodikCopy = $('kodik-copy-title');
  if (kodikCopy) {
    kodikCopy.addEventListener('click', async () => {
      const title = kodikCopy.dataset.title || currentQuery;
      if (!title) { setStatus('Сначала найди тайтл.'); return; }
      try {
        await navigator.clipboard.writeText(title);
        setStatus('Название скопировано: ' + title);
      } catch {
        setStatus('Не удалось скопировать. Название: ' + title);
      }
    });
  }
  updateKodikHelp();
  const local = $('local');
  if (local) {
    local.addEventListener('change', (event) => {
      const file = event.target.files && event.target.files[0];
      if (!file) return;
      local.value = ''; // Picking the same file again must produce a change.
      setSource('file');
      setStatus('Открыт локальный файл: ' + file.name);
      playUrl(URL.createObjectURL(file), '', 'file:'+file.name+':'+file.size+':'+file.lastModified);
    });
  }
  const stream = $('stream');
  if (stream) {
    stream.addEventListener('submit', (event) => {
      event.preventDefault();
      const url = validateHttps(stream.elements.url.value);
      if (!url) { setStatus('Введи HTTPS-ссылку на видео.'); return; }
      setSource('link');
      setStatus('Открыта ссылка: ' + url.hostname);
      playUrl(url.href, '', 'link:'+url.href);
    });
  }
  setSource('anilibria');
}
