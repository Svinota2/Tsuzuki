// ============================================================
//  КАТАЛОГ: поиск и фильтры по базе Shikimori.
// ============================================================

// ------------------------------------------------------------
//  ИЗМЕНЕНО В 1.1 (02.11.2026):
//  - склейка сезонов (stackItems)
//  - догрузка, если после чистки страница почти пустая
// ------------------------------------------------------------

import { cachedCatalog, regularCatalogKey, saveCatalog, MAX_AGE } from '../api/catalog-recovery.js';
import { isBlocked } from '../api/blocklist.js';
import { CONFIG } from '../config.js';
import { searchAnimes, getGenres, retryCatalogConnection, catalogConnectionText, getLocalCatalog } from '../api/shikimori.js';
import { cardHtml, stackBadgeHtml } from '../components/card.js';
import { esc, debounce } from '../utils.js';
import { getPrefs } from '../store.js';
import { rememberAnime } from './anime.js';

// Состояние живёт между переходами: вернулся из карточки — поиск и прокрутка на месте
const state = {
  search: '',
  order: null,      // null — берём CONFIG.DEFAULT_ORDER (его можно поменять в «Настройках»)
  kind: '',
  status: '',
  genre: '',
  year: '',
  season: '',
  rating: '',
  page: 1,
  items: [],
  done: false,      // больше страниц нет
  loading: false,
  error: null,
  offlineAt: 0,
  bundledAt: 0,
  filtersOpen: false,
  offlineKey: '',
  focusId: null,
  focusSearchAfterLoad: false,
  scroll: 0,
  franchises: new Map(), // франшиза → { id карточки-представителя, сколько ещё сезонов спрятано }
};

const options = (map, selected, emptyLabel) =>
  (emptyLabel !== undefined ? `<option value="">${emptyLabel}</option>` : '') +
  Object.entries(map)
    .map(([v, label]) => `<option value="${esc(v)}" ${v === selected ? 'selected' : ''}>${esc(label)}</option>`)
    .join('');

const yearOptions = (selected) => {
  const current = new Date().getFullYear();
  let html = '<option value="">Любой год</option>';
  for (let y = current + 1; y >= 1960; y--) {
    html += `<option value="${y}" ${String(y) === String(selected) ? 'selected' : ''}>${y}</option>`;
  }
  return html;
};

