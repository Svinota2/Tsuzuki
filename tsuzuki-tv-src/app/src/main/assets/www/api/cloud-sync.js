// Account synchronization. A device has one local library; never mix the
// unpartitioned local library, queues or progress of two cloud accounts.
import { api as request, configured, accountContext, contextMatches } from '../views/cloud-api.js';
import * as store from '../store.js';

const INTERVAL_MS=15000, PUSH_DEBOUNCE_MS=1000, META_INTERVAL_MS=60000;
let started=false, timer=null, initialTimer=null, pushTimer=null, unsubscribe=null;
let generation=0, inFlight=null, applyingRemote=false, startedAt=0;
let accountId=null, accountEpoch=null, lastRemote=new Map(), firstPull=true, lastMetaAt=0;
let ownedBeforeFirstPull=false, syncBaseline=0, retryAt=0, failedSyncs=0;
let touchedDuringRun=false, pendingForce=false;
const metaState=new Map();
const dirtyIds=new Set(), removedIds=new Set();
const time=v=>{const t=Date.parse(v||'');return Number.isFinite(t)?t:0;};
const count=e=>Array.isArray(e?.watched)?e.watched.length:0;
const recent=e=>time(e?.updatedAt)>=syncBaseline;
const match=(e,r)=>!!e && !!r && String(e.status||'planned')===String(r.status||'planned') && count(e)===Number(r.watched);
const body=e=>({id:e.id,title:String(e.title||'Без названия').slice(0,500),poster:e.poster||'',status:e.status||'planned',watched:count(e)});
function assertJob(job){
  if(!started||generation!==job.generation||!contextMatches(job.context)||store.getCloudOwner()&&store.getCloudOwner()!==job.context.owner)
    throw Object.assign(Error('Владелец синхронизации изменился.'),{accountChanged:true});
}
async function call(job,path,method='GET',data){
  assertJob(job);
  const value=await request(path,method,data,{context:job.context});
  assertJob(job);
  return value;
}
function dispatch(status){try{window.dispatchEvent(new CustomEvent('tsuzuki:cloud-sync',{detail:{status}}));}catch{}}
export function cloudSyncOwnerBlocked(context=accountContext()){
  const owner=store.getCloudOwner();return Boolean(owner && context?.owner && context.owner!==owner);
}
function local(fn){applyingRemote=true;try{return fn();}finally{applyingRemote=false;}}
function resetAccount(owner){
  accountId=owner;lastRemote=new Map();firstPull=true;lastMetaAt=0;
  retryAt=0;failedSyncs=0;dirtyIds.clear();removedIds.clear();metaState.clear();
  ownedBeforeFirstPull=store.getCloudOwner()===owner;
  const saved=store.getCloudSnapshot();
  syncBaseline=ownedBeforeFirstPull?(time(saved?.savedAt)||startedAt):Date.now();
  if(saved?.account===owner && saved.rows){
    lastRemote=new Map(Object.entries(saved.rows).map(([id,row])=>[id,{id:Number(id),status:row.status,watched:row.watched}]));
  }
}
function saveSnapshot(job){
  assertJob(job);
  const rows=Object.fromEntries([...lastRemote].map(([id,r])=>[id,{status:r.status,watched:Number(r.watched)}]));
  local(()=>store.setCloudSnapshot({account:job.context.owner,savedAt:new Date().toISOString(),rows}));
}
async function syncLibrary(job){
  // Fetch and validate all pages before doing anything with local data.
  const rows=await call(job,'library');
  if(!Array.isArray(rows))throw Error('Неполный ответ библиотеки.');
  local(()=>{if(!store.bindCloudOwner(job.context.owner))throw Error('Локальная библиотека принадлежит другому аккаунту.');});
  assertJob(job);
  const next=new Map(rows.map(r=>[String(r.id),r]));
  const deletions=new Map(store.getCloudDeletes(job.context.owner).map(item=>[item.id,item]));
  // Keep actual local edits, including edits made while awaiting the server.
  // A pre-existing unowned local library is not pushed into a newly signed-in account.
  const toApply=[];
  for(const row of rows){
    const id=String(row.id), old=lastRemote.get(id), entry=store.getEntry(id);
    if(deletions.has(id))continue;
    if(entry && (dirtyIds.has(id) || (old && !match(entry,old)) || (!old && recent(entry))) && !match(entry,row)){
      dirtyIds.add(id);continue;
    }
    toApply.push(row);
  }
  const gone=[];
  for(const [id,old] of lastRemote){
    if(next.has(id))continue;
    const entry=store.getEntry(id);
    if(entry && !match(entry,old)){dirtyIds.add(id);continue;}
    if(!deletions.has(id)){gone.push(id);removedIds.add(id);}
  }
  local(()=>{store.applyCloudRows(toApply);if(gone.length)store.applyCloudDeletions(gone);});
  lastRemote=next;
  // An explicit deletion is sent only to its owning account, and only if a
  // fresh read shows the entry still exists. Unverified legacy queue stays local.
  for(const [id,item] of deletions){
    assertJob(job);
    if(store.getEntry(id))continue;
    if(!store.getCloudDeletes(job.context.owner).some(x=>x.id===id&&x.marker===item.marker))continue;
    if(lastRemote.has(id))await call(job,'library','DELETE',{id:Number(id)});
    local(()=>store.clearCloudDeletes([item]));lastRemote.delete(id);removedIds.add(id);
    if(store.getEntry(id))dirtyIds.add(id); // re-added while deletion was in flight
  }
  const changes=[];
  for(const e of store.listEntries('all')){
    const id=String(e.id);
    if(e.manual||!Number.isSafeInteger(Number(e.id))||Number(e.id)<=0||(!e.status&&!count(e)))continue;
    if(!dirtyIds.has(id) && !recent(e))continue;
    if(!match(e,lastRemote.get(id)))changes.push(body(e));
  }
  for(let offset=0;offset<changes.length;offset+=100){
    const batch=changes.slice(offset,offset+100).filter(item=>{const e=store.getEntry(item.id);return e && match(e,item);});
    if(!batch.length)continue;
    await call(job,'library','PUT',batch);
    for(const item of batch){
      const id=String(item.id);lastRemote.set(id,item);removedIds.delete(id);
      if(match(store.getEntry(id),item))dirtyIds.delete(id);else dirtyIds.add(id);
    }
  }
  saveSnapshot(job);
  firstPull=false;ownedBeforeFirstPull=true;
}
async function syncMetadata(job,path,get,apply,timeField,force){
  const before=get();
  if(!force && metaState.get(path)===JSON.stringify(before))return;
  const remote=await call(job,path);
  if(!Array.isArray(remote))throw Error('Неполный ответ позиции просмотра.');
  const map=new Map(remote.map(row=>[String(row.id),row]));
  // The store now persists owner-scoped watch removal markers and creates hidden
  // rows; keep sync eligible to send that marker (or later explicit re-open).
  local(()=>apply(remote));
  const compared=get();
  const incoming=compared.filter(row=>{
    const old=map.get(String(row.id));
    const ts=time(row[timeField]||row.at);
    return old?ts>time(old[timeField]||old.at):ts>=syncBaseline;
  });
  if(incoming.length)await call(job,path,'PUT',incoming);
  // Record exactly the rows compared/sent, not edits during the last await.
  metaState.set(path,JSON.stringify(compared));
}
async function tick(force=false){
  if(!started||!configured||document.hidden)return;
  const context=accountContext();
  if(!context?.owner)return;
  if(cloudSyncOwnerBlocked(context)){dispatch('owner-blocked');return;}
  if(store.needsCloudBinding()){dispatch('needs-binding');return;}
  if(inFlight){if(force)pendingForce=true;return inFlight.promise;}
  if(context.owner!==accountId)resetAccount(context.owner);
  if(context.epoch!==accountEpoch){accountEpoch=context.epoch;retryAt=0;failedSyncs=0;}
  if(!force&&performance.now()<retryAt)return;
  const job={generation,context};
  inFlight=job;touchedDuringRun=false;
  job.promise=(async()=>{
    try{
      await syncLibrary(job);
      const nextMeta=force||!lastMetaAt||(performance.now()-lastMetaAt>=META_INTERVAL_MS);
      await syncMetadata(job,'continue',store.getCloudContinue,store.applyCloudContinue,'at',nextMeta);
      await syncMetadata(job,'progress',store.getCloudProgress,store.applyCloudProgress,'progressAt',nextMeta);
      if(nextMeta)lastMetaAt=performance.now()||1;
      failedSyncs=0;retryAt=0;dispatch('synced');
    }catch(error){
      // Do not clear the session or data on a temporary failure. Separate manual
      // retries from automatic polling: generic 400/429 must not spam refresh POST.
      if(!error?.accountChanged){
        failedSyncs=Math.min(failedSyncs+1,6);
        retryAt=performance.now()+Math.max(error?.status===429?60000:5000,Math.min(300000,5000*2**failedSyncs));
        dispatch('failed');
        // Error text is already safe, but never log a server payload or token.
        if(error && error.status!==401)console.warn('Облачная синхронизация:',error.message||'ошибка');
      }
    }finally{
      if(inFlight===job){
        inFlight=null;
        if(started&&generation===job.generation){
          if(pendingForce){pendingForce=false;scheduleSync(true);}
          else if(touchedDuringRun)scheduleSync();
        }
      }
    }
  })();
  return job.promise;
}
function scheduleSync(force=false){
  if(!started)return;
  clearTimeout(pushTimer);pushTimer=setTimeout(()=>{pushTimer=null;void tick(force);},force?0:PUSH_DEBOUNCE_MS);
}
export function syncNow(){if(!started)return;clearTimeout(pushTimer);pushTimer=null;return tick(true);}
const onVisibility=()=>{if(!document.hidden)void tick();};
export function startCloudSync(){
  if(started||!configured)return;
  started=true;startedAt=Date.now();generation++;
  unsubscribe=store.onChange(()=>{if(!applyingRemote){if(inFlight)touchedDuringRun=true;scheduleSync();}});
  timer=setInterval(()=>void tick(),INTERVAL_MS);initialTimer=setTimeout(()=>void tick(),800);
  document.addEventListener('visibilitychange',onVisibility);
}
export function stopCloudSync(){
  started=false;generation++;clearInterval(timer);clearTimeout(initialTimer);clearTimeout(pushTimer);
  timer=initialTimer=pushTimer=null;unsubscribe?.();unsubscribe=null;
  document.removeEventListener('visibilitychange',onVisibility);
  // Keep the old flight reference until it completes so a restart never overlaps
  // old/new writes. Its generation guard prevents applying a late reply.
  accountId=null;retryAt=0;failedSyncs=0;pendingForce=false;
}
