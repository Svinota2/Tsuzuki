import narutoGraph from './naruto-public-graph.js';
import snapshot from './shiki-snapshot.js';
import { isBlocked } from './blocklist.js';
// ============================================================
//  Запросы к Shikimori (GraphQL).
//  Сами запросы уходят через главный процесс (window.api.graphql),
//  здесь только описано, ЧТО спрашивать.
//  Список всех полей: https://shikimori.io/api/doc/graphql
// ============================================================

// ------------------------------------------------------------
//  ИЗМЕНЕНО В 1.1 (02.11.2026):
//  - CARD_FIELDS: + english, rating, franchise, genres, scoresStats
//  - FULL_FIELDS: + scoresStats, statusesStats (статистика Shikimori)
//  - cleanList — убираем клипы, рекламу, промо, тайтлы без постера
//  - searchAnimes: сортировка «Лучшие», строгий поиск
//  - getFranchise — все сезоны франшизы
//  - getAnimesByIds — сведения о многих тайтлах (импорт, дозаполнение)
// ------------------------------------------------------------

import { readGraphql } from './catalog-recovery.js';
import { CONFIG } from '../config.js';
import { sleep } from '../utils.js';
import { getPrefs } from '../store.js';

// Shikimori по умолчанию скрывает 18+ (параметр censored). Показывать их
// можно включить в «Настройках» — тогда censored не передаём.
function hideAdult() {
  return CONFIG.HIDE_18_PLUS && getPrefs().showAdult !== true;
}

// Поля для карточек в каталоге (коротко, чтобы грузилось быстро).
// malId и franchise — для импорта (сверка id MAL/Shikimori) и склейки сезонов,
// scoresStats — число оценок. 18+ прячется на сервере (censored), не тут.
const CARD_FIELDS = `
  id name russian english kind status score episodes episodesAired rating franchise malId
  airedOn { year date }
  poster { mainUrl previewUrl }
  scoresStats { count }
  genres { id }
`; // ИЗМЕНЕНО В 1.5: genres { id } — для любимых жанров в «Итогах года»

// Поля для страницы аниме (подробно)
const FULL_FIELDS = `
  ${CARD_FIELDS}
  scoresStats { score count }
  statusesStats { status count }
  english japanese duration rating nextEpisodeAt origin
  releasedOn { date }
  airedOn { date year }
  genres { id russian kind }
  studios { name }
  description
  videos { url name kind }
  externalLinks { kind url }
  related {
    relationText relationKind
    manga { id name russian kind }
    anime { id name russian kind airedOn { year } poster { previewUrl } }
  }
`;

async function gql(query) {
  const res = await readGraphql(query, q => window.api.graphql(q), sleep);
  if (res.errors?.length) {
    const err = new Error(res.errors.map(e => e.message).join('; '));
    err.code = 'GRAPHQL_RESPONSE_ERROR';
    throw err;
  }
  return res.data;
}

// Собирает аргументы запроса: { search: 'наруто', page: 1 } → search: "наруто", page: 1
// Пустые значения пропускает. order — перечисление, поэтому без кавычек.
function args(obj) {
  return Object.entries(obj)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => (k === 'order' ? `${k}: ${v}` : `${k}: ${JSON.stringify(v)}`))
    .join(', ');
}

// ------------------------------------------------------------
//  Фильтр «мусора». Применяется ко всему, что приходит из каталога.
// ------------------------------------------------------------
export const votesOf = (a) => (a?.scoresStats || []).reduce((sum, x) => sum + (x.count || 0), 0);

const realPoster = u => typeof u === 'string' && u.length > 0 && !/missing/i.test(u);
function withDisplayPoster(a) {
  if (realPoster(a.poster?.mainUrl) || !realPoster(a.poster?.previewUrl)) return a;
  return {...a, poster:{...a.poster, mainUrl:a.poster.previewUrl}};
}
const hasPoster = a => realPoster(a?.poster?.mainUrl);

// Строгий поиск: оставляем только тайтлы, в названии которых есть все слова запроса
const norm = (t) => String(t || '').toLowerCase().replaceAll('ё', 'е');
function matchesAllWords(a, search) {
  const tokens = t => norm(t).match(/[\p{L}\p{N}]+/gu) || [];
  const words = tokens(search);
  if (!words.length) return false;
  const hay = norm([a.russian, a.name, a.english].join(' '));
  const parts = new Set(tokens(hay));
  // A sequel number (2 vs 20) or a short title (K, X) is a real search term.
  return words.every(w => w.length === 1 || /^\d+$/.test(w) ? parts.has(w) : hay.includes(w));
}

function cleanList(list, { kindChosen, statusChosen, order, search, allowMissingPoster = false } = {}) {
  return list.filter(a => a && !isBlocked(a.id)).map(withDisplayPoster).filter((a) => {
    if (CONFIG.STRICT_SEARCH && search?.trim() && !matchesAllWords(a, search)) return false;
    if (!allowMissingPoster && CONFIG.HIDE_NO_POSTER && !hasPoster(a)) return false;
    if (CONFIG.HIDE_ANONS && !statusChosen && a.status === 'anons') return false;
    if (CONFIG.HIDE_JUNK_KINDS && !kindChosen && CONFIG.JUNK_KINDS.includes(a.kind)) return false;
    if (order === 'top' && votesOf(a) < CONFIG.MIN_VOTES) return false;
    return true;
  });
}

