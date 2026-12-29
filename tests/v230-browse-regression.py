"""Packaged home/catalog/calendar/title interaction using synthetic data, no remote access."""
import json, mimetypes, os, re, shutil, sys
from pathlib import Path
from urllib.parse import unquote, urlparse
from playwright.sync_api import sync_playwright,expect
ROOT=Path(__file__).resolve().parents[1]
OUT=Path(sys.argv[1]) if len(sys.argv)>1 else None
if OUT:OUT.mkdir(parents=True,exist_ok=True)
URL='https://appassets.androidplatform.net/index.html'
state={'version':2,'prefs':{'telemetry':False},'library':{'991000':{'id':991000,'title':'Part 0','kind':'tv','manual':False,'status':'planned','animeStatus':'released','episodes':12,'duration':23,'watched':[]}}}
qa="""
const qa=window.qa={searchCalls:[],partsPending:[],calendarPending:[],oldPending:[],partsCalls:0};
qa.anime=(i,label='Part')=>({id:String(991000+i),russian:label+' '+i,name:label+' '+i,kind:'tv',status:'released',episodes:12,episodesAired:12,duration:23,franchise:'qa',related:[
 {relationKind:'Sequel',relationText:'Продолжение',anime:{id:'991001',name:'Part 1',kind:'tv'}},
 {relationKind:'SideStory',relationText:'Спешл',anime:{id:'991099',name:'Blocked',kind:'special'}}
]});
qa.rows=(label,offset=0,count=30)=>Array.from({length:count},(_,i)=>({...qa.anime(i+offset,label),franchise:''}));
qa.search=({search='',page=1})=>{
 qa.searchCalls.push([search,page]);
 if(search==='задержка')return new Promise(resolve=>qa.oldPending.push(resolve));
 if(search==='новый')return Promise.resolve(page===1?qa.rows('Совпадение'):qa.rows('Совпадение',29,8));
 return Promise.resolve(qa.rows('Главный каталог',0,30));
};
qa.parts=(partial=true,added=false)=>{
 const result=Array.from({length:16},(_,i)=>qa.anime(i));if(added)result.unshift(qa.anime(90,'Приквел'));result.partial=partial;return result;
};
qa.franchise=()=>{qa.partsCalls++;return new Promise(resolve=>qa.partsPending.push(resolve));};
qa.calendar=(force)=>new Promise((resolve,reject)=>qa.calendarPending.push({resolve,reject,force:!!force}));
qa.schedule=()=>{
 const items=[];
 for(let d=0;d<3;d++)for(let i=0;i<8;i++){
   const date=new Date();date.setDate(date.getDate()+d);date.setHours(12+i,0,0,0);
   items.push({id:String(991000+d*10+i),title:'Календарь '+d+' / '+i,kind:'tv',score:'8.2',episode:2,at:date.toISOString()});
 }
 return [...items.reverse(),items[0],{id:'999999',title:'Ошибка даты',at:'invalid'}];
};
"""
bridge="""(() => {
 const initial=STATE;window.__deviceType=DEVICE;Object.defineProperty(navigator,'onLine',{get:()=>false});
 const answer=(i,v)=>queueMicrotask(()=>window.__nativeResolve(i,true,v));
 window.AndroidBridge=new Proxy({getDeviceType:()=>DEVICE,safeTopDp:()=>0,getVersionName:()=>'qa',loadData:()=>JSON.stringify(initial),saveData:()=>{},request:(i)=>answer(i,{status:503,text:''})},{get:(target,k)=>k in target?target[k]:(()=>null)});
 if(DEVICE==='desktop')window.api=new Proxy({loadData:async()=>initial,saveData:async()=>{},getBlocklist:async()=>({animeIds:[]}),graphql:async()=>{throw Error('offline')}},{get:(target,k)=>k in target?target[k]:(async()=>null)});
 })();"""
