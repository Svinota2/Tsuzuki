import assert from 'node:assert/strict';
const [device='desktop']=process.argv.slice(2);
const base=device==='desktop'?'../tsuzuki-src/src/renderer':'../tsuzuki-'+device+'-src/app/src/main/assets/www';
const data=new Map(), listeners=new Map();
globalThis.localStorage={getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,String(v)),removeItem:k=>data.delete(k)};
globalThis.document={addEventListener(){}};
globalThis.window={addEventListener:(k,fn)=>listeners.set(k,fn),navigator:{onLine:true},api:{}};
const {getPrefs}=await import(base+'/store.js');
const day=new Date().toISOString();
let n=0,passed=0;
async function fresh(){data.clear();getPrefs().showAdult=false;window.navigator.onLine=true;window.api={};return import(base+'/api/shikimori.js?audit='+ ++n);}
async function check(name,run){try{await run(await fresh());passed++;console.log('PASS',device,name);}catch(e){process.exitCode=1;console.error('FAIL',device,name,e.message);}}
const graphRow=(id,fr='series')=>({id:String(id),franchise:fr,name:'Part '+id,kind:'tv',rating:'pg_13',status:'released',poster:{mainUrl:'https://shikimori.io/system/animes/original/'+id+'.jpg'},airedOn:{date:'2022-01-01',year:2022}});
const cal=(id,at=day)=>({anime:{id,russian:'Тест '+id,name:'Test '+id,image:{preview:'/system/animes/preview/'+id+'.jpg'}},next_episode_at:at,next_episode:2});
await check('manual refresh really fetches; valid empty replaces the old week',async api=>{
 let calls=0;window.api.shikiGet=async()=> ++calls===1?[cal(68)]:[];
 assert.equal((await api.getCalendar())[0].id,'68');assert.equal((await api.getCalendar()).length,1);assert.equal(calls,1);
 assert.equal((await api.getCalendar({force:true})).length,0);assert.equal((await api.getCalendar()).length,0);assert.equal(calls,2);
});
await check('parallel calendar consumers share one native read',async api=>{
 let calls=0;window.api.shikiGet=async()=>{calls++;await Promise.resolve();return [cal(86)];};
 const [a,b]=await Promise.all([api.getCalendar(),api.getCalendar({force:true})]);assert.equal(a[0].id,b[0].id);assert.equal(calls,1);
});
await check('malformed transport is not an authoritative empty schedule',async api=>{
 window.api.shikiGet=async()=>({message:'unexpected payload'});await assert.rejects(api.getCalendar());
});
await check('calendar outage does not disable a working, unrelated catalog',async api=>{
 let reads=0;window.api.shikiGet=async()=>{throw Error('Failed to fetch');};await api.getCalendar();
 window.api.graphql=async()=>{reads++;return {data:{animes:[graphRow(36000)]}};};
 assert.equal((await api.searchAnimes({order:'popularity'}))[0].id,'36000');assert.equal(reads,1);
});
await check('calendar omits broken/unusable dates, blocked and invalid ids; orders by actual time',async api=>{
 window.api.shikiGet=async()=>[cal(73,'2026-12-29T05:30:00+05:00'),cal(74,'2026-12-28T22:00:00-03:00'),cal(75,'not a date'),cal(0)];
 assert.deepEqual((await api.getCalendar()).map(x=>x.id),['73','74']);
});
await check('offline season without explicit year matches live season_year',async api=>{
 const yr=new Date().getFullYear();const rows=api.getLocalCatalog({season:'spring',order:'popularity',page:1});assert(rows.every(r=>r.airedOn.year===yr));
});
await check('offline alphabetical sort is applied before pagination',async api=>{
 const rows=api.getLocalCatalog({order:'name'});assert(rows.length>3);assert.equal([...rows].sort((a,b)=>a.name.localeCompare(b.name,'en')||Number(a.id)-Number(b.id))[0].id,rows[0].id);
 assert(!rows.some((r,i)=>i>0&&rows[i-1].name.localeCompare(r.name,'en')>0));
});
await check('one-digit sequel is not discarded or matched to part 20',async api=>{
 window.api.graphql=async()=>({data:{animes:[{...graphRow(81),name:'Example'},{...graphRow(82),name:'Example 2'},{...graphRow(83),name:'Example 20'}]}});
 assert.deepEqual((await api.searchAnimes({search:'Example 2',order:'popularity'})).map(r=>r.id),['82']);
});
await check('one-character title is not a request for all cached titles',async api=>{
 const test=api.getLocalCatalog({search:'K',order:'popularity'});
 assert(test.length<30 && test.every(r=>/[\s:]k\b/i.test(' '+[r.name,r.russian,r.english].join(' '))));
});
await check('preview-only valid card is not silently discarded',async api=>{
 window.api.graphql=async()=>({data:{animes:[{...graphRow(124),poster:{mainUrl:'',previewUrl:'https://shikimori.io/system/animes/preview/124.jpg'}}]}});
 const r=await api.searchAnimes({order:'popularity'});assert.equal(r.length,1);assert.equal(r[0].poster.mainUrl,r[0].poster.previewUrl);
});
await check('interrupted second franchise page retains earlier known parts; current page wins and can be retried',async api=>{
 let phase=1;window.api.graphql=async q=>{if(phase===1)return {data:{animes:[graphRow(91200),graphRow(91101)]}};
 if(q.includes('page: 2')){if(phase===2)throw Error('Failed to fetch');return {data:{animes:[graphRow(91200),graphRow(91500)]}};}
 return {data:{animes:Array.from({length:50},(_,i)=>({...graphRow(91100+i),name:'Live '+i}))}};};
 await api.getFranchise('series',91100);api.clearFranchiseCache();phase=2;
 const list=await api.getFranchise('series',91100);assert(list.partial);assert(list.some(r=>r.id==='91200'));assert.equal(list.find(r=>r.id==='91101').name,'Live 1');phase=3;
 const fixed=await api.getFranchise('series',91100);assert.equal(fixed.partial,false);assert(fixed.some(r=>r.id==='91500'));
});
await check('franchise clear starts fresh request and stale work cannot overwrite it',async api=>{
 let resolve,calls=0;window.api.graphql=()=> ++calls===1?new Promise(r=>resolve=r):Promise.resolve({data:{animes:[graphRow(99002)]}});
 const old=api.getFranchise('series',99001);api.clearFranchiseCache();const next=api.getFranchise('series',99001);
 resolve({data:{animes:[graphRow(99001)]}});await old;assert.equal((await next)[0].id,'99002');assert.equal((await api.getFranchise('series',99001))[0].id,'99002');assert.equal(calls,2);
});
await check('a denied response never invokes another source',async api=>{
 let rest=0;window.api.graphql=async()=>{throw Error('Shikimori ответил 451');};window.api.shikiGet=async()=>{rest++;return [];};
 await assert.rejects(api.searchAnimes({}),/451/);assert.equal(rest,0);
});
await check('unknown local title and filter decisions never reveal blocked metadata',async api=>{
 window.api.getBlocklist=async()=>({animeIds:[99991]});window.dispatchEvent=()=>{};await (await import(base+'/api/blocklist.js')).refreshBlocklist();
 window.api.graphql=async()=>({data:{animes:[graphRow(99991),graphRow(99992)]}});
 window.api.shikiGet=async()=>[cal(99991),cal(99992)];
 assert.equal(await api.getAnime(99991),null);assert.equal(await api.getAnime(44),null);
 assert.deepEqual((await api.getCalendar()).map(x=>x.id),['99992']);
 assert.deepEqual((await api.searchAnimes({order:'popularity'})).map(x=>x.id),['99992']);
});
await check('preferred REST outage retries the recovered primary exactly once',async api=>{
 let gql=0,rest=0;window.api.graphql=async()=>{if(++gql===1)throw Error('Failed to fetch');return {data:{animes:[graphRow(83)]}};};
 window.api.shikiGet=async()=>{if(++rest===1)return [];throw Error('Failed to fetch');};
 await api.searchAnimes({order:'popularity'});const rows=await api.searchAnimes({order:'popularity'});
 assert.deepEqual(rows.map(r=>r.id),['83']);assert.equal(gql,2);assert.equal(rest,2);
});
await check('transport failures in one list do not mask a working title',async api=>{
 window.api.graphql=async q=>{if(q.includes('ids:'))return {data:{animes:[graphRow(44888)]}};throw Error('Failed to fetch');};
 window.api.shikiGet=async()=>{throw Error('Failed to fetch');};
 await api.searchAnimes({});assert.equal((await api.getAnime(44888)).id,'44888');
});
await check('incomplete/invalid REST data does not silently become offline success',async api=>{
 window.api.graphql=async()=>{throw Error('Failed to fetch');};window.api.shikiGet=async()=>null;
 await assert.rejects(api.searchAnimes({}),/Неверный ответ каталога/);
});
await check('authoritative empty franchise clears persisted membership',async api=>{
 window.api.graphql=async()=>({data:{animes:[graphRow(99222)]}});await api.getFranchise('series',99222);api.clearFranchiseCache();
 window.api.graphql=async()=>({data:{animes:[]}});assert.equal((await api.getFranchise('series',99222)).length,0);
 api.clearFranchiseCache();window.navigator.onLine=false;assert.equal((await api.getFranchise('series',99222)).length,0);
});
await check('restart offline keeps the freshest public calendar without storing signed poster urls',async api=>{
 const r=cal(654321,new Date(Date.now()+3600000).toISOString());
 r.anime.image.preview='https://shikimori.io/system/animes/preview/654321.jpg?private_fixture_marker=discard';
 window.api.shikiGet=async()=>[r];await api.getCalendar();
 assert(![...data.values()].some(value=>String(value).includes('private_fixture_marker')));
 window.navigator.onLine=false;const cold=await import(base+'/api/shikimori.js?cold=calendar');const rows=await cold.getCalendar();
 assert(rows.snapshotAt);assert.deepEqual(rows.map(x=>x.id),['654321']);
});
await check('a fresh authoritative empty week survives restart; storage forbidden still permits live data',async api=>{
 window.api.shikiGet=async()=>[];await api.getCalendar();
 window.navigator.onLine=false;const cold=await import(base+'/api/shikimori.js?cold=empty');const rows=await cold.getCalendar();assert(rows.snapshotAt);assert.equal(rows.length,0);
 const save=localStorage.setItem;try{localStorage.setItem=()=>{throw Error('quota');};window.navigator.onLine=true;window.api.shikiGet=async()=>[cal(616)];assert.equal((await api.getCalendar({force:true}))[0].id,'616');}finally{localStorage.setItem=save;}
});
await check('malformed live search is not mistaken for zero matching titles',async api=>{
 window.api.graphql=async()=>({data:{animes:null}});await assert.rejects(api.searchAnimes({order:'popularity'}),/Неверный ответ каталога/);
});
console.log('TOTAL',device,passed,'/',n);