const snapshotTime = Date.parse(snapshot.at);
const unavailableUntil = new Map();
let lastCatalogProblem = '';
export function retryCatalogConnection() { unavailableUntil.clear(); lastCatalogProblem=''; }
export function catalogConnectionText(error) {
  const message=String(error?.message||'');
  if (/(?:HTTP|Shikimori ответил)\s*(?:403|451)\b/i.test(message)) return 'Источник отклонил запрос каталога.';
  if (/(?:HTTP|Shikimori ответил)\s*429\b/i.test(message)) return 'Источник временно ограничил число запросов.';
  if (window.navigator?.onLine===false) return 'Устройство не подключено к интернету.';
  if (!error) return lastCatalogProblem || 'Не удалось связаться с каталогом.';
  if (error.code==='SHIKI_PUBLIC_TIMEOUT'||/timed? out/i.test(message)) return 'Каталог не ответил вовремя.';
  return 'Не удалось получить ответ от каталога.';
}
const fallbackDelay = 18000;
const fallbackError = new Error('Временно нет связи с Shikimori.');
fallbackError.code = 'SHIKI_PUBLIC_TIMEOUT';

function withinBudget(promise, ms) {
  let timer;
  return Promise.race([promise,new Promise((_,reject)=>{ timer=setTimeout(()=>reject(fallbackError),ms); })])
    .finally(()=>clearTimeout(timer));
}
function networkUnavailable(error) {
  if (['SHIKI_PUBLIC_TIMEOUT','SHIKI_CONNECTION_RESET','ERR_NETWORK','ETIMEDOUT','ECONNRESET','EAI_AGAIN','ENOTFOUND'].includes(error?.code)) return true;
  const msg=String(error?.message||'').replace(/^Error invoking remote method '[^']+': (?:Error: )?/i,'');
  return /^(?:Нет соединения: )?(?:Unable to resolve host|UnknownHost|Connection (?:timed out|reset|refused)|(?:Read |Connect )?timed out|Failed to fetch|Network(?: ?Error| is unreachable)|net::ERR_(?:NAME_NOT_RESOLVED|CONNECTION_RESET|INTERNET_DISCONNECTED|ADDRESS_UNREACHABLE|CONNECTION_REFUSED|CONNECTION_CLOSED|CONNECTION_TIMED_OUT|TIMED_OUT)|Shikimori ответил 50[234]\b)/i.test(msg);
}
// Airplane mode: immediately use bundled metadata. An online hint only
// re-enables requests; it never certifies that a remote service is reachable.
function availableNow(scope){return window.navigator?.onLine !== false && Date.now() >= (unavailableUntil.get(scope)||0);}
window.addEventListener?.('online',retryCatalogConnection);
function publicOutage(scope){if(Date.now()>=(unavailableUntil.get(scope)||0))unavailableUntil.set(scope,Date.now()+fallbackDelay);}

const safeGenres=new Map(snapshot.genres.map(([id,russian,kind])=>[String(id),{id,russian,kind}]));
const snapshotCards=snapshot.rows.map(([id,name,russian,english,kind,status,rating,score,episodes,episodesAired,franchise,date,year,poster,count,genres,malId])=>({
  id,name,russian,english,kind,status,rating,score:Number(score)||0,episodes,episodesAired,franchise,malId,
  airedOn:{year,date},poster:{mainUrl:poster || snapshot.restPosterPreviews?.[id] || "",previewUrl:snapshot.restPosterPreviews?.[id] || poster},scoresStats:[{count}],
  genres:genres.map(id=>safeGenres.get(String(id))).filter(Boolean),offline:true,
  related:[],studios:[],externalLinks:[],videos:[]
}));
const snapshotById = new Map(snapshotCards.map(x=>[x.id,x]));
function savedTitle(id) {
  if(isBlocked(id))return null;
  const a=snapshotById.get(String(id));
  if(a)return a;
  const c=snapshot.calendar.find(row=>row[0]===String(id));
  if(!c)return null;
  const [key,russian,name,kind,score,episodes,episodesAired,status,poster,,nextEpisodeAt,duration]=c;
  return {id:key,russian,name,kind,score:Number(score)||0,episodes,episodesAired,status,poster:{mainUrl:poster,previewUrl:poster},
    nextEpisodeAt,duration,offline:true,genres:[],related:[],studios:[],externalLinks:[],videos:[]};
}
function offlineSearch(params) {
  const {search,page,order,kind,status,genre,year,season,rating} = params;
  const seasonYear=year || (season ? new Date().getFullYear() : null);
  const monthRanges={winter:[1,3],spring:[4,6],summer:[7,9],fall:[10,12]};
  const initial=snapshotCards.filter(a=>{
    const month=Number(a.airedOn.date.slice(5,7));
    return !isBlocked(a.id) && (!search || matchesAllWords(a,search)) &&
      (!kind || String(kind).split(',').includes(a.kind)) && (!status || String(status).split(',').includes(a.status)) &&
      (!genre || String(genre).split(',').some(g=>a.genres.some(v=>String(v.id)===g))) &&
      (!seasonYear || Number(seasonYear)===a.airedOn.year) &&
      (!season || (monthRanges[season] && month>=monthRanges[season][0] && month<=monthRanges[season][1])) &&
      (!rating || String(rating).split(',').includes(a.rating));
  });
  const result=cleanList(initial,{kindChosen:!!kind,statusChosen:!!status,order,search,allowMissingPoster:true});
  if(['ranked','top','score'].includes(order))result.sort((a,b)=>b.score-a.score || votesOf(b)-votesOf(a));
  else if(['aired_on','released_on','recent'].includes(order))result.sort((a,b)=>b.airedOn.date.localeCompare(a.airedOn.date));
  else if (order==='name') result.sort((a,b)=>a.name.localeCompare(b.name,'en') || Number(a.id)-Number(b.id));
  const size=CONFIG.PAGE_SIZE,offset=(page-1)*size;
  const list=result.slice(offset,offset+size);
  list.rawCount=list.length;
  list.snapshotAt=snapshotTime;
  return list;
}
export function getLocalCatalog(params={}) {
  const page=Number(params.page);
  const requested=params.order || CONFIG.DEFAULT_ORDER;
  return offlineSearch({...params,page:Number.isSafeInteger(page) && page>0 ? page : 1,order:requested==='top' && params.search?.trim() ? 'popularity' : requested});
}
function bundledCalendar() {
  const today=Date.now();
  const minimum=today-6*3600000;
  const items=snapshot.calendar.filter(row=>Date.parse(row[10])>=minimum && !isBlocked(row[0]))
    .map(([id,title,name,kind,score,episodes,episodesAired,status,poster,episode,at,duration])=>({
      id,title,name,kind,score:Number(score)||0,episodes,episodesAired,status,poster,episode,at,duration
    }));
  items.snapshotAt=snapshotTime;
  return items;
}

