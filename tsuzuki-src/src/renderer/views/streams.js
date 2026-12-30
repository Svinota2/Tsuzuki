import { bindIntroAssist, bindArrows, jump, openingTarget, vodRange } from '../seek-input.js';
import { officialSearchHtml, openOfficialSearch, allowSource } from '../components/source-notice.js';
import { getAnime } from '../api/shikimori.js';
import { getEntry } from '../store.js';
import { animeFromEntry } from './anime.js';
import { findRelease, searchReleases, releaseEpisodes, episodeQualities, episodeOpening, episodeLabel } from '../api/anilibria.js'; // ДОБАВЛЕНО В 1.8.3, доработано в 1.8.4
import { esc, titleOf, toast, airedEpisodes, attachSeekGestures } from '../utils.js';

export async function render(root, [id]) {
  root.innerHTML = '<div class="spinner"></div>';
  const entry = getEntry(id);
  const anime = entry?.manual ? animeFromEntry(entry) : await getAnime(id);
  if (!anime) throw new Error('Тайтл не найден');
  // ИЗМЕНЕНО В 1.9.8: анонсы не открывают плееры до премьеры.
  const aired = airedEpisodes(anime);
  if (anime.status === 'anons' || (aired === 0 && anime.status !== 'released')) {
    root.innerHTML = `<div class="empty"><div class="empty-big">⏳</div>
      <b>${esc(titleOf(anime))}</b> ещё не вышел.<br>
      <span class="faint">Плееры появятся после премьеры.</span><br><br>
<a class="btn btn-ghost" href="#/anime/${esc(id)}" data-back-title="${esc(id)}">Назад к тайтлу</a></div>`;
    return;
  }
root.innerHTML = `<div class="page"><a class="back" href="#/anime/${esc(id)}" data-back-title="${esc(id)}">← К тайтлу</a>
    <h1>${esc(titleOf(anime))}</h1>
    ${officialSearchHtml()}
    <h2>Сторонние источники</h2><p>Разрешение правообладателя на показ конкретного видео не подтверждено. <a href="#/rights">Правообладателям</a></p>
    <a class="btn btn-online" href="#/watch/${esc(id)}">Kodik</a>
    <h3>Прямая ссылка на видео</h3>
    <form id="direct-form"><input class="input" type="url" name="url" placeholder="https://…/video.mp4 или .m3u8" required><button class="btn">Воспроизвести</button></form>
    <div id="direct-player"></div>
    <h3>AniLiberty</h3><div id="libria" class="row"><button type="button" class="btn" data-libria-retry>Открыть AniLiberty…</button></div><div id="libria-player"></div>
  </div>`;
  const viewRoute = location.hash;
  const active = () => root.isConnected && viewRoute === location.hash;
  root.querySelector('.page').addEventListener('click', event => {
    const official = event.target.closest('[data-official-search]');
    if (official) openOfficialSearch(official, anime);
  });
  let directPlayer = null;
  let directAssist,libriaAssist;
  let directKeys, libriaKeys, stopDirectUpscale, stopLibriaUpscale;
  let directSeekDetach = null;
  root.querySelector('#direct-form').onsubmit = async event => {
    event.preventDefault();
    let url;
    try { url = new URL(event.currentTarget.elements.url.value); } catch { return toast('Проверь ссылку', 'error'); }
    if (url.protocol !== 'https:' || !/\.(m3u8|mp4)(?:$)/i.test(url.pathname)) return toast('Нужна HTTPS-ссылка на MP4 или M3U8', 'error');
    if (!await allowSource(root, 'direct:' + url.origin, url.host) || !active()) return;
    if (window.api.openDirectVideo) return window.api.openDirectVideo(url.href);
    const container = root.querySelector('#direct-player');
    stopDirectUpscale?.();
    if (directPlayer) directPlayer.dispose();
    directSeekDetach?.(); directSeekDetach = null;
    container.innerHTML = '<video class="video-js vjs-default-skin" controls playsinline style="width:100%;aspect-ratio:16/9"></video>';
    const element = container.querySelector('video');
    if (window.videojs) {
      directPlayer = window.videojs(element, { controls: true });
      directPlayer.src({src: url.href, type: /\.m3u8$/i.test(url.pathname) ? 'application/x-mpegURL' : 'video/mp4'});
      directPlayer.play().catch(() => {});
    } else { element.src = url.href; element.play().catch(() => {}); }
    const directVideo = container.querySelector('video');
    directKeys?.(); directKeys = bindArrows(container, () => directVideo, {live:() => !!directPlayer?.liveTracker?.isLive?.()});
    container.focus({preventScroll:true});
    directSeekDetach?.();
    directSeekDetach = attachSeekGestures(container, {
      host: container,
      getTime: () => directVideo.currentTime || 0,
      duration: () => directVideo.duration,
      setTime: (value) => { jump(directVideo,value,{live:!!directPlayer?.liveTracker?.isLive?.()}); },
      toggle: () => { if (directVideo.paused) directVideo.play().catch(() => {}); else directVideo.pause(); },
    });
    container.insertAdjacentHTML('beforeend', '<div class="direct-tools direct-download"><button class="btn btn-sm" data-direct-download>⤓ Скачать</button><span class="faint" data-direct-status></span></div>');
    stopDirectUpscale=window.TsuzukiUpscale?.attach({video:directVideo,tools:container.querySelector('.direct-download')});
    directAssist?.stop();directAssist=bindIntroAssist(container,container.querySelector('.direct-tools'),{media:()=>directVideo,ready:active,key:()=>url.href,live:()=>!!directPlayer?.liveTracker?.isLive?.()});
    container.querySelector('[data-direct-download]').onclick = () => downloadHls(url.href, titleOf(anime), container.querySelector('[data-direct-status]'));
  };
  // ДОБАВЛЕНО В 1.9.0: скачивание HLS-серии в MP4
  async function downloadHls(url, label, statusEl) {
    if (!(window.api && window.api.downloadHls)) return toast('Скачивание недоступно', 'error');
    if (statusEl) statusEl.textContent = 'Скачивание…';
    const off = window.api.onDownloadProgress
      ? window.api.onDownloadProgress((progress) => {
        if (!statusEl) return;
        if (progress.phase === 'progress') statusEl.textContent = `Скачиваю: ${Math.round((progress.done / progress.total) * 100)}%`;
        if (progress.phase === 'done') statusEl.textContent = 'Скачано: ' + progress.file;
      })
      : null;
    try {
      const res = await window.api.downloadHls({ url, title: label, suggested: label });
      if (res && res.canceled) { if (statusEl) statusEl.textContent = ''; }
      else if (res) toast('Скачано: ' + res.path, 'ok');
    } catch (err) {
      if (statusEl) statusEl.textContent = '';
      toast('Не удалось скачать: ' + (err && err.message ? err.message : err), 'error');
    } finally {
      if (off) off();
    }
  }
  // ДОБАВЛЕНО В 1.8.4: AniLibria — надёжный поиск релиза, ручной выбор и свой плеер.
  const libriaSlot = root.querySelector('#libria');
  const libriaPlayerHost = root.querySelector('#libria-player');
  let libriaPlayer = null;
  let libriaSeekDetach = null;
  let libriaRelease = null;
  let libriaEpisodes = [];
  let libriaSearchResults = [];

  function libriaSearchForm(query = '') {
    return `<div class="libria-search"><input class="input" id="libria-query" placeholder="Название на AniLibria" value="${esc(query)}"><button class="btn" data-libria-search>Найти</button></div>`;
  }

  function renderLibriaEpisodes() {
    const name = libriaRelease?.name?.main || 'AniLibria';
    const year = libriaRelease?.year ? ' · ' + libriaRelease.year : '';
    libriaSlot.innerHTML = `<div class="libria-head"><b>${esc(name)}${esc(year)}</b>
        <span class="faint">${libriaEpisodes.length} сер.</span><span class="grow"></span>
        <button class="btn btn-sm btn-ghost" data-libria-manual>Другой релиз</button></div>
      <div class="row libria-episodes">${libriaEpisodes.map((ep, index) => `<button class="btn btn-sm" data-libria="${esc(ep.id)}" title="${esc(ep.name || '')}">Серия ${esc(ep.ordinal || libriaEpisodes.indexOf(ep) + 1)}</button>`).join('')}</div>`;
  }

  function renderLibriaSearch(results, query) {
    libriaSearchResults = results;
    if (!results.length) {
      libriaSlot.innerHTML = `<p class="faint">По запросу «${esc(query)}» ничего не нашлось.</p>
        ${libriaSearchForm(query)}
        <button class="btn btn-sm btn-ghost" data-libria-retry>Попробовать снова</button>`;
      return;
    }
    libriaSlot.innerHTML = `<div class="libria-head"><b>AniLibria</b><span class="faint">выбери релиз</span></div>
      ${libriaSearchForm(query)}
      <div class="row libria-releases">${results.map((rel) => `<button class="btn btn-sm" data-libria-release="${esc(rel.id)}">${esc(rel.name?.main || rel.alias)}${rel.year ? ' · ' + esc(rel.year) : ''}</button>`).join('')}</div>`;
  }

  async function loadLibriaEpisodes(release) {
    libriaRelease = release;
    libriaPlayerHost.innerHTML = '';
    libriaSlot.innerHTML = '<div class="libria-loading"><div class="spinner"></div><span>Загружаем серии…</span></div>';
    try {
      libriaEpisodes = await releaseEpisodes(release.id);
      if (!libriaEpisodes.length) {
        libriaSlot.innerHTML = '<p class="faint">У релиза пока нет серий.</p><button class="btn btn-sm" data-libria-retry>Попробовать снова</button>';
        return;
      }
      renderLibriaEpisodes();
    } catch (err) {
      libriaSlot.innerHTML = `<p class="faint">Не удалось загрузить серии: ${esc(err.message)}</p>
        <button class="btn btn-sm" data-libria-retry>Попробовать снова</button>`;
    }
  }

  async function openLibria() {
    if (!await allowSource(root, 'libria:' + id, 'AniLiberty') || !active()) return;
    libriaSlot.innerHTML = '<div class="libria-loading"><div class="spinner"></div><span>Ищем релиз в AniLibria…</span></div>';
    try {
      const release = await findRelease([anime.name, anime.russian, anime.english, titleOf(anime)], anime.id);
      if (!release) {
        libriaSlot.innerHTML = `<p class="faint">Автоматически найти не удалось — возможно, этого тайтла нет в AniLibria. Поищи вручную или включи Kodik:</p>
          ${libriaSearchForm()}
          <div class="row" style="margin-top:8px">
            <button class="btn btn-sm btn-ghost" data-libria-retry>Попробовать снова</button>
            <button class="btn btn-sm btn-accent" data-libria-kodik>Смотреть в Kodik</button>
          </div>`;
        return;
      }
      await loadLibriaEpisodes(release);
    } catch (err) {
      libriaSlot.innerHTML = `<p class="faint">AniLibria недоступна: ${esc(err.message)}</p>
        ${libriaSearchForm()}
        <div class="row" style="margin-top:8px">
          <button class="btn btn-sm btn-ghost" data-libria-retry>Попробовать снова</button>
          <button class="btn btn-sm btn-accent" data-libria-kodik>Смотреть в Kodik</button>
        </div>`;
    }
  }

  async function searchLibriaManual() {
    const input = libriaSlot.querySelector('#libria-query');
    const query = (input?.value || '').trim();
    if (!query) return;
    libriaSlot.innerHTML = `<div class="libria-loading"><div class="spinner"></div><span>Ищем «${esc(query)}»…</span></div>`;
    try {
      renderLibriaSearch(await searchReleases(query), query);
    } catch (err) {
      libriaSlot.innerHTML = `<p class="faint">Поиск не удался: ${esc(err.message)}</p>${libriaSearchForm(query)}`;
    }
  }

  function playLibriaEpisode(release, episode) {
    const qualities = episodeQualities(episode);
    const opening = episodeOpening(episode);
    if (!qualities.length) return toast('У этой серии нет видео', 'error');
    const label = `${release?.name?.main || 'AniLibria'} · ${episodeLabel(episode)}`;
    if (window.api?.openDirectVideo) {
      // Android: полноэкранный ExoPlayer со своими кнопками (DirectVideoActivity)
      window.api.openDirectVideo(qualities[0].url, {
        title: label,
        qualities,
        openingStart: opening?.start || 0,
        openingStop: opening?.stop || 0,
      });
      return;
    }
    // ПК: video.js + кнопки ±10, скип опенинга, качество и скорость
    stopLibriaUpscale?.();
    libriaPlayerHost.innerHTML = `<div class="direct-head"><b>${esc(label)}</b> <button class="btn btn-sm btn-ghost" data-direct-close>Закрыть</button></div>
      <div class="direct-tools">
        <button class="btn btn-sm" data-seek="-10">⏪ 10 с</button>
        <button class="btn btn-sm" data-seek="10">10 с ⏩</button>
        <button class="btn btn-sm btn-accent" data-skip-opening hidden>Пропустить опенинг</button>
        <select class="select" data-direct-quality>${qualities.map((q, i) => `<option value="${i}" ${i === 0 ? 'selected' : ''}>${esc(q.label)}</option>`).join('')}</select>
        <select class="select" data-direct-speed>${[0.75, 1, 1.25, 1.5, 2].map((value) => `<option value="${value}" ${value === 1 ? 'selected' : ''}>${value}×</option>`).join('')}</select>
        <button class="btn btn-sm" data-libria-download>⤓ Скачать</button>
        <span class="faint" data-libria-status></span>
      </div>
      <div class="direct-video"><video class="video-js vjs-default-skin" controls playsinline style="width:100%;aspect-ratio:16/9"></video></div>`;
    const videoEl = libriaPlayerHost.querySelector('video');
    if (libriaPlayer) { libriaPlayer.dispose(); libriaPlayer = null; }
    libriaSeekDetach?.(); libriaSeekDetach = null;
    if (window.videojs) {
      libriaPlayer = window.videojs(videoEl, { controls: true, autoplay: true });
      libriaPlayer.src({ src: qualities[0].url, type: 'application/x-mpegURL' });
      libriaPlayer.play()?.catch(() => {});
    } else {
      videoEl.src = qualities[0].url;
      videoEl.play().catch(() => {});
    }
    stopLibriaUpscale=window.TsuzukiUpscale?.attach({video:libriaPlayerHost.querySelector('video'),tools:libriaPlayerHost.querySelector('.direct-tools')});
    const live = () => !!libriaPlayer?.liveTracker?.isLive?.();
    libriaKeys?.(); libriaKeys = bindArrows(libriaPlayerHost, () => videoEl,{live});
    libriaPlayerHost.focus({preventScroll:true});
    libriaSeekDetach = attachSeekGestures(libriaPlayerHost, {
      host: libriaPlayerHost,
      getTime: () => videoEl.currentTime || 0,
      duration: () => videoEl.duration,
      setTime: (value) => { jump(videoEl,value,{live:live()}); },
      toggle: () => { if (videoEl.paused) videoEl.play().catch(() => {}); else videoEl.pause(); },
    });
    let libriaQuality = 0;
    const getTime = () => (libriaPlayer ? libriaPlayer.currentTime() : videoEl.currentTime);
    const setTime = (value) => { if (libriaPlayer) libriaPlayer.currentTime(value); else videoEl.currentTime = value; };
    libriaAssist?.stop();libriaAssist=bindIntroAssist(libriaPlayerHost,libriaPlayerHost.querySelector('.direct-tools'),{media:()=>videoEl,ready:active,live,key:()=>String(episode?.id||label),known:()=>!!opening});
    const skipBtn = libriaPlayerHost.querySelector('[data-skip-opening]');
    const updateSkip = () => { skipBtn.hidden = openingTarget(videoEl,opening,live()) === null; };
    for (const type of ['loadedmetadata','durationchange','emptied','timeupdate','seeked','progress']) videoEl.addEventListener(type,updateSkip);
    updateSkip();
    libriaPlayerHost.onclick = (event) => {
      const seek = event.target.closest('[data-seek]');
      if (seek) { jump(videoEl,getTime() + Number(seek.dataset.seek),{live:live()}); return; }
      if (event.target.closest('[data-skip-opening]')) { const end=openingTarget(videoEl,opening,live()); if (end!==null) jump(videoEl,end,{exact:true,live:live()}); updateSkip(); return; }
      if (event.target.closest('[data-libria-download]')) {
        const quality = qualities[libriaQuality] || qualities[0];
        downloadHls(quality.url, label, libriaPlayerHost.querySelector('[data-libria-status]'));
        return;
      }
      if (event.target.closest('[data-direct-close]')) {
        stopLibriaUpscale?.(); stopLibriaUpscale=null;
        libriaAssist?.stop();libriaAssist=null; libriaKeys?.(); libriaKeys=null; libriaSeekDetach?.(); libriaSeekDetach=null;
        if (libriaPlayer) { libriaPlayer.dispose(); libriaPlayer = null; }
        libriaPlayerHost.innerHTML = '';
      }
    };
    libriaPlayerHost.onchange = (event) => {
      const quality = event.target.closest('[data-direct-quality]');
      if (quality) {
        const index = Number(quality.value) || 0;
        libriaQuality = index;
        const time = getTime();
        const paused = videoEl.paused;
        libriaSeekDetach.reset();
        if (libriaPlayer) {
          libriaPlayer.src({ src: qualities[index].url, type: 'application/x-mpegURL' });
          libriaPlayer.currentTime(time);
          if (!paused) libriaPlayer.play()?.catch(() => {});
        } else {
          videoEl.src = qualities[index].url;
          videoEl.currentTime = time;
          if (!paused) videoEl.play().catch(() => {});
        }
      }
      const speed = event.target.closest('[data-direct-speed]');
      if (speed) {
        const value = Number(speed.value) || 1;
        if (libriaPlayer) libriaPlayer.playbackRate(value); else videoEl.playbackRate = value;
      }
    };
    libriaPlayerHost.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  libriaSlot.addEventListener('click', (event) => {
    const episodeButton = event.target.closest('[data-libria]');
    if (episodeButton) {
      const episode = libriaEpisodes.find((item) => String(item.id) === episodeButton.dataset.libria);
      if (episode) playLibriaEpisode(libriaRelease, episode);
      return;
    }
    if (event.target.closest('[data-libria-retry]')) return openLibria();
    if (event.target.closest('[data-libria-kodik]')) {
      location.hash = `#/watch/${id}`;
      return;
    }
    if (event.target.closest('[data-libria-manual]')) {
      libriaSlot.innerHTML = `<div class="libria-head"><b>Другой релиз</b></div>${libriaSearchForm()}`;
      return;
    }
    if (event.target.closest('[data-libria-search]')) {
      searchLibriaManual();
      return;
    }
    const releaseButton = event.target.closest('[data-libria-release]');
    if (releaseButton) {
      const release = libriaSearchResults.find((item) => String(item.id) === releaseButton.dataset.libriaRelease);
      if (release) loadLibriaEpisodes(release);
    }
  });
  libriaSlot.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target.id === 'libria-query') {
      event.preventDefault();
      searchLibriaManual();
    }
  }); // Do not query external catalogues on entering this page.
  // ДОБАВЛЕНО В 1.8.5: пришли из выбора плеера — прокрутим к нужному блоку
  try {
    const focus = sessionStorage.getItem('tsuzuki.streams.focus');
    if (focus) {
      sessionStorage.removeItem('tsuzuki.streams.focus');
      if (focus === 'libria') void openLibria();
      setTimeout(() => {
        const target = focus === 'libria' ? root.querySelector('#libria') : root.querySelector('#direct-form');
        target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 900);
    }
  } catch { /* ignore */ }
  return () => { directAssist?.stop();libriaAssist?.stop();stopDirectUpscale?.(); stopLibriaUpscale?.(); directKeys?.(); libriaKeys?.(); if (directPlayer) directPlayer.dispose(); if (libriaPlayer) libriaPlayer.dispose(); directSeekDetach?.(); libriaSeekDetach?.(); };
}
