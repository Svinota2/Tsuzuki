import assert from 'node:assert/strict';
const device=process.argv[2]||'desktop',base=device==='desktop'?'../tsuzuki-src/src/renderer':'../tsuzuki-'+device+'-src/app/src/main/assets/www';
const db=new Map(),sessionKey='tsuzuki.cloud.tatnet.session.v1';
globalThis.window=globalThis;
globalThis.localStorage={getItem:k=>db.get(k)??null,setItem:(k,v)=>db.set(k,v),removeItem:k=>db.delete(k)};
function owner(name='test-a',expires=3600){localStorage.setItem(sessionKey,JSON.stringify({login:name,access_token:'fixture-'+name,refresh_token:'fixture-refresh',expires_at:Math.floor(Date.now()/1000)+expires}));}
const nativeTimer=setTimeout;
globalThis.setTimeout=(cb,ms,...a)=>nativeTimer(cb,ms===10000||ms===2000?20:ms,...a);
const tick=ms=>new Promise(r=>nativeTimer(r,ms));
function envelope(data,status=200){return {ok:status>=200&&status<300,status,json:async()=>data};}
function malformed(status=200){return {...envelope(null,status),json:async()=>{throw SyntaxError('HTML FIXTURE');}};}
let currentDoc;
class Script extends EventTarget{constructor(){super();this.dataset={};}remove(){currentDoc.scripts=currentDoc.scripts.filter(x=>x!==this);}}
function fakeDom(){currentDoc={scripts:[],createElement:()=>new Script(),head:{append(s){currentDoc.scripts.push(s);}}};globalThis.document=currentDoc;}
function fakeSdk(){const instances=[];globalThis.supabase={createClient(url,key,opts){const inst={opts,removed:0,disconnected:0,events:[],channelCalls:0,client:null};
 const channel={on(event,filter,fn){inst.events.push(fn);return this;},subscribe(fn){inst.onStatus=fn;fn('SUBSCRIBED');return this;}};
 inst.client={channel(){inst.channelCalls++;return channel;},async removeChannel(){inst.removed++;return 'ok';},realtime:{async disconnect(){inst.disconnected++;}}};instances.push(inst);return inst.client;}};return instances;}
