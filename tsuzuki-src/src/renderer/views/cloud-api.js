import { projectUrl, publishableKey } from './cloud-config.js';

export const configured = Boolean(projectUrl && publishableKey);
const sessionKey = 'tsuzuki.cloud.tatnet.session.v1';
let refresh;
function readSession() {
  try { return JSON.parse(localStorage.getItem(sessionKey)); } catch { return null; }
}
function saveSession(data, previousLogin) {
  const expiry=Number(data?.expires_at || Math.floor(Date.now()/1000)+Number(data?.expires_in));
  if(typeof data?.access_token !== 'string' || !data.access_token ||
     typeof data?.refresh_token !== 'string' || !data.refresh_token ||
     !Number.isFinite(expiry) || expiry<=0)
    throw Error('Сервер не подтвердил сессию. Повтори попытку.');
  const session = {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    login: typeof data.user?.email === "string" ? displayLogin(data.user.email) : previousLogin,
    expires_at: expiry
  };
  localStorage.setItem(sessionKey, JSON.stringify(session));
  return session;
}
export function storedIdentity(){const s=readSession();return s?.access_token?{login:s.login||null}:null;}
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
function validMilliseconds(v){
  if(v==null || v==='')return true; // legacy unknown position
  // Older migrated rows may contain decimal strings; don't coerce booleans,
  // arrays, objects, whitespace or non-finite/out-of-range values into a timecode.
  return (typeof v==='number' || (typeof v==='string' && /^\d+(?:\.\d+)?$/.test(v))) &&
    Number(v)>=0 && Number.isSafeInteger(Math.round(Number(v)));
}
function milliseconds(v){return v!=null && v!=='' && validMilliseconds(v)?Math.round(Number(v)):null;}
function timestamp(v){const t=Date.parse(v||'');return Number.isFinite(t)?t:0;}
// Watch state v1 uses a dedicated RLS table. Auth metadata is deliberately not
// read or written here; the operator must finish the lossless migration first.
// A short, server-issued bearer is still required. No alternate host or bypass.
const watchTable='/rest/v1/tsuzuki_watch_state_v1';
const watchPath=(kind,revision)=>watchTable+'?'+new URLSearchParams({
  select:'kind,entries,revision',kind:'eq.'+kind,...(revision==null?{}:{revision:'eq.'+revision})
});
const watchTimestamp=(kind,row)=>Date.parse(kind==='progress'?(row.progressAt||row.at):row.at);
function validWatchEntry(kind,row){
  return row && typeof row==='object' && !Array.isArray(row) &&
    /^-?[0-9]{1,39}$/.test(String(row.id??'')) && typeof row.title==='string' && row.title.trim() &&
    (typeof row.episode==='number'||typeof row.episode==='string') && /^[0-9]{1,16}$/.test(String(row.episode)) && Number.isSafeInteger(Number(row.episode)) && Number(row.episode)>0 &&
    Number.isFinite(watchTimestamp(kind,row)) &&
    (kind!=='progress' || (validMilliseconds(row.positionMs) && validMilliseconds(row.durationMs)));
}
function validateWatchRow(kind,data,allowEmpty=false){
  if(!Array.isArray(data)||data.length>1)throw Error('Сервер не подтвердил целостность истории просмотра.');
  if(!data.length){if(allowEmpty)return null;throw Error('Сервер не подтвердил сохранение истории просмотра.');}
  const row=data[0];
  if(row?.kind!==kind || !Number.isSafeInteger(row.revision) || row.revision<1 ||
     !Array.isArray(row.entries) || row.entries.length>30 || !row.entries.every(e=>validWatchEntry(kind,e)) ||
     new Set(row.entries.map(e=>String(e.id))).size!==row.entries.length)
    throw Error('Сервер вернул неполные данные истории. Локальные данные не изменены.');
  return {...row};
}
function cloudSchemaError(error){
  if(['42P01','PGRST205','PGRST204','42703'].includes(error?.code))
    return Object.assign(Error('Новое хранилище истории ещё не настроено. Вход и локальные данные сохранены. Обратитесь к администратору приложения.'),{status:error.status,code:error.code});
  return error;
}
async function readWatchRow(kind,session,context){
  ensureAccountContext(context);
  const data=await call(watchPath(kind),{session}).catch(e=>{throw cloudSchemaError(e);});
  ensureAccountContext(context);
  return validateWatchRow(kind,data,true);
}
function watchInput(kind,body){
  if(!Array.isArray(body)||body.length>30||!body.every(row=>validWatchEntry(kind,row)))
    throw Error('Некорректные данные истории просмотра. Локальные данные сохранены.');
  const rows=body.map(row=>{
    const base={id:String(row.id),title:row.title.slice(0,500),
      tr:String(row.tr||'').slice(0,160),trTitle:String(row.trTitle||'').slice(0,200),
      season:Number.isSafeInteger(Number(row.season))?Math.max(0,Number(row.season)):0,episode:Number(row.episode),hidden:!!row.hidden};
    if(kind==='continue')return {...base,poster:String(row.poster||'').slice(0,2048),
      kind:String(row.kind||'').slice(0,40),animeStatus:String(row.animeStatus||'').slice(0,40),at:String(row.at)};
    return {...base,episodeKey:String(row.episodeKey||'').slice(0,220),sourceKey:String(row.sourceKey||'').slice(0,220),
      sourceKind:String(row.sourceKind||'').slice(0,32),positionMs:milliseconds(row.positionMs),durationMs:milliseconds(row.durationMs),
      progressAt:String(row.progressAt||row.at)};
  });
  return rows;
}
function mergeWatchRows(kind,existing,incoming){
  const merged=new Map(existing.map(row=>[String(row.id),row]));let changed=false;
  for(const row of incoming){
    const key=String(row.id),previous=merged.get(key);
    // Server wins equal timestamps; avoids stale equal-time retries resetting resume state.
    if(!previous||watchTimestamp(kind,row)>watchTimestamp(kind,previous)){merged.set(key,row);changed=true;}
  }
  return {changed,rows:[...merged.values()].sort((a,b)=>watchTimestamp(kind,b)-watchTimestamp(kind,a)||String(a.id).localeCompare(String(b.id))).slice(0,30)};
}
function stableWatchJSON(v){
  if(Array.isArray(v))return '['+v.map(stableWatchJSON).join(',')+']';
  if(v && typeof v==='object')return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+stableWatchJSON(v[k])).join(',')+'}';
  return JSON.stringify(v);
}
async function writeWatchRows(kind,body,session,context){
  const incoming=watchInput(kind,body);
  if(!incoming.length)return {ok:true};
  // CAS is safe to repeat only after a positively acknowledged zero-row update
  // or explicit unique-constraint conflict. No write retries after timeout,
  // network errors, permission denials, rate limiting, or malformed responses.
  for(let attempt=0;attempt<3;attempt++){
    const current=await readWatchRow(kind,session,context);
    const merged=mergeWatchRows(kind,current?.entries||[],incoming);
    if(!merged.changed || stableWatchJSON(current?.entries||[])===stableWatchJSON(merged.rows))return {ok:true};
    if(new TextEncoder().encode(JSON.stringify(merged.rows)).length>120000)throw Error('Размер истории просмотра превышает лимит нового хранилища. Данные не удалены.');
    ensureAccountContext(context);
    let response;
    try{
      response=current
        ?await call(watchPath(kind,current.revision),{method:'PATCH',session,prefer:'return=representation',body:{entries:merged.rows}})
        :await call(watchTable+'?select=kind,entries,revision',{method:'POST',session,prefer:'return=representation',body:{kind,entries:merged.rows}});
    }catch(error){
      if(!current && error.status===409 && error.code==='23505')continue;
      throw cloudSchemaError(error);
    }
    ensureAccountContext(context);
    if(current && Array.isArray(response) && response.length===0)continue;
    const saved=validateWatchRow(kind,response);
    if((current?saved.revision!==current.revision+1:saved.revision!==1) ||
       stableWatchJSON(saved.entries)!==stableWatchJSON(merged.rows))
      throw Error('Сервер не подтвердил запись истории просмотра. Локальные данные сохранены.');
    return {ok:true};
  }
  throw Error('История просмотра изменилась на другом устройстве. Повторим синхронизацию позже.');
}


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

