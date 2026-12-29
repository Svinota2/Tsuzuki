"""Offline phone watch-route regression: decode a generated silent HLS fixture with
the actual bundled Video.js. Native tracked/PiP handoff uses a mock bridge.
Run: python tests/ts221-next-browser.py (Chromium, ffmpeg, Python Playwright).
"""
import json, mimetypes, os, shutil, subprocess, tempfile, time
from pathlib import Path
from urllib.parse import urlparse, unquote
from importlib.machinery import SourceFileLoader
from playwright.sync_api import sync_playwright
k=SourceFileLoader('kodik',str(Path(__file__).with_name('kodik-recovery.py'))).load_module()
bridge=k.bridge.replace('MODE',json.dumps('next')).replace("return answer(id,true,{qualities:[]});","""return answer(id,true,{qualities:[1080,720,480].map(h=>({label:h+'p',url:'https://fixture.invalid/'+url.split('/').pop()+'/'+h+'/vod.m3u8'}))});""")
bridge=bridge.replace("manual:true","manual:false").replace("const results = [{link:url","const results = [{shikimori_id:'20',link:url")
bridge=bridge.replace("   if (url.startsWith('https://kodik-api.com/search?')) {","""   if(url.includes('graphql')) return answer(id,true,{status:200,text:JSON.stringify({data:{animes:[{id:'20',malId:'20',name:'QA',status:'released',kind:'tv',episodes:2,episodesAired:2}]}})});
   if (url.startsWith('https://kodik-api.com/search?')) {""")
bridge=bridge.replace("openPlayer:(id,url)=>", """openTrackedEpisode:(id,url,title,qualities,pos,canNext,cues)=>{
    window.calls.opened.push({title,canNext,pos,cues,url});
    answer(id,true,{positionMs:43000,durationMs:120000,nextEpisode:window.requestNext===true,error:false,qualityLabel:window.returnQuality||''});
  },
  openPlayer:(id,url)=>""")
