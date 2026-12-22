"""Packaged Android entry point on a fresh profile: all Shikimori API calls hang."""
import importlib.machinery
import json,mimetypes,os
from pathlib import Path
from urllib.parse import urlparse,unquote
from playwright.sync_api import sync_playwright
here=Path(__file__).parent
base=importlib.machinery.SourceFileLoader('kodik',str(here/'kodik-recovery.py')).load_module()
script=base.bridge.replace('MODE',json.dumps('original')).replace("request:(id,method,url)=>{","request:(id,method,url)=>{ if(url.startsWith('https://shikimori.io'))return;").replace("manual:true","manual:false")
with sync_playwright() as pw:
 browser=pw.chromium.launch(executable_path=os.environ['CHROMIUM_BIN'],args=['--no-sandbox'])
 def serve(route):
  u=urlparse(route.request.url)
  p=(base.WWW/unquote(u.path).lstrip('/')).resolve()
  if u.hostname=='appassets.androidplatform.net' and p.is_relative_to(base.WWW) and p.is_file():
   return route.fulfill(path=p,content_type=mimetypes.guess_type(str(p))[0] or 'application/octet-stream')
  return route.abort()
 for first in ('catalog','calendar','anime/20','watch/20//1/2','home'):
  ctx=browser.new_context(viewport={'width':390,'height':844},has_touch=True,is_mobile=True,reduced_motion='reduce')
  ctx.route('**/*',serve);ctx.add_init_script(script)
  page=ctx.new_page()
  page.clock.set_fixed_time(__import__('datetime').datetime.fromisoformat('2026-12-22T01:16:00+00:00'))
  page.goto('https://appassets.androidplatform.net/index.html#/'+first)
  if first=='catalog':
   page.locator('#catalog-offline').get_by_text('Локальный каталог',exact=False).wait_for(timeout=10000)
   assert page.locator('.grid [data-open]').count()>8
   page.locator('#q').fill('Наруто')
   page.locator('.grid [data-open="20"]').wait_for(timeout=4200)
   page.locator('.grid [data-open="20"]').click()
   page.get_by_text('Сохранённая карточка',exact=True).wait_for(timeout=3000)
  elif first=='calendar':
   page.locator('[data-calendar-snapshot]').get_by_text('Сохранённое расписание',exact=False).wait_for(timeout=8500)
   assert page.locator('.cal-item').count()>10
   page.locator('.cal-item').first.click()
   page.locator('.anime-title').wait_for(timeout=8500)
  elif first=='anime/20':
   page.locator('.anime-title').get_by_text('Наруто',exact=True).wait_for(timeout=10000)
  elif first.startswith('watch/'): page.locator('[data-source-notice]').wait_for(timeout=10000)
  else: page.locator('[data-ts-airing] .ts-rail a').first.wait_for(timeout=10000)
  print('PASS fresh Android packaged UI, all Shikimori calls hanging:',first)
  ctx.close()
 browser.close()
