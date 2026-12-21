"""Offline regression: real packaged phone index.html and bridge JS, fake native/network responses.
Requires Python Playwright, chromium (CHROMIUM_BIN may override). No external requests.
Run from repo root: python tests/kodik-recovery.py"""
import json, mimetypes, os, shutil
from pathlib import Path
from urllib.parse import urlparse, unquote
from playwright.sync_api import sync_playwright
ROOT = Path(__file__).resolve().parents[1]
WWW = ROOT/'tsuzuki-phone-src/app/src/main/assets/www'
bridge = """(() => {
 if (window !== window.top) return;
 const mode = MODE;
 const endpoint = (mode === 'original' || mode === 'geoframe') ? 'https://kodik.info' : 'https://kodikplayer.com';
 const url = endpoint+'/serial/test/fixture';
 window.calls = {search:0, resolve:[], opened:[]};
 const state = {version:2, prefs:{telemetry:false, kodikToken:'not-an-actual-token'}, library:{'20':{
  id:'20', title:'QA', name:'QA', animeStatus:'released', manual:true, episodes:2, watched:[]}}};
 localStorage.setItem('tsuzuki.kodik.positions.v1', JSON.stringify({'20':[{tr:'1',season:1,episode:2,positionMs:42000,durationMs:600000,updatedAt:1700000000000}]}));
 const results = [{link:url,translation:{id:1,title:'QA'},seasons:{'1':{episodes:{'1':{link:url+'/1'},'2':{link:url+'/2'}}}}}];
 function answer(id,ok,v){queueMicrotask(()=>window.__nativeResolve(id,ok,v))}
 window.AndroidBridge = new Proxy({
  getDeviceType:()=> 'phone',safeTopDp:()=>24,getVersionName:()=> 'qa',
  loadData:()=>JSON.stringify(state),saveData:()=>{},hideKeyboard:()=>{},
  request:(id,method,url)=>{
   if (url.startsWith('https://kodik-api.com/search?')) {
     window.calls.search++;
     if(mode==='search' && window.calls.search===1) return answer(id,false,'UnknownHost: qa');
     return answer(id,true,{status:200,text:JSON.stringify({results})});
   }
   answer(id,true,{status:404,text:''});
  },
  kodikVideo:(id,url)=>{
   window.calls.resolve.push(url);
   if(mode==='denied') return answer(id,false,'HTTP 403');
   if(mode==='legal') return answer(id,false,'Kodik ответил 451');
   if(mode==='net' && window.calls.resolve.length===1) return answer(id,false,'Connection timed out');
   return answer(id,true,{qualities:[]});
  },
  openPlayer:(id,url)=>{window.calls.opened.push(url);answer(id,true,true)}
 },{get:(b,k)=>k in b?b[k]:(()=>null)});
})()"""
def run():
  for f in ('api/kodik.js','views/watch.js'):
    canonical = (ROOT/'tsuzuki-src/src/renderer'/f).read_bytes()
    for platform in ['phone','tv']:
      packed = (ROOT/f'tsuzuki-{platform}-src/app/src/main/assets/www'/f).read_bytes()
      if f.startswith('api/'): assert canonical == packed, f
      else:
        for marker in (b'function handleKodikFailure', b'function scheduleFrameRetry', b'data-kodik-recovery'):
          assert marker in canonical and marker in packed, f
  with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_BIN') or shutil.which('chromium'),args=['--no-sandbox'])
    for mode in ('original','search','net','denied','legal','geoframe'):
      ctx=browser.new_context(viewport={'width':390,'height':844},has_touch=True)
      hits=[]
      def respond(route):
        u=urlparse(route.request.url)
        if u.hostname=='appassets.androidplatform.net':
          path=(WWW/unquote(u.path).lstrip('/')).resolve()
          if path.is_relative_to(WWW) and path.is_file():
            return route.fulfill(path=path,content_type=mimetypes.guess_type(str(path))[0] or 'application/octet-stream')
        if u.hostname in ('kodik.info','kodikplayer.com'):
          hits.append(route.request.url)
          return route.fulfill(status=200,content_type='text/html; charset=utf-8',body='<p>Видео запрещено к просмотру в данной стране</p>' if mode=='geoframe' else '<p>Embed fixture</p>')
        return route.abort()
      ctx.route('**/*',respond);ctx.add_init_script(bridge.replace('MODE',json.dumps(mode)))
      page=ctx.new_page();page.set_default_timeout(5000)
      page.goto('https://appassets.androidplatform.net/index.html#/watch/20/1/1/2')
      page.locator('[data-source-notice] [data-open]').click()
      if mode=='search':
        page.locator('[data-kodik-search-retry]').click()
        page.wait_for_function('window.calls.search >= 2')
        assert page.evaluate('calls.search')==2
      if mode=='net':
        page.locator('[data-kodik-retry]').wait_for()
        assert page.locator('.watch-page').get_attribute('data-playback')=='error' and not hits
        assert page.locator('[data-kodik-embed]').is_visible()
        page.locator('[data-kodik-retry]').click()
        page.wait_for_function('window.calls.resolve.length===2')
        assert len(set(page.evaluate('calls.resolve')))==1
      if mode in ('denied','legal'):
        page.locator('[data-kodik-status]').wait_for()
        assert ('отказал' if mode=='denied' else 'ограничил') in page.locator('[data-kodik-status]').inner_text()
        assert page.locator('[data-kodik-retry]').is_hidden() and page.locator('[data-kodik-embed]').is_hidden() and not hits
        assert page.locator('[data-kodik-recovery] a').get_attribute('href')=='#/streams/20'
        page.locator('[data-kodik-recovery] a').click();page.locator('#direct-form').wait_for()
      else:
        page.wait_for_selector('#kodik[src]')
        expected=('https://kodik.info' if mode in ('original','geoframe') else 'https://kodikplayer.com')+'/serial/test/fixture/2'
        assert page.locator('#kodik').get_attribute('src')==expected
        assert page.locator('[data-resume-text]').inner_text().find('0:42')>=0
        if mode in ('original','geoframe'): assert not page.evaluate('calls.resolve')
        page.frame_locator('#kodik').locator('p').wait_for()
        assert hits == [expected], hits
        if mode=='geoframe': assert 'запрещено' in page.frame_locator('#kodik').locator('p').inner_text()
        if mode=='original':
          result=page.evaluate("""async()=>{const {playerUrl,within} = await import('./api/kodik.js');
            const a=['//kodik.info/a','https://kodik.biz/b','https://sub.kodikplayer.com/x',
            'https://other.invalid/a','https://kodik.biz.example/a','https://user@kodik.info/a',
            'http://kodik.info/a','https://kodik.info:9000/a'].map(playerUrl);
            try { await within(new Promise(()=>{}),10); a.push(false) } catch(e){ a.push(e.message) } return a }""")
          assert result==['https://kodik.info/a','https://kodik.biz/b','https://sub.kodikplayer.com/x','','','','','','timeout'],result
      print('PASS',mode);ctx.close()
    browser.close()
if __name__=='__main__': run()
