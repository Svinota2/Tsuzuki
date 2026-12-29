"""Desktop shipped route in Chromium. Real Naruto (MAL 20 ep.2) public timestamp
metadata snapshot; no media is requested. The clock is a synthetic HTML video."""
import json, mimetypes, os, re, shutil
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright
ROOT=Path('tsuzuki-src/src/renderer')
original=Path('tests/desktop-player-actions.cjs').read_text()
mocks=dict((key,json.loads(value)) for key,value in re.findall(r"^'([^']+)':(\"[^\n]*\")[,]?$",original,re.M))
assert len(mocks)>=7
mocks['/api/shikimori.js']=mocks['/api/shikimori.js'].replace("'42'","'20'").replace('malId:42','malId:20').replace('episodes:2','episodes:4')
mocks['/api/kodik.js']=mocks['/api/kodik.js'].replace("'42'","'20'").replace('[1,2].map','[2,3].map')
mocks.pop('/api/episode-cues.js')
pagehtml="""<!doctype html><meta charset=utf-8><link href="/styles/redesign-player.css" rel=stylesheet><main></main><script type=module>
import {render} from '/views/watch.js';
window.mark=[]; window.saved=[]; window.progress=null;
window.api={kodikVideo:async()=>({qualities:[{label:'720p',url:'https://fixture.invalid/silent.mp4'}]}),
  downloadHls:async o=>{saved.push(o);return new Promise(resolve=>window.finishDownload=()=>resolve({path:'локальный тест',bytes:123}));},
  onDownloadProgress:fn=>{window.progress=fn;return()=>window.progress=null;}};

let now=10,duration=1412.877;
for(const [k,d] of Object.entries({src:{get(){return this._f||''},set(v){this._f=v}},currentTime:{get:()=>now,set:t=>now=t},duration:{get:()=>duration},seekable:{get:()=>({length:1,start:()=>0,end:()=>duration})}}))Object.defineProperty(HTMLMediaElement.prototype,k,{...d,configurable:true});
HTMLMediaElement.prototype.play=()=>Promise.resolve();HTMLMediaElement.prototype.pause=()=>{};
window.minute=(t,d)=>{now=t;if(d)duration=d;const v=document.querySelector('#kodik-video');v.dispatchEvent(new Event('loadedmetadata'));v.dispatchEvent(new Event('timeupdate'));};
window.clock=()=>now;await render(document.querySelector('main'),['20','1','1','2']);
</script>"""
hits=[]
def route(r):
 u=urlparse(r.request.url)
 if u.hostname=='api.aniskip.com':
  hits.append(u.path)
  rows=([{'skipType':'op','episodeLength':1412.877,'interval':{'startTime':0,'endTime':91.1}}, {'skipType':'ed','episodeLength':1412.8304,'interval':{'startTime':1291.567,'endTime':1382.567}}] if u.path.endswith('/20/2') else [])
  return r.fulfill(json={'found':bool(rows),'results':rows},headers={'Access-Control-Allow-Origin':'*'})
 if u.hostname!='fixture.invalid':return r.abort()
 if u.path=='/':return r.fulfill(body=pagehtml,content_type='text/html; charset=utf-8')
 if u.path in mocks:return r.fulfill(body=mocks[u.path],content_type='text/javascript; charset=utf-8')
 if u.path in ('/views/watch.js','/api/episode-cues.js','/seek-input.js','/styles/redesign-player.css'):
  return r.fulfill(path=ROOT/u.path[1:],content_type='text/css' if u.path.endswith('.css') else 'text/javascript; charset=utf-8')
 return r.abort()
with sync_playwright() as pp:
 b=pp.chromium.launch(executable_path=os.getenv('CHROMIUM_BIN') or shutil.which('chromium'),args=['--no-sandbox'])
 c=b.new_context();c.route('**/*',route);p=c.new_page();fail=[];p.on('pageerror',lambda e:fail.append(str(e)))
 p.goto('https://fixture.invalid/');p.wait_for_selector('#kodik-video',state='attached')
 p.wait_for_function('document.querySelector(".watch-page")?.dataset.playback==="inline"')
 op=p.locator('[data-desk-op]');p.evaluate('minute(5)');op.wait_for(state='visible');assert p.locator('[data-desk-next]').is_hidden()
 op.click();assert abs(p.evaluate('clock()')-91.1)<.001
 p.evaluate('minute(1292)');assert p.locator('[data-desk-next]').is_visible() and op.is_hidden()
 p.evaluate('minute(10,1400)');assert op.is_hidden()
 form=p.locator('[data-opening-editor]');form.locator('summary').click();form.locator('[name=begin]').fill('0:06')
 form.locator('[name=end]').fill('0:40');form.locator('[name=runtime]').fill('23:20');form.locator('[type=submit]').click()
 assert 'Сохранено' in form.locator('[role=status]').inner_text(),(fail,form.inner_text(),form.locator('form').evaluate('f=>Array.from(f.elements).map(el=>[el.name,el.value,el.validationMessage])'));assert p.evaluate('clock()')==10
 op.wait_for(state='visible');op.click();assert p.evaluate('clock()')==40
 p.evaluate('minute(5)');assert op.is_hidden()
 p.evaluate('minute(10,1380)');assert op.is_hidden()
 p.evaluate('minute(10,1400)');form.locator('[data-forget]').click();assert op.is_hidden()
 btn=p.locator('[data-kodik-download]');status=p.locator('#kodik-download-status')
 btn.click();assert p.evaluate('saved.length')==1 and p.evaluate('saved[0].quality')=='720p' and not btn.is_enabled()
 p.evaluate("window.progress({phase:'progress',done:1,total:2,downloadId:'different'})")
 assert '50%' not in status.inner_text()
 p.evaluate("window.progress({phase:'progress',done:1,total:2,downloadId:saved[0].downloadId})")
 assert '50%' in status.inner_text()
 # Navigate to the next episode while the first is being saved. Its progress
 # must not turn the new episode into a falsely successful download.
 p.locator('#next').click()
 p.wait_for_function("location.hash.endsWith('/1/3') && document.querySelector('.watch-page').dataset.playback==='inline'")
 assert 'другая серия' in status.inner_text()
 p.evaluate("window.progress({phase:'progress',done:2,total:2,downloadId:saved[0].downloadId})")
 assert '100%' not in status.inner_text()
 p.evaluate('window.finishDownload()')
 p.wait_for_function("window.progress===null")
 assert btn.is_enabled() and status.inner_text()==''
 assert not fail,fail;assert '/v2/skip-times/20/2' in hits
 b.close();print('PASS real desktop watch route: Naruto/2 independent OP/ED 47 ms apart, exact 91.1s seek; wrong cut hidden, manual mark bounded/deletable, downloader progress scoped to request and episode, no media retrieval.')
