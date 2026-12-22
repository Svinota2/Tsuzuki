// The Android transport rejects before giving the caller an HTTP response.
// Only match specific transport signatures; do not infer "network" from a
// GraphQL message, HTTP status, TLS failure or an arbitrary response body.
export function isConnectionReset(err) {
  if (err?.code === 'SHIKI_CONNECTION_RESET') return true;
  if (err?.code === 'GRAPHQL_RESPONSE_ERROR') return false;
  const message = String(err?.message || '').replace(/^Error invoking remote method 'shiki:graphql': (?:Error: )?/, '');
  return /^(?:Нет соединения: )?(?:Connection reset(?: by peer)?|(?:read )?ECONNRESET|net::ERR_CONNECTION_RESET)$/i.test(message);
}

// Only used with the hard-coded anonymous read queries in api/shikimori.js;
// stored state, account changes, playback and REST calls never go through it.
export async function readGraphql(query, request, wait) {
  if (!/^\s*\{/.test(query)) return request(query);
  try { return await request(query); }
  catch (err) {
    if (!isConnectionReset(err)) throw err;
    await wait(450);
    try { return await request(query); }
    catch (retry) {
      if (!isConnectionReset(retry)) throw retry;
      const failure = new Error('Соединение с каталогом Shikimori прервалось.');
      failure.code = 'SHIKI_CONNECTION_RESET';
      throw failure;
    }
  }
}

const CACHE_KEY = 'tsuzuki.catalog.public-cards.v1';
export const MAX_AGE = 24 * 60 * 60 * 1000;
const LIMIT = 50;
function cards(rows) {
  if (!Array.isArray(rows) || rows.length > LIMIT) return [];
  return rows.filter(x => x && /^\d{1,12}$/.test(String(x.id))).map(x => ({
    id: String(x.id), name: String(x.name || '').slice(0,240), russian: String(x.russian || '').slice(0,240),
    kind: String(x.kind || '').slice(0,30), status: String(x.status || '').slice(0,30),
    rating: String(x.rating || '').slice(0,15), score: Number(x.score) || 0,
    episodes: Number(x.episodes) || 0, episodesAired: Number(x.episodesAired) || 0,
    franchise: String(x.franchise || '').slice(0,100), airedOn: {year: Number(x.airedOn?.year) || 0},
    poster: { mainUrl: /^https:\/\//.test(x.poster?.mainUrl) ? String(x.poster.mainUrl).slice(0,1000) : '', previewUrl: /^https:\/\//.test(x.poster?.previewUrl) ? String(x.poster.previewUrl).slice(0,1000) : '' },
    scoresStats: [{count: (Array.isArray(x.scoresStats) ? x.scoresStats : []).reduce((n,s) => n + (Number(s?.count)||0),0)}]
  }));
}
// Store only one first page of the public, censored catalog. Do not retain
// searches, filters, library state, sessions, signed media or video links.
export function regularCatalogKey(query, censored) {
  if (!censored || query.page !== 1 || ['search','kind','status','genre','year','season','rating'].some(k=>query[k])) return '';
  return String(query.order || 'default');
}
export function saveCatalog(key, rows, at=Date.now()) {
  if (!key) return;
  try {
    const clean = cards(rows);
    if (!clean.length) { localStorage.removeItem(CACHE_KEY); return; }
    localStorage.setItem(CACHE_KEY, JSON.stringify({key, at, rows:clean}));
  } catch { /* storage disabled or quota reached; do not interrupt live results */ }
}
export function cachedCatalog(key, now=Date.now()) {
  if (!key) return null;
  try {
    const v = JSON.parse(localStorage.getItem(CACHE_KEY));
    if (v?.key !== key || !Number.isFinite(v.at) || v.at > now || now-v.at >= MAX_AGE) return null;
    const rows = cards(v.rows);
    return rows.length ? {at:v.at, rows} : null;
  } catch { return null; }
}
