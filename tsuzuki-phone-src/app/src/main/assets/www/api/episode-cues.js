// Public AniSkip metadata API: https://api.aniskip.com/docs (GET only).
// Caller verifies MAL series + episode mapping; consumer matches actual media duration.
// Never infer timings from the episode number or a typical runtime.
export async function fetchEpisodeCueCandidates({malId, episode, verifiedMapping, durationSeconds = 0} = {}, {fetchImpl = globalThis.fetch} = {}) {
  if (verifiedMapping !== true || !Number.isSafeInteger(malId) || malId < 1 ||
      !Number.isSafeInteger(episode) || episode < 1 || typeof fetchImpl !== 'function') return [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2000);
  try {
    const duration=Number.isFinite(durationSeconds) && durationSeconds>0 && durationSeconds<86400 ? durationSeconds.toFixed(3) : '0';
    const response = await fetchImpl('https://api.aniskip.com/v2/skip-times/' + malId + '/' + episode +
      '?types=op&types=ed&episodeLength='+duration, {signal: controller.signal, credentials:'omit', redirect:'error', referrerPolicy:'no-referrer'});
    if (!response.ok) return [];
    const payload = await response.json();
    if (payload?.found !== true || !Array.isArray(payload.results) || payload.results.length > 64) return [];
    const cuts = new Map(), conflicts = new Set();
    for (const {skipType, episodeLength, interval} of payload.results) {
      if (!['op','ed'].includes(skipType)) continue;
      const start = interval?.startTime, end = interval?.endTime;
      if (![start,end,episodeLength].every(Number.isFinite) || !(0 <= start && start < end && end <= episodeLength && episodeLength < 86400)) return [];
      const durationMs = Math.round(episodeLength * 1000), a = Math.round(start*1000), b = Math.round(end*1000);
      if (a >= b) return [];
      const row = cuts.get(durationMs) || {durationMs,openStartMs:null,openEndMs:null,endingStartMs:null,endingEndMs:null};
      const pair = skipType === 'op' ? ['openStartMs','openEndMs'] : ['endingStartMs','endingEndMs'];
      // Conflicting reports invalidate only this marker for this runtime.
      // An ambiguous ED must not erase a separately agreed OP (or another cut).
      const key = durationMs + ':' + skipType;
      if (conflicts.has(key)) continue;
      if (row[pair[0]] !== null && (row[pair[0]] !== a || row[pair[1]] !== b)) {
        conflicts.add(key);row[pair[0]]=row[pair[1]]=null;
        row[skipType==='op'?'ambiguousOpen':'ambiguousEnding']=true;continue;
      }
      row[pair[0]] = a; row[pair[1]] = b;

      cuts.set(durationMs,row);
    }
    const rows=[...cuts.values()];
    for(const r of rows)if(r.openEndMs!==null&&r.endingStartMs!==null&&r.openEndMs>r.endingStartMs){
      r.ambiguousOpen=r.ambiguousEnding=true;
      r.openStartMs=r.openEndMs=r.endingStartMs=r.endingEndMs=null;
    }
    const valid=rows.filter(r=>r.openStartMs!==null||r.endingStartMs!==null);
    // Keep ambiguity as evidence only near another valid candidate. At the
    // extreme ends of the ±1 s duration guard two rows may be 2 s apart.
    return rows.filter(r=>valid.includes(r)||((r.ambiguousOpen||r.ambiguousEnding)&&
      valid.some(other=>Math.abs(other.durationMs-r.durationMs)<=2000)));
  } catch { return []; } finally { clearTimeout(timer); }
}
