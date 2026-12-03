// НОВЫЙ ФАЙЛ В 1.1 (02.11.2026): импорт из MyAnimeList (XML) и AniList
// ============================================================
//  ИМПОРТ СПИСКОВ ИЗ ДРУГИХ ПРОГРАММ.
//
//  Все форматы сводятся к одному виду:
//    { malId, status, episodes, score, updatedAt }
//  id на Shikimori совпадает с id на MyAnimeList, поэтому дальше
//  подробности тайтлов берём с Shikimori (getAnimesByIds).
//
//  Новый источник = функция, которая возвращает такой массив.
//  Добавь её сюда и кнопку в views/settings.js.
// ============================================================

import { getAnimesByIds } from './shikimori.js';
import { importRates } from '../store.js';

// ---------- MyAnimeList XML ----------
// Подходит для: MyAnimeList (Профиль → Export → Anime List, файл .xml.gz),
// Shikimori (Настройки → Список → Экспорт в XML), Kitsu, AniList-экспортёров
// и любой программы, которая умеет «экспорт в формате MAL».
const MAL_STATUS = {
  'watching': 'watching', '1': 'watching',
  'completed': 'completed', '2': 'completed',
  'on-hold': 'on_hold', 'on hold': 'on_hold', '3': 'on_hold',
  'dropped': 'dropped', '4': 'dropped',
  'plan to watch': 'planned', 'planned': 'planned', '6': 'planned',
  'rewatching': 'watching',
};

export function parseMalXml(text) {
  const doc = new DOMParser().parseFromString(text, 'text/xml');
  if (doc.querySelector('parsererror')) throw new Error('Файл не похож на XML');
  const nodes = [...doc.querySelectorAll('anime')];
  if (!nodes.length) throw new Error('В файле нет тайтлов (нужен экспорт аниме-списка в формате MyAnimeList)');
  const get = (n, tag) => n.querySelector(tag)?.textContent?.trim() || '';

  return nodes
    .map((n) => ({
      malId: Number(get(n, 'series_animedb_id')),
      status: MAL_STATUS[get(n, 'my_status').toLowerCase()] || 'planned',
      episodes: Number(get(n, 'my_watched_episodes')) || 0,
      score: Number(get(n, 'my_score')) || 0,
      updatedAt: null,
    }))
    .filter((r) => r.malId > 0);
}

// ---------- AniList по нику ----------
const ANILIST_STATUS = {
  CURRENT: 'watching', REPEATING: 'watching', COMPLETED: 'completed',
  PAUSED: 'on_hold', DROPPED: 'dropped', PLANNING: 'planned',
};

export async function fetchAniList(userName) {
  const data = await window.api.anilist(`
    query ($name: String) {
      MediaListCollection(userName: $name, type: ANIME) {
        lists { entries { status progress score(format: POINT_10) updatedAt media { idMal } } }
      }
    }`, { name: userName });
  const entries = (data?.MediaListCollection?.lists || []).flatMap((l) => l.entries || []);
  const withMal = entries.filter((x) => x.media?.idMal);
  return {
    noMal: entries.length - withMal.length, // тайтлы, которых нет на MAL/Shikimori
    rates: withMal.map((x) => ({
      malId: x.media.idMal,
      status: ANILIST_STATUS[x.status] || 'planned',
      episodes: x.progress || 0,
      score: x.score || 0,
      updatedAt: x.updatedAt ? new Date(x.updatedAt * 1000).toISOString() : null,
    })),
  };
}

// ---------- Общий шаг: подтянуть тайтлы с Shikimori и записать ----------
// mode: 'overwrite' или 'skip' (см. importRates в store.js)
// Id MyAnimeList и Shikimori обычно совпадают, но не всегда — сверяем по полю
// malId из Shikimori: если оно не совпало, тайтл считаем ненайденным, чтобы
// не записать чужую запись.
export async function applyImport(rates, { mode = 'overwrite', onProgress = () => {} } = {}) {
  const byMal = new Map(rates.map((r) => [Number(r.malId), r]));
  const animes = await getAnimesByIds([...byMal.keys()], onProgress);

  const ready = [];
  const used = new Set();
  for (const a of animes) {
    const malId = Number(a.malId);
    const r = byMal.get(malId) || (!malId ? byMal.get(Number(a.id)) : undefined);
    if (!r || used.has(r.malId)) continue;
    used.add(r.malId);
    ready.push({ anime: a, status: r.status, episodes: r.episodes, score: r.score, updatedAt: r.updatedAt || undefined });
  }
  const { added, skipped } = importRates(ready, mode);
  return { added, skipped, notFound: byMal.size - used.size };
}

