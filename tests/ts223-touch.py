"""Packaged phone entry point; intercept only API data, send compositor touch events."""
from importlib.machinery import SourceFileLoader
from pathlib import Path
from urllib.parse import unquote,urlparse
from playwright.sync_api import sync_playwright
import mimetypes,os,re
k=SourceFileLoader('k',str(Path(__file__).with_name('kodik-recovery.py'))).load_module()
with sync_playwright() as pw:
 b=pw.chromium.launch(executable_path=os.environ['CHROMIUM_BIN'],args=['--no-sandbox'])
 for width,count in [(320,12),(360,12),(412,3)]:
  ctx=b.new_context(viewport={'width':width,'height':810},has_touch=True,is_mobile=True,reduced_motion='reduce')
  ctx.add_init_script(k.bridge.replace('MODE',"'original'").replace('manual:true','manual:false'))
  def serve(r):
   u=urlparse(r.request.url)
   if u.hostname!='appassets.androidplatform.net':return r.abort()
   f=k.WWW/unquote(u.path).lstrip('/')
   if not f.is_file() or not f.resolve().is_relative_to(k.WWW):return r.abort()
   if u.path.endswith('/api/shikimori.js'):
    s=re.sub(r"export (?:async )?function getFranchise\([^)]*\)\s*\{","export async function getFranchise(franchise) {",f.read_text());s=(s if "export function getLocalFranchise" in s else "export function getLocalFranchise(){return [];}\n"+s).replace('export async function getFranchise(franchise) {',"export async function getFranchise(franchise){return Array.from({length:"+str(count)+"},(_,i)=>({id:String(20+i),kind:'tv',name:'Season '+i,franchise:'qa',airedOn:{year:2001+i}}));").replace("export async function getAnime(id) {","export async function getAnime(id){return {id:String(id),name:'Season '+id,franchise:'qa',kind:'tv',episodes:12,status:'released',airedOn:{year:2000}};")
    return r.fulfill(body=s,content_type='text/javascript')
   return r.fulfill(path=f,content_type=mimetypes.guess_type(str(f))[0] or 'application/octet-stream')
  ctx.route('**/*',serve);p=ctx.new_page();p.goto('https://appassets.androidplatform.net/index.html#/anime/20');rail=p.locator('.seasons');rail.wait_for(timeout=7000);rail.scroll_into_view_if_needed();box=rail.bounding_box()
  max_x=rail.evaluate('e=>e.scrollWidth-e.clientWidth');nav=p.locator('.season-nav')
  print('width, count, overflow',width,count,max_x,flush=True)
  assert nav.count()==0
  if count==12:
   c=ctx.new_cdp_session(p)
   def gesture(points):
    for i,(x,y) in enumerate(points):
     c.send('Input.dispatchTouchEvent',{'type':'touchStart' if not i else 'touchMove','touchPoints':[{'x':x,'y':y}]});p.wait_for_timeout(30)
    c.send('Input.dispatchTouchEvent',{'type':'touchEnd','touchPoints':[]});p.wait_for_timeout(420)
   y=box['y']+65;before=p.locator('#view').evaluate('e=>e.scrollTop')
   for _ in range(3):gesture([(x,y) for x in range(width-45,40,-30)])
   assert rail.evaluate('e=>e.scrollLeft')>400
   assert abs(p.locator('#view').evaluate('e=>e.scrollTop')-before)<3
   right=rail.evaluate('e=>e.scrollLeft');gesture([(x,y) for x in range(40,width-45,30)]);assert rail.evaluate('e=>e.scrollLeft')<right
   gesture([(120,y+i*18) for i in range(7)])
   assert abs(p.locator('#view').evaluate('e=>e.scrollTop')-before)>30
   rail.scroll_into_view_if_needed()
   target=rail.locator('[data-goto="27"]');target.tap()
   p.wait_for_url('**/index.html#/anime/27');print('PASS: horizontal and vertical native gestures; tap season 8',flush=True)
  ctx.close()