bridge+="""
window.pipMessages=[];
window.loadedMedia=0;
document.addEventListener('loadedmetadata', e => {
 if (e.target.closest?.('.online-player')) window.loadedMedia++;
},true);
window.TsuzukiInlinePip={
 postMessage:s=>window.pipMessages.push(JSON.parse(s))
};
window.pipEvent=(type,active)=>window.TsuzukiInlinePip.onmessage({data:JSON.stringify({type,active})});
"""
with tempfile.TemporaryDirectory() as d,sync_playwright() as pw:
 path=Path(d)
 subprocess.run(['ffmpeg','-hide_banner','-loglevel','error','-f','lavfi','-i','testsrc2=size=160x90:rate=2:duration=120','-an','-c:v','libx264','-preset','ultrafast','-g','4','-pix_fmt','yuv420p','-f','hls','-hls_time','4','-hls_playlist_type','vod','-hls_segment_filename',str(path/'s%02d.ts'),str(path/'vod.m3u8')],check=True)
 b=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_BIN') or shutil.which('chromium'),args=['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader'])
 context=b.new_context(viewport={'width':390,'height':844},has_touch=True,is_mobile=True)
 context.add_init_script(bridge)
 def route(r):
  u=urlparse(r.request.url)
  if u.hostname=='appassets.androidplatform.net':
   f=(k.WWW/unquote(u.path).lstrip('/')).resolve()
   if f.is_relative_to(k.WWW) and f.is_file():return r.fulfill(path=f,content_type=mimetypes.guess_type(str(f))[0] or 'application/octet-stream')
  if u.hostname=='fixture.invalid':
   f=path/Path(u.path).name
   if f.is_file():return r.fulfill(path=f,content_type='application/vnd.apple.mpegurl' if f.suffix=='.m3u8' else 'video/mp2t',headers={'Access-Control-Allow-Origin':'*'})
  if u.hostname=='api.aniskip.com':
   return r.fulfill(json={'found':True,'results':[{'skipType':'op','episodeLength':120,'interval':{'startTime':2,'endTime':9}},{'skipType':'ed','episodeLength':120,'interval':{'startTime':100,'endTime':117}}]},headers={'Access-Control-Allow-Origin':'*'})
  return r.abort()
 context.route('**/*',route)
 page=context.new_page()
 def wait(js):
  # Evaluate directly via CDP: the production app intentionally forbids eval.
  until=time.monotonic()+15
  while time.monotonic()<until:
   if page.evaluate(js):return
   page.wait_for_timeout(50)
  snapshot=page.evaluate("""()=>{const v=document.querySelector('.online-player video');return {route:location.hash,time:v?.currentTime,ready:v?.readyState,seeking:v?.seeking,duration:v?.duration,paused:v?.paused,metadata:window.loadedMedia}}""")
  raise AssertionError('Timed out: '+js+' '+str(snapshot))
 def seek(seconds):
  v.evaluate('(v,t)=>{v.currentTime=t}',seconds)
  # A currentTime assignment alone is not proof that the asynchronous HLS
  # decoder has completed the seek. Await seeked before a second seek.
  wait(f"(()=>{{const v=document.querySelector('.online-player video');return v && !v.seeking && v.readyState>=2 && Math.abs(v.currentTime-{seconds})<0.7}})()")
 def wait_new_episode(metadata,expected_hash,position):
  # Video.js reuses its DOM video. The previous source can still have
  # readyState >= 2 when the route changes. Await the new media's metadata
  # AND its saved-position seek before asserting anything about the new episode.
  wait(f"(()=>{{const v=document.querySelector('.online-player video');return location.hash.endsWith('{expected_hash}') && loadedMedia>{metadata} && v && !v.seeking && v.readyState>=2 && v.currentTime >= {position} - 0.7 && v.currentTime < {position} + 4}})()")
 errors=[];page.on('pageerror',lambda e: errors.append(str(e)))
 page.goto('https://appassets.androidplatform.net/index.html#/watch/20/1/1/1')
 page.locator('[data-source-notice] [data-open]').click()
 page.wait_for_selector('.watch-page[data-playback=inline]')
 wait("document.querySelector('.online-player video')?.readyState>=2")
 v=page.locator('.online-player video')
 v.evaluate('(v)=>v.pause()')
 assert v.evaluate('(v)=>v.playsInline && Math.abs(v.duration-120)<1')
 # A REAL decoded source in the shipped phone watch route. No external media or models.
 up=page.locator('.ts-upscale-option select'); assert up.input_value()=='off'
 original=v.evaluate("v=>({src:v.currentSrc,time:v.currentTime,rate:v.playbackRate})")
 up.select_option('auto')
 wait("!!document.querySelector('.ts-upscale-layer:not([hidden])')")
 assert page.locator('.ts-upscale-layer').evaluate("c=>c.width>160 && c.height>90"),'no output upscale'
 assert v.evaluate("v=>v.paused && v.currentSrc") == original['src']
 # Compare the same paused decoded frame with Anime Boost enabled, not a second video/stream.
 up.select_option('anime')
 wait("!!document.querySelector('.ts-upscale-layer:not([hidden])') && !document.querySelector('.ts-upscale-compare')?.disabled")
 comparison=page.locator('.ts-upscale-compare')
 comparison.click()
 assert comparison.get_attribute('aria-pressed')=='true'
 wait("!!document.querySelector('.ts-upscale-divider:not([hidden])')")
 split=page.locator('.ts-upscale-split')
 split.evaluate("(s)=>{s.value=25;s.dispatchEvent(new Event('input',{bubbles:true}))}")
 wait("document.querySelector('.ts-upscale-divider')?.style.getPropertyValue('--split')==='25%'")
 assert v.evaluate("v=>v.paused && v.currentSrc") == original['src']
 assert v.evaluate("v=>v.currentTime")==original['time']
 page.evaluate("pipEvent('mode',true)")
 wait("!document.querySelector('.ts-upscale-layer:not([hidden])')")
 assert not split.is_visible() and comparison.is_disabled()
 page.evaluate("pipEvent('mode',false)")
 wait("!!document.querySelector('.ts-upscale-layer:not([hidden])')")
 assert comparison.get_attribute('aria-pressed')=='false'
 up.select_option('off')
 assert page.locator('.ts-upscale-layer').count()==0 and v.evaluate('v=>v.currentTime')==original['time']
 print('PASS phone actual paused decoded HLS: local GPU + Anime Boost + A/B, PiP original/compare reset and return, off without source/time reset')

 assert page.locator('[data-kodik-quality] option:checked').inner_text()=='720p'
 assert page.locator('#mark').is_visible() and page.locator('[data-act=open-ep]').is_visible()
 assert not page.evaluate('calls.opened') and not page.evaluate('document.fullscreenElement')
 box=page.locator('.online-player').bounding_box();assert box['width']<=390 and abs(box['width']/box['height']-16/9)<.09,box
 page.locator('#mark').click(); assert page.locator('#mark').get_attribute('aria-pressed')=='true'
 page.locator('#mark').click()
 page.locator('[data-act=open-ep]').click();assert page.locator('[data-ep="1:2"]').is_visible()
 page.locator('.sheet-close').click()
 seek(3)
 page.locator('[data-inline-opening]').click()
 wait("(()=>{const v=document.querySelector('.online-player video');return !v.seeking && v.readyState>=2 && Math.abs(v.currentTime-9)<1})()")
 assert page.locator('[data-inline-next]').is_hidden()
 seek(32)
 # Switching selected quality while paused preserves time and stays paused.
 quality=page.locator('[data-kodik-quality]')
 metadata=page.evaluate('loadedMedia')
 quality.select_option(label='480p')
 wait_new_episode(metadata,'/1/1',32)
 assert v.evaluate('v=>v.paused') and quality.locator('option:checked').inner_text()=='480p'
 page.evaluate("window.returnQuality='1080p'")
 metadata=page.evaluate('loadedMedia')
 page.locator('.ts-expand').click()
 wait('window.calls.opened.length===1 && document.querySelector(".watch-page").dataset.playback==="inline"')
 call=page.evaluate('calls.opened[0]')
 assert 31000<=call['pos']<=33000 and call['canNext'] and call['cues'] and '/480/' in call['url'],call
 wait_new_episode(metadata,'/1/1',43)
 assert quality.locator('option:checked').inner_text()=='1080p' and v.evaluate('v=>v.paused')
 page.evaluate("window.returnQuality=''")
 wait("(()=>{const v=document.querySelector('.online-player video');return !v.seeking && v.readyState>=2 && Math.abs(v.currentTime-43)<1})()")
 assert v.evaluate('v=>v.paused') and '/1/1' in page.evaluate('location.hash')
 seek(118)
 # Credits ended at 117s; Next must stay available until actual end.
 assert page.locator('[data-inline-next]').is_visible()
 seek(105)
 metadata=page.evaluate('loadedMedia')
 page.locator('[data-inline-next]').click()
 wait_new_episode(metadata,'/1/2',42)
 assert page.evaluate('calls.opened.length')==1
 assert page.evaluate("async()=>{const s=await import('./store.js');return [s.isWatched(20,1),s.isWatched(20,2)]}")==[True,False]
 v.evaluate('v=>v.pause()')
 seek(111)
 assert page.locator('[data-inline-next]').is_hidden()
 page.set_viewport_size({'width':844,'height':390})
 assert page.locator('.watch-page').get_attribute('data-playback')=='inline' and page.evaluate('window.calls.opened.length')==1
 # The optional native window may also advance. Returning then keeps the new
 # episode inline with exactly one runtime and preserves watch history.
 metadata=page.evaluate('loadedMedia')
 page.locator('#prev').click()
 wait_new_episode(metadata,'/1/1',105)
 page.evaluate("window.requestNext=true")
 metadata=page.evaluate('loadedMedia')
 page.locator('.ts-expand').click()
 wait('calls.opened.length===2')
 wait_new_episode(metadata,'/1/2',111)
 assert page.evaluate("async()=>{const s=await import('./store.js');return [s.isWatched(20,1),s.isWatched(20,2)]}")==[True,False]
 # The SAME native DOM object survives mode switches. Paused media sends
 # playing=false; system actions pause/play only while the host is in PiP.
 page.set_viewport_size({'width':390,'height':844})
 wait("document.querySelector('.online-player video')?.readyState>=2")
 page.evaluate("window.pipSameVideo=document.querySelector('.online-player video')")
 v.evaluate("v=>v.play()")
 wait("pipMessages.at(-1)?.type==='state' && pipMessages.at(-1)?.playing===true")
 page.evaluate("pipEvent('mode',true)")
 page.set_viewport_size({'width':260,'height':146})
 wait("document.documentElement.classList.contains('ts-inline-pip')")
 box=page.locator('.online-player').bounding_box()
 assert abs(box['x'])<1 and abs(box['y'])<1 and abs(box['width']-260)<1 and abs(box['height']-146)<1,box
 assert page.evaluate("getComputedStyle(document.querySelector('#mark')).visibility")== 'hidden'
 assert page.evaluate("window.pipSameVideo===document.querySelector('.online-player video')")
 page.evaluate("pipEvent('pause')")
 wait("document.querySelector('.online-player video').paused && pipMessages.at(-1)?.playing===false")
 page.evaluate("pipEvent('play')")
 wait("!document.querySelector('.online-player video').paused && pipMessages.at(-1)?.playing===true")
 page.set_viewport_size({'width':390,'height':844})
 page.evaluate("pipEvent('mode',false)")
 assert page.evaluate("!document.documentElement.classList.contains('ts-inline-pip') && window.pipSameVideo===document.querySelector('.online-player video')")
 assert page.locator('#mark').is_visible()
 page.evaluate("pipEvent('mode',true)")
 page.evaluate("pipEvent('stop')")
 wait("document.querySelector('.online-player video').paused && pipMessages.at(-1)?.type==='clear'")
 page.evaluate("pipEvent('play')")
 assert v.evaluate('v=>v.paused') and not page.evaluate("document.documentElement.classList.contains('ts-inline-pip')")
 page.evaluate("pipEvent('foreground')")
 v.evaluate('v=>v.play()')
 wait("pipMessages.at(-1)?.playing===true")
 page.evaluate("location.hash='#/catalog'")
 wait("pipMessages.at(-1)?.type==='clear' && !document.documentElement.classList.contains('ts-inline-pip')")
 assert not errors,errors
 print('PASS: packaged phone page; decoded silent HLS; portrait 16:9 + controls, picker, mark; 720p, paused quality switch 480p → native 1080p; Next persists after ED; verified opening, next near ending and one watched mark; optional native handoff 32s -> 43s, paused on return; rotate without relaunch; PiP mock same decoder, video-only layout, remote actions, dismissal and nav cleanup; no external traffic.')
 b.close()