function isHeaderRejected(status,raw) {return status===431 || (status===400 && /request header or cookie too large|request header fields too large|request header (?:is )?too (?:large|long)|header field exceeds/i.test(String(raw||'').slice(0,4096)));}
// HTTP400/431 may mean the server's signed JWT no longer fits an HTTP header.
// No token is truncated, logged or sent to another origin. If server configuration
// was repaired since issuance, one normal refresh may provide a smaller token.
const HEADER_RECOVERY_COOLDOWN_MS=120000;
let headerRecovery=null;
function meaningfulHeaderShrink(oldSession,newSession) {
  return typeof newSession?.access_token==='string' && newSession.access_token!==oldSession.access_token &&
    newSession.access_token.length<8192 && newSession.access_token.length+128<oldSession.access_token.length;
}
async function recoverHeaderRead(error,oldSession,context,runRead) {
  if(!error?.headerRejected || (oldSession?.access_token?.length||0)<4096)throw error;
  ensureAccountContext(context);
  const current=readSession();
  if(current?.access_token!==oldSession.access_token) {
    if(meaningfulHeaderShrink(oldSession,current))return runRead(current);
    throw error;
  }
  let job=headerRecovery;
  if(!job || !contextMatches(job.context) || Date.now()>=job.until) {
    job={context,until:Date.now()+HEADER_RECOVERY_COOLDOWN_MS,promise:null};
    headerRecovery=job;
    // Token refresh is the ordinary supported Auth endpoint; no Authorization header.
    // It may be attempted only once in this cooldown; never resend an auth POST.
    job.promise=validSession(oldSession.access_token,{preserveOnRejection:true});
    job.promise.catch(()=>{}); // callers await the same flight
  }
  let renewed;
  try { renewed=await job.promise; } catch { ensureAccountContext(context);throw error; }
  ensureAccountContext(context);
  if(!meaningfulHeaderShrink(oldSession,renewed) || readSession()?.access_token!==renewed.access_token)throw error;
  return runRead(renewed); // one read on the newly issued, meaningfully smaller bearer
}

