"""Room lifecycle and explicit retry through packaged UI (no provider or media traffic)."""
from pathlib import Path
import mimetypes,os,shutil
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright
ROOT=Path(__file__).resolve().parents[1]
MOCK="""const stamp=()=>new Date().toISOString();
export async function roomRpc(method,body) {
 (window.calls ||= []).push(method);
 if(method==='beta_enabled') return true;
 if(method==='lobby')return {server_at:stamp(),rooms:[{login:'Алиса',id:'room-1'},{login:'Лев',id:'room-2'}],invites:[]};
 if(method==='snapshot'){
  if (window.delayRoom === body.p_room) {
   window.delayRoom=null;
   await new Promise(resolve => window.finishOld=resolve);
  }
  return {server_at:stamp(),room:{id:body.p_room,status:'open',expires_at:'2100-01-01',source_kind:'anilibria',source_key:body.p_room==='room-1'?'1':'2',title_id:body.p_room==='room-1'?1:2,episode:1,state:'paused',version:body.p_room==='room-1'?1:2,position_ms:0,server_at:stamp()},members:[{login:'Алиса',status:'active',role:'host',user_id:'qa-a'}]};
 }
 return {};
}
export async function roomRequest(){return [{id:'m1',author_id:'qa-a',body:'Я готов!',created_at:stamp()}];}
export async function subscribeRoom(id, onChange, onStatus){window.triggerRefresh=onChange;return ()=>{};}
export async function loadScript(){}
"""
ACCOUNT="""async function api(route,verb,params){
 if(route==='friends' && params?.p_action==='list'){window.friendCount=(window.friendCount||0)+1;return {friends:[{login:'Друг '+window.friendCount}]};}
 return route==='me'?{login:'Алиса'}:{};
}"""
EPISODE="""const releaseEpisodes=async(id)=>{
 window.sourceCount=(window.sourceCount||0)+1;
 if(window.failOnce){window.failOnce=false;throw new Error('Временная ошибка источника');}
 return [{ordinal:1,hls_720:'https://fixture.invalid/test.m3u8'}];
}; const releaseTitle=s=>s.name,searchReleases=async()=>[];"""
with sync_playwright() as pw:
 b=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_BIN') or shutil.which('chromium'),args=['--no-sandbox','--disable-gpu'])
 for plat,width,height in [('desktop',1280,800),('phone',390,844),('tv',1280,720)]:
  src=ROOT/('tsuzuki-src/src/renderer' if plat=='desktop' else f'tsuzuki-{plat}-src/app/src/main/assets/www')
  c=b.new_context(viewport={'width':width,'height':height})
  c.route_web_socket('**/*',lambda ws:ws.close())
  c.add_init_script('''localStorage.setItem('tsuzuki.source-notice.v1.watch-party:anilibria','yes');
   const state={version:2,prefs:{telemetry:false},library:{}};
   window.api = new Proxy({integratedCaption:true, setCaptionTheme:()=>{},loadData:async()=>state,
       getBlocklist:async()=>[],onUpdate:()=>{},onNavigate:()=>{},getVersion:async()=>'qa',deviceInfo:async()=>({})},
       {get:(target,k)=>k in target?target[k]:()=>Promise.resolve(null)});
   window.AndroidBridge = new Proxy({getDeviceType:()=>'''+repr(plat)+''',safeTopDp:()=>24,getVersionName:()=>'qa',
       loadData:()=>JSON.stringify(state),saveData:()=>{},hideKeyboard:()=>{},request:(id)=>queueMicrotask(()=>window.__nativeResolve(id,true,{status:404,text:''}))},{get:(target,k)=>k in target?target[k]:(()=>null)});
   // Never attach actual HLS media. Only record local lifecycle events.
   window.Hls=class {
     static isSupported(){return true}
     static Events={ERROR:'error'}
     constructor(){(window.handles ||= []).push(this)}
     on(event,fn){this.callback=fn}
     loadSource(src){this.src=src}
     attachMedia(){}
     destroy(){this.destroyed=true}
   };
   window.failOnce=true;
  ''')
  def route(r):
   u=urlparse(r.request.url)
   if u.hostname!='appassets.androidplatform.net':return r.abort()
   path=(src/u.path.lstrip('/')).resolve()
   if not path.is_relative_to(src) or not path.is_file():return r.abort()
   if u.path.endswith('/watch-together/transport.js'):return r.fulfill(content_type='application/javascript',body=MOCK)
   if u.path.endswith('/watch-together/watch-party.js'):
    code=path.read_text().replace("import { api } from '../views/cloud-api.js';",ACCOUNT)
    code=code.replace("import { releaseEpisodes, releaseTitle, searchReleases } from '../api/anilibria.js';",EPISODE)
    return r.fulfill(content_type='application/javascript',body=code)
   return r.fulfill(path=path,content_type=mimetypes.guess_type(str(path))[0] or 'application/octet-stream')
  c.route('**/*',route);p=c.new_page();p.set_default_timeout(8000)
  p.goto('https://appassets.androidplatform.net/index.html#/watch-party')
  p.locator('[data-lobby]:visible').wait_for()
  room=p.get_by_role('button',name='Вернуться в комнату Алиса')
  room.click()
  p.get_by_role('button',name='Повторить загрузку видео').wait_for()
  p.wait_for_function('window.friendCount===1')
  # Three room refreshes and a poll should not repeat a failed source call.
  for i in range(3): p.evaluate('window.triggerRefresh()');p.wait_for_timeout(250)
  p.wait_for_timeout(3700);assert p.evaluate('window.sourceCount')==1
  p.get_by_role('button',name='Повторить загрузку видео').click()
  p.wait_for_function('window.sourceCount===2 && window.handles?.length===1')
  p.get_by_role('button',name='Готов / догнать комнату').wait_for()
  # A fatal error from the mounted HLS adapter gives an explicit retry.
  p.evaluate("window.handles[0].callback('error',{fatal:true})")
  p.get_by_role('button',name='Повторить загрузку видео').wait_for()
  p.locator('[data-leave]').click();room.wait_for()
  # Enter again: same room ID, new epoch and a fresh list of friends.
  room.click();p.wait_for_function("window.friendCount===2 && window.sourceCount===3 && window.handles.length===2")
  assert p.locator('select[name=friend] option').inner_text()=='Друг 2'
  # Delay a refresh of room 1, leave, and enter room 2. A late old response
  # must not overwrite the currently displayed invite list/video.
  p.evaluate("window.delayRoom='room-1';window.triggerRefresh()")
  p.wait_for_function('!!window.finishOld')
  p.locator('[data-leave]').click()
  p.get_by_role('button',name='Вернуться в комнату Лев').click()
  p.wait_for_function("window.friendCount===3 && window.sourceCount===4 && window.handles.length===3")
  p.evaluate('window.finishOld()')
  p.wait_for_timeout(300)
  assert p.locator('select[name=friend] option').inner_text()=='Друг 3'
  assert p.evaluate('window.sourceCount')==4
  p.evaluate("window.handles[0].callback('error',{fatal:true})")
  assert p.get_by_role('button',name='Готов / догнать комнату').is_visible()
  print(f'PASS {plat}: explicit failure recovery, no poll retry, fresh friends on re-entry, stale same/different room responses ignored')
  c.close()
 b.close()
