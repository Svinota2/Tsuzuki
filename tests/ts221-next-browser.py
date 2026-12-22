"""Packaged Android WebView mock: native result -> track once -> reopen next video."""
import os, json, mimetypes, shutil
from urllib.parse import urlparse, unquote
from importlib.machinery import SourceFileLoader
from pathlib import Path
from playwright.sync_api import sync_playwright
k=SourceFileLoader('kodik',str(Path(__file__).with_name('kodik-recovery.py'))).load_module()
bridge=k.bridge.replace('MODE',json.dumps('next')).replace("return answer(id,true,{qualities:[]});","return answer(id,true,{qualities:[{label:'720p',url:'https://fixture.invalid/stream'}]});")
bridge=bridge.replace("openPlayer:(id,url)=>", """openTrackedEpisode:(id,url,title,qualities,pos,canNext,cues)=>{
   window.calls.opened.push({title,canNext,cues});
   answer(id,true,{positionMs:1320000,durationMs:1376000,nextEpisode:window.calls.opened.length===1,error:false});
  },
  openPlayer:(id,url)=>""")
with sync_playwright() as pw:
 b=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_BIN') or shutil.which('chromium'),args=['--no-sandbox'])
 context=b.new_context(viewport={'width':390,'height':844},has_touch=True)
 context.add_init_script(bridge)
 def route(r):
  u=urlparse(r.request.url)
  if u.hostname=='appassets.androidplatform.net':
   f=(k.WWW/unquote(u.path).lstrip('/')).resolve()
   if f.is_relative_to(k.WWW) and f.is_file():return r.fulfill(path=f,content_type=mimetypes.guess_type(str(f))[0] or 'application/octet-stream')
  return r.abort()
 context.route('**/*',route)
 page=context.new_page()
 page.goto('https://appassets.androidplatform.net/index.html#/watch/20/1/1/1')
 page.locator('[data-source-notice] [data-open]').click()
 page.wait_for_function('window.calls.opened.length===2',timeout=15000)
 calls=page.evaluate('calls.opened')
 assert calls[0]['canNext'] is True and calls[1]['canNext'] is False, calls
 assert calls[0]['title'].endswith('серия 1') and calls[1]['title'].endswith('серия 2'),calls
 assert page.evaluate('location.hash').endswith('/1/2')
 watched=page.evaluate("async()=>{const store=await import('./store.js');return [store.isWatched(20,1),store.isWatched(20,2)]}")
 assert watched==[True,False],watched
 print('PASS packaged phone native next result: episode 1 marked, episode 2 opens, final next disabled, second remains unmarked.')
 b.close()
