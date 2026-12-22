from playwright.sync_api import sync_playwright
from pathlib import Path
import re,base64,os,shutil
web=Path(__file__).resolve().parents[1]/'tsuzuki-phone-src/app/src/main/assets/www'
csp=re.search(r'<meta http-equiv="Content-Security-Policy"[^>]+>',(web/'index.html').read_text(),re.I).group()
png=base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=')
with sync_playwright() as pw:
 b=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_BIN') or shutil.which('chromium'),args=['--no-sandbox']);p=b.new_page()
 enabled=[True]
 a='https://shikimori.io/uploads/poster/animes/20/test.png'
 html=csp+'<link rel="stylesheet" href="/covers.css"><script src="/covers.js"></script><div data-monogram="НА"><img data-cover src="https://shikimori.io/absent" data-alt-cover="'+a+'"></div>'
 def route(r):
  u=r.request.url
  if u.endswith('/covers.js') or u.endswith('/covers.css'):
   f=u.split('/')[-1];return r.fulfill(body=(web/f).read_bytes(),content_type='text/javascript' if f.endswith('js') else 'text/css')
  if u=='https://app.test/':return r.fulfill(body=html,content_type='text/html; charset=utf-8')
  if u==a and enabled[0]:return r.fulfill(body=png,headers={'Access-Control-Allow-Origin':'*','Content-Type':'image/png','Content-Length':str(len(png)),'Cache-Control':'public,max-age=600'})
  return r.abort()
 p.route('**/*',route);p.goto('https://app.test/');p.locator('img.cover-loaded').wait_for(state='attached');assert p.locator('img').evaluate('e=>e.naturalWidth')==1;p.wait_for_function("async()=>!!await (await caches.open('tsuzuki-public-covers-v2')).match('"+a+"')")
 enabled[0]=False;p.reload();p.wait_for_function("document.querySelector('img').src.startsWith('data:image') && document.querySelector('img').naturalWidth===1")
 p.evaluate("caches.delete('tsuzuki-public-covers-v2')");p.reload();p.wait_for_timeout(100);assert p.locator('img').evaluate("e=>getComputedStyle(e).opacity")== '0';assert p.locator('div').evaluate("e=>getComputedStyle(e, '::before').content")=='"НА"';enabled[0]=True;p.evaluate("dispatchEvent(new Event('online'))");p.locator('img.cover-loaded').wait_for(state='attached');assert p.locator('img').evaluate('e=>e.naturalWidth')==1;print('PASS: alternate source, persistent cache after reload, empty cache monogram, online retry under packaged CSP')
