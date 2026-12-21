// ============================================================
//  AniLibria / AniLiberty — публичный API v1 (anilibria.top/api/v1).
//  ДОБАВЛЕНО В 1.8.3, доработано в 1.8.4: таймауты, ручной поиск,
//  аккуратный подбор релиза (точное совпадение названия важнее).
// ============================================================

const TIMEOUT_MS = 12000;

function withTimeout(promise, ms = TIMEOUT_MS) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('AniLibria не отвечает')), ms)),
  ]);
}

async function request(path) {
  if (window.api?.anilibriaRequest) return withTimeout(window.api.anilibriaRequest(path));
  const res = await withTimeout(fetch('https://anilibria.top/api/v1' + path, { headers: { Accept: 'application/json' } }));
  if (!res.ok) throw new Error('AniLibria ' + res.status);
  return res.json();
}

const normalize = (value) => String(value || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

function rowsOf(data) {
  return Array.isArray(data) ? data : (data?.data || []);
}

// Ручной поиск релизов (для кнопки «Другой релиз»).
export async function searchReleases(query, { limit = 12 } = {}) {
  if (!String(query || '').trim()) return [];
  const rows = rowsOf(await request('/app/search/releases?query=' + encodeURIComponent(String(query).trim())));
  return rows.slice(0, limit);
}

// Автоподбор релиза по названиям Shikimori. Запросы идут параллельно,
// точное совпадение названия важнее частичного (чтобы «Врата Штейна»
// не превращались в «Врата Штейна 0»).
export async function findRelease(names, shikimoriId) {
  const unique = [...new Set(names.map((name) => String(name || '').trim()).filter(Boolean))];
  if (!unique.length) return null;
  const wanted = unique.map(normalize).filter(Boolean);
  const settled = await Promise.allSettled(unique.map((query) => searchReleases(query, { limit: 15 })));
  const byId = new Map();
  for (const result of settled) {
    if (result.status !== 'fulfilled') continue;
    for (const release of result.value) byId.set(String(release.id), release);
  }

  // ДОБАВЛЕНО В 1.8.7: сначала ищем точное совпадение по id Shikimori —
  // это надёжнее названий (у озвучек бывают другие варианты имён).
  if (shikimoriId) {
    for (const release of byId.values()) {
      if (String(release.shikimori?.id) === String(shikimoriId)) return release;
    }
  }

  let best = null;
  for (const release of byId.values()) {
    const aliases = [release.name?.main, release.name?.english, release.name?.alternative]
      .filter(Boolean).map(normalize).filter(Boolean);
    let score = 0;
    let diff = Infinity;
    for (const want of wanted) {
      for (const alias of aliases) {
        let localScore = 0;
        if (alias === want) localScore = 3;
        else if (alias.includes(want) || want.includes(alias)) localScore = 2;
        if (localScore > score) {
          score = localScore;
          diff = Math.abs(alias.length - want.length);
        } else if (localScore === score && localScore > 0) {
          diff = Math.min(diff, Math.abs(alias.length - want.length));
        }
      }
    }
    if (score === 0) continue;
    if (!best || score > best.score || (score === best.score && diff < best.diff)) {
      best = { release, score, diff };
    }
  }
  return best?.release || null;
}

// Серии релиза (с HLS и таймингами опенинга/эндинга).
export async function releaseEpisodes(releaseId) {
  const data = await request(`/anime/releases/${releaseId}?include=episodes`);
  return Array.isArray(data.episodes) ? data.episodes : [];
}

export function releaseTitle(release) {
  return release?.name?.main || release?.name?.english || release?.alias || 'Без названия';
}

// Страница релиза на сайте AniLibria (запасной вариант, если плеер не может).
export function releasePageUrl(release) {
  if (!release?.alias) return 'https://aniliberty.top/';
  return 'https://aniliberty.top/anime/releases/release/' + release.alias + '/episodes';
}

// AniLibria иногда добавляет рекламные сегменты по параметру isWithVideoAds.
function cleanHls(url) {
  if (!url) return '';
  return String(url)
    .replace(/([?&])isWithVideoAds=1/g, '$1isWithVideoAds=0')
    .replace(/([?&])isWithVideoAdsAlways=1/g, '$1isWithVideoAdsAlways=0');
}

// Качества (сначала лучшее).
export function episodeQualities(episode) {
  const rows = [];
  for (const [key, label] of [['hls_1080', '1080p'], ['hls_720', '720p'], ['hls_480', '480p']]) {
    if (episode?.[key]) rows.push({ label, url: cleanHls(episode[key]) });
  }
  return rows;
}

export function episodeOpening(episode) {
  const numberLike = (v) => typeof v === 'number' || (typeof v === 'string' && v.trim() !== '');
  if (!numberLike(episode?.opening?.start) || !numberLike(episode?.opening?.stop)) return null;
  const start = Number(episode?.opening?.start);
  const stop = Number(episode?.opening?.stop);
  if (!Number.isFinite(start) || !Number.isFinite(stop) || start < 0 || stop <= start) return null;
  return { start, stop };
}

export function episodeLabel(episode) {
  return episode?.name || ('Серия ' + (episode?.ordinal || '?'));
}
