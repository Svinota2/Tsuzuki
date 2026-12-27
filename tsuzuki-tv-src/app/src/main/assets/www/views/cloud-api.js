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
     typeof data?.refresh_token!=='string' || !data.refresh_token || !Number.isFinite(expiry))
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

const channel = undefined; // TV uses the WebView HTTPS client.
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
    pending.set(id,finish);
    try { channel.postMessage(JSON.stringify({id,path,body,key:publishableKey,token:session?.access_token})); }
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
    ((method === 'POST' && path === '/auth/v1/token?grant_type=password') ||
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
    if(retryableRead) assertSameSession(session);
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
  let data;
  try { data=response.raw ? JSON.parse(response.raw) : null; }
  catch { throw Object.assign(Error('Сервер аккаунтов вернул неожиданный ответ (HTTP '+response.status+').'),{status:response.status}); }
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
  if (refresh) return refresh;
  const renew = async () => {
    const current = readSession();
    if (!current || (current.access_token !== rejectedAccess && current.expires_at > Date.now() / 1000 + 45)) return current;
    try {
      const result = await call('/auth/v1/token?grant_type=refresh_token', {
        method: 'POST', body: { refresh_token: current.refresh_token }
      });
      return readSession()?.refresh_token === current.refresh_token ? saveSession(result,current.login) : readSession();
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
    if (!result.access_token) throw Error('Регистрация временно недоступна.');
    saveSession(result);
    return { login: displayLogin(result.user.email) };
  }
  if (path === 'me' && !configured) return { login: null };
  if (path === 'logout') {
    const previous=readSession();
    clearSession();
    if(previous?.access_token) await call('/auth/v1/logout?scope=local',{method:'POST',session:previous}).catch(()=>{});
    return;
  }
  const session = await validSession();
  if (path === 'me') {
    if (!session) return { login: null };
    const getLogin=async(active)=>{
      const user=await call('/auth/v1/user',{session:active});
      if(typeof user?.email!=='string') throw Error('Не удалось проверить профиль.');
      const latest=readSession();
      if(latest?.access_token!==active.access_token) throw Error('Аккаунт изменился. Открой профиль снова.');
      const login=displayLogin(user.email);
      if(latest.login!==login) localStorage.setItem(sessionKey,JSON.stringify({...latest,login}));
      return {login};
    };
    try{return await getLogin(session);}
    catch(e){
      if(e.status!==401) throw e;
      const renewed=await validSession(session.access_token);
      if(!renewed) return {login:null};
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
        const id=Number(row?.id);
        if(!Number.isSafeInteger(id) || id<=last)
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
  if (method === 'PATCH' && body.delta) return call('/rest/v1/rpc/tsuzuki_mark_episode', {
    method: 'POST', session, body: { title_id: body.id, step: body.delta }
  });
  const filter = '?id=eq.' + encodeURIComponent(body.id);
  return call(table + filter, { method, session, body: method === 'PATCH' ? { status: body.status } : undefined });
}
