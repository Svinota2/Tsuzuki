import { mountTicket } from '../components/evening-ticket.js';
import { CONFIG } from '../config.js';
import { isBlocked } from '../api/blocklist.js';
import { getNews } from '../api/notifications.js';
import { searchAnimes, getLocalCatalog, retryCatalogConnection } from '../api/shikimori.js';
import { titleOf, esc } from '../utils.js';
import { listEntries, getContinueWatching, hideContinue, onChange } from '../store.js';
import { rememberAnime } from './anime.js';

const arrow = '<svg class="nav-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>';
const link = (route, label) => `<a href="#/${route}">${label}${arrow}</a>`;
const icon = (path) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">${path}</svg>`;

function artwork(url, className = '', title = '', alternate = '', lazy = true) {
  return `<span class="ts-art ${className}" data-monogram="${esc(Array.from(title || '◇').slice(0,2).join('').toUpperCase())}">${url ? `<img data-cover data-alt-cover="${esc(alternate)}" src="${esc(url)}" alt="" decoding="async"${lazy ? ' loading="lazy"' : ' fetchpriority="high"'}>` : ''}</span>`;
}

function progress(item) {
  const pos = Number(item.positionMs);
  const duration = Number(item.durationMs);
  if (!Number.isFinite(pos) || !Number.isFinite(duration) || pos <= 0 || duration <= 0) return '';
  const percent = Math.min(100, Math.round(100 * pos / duration));
  const remaining = Math.ceil(Math.max(0, duration - pos) / 60000);
  return `<span class="ts-meter"><progress value="${percent}" max="100" aria-label="Просмотрено ${percent}%"></progress><span>${remaining ? `Осталось ${remaining} мин` : 'Серия досмотрена'}</span></span>`;
}

function watchingCard(item) {
  const href = `#/watch/${encodeURIComponent(item.id)}/${encodeURIComponent(item.tr || '')}/${item.season || 1}/${item.episode}`;
  return `<article class="ts-resume">
    ${artwork(item.poster, 'ts-resume-art', item.title, '', false)}
    <div class="ts-resume-content">
      <span class="ts-kicker">Сезон ${Number(item.season) || 1} · Серия ${Number(item.episode)}</span>
      <h3>${esc(item.title)}</h3>
      ${progress(item)}
      <a class="ts-play" href="${esc(href)}" data-tv-start>${icon('<path d="m9 5 11 7-11 7z" fill="currentColor" stroke="none"/>')}Продолжить</a>
    </div>
    <button class="ts-hide" type="button" data-ts-hide="${esc(item.id)}" aria-label="Убрать из продолжения: ${esc(item.title)}">×</button>
  </article>`;
}

