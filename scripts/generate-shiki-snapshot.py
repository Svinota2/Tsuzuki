import os,json,time,subprocess
from datetime import datetime,timezone
from pathlib import Path
from urllib.parse import urlparse
HOME='https://shikimori.io'
def api(path,query=None):
 args=['curl','-fsS','--max-time','12','-A','Tsuzuki/2.1.9',HOME+path]
 if query:args+=['-H','Content-Type: application/json','--data',json.dumps({'query':query})]
 r=subprocess.check_output(args);time.sleep(.4);return json.loads(r)
FIELDS='id malId name russian english kind status rating score episodes episodesAired franchise airedOn { year date } poster { previewUrl } scoresStats { count } genres { id }'
by={}
for order,pages,status in [('popularity',range(1,7),''),('ranked',range(1,4),''),('popularity',range(1,3),',status:"ongoing"')]:
 for p in pages:
  q='{ animes(limit: 50, censored: true, order: '+order+', page: '+str(p)+status+') { '+FIELDS+' } }'
  response=api('/api/graphql',q)
  rows=response.get('data',{}).get('animes')
  if not isinstance(rows,list):raise RuntimeError(response)
  for a in rows:
   if not str(a['id']).isdigit() or a.get('rating') in ('rx','r_plus'):continue
   by.setdefault(str(a['id']),a)
cal=api('/api/calendar')
calendar=[]
for c in cal:
 a=c.get('anime') or {}; i=str(a.get('id')); t=c.get('next_episode_at'); ep=c.get('next_episode')
 if not i.isdigit() or not t or not isinstance(ep,int) or ep<1:continue
 poster=(a.get('image') or {}).get('preview') or ''
 if poster.startswith('/system/animes/') and 'missing' not in poster:poster=HOME+poster
 else:poster=''
 calendar.append([i,a.get('russian') or a.get('name') or '',a.get('name') or '',a.get('kind') or '',a.get('score') or '',a.get('episodes') or 0,a.get('episodes_aired') or 0,a.get('status') or '',poster,ep,t,c.get('duration') or 0])
genres=[g for g in api('/api/genres') if g.get('entry_type')=='Anime' and g.get('russian')]
rows=[]
for i,a in by.items():
 poster=a.get('poster',{}).get('previewUrl') or ''
 if not poster.startswith('https://') or (urlparse(poster).hostname or '') not in ('shikimori.io','shikiimg.com') and not (urlparse(poster).hostname or '').endswith(('.shikiimg.com','.shikimori.io')):poster=''
 rows.append([i,a.get('name') or '',a.get('russian') or '',a.get('english') or '',a.get('kind') or '',a.get('status') or '',a.get('rating') or '',a.get('score') or 0,a.get('episodes') or 0,a.get('episodesAired') or 0,a.get('franchise') or '',(a.get('airedOn') or {}).get('date') or '',(a.get('airedOn') or {}).get('year') or 0,poster,sum(s.get('count') or 0 for s in a.get('scoresStats') or []),[g['id'] for g in a.get('genres') or []],a.get('malId')])
data={'at':datetime.now(timezone.utc).isoformat(),'rows':rows,'calendar':calendar,'genres':[[g['id'],g['russian'],g.get('kind','')] for g in genres]}
assert len(rows)>275 and len(calendar)>20
out='// Public metadata snapshot from the documented Shikimori API; no streams, no user data.\nexport default '+json.dumps(data,ensure_ascii=False,separators=(',',':'))+';\n'
for folder in ('tsuzuki-src/src/renderer','tsuzuki-phone-src/app/src/main/assets/www','tsuzuki-tv-src/app/src/main/assets/www'):
 Path(folder,'api','shiki-snapshot.js').write_text(out)
print(len(rows), len(calendar), len(out), data['at'],sum(bool(r[13]) for r in rows))
