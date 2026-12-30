"""Packaged Android phone /account: synthetic services only; no real user/network.
Run: python tests/compact-cloud-rows.py [--screenshots OUTPUT_DIR]
"""
import argparse,json,mimetypes,os,shutil
from pathlib import Path
from urllib.parse import urlparse,unquote
from importlib.machinery import SourceFileLoader
from playwright.sync_api import sync_playwright,expect
base=SourceFileLoader('fixtures',str(Path(__file__).with_name('kodik-recovery.py'))).load_module()
args=argparse.ArgumentParser()
args.add_argument('--screenshots',type=Path)
output=args.parse_args().screenshots
if output: output.mkdir(exist_ok=True,parents=True)
titles=['Письма из лунной обсерватории','За облаками','Созвездие огней','Остров забытых историй','Двенадцатый рейс','Эхо зимы','Ветер с далёких планет','Среди звёзд','Прогулка по крышам','Завтра будет весна','Легенды северного ветра','Маяк на краю света','Оченьдлинноетестовоеназваниебезпробелов'*3]
status=['watching','planned','completed','on_hold','dropped']
colors=[('#382858','#b58bd9'),('#234453','#9bcbc1'),('#653548','#ffb18b'),('#384370','#a5b5e3'),('#5c473b','#e2c29a')]
def cover(i):
    a,b=colors[i%5]
    return f'<svg xmlns="http://www.w3.org/2000/svg" width="72" height="100" viewBox="0 0 72 100"><defs><linearGradient id="a" x2="1" y2="1"><stop stop-color="{a}"/><stop offset="1" stop-color="{b}"/></linearGradient></defs><rect width="72" height="100" fill="url(#a)"/><circle cx="{18+i%4*10}" cy="{23+i%3*7}" r="11" fill="{b}"/><path d="M0 81 L26 51 L43 69 L59 53 L80 77 V102 H0Z" fill="{a}"/><path d="M0 102 L49 69 L80 89 V103Z" fill="{b}" opacity=".6"/></svg>'
with sync_playwright() as pw:
 browser=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_BIN') or shutil.which('chromium'),args=['--no-sandbox'])
 for width in (320,390):
  ctx=browser.new_context(viewport={'width':width,'height':844},has_touch=True,is_mobile=True,reduced_motion='reduce')
  ctx.add_init_script(base.bridge.replace('MODE',"'original'").replace('prefs:{telemetry:false',"prefs:{custom:{theme:'oled'},accent:'#c6abff',telemetry:false")+"""
  ;localStorage.setItem('tsuzuki.cloud.tatnet.session.v1',JSON.stringify({access_token:'qa',refresh_token:'qr',expires_at:Date.now()/1000+3600,login:'demo'}));
  """)
  rows=[dict(id=i+1,title=t,status=status[i%5],watched=[7,0,13,4,2][i%5],poster='https://posters.invalid/'+str(i)+'.svg') for i,t in enumerate(titles)]
  writes=[]; fail=[False]
  def serve(r):
   u=urlparse(r.request.url)
   if u.hostname=='appassets.androidplatform.net':
    f=(base.WWW/unquote(u.path).lstrip('/')).resolve()
    if f.is_relative_to(base.WWW) and f.is_file():return r.fulfill(path=f,content_type=mimetypes.guess_type(str(f))[0] or 'application/octet-stream')
   if u.hostname=='posters.invalid':return r.fulfill(body=cover(int(u.path[1:].split('.')[0])),content_type='image/svg+xml')
   if u.hostname!='a1d419e3378260b83edd455d10ceee2d.supa.tatnet.cloud':return r.abort()
   value=[]; http=200
   if u.path=='/auth/v1/user':value={'email':'demo@accounts.tsuzuki.invalid'}
   elif u.path=='/rest/v1/tsuzuki_library' and r.request.method=='GET':value=rows
   elif u.path=='/rest/v1/tsuzuki_library' and r.request.method=='PATCH' or u.path.endswith('/tsuzuki_mark_episode'):
    writes.append((r.request.method,r.request.post_data_json))
    if fail[0]:http=400;value={'message':'Fixture'}
   elif u.path.endswith('/tsuzuki_friends'):value={'ok':True,'incoming':[],'outgoing':[],'friends':[]}
   return r.fulfill(status=http,body=json.dumps(value),headers={'Access-Control-Allow-Origin':'*'},content_type='application/json')
  ctx.route('**/*',serve)
  p=ctx.new_page();p.set_default_timeout(5000);p.goto('https://appassets.androidplatform.net/index.html#/account')
  card=p.locator('.compact-shelf .account-cloud-card');card.first.wait_for()
  assert card.count()==len(rows)
  assert len(writes)==0
  item=card.first;toggle=item.locator('.compact-shelf-toggle');editor=item.locator('.compact-shelf-editor');sel=item.get_by_role('combobox')
  assert toggle.get_attribute('aria-expanded')=='false' and editor.is_hidden()
  item.scroll_into_view_if_needed()
  p.evaluate("document.querySelector('.compact-shelf-heading').scrollIntoView({block:'start'})")
  p.locator('#view').evaluate('e=>e.scrollBy(0,-36)')
  p.wait_for_timeout(180)
  if output:p.screenshot(path=str(output/f'library-{width}.png'))
  height=item.bounding_box()['height']; assert 56<=height<=95,height
  toggle.tap();assert editor.is_visible() and toggle.get_attribute('aria-expanded')=='true'
  assert not writes
  for c in (toggle,sel,item.get_by_role('button',name='Увеличить',exact=False),item.get_by_role('button',name='Уменьшить',exact=False)):
   bb=c.bounding_box();assert bb['height']>=44 and bb['width']>=44 and bb['x']>=0 and bb['x']+bb['width']<=width+1,bb
  p.wait_for_timeout(400)
  if output:p.screenshot(path=str(output/f'library-{width}-expanded.png'))
  sel.select_option('completed');expect(item.locator('.compact-shelf-status')).to_have_text('Просмотрено')
  more=item.get_by_role('button',name='Увеличить',exact=False);less=item.get_by_role('button',name='Уменьшить',exact=False)
  more.tap();expect(item.locator('.compact-shelf-episodes')).to_have_text('8 сер.')
  less.tap();expect(item.locator('.compact-shelf-episodes')).to_have_text('7 сер.')
  assert writes==[('PATCH',{'status':'completed'}),('POST',{'title_id':1,'step':1}),('POST',{'title_id':1,'step':-1})],writes
  fail[0]=True;sel.select_option('planned');item.locator('.compact-shelf-error').wait_for()
  expect(item.locator('.compact-shelf-error')).not_to_be_empty()
  assert sel.input_value()=='completed' and item.locator('.compact-shelf-status').inner_text()=='Просмотрено'
  more.tap();expect(item.locator('.compact-shelf-error')).not_to_be_empty()
  assert item.locator('.compact-shelf-episodes').inner_text()=='7 сер.'
  less.focus();p.keyboard.press('Escape');assert editor.is_hidden() and toggle.evaluate('e=>e===document.activeElement')
  p.keyboard.press('Enter');assert editor.is_visible()
  p.keyboard.press('Space');assert editor.is_hidden()
  card.last.scroll_into_view_if_needed()
  assert card.last.locator('.account-cloud-title').evaluate('e=>e.scrollWidth<=e.clientWidth+1 && e.scrollHeight<=e.clientHeight+1')
  assert p.locator('#view').evaluate('e=>e.scrollWidth<=e.clientWidth+1')
  print(f'PASS #/account {width}: {height}px first row, full long title, no overflow, 44px targets, status/±/error and keyboard focus')
  ctx.close()
 browser.close()
