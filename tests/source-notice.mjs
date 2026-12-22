// Run from the project root on Node 22+ with happy-dom 21.0.4.
// No real accounts, streams or requests are used.
import assert from 'node:assert/strict';
const {Window} = await import(process.env.HAPPY_DOM_MODULE || 'happy-dom');
const mode=process.env.DEVICE||'phone', rootdir = mode==='desktop' ? '../tsuzuki-src/src/renderer' : '../tsuzuki-'+mode+'-src/app/src/main/assets/www';
const w = new Window({url:'https://app.example/index.html',settings:{disableIframePageLoading:true,disableJavaScriptFileLoading:true,disableCSSFileLoading:true}});
for(const k of ['window','document','location','history','localStorage','sessionStorage','Event','CustomEvent','HTMLElement','FormData','KeyboardEvent','requestAnimationFrame','cancelAnimationFrame'])
 Object.defineProperty(globalThis,k,{configurable:true,value:k==='window'?w:(k.includes('AnimationFrame')?w[k].bind(w):w[k])});
globalThis.BroadcastChannel=undefined;
w.__deviceType=mode;
const settle=()=>new Promise(r=>setTimeout(r,20));
const goto=async(path)=>{ location.hash=path;await settle(); };
const main=()=>{ const el=document.createElement('main');document.body.appendChild(el);return el; };
const key=k=>w.dispatchEvent(new KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true}));
const dialog=()=>document.querySelector('[data-source-notice]');
const cancel=()=>{assert(dialog());dialog().querySelector('[data-cancel]').click();};
const confirm=()=>{assert(dialog());dialog().querySelector('[data-open]').click();};
const calls=[]; const rpc=[];
globalThis.fetch=async (url, opts={})=>{
 const u=String(url);rpc.push(u);
 const result=u.endsWith('/auth/v1/user')?{email:'qa@accounts.tsuzuki.invalid'}:u.endsWith('tsuzuki_watch_beta_enabled')?true:u.endsWith('tsuzuki_watch_lobby')?{invites:[{id:'i',login:'qa2'}],rooms:[{id:'r',login:'qa3'}],server_at:new Date().toISOString()}:null;
 if(result===null) throw Error('Unexpected mocked endpoint: '+u);
 return {ok:true,status:200,text:async()=>JSON.stringify(result),json:async()=>result};
};
w.api={loadData:async()=>({version:2,library:{'7':{id:'7',title:'Тест & фильм?',original:'English A&B',manual:true,episodes:3,animeStatus:'released',watched:[]},'8':{id:'8',title:'Анонс',manual:true,animeStatus:'anons',episodes:0,watched:[]}},prefs:{telemetry:false}}),saveData:()=>{},listVideos:async()=>[],
 kodikSearch:async()=>{calls.push('kodik');return {results:[]}},
 openExternal:u=>calls.push(u),openDirectVideo:u=>calls.push(u),anilibriaRequest:async()=>{calls.push('libria');return []}};
