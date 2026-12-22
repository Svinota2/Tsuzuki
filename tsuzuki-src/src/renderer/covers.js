// Poster recovery never changes the provider host or requests user credentials.
(() => {
  const tried = new WeakMap(), originals = new WeakMap(), pending = new Set();
  const key = 'tsuzuki-public-covers-v2';
  // Entries saved by v1 had no expiry timestamp and cannot safely be reused.
  if(window.caches) caches.delete('tsuzuki-public-covers-v1').catch(()=>{});
  async function fresh(c,url) {
    const r=await c.match(url);
    if(!r)return;
    if(Number(r.headers.get('x-ts-cover-until'))>Date.now())return r;
    await c.delete(url);
  }
  const allowed = u => { try { const a = new URL(u); return a.protocol==='https:' && !a.search && !a.hash && !a.username && !a.password && /(^|\.)shikimori\.(io|one)$/.test(a.hostname) && /^\/uploads\/poster\/animes\//.test(a.pathname); } catch {return false;} };
  const relevant = el => el?.matches?.('img[data-cover]');
  async function remember(url) {
    if (!window.caches || !allowed(url) || pending.has(url) || pending.size>=1) return;
    pending.add(url);
    try {
      const c=await caches.open(key);
      if(await fresh(c,url)) return;
      const r=await fetch(url,{credentials:'omit',referrerPolicy:'no-referrer',cache:'default'});
      if(!r.ok || !/^image\/(webp|jpeg|png|avif)/i.test(r.headers.get('content-type')||'') || /no-store|private|no-cache/i.test(r.headers.get('cache-control')||'')) return;
      const size=Number(r.headers.get('Content-Length'));
      if(size<=0 || size>200000) return;
      const cc = r.headers.get('cache-control') || '';
      const age = Number(r.headers.get('age') || 0);
      const ttl = /(?:^|,)\s*max-age\s*=\s*(\d+)/i.exec(cc);
      if(!ttl || !Number.isFinite(age) || age < 0 || !Number(ttl[1]))return;
      const date=Date.parse(r.headers.get('date')||'');
      const until=Date.now()+1000*(Math.min(Number(ttl[1]),86400)-Math.max(age,Number.isFinite(date)?Math.max(0,(Date.now()-date)/1000):0));
      if(!(until>Date.now()))return;
      const blob=await r.blob();if(!blob.size||blob.size>200000)return;
      await c.put(url,new Response(blob,{headers:{'Content-Type':blob.type,'X-Ts-Cover-Until':String(until)}}));
      const keys=await c.keys();for(const k of keys.slice(0,Math.max(0,keys.length-48))) await c.delete(k);
    } catch {} finally { pending.delete(url); }
  }
  document.addEventListener('load',e=>{const el=e.target;if(relevant(el)){el.classList.add('cover-loaded');const u=el.src, n=navigator.connection;
    if(!n?.saveData && !['slow-2g','2g','3g'].includes(n?.effectiveType) && n?.type!=='cellular'){
      const idle=window.requestIdleCallback||((fn)=>setTimeout(fn,300));
      idle(()=>{if(el.isConnected && el.src===u)remember(u);});
    }}},true);
  document.addEventListener('error',async e=>{
    const el=e.target;if(!relevant(el) || el.src.startsWith('data:'))return;
    const seen=tried.get(el)||new Set();if(seen.has(el.src))return;seen.add(el.src);tried.set(el,seen);
    if(!originals.has(el))originals.set(el,el.src);
    el.classList.remove('cover-loaded'); const url=el.src;
    try { if(window.caches && allowed(url)){const r=await fresh(await caches.open(key),url);if(r){
      const f=new FileReader();f.onload=()=>{if(el.isConnected && el.src===url)el.src=f.result};f.readAsDataURL(await r.blob());return;
    }}}catch{}
    const alt=el.dataset.altCover;
    if(el.isConnected && el.src===url && alt && !seen.has(alt) && alt!==url && /^https:\/\//.test(alt)) el.src=alt;
  },true);
  window.addEventListener('online',()=>document.querySelectorAll('img[data-cover]').forEach(el=>{
    if(!el.naturalWidth && originals.has(el)){tried.delete(el);el.src=originals.get(el);}
  }));
})();
