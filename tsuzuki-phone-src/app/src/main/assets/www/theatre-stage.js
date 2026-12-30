/* One presentation controller: expanding the stage never reopens media or changes
 * a source URL. The WebView/iOS fallback retains the exact video/iframe node. */
(() => {
  const fullIcon='<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 9V4h5m6 0h5v5M4 15v5h5m11-5v5h-5"/></svg>';
  const downIcon='<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M9 4v5H4m11-5v5h5M4 15h5v5m6 0v-5h5"/></svg>';
  function bind(page, host=page.querySelector('.online-player'), {site=false}={}) {
    if (!host) return {destroy(){}};
    const doc=host.ownerDocument, button=doc.createElement('button');
    button.type='button';button.className='ts-stage-full';button.dataset.stageFull='';
    host.append(button);host.classList.add('ts-film-stage');
    let active=false, destroyed=false, epoch=0, real=false, ownerFocus=null, parked=[], lineage=[], scroll=[], lastPip=false;
    const native=()=>doc.fullscreenElement||doc.webkitFullscreenElement;
    function label(){
      const name=active?'Свернуть плеер':'На весь экран';
      button.innerHTML=active?downIcon:fullIcon;button.title=name;
      button.setAttribute('aria-label',name);button.setAttribute('aria-pressed',String(active));
    }
    function present(on){
      if(active===on)return;
      active=on;host.classList.toggle('ts-stage-expanded',on);
      if(on){
        ownerFocus=doc.activeElement;
        for(let n=host.parentElement;n;n=n.parentElement)if(n.scrollTop||n.scrollLeft)scroll.push([n,n.scrollLeft,n.scrollTop]);
        for(let child=host;child&&child!==doc.body;child=child.parentElement){
          const parent=child.parentElement;
          if(!parent)break;
          if(!parent.classList.contains('ts-stage-path')){parent.classList.add('ts-stage-path');lineage.push(parent);}
          for(const s of parent.children)if(s!==child&&!s.inert&&!s.matches('style,link,script')){
            s.inert=true;parked.push(s);
          }
        }
        doc.documentElement.classList.add('ts-stage-open');
        button.focus({preventScroll:true});
      }else{
        doc.documentElement.classList.remove('ts-stage-open');
        for(const n of parked)n.inert=false; parked=[];
        for(const n of lineage)n.classList.remove('ts-stage-path');lineage=[];
        if(ownerFocus?.isConnected)ownerFocus.focus({preventScroll:true});
        ownerFocus=null;
        for(const [n,x,y] of scroll) if(n.isConnected)n.scrollTo(x,y);
        scroll=[];
      }
      label();
      window.dispatchEvent(new Event('resize'));
    }
    function exitNative(){
      const f=doc.exitFullscreen||doc.webkitExitFullscreen;
      try{Promise.resolve(f?.call(doc)).catch(()=>{});}catch{}
    }
    function collapse(){
      if(!active)return false;
      epoch++;present(false); if(native()===host)exitNative();
      return true;
    }
    function expand(fromUser){
      if(active||destroyed||!host.isConnected)return;
      const ticket=++epoch;
      present(true);
      const f=host.requestFullscreen||host.webkitRequestFullscreen;
      if(fromUser&&f&&!native())try{
        Promise.resolve(f.call(host)).then(()=>{
          if((destroyed||ticket!==epoch)&&native()===host)exitNative();
        }).catch(()=>{}); // The immediately visible fitted stage is the supported fallback.
      }catch{}
    }
    function change(){
      if(native()===host){real=true;if(!active)exitNative();}
      else if(real){real=false;if(active)collapse();}
    }
    function press(e){e.stopPropagation(); if(!collapse())expand(true);}
    function keys(e){if(active && ['Escape','BrowserBack','GoBack'].includes(e.key)){
      e.preventDefault();e.stopImmediatePropagation();collapse();
    }}
    function pip(){
      const now=doc.documentElement.classList.contains('ts-inline-pip');
      // Stop/dismiss never plays a stream. Only a visibly restored, live watch
      // stage expands; do not promote another route or hidden background page.
      if(lastPip&&!now&&doc.visibilityState==='visible'&&page.isConnected&&page.dataset.playback==='inline'&&host.querySelector('video')&&!host.querySelector('video').ended&&!host.querySelector('video').paused)
        expand(false);
      lastPip=now;
    }
    const previous=window.closeTsPlayerStage;
    const back=()=>collapse()||(settings?.close?.()??false);
    window.closeTsPlayerStage=back;
    button.addEventListener('click',press);window.addEventListener('keydown',keys,true);
    doc.addEventListener('fullscreenchange',change);doc.addEventListener('webkitfullscreenchange',change);
    window.addEventListener('tsuzuki-inline-pip-layout',pip);
    const route=()=>{if(active)collapse();};
    window.addEventListener('hashchange',route);
    label();
    const settings=!site&&reorganize(page);
    let playing=false;
    const onVideo=e=>{if(e.target.tagName!=='VIDEO')return;playing=!e.target.paused&&!e.target.ended;page.classList.toggle('ts-rolling',playing);};
    for(const ev of ['playing','pause','ended','emptied'])host.addEventListener(ev,onVideo,true);
    if(site){
      // A cross-origin provider's own UI is never modified. The surrounding
      // stage (with its standard permissions policy intact) can still expand.
      const sync=()=>{const hidden=!host.querySelector('video,iframe')||!!host.querySelector('#player-idle:not([hidden])')&&host.querySelector('#player-idle')?.offsetHeight>0;if(button.hidden!==hidden)button.hidden=hidden;};
      const obs=new MutationObserver(sync);obs.observe(host,{childList:true,subtree:true,attributes:true,attributeFilter:['hidden']});sync();
      button._disconnect=()=>obs.disconnect();
    }
    return {toggle(){if(!collapse())expand(true);},close:collapse,destroy(){
      destroyed=true;epoch++;collapse();button._disconnect?.();settings?.disconnect?.();button.remove();
      host.classList.remove('ts-film-stage');
      if(window.closeTsPlayerStage===back)window.closeTsPlayerStage=previous;
      doc.removeEventListener('fullscreenchange',change);doc.removeEventListener('webkitfullscreenchange',change);
      window.removeEventListener('keydown',keys,true);window.removeEventListener('hashchange',route);
      window.removeEventListener('tsuzuki-inline-pip-layout',pip);
      for(const ev of ['playing','pause','ended','emptied'])host.removeEventListener(ev,onVideo,true);
    }};
  }
  function reorganize(page){
    const bar=page.querySelector('.player-bar'),tools=page.querySelector('.kodik-tools'),cap=page.querySelector('.ts-playback-caption');
    if(!bar||!tools||!cap)return null;
    page.classList.add('ts-theatre-page');
    const source=page.querySelector('.ts-player-source');
    if(source&&window.__deviceType==='phone'){source.textContent='Источники';source.setAttribute('aria-label','Другие источники');}
    const details=document.createElement('details');details.className='ts-stage-settings';
    details.innerHTML='<summary><span class="ts-tune-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M3 7h6m4 0h8M3 17h11m4 0h3"/><circle cx="11" cy="7" r="2"/><circle cx="16" cy="17" r="2"/></svg></span><span>Настройки плеера<small data-stage-summary>Изображение и управление</small></span><b aria-hidden="true">⌄</b></summary><div class="ts-stage-settings-body"></div>';
    bar.after(details);const body=details.lastElementChild;
    body.append(tools);
    const extras=document.createElement('div');extras.className='ts-stage-extras';body.append(extras);
    for(const s of ['.ts-expand','#mark','[data-native-fallback]']){const el=page.querySelector(s);if(el)extras.append(el);}
    for(const s of ['.gesture-hint','[data-opening-editor]']){const el=page.querySelector(s);if(el)body.append(el);}
    const status=details.querySelector('[data-stage-summary]');
    const list=page.querySelector('#episodes');let episodesObserver;
    if(window.__deviceType==='phone'&&list){
      const strip=document.createElement('section');strip.className='ts-episode-strip';strip.hidden=true;strip.setAttribute('aria-label','Ближайшие серии');
      strip.innerHTML='<header><strong>Серии рядом</strong><small></small></header><div></div>';
      details.after(strip);const count=strip.querySelector('small'), tiles=strip.lastElementChild;
      function draw(){
        const current=list.querySelector('[data-ep].current');
        const rows=Array.from(current?.parentElement?.querySelectorAll('[data-ep]')||[]);
        strip.hidden=rows.length<2;if(strip.hidden)return;
        const idx=rows.indexOf(current),left=Math.max(0,Math.min(idx-1,rows.length-5));
        count.textContent=(idx+1)+' / '+rows.length;
        const ref=document.activeElement?.dataset?.shortEp;
        const els=rows.slice(left,left+5).map(row=>{
          const tile=document.createElement('button');tile.type='button';tile.dataset.shortEp=row.dataset.ep;
          tile.textContent=row.textContent.trim();tile.setAttribute('aria-label',row.getAttribute('aria-label')||('Серия '+tile.textContent));
          tile.setAttribute('aria-current',row===current?'true':'false');
          tile.onclick=()=>{if(row!==current&&row.isConnected)row.click();};
          return tile;
        });
        tiles.replaceChildren(...els);
        if(ref)els.find(el=>el.dataset.shortEp===ref)?.focus({preventScroll:true});
      }
      episodesObserver=new MutationObserver(draw);episodesObserver.observe(list,{childList:true,subtree:true});draw();
    }
    function sync(){
      const mode=page.dataset.playback,quality=tools.querySelector('[data-kodik-quality]')?.selectedOptions?.[0]?.textContent?.trim();
      const effect=tools.querySelector('.ts-upscale-option select')?.selectedOptions?.[0]?.textContent?.trim();
      status.textContent= mode==='inline'?[quality,effect].filter(Boolean).join(' · ')||'Изображение и управление':mode==='iframe'?'Внешний плеер · без улучшения изображения':'Изображение и управление';
      const secondary=extras.querySelector('.ts-expand');
      if(secondary){
        // Keep the native renderer as an alternate, not as the only way to expand.
        secondary.classList.toggle('ts-secondary-action', mode==='inline'&&window.__deviceType==='phone'&&!!window.api?.openDirectVideo || mode==='iframe'&&!!window.api?.openPlayer);
        if(secondary.classList.contains('ts-secondary-action')){
          const text=mode==='iframe'?'Отдельный плеер Kodik':'Открыть в плеере Android';
          if(secondary.textContent!==text)secondary.textContent=text;
        }
      }
    }
    const obs=new MutationObserver(sync);obs.observe(tools,{childList:true,subtree:true});
    obs.observe(page,{attributes:true,attributeFilter:['data-playback']});tools.addEventListener('change',sync);sync();
    return {close(){if(!details.open)return false;details.open=false;details.firstElementChild.focus({preventScroll:true});return true;},disconnect(){episodesObserver?.disconnect();obs.disconnect();tools.removeEventListener('change',sync);}};
  }
  window.TsuzukiStage={bind};
  const site=document.getElementById('player-stage');
  if(site)bind(site,site,{site:true});
})();
