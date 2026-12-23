const http=require('node:http'), fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process'),assert=require('node:assert/strict');
const root=path.resolve('tsuzuki-src/src/renderer');
const mocks={
'/api/shikimori.js':"export const getAnime=async()=>({id:'42',malId:42,kind:'tv',status:'released',episodes:2,episodesAired:2,russian:'QA'});",
'/api/kodik.js':"export const within=p=>p,kodikError=String,failureKind=()=> 'network',loadKodik=async()=>[{id:1,title:'QA',type:'voice',episodes:[1,2].map(episode=>({season:1,episode,cueTitleId:'42',link:'https://kodikplayer.com/fixture/'+episode}))}];",
'/store.js':"export const getEntry=()=>null,getOnlineState=()=>null,getPrefs=()=>({}),setOnlineState=()=>{},isWatched=(id,ep)=>window.mark.includes(ep),setEpisodeWatched=(a,ep)=>window.mark.push(ep),toggleEpisode=()=>{};",
'/views/anime.js':"export const animeFromEntry=a=>a;",
'/components/source-notice.js':"export const allowSource=async()=>true;",
'/api/presence.js':"export const setPlaying=()=>{};",
'/api/episode-cues.js':"export const fetchEpisodeCueCandidates=async()=>[{durationMs:1440000,openStartMs:5000,openEndMs:90000,endingStartMs:1370000,endingEndMs:1430000}];",
'/utils.js':"export const titleOf=a=>a.russian,esc=s=>String(s??''),toast=()=>{},airedEpisodes=a=>a.episodes,attachSeekGestures=()=>Object.assign(()=>{},{reset:()=>{}});"
};
const fixture=`<!doctype html><meta charset=utf-8><meta http-equiv="Content-Security-Policy" content="default-src 'self';script-src 'self' 'unsafe-inline';style-src 'self' 'unsafe-inline';frame-src 'none';media-src 'none'"><link rel="stylesheet" href="/styles/app.css"><link rel="stylesheet" href="/styles/redesign-player.css"><link rel="stylesheet" href="/styles/redesign-desktop.css"><main></main><pre id=results></pre><script type=module>
import {render} from '/views/watch.js';
try{
 const frame=location.search==='?frame'; window.mark=[]; window.api=frame?{}:{kodikVideo:async()=>({qualities:[{label:'720',url:'https://localhost.invalid/fixture.m3u8'}]})};
 Object.defineProperty(HTMLMediaElement.prototype,'src',{configurable:true,get(){return this._fixture||''},set(v){this._fixture=v}});HTMLMediaElement.prototype.play=()=>Promise.resolve();HTMLMediaElement.prototype.pause=()=>{};
 if(!frame){let time=10,duration=1440;for(const [k,d] of Object.entries({currentTime:{get:()=>time,set:v=>time=v},duration:{get:()=>duration},seekable:{get:()=>({length:1,start:()=>0,end:()=>duration})}}))Object.defineProperty(HTMLMediaElement.prototype,k,{...d,configurable:true});window.mismatch=()=>duration=1200;}
 await render(document.querySelector('main'),['42','1','1','1']);
 await new Promise(r=>setTimeout(r,200));
 const q=s=>document.querySelector(s), next=q('[data-desk-next]'),op=q('[data-desk-op]'),v=q('#kodik-video'),full=q('[data-desk-full]');
 const check=(v,name)=>{if(!v)throw Error(name);};
 check(q('.online-player').contains(next)&&!next.hidden&&getComputedStyle(next).display!=='none','next in player');
 if(frame){check(!full.hidden && op.hidden,'iframe controls');let calls=0;q('.online-player').requestFullscreen=()=>{calls++;return Promise.resolve()};full.click();check(calls===1,'app fullscreen dispatch');}
 else {v.onError=null;v.dispatchEvent(new Event('loadedmetadata'));v.dispatchEvent(new Event('timeupdate'));check(!op.hidden && getComputedStyle(op).display!=='none','opening visible');op.click();check(v.currentTime===90,'exact seek');v.currentTime=10;window.mismatch();v.dispatchEvent(new Event('timeupdate'));check(op.hidden,'runtime mismatch hidden');v.currentTime=1120;v.dispatchEvent(new Event('timeupdate'));check(next.classList.contains('btn-accent'),'near-end fallback');check(window.mark.length===0,'no automatic watched or navigation');}
 next.click();await new Promise(r=>setTimeout(r,50));check(location.hash.endsWith('/1/2'),'navigated same translation season to ep2');check(String(window.mark)==='1','only marked ep1');check(next.hidden && getComputedStyle(next).display==='none','last episode hidden');
 q('#results').textContent='PASS '+(frame?'frame':'inline');
}catch(e){document.querySelector('#results').textContent='FAIL '+e.stack}
</script>`;
const server=http.createServer((req,res)=>{const p=new URL(req.url,'http://127.0.0.1').pathname;if(p==='/'){res.setHeader('content-type','text/html;charset=utf-8');return res.end(fixture)}
if(/^\/styles\/[a-z-]+\.css$/.test(p)){res.setHeader('content-type','text/css');return res.end(fs.readFileSync(path.join(root,p)));} res.setHeader('content-type','text/javascript;charset=utf-8');if(p in mocks)return res.end(mocks[p]);if(['/views/watch.js','/seek-input.js'].includes(p))return res.end(fs.readFileSync(path.join(root,p)));res.statusCode=404;res.end();});
const {app,BrowserWindow,session}=require('electron');app.commandLine.appendSwitch('disable-gpu');app.setPath('userData',path.join(process.cwd(),'qa-electron-profile'));
(async()=>{await app.whenReady();await new Promise(r=>server.listen(0,'127.0.0.1',r));const w=new BrowserWindow({show:false,webPreferences:{backgroundThrottling:false}});session.defaultSession.webRequest.onBeforeRequest((d,cb)=>cb({cancel:!d.url.startsWith('http://127.0.0.1:')}));let failed=false;for(const mode of ['frame','inline']){await w.loadURL('http://127.0.0.1:'+server.address().port+'/?'+mode);let result='';for(let i=0;i<60&&!result;i++){await new Promise(r=>setTimeout(r,80));result=await w.webContents.executeJavaScript("document.querySelector('#results')?.textContent");}console.log(mode,result);if(!result?.startsWith('PASS'))failed=true;}server.close();app.exit(failed?1:0);})().catch(e=>{console.error(e);app.exit(1);});