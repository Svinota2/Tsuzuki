// Test the real Android renderer (index.html shell, app.js, route modules and store).
// Run: npm install --prefix /tmp/tsuzuki-qa happy-dom@21.0.4, then:
// HAPPY_DOM_MODULE=/tmp/tsuzuki-qa/node_modules/happy-dom/lib/index.js node tsuzuki-src/tools/catalog-qa/dom.mjs
import assert from 'node:assert/strict';
import {readFile,mkdtemp,cp,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
const {Window}=await import(process.env.HAPPY_DOM_MODULE||'happy-dom');
const dir=await mkdtemp(join(tmpdir(),'tsuzuki-catalog-dom-'));
await cp(new URL('../../../tsuzuki-phone-src/app/src/main/assets/www/',import.meta.url),dir,{recursive:true});
await writeFile(join(dir,'package.json'),'{"type":"module"}');
const w=new Window({url:'https://fixture.invalid/index.html#/anime/20',settings:{disableCSSFileLoading:true,disableJavaScriptFileLoading:true,disableIframePageLoading:true,disableComputedStyleRendering:true}});
for(const k of ['document','localStorage','sessionStorage','history','location','Event','CustomEvent','CSS','HTMLElement','HTMLInputElement','HTMLTextAreaElement','IntersectionObserver','MouseEvent'])if(w[k])globalThis[k]=w[k];
globalThis.window=w;globalThis.requestAnimationFrame=fn=>setTimeout(fn,0);
w.__deviceType='phone'; w.document.write((await readFile(join(dir,'index.html'),'utf8')).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'').replace(/<link\b[^>]*>/gi,''));
w.fetch=globalThis.fetch=async()=>{throw new Error('test blocks all remote requests')};
const title={id:'20',name:'Fixture',russian:'Тест',kind:'tv',status:'released',episodes:12,score:8,scoresStats:[{count:40000}],poster:{mainUrl:'https://fixture.invalid/still.png'}};
let mode='reset',count=0,cat=0;const logs=[];
w.api=new Proxy({loadData:async()=>({version:2,prefs:{telemetry:false},library:{}}),getBlocklist:async()=>{throw new Error('offline test')},graphql:async q=>{
  if(q.includes('genres(entryType'))return {data:{genres:[]}};
  const catalog=!q.includes('ids:');if(catalog)++cat;else ++count;
  logs.push(q);
  if(mode==='reset'||(mode==='transient'&&cat===1))throw new Error('Нет соединения: Connection reset');
  if(mode==='deny')throw new Error('Shikimori ответил 403: Connection reset');
  if(mode==='invalid')return {errors:[{message:'Connection reset'}]};
  return {data:{animes:[title]}};
}}, {get:(x,k)=>k in x?x[k]:(()=>Promise.resolve(null))});
const wait=async f=>{for(let i=0;i<120;i++){if(f())return;await new Promise(r=>setTimeout(r,25));}throw new Error('timeout '+location.hash+': '+w.document.querySelector('#view')?.textContent?.slice(0,350))};
const $=q=>w.document.querySelector(q);
try {
  await import(pathToFileURL(join(dir,'app.js')));
  await wait(()=>$('#retry-route'));assert.equal(count,2);mode='ok';$('#retry-route').click();
  await wait(()=>!$('#retry-route') && $('#view').textContent.includes('Тест'));assert.equal(count,3); assert.equal(location.hash,'#/anime/20');
  console.log('PASS cold title, two resets then user retry on same route');
  mode='transient'; location.hash='#/catalog'; await wait(()=>$('#grid [data-open="20"]'));assert.equal(cat,2);console.log('PASS immediate catalogue recovery');
  mode='reset';w.dispatchEvent(new Event('tsuzuki:catalog-reload')); await wait(()=>$('#refresh-catalog'));assert.equal(cat,4);assert($('#grid [data-open="20"]'));assert($('#catalog-offline').textContent.includes('сохранённые'));
  console.log('PASS labelled catalog fallback; public card with timestamp');
  mode='deny';$('#refresh-catalog').click();await wait(()=>$('#retry-catalog'));assert.equal(cat,5);assert(!$('#grid [data-open]'));assert(!$('#catalog-offline').textContent);
  console.log('PASS HTTP denial not replayed or hidden by cache');
  mode='reset';$('#q').value='Fixture';$('#q').dispatchEvent(new w.Event('input',{bubbles:true}));await wait(()=>cat===7 && $('#retry-catalog'));mode='ok';$('#retry-catalog').click();await wait(()=>$('#grid [data-open="20"]'));assert.equal($('#q').value,'Fixture');assert(logs.at(-1).includes('search: "Fixture"'));
  console.log('PASS same search on explicit retry');
  mode='invalid';location.hash='#/anime/21';await wait(()=>$('#view').textContent.includes('Что-то пошло не так'));assert(!$('#retry-route'));
  console.log('PASS GraphQL validation response not classified as network');
} finally {await w.happyDOM.abort();}process.exit(0);