// Expose the operation, not a server page, token, personal fields or untrusted message.
function serviceReplyError(path, status, raw, session) {
  const phase=path.startsWith('/auth/v1/token?grant_type=refresh_token')?'продление входа':
    path==='/auth/v1/user'?'проверка профиля':path.startsWith('/rest/v1/tsuzuki_library')?'загрузка библиотеки':'запрос к аккаунту';
  const headerRejected=isHeaderRejected(status,raw);
  // This is a diagnostic hint only; never log the token, its contents, or the raw reply.
  const large=status===400 && (session?.access_token?.length||0)>=8192;
  const detail=headerRejected?'Сервер отклонил размер заголовка запроса.':
    large?'Ответ не в формате сервиса. Заголовок входа больше 8 КБ; это возможная, но не подтверждённая причина.':
    'Вместо ответа сервиса пришёл текст другого формата.';
  return Object.assign(Error('Этап: '+phase+' (HTTP '+status+'). '+detail),{status,phase,headerRejected,unexpectedFormat:true});
}

async function call(path, { method = 'GET', body, session, prefer } = {}) {
  if (!configured) throw Error('Облачные аккаунты ещё не подключены.');
  const headers = { apikey: publishableKey };
  if (session) headers.Authorization = 'Bearer ' + session.access_token;
  if (body) headers['Content-Type'] = 'application/json';
  if (prefer) headers.Prefer = prefer;
  verifyBoundSession(session,path);
  let response, raw;
  const native = channel && projectUrl === 'https://a1d419e3378260b83edd455d10ceee2d.supa.tatnet.cloud' &&
    ((method === 'POST' && path === '/auth/v1/token?grant_type=password') ||
     (method === 'GET' && (path === '/auth/v1/user' || path.startsWith('/rest/v1/tsuzuki_library?select='))));
  if (native) {
    response = await androidRequest(path,body,session);
    raw=await response.text();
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
      verifyBoundSession(session,path);
      response=await send(); // One read-only retry, same exact origin, within the original timeout.
    }
    raw=await response.text();
  } catch(e) {
    if(e?.accountChanged)throw e;
    throw Error(controller.signal.aborted ? networkErrors.timeout : networkErrors.network);
  } finally {
    clearTimeout(timer);
  }
  }
  verifyBoundSession(session,path);
  if(isHeaderRejected(response.status,raw))throw serviceReplyError(path,response.status,raw,session);
  let data;
  try { data = raw ? JSON.parse(raw) : null; }
  catch { throw serviceReplyError(path,response.status,raw,session); }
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

