// Playback input for Tsuzuki-owned media only; never drives a provider iframe.
export function vodRange(v, live = false) {
  if (!v || live || !Number.isFinite(v.duration) || v.duration <= 0 ||
      !Number.isFinite(v.currentTime) || !v.seekable || !v.seekable.length) return null;
  try {
    for (let i = 0; i < v.seekable.length; i++) {
      const lo = Math.max(0, v.seekable.start(i)), hi = Math.min(v.duration, v.seekable.end(i));
      if (Number.isFinite(lo) && Number.isFinite(hi) && hi > lo && v.currentTime >= lo && v.currentTime <= hi) return [lo, hi];
    }
  } catch { /* timeline replaced */ }
  return null;
}
export function jump(v, target, {live = false, exact = false} = {}) {
  const r = vodRange(v, live);
  if (!r || !Number.isFinite(target) || (exact && (target < r[0] || target > r[1]))) return false;
  try { v.currentTime = Math.max(r[0], Math.min(r[1], target)); return true; } catch { return false; }
}
export function openingTarget(v, o, live = false) {
  const r = vodRange(v, live);
  return r && o && Number.isFinite(o.start) && Number.isFinite(o.stop) && o.start >= 0 &&
    o.stop > o.start && o.stop <= r[1] && v.currentTime >= o.start && v.currentTime < o.stop ? o.stop : null;
}
const widgets = 'input,textarea,select,button,a[href],iframe,[contenteditable]:not([contenteditable=false]),[role=slider],[role=menu],[role=listbox],[role=combobox],[role=textbox],.vjs-control-bar,.vjs-menu,.vjs-modal-dialog';
export function bindArrows(host, media, {ready = () => true, live = () => false, bodyFallback = false} = {}) {
  if (!host) return () => {};
  const doc = host.ownerDocument, win = doc.defaultView;
  if (!host.hasAttribute('tabindex')) host.tabIndex = 0;
  function blocked() {
    return [...doc.querySelectorAll('dialog[open],[aria-modal=true],.sheet-open')].some(n => n.getClientRects().length);
  }
  function focusScreen(e) {
    if (!e.target.closest?.(widgets) && !blocked()) host.focus({preventScroll:true});
  }
  function key(e) {
    const d = e.key === 'ArrowLeft' ? -10 : e.key === 'ArrowRight' ? 10 : 0;
    if (!d || e.defaultPrevented || e.isComposing || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey ||
        !host.isConnected || !host.getClientRects().length || !ready() || blocked() ||
        e.target.closest?.(widgets) || doc.activeElement?.closest?.(widgets)) return;
    const t = e.target;
    if (!host.contains(t) && !(bodyFallback && t === doc.body && doc.activeElement === doc.body)) return;
    if (doc.body.classList.contains('ts-tv-v2') && t !== host && t.tagName !== 'VIDEO') return;
    const v = media();
    if (!vodRange(v,live())) return;
    if (!e.repeat && !jump(v, v.currentTime + d, {live:live()})) return;
    e.preventDefault(); e.stopImmediatePropagation();
  }
  host.addEventListener('pointerdown',focusScreen,true);
  win.addEventListener('keydown',key,true);
  return () => { win.removeEventListener('keydown',key,true); host.removeEventListener('pointerdown',focusScreen,true); };
}
