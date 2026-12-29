"""Packaged entry points with local account/native/transport/media fixtures only.
Run: CHROMIUM_BIN=/path/to/chrome python tests/ts230-ui-room.py [screenshot-dir]
"""
import json, mimetypes, os, shutil, sys
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright
ROOT=Path(__file__).resolve().parents[1]
OUT=Path(sys.argv[1]) if len(sys.argv)>1 else None
if OUT: OUT.mkdir(parents=True,exist_ok=True)
STATE=json.dumps({'version':2,'prefs':{'telemetry':False},'library':{}})
MOCK="""const stamp=()=>new Date().toISOString();
export async function roomRpc(method,body) {
 (window.calls ||= []).push(method);
 if(method==='beta_enabled') return true;
 if(method==='lobby')return {server_at:stamp(),rooms:[{login:'Алиса',id:'demo-room'}],invites:[]};
 if(method==='snapshot')return {server_at:stamp(),room:{status:'open',expires_at:'2100-01-01',source_kind:'anilibria',source_key:'1',title_id:1,episode:1,state:'paused',version:1,position_ms:0,server_at:stamp()},members:[{login:'Алиса',status:'active',role:'host',user_id:'qa-a'},{login:'Лев',status:'active',role:'guest',user_id:'qa-b'}]};
 return {};
}
export async function roomRequest(){return [{id:'m1',author_id:'qa-b',body:'Я готов!',created_at:stamp()}];}
export async function subscribeRoom(){return ()=>{};}
export async function loadScript(){}
"""
ACCOUNT="""export async function api(route,verb,params){return route==='me'?{login:'Алиса'}:route==='friends'?{friends:[{login:'Лев'}]}:[]}
export function accountContext(){return {}}
"""
def capture(p,name):
 if OUT: p.screenshot(path=str(OUT/(name+'.png')))
