// ============================================================
//  Манга. ИЗМЕНЕНО В 1.8.0: онлайн-чтение через MangaDex
//  (как в MangaLib: поиск → тайтл → главы → читалка) + свои материалы.
//  Каталог Shikimori остаётся для трекинга и обложек.
// ============================================================

import { esc, titleOf, toast } from '../utils.js';
import { getPrefs } from '../store.js';
import { searchManga, mangaById, mangaFeed, findMangaMatches } from '../api/manga.js';
import { getProgress, setReaderQueue, setLastRead, getLastRead } from './reader.js';

// Публичные PDF «Манга Хокусая» — без копирайта.
const hokusaiVolumes = ['02kats', '03kats', '04kats', '05kats', '06kats1912', '07kats', '09kats1912', '10kats1912', '11kats', '12kats'];

const LINK_KEY = 'tsuzuki.manga.links';       // { [shikiId]: mdId }
const QUERY_KEY = 'tsuzuki.manga.query';
const PAGE_SIZE = 24;

function readJson(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function writeJson(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* не критично */ }
}

function chapterLabel(ch) {
  const vol = ch.volume ? `Том ${ch.volume} · ` : '';
  const title = ch.title ? ` · ${ch.title}` : '';
  return `${vol}Глава ${ch.chapter || '?'}${title}`;
}

// Обложки манги грузим через прокси главного процесса: MangaDex-CDN отдаёт 404
// при прямой загрузке из file:// (ПК) и из appassets (Android).
function coverHtml(src, cls = 'md-cover') {
  return src
    ? `<img class="${cls}" data-cover="${esc(src)}" alt="">`
    : `<span class="${cls} md-cover-empty">無</span>`;
}

