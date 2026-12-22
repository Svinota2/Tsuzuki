"""Actual packaged Android view: offline then recovery on slow public REST; no real calls."""
import importlib.machinery, json, mimetypes, os
from pathlib import Path
from urllib.parse import urlparse,unquote
from playwright.sync_api import sync_playwright
here=Path(__file__).parent
base=importlib.machinery.SourceFileLoader('kodik',str(here/'kodik-recovery.py')).load_module()
with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=os.environ['CHROMIUM_BIN'],args=['--no-sandbox'])
    ctx=browser.new_context(viewport={'width':390,'height':844},has_touch=True,is_mobile=True,reduced_motion='reduce')
    def serve(route):
        u=urlparse(route.request.url);p=(base.WWW/unquote(u.path).lstrip('/')).resolve()
        if u.hostname=='appassets.androidplatform.net' and p.is_relative_to(base.WWW) and p.is_file():
            return route.fulfill(path=p,content_type=mimetypes.guess_type(str(p))[0] or 'application/octet-stream')
        return route.abort()
    ctx.route('**/*',serve)
    script=base.bridge.replace('MODE',json.dumps('original')).replace('window.calls = {search:0, resolve:[], opened:[]};','window.calls = {search:0, resolve:[], opened:[],shiki:0}; window.offline=true; Object.defineProperty(navigator,"onLine",{get:()=>!window.offline});').replace("request:(id,method,url)=>{","request:(id,method,url)=>{ if(url.startsWith('https://shikimori.io/api/animes')||url.startsWith('https://shikimori.io/api/graphql')) window.calls.shiki++;")
    ctx.add_init_script(script)
    page=ctx.new_page();page.goto('https://appassets.androidplatform.net/index.html#/catalog')
    page.locator('#catalog-offline').get_by_text('Устройство не подключено к интернету',exact=False).wait_for(timeout=2500)
    assert page.locator('.grid [data-open]').count()>8
    assert page.evaluate('calls.shiki')==0
    outcome=page.evaluate('''async()=>{const {getAnimesByIds}=await import('./api/shikimori.js');return (await getAnimesByIds([20,999999999])).map(x=>[String(x.id),x.poster.previewUrl,x.poster.mainUrl])}''')
    assert len(outcome)==1 and outcome[0][0]=='20' and outcome[0][1]=='https://shikimori.io/system/animes/preview/20.jpg?1711965679' and outcome[0][2].startswith('https://shikimori.io/uploads/poster/animes/20/') and page.evaluate('calls.shiki')==0
    page.evaluate('''()=>{window.offline=false;window.slowRest=0;window.api.graphql=async()=>{throw Error('Connection reset')};window.api.shikiGet=async path=>{if(path.startsWith('/api/animes?')){window.slowRest++;await new Promise(r=>setTimeout(r,3000));return [{id:20,name:'Naruto',russian:'Наруто',kind:'tv',status:'released',rating:'pg_13',score:8,episodes:220,episodes_aired:220,aired_on:'2002-10-03',image:{preview:'/system/animes/preview/20.jpg?1711965679',original:'/system/animes/original/20.jpg?1711965679'}}]};return []};window.dispatchEvent(new Event('online'))}''')
    page.locator('#refresh-catalog').click()
    page.locator('.grid [data-open="20"]').wait_for(timeout=10000)
    page.wait_for_function("window.slowRest === 1 && !document.querySelector('#catalog-offline').textContent.includes('Локальный каталог')",timeout=10000)
    assert page.evaluate('slowRest')==1
    assert page.locator('.grid [data-open="20"]').count()==1
    result=page.evaluate('''async()=>{const m=await import('./api/shikimori.js');window.api.graphql=async()=>{throw Error('Shikimori ответил 403')};let n=window.slowRest;try{await m.getAnime(20);return false}catch(e){return n===window.slowRest&&m.catalogConnectionText(e).includes('отклонил')}}''')
    assert result
    print('PASS: offline immediate, no catalog requests; manual/online recovery accepts 3-second REST; explicit denial never triggers REST fallback')
    browser.close()