export async function validSession(rejectedAccess, {preserveOnRejection=false}={}) {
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
      const returned=identityOf(result);
      if(context.owner && (returned?.owner!==context.owner || (context.sid && returned.sid!==context.sid)))throw Error('Сервер не подтвердил владельца обновлённого входа. Сохранённые данные не изменены.');
      return contextMatches(context) && readSession()?.refresh_token === current.refresh_token ? saveSession(result,current.login) : readSession();
    } catch (error) {
      if (![400,401,403].includes(error.status) ||
          !['refresh_token_not_found','refresh_token_already_used','session_not_found','user_not_found'].includes(error.code)) throw error;
      if(preserveOnRejection)throw error;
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


/* Read all PostgREST pages within one time budget, without rewriting local data.
   Only read-only GET may retry; never retry login, refresh, writes, or access denials. */
let libraryInFlight;
const transientLibraryError=(message)=>Object.assign(Error(message),{libraryTransient:true});
function verifyLibrarySession(session) {
  if(readSession()?.access_token!==session.access_token) throw Object.assign(Error('Аккаунт изменился. Открой профиль снова.'),{accountChanged:true});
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
      // Only a positively classified oversized-header error may try one normal
      // refresh. On unknown 400/401/403/429, no repeat and no token rotation.
      let errorText='';
      if(response.status===400)try{errorText=await response.text();}catch{}
      else try{await response.body?.cancel()}catch{}
      if(isHeaderRejected(response.status,errorText))throw serviceReplyError(path,response.status,errorText,session);
      const msg=response.status===401||response.status===403?'Сервер библиотеки отклонил доступ. Вход не сброшен.':
        response.status===429?'Слишком много запросов к библиотеке. Попробуй позже.':'Запрос библиотеки отклонён (HTTP '+response.status+').';
      throw Object.assign(Error(msg),{status:response.status,libraryDenied:true});
    }
    raw=await response.text();
  } catch(e) {
    if(e?.headerRejected || e?.libraryTransient || e?.libraryDenied) throw e;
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
        if(!strictLibraryRow(row,last))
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
    if (!result?.access_token || typeof result.user?.email !== 'string' || result.user.email !== credentials.email) throw Error('Сервер не подтвердил вход в этот аккаунт.');
    if(operation!==authEpoch)throw Object.assign(Error('Вход отменён другим действием.'),{accountChanged:true});
    saveSession(result);
    return { login: displayLogin(result.user.email) };
  }
  if (path === 'me' && !configured) return { login: null };
  if(path==='logout'){
    const previous=readSession();++authEpoch;clearSession();
    if(previous?.access_token)await call('/auth/v1/logout?scope=local',{method:'POST',session:previous}).catch(()=>{});
    return;
  }
  const context=options.context===undefined?accountContext():options.context;
  const session = await validSession();
  if(session)ensureAccountContext(context);
  if (path === 'me') {
    if (!session) return { login: null };
    const verified=async active=>{
      const user=await call('/auth/v1/user',{session:active});
      if(context?.owner && user?.id!==undefined && user.id!==context.owner)throw Error('Сервер не подтвердил владельца профиля. Сохранённые данные не изменены.');
      if(typeof user?.email!=='string' || !user.email) throw Error('Сервер не подтвердил профиль.');
      if(readSession()?.access_token!==active.access_token) throw Error('Аккаунт изменился. Открой профиль снова.');
      const login=displayLogin(user.email);const latest=readSession();
      if(latest.login!==login)localStorage.setItem(sessionKey,JSON.stringify({...latest,login}));
      ensureAccountContext(context);return {login};
    };
    try {return await verified(session);}
    catch(e){
      if(e.headerRejected)return recoverHeaderRead(e,session,context,verified);
      if(e.status!==401 || !['bad_jwt','session_not_found','user_not_found','jwt_expired'].includes(e.code)) throw e;
      ensureAccountContext(context);
      const renewed=await validSession(session.access_token);
      if(renewed)ensureAccountContext(context);
      return renewed ? verified(renewed) : {login:null};
    }
  }
  if (!session) throw Object.assign(Error('Войдите в аккаунт.'), { status: 401 });
  if (path === 'friends') {
    return call('/rest/v1/rpc/tsuzuki_friends', { method: 'POST', session, body: body || {} });
  }
  if (path === 'profile') return call('/rest/v1/rpc/tsuzuki_public_profile', { method: 'POST', session, body: body || {} });
  if (path === 'profile-settings') return call('/rest/v1/rpc/tsuzuki_profile_settings', { method: 'POST', session, body: body || {} });
  if (path === 'friend-access') return call('/rest/v1/rpc/tsuzuki_friend_access', { method: 'POST', session, body: body || {} });
  if(path==='progress'||path==='continue'){
    if(method==='GET'){
      const read=async(active)=>((await readWatchRow(path,active,context))?.entries||[]);
      try{return await read(session);}catch(error){return recoverHeaderRead(error,session,context,read);}
    }
    if(method==='PUT')return writeWatchRows(path,body,session,context);
    throw Error('Некорректный запрос истории просмотра.');
  }
  const table = '/rest/v1/tsuzuki_library';
  if (method === 'GET') {try{return await readLibrary(session);}catch(error){return recoverHeaderRead(error,session,context,readLibrary);}}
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