// ---------- Anixart (экспорт закладок) ----------
// Anixart: Профиль → Настройки → Управление данными → Экспорт закладок.
// Файлы, которые реально отдаёт Anixart (проверено на 25.11.2026):
//   .txt  — строки вида: 1 / "Название тайтла"
//   .csv  — таблица: #,"Название" (иногда с колонками статуса/оценки)
// То есть в экспорте может не быть статусов и оценок — тогда все тайтлы
// попадают в «В планах», а статусы можно расставить в приложении.
const ANIXART_STATUS = {
  'Просмотрено': 'completed',
  'В планах': 'planned',
  'Смотрю': 'watching',
  'Брошено': 'dropped',
  'Пересматриваю': 'watching',
  'Отложено': 'on_hold',
};

const ANIXART_SCORE = {
  'Не оценено': 0,
  '0 из 5': 1,
  '1 из 5': 2,
  '2 из 5': 4,
  '3 из 5': 5,
  '4 из 5': 7,
  '5 из 5': 10,
};

function scoreFromStars(value) {
  const stars = Number(value);
  if (!Number.isFinite(stars) || stars <= 0) return 0;
  return Math.max(1, Math.min(10, Math.round(stars * 2)));
}

function cleanTitle(value) {
  return String(value || '')
    .replace(/^\uFEFF/, '')
    .replace(/^"|"$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeAnixartJson(list) {
  return list.map((item) => {
    if (!item || typeof item !== 'object') return null;
    const anime = item.anime || item.release || item;
    const title = cleanTitle(anime.name || anime.title || anime.rus_name || anime.russian || '');
    if (!title) return null;
    const rawStatus = String(item.status ?? anime.status ?? '').trim();
    const status = ANIXART_STATUS[rawStatus] || rawStatus.toLowerCase().replace(/\s+/g, '_');
    const allowed = new Set(['watching', 'completed', 'planned', 'dropped', 'on_hold']);
    const score = item.score ?? item.rating ?? anime.score ?? 0;
    return {
      title,
      status: allowed.has(status) ? status : 'planned',
      score: typeof score === 'string' ? (ANIXART_SCORE[score] ?? scoreFromStars(score)) : scoreFromStars(score),
      episodes: Number(item.episodes ?? item.watched_episodes ?? item.progress ?? item.episodes_watched) || 0,
    };
  }).filter(Boolean);
}

// Разбор CSV с кавычками (названия могут содержать запятые и кавычки)
function parseCsvRows(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      row.push(field); field = '';
    } else if (char === '\n') {
      row.push(field); field = '';
      rows.push(row); row = [];
    } else if (char === '\r') {
      // пропускаем
    } else {
      field += char;
    }
  }
  row.push(field);
  rows.push(row);
  return rows.map((cells) => cells.map(cleanTitle)).filter((cells) => cells.some(Boolean));
}

function parseAnixartCsv(text) {
  const rows = parseCsvRows(text);
  if (!rows.length) return [];
  const header = rows[0].map((cell) => cell.toLowerCase());
  const isHeader = header.some((cell) => /назван|наименован|name|title|аниме/.test(cell));
  const cols = {
    title: header.findIndex((cell) => /русск.*назван|назван|наименован|name|title|аниме/.test(cell)),
    status: header.findIndex((cell) => /статус|status/.test(cell)),
    score: header.findIndex((cell) => /оценк|рейтинг|score|rating/.test(cell)),
    episodes: header.findIndex((cell) => /просмотр|сери|эпизод|episode|watched/.test(cell)),
  };
  const body = isHeader ? rows.slice(1) : rows;
  const entries = [];
  for (const cells of body) {
    let titleIndex = cols.title;
    if (titleIndex < 0) {
      // нет заголовка: название — самая длинная текстовая ячейка (обычно вторая)
      titleIndex = cells.reduce((best, cell, index) => (/[A-Za-zА-Яа-я]/.test(cell) && cell.length > (cells[best]?.length || 0) ? index : best), 0);
    }
    const title = cleanTitle(cells[titleIndex]);
    if (!title || /^#?$/i.test(title) || /^\d+$/.test(title)) continue;
    const statusText = cols.status >= 0 ? cells[cols.status] : '';
    const scoreText = cols.score >= 0 ? cells[cols.score] : '';
    const episodesText = cols.episodes >= 0 ? cells[cols.episodes] : '';
    entries.push({
      title,
      status: ANIXART_STATUS[statusText] || 'planned',
      score: ANIXART_SCORE[scoreText] ?? scoreFromStars(scoreText),
      episodes: Number(episodesText) || 0,
    });
  }
  return entries;
}

export function parseAnixartBookmarks(text) {
  const raw = String(text || '').replace(/^\uFEFF/, '');
  const trimmed = raw.trim();
  if (!trimmed) throw new Error('Файл пустой');

  // JSON-экспорт (некоторые версии)
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    let data;
    try { data = JSON.parse(trimmed); } catch { throw new Error('Не удалось прочитать JSON-экспорт'); }
    const list = Array.isArray(data) ? data : (data.bookmarks || data.list || data.items || data.data || []);
    const entries = Array.isArray(list) ? normalizeAnixartJson(list) : [];
    if (!entries.length) throw new Error('В JSON не нашлось закладок Anixart');
    return entries;
  }

  // CSV-таблица: есть запятые и/или заголовок «#,Русское название»
  const firstLine = trimmed.split(/\r?\n/)[0] || '';
  if (firstLine.includes(',') || /русск.*назван|^#\s*,/i.test(firstLine)) {
    const entries = parseAnixartCsv(trimmed);
    if (entries.length) return entries;
  }

  // Классический TXT: 1 / "Название"  (полей статуса может не быть)
  const lines = raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const entries = [];
  for (const line of lines) {
    const parts = line.split('/').map((part) => part.trim()).filter(Boolean);
    if (!parts.length) continue;
    const quoted = line.match(/"([^"]+)"/);
    let title = quoted ? cleanTitle(quoted[1]) : '';
    if (!title) {
      // без кавычек: второй сегмент, если это не число
      if (parts.length >= 2 && !/^\d+$/.test(parts[1])) title = cleanTitle(parts[1]);
      else if (parts.length === 1) title = cleanTitle(parts[0]);
    }
    if (!title || /^\d+$/.test(title)) continue;
    const statusText = parts.find((part) => ANIXART_STATUS[part]) || '';
    const scoreText = parts.find((part) => ANIXART_SCORE[part] !== undefined) || '';
    entries.push({
      title,
      status: ANIXART_STATUS[statusText] || 'planned',
      score: ANIXART_SCORE[scoreText] ?? 0,
      episodes: 0,
    });
  }
  if (!entries.length) {
    throw new Error('Не нашли закладок — нужен файл экспорта Anixart (Anixart_Bookmarks.txt или .csv)');
  }
  return entries;
}

