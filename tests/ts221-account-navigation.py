"""Packaged Android WebView frontend, mock native and remote services only."""
import os,json,mimetypes,shutil
from pathlib import Path
from urllib.parse import urlparse
from importlib.machinery import SourceFileLoader
from playwright.sync_api import sync_playwright
base=SourceFileLoader('base',str(Path(__file__).with_name('kodik-recovery.py'))).load_module()
with sync_playwright() as pw:
 b=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_BIN') or shutil.which('chromium'),args=['--no-sandbox'])
 c=b.new_context(viewport={'width':390,'height':844})
 c.add_init_script(base.bridge.replace('MODE',"'original'")+"""
 ;localStorage.setItem('tsuzuki.cloud.tatnet.session.v1',JSON.stringify({access_token:'qa',refresh_token:'qr',expires_at:Date.now()/1000+3600,login:'dima'}));
 window.TsuzukiAccount={postMessage:s=>{const p=JSON.parse(s);queueMicrotask(()=>window.TsuzukiAccount.onmessage({data:JSON.stringify({id:p.id,status:p.path==='/auth/v1/user'?400:200,text:p.path==='/auth/v1/user'?'gateway':'[]'})}))}}
 """)
 ok=[True]
 def route(r):
  u=urlparse(r.request.url)
  if u.hostname=='appassets.androidplatform.net':
   f=(base.WWW/u.path.lstrip('/')).resolve()
   if f.is_relative_to(base.WWW) and f.is_file():return r.fulfill(path=f,content_type=mimetypes.guess_type(str(f))[0] or 'application/octet-stream')
  if u.path=='/auth/v1/user':
   return r.fulfill(status=200 if ok[0] else 400,headers={'Access-Control-Allow-Origin':'*'},content_type='application/json',body='{"email":"dima@accounts.tsuzuki.invalid"}' if ok[0] else 'gateway')
  return r.abort()
 c.route('**/*',route);p=c.new_page();p.goto('https://appassets.androidplatform.net/index.html#/account')
 p.locator('.account-profile').wait_for(timeout=9000)
 p.evaluate("location.hash='#/home'");p.locator('.account-page').wait_for(state='detached')
 ok[0]=False;p.evaluate("location.hash='#/account'");retry=p.get_by_role('button',name='Повторить подключение');retry.wait_for()
 assert p.get_by_role('button',name='Войти',exact=True).count()==0
 ok[0]=True;retry.click();p.locator('.account-profile').wait_for();assert p.get_by_text('dima',exact=True).first.is_visible()
 print('PASS Chromium Android packaged account → home → account; transient 400, retained login, successful retry.')
 b.close()