const store=await import(rootdir+'/store.js');await store.initStore();
const {render:watch}=await import(rootdir+'/views/watch.js');
const {render:streams}=await import(rootdir+'/views/streams.js');
const {render:anime}=await import(rootdir+'/views/anime.js');
const {render:party}=await import(rootdir+'/views/watch-party.js');
const notice=await import(rootdir+'/components/source-notice.js');
await goto('/watch/7//auto/2');let root=main();
for(const how of ['click','enterCancel','back','esc']){
 const task=watch(root,['7','','auto','2']);await settle();
 assert(dialog());assert.equal(document.activeElement,dialog().querySelector('[data-cancel]'));
 assert.deepEqual(calls,[]);assert.deepEqual(store.getEntry('7').watched,[]);assert.equal(store.getOnlineState('7'),null);
 if(how==='click')cancel();else if(how==='enterCancel')key('Enter');else if(how==='back')w.closeTsStudio();else key('Escape');
 await task;assert.equal(dialog(),null);assert(root.querySelector('[data-reconsider]'));assert.deepEqual(calls,[]);
}
console.log('PASS deep link and episode: Cancel/initial Enter/Android Back/Escape leave network and history untouched');
const old=watch(root,['7','','auto','2']);await settle();root.remove(); await goto('/catalog');await old;
assert.equal(dialog(),null);assert.deepEqual(calls,[]); root=main();
await goto('/watch/7');let task=watch(root,['7']);await settle();
assert.equal(await notice.allowSource(root,'test','Other'),false);assert.equal(document.querySelectorAll('[data-source-notice]').length,1);
key('ArrowRight');assert.equal(document.activeElement, dialog().querySelector('[data-open]'));key('Enter');await task;
assert(calls.includes('kodik'));let n=calls.length;await watch(root,['7']);assert.equal(dialog(),null);
console.log('PASS navigation discards old dialog; duplicate guarded; affirmative remote action allows provider query');
const checkRemember = () => {
  const box=dialog().querySelector('[data-remember]'); assert(box && !box.checked); box.click(); assert(box.checked);
};
let rememberTask=notice.allowSource(root,'libria:100','AniLiberty');
checkRemember(); cancel(); assert.equal(await rememberTask,false);
assert.equal(localStorage.getItem('tsuzuki.source-notice.v1.libria'),null);
rememberTask=notice.allowSource(root,'libria:100','AniLiberty');
checkRemember(); confirm(); assert.equal(await rememberTask,true);
assert.equal(localStorage.getItem('tsuzuki.source-notice.v1.libria'),'yes');
const fresh=await import(rootdir+'/components/source-notice.js?freshRenderer');
assert.equal(await fresh.allowSource(root,'libria:101','AniLiberty'),true);
const another=await Promise.resolve().then(()=>({promise:fresh.allowSource(root,'direct:https://a.example','Own File')}));
assert(!dialog().querySelector('[data-remember]'));cancel();assert.equal(await another.promise,false);
assert.equal(notice.resetSourceChoices(),true);
assert.equal(localStorage.getItem('tsuzuki.source-notice.v1.libria'),null);
console.log('PASS remember survives a fresh module, cross-title only for same provider; cancel/reset safe');
await goto('/watch/8');await watch(root,['8']);assert.equal(dialog(),null);assert.equal(calls.length,n);
await goto('/streams/7');let clean=await streams(root,['7']);await settle();assert.equal(calls.length,n);
assert.equal(root.querySelectorAll('[data-official-search]').length,6);
root.querySelector('[data-official-search]').click();assert.equal(new URL(calls.at(-1)).searchParams.get('kp_query'),'Тест & фильм?');
root.querySelector('[data-libria-retry]').click();await settle();cancel();await settle();assert(!calls.includes('libria'));
const form=root.querySelector('#direct-form');form.elements.url.value='https://media.example/film.mp4';
const submit=()=>form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
submit();await settle();cancel();await settle();assert(!calls.includes(form.elements.url.value));
submit();await settle();confirm();await settle();assert.equal(calls.at(-1),form.elements.url.value);
form.elements.url.value='https://other.example/film.mp4';submit();await settle();assert(dialog());cancel();
root.querySelector('[data-libria-retry]').click();await settle();confirm();await settle();assert(calls.includes('libria'));clean();
console.log('PASS unreleased, real service search, lazy external streams, cancel and confirm, different direct-link host');
await goto('/anime/7');clean=await anime(root,['7']);root.querySelector('[data-act=online]').click();await settle();
const chooser=document.querySelector('.watch-chooser');assert(chooser);assert(chooser.querySelector('#wc-third-party').hidden);
assert.equal(document.activeElement,chooser.querySelector('[data-official-search]'));chooser.querySelector('[data-show-external]').click();assert(!chooser.querySelector('#wc-third-party').hidden);
chooser.querySelector('[data-wc-source=kodik]').click();await settle();assert.equal(location.hash,'#/watch/7');clean?.();root.remove();root=main();
console.log('PASS actual title chooser: official search first, other options collapsed, existing Kodik route');
await goto('/watch-party');localStorage.setItem('tsuzuki.cloud.tatnet.session.v1',JSON.stringify({access_token:'qa',expires_at:Math.floor(Date.now()/1000)+1800}));
clean=await party(root);await settle();const invites=[...root.querySelectorAll('[data-invites] button')];assert.equal(invites.length,2);
const before=rpc.length;
for(const btn of invites){btn.click();await settle();assert(dialog());cancel();await settle();assert.equal(rpc.length,before);}
const search=root.querySelector('[data-search]');search.elements.query.value='QA';
const libriaCount=calls.filter(x=>x==='libria').length;search.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));await settle();cancel();await settle();
assert.equal(calls.filter(x=>x==='libria').length,libriaCount);
assert(!root.querySelector('video').getAttribute('src'));clean();root.remove();
console.log('PASS room lobby unaffected: Cancel on invite/resume/search does not join, create, fetch external media or send requests');
await w.happyDOM.abort();await w.close();
