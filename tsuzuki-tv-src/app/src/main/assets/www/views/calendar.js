// ============================================================
//  КАЛЕНДАРЬ ОНГОИНГОВ.
//  Shikimori отдаёт ближайшие серии через /api/calendar.
//  ИЗМЕНЕНО В 1.8.1: мобильная версия как в Anixart/AnimeOn —
//  полоса дней с датами, счётчики серий, липкие заголовки,
//  фильтр «Мои онгоинги», крупные карточки.
// ============================================================

import { getCalendar } from '../api/shikimori.js';
import { listEntries, onChange } from '../store.js';
import { isBlocked } from '../api/blocklist.js';
import { esc, kindLabel } from '../utils.js';

const pad = (n) => String(n).padStart(2, '0');
const WEEKDAYS = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];

function dayKey(value) {
  const d = new Date(value);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function dayTitle(key) {
  const now = new Date();
  const today = dayKey(now);
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);

  if (key === today) return 'Сегодня';
  if (key === dayKey(tomorrow)) return 'Завтра';

  const d = new Date(key + 'T12:00:00');
  const text = d.toLocaleDateString('ru-RU', { weekday: 'long' });
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function dayFullDate(key) {
  return new Date(key + 'T12:00:00').toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
}

function timeOf(value) {
  return new Date(value).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

function pluralSeries(n) {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return `${n} серия`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return `${n} серии`;
  return `${n} серий`;
}

const savedView = {filter:'all',day:'',scroll:0};

export async function render(root) {
  root.scrollTop = 0;
  root.innerHTML = `
    <div class="page cal-page">
      <div class="page-head">
        <h1 class="page-title">Календарь онгоингов</h1>
        <button class="btn btn-sm btn-ghost cal-refresh" data-act="reload" aria-label="Обновить">↻ Обновить</button>
      </div>
      <div class="cal-strip-wrap"><div class="cal-strip" id="cal-strip"></div></div>
      <div class="cal-filters">
        <button class="cal-chip ${savedView.filter === 'all' ? 'on' : ''}" data-filter="all" aria-pressed="${savedView.filter === 'all'}">Все</button>
        <button class="cal-chip ${savedView.filter === 'mine' ? 'on' : ''}" data-filter="mine" aria-pressed="${savedView.filter === 'mine'}">Мои онгоинги</button>
      </div>
      <p class="muted" data-calendar-snapshot hidden></p>
      <p class="muted" data-calendar-message role="status" hidden></p>
      <div id="cal-body"><div class="spinner"></div></div>
    </div>`;

  const page = root.querySelector('.cal-page');
  const body = root.querySelector('#cal-body');
  const strip = root.querySelector('#cal-strip');
  let items = [];
  let filter = savedView.filter;
  let mine = new Set();
  let activeDay = savedView.day;
  let busy = false, disposed = false, scrollFrame = 0, selectedUntil = 0;
  let restore = true;

  function currentList() {
    const visible = items.filter(item=>!isBlocked(item.id));
    if (filter !== 'mine') return visible;
    return visible.filter((item) => mine.has(String(item.id)));
  }

  function drawStrip(groups) {
    const now = new Date();
    const today = dayKey(now);
    if (!activeDay) activeDay = groups.has(today) ? today : [...groups.keys()][0] || '';
    strip.innerHTML = [...groups.keys()].map((key) => {
      const d = new Date(key + 'T12:00:00');
      const count = groups.get(key).length;
      return `<button class="cal-daychip ${key === activeDay ? 'on' : ''}" data-day="${esc(key)}" aria-pressed="${key === activeDay}" aria-label="${esc(dayTitle(key) + ', ' + dayFullDate(key))}">
        <span class="cal-daychip-w">${WEEKDAYS[d.getDay()]}</span>
        <span class="cal-daychip-d">${d.getDate()}</span>
        <span class="cal-daychip-c">${count}</span>
      </button>`;
    }).join('');
  }

  function draw() {
    if (disposed || !page.isConnected || (busy && !items.length)) return;
    const oldFocus=page.contains(document.activeElement)?document.activeElement:null;
    const focusKey=oldFocus&&['data-day','data-open'].find(k=>oldFocus.hasAttribute(k));
    const focusValue=focusKey&&oldFocus.getAttribute(focusKey);
    const previousY=root.scrollTop;
    const list = currentList();
    if (!list.length) {
      strip.innerHTML = '';
      body.innerHTML = filter === 'mine'
        ? `<div class="empty"><div class="empty-big">☆</div>В твоих онгоингах пока нет серий на ближайшие дни.<br>
            <span class="faint">Добавь тайтлы в «Смотрю» — они появятся здесь.</span></div>`
        : `<div class="empty"><div class="empty-big">▦</div>
            Ближайших серий не нашлось.<br>
            <span class="faint">В расписании пока нет новых дат. Можно обновить позже.</span></div>`;
      return;
    }

    const groups = new Map();
    for (const item of list) {
      const key = dayKey(item.at);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    }
    const keys = [...groups.keys()];
    if (!groups.has(activeDay)) activeDay = keys[0];
    drawStrip(groups);

    body.innerHTML = keys.map((key) => `
      <section class="cal-daygroup" id="cal-day-${esc(key)}">
        <div class="cal-day-head">
          <span class="cal-day-title">${esc(dayTitle(key))}</span>
          <span class="cal-day-date">${esc(dayFullDate(key))}</span>
          <span class="cal-day-count">${esc(pluralSeries(groups.get(key).length))}</span>
        </div>
        <div class="cal-list">
          ${groups.get(key).map((item) => {
            const meta = [
              item.episode ? `Серия ${item.episode}` : '',
              kindLabel(item.kind),
              Number(item.score) > 0 ? `★ ${Number(item.score).toFixed(1)}` : '',
            ].filter(Boolean).join(' · ');
            return `<button class="cal-item" data-open="${esc(item.id)}">
              <span class="cal-time">${esc(timeOf(item.at))}</span>
              <span class="cal-poster" data-monogram="${esc(Array.from(item.title||'◇').slice(0,2).join('').toUpperCase())}" aria-hidden="true">${item.poster?`<img data-cover src="${esc(item.poster)}" loading="lazy" alt="">`:''}</span>
              <span class="cal-info">
                <span class="cal-title">${esc(item.title)}</span>
                <span class="cal-meta">${esc(meta)}</span>
              </span>
            </button>`;
          }).join('')}
        </div>
      </section>`).join('');

    root.scrollTop=restore?savedView.scroll:previousY;restore=false;
    setDay(activeDay,true);
    if(focusKey)page.querySelector(`[${focusKey}="${CSS.escape(focusValue)}"]`)?.focus({preventScroll:true});
  }

  function setDay(key, scrollChip = false) {
    if (!key) return;
    activeDay = key;
    strip.querySelectorAll('.cal-daychip').forEach(chip=>{
      const active=chip.dataset.day===key;
      chip.classList.toggle('on',active);
      chip.setAttribute('aria-pressed',String(active));
      if (active && scrollChip) {
        const c=chip.getBoundingClientRect(),r=strip.getBoundingClientRect();
        if (c.right>r.right) strip.scrollLeft+=c.right-r.right;
        else if (c.left<r.left) strip.scrollLeft+=c.left-r.left;
      }
    });
  }
  function onScroll(){
    if (scrollFrame || Date.now()<selectedUntil) return;
    scrollFrame=requestAnimationFrame(()=>{
      scrollFrame=0;
      if(disposed||!page.isConnected)return;
      const groups=[...body.querySelectorAll('.cal-daygroup')];
      const threshold=root.getBoundingClientRect().top+72;
      const group=groups.find(n=>n.getBoundingClientRect().bottom>threshold)||groups.at(-1);
      if(group)setDay(group.id.slice('cal-day-'.length),true);
    });
  }
  root.addEventListener('scroll',onScroll,{passive:true});
  function refreshMine() {
    const next=new Set([...listEntries('watching'),...listEntries('planned')].map(e=>String(e.id)));
    const changed=next.size!==mine.size || [...next].some(id=>!mine.has(id));
    mine=next;
    if(changed && filter==='mine') draw();
  }
  const unsubscribe=onChange(refreshMine);
  const onBlocklist=()=>draw();
  window.addEventListener('tsuzuki:blocklist-updated',onBlocklist);
  refreshMine();

  async function load(force=false) {
    if (busy || disposed) return;
    busy = true;
    const message = page.querySelector('[data-calendar-message]');
    const refresh = page.querySelector('.cal-refresh');
    refresh.disabled=true;
    message.hidden=false;message.textContent='Обновляем расписание…';
    if (!items.length) body.innerHTML = '<div class="spinner"></div>';
    try {
      const result = await getCalendar({force});
      if (disposed || !page.isConnected) return;
      const seen = new Set();
      items = result.filter(x=>{
        if (!x || !/^\d+$/.test(String(x.id)) || !Number.isFinite(Date.parse(x.at))) return false;
        const key=String(x.id)+'|'+String(x.episode)+'|'+Date.parse(x.at);
        if(seen.has(key))return false;
        seen.add(key);return true;
      }).sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));
      const notice = page.querySelector('[data-calendar-snapshot]');
      notice.hidden = !result.snapshotAt;
      notice.textContent = result.snapshotAt ? 'Сохранённое расписание от ' + new Date(result.snapshotAt).toLocaleDateString('ru-RU') + '. Актуальные изменения пока недоступны.' : '';
      busy=false; refreshMine(); draw();
      message.hidden=true;
    } catch (err) {
      if(disposed||!page.isConnected)return;
      if (items.length) {
        message.textContent='Не удалось обновить расписание. Оставили предыдущий список.';
      } else {
        message.hidden=true;
        page.querySelector('[data-calendar-snapshot]').hidden=true;
        strip.innerHTML='';
        body.innerHTML = `<div class="empty"><div class="empty-big">⚠</div>
          Не удалось загрузить календарь:<br><span class="faint">${esc(err.message)}</span><br><br>
          <button class="btn btn-sm" data-act="reload">Попробовать снова</button></div>`;
      }
    } finally {busy=false;refresh.disabled=false;}
  }

  page.addEventListener('click', (event) => {
    if (event.target.closest('[data-act="reload"]')) return load(true);
    const chip = event.target.closest('[data-day]');
    if (chip) {
      setDay(chip.dataset.day);
      selectedUntil=Date.now()+650;
      body.querySelector('#cal-day-' + activeDay)?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth', block: 'start' });
      return;
    }
    const filterButton = event.target.closest('[data-filter]');
    if (filterButton) {
      filter = filterButton.dataset.filter;
      page.querySelectorAll('.cal-chip').forEach(node=>{node.classList.toggle('on',node===filterButton);node.setAttribute('aria-pressed',String(node===filterButton));});
      root.scrollTop=0;
      restore=false;
      activeDay = '';
      draw();
      return;
    }
    const item = event.target.closest('[data-open]');
    if (item && !isBlocked(item.dataset.open)) {
      savedView.day=activeDay;savedView.scroll=root.scrollTop;savedView.filter=filter;
      location.hash = `#/anime/${item.dataset.open}`;
    }
  });

  load();

  return () => {
    disposed=true;
    savedView.filter=filter;savedView.day=activeDay;savedView.scroll=root.scrollTop;
    cancelAnimationFrame(scrollFrame);
    root.removeEventListener('scroll',onScroll);
    window.removeEventListener('tsuzuki:blocklist-updated',onBlocklist);
    unsubscribe();
  };
}