// ДОБАВЛЕНО В 1.8.9: пакетный поиск — один запрос GraphQL на несколько названий.
// Иначе 97 отдельных запросов упираются в лимит Shikimori и импорт даёт 0.
const ANIXART_FIELDS = 'id name russian kind episodes status airedOn { year } poster { mainUrl previewUrl }';

async function searchTitlesBatch(titles) {
  if (!titles.length) return [];
  const parts = titles.map((title, index) =>
    `a${index}: animes(search: ${JSON.stringify(title)}, limit: 1, order: popularity, kind: "tv,movie,ova,ona,special,tv_special") { ${ANIXART_FIELDS} }`);
  try {
    const response = await window.api.graphql(`{ ${parts.join(' ')} }`);
    const data = response?.data;
    if (!data) return titles.map(() => null);
    return titles.map((_, index) => data[`a${index}`]?.[0] || null);
  } catch {
    return titles.map(() => null);
  }
}

export async function importAnixart(entries, { mode = 'skip', onProgress = () => {}, defaultStatus = '' } = {}) {
  const unique = [...new Map(entries.map((entry) => [entry.title.toLowerCase(), entry])).values()];
  const ready = [];
  const failed = [];
  let done = 0;
  const chunkSize = 10;

  const applyMatch = (entry, anime) => {
    if (!anime) {
      failed.push(entry.title);
    } else {
      if (!anime.poster?.mainUrl && anime.poster?.previewUrl) {
        anime.poster = { ...anime.poster, mainUrl: anime.poster.previewUrl };
      }
      const status = defaultStatus || entry.status;
      const episodes = status === 'completed'
        ? (Number(anime.episodes) || entry.episodes || 0)
        : (entry.episodes || 0);
      ready.push({ anime, status, episodes, score: entry.score || 0 });
    }
    done += 1;
    onProgress(done, unique.length);
  };

  // Основной проход: пачки по 10 названий в одном запросе
  for (let i = 0; i < unique.length; i += chunkSize) {
    const chunk = unique.slice(i, i + chunkSize);
    const matches = await searchTitlesBatch(chunk.map((entry) => entry.title));
    chunk.forEach((entry, index) => applyMatch(entry, matches[index]));
    // пауза между пакетами — щадим лимиты Shikimori
    await new Promise((resolve) => setTimeout(resolve, 300));
  }

  // Если пакетный запрос не смог (сеть/лимит) — добор по одному, но не больше 40
  if (failed.length && failed.length <= 40) {
    const retry = failed.splice(0, failed.length);
    for (const title of retry) {
      const entry = unique.find((item) => item.title === title) || { title, status: 'planned', score: 0, episodes: 0 };
      let anime = null;
      try {
        const matches = await searchForMatch(title, 1);
        anime = matches[0] || null;
      } catch {
        anime = null;
      }
      if (anime) {
        if (!anime.poster?.mainUrl && anime.poster?.previewUrl) {
          anime.poster = { ...anime.poster, mainUrl: anime.poster.previewUrl };
        }
        const status = defaultStatus || entry.status;
        const episodes = status === 'completed'
          ? (Number(anime.episodes) || entry.episodes || 0)
          : (entry.episodes || 0);
        ready.push({ anime, status, episodes, score: entry.score || 0 });
      } else {
        failed.push(title);
      }
      await new Promise((resolve) => setTimeout(resolve, 700));
    }
  }

  const { added, skipped } = importRates(ready, mode);
  return { added, skipped, notFound: failed.length, failed: failed.slice(0, 10) };
}