// Read-only compatibility route on the same official service. Never retry
// access denials, rate limiting, GraphQL schema errors, or invalid results here.
let preferListRESTUntil=0;
async function animeRead(query, restPath, normalize) {
  const publicList=restPath.startsWith('/api/animes?');
  const scope=publicList?'list':restPath==='/api/genres'?'genres':'title';
  if (!availableNow(scope)) throw fallbackError;
  if (publicList && window.api?.shikiGet && Date.now()<preferListRESTUntil) {
    try {
      const result=normalize(await withinBudget(window.api.shikiGet(restPath),5000));
      if(result)return result;
      throw new Error('Неверный ответ каталога');
    } catch(e) {
      // REST was temporarily preferred after GraphQL failed. If the transport
      // now fails in the other direction, the primary may already be healthy.
      if (!networkUnavailable(e)) throw e;
      preferListRESTUntil=0;
      try { return await withinBudget(gql(query),2400); }
      catch(primary) {
        if(networkUnavailable(primary)){publicOutage(scope);lastCatalogProblem=catalogConnectionText(primary);}
        throw primary;
      }
    }
  }
  try { return await withinBudget(gql(query), 2400); }
  catch (error) {
    if (!networkUnavailable(error) || !window.api?.shikiGet) throw error;
    try {
      const result = normalize(await withinBudget(window.api.shikiGet(restPath), 5000));
      if (!result) throw new Error('Неверный ответ каталога');
      if(publicList)preferListRESTUntil=Date.now()+90000;
      return result;
    } catch (secondary) {
      if (!networkUnavailable(secondary)) throw secondary;
      lastCatalogProblem=catalogConnectionText(secondary);
    }
    publicOutage(scope);
    throw error;
  }
}
function restPoster(path) {
  if (typeof path !== 'string' || !path.startsWith('/system/animes/') || path.includes('\\')) return '';
  const url = new URL(path, SHIKI_HOST);
  return url.origin === SHIKI_HOST && url.pathname.startsWith('/system/animes/') ? url.href : '';
}
const firstText = value => String((Array.isArray(value) ? value.find(x => typeof x === 'string' && x) : value) || '');
function restAnime(item) {
  if (!item || !/^\d{1,12}$/.test(String(item.id)) || !(item.name || item.russian)) return null;
  const date = String(item.aired_on || '');
  const year = /^\d{4}/.test(date) ? Number(date.slice(0, 4)) : null;
  const previewUrl = restPoster(item.image?.preview);
  const mappedMalId = Number(snapshotById.get(String(item.id))?.malId);
  return {
    // REST has no MAL cross-reference. Never infer MAL from the Shikimori ID.
    ...(Number.isSafeInteger(mappedMalId) && mappedMalId > 0 ? { malId: mappedMalId } : {}),
    id: String(item.id), name: firstText(item.name), russian: firstText(item.russian),
    english: firstText(item.english), japanese: firstText(item.japanese),
    kind: item.kind, status: item.status, rating: item.rating, score: Number(item.score) || 0,
    episodes: Number(item.episodes) || 0, episodesAired: Number(item.episodes_aired) || 0,
    airedOn: { year, date }, poster: { mainUrl: restPoster(item.image?.original) || previewUrl, previewUrl },
    duration: Number(item.duration) || 0, nextEpisodeAt: item.next_episode_at || null,
    description: firstText(item.description), franchise: firstText(item.franchise),
    genres: Array.isArray(item.genres) ? item.genres : [], studios: Array.isArray(item.studios) ? item.studios : [],
    scoresStats: [], statusesStats: [], related: [], externalLinks: [], videos: [],
  };
}

