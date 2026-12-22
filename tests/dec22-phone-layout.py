"""Visual smoke using the packaged phone entry point; no external traffic."""
import json, mimetypes, os
from pathlib import Path
from urllib.parse import urlparse, unquote
from playwright.sync_api import sync_playwright
from importlib.machinery import SourceFileLoader
kodik=SourceFileLoader('kodik',str(Path(__file__).with_name('kodik-recovery.py'))).load_module()
script=kodik.bridge.replace('MODE',json.dumps('original')).replace("title:'QA'","title:'Наруто'").replace("episodes:2, watched:[]","episodes:22, watched:[],poster:'https://fixture.invalid/poster.svg'").replace('safeTopDp:()=>24','safeTopDp:()=>32')
svg='<svg xmlns="http://www.w3.org/2000/svg" height="200" width="120"><rect height="200" width="120" fill="#9469bb"/></svg>'
with sync_playwright() as pw:
 browser=pw.chromium.launch(executable_path=os.environ['CHROMIUM_BIN'],args=['--no-sandbox'])
 for width,height in [(320,640),(390,844),(412,915),(800,360)]:
  ctx=browser.new_context(viewport={'width':width,'height':height},has_touch=True,is_mobile=True,reduced_motion='reduce')
  ctx.add_init_script(script)
  def serve(route):
   u=urlparse(route.request.url)
   if u.hostname=='appassets.androidplatform.net':
    p=(kodik.WWW/unquote(u.path).lstrip('/')).resolve()
    if p.is_relative_to(kodik.WWW) and p.is_file(): return route.fulfill(path=p,content_type=mimetypes.guess_type(str(p))[0] or 'application/octet-stream')
   if u.hostname=='fixture.invalid': return route.fulfill(content_type='image/svg+xml',body=svg)
   return route.abort()
  ctx.route('**/*',serve)
  page=ctx.new_page()
  page.goto('https://appassets.androidplatform.net/index.html#/anime/20')
  button=page.locator('.hero [data-act=online]')
  button.wait_for(timeout=7000)
  bar=page.locator('.mobile-back-bar')
  assert abs(bar.bounding_box()['y']) < 1, bar.bounding_box()
  poster=page.locator('.hero-poster').bounding_box()
  assert poster['y'] >= bar.bounding_box()['height'], poster
  page.locator('#view').evaluate('(el)=>el.scrollTop=180')
  assert abs(bar.bounding_box()['y']) < 1, bar.bounding_box()
  button.click()
  page.locator('.watch-chooser.open .wc-sheet').wait_for()
  page.wait_for_timeout(250)
  panel=page.locator('.wc-sheet'); rect=panel.bounding_box()
  assert rect['y'] >= 0 and rect['y']+rect['height'] <= height + 1 and rect['width'] <= width + 1, rect
  assert panel.evaluate('(el)=>el.scrollWidth <= el.clientWidth + 1')
  page.locator('[data-show-external]').click()
  assert page.locator('[data-wc-source=kodik]').is_visible()
  page.locator('.wc-rights').scroll_into_view_if_needed()
  assert page.locator('.wc-rights').evaluate('(el)=>el.getBoundingClientRect().bottom<=innerHeight+1')
  print(f'PASS phone viewport {width}x{height}: top bar, scroll and source sheet')
  if width==390 and os.environ.get('SHOT'):
   page.locator('[data-show-external]').click()
   page.locator('.wc-close').scroll_into_view_if_needed()
   page.screenshot(path=os.environ['SHOT'])
  ctx.close()
 browser.close()