with sync_playwright() as pw:
 b=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_BIN') or shutil.which('chromium'),args=['--no-sandbox','--disable-gpu'])
 for plat,width,height,legacy in [('desktop',1280,800,False),('phone',390,844,True),('phone',320,640,False),('tv',1280,720,True)]:
  src=ROOT/('tsuzuki-src/src/renderer' if plat=='desktop' else f'tsuzuki-{plat}-src/app/src/main/assets/www')
  c=b.new_context(viewport={'width':width,'height':height},has_touch=plat=='phone')
  c.route_web_socket('**/*',lambda ws:ws.close())
  c.add_init_script('''localStorage.setItem('tsuzuki.source-notice.v1.watch-party:anilibria','yes');
   const state='''+STATE+''';
   window.api = new Proxy({integratedCaption:true, setCaptionTheme:()=>{},loadData:async()=>state,
       getBlocklist:async()=>[],onUpdate:()=>{},onNavigate:()=>{},getVersion:async()=>'qa',deviceInfo:async()=>({})},
       {get:(target,k)=>k in target?target[k]:()=>Promise.resolve(null)});
   window.AndroidBridge = new Proxy({getDeviceType:()=>'''+json.dumps(plat)+''',safeTopDp:()=>24,getVersionName:()=>'qa',
       loadData:()=>JSON.stringify(state),saveData:()=>{},hideKeyboard:()=>{},request:(id)=>queueMicrotask(()=>window.__nativeResolve(id,true,{status:404,text:''}))},{get:(target,k)=>k in target?target[k]:(()=>null)});
  ''')
  if legacy: c.add_init_script("const nativeSupports=CSS.supports.bind(CSS); CSS.supports=(...args)=>args.join('').includes('base-select')?false:nativeSupports(...args);")
  def route(r):
   u=urlparse(r.request.url)
   if u.hostname!='appassets.androidplatform.net':return r.abort()
   path=(src/u.path.lstrip('/')).resolve()
   if not path.is_relative_to(src) or not path.is_file():return r.abort()
   if u.path.endswith('/watch-together/transport.js'):return r.fulfill(content_type='application/javascript',body=MOCK)
   if u.path.endswith('/watch-together/watch-party.js'):
    # Patch only service imports in this isolated test, keeping real UI code and actual event handlers.
    code=path.read_text().replace("import { api } from '../views/cloud-api.js';",ACCOUNT.replace('export ',''))
    a="import { releaseEpisodes, releaseTitle, searchReleases } from '../api/anilibria.js';"
    code=code.replace(a,"const releaseEpisodes=async()=>[{ordinal:1,hls_720:'https://fixture.invalid/test.m3u8'}],releaseTitle=s=>s.name,searchReleases=async()=>[];")
    return r.fulfill(content_type='application/javascript',body=code)
   return r.fulfill(path=path,content_type=mimetypes.guess_type(str(path))[0] or 'application/octet-stream')
  c.route('**/*',route);p=c.new_page();p.set_default_timeout(7000)
  p.goto('https://appassets.androidplatform.net/index.html#/watch-party')
  p.locator('[data-lobby]:visible').wait_for()
  assert p.get_by_role('heading',name='Смотреть вместе').is_visible()
  assert p.locator('[data-plans]').is_visible() and p.locator('[data-search]').is_visible()
  assert p.evaluate("document.documentElement.scrollWidth <= innerWidth+1")
  assert p.locator('.ts-room-ticket').evaluate('e=>e.scrollWidth<=e.clientWidth+1')
  assert p.locator('#view').evaluate("""e=>{const children=[...e.children].filter(x=>x.offsetHeight);return children.every((x,i)=>!i||x.getBoundingClientRect().top>=children[i-1].getBoundingClientRect().bottom-1);}""")
  capture(p,f'{plat}-{width}-lobby')
  p.get_by_role('button',name='Вернуться в комнату Алиса').click()
  p.get_by_role('heading',name='Участники').wait_for()
  assert p.locator('[data-participants]').inner_text()=='Алиса (ведущий) · Лев'
  assert p.locator('[data-leave]').is_visible() and p.locator('[data-chat]').is_visible()
  sel=p.locator('select[name=friend]');sel.wait_for()
  assert sel.locator('option').count()==1
  if legacy:
   sel.focus();p.keyboard.press('Enter');p.locator('.ts-choice-sheet[open]').wait_for()
   assert p.get_by_role('button',name='Лев',exact=True).is_visible()
   p.keyboard.press('Escape');p.locator('dialog.ts-choice-sheet').wait_for(state='detached')
   assert sel.evaluate('e=>e===document.activeElement')
   if plat=='phone':
    # All four route-autofocus timers must expire without overriding the
    # real keyboard-driven dialog close (previously a timing-dependent blur).
    p.wait_for_timeout(1100)
    assert sel.evaluate('e=>e===document.activeElement')
   sel.evaluate("s=>{s.add(new Option('Маша','qa-m')); window.changeCount=0; s.onchange=()=>window.changeCount++;}");sel.click()
   p.get_by_role('button',name='Маша',exact=True).click(); assert sel.input_value()=='qa-m' and p.evaluate('window.changeCount')==1
   p.locator('dialog.ts-choice-sheet').wait_for(state='detached')
   assert sel.evaluate('e=>e===document.activeElement')
  else:
   assert sel.evaluate("e=>getComputedStyle(e).appearance")=='base-select'
   sel.focus();p.keyboard.press('Space');p.keyboard.press('Escape')
  if plat in ('phone','tv'):
   chat = p.locator('[data-chat] input');chat.click();p.keyboard.type('Привет r')
   assert chat.evaluate('e=>e===document.activeElement') and chat.input_value()=='Привет r'
  capture(p,f'{plat}-{width}-room')
  p.locator('[data-leave]').click();p.locator('[data-lobby]:visible').wait_for()
  assert p.evaluate("window.calls.includes('leave')")
  # The same async confirmation used for a real long press. Explicit No stays No.
  p.evaluate("""async()=>{const {confirmDialog}=await import('./utils.js');
    window.act=confirmDialog('Отметить серии с 1 по 3 просмотренными?',{title:'Отметить серии',ok:'Отметить'});}""")
  p.locator('.modal-box').wait_for();assert p.get_by_role('button',name='Отмена',exact=True).evaluate('b=>document.activeElement===b')
  p.keyboard.press('Enter');assert p.evaluate('window.act') is False
  print(f'PASS {plat} {width}x{height}: route, lobby, room, members, controls, selection, cancel, leaving, overflow')
  c.close()
 b.close()
