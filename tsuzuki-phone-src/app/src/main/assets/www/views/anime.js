import { isBlocked } from '../api/blocklist.js';
// ============================================================
//  СТРАНИЦА АНИМЕ: описание, статус в списке, серии, где смотреть.
// ============================================================

// ------------------------------------------------------------
//  ИЗМЕНЕНО В 1.1 (02.11.2026):
//  - блок «Сезоны и части» с переключателем OVA/спешлов
//  - блок «Статистика Shikimori»
// ------------------------------------------------------------

import { officialSearchHtml, openOfficialSearch } from '../components/source-notice.js';
import { titleExtras, sourceHtml } from '../components/title-extras.js';
import { CONFIG } from '../config.js';
import { getAnime, getFranchise, getLocalFranchise, clearFranchiseCache, retryCatalogConnection, votesOf } from '../api/shikimori.js';
import { shortNumber } from '../components/card.js';
import * as store from '../store.js';
import {
  esc, titleOf, kindLabel, animeStatusLabel, cleanDescription, airedEpisodes,
  parseEpisodeNumber, formatDate, plural, toast, confirmDialog,
} from '../utils.js';

// Keep artwork dimensions even when neither provider image is available.
function posterTile(cls,title,primary,alternate,lazy=true) {
  const url=primary||alternate;
  const label=Array.from((title||'◇').trim()||'◇').slice(0,2).join('').toUpperCase();
  return `<span aria-hidden="true" class="${cls} cover-tile" data-monogram="${esc(label)}">${url ? `<img data-cover src="${esc(url)}" data-alt-cover="${esc(alternate&&alternate!==url?alternate:'')}" ${lazy?'loading="lazy"':''} alt="">` : ''}</span>`;
}

// Кеш: то, что уже видели в каталоге, показываем сразу, пока грузятся подробности
const cache = new Map();
const details = new Set();
const railMemory = new Map();
function cacheAnime(a,full=false) {
  const key=String(a.id);
  if (!full && details.has(key)) return;
  cache.delete(key);cache.set(key,a);
  if(full)details.add(key);
  if(cache.size>500){const oldest=cache.keys().next().value;cache.delete(oldest);details.delete(oldest);}
}
export const rememberAnime = (a) => cacheAnime(a);


// Какие видео с Shikimori показывать как трейлеры
// Ролики с такими словами в названии не показываем (фанатские переводы)
const HIDE_VIDEO_NAMES = /озвучка|субтитры|voice|fandub/i;
const VIDEO_KINDS = { pv: 'Трейлер', op: 'Опенинг', ed: 'Эндинг', character_trailer: 'Трейлер персонажа' };