injections={
 'searchAnimes':"return window.qa.search({search,page});",
 'getAnime':"return window.qa.anime(Number(id)-991000);",
 'getLocalFranchise':"return window.qa.parts();",
 'getFranchise':"return window.qa.franchise();",
 'getCalendar':"return window.qa.calendar(arguments[0]?.force);"
}
with sync_playwright() as pw:
 b=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_BIN') or shutil.which('chromium'),args=['--no-sandbox'])
 for device,w,h in [('phone',320,740),('phone',390,844),('desktop',1280,800),('tv',1280,720)]:
  web=ROOT/('tsuzuki-src/src/renderer' if device=='desktop' else f'tsuzuki-{device}-src/app/src/main/assets/www')
  ctx=b.new_context(viewport={'width':w,'height':h},has_touch=device=='phone',is_mobile=device=='phone',reduced_motion='reduce')
  ctx.add_init_script(bridge.replace('STATE',json.dumps(state,ensure_ascii=False)).replace('DEVICE',json.dumps(device))+qa)
  def serve(r):
   u=urlparse(r.request.url)
   p=(web/unquote(u.path).lstrip('/')).resolve()
   if u.hostname!='appassets.androidplatform.net' or not p.is_relative_to(web) or not p.is_file():return r.abort()
   if u.path.endswith('/api/shikimori.js'):
    s=p.read_text()
    for name,stmt in injections.items():
     if name=='searchAnimes':
      # Destructured argument contains braces, so use the precise signature.
      pattern=r'(export async function searchAnimes\(\{[^}]*\}\s*=\s*\{\}\)\s*\{)'
     else:pattern=r'(export (?:async )?function '+name+r'\([^)]*\)\s*\{)'
     s,n=re.subn(pattern,lambda m:m[0]+stmt,s,count=1)
     assert n==1,name
    return r.fulfill(body=s,content_type='text/javascript')
   return r.fulfill(path=p,content_type=mimetypes.guess_type(str(p))[0] or 'application/octet-stream')
  ctx.route('**/*',serve)
  p=ctx.new_page();p.set_default_timeout(7000)
  p.goto(URL+'#/catalog')
  expect(p.locator('#grid .card').first).to_contain_text('Главный каталог')
  q=p.locator('#q');q.fill('задержка')
  p.wait_for_function('()=>qa.oldPending.length>0')
  q.fill('новый')
  expect(p.locator('#grid .card').first).to_contain_text('Совпадение',timeout=3000)
  p.evaluate("qa.oldPending.splice(0).forEach(f=>f(qa.rows('Устаревший ответ')))")
  p.wait_for_timeout(200)
  assert 'Устаревший ответ' not in p.locator('#grid').inner_text()
  assert p.locator('#grid .card').count()==30
  p.locator('#more').click()
  expect(p.locator('#grid .card')).to_have_count(37)
  assert p.locator('#grid [data-open="991029"]').count()==1
  card=p.locator('#grid [data-open="991015"]')
  card.scroll_into_view_if_needed();saved=p.locator('#view').evaluate('e=>e.scrollTop')
  card.click();expect(p.locator('.anime-title')).to_contain_text('Part 15')
  p.wait_for_function('()=>qa.partsPending.length>0')
  rail=p.locator('.seasons');expect(rail.locator('.season')).to_have_count(16)
  rail.scroll_into_view_if_needed();rail.evaluate('e=>e.scrollLeft=400');p.wait_for_timeout(250)
  first=rail.evaluate('e=>Array.from(e.children).find(x=>x.getBoundingClientRect().right>e.getBoundingClientRect().left).dataset.goto')
  p.evaluate("qa.partsPending.shift()(qa.parts(true,true))")
  expect(rail.locator('.season')).to_have_count(17)
  after=rail.evaluate('e=>Array.from(e.children).find(x=>x.getBoundingClientRect().right>e.getBoundingClientRect().left).dataset.goto')
  assert after==first,(first,after)
  retry=p.locator('[data-act=retry-parts]')
  retry.click();p.wait_for_function('()=>qa.partsPending.length>0')
  p.evaluate("qa.partsPending.shift()(qa.parts(false,true))")
  expect(retry).to_have_count(0)
  # A background store update during editing must not erase text or lose focus.
  note=p.locator('[data-note]');note.fill('Моя новая заметка')
  p.evaluate("import('./store.js').then(s=>s.setPref('qa_browse_probe',true))")
  expect(note).to_have_value('Моя новая заметка')
  assert note.evaluate('e=>document.activeElement===e')
  note.blur()
  p.wait_for_function("()=>import('./store.js').then(s=>s.getEntry('991015')?.note==='Моя новая заметка')")
  # Related cards are keyboard-accessible and blocked entries disappear on a live update.
  p.evaluate("async()=>{window.api.getBlocklist=async()=>({animeIds:[991099]});await (await import('./api/blocklist.js')).refreshBlocklist()}")
  expect(p.locator('.rel[data-goto="991099"]')).to_have_count(0)
  assert p.locator('a.rel[href="#/anime/991001"]').count()==1
  if OUT:p.locator('.season-head').scroll_into_view_if_needed();p.screenshot(path=OUT/f'parts-{device}-{w}.png')
  p.go_back()
  expect(q).to_have_value('новый')
  expect(p.locator('#grid .card')).to_have_count(37)
  assert abs(p.locator('#view').evaluate('e=>e.scrollTop')-saved)<120,(saved,p.locator('#view').evaluate('e=>e.scrollTop'))
  # Opening a new filter while the prior request is hanging then leaving must not deadlock catalog.
  q.fill('задержка');p.wait_for_function('()=>qa.oldPending.length>0')
  p.evaluate("location.hash='#/home'");p.locator('.evening-ticket').wait_for()
  p.evaluate("location.hash='#/catalog'");p.locator('#q').wait_for()
  q.fill('новый');expect(p.locator('#grid .card').first).to_contain_text('Совпадение',timeout=3000)
  p.evaluate("qa.oldPending.splice(0).forEach(f=>f(qa.rows('Устаревший ответ')))")
  print('PASS: stale query/return race, duplicate page, preserved scroll, partial-to-complete parts/retry and note:',device,w,flush=True)
  # Calendar filter while pending, chronological ordering, no duplicated or blocked cards, retained results after failure.
  p.evaluate("location.hash='#/calendar'");p.wait_for_function('()=>qa.calendarPending.length>0')
  p.locator('[data-filter=mine]').click();assert p.locator('#cal-body .spinner').count()==1
  p.evaluate("qa.calendarPending.shift().resolve(qa.schedule())")
  expect(p.locator('.cal-item')).to_have_count(1)
  p.locator('[data-filter=all]').click();expect(p.locator('.cal-item')).to_have_count(24)
  assert p.locator('.cal-item').first.inner_text().find('Календарь 0 / 0')>=0
  p.evaluate("async()=>{window.api.getBlocklist=async()=>({animeIds:[991001]});await (await import('./api/blocklist.js')).refreshBlocklist()}")
  expect(p.locator('.cal-item')).to_have_count(23)
  p.locator('.cal-refresh').click();p.wait_for_function('()=>qa.calendarPending.length>0')
  expect(p.locator('.cal-refresh')).to_be_disabled()
  expect(p.locator('.cal-item')).to_have_count(23)
  assert p.evaluate('qa.calendarPending[0].force') is True
  p.evaluate("qa.calendarPending.shift().reject(Error('offline'))")
  expect(p.locator('[data-calendar-message]')).to_contain_text('Оставили предыдущий список')
  expect(p.locator('.cal-item')).to_have_count(23)
  if OUT:p.screenshot(path=OUT/f'calendar-{device}-{w}.png')
  print('PASS: pending filter, valid/sorted/unique dates, live restriction and failed refresh retaining rows:',device,w,flush=True)
  ctx.close()
 b.close()
