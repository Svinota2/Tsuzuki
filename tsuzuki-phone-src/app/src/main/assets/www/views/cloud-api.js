import { projectUrl, publishableKey } from './cloud-config.js';

export const configured = Boolean(projectUrl && publishableKey);
const sessionKey = 'tsuzuki.cloud.tatnet.session.v1';
let refresh;
function readSession() {
  try { return JSON.parse(localStorage.getItem(sessionKey)); } catch { return null; }
}
function saveSession(data, previousLogin) {
  const expiry=Number(data?.expires_at || Math.floor(Date.now()/1000)+Number(data?.expires_in));
  if(typeof data?.access_token!=='string' || !data.access_token ||
     typeof data?.refresh_token!=='string' || !data.refresh_token || !Number.isFinite(expiry) || expiry<=0)
    throw Error('Сервер аккаунтов вернул неполные данные входа.');
  const session = {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    login: typeof data.user?.email === "string" ? displayLogin(data.user.email) : previousLogin,
    expires_at: expiry
  };
  localStorage.setItem(sessionKey, JSON.stringify(session));
  return session;
}
export function storedIdentity() { const s=readSession(); return s?.access_token ? { login:s.login || null } : null; }
function clearSession() { localStorage.removeItem(sessionKey); }

// Local account-generation guard. No bearer/refresh token leaves this module.
let authEpoch=0;
function sessionClaims(s) {
  try {const p=s.access_token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/');return JSON.parse(atob(p+'='.repeat((4-p.length%4)%4)));}catch{return {};}
}
function identityOf(s) {
  if(!s?.access_token)return null;
  const claims=sessionClaims(s);
  return {owner:typeof claims.sub==='string'?claims.sub:null, login:s.login||null, sid:claims.session_id||null,epoch:authEpoch};
}
export function accountContext(){return identityOf(readSession());}
export function contextMatches(context) {
  const current=accountContext();
  if(!current||!context)return current===context;
  return current.epoch===context.epoch && current.sid===context.sid &&
    (context.owner?current.owner===context.owner:current.login===context.login || !context.login);
}
export function ensureAccountContext(context) {
  if(!contextMatches(context))throw Object.assign(Error('Аккаунт изменился. Открой профиль снова.'),{accountChanged:true});
}
function verifyBoundSession(session,path){
  if(session && !path.startsWith('/auth/v1/logout') && readSession()?.access_token!==session.access_token)
    throw Object.assign(Error('Сессия аккаунта изменилась. Повтори действие.'),{accountChanged:true});
}
const allowedStatus=new Set(['planned','watching','completed','on_hold','dropped']);
function strictLibraryRow(row,last){
  return !!row && Number.isSafeInteger(row.id) && row.id>last && row.id<=2147483647 &&
    typeof row.title==='string' && row.title.trim().length>0 && row.title.length<=500 &&
    typeof row.poster==='string' && row.poster.length<=2048 && (!row.poster || row.poster.startsWith('https://')) &&
    allowedStatus.has(row.status) && Number.isSafeInteger(row.watched) && row.watched>=0 && row.watched<=100000;
}
function milliseconds(v){return v!=null && v!=='' && Number.isFinite(Number(v)) && Number(v)>=0?Math.round(Number(v)):null;}
function timestamp(v){const t=Date.parse(v||'');return Number.isFinite(t)?t:0;}
function mergeRows(existing,incoming,timeKey){
  const merged=new Map();
  for(const item of [...existing,...incoming]){
    if(!item||item.id==null||!item.title||!item.episode)continue;
    const key=String(item.id), prev=merged.get(key);
    if(!prev || timestamp(item[timeKey]||item.at)>=timestamp(prev[timeKey]||prev.at))merged.set(key,item);
  }
  return [...merged.values()].sort((a,b)=>timestamp(b[timeKey]||b.at)-timestamp(a[timeKey]||a.at)).slice(0,30);
}


const channel = globalThis.TsuzukiAccount;
const pending = new Map();
let sequence = 0;
const networkErrors = {
  dns: 'Не удалось найти сервер аккаунтов Tsuzuki. Попробуй другую сеть или проверь частный DNS.',
  tls: 'Не удалось проверить сертификат сервера. Проверь дату и время телефона.',
  timeout: 'Сервер аккаунтов Tsuzuki не ответил вовремя. Повтори попытку.',
  network: 'Нет соединения с сервером аккаунтов Tsuzuki. Попробуй переключиться между Wi-Fi и мобильной сетью.'
};
if (channel) channel.onmessage = event => {
  let packet;
  try { packet = JSON.parse(event.data); } catch { return; }
  pending.get(packet.id)?.(packet);
};
function networkError(kind) {
  return Object.assign(Error(networkErrors[kind] || networkErrors.network), {kind});
}
function androidRequest(path, body, session, timeoutMs) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(()=>finish({error:'timeout'}), timeoutMs);
    function finish(packet) {
      pending.delete(id);
      clearTimeout(timer);
      if (packet.error) return reject(networkError(packet.error));
      resolve({status:packet.status,ok:packet.status>=200 && packet.status<300,text:async()=>packet.text});
    }
    const packet=JSON.stringify({id,path,body,key:publishableKey,token:session?.access_token});
    // Native uses Java String.length() with the same UTF-16 limit. It would
    // silently discard this packet. Never push a token through another path.
    if(packet.length>32768) {
      clearTimeout(timer);
      return reject(Object.assign(Error('Внутренний запрос аккаунта больше 32 КБ. Он не отправлен. Сохранённый вход и данные не изменены.'),{kind:'native_request_too_large'}));
    }
    pending.set(id,finish);
    try { channel.postMessage(packet); }
    catch { finish({error:'network'}); }
  });
}

