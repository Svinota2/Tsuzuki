"""Synthetic, silent test through the shipped phone WebGL renderer and live PWA Artplayer.
No external media or requests. PICTURE_PREVIEW optionally saves a real matched crop.
Compare the same decoded frame, not source-vs-reencoded or a mocked CSS filter.
"""
import io,json,math,os,shutil,subprocess,tempfile
from pathlib import Path
from urllib.parse import urlparse
import numpy as np
from PIL import Image,ImageDraw,ImageFilter,ImageFont
from playwright.sync_api import sync_playwright
R=Path(__file__).resolve().parents[1]; WEB=R/'cloud/dist'; A=R/'tsuzuki-phone-src/app/src/main/assets/www'
assert (A/'upscale.js').read_bytes()==(R/'tsuzuki-src/src/renderer/upscale.js').read_bytes()==(WEB/'upscale.js').read_bytes()==(R/'tsuzuki-tv-src/app/src/main/assets/www/upscale.js').read_bytes()
html='''<!doctype html><meta charset=utf-8><link href="/styles/upscale.css" rel="stylesheet"><style>*{box-sizing:border-box}body{margin:0}#s{width:960px;height:540px;position:relative}#s>video{position:absolute;width:100%;height:100%;inset:0}.ts-upscale-divider{visibility:hidden}</style><div id=s><video playsinline muted src="/video.webm"></video></div><div id=tools></div><script src="/upscale.js"></script><script>window.detach=TsuzukiUpscale.attach({video:document.querySelector('video'),tools,mobile:true});</script>'''
# Original illustration and test bars in normalized 960x540 geometry. Draw 2x
# then downsample to ground truth; simulate a lower-resolution compressed master.
W,H=960,540
im=Image.new('RGB',(W*2,H*2)); d=ImageDraw.Draw(im)
def poly(xy,fill):d.polygon([(round(x*2),round(y*2)) for x,y in xy],fill)
def line(xy,fill,w=1):d.line([(round(x*2),round(y*2)) for x,y in xy],fill,width=w*2,joint='curve')
def rect(box,fill):d.rectangle(tuple(n*2 for n in box),fill)
for y in range(H*2):
 t=y/(H*2);d.line((0,y,W*2-1,y),tuple(round(a+(b-a)*t) for a,b in zip((86,78,130),(238,175,169))))
d.ellipse((1400,130,1650,380),fill='#f9dfbc');poly([(0,333),(195,130),(380,310),(560,135),(810,341),(960,200),(960,500),(0,500)],'#776f96');poly([(22,310),(195,130),(297,228),(239,210),(196,169),(133,236),(112,234)],'#b5a8bf');poly([(145,342),(324,187),(515,325),(710,210),(920,329),(960,260),(960,482),(145,482)],'#48455f');poly([(330,355),(478,224),(681,372),(813,292),(960,396),(960,540),(330,540)],'#33324b');rect((0,437,960,540),'#242438');line([(0,482),(280,438),(410,455),(711,420),(960,451)],'#bc8193',3)
# Angular observatory and fine sloping/curved linework
poly([(230,420),(342,273),(376,273),(487,423)],'#342f4b');poly([(245,417),(350,278),(366,278),(468,417)],'#b8a6c4');poly([(280,411),(352,310),(426,411)],'#62536f');poly([(303,407),(351,342),(399,407)],'#e4c9cf');poly([(325,405),(351,370),(374,405)],'#37344d');line([(215,419),(493,421)],'#25263a',4);line([(359,271),(359,200)],'#3c334a',3);d.arc((620,304,816,510),2,160,fill='#453c5b',width=6);d.arc((646,325,802,483),2,151,fill='#ead7d7',width=4)
# Explicit flat, edge, and known diagonal test regions kept OUT of the preview.
rect((0,0,230,78),(125,125,125));rect((0,488,225,539),(46,46,46));rect((110,488,225,539),(211,211,211));
ref=im.resize((W,H),Image.Resampling.LANCZOS);low=ref.resize((320,180),Image.Resampling.LANCZOS).filter(ImageFilter.GaussianBlur(.72));rng=np.random.default_rng(20261229);a=np.array(low,dtype=float);a=np.rint(a/3)*3+rng.normal(0,3,size=(*a.shape[:2],1));low=Image.fromarray(np.uint8(np.clip(a,0,255)))
def encode(src,dest):
 subprocess.run(['ffmpeg','-loglevel','error','-loop','1','-i',str(src),'-t','2','-r','6','-an','-threads','1','-c:v','libvpx-vp9','-pix_fmt','yuv420p','-b:v','0','-lossless','1',str(dest)],check=True)
def rmse(a,b):return float(np.sqrt(np.mean((a.astype(float)-b.astype(float))**2)))
def edge_width(arr):
 row=arr[498:526,82:141,:].mean(axis=(0,2));lo=row[:6].mean();hi=row[-6:].mean();q=np.maximum.accumulate((row-lo)/(hi-lo));return float(np.interp(.80,q,np.arange(len(q)))-np.interp(.20,q,np.arange(len(q))))
