// Delay a single click until the second tap window closes. Native controls,
// Video.js and ArtPlayer controls retain their own event handling.
export function attachSeekGestures(target, options) {
  if (!target) return () => {};
  const host = options.host || target;
  const controls = 'button,input,a,select,textarea,iframe,[role=slider],.tap-seek,.direct-tools,.vjs-control-bar,.vjs-big-play-button,.vjs-menu,.vjs-modal-dialog,.art-bottom,.art-control,.art-settings,.art-contextmenus,.art-state,.site-player-tools,.art-progress,.art-notice';
  let down, last, timer, flashTimer, flash;
  const active = () => !options.enabled || options.enabled();
  function surface(e) {
    if (!active() || e.target.closest(controls)) return false;
    const video = target.querySelector('video');
    if (!video) return false;
    const rect = video.getBoundingClientRect();
    if (!rect.width || !rect.height || e.clientY < rect.top || e.clientY > rect.bottom) return false;
    if (video.controls && !video.closest('.video-js,.art-video-player') && e.clientY > rect.bottom-56) return false;
    return true;
  }
  function reset(){
    clearTimeout(timer);
    down = last = null;
  }
  function cancel(){
    // Отменённый жест (pointercancel, уход курсора, потеря захвата) не оставляет
    // «первый тап» для следующей пары: иначе поздний ±10 сработал бы после отмены.
    reset();
  }
  function start(e){
    if (e.isPrimary === false || e.button !== 0 || !surface(e)) return reset();
    const rect = target.querySelector('video').getBoundingClientRect();
    const fraction = (e.clientX-rect.left)/rect.width;
    down = {x:e.clientX,y:e.clientY,id:e.pointerId,kind:e.pointerType,
      zone:fraction < .35 ? -1 : fraction > .65 ? 1 : 0, at:performance.now()};
  }
  function move(e){
    if (down && Math.hypot(e.clientX-down.x,e.clientY-down.y)>14) reset();
  }
  function finish(e){
    move(e);
    const tap = down;
    down = null;
    if (!tap || tap.id!==e.pointerId || performance.now()-tap.at>330 || !surface(e)) { reset(); return; }
    if (last && tap.at-last.at<340 && tap.kind===last.kind && tap.zone===last.zone &&
        Math.hypot(tap.x-last.x,tap.y-last.y)<52) {
      reset();
      if (!tap.zone) return options.toggle();
      const delta=10*tap.zone;
      const duration=Number(options.duration?.() || target.querySelector('video').duration);
      const time=Number(options.getTime()) || 0;
      options.setTime(Math.max(0,Math.min(duration>0 ? duration : Infinity,time+delta)));
      if (!flash) {
        flash=document.createElement('div');
        flash.className='seek-flash';
        flash.setAttribute('role','status');
        host.append(flash);
      }
      flash.textContent=delta>0 ? '+10 с' : '−10 с';
      flash.classList.add('show');
      clearTimeout(flashTimer);
      flashTimer=setTimeout(()=>flash.classList.remove('show'),650);
    } else {
      clearTimeout(timer);
      last=tap;
      timer=setTimeout(()=>{
        last=null;
        if (active() && target.isConnected) {
          if(tap.kind==='touch' && options.touchSingle) options.touchSingle();
          else options.toggle();
        }
      },345);
    }
  }
  function block(e) {
    if (surface(e)) {e.preventDefault(); e.stopImmediatePropagation();}
  }
  const events={pointerdown:start,pointermove:move,pointerup:finish,pointercancel:cancel,
    pointerleave:e=>{ if (down) cancel(); },
    lostpointercapture:e=>{ if (down) cancel(); },
    click:block,dblclick:block,touchend:e=>{
      if(e.changedTouches.length && surface({target:e.target,clientY:e.changedTouches[0].clientY})){
        e.preventDefault();e.stopImmediatePropagation();
      }
    }};
  for(const [type,fn] of Object.entries(events))
    target.addEventListener(type,fn,{capture:true,passive:false});
  const detach=()=>{
    reset();
    clearTimeout(flashTimer);
    flash?.remove();
    for(const [type,fn] of Object.entries(events)) target.removeEventListener(type,fn,true);
  };
  detach.reset=reset;
  return detach;
}
