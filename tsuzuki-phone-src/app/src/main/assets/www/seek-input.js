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

// Each mark has its own runtime (AniSkip reports OP and ED independently).
// Refuse contradictory reports for that mark; never infer or stretch an interval.
export function matchOpeningCut(rows, durationMs) {
  if (!Number.isFinite(durationMs) || durationMs <= 0 || !Array.isArray(rows)) return null;
  const near=rows.filter(r=>Number.isSafeInteger(r?.durationMs) && Math.abs(r.durationMs-durationMs)<=1000);
  const mark=(a,b,flag)=>{
    if(near.some(r=>r[flag]===true))return [null,null];
    const intervals=new Map();
    for(const r of near) {
      if(!Number.isSafeInteger(r[a])||!Number.isSafeInteger(r[b])||r[a]<0||r[b]<=r[a]||r[b]>durationMs) continue;
      intervals.set(r[a]+':'+r[b],[r[a],r[b]]);
    }
    return intervals.size===1?[...intervals.values()][0]:[null,null];
  };
  const [openStartMs,openEndMs]=mark('openStartMs','openEndMs','ambiguousOpen');
  const [endingStartMs,endingEndMs]=mark('endingStartMs','endingEndMs','ambiguousEnding');
  if((openStartMs===null&&endingStartMs===null)||(openEndMs!==null&&endingStartMs!==null&&openEndMs>endingStartMs))return null;
  return {durationMs,openStartMs,openEndMs,endingStartMs,endingEndMs};
}
const personalKey='tsuzuki.local.openings.v1';
export function readMyOpening(key){
  try{
    const rows=JSON.parse(localStorage.getItem(personalKey)||'[]');
    const r=Array.isArray(rows)&&rows.find(v=>v?.key===key);
    return r && Number.isSafeInteger(r.durationMs)&&r.durationMs>0&&r.durationMs<=86400000 &&
      Number.isSafeInteger(r.openStartMs)&&Number.isSafeInteger(r.openEndMs)&&
      r.openStartMs>=0&&r.openEndMs>r.openStartMs&&r.openEndMs<=r.durationMs ? r : null;
  }catch{return null;}
}
export function attachOpeningEditor(host,{key,seconds,changed}) {
  if(!host)return ()=>{};
  const form=host.querySelector('form'), msg=host.querySelector('[role=status]');
  const fields=['begin','end','runtime'].map(name=>form.elements.namedItem(name));
  const parse=t=>{
    const v=/^(\d{1,4}):([0-5]\d)$/.exec(t.trim());
    return v? (Number(v[1])*60+Number(v[2]))*1000 : NaN;
  };
  const display=ms=>{const s=Math.floor(ms/1000);return Math.floor(s/60)+':'+String(s%60).padStart(2,'0');};
  let bound='';
  const refresh=()=>{
    bound=key();form.reset();msg.textContent='';
    const r=readMyOpening(bound); const d=seconds();
    if(r){fields[0].value=display(r.openStartMs);fields[1].value=display(r.openEndMs);fields[2].value=display(r.durationMs);}
    else if(Number.isFinite(d)&&d>0)fields[2].value=display(d*1000);
    host.querySelector('[data-forget]').hidden=!r;
  };
  const save=r=>{
    try {
      let rows=JSON.parse(localStorage.getItem(personalKey)||'[]');if(!Array.isArray(rows))rows=[];
      rows=rows.filter(v=>v?.key!==bound);if(r)rows.unshift({...r,key:bound});
      localStorage.setItem(personalKey,JSON.stringify(rows.slice(0,120)));changed(r);return true;
    } catch {msg.textContent='Не удалось сохранить отметку на устройстве.';return false;}
  };
  // Initialise synchronously before <details> opens (pointer, Enter or Space).
  // An asynchronous toggle can otherwise reset values the user just entered.
  host.querySelector('summary').addEventListener('click',()=>{if(!host.open)refresh();});
  form.onsubmit=e=>{
    e.preventDefault();if(!bound||bound!==key()){refresh();return;}
    const [a,b,d]=fields.map(f=>parse(f.value)); const actual=seconds();
    if(![a,b,d].every(Number.isFinite)||a>=b||b>d||d<=0||d>86400000||
      (Number.isFinite(actual)&&actual>0&&Math.abs(d-actual*1000)>1000)){
      msg.textContent='Проверь время: начало < конец ≤ длительность этой серии.';return;
    }
    if(save({durationMs:d,openStartMs:a,openEndMs:b,endingStartMs:null,endingEndMs:null})){
      msg.textContent='Сохранено только для этой серии и озвучки.';host.querySelector('[data-forget]').hidden=false;
    }
  };
  host.querySelector('[data-forget]').onclick=()=>{if(bound!==key()){refresh();return;}if(save(null)){refresh();msg.textContent='Своя отметка удалена.';}};
  return ()=>{host.open=false;refresh();};
}

