// ============================================================
//  Мелкие помощники, которые нужны в разных местах.
// ============================================================

import { CONFIG } from './config.js';

// Экранирование текста перед вставкой в HTML (защищает от «поломанной» вёрстки)
export function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

// Задержка вызова: функция сработает, только когда пользователь перестанет печатать
export function debounce(fn, ms) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Описание на Shikimori содержит теги вида [character=1]Имя[/character] и [[Термин]].
// Убираем их, оставляя только текст.
export function cleanDescription(text) {
  if (!text) return '';
  let s = text;
  for (let i = 0; i < 3; i++) {
    s = s.replace(/\[(\w+)(?:=[^\]]*)?\]([\s\S]*?)\[\/\1\]/g, '$2');
  }
  s = s.replace(/\[\[([^\]]+)\]\]/g, '$1').replace(/\[[^\]]+\]/g, '');
  return s.trim();
}

// Название, которое показываем: русское, если есть, иначе оригинальное
export const titleOf = (anime) => anime?.russian || anime?.name || 'Без названия';

export const kindLabel = (kind) => CONFIG.KINDS[kind] || kind || '';
export const animeStatusLabel = (s) => CONFIG.ANIME_STATUSES[s] || s || '';
export const statusInfo = (id) => CONFIG.STATUSES.find((s) => s.id === id);

// Сколько серий у тайтла. Если неизвестно (онгоинг без даты конца) — вернёт 0.
export const totalEpisodes = (anime) => anime?.episodes || 0;

// Сколько серий уже вышло (для онгоингов это меньше, чем всего)
export function airedEpisodes(anime) {
  if (!anime) return 0;
  if (anime.status === 'released') return anime.episodes || anime.episodesAired || 0;
  return anime.episodesAired || 0;
}