// Поиск и каталог.
// Возвращает массив уже очищенных тайтлов; в list.rawCount — сколько пришло
// с сервера (по нему каталог понимает, есть ли следующая страница).
export async function searchAnimes({ search, page = 1, order, kind, status, genre, year, season, rating } = {}) {
  // Shikimori принимает сезон в виде "fall_2024" или просто год "2024".
  let seasonValue = '';
  if (year) seasonValue = season ? `${season}_${year}` : String(year);
  else if (season) seasonValue = `${season}_${new Date().getFullYear()}`;

  let wanted = order || CONFIG.DEFAULT_ORDER;
  // При поиске по названию «Лучшие» мешают (прячут малоизвестное) — ищем по популярности
  if (wanted === 'top' && search?.trim()) wanted = 'popularity';
  // «Лучшие» = сортировка по рейтингу на сервере + отсев тайтлов с малым числом оценок у нас
  const apiOrder = wanted === 'top' ? 'ranked' : wanted;
  // Клипы/рекламу отсекаем прямо в запросе, если тип не выбран вручную
  const kindValue = kind || (CONFIG.HIDE_JUNK_KINDS ? CONFIG.JUNK_KINDS.map((k) => '!' + k).join(',') : '');

  const filters = {
    search: search?.trim(),
    page,
    limit: CONFIG.PAGE_SIZE,
    order: apiOrder,
    kind: kindValue,
    status,
    genre,
    season: seasonValue,
    rating,
    censored: hideAdult() ? true : undefined,
  };
  const restQuery = new URLSearchParams(Object.entries(filters).filter(([, value]) => value != null && value !== ''));
  let data;
  try {
    data = await animeRead(`{ animes(${args(filters)}) { ${CARD_FIELDS} } }`, '/api/animes?' + restQuery,
    payload => Array.isArray(payload) ? { animes: payload.map(restAnime).filter(Boolean), rawCount: payload.length, viaRest: true } : null);
  } catch (err) {
    if (!networkUnavailable(err)) throw err;
    return offlineSearch({search,page,order:wanted,kind,status,genre,year,season,rating});
  }
  if (!Array.isArray(data?.animes)) throw Error('Неверный ответ каталога');
  const raw = data.animes;
  // REST lists are ranked by the provider but do not include vote counts.
  const list = cleanList(raw, { kindChosen: !!kind, statusChosen: !!status, order: data.viaRest && wanted === 'top' ? 'ranked' : wanted, search });
  list.rawCount = data.rawCount ?? raw.length;
  return list;
}

// ДОБАВЛЕНО В 1.5: поиск кандидатов для автораскладки папок.
// Без фильтров каталога (строгий поиск, «Лучшие») — нужны все похожие тайтлы.
export async function searchForMatch(query, limit = 8) {
  const a = args({
    search: String(query || '').trim(),
    limit,
    order: 'popularity',
    kind: 'tv,movie,ova,ona,special,tv_special',
    censored: hideAdult() ? true : undefined,
  });
  if (!String(query || '').trim()) return [];
  const data = await gql(`{ animes(${a}) { ${CARD_FIELDS} } }`);
  return data.animes || [];
}

