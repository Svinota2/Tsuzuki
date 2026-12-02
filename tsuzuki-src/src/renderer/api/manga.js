// ============================================================
//  Манга: клиент публичного API MangaDex.
//  ДОБАВЛЕНО В 1.8.0 — онлайн-каталог и читалка (как в MangaLib:
//  поиск → список глав → чтение внутри приложения).
//
//  Запросы идут через main-процесс (IPC manga:request) на ПК и через
//  NativeBridge на Android — так обходим CORS и ставим свой User-Agent.
// ============================================================

// Разрешённые рейтинги: без взрослого контента по умолчанию.
function contentRatings(adult) {
  return adult
    ? ['safe', 'suggestive', 'erotica', 'pornographic']
    : ['safe', 'suggestive'];
}

async function request(path) {
  if (!window.api?.mangaRequest) throw new Error('Онлайн-манга доступна только в приложении');
  return window.api.mangaRequest(path);
}

function coverFile(manga) {
  const rel = (manga.relationships || []).find((r) => r.type === 'cover_art');
  return rel?.attributes?.fileName || '';
}

export function coverUrl(manga, size = 512) {
  const file = coverFile(manga);
  if (!file) return '';
  return `https://uploads.mangadex.org/covers/${manga.id}/${file}.${size}.jpg`;
}

function titleFrom(attributes) {
  const t = attributes?.title || {};
  return t.ru || t.en || t['ja-ro'] || t.ja || Object.values(t)[0] || 'Без названия';
}

function descriptionFrom(attributes) {
  const d = attributes?.description || {};
  return (d.ru || d.en || '').replace(/\[[^\]]*\]/g, '').trim();
}

function normalizeManga(manga) {
  const a = manga.attributes || {};
  const alt = (a.altTitles || []).flatMap((x) => Object.values(x)).filter(Boolean);
  return {
    id: manga.id,
    title: titleFrom(a),
    altTitles: alt.slice(0, 8),
    description: descriptionFrom(a),
    year: a.year || null,
    status: a.status || '',
    tags: (a.tags || []).map((tag) => tag.attributes?.name?.ru || tag.attributes?.name?.en || '').filter(Boolean).slice(0, 8),
    cover: coverUrl(manga),
    lastChapter: a.lastChapter || '',
    lastVolume: a.lastVolume || '',
    availableLanguages: a.availableTranslatedLanguages || [],
  };
}

export function normalizeChapter(ch) {
  const a = ch.attributes || {};
  const group = (ch.relationships || []).find((r) => r.type === 'scanlation_group');
  return {
    id: ch.id,
    volume: a.volume || '',
    chapter: a.chapter || '',
    title: a.title || '',
    pages: a.pages || 0,
    lang: a.translatedLanguage || '',
    group: group?.attributes?.name || '',
    publishAt: a.publishAt || '',
    externalUrl: a.externalUrl || '',
  };
}

// Поиск тайтлов. Пустой запрос — популярное (по рейтингу).
export async function searchManga(query, { adult = false, limit = 20 } = {}) {
  const params = new URLSearchParams();
  if (query) params.set('title', query);
  params.set('limit', String(limit));
  params.append('includes[]', 'cover_art');
  params.set('order[relevance]', 'desc');
  if (!query) params.set('order[followedCount]', 'desc');
  for (const rating of contentRatings(adult)) params.append('contentRating[]', rating);
  const data = await request('/manga?' + params.toString());
  return (data.data || []).map(normalizeManga);
}

// Один тайтл по id.
export async function mangaById(id) {
  const params = new URLSearchParams();
  params.append('includes[]', 'cover_art');
  const data = await request(`/manga/${encodeURIComponent(id)}?` + params.toString());
  return data.data ? normalizeManga(data.data) : null;
}

// Главы тайтла на выбранном языке (ru; если пусто — вызывающий код может
// запросить en сам).
export async function mangaFeed(id, lang = 'ru', { limit = 500 } = {}) {
  const params = new URLSearchParams();
  params.append('translatedLanguage[]', lang);
  params.set('order[volume]', 'asc');
  params.set('order[chapter]', 'asc');
  params.set('limit', String(limit));
  params.append('includes[]', 'scanlation_group');
  const data = await request(`/manga/${encodeURIComponent(id)}/feed?` + params.toString());
  return (data.data || [])
    .map(normalizeChapter)
    .filter((ch) => ch.pages > 0 || ch.externalUrl);
}

// Страницы главы: baseUrl + hash + имена файлов.
export async function chapterPages(chapterId, { dataSaver = false } = {}) {
  const data = await request(`/at-home/server/${encodeURIComponent(chapterId)}`);
  const base = data.baseUrl;
  const hash = data.chapter?.hash;
  const files = dataSaver ? data.chapter?.dataSaver : data.chapter?.data;
  if (!base || !hash || !Array.isArray(files) || !files.length) return [];
  const dir = dataSaver ? 'data-saver' : 'data';
  return files.map((file) => `${base}/${dir}/${hash}/${file}`);
}

// Поиск по русскому и английскому названию: возвращает объединённый список.
export async function findMangaMatches(names, { adult = false } = {}) {
  const seen = new Map();
  for (const name of names.map((n) => String(n || '').trim()).filter(Boolean)) {
    try {
      for (const item of await searchManga(name, { adult, limit: 10 })) {
        if (!seen.has(item.id)) seen.set(item.id, item);
      }
    } catch {
      // один из языков мог не найтись — продолжаем
    }
    if (seen.size >= 10) break;
  }
  return [...seen.values()];
}
