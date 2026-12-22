from pathlib import Path
from urllib.parse import urlparse
import mimetypes,os
from playwright.sync_api import sync_playwright
here=Path(__file__).resolve().parent
repo=Path(os.environ.get('TS_REPO',here.parent))
prefix='tsuzuki-src/src/renderer'
with sync_playwright() as pw:
 b=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_BIN',None),args=['--no-sandbox'])
 for route,selector,mode in [('home','[data-ts-airing] .ts-rail a','hang'),('catalog','.grid [data-open]','hang'),('calendar','.cal-item','network'),('anime/20','.anime-title','network')]:
  c=b.new_context(viewport={'width':1366,'height':768})
  def served(req):
   u=urlparse(req.request.url); path=Path(prefix,u.path.lstrip('/')); f=repo/path
   if u.hostname=='desktop.test' and f.is_file():return req.fulfill(path=f,content_type=mimetypes.guess_type(str(f))[0] or 'application/octet-stream')
   req.abort()
  c.route('**/*',served)
  c.add_init_script('''window.api=new Proxy({loadData:async()=>({version:2,library:{},prefs:{}}),getBlocklist:async()=>({animeIds:[]}),listVideos:async()=>[],graphql(){ FAIL },shikiGet(){ FAIL }},{get(t,k){return t[k]||(()=>Promise.resolve(null));}})'''.replace('FAIL', "return new Promise(()=>{});" if mode=='hang' else """return Promise.reject(Error("Error invoking remote method 'shiki:get': Error: net::ERR_ADDRESS_UNREACHABLE"));"""))
  p=c.new_page();p.clock.set_fixed_time(__import__('datetime').datetime.fromisoformat('2026-12-22T01:16:00+00:00'))
  p.goto('https://desktop.test/index.html#/'+route,wait_until='domcontentloaded');p.locator(selector).first.wait_for(timeout=2400);print('PASS renderer',route,mode,p.locator(selector).count(),flush=True)
  c.close()
 b.close()
