// ============================================================
//  Читалка манги. ДОБАВЛЕНО В 1.8.0.
//  Открывается из «Манги»: #/reader/<mangaDexId>/<chapterId>.
//  Лента страниц, сохранение прогресса, переходы по главам.
// ============================================================

import { esc } from '../utils.js';
import { chapterPages } from '../api/manga.js';

const PROGRESS_KEY = 'tsuzuki.manga.progress'; // { [chapterId]: { ratio, at } }
const QUEUE_KEY = 'tsuzuki.reader.queue';      // { mangaId, title, items: [...], index }

function readJson(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function writeJson(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* память занята — не критично */ }
}

export const getProgress = (chapterId) => readJson(PROGRESS_KEY, {})[chapterId] || null;

export function saveProgress(chapterId, patch) {
  const all = readJson(PROGRESS_KEY, {});
  all[chapterId] = { ...(all[chapterId] || {}), ...patch, at: Date.now() };
  writeJson(PROGRESS_KEY, all);
}

export function setReaderQueue(mangaId, title, items, index) {
  writeJson(QUEUE_KEY, { mangaId, title, items, index, at: Date.now() });
}

export function getReaderQueue() {
  const queue = readJson(QUEUE_KEY, null);
  if (!queue || !Array.isArray(queue.items) || !queue.items.length) return null;
  return queue;
}

// Запоминаем, что читали, чтобы на странице манги была кнопка «Продолжить».
const LAST_KEY = 'tsuzuki.manga.last'; // { [shikiId]: { mdId, chapterId, label } }
export function setLastRead(shikiId, data) {
  if (!shikiId) return;
  const all = readJson(LAST_KEY, {});
  all[String(shikiId)] = { ...data, at: Date.now() };
  writeJson(LAST_KEY, all);
}
export const getLastRead = (shikiId) => readJson(LAST_KEY, {})[String(shikiId)] || null;