// Все сезоны/фильмы/OVA одной франшизы, по дате выхода
// The regular list is authoritative; graph nodes are related works, not proof of
// an age rating or a franchise slug. Never infer either from similar names.
const franchiseCache=new Map(), franchisePending=new Map();
let franchiseGeneration=0;
const namedKinds=new Map(Object.entries({'TV Сериал':'tv','Фильм':'movie','OVA':'ova','ONA':'ona','Спецвыпуск':'special','TV Спецвыпуск':'tv_special'}));
const franchiseKinds=new Set(['tv','movie','ova','ona','special','tv_special']);
const safeRatings=new Set(['g','pg','pg_13','r']);
const positiveId=v=>/^\d{1,12}$/.test(String(v)) && Number(v)>0;
const sortParts=(a,b)=>String(a.airedOn?.date || a.airedOn?.year || '9999').localeCompare(String(b.airedOn?.date || b.airedOn?.year || '9999')) || Number(a.id)-Number(b.id);
function parts(rows,partial) {
  const list=[...new Map(rows.filter(r=>positiveId(r?.id) && franchiseKinds.has(r.kind) && !isBlocked(r.id)).map(r=>[String(r.id),r])).values()].sort(sortParts);
  list.partial=!!partial; return list;
}
function verifiedPublicRow(r){
  if (!positiveId(r?.id)||!safeRatings.has(r.rating)||!franchiseKinds.has(r.kind)) return false;
  return true;
}
const partKey=(slug,id)=>String(slug || (positiveId(id)?'#'+id:'')).slice(0,200);
const cacheTag=(slug,id)=>partKey(slug,id)+'|'+String(hideAdult());
function memberStorage(){try {const arr=JSON.parse(localStorage.getItem('tsuzuki.censored-franchises.v1'));return Array.isArray(arr)?arr:[];}catch{return [];}}
function storedMembers(k){
  if(!k)return [];
  const row=memberStorage().find(v=>v?.key===k && Number.isFinite(v.at) && v.at<=Date.now() && Date.now()-v.at<30*86400000);
  return Array.isArray(row?.rows)?row.rows.filter(verifiedPublicRow):[];
}
function saveMembers(k,rows){
  if(!k||!hideAdult())return;
  const clean=rows.filter(verifiedPublicRow).slice(0,250).map(r=>({id:String(r.id),name:String(r.name||'').slice(0,250),russian:String(r.russian||'').slice(0,250),kind:r.kind,rating:r.rating,franchise:String(r.franchise||'').slice(0,150),episodes:Number(r.episodes)||0,
    airedOn:{year:Number(r.airedOn?.year)||0,date:String(r.airedOn?.date||'').slice(0,10)},poster:{mainUrl:publicImage(r.poster?.mainUrl),previewUrl:publicImage(r.poster?.previewUrl)}}));
  try {
    const saved=memberStorage().filter(r=>r?.key!==k);
    if(clean.length)saved.unshift({key:k,at:Date.now(),rows:clean});
    localStorage.setItem('tsuzuki.censored-franchises.v1',JSON.stringify(saved.slice(0,10)));
  }catch{}
}
function publicImage(raw){
  if(!raw)return '';
  try {const u=new URL(raw);return u.protocol==='https:' && !u.username && !u.password && /(^|\.)(shikiimg\.com|shikimori\.io)$/.test(u.hostname) ? u.href : '';}catch{return '';}
}
function graphParts(graph,id,known){
  if (!positiveId(id)||String(graph?.current_id)!==String(id)||!Array.isArray(graph.nodes)||graph.nodes.length>1000||!Array.isArray(graph.links)||graph.links.length>10000) return parts([],true);
  const names=new Set(['sequel','prequel','parent_story','side_story','spin_off','alternative_version','alternative_setting','summary','full_story']);
  const edges=new Map();
  for(const e of graph.links){if(!names.has(e?.relation))continue;const a=String(e.source_id),b=String(e.target_id);if(!edges.has(a))edges.set(a,[]);if(!edges.has(b))edges.set(b,[]);edges.get(a).push(b);edges.get(b).push(a);}
  const seen=new Set([String(id)]),queue=[String(id)]; for(let i=0;i<queue.length;i++)for(const child of edges.get(queue[i])||[])if(!seen.has(child)){seen.add(child);queue.push(child);}
  const trusted=new Map(known.map(a=>[String(a.id),a]));
  return parts(graph.nodes.flatMap(v=>{
    const key=String(v?.id),old=trusted.get(key);
    if(!seen.has(key)||!positiveId(key)||isBlocked(key)|| (hideAdult()&&!verifiedPublicRow(old)))return [];
    if(old)return [old];
    const kind=namedKinds.get(v.kind); if(!kind)return [];
    const yr=Number(v.year)||null, time=yr && Number(v.date)>0?new Date(Number(v.date)*1000):null;
    const date=time && !isNaN(time) && time.getUTCFullYear()===yr ? time.toISOString().slice(0,10) : '';
    return [{id:key,russian:String(v.name||'').slice(0,250),kind,airedOn:{year:yr,date},poster:{previewUrl:publicImage(v.image_url)}}];
  }),true);
}
function knownFranchise(id){
  const k=String(id);return snapshotById.get(k)?.franchise || memberStorage().find(v=>v?.at<=Date.now() && Date.now()-v.at<30*86400000 && Array.isArray(v.rows) && v.rows.some(r=>String(r.id)===k && verifiedPublicRow(r)))?.key || '';
}
export function getLocalFranchise(slug,id){
  slug=slug||knownFranchise(id);
  const k=partKey(slug,id);
  if(!k||isBlocked(id))return parts([],true);
  const stored=storedMembers(k), remembered=franchiseCache.get(cacheTag(slug,id));
  const local=slug?snapshotCards.filter(v=>v.franchise===slug):[];
  const known=[...local,...stored,...(remembered?.rows||[])].filter(r=>!hideAdult()||verifiedPublicRow(r));
  const isNaruto=String(id)==='20'||slug==='naruto';
  const base=isNaruto?graphParts(narutoGraph,'20',known):[];
  return parts([...base,...known],true);
}
export function getFranchise(slug,selectedId){
  slug=slug||knownFranchise(selectedId);
  const id=positiveId(selectedId)?String(selectedId):String(snapshotCards.find(r=>slug && r.franchise===slug)?.id||'');
  if ((!slug&&!id)||isBlocked(id))return Promise.resolve(parts([],true));
  const cacheKey=cacheTag(slug,id), cached=franchiseCache.get(cacheKey);
  const generation=franchiseGeneration, censored=hideAdult();
  const current=()=>generation===franchiseGeneration && censored===hideAdult();
  if(cached && Date.now()-cached.at < 60000)return Promise.resolve(parts(cached.rows,cached.rows.partial));
  if(franchisePending.has(cacheKey))return franchisePending.get(cacheKey);
  const local=getLocalFranchise(slug,id);
  if(!availableNow('franchise'))return Promise.resolve(local);
  const task=(async()=>{
    if(slug){
      const combined=[];
      try {
        for(let page=1;page<=5;page++){
          const data=await withinBudget(gql(`{ animes(franchise: ${JSON.stringify(slug)}, page: ${page}, limit: 50, order: aired_on,
            kind: "tv,movie,ova,ona,special,tv_special"${censored?', censored: true':''}) { ${CARD_FIELDS} } }`),5000);
          if(!Array.isArray(data?.animes))throw Error('Неверный ответ каталога');
          if (!current()) return getLocalFranchise(slug,id);
          combined.push(...data.animes.filter(a=>a && a.franchise===slug && (!censored||!['rx','r_plus'].includes(a.rating))));
          if(data.animes.length<50||page===5){
            const result=parts(combined,page===5&&data.animes.length===50);
            franchiseCache.set(cacheKey,{at:Date.now(),rows:result}); saveMembers(partKey(slug,id),result);return result;
          }
        }
      }catch(e){if(!networkUnavailable(e))throw e;if(!current())return getLocalFranchise(slug,id);if(combined.length)return parts([...local,...combined],true);}
    }
    if(!id||!window.api?.shikiGet)return local;
    try{
      const data=await withinBudget(window.api.shikiGet('/api/animes/'+id+'/franchise'),5000);
      if (!current()) return getLocalFranchise(slug,id);
      const connected=graphParts(data,id,[...snapshotCards,...local]);
      const result=parts([...local,...connected],true);
      franchiseCache.set(cacheKey,{at:Date.now(),rows:result});return result;
    }catch(e){if(!networkUnavailable(e))throw e;return local;}
  })();
  franchisePending.set(cacheKey,task);task.finally(()=>{if(franchisePending.get(cacheKey)===task)franchisePending.delete(cacheKey);}).catch(()=>{});return task;
}