with tempfile.TemporaryDirectory() as td:
 t=Path(td);low.save(t/'in.png');encode(t/'in.png',t/'video.webm');low.resize((1280,720),Image.Resampling.BICUBIC).save(t/'in720.png');encode(t/'in720.png',t/'video720.webm');movie=(t/'video.webm').read_bytes();movie720=(t/'video720.webm').read_bytes()
 with sync_playwright() as pw:
  b=pw.chromium.launch(executable_path=os.getenv('CHROMIUM_BIN') or shutil.which('chromium'),args=['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--autoplay-policy=no-user-gesture-required']);ctx=b.new_context(viewport={'width':1024,'height':768},device_scale_factor=1);p=ctx.new_page()
  def route(rt):
   u=urlparse(rt.request.url)
   if u.hostname=='site.test':
    fp=WEB/(u.path.lstrip('/') or 'index.html');return rt.fulfill(path=fp) if fp.is_file() and fp.is_relative_to(WEB) else rt.abort()
   if u.hostname!='test.local':return rt.abort()
   if u.path=='/':return rt.fulfill(body=html,content_type='text/html; charset=utf-8')
   if u.path in ('/video.webm','/video720.webm'):return rt.fulfill(body=movie720 if '720' in u.path else movie,content_type='video/webm')
   if u.path in ('/upscale.js','/styles/upscale.css'):return rt.fulfill(path=A/u.path.lstrip('/'))
   return rt.abort()
  ctx.route('**/*',route);p.goto('http://test.local/');p.wait_for_function("document.querySelector('video').readyState>=2");ui=p.locator('.ts-upscale-option select');ui.select_option('anime');p.wait_for_selector('canvas.ts-upscale-layer:not([hidden])');p.locator('.ts-upscale-compare').click();slider=p.locator('.ts-upscale-split')
  def grab(n):
   slider.evaluate('(e,n)=>{e.value=n;e.dispatchEvent(new Event("input"));}',str(n));p.wait_for_function("document.querySelector('.ts-upscale-divider').style.getPropertyValue('--split')==='"+str(n)+"%'");return Image.open(io.BytesIO(p.locator('#s').screenshot())).convert('RGB')
  orig,clean=grab(100),grab(0);o=np.array(orig);c=np.array(clean);truth=np.array(ref);flat=np.s_[9:65,13:210,:];roi=np.s_[110:430,200:505,:];rd=rmse(o[roi],truth[roi]);ra=rmse(c[roi],truth[roi]);n0=o[flat].mean(axis=2).std();n1=c[flat].mean(axis=2).std();e0,e1=edge_width(o),edge_width(c);guard=c[497:527,83:140,:].mean(axis=2);assert n1<n0*.9,(n0,n1);assert e1<e0*.97,(e0,e1);assert guard.min()>35 and guard.max()<222,(guard.min(),guard.max());assert ra<rd,(rd,ra);print(f'3x: reference RMSE on tower crop {rd:.2f} -> {ra:.2f}; flat noise std {n0:.2f} -> {n1:.2f}; 20-80% edge width {e0:.2f} -> {e1:.2f}px; edge limits {guard.min():.1f}..{guard.max():.1f} (nominal 46..211).')
  # Correct output geometry and functional split when 720p is shown inline at
  # much less than 97.5% of its decoded size (the reported regression).
  p.evaluate("let s=document.querySelector('#s');s.style.width='360px';s.style.height='202.5px';document.querySelector('video').src='/video720.webm'");p.wait_for_function("document.querySelector('.ts-upscale-option small').textContent.includes('без увеличения · 1280×720')");assert p.locator('.ts-upscale-compare').is_enabled();print('PASS: selected Anime Boost, 1280×720 inside a 360×203 preview at DPR 1, same-frame A/B enabled, no spurious upscale claim.')
  if os.getenv('PICTURE_PREVIEW'):
   # Equal pixel crops, no rescaling/sharpening of either screenshot in presentation.
   box=(193,144,554,436);size=(box[2]-box[0],box[3]-box[1]);out=Image.new('RGB',(size[0]*2+42,size[1]+118),'#171521');f=ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',16);fb=ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',19);d=ImageDraw.Draw(out);d.text((14,12),'Tsuzuki · сравнение одного кадра',fill='#f4ecff',font=fb);d.text((14,51),'Оригинал',fill='#c5bdd0',font=f);d.text((28+size[0],51),'Anime Boost',fill='#d4b8ff',font=f);out.paste(orig.crop(box),(14,76));out.paste(clean.crop(box),(28+size[0],76));d.text((14,size[1]+87),'Синтетическое видео 320×180 → 960×540 · фрагменты 1:1',font=f,fill='#c5bdd0');out.save(os.environ['PICTURE_PREVIEW'])
  p.goto('https://site.test/#player');p.locator('#tab-file').click();p.locator('#local').set_input_files(str(t/'video.webm'));v=p.locator('#video video');p.wait_for_function("document.querySelector('#video video')?.readyState>=2");p.locator('.site-picture-tools select').select_option('anime');p.wait_for_selector('#video .ts-upscale-layer:not([hidden])');assert p.locator('.site-picture-tools .ts-upscale-compare').is_enabled();p.locator('#tab-kodik').click();assert not p.locator('.site-picture-tools,.ts-upscale-layer').count();print('PASS: actual web PWA/Artplayer local upload branch and cleanup when switching to an external provider.');b.close()