// Exactly one retry budget per profile or complete library read. The original
// provider/route is unchanged; authentication, writes and access denials are not retried.
const retryBudget = () => ({left:1, deadline:Date.now()+50000});
const mayRetry = error => ['timeout','network'].includes(error?.kind) ||
  [502,503,504].includes(error?.status);
const delay = ms => new Promise(resolve=>setTimeout(resolve,ms));
function assertSameSession(session) {
  if(session && readSession()?.access_token!==session.access_token)
    throw Error('Аккаунт изменился. Открой профиль снова.');
}

// Expose the operation, not a server page, token, personal fields or untrusted message.
function serviceReplyError(path, status, raw, session) {
  const phase=path.startsWith('/auth/v1/token?grant_type=refresh_token')?'продление входа':
    path==='/auth/v1/user'?'проверка профиля':path.startsWith('/rest/v1/tsuzuki_library')?'загрузка библиотеки':'запрос к аккаунту';
  const headerRejected=status===431 || (status===400 && /request header or cookie too large|request header fields too large|request header (?:is )?too (?:large|long)|header field exceeds/i.test(raw.slice(0,4096)));
  // This is a diagnostic hint only; never log the token, its contents, or the raw reply.
  const large=status===400 && (session?.access_token?.length||0)>=8192;
  const detail=headerRejected?'Сервер отклонил размер заголовка запроса.':
    large?'Ответ не в формате сервиса. Заголовок входа больше 8 КБ; это возможная, но не подтверждённая причина.':
    'Вместо ответа сервиса пришёл текст другого формата.';
  return Object.assign(Error('Этап: '+phase+' (HTTP '+status+'). '+detail),{status,phase,headerRejected,unexpectedFormat:true});
}