// Сбросить кеш франшиз (например, после переключения «Показывать 18+»,
// иначе у уже загруженных франшиз новые сезоны не появятся до перезапуска).
export function clearFranchiseCache() {
  franchiseGeneration++;
  franchisePending.clear();
  franchiseCache.clear();
}

// Короткие сведения о многих тайтлах сразу (по 50 за запрос).
// Нужно для импорта и чтобы дозаполнить франшизу/рейтинг у старых записей.
export async function getAnimesByIds(ids, onProgress = () => {}) {  const list = [...new Set((Array.isArray(ids)?ids:[]).filter(positiveId).map(Number))];
  const out = [];
  for (let i = 0; i < list.length; i += 50) {
    const chunk = list.slice(i, i + 50);
    const requested = new Set(chunk.map(String));
    let rows;
    try {
      if (!availableNow('batch')) throw fallbackError;
      const data = await withinBudget(gql(`{ animes(ids: "${chunk.join(',')}", limit: ${chunk.length}) { ${CARD_FIELDS} } }`),2400);
      rows = data.animes || [];
    } catch (error) {
      if (!networkUnavailable(error)) throw error;
      publicOutage('batch');
      rows = chunk.map(savedTitle).filter(Boolean);
    }
    out.push(...rows.filter(row=>requested.has(String(row.id)) && !isBlocked(row.id)));
    onProgress(Math.min(i + 50, list.length), list.length);
    if (availableNow('batch') && i + 50 < list.length) await sleep(400); // не злим Shikimori частыми запросами
  }
  return out;
}

// Одно аниме со всеми подробностями
export async function getAnime(id) {
  if (!positiveId(id) || isBlocked(id)) return null;
  const animeId = Number(id);
  try {
    const data = await animeRead(`{ animes(ids: "${animeId}", limit: 1) { ${FULL_FIELDS} } }`,
      '/api/animes/' + animeId, payload => {
        const row = restAnime(payload);
        return row?.id === String(animeId) ? { animes: [row] } : null;
      });
    return (data.animes||[]).find(row=>String(row?.id)===String(animeId) && !isBlocked(row.id)) || null;
  } catch (error) {
    if (!networkUnavailable(error)) throw error;
    const saved=savedTitle(animeId);
    if (saved) return saved;
    throw error;
  }
}

// Список жанров для фильтра (кешируем, он почти не меняется)
let genresCache = null;
export async function getGenres() {
  if (genresCache) return genresCache;
  let data;
  try {
    data = await animeRead(`{ genres(entryType: Anime) { id russian kind } }`, '/api/genres',
    payload => Array.isArray(payload) ? { genres: payload.filter(row => row?.entry_type === 'Anime') } : null);
  } catch (error) {
    if (!networkUnavailable(error)) throw error;
    return [...safeGenres.values()].sort((a,b)=>a.russian.localeCompare(b.russian,'ru'));
  }
  if (!Array.isArray(data?.genres)) throw Error('Неверный ответ списка жанров');
  genresCache = data.genres
    .filter((g) => g?.russian)
    .sort((a, b) => String(a.russian).localeCompare(String(b.russian), 'ru'));
  return genresCache;
}

// ------------------------------------------------------------
//  Календарь онгоингов: /api/calendar отдаёт ближайшие серии.
//  Картинки приходят относительными путями — делаем полные ссылки.
// ------------------------------------------------------------
const SHIKI_HOST = 'https://shikimori.io';

