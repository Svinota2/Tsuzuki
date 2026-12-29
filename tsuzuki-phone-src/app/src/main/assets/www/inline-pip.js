// The Android message bridge accepts only the app's local TOP frame. Never send
// an external provider iframe, URL, credentials or other application data.
export function bindInlinePip({page, video, ready, save, routeMatches}) {
  const bridge = window.TsuzukiInlinePip;
  const noop = () => {};
  if (!bridge || typeof bridge.postMessage !== 'function') return {refresh:noop,clear:noop,destroy:noop};
  let pip = false, stopped = false, destroyed = false, last = '', scrollTop = 0;
  const root = page.closest('#view') || page.parentElement;
  const route = () => page.isConnected && routeMatches();
  const media = () => {
    const v = video();
    return route() && ready() && v && !v.ended && !v.error &&
      v.readyState >= 1 && v.videoWidth > 0 && v.videoHeight > 0 ? v : null;
  };
  const owns=()=>bridge.onmessage===receive;
  function layout(active) {
    if(!owns()||pip===active)return;
    if (active) scrollTop = root?.scrollTop || 0;
    pip = active;
    document.documentElement.classList.toggle('ts-inline-pip', active);
    window.dispatchEvent?.(new Event('tsuzuki-inline-pip-layout'));
    if (!active && root?.isConnected) root.scrollTop = scrollTop;
  }
  function message(payload) {
    if(!owns())return;
    const encoded = JSON.stringify(payload);
    if (encoded !== last) {
      try { bridge.postMessage(encoded); last = encoded; } catch { /* Older WebView. */ }
    }
  }
  function refresh() {
    if(destroyed||stopped||!owns())return;
    const v = media();
    if (!v) { clear(); return; }
    message({type:'state',route:location.hash,playing:!v.paused,w:v.videoWidth,h:v.videoHeight});
  }
  function clear() {
    message({type:'clear'});
  }
  function stop() {
    if(!owns())return;
    stopped = true;
    const v = video();
    if (v && page.isConnected) { try { v.pause(); save(); } catch {} }
    clear(); layout(false);
  }
  function receive(event) {
    if(destroyed||!owns())return;
    let data;
    try { data = JSON.parse(event.data); } catch { return; }
    if(!data||typeof data!=='object')return;
    if (data.type === 'mode') {
      if (data.active === true) {
        if (route() && ready() && video() && !stopped) layout(true);
      } else layout(false);
    } else if (data.type === 'stop') stop();
    else if (data.type === 'foreground') {
      stopped = false; last = ''; refresh();
    } else if (data.type === 'play' || data.type === 'pause') {
      const v = media();
      if (!pip || stopped || !v) return;
      if (data.type === 'play') v.play().catch(() => {});
      else { v.pause(); save(); }
      refresh();
    }
  }
  // Message callbacks are scoped to this watch-page lifetime.
  bridge.onmessage = receive;
  document.documentElement.classList.remove('ts-inline-pip');
  const onRoute = () => { if (!route()) stop(); };
  window.addEventListener('hashchange', onRoute);
  return {refresh,clear,destroy() {
    clear(); layout(false);
    destroyed = true;
    if (bridge.onmessage === receive) bridge.onmessage = null;
    window.removeEventListener('hashchange', onRoute);
  }};
}
