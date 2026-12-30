"""Packaged Android phone route with synthetic account, bridge and network; never accesses real accounts."""
import os,shutil,json,mimetypes,sys
from pathlib import Path
from urllib.parse import urlparse
from importlib.machinery import SourceFileLoader
from playwright.sync_api import sync_playwright, expect
base=SourceFileLoader('phoneqa',str(Path(__file__).with_name('kodik-recovery.py'))).load_module()
fixture=base.bridge.replace("MODE","'original'").replace("loadData:()=>JSON.stringify(state)","loadData:()=>JSON.stringify({...state,library:{}})")
fixture+="""
localStorage.setItem('tsuzuki.cloud.tatnet.session.v1',JSON.stringify({access_token:'fixture',refresh_token:'fixture',expires_at:Date.now()/1000+3600,login:'yuki'}));
window.__profileCalls=[];
window.TsuzukiAccount={postMessage:s=>{
  const p=JSON.parse(s);window.__profileCalls.push({path:p.path,body:p.body,method:p.method});
  let response=[];
  if(p.path==='/auth/v1/user')response={email:'yuki@accounts.tsuzuki.invalid'};
  else if(p.path.startsWith('/rest/v1/tsuzuki_library?'))response=[
    {id:1,title:'Путешествие на север',poster:'',status:'watching',watched:3},
    {id:2,title:'Летняя станция',poster:'',status:'completed',watched:12},
    {id:3,title:'Ночной экспресс',poster:'',status:'planned',watched:0}];
  else if(p.path.endsWith('/tsuzuki_friends'))response=p.body?.p_action==='list'?{ok:true,me:{},friends:[],incoming:[],outgoing:[]}:{ok:true,found:false};
  else if(p.path.endsWith('/tsuzuki_public_profile'))response={ok:true,found:true,login:'yuki',library_visibility:'nobody'};
  else if(p.path.endsWith('/tsuzuki_profile_settings'))response={ok:true};
  queueMicrotask(()=>window.TsuzukiAccount.onmessage({data:JSON.stringify({id:p.id,status:200,text:JSON.stringify(response)})}));
}}
"""
with sync_playwright() as pw:
 b=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_BIN') or shutil.which('chromium'),args=['--no-sandbox'])
 for width in [320,390]:
  c=b.new_context(viewport={'width':width,'height':844},has_touch=True,is_mobile=True,device_scale_factor=1,locale='ru-RU')
  calls=[]
  def route(r):
   u=urlparse(r.request.url)
   if u.hostname=='appassets.androidplatform.net':
    f=(base.WWW/u.path.lstrip('/')).resolve()
    if f.is_relative_to(base.WWW) and f.is_file():return r.fulfill(path=f,content_type=mimetypes.guess_type(str(f))[0] or 'application/octet-stream')
   if u.hostname=='a1d419e3378260b83edd455d10ceee2d.supa.tatnet.cloud':
    body=r.request.post_data_json if r.request.method=='POST' and r.request.post_data else {}
    calls.append((u.path,body))
    data={}
    if u.path.endswith('/tsuzuki_friends'):
     data={'ok':True,'me':{},'friends':[],'incoming':[],'outgoing':[]} if body.get('p_action')=='list' else {'ok':True,'found':False}
    elif u.path.endswith('/tsuzuki_public_profile'):data={'ok':True,'found':True,'login':'yuki','library_visibility':'nobody'}
    elif u.path.endswith('/tsuzuki_profile_settings'):data={'ok':True}
    return r.fulfill(status=200,headers={'Access-Control-Allow-Origin':'*'},content_type='application/json',body=json.dumps(data))
   return r.abort()
  c.route('**/*',route);c.add_init_script(fixture)
  p=c.new_page();p.set_default_timeout(5000);p.goto('https://appassets.androidplatform.net/index.html#/account')
  profile=p.locator('.account-profile');profile.wait_for()
  assert p.locator('.account-cloud-card').count()==3
  expect(p.locator('.profile-friends-count')).to_have_text('0')
  toggle=p.get_by_role('button',name='Действия аккаунта');bar=p.locator('#profile-action-panel')
  assert toggle.get_attribute('aria-expanded')=='false' and not bar.is_visible()
  assert p.locator('.friend-search').is_hidden() and not p.get_by_role('button',name='Выйти',exact=True).is_visible()
  def check():
   assert p.evaluate("Math.max(document.documentElement.scrollWidth,document.body.scrollWidth) <= innerWidth")
   for e in p.locator('.account-profile button:visible,#profile-action-panel button:visible,.account-friends summary,.account-friends input:visible,.account-friends button:visible,.account-friends select:visible').all():
    rect=e.bounding_box();assert rect and rect['height']>=44 and rect['width']>=44,(e.text_content(),rect)
  check()
  y=p.locator('.account-cloud-list').bounding_box()['y']
  print(f'width={width}: library begins at y={y:.0f}px')
  if dest:=os.environ.get('TSUZUKI_PREVIEW_DIR'):
   Path(dest).mkdir(parents=True,exist_ok=True)
   p.screenshot(path=str(Path(dest)/f'profile-{width}.png'))
  toggle.click();assert bar.is_visible() and toggle.get_attribute('aria-expanded')=='true';check()
  assert p.get_by_role('button',name='Сбросить фото').is_visible()
  assert p.get_by_role('button',name='Недостающие на устройство').is_visible()
  assert p.get_by_role('button',name='Мои тайтлы в аккаунт').is_visible()
  p.get_by_role('button',name='Сбросить фото').click();expect(p.get_by_role('button',name='Сбросить фото')).to_be_enabled();assert any(v.get('p_action')=='avatar' and v.get('p_avatar')=='' for _,v in calls)
  p.get_by_role('button',name='Сбросить фото').press('Escape');assert not bar.is_visible() and toggle.evaluate('e=>e===document.activeElement')
  p.locator('summary.profile-friends-toggle').click();check()
  vis=p.locator('.friend-visibility');assert vis.input_value()=='nobody'
  assert not any(k.endswith('/tsuzuki_profile_settings') for k,v in calls)
  vis.select_option('friends');expect(p.locator('.friend-search-result')).to_have_text('Настройки библиотеки сохранены')
  p.get_by_role('textbox',name='Логин друга').fill('qa-friend')
  p.get_by_role('button',name='Найти',exact=True).click();p.get_by_text('Пользователь с таким логином не найден',exact=True).wait_for()
  p.get_by_role('button',name='Обновить библиотеку').click();expect(p.locator('.profile-refresh')).to_be_focused()
  assert p.locator('.friend-search').is_visible()
  p.evaluate("window.dispatchEvent(new CustomEvent('tsuzuki:cloud-sync',{detail:{status:'owner-blocked'}}))");assert p.locator('.account-sync-badge').get_attribute('data-sync-state')=='warn'
  p.evaluate("window.dispatchEvent(new CustomEvent('tsuzuki:cloud-sync',{detail:{status:'synced'}}))");assert p.locator('.account-sync-badge').inner_text()=='Синхронизировано'
  toggle.click();p.get_by_role('button',name='Выйти',exact=True).click();p.locator('.account-auth-host').wait_for()
  assert not p.evaluate("localStorage.getItem('tsuzuki.cloud.tatnet.session.v1')");print(f'PASS {width}: actions, focus, privacy/search, refresh, sync and sign-out')
  c.close()
 b.close()
