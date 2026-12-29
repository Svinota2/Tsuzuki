'use strict';
// A pending Promise with no live timer must never make this CLI silently pass.
let suiteCompleted=false;
process.once('beforeExit',()=>{if(!suiteCompleted){process.exitCode=1;console.error('Regression suite did not finish.');}});
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),A=require('node:assert/strict');
const root=process.argv[2]||path.resolve(__dirname,'..');
const {makeWatchTable}=require('./watch-table-fixture.cjs');
const plat={phone:'tsuzuki-phone-src/app/src/main/assets/www',tv:'tsuzuki-tv-src/app/src/main/assets/www',desktop:'tsuzuki-src/src/renderer'};
const key='tsuzuki.cloud.tatnet.session.v1';let pass=0,fail=0;
function text(p,n){return fs.readFileSync(path.join(root,plat[p],n),'utf8').replace(/^import .*?;\s*$/gm,'');}
function load(src,c){const names=[...src.matchAll(/^export\s+(?:async\s+)?(?:function|const|let|class)\s+(\w+)/gm)].map(x=>x[1]);vm.createContext(c); return vm.runInContext(src.replace(/\bexport /g,'')+'\n;({'+names.join(',')+'});',c);}
function scene(p,fetch,requestFn,saveData=()=>true){
 let map=new Map();const localStorage={getItem:k=>map.get(k)||null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};
 const base={localStorage,console:{warn(){}},atob,TextEncoder,AbortController,URLSearchParams,URL,Date,JSON,navigator:{},performance,setInterval:()=>1,clearInterval(){},setTimeout:()=>1,clearTimeout(){},
 document:{hidden:false,addEventListener(){},removeEventListener(){}},window:{dispatchEvent(){},addEventListener(){},api:{saveData}},CustomEvent:class{}};
 const set=w=>{const acc={access_token:'local.'+Buffer.from(JSON.stringify({sub:w,session_id:w+'-id'})).toString('base64url')+'.fixture',expires_at:2e10,refresh_token:'fixture-R-'+w,login:w};localStorage.setItem(key,JSON.stringify(acc));};
 set('A');const cloud=load(text(p,'views/cloud-api.js'),{...base,fetch:fetch||(()=>{throw Error('unexpected network');}),projectUrl:'https://synthetic.invalid',publishableKey:'p'});
 const st=load(text(p,'store.js'),{...base,titleOf:r=>r.russian||r.name||'',CONFIG:{STATUSES:[{id:'watching'},{id:'planned'},{id:'completed'}]}});
 const writes=[],all=[];const lib={A:[],B:[]};
 const request=async (route,method='GET',body,opt)=>{const who=cloud.accountContext()?.owner;all.push([who,route,method]);if(method!=='GET')writes.push([who,route,method,JSON.parse(JSON.stringify(body))]);if(requestFn){const v=await requestFn({who,route,method,body,opt,set,st});if(v!==undefined)return v;}
  if(method!=='GET')return {ok:true};if(route==='library')return lib[who]||[];return [];};
 const sy=load(text(p,'api/cloud-sync.js'),{...base,request,configured:true,store:st,accountContext:cloud.accountContext,contextMatches:cloud.contextMatches});
 sy.startCloudSync();return {set,cloud,st,sy,writes,all,lib};
}
function row(id,watched=0){return {id,title:'T',poster:'',status:'watching',watched};}
async function runImportButton(p,t,cap,rows,ownedRequest){
 const ui=text(p,'views/account.js').replace(/\r/g,'');const start=ui.indexOf("button(unbound?'Привязать локальную библиотеку'");const end=ui.indexOf("},'btn",start);A.ok(start>0&&end>start);
 const fun=ui.slice(ui.indexOf('async()=>{',start),end+1);
 const cx={feedback:{textContent:""},store:t.st,expected:cap,rows,ownedGuard:()=>t.cloud.ensureAccountContext(cap),cloudSyncOwnerBlocked:t.sy.cloudSyncOwnerBlocked,
  ownedRequest,library:async()=>{},syncNow:()=>{}};
 vm.createContext(cx);return vm.runInContext('('+fun+')()',cx);
}
async function test(p,name,fn){try{await fn();pass++;console.log('PASS',p,name);}catch(e){fail++;console.log('FAIL',p,name,e.message);}}
const defer=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
const res=x=>({status:200,ok:true,text:async()=>JSON.stringify(x)});
(async()=>{for(const p of Object.keys(plat)){
 await test(p,'A-owned removal not sent as B',async()=>{const t=scene(p);t.st.getState().prefs.cloudOwner='A';t.st.getState().prefs.cloudDeletes={'80':{owner:'A',at:'2026-01-03T00:00:00Z'}};t.set('B');await t.sy.syncNow();A.equal(t.writes.length,0);A.equal(Object.keys(t.st.getState().prefs.cloudDeletes).length,1);});
 await test(p,'switch during deletion does not send second to B',async()=>{const w=defer(),started=defer();const t=scene(p,null,async({method})=>{if(method==='DELETE'){started.resolve();await w.promise;}});
  t.st.getState().prefs.cloudOwner='A';t.st.getState().prefs.cloudDeletes={'80':{owner:'A',at:'a'},'81':{owner:'A',at:'b'}};t.lib.A=[row(80),row(81)];
  let timed;const work=t.sy.syncNow();await Promise.race([started.promise,new Promise((_,j)=>timed=setTimeout(()=>j(Error('did not dispatch first delete')),350))]).finally(()=>clearTimeout(timed));t.set('B');w.resolve();await work;
  A.equal(t.writes.filter(x=>x[0]==='B').length,0);A.equal(t.st.getState().prefs.cloudDeletes[81].owner,'A');});
 await test(p,'watch progress write never touches auth metadata or concurrent continuation',async()=>{
   const metadata={color:'old'};
   const db=makeWatchTable({},(req,rows)=>{
     if(req.kind==='progress'&&req.method==='GET'){
       metadata.color='new';rows.continue={kind:'continue',revision:2,entries:[{id:'6',title:'concurrent',episode:2,at:'2026-12-01'}]};
     }
   });
   const t=scene(p,db.fetch);await t.cloud.api('progress','PUT',[{id:'4',title:'new',episode:1,positionMs:2000,progressAt:'2026-12-01T00:00:00Z'}]);
   A.deepEqual(metadata,{color:'new'});A.equal(db.rows.continue.entries[0].id,'6');A.equal(db.rows.progress.entries[0].positionMs,2000);
   A.deepEqual(db.calls.map(r=>[r.method,r.kind]),[['GET','progress'],['POST','progress']]);
 });
 await test(p,'fresh-device resume on equal date',async()=>{const t=scene(p);const at='2026-12-25T05:10:00Z';t.st.applyCloudContinue([{id:'7',title:'Test',episode:2,at}]);const changed=t.st.applyCloudProgress([{id:'7',title:'Test',episode:2,episodeKey:'2',positionMs:22000,durationMs:60000,progressAt:at}]);A.equal(changed,1);A.equal(t.st.getState().online[7].positionMs,22000);});
 await test(p,'sparse watched episode identity survives count-only sync',async()=>{const t=scene(p);t.st.getState().library[7]={id:7,status:'watching',watched:[3,7],episodes:30};t.st.applyCloudRows([row(7,2)]);A.deepEqual(Array.from(t.st.getState().library[7].watched),[3,7]);});
 await test(p,'unknown time is not zero',async()=>{const t=scene(p);t.st.getState().online[7]={id:7,title:'Test',episode:2,positionMs:null,durationMs:null};A.equal(t.st.getCloudProgress().length,0);});
 await test(p,'unknown legacy delete cannot be attributed by title-in-snapshot',async()=>{const t=scene(p);t.set('B');t.st.getState().prefs.cloudSnapshot={account:'B',savedAt:'2026-01-03T00:00:00Z',rows:{80:row(80)}};t.st.getState().prefs.cloudDeletes={'80':'2026-01-02T00:00:00Z'};t.lib.B=[row(80)];await t.sy.syncNow();A.equal(t.writes.filter(x=>x[2]==='DELETE').length,0);});
 await test(p,'two reads of colliding initial library never schedule an unrequested write',async()=>{const t=scene(p);t.set('B');t.st.getState().library[7]={id:7,title:'local-A',status:'watching',watched:[3,7],episodes:30,updatedAt:'2020-01-01T00:00:00Z'};t.lib.B=[row(7,1)];await t.sy.syncNow();await t.sy.syncNow();A.equal(t.writes.filter(x=>x[1]==='library').length,0);A.deepEqual(Array.from(t.st.getState().library[7].watched),[3,7]);});
 await test(p,'verified same owner pulls a new episode and pushes only next local edit',async()=>{
   const t=scene(p);t.st.getState().prefs.cloudOwner='A';t.st.getState().prefs.cloudSnapshot={account:'A',savedAt:'2026-01-03T00:00:00Z',rows:{7:row(7,2)}};
   t.st.getState().library[7]={id:7,title:'T',watched:[1,2],episodes:30,status:'watching',updatedAt:'2020-01-01T00:00:00Z'};t.lib.A=[row(7,3)];
   await t.sy.syncNow();A.deepEqual(Array.from(t.st.getState().library[7].watched),[1,2,3]);A.equal(t.writes.length,0);
   t.st.getState().library[7].watched=[1,2,3,4];t.st.getState().library[7].updatedAt=new Date().toISOString();
   await t.sy.syncNow();const puts=t.writes.filter(r=>r[0]==='A'&&r[1]==='library'&&r[2]==='PUT');A.equal(puts.length,1);A.equal(puts[0][3][0].watched,4);
 });
 await test(p,'explicit import button binds only the selected account and missing titles',async()=>{
   const t=scene(p);t.set('B');const records=t.st.getState().library;for(const id of [3,7])records[id]={id,title:'Demo'+id,poster:'',status:'watching',watched:[1,2],episodes:30,updatedAt:'2020-01-01T00:00:00Z'};
   const existing=[row(3,5)];t.lib.B=existing;await t.sy.syncNow();A.deepEqual(t.writes,[]);A.ok(t.st.needsCloudBinding());const cap=t.cloud.accountContext();let uploaded=[];
   const ui=text(p,'views/account.js').replace(/\r/g,'');const start=ui.indexOf("button(unbound?'Привязать локальную библиотеку'");const end=ui.indexOf("},'btn",start);A.ok(start>0&&end>start);const fun=ui.slice(ui.indexOf('async()=>{',start),end+1);
   const cx={feedback:{textContent:""},store:t.st,expected:cap,rows:existing,ownedGuard:()=>t.cloud.ensureAccountContext(cap),cloudSyncOwnerBlocked:t.sy.cloudSyncOwnerBlocked,
    ownedRequest:async(route,method,data)=>{A.equal(route,'library');A.equal(method,'POST');A.equal(t.cloud.accountContext().owner,'B');uploaded.push(...Array.from(data,x=>x.id));},library:async()=>{},syncNow:()=>{}};
   vm.createContext(cx);await vm.runInContext('('+fun+')()',cx);A.deepEqual(uploaded,[7]);A.equal(t.st.getCloudOwner(),'B');A.equal(t.st.needsCloudBinding(),false);
 });
 await test(p,'failed durable account binding sends nothing and stays owner-scoped',async()=>{
   let allowed=false,writes=0;
   const t=scene(p,null,null,()=>allowed);
   t.st.getState().library[7]={id:7,title:'Fixture',poster:'',status:'watching',watched:[1],updatedAt:'2020-01-01'};
   const cap=t.cloud.accountContext();
   await A.rejects(runImportButton(p,t,cap,[],async()=>{writes++;}),/не отправлены/i);
   A.equal(writes,0);A.equal(t.st.getCloudOwner(),'A');A.equal(t.st.needsCloudBinding(),true);
   await t.sy.syncNow();A.equal(t.writes.length,0);
   allowed=true;await runImportButton(p,t,cap,[],async()=>{writes++;});
   A.equal(writes,1);A.equal(t.st.needsCloudBinding(),false);
 });
 await test(p,'account switch during durable binding cannot upload to either account',async()=>{
   const saved=defer(),started=defer();let writes=0;
   const t=scene(p,null,null,()=>{started.resolve();return saved.promise;});
   t.st.getState().library[7]={id:7,title:'Fixture',poster:'',status:'watching',watched:[1],updatedAt:'2020-01-01'};
   const cap=t.cloud.accountContext(), job=runImportButton(p,t,cap,[],async()=>{writes++;});
   await started.promise;A.equal(t.st.needsCloudBinding(),true);
   t.set('B');saved.resolve(true);await A.rejects(job,e=>e.accountChanged);
   A.equal(writes,0);A.equal(t.st.getCloudOwner(),'A');A.equal(t.sy.cloudSyncOwnerBlocked(),true);
 });
 await test(p,'partial manual import cannot be attached to a second account',async()=>{
   let durableOwner=null,calls=0;
   const t=scene(p,null,null,state=>{durableOwner=state.prefs.cloudOwner;return true;});
   for(let id=1;id<=101;id++)t.st.getState().library[id]={id,title:'Fixture'+id,poster:'',status:'watching',watched:[1],updatedAt:'2020-01-01'};
   const cap=t.cloud.accountContext();
   await A.rejects(runImportButton(p,t,cap,[],async(route,method,data)=>{
     t.cloud.ensureAccountContext(cap);A.equal(durableOwner,'A');A.equal(t.st.getCloudOwner(),'A');calls++;
     A.equal(data.length,100);t.set('B');t.cloud.ensureAccountContext(cap);
   }),e=>e.accountChanged);
   A.equal(calls,1);A.equal(t.st.getCloudOwner(),'A');A.equal(t.sy.cloudSyncOwnerBlocked(),true);
   const other=t.cloud.accountContext();
   await A.rejects(runImportButton(p,t,other,[],async()=>{calls++;}),/другому аккаунту/);
   A.equal(calls,1);
 });
 }suiteCompleted=true;console.log({pass,fail});if(fail)process.exitCode=1;})().catch(err=>{console.error(err);process.exit(1)});
