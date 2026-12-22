// ============================================================
//  Kodik: поиск озвучек и серий по id Shikimori.
//  Сам запрос уходит через главный процесс (window.api.kodikSearch),
//  здесь — приведение ответа к удобному виду.
//
//  Токен API вводится в «Настройках». Он выдаётся владельцам сайтов:
//  support@kodikres.com (или переменная окружения KODIK_TOKEN).
// ============================================================

// Keep the HTTPS player URL supplied by the provider. Only path-only links
// need a base; never try different domains after a refusal.
const PLAYER_HOST = 'kodikplayer.com';
const PLAYER_HOSTS = /^(?:[a-z0-9-]+\.)*(?:kodikplayer\.com|kodik\.info|kodik\.biz)$/i;

export function playerUrl(link) {
  if (typeof link !== 'string') return '';
  const raw = link.trim();
  if (!raw || /[\\\u0000-\u0020]/.test(raw)) return '';
  try {
    const u = raw.startsWith('/') ? new URL(raw, 'https://' + PLAYER_HOST) : new URL(raw);
    if (u.protocol !== 'https:' || !PLAYER_HOSTS.test(u.hostname) || u.username || u.password || u.port) return '';
    return u.href;
  } catch { return ''; }
}

// Classify only explicit evidence. A failed connection isn't a regional ban.
export function failureKind(error) {
  const message = String(error?.message || error || '');
  if (/(?:\b451\b|unavailable for legal reasons|geo.?blocked|недоступно в .*стране|запрещено к просмотру в .*стране)/i.test(message)) return 'restricted';
  if (/\b(?:401|403)\b|forbidden|отказано в доступе/i.test(message)) return 'denied';
  if (/timeout|timed out|время ожидания|тайм.?аут|network|fetch failed|failed to fetch|ENOTFOUND|EAI_AGAIN|ERR_(?:NAME|CONNECTION|INTERNET)|UnknownHost|Unable to resolve host|connection|\b(?:408|429|50[0234])\b/i.test(message)) return 'network';
  return 'unknown';
}

export async function within(promise, ms = 20000) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), ms);
    })]);
  } finally { clearTimeout(timer); }
}

// Загрузить все озвучки тайтла. animeId — id на Shikimori,
// title — запасной вариант для своих записей и тайтлов без привязки.
export async function loadKodik(animeId, token, title = '') {
  const numeric = Number(animeId);
  const hasId = Number.isFinite(numeric) && numeric > 0;

  const search = async (params) => {
    const data = await window.api.kodikSearch(params);
    return normalize(data?.results || [], params.shikimoriId);
  };

  let results = await search({
    token,
    shikimoriId: hasId ? animeId : null,
    title: hasId ? '' : title,
  });

  // По id ничего не нашлось — пробуем по названию
  if (!results.length && hasId && title) {
    results = await search({ token, title });
  }
  return results;
}

// Electron заворачивает ошибки IPC в «Error invoking remote method ...».
// Оставляем только человеческий текст.
export function kodikError(err) {
  return String(err?.message || err || '').replace(
    /^Error invoking remote method '[^']+': Error: /,
    ''
  );
}

// ------------------------------------------------------------
//  Ответ Kodik → список озвучек:
//  [{ id, title, type, quality, episodes: [{ season, episode, link }] }]
//  Одна озвучка может прийти несколькими объектами (разные сезоны),
//  поэтому склеиваем их по id перевода.
// ------------------------------------------------------------
export function normalize(results, queriedTitleId = null) {
  const byTranslation = new Map();

  for (const item of results) {
    if (!item || !item.link) continue;

    const tr = item.translation || {};
    const key = String(tr.id ?? `${tr.title || ''}:${tr.type || ''}`);
    let t = byTranslation.get(key);

    if (!t) {
      t = {
        id: tr.id ?? null,
        title: tr.title || 'Без названия',
        type: tr.type === 'subtitles' ? 'subtitles' : 'voice',
        quality: '',
        episodes: new Map(),
      };
      byTranslation.set(key, t);
    }

    if (qualityRank(item.quality) > qualityRank(t.quality)) t.quality = item.quality || '';

    const seasons = item.seasons && typeof item.seasons === 'object' ? item.seasons : {};
    let added = 0;

    for (const [seasonKey, season] of Object.entries(seasons)) {
      const seasonNum = /^\d+$/.test(seasonKey) ? Number(seasonKey) : 1;
      const eps = season?.episodes && typeof season.episodes === 'object' ? season.episodes : {};

      for (const [epKey, ep] of Object.entries(eps)) {
        const episodeNum = Number(epKey) || 1;
        const id = `${seasonNum}:${episodeNum}`;
        if (!t.episodes.has(id)) {
          t.episodes.set(id, {
            season: seasonNum,
            episode: episodeNum,
            cueTitleId: queriedTitleId != null && String(item.shikimori_id) === String(queriedTitleId) && /^\d+$/.test(seasonKey) && /^\d+$/.test(epKey) ? String(item.shikimori_id || '') : '',
            link: playerUrl(ep?.link),
            title: ep?.title || '',
          });
          added++;
        }
      }

      // Сезон без разбивки на серии — даём одну ссылку на сезон
      if (!Object.keys(eps).length && season?.link) {
        const id = `${seasonNum}:1`;
        if (!t.episodes.has(id)) {
          t.episodes.set(id, {
            season: seasonNum,
            episode: 1,
            link: playerUrl(season.link),
            title: '',
          });
          added++;
        }
      }
    }

    // Фильм или одиночная серия — у объекта нет seasons
    if (!added && item.link) {
      const id = '1:1';
      if (!t.episodes.has(id)) {
        t.episodes.set(id, {
          season: 1,
          episode: 1,
          link: playerUrl(item.link),
          title: '',
        });
      }
    }
  }

  const translations = [...byTranslation.values()]
    .map((t) => ({
      ...t,
      episodes: [...t.episodes.values()]
        .filter((e) => e.link)
        .sort((a, b) => a.season - b.season || a.episode - b.episode),
    }))
    .filter((t) => t.episodes.length);

  // Сначала озвучки (их просил пользователь), потом субтитры.
  // Внутри группы — где больше серий, потом по алфавиту.
  translations.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'voice' ? -1 : 1;
    if (b.episodes.length !== a.episodes.length) return b.episodes.length - a.episodes.length;
    return a.title.localeCompare(b.title, 'ru');
  });

  return translations;
}

function qualityRank(quality) {
  const m = String(quality || '').match(/(\d{3,4})/);
  return m ? Number(m[1]) : 0;
}