export async function render(root, params = []) {
  if (!state.order) state.order = CONFIG.DEFAULT_ORDER;
  root.innerHTML = `
    <div class="page catalog-page">
      <h1 class="page-title">Каталог</h1>
      ${['phone', 'tv'].includes(window.__deviceType) ? '<div class="ts-catalog-links"><a href="#/manga">Манга ›</a><a href="#/discover">Для тебя ›</a></div>' : ''}
      <div class="toolbar catalog-toolbar">
        <input class="input search" id="q" type="search" enterkeyhint="search" aria-label="Поиск аниме" placeholder="Название аниме" value="${esc(state.search)}">
        <label class="catalog-sort"><span>Сортировать</span><select class="select" id="order">${options(CONFIG.ORDERS, state.order)}</select></label>
        <button type="button" class="btn catalog-filter-toggle" data-act="toggle-filters" aria-expanded="${state.filtersOpen}">${state.filtersOpen ? 'Скрыть' : 'Фильтры'}</button>
        <button type="button" class="btn btn-ghost catalog-clear" data-act="clear-filters" id="clear-filters">Очистить</button>
        <div class="catalog-filters${state.filtersOpen ? ' open' : ''}" id="catalog-filters">
          <label class="filter-caption">Тип<select class="select" id="kind">${options(CONFIG.KINDS, state.kind, 'Любой тип')}</select></label>
          <label class="filter-caption">Статус<select class="select" id="status">${options(CONFIG.ANIME_STATUSES, state.status, 'Любой статус')}</select></label>
          <details class="genre-filter"><summary class="btn" id="genre-label">Жанры${state.genre ? " · " + state.genre.split(",").length : ""}</summary><div id="genre" class="genre-options"></div></details>
          <label class="filter-caption">Год<select class="select" id="year">${yearOptions(state.year)}</select></label>
          <label class="filter-caption">Сезон<select class="select" id="season">${options(CONFIG.SEASONS, state.season, 'Любой сезон')}</select></label>
          <label class="filter-caption">Рейтинг<select class="select" id="rating">${options(CONFIG.RATINGS, state.rating, 'Любой рейтинг')}</select></label>
        </div>
      </div>
      <div id="catalog-offline" role="status"></div>
      <div class="grid" id="grid"></div>
      <div id="below"></div>
    </div>`;

  // Слушатели вешаем на .page, а не на root: при смене раздела .page удаляется вместе с ними
  const page = root.querySelector('.page');
  const grid = root.querySelector('#grid');
  const below = root.querySelector('#below');
  const reload = () => { onSearch.cancel(); load(true); };
  window.addEventListener('tsuzuki:catalog-reload', reload);

  // Жанры подгружаем отдельно, чтобы не задерживать каталог
  getGenres()
    .then((genres) => {
      const sel = root.querySelector('#genre');
      if (!sel) return;
      // 18+ жанры показываем только если это включено в «Настройках»
      const hideAdultGenres = CONFIG.HIDE_18_PLUS && getPrefs().showAdult !== true;
      const list = hideAdultGenres
        ? genres.filter((g) => !['Хентай', 'Эротика'].includes(g.russian))
        : genres;
      sel.innerHTML = list
        .map((g) => `<label><input type="checkbox" value="${esc(g.id)}" ${state.genre.split(',').includes(String(g.id)) ? 'checked' : ''}> ${esc(g.russian)}</label>`)
        .join('');
    })
    .catch(() => {});

  // Склейка сезонов: из одной франшизы показываем первую попавшуюся карточку,
  // остальные прячем и пишем на ней «+N сезонов».
  function stackItems(items, changed) {
    if (!CONFIG.STACK_FRANCHISES) return items.map((a) => ({ anime: a, stack: 0 }));
    const out = [];
    for (const a of items) {
      const f = a.franchise;
      if (!f) { out.push({ anime: a, stack: 0 }); continue; }
      const seen = state.franchises.get(f);
      if (seen) { seen.stack++; changed?.add(seen); continue; }
      const rec = { anime: a, stack: 0 };
      state.franchises.set(f, rec);
      out.push(rec);
    }
    return out;
  }

  function drawItems(items, append) {
    items = items.filter(a => !isBlocked(a.id));
    const changed = append ? new Set() : null;
    const recs = append ? stackItems(items, changed) : rebuildStacks(items);
    const html = recs.map((r) => cardHtml(r.anime, { stack: r.stack })).join('');
    if (append) {
      grid.insertAdjacentHTML('beforeend', html);
      // Existing cards keep their poster, keyboard/remote focus and scroll anchor.
      for (const rec of recs) changed.delete(rec);
      for (const rec of changed) {
        const card = grid.querySelector(`[data-open="${rec.anime.id}"]`);
        const poster = card?.querySelector('.card-poster');
        if (!poster) continue;
        card.classList.add('stacked');
        const badge = poster.querySelector('.card-stack');
        if (badge) badge.outerHTML = stackBadgeHtml(rec.stack);
        else poster.insertAdjacentHTML('afterbegin', stackBadgeHtml(rec.stack));
      }
    } else grid.innerHTML = html;
  }

  function rebuildStacks(items) {
    state.franchises = new Map();
    return stackItems(items);
  }

  let previewAt = 0;
  let previewRows = [];
  function showPreview(params) {
    const local=getLocalCatalog({...params,page:1});
    previewRows=local.filter(a=>!isBlocked(a.id));
    previewAt=previewRows.length ? (local.snapshotAt || 0) : 0;
    if (previewRows.length) { previewRows.forEach(rememberAnime); drawItems(previewRows, false); }
    else grid.innerHTML = '';
  }
  function drawBelow() {
    root.querySelector('#catalog-offline').innerHTML = previewAt && state.loading ? `<p class="muted" role="status">Сохранённые карточки · обновляем каталог…</p>` : state.offlineAt ? `<div class="empty catalog-error">Нет связи с каталогом. Показаны сохранённые карточки (${esc(new Date(state.offlineAt).toLocaleString('ru-RU'))}). <button class="btn" type="button" id="refresh-catalog">Обновить</button></div>` : state.bundledAt ? `<p class="muted" role="status">${esc(catalogConnectionText())} Локальный каталог · ${esc(new Date(state.bundledAt).toLocaleDateString('ru-RU'))}. <button class="btn btn-sm" type="button" id="refresh-catalog">Проверить связь</button></p>` : '';
    if (state.loading) below.innerHTML = '<div class="spinner"></div>';
    else if (state.error) below.innerHTML = `<div class="empty catalog-error" role="alert"><div class="empty-big">⚠</div>Не удалось загрузить каталог.<br><span class="faint">${esc(state.error?.code==='CATALOG_SOURCE_CHANGED'?state.error.message:catalogConnectionText(state.error))}</span><div class="row" style="justify-content:center;margin-top:14px"><button class="btn btn-accent" id="retry-catalog">Повторить</button></div></div>`;
    else if (!grid.children.length) below.innerHTML = `<div class="empty"><div class="empty-big">∅</div>${state.bundledAt ? 'В локальном каталоге ничего не нашлось.' : 'Ничего не нашлось'}</div>`;
    else if (state.done) below.innerHTML = '';
    else below.innerHTML = `<div class="load-more"><button class="btn" id="more">Показать ещё</button></div>`;
  }

  const hasActiveFilters = () => !!(state.search || state.kind || state.status || state.genre || state.year || state.season || state.rating);
  function queryParams() {
    const {search,page,order,kind,status,genre,year,season,rating} = state;
    return {search,page,order,kind,status,genre,year,season,rating};
  }
  const censored = () => CONFIG.HIDE_18_PLUS && !getPrefs().showAdult;
  function discardMismatchedSnapshot() {
    if (!state.offlineAt || (state.offlineKey === regularCatalogKey({...queryParams(), page:1}, censored()) &&
        Date.now() >= state.offlineAt && Date.now() - state.offlineAt < MAX_AGE)) return;
    state.items = [];
    state.bundledAt = 0;
    state.offlineAt = 0;
    state.offlineKey = '';
    grid.innerHTML = '';
    drawBelow();
  }
  function syncClearButton() {
    discardMismatchedSnapshot();
    const button = root.querySelector('#clear-filters');
    if (button) button.disabled = !hasActiveFilters();
  }
  function restoreCatalogFocus() {
    if (state.focusSearchAfterLoad) {
      state.focusSearchAfterLoad = false;
      root.querySelector('#q')?.focus({ preventScroll: true });
      return;
    }
    if (!state.focusId) return;
    const card = grid.querySelector(`[data-open="${CSS.escape(String(state.focusId))}"]`);
    if (!card) return;
    state.focusId = null;
    card.focus({ preventScroll: true });
  }
  function clearFilters() {
    state.search = '';
    state.kind = '';
    state.status = '';
    state.genre = '';
    state.year = '';
    state.season = '';
    state.rating = '';
    state.focusId = null;
    state.focusSearchAfterLoad = true;
    onSearch.cancel();
    const query = root.querySelector('#q');
    if (query) query.value = '';
    for (const id of ['kind', 'status', 'year', 'season', 'rating']) {
      const select = root.querySelector('#' + id);
      if (select) select.value = '';
    }
    root.querySelectorAll('#genre input[type="checkbox"]').forEach((input) => { input.checked = false; });
    const genreLabel = root.querySelector('#genre-label');
    if (genreLabel) genreLabel.textContent = 'Жанры';
    syncClearButton();
    load(true);
    requestAnimationFrame(() => {
      if (root.isConnected) root.querySelector('#q')?.focus({ preventScroll: true });
    });
  }

  let autoLoads = 0, generation = 0, autoTimer = 0, inFlight = 0, pendingReset = false;
  let disposed = false;
  function resetResults() {
    generation++;
    pendingReset=false;
    clearTimeout(autoTimer);
    autoLoads = 0;
    state.error = null;
    state.bundledAt = 0;
    state.offlineAt = 0;
    state.offlineKey = '';
    state.page = 1;
    state.items = [];
    state.done = false;
    state.scroll = 0;
    state.focusId = null;
    state.franchises = new Map();
    state.loading = true;
    root.scrollTop = 0;
    showPreview(queryParams());
    drawBelow();
  }
  async function load(reset, prepared = false) {
    if (!page.isConnected || disposed) return;
    if (reset) {
      if (!prepared) resetResults();
    } else if (state.loading || state.done) return;
    if(inFlight>=2){if(reset)pendingReset=true;return;}
    pendingReset=false;inFlight++;
    const request = ++generation;
    state.error = null;
    state.loading = true;
    const params = queryParams();
    drawBelow();
    const audience = censored();
    const key = regularCatalogKey(params, audience);
    const isCurrent = () => !disposed && page.isConnected && request === generation && audience === censored() &&
      Object.entries(params).every(([k,v])=>v === state[k]);
    try {
      let items, at = 0, savedAt = 0;
      try {
        items = await searchAnimes(params);
        if (!isCurrent()) return;
        at = items.snapshotAt || 0;
        if (!at) saveCatalog(key, items.filter(x => !isBlocked(x.id)));
      } catch (failure) {
        if (!isCurrent()) return;
        const saved = failure.code === 'SHIKI_CONNECTION_RESET' && cachedCatalog(key);
        if (!saved) throw failure;
        items = saved.rows.filter(x => !isBlocked(x.id));
        savedAt = saved.at;
      }
      // Never combine pages from distinct catalog sources: page boundaries differ.
      if (!reset && (Boolean(state.bundledAt) !== Boolean(at) || savedAt)) {
        state.error = Object.assign(new Error('Источник каталога изменился. Обнови список.'),{code:'CATALOG_SOURCE_CHANGED'});
        state.done = true;
        return;
      }
      state.bundledAt = at;
      state.offlineAt = savedAt;
      state.offlineKey = savedAt ? regularCatalogKey({...params,page:1},audience) : '';
      const previousY = root.scrollTop;
      const top=root.getBoundingClientRect().top;
      const anchor=reset&&previousY>0?[...grid.querySelectorAll('.card[data-open]')].find(el=>el.getBoundingClientRect().bottom>top):null;
      const delta=anchor?anchor.getBoundingClientRect().top-top:0;
      previewAt=0; previewRows=[];
      const known = new Set(state.items.map(x=>String(x.id)));
      const unique = items.filter(x=>{const id=String(x.id);if(known.has(id)||isBlocked(id))return false;known.add(id);return true;});
      unique.forEach(rememberAnime);
      state.items.push(...unique);
      state.done = !!state.offlineAt || (items.rawCount ?? items.length) < CONFIG.PAGE_SIZE;
      state.page++;
      // A late first page must not move away from a card the user started browsing.
      const active = grid.contains(document.activeElement) && document.activeElement?.dataset.open;
      if (active) state.focusId = active;
      drawItems(unique, !reset);
      if (reset && previousY > 0) {
        root.scrollTop=previousY;
        const same=anchor&&grid.querySelector(`[data-open="${CSS.escape(anchor.dataset.open)}"]`);
        if(same)root.scrollTop+=same.getBoundingClientRect().top-top-delta;
      }
      restoreCatalogFocus();
      autoLoads = grid.children.length < 12 ? autoLoads + 1 : 0;
      if (!state.done && autoLoads > 0 && autoLoads <= 5) autoTimer=setTimeout(() => {
        if (page.isConnected && !disposed && request === generation && !state.error && !state.loading && !state.done) load(false);
      },350);
    } catch (err) {
      if (isCurrent()) {
        state.error = err;
        if (previewRows.length) {state.bundledAt=previewAt;state.items=[...previewRows];state.done=true;}
        previewAt=0;
      }
    } finally {
      inFlight--;
      if(!disposed&&page.isConnected&&pendingReset&&inFlight<2){load(true,true);}
      else if (!disposed && page.isConnected && request === generation) {
        state.loading = false;
        drawBelow();
      }
    }
  }

  // ---------- События ----------
  const onSearch = debounce(() => load(true, true), CONFIG.SEARCH_DELAY_MS);
  root.querySelector('#q').addEventListener('input', (e) => {
    state.search = e.target.value;
    syncClearButton();
    resetResults();
    onSearch();
  });
  root.querySelector('#q').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    onSearch.cancel();
    state.search = e.currentTarget.value;
    state.focusSearchAfterLoad = true;
    load(true);
  });
  for (const id of ['order', 'kind', 'status', 'genre', 'year', 'season', 'rating']) {
    root.querySelector('#' + id).addEventListener('change', (e) => {
      state[id] = id === 'genre'
        ? [...e.currentTarget.querySelectorAll('input:checked')].map(input => input.value).join(',')
        : e.target.value;
      if (id === 'genre') root.querySelector('#genre-label').textContent = state.genre ? 'Жанры · ' + state.genre.split(',').length : 'Жанры';
      // Сезон без года ищем в текущем году — и показываем это в фильтре
      if (id === 'season' && e.target.value && !state.year) {
        state.year = String(new Date().getFullYear());
        root.querySelector('#year').value = state.year;
      }
      onSearch.cancel();
      syncClearButton();
      load(true);
    });
  }
  page.addEventListener('click', (e) => {
    if (e.target.closest('#more')) return load(false);
    if (e.target.closest('#refresh-catalog')) { if (!state.loading) { retryCatalogConnection(); return load(true); } return; }
    if (e.target.closest('#retry-catalog')) {
      state.focusSearchAfterLoad = true;
      retryCatalogConnection();
      return load(true);
    }
    if (e.target.closest('[data-act="clear-filters"]')) {
      clearFilters();
      return;
    }

    const filterToggle = e.target.closest('[data-act="toggle-filters"]');
    if (filterToggle) {
      const panel = root.querySelector('#catalog-filters');
      const open = !panel.classList.contains('open');
      panel.classList.toggle('open', open);
      state.filtersOpen = open;
      filterToggle.setAttribute('aria-expanded', String(open));
      filterToggle.textContent = open ? 'Скрыть' : 'Фильтры';
      return;
    }
    const card = e.target.closest('[data-open]');
    if (card) {
      state.scroll = root.scrollTop;
      state.focusId = card.dataset.open;
    state.focusSearchAfterLoad=false;
      location.hash = `#/anime/${card.dataset.open}`;
    }
  });
  page.addEventListener('keydown', (e) => {
    if (e.target.closest('#q')) return;
    const card = e.target.closest('.card[data-open]');
    if (!card || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    state.scroll = root.scrollTop;
    state.focusId = card.dataset.open;
    state.focusSearchAfterLoad=false;
    location.hash = `#/anime/${card.dataset.open}`;
  });

  // Автоподгрузка, когда долистал до низа
  const onScroll = () => {
    if (!state.error && !state.done && !state.loading && root.scrollTop + root.clientHeight > root.scrollHeight - 600) load(false);
  };
  root.addEventListener('scroll', onScroll);

  // ---------- Первый показ ----------
  discardMismatchedSnapshot();
  state.loading = false;
  if (state.items.length) {
    drawItems(state.items, false);
    drawBelow();
    root.scrollTop = state.scroll;
    restoreCatalogFocus();
  } else {
    root.scrollTop = 0;
    load(true);
  }
  syncClearButton();
  if (params[0] === 'search' && window.__deviceType !== 'phone') root.querySelector('#q')?.focus({preventScroll:true});
  const onBlocklist = () => { if (!page.isConnected) return; if (state.items.length) {drawItems(state.items,false);drawBelow();} else if (previewRows.length) {drawItems(previewRows,false);drawBelow();} };
  window.addEventListener('tsuzuki:blocklist-updated',onBlocklist);

  // Вызовется при уходе со страницы
  return () => {
    disposed = true;
    clearTimeout(autoTimer);
    onSearch.cancel();
    window.removeEventListener('tsuzuki:blocklist-updated',onBlocklist);
    window.removeEventListener('tsuzuki:catalog-reload', reload);
    // Cleanup must not clear loading flags belonging to the next catalog instance.
    if (root.isConnected) {state.loading=false;state.scroll=root.scrollTop;}
    root.removeEventListener('scroll', onScroll);
  };
}

// Сбрасывает сохранённые результаты: каталог перезагрузится с новыми настройками
// (например, после включения/выключения «Показывать 18+»).
export function resetCatalog() {
  state.items = [];
  state.franchises = new Map();
  state.page = 1;
  state.done = false;
  state.error = null;
  state.bundledAt = state.offlineAt = state.scroll = 0;
  state.offlineKey = '';
  state.focusId = null;
}
