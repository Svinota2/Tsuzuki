// Poster recovery never changes the provider host or requests user credentials.
(() => {
  const tried = new WeakMap(), originals = new WeakMap(), pending = new Set();
  const key = 'tsuzuki-public-covers-v1';
  const allowed = u => { try { const a = new URL(u); return a.protocol==='https:' && !a.search && !a.hash && !a.username && !a.password && /(^|\.)shikimori\.(io|one)$/.test(a.hostname) && /^\/uploads\/poster\/animes\//.test(a.pathname); } catch {return false;} };
  const relevant = el => el?.matches?.('img[data-cover]');
  async function remember(url) {
    if (!window.caches || !allowed(url) || pending.has(url) || pending.size>=3) return;
    pending.add(url);
    try {
      const c=await caches.open(key);
      if(await c.match(url)) return;
      const r=await fetch(url,{credentials:'omit',referrerPolicy:'no-referrer',cache:'force-cache'});
      if(!r.ok || !/^image\/(webp|jpeg|png|avif)/i.test(r.headers.get('content-type')||'') || /no-store|private|no-cache/i.test(r.headers.get('cache-control')||'')) return;
      const size=Number(r.headers.get('Content-Length'));
      if(size<=0 || size>200000) return;
      await c.put(url,r);
      const keys=await c.keys();for(const k of keys.slice(0,Math.max(0,keys.length-48))) await c.delete(k);
    } catch {} finally { pending.delete(url); }
  }
  document.addEventListener('load',e=>{const el=e.target;if(relevant(el)){el.classList.add('cover-loaded');remember(el.src);}},true);
  document.addEventListener('error',async e=>{
    const el=e.target;if(!relevant(el) || el.src.startsWith('data:'))return;
    const seen=tried.get(el)||new Set();if(seen.has(el.src))return;seen.add(el.src);tried.set(el,seen);
    if(!originals.has(el))originals.set(el,el.src);
    el.classList.remove('cover-loaded'); const url=el.src;
    try { if(window.caches && allowed(url)){const r=await (await caches.open(key)).match(url);if(r){
      const f=new FileReader();f.onload=()=>{if(el.isConnected && el.src===url)el.src=f.result};f.readAsDataURL(await r.blob());return;
    }}}catch{}
    const alt=el.dataset.altCover;
    if(el.isConnected && el.src===url && alt && !seen.has(alt) && alt!==url && /^https:\/\//.test(alt)) el.src=alt;
  },true);
  window.addEventListener('online',()=>document.querySelectorAll('img[data-cover]').forEach(el=>{
    if(!el.naturalWidth && originals.has(el)){tried.delete(el);el.src=originals.get(el);}
  }));
})();