let calendarCache = null;
let calendarCacheAt = 0;
const CALENDAR_CACHE_MS = 5 * 60 * 1000;
const CALENDAR_DISK_KEY='tsuzuki.public-calendar.v1';
const CALENDAR_DISK_AGE=24*3600000;
function diskCalendarRow(r) {
  if(!positiveId(r?.id) || isBlocked(r.id) || !Number.isFinite(Date.parse(r.at))) return null;
  let poster=publicImage(r.poster);
  // Only public metadata. Never persist URL parameters, user/session data or playable assets.
  if(poster && (/[?#]/.test(poster) || !/\/(?:system\/animes|uploads\/poster\/animes)\//.test(new URL(poster).pathname))) poster='';
  const text=(v,n)=>String(v||'').slice(0,n), num=v=>Number.isFinite(Number(v)) ? Number(v):0;
  return {id:String(r.id),title:text(r.title,240),name:text(r.name,240),kind:text(r.kind,25),status:text(r.status,25),
    score:num(r.score),episodes:num(r.episodes),episodesAired:num(r.episodesAired),duration:num(r.duration),
    episode:num(r.episode),at:new Date(r.at).toISOString(),poster};
}
function writePublicCalendar(rows,at) {
  try {
    const upcoming=rows.filter(r=>Date.parse(r.at)>=at-6*3600000).slice(0,256);
    localStorage.setItem(CALENDAR_DISK_KEY, JSON.stringify({at,rows:upcoming.map(diskCalendarRow).filter(Boolean)}));
  } catch { /* a full/disabled cache never prevents live calendar rendering */ }
}
function readPublicCalendar() {
  try {
    const v=JSON.parse(localStorage.getItem(CALENDAR_DISK_KEY)),now=Date.now();
    if(!Number.isFinite(v?.at) || v.at>now || now-v.at>=CALENDAR_DISK_AGE || !Array.isArray(v.rows) || v.rows.length>256) return null;
    const rows=v.rows.map(diskCalendarRow).filter(r=>r && Date.parse(r.at)>=now-6*3600000);
    if(v.rows.length && !rows.length) return null;
    rows.snapshotAt=v.at;
    return rows;
  } catch { return null; }
}

let calendarPending=null, calendarRetryAt=0;
window.addEventListener?.('online',()=>{ calendarRetryAt=0; });
// The calendar and catalogue have different endpoints. A calendar-only failure
// must not switch title/search to the offline snapshot (or vice versa).
export function getCalendar({force=false}={}) {
  if (calendarPending) return calendarPending;
  if (!force && calendarCache && Date.now() - calendarCacheAt < CALENDAR_CACHE_MS)
    return Promise.resolve(calendarCache.filter(item=>!isBlocked(item.id)));
  const task=loadCalendar(force);
  calendarPending=task;
  task.finally(()=>{if (calendarPending===task) calendarPending=null;}).catch(()=>{});
  return task;
}
async function loadCalendar(force) {
  let data;
  try {
    if (window.navigator?.onLine===false || (!force && Date.now()<calendarRetryAt)) throw fallbackError;
    data = await withinBudget(window.api.shikiGet('/api/calendar'), 5000);
    if (!Array.isArray(data)) throw Error('Неверный ответ календаря');
  } catch (error) {
    if (!networkUnavailable(error)) throw error;
    if (Date.now()>=calendarRetryAt) calendarRetryAt=Date.now()+fallbackDelay;
    if (calendarCache) {
      const saved = calendarCache.filter(x=>Date.parse(x.at)>=Date.now()-6*3600000 && !isBlocked(x.id));
      if (saved.length || !calendarCache.length) { saved.snapshotAt=calendarCacheAt; return saved; }
    }
    return readPublicCalendar() || bundledCalendar();
  }
  const list = data;

  const items = list
    .filter(x => positiveId(x?.anime?.id) && !isBlocked(x.anime.id) && Number.isFinite(Date.parse(x.next_episode_at)))
    .map((x) => {
      const image = x.anime.image || {};
      const poster = image.preview || image.original || '';
      return {
        id: String(x.anime.id),
        title: x.anime.russian || x.anime.name || 'Без названия',
        name: x.anime.name || '',
        kind: x.anime.kind || '',
        score: Number(x.anime.score) || 0,
        episodes: x.anime.episodes || 0,
        episodesAired: x.anime.episodes_aired || 0,
        status: x.anime.status || '',
        poster: poster.startsWith('/') ? SHIKI_HOST + poster : poster,
        episode: x.next_episode || 1,
        at: x.next_episode_at,
        duration: x.duration || 0,
      };
    })
    .sort((a,b) => Date.parse(a.at)-Date.parse(b.at) || Number(a.id)-Number(b.id));

  // /api/calendar для многих тайтлов отдаёт заглушку missing_preview.jpg,
  // поэтому настоящие постеры дозапрашиваем через GraphQL (одним-двумя запросами).
  const broken = items.filter((x) => !x.poster || x.poster.includes('/missing_')).map((x) => x.id);
  if (broken.length) {
    try {
      const posters = await withinBudget(getAnimesByIds(broken), 1300);
      const byId = new Map(posters.map((a) => [String(a.id), a.poster?.previewUrl || a.poster?.mainUrl || '']));
      for (const item of items) {
        const url = byId.get(item.id);
        if (url) item.poster = url;
      }
    } catch {
      // не получилось — оставляем заглушки, календарь всё равно покажется
    }
  }
  calendarRetryAt=0;
  calendarCache=items.filter(item=>!isBlocked(item.id));
  calendarCacheAt=Date.now();
  writePublicCalendar(calendarCache,calendarCacheAt);
  return [...calendarCache];
}

// Сколько серий вышло у тайтлов из «Смотрю» — для уведомлений.
export async function getAiredInfo(ids) {
  const list = [...new Set((ids || []).map((id) => Number(id)).filter((id) => id > 0))].slice(0, 50);
  if (!list.length) return [];

  const data = await gql(`{
    animes(ids: "${list.join(',')}", limit: ${list.length}) {
      id episodes episodesAired status nextEpisodeAt
    }
  }`);
  return data.animes || [];
}

// ------------------------------------------------------------
//  Импорт открытого списка пользователя Shikimori по нику.
//  Пароль и вход не нужны — список должен быть открытым в профиле.
// ------------------------------------------------------------
export async function fetchUserList(nickname, onProgress = () => {}) {
  const user = await window.api.shikiGet(`/api/users/${encodeURIComponent(nickname)}?is_nickname=1`);
  if (!user?.id) throw new Error('Пользователь не найден');

  const all = [];
  const limit = 50;
  for (let page = 1; page < 200; page++) {
    const data = await gql(`{
      userRates(userId: "${user.id}", targetType: Anime, limit: ${limit}, page: ${page}) {
        status episodes score updatedAt
        anime { ${CARD_FIELDS} }
      }
    }`);
    all.push(...data.userRates);
    onProgress(all.length);
    if (data.userRates.length < limit) break;
    await sleep(400); // Shikimori ограничивает частоту запросов — не спешим
  }
  return { user, rates: all };
}

// ============================================================
//  «ДЛЯ ТЕБЯ»: вкусы и похожие тайтлы (ИЗМЕНЕНО В 1.3)
// ============================================================

// Жанры и студии тайтлов из библиотеки — из них строится профиль вкуса.
export async function getTasteDetails(ids) {
  const list = [...new Set((ids || []).map(Number).filter((id) => id > 0))].slice(0, 100);
  const out = [];
  for (let i = 0; i < list.length; i += 50) {
    const chunk = list.slice(i, i + 50);
    try {
      const data = await gql(`{ animes(ids: "${chunk.join(',')}", limit: ${chunk.length}) {
        id genres { id russian } studios { name }
      } }`);
      out.push(...(data?.animes || []));
    } catch { /* профиль чуть беднее — не страшно */ }
    if (availableNow('taste') && i + 50 < list.length) await sleep(400);
  }
  return out;
}

// Похожие тайтлы с Shikimori (REST /api/animes/:id/similar)
export async function getSimilar(id) {
  try {
    const list = await window.api.shikiGet(`/api/animes/${Number(id)}/similar`);
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

// Жанры Shikimori для фильтра рекомендаций (id → название)
export async function getGenresList() {
  try {
    return await getGenres();
  } catch {
    return [];
  }
}

// ============================================================
//  ЛЮДИ: профили, друзья, активность (ДОБАВЛЕНО В 1.4)
//  Публичные данные Shikimori: кто зарегистрирован, что смотрит,
//  что оценил, друзья и активность. Без регистрации — только то,
//  что пользователь открыл сам.
// ============================================================
export const USER_HOST = 'https://shikimori.io';

export function userAvatar(user, size = 'x80') {
  if (!user) return '';
  const img = user.image || {};
  return img[size] || user.avatar || '';
}

export async function findUsers(search) {
  const q = String(search || '').trim();
  if (!q) return [];
  try {
    const list = await window.api.shikiGet('/api/users?search=' + encodeURIComponent(q) + '&limit=20');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export async function getUser(id) {
  return window.api.shikiGet('/api/users/' + Number(id));
}

export async function getUserFriends(id) {
  try {
    const list = await window.api.shikiGet('/api/users/' + Number(id) + '/friends');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export async function getUserHistory(id, limit = 20) {
  try {
    const list = await window.api.shikiGet('/api/users/' + Number(id) + '/history?limit=' + limit);
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export async function getUserRates(id, limit = 30) {
  try {
    const list = await window.api.shikiGet('/api/users/' + Number(id) + '/anime_rates?limit=' + limit);
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export async function getUserFavourites(id) {
  try {
    return await window.api.shikiGet('/api/users/' + Number(id) + '/favourites');
  } catch {
    return null;
  }
}

// Старый объект тайтла из REST (история/оценки) → формат карточки
export function legacyAnime(a) {
  if (!a || !a.id) return null;
  const image = a.image || {};
  const preview = image.preview || image.original || image.x96 || image.x48 || '';
  return {
    id: Number(a.id),
    title: a.russian || a.name || 'Без названия',
    name: a.name || '',
    poster: preview && String(preview).startsWith('/') ? USER_HOST + preview : preview,
    kind: a.kind || 'tv',
    year: Number(String(a.aired_on || '').slice(0, 4)) || null,
    episodes: Number(a.episodes) || 0,
    episodesAired: Number(a.episodes_aired) || 0,
    animeStatus: a.status || '',
    score: Number(a.score) || 0,
  };
}