async function call(path, { method = 'GET', body, session, prefer, budget } = {}) {
  if (!configured) throw Error('Облачные аккаунты ещё не подключены.');
  const headers = { apikey: publishableKey };
  if (session) headers.Authorization = 'Bearer ' + session.access_token;
  if (body) headers['Content-Type'] = 'application/json';
  if (prefer) headers.Prefer = prefer;
  const libraryRead = method === 'GET' && path.startsWith('/rest/v1/tsuzuki_library?select=');
  const retryableRead = method==='GET' && (path==='/auth/v1/user' || libraryRead);
  const readBudget = retryableRead ? (budget || retryBudget()) : null;
  const native = channel && projectUrl === 'https://a1d419e3378260b83edd455d10ceee2d.supa.tatnet.cloud' &&
    ((method === 'POST' && (path === '/auth/v1/token?grant_type=password' || path === '/auth/v1/token?grant_type=refresh_token')) ||
     (method === 'GET' && (path === '/auth/v1/user' || libraryRead)));
  const remaining = () => readBudget ? readBudget.deadline-Date.now() : Infinity;
  async function webRequest(timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response=await fetch(projectUrl + path, {
        method, headers, credentials:'omit', redirect:'error',
        signal:controller.signal, body: body && JSON.stringify(body)
      });
      // Keep the timeout active while downloading the response body too.
      return {status:response.status,ok:response.ok,raw:await response.text()};
    } catch {
      throw networkError(controller.signal.aborted ? 'timeout' : 'network');
    } finally { clearTimeout(timer); }
  }
  async function oneAttempt() {
    verifyBoundSession(session,path);
    const timeoutMs=Math.min(native ? 23000 : 15000, remaining());
    if(timeoutMs<=0) throw networkError('timeout');
    if(native) {
      const response=await androidRequest(path,body,session,timeoutMs);
      return {status:response.status,ok:response.ok,raw:await response.text()};
    }
    return webRequest(timeoutMs);
  }
  async function requestOnce() {
    const response=await oneAttempt();
    if(response.status>=500)
      throw Object.assign(Error('Сервис аккаунтов временно недоступен (HTTP '+response.status+').'),{status:response.status});
    return response;
  }
  let response;
  try { response=await requestOnce(); }
  catch(error) {
    if(!readBudget || readBudget.left<=0 || !mayRetry(error) || remaining()<1000) throw error;
    readBudget.left--;
    await delay(700);
    // Same HTTPS client/URL, once; no fallback to another route, no automatic writes.
    response=await requestOnce();
  }
  // A legacy Phone bridge can return plain text 400 to a read that works in WebView.
  // Never resend an auth POST, denied request, challenge, or oversized header.
  if(native && method==='GET' && path==='/auth/v1/user' && response.status===400 &&
     readBudget?.left>0 && remaining()>=1000 && (session?.access_token?.length||0)<8192 &&
     typeof response.raw==='string' && response.raw.length<=2048) {
    // Match only the plain legacy gateway/Bad Request page. Never retry
    // unknown HTML, structured API errors, access denials or explicit size limits.
    const normalized=response.raw.replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim();
    if(/^(?:gateway|(?:400 )?bad request(?: (?:400 )?bad request)?(?: (?:nginx|openresty)(?:\/[\d.]+)?)?)$/i.test(normalized)){
      assertSameSession(session);readBudget.left--;
      response=await webRequest(Math.min(15000,remaining()));
      if(response.status>=500) throw Object.assign(Error('Сервис аккаунтов временно недоступен (HTTP '+response.status+').'),{status:response.status});
    }
  }
  verifyBoundSession(session,path);
  let data;
  try { data=response.raw ? JSON.parse(response.raw) : null; }
  catch { throw serviceReplyError(path,response.status,response.raw,session); }
  if (!response.ok) {
    const messages = {
      invalid_credentials: 'Проверьте логин и пароль.',
      user_already_exists: 'Этот логин уже занят.',
      email_exists: 'Этот логин уже занят.',
      weak_password: 'Выберите более надёжный пароль.'
    };
    throw Object.assign(new Error(messages[data?.error_code ?? data?.code] ||
      (response.status === 429 ? 'Слишком много запросов. Попробуйте позже.' : 'Запрос отклонён. Попробуйте снова.')), { status: response.status, code: data?.error_code ?? data?.code });
  }
  return data;
}

