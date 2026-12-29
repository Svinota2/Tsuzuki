// Scheduling data only: never starts playback, changes history or marks episodes.
// Library durations are minutes; the bundled calendar uses seconds.
const safeId = value => /^\d{1,12}$/.test(String(value)) && Number(value) > 0;
const positive = value => Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : 0;
const kinds = new Set(['tv','ona','ova','special','movie','tv_special']);
const personal = new Set(['watching','planned']);
const safeRatings = new Set(['g','pg','pg_13','r']);

export function guestProgramme(snapshot) {
  const lengths = new Map(snapshot.calendar.map(r => [String(r[0]), Number(r[11])]));
  return snapshot.rows.flatMap(row => {
    const [id,name,title,,kind,status,rating,score,episodes,episodesAired] = row;
    const seconds = lengths.get(String(id));
    // Public, age-filtered metadata only; never guess a duration for missing rows.
    if (!safeId(id) || !safeRatings.has(rating) || !kinds.has(kind) ||
        !Number.isFinite(seconds) || seconds < 60 || seconds > 10800) return [];
    return [{id,title:title||name,kind,animeStatus:status,episodes,episodesAired,
      duration:seconds/60,status:'catalog',score:Number(score)||0}];
  });
}

function planFor(entry, resume, budget, source) {
  const id = String(entry.id);
  if (!safeId(id) || !entry.title || !kinds.has(entry.kind) || entry.animeStatus === 'anons') return null;
  const aired = entry.animeStatus === 'released' ? positive(entry.episodes) || positive(entry.episodesAired) : positive(entry.episodesAired);
  const watched = new Set(Array.isArray(entry.watched) ? entry.watched.map(positive) : []);
  const minutes = Number(entry.duration);
  const validLength = Number.isFinite(minutes) && minutes > 0 && minutes <= 360;
  const ep = positive(resume?.episode), season = positive(resume?.season) || 1;
  const durationMs = Number(resume?.durationMs), pos = Number(resume?.positionMs);
  const hasResume = source === 'watching' && ep && !watched.has(ep) &&
    Number.isFinite(pos) && Number.isFinite(durationMs) && pos > 0 && durationMs > pos && durationMs <= 21600000;
  let start = hasResume ? ep : 1;
  if (!hasResume) while (start <= aired && watched.has(start)) start++;
  if (!hasResume && (start > aired || !validLength)) return null;
  if (entry.kind === 'movie' && start !== 1) return null;
  let used = hasResume ? (durationMs - pos)/60000 : minutes;
  if (used > budget) return null;
  let end = start;
  // Provider season numbering is not necessarily Shikimori's. Only extend a
  // season-one run, without crossing an already watched or unaired episode.
  if (entry.kind !== 'movie' && (!hasResume || season === 1) && validLength) {
    while (end < aired && end-start < 5 && !watched.has(end+1) && used+minutes <= budget) {
      end++; used += minutes;
    }
  }
  return {id,title:String(entry.title),source,start,end,season:hasResume?season:1,
    film:entry.kind==='movie',resumed:Boolean(hasResume),minutes:Math.ceil(used),
    spare:budget-Math.ceil(used), href:hasResume ?
    '#/watch/'+id+'/'+encodeURIComponent(String(resume.tr||''))+'/'+season+'/'+ep : '#/anime/'+id};
}

export function eveningPlans({entries=[],queue=[],catalog=[],budget,blocked=()=>false}) {
  if (![25,50,90].includes(budget)) return [];
  const owned = new Set(entries.map(e=>String(e.id)));
  const playing = new Map(queue.filter(r=>!r.hidden).map(r=>[String(r.id),r]));
  const results=[];
  function add(row, source) {
    if (blocked(row.id)) return;
    const plan=planFor(row,playing.get(String(row.id)),budget,source);
    if (plan) results.push(plan);
  }
  for(const entry of entries) if(personal.has(entry.status)) add(entry,entry.status);
  // A local guest may have a resumed online item without a formal library status.
  // Only recommend a verifiable remaining segment; never infer unknown total length.
  const entriesById=new Map(entries.map(e=>[String(e.id),e]));
  const knownById=new Map(catalog.map(e=>[String(e.id),e]));
  const resumedIds=new Set(results.map(e=>e.id));
  for (const [id,resume] of playing) {
    if(entriesById.get(id)?.status || resumedIds.has(id) || blocked(id)) continue;
    const known=entriesById.get(id)||knownById.get(id)||{};
    const plan=planFor({...known,id,title:resume.title||known.title,kind:resume.kind||known.kind,
      animeStatus:resume.animeStatus||known.animeStatus},resume,budget,'watching');
    if(plan?.resumed){results.push(plan);resumedIds.add(id);}
  }
  for(const entry of catalog) if(!owned.has(String(entry.id))&&!resumedIds.has(String(entry.id))) add(entry,'catalog');
  const rank = p => p.resumed ? 0 : p.source === 'watching' ? 1 : p.source === 'planned' ? 2 : 3;
  return results.sort((a,b)=>rank(a)-rank(b)||a.spare-b.spare);
}