// A similar cut is not proof: show only as a labelled suggestion. It never
// seeks automatically. Keep ambiguity in the one-second exact gate intact.
export function nearbyIntro(rows, duration, now) {
  if (!Number.isFinite(duration) || !Number.isFinite(now)) return null;
  const near=rows.filter(r=>Number.isSafeInteger(r?.durationMs) && Math.abs(r.durationMs-duration*1000)<=3000);
  if(near.some(r=>r.ambiguousOpen===true)) return null;
  const marks=new Map();
  for(const r of near){
    if(!Number.isSafeInteger(r.openStartMs)||!Number.isSafeInteger(r.openEndMs))continue;
    if(r.openStartMs<0||r.openEndMs<=r.openStartMs||r.openEndMs>duration*1000)continue;
    marks.set(r.openStartMs+':'+r.openEndMs,r);
  }
  if(marks.size!==1)return null;
  const r=[...marks.values()][0];
  return Math.abs(r.durationMs-duration*1000)>1000 && now*1000>=r.openStartMs && now*1000<r.openEndMs ? r.openEndMs/1000 : null;
}

// Chapters belong to the already-playing file. Never fetch any tracks or
// inspect audio, captions or other origins, only parse explicitly named chapters.
export function chapterIntro(v) {
  const targets=new Set();
  try{
    for(const track of Array.from(v?.textTracks || []).slice(0,16)){
      if(track.kind!=='chapters')continue;
      for(const cue of Array.from(track.cues||[]).slice(0,512)){
        if(!/^(?:op(?:\s*\d+)?|opening(?:\s+(?:theme|credits))?|intro|опенинг(?:\s*\d+)?|заставка)$/iu.test(String(cue.text||'').trim()))continue;
        if(cue.startTime>=0 && cue.endTime>cue.startTime && cue.endTime<=v.duration && v.currentTime>=cue.startTime && v.currentTime<cue.endTime)targets.add(cue.endTime);
      }
    }
  }catch{return null;}
  return targets.size===1?[...targets][0]:null;
}