export async function render(root) {
  root.innerHTML = `<div class="page ts-home">
    <header class="ts-home-head"><h1 class="ts-wordmark"><svg class="brand-gem" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 1 23 12 12 23 1 12Z"/></svg>Tsuzuki</h1>
      <button type="button" class="at-open" aria-label="Оформление" title="Оформление" data-studio><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M2 7h5m6 0h9M2 17h10m6 0h4"/><circle cx="10" cy="7" r="3"/><circle cx="15" cy="17" r="3"/></svg><span>Оформление</span></button>
      <a class="ts-search" href="#/catalog/search" aria-label="Поиск аниме">${icon('<circle cx="10.5" cy="10.5" r="5.5"/><path d="m15 15 5 5"/>')}</a></header>
    <div data-ts-continue></div>
    <a class="ts-room" href="#/watch-party">
      <div class="ts-room-icon">${icon('<rect x="3" y="5" width="18" height="13" rx="3"/><path d="m10 9 5 2.5-5 2.5zM9 21h6"/>')}</div>
      <div><h2>Смотреть вместе</h2><p>Комната на троих · общий плеер и чат</p></div>
      <span class="room-open">${arrow}</span>
    </a>


    <section class="evening-ticket" aria-label="Билет на вечер"></section>
    <div data-ts-news></div>
    <section class="ts-section"><div class="ts-section-head"><h2>Сейчас выходит</h2>${link('calendar','Календарь')}</div>
      <div data-ts-airing><p role="status">Загружаем тайтлы…</p></div>
    </section>
    <section class="ts-section" data-extra hidden></section>
  </div>`;
  const page = root.querySelector('.ts-home');
  const continueSlot = page.querySelector('[data-ts-continue]');
  const newsSlot = page.querySelector('[data-ts-news]');
  const airingSlot = page.querySelector('[data-ts-airing]');
  const extra = page.querySelector('[data-extra]');
  let localTop=[], liveTop=null, shelfHtml='', airingHtml='', airingRows=[], airingLocal=false;
  let shelfTouched=false;
  const TOP={order:'top',status:'released'};
  const ticket = mountTicket(page.querySelector('.evening-ticket'));
  let lastContinue, lastNews;
  function replaceIfChanged(slot, next, previous) {
    if (next === previous) return previous;
    const active = slot.contains(document.activeElement) ? document.activeElement : null;
    const key = active?.getAttribute('href') || active?.dataset.tsHide;
    const selector = active?.hasAttribute('href') ? 'a[href]' : '[data-ts-hide]';
    const targetKey = (el) => el.getAttribute('href') || el.dataset.tsHide;
    slot.innerHTML = next;
    if (active && window.__deviceType !== 'phone') {
      const replacement = Array.from(slot.querySelectorAll(selector)).find((el) => targetKey(el) === key)
        || slot.querySelector('.ts-play') || page.querySelector('a.ts-room');
      replacement?.focus({ preventScroll: true });
    }
    return next;
  }
  function drawLocal() {
    ticket.refresh();
    const queue = CONFIG.SHOW_CONTINUE ? getContinueWatching().filter((item) => !isBlocked(item.id)) : [];
    const continueHtml = queue.length ? `<section class="ts-section">
      <div class="ts-section-head"><h2>Продолжить просмотр</h2>${link('history','История')}</div>
      <div class="ts-resume-list">${queue.slice(0, 6).map(watchingCard).join('')}</div>
    </section>` : '';
    lastContinue = replaceIfChanged(continueSlot, continueHtml, lastContinue);
    if (continueHtml) {if(page.lastElementChild!==extra)page.append(extra);} else if(continueSlot.nextElementSibling!==extra)continueSlot.after(extra);
    drawShelf();
    const updates = CONFIG.SHOW_NEWS ? getNews().filter((n) => !isBlocked(n.id)).slice(0, 4) : [];
    const newsHtml = updates.length ? `<section class="ts-section">
      <div class="ts-section-head"><h2>Новые серии</h2>${link('library','Библиотека')}</div>
      <div class="ts-updates">${updates.map((n) => `<a href="#/anime/${encodeURIComponent(n.id)}"><span>${esc(n.title)}</span><b>+${Number(n.to) - Number(n.from)}</b></a>`).join('')}</div>
    </section>` : '';
    lastNews = replaceIfChanged(newsSlot, newsHtml, lastNews);
  }
  let airingBusy = false, airingTouched = false;
  airingSlot.addEventListener('pointerdown', () => { airingTouched = true; }, { passive: true });
  airingSlot.addEventListener('scroll', () => { airingTouched = true; }, { passive: true, capture: true });
  function showAiring(response, local) {
    const items = response.filter(a=>!isBlocked(a.id)).slice(0,8);
    if (!page.isConnected) return false;
    if(!items.length)return false;
    airingRows=response;airingLocal=local;
    items.forEach(rememberAnime);
    const html = `${local ? '<p class="ts-airing-note">Сохранённая подборка <button type="button" data-ts-retry>Обновить</button></p>' : ''}<div class="ts-rail">${items.map(a=>`<a class="ts-poster-card" href="#/anime/${encodeURIComponent(a.id)}">${artwork(a.poster?.previewUrl || a.poster?.mainUrl || '', '', titleOf(a), a.poster?.mainUrl || '')}<span>${esc(titleOf(a))}</span></a>`).join('')}</div>`;
    if(html!==airingHtml){
      const rail=airingSlot.querySelector('.ts-rail'),scroll=rail?.scrollLeft||0;
      airingSlot.innerHTML=airingHtml=html;
      if(airingSlot.querySelector('.ts-rail'))airingSlot.querySelector('.ts-rail').scrollLeft=scroll;
    }
    return true;
  }
  async function loadAiring() {
    if (airingBusy) return;
    airingBusy = true; airingTouched = false;
    const query={status:'ongoing',order:'popularity'};
    if (!airingSlot.querySelector('.ts-rail')) showAiring(getLocalCatalog(query), true);
    try {
      const response = await searchAnimes(query);
      if (!page.isConnected || airingTouched) return;
      if (!showAiring(response, !!response.snapshotAt) && (!response.snapshotAt||!airingSlot.querySelector('.ts-rail'))) {
        airingSlot.innerHTML = '<p class="ts-airing-note">Пока ничего не нашлось. Загляни в календарь.</p>';
        airingRows=[];airingHtml='';
      }
    } catch {
      if (page.isConnected && !airingSlot.querySelector('.ts-rail')) airingSlot.innerHTML = '<p class="ts-airing-note">Не удалось загрузить список. <button type="button" data-ts-retry>Повторить</button></p>';
    } finally { airingBusy=false; }
  }
  page.addEventListener('click', (event) => {
    const hide = event.target.closest('[data-ts-hide]');
    if (hide) hideContinue(hide.dataset.tsHide);
    if (event.target.closest('[data-ts-retry]')&&!airingBusy){retryCatalogConnection();loadAiring();}
  });
  function drawShelf() {
    if(!page.isConnected)return;
    const plans=listEntries('planned').filter(a=>a.id>0&&!isBlocked(a.id)).slice(0,10);
    const top=(liveTop||localTop).filter(a=>!isBlocked(a.id)).slice(0,10);
    const items=plans.length?plans:top;
    const heading=plans.length?'Из твоих планов':(liveTop&&!liveTop.snapshotAt?'Высокие оценки':'Высокие оценки · сохранённые');
    if(!items.length){extra.hidden=true;extra.innerHTML=shelfHtml='';return;}
    extra.hidden=false;
    const html=`<div class="ts-section-head"><h2>${heading}</h2></div><div class="ts-rail">${items.map(a=>`<a class="ts-poster-card" href="#/anime/${encodeURIComponent(a.id)}">${artwork(typeof a.poster==='string'?a.poster:a.poster?.previewUrl||a.poster?.mainUrl, '', a.title||titleOf(a), typeof a.poster==='string'?'':a.poster?.mainUrl||'')}<span>${esc(a.title||titleOf(a))}</span></a>`).join('')}</div>`;
    if(html===shelfHtml)return;
    const scroll=extra.querySelector('.ts-rail')?.scrollLeft||0;
    const active=extra.contains(document.activeElement)?document.activeElement?.getAttribute('href'):null;
    extra.innerHTML=shelfHtml=html;
    extra.querySelector('.ts-rail').scrollLeft=scroll;
    if(active)[...extra.querySelectorAll('a[href]')].find(a=>a.getAttribute('href')===active)?.focus({preventScroll:true});
  }
  extra.addEventListener('pointerdown',()=>{shelfTouched=true;},{passive:true});
  extra.addEventListener('scroll',()=>{shelfTouched=true;},{passive:true,capture:true});
  localTop=getLocalCatalog(TOP);
  let frame=0;
  function scheduleDraw(){if(!frame)frame=requestAnimationFrame(()=>{frame=0;if(page.isConnected)drawLocal();});}
  const unsubscribe=onChange(scheduleDraw);
  window.addEventListener('tsuzuki:news',scheduleDraw);
  const onBlocklist=()=>{
    if(!page.isConnected)return;
    drawLocal();
    if(airingRows.length && !showAiring(airingRows,airingLocal)){
      airingSlot.innerHTML='<p class="ts-airing-note">Пока ничего не нашлось. Загляни в календарь.</p>';
      airingHtml='';
    }
  };
  window.addEventListener('tsuzuki:blocklist-updated',onBlocklist);
  drawLocal();
  loadAiring().then(()=>page.isConnected&&!shelfTouched&&!listEntries('planned').some(a=>a.id>0&&!isBlocked(a.id))?searchAnimes(TOP):[]).then(items=>{
    if(page.isConnected&&!shelfTouched&&items.length){liveTop=items;drawShelf();}
  }).catch(()=>{});
  return()=>{cancelAnimationFrame(frame);ticket.dispose();unsubscribe();window.removeEventListener('tsuzuki:news',scheduleDraw);window.removeEventListener('tsuzuki:blocklist-updated',onBlocklist);};
}

export function renderProfile(root) {
  const rows = [
    ['watch-party','Смотреть вместе','Комнаты и приглашения'],
    ['account','Аккаунт и синхронизация','Tsuzuki и облачная библиотека'],
    ['history','История просмотра','Недавние тайтлы и серии'],
    ['stats','Статистика','Твой прогресс в цифрах'],
    ['people','Люди','Профили и друзья'],
    ['settings','Настройки','Внешний вид, Shikimori и уведомления'],
  ];
  root.innerHTML = `<div class="page ts-home ts-profile"><header class="ts-home-head"><h1>Профиль</h1></header>
      <div class="ts-profile-list">${rows.map(([route, name, desc]) => `<a href="#/${route}"><span><strong>${name}</strong><small>${desc}</small></span>${arrow}</a>`).join('')}</div></div>`;
}
