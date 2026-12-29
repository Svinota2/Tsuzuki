"""Packaged index.html -> calendar -> actual refresh button; all IO is synthetic.
No outside requests, account, database, network geolocation or physical device."""
import mimetypes,os,shutil
from pathlib import Path
from urllib.parse import urlparse,unquote
from playwright.sync_api import sync_playwright
ROOT=Path(__file__).resolve().parents[1]
common="""window.calendarReads=0;window.simulateDeny=false;
 const mockState={version:2,library:{},prefs:{telemetry:false}};
 function rows(){return ++window.calendarReads===1?[{anime:{id:86234,name:'Тестовая серия',kind:'tv',image:{preview:'/system/animes/preview/86234.jpg'}},next_episode_at:new Date(Date.now()+3600000).toISOString(),next_episode:8}]:[];}
"""
desktop="""window.api=new Proxy({loadData:async()=>mockState,saveData:async()=>true,getBlocklist:async()=>{throw Error('offline fixture');},
 listVideos:async()=>[], graphql:async()=>({data:{animes:[]}}),shikiGet:async path=>{if(path==='/api/calendar'){if(window.simulateDeny)throw Error('Shikimori ответил 403');return rows();}return [];}},
 {get:(x,k)=>k in x?x[k]:(()=>Promise.resolve(null))});"""
mobile="""window.AndroidBridge=new Proxy({loadData:()=>JSON.stringify(mockState),saveData:()=>{},getDeviceType:()=>MODE,safeTopDp:()=>0,getVersionName:()=>'qa',
 request:(id,method,url)=>{const u=new URL(url), calendar=u.hostname==='shikimori.io'&&u.pathname==='/api/calendar';
 const result=calendar&&!window.simulateDeny?{status:200,text:JSON.stringify(rows())}:{status:403,text:'{}'};
 queueMicrotask(()=>window.__nativeResolve(id,true,result));}},{get:(x,k)=>k in x?x[k]:(()=>null)});"""
with sync_playwright() as pw:
 b=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_BIN') or shutil.which('chromium'),args=['--no-sandbox'])
 for d in ('phone','tv','desktop'):
  web=(ROOT/('tsuzuki-src/src/renderer' if d=='desktop' else f'tsuzuki-{d}-src/app/src/main/assets/www')).resolve()
  host='appassets.androidplatform.net' if d!='desktop' else 'app.test'
  c=b.new_context(viewport={'width':390 if d=='phone' else 1366,'height':844 if d=='phone' else 768},is_mobile=d=='phone',has_touch=d=='phone',reduced_motion='reduce')
  def serve(r):
   u=urlparse(r.request.url)
   f=(web/unquote(u.path).lstrip('/')).resolve()
   if u.hostname==host and f.is_relative_to(web) and f.is_file():return r.fulfill(path=f,content_type=mimetypes.guess_type(str(f))[0] or 'application/octet-stream')
   return r.abort()
  c.route('**/*',serve)
  c.add_init_script('(()=>{if(window!==top)return;'+common+(desktop if d=='desktop' else mobile.replace('MODE',repr(d)))+'})();')
  p=c.new_page()
  errors=[];p.on('pageerror',lambda e: errors.append(str(e)))
  p.goto('https://'+host+'/index.html#/calendar',wait_until='domcontentloaded')
  try:p.locator('.cal-item[data-open="86234"]').wait_for(timeout=7000)
  except Exception:
   print(d,'startup errors:',errors,p.locator('body').inner_text()[:350]);raise
  assert p.evaluate('calendarReads')==1
  p.locator('.cal-refresh').click();p.locator('#cal-body .empty').wait_for(timeout=3000);assert p.evaluate('calendarReads')==2
  assert p.locator('.cal-item').count()==0
  p.evaluate('window.simulateDeny=true');p.locator('.cal-refresh').click()
  p.locator('#cal-body button[data-act="reload"]').wait_for(timeout=4000)
  assert p.locator('[data-calendar-snapshot]').is_hidden()
  print('PASS',d,'packaged calendar: fixture row, explicit refresh removes it, HTTP 403 stays an error',flush=True)
  c.close()
 b.close()
