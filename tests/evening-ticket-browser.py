"""Packaged renderer checks using local fixtures, never connecting to live services."""
from pathlib import Path
import json,mimetypes,os,shutil,sys
from urllib.parse import urlparse,unquote
from playwright.sync_api import sync_playwright,expect
ROOT=Path(__file__).resolve().parents[1]
OUT=Path(sys.argv[1]) if len(sys.argv)>1 else None
if OUT:OUT.mkdir(parents=True,exist_ok=True)
mocks={'version':2,'prefs':{'telemetry':False},'library':{'123':{'id':123,'title':'За последним поездом','kind':'tv','manual':True,'status':'planned','animeStatus':'released','episodes':12,'duration':23,'watched':[]},'124':{'id':124,'title':'Короткое лето','kind':'tv','manual':True,'status':'planned','animeStatus':'released','episodes':4,'duration':22,'watched':[1]}}}
with sync_playwright() as pw:
 b=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_BIN') or shutil.which('chromium'),args=['--no-sandbox'])
 for device,w,h in [('phone',320,740),('phone',390,844),('desktop',1280,800),('tv',1280,720)]:
  web=ROOT/('tsuzuki-src/src/renderer' if device=='desktop' else f'tsuzuki-{device}-src/app/src/main/assets/www')
  ctx=b.new_context(viewport={'width':w,'height':h},has_touch=device=='phone',is_mobile=device=='phone',reduced_motion='reduce')
  def serve(r):
   u=urlparse(r.request.url)
   p=(web/unquote(u.path).lstrip('/')).resolve()
   return r.fulfill(path=p,content_type=mimetypes.guess_type(str(p))[0] or 'application/octet-stream') if u.hostname=='appassets.androidplatform.net' and p.is_relative_to(web) and p.is_file() else r.abort()
  ctx.route('**/*',serve)
  ctx.add_init_script('''(() => {const initial=STATE;window.__deviceType=DEVICE;Object.defineProperty(navigator,'onLine',{get:()=>false});
    const answer=(i,v)=>queueMicrotask(()=>window.__nativeResolve(i,true,v));
    window.AndroidBridge=new Proxy({getDeviceType:()=>DEVICE,safeTopDp:()=>0,getVersionName:()=>'qa',loadData:()=>JSON.stringify(initial),saveData:()=>{},request:(i)=>answer(i,{status:503,text:''})},{get:(target,k)=>k in target?target[k]:(()=>null)});
    if(DEVICE==='desktop')window.api=new Proxy({loadData:async()=>initial,saveData:async()=>{},getBlocklist:async()=>({animeIds:[]}),graphql:async()=>{throw Error('offline')}},{get:(target,k)=>k in target?target[k]:(async()=>null)});
  })()'''.replace('STATE',json.dumps(mocks,ensure_ascii=False)).replace('DEVICE',json.dumps(device)))
  p=ctx.new_page(); p.set_default_timeout(7000)
  p.goto('https://appassets.androidplatform.net/index.html#/home',wait_until='domcontentloaded')
  v=p.locator('.evening-ticket'); v.wait_for(); assert v.locator('h3').inner_text()=='За последним поездом'
  assert 'Серии 1–2' in v.locator('.et-facts').inner_text()
  assert '46 мин' in v.locator('.et-facts').inner_text()
  assert v.locator('.et-body').evaluate('e=>e.scrollWidth<=e.clientWidth+1')
  v.get_by_role('button',name='25 мин').click();expect(v.locator('.et-facts')).to_contain_text('Серия 1',timeout=2000)
  v.get_by_role('button',name='90 мин').click();expect(v.locator('.et-facts')).to_contain_text('Серии 1–3',timeout=2000)
  v.get_by_role('button',name='50 мин').click()
  if OUT: v.screenshot(path=OUT/f'ticket-{device}-{w}.png')
  v.get_by_role('button',name='Другой билет').focus();p.keyboard.press('Enter')
  assert v.locator('h3').inner_text()=='Короткое лето';assert v.locator('[data-ticket-action=next]').evaluate('b=>document.activeElement===b')
  v.get_by_role('link',name='К тайтлу').click();p.wait_for_function("location.hash === '#/anime/124'")
  p.locator('.anime-title').wait_for()
  p.go_back();v.wait_for();assert v.get_by_role('button',name='50 мин').get_attribute('aria-pressed')=='true'
  if device=='desktop':
   p.evaluate('''async()=>{window.api.getBlocklist=async()=>({animeIds:[123,124]});await (await import('./api/blocklist.js')).refreshBlocklist()}''')
   assert 'Из каталога'==v.locator('.et-source').inner_text()
  print('PASS packaged route, budget selector, ticket, keyboard next, title navigation, back:',device,w)
  ctx.close()
 b.close()
