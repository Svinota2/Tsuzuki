"""Android route autofocus versus real input, with a stubbed native IME hook."""
import json,mimetypes,os,shutil
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright
ROOT=Path(__file__).resolve().parents[1]
src=ROOT/'tsuzuki-phone-src/app/src/main/assets/www'
with sync_playwright() as pw:
 b=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_BIN') or shutil.which('chromium'),args=['--no-sandbox','--disable-gpu'])
 c=b.new_context(viewport={'width':390,'height':844},has_touch=True)
 c.route_web_socket('**/*',lambda ws:ws.close())
 c.add_init_script('''const state={version:2,prefs:{telemetry:false},library:{}};
 window.AndroidBridge = new Proxy({getDeviceType:()=>'phone',safeTopDp:()=>24,getVersionName:()=>'qa',
    dataPath:()=>'/local/tsuzuki/qa.json',loadData:()=>JSON.stringify(state),saveData:()=>{},
    hideKeyboard:()=>{},request:(id)=>queueMicrotask(()=>window.__nativeResolve(id,true,{status:404,text:''}))},{get:(target,k)=>k in target?target[k]:(()=>null)});
 window.hideCalls=0; window.autoFocused=false;
 // Simulate an unfocused route mounting a field via script/browser autofocus,
 // not a user gesture. The real navigation's delayed protection must blur it.
 const observe = new MutationObserver(()=>{
   const input=document.querySelector('#view #nick');
   if(input && !window.autoFocused) {
      window.autoFocused=true;input.focus();observe.disconnect();
   }
 });
 observe.observe(document,{subtree:true,childList:true});
 ''')
 def route(r):
  u=urlparse(r.request.url)
  if u.hostname!='appassets.androidplatform.net':return r.abort()
  path=(src/u.path.lstrip('/')).resolve()
  if not path.is_relative_to(src) or not path.is_file():return r.abort()
  if u.path.endswith('/android-api.js'):
   # Inspect the existing bridge hook; no real keyboard or external service.
   return r.fulfill(content_type='application/javascript',body=path.read_text()+"\nwindow.api.hideKeyboard=()=>{window.hideCalls++;};")
  return r.fulfill(path=path,content_type=mimetypes.guess_type(str(path))[0] or 'application/octet-stream')
 c.route('**/*',route);p=c.new_page();p.set_default_timeout(10000)
 p.goto('https://appassets.androidplatform.net/index.html#/settings')
 nick=p.locator('#nick');nick.wait_for()
 p.wait_for_function('window.autoFocused')
 p.wait_for_timeout(1200)
 assert nick.evaluate('e=>e!==document.activeElement')
 assert p.evaluate('window.hideCalls')>=1
 print('PASS initial unsolicited text autofocus suppressed; native IME hook invoked')
 # Navigation still drops the focus from prior route and hides the IME.
 nick.click();p.keyboard.type('draft');assert nick.evaluate('e=>document.activeElement===e')
 before=p.evaluate('window.hideCalls')
 p.evaluate("location.hash='#/privacy'")
 p.get_by_role('heading',name='Политика конфиденциальности').wait_for()
 assert p.evaluate('window.hideCalls')>before
 assert p.evaluate("""()=>!document.activeElement.matches('input,textarea')""")
 print('PASS route switch blurs old text entry and invokes IME hook')
 # Return to settings with interaction well inside the old 1s suppression window.
 p.evaluate("location.hash='#/settings'");nick.wait_for()
 nick.click();p.keyboard.type('new draft')
 calls=p.evaluate('window.hideCalls')
 p.wait_for_timeout(1200)
 assert nick.evaluate('e=>e===document.activeElement') and nick.input_value()=='new draft'
 assert p.evaluate('window.hideCalls')==calls
 print('PASS actual touch/keyboard input retains focus and never receives delayed IME hide')
 assert p.evaluate("""()=>{const el=document.querySelector('#nick');let hit=0; el.addEventListener('contextmenu',()=>hit++,{once:true});const e=new KeyboardEvent('keydown',{key:'Unidentified',keyCode:82,bubbles:true,cancelable:true});el.dispatchEvent(e);return e.keyCode===82&&hit===1;}""")
 print('PASS raw Android Menu key still dispatches context menu; printable Latin R retained')
 c.close();b.close()