export async function render(root, [mangaId, chapterId]) {
  const queue = getReaderQueue();
  const index = queue ? queue.items.findIndex((item) => item.id === chapterId) : -1;
  if (queue && index >= 0) {
    queue.index = index;
    writeJson(QUEUE_KEY, queue);
  }
  const meta = index >= 0 ? queue.items[index] : null;
  const mangaTitle = queue?.title || 'Манга';
  const label = meta?.label || 'Глава';

  root.innerHTML = `<div class="reader-loading"><div class="spinner"></div><p class="faint">Загружаем страницы…</p></div>`;

  let pages = [];
  try {
    // На Android страницы берём в облегчённом качестве и кэшируем файлом.
    const dataSaver = !!(window.api && window.api.manualInstall);
    pages = await chapterPages(chapterId, { dataSaver });
  } catch (err) {
    root.innerHTML = `<div class="empty"><div class="empty-big">⚠</div>Не удалось открыть главу:<br><span class="faint">${esc(err.message)}</span>
      <div class="row" style="justify-content:center;margin-top:14px"><a class="btn" href="#/manga">← К манге</a></div></div>`;
    return;
  }
  if (!root.isConnected) return;
  if (!pages.length) {
    root.innerHTML = `<div class="empty"><div class="empty-big">📖</div>В этой главе нет страниц.<div class="row" style="justify-content:center;margin-top:14px"><a class="btn" href="#/manga">← К манге</a></div></div>`;
    return;
  }

  const prevId = index > 0 ? queue.items[index - 1]?.id : '';
  const nextId = queue && index >= 0 && index < queue.items.length - 1 ? queue.items[index + 1]?.id : '';

  root.innerHTML = `
    <div class="reader" id="reader">
      <div class="reader-top">
        <button class="reader-btn reader-back" data-act="back" aria-label="Назад">←</button>
        <div class="reader-title"><b>${esc(mangaTitle)}</b><span>${esc(label)}</span></div>
        <span class="reader-count" id="reader-count">1 / ${pages.length}</span>
      </div>
      <div class="reader-pages" id="reader-pages">
        ${pages.map((src, i) => `<img class="reader-page" data-page="${i + 1}" data-src="${esc(src)}" loading="lazy" decoding="async" alt="Страница ${i + 1}">`).join('')}
      </div>
      <div class="reader-bottom">
        <button class="reader-btn" data-act="prev" ${prevId ? '' : 'disabled'}>⏮ Пред. глава</button>
        <button class="reader-btn reader-btn-accent" data-act="next" ${nextId ? '' : 'disabled'}>След. глава ⏭</button>
      </div>
    </div>`;

  const reader = root.querySelector('#reader');
  const scroller = reader.querySelector('#reader-pages');
  const counter = reader.querySelector('#reader-count');

  // ДОБАВЛЕНО В 1.8.0: страницы идут через прокси главного процесса (data-URL):
  // MangaDex-CDN отдаёт 404 при прямой загрузке картинки из file:// страницы.
  const pageImages = [...scroller.querySelectorAll('.reader-page')];
  const loadPage = async (img) => {
    if (img.dataset.loaded) return;
    img.dataset.loaded = '1';
    const url = img.dataset.src;
    img.addEventListener('error', () => {
      img.classList.add('broken');
      img.alt = 'Страница не загрузилась';
    }, { once: true });
    try {
      // Android: файл в кэше и свой origin (надёжнее data-URL);
      // ПК: data-URL через main-процесс; иначе — прямая загрузка.
      if (window.api?.cacheImage) img.src = await window.api.cacheImage(url);
      else if (window.api?.imageDataUrl) img.src = await window.api.imageDataUrl(url);
      else img.src = url;
    } catch {
      img.src = url;
    }
  };
  let observer = null;
  if ('IntersectionObserver' in window) {
    observer = new IntersectionObserver((entries) => {
      for (const entry of entries) if (entry.isIntersecting) loadPage(entry.target);
    }, { root: scroller, rootMargin: '1600px 0px' });
    pageImages.forEach((img) => observer.observe(img));
  } else {
    pageImages.forEach(loadPage);
  }

  // Восстанавливаем место, где остановились.
  const saved = getProgress(chapterId);
  const restore = () => {
    if (!saved?.ratio) return;
    const max = scroller.scrollHeight - scroller.clientHeight;
    if (max > 0) scroller.scrollTop = Math.max(0, Math.min(max, max * saved.ratio));
  };
  const firstImg = scroller.querySelector('img');
  if (firstImg) {
    if (firstImg.complete) setTimeout(restore, 60);
    else firstImg.addEventListener('load', () => setTimeout(restore, 60), { once: true });
  }

  // Счётчик страниц и сохранение прогресса.
  let saveTimer = null;
  const updateProgress = () => {
    const max = scroller.scrollHeight - scroller.clientHeight;
    const ratio = max > 0 ? Math.min(1, Math.max(0, scroller.scrollTop / max)) : 0;
    counter.textContent = `${Math.max(1, Math.round(ratio * pages.length))} / ${pages.length}`;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveProgress(chapterId, { ratio, mangaId }), 250);
  };
  scroller.addEventListener('scroll', updateProgress, { passive: true });
  updateProgress();

  const goBack = () => { location.hash = '#/manga'; };
  const goChapter = (id) => {
    if (!id || !queue) return;
    const target = queue.items.findIndex((item) => item.id === id);
    if (target >= 0) { queue.index = target; writeJson(QUEUE_KEY, queue); }
    location.hash = `#/reader/${encodeURIComponent(mangaId)}/${encodeURIComponent(id)}`;
  };

  const onClick = (event) => {
    const act = event.target.closest('[data-act]')?.dataset.act;
    if (act === 'back') goBack();
    if (act === 'prev') goChapter(prevId);
    if (act === 'next') { saveProgress(chapterId, { ratio: 1 }); goChapter(nextId); }
  };
  reader.addEventListener('click', onClick);

  const onKey = (event) => {
    if (!reader.isConnected) return;
    if (event.key === 'Escape') goBack();
    if (event.key === 'ArrowRight') scroller.scrollBy({ top: scroller.clientHeight * 0.9, behavior: 'smooth' });
    if (event.key === 'ArrowLeft') scroller.scrollBy({ top: -scroller.clientHeight * 0.9, behavior: 'smooth' });
  };
  window.addEventListener('keydown', onKey);

  return () => {
    clearTimeout(saveTimer);
    observer?.disconnect();
    scroller.removeEventListener('scroll', updateProgress);
    reader.removeEventListener('click', onClick);
    window.removeEventListener('keydown', onKey);
    const max = scroller.scrollHeight - scroller.clientHeight;
    if (max > 0) saveProgress(chapterId, { ratio: scroller.scrollTop / max, mangaId });
  };
}