// ------------------------------------------------------------
//  Номер серии из имени файла.
//  Если твои файлы называются как-то иначе и номер не находится —
//  добавь свой шаблон в начало списка PATTERNS.
// ------------------------------------------------------------
const PATTERNS = [
  /s\d{1,2}[\s._-]*e(\d{1,4})/i,                 // S01E05
  /(?:серия|эпизод|episode|ep\.?)[\s._-]*(\d{1,4})/i, // Серия 5, Episode 05, EP05
  /(\d{1,4})[\s._-]*(?:серия|эпизод)/i,          // 5 серия
  /\s-\s(\d{1,4})(?:v\d)?(?=[\s.[(_]|$)/,        // [Group] Title - 05 [1080p]
  /\[(\d{1,4})(?:v\d)?\]/,                       // Title [05]
  /^(\d{1,4})(?=[\s._-]|$)/,                     // 05.mkv / 05 - Title.mkv
  /(?:^|[\s._-])(\d{1,4})(?=[\s._-]*(?:\[|\(|$))/, // Title_05 (что-то)
];

export function parseEpisodeNumber(fileName) {
  // убираем расширение и типичные «шумные» числа: 1080p, x264, 2023 год и т.п.
  const name = fileName
    .replace(/\.[^.]+$/, '')
    .replace(/\b(?:\d{3,4}p|[xh]\.?26[45]|10bit|8bit|(?:19|20)\d{2})\b/gi, ' ');
  for (const re of PATTERNS) {
    const m = name.match(re);
    if (m) return parseInt(m[1], 10);
  }
  return null;
}

// 75 → «1:15», 3725 → «1:02:05»
export function formatTime(sec) {
  sec = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = String(sec % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

export function formatDate(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
}

// Склонение: plural(5, ['серия','серии','серий']) → «серий»
export function plural(n, [one, few, many]) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

// Всплывающее уведомление внизу экрана
export function toast(message, type = 'info') {
  const box = document.getElementById('toasts');
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.textContent = message;
  box.appendChild(el);
  setTimeout(() => el.classList.add('hide'), 2800);
  setTimeout(() => el.remove(), 3200);
}

// Модальное подтверждение в стиле приложения (вместо системного window.confirm).
// Возвращает Promise<boolean>: true — OK, false — отмена/закрытие.
export function confirmDialog(text, { title = 'Tsuzuki', ok = 'OK', cancel = 'Отмена', danger = false } = {}) {
  return new Promise((resolve) => {
    const prevFocus = document.activeElement;
    const back = document.createElement('div');
    back.className = 'modal-backdrop';
    back.innerHTML = `
      <div class="modal-box" role="dialog" aria-modal="true">
        <div class="modal-head">
          <span class="modal-title"></span>
          <button class="modal-x" data-act="cancel" title="Закрыть">×</button>
        </div>
        <div class="modal-text"></div>
        <div class="modal-actions">
          <button class="btn btn-ghost" data-act="cancel"></button>
          <button class="btn ${danger ? 'btn-danger-solid' : 'btn-accent'}" data-act="ok"></button>
        </div>
      </div>`;
    back.querySelector('.modal-title').textContent = title;
    back.querySelector('.modal-text').textContent = text;
    const [cancelBtn, okBtn] = back.querySelectorAll('.modal-actions .btn');
    cancelBtn.textContent = cancel;
    okBtn.textContent = ok;

    const close = (result) => {
      document.removeEventListener('keydown', onKey, true);
      back.remove();
      if (prevFocus && typeof prevFocus.focus === 'function') prevFocus.focus();
      resolve(result);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(false); }
      else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); close(true); }
    };
    back.addEventListener('click', (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'ok') close(true);
      else if (act === 'cancel' || e.target === back) close(false);
    });
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(back);
    requestAnimationFrame(() => okBtn.focus());
  });
}


// ИЗМЕНЕНО В 1.9.11: двойной клик/тап по видео — перемотка ±10 секунд.
export function attachSeekGestures(target, options = {}) {
  if (!target) return () => {};
  const step = Number(options.step) || 10;
  const getTime = options.getTime || (() => target.currentTime || 0);
  const setTime = options.setTime || ((value) => { target.currentTime = value; });
  const toggle = options.toggle || (() => {
    if (target.paused) target.play().catch(() => {});
    else target.pause();
  });
  const host = options.host || target.closest?.('.player-video, .online-player') || target.parentElement || document.body;
  const durationOf = options.duration || (() => {
    if (Number.isFinite(target.duration) && target.duration > 0) return target.duration;
    const media = target.matches?.('video') ? target : target.querySelector?.('video');
    return media && Number.isFinite(media.duration) && media.duration > 0 ? media.duration : Infinity;
  });
  let flashTimer = null;
  let lastTap = 0;
  let lastX = 0;
  let lastY = 0;
  let suppressDblUntil = 0;

  function flash(text) {
    let node = host.querySelector('.seek-flash');
    if (!node) {
      node = document.createElement('div');
      node.className = 'seek-flash';
      host.appendChild(node);
    }
    node.textContent = text;
    node.classList.add('show');
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => node.classList.remove('show'), 650);
  }

  function seek(delta) {
    const now = Number(getTime()) || 0;
    const duration = Number(durationOf()) || Infinity;
    setTime(Math.max(0, Math.min(duration - 0.25, now + delta)));
    flash((delta > 0 ? '+' : '−') + Math.abs(delta) + ' с');
  }

  function handleTap(clientX) {
    const rect = target.getBoundingClientRect();
    if (!rect.width) return;
    const ratio = (clientX - rect.left) / rect.width;
    if (ratio < 0.35) seek(-step);
    else if (ratio > 0.65) seek(step);
    else toggle();
  }

  function isControl(node) {
    return Boolean(node?.closest?.('button, select, input, textarea, a[href], .vjs-control-bar, .vjs-big-play-button, .tap-seek'));
  }

  function onPointerUp(event) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (isControl(event.target)) return;
    const now = Date.now();
    const isDouble = now - lastTap < 380 && Math.abs(event.clientX - lastX) < 70 && Math.abs(event.clientY - lastY) < 70;
    if (isDouble) {
      suppressDblUntil = now + 500;
      lastTap = 0;
      event.preventDefault();
      event.stopPropagation();
      handleTap(event.clientX);
    } else {
      lastTap = now;
      lastX = event.clientX;
      lastY = event.clientY;
    }
  }

  const onDoubleClick = (event) => {
    if (Date.now() < suppressDblUntil) return;
    if (isControl(event.target)) return;
    event.preventDefault();
    handleTap(event.clientX);
  };

  const onTouchEnd = (event) => {
    if (window.PointerEvent) return;
    if (!event.changedTouches || !event.changedTouches.length) return;
    if (isControl(event.target)) return;
    const touch = event.changedTouches[0];
    const now = Date.now();
    if (now - lastTap < 380 && Math.abs(touch.clientX - lastX) < 70 && Math.abs(touch.clientY - lastY) < 70) {
      event.preventDefault();
      event.stopPropagation();
      handleTap(touch.clientX);
      lastTap = 0;
    } else {
      lastTap = now;
      lastX = touch.clientX;
      lastY = touch.clientY;
    }
  };

  // Capture phase is important: video.js often stops propagation at the <video> node.
  target.addEventListener('pointerup', onPointerUp, true);
  target.addEventListener('dblclick', onDoubleClick);
  target.addEventListener('touchend', onTouchEnd, { passive: false, capture: true });
  return () => {
    target.removeEventListener('pointerup', onPointerUp, true);
    target.removeEventListener('dblclick', onDoubleClick);
    target.removeEventListener('touchend', onTouchEnd, true);
    clearTimeout(flashTimer);
    host.querySelector('.seek-flash')?.remove();
  };
}
