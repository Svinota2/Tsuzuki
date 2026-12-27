import { projectUrl, publishableKey } from './cloud-config.js';

export const configured = Boolean(projectUrl && publishableKey);
const sessionKey = 'tsuzuki.cloud.tatnet.session.v1';
let refresh;
function readSession() {
  try { return JSON.parse(localStorage.getItem(sessionKey)); } catch { return null; }
}
function saveSession(data) {
  if(typeof data?.access_token !== 'string' || !data.access_token ||
     typeof data?.refresh_token !== 'string' || !data.refresh_token ||
     !(Number(data.expires_at)>0 || Number(data.expires_in)>0))
    throw Error('Сервер не подтвердил сессию. Повтори попытку.');
  const session = {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_at: data.expires_at || Math.floor(Date.now() / 1000) + data.expires_in
  };
  localStorage.setItem(sessionKey, JSON.stringify(session));
  return session;
}
export function hasStoredSession() {const s=readSession();return Boolean(s?.access_token && s.refresh_token);}
let warming=null,lastWarmAt=-Infinity;
export function warmAccountAuth() {
  if(!configured || !projectUrl.startsWith('https://')) return Promise.resolve();
  if(warming) return warming;
  const now=performance.now();
  if(now-lastWarmAt < 60000) return Promise.resolve();
  lastWarmAt=now;
  const ctl=new AbortController(),timer=setTimeout(()=>ctl.abort(),6500);
  // Only the configured Auth service. No cookies, password, access or refresh token.
  warming=Promise.resolve().then(()=>fetch(projectUrl+'/auth/v1/health',{
    method:'GET',headers:{apikey:publishableKey},credentials:'omit',
    redirect:'error',cache:'no-store',signal:ctl.signal
  })).then(()=>{},()=>{}).finally(()=>{clearTimeout(timer);warming=null;});
  return warming;
}
export async function awaitAuthWarmBriefly() {
  let timer;
  try {await Promise.race([warmAccountAuth(),new Promise(r=>{timer=setTimeout(r,2000);})]);}
  finally {clearTimeout(timer);}
}
function clearSession() { localStorage.removeItem(sessionKey); }

const channel = globalThis.TsuzukiAccount;
const pending = new Map();
let sequence = 0;
const networkErrors = {
  dns: 'Не удалось найти сервер аккаунтов Tsuzuki. Попробуй другую сеть или проверь частный DNS.',
  tls: 'Не удалось проверить сертификат сервера. Проверь дату и время телефона.',
  timeout: 'Сервер аккаунтов Tsuzuki не ответил вовремя. Повтори попытку.',
  network: 'Нет соединения с сервером аккаунтов Tsuzuki. Если VPN уже выключен, проверь, не остался ли включён его прокси в настройках Windows.'
};
if (channel) channel.onmessage = event => {
  let packet;
  try { packet = JSON.parse(event.data); } catch { return; }
  pending.get(packet.id)?.(packet);
};
function androidRequest(path, body, session) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(()=>finish({error:'timeout'}), 23000);
    function finish(packet) {
      pending.delete(id);
      clearTimeout(timer);
      if (packet.error) return reject(Error(networkErrors[packet.error] || networkErrors.network));
      resolve({status:packet.status,ok:packet.status>=200 && packet.status<300,text:async()=>packet.text});
    }
    pending.set(id,finish);
    try { channel.postMessage(JSON.stringify({id,path,body,key:publishableKey,token:session?.access_token})); }
    catch { finish({error:'network'}); }
  });
}

async function call(path, { method = 'GET', body, session, prefer } = {}) {
  if (!configured) throw Error('Облачные аккаунты ещё не подключены.');
  const headers = { apikey: publishableKey };
  if (session) headers.Authorization = 'Bearer ' + session.access_token;
  if (body) headers['Content-Type'] = 'application/json';
  if (prefer) headers.Prefer = prefer;
  let response;
  const native = channel && projectUrl === 'https://a1d419e3378260b83edd455d10ceee2d.supa.tatnet.cloud' &&
    ((method === 'POST' && path === '/auth/v1/token?grant_type=password') ||
     (method === 'GET' && (path === '/auth/v1/user' || path.startsWith('/rest/v1/tsuzuki_library?select='))));
  if (native) {
    response = await androidRequest(path,body,session);
  } else {
  const controller = new AbortController();
  const authWrite=method==='POST' && (path==='/auth/v1/token?grant_type=password' || path==='/auth/v1/signup');
  const timer = setTimeout(() => controller.abort(), authWrite?30000:15000);
  try {
    const send = () => fetch(projectUrl + path, {
      method, headers, credentials: 'omit', redirect: 'error',
      signal: controller.signal, body: body && JSON.stringify(body)
    });
    try {response=await send();} catch (e) {
      if(method!=='GET' || path!=='/auth/v1/user' || controller.signal.aborted || e?.name!=='TypeError') throw e;
      await new Promise(resolve=>setTimeout(resolve,350));
      if(controller.signal.aborted) throw e;
      response=await send(); // One read-only retry, same exact origin, within the original timeout.
    }
  } catch {
    throw Error(controller.signal.aborted ? networkErrors.timeout : networkErrors.network);
  } finally {
    clearTimeout(timer);
  }
  }
  const raw = await response.text();
  let data;
  try { data = raw ? JSON.parse(raw) : null; }
  catch { throw Error('Сервер аккаунтов вернул неожиданный ответ (HTTP ' + response.status + ').'); }
  if (response.status >= 500) throw Error('Сервис аккаунтов временно недоступен (HTTP ' + response.status + ').');
  if (!response.ok) {
    const messages = {
      invalid_credentials: 'Проверьте логин и пароль.',
      user_already_exists: 'Этот логин уже занят.',
      email_exists: 'Этот логин уже занят.',
      weak_password: 'Выберите более надёжный пароль.'
    };
    throw Object.assign(new Error(messages[data?.error_code ?? data?.code] ||
      (response.status === 429 ? 'Слишком много запросов. Попробуйте позже.' : 'Запрос отклонён. Попробуйте снова.')), { status: response.status, code:data?.error_code ?? data?.code });
  }
  return data;
}

