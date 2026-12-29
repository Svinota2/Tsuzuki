"""Deep UI regression tests against real packaged index.html, synthetic data only."""
import json, mimetypes, os, shutil, sys
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright
ROOT=Path(__file__).resolve().parents[1]
OUT=Path(sys.argv[1]) if len(sys.argv)>1 else None
if OUT: OUT.mkdir(parents=True,exist_ok=True)
STATE=json.dumps({'version':2,'prefs':{'telemetry':False},'library':{}})
with sync_playwright() as pw:
 b=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_BIN') or shutil.which('chromium'),args=['--no-sandbox','--disable-gpu'])
 for plat,width,height,legacy in [('desktop',1280,800,False),('desktop',940,620,False),('phone',320,640,False),('phone',390,844,True),('phone',844,390,True),('tv',1280,720,False)]:
  src=ROOT/('tsuzuki-src/src/renderer' if plat=='desktop' else f'tsuzuki-{plat}-src/app/src/main/assets/www')
  c=b.new_context(viewport={'width':width,'height':height},has_touch=plat=='phone')
  c.route_web_socket('**/*',lambda ws:ws.close())
  c.add_init_script('''const state='''+STATE+''';
   window.api = new Proxy({integratedCaption:true, setCaptionTheme:()=>{},loadData:async()=>state,
       manualInstall:false,isTV:false,dataPath:async()=>'/local/tsuzuki/profile.json',
       getBlocklist:async()=>[],onUpdate:()=>{},onNavigate:()=>{},getVersion:async()=>'qa',deviceInfo:async()=>({version:'qa'}),
       adblockStats:async()=>({blocked:0,domains:0}),shikiAuthUrl:async()=>'',shikiAuthStatus:async()=>({loggedIn:false})},
       {get:(target,k)=>k in target?target[k]:()=>Promise.resolve(null)});
   window.AndroidBridge = new Proxy({getDeviceType:()=>'''+json.dumps(plat)+''',safeTopDp:()=>24,getVersionName:()=>'qa',
       dataPath:()=>'/local/tsuzuki/profile.json',loadData:()=>JSON.stringify(state),saveData:()=>{},hideKeyboard:()=>{},
       request:(id)=>queueMicrotask(()=>window.__nativeResolve(id,true,{status:404,text:''}))},{get:(target,k)=>k in target?target[k]:(()=>null)});
  ''')
  if legacy: c.add_init_script("const nativeSupports=CSS.supports.bind(CSS); CSS.supports=(...args)=>args.join('').includes('base-select')?false:nativeSupports(...args);")
  def route(r):
   u=urlparse(r.request.url)
   if u.hostname!='appassets.androidplatform.net':return r.abort()
   path=(src/u.path.lstrip('/')).resolve()
   if not path.is_relative_to(src) or not path.is_file():return r.abort()
   return r.fulfill(path=path,content_type=mimetypes.guess_type(str(path))[0] or 'application/octet-stream')
  c.route('**/*',route);p=c.new_page();p.set_default_timeout(9000)
  p.on('pageerror', lambda e: print('PAGE ERROR:',e));p.on('console',lambda msg: print('CONSOLE:',msg.text) if msg.type=='error' else None)
  p.goto('https://appassets.androidplatform.net/index.html#/settings')
  p.wait_for_timeout(1200);print(plat,width,p.locator("#view").inner_text()[:250])
  p.get_by_role('heading',name='Настройки',exact=True).wait_for()
  assert p.evaluate("document.documentElement.scrollWidth <= innerWidth+1")
  assert p.get_by_role('heading',name='Перенос из Anixart').is_visible()
  assert p.get_by_role('heading',name='Импорт из других программ').is_visible()
  assert p.get_by_role('heading',name='Импорт списка с Shikimori').is_visible()
  assert p.get_by_role('heading',name='Папка с аниме').is_visible()==(plat=='desktop')
  assert p.locator('#shiki-code').is_visible()==(plat!='desktop')
  assert p.locator('.settings .box').evaluate_all("els=>els.filter(e=>!!e.offsetHeight).every(e=>e.scrollWidth<=e.clientWidth+2)")
  # Accents were click-only DIVs and redraw dropped keyboard focus/drafts.
  nick=p.locator('#nick');nick.fill('typed draft')
  ac=p.get_by_role('button',name='Сирень',exact=True);ac.scroll_into_view_if_needed();ac.focus();p.keyboard.press('Enter')
  assert ac.get_attribute('aria-pressed')=='true' and ac.evaluate('e=>e===document.activeElement')
  assert nick.input_value()=='typed draft'
  if OUT:p.screenshot(path=str(OUT/f'{plat}-{width}-settings.png'))
  # Studio save synchronously redraws settings; ensure focus lands at replacement opener.
  opener=p.locator('#view [data-studio]');opener.click();p.locator('#studio[open]').wait_for()
  p.locator('#studio [data-key=theme][data-index="3"]').click()
  p.locator('#studio [data-save]').click()
  p.locator('#studio[open]').wait_for(state='detached')
  assert opener.evaluate('e=>document.activeElement===e')
  assert p.locator('html').get_attribute('data-theme')=='light'
  if plat=='tv' or legacy:
   sel=p.get_by_label('Тема',exact=True);sel.focus();p.keyboard.press('Enter')
   p.locator('.ts-choice-sheet[open]').wait_for()
   p.keyboard.press('Home');p.keyboard.press('ArrowDown');p.keyboard.press('Enter')
   p.locator('.ts-choice-sheet').wait_for(state='detached')
   assert sel.input_value()!='light'
  # Confirmation cannot accidentally activate a destructive action via an outside focus.
  opener.focus()
  p.evaluate("""async()=>{const {confirmDialog}=await import('./utils.js');window.result=confirmDialog('Удалить записи?',{title:'Проверка',ok:'Удалить',danger:true});}""")
  p.locator('.modal-box').wait_for()
  p.evaluate("document.querySelector('.nav a').focus()")
  assert p.get_by_role('button',name='Отмена',exact=True).evaluate('b=>document.activeElement===b')
  p.keyboard.press('Enter');assert p.evaluate('window.result') is False
  assert opener.evaluate('e=>document.activeElement===e')
  # Card context menu, keyboard and Android Back use real installed component.
  p.evaluate("""()=>{const c=document.createElement('button'); c.className='card';c.dataset.open='1234';c.textContent='Synthetic test card';document.querySelector('#view').prepend(c);c.focus();c.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}));}""")
  d=p.locator('.card-menu[open]');d.wait_for()
  assert d.get_by_role('button',name='Отмена').evaluate('e=>document.activeElement===e')
  if plat=='tv':
   p.keyboard.press('ArrowUp')
   assert d.evaluate('e=>e.contains(document.activeElement)')
  assert p.evaluate('window.closeTsStudio()') is True
  d.wait_for(state='detached')
  assert p.get_by_text('Synthetic test card').evaluate('e=>document.activeElement===e')
  print(f'PASS {plat} {width}x{height}: imports, geometry, accent keyboard + drafts, studio restore, confirmation, context menu')
  c.close()
 b.close()
