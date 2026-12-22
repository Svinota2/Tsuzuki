"""Phone shows bundled shelves immediately while actual provider reads are pending."""
import importlib.machinery,json,mimetypes,os
from pathlib import Path
from urllib.parse import urlparse,unquote
from playwright.sync_api import sync_playwright
base=importlib.machinery.SourceFileLoader('kodik',str(Path(__file__).parent/'kodik-recovery.py')).load_module()
script=base.bridge.replace('MODE',json.dumps('original')).replace("request:(id,method,url)=>{","request:(id,method,url)=>{ if(url.startsWith('https://shikimori.io'))return;").replace('manual:true','manual:false')
with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=os.environ['CHROMIUM_BIN'],args=['--no-sandbox'])
    def serve(route):
        u=urlparse(route.request.url);p=(base.WWW/unquote(u.path).lstrip('/')).resolve()
        if u.hostname=='appassets.androidplatform.net' and p.is_relative_to(base.WWW) and p.is_file():return route.fulfill(path=p,content_type=mimetypes.guess_type(str(p))[0] or 'application/octet-stream')
        return route.abort()
    for first in ('home','catalog'):
        ctx=browser.new_context(viewport={'width':390,'height':844},has_touch=True,is_mobile=True,reduced_motion='reduce')
        ctx.route('**/*',serve);ctx.add_init_script(script)
        page=ctx.new_page();page.goto('https://appassets.androidplatform.net/index.html#/'+first)
        if first=='home':
            page.locator('[data-ts-airing] .ts-rail a').first.wait_for(timeout=2000)
            assert 'Сохранённая подборка' in page.locator('[data-ts-airing]').inner_text()
            assert page.locator('[data-ts-airing] img[loading=lazy]').count()>0
        else:
            page.locator('#catalog-offline').get_by_text('Сохранённые карточки · обновляем каталог',exact=False).wait_for(timeout=2000)
            assert page.locator('.grid [data-open]').count()>8
            page.locator('.grid [data-open]').first.click()
            page.locator('.anime-title').wait_for(timeout=2000)
        print('PASS immediate local first paint and interaction:',first);ctx.close()
    browser.close()
