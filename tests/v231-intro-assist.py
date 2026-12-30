"""Actual watch renderers + a synthetic media clock. Every request is intercepted.
Timing fixture: AniSkip, MAL 20/26, different cut; no footage/audio or external hosts."""
import json,re,os,shutil
from pathlib import Path
from urllib.parse import urlparse,parse_qs
from playwright.sync_api import sync_playwright
base=Path(__file__).resolve().parents[1]
src=(base/'tests/desktop-player-actions.cjs').read_text()
mocks=dict((k,json.loads(v)) for k,v in re.findall(r"^'([^']+)':(\"[^\n]*\")[,]?$",src,re.M))
mocks.pop('/api/episode-cues.js')
mocks['/api/shikimori.js']=mocks['/api/shikimori.js'].replace("'42'","'20'").replace('malId:42','malId:20').replace('episodes:2','episodes:220').replace('episodesAired:2','episodesAired:220')
mocks['/api/kodik.js']=mocks['/api/kodik.js'].replace("'42'","'20'").replace('[1,2].map','[26,27].map')
html='''<!doctype html><meta charset=utf-8><link href="/styles/redesign-player.css" rel=stylesheet><main></main><script type=module>
import {render} from '/views/watch.js';
window.mark=[];window.api={episodeActions:true,kodikVideo:async()=>({qualities:[{label:'720p',url:'https://fixture.invalid/silent.mp4'}]})};
let now=33,d=1357;
for (const [k,v] of Object.entries({src:{get(){return this._f||''},set(v){this._f=v}},currentTime:{get:()=>now,set:t=>now=t},duration:{get:()=>d},seekable:{get:()=>({length:1,start:()=>0,end:()=>d})}}))Object.defineProperty(HTMLMediaElement.prototype,k,{...v,configurable:true});
HTMLMediaElement.prototype.play=()=>Promise.resolve();HTMLMediaElement.prototype.pause=()=>{};
window.minute=(t,dur)=>{now=t;d=dur;const v=document.querySelector('#kodik-video');v.dispatchEvent(new Event('loadedmetadata'));v.dispatchEvent(new Event('timeupdate'));};
window.clock=()=>now;await render(document.querySelector('main'),['20','1','1','26']);</script>'''
with sync_playwright() as pp:
 b=pp.chromium.launch(executable_path=os.getenv('CHROMIUM_BIN') or shutil.which('chromium'),args=['--no-sandbox'])
 for root in ['tsuzuki-src/src/renderer','tsuzuki-phone-src/app/src/main/assets/www','tsuzuki-tv-src/app/src/main/assets/www']:
  seen=[];blocked=[];errors=[]
  ctx=b.new_context(viewport={'width':390,'height':844})
  def route(req):
   u=urlparse(req.request.url)
   if u.hostname=='api.aniskip.com':
    dur=float(parse_qs(u.query)['episodeLength'][0]);seen.append((u.path,dur))
    rows=([{'skipType':'op','episodeLength':1586.552,'interval':{'startTime':2.922,'endTime':92.922}}] if dur==0 else
          [{'skipType':'op','episodeLength':1359,'interval':{'startTime':0,'endTime':90}}] if dur==1357 else [])
    return req.fulfill(json={'found':bool(rows),'results':rows},headers={'Access-Control-Allow-Origin':'*'})
   if u.hostname!='fixture.invalid':blocked.append(req.request.url);return req.abort()
   if u.path=='/':return req.fulfill(body=html,content_type='text/html; charset=utf-8')
   if u.path in mocks:return req.fulfill(body=mocks[u.path],content_type='text/javascript; charset=utf-8')
   if u.path in ('/views/watch.js','/api/episode-cues.js','/seek-input.js','/inline-pip.js','/styles/redesign-player.css'):
    return req.fulfill(path=base/root/u.path[1:],content_type='text/css' if u.path.endswith('.css') else 'text/javascript; charset=utf-8')
   return req.abort()
  ctx.route('**/*',route);p=ctx.new_page();p.on('pageerror',lambda e: errors.append(str(e)))
  p.goto('https://fixture.invalid/');p.wait_for_selector('.watch-page[data-playback=inline]');p.evaluate('minute(33,1357)')
  assist=p.locator('[data-intro-assist]');p.wait_for_function("document.querySelector('[data-intro-assist]').textContent.includes('1:30')")
  assert ('/v2/skip-times/20/26',1357) in seen and p.evaluate('clock()')==33
  assist.click();dialog=p.locator('dialog[open]');assert 'близкой' in dialog.inner_text() and p.evaluate('clock()')==33
  dialog.get_by_role('button',name='До ≈ 1:30').click();assert p.evaluate('clock()')==90
  assist.click();assert p.evaluate('clock()')==33
  p.evaluate('minute(15,1200)');assist.click();assert 'Точной отметки нет' in dialog.inner_text()
  dialog.get_by_role('button',name='+60 с').click();assert p.evaluate('clock()')==75
  assist.click();assert p.evaluate('clock()')==15
  # The same source has explicitly named embedded chapters; no provider call needed.
  p.evaluate("""()=>{const v=document.querySelector('.online-player video');const tr=v.addTextTrack('chapters','Chapters');tr.mode='hidden';tr.addCue(new VTTCue(5,55,'Opening'));minute(10,1200)}""")
  assert assist.inner_text()=='Пропустить опенинг';assist.click();assert p.evaluate('clock()')==55
  assert p.evaluate('mark.length')==0 and not errors and not blocked,(root,errors,blocked)
  print('PASS',root,': duration-specific lookup, distinct approximate action + opt-in/undo, missing-timing chooser, embedded OP chapter; no network media')
  ctx.close()
 b.close()