// The compact action is always available on a seekable owned VOD. A missing
// mark opens an explicit chooser, never an unlabeled +90 s jump.
export function bindIntroAssist(scope,bar,{media,ready,live=()=>false,key,known=()=>false,exact=()=>null,rows=()=>[],query,onRows=()=>{}}) {
  if(!scope||!bar)return {draw(){},rows:()=>[],stop(){}};
  const doc=scope.ownerDocument, button=doc.createElement('button'), dialog=doc.createElement('dialog');
  button.type='button';button.className='btn btn-sm';button.dataset.introAssist='';button.hidden=true;
  const heading=doc.createElement('strong'), note=doc.createElement('p'), list=doc.createElement('div');
  heading.textContent='Пропуск опенинга';dialog.className='ts-intro-dialog';dialog.setAttribute('aria-label',heading.textContent);
  dialog.append(heading,note,list);bar.append(button,dialog);
  const ts=t=>Math.floor(t/60)+':'+String(Math.floor(t)%60).padStart(2,'0');
  let lookupId='',lookups=0,active='',cut='',extra=[],undo=null,closed=false,seq=0,timer=0,renderStamp='';
  function close(){if(dialog.open){if(typeof dialog.close==='function')dialog.close();else dialog.removeAttribute('open');}}
  function valid(){const v=media();return !!(ready() && !v?.seeking && vodRange(v,live()));}
  function state(){
    if(!valid())return null;
    const v=media(),id=String(key()),d=Math.round(v.duration*1000),k=id+'@'+d;
    if(active!==k){active=k;extra=[];undo=null;close();cut='';seq++;}
    if(lookupId!==id){lookupId=id;lookups=0;}
    if(query && cut!==k && lookups<4){
      cut=k;lookups++;const s=seq;
      Promise.resolve().then(()=>query(d/1000)).then(r=>{
        if(!closed && s===seq && String(key())===id && Math.round((media()?.duration??0)*1000)===d && Array.isArray(r)){
          extra=r;onRows();draw();
        }
      }).catch(()=>{});
    }
    const accepted=known(), chapter=accepted?null:(exact()??chapterIntro(v));
    return {v,k,chapter,accepted,est:accepted||chapter!==null?null:nearbyIntro([...rows(),...extra],d/1000,v.currentTime)};
  }
  function draw(){
    const s=state();button.hidden=!s;
    if(!s){close();return;}
    const fs=doc.fullscreenElement;
    const parent=fs && scope.contains(fs) && fs.tagName!=='VIDEO'?fs:bar;
    if(button.parentNode!==parent){close();parent.append(button,dialog);}
    button.classList.toggle('ts-intro-fs',parent!==bar);
    if(undo && (undo.k!==s.k||Date.now()>undo.until))undo=null;
    const name=undo?'↶ Вернуться':s.chapter!==null?'Пропустить опенинг':s.est!==null?'До ≈ '+ts(s.est):'Опенинг…';
    button.hidden=!!(s.accepted&&!undo); // the route owns its verified button
    if(renderStamp!==name){button.textContent=name;button.setAttribute('aria-label',name);renderStamp=name;}
  }
  function move(s,target){
    if(!s||s.k!==active||!valid())return;
    const pos=s.v.currentTime;
    if(target<=pos || !jump(s.v,target,{live:live(),exact:true}))return;
    undo={k:s.k,pos,until:Date.now()+10000};clearTimeout(timer);timer=setTimeout(draw,10100);draw();
  }
  function choice(text,action,disabled=false){
    const b=doc.createElement('button');b.type='button';b.className='btn btn-sm';b.textContent=text;b.disabled=disabled;
    b.onclick=e=>{e.stopPropagation();close();action?.();};list.append(b);
  }
  button.onclick=e=>{
    e.stopPropagation();const s=state();if(!s)return;
    if(undo && undo.k===s.k && Date.now()<=undo.until){jump(s.v,undo.pos,{live:live(),exact:true});undo=null;draw();return;}
    if(s.accepted){draw();return;}
    if(s.chapter!==null){move(s,s.chapter);return;}
    list.replaceChildren();const original=s.k;
    note.textContent=s.est!==null?'AniSkip: метка близкой по длине версии. В этой озвучке конец может отличаться.':'Точной отметки нет. Выбери, на сколько перемотать вперёд.';
    if(s.est!==null)choice('До ≈ '+ts(s.est),()=>{const t=state();if(t?.k===original && t.est===s.est)move(t,s.est);},s.est>(vodRange(s.v,live())?.[1]??0));
    const high=vodRange(s.v,live())?.[1]??s.v.currentTime;
    for(const step of [30,60,90])choice('+'+step+' с',()=>{const t=state();if(t?.k===original)move(t,Math.min(t.v.currentTime+step,t.v.duration));},Math.min(s.v.currentTime+step,s.v.duration)>high || s.v.currentTime>=high);
    choice('Закрыть');if(typeof dialog.showModal==='function')dialog.showModal();else dialog.setAttribute('open','');
  };
  const events=['loadedmetadata','durationchange','canplay','timeupdate','seeked','progress','emptied','fullscreenchange'];
  for(const n of events)scope.addEventListener(n,draw,true);
  dialog.addEventListener('click',e=>{if(e.target===dialog)close();});
  return {draw,rows:()=>ready()&&active===String(key())+'@'+Math.round((media()?.duration??0)*1000)?extra:[],
    stop(){closed=true;seq++;clearTimeout(timer);close();for(const n of events)scope.removeEventListener(n,draw,true);button.remove();dialog.remove();}};
}