let i=0,passed=0;
async function check(name,work){
 owner();fakeDom();delete globalThis.supabase;globalThis.fetch=async()=>{throw Error('unexpected fixture IO');};
 const t=await import(base+'/watch-together/transport.js?tests='+ ++i);
 let timer;
 try{await Promise.race([work(t),new Promise((_,j)=>timer=nativeTimer(()=>j(Error('did not settle')),170))]);console.log('PASS',device,name);passed++;}
 catch(e){process.exitCode=1;console.error('FAIL',device,name,e.message);}finally{clearTimeout(timer);}
}
await check('a real false beta flag is not an error; failures use status without body/keys',async t=>{
 let n=0;globalThis.fetch=async()=> ++n===1?envelope(false):malformed(429);
 assert.equal(await t.roomRpc('beta_enabled'),false);
 await assert.rejects(t.roomRpc('chat',{}),e=>e.message.includes('Слишком много')&&!e.message.includes('HTML FIXTURE'));assert.equal(n,2);
});
await check('malformed successful JSON/wrong shape rejected; replies are never fabricated',async t=>{
 for(const payload of [malformed(200),envelope(null),envelope({rows:[]})]){globalThis.fetch=async()=>payload;await assert.rejects(t.roomRpc('lobby'),{code:'room_transport'});}
 globalThis.fetch=async()=>envelope({ok:true});await assert.rejects(t.roomRpc('create',{}),{code:'room_transport'});
});
await check('single RPC write uses same host, no redirects, no cookies; no automatic replay on 503',async t=>{
 let calls=0;globalThis.fetch=async(u,o)=>{calls++;assert.equal(o.method,'POST');assert.equal(o.credentials,'omit');assert.equal(o.redirect,'error');assert.equal(new URL(u).pathname,'/rest/v1/rpc/tsuzuki_watch_chat');return malformed(503);};
 await assert.rejects(t.roomRpc('chat',{p_client_id:'fixture'}),{code:'room_http_503'});assert.equal(calls,1);
});
await check('room_closed / not a member remain recognizable to UI',async t=>{
 globalThis.fetch=async()=>envelope({ok:false,error:'room_closed'});await assert.rejects(t.roomRpc('snapshot'),{code:'room_closed'});
 globalThis.fetch=async()=>envelope({message:'not a member'},400);await assert.rejects(t.roomRpc('snapshot'),{code:'not a member'});
});
await check('changing account before fetch cannot send the action as the new user',async t=>{
 let calls=0;globalThis.fetch=async()=>{calls++;return envelope({ok:true});};const p=t.roomRpc('leave',{});owner('test-b');await assert.rejects(p,e=>e.accountChanged===true);assert.equal(calls,0);
});
await check('switch during body read discards old private result',async t=>{
 let release;globalThis.fetch=async()=>({...envelope(null),json:()=>new Promise(r=>release=r)});
 const p=t.roomRpc('lobby');await tick(1);owner('test-b');release({rooms:[],invites:[]});await assert.rejects(p,e=>e.accountChanged===true);
});
await check('deadline covers stalled auth; late auth never sends a mutation',async t=>{
 let unblock;let calls=0;
 Object.defineProperty(globalThis.navigator,'locks',{configurable:true,value:{request:()=>new Promise(r=>unblock=r)}});
 try{owner('test-a',-5);globalThis.fetch=async()=>{calls++;return envelope({ok:true});};const p=t.roomRpc('chat',{});await assert.rejects(p,{name:'TimeoutError'});
 unblock({access_token:'fixture-test-a'});await tick(1);assert.equal(calls,0);}finally{unblock?.(null);delete navigator.locks;}
});
await check('deadline terminates a hung response body and aborts its own signal',async t=>{
 let sig,calls=0;globalThis.fetch=async(_,o)=>{calls++;sig=o.signal;return {...envelope(null),json:()=>new Promise(()=>{})};};
 await assert.rejects(t.roomRpc('chat',{}),{name:'TimeoutError'});assert(sig.aborted);assert.equal(calls,1);
});
await check('script loader deduplicates, times out and can retry',async t=>{
 const p=t.loadScript('supabase.js'),q=t.loadScript('supabase.js');
 assert.equal(p,q);assert.equal(document.scripts.length,1);await assert.rejects(p);assert.equal(document.scripts.length,0);
 const next=t.loadScript('supabase.js');document.scripts[0].dispatchEvent(new Event('load'));await next;await t.loadScript('supabase.js');assert.equal(document.scripts.length,1);
});
await check('one channel for two subscribers, independent cleanup, reconnect forwarded once, delayed events ignored',async t=>{
 const inst=fakeSdk(),events=[0,0],a=[],b=[];
 const [off1,off2]=await Promise.all([t.subscribeRoom('room-a',()=>events[0]++,s=>a.push(s)),t.subscribeRoom('room-a',()=>events[1]++,s=>b.push(s))]);
 assert.equal(inst.length,1);assert.equal(inst[0].events.length,3);assert.deepEqual(a,['SUBSCRIBED']);assert.deepEqual(b,['SUBSCRIBED']);
 inst[0].events[0]();off1();off1();inst[0].events[0]();inst[0].onStatus('CHANNEL_ERROR');inst[0].onStatus('SUBSCRIBED');assert.deepEqual(events,[1,2]);assert.equal(inst[0].removed,0);assert.deepEqual(b,['SUBSCRIBED','CHANNEL_ERROR','SUBSCRIBED']);
 off2();inst[0].events[0]();await tick(1);assert.equal(inst[0].removed,1);assert.deepEqual(events,[1,2]);assert.equal(inst[0].disconnected,1);
});
await check('old channel cannot acquire new owner token or publish late refresh events',async t=>{
 const inst=fakeSdk();let calls=0;const off=await t.subscribeRoom('room-a',()=>calls++,()=>{});assert.equal(await inst[0].opts.accessToken(),'fixture-test-a');
 owner('test-b');assert.equal(await inst[0].opts.accessToken(),null);inst[0].events[0]();assert.equal(calls,0);await tick(1);assert.equal(inst[0].removed,1);
 const off2=await t.subscribeRoom('room-a',()=>{},()=>{});assert.equal(inst.length,2);assert.equal(await inst[1].opts.accessToken(),'fixture-test-b');off();off2();
});
await check('failed channel setup is reclaimable on next join',async t=>{
 const sdk=fakeSdk(); const real=supabase.createClient;supabase.createClient=(...a)=>{const cli=real(...a),f=cli.channel;cli.channel=(...b)=>{const ch=f(...b);ch.subscribe=()=>{throw Error('synthetic SDK init failure');};return ch;};return cli;};
 await assert.rejects(t.subscribeRoom('room-a',()=>{},()=>{}));await tick(1);assert.equal(sdk[0].removed,1);supabase.createClient=real;const off=await t.subscribeRoom('room-a',()=>{},()=>{});assert.equal(sdk.length,2);off();
});
await check('a never-settling unsubscribe still shuts down only this room socket',async t=>{
 const inst=fakeSdk();const off=await t.subscribeRoom('room-a',()=>{},()=>{});
 inst[0].client.removeChannel=()=>new Promise(()=>{});off();await tick(35);assert.equal(inst[0].disconnected,1);
});
console.log('TOTAL',device,passed,'/',i);