async function hydrateCovers(scope) {
  const images = [...(scope?.querySelectorAll?.('img[data-cover]') || [])];
  let index = 0;
  const worker = async () => {
    while (index < images.length) {
      const img = images[index++];
      const url = img.dataset.cover;
      img.addEventListener('error', () => img.classList.add('broken'), { once: true });
      try {
        // Android: через кэш приложения; ПК: data-URL; иначе — прямая загрузка.
        if (window.api?.cacheImage) img.src = await window.api.cacheImage(url);
        else if (window.api?.imageDataUrl) img.src = await window.api.imageDataUrl(url);
        else img.src = url;
      } catch {
        try { img.src = url; } catch { img.classList.add('broken'); }
      }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
}

export function render(root) {
  const adult = () => !!getPrefs().showAdult;
  const lastQuery = readJson(QUERY_KEY, '');
  const links = readJson(LINK_KEY, {});
  let request = 0;
  let currentMdId = '';   // выбранный тайтл MangaDex
  let currentShikiId = 0; // id Shikimori, если открыто из каталога

  root.innerHTML = `<div class="page manga-page">
    <h1 class="page-title">Манга</h1>
    <form class="toolbar manga-search">
      <input class="input search" name="query" aria-label="Название манги" placeholder="Название манги" value="${esc(lastQuery || '')}">
      <button class="btn btn-accent">Найти</button>
      <button class="btn" type="button" data-online-search>Онлайн-каталог</button>
    </form>
    <section id="manga-online" hidden></section>
    <section id="manga-detail" hidden></section>
    <div class="grid" id="manga-results"></div>
    <div class="load-more" id="manga-more" hidden><button class="btn" data-more>Показать ещё</button></div>
    <section class="manga-public">
      <h2>Публичные издания (без копирайта)</h2>
      <p class="faint">«Манга Хокусая», Кацусика Хокусай. Оригинальные японские издания в PDF из Wikimedia Commons / archive.org.</p>
      <div class="row">${hokusaiVolumes.map((v) => `<button class="btn" data-volume="${v}">↓ Том ${Number(v.slice(0, 2))}</button>`).join('')}</div>
    </section>
  </div>`;

  const results = root.querySelector('#manga-results');
  const online = root.querySelector('#manga-online');
  const detail = root.querySelector('#manga-detail');
  const moreBox = root.querySelector('#manga-more');
  const form = root.querySelector('form');
  let page = 1;

  // ---------- Каталог Shikimori ----------
  async function loadCatalog({ append = false } = {}) {
    const current = ++request;
    const search = form.elements.query.value.trim();
    writeJson(QUERY_KEY, search);
    if (!append) {
      page = 1;
      results.textContent = 'Загружаем мангу…';
    }
    try {
      const response = await window.api.graphql(
        `{ mangas(limit:${PAGE_SIZE}, page:${page}, order:popularity${adult() ? '' : ', censored:true'}${search ? ', search:' + JSON.stringify(search) : ''}) { id malId name russian poster { previewUrl } } }`
      );
      if (current !== request) return;
      if (response.errors?.length) throw new Error();
      const list = response.data.mangas || [];
      const html = list.map((m) => `<button class="card manga-card" type="button" data-manga="${Number(m.id)}" data-mal="${Number(m.malId) || 0}" data-name="${esc(m.name || m.russian || '')}">
        <span class="card-poster">${m.poster?.previewUrl ? `<img loading="lazy" src="${esc(m.poster.previewUrl)}" alt="">` : ''}</span>
        <span class="card-title">${esc(titleOf(m))}</span></button>`).join('');
      if (append) results.insertAdjacentHTML('beforeend', html);
      else results.innerHTML = html || 'Манга не найдена.';
      moreBox.hidden = list.length < PAGE_SIZE;
    } catch {
      if (current === request && !append) results.textContent = 'Каталог недоступен. Повтори поиск.';
    }
  }

  // ---------- Онлайн-каталог MangaDex ----------
  async function loadOnline(search) {
    online.hidden = false;
    detail.hidden = true;
    online.innerHTML = '<div class="spinner"></div>';
    try {
      const list = await searchManga(search, { adult: adult(), limit: 24 });
      if (!list.length) {
        online.innerHTML = '<div class="empty">В онлайн-каталоге ничего не нашлось.<br><span class="faint">Попробуй другое название (например, на английском).</span></div>';
        return;
      }
      online.innerHTML = `<h2>Онлайн-каталог <span class="faint">(${list.length})</span></h2>
        <div class="md-candidates">${list.map((item) => `<button class="md-candidate" data-md="${esc(item.id)}">
          ${coverHtml(item.cover, 'md-cand-cover')}
          <span class="md-cand-body"><b>${esc(item.title)}</b>
            <span class="faint">${[item.year, item.status === 'completed' ? 'завершён' : item.status === 'ongoing' ? 'выходит' : '', item.lastChapter ? 'гл. ' + esc(item.lastChapter) : ''].filter(Boolean).join(' · ')}</span>
          </span></button>`).join('')}</div>`;
      hydrateCovers(online);
    } catch (err) {
      online.innerHTML = `<div class="empty">Онлайн-каталог недоступен:<br><span class="faint">${esc(err.message)}</span>
        <br><span class="faint">Возможно, MangaDex заблокирован в вашей сети.</span>
        <div class="row" style="justify-content:center;margin-top:14px">
          <button class="btn" data-online-retry>Повторить</button>
          <button class="btn btn-ghost" data-mangalib>Открыть MangaLib ↗</button>
        </div></div>`;
    }
  }

  // ---------- Страница тайтла ----------
  function detailHead(manga, extra = '') {
    return `<div class="md-head">
      ${coverHtml(manga.cover)}
      <div class="md-info">
        <h2>${esc(manga.title)}</h2>
        <div class="md-meta faint">${[manga.year, manga.status === 'completed' ? 'завершён' : manga.status === 'ongoing' ? 'выходит' : manga.status, manga.availableLanguages?.includes('ru') ? 'есть перевод RU' : ''].filter(Boolean).map(esc).join(' · ')}</div>
        ${manga.description ? `<p class="md-desc">${esc(manga.description.slice(0, 400))}</p>` : ''}
        <div class="row md-actions">${extra}</div>
      </div>
    </div>`;
  }

  function openShikimoriDetail(button) {
    currentShikiId = Number(button.dataset.manga);
    currentMdId = links[String(currentShikiId)] || '';
    const manga = {
      shikiId: currentShikiId,
      malId: Number(button.dataset.mal) || 0,
      name: button.dataset.name || button.textContent.trim(),
      cover: button.querySelector('img')?.src || '',
    };
    online.hidden = true;
    detail.hidden = false;
    const last = getLastRead(manga.shikiId);

    detail.innerHTML = detailHead(
      { title: manga.name, cover: manga.cover, year: null, status: '', description: '', availableLanguages: [] },
      `<button class="btn" data-about="${manga.shikiId}">О тайтле на Shikimori ↗</button>
       <button class="btn btn-accent" data-find-online>Читать онлайн</button>`
    ) + `<div id="md-chapters" class="md-chapters"></div>
         ${last ? `<div class="row" style="margin:14px 0"><button class="btn btn-accent" data-continue="${esc(last.mdId)}/${esc(last.chapterId)}">▶ Продолжить: ${esc(last.label || 'глава')}</button></div>` : ''}`;

    hydrateCovers(detail);
    if (currentMdId) loadChapters(currentMdId);
    else detail.querySelector('#md-chapters').innerHTML = '<p class="faint" style="margin-top:12px">Нажми «Читать онлайн», чтобы найти тайтл в онлайн-каталоге.</p>';
    detail.scrollIntoView({ block: 'nearest' });
  }

  async function findOnline() {
    const slot = detail.querySelector('#md-chapters');
    if (!slot) return;
    slot.innerHTML = '<div class="spinner"></div>';
    const name = detail.querySelector('.md-info h2')?.textContent || '';
    try {
      const matches = await findMangaMatches([name], { adult: adult() });
      if (!matches.length) {
        slot.innerHTML = `<div class="empty" style="margin-top:10px">В MangaDex не нашлось «${esc(name)}».<br>
          <span class="faint">Попробуй онлайн-поиск по английскому названию кнопкой «Онлайн-каталог».</span></div>`;
        return;
      }
      if (matches.length === 1) {
        currentMdId = matches[0].id;
        links[String(currentShikiId)] = matches[0].id;
        writeJson(LINK_KEY, links);
        await loadChapters(matches[0].id);
        return;
      }
      slot.innerHTML = `<h3>Выбери тайтл в MangaDex</h3><div class="md-candidates">${matches.map((m) => `<button class="md-candidate" data-pick-md="${esc(m.id)}">
        ${coverHtml(m.cover, 'md-cand-cover')}
        <span class="md-cand-body"><b>${esc(m.title)}</b><span class="faint">${[m.year, m.lastChapter ? 'гл. ' + esc(m.lastChapter) : ''].filter(Boolean).join(' · ')}</span></span></button>`).join('')}</div>`;
      hydrateCovers(slot);
    } catch (err) {
      slot.innerHTML = `<div class="empty">Не удалось найти в MangaDex: ${esc(err.message)}</div>`;
    }
  }

  async function loadChapters(mdId) {
    const slot = detail.querySelector('#md-chapters');
    if (!slot) return;
    currentMdId = mdId;
    slot.innerHTML = '<div class="spinner"></div>';
    try {
      let lang = 'ru';
      let chapters = await mangaFeed(mdId, 'ru');
      if (!chapters.length) {
        lang = 'en';
        chapters = await mangaFeed(mdId, 'en');
      }
      if (!chapters.length) {
        slot.innerHTML = '<div class="empty" style="margin-top:10px">У этого тайтла нет доступных глав в MangaDex.</div>';
        return;
      }
      const groups = new Map();
      for (const ch of chapters) {
        const key = ch.volume || '';
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(ch);
      }
      slot._items = chapters.map((ch) => ({ id: ch.id, label: chapterLabel(ch) }));
      slot.innerHTML = `<h3>Главы <span class="faint">(${chapters.length} · ${lang === 'ru' ? 'перевод RU' : 'EN'})</span></h3>
        <div class="chapter-list">${[...groups.entries()].map(([volume, list]) => `
          ${volume ? `<div class="chapter-vol">Том ${esc(volume)}</div>` : ''}
          ${list.map((ch) => {
            const progress = getProgress(ch.id);
            const read = progress && Number(progress.ratio) > 0.9;
            return `<button class="chapter-row ${read ? 'read' : ''}" data-chapter="${esc(ch.id)}">
              <span class="chapter-name">${esc(chapterLabel(ch))}</span>
              <span class="chapter-meta faint">${esc(ch.lang.toUpperCase())}${ch.group ? ' · ' + esc(ch.group) : ''}${read ? ' · ✓' : ''}</span>
            </button>`;
          }).join('')}`).join('')}</div>`;
    } catch (err) {
      slot.innerHTML = `<div class="empty">Не удалось загрузить главы: ${esc(err.message)}</div>`;
    }
  }

  function openChapter(mdId, chapterId) {
    const slot = detail.querySelector('#md-chapters');
    const items = slot?._items || [];
    const index = items.findIndex((item) => item.id === chapterId);
    if (index < 0) return;
    const title = detail.querySelector('.md-info h2')?.textContent || 'Манга';
    setReaderQueue(mdId, title, items, index);
    if (currentShikiId) setLastRead(currentShikiId, { mdId, chapterId, label: items[index].label });
    location.hash = `#/reader/${encodeURIComponent(mdId)}/${encodeURIComponent(chapterId)}`;
  }

  // ---------- События ----------
  form.onsubmit = (event) => { event.preventDefault(); online.hidden = true; loadCatalog(); };

  root.addEventListener('click', async (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.hasAttribute('data-more')) { page += 1; await loadCatalog({ append: true }); return; }
    if (button.hasAttribute('data-online-retry')) { await loadOnline(form.elements.query.value.trim()); return; }
    if (button.hasAttribute('data-mangalib')) {
      window.api.openWeb('https://mangalib.me/ru/manga/list?q=' + encodeURIComponent(form.elements.query.value.trim() || ''), 'MangaLib');
      return;
    }
    if (button.hasAttribute('data-online-search')) { await loadOnline(form.elements.query.value.trim()); return; }
    if (button.dataset.manga) { openShikimoriDetail(button); return; }
    if (button.dataset.about) { window.api.openExternal('https://shikimori.io/mangas/' + button.dataset.about); return; }
    if (button.dataset.readUrl) { window.api.openExternal(button.dataset.readUrl); return; }
    if (button.dataset.findOnline !== undefined && !button.dataset.pickMd) { await findOnline(); return; }
    if (button.dataset.pickMd) {
      currentMdId = button.dataset.pickMd;
      links[String(currentShikiId)] = currentMdId;
      writeJson(LINK_KEY, links);
      await loadChapters(currentMdId);
      return;
    }
    if (button.dataset.continue) {
      const [mdId, chapterId] = button.dataset.continue.split('/');
      location.hash = `#/reader/${encodeURIComponent(mdId)}/${encodeURIComponent(chapterId)}`;
      return;
    }
    if (button.dataset.md) {
      const manga = await mangaById(button.dataset.md).catch(() => null);
      if (!manga) { toast('Не удалось открыть тайтл', 'error'); return; }
      currentMdId = manga.id;
      currentShikiId = 0;
      online.hidden = true;
      detail.hidden = false;
      detail.innerHTML = detailHead(manga) + '<div id="md-chapters" class="md-chapters"></div>';
      hydrateCovers(detail);
      loadChapters(manga.id);
      detail.scrollIntoView({ block: 'start' });
      return;
    }
    if (button.dataset.chapter) {
      if (!currentMdId) { toast('Открой тайтл заново', 'error'); return; }
      openChapter(currentMdId, button.dataset.chapter);
      return;
    }
    const volume = button.dataset.volume;
    if (!hokusaiVolumes.includes(volume)) return;
    if (window.api.downloadManga) {
      button.disabled = true;
      try { if (await window.api.downloadManga(volume)) toast('PDF сохранён', 'ok'); }
      catch (err) { toast('Не удалось скачать том: ' + err.message, 'error'); }
      finally { button.disabled = false; }
      return;
    }
    const archive = 'hokusaimanga' + volume;
    window.api.openExternal('https://archive.org/download/' + archive + '/' + archive + '.pdf');
  });

  loadCatalog();
}
