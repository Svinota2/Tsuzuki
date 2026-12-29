"""Run shipped desktop watch.js with a real, silent, locally generated video.
CHROMIUM_BIN may point to a headless Chromium with SwiftShader. No third-party media."""
import base64, json, os, re, shutil, subprocess, tempfile
from pathlib import Path
from io import BytesIO
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright
from PIL import Image,ImageChops,ImageStat
R=Path('tsuzuki-src/src/renderer')
old=Path('tests/desktop-player-actions.cjs').read_text()
mocks=dict((key,json.loads(value)) for key,value in re.findall(r"^'([^']+)':(\"[^\n]*\")[,]?$",old,re.M))
html="""<!doctype html><meta charset=utf-8><link href="/styles/upscale.css" rel=stylesheet>
<style>.online-player{position:relative;width:512px;height:288px;background:#000}.online-player>video{position:absolute;width:100%;height:100%;inset:0}.online-player>iframe,.tap-seek,.online-loading,[data-desk-actions]{display:none}</style>
<script src="/upscale.js"></script><main></main><script type=module>
import {render} from '/views/watch.js';window.mark=[];window.api={kodikVideo:async()=>({qualities:[{label:'720p',url:new URL('/movie.webm',location.href).href}]})};
window.cleanup=await render(document.querySelector('main'),['42','1','1','1']);</script>"""
with tempfile.TemporaryDirectory() as td:
 movie=Path(td)/'movie.webm'
 subprocess.run(['ffmpeg','-loglevel','error','-f','lavfi','-i','testsrc2=size=128x72:rate=15','-t','8','-an','-threads','1','-c:v','libvpx','-b:v','190k',movie],check=True)
 data=movie.read_bytes()
 subprocess.run(['ffmpeg','-loglevel','error','-f','lavfi','-i','testsrc2=size=128x72:rate=15','-t','8','-an','-threads','1','-c:v','libx264','-g','15','-pix_fmt','yuv420p','-f','hls','-hls_time','1','-hls_list_size','0',str(Path(td)/'test.m3u8')],check=True)
 hlshtml=html.replace('/movie.webm','/test.m3u8').replace('<script src="/upscale.js">','<link rel="stylesheet" href="/vendor/video-js.min.css"><script src="/vendor/video.min.js"></script><script src="/upscale.js">')
 def route(r):
  u=urlparse(r.request.url)
  if u.hostname not in ['fixture.test','other.test']:return r.abort()
  if u.path=='/movie.webm':return r.fulfill(body=data,content_type='video/webm')
  if u.path.startswith('/vendor/') and u.path in ('/vendor/video-js.min.css','/vendor/video.min.js'):return r.fulfill(path=R/u.path[1:],content_type='text/css' if u.path.endswith('.css') else 'text/javascript')
  if u.path=='/test.m3u8' or re.fullmatch(r'/test[0-9]+\.ts',u.path):return r.fulfill(path=Path(td)/u.path[1:],content_type='application/vnd.apple.mpegurl' if u.path.endswith('.m3u8') else 'video/mp2t')
  if u.path=='/':return r.fulfill(body=hlshtml if u.query=='hls' else html,content_type='text/html; charset=utf-8')
  if u.path in mocks:return r.fulfill(body=mocks[u.path],content_type='text/javascript; charset=utf-8')
  if u.path in ('/upscale.js','/styles/upscale.css','/views/watch.js','/seek-input.js'):
   return r.fulfill(path=R/u.path[1:],content_type='text/css' if u.path.endswith('.css') else 'text/javascript; charset=utf-8')
  return r.abort()
 with sync_playwright() as pw:
  b=pw.chromium.launch(executable_path=os.getenv('CHROMIUM_BIN') or shutil.which('chromium'),args=['--no-sandbox','--no-zygote','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--autoplay-policy=no-user-gesture-required'])
  c=b.new_context(viewport={'width':1000,'height':750})
  c.route('**/*',route);p=c.new_page();fail=[];p.on('pageerror',lambda e:fail.append(str(e)))
  p.goto('https://fixture.test');p.wait_for_function('document.querySelector("video")?.readyState>=2')
  v=p.locator('video');ui=p.locator('.ts-upscale-option select');st=p.locator('.ts-upscale-option small');area=p.locator('.online-player')
  v.evaluate('(v)=>{v.pause();v.currentTime=1.5;v.playbackRate=1.25;v.volume=.64;}');p.wait_for_function('!document.querySelector("video").seeking')
  assert ui.input_value()=='off' and not p.locator('.ts-upscale-layer').count()
  old=v.evaluate('v=>[v.currentSrc,v.currentTime,v.volume,v.playbackRate,v.paused,v.controls]')
  def img():return Image.open(BytesIO(area.screenshot())).convert('RGB').crop((0,0,512,180))
  before=img()
  ui.select_option('auto');p.wait_for_function("document.querySelector('video').classList.contains('ts-upscaled-video') || document.querySelector('.ts-upscale-option small').textContent.includes('Оригинал')")
  assert st.text_content()=='128×72 → 512×288',st.text_content()
  after=img();assert before.size==after.size and min(ImageStat.Stat(after).stddev)>35
  delta=ImageStat.Stat(ImageChops.difference(before,after)).mean
  assert .1<sum(delta)/3<18,delta # similar source and orientation, actually different pixels
  # UA captions and control bar remain on the SAME video, above the GPU layer.
  cueScript="""v=>{const t=v.addTextTrack('captions','QA','ru');t.mode='showing';const cue=new VTTCue(0,7,'TEST CAPTION');cue.line=1;t.addCue(cue);window.qaTrack=t;}"""
  v.evaluate(cueScript);p.wait_for_timeout(200)
  captioned=Image.open(BytesIO(area.screenshot())).convert('RGB')
  p.evaluate("window.qaTrack.mode='hidden'");p.wait_for_timeout(200)
  plain=Image.open(BytesIO(area.screenshot())).convert('RGB')
  assert max(ImageStat.Stat(ImageChops.difference(captioned,plain)).sum)>5000, 'caption did not render'
  assert old==v.evaluate('v=>[v.currentSrc,v.currentTime,v.volume,v.playbackRate,v.paused,v.controls]')
  assert p.evaluate("document.querySelector('.ts-upscale-layer').nextElementSibling===document.querySelector('video')")
  ui.select_option('clear');assert '512×288' in st.text_content();assert p.evaluate('localStorage.getItem("tsuzuki:upscale:v1")')=='clear'
  area.evaluate("el=>{el.style.width='128px';el.style.height='72px'}");p.wait_for_function("document.querySelector('.ts-upscale-option small').textContent.includes('не нужно')")
  area.evaluate("el=>{el.style.width='512px';el.style.height='288px'}");p.wait_for_function("document.querySelector('.ts-upscale-layer:not([hidden])')")
  v.evaluate('async v=>{await v.play()}');p.wait_for_function('document.querySelector("video").currentTime>1.8');v.evaluate('v=>v.pause()')
  p.evaluate("document.querySelector('canvas').getContext('webgl').getExtension('WEBGL_lose_context').loseContext()")
  p.wait_for_function("document.querySelector('.ts-upscale-option small').textContent.includes('GPU')")
  assert not v.evaluate("v=>v.classList.contains('ts-upscaled-video')")
  ui.select_option('off');ui.select_option('auto')
  v.evaluate("v=>v.dispatchEvent(new Event('encrypted'))");assert 'защищённое' in st.text_content() and not p.locator('.ts-upscale-layer').count()
  v.evaluate("v=>{v.src='https://other.test/movie.webm';v.load()}");p.wait_for_function("document.querySelector('.ts-upscale-option small').textContent.includes('не разрешает')")
  assert v.evaluate("v=>v.readyState>=2 && v.controls && !v.error && !v.classList.contains('ts-upscaled-video')")
  p.evaluate('cleanup()');assert not p.locator('.ts-upscale-option,.ts-upscale-layer').count()
  assert not fail,fail
  p.goto('https://fixture.test/?hls')
  p.wait_for_function('document.querySelector("video.vjs-tech")?.readyState>=2',timeout=20000)
  vid=p.locator('video.vjs-tech');p.locator('.ts-upscale-option select').select_option('clear')
  p.wait_for_selector('canvas.ts-upscale-layer:not([hidden])')
  assert '512×288' in p.locator('.ts-upscale-option small').inner_text()
  assert vid.evaluate("v=>v.currentSrc.startsWith('blob:')"),vid.evaluate('v=>v.currentSrc')
  assert p.locator('.vjs-control-bar').count()==1
  assert p.evaluate("!!document.querySelector('.video-js canvas.ts-upscale-layer')")
  p.locator('.ts-upscale-option select').select_option('anime')
  p.wait_for_function("document.querySelector('.ts-upscale-option small').textContent.includes('GPU, не ИИ')")
  p.locator('.ts-upscale-compare').click()
  p.wait_for_selector('.video-js .ts-upscale-divider:not([hidden])')
  assert p.locator('video').count()==1
  assert p.locator('.vjs-control-bar').count()==1
  p.locator('.online-player').evaluate('(e)=>e.requestFullscreen()');p.wait_for_function("document.fullscreenElement && document.querySelector('.ts-upscale-layer:not([hidden])') && document.querySelector('.ts-upscale-divider:not([hidden])')")
  p.evaluate("document.exitFullscreen()")
  p.evaluate('cleanup()');assert not p.locator('.ts-upscale-layer').count()
  assert not fail,fail;print('PASS actual bundled Video.js MSE/HLS: synthetic AVC VOD decoded from blob, controls intact, Anime Boost A/B and container fullscreen retain upscaling.')
  b.close()
  print('PASS desktop watch route: real decoded 128x72 -> 512x288; GPU pixels differ vs native, RGB mean deltas',delta,'; default off, pause/seek/time/rate/volume/controls preserved, saved modes, resize/native resolution, playback, context loss, protected and cross-origin fallbacks, teardown.')