export async function validSession(rejectedAccess) {
  const session = readSession();
  if (!session) return null;
  if (session.access_token !== rejectedAccess && session.expires_at > Date.now() / 1000 + 45) return session;
  const context=accountContext();
  if(refresh?.context && contextMatches(refresh.context))return refresh.promise;
  const renew = async () => {
    if(!contextMatches(context))return readSession();
    const current = readSession();
    if (!current || (current.access_token !== rejectedAccess && current.expires_at > Date.now() / 1000 + 45)) return current;
    try {
      const result = await call('/auth/v1/token?grant_type=refresh_token', {
        method: 'POST', body: { refresh_token: current.refresh_token }
      });
      return contextMatches(context) && readSession()?.refresh_token === current.refresh_token ? saveSession(result,current.login) : readSession();
    } catch (error) {
      if (![400,401,403].includes(error.status) ||
          !['refresh_token_not_found','refresh_token_already_used','session_not_found','user_not_found'].includes(error.code)) throw error;
      if (contextMatches(context) && readSession()?.refresh_token === current.refresh_token) clearSession();
      return readSession();
    }
  };
  const job={context};
  refresh=job;
  job.promise=(globalThis.navigator?.locks ? navigator.locks.request(sessionKey, renew) : renew())
    .finally(() => { if(refresh===job)refresh=null; });
  return job.promise;
}