export async function validSession(rejectedAccess) {
  const session = readSession();
  if (!session) return null;
  if (session.access_token !== rejectedAccess && session.expires_at > Date.now() / 1000 + 45) return session;
  if (refresh) return refresh;
  const renew = async () => {
    const current = readSession();
    if (!current || (current.access_token !== rejectedAccess && current.expires_at > Date.now() / 1000 + 45)) return current;
    try {
      const result = await call('/auth/v1/token?grant_type=refresh_token', {
        method: 'POST', body: { refresh_token: current.refresh_token }
      });
      return readSession()?.refresh_token === current.refresh_token ? saveSession(result) : readSession();
    } catch (error) {
      if (!['refresh_token_not_found','refresh_token_already_used','session_not_found','user_not_found','invalid_grant'].includes(error.code)) throw error;
      if (readSession()?.refresh_token === current.refresh_token) clearSession();
      return readSession();
    }
  };
  refresh = (globalThis.navigator?.locks ? navigator.locks.request(sessionKey, renew) : renew())
    .finally(() => { refresh = null; });
  return refresh;
}


/* Read all PostgREST pages within one time budget, without rewriting local data.
   Only read-only GET may retry; never retry login, refresh, writes, or access denials. */
let libraryInFlight;
const transientLibraryError=(message)=>Object.assign(Error(message),{libraryTransient:true});
function verifyLibrarySession(session) {
  if(readSession()?.access_token!==session.access_token) throw Error('Аккаунт изменился. Открой профиль снова.');
}
async function libraryPage(path, session, timeoutMs) {
  verifyLibrarySession(session);
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);
  // Endpoint is the same configured project origin, never an alternate service.
  let response, raw;
  try {
    response=await fetch(projectUrl+path,{
      method:'GET',headers:{apikey:publishableKey,Authorization:'Bearer '+session.access_token},
      credentials:'omit',redirect:'error',cache:'no-store',signal:controller.signal
    });
    if(response.status>=500&&response.status<=599){
      // A server error may be a cold start or temporary gateway failure.
      try{await response.body?.cancel()}catch{}
      throw transientLibraryError('Сервис библиотеки временно недоступен (HTTP '+response.status+').');
    }
    if(!response.ok){
      // Never replay 401/403/429 or other access/configuration errors, even if their body hangs.
      try{await response.body?.cancel()}catch{}
      const msg=response.status===401||response.status===403?'Сервер библиотеки отклонил доступ. Вход не сброшен.':
        response.status===429?'Слишком много запросов к библиотеке. Попробуй позже.':'Запрос библиотеки отклонён (HTTP '+response.status+').';
      throw Object.assign(Error(msg),{status:response.status,libraryDenied:true});
    }
    raw=await response.text();
  } catch(e) {
    if(e?.libraryTransient || e?.libraryDenied) throw e;
    if(controller.signal.aborted || e?.name==='AbortError') throw transientLibraryError('Сервер библиотеки не ответил вовремя. Повтори загрузку.');
    if(e?.name==='TypeError')throw transientLibraryError(networkErrors.network);
    throw e;
  } finally {clearTimeout(timer);}
  verifyLibrarySession(session);
  let page;try{page=JSON.parse(raw);}catch{throw Error('Сервер библиотеки вернул повреждённый ответ. Данные не изменены.');}
  if(!Array.isArray(page)) throw Error('Сервер библиотеки вернул неполный ответ. Данные не изменены.');
  return page;
}
function readLibrary(session) {
  verifyLibrarySession(session);
  if(libraryInFlight?.token===session.access_token) return libraryInFlight.promise;
  const job={token:session.access_token};
  const run=async()=>{
    const deadline=performance.now()+30000, rows=[], limit=500;
    let last=0,retried=false;
    for(;;){
      const target='/rest/v1/tsuzuki_library?select=id,title,poster,status,watched&order=id&limit='+limit+'&id=gt.'+last;
      let page;
      const left=()=>Math.floor(deadline-performance.now());
      if(left()<=0)throw transientLibraryError('Сервер библиотеки не ответил вовремя. Повтори загрузку.');
      try{page=await libraryPage(target,session,Math.min(left(),retried?30000:13000));}
      catch(e){
        if(!e?.libraryTransient||retried||left()<=1200)throw e;
        retried=true;
        await new Promise(resolve=>setTimeout(resolve,300));
        if(left()<=0)throw e;
        page=await libraryPage(target,session,left());
      }
      verifyLibrarySession(session);
      if(page.length>limit)throw Error('Сервер библиотеки вернул неверный размер страницы. Данные не изменены.');
      for(const row of page){
        if(!row||!Number.isInteger(row.id)||row.id<=last||typeof row.title!=='string'||!row.title||
           typeof row.status!=='string'||!Number.isInteger(row.watched)||row.watched<0)
          throw Error('Сервер библиотеки вернул повреждённую страницу. Данные не изменены.');
        last=row.id;rows.push(row);
      }
      if(page.length<limit){verifyLibrarySession(session);return rows;}
    }
  };
  job.promise=run().finally(()=>{if(libraryInFlight===job)libraryInFlight=null;});
  libraryInFlight=job;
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
export async function api(path, method = 'GET', body) {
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
    const endpoint = path === 'register' ? '/auth/v1/signup' : '/auth/v1/token?grant_type=password';
    const credentials = { email: accountEmail(body.login), password: body.password };
    const result = await call(endpoint, { method, body: credentials });
    if (!result?.access_token || typeof result.user?.email !== 'string' || result.user.email !== credentials.email) throw Error('Сервер не подтвердил вход в этот аккаунт.');
    saveSession(result);
    return { login: displayLogin(result.user.email) };
  }
  if (path === 'me' && !configured) return { login: null };
  const session = await validSession();
  if (path === 'me') {
    if (!session) return { login: null };
    const verified=async active=>{
      const user=await call('/auth/v1/user',{session:active});
      if(typeof user?.email!=='string' || !user.email) throw Error('Сервер не подтвердил профиль.');
      if(readSession()?.access_token!==active.access_token) throw Error('Аккаунт изменился. Открой профиль снова.');
      return {login:displayLogin(user.email)};
    };
    try {return await verified(session);}
    catch(e){
      if(e.status!==401 || !['bad_jwt','session_not_found','user_not_found','jwt_expired'].includes(e.code)) throw e;
      const renewed=await validSession(session.access_token);
      return renewed ? verified(renewed) : {login:null};
    }
  }
  if (path === 'logout') {
    if (session) await call('/auth/v1/logout?scope=local', { method, session });
    clearSession(); return;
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
    if (method === 'GET') {
      return Array.isArray(user.user_metadata?.tsuzuki_progress_v1) ? user.user_metadata.tsuzuki_progress_v1 : [];
    }
    const source = Array.isArray(body) ? body : [];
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
      positionMs: Number.isFinite(Number(row?.positionMs)) ? Math.max(0, Math.round(Number(row.positionMs))) : null,
      durationMs: Number.isFinite(Number(row?.durationMs)) ? Math.max(0, Math.round(Number(row.durationMs))) : null,
      progressAt: String(row?.progressAt || row?.at || '').slice(0, 40),
      hidden: !!row?.hidden,
    })).filter((row) => row.id && row.title && row.episode);
    const metadata = { ...(user.user_metadata || {}), tsuzuki_progress_v1: rows };
    await call('/auth/v1/user', { method: 'PUT', session, body: { data: metadata } });
    return { ok: true };
  }
  if (path === 'continue') {
    if (method === 'PUT') {
      const user = await call('/auth/v1/user', { session });
      const merged = new Map();
      const incoming = Array.isArray(body) ? body : [];
      const existing = Array.isArray(user.user_metadata?.tsuzuki_continue) ? user.user_metadata.tsuzuki_continue : [];
      for (const item of [...existing, ...incoming]) {
        if (!item || item.id == null || !item.title || !item.episode) continue;
        const key = String(item.id);
        const prev = merged.get(key);
        if (!prev || new Date(item.at || 0).getTime() >= new Date(prev.at || 0).getTime()) merged.set(key, item);
      }
      const list = [...merged.values()]
        .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')))
        .slice(0, 30);
      const metadata = { ...(user.user_metadata || {}), tsuzuki_continue: list };
      await call('/auth/v1/user', { method: 'PUT', session, body: { data: metadata } });
      return { ok: true };
    }
    const user = await call('/auth/v1/user', { session });
    return Array.isArray(user.user_metadata?.tsuzuki_continue) ? user.user_metadata.tsuzuki_continue : [];
  }
  const table = '/rest/v1/tsuzuki_library';
  if (method === 'GET') return readLibrary(session);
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
  if (method === 'PATCH' && body.delta) return call('/rest/v1/rpc/tsuzuki_mark_episode', {
    method: 'POST', session, body: { title_id: body.id, step: body.delta }
  });
  const filter = '?id=eq.' + encodeURIComponent(body.id);
  return call(table + filter, { method, session, body: method === 'PATCH' ? { status: body.status } : undefined });
}