export async function render(root, [id]) {
  const stored = store.getEntry(id);
  const manual = stored?.manual ? stored : null;

  let anime = manual ? animeFromEntry(manual) : (cache.get(String(id)) || (stored?.title ? animeFromEntry(stored) : null));
  let full = !!manual || details.has(String(id));
  let detailError = '', detailBusy = false;
  let extra = '';
  let files = [];            // видео в привязанной папке
  let fileByEp = new Map();  // номер серии → индекс файла
  let seasons = manual ? [] : getLocalFranchise(anime?.franchise,id);          // все сезоны этой франшизы (Shikimori)
  let seasonOffset = railMemory.get(String(id))?.offset || 0, seasonIdle = 0, seasonTouch = false, drawQueued = false, seasonsBusy = false;
  let showExtras = !!railMemory.get(String(id))?.extras;    // показывать ли OVA, спешлы и рекапы в «Сезонах»
  const touchLayout = window.matchMedia?.('(pointer: coarse)').matches || window.innerWidth < 760;
  let noteTimer = 0, noteDraft = null, episodeTimer = 0, folderGeneration = 0;
  let railTouched = railMemory.has(String(id)), previousMarkup = '';
  let disposed = false;      // страницу уже закрыли — отложенные ответы игнорируем

  root.scrollTop = 0;
  if (!anime) root.innerHTML = '<div class="spinner"></div>';
  else draw();

  // Make cached pages interactive immediately; disconnected views never redraw or bind global listeners.
  async function loadDetails() {
    if (manual || detailBusy || disposed) return;
    detailBusy=true; detailError='';
    if(!anime)root.innerHTML='<div class="spinner"></div>';
    else draw();
    try {
      const data=await getAnime(id);
      if(disposed||!root.isConnected)return;
      if(!data)throw Error('Тайтл не найден');
      anime=data;full=true;cacheAnime(data,true);
      if(!anime.offline&&store.getEntry(id))store.ensureEntry(anime);
      const local=getLocalFranchise(anime.franchise,id);
      if(local.length)seasons=local;
      draw();refreshParts();
      if(anime.malId)titleExtras(anime.malId).then(html=>{
        if(disposed||!root.isConnected)return;
        extra=html;
        const slot=root.querySelector('[data-title-extras]');
        if(slot)slot.innerHTML=html;
      }).catch(()=>{});
    } catch(err) {
      if(disposed||!root.isConnected)return;
      detailError=String(err?.message||err);full=true;
      if(anime)draw();
      else {
        root.innerHTML=`<div class="empty" role="alert">Не удалось загрузить тайтл.<br><span class="faint">${esc(detailError)}</span><p><button class="btn" type="button" data-retry-title>Повторить</button> <a class="btn" href="#/catalog">Каталог</a></p></div>`;
        root.querySelector('[data-retry-title]').onclick=()=>{retryCatalogConnection();loadDetails();};
      }
    } finally {detailBusy=false;}
  }

  // Сезоны франшизы подгружаем отдельно — страница уже на экране
  function refreshParts(force=false) {
    if (manual || seasonsBusy || disposed || !anime || !root.isConnected) return;
    if (force) { clearFranchiseCache(); retryCatalogConnection(); }
    seasonsBusy=true; if (root.querySelector('.anime-page')) draw();
    getFranchise(anime.franchise,id)
      .then(list=>{if(!disposed&&root.isConnected)seasons=list;})
      .catch(()=>{})
      .finally(()=>{seasonsBusy=false;if(!disposed && root.isConnected && root.querySelector('.anime-page'))draw();});
  }

  async function scanFolder() {
    const folder = store.getEntry(id)?.folder;
    const request=++folderGeneration;
    let found=[];
    try {found=folder ? await window.api.listVideos(folder) : [];} catch {if (!disposed&&root.isConnected) toast('Не удалось прочитать папку с сериями','error');}
    if(disposed||!root.isConnected||request!==folderGeneration)return;
    files=Array.isArray(found)?found:[];
    fileByEp = new Map();
    files.forEach((f, i) => {
      const n = parseEpisodeNumber(f.name) ?? i + 1; // номер не нашёлся — берём по порядку
      if (!fileByEp.has(n)) fileByEp.set(n, i);
    });
  }

  // Перерисовка при любом изменении списка (например, отметил серию)
  const unsubscribe = store.onChange(() => draw());
  const onBlocklist=()=>{if (isBlocked(id)) {disposed=true;root.innerHTML='<div class="empty">Доступ к тайтлу ограничен. <a href="#/rights">Подробнее</a></div>';}else draw();};
  window.addEventListener('tsuzuki:blocklist-updated',onBlocklist);

  // ИЗМЕНЕНО В 1.9.8: анонсы и тайтлы без вышедших серий нельзя смотреть онлайн.
  function isUnreleased() {
    return anime.status === 'anons' || (airedEpisodes(anime) === 0 && anime.status !== 'released');
  }

  function flushSeasonDraw() {
    seasonIdle = 0;
    if (drawQueued && !seasonTouch && !disposed && root.isConnected) { drawQueued = false; draw(); }
  }
  function draw() {
    if (!anime || disposed || !root.isConnected) return;
    const oldPage=root.querySelector('.anime-page');
    const previousRail=oldPage?.querySelector('.seasons');
    const focused=oldPage?.contains(document.activeElement)?document.activeElement:null;
    const editing=focused?.matches('input,textarea,select');
    if (editing || (previousRail&&(seasonTouch||seasonIdle))) {drawQueued=true;return;}
    const markup=pageHtml();
    if(markup===previousMarkup&&oldPage)return;
    previousMarkup=markup;
    let anchor=null, anchorDelta=0;
    if(previousRail){
      seasonOffset=previousRail.scrollLeft;
      const left=previousRail.getBoundingClientRect().left;
      anchor=[...previousRail.querySelectorAll('.season')].find(el=>el.getBoundingClientRect().right>left);
      if(anchor)anchorDelta=anchor.getBoundingClientRect().left-left;
    }
    const focusKey=focused&&['data-act','data-ep','data-goto','data-extras','data-web'].find(k=>focused.hasAttribute(k));
    const focusValue=focusKey&&focused.getAttribute(focusKey);
    const openDescription=oldPage?.querySelector('.anime-description')?.open;
    const bulkValue=oldPage?.querySelector('.bulk-episodes input')?.value;
    const scroll=root.scrollTop;
    root.innerHTML=markup;
    const page=root.querySelector('.anime-page');
    if(openDescription!==undefined&&page.querySelector('.anime-description'))page.querySelector('.anime-description').open=openDescription;
    if(bulkValue!==undefined&&page.querySelector('.bulk-episodes input'))page.querySelector('.bulk-episodes input').value=bulkValue;
    bind(page);
    const rail=page.querySelector('.seasons');
    if(rail){
      rail.scrollLeft=seasonOffset;
      if(anchor){
        const replacement=rail.querySelector(`[data-goto="${CSS.escape(anchor.dataset.goto)}"]`);
        if(replacement)rail.scrollLeft+=replacement.getBoundingClientRect().left-rail.getBoundingClientRect().left-anchorDelta;
      } else if(!railTouched) {
        const current=rail.querySelector('.season.current');
        if(current)rail.scrollLeft=Math.max(0,rail.scrollLeft+current.getBoundingClientRect().left-rail.getBoundingClientRect().left);
      }
      const settle=()=>{clearTimeout(seasonIdle);seasonIdle=setTimeout(flushSeasonDraw,200);};
      rail.addEventListener('scroll',()=>{railTouched=true;settle();},{passive:true});
      rail.addEventListener('touchstart',()=>{railTouched=true;seasonTouch=true;},{passive:true});
      for(const event of ['touchend','touchcancel'])rail.addEventListener(event,()=>{seasonTouch=false;settle();},{passive:true});
    }
    root.scrollTop=scroll;
    if(focusKey)page.querySelector(`[${focusKey}="${CSS.escape(focusValue)}"]`)?.focus({preventScroll:true});
  }
  function flushNote() {
    clearTimeout(noteTimer);noteTimer=0;
    if(noteDraft===null)return;
    const value=noteDraft;noteDraft=null;
    if(!store.getEntry(id))store.ensureEntry(anime);
    store.setNote(id,value);
    const status=root.querySelector('[data-note-status]');
    if(status){status.textContent='Сохранено';setTimeout(()=>{if(status.textContent==='Сохранено')status.textContent='';},1500);}
  }

  // ---------- Разметка ----------
  function pageHtml() {
    const entry = store.getEntry(id);
    const title = titleOf(anime);
    const poster = anime.poster?.mainUrl || anime.poster?.previewUrl || (typeof anime.poster === 'string' ? anime.poster : '');
    const year = anime.airedOn?.year;
    const aired = airedEpisodes(anime);
    const total = anime.episodes || 0;
    const watched = entry?.watched.length || 0;

    const meta = [
      kindLabel(anime.kind) && `<span>${esc(kindLabel(anime.kind))}</span>`,
      year && `<span>${year}</span>`,
      `<span>${esc(animeStatusLabel(anime.status))}</span>`,
      (total || aired) && `<span><b>${anime.status === 'ongoing' ? `${aired} из ${total || '?'}` : total || aired}</b> ${plural(total || aired, ['серия', 'серии', 'серий'])}</span>`,
      anime.duration && `<span>по ${anime.duration} мин</span>`,
      anime.score && `<span class="score-big">★ ${Number(anime.score).toFixed(2)}</span>`,
    ].filter(Boolean).join('');

    const genres = (anime.genres || []).map((g) => `<span class="chip">${esc(g.russian)}</span>`).join('')
      + (manual ? '<span class="chip">Своя запись</span>' : '');
    const studios = (anime.studios || []).map((s) => s.name).join(', ');
    const onlineInfo = store.getOnlineState(id);
    const onlinePosition = Number(onlineInfo?.positionMs);
    const onlineResume = onlineInfo && onlineInfo.episode && Number.isFinite(onlinePosition) && onlinePosition > 1000;
    const fmtClock = (ms) => {
      const total = Math.max(0, Math.round(Number(ms) / 1000));
      const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
      return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
    };

    const localAction = files.length ? `<button class="btn btn-accent ts-local-play" data-act="play">▶ Смотреть ${store.nextEpisode(id)} серию</button>` : '';
    const onlineAction = isUnreleased()
                  ? '<button class="btn ts-unreleased" disabled>⏳ Ещё не вышло</button>'
                  : `<button class="btn btn-online" data-act="${onlineResume ? 'continue' : 'online'}" ${onlineResume ? `data-continue-tr="${esc(onlineInfo.tr || '')}" data-continue-season="${Number(onlineInfo.season) || 0}" data-continue-ep="${Number(onlineInfo.episode) || 1}"` : ''}>${onlineResume ? `▶︎ Продолжить серию ${Number(onlineInfo.episode) || 1} · ${fmtClock(onlinePosition)}` : '▶︎ Смотреть'}</button>`;
    const togetherAction = !isUnreleased() ? '<a class="btn ts-together" href="#/watch-party">Смотреть вместе</a>' : '';

    return `
      <div class="anime-page">
        ${window.__deviceType === 'phone' ? `<div class="mobile-back-bar"><button class="mobile-back" data-act="back" aria-label="Назад"><span aria-hidden="true">←</span></button><span>${esc(title)}</span></div>` : ''}
        <div class="hero">
          <div class="hero-bg" style="background-image:url('${esc(poster)}')"></div>
          <div class="hero-fade"></div>
          <div class="hero-inner">
            ${posterTile('hero-poster',title,poster,anime.poster?.previewUrl,false)}
            <div class="hero-info">
              <a class="back" href="#/catalog" data-act="back">← Назад</a>
              <h1 class="anime-title">${esc(title)}</h1>
              ${anime.offline ? '<div class="muted">Сохранённая карточка</div>' : ''}
              <div class="anime-sub">${esc([anime.name, anime.japanese].filter(Boolean).join(' · '))}</div>
              <div class="meta-row">${meta}</div>
              <div class="chips">${genres}</div>
              ${studios ? `<div class="muted" style="margin-top:12px">Студия: ${esc(studios)}</div>` : ''}
              ${anime.nextEpisodeAt ? `<div class="muted" style="margin-top:6px">Следующая серия: <b>${esc(formatDate(anime.nextEpisodeAt))}</b></div>` : ''}

              <div class="actions">
                ${onlineAction + localAction}
                ${(() => {
                  const st = CONFIG.STATUSES.find((s) => s.id === entry?.status);
                  return `<button class="btn status-btn" data-act="status-menu"${st ? ` style="--status-color:${st.color}"` : ''}>
                    <span class="status-dot"${st ? ` style="background:${st.color}"` : ''}></span>${st ? esc(st.label) : '＋ В список'}<span class="status-arrow">▾</span>
                  </button>`;
                })()}
                ${togetherAction}
                <select class="select" data-act="score" title="Твоя оценка">
                  <option value="0">Оценка</option>
                  ${[10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map((n) => `<option value="${n}" ${entry?.score === n ? 'selected' : ''}>★ ${n}</option>`).join('')}
                </select>
                ${manual ? `<button class="btn btn-sm btn-ghost" data-act="edit">✎ Редактировать</button>
                            <button class="btn btn-sm btn-danger" data-act="delete">Удалить</button>` : ''}
                ${watched ? `<span class="muted">Просмотрено ${watched}${total ? ' из ' + total : ''}</span>` : ''}
              </div>
            </div>
          </div>
        </div>

        <div class="section">
          ${seasonsHtml()}
          ${episodesHtml(entry)}
          ${watchHtml(entry)}
          ${shikiStatsHtml()}
          ${trailersHtml()}
          ${anime.description ? `<details class="anime-description" ${window.__deviceType === 'phone' ? '' : 'open'}><summary>Описание</summary><div class="description">${esc(cleanDescription(anime.description))}</div></details>` : ''}
          ${sourceHtml(anime)}
          <section data-title-extras>${extra}</section>
          ${noteHtml()}
          ${relatedHtml()}
          ${detailError ? `<p class="muted" role="status">Подробности пока недоступны. <button class="btn btn-sm" data-act="retry-title">Повторить</button></p>` : !full ? '<div class="spinner"></div>' : ''}
        </div>
      </div>`;
  }

  function episodesHtml(entry) {
    const aired = airedEpisodes(anime);
    const maxWatched = Math.max(0, ...(entry?.watched || []));
    const maxFile = Math.max(0, ...fileByEp.keys());
    const count = Math.max(anime.episodes || 0, aired, maxWatched, maxFile);
    if (!count) {
      return `<h2>Серии</h2><div class="muted">Количество серий пока неизвестно.
        <button class="btn btn-sm" data-act="plus">+1 серия</button> (отмечено: ${entry?.watched.length || 0})</div>`;
    }
    let buttons = '';
    for (let n = 1; n <= count; n++) {
      const unavailable = n > aired;
      const cls = [
        'ep',
        entry?.watched.includes(n) && 'watched',
        unavailable && 'unaired',
        fileByEp.has(n) && 'has-file',
      ].filter(Boolean).join(' ');
      buttons += `<button class="${cls}" data-ep="${n}"${unavailable && !fileByEp.has(n) ? ' disabled' : ''}>${n}</button>`;
    }
    return `
      <h2>Серии <span class="muted">${touchLayout ? 'тап — смотреть, долгое нажатие — отметить до этой' : `клик — смотреть, Alt+клик — отметить/снять, правый клик — отметить все до этой${fileByEp.size ? ', двойной клик — свой файл' : ''}`}</span></h2>
      ${isUnreleased() ? '<p class="muted" style="margin:-4px 0 12px">Тайтл ещё не вышел — серии появятся после премьеры.</p>' : ''}
      ${touchLayout && aired > 0 ? `<div class="bulk-episodes"><label>Серия <input class="input" type="number" inputmode="numeric" min="1" max="${aired}" value="1" style="width:6em"></label> <button type="button" class="btn btn-sm" data-bulk>Отметить до этой серии</button></div>` : ''}
      <div class="episodes">${buttons}</div>
      <div class="legend">
        <span><span class="dot" style="background:var(--accent)"></span> просмотрена</span>
        ${fileByEp.size ? '<span><span class="dot" style="background:var(--good)"></span> есть файл</span>' : ''}
        ${aired < count ? '<span style="opacity:.5">▢ ещё не вышла</span>' : ''}
      </div>`;
  }

  function watchHtml(entry) {
    if (isUnreleased()) {
      return `
        <h2>Где смотреть</h2>
        <div class="watch-box">
          <div class="box">
            <h3>Онлайн с озвучками</h3>
            <p>Тайтл ещё не вышел: онлайн-просмотр и остальные плееры появятся после премьеры.</p>
            <div class="row"><button class="btn" disabled>Ещё не вышло</button></div>
          </div>
        </div>`;
    }
    const folder = entry?.folder;
    return `
      <h2>Где смотреть</h2>
      <div class="watch-box">
        <div class="box">
          <h3>Онлайн с озвучками</h3>
          <p>Kodik: авторские озвучки и субтитры. Плеер открывается прямо в приложении, без перехода в браузер.</p>
          <div class="row">
            <button class="btn btn-online" data-act="online">▶ Смотреть</button>
            <a class="btn" href="#/streams/${esc(id)}">Другие плееры</a>
          </div>
        </div>
        <div class="box">
          <h3>Свои файлы</h3>
          ${folder
            ? `<div class="path">${esc(folder)}</div>
               <p>Найдено ${files.length} ${plural(files.length, ['видеофайл', 'видеофайла', 'видеофайлов'])}</p>`
            : `<p>Укажи папку с сериями на диске — приложение само найдёт номера серий и отметит просмотренное.</p>`}
          <div class="row">
            <button class="btn btn-sm" data-act="folder">${folder ? 'Сменить папку' : 'Выбрать папку'}</button>
            ${folder ? `<button class="btn btn-sm btn-ghost" data-act="open-folder">Открыть в проводнике</button>
                        <button class="btn btn-sm btn-ghost" data-act="rescan">Обновить</button>` : ''}
          </div>
        </div>

      </div>`;
  }

  // Все сезоны франшизы по порядку выхода; точка — твой статус
  function seasonsHtml() {
    const visibleSeasons = seasons.filter(a=>!isBlocked(a.id));
    if (visibleSeasons.length < 2 && !(seasons.partial && anime.franchise)) return '';
    // Основное — сериалы, фильмы и ONA; остальное (OVA, спешлы, рекапы) по кнопке
    const MAIN = ['tv', 'movie', 'ona'];
    const main = visibleSeasons.filter((a) => MAIN.includes(a.kind) || String(a.id) === String(id));
    const extras = visibleSeasons.length - main.length;
    const list = showExtras ? visibleSeasons : main;
    if (list.length < 2 && !extras && !(seasons.partial && anime.franchise)) return '';
    return `<div class="season-head">
      <h2>Сезоны и части <span class="muted">${seasons.partial ? 'неполный список' : 'по порядку выхода'}</span></h2>
      ${seasons.partial ? `<button type="button" class="parts-refresh" aria-label="Обновить список частей" data-act="retry-parts"${seasonsBusy ? ' disabled' : ''}>${seasonsBusy ? 'Загрузка…' : 'Обновить'}</button>` : ''}
      ${extras ? `<div class="season-filter" role="group" aria-label="Что показывать">
        <button type="button" class="season-filter-btn ${showExtras ? '' : 'on'}" data-extras="0" aria-pressed="${!showExtras}">Только основное</button>
        <button type="button" class="season-filter-btn ${showExtras ? 'on' : ''}" data-extras="1" aria-pressed="${showExtras}">Со спешлами (${extras})</button>
      </div>` : ''}
    </div>
      <div class="seasons" role="region" aria-label="Сезоны и части">
        ${list.map((a, i) => {
          const e = store.getEntry(a.id);
          const st = e?.status ? CONFIG.STATUSES.find((x) => x.id === e.status) : null;
          const current = String(a.id) === String(id);
          return `
            <a href="#/anime/${encodeURIComponent(a.id)}" class="season ${current ? 'current' : ''}" data-goto="${esc(a.id)}"${current?' aria-current="page"':''} title="${esc(titleOf(a))}">
              ${posterTile('season-ph',titleOf(a),a.poster?.mainUrl,a.poster?.previewUrl)}
              <div class="season-num">${i + 1}</div>
              ${st ? `<span class="card-badge" style="background:${st.color}" title="${esc(st.label)}"></span>` : ''}
              <div class="season-title">${esc(titleOf(a))}</div>
              <div class="season-meta">${esc([kindLabel(a.kind), a.airedOn?.year, a.episodes ? a.episodes + ' эп.' : ''].filter(Boolean).join(' · '))}</div>
            </a>`;
        }).join('')}
      </div>`;
  }

  // Настоящая статистика с Shikimori: как оценивают и сколько людей смотрит
  function shikiStatsHtml() {
    const scores = (anime.scoresStats || []).filter((x) => x.score);
    const statuses = anime.statusesStats || [];
    if (!scores.length && !statuses.length) return '';
    const votes = votesOf(anime);
    const maxCount = Math.max(1, ...scores.map((x) => x.count));
    const people = statuses.reduce((sum, x) => sum + x.count, 0);
    const avg = votes ? scores.reduce((sum, x) => sum + x.score * x.count, 0) / votes : 0;
    const STATUS_LABELS = { planned: 'Запланировали', watching: 'Смотрят', completed: 'Просмотрели', on_hold: 'Отложили', dropped: 'Бросили' };
    const order = ['completed', 'watching', 'planned', 'on_hold', 'dropped'];
    const mine = store.getEntry(id)?.score || 0;

    return `<h2>Статистика Shikimori <span class="muted">${shortNumber(votes)} оценок · ${shortNumber(people)} в списках</span></h2>
      <div class="shiki-stats">
        <div class="box">
          <h3>Оценки зрителей</h3>
          <p>Средняя ${avg.toFixed(2)}${mine ? ` · твоя ${mine}` : ''}</p>
          <div class="score-bars">
            ${[...scores].sort((a, b) => b.score - a.score).map((x) => `
              <div class="score-row ${x.score === mine ? 'mine' : ''}">
                <span class="score-n">${x.score}</span>
                <div class="score-track"><div class="score-fill" style="width:${(x.count / maxCount) * 100}%"></div></div>
                <span class="score-c">${shortNumber(x.count)}</span>
              </div>`).join('')}
          </div>
        </div>
        <div class="box">
          <h3>В списках у людей</h3>
          <p>Сколько пользователей Shikimori добавили тайтл к себе</p>
          <div class="status-bars">
            ${order.map((k) => statuses.find((x) => x.status === k)).filter(Boolean).map((x) => {
              const st = CONFIG.STATUSES.find((s) => s.id === x.status);
              return `
                <div class="score-row">
                  <span class="status-n">${STATUS_LABELS[x.status] || x.status}</span>
                  <div class="score-track"><div class="score-fill" style="width:${people ? (x.count / people) * 100 : 0}%;background:${st?.color || 'var(--accent)'}"></div></div>
                  <span class="score-c">${people ? Math.round((x.count / people) * 100) : 0}%</span>
                </div>`;
            }).join('')}
          </div>
        </div>
      </div>`;
  }

  function trailersHtml() {
    const vids = (anime.videos || [])
      .filter((v) => VIDEO_KINDS[v.kind] && /youtu\.?be/.test(v.url))
      // любительские озвучки и сабы пропускаем — оставляем официальные ролики
      .filter((v) => !HIDE_VIDEO_NAMES.test(v.name || ''))
      .slice(0, 8);
    if (!vids.length) return '';
    return `<h2>Трейлеры и видео</h2><div class="trailers">
      ${vids.map((v) => `<button class="btn btn-sm" data-web="${esc(v.url)}">▶ ${esc(VIDEO_KINDS[v.kind])}${v.name ? ': ' + esc(v.name) : ''}</button>`).join('')}
    </div>`;
  }

  function relatedHtml() {
    const direct = new Set(['Prequel','Sequel','SideStory','ParentStory','SpinOff','AlternativeVersion','AlternativeSetting','Summary','FullStory']);
    const seen = new Set([String(anime.id)]);
    const rel = (anime.related || []).filter(r => {
      if (!r.anime || isBlocked(r.anime.id) || ![...direct].some(k => k.toLowerCase() === String(r.relationKind).toLowerCase().replace(/_/g, '')) || seen.has(String(r.anime.id))) return false;
      seen.add(String(r.anime.id));
      return true;
    }).slice(0, 12);
    if (!rel.length) return '';
    return `<h2>Связанное</h2><div class="related">
      ${rel.map((r) => `
        <a class="rel" href="#/anime/${encodeURIComponent(r.anime.id)}" data-goto="${esc(r.anime.id)}">
          ${posterTile('rel-poster',titleOf(r.anime),r.anime.poster?.previewUrl,r.anime.poster?.mainUrl)}
          <div>
            <div class="rel-type">${esc(r.relationText)} · ${esc(kindLabel(r.anime.kind))} ${r.anime.airedOn?.year || ''}</div>
            <div class="rel-name">${esc(titleOf(r.anime))}</div>
          </div>
        </a>`).join('')}
    </div>`;
  }

  // ---------- Действия ----------
  function openPlayer(ep) {
    const index = fileByEp.has(ep) ? fileByEp.get(ep) : 0;
    location.hash = `#/player/${id}/${index}`;
  }

  // Один клик по номеру серии: сначала выбор плеера, затем запуск.
  // 'auto' — плеер сам сопоставит плоский номер Shikimori с сезоном/серией
  // Kodik (у озвучек бывает разбивка на сезоны с нумерацией серий заново с 1).
  // Отметку ставит плеер после того, как реально найдёт серию.
  function openEpisodeOnline(n) {
    if (isUnreleased() || Number(n) > airedEpisodes(anime)) {
      toast('Эта серия ещё не вышла', 'error');
      return;
    }
    openWatchChooser(n);
  }

  // ДОБАВЛЕНО В 1.8.5: перед просмотром — выбор плеера (Kodik, AniLibria,
  // свои файлы, своя ссылка). Кнопка «Смотреть» открывает этот выбор.
  function openWatchChooser(episode) {
    if (isUnreleased() || (episode && Number(episode) > airedEpisodes(anime))) {
      toast('Тайтл или серия ещё не вышли', 'error');
      return;
    }
    const opener = document.activeElement && document.activeElement !== document.body
      && typeof document.activeElement.focus === 'function' ? document.activeElement : null;
    document.querySelector('.watch-chooser')?.remove();
    const folder = store.getEntry(id)?.folder;
    const hasFiles = !!folder && files.length > 0;
    const el = document.createElement('div');
    el.className = 'watch-chooser';
    el.innerHTML = `
      <div class="wc-backdrop" data-wc="close"></div>
      <div class="wc-sheet" role="dialog" aria-modal="true" aria-label="Онлайн-просмотр">
        <div class="wc-grip"></div>
        <div class="wc-head"><h2>Где смотреть</h2><button class="wc-close" data-wc="close" aria-label="Закрыть">✕</button></div>
        ${officialSearchHtml()}
        <button type="button" class="btn btn-ghost wc-all" data-show-external aria-expanded="false" aria-controls="wc-third-party">Сторонние источники <span aria-hidden="true">⌄</span></button>
        <div id="wc-third-party" hidden>
        <p class="wc-sub">Наличие прав на конкретное видео не проверено.</p>
        <div class="wc-options">
          <button class="wc-option" data-wc-source="kodik">
            <span class="wc-ico">🎙</span>
            <span class="wc-body"><b>Kodik</b><span>сторонний видеосервис</span></span>
            <span class="wc-go">›</span>
          </button>
          <button class="wc-option" data-wc-source="libria">
            <span class="wc-ico">⚡</span>
            <span class="wc-body"><b>AniLibria</b><span>сторонний видеосервис</span></span>
            <span class="wc-go">›</span>
          </button>
          <button class="wc-option" data-wc-source="direct">
            <span class="wc-ico">🔗</span>
            <span class="wc-body"><b>Своя ссылка</b><span>MP4/HLS по прямой ссылке</span></span>
            <span class="wc-go">›</span>
          </button>
        </div>
        <a class="btn btn-ghost wc-all" href="#/streams/${esc(id)}">Плееры и свои ссылки</a></div>
        <button class="btn btn-ghost wc-all" data-wc-source="files" ${hasFiles ? '' : 'disabled'}>Свои файлы · ${hasFiles ? 'серий: ' + files.length : 'папка не выбрана'}</button>
        <a class="wc-rights" href="#/rights">Правообладателям</a>
      </div>`;
    document.body.appendChild(el);
    requestAnimationFrame(() => {
      el.classList.add('open');
      el.querySelector('[data-official-search]')?.focus({ preventScroll: true });
    });
    const previousCloseTsStudio = window.closeTsStudio;
    let closed = false;
    const restoreOpener = () => {
      if (opener && opener.isConnected && typeof opener.focus === 'function') {
        opener.focus({ preventScroll: true });
        opener.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    };
    const close = (restore = true) => {
      if (closed) return;
      closed = true;
      el.classList.remove('open');
      setTimeout(() => el.remove(), 180);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('hashchange', closeStudio);
      if (window.closeTsStudio === closeStudio) window.closeTsStudio = previousCloseTsStudio;
      if (restore) requestAnimationFrame(restoreOpener);
    };
    const closeStudio = () => { close(); return true; };
    window.closeTsStudio = closeStudio;
    window.addEventListener('hashchange', closeStudio);
    const onKey = (event) => { if (event.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    el.addEventListener('click', (event) => {
      if (event.target.closest('[data-wc="close"]')) return close();
      const official = event.target.closest('[data-official-search]');
      if (official) { openOfficialSearch(official, anime); return; }
      const toggle = event.target.closest('[data-show-external]');
      if (toggle) {
        const panel = el.querySelector('#wc-third-party');
        panel.hidden = !panel.hidden;
        toggle.setAttribute('aria-expanded', String(!panel.hidden));
        if (!panel.hidden) panel.querySelector('button').focus();
        return;
      }
      const button = event.target.closest('[data-wc-source]');
      if (!button || button.disabled) return;
      const source = button.dataset.wcSource;
      close(false);
      if (source === 'kodik') {
        location.hash = episode ? `#/watch/${id}//auto/${episode}` : `#/watch/${id}`;
        return;
      }
      if (source === 'libria' || source === 'direct') {
        try { sessionStorage.setItem('tsuzuki.streams.focus', source === 'libria' ? 'libria' : 'direct'); } catch { /* ignore */ }
        location.hash = `#/streams/${id}`;
        return;
      }
      if (source === 'files') openPlayer(episode || store.nextEpisode(id));
    });
  }

  // ДОБАВЛЕНО В 1.4: заметка к тайтлу и подборки
  function noteHtml() {
    const e = store.getEntry(id);
    return `<h2>Заметка <span class="muted">только для тебя</span></h2>
      <textarea class="input note-area" data-note placeholder="Что запомнить об этом тайтле: где смотреть, с кем, на чём остановился…">${esc(noteDraft ?? e?.note ?? '')}</textarea>
      <div class="row" style="margin-top:8px;align-items:center">
        <button class="btn btn-sm" data-act="collections">🗂 В подборку</button>
        <span class="faint" data-note-status></span>
      </div>`;
  }

  // ДОБАВЛЕНО В 1.8.9: красивый выбор статуса вместо системного списка
  function openStatusMenu() {
    document.querySelector('.status-sheet')?.remove();
    const entry = store.getEntry(id);
    const current = entry?.status || '';
    const el = document.createElement('div');
    el.className = 'status-sheet';
    el.innerHTML = `
      <div class="ss-backdrop" data-ss="close"></div>
      <div class="ss-panel" role="dialog" aria-modal="true" aria-label="Статус">
        <div class="ss-grip"></div>
        <div class="ss-head"><h2>Статус</h2><button class="ss-close" data-ss="close" aria-label="Закрыть">✕</button></div>
        <div class="ss-options">
          ${CONFIG.STATUSES.map((st) => `
            <button class="ss-option ${current === st.id ? 'on' : ''}" data-status="${st.id}">
              <span class="ss-dot" style="background:${st.color}"></span>
              <span class="ss-label">${esc(st.label)}</span>
              <span class="ss-check">${current === st.id ? '✓' : ''}</span>
            </button>`).join('')}
        </div>
        ${current ? '<button class="btn btn-ghost ss-remove" data-status="">Убрать из списка</button>' : ''}
      </div>`;
    document.body.appendChild(el);
    requestAnimationFrame(() => el.classList.add('open'));
    const close = () => {
      el.classList.remove('open');
      setTimeout(() => el.remove(), 180);
      document.removeEventListener('keydown', onKey);
    };
    const onKey = (event) => { if (event.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    el.addEventListener('click', async (event) => {
      if (event.target.closest('[data-ss="close"]')) return close();
      const button = event.target.closest('[data-status]');
      if (!button) return;
      const value = button.dataset.status;
      close();
      if (!value) {
        if (await confirmDialog('Убрать тайтл из списка? Отметки серий тоже удалятся.', { danger: true, ok: 'Убрать' })) {
          store.removeEntry(id);
          toast('Убрано из списка');
        }
        return;
      }
      store.setStatus(anime, value);
      toast('Статус: ' + (CONFIG.STATUSES.find((s) => s.id === value)?.label || value), 'ok');
    });
  }
  function openCollectionsModal() {
    store.ensureEntry(anime); // чтобы запись была в библиотеке
    const list = store.getCollections();
    const modal = document.createElement('div');
    modal.className = 'modal-backdrop';
    modal.innerHTML = `
      <div class="modal-box">
        <div class="modal-head">
          <span class="modal-title">Подборки</span>
          <button class="modal-x" data-act="close" title="Закрыть">×</button>
        </div>
        <p class="faint">Отметь, в какие подборки добавить «${esc(titleOf(anime))}».</p>
        <div class="modal-list">
          ${list.length
            ? list.map((c) => `<label class="check-row compact"><input type="checkbox" data-col="${esc(c.id)}" ${store.isInCollection(c.id, id) ? 'checked' : ''}> <span>${esc(c.name)}</span></label>`).join('')
            : '<p class="faint">Подборок пока нет — создай ниже.</p>'}
        </div>
        <div class="row" style="margin-top:12px">
          <input class="input" id="new-col-name" placeholder="Новая подборка" style="flex:1">
          <button class="btn btn-sm btn-accent" data-act="new-col">Создать</button>
        </div>
        <div class="modal-actions"><button class="btn btn-ghost" data-act="close">Готово</button></div>
      </div>`;
    document.body.appendChild(modal);
    modal.addEventListener('change', (e) => {
      const cb = e.target.closest('[data-col]');
      if (!cb) return;
      const added = store.toggleCollectionItem(cb.dataset.col, id);
      toast(added ? 'Добавлено в подборку' : 'Убрано из подборки', 'ok');
    });
    modal.addEventListener('click', (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'close' || e.target === modal) return modal.remove();
      if (act === 'new-col') {
        const input = modal.querySelector('#new-col-name');
        const c = store.createCollection(input.value, '#ff5d48');
        if (!c) return toast('Введи название подборки', 'error');
        store.toggleCollectionItem(c.id, id);
        modal.querySelector('.modal-list').insertAdjacentHTML('beforeend',
          `<label class="check-row compact"><input type="checkbox" data-col="${esc(c.id)}" checked> <span>${esc(c.name)}</span></label>`);
        input.value = '';
        toast('Подборка создана', 'ok');
      }
    });
  }

  // ДОБАВЛЕНО В 1.4: долгое нажатие на номер серии (телефон) = отметить все до этой
  function bulkMark(n){
    if (!Number.isInteger(n) || n<1 || n>airedEpisodes(anime)) return toast('Укажи номер вышедшей серии','error');
    const undo=store.markUpTo(anime,n);
    document.querySelector('.bulk-undo')?.remove();
    const bar=document.createElement('div');
    bar.className='bulk-undo box';
    bar.style.cssText='position:fixed;bottom:calc(90px + env(safe-area-inset-bottom));left:5%;width:90%;z-index:9999;padding:12px;background:var(--panel);color:var(--text);border-radius:14px';
    bar.setAttribute('role','status');
    bar.innerHTML='Отмечены серии 1–'+n+' <button class="btn btn-sm">Отменить</button>';
    document.body.append(bar);
    bar.querySelector('button').onclick=()=>{bar.remove();if(!undo())toast('Список уже изменился','error');};
    setTimeout(()=>bar.remove(),8000);
  }
  function bindLongPress(page) {
    page.querySelector('[data-bulk]')?.addEventListener('click',()=>bulkMark(Number(page.querySelector('.bulk-episodes input').value)));
    page.querySelectorAll('[data-ep]').forEach((b) => {
      let timer = null;
      let long = false;
      const start = () => {
        long = false;
        timer = setTimeout(async () => {
          if(!page.isConnected || disposed)return;
          long = true;
          const n = Number(b.dataset.ep);
          if (!await confirmDialog('Отметить серии с 1 по '+n+' просмотренными?', {title:'Отметить серии',ok:'Отметить'}) || !b.isConnected) return;
          bulkMark(n);

        }, 600);
      };
      const stop = () => clearTimeout(timer);
      b.addEventListener('touchstart', start, { passive: true });
      b.addEventListener('touchend', stop);
      b.addEventListener('touchcancel', stop);
      b.addEventListener('touchmove', stop, { passive: true });
      b.addEventListener('click', (e) => {
        if (!long) return;
        e.preventDefault();
        e.stopPropagation();
        long = false;
      }, true);
    });
  }

  function bind(page) {

    page.querySelector('[data-act="score"]').addEventListener('change', (e) => store.setScore(anime, e.target.value));

    // ДОБАВЛЕНО В 1.4: заметка сохраняется сама (через 500 мс после ввода)
    const note = page.querySelector('[data-note]');
    if (note) {
      note.addEventListener('input', () => {
        noteDraft=note.value;
        clearTimeout(noteTimer);
        const status = page.querySelector('[data-note-status]');
        if (status) status.textContent = 'Сохраняем…';
        noteTimer=setTimeout(flushNote,500);
      });
    }
    page.addEventListener('focusout',()=>{queueMicrotask(()=>{if(drawQueued&&!disposed&&page.isConnected){drawQueued=false;draw();}});});
    bindLongPress(page);

    page.addEventListener('click', async (e) => {
      const t = e.target.closest('[data-act],[data-ep],[data-web],[data-service],[data-external],[data-goto],[data-extras]');
      if (!t) return;
      const d = t.dataset;

      if (d.extras !== undefined) {
        showExtras = d.extras === '1';
        draw();
        return;
      }

      // detail=0 приходит от клавиатуры/пульта (OK), detail=1 — от мыши/тапа;
      // второй клик двойного нажатия (detail=2) сюда не попадает.
      if (d.ep && e.detail <= 1) {
        const n = Number(d.ep);
        if (t.disabled) return;
        if (e.altKey) {
          // Alt+клик — отметить/снять отметку, не открывая плеер
          store.toggleEpisode(anime, n);
          return;
        }
        // Обычный клик: открыть серию в онлайн-плеере (отметку ставит плеер).
        // Небольшая задержка — чтобы успеть отличить от двойного клика (свой файл).
        clearTimeout(episodeTimer);
        if(fileByEp.has(n)&&e.detail===1)episodeTimer=setTimeout(()=>{if(!disposed&&root.isConnected)openEpisodeOnline(n);},320);
        else openEpisodeOnline(n);
      }
      if (d.external) window.api.openExternal(d.external);
      if (d.goto) {if(isBlocked(d.goto)){e.preventDefault();return;} if(t.tagName!=='A')location.hash=`#/anime/${encodeURIComponent(d.goto)}`;}

      switch (d.act) {
        case 'back':
          if (e.cancelable) e.preventDefault();
          if (history.length > 1) history.back();
          else location.hash = '#/catalog';
          break;
        case 'continue': {
          const tr = t.dataset.continueTr || '';
          const season = Number(t.dataset.continueSeason) || 0;
          const ep = Number(t.dataset.continueEp) || 1;
          location.hash = `#/watch/${encodeURIComponent(id)}/${encodeURIComponent(tr)}/${season}/${ep}`;
          break;
        }
        case 'extras': showExtras = !showExtras; draw(); break;
        case 'retry-title': retryCatalogConnection();loadDetails();break;
        case 'retry-parts': refreshParts(true); break;
        case 'collections': openCollectionsModal(); break;
        case 'play': openPlayer(store.nextEpisode(id)); break;
        case 'online': openWatchChooser(); break;
        case 'status-menu': openStatusMenu(); break;
        case 'edit': location.hash = `#/add/${id}`; break;
        case 'delete':
          if (await confirmDialog('Удалить эту запись вместе с отметками серий?', { danger: true, ok: 'Удалить' })) {
            store.removeEntry(id);
            location.hash = '#/library';
          }
          break;
        case 'plus': store.setEpisodeWatched(anime, (store.getEntry(id)?.watched.length || 0) + 1); break;
        case 'open-folder': window.api.openPath(store.getEntry(id).folder); break;
        case 'rescan': await scanFolder(); draw(); toast(`Найдено файлов: ${files.length}`); break;
        case 'folder': {
          const folder = await window.api.pickFolder();
          if (!folder) return;
          store.setFolder(anime, folder);
          if (!store.getEntry(id).status) store.setStatus(anime, 'watching');
          await scanFolder();
          draw();
          toast(`Найдено файлов: ${files.length}`, 'ok');
          break;
        }
      }
    });

    // двойной клик по серии — открыть в плеере
    page.addEventListener('dblclick', (e) => {
      const t = e.target.closest('[data-ep]');
      if (!t || !fileByEp.has(Number(t.dataset.ep))) return;
      clearTimeout(episodeTimer);
      openPlayer(Number(t.dataset.ep));
    });

    // правый клик — отметить все серии до этой включительно
    page.addEventListener('contextmenu', (e) => {
      if (window.__deviceType === 'phone' && e.target.closest('[data-ep]')) { e.preventDefault(); return; }
      const t = e.target.closest('[data-ep]');
      if (!t) return;
      e.preventDefault();
      if (t.disabled || Number(t.dataset.ep) > airedEpisodes(anime)) {
        toast('Эта серия ещё не вышла', 'error');
        return;
      }
      store.markUpTo(anime, Number(t.dataset.ep));
      toast(`Отмечено серий: ${t.dataset.ep}`);
    });
  }

  // ИЗМЕНЕНО В 1.9.11: Escape возвращает назад со страницы тайтла.
  const onEscape = (event) => {
    if (event.key !== 'Escape') return;
    if (document.querySelector('.status-sheet, .watch-chooser, .modal-backdrop')) return;
    if (event.target && /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName)) { event.target.blur(); return; }
    event.preventDefault();
    if (window.history.length > 1) history.back();
    else location.hash = '#/catalog';
  };
  document.addEventListener('keydown', onEscape);
  scanFolder().then(()=>draw());
  if (!manual) loadDetails();

  return () => {
    disposed = true;
    clearTimeout(seasonIdle);
    unsubscribe();
    const rail=root.querySelector('.seasons');
    railMemory.delete(String(id));
    if(rail){railMemory.set(String(id),{offset:rail.scrollLeft,extras:showExtras});if(railMemory.size>80)railMemory.delete(railMemory.keys().next().value);}
    if(!isBlocked(id))flushNote();else clearTimeout(noteTimer);
    window.removeEventListener('tsuzuki:blocklist-updated',onBlocklist);
    document.removeEventListener('keydown', onEscape);
    // отменяем отложенные переходы по клику на серию
    clearTimeout(episodeTimer);
  };
}

// Запись библиотеки → объект «как с Shikimori», чтобы страница аниме
// и онлайн-плеер работали без запросов к Shikimori.
export function animeFromEntry(e) {
  return {
    id: e.id,
    russian: e.title,
    name: e.name || '',
    kind: e.kind || 'tv',
    status: e.animeStatus || 'released',
    episodes: e.episodes || 0,
    episodesAired: e.episodesAired ?? (e.animeStatus === 'released' ? e.episodes || 0 : 0),
    duration: e.duration || 0,
    nextEpisodeAt: e.nextEpisodeAt || null,
    airedOn: { year: e.year || null },
    poster: { mainUrl: e.poster || '' },
    description: e.description || '',
    genres: [],
    studios: [],
    related: [],
    videos: [],
    externalLinks: [],
  };
}
