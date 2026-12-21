"""Packaged Android web UI with stub Java bridge. No external traffic or real accounts."""
from pathlib import Path
import functools, json, os, shutil, threading
from http.server import SimpleHTTPRequestHandler,ThreadingHTTPServer
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright
ROOT=Path(__file__).resolve().parents[3]
WWW=ROOT/'tsuzuki-phone-src/app/src/main/assets/www'
bridge="""() => {
 const title={id:'20',name:'Fixture',russian:'Тест',status:'released',kind:'tv',episodes:12,
     scoresStats:[{count:60000}],score:8,poster:{mainUrl:'https://fixture.invalid/poster.png'}};
 window.testMode='reset';window.count={};window.log=[];
 const info={version:2,prefs:{telemetry:false},library:{}};
 window.AndroidBridge=new Proxy({getDeviceType:()=> 'phone',safeTopDp:()=>0,getVersionName:()=> 'fixture',
  loadData:()=>JSON.stringify(info),saveData:()=>{},hideKeyboard:()=>{},
  request:(id,m,url,h,body)=>queueMicrotask(()=>{
   const ok=(data,status=200)=>window.__nativeResolve(id,true,{status,text:JSON.stringify(data)});
   if(!url.endsWith('/api/graphql'))return ok({},404);
   const q=JSON.parse(body).query; const category=q.includes('genres(entryType')?'genres':q.includes('ids:')?'detail':'catalog';
   const n=window.count[category]=(window.count[category]||0)+1;
   window.log.push([category,q]); if(category==='genres')return ok({data:{genres:[]}});
   if(window.testMode==='reset'||(window.testMode==='transient'&&n===1))return window.__nativeResolve(id,false,'Нет соединения: Connection reset');
   if(window.testMode==='denied')return ok({error:'Connection reset'},403);
   if(window.testMode==='invalid')return ok({errors:[{message:'Connection reset'}]});
   return ok({data:{animes:[title]}});
  })}, {get:(b,k)=>k in b?b[k]:()=>null});
}"""
class Quiet(SimpleHTTPRequestHandler):
 def log_message(self,*a): pass
def main():
 srv=ThreadingHTTPServer(('127.0.0.1',0),functools.partial(Quiet,directory=str(WWW)))
 threading.Thread(target=srv.serve_forever,daemon=True).start()
 try:
  with sync_playwright() as pw:
   browser=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_BIN') or shutil.which('chromium'),args=['--no-sandbox'])
   ctx=browser.new_context(viewport={'width':393,'height':873},is_mobile=True,has_touch=True)
   ctx.add_init_script('('+bridge+')()')
   ctx.route('**/*',lambda r:r.continue_() if urlparse(r.request.url).hostname=='127.0.0.1' else r.fulfill(status=404,body=''))
   p=ctx.new_page();base=f'http://127.0.0.1:{srv.server_port}/index.html'
   step=lambda txt:print('PASS '+txt,flush=True)
   p.goto(base+'#/anime/20'); p.locator('#retry-route').wait_for()
   assert p.evaluate('count.detail')==2
   p.evaluate('window.testMode="ok"');p.locator('#retry-route').click();p.wait_for_function('document.querySelector("#view").innerText.includes("Тест")')
   assert p.url.endswith('#/anime/20') and p.evaluate('count.detail')==3
   step('cold title reset twice; button reloads exactly the same title')
   p.evaluate("window.testMode='transient';location.hash='#/catalog'")
   p.locator('#grid [data-open="20"]').wait_for();assert p.evaluate('count.catalog')==2
   assert not p.locator('#catalog-offline').inner_text();step('transient reset then live first page, once only')
   p.reload();p.locator('#refresh-catalog').wait_for()
   assert p.evaluate('count.catalog')==2 and p.locator('#grid [data-open="20"]').count()==1
   assert 'сохранённые' in p.locator('#catalog-offline').inner_text()
   step('restart and permanent reset: labelled last public page, no false live state')
   p.evaluate("window.testMode='denied'");p.locator('#refresh-catalog').click();p.locator('#retry-catalog').wait_for()
   assert p.evaluate('count.catalog')==3 and p.locator('#grid [data-open]').count()==0 and not p.locator('#catalog-offline').inner_text()
   step('403 not retried, no cached copies displayed')
   p.evaluate("window.testMode='reset'");p.locator('#q').fill('Fixture');p.locator('#q').press('Enter')
   p.wait_for_function('count.catalog>=5 && document.querySelector("#retry-catalog")');p.evaluate("window.testMode='ok'")
   p.locator('#retry-catalog').click();p.locator('#grid [data-open="20"]').wait_for()
   assert p.locator('#q').input_value()=='Fixture' and p.evaluate('window.log.at(-1)[1].includes(\'search: "Fixture"\')')
   step('failed search has no stale results; manual retry keeps its query')
   p.evaluate("window.testMode='invalid'");p.goto(base+'#/anime/21');p.wait_for_function('document.querySelector("#view").innerText.includes("Что-то пошло не так")')
   assert p.locator('#retry-route').count()==0
   step('GraphQL validation response not treated as transport reset')
   browser.close()
 finally:srv.shutdown();srv.server_close()
if __name__=='__main__':main()
