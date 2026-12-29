import { projectUrl, publishableKey } from '../views/cloud-config.js';
import { accountContext, contextMatches, ensureAccountContext, validSession } from '../views/cloud-api.js';

const errors = {
  user_not_found: 'Сначала друг должен войти в бета-версию.',
  not_friends: 'Приглашать можно только друзей.',
  invite_invalid: 'Приглашение уже использовано или истекло.',
  room_closed: 'Комната закрыта.',
  room_full: 'В комнате уже три участника.',
  stale_or_not_host: 'Состояние изменилось или команда доступна только ведущему.',
  self: 'Себя пригласить нельзя.',
};
const deadline=10000;
const roomError=(message,code='room_transport')=>Object.assign(new Error(message),{code});
const malformed=()=>roomError('Сервер комнат вернул неожиданный ответ.');
const uncertain='Подтверждение действия не получено. Обнови комнату перед повтором.';
const expired=mutating=>Object.assign(roomError(mutating?uncertain:'Сервер комнат не ответил вовремя.'),{name:'TimeoutError'});
const denied=status=>status===429?'Слишком много запросов. Попробуй позже.'
  :status>=500?'Сервер комнат временно недоступен.'
  :status===401?'Сервер не подтвердил вход в аккаунт Tsuzuki.'
  :status===403 || status===451?'Сервер ограничил доступ к комнате.'
  :'Сервер отклонил запрос. Проверь доступ к комнате.';

function isReply(path,reply) {
  if(path==='rpc/tsuzuki_watch_beta_enabled')return typeof reply==='boolean';
  if(!path.startsWith('rpc/'))return Array.isArray(reply);
  if(!reply || typeof reply!=='object' || Array.isArray(reply))return false;
  switch(path.slice('rpc/tsuzuki_watch_'.length)){
    case 'lobby': return Array.isArray(reply.invites)&&Array.isArray(reply.rooms);
    case 'shared_plans': return reply.ok===true&&Array.isArray(reply.titles);
    case 'snapshot': return reply.ok===true&&!!reply.room&&typeof reply.room==='object'&&!Array.isArray(reply.room)&&Array.isArray(reply.members);
    case 'create': case 'accept': return reply.ok===true&&typeof reply.room_id==='string'&&!!reply.room_id;
    default: return reply.ok===true;
  }
}

export async function roomRequest(path, body) {
  retireStale();
  const context=accountContext();
  if(!context)throw roomError('Войдите в аккаунт Tsuzuki.','room_login');
  // One deadline including a shared auth refresh and body decoding. A timed-out
  // refresh is not cancelled globally; its late completion cannot dispatch this call.
  const mutating=body!==undefined&&!['lobby','beta_enabled','snapshot','shared_plans'].some(k=>path==='rpc/tsuzuki_watch_'+k);
  let timer,finished=false,sent=false;
  const controller=new AbortController();
  const guard=()=>{if(finished)throw expired(sent&&mutating);ensureAccountContext(context);};
  const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>{finished=true;reject(expired(sent&&mutating));controller.abort();},deadline);});
  const run=async()=>{
    const session=await validSession();guard();
    if(!session?.access_token)throw roomError('Войдите в аккаунт Tsuzuki.','room_login');
    let result;
    try {
      sent=true;result=await fetch(projectUrl+'/rest/v1/'+path,{
        method:body===undefined?'GET':'POST',
        headers:{apikey:publishableKey,Authorization:'Bearer '+session.access_token,'Content-Type':'application/json'},
        body:body===undefined?undefined:JSON.stringify(body),credentials:'omit',cache:'no-store',redirect:'error',signal:controller.signal,
      });
    } catch {guard();throw roomError(mutating?uncertain:'Не удалось связаться с сервером комнат.');}
    guard();
    let reply;
    try {reply=await result.json();}
    catch {guard();throw result.ok?malformed():roomError(denied(result.status),'room_http_'+result.status);}
    guard();
    if(!result.ok || reply?.ok===false) {
      // Only safe, known routing info is returned to the UI; never expose HTML,
      // request bodies, tokens or a backend diagnostic as an exception code.
      const raw=reply?.error??reply?.message;
      const code=typeof raw==='string'&&(/^[a-z_]{1,64}$/.test(raw)||raw==='not a member')?raw:'room_http_'+result.status;
      throw roomError(Object.prototype.hasOwnProperty.call(errors,code)?errors[code]:denied(result.status),code);
    }
    if(!isReply(path,reply))throw malformed();
    return reply;
  };
  try {return await Promise.race([run(),timeout]);} finally {finished=true;clearTimeout(timer);}
}

