// ============================================================
//  КАЛЕНДАРЬ ОНГОИНГОВ.
//  Shikimori отдаёт ближайшие серии через /api/calendar.
//  ИЗМЕНЕНО В 1.8.1: мобильная версия как в Anixart/AnimeOn —
//  полоса дней с датами, счётчики серий, липкие заголовки,
//  фильтр «Мои онгоинги», крупные карточки.
// ============================================================

import { getCalendar } from '../api/shikimori.js';
import { listEntries } from '../store.js';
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
        <button class="cal-chip on" data-filter="all">Все</button>
        <button class="cal-chip" data-filter="mine">Мои онгоинги</button>
      </div>
      <p class="muted" data-calendar-snapshot hidden></p>
      <div id="cal-body"><div class="spinner"></div></div>
    </div>`;

  const page = root.querySelector('.cal-page');
  const body = root.querySelector('#cal-body');
  const strip = root.querySelector('#cal-strip');
  let items = [];
  let filter = 'all';
  let mine = new Set();
  let activeDay = '';

  function currentList() {
    if (filter !== 'mine') return items;
    return items.filter((item) => mine.has(String(item.id)));
  }

  function drawStrip(groups) {
    const now = new Date();
    const today = dayKey(now);
    if (!activeDay) activeDay = groups.has(today) ? today : [...groups.keys()][0] || '';
    strip.innerHTML = [...groups.keys()].map((key) => {
      const d = new Date(key + 'T12:00:00');
      const count = groups.get(key).length;
      return `<button class="cal-daychip ${key === activeDay ? 'on' : ''}" data-day="${esc(key)}" aria-label="${esc(dayTitle(key) + ', ' + dayFullDate(key))}">
        <span class="cal-daychip-w">${WEEKDAYS[d.getDay()]}</span>
        <span class="cal-daychip-d">${d.getDate()}</span>
        <span class="cal-daychip-c">${count}</span>
      </button>`;
    }).join('');
  }

  function draw() {
    const list = currentList();
    if (!list.length) {
      strip.innerHTML = '';
      body.innerHTML = filter === 'mine'
        ? `<div class="empty"><div class="empty-big">☆</div>В твоих онгоингах пока нет серий на ближайшие дни.<br>
            <span class="faint">Добавь тайтлы в «Смотрю» — они появятся здесь.</span></div>`
        : `<div class="empty"><div class="empty-big">▦</div>
            Ближайших серий не нашлось.<br>
            <span class="faint">Shikimori не отдал даты выхода — попробуй обновить позже.</span></div>`;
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
              item.score ? `★ ${item.score.toFixed(1)}` : '',
            ].filter(Boolean).join(' · ');
            return `<button class="cal-item" data-open="${esc(item.id)}">
              <span class="cal-time">${esc(timeOf(item.at))}</span>
              ${item.poster
                ? `<img class="cal-poster" data-cover src="${esc(item.poster)}" loading="lazy" alt="">`
                : '<span class="cal-poster"></span>'}
              <span class="cal-info">
                <span class="cal-title">${esc(item.title)}</span>
                <span class="cal-meta">${esc(meta)}</span>
              </span>
            </button>`;
          }).join('')}
        </div>
      </section>`).join('');

    // Подсветить день, до которого доскроллили (на телефоне удобно).
    const groupsNodes = [...body.querySelectorAll('.cal-daygroup')];
    if ('IntersectionObserver' in window && groupsNodes.length) {
      const io = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            activeDay = entry.target.id.replace('cal-day-', '');
            strip.querySelectorAll('.cal-daychip').forEach((chip) => {
              chip.classList.toggle('on', chip.dataset.day === activeDay);
            });
          }
        }
      }, { root: body, rootMargin: '-70px 0px -60% 0px' });
      groupsNodes.forEach((node) => io.observe(node));
      page._calObserver = io;
    }
  }

  async function load() {
    body.innerHTML = '<div class="spinner"></div>';
    try {
      items = await getCalendar();
      const notice = page.querySelector('[data-calendar-snapshot]');
      if (notice) {
        notice.hidden = !items.snapshotAt;
        notice.textContent = items.snapshotAt ? 'Сохранённое расписание от ' + new Date(items.snapshotAt).toLocaleDateString('ru-RU') + '. Актуальные изменения пока недоступны.' : '';
      }
      const ids = new Set([...listEntries('watching'), ...listEntries('planned')].map((entry) => String(entry.id)));
      mine = ids;
      draw();
    } catch (err) {
      const notice = page.querySelector('[data-calendar-snapshot]');
      if (notice) notice.hidden = true;
      body.innerHTML = `<div class="empty"><div class="empty-big">⚠</div>
        Не удалось загрузить календарь:<br><span class="faint">${esc(err.message)}</span><br><br>
        <button class="btn btn-sm" data-act="reload">Попробовать снова</button></div>`;
    }
  }

  page.addEventListener('click', (event) => {
    if (event.target.closest('[data-act="reload"]')) return load();
    const chip = event.target.closest('[data-day]');
    if (chip) {
      activeDay = chip.dataset.day;
      strip.querySelectorAll('.cal-daychip').forEach((node) => node.classList.toggle('on', node === chip));
      body.querySelector('#cal-day-' + activeDay)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    const filterButton = event.target.closest('[data-filter]');
    if (filterButton) {
      filter = filterButton.dataset.filter;
      page.querySelectorAll('.cal-chip').forEach((node) => node.classList.toggle('on', node === filterButton));
      activeDay = '';
      draw();
      return;
    }
    const item = event.target.closest('[data-open]');
    if (item) location.hash = `#/anime/${item.dataset.open}`;
  });

  await load();

  return () => {
    page._calObserver?.disconnect();
    page._calObserver = null;
  };
}
