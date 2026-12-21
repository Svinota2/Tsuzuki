// Offline DOM test for the watch entrypoint shipped in Android's www.
// HAPPY_DOM_MODULE may point to a local happy-dom/lib/index.js.
import assert from 'node:assert/strict';
const { Window } = await import(process.env.HAPPY_DOM_MODULE || 'happy-dom');
const window = new Window({url:'https://appassets.androidplatform.net/index.html',settings:{
 disableIframePageLoading:true,disableJavaScriptFileLoading:true,disableCSSFileLoading:true
}});
for (const k of ['window','document','location','history','localStorage','sessionStorage','Event','CustomEvent','HTMLElement'])
 Object.defineProperty(globalThis,k,{configurable:true,value:k==='window'?window:window[k]});
globalThis.BroadcastChannel = undefined;
window.__deviceType='phone'; window.api={};
const {initStore,getOnlineState}=await import('../tsuzuki-phone-src/app/src/main/assets/www/store.js');
const {render}=await import('../tsuzuki-phone-src/app/src/main/assets/www/views/watch.js');
const api=await import('../tsuzuki-phone-src/app/src/main/assets/www/api/kodik.js');
const settle=()=>new Promise(r=>setTimeout(r,15));
let idx=0;
for(const mode of ['original','search','net','embed','denied','legal','late','superseded']){
 const id=String(++idx+50); const host=mode==='original'?'kodik.info':'kodikplayer.com';
 const link='https://'+host+'/fixture/1/2';let calls=[];let searches=0,late;
 window.api={manualInstall:true, loadData:async()=>({version:2,prefs:{telemetry:false},library:{[id]:{id,title:'QA',manual:true,episodes:2,animeStatus:'released',watched:[]}}}),saveData:()=>{},
 kodikSearch:async()=>{if(mode==='search' && ++searches===1) throw Error('Connection reset');return {results:[{link,translation:{id:5,title:'QA'},seasons:{1:{episodes:{1:{link:link+'a'},2:{link}}}}}]};},
 kodikVideo:async u=>{calls.push(u);
 if((mode==='net'||mode==='embed')&&calls.length===1)throw Error('Connection reset');
 if(mode==='denied')throw Error('HTTP 403'); if(mode==='legal')throw Error('Kodik ответил 451');
 if((mode==='late'||mode==='superseded')&&calls.length===1)return new Promise(r=>{late=r});
 return {qualities:[]};}
 };
 await initStore();localStorage.setItem('tsuzuki.kodik.positions.v1', JSON.stringify({[id]:[{tr:'5',season:1,episode:2,positionMs:42000,durationMs:600000,updatedAt:1700000000000}]}));
 const root=document.createElement('main'); document.body.append(root);const args=[id,'5','1','2'];
 const entering=render(root,args); await settle();
 const notice=document.querySelector('[data-source-notice] [data-open]'); assert(notice);notice.click();
 let clean=await entering; await settle(); const q=s=>root.querySelector(s);
 if(mode==='search'){assert(q('[data-kodik-search-retry]'));let refreshed=false;window.addEventListener('hashchange',()=>refreshed=true,{once:true});q('[data-kodik-search-retry]').click();assert(refreshed);clean=await render(root,args);await settle();assert.equal(searches,2);}
 if(mode==='net'||mode==='embed'){assert.equal(q('.watch-page').dataset.playback,'error');assert.equal(q('#kodik').getAttribute('src'),null);assert.equal(q('[data-kodik-retry]').hidden,false);
 q(mode==='net'?'[data-kodik-retry]':'[data-kodik-embed]').click();await settle();assert.deepEqual(calls,mode==='net'?[link,link]:[link]);}
 if(mode==='legal'||mode==='denied'){assert.equal(q('.watch-page').dataset.playback,'error');assert.equal(q('[data-kodik-retry]').hidden,true);assert.equal(q('[data-kodik-embed]').hidden,true);assert.equal(q('#kodik').getAttribute('src'),null);assert.match(q('[data-kodik-status]').textContent,mode==='legal'?/ограничил/:/отказал/);assert.equal(q('[data-kodik-recovery] a').getAttribute('href'),'#/streams/'+id);}
 else if(mode==='late'){clean();root.remove();late({qualities:[]});await settle();assert.equal(q('#kodik').getAttribute('src'),'about:blank');console.log('PASS',mode);continue;}
 else if(mode==='superseded'){q('#prev').click();await settle();late({qualities:[]});await settle();assert.equal(q('#kodik').getAttribute('src'),link+'a');}
 else {assert.equal(q('.watch-page').dataset.playback,'iframe');assert.equal(q('#kodik').getAttribute('src'),link);if(mode==='original')assert.deepEqual(calls,[]);assert(q('[data-resume-text]').textContent.includes('0:42'));assert.equal(getOnlineState(id).positionMs,42000);}
 clean?.();root.remove();console.log('PASS',mode);
}
for (const [url,ok] of [['//kodik.info/a',true],['https://kodik.biz/b',true],['/serial/a',true],['https://untrusted.invalid/a',false],['https://kodik.info.evil.invalid/a',false],['http://kodik.info/a',false],['https://user@kodik.info/a',false],['https://kodik.info:9000/a',false]]) assert.equal(!!api.playerUrl(url),ok,url);
await assert.rejects(api.within(new Promise(()=>{}),10),/timeout/);
console.log('PASS provider URLs and deadline');await window.happyDOM.abort();await window.close();
