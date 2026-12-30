"""Anime Boost live A/B: actual desktop watch route and locally generated silent frame.

No network media. CHROMIUM_BIN may point to a Chromium with SwiftShader.
Optional BOOST_PREVIEW writes an untouched screenshot for visual QA.
"""
import json, os, re, shutil, subprocess, tempfile
from pathlib import Path
from io import BytesIO
from urllib.parse import urlparse
from PIL import Image,ImageDraw,ImageChops,ImageStat
from random import Random
from playwright.sync_api import sync_playwright
R=Path('tsuzuki-src/src/renderer')
old=Path('tests/desktop-player-actions.cjs').read_text()
mocks=dict((key,json.loads(value)) for key,value in re.findall(r"^'([^']+)':(\"[^\n]*\")[,]?$",old,re.M))
html="""<!doctype html><meta charset=utf-8><link href="/styles/upscale.css" rel=stylesheet>
<style>body{background:#211c29;color:#f8f6ff;font:15px system-ui}.online-player{position:relative;width:640px;height:360px;background:#000}.online-player>video{position:absolute;width:100%;height:100%;inset:0}.online-player>iframe,.tap-seek,.online-loading,[data-desk-actions]{display:none}</style>
<script src="/upscale.js"></script><main></main><script type=module>
import {render} from '/views/watch.js';window.mark=[];window.api={kodikVideo:async()=>({qualities:[{label:'720p',url:new URL('/movie.webm',location.href).href}]})};
window.cleanup=await render(document.querySelector('main'),['42','1','1','1']);</script>"""
with tempfile.TemporaryDirectory() as td:
 # Flat grayscale/colored regions with deterministic subtle compression-like
 # texture, and high-contrast shapes/contours. Static identical frames so GPU
 # image comparisons don't confuse a temporal scene change for an improvement.
 im=Image.new('RGB',(160,90),'#d0c0dc');d=ImageDraw.Draw(im)
 d.rectangle((6,11,153,43),fill='#999199')
 d.line((10,80,54,46),fill='#251b31',width=2)
 d.line((150,80,106,46),fill='#251b31',width=2)
 d.polygon([(57,84),(80,45),(103,84)],fill='#231833')
 d.polygon([(62,80),(80,51),(98,80)],fill='#e8dfef')
 d.arc((25,47,62,86),25,300,fill='#483c67',width=2)
 d.arc((98,47,135,86),240,515,fill='#483c67',width=2)
 rng=Random(7089);pix=im.load()
 for y in range(90):
  for x in range(160):
   c=pix[x,y];n=rng.choice((-7,-5,-3,-1,1,3,5,7))
   pix[x,y]=tuple(max(0,min(255,i+n)) for i in c)
 im.save(Path(td)/'frame.png')
 movie=Path(td)/'movie.webm'
 subprocess.run(['ffmpeg','-loglevel','error','-loop','1','-i',str(Path(td)/'frame.png'),'-t','20','-r','15','-an','-threads','1','-c:v','libvpx-vp9','-pix_fmt','yuv420p','-b:v','0','-lossless','1',str(movie)],check=True)
 data=movie.read_bytes()
 def route(r):
  u=urlparse(r.request.url)
  if u.hostname not in ['fixture.test','other.test']:return r.abort()
  if u.path=='/movie.webm':return r.fulfill(body=data,content_type='video/webm')
  if u.path=='/':return r.fulfill(body=html,content_type='text/html; charset=utf-8')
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
  btn=p.locator('.ts-upscale-compare');slider=p.locator('.ts-upscale-split');overlay=p.locator('.ts-upscale-divider')
  v.evaluate('(v)=>{v.pause();v.currentTime=1.5;v.playbackRate=1.25;v.volume=.64;}');p.wait_for_function('!document.querySelector("video").seeking')
  assert ui.input_value()=='off' and btn.is_disabled() and slider.is_hidden() and not p.locator('.ts-upscale-layer').count()
  old=v.evaluate('v=>[v.currentSrc,v.currentTime,v.volume,v.playbackRate,v.paused,v.controls]')
  def img():return Image.open(BytesIO(area.screenshot())).convert('RGB')
  def diff(a,b,region):
   return sum(ImageStat.Stat(ImageChops.difference(a.crop(region),b.crop(region))).mean)/3
  p.mouse.move(985,735);before=img()
  ui.select_option('anime');p.wait_for_selector('canvas.ts-upscale-layer:not([hidden])')
  assert st.text_content()=='160×90 → 640×360 · GPU, не ИИ',st.text_content()
  assert not btn.is_disabled();assert p.locator('video').count()==1
  processed=img()
  # Real denoising in the flat portion; no false AI claims.
  roi=(50,68,580,105)
  bstd=sum(ImageStat.Stat(before.crop(roi)).stddev)/3
  astd=sum(ImageStat.Stat(processed.crop(roi)).stddev)/3
  assert .2<astd<bstd*.86,(bstd,astd)
  assert diff(before,processed,(70,175,570,293))>0.35
  assert min(ImageStat.Stat(processed.crop((30,165,610,324))).stddev)>35
  btn.click();p.wait_for_function("document.querySelector('.ts-upscale-compare').getAttribute('aria-pressed')==='true' && !document.querySelector('.ts-upscale-divider').hidden")
  assert slider.input_value()=='50' and slider.is_visible()
  p.mouse.move(985,735);middle=img()
  # In the split render, left is the original bilinear and right is identical
  # to the enhanced endpoint, on one real decoded frame. Ignore divider/badges.
  assert diff(before,middle,(28,60,298,285))<2.8
  assert diff(processed,middle,(345,60,610,285))<.2
  # Keyboard range can change the split without seeking the media.
  slider.focus();slider.press('End');p.wait_for_function("document.querySelector('.ts-upscale-divider').style.getPropertyValue('--split')==='100%'")
  assert diff(before,img(),(32,60,605,286))<2.8
  slider.press('Home');p.wait_for_function("document.querySelector('.ts-upscale-divider').style.getPropertyValue('--split')==='0%'")
  assert diff(processed,img(),(32,60,605,286))<.25
  slider.evaluate("e=>{e.value='50';e.dispatchEvent(new Event('input',{bubbles:true}))}")
  p.wait_for_function("document.querySelector('.ts-upscale-divider').style.getPropertyValue('--split')==='50%'")
  handle=p.locator('.ts-upscale-handle');rect=handle.bounding_box();stage=area.bounding_box()
  p.mouse.move(rect['x']+rect['width']/2,rect['y']+rect['height']/2);p.mouse.down()
  p.mouse.move(stage['x']+stage['width']*.75,rect['y']+rect['height']/2,steps=4);p.mouse.up()
  assert 74<=int(slider.input_value())<=76,slider.input_value()
  # Paused snapshot still exactly the same video state; caption still painted.
  assert old==v.evaluate('v=>[v.currentSrc,v.currentTime,v.volume,v.playbackRate,v.paused,v.controls]')
  v.evaluate("""v=>{const t=v.addTextTrack('captions','QA','ru');t.mode='showing';const cue=new VTTCue(0,7,'TEST CAPTION');cue.line=1;t.addCue(cue);window.qaTrack=t;}""")
  p.wait_for_timeout(150);withcap=img();p.evaluate("window.qaTrack.mode='hidden'");p.wait_for_timeout(150)
  assert max(ImageStat.Stat(ImageChops.difference(withcap,img())).sum)>5000
  if os.getenv('BOOST_PREVIEW'):
   slider.evaluate("e=>{e.value='50';e.dispatchEvent(new Event('input',{bubbles:true}))}")
   p.wait_for_function("document.querySelector('.ts-upscale-divider').style.getPropertyValue('--split')==='50%'")
   p.mouse.move(985,735);img().save(os.environ['BOOST_PREVIEW'])
  # 1:1 filtering is still useful; auto/clear do not upscale native size.
  area.evaluate("el=>{el.style.width='160px';el.style.height='90px'}")
  p.wait_for_function("document.querySelector('.ts-upscale-option small').textContent.includes('без увеличения · 160×90')")
  assert not btn.is_disabled()
  area.evaluate("el=>{el.style.width='640px';el.style.height='360px'}")
  p.wait_for_function("document.querySelector('.ts-upscale-option small').textContent.includes('→ 640×360')")
  # Exercise power feedback deterministically, using cumulative synthetic
  # decoder counters while the real frame loop and shader are active.
  # Test adaptation by time scaling a controllable monotonic clock and counter.
  # Setting playback quality alone would not demonstrate actual GPU speed.
  v.evaluate("""v=>{window.qaQuality=0;v.getVideoPlaybackQuality=()=>({totalVideoFrames:window.qaQuality,droppedVideoFrames:Math.floor(window.qaQuality*.5)});const real=performance.now.bind(performance);let start=real();performance.now=()=>start+(real()-start)*10;v.play();}""")
  p.evaluate("window.qaCounter=setInterval(()=>window.qaQuality+=90,170)")
  p.wait_for_function("document.querySelector('.ts-upscale-option small').textContent.includes('снижена нагрузка')",timeout=12000)
  p.wait_for_function("document.querySelector('.ts-upscale-layer')?.width < 640",timeout=12000)
  assert btn.is_enabled(),st.text_content()
  p.wait_for_function("document.querySelector('.ts-upscale-option small').textContent.includes('не хватает скорости')",timeout=12000)
  assert btn.is_disabled() and slider.is_hidden() and not p.locator('.ts-upscale-layer').count()
  p.evaluate("clearInterval(window.qaCounter)");v.evaluate("v=>v.pause()")
  ui.select_option('off');ui.select_option('anime');p.wait_for_selector('canvas.ts-upscale-layer:not([hidden])')
  btn.click();p.wait_for_selector('.ts-upscale-divider:not([hidden])')
  # Actual named browser API event, with a stub property for headless non-PiP
  # builds. Native system PiP must bypass the compositor.
  p.evaluate("Object.defineProperty(document,'pictureInPictureElement',{configurable:true,get:()=>document.querySelector('video')});document.querySelector('video').dispatchEvent(new Event('enterpictureinpicture'))")
  assert btn.is_disabled() and slider.is_hidden() and not p.locator('.ts-upscale-layer').count()
  p.evaluate("delete document.pictureInPictureElement;document.querySelector('video').dispatchEvent(new Event('leavepictureinpicture'))")
  p.wait_for_selector('canvas.ts-upscale-layer:not([hidden])')
  assert btn.is_enabled() and btn.get_attribute('aria-pressed')=='false'
  # Native protected/opaque fallback; no permission changes.
  btn.click();v.evaluate("v=>v.dispatchEvent(new Event('encrypted'))")
  assert 'защищённое' in st.text_content() and btn.is_disabled() and slider.is_hidden()
  v.evaluate("v=>{v.src='https://other.test/movie.webm';v.load()}")
  p.wait_for_function("document.querySelector('.ts-upscale-option small').textContent.includes('не разрешает')")
  assert v.evaluate("v=>v.readyState>=2 && v.controls && !v.error && !v.classList.contains('ts-upscaled-video')")
  assert btn.is_disabled() and not p.locator('.ts-upscale-divider').count()
  p.evaluate('cleanup()');assert not p.locator('.ts-upscale-option,.ts-upscale-layer,.ts-upscale-divider').count()
  assert not fail,fail;b.close()
  print(f'PASS Anime Boost decoded-image test: flat region RGB stddev {bstd:.3f} → {astd:.3f}, retained high-contrast contours; split source equivalence, endpoints/drag/keyboard and CC, native 1:1, quality-feedback reduction and fallback, PiP mock/protected/real taint and cleanup.')
