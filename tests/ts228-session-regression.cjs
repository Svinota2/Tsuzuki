'use strict';
// Run with node session-regression.cjs /path/to/Tsuzuki-2.2.7
// Exercises real bundled api('me'), validSession(), render() and form handlers
// with synthetic transport and a tiny DOM double; no external request or user data.
const fs=require('node:fs'),path=require('node:path'),A=require('node:assert/strict');
const root=process.argv[2]||process.cwd(),host='https://a1d419e3378260b83edd455d10ceee2d.supa.tatnet.cloud',sk='tsuzuki.cloud.tatnet.session.v1';
const seed=(expires=3600,token='fixture-access')=>({access_token:token,refresh_token:'fixture-refresh',expires_at:Math.floor(Date.now()/1000)+expires,login:'alice'});
const user={email:'alice@accounts.tsuzuki.invalid'}, rotated={access_token:'fixture-new',refresh_token:'fixture-new-r',expires_in:3600,user};
const reply=(status,body)=>({status,text:typeof body==='string'?body:JSON.stringify(body)});
const read=(p)=>fs.readFileSync(p,'utf8').replace(/^import .*?;[^\n]*$/gm,'').replace(/\bexport /g,'');
const full=(plat)=>path.join(root,plat==='desktop'?'tsuzuki-src/src/renderer/views':`tsuzuki-${plat}-src/app/src/main/assets/www/views`);
function factory(plat,session,onNative,onWeb){
 let db=JSON.stringify(session),calls=[],log=[];const st={getItem:k=>k===sk?db:null,setItem(k,v){A.equal(k,sk);db=v},removeItem(k){A.equal(k,sk);db=null}};
 const chan={postMessage:s=>{const p=JSON.parse(s);calls.push(['native',p.path]);let r=onNative(p);Promise.resolve(r).then(v=>queueMicrotask(()=>chan.onmessage({data:JSON.stringify({id:p.id,...v})})));}};
 async function web(url,init){A.equal(new URL(url).origin,host);A.equal(init.credentials,'omit');A.equal(init.redirect,'error'); const p=url.slice(host.length);calls.push(['web',p]);const v=await onWeb(p,init);return new Response(v.text,{status:v.status});}
 const ctx={TsuzukiAccount:plat==='phone'?chan:undefined,navigator:{}};
 const src=read(path.join(full(plat),'cloud-api.js'));
 const prod=new Function('localStorage','globalThis','fetch','projectUrl','publishableKey',src+';return {api,validSession,accountContext,contextMatches,ensureAccountContext,identity:typeof storedIdentity==="function"?storedIdentity:hasStoredSession};')(st,ctx,web,host,'fixture-publishable');
 return {prod,calls,db:()=>db,change:x=>db=JSON.stringify(x)};
}
const no=()=>{throw Error('unexpected request');};let passed=0;
async function test(n,fn){await fn();passed++;console.log('PASS',n)}
(async()=>{
 await test('Phone: opaque native profile 400 is recovered by exactly one same-origin HTTPS GET',async()=>{
  const x=factory('phone',seed(),()=>reply(400,'<html><title>400 Bad Request</title><h1>400 Bad Request</h1><p>nginx</p></html>'),(p,i)=>{A.equal(i.method,'GET');A.equal(i.headers.Authorization,'Bearer fixture-access');return reply(200,user)});
  A.equal((await x.prod.api('me')).login,'alice');A.deepEqual(x.calls,[['native','/auth/v1/user'],['web','/auth/v1/user']]);
 });
 for(const [name,status,body] of [['ordinary JSON 400',400,{error_code:'validation_failed'}],['challenge',400,'<h1>challenge required</h1>'],['unrecognized HTML',400,'<p>Some other response</p>'],['forbidden',403,'forbidden'],['rate limit',429,{}],['oversized signature',400,'<b>Request Header Or Cookie Too Large</b>'],['code 431',431,'too large'],['non-JSON 401',401,'unauthorized']]){
  await test('Phone: no fallback on '+name,async()=>{const x=factory('phone',seed(),()=>reply(status,body),no);const v=x.db();await A.rejects(x.prod.api('me'));A.equal(x.calls.length,1);A.equal(x.db(),v);});
 }
 await test('Phone: 8 KiB token and generic plain HTTP 400 -> size hint only; no fallback or private output',async()=>{let secret='PRIVATE'.repeat(1500),x=factory('phone',seed(3600,secret),()=>reply(400,'gateway'),no);await A.rejects(x.prod.api('me'),e=>e.message.includes('8 КБ')&&!e.message.includes('PRIVATE'));A.equal(x.calls.length,1);A.ok(x.db());});
 await test('Phone: >32 KiB packet fails immediately, no bridge post or fallback',async()=>{const x=factory('phone',seed(3600,'X'.repeat(34000)),no,no);await A.rejects(x.prod.api('me'),e=>e.kind==='native_request_too_large');A.equal(x.calls.length,0);A.ok(x.db());});
 for(const plat of ['phone','tv','desktop']){
  await test(plat+': concurrent renewal uses one POST, no secret logged',async()=>{
   let n=0;const get=(p,b)=>{if(p.includes('grant_type=refresh_token')){n++;A.deepEqual(b,{refresh_token:'fixture-refresh'});return reply(200,rotated)}return reply(200,user)};
   const x=factory(plat,seed(-50),p=>get(p.path,p.body),(p,i)=>get(p,i.body&&JSON.parse(i.body)));
   const [a,b]=await Promise.all([x.prod.api('me'),x.prod.api('me')]);A.deepEqual(a,b);A.equal(a.login,'alice');A.equal(n,1);A.equal(x.calls[0][0],plat==='phone'?'native':'web');A.equal(JSON.parse(x.db()).access_token,rotated.access_token);
  });
  for(const [kind,v] of [['plain HTML 400','<p>PRIVATE trace</p>'],['generic invalid_grant',{code:'invalid_grant'}],['malformed token success',{access_token:'bad'}]]){
   await test(plat+': '+kind+' keeps stored login; renewal never replayed',async()=>{const pack=()=>reply(kind==='malformed token success'?200:400,v);const x=factory(plat,seed(-50),pack,pack);let before=x.db();await A.rejects(x.prod.api('me'),e=>!e.message.includes('PRIVATE') && (kind!=='plain HTML 400'||e.message.includes('продление входа')));A.equal(x.db(),before);A.equal(x.calls.length,1);});
  }
  await test(plat+': definitive refresh-not-found clears auth record only',async()=>{const pack=()=>reply(400,{error_code:'refresh_token_not_found'});const x=factory(plat,seed(-50),pack,pack);A.equal((await x.prod.api('me')).login,null);A.equal(x.db(),null);A.equal(x.calls.length,1);});
  await test(plat+': late renewal cannot replace new saved account',async()=>{let release;const delay=()=>new Promise(r=>release=r);const x=factory(plat,seed(-50),delay,delay);const q=x.prod.validSession();x.change({...seed(),login:'bob',refresh_token:'fixture-bob'});release(reply(200,rotated));await q;A.equal(JSON.parse(x.db()).login,'bob');});
  await test(plat+': login fails closed if server returns another email, old state preserved',async()=>{const pack=()=>reply(200,{...rotated,user:{email:'other@accounts.tsuzuki.invalid'}});const x=factory(plat,seed(),pack,pack);const old=x.db();await A.rejects(x.prod.api('login','POST',{login:'alice',password:'fake-password'}));A.equal(x.db(),old);});
 }
 // Actual packaged account render and auth form: synthetic DOM, fresh session,
 // screenshot state, retry, and successful library. No page/app code substituted.
 class El{
  constructor(tag,text=''){this.tag=tag;this.textContent=text;this.children=[];this.isConnected=true;}
  append(...a){this.children.push(...a.filter(x=>x!=null))}
  replaceChildren(...a){this.children=[];this.append(...a)}
  setAttribute(){} addEventListener(){} removeAttribute(){}
  get lastChild(){return this.children.at(-1)}
  all(){return [this,...this.children.filter(x=>x instanceof El).flatMap(x=>x.all())]}
  get elements(){return this.all().filter(x=>['input','button','select'].includes(x.tag))}
  reset(){}
 }
 const document={createElement:t=>new El(t),createTextNode:t=>new El('text',t)};
 for(const plat of ['phone','tv']){
  await test(plat+': actual profile render → HTTP 400 → retry → own library',async()=>{
   let allowed=false;
   const replyTo=(p)=>p==='/auth/v1/user'?(allowed?reply(200,user):reply(400,'gateway')):p.startsWith('/rest/v1/tsuzuki_library?')?reply(200,[]):reply(200,{ok:false});
   const x=factory(plat,seed(),p=>replyTo(p.path),p=>replyTo(p));
   const ui=loadUi(plat,x);const parent=new El('div');await ui(parent);
   A.ok(parent.all().some(n=>n.textContent.includes('HTTP 400')));const retry=parent.all().find(n=>n.textContent==='Повторить подключение');A.ok(retry);
   allowed=true;await retry.onclick();A.ok(parent.all().some(n=>n.className==='account-profile'));A.equal(JSON.parse(x.db()).login,'alice');
  });
  await test(plat+': actual profile → sign in again without logout → wrong password keeps session',async()=>{
   const replies=(p)=>p.includes('grant_type=password')?reply(400,{error_code:'invalid_credentials'}):reply(400,'gateway');
   const x=factory(plat,seed(),p=>replies(p.path),p=>replies(p));const ui=loadUi(plat,x);const parent=new El('div');await ui(parent);
   const reauth=parent.all().find(n=>n.textContent==='Войти снова без выхода');A.ok(reauth);const old=x.db();
   await reauth.onclick();const form=parent.all().find(n=>n.tag==='form'),inputs=form.all().filter(n=>n.tag==='input');A.equal(inputs[0].value,'alice');A.equal(inputs[0].readOnly,true);A.ok(!form.all().some(n=>n.textContent==='Создать аккаунт'));
   inputs[1].value='fixture-password';await form.onsubmit({preventDefault(){}});A.equal(x.db(),old);A.ok(parent.all().some(n=>n.textContent.includes('Проверьте логин')));A.ok(!x.calls.some(a=>a[1].includes('logout')));
  });
 }
 function loadUi(plat,x){
  const window={addEventListener(){},removeEventListener(){}};
  const store={getPrefs:()=>({}),getState:()=>({}),listEntries:()=>[],getEntry:()=>null};
  const auth=new Function('api','document',read(path.join(full(plat),'auth-form.js'))+';return mountAuth;')(x.prod.api,document);
  const fakeTimer=()=>0;
  return new Function('document','window','store','CONFIG','cloudRequest','storedIdentity','accountContext','contextMatches','ensureAccountContext','mountAuth','syncNow','cloudSyncOwnerBlocked','ACHIEVEMENTS','setTimeout','Option',read(path.join(full(plat),'account.js'))+';return render;')(document,window,store,{STATUSES:[]},x.prod.api,x.prod.identity,x.prod.accountContext,x.prod.contextMatches,x.prod.ensureAccountContext,auth,()=>{},()=>false,[],fakeTimer,class extends El {constructor(t,v){super('option',t);this.value=v}});
 }
 console.log('TOTAL '+passed+' PASS');
})().catch(e=>{console.error(e);process.exit(1)});