export const roomRpc = (method, body = {}) => roomRequest('rpc/tsuzuki_watch_'+method,body);
const scriptJobs=new Map();
export function loadScript(name) {
  const url=new URL(name,import.meta.url).href;
  if(scriptJobs.has(url))return scriptJobs.get(url);
  const previous=[...document.scripts].find(s=>s.src===url);
  if(previous?.dataset.loaded==='true' || (name==='supabase.js'&&typeof globalThis.supabase?.createClient==='function') ||
    (name==='../vendor/hls.min.js'&&typeof globalThis.Hls==='function'))return Promise.resolve();
  const job=new Promise((resolve,reject)=>{
    const script=previous??document.createElement('script');
    const done=ok=>{
      clearTimeout(timer);
      script.removeEventListener('load',okFn);script.removeEventListener('error',badFn);
      if(ok){script.dataset.loaded='true';resolve();}
      else{script.remove();reject(roomError('Не удалось загрузить компонент комнаты.'));}
    };
    const okFn=()=>done(true),badFn=()=>done(false);
    const timer=setTimeout(badFn,deadline);
    script.addEventListener('load',okFn);script.addEventListener('error',badFn);
    if(!previous){try{script.src=url;document.head.append(script);}catch{badFn();}}
  });
  scriptJobs.set(url,job);job.finally(()=>{if(scriptJobs.get(url)===job)scriptJobs.delete(url);}).catch(()=>{});
  return job;
}

// One SDK client/channel per room and account generation, shared among mounted
// consumers. Supabase owns reconnects; listeners and tokens stay account-bound.
const rooms=new Map();
function retireStale(){for(const r of rooms.values())if(!contextMatches(r.context))r.stop();}
export async function subscribeRoom(roomId,onChange,onStatus) {
  retireStale();
  const context=accountContext();if(!context)throw roomError('Войдите в аккаунт Tsuzuki.','room_login');
  await loadScript('supabase.js');ensureAccountContext(context);retireStale();
  const key=String(roomId),consumer={onChange,onStatus};let record=rooms.get(key);
  if(!record){
    const r={context,subs:new Set(),closed:false,status:null,client:null,channel:null};record=r;
    r.stop=()=>{
      if(r.closed)return;r.closed=true;r.subs.clear();
      if(rooms.get(key)===r)rooms.delete(key);
      if(r.channel){
        // This is a dedicated SDK client. Disconnect it even on a failed or
        // timed-out unsubscribe; do not allow its reconnect timer to linger.
        let released=false;
        const release=()=>{if(released)return;released=true;clearTimeout(timer);
          Promise.resolve().then(()=>r.client.realtime?.disconnect()).catch(()=>{});};
        const timer=setTimeout(release,2000);
        Promise.resolve().then(()=>r.client.removeChannel(r.channel)).then(release,release);
      }
    };
    rooms.set(key,r);r.subs.add(consumer);
    const active=()=>{if(!r.closed&&!contextMatches(context))r.stop();return !r.closed;};
    const emit=(method,...args)=>{if(!active())return;for(const s of [...r.subs])if(r.subs.has(s))s[method]?.(...args);};
    try {
      r.client=globalThis.supabase.createClient(projectUrl,publishableKey,{accessToken:async()=>{
        if(!active())return null;
        try {const s=await validSession();return active()?s?.access_token??null:null;}
        catch(e){if(!active())return null;throw e;}
      }});
      r.channel=r.client.channel('tsuzuki-watch-'+key);
      for(const [table,column] of [['tsuzuki_watch_rooms','id'],['tsuzuki_watch_members','room_id'],['tsuzuki_watch_messages','room_id']]){
        r.channel.on('postgres_changes',{event:'*',schema:'public',table,filter:column+'=eq.'+key},(...a)=>emit('onChange',...a));
      }
      r.channel.subscribe((status,...extra)=>{if(active()){r.status=status;emit('onStatus',status,...extra);}});
    } catch(e){r.stop();throw e;}
  }else{
    record.subs.add(consumer);
    if(record.status!==null)consumer.onStatus?.(record.status);
  }
  return ()=>{record.subs.delete(consumer);if(!record.subs.size)record.stop();};
}
