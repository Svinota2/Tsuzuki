"""Packaged desktop title view + CSS; local test host, mock metadata only."""
import os,mimetypes,re
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright
web=Path(__file__).resolve().parents[1]/'tsuzuki-src/src/renderer'
with sync_playwright() as pw:
 b=pw.chromium.launch(executable_path=os.environ['CHROMIUM_BIN'],args=['--no-sandbox']);p=b.new_page(viewport=dict(width=1024,height=768))
 def serve(r):
  u=urlparse(r.request.url)
  if u.hostname!='desktop.test':return r.abort()
  if u.path=='/':return r.fulfill(content_type='text/html',body='<link rel="stylesheet" href="/styles/app.css"><main id="view"></main><script type="module">import {render} from "/views/anime.js"; render(document.querySelector("main"),["20"]);</script>')
  f=web/u.path.lstrip('/')
  if not f.is_file() or not f.resolve().is_relative_to(web):return r.abort()
  if u.path.endswith('/api/shikimori.js'):
   s=f.read_text()
   for name,body in [('getAnime',"return Promise.resolve({id:'20',name:'QA',kind:'tv',franchise:'qa',status:'released',episodes:12});"),('getLocalFranchise','return [];'),('getFranchise',"return Promise.resolve(Array.from({length:18},(_,i)=>({id:String(20+i),kind:'tv',name:'Part '+i,franchise:'qa',airedOn:{year:2000+i}})));")]:
    s=re.sub(r'(export (?:async )?function '+name+r'\([^)]*\)\s*\{)',lambda m:m[0]+body,s,count=1)
   return r.fulfill(content_type='text/javascript',body=s)
  return r.fulfill(path=f,content_type=mimetypes.guess_type(str(f))[0] or 'application/octet-stream')
 p.route('**/*',serve);p.goto('http://desktop.test/');rail=p.locator('.seasons');rail.wait_for(timeout=7000);rail.scroll_into_view_if_needed();rail.hover();p.mouse.wheel(540,0);p.wait_for_timeout(350);assert rail.evaluate('e=>e.scrollLeft')>200
 p.locator('.season').nth(8).focus();p.keyboard.press('Tab');assert p.locator('.season').nth(9).evaluate('a=>a===document.activeElement');p.keyboard.press('Enter');assert p.url.endswith('#/anime/29')
 print('PASS desktop title view: wheel; tab to next part; Enter navigates; no arrows');assert p.locator('.season-nav').count()==0
