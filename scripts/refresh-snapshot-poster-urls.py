"""Resolve public, provider-issued legacy preview URLs for IDs already in the bundled snapshot.
No downloads of image bytes, no guessed URLs, no rehosting. Stop on provider rejection.
Metadata date remains the original date; the preview URL lookup has its own date.
"""
import json,re,time,urllib.request,urllib.parse,urllib.error
from pathlib import Path
from datetime import datetime,timezone
ROOT=Path(__file__).resolve().parents[1]
PATHS=[ROOT/p/'api/shiki-snapshot.js' for p in ('tsuzuki-src/src/renderer','tsuzuki-phone-src/app/src/main/assets/www','tsuzuki-tv-src/app/src/main/assets/www')]
raw=PATHS[0].read_text(); data=json.loads(raw.split('export default ',1)[1].rstrip('\n;'))
ids=list(dict.fromkeys(str(row[0]) for row in data['rows'] if re.fullmatch(r'\d{1,12}',str(row[0]))))
urlmap={}
for i in range(0,len(ids),50):
 batch=ids[i:i+50]; wanted=set(batch)
 query=urllib.parse.urlencode({'ids':','.join(batch),'limit':len(batch),'censored':'true'})
 req=urllib.request.Request('https://shikimori.io/api/animes?'+query,headers={'User-Agent':'Tsuzuki/2.2.2 metadata validation'})
 try:
  with urllib.request.urlopen(req,timeout=15) as response:
   if response.geturl().split('?')[0]!='https://shikimori.io/api/animes':raise RuntimeError('Unexpected endpoint')
   rows=json.load(response)
 except (urllib.error.HTTPError,urllib.error.URLError,TimeoutError) as exc:
  print('Stopped',getattr(exc,'code',type(exc).__name__));break
 if not isinstance(rows,list):raise RuntimeError('Unexpected API result')
 for row in rows:
  ident=str(row.get('id')); path=(row.get('image') or {}).get('preview') or ''
  # Match returned ID exactly, retain version string issued by provider.
  if ident in wanted and re.fullmatch(r'/system/animes/preview/'+ident+r'\.jpg(?:\?[0-9]{1,20})?',path):urlmap[ident]='https://shikimori.io'+path
 print(f'Batch {i//50+1}: {len(urlmap)}/{len(ids)} verified',flush=True)
 time.sleep(1.0)
# Don't replace the snapshot with a small partial result on an unreliable connection.
if len(urlmap)<0.80*len(ids):raise RuntimeError('Insufficient verified URLs; original snapshot retained')
data['posterPreviewAt']=datetime.now(timezone.utc).isoformat();data['restPosterPreviews']=dict(sorted(urlmap.items()))
out='// Public metadata snapshot from the documented Shikimori API; no streams, no user data.\nexport default '+json.dumps(data,ensure_ascii=False,separators=(',',':'))+';\n'
for p in PATHS:p.write_text(out)
print(f'Updated official preview references: {len(urlmap)} of {len(ids)}')
