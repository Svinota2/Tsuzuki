"""Packaged navigation -> real watch room JS and transport.
Only native/preload, profile lookup and public RPC HTTP replies are offline fixtures.
No credentials, streams or requests leave the intercepted browser context."""
import json,mimetypes,os,shutil
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright
ROOT=Path(__file__).resolve().parents[1]
state={"version":2,"prefs":{"telemetry":False},"library":{}}
with sync_playwright() as pw:
 b=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_BIN') or shutil.which('chromium'),args=['--no-sandbox'])
 for d in ('phone','tv','desktop'):
  web=(ROOT/('tsuzuki-src/src/renderer' if d=='desktop' else f'tsuzuki-{d}-src/app/src/main/assets/www')).resolve()
  host='appassets.androidplatform.net'
  c=b.new_context(viewport={'width':390 if d=='phone' else 1366,'height':844 if d=='phone' else 768})
  c.route_web_socket('**/*',lambda ws:ws.close())
  c.add_init_script('''const state='''+json.dumps(state)+''';
   localStorage.setItem('tsuzuki.cloud.tatnet.session.v1',JSON.stringify({login:'fixture-a',access_token:'synthetic-fixture-not-a-token',expires_at:Math.floor(Date.now()/1000)+3600}));
   window.api=new Proxy({loadData:async()=>state,saveData:async()=>true,getBlocklist:async()=>[],onUpdate:()=>{},onNavigate:()=>{},getVersion:async()=>'2.3.0'}, {get:(x,k)=>k in x?x[k]:(()=>Promise.resolve(null))});''')
  c.add_init_script("window.__deviceType="+repr(d))
  calls=[]
  def serve(r):
   u=urlparse(r.request.url)
   if u.path.startswith('/rest/v1/rpc/tsuzuki_watch_'):
    method=u.path.split('tsuzuki_watch_')[1];calls.append(method)
    values={'beta_enabled':True,'lobby':{'rooms':[{'id':'synthetic-1','login':'Друг'}],'invites':[]},'shared_plans':{'ok':True,'titles':[{'title':'Синтетический тайтл'}]}}
    return r.fulfill(json=values.get(method),headers={'Access-Control-Allow-Origin':'*'})
   p=(web/u.path.lstrip('/')).resolve()
   if u.hostname!=host or not p.is_relative_to(web) or not p.is_file():return r.abort()
   if u.path=='/android-api.js':return r.fulfill(body='/* native calls supplied by preload fixture */',content_type='application/javascript')
   if u.path=='/watch-together/watch-party.js':
    s=p.read_text().replace("import { api } from '../views/cloud-api.js';","const api=async route=>route==='me'?{login:'fixture-a'}:{friends:[]};")
    return r.fulfill(body=s,content_type='application/javascript')
   return r.fulfill(path=p,content_type=mimetypes.guess_type(str(p))[0] or 'application/octet-stream')
  c.route('**/*',serve);p=c.new_page();p.set_default_timeout(6500)
  p.goto('https://'+host+'/index.html#/watch-party')
  p.get_by_role('button',name='Вернуться в комнату Друг').wait_for()
  p.locator('[data-plans] input').fill('друг');p.locator('[data-plans] button').click()
  p.get_by_role('button',name='Синтетический тайтл').wait_for()
  assert 'beta_enabled' in calls and 'lobby' in calls and calls.count('shared_plans')==1
  print('PASS',d,'packaged watch-together lobby then one shared-plan RPC and the resulting title',flush=True)
  c.close()
 b.close()
