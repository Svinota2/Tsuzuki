"""Packaged route integration. No network media. Generate an original silent fixture in tmp."""
import time,importlib.util,json,mimetypes,os,shutil,tempfile,subprocess
from pathlib import Path
from urllib.parse import urlparse,unquote
from playwright.sync_api import sync_playwright
ROOT=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location('fixture',ROOT/'tests/kodik-recovery.py')
old=importlib.util.module_from_spec(spec);spec.loader.exec_module(old)
ROOTS={'phone':old.WWW,'tv':ROOT/'tsuzuki-tv-src/app/src/main/assets/www','desktop':ROOT/'tsuzuki-src/src/renderer','site':ROOT/'cloud/dist'}
FKEY='/qa-night.mp4'
def make_clip(tmp):
 from PIL import Image,ImageDraw
 im=Image.new('RGB',(640,360));d=ImageDraw.Draw(im)
 for y in range(360):d.line((0,y,640,y),fill=(34+y//4,33+y//6,65+y//5))
 # Flat-color geometric landscape with a calm horizon, no third-party imagery.
 for x in range(23,635,29):
  y=(x*31%147)+5;d.ellipse((x,y,x+1+(x%2),y+1+(x%2)),fill='#f5dfc1')
 d.ellipse((436,41,507,112),fill='#f8cdaf')
 for points,color in [([(0,254),(119,154),(175,198),(280,126),(408,215),(471,171),(640,247)],'#6a587b'), ([(0,261),(101,229),(164,254),(268,188),(382,252),(474,211),(640,252)],'#4b4667'), ([(0,293),(150,253),(235,283),(341,231),(443,263),(530,229),(640,242)],'#31344d')]:
  d.polygon(points+[(640,360),(0,360)],fill=color)
 for x in range(0,649,19):
  h=(x*11)%24+10
  d.polygon([(x-8,312),(x,312-h),(x+9,312)],fill='#232e42')
 d.polygon([(0,304),(108,308),(236,299),(340,316),(531,297),(640,308),(640,360),(0,360)],fill='#1d293b')
 im.save(tmp/'sky.png')
 subprocess.run(['ffmpeg','-loglevel','error','-loop','1','-i',str(tmp/'sky.png'),'-t','12','-r','12','-c:v','libx264','-pix_fmt','yuv420p','-movflags','+faststart',str(tmp/'qa-night.mp4')],check=True)
def wait(p, expr, arg=None):
 until=time.monotonic()+10
 while time.monotonic()<until:
  if p.evaluate(expr, arg):return
  p.wait_for_timeout(40)
 raise AssertionError((expr,p.evaluate("window.original?.tagName==='VIDEO'?[original.currentTime,original.paused,original.seeking,original.duration,original.readyState,original.seekable.length,original.seekable.length?original.seekable.end(0):null]:location.hash")))
def main():
 with tempfile.TemporaryDirectory() as td, sync_playwright() as pw:
  tmp=Path(td);make_clip(tmp)
  b=pw.chromium.launch(executable_path=os.getenv('CHROMIUM_BIN') or shutil.which('chromium'),args=['--no-sandbox','--autoplay-policy=no-user-gesture-required'])
  for plat,mode,w,h,deny in [('phone','inline',390,844,False),('phone','inline',320,640,True),('phone','original',390,844,True),('tv','original',1280,720,True)]:
   web=ROOTS[plat];c=b.new_context(viewport={'width':w,'height':h},has_touch=plat=='phone', device_scale_factor=2 if w==390 else 1)
   bridge=old.bridge.replace('MODE',json.dumps(mode)).replace("'QA'", "'Полночный берег'").replace("title:'Полночный берег'},seasons", "title:'2х2'},seasons").replace("()=> 'phone'",f"()=> '{plat}'").replace("qualities:[]","qualities:[{label:'720p',url:'https://appassets.androidplatform.net/qa-night.mp4'}]")
   ep=1
   if mode=='inline' and w==390:
    ep=26
    bridge=bridge.replace("telemetry:false","telemetry:false,accent:'#c6abff',custom:{theme:'oled'}").replace("manual:true, episodes:2","manual:true, episodes:28")
    bridge=bridge.replace("{'1':{link:url+'/1'},'2':{link:url+'/2'}}","Object.fromEntries(Array.from({length:28},(_,i)=>[String(i+1),{link:url+'/'+(i+1)}]))")
   c.add_init_script(bridge+";window.TsuzukiInlinePip={postMessage:s=>{}};")
   if deny:c.add_init_script("Element.prototype.requestFullscreen=function(){return Promise.reject(new Error('API unavailable'))}")
   requests=[]
   def respond(r):
    u=urlparse(r.request.url)
    if u.hostname=='appassets.androidplatform.net':
     if u.path==FKEY:
      requests.append(u.path);buf=(tmp/'qa-night.mp4').read_bytes();size=len(buf);hdr=r.request.headers.get('range','')
      if hdr:
       a,e=hdr.removeprefix('bytes=').split('-');a=int(a or 0);e=min(int(e) if e else size-1,size-1)
       return r.fulfill(status=206,body=buf[a:e+1],content_type='video/mp4',headers={'Accept-Ranges':'bytes','Content-Range':f'bytes {a}-{e}/{size}'})
      return r.fulfill(body=buf,content_type='video/mp4',headers={'Accept-Ranges':'bytes'})
     path=(web/unquote(u.path).lstrip('/')).resolve()
     if path.is_relative_to(web) and path.is_file():return r.fulfill(path=path,content_type=mimetypes.guess_type(str(path))[0] or 'application/octet-stream')
    if u.hostname in ('kodik.info','kodikplayer.com'):return r.fulfill(body='<body style="background:#2c2232;color:white">Тестовый внешний плеер</body>',content_type='text/html;charset=utf-8')
    return r.abort()
   c.route('**/*',respond);p=c.new_page();errors=[];p.on('pageerror',lambda e: errors.append(str(e)));p.set_default_timeout(10000)
   p.goto('https://appassets.androidplatform.net/index.html#/watch/20/1/1/'+str(ep))
   p.locator('[data-source-notice] [data-open]').click();wanted='inline' if mode=='inline' else 'iframe'
   wait(p,'m=>document.querySelector(".watch-page")?.dataset.playback===m',arg=wanted)
   fs=p.locator('[data-stage-full]');fs.wait_for()
   if mode=='inline':
    wait(p,'document.querySelector(".online-player video")?.readyState>=2')
    p.evaluate("window.original=document.querySelector('.online-player video');window.original.pause();window.original.currentTime=2.5");wait(p,'!window.original.seeking')
   else:p.evaluate("window.original=document.querySelector('.online-player iframe')")
   p.wait_for_timeout(2250)
   if mode=='inline' and w==390 and os.getenv('STAGE_SCREENSHOT'):
    wait(p,"document.querySelector('.ts-episode-strip [aria-current=true]')?.textContent==='26'")
    p.wait_for_timeout(1800);p.screenshot(path=os.getenv('STAGE_SCREENSHOT'))
   if plat=='phone':
    assert p.locator('[data-act="open-ep"]').is_visible() and not p.locator('[data-opening-editor]').is_visible()
    assert p.evaluate("document.documentElement.scrollWidth<=innerWidth+1")
    p.locator('.ts-stage-settings > summary').click()
    if wanted=='inline':assert p.get_by_label('Качество видео').is_visible()
    p.locator('.ts-stage-settings > summary').click()
   bs=len(requests);awaited=p.evaluate('location.hash');
   if mode=='inline':
    p.evaluate('original.pause();original.currentTime=2.5');wait(p,'original.paused && !original.seeking && Math.abs(original.currentTime-2.5)<.2');before=p.evaluate('original.currentTime')
   fs.click();wait(p,"document.querySelector('.ts-stage-expanded')")
   if not deny:wait(p,"document.fullscreenElement===document.querySelector('.online-player')")
   box=p.locator('.online-player').bounding_box();assert abs(box['width']-w)<2 and abs(box['height']-h)<2,(plat,w,box)
   assert p.evaluate("window.original===(document.querySelector('.online-player '+(window.original.tagName==='VIDEO'?'video':'iframe')))")
   if mode=='inline':
    assert p.evaluate("t=>original.paused && Math.abs(original.currentTime-t)<.1",before),(before,p.evaluate("[original.currentTime,original.paused,original.duration,original.seeking]"))
   assert len(requests)==bs and p.evaluate('location.hash')==awaited
   if deny:
    assert p.evaluate('window.closeTsPlayerStage()')==True
   else:fs.click()
   wait(p,"!document.querySelector('.ts-stage-expanded') && !document.fullscreenElement")
   assert not p.locator('html').evaluate("n=>n.classList.contains('ts-stage-open')")
   if mode=='inline' and w==390:
    p.evaluate('original.play()');wait(p,'!original.paused')
    p.evaluate("TsuzukiInlinePip.onmessage({data:JSON.stringify({type:'mode',active:true})})");wait(p,"document.documentElement.classList.contains('ts-inline-pip')")
    p.evaluate("TsuzukiInlinePip.onmessage({data:JSON.stringify({type:'mode',active:false})})")
    wait(p,"document.querySelector('.ts-stage-expanded')")
    assert p.evaluate("document.querySelector('.online-player video')===original&&!original.paused")
    assert p.evaluate('window.closeTsPlayerStage()')
   assert not errors,errors;print('PASS',plat,w,wanted,'viewport fallback' if deny else 'native browser fullscreen + PiP restore')
   c.close()
  # Desktop secondary window (Electron preload seam) and the website's real
  # file-upload entry. Their decoders, tracks and UI controls are not stubbed.
  for plat in ['desktop','site']:
   web=ROOTS[plat];c=b.new_context(viewport={'width':800,'height':520})
   if plat=='desktop':c.add_init_script("window.mini={onInit:f=>window.initMini=f,state:async()=>({onTop:true}),update:()=>{},close:()=>window.didClose=true};")
   def local(r):
    u=urlparse(r.request.url)
    if u.hostname!='app.invalid':return r.abort()
    if u.path==FKEY:return r.fulfill(path=tmp/'qa-night.mp4',content_type='video/mp4')
    path=(web/unquote(u.path).lstrip('/')).resolve()
    if path.is_relative_to(web) and path.is_file():return r.fulfill(path=path,content_type=mimetypes.guess_type(str(path))[0] or 'application/octet-stream')
    return r.abort()
   c.route('**/*',local);p=c.new_page();p.set_default_timeout(10000)
   if plat=='site':
    p.goto('https://app.invalid/index.html#player')
    # Site may offer a gate on first use: direct navigation to the known public player.
    p.evaluate("async()=>{const p=await import('./players.js');p.initPlayer();}");p.locator('#tab-file').click()
    p.locator('#local').set_input_files(tmp/'qa-night.mp4');wait(p,"document.querySelector('#player-stage video')?.readyState>=2")
    button=p.locator('#player-stage [data-stage-full]');vid='#player-stage video'
   else:
    p.goto('https://app.invalid/mini.html');p.evaluate("initMini({list:[{url:'/qa-night.mp4',ep:1}],title:'QA',time:0,total:1})")
    wait(p,"document.querySelector('video')?.readyState>=2");button=p.locator('#full');vid='video'
   p.evaluate('s=>window.sample=document.querySelector(s)',vid);p.evaluate('sample.pause()');t=p.evaluate('sample.currentTime')
   button.click();wait(p,'!!document.fullscreenElement')
   assert p.evaluate('s=>document.querySelector(s)===sample && sample.paused',vid) and abs(p.evaluate('sample.currentTime')-t)<.2
   button.click();wait(p,'!document.fullscreenElement');assert not p.evaluate('!!window.didClose')
   c.close();print('PASS',plat,'real file -> same-decoder fullscreen -> same original window')
  b.close()
if __name__=='__main__':main()
