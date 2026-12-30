import { bindIntroAssist, bindArrows, jump, openingTarget, vodRange } from '../seek-input.js';
// ============================================================
//  ПЛЕЕР для своих файлов.
//  Запоминает место, отмечает серию на CONFIG.AUTO_MARK_PERCENT %,
//  включает следующую. Горячие клавиши — внизу файла.
// ============================================================

import { CONFIG } from '../config.js';
import { setPlaying } from '../api/presence.js'; // ИЗМЕНЕНО В 1.6.2
import * as store from '../store.js';
import { esc, parseEpisodeNumber, formatTime, toast, attachSeekGestures } from '../utils.js';

export async function render(root, [id, indexStr = '0']) {
  const entry = store.getEntry(id);
  if (!entry?.folder) {
    root.innerHTML = `<div class="empty"><div class="empty-big">▶</div>Для этого тайтла не выбрана папка с сериями.<br><br>
<a class="btn" href="#/anime/${esc(id)}" data-back-title="${esc(id)}">Открыть страницу аниме</a></div>`;
    return;
  }

  const files = await window.api.listVideos(entry.folder);
  if (!files.length) {
    root.innerHTML = `<div class="empty"><div class="empty-big">∅</div>В папке нет видеофайлов:<br><span class="faint">${esc(entry.folder)}</span><br><br>
<a class="btn" href="#/anime/${esc(id)}" data-back-title="${esc(id)}">Назад</a></div>`;
    return;
  }

  // номер серии для каждого файла (если не распознан — по порядку)
  const episodeOf = files.map((f, i) => parseEpisodeNumber(f.name) ?? i + 1);
  let index = Math.min(Math.max(0, Number(indexStr) || 0), files.length - 1);
  let markedThisFile = false;
  let lastSave = 0;
  let resumeAt = 0; // ДОБАВЛЕНО В 1.6.3: куда вернуться из мини-плеера

  root.scrollTop = 0;
  root.innerHTML = `
    <div class="player-page">
      <div class="player-main">
        <div class="player-top">
<a class="btn btn-sm btn-ghost" href="#/anime/${esc(id)}" data-back-title="${esc(id)}">← К тайтлу</a>
<a class="t ttl" id="ptitle" href="#/anime/${esc(id)}" title="Открыть страницу тайтла" data-back-title="${esc(id)}"></a>
        </div>
        <div class="player-video"><video id="video" controls autoplay></video>
          <div class="tap-seek" id="local-tap-seek" aria-hidden="true">
            <button type="button" data-overlay-seek="-10" aria-label="Назад на 10 секунд">−10 с</button>
            <button type="button" data-overlay-seek="10" aria-label="Вперёд на 10 секунд">+10 с</button>
          </div>
        </div>
        <p class="gesture-hint">Двойной клик/тап по видео: слева −10 с, справа +10 с, по центру — пауза</p>
        <div class="player-bar">
          <button class="btn btn-sm" id="prev">⏮ Пред.</button>
          <button class="btn btn-sm" id="next">След. ⏭</button>
          <button class="btn btn-sm btn-accent" id="skip-local-intro" hidden>Пропустить опенинг</button>
          <details id="intro-editor"><summary>Метки опенинга</summary><button class="btn btn-sm" id="op-start">Начало здесь</button> <button class="btn btn-sm" id="op-end">Конец здесь</button> <button class="btn btn-sm" id="op-reset">Сбросить</button><span id="op-status" aria-live="polite"></span></details>
          <button class="btn btn-sm" id="mark"></button>
          <button class="btn btn-sm" id="mini" title="Отдельное окно без рамки, поверх всех окон">⧉ В отдельном окне</button>
          <span class="grow"></span>
          <select class="select" id="subs" title="Субтитры" style="height:30px;max-width:190px"></select>
          <button class="btn btn-sm" id="sub-minus" title="Субтитры раньше на 0,5 с">−0,5с</button>
          <button class="btn btn-sm" id="sub-plus" title="Субтитры позже на 0,5 с">+0,5с</button>
          <span class="faint" id="sub-offset"></span>
          <span class="faint">
            <span class="kbd">Пробел</span> пауза
            <span class="kbd">←</span><span class="kbd">→</span> ${CONFIG.SEEK_STEP_SEC} сек
            <span class="kbd">F</span> экран
            <span class="kbd">N</span> след.
          </span>
        </div>
      </div>
      <aside class="player-side">
        <h3>${esc(entry.title)}</h3>
        <div id="files"></div>
      </aside>
    </div>`;

  const page = root.querySelector('.player-page');
  const video = page.querySelector('#video');
  const playerVideoHost = page.querySelector('.player-video');
  const theatreStage = window.TsuzukiStage?.bind(page,playerVideoHost);
  const stopUpscale=window.TsuzukiUpscale?.attach({video,tools:page.querySelector('.player-bar'),mobile:true});
  const tapSeek = page.querySelector('#local-tap-seek');
  const unbindArrows = bindArrows(playerVideoHost, () => video, {bodyFallback:true});
  let opening = null, pendingStart = null;
  const introButton = page.querySelector('#skip-local-intro');
  const opStatus = page.querySelector('#op-status');
  const localAssist=bindIntroAssist(page,page.querySelector('.player-bar'),{media:()=>video,ready:()=>!!video.currentSrc||!!video.src,key:()=>String(index),known:()=>!!opening});
  const markKey = () => 'tsuzuki:local-opening:v1:' + JSON.stringify([String(id),files[index].path || files[index].url, video.duration]);
  function drawOpening() {
    introButton.hidden = openingTarget(video,opening) === null;
    const valid = !!vodRange(video);
    for (const name of ['#op-start','#op-end']) page.querySelector(name).disabled = !valid || (name === '#op-end' && pendingStart === null);
    opStatus.textContent = pendingStart !== null ? 'Начало: '+formatTime(pendingStart)+'; найди конец.' :
      opening ? 'Сохранено: '+formatTime(opening.start)+' – '+formatTime(opening.stop) : 'Для этого файла меток нет.';
  }
  function selectOpening() { pendingStart=null; opening=null; introButton.hidden=true; drawOpening(); }
  function readOpening() {
    pendingStart=null; opening=null;
    try {
      const o=JSON.parse(localStorage.getItem(markKey()));
      if(o && Number.isFinite(o.start) && Number.isFinite(o.stop) && o.start>=0 && o.stop>o.start && o.stop<=video.duration) opening=o;
    } catch { /* local storage unavailable */ }
    drawOpening();
  }
  video.addEventListener('loadedmetadata',readOpening);
  for(const name of ['emptied','timeupdate','durationchange','seeked','progress']) video.addEventListener(name,drawOpening);
  page.querySelector('#op-start').onclick=()=>{ if (vodRange(video)) {pendingStart=video.currentTime; drawOpening();} };
  page.querySelector('#op-end').onclick=()=>{
    if(!vodRange(video) || pendingStart===null) return;
    if(video.currentTime<=pendingStart) return toast('Конец должен быть позже начала','error');
    opening={start:pendingStart,stop:video.currentTime}; pendingStart=null;
    try {localStorage.setItem(markKey(),JSON.stringify(opening));} catch { toast('Метка действует только до закрытия плеера','error'); }
    drawOpening();
  };
  page.querySelector('#op-reset').onclick=()=>{ try {localStorage.removeItem(markKey());} catch {} selectOpening(); };
  introButton.onclick=()=>{ const t=openingTarget(video,opening); if(t!==null) jump(video,t,{exact:true}); drawOpening(); };
  let tapSeekTimer = null;
  const showTapSeek = () => {
    if (!tapSeek) return;
    tapSeek.classList.add('on');
    clearTimeout(tapSeekTimer);
    tapSeekTimer = setTimeout(() => tapSeek.classList.remove('on'), 2200);
  };
  const seekBy = (delta) => {
    if (!jump(video, video.currentTime + delta)) return;
    showTapSeek();
  };
  // ИЗМЕНЕНО: скип ±10 секунд — поверх видео и с автоскрытием.
  const detachSeekGestures = attachSeekGestures(playerVideoHost || video, {
    getTime: () => video.currentTime,
    duration: () => video.duration,
    setTime: (value) => { jump(video,value); },
    toggle: () => { if (video.paused) video.play().catch(() => {}); else video.pause(); },
  });
  tapSeek?.querySelectorAll('[data-overlay-seek]').forEach((button) => {
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      seekBy(Number(button.dataset.overlaySeek) || 0);
    });
  });
  playerVideoHost?.addEventListener('pointermove', showTapSeek, { passive: true });
  playerVideoHost?.addEventListener('touchstart', showTapSeek, { passive: true });
  setTimeout(showTapSeek, 900);

  // ---------- Субтитры (ДОБАВЛЕНО В 1.4) ----------
  let subs = [];
  let subOffset = 0; // секунды: + позже, − раньше
  let subUrl = null;

  // Сдвигаем все времена в WebVTT на offset секунд (для рассинхрона)
  function shiftVtt(vtt, offset) {
    if (!offset) return vtt;
    const pad = (n, w = 2) => String(Math.floor(n)).padStart(w, '0');
    const fmt = (sec) => {
      const s = Math.max(0, sec);
      const h = Math.floor(s / 3600);
      const m = Math.floor((s % 3600) / 60);
      const ss = Math.floor(s % 60);
      const ms = Math.round((s - Math.floor(s)) * 1000);
      return `${pad(h)}:${pad(m)}:${pad(ss)}.${pad(ms, 3)}`;
    };
    const parse = (t) => {
      const m = String(t).match(/^(\d+):(\d{2}):(\d{2})[.,](\d{1,3})$/);
      if (!m) return null;
      return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000;
    };
    return String(vtt).replace(/(\d{1,2}:\d{2}:\d{2}[.,]\d{1,3})\s*-->\s*(\d{1,2}:\d{2}:\d{2}[.,]\d{1,3})/g, (all, a, b) => {
      const start = parse(a);
      const end = parse(b);
      if (start == null || end == null) return all;
      return `${fmt(start + offset)} --> ${fmt(end + offset)}`;
    });
  }

  function clearTrack() {
    page.querySelectorAll('track').forEach((t) => t.remove());
    if (subUrl) { URL.revokeObjectURL(subUrl); subUrl = null; }
  }

  async function applySubs() {
    const sel = page.querySelector('#subs');
    const idx = Number(sel.value);
    clearTrack();
    page.querySelector('#sub-offset').textContent = subOffset ? `сдвиг ${subOffset > 0 ? '+' : ''}${subOffset.toFixed(1)} с` : '';
    if (!Number.isInteger(idx) || !subs[idx]) return;
    try {
      const res = await window.api.subtitleRead(subs[idx].path);
      if (!res || !res.ok) throw new Error('Не удалось прочитать субтитры');
      const vtt = shiftVtt(res.vtt, subOffset);
      subUrl = URL.createObjectURL(new Blob([vtt], { type: 'text/vtt' }));
      const track = document.createElement('track');
      track.kind = 'subtitles';
      track.label = subs[idx].label;
      track.srclang = /rus|ru/i.test(subs[idx].label) ? 'ru' : 'ru';
      track.default = true;
      track.src = subUrl;
      video.appendChild(track);
      setTimeout(() => {
        try { video.textTracks[0].mode = 'showing'; } catch { /* трек ещё не загрузился */ }
      }, 300);
    } catch (err) {
      toast('Субтитры: ' + err.message, 'error');
    }
  }

  async function refreshSubs() {
    subOffset = 0;
    clearTrack();
    subs = [];
    try { subs = await window.api.subtitleFind(files[index].path); } catch { subs = []; }
    const sel = page.querySelector('#subs');
    sel.innerHTML = `<option value="">Субтитры выкл</option>`
      + subs.map((s, i) => `<option value="${i}">${esc(s.label)}</option>`).join('');
    sel.disabled = !subs.length;
    page.querySelector('#sub-minus').disabled = !subs.length;
    page.querySelector('#sub-plus').disabled = !subs.length;
    if (subs.length) {
      sel.value = '0'; // если рядом лежат субтитры — включаем сразу
      applySubs();
    } else {
      page.querySelector('#sub-offset').textContent = '';
    }
  }

  page.querySelector('#subs').addEventListener('change', applySubs);
  page.querySelector('#sub-minus').addEventListener('click', () => { subOffset -= 0.5; applySubs(); });
  page.querySelector('#sub-plus').addEventListener('click', () => { subOffset += 0.5; applySubs(); });

  // ---------- Отрисовка ----------
  function drawSide() {
    page.querySelector('#files').innerHTML = files
      .map((f, i) => {
        const ep = episodeOf[i];
        const w = store.isWatched(id, ep);
        return `<div class="file ${i === index ? 'current' : ''} ${w ? 'watched' : ''}" data-i="${i}" title="${esc(f.name)}">
          <span class="num">${ep}</span><span class="fname">${esc(f.name)}</span>${w ? '<span class="mark">✓</span>' : ''}
        </div>`;
      })
      .join('');
    page.querySelector('.file.current')?.scrollIntoView({ block: 'nearest' });
  }

  function drawBar() {
    const ep = episodeOf[index];
    page.querySelector('#ptitle').textContent = `${entry.title} — ${ep} серия`;
    page.querySelector('#prev').disabled = index === 0;
    page.querySelector('#next').disabled = index === files.length - 1;
    page.querySelector('#mark').textContent = store.isWatched(id, ep) ? '✓ Просмотрена' : 'Отметить просмотренной';
    page.querySelector('#mark').classList.toggle('btn-accent', store.isWatched(id, ep));
  }

  function play(i) {
    detachSeekGestures.reset();
    if (video.readyState && video.currentTime>0 && !video.ended && i!==index)
      store.savePosition(id, files[index].name, video.currentTime);
    lastSave = 0;
    index = i;
    markedThisFile = store.isWatched(id, episodeOf[i]);
    video.src = files[i].url;
    selectOpening();
    // ДОБАВЛЕНО В 1.6.3: при возврате из мини-плеера продолжаем с того же места
    if (resumeAt > 0) {
      const at = resumeAt;
      resumeAt = 0;
      video.addEventListener('loadedmetadata', () => { try { video.currentTime = at; } catch { /* ignore */ } }, { once: true });
    }
    // меняем адрес без перезагрузки раздела (чтобы «Назад» работал как надо)
    history.replaceState(null, '', `#/player/${id}/${i}`);
    drawSide();
    drawBar();
    refreshSubs(); // ДОБАВЛЕНО В 1.4: подхватываем субтитры рядом с файлом
    updatePresence(); // ДОБАВЛЕНО В 1.5: статус в Discord
  }

  // ---------- Статус в Discord (ДОБАВЛЕНО В 1.5) ----------
  // Показываем только при просмотре своих файлов и только если включено
  // в «Настройках» и указан DISCORD_CLIENT_ID в src/main/settings.js.
  // ИЗМЕНЕНО В 1.6.2: отправка идёт через api/presence.js — он сам проверяет
  // настройку, бережёт лимит Discord и после плеера возвращает статус раздела.
  let presenceStart = Date.now();
  function updatePresence() {
    presenceStart = Date.now();
    setPlaying({
      title: entry.title,
      episode: episodeOf[index],
      total: entry.episodes || 0,
      startedAt: presenceStart,
    });
  }
  function clearPresence() {
    setPlaying(null);
  }

  // ---------- События видео ----------
  video.addEventListener('loadedmetadata', () => {
    const pos = store.getPosition(id, files[index].name);
    if (pos > 10 && pos < video.duration - 30) {
      video.currentTime = pos;
      toast(`Продолжаем с ${formatTime(pos)}`);
    }
  });

  for (const event of ['pause','seeked']) video.addEventListener(event,()=>{
    if(video.readyState && !video.ended) store.savePosition(id,files[index].name,video.currentTime);
  });
  video.addEventListener('timeupdate', () => {
    if (!video.duration) return;
    const now = video.currentTime;
    if (Math.abs(now - lastSave) >= CONFIG.SAVE_POSITION_EVERY_SEC) {
      lastSave = now;
      store.savePosition(id, files[index].name, now);
    }
    if (!markedThisFile && (now / video.duration) * 100 >= CONFIG.AUTO_MARK_PERCENT) {
      markedThisFile = true;
      store.setEpisodeWatched({ id: entry.id, ...asAnime(entry) }, episodeOf[index], true);
      toast(`${episodeOf[index]} серия отмечена просмотренной`, 'ok');
      drawSide();
      drawBar();
    }
  });

  video.addEventListener('ended', () => {
    store.savePosition(id, files[index].name, 0); // досмотрел — в следующий раз с начала
    if (CONFIG.AUTOPLAY_NEXT && index < files.length - 1) play(index + 1);
  });

  video.addEventListener('error', () => {
    toast('Этот файл не воспроизводится встроенным плеером (неподдерживаемый кодек). Открываю в системном плеере.', 'error');
    window.api.openPath(files[index].path);
  });

  // ---------- Кнопки ----------
  // ---------- Мини-плеер: отдельное окно без рамки, поверх всех окон (ДОБАВЛЕНО В 1.6.3) ----------
  const miniBtn = page.querySelector('#mini');
  if (!window.api || !window.api.openMini) {
    if (miniBtn) miniBtn.style.display = 'none';
  } else if (miniBtn) {
    miniBtn.addEventListener('click', async () => {
      if (!document.fullscreenElement) theatreStage?.close();
      if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
      video.pause();
      const res = await window.api.openMini({
        id: entry.id,
        title: entry.title,
        total: entry.episodes || 0,
        index,
        time: video.currentTime || 0,
        discord: !!CONFIG.DISCORD_PRESENCE,
        list: files.map((f, i) => ({ url: f.url, name: f.name, ep: episodeOf[i] })),
      }).catch((err) => ({ ok: false, error: err.message }));
      if (!res || !res.ok) toast('Не удалось открыть отдельное окно', 'error');
      else toast('Мини-плеер: без рамки, поверх всех окон (булавка 📌 переключает)', 'ok');
    });
  }
  // когда в мини-окне переключили серию или закрыли — синхронизируемся
  const offMini = window.api && window.api.onMiniEvent ? window.api.onMiniEvent((ev) => {
    if (!ev || !ev.type) return;
    if (ev.type === 'update' && Number.isInteger(ev.index) && ev.index !== index) {
      index = ev.index;
      video.src = files[index].url;
      history.replaceState(null, '', `#/player/${id}/${index}`);
      drawSide();
      drawBar();
      refreshSubs();
      updatePresence();
      return;
    }
    if (ev.type === 'closed') {
      const target = Number.isInteger(ev.index) ? Math.max(0, Math.min(ev.index, files.length - 1)) : index;
      resumeAt = Number(ev.time) || 0;
      play(target);
      updatePresence();
      toast('Мини-плеер закрыт — продолжаем здесь', 'ok');
    }
  }) : null;

  page.querySelector('#prev').addEventListener('click', () => index > 0 && play(index - 1));
  page.querySelector('#next').addEventListener('click', () => index < files.length - 1 && play(index + 1));
  page.querySelector('#mark').addEventListener('click', () => {
    const ep = episodeOf[index];
    store.toggleEpisode({ id: entry.id, ...asAnime(entry) }, ep);
    markedThisFile = store.isWatched(id, ep);
    drawSide();
    drawBar();
  });
  page.querySelector('#files').addEventListener('click', (e) => {
    const f = e.target.closest('[data-i]');
    if (f) play(Number(f.dataset.i));
  });

  // ---------- Горячие клавиши (меняй как хочешь) ----------
  function onKey(e) {
    if (e.target.tagName === 'INPUT') return;
    switch (e.code) {
      case 'Space':      e.preventDefault(); video.paused ? video.play() : video.pause(); break;
      case 'ArrowUp':    e.preventDefault(); video.volume = Math.min(1, video.volume + 0.1); break;
      case 'ArrowDown':  e.preventDefault(); video.volume = Math.max(0, video.volume - 0.1); break;
      case 'KeyM':       video.muted = !video.muted; break;
      case 'KeyF':       e.preventDefault(); if(!e.repeat){if(theatreStage)theatreStage.toggle();else if(document.fullscreenElement)document.exitFullscreen()?.catch(()=>{});else playerVideoHost.requestFullscreen?.()?.catch(()=>{});} break;
      case 'KeyN':       if (index < files.length - 1) play(index + 1); break;
      case 'KeyP':       if (index > 0) play(index - 1); break;
    }
  }
  document.addEventListener('keydown', onKey);

  play(index);

  // При уходе со страницы: запоминаем позицию, снимаем клавиши, останавливаем видео
  return () => {
    theatreStage?.destroy();
    localAssist.stop();
    stopUpscale?.();
    unbindArrows();
    detachSeekGestures();
    clearTimeout(tapSeekTimer);
    if (video.currentTime > 0 && !video.ended) store.savePosition(id, files[index].name, video.currentTime);
    document.removeEventListener('keydown', onKey);
    if (offMini) offMini(); // ДОБАВЛЕНО В 1.6.3: отписываемся от событий мини-плеера
    clearTrack(); // ДОБАВЛЕНО В 1.4: освобождаем субтитры
    clearPresence(); // ДОБАВЛЕНО В 1.5: убираем статус в Discord
    video.pause();
    video.removeAttribute('src');
    video.load();
  };
}

function asAnime(e) {
  return {
    russian: e.title, name: e.name, kind: e.kind, status: e.animeStatus,
    episodes: e.episodes, episodesAired: e.episodesAired,
    poster: { mainUrl: e.poster }, airedOn: { year: e.year },
  };
}