const loginSuffix = '@accounts.tsuzuki.invalid';
function accountEmail(login) {
  const name = login.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{2,31}$/.test(name)) {
    throw Error('Логин: от 3 до 32 символов, латинские буквы, цифры, дефис или подчёркивание.');
  }
  return name + loginSuffix;
}
function displayLogin(email) {
  return email.endsWith(loginSuffix) ? email.slice(0, -loginSuffix.length) : email;
}
export async function api(path, method = 'GET', body, options = {}) {
  if(options.context!==undefined)ensureAccountContext(options.context);
  if(!['register','login','me','logout','friends','profile','profile-settings','friend-access','progress','continue','library'].includes(path) && !path.startsWith('catalog'))throw Error('Неизвестный запрос к аккаунту.');
  if(path==='library'&&!['GET','POST','PUT','PATCH','DELETE'].includes(method))throw Error('Некорректный запрос к библиотеке.');
  if (path.startsWith('catalog')) {
    const term = new URLSearchParams(path.split('?')[1]).get('q')?.slice(0, 160);
    const query = '{ animes(limit: 30, censored: true, order: popularity' +
      (term ? ', search: ' + JSON.stringify(term) : '') +
      ') { id name russian episodes score airedOn { year } genres { russian } poster { previewUrl mainUrl } } }';
    const response = await fetch('https://shikimori.io/api/graphql', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query })
    });
    const list = (await response.json()).data?.animes;
    if (!response.ok || !Array.isArray(list)) throw Error('Каталог временно недоступен.');
    return list.map(a => ({ id: Number(a.id), title: a.russian || a.name, original: a.name,
      poster: a.poster?.mainUrl || a.poster?.previewUrl || '', year: a.airedOn?.year,
      score: a.score, episodes: a.episodes, genres: a.genres?.map(g => g.russian) || [] }));
  }
  if (path === 'register' || path === 'login') {
    if(method!=='POST')throw Error('Некорректный запрос входа.');
    const operation=++authEpoch;
    const endpoint = path === 'register' ? '/auth/v1/signup' : '/auth/v1/token?grant_type=password';
    const credentials = { email: accountEmail(body.login), password: body.password };
    const result = await call(endpoint, { method, body: credentials });
    if (!result?.access_token || typeof result.user?.email!=='string' || result.user.email!==credentials.email) throw Error('Сервер не подтвердил вход в этот аккаунт.');
    if(operation!==authEpoch)throw Object.assign(Error('Вход отменён другим действием.'),{accountChanged:true});
    saveSession(result);
    return { login: displayLogin(result.user.email) };
  }
  if (path === 'me' && !configured) return { login: null };
  if (path === 'logout') {
    const previous=readSession();
    ++authEpoch;clearSession();
    if(previous?.access_token) await call('/auth/v1/logout?scope=local',{method:'POST',session:previous}).catch(()=>{});
    return;
  }
  const context=options.context===undefined?accountContext():options.context;
  const session = await validSession();
  if(session)ensureAccountContext(context);
  if (path === 'me') {
    if (!session) return { login: null };
    const getLogin=async(active)=>{
      const user=await call('/auth/v1/user',{session:active});
      if(typeof user?.email!=='string') throw Error('Не удалось проверить профиль.');
      const latest=readSession();
      if(latest?.access_token!==active.access_token) throw Error('Аккаунт изменился. Открой профиль снова.');
      const login=displayLogin(user.email);
      if(latest.login!==login) localStorage.setItem(sessionKey,JSON.stringify({...latest,login}));
      ensureAccountContext(context);return {login};
    };
    try{return await getLogin(session);}
    catch(e){
      if(e.status!==401 || e.unexpectedFormat || !['bad_jwt','session_not_found','user_not_found','jwt_expired'].includes(e.code)) throw e;
      ensureAccountContext(context);
      const renewed=await validSession(session.access_token);
      if(!renewed) return {login:null};
      ensureAccountContext(context);
      return getLogin(renewed);
    }
  }
  if (!session) throw Object.assign(Error('Войдите в аккаунт.'), { status: 401 });
  if (path === 'friends') {
    return call('/rest/v1/rpc/tsuzuki_friends', { method: 'POST', session, body: body || {} });
  }
  if (path === 'profile') return call('/rest/v1/rpc/tsuzuki_public_profile', { method: 'POST', session, body: body || {} });
  if (path === 'profile-settings') return call('/rest/v1/rpc/tsuzuki_profile_settings', { method: 'POST', session, body: body || {} });
  if (path === 'friend-access') return call('/rest/v1/rpc/tsuzuki_friend_access', { method: 'POST', session, body: body || {} });
  // ИЗМЕНЕНО В 1.9.7: «Продолжить просмотр» хранится в user_metadata Supabase Auth —
  // это работает без изменения схемы БД и синхронизирует карточки между устройствами.
  if (path === 'progress') {
    const user = await call('/auth/v1/user', { session });
    if(!user || typeof user!=='object' || Array.isArray(user) || !user.user_metadata || typeof user.user_metadata!=='object' || Array.isArray(user.user_metadata))throw Error('Сервер не подтвердил данные профиля.');
    if (method === 'GET') {
      return Array.isArray(user.user_metadata?.tsuzuki_progress_v1) ? user.user_metadata.tsuzuki_progress_v1 : [];
    }
    if(method!=='PUT'||!Array.isArray(body))throw Error('Некорректное обновление позиции.');
    const source = body;
    const rows = source.slice(0, 30).map((row) => ({
      id: String(row?.id || '').slice(0, 40),
      title: String(row?.title || '').slice(0, 300),
      tr: String(row?.tr || '').slice(0, 160),
      trTitle: String(row?.trTitle || '').slice(0, 200),
      season: Math.max(0, Number(row?.season) || 0),
      episode: Math.max(0, Number(row?.episode) || 0),
      episodeKey: String(row?.episodeKey || '').slice(0, 220),
      sourceKey: String(row?.sourceKey || '').slice(0, 220),
      sourceKind: String(row?.sourceKind || '').slice(0, 32),
      positionMs: milliseconds(row?.positionMs),
      durationMs: milliseconds(row?.durationMs),
      progressAt: String(row?.progressAt || row?.at || '').slice(0, 40),
      hidden: !!row?.hidden,
    })).filter((row) => row.id && row.title && row.episode);
    const existing=Array.isArray(user.user_metadata.tsuzuki_progress_v1)?user.user_metadata.tsuzuki_progress_v1:[];
    const metadata = { tsuzuki_progress_v1: mergeRows(existing,rows,'progressAt') };
    ensureAccountContext(context);
    await call('/auth/v1/user', { method: 'PUT', session, body: { data: metadata } });
    return { ok: true };
  }
  if(path==='continue') {
    const user=await call('/auth/v1/user',{session});
    if(!user || typeof user!=='object' || Array.isArray(user) || !user.user_metadata || typeof user.user_metadata!=='object' || Array.isArray(user.user_metadata))throw Error('Сервер не подтвердил данные профиля.');
    const existing=Array.isArray(user.user_metadata.tsuzuki_continue)?user.user_metadata.tsuzuki_continue:[];
    if(method==='GET')return existing;
    if(method!=='PUT'||!Array.isArray(body))throw Error('Некорректное обновление просмотра.');
    const metadata={tsuzuki_continue:mergeRows(existing,body,'at')};
    ensureAccountContext(context);
    await call('/auth/v1/user',{method:'PUT',session,body:{data:metadata}});
    return {ok:true};
  }
  const table = '/rest/v1/tsuzuki_library';
  if (method === 'GET') {
    const entries = [];
    const limit = 500;
    let last = 0;
    const budget = retryBudget();
    for (;;) {
      const query = new URLSearchParams({select:'id,title,poster,status,watched', order:'id', limit:String(limit), id:'gt.'+last});
      const page = await call(table + '?' + query, { session, budget });
      // Never interpret a partial or malformed response as an empty cloud library.
      if(!Array.isArray(page) || page.length>limit)
        throw Error('Библиотека вернула неполный или неожиданный ответ.');
      for(const row of page) {
        const id=row?.id;
        if(!strictLibraryRow(row,last))
          throw Error('Библиотека вернула неверный порядок записей.');
        last=id;
      }
      entries.push(...page);
      if(page.length<limit) {
        assertSameSession(session);
        return entries;
      }
    }
  }
  if (method === 'POST') return call(table + '?on_conflict=user_id,id', {
    method, session, prefer: 'resolution=ignore-duplicates',
    body: (Array.isArray(body) ? body : [body]).map(entry => ({
      id: entry.id, title: entry.title,
      poster: entry.poster?.startsWith('https://') && entry.poster.length <= 2048 ? entry.poster : '',
      status: entry.status || 'planned', watched: entry.watched ?? 0
    }))
  });
  // ИЗМЕНЕНО В 1.9.5: upsert для фоновой синхронизации статусов/серий между устройствами.
  if (method === 'PUT') return call(table + '?on_conflict=user_id,id', {
    method: 'POST', session, prefer: 'resolution=merge-duplicates',
    body: (Array.isArray(body) ? body : [body]).map(entry => ({
      id: entry.id, title: entry.title,
      poster: entry.poster?.startsWith('https://') && entry.poster.length <= 2048 ? entry.poster : '',
      status: entry.status || 'planned', watched: entry.watched ?? 0
    }))
  });
  // ИЗМЕНЕНО В 1.9.11: удаление тайтла синхронизируется на все устройства.
  if (method === 'DELETE') {
    const id = Number(body?.id);
    if (!Number.isInteger(id) || id <= 0) throw Error('Некорректный id для удаления.');
    return call(table + '?id=eq.' + encodeURIComponent(id), { method, session, prefer: 'return=minimal' });
  }
  if(method==='PATCH' && (!Number.isSafeInteger(Number(body?.id)) || Number(body?.id)<=0 || (![-1,1].includes(body.delta)&&!allowedStatus.has(body.status))))throw Error('Некорректное изменение библиотеки.');
  if (method === 'PATCH' && body.delta) return call('/rest/v1/rpc/tsuzuki_mark_episode', {
    method: 'POST', session, body: { title_id: body.id, step: body.delta }
  });
  const filter = '?id=eq.' + encodeURIComponent(body.id);
  return call(table + filter, { method, session, body: method === 'PATCH' ? { status: body.status } : undefined });
}
