// Local, spatial reconstruction only. No model, network, readback or secondary video.
// Keep original media element (including UA/text-track controls) above the canvas.
(() => {
  'use strict';
  const KEY = 'tsuzuki:upscale:v1', MODES = ['off', 'auto', 'clear', 'anime'];
  const BUDGET = [1, .72, .50, .35];
  const VS = 'attribute vec2 p;varying vec2 uv;void main(){uv=p*.5+.5;gl_Position=vec4(p,0.,1.);}';
  // Anime Boost pass 1: smooth small local compression/color noise, not true edges.
  // Differences greater than ~18/255 get zero weight; the center stays dominant.
  // On slower GPUs skip the four diagonal samples, then decrease output size.
  const FILTER = `precision highp float;
  uniform sampler2D pic; uniform vec2 size; uniform float light; varying vec2 uv;
  float luma(vec3 x){return dot(x,vec3(.2126,.7152,.0722));}
  void addSample(vec3 c,vec2 offset,float spatial,inout vec3 sum,inout float total){
    vec3 n=texture2D(pic,uv+offset/size).rgb,d=abs(n-c);
    float delta=max(abs(luma(n)-luma(c)),max(d.r,max(d.g,d.b))*.90);
    float w=spatial*(1.-smoothstep(.018,.070,delta));
    sum+=w*n;total+=w;
  }
  void main(){
    vec3 c=texture2D(pic,uv).rgb,sum=c*3.;float total=3.;
    addSample(c,vec2(1.,0.),1.,sum,total);addSample(c,vec2(-1.,0.),1.,sum,total);
    addSample(c,vec2(0.,1.),1.,sum,total);addSample(c,vec2(0.,-1.),1.,sum,total);
    if(light<.5){
      addSample(c,vec2(1.,1.),.65,sum,total);addSample(c,vec2(-1.,1.),.65,sum,total);
      addSample(c,vec2(1.,-1.),.65,sum,total);addSample(c,vec2(-1.,-1.),.65,sum,total);
      addSample(c,vec2(3.,0.),.65,sum,total);addSample(c,vec2(-3.,0.),.65,sum,total);
      addSample(c,vec2(0.,3.),.65,sum,total);addSample(c,vec2(0.,-3.),.65,sum,total);
    }
    gl_FragColor=vec4(mix(c,sum/total,.85),1.);
  }`;
  // Pass 2: separable Keys-family cubic reconstruction. The original half of
  // A/B is bilinear from the SAME uploaded decoded frame. Clamp reconstruction
  // to the four surrounding texels to prevent overshoot/bright or dark halos.
  const FS = `precision highp float;
  uniform sampler2D pic,original; uniform vec2 size;
  uniform float sharp,anime,split,light; varying vec2 uv;
  vec4 weights(float t){
    float a=mix(-0.5,-0.75,sharp), t2=t*t,t3=t2*t;
    return vec4(a*(t3-2.*t2+t), (a+2.)*t3-(a+3.)*t2+1.,
               -(a+2.)*t3+(2.*a+3.)*t2-a*t, a*(t2-t3));
  }
  vec3 bilinear(sampler2D source,vec2 base,vec2 f){
    vec3 a=texture2D(source,base/size).rgb,
    b=texture2D(source,(base+vec2(1.,0.))/size).rgb,
    c=texture2D(source,(base+vec2(0.,1.))/size).rgb,
    d=texture2D(source,(base+vec2(1.,1.))/size).rgb;
    return mix(mix(a,b,f.x),mix(c,d,f.x),f.y);
  }

  float Y(vec3 v){return dot(v,vec3(.2126,.7152,.0722));}
  vec3 shoulder(vec3 c,vec3 l,vec3 r,vec3 n,vec3 s){
    vec3 mn=min(c,min(min(l,r),min(n,s))), mx=max(c,max(max(l,r),max(n,s)));
    float contrast=max(max(mx.r-mn.r,mx.g-mn.g),mx.b-mn.b);
    float residual=Y(c-(l+r+n+s)*.25);
    float delta=clamp(residual*.95,-.072,.072)*smoothstep(.055,.245,contrast);
    return clamp(c+vec3(delta),mn,mx);
  }
  // Reconstruct along the lower-contrast diagonal, rather than averaging
  // across a sloping ink line. The decision is continuous and local. The
  // saddle guard prevents inventing connectivity in checkerboard textures.
  vec3 diagonal(vec3 tl,vec3 tr,vec3 bl,vec3 br,vec2 t,vec3 cubicColor){
    float mainD=length(tl-br), otherD=length(tr-bl);
    float strength=smoothstep(.04,.40,abs(mainD-otherD))*(1.-smoothstep(.10,.52,min(mainD,otherD)));
    vec3 alongMain=tl*(1.-max(t.x,t.y))+br*min(t.x,t.y)+tr*max(t.x-t.y,0.)+bl*max(t.y-t.x,0.);
    float z=t.x+t.y;
    vec3 alongOther=tl*max(1.-z,0.)+br*max(z-1.,0.)+tr*min(t.x,1.-t.y)+bl*min(t.y,1.-t.x);
    return mix(cubicColor,mainD<otherD?alongMain:alongOther,strength*.76);
  }
  void main(){
    vec2 pos=uv*size-0.5, f=fract(pos), base=floor(pos)+0.5;
    if(uv.x<split){gl_FragColor=vec4(bilinear(original,base,f),1.);return;}
    vec4 wx=weights(f.x), wy=weights(f.y);
    vec3 outc=vec3(0.), lo=vec3(1.), hi=vec3(0.);
    for(int y=0;y<4;y++)for(int x=0;x<4;x++){
      vec3 s=texture2D(pic,(base+vec2(float(x-1),float(y-1)))/size).rgb;
      outc+=s*wx[x]*wy[y];
      if(x>=1&&x<=2&&y>=1&&y<=2){lo=min(lo,s);hi=max(hi,s);}
    }
    if(anime>.5){
      vec2 q=1./size, p=base/size;
      vec3 tl=texture2D(pic,p).rgb,tr=texture2D(pic,p+vec2(q.x,0.)).rgb,
           bl=texture2D(pic,p+vec2(0.,q.y)).rgb,br=texture2D(pic,p+q).rgb;
      vec3 lin=mix(mix(tl,tr,f.x),mix(bl,br,f.x),f.y),range=hi-lo;
      float edge=smoothstep(.04,.18,max(range.r,max(range.g,range.b)));
      // In smooth areas stay close to bilinear; recover clean contours near
      // genuine sharp edges. Range clamp remains the last step (anti-ringing).
      outc=diagonal(tl,tr,bl,br,f,lin+(outc-lin)*mix(.55,1.22,edge));
      if(light<.5){
        vec3 a=shoulder(tl,texture2D(pic,p-vec2(q.x,0.)).rgb,tr,texture2D(pic,p-vec2(0.,q.y)).rgb,bl);
        vec3 b=shoulder(tr,tl,texture2D(pic,p+vec2(2.*q.x,0.)).rgb,texture2D(pic,p+vec2(q.x,-q.y)).rgb,br);
        vec3 c=shoulder(bl,texture2D(pic,p+vec2(-q.x,q.y)).rgb,br,tl,texture2D(pic,p+vec2(0.,2.*q.y)).rgb);
        vec3 d=shoulder(br,bl,texture2D(pic,p+vec2(2.*q.x,q.y)).rgb,tr,texture2D(pic,p+vec2(q.x,2.*q.y)).rgb);
        outc+=mix(mix(a,b,f.x),mix(c,d,f.x),f.y)-lin;
        lo=min(lo,min(min(a,b),min(c,d)));hi=max(hi,max(max(a,b),max(c,d)));
      }
    }
    gl_FragColor=vec4(clamp(outc,lo,hi),1.);
  }`;
  function pipeline(canvas) {
    const gl=canvas.getContext('webgl',{alpha:false,antialias:false,depth:false,stencil:false,
      powerPreference:'low-power',preserveDrawingBuffer:false});
    if(!gl) throw Error('GPU недоступен');
    function shader(type,src){
      const s=gl.createShader(type);gl.shaderSource(s,src);gl.compileShader(s);
      if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw Error('Шейдер недоступен');
      return s;
    }
    function makeProgram(source,names){
      const vs=shader(gl.VERTEX_SHADER,VS),fs=shader(gl.FRAGMENT_SHADER,source);
      const program=gl.createProgram();gl.attachShader(program,vs);gl.attachShader(program,fs);
      gl.linkProgram(program);gl.deleteShader(vs);gl.deleteShader(fs);
      if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error('Шейдер недоступен');
      return {program,attr:gl.getAttribLocation(program,'p'),
        ...Object.fromEntries(names.map(name=>[name,gl.getUniformLocation(program,name)]))};
    }
    function texture(){
      const tex=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,tex);
      for(const [key,val] of [[gl.TEXTURE_MIN_FILTER,gl.NEAREST],[gl.TEXTURE_MAG_FILTER,gl.NEAREST],
        [gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE],[gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE]])gl.texParameteri(gl.TEXTURE_2D,key,val);
      return tex;
    }
    try {
      const main=makeProgram(FS,['pic','original','size','sharp','anime','split','light']);
      let filter=null, filtered=null, fb=null, fw=0,fh=0;
      const buf=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,buf);
      gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),gl.STATIC_DRAW);
      gl.activeTexture(gl.TEXTURE0);const original=texture();
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true);
      const max=gl.getParameter(gl.MAX_TEXTURE_SIZE);
      function use(p){
        gl.useProgram(p.program);gl.enableVertexAttribArray(p.attr);
        gl.vertexAttribPointer(p.attr,2,gl.FLOAT,false,0,0);
      }
      function denoise(w,h,tier){
        if(!filter){filter=makeProgram(FILTER,['pic','size','light']);filtered=texture();fb=gl.createFramebuffer();}
        gl.bindTexture(gl.TEXTURE_2D,filtered);gl.bindFramebuffer(gl.FRAMEBUFFER,fb);
        if(fw!==w||fh!==h){
          gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,w,h,0,gl.RGBA,gl.UNSIGNED_BYTE,null);
          gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,filtered,0);
          if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)throw Error('Промежуточный кадр недоступен');
          fw=w;fh=h;
        }
        use(filter);gl.viewport(0,0,w,h);gl.bindTexture(gl.TEXTURE_2D,original);
        gl.uniform1i(filter.pic,0);gl.uniform2f(filter.size,w,h);gl.uniform1f(filter.light,tier>=2?1:0);
        gl.drawArrays(gl.TRIANGLES,0,3);gl.bindFramebuffer(gl.FRAMEBUFFER,null);
      }
      return {
        draw(v,w,h,mode,split,tier){
          const vw=v.videoWidth,vh=v.videoHeight,anime=mode==='anime';
          if(vw>max||vh>max||w>max||h>max)throw Error('Размер недоступен');
          if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}
          gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,original);
          // One upload, one decoder, even during live A/B.
          gl.texImage2D(gl.TEXTURE_2D,0,gl.RGB,gl.RGB,gl.UNSIGNED_BYTE,v);
          if(anime)denoise(vw,vh,tier);
          gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.viewport(0,0,w,h);
          use(main);
          gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_2D,original);
          gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,anime?filtered:original);
          gl.uniform1i(main.pic,0);gl.uniform1i(main.original,1);
          gl.uniform2f(main.size,vw,vh);gl.uniform1f(main.sharp,mode==='clear'?1:(anime?.55:0));
          gl.uniform1f(main.light,tier>=2?1:0);gl.uniform1f(main.anime,anime?1:0);gl.uniform1f(main.split,split);
          gl.drawArrays(gl.TRIANGLES,0,3);
        },
        check(){return !gl.isContextLost()&&gl.getError()===gl.NO_ERROR;},
        close(){
          gl.deleteTexture(original);if(filtered)gl.deleteTexture(filtered);if(fb)gl.deleteFramebuffer(fb);
          if(filter)gl.deleteProgram(filter.program);gl.deleteBuffer(buf);gl.deleteProgram(main.program);
          gl.getExtension('WEBGL_lose_context')?.loseContext();
        }
      };
    } catch(e){gl.getExtension('WEBGL_lose_context')?.loseContext();throw e;}
  }
  function attach({video:v,tools,mobile=false}={}) {
    if(!v||!tools)return ()=>{};
    const ui=document.createElement('span');ui.className='ts-quality ts-upscale-option';
    const select=document.createElement('select');select.className='select';select.setAttribute('aria-label','Улучшение изображения');
    ['Выкл.','Авто','Чётче','Anime Boost'].forEach((name,i)=>select.add(new Option(name,MODES[i])));
    select.title='Anime Boost: чистые заливки и чёткие линии, даже в маленьком окне. При увеличении кадр пересчитывается под экран. Локальная обработка на GPU.';
    const status=document.createElement('small');status.setAttribute('role','status');status.className='faint';
    const compare=document.createElement('button');compare.type='button';compare.className='btn ts-upscale-compare';
    compare.textContent='A/B';compare.title='Сравнить оригинал и обработку одного кадра';compare.setAttribute('aria-label',compare.title);
    compare.setAttribute('aria-pressed','false');compare.disabled=true;
    const range=document.createElement('input');range.type='range';range.min='0';range.max='100';range.step='1';
    range.value='50';range.className='ts-upscale-split';range.hidden=true;
    range.setAttribute('aria-label','Граница сравнения: оригинал слева, обработка справа');
    ui.append('Изображение ',select,compare,range,status);tools.append(ui);
    let mode='off';try {const saved=localStorage.getItem(KEY);if(MODES.includes(saved))mode=saved;} catch {}
    select.value=mode;
    let closed=false,canvas=null,gpu=null,pending=null,af=null,uiAf=null,blocked='',encrypted=!!v.mediaKeys,
        parent=null,dims=null,dirty=true,checked=false,checkedAt=0,stats=null,
        tier=0,slowWindows=0,goodWindows=0,lastAdjustment=0,presented=0,callbacks=0,
        comparing=false,overlay=null,line=null,handle=null,leftLabel=null,rightLabel=null,split=.5,drag=null;
    const ac=new AbortController(),listen=(el,ev,fn)=>el?.addEventListener(ev,fn,{signal:ac.signal});
    const message=s=>{if(status.textContent!==s)status.textContent=s;};
    function cancel(){
      if(pending!==null){v.cancelVideoFrameCallback?.(pending);pending=null;}
      if(af!==null){cancelAnimationFrame(af);af=null;}
      if(uiAf!==null){cancelAnimationFrame(uiAf);uiAf=null;}
    }
    function syncCompare(enabled){
      compare.disabled=!enabled;
      compare.setAttribute('aria-pressed',String(enabled&&comparing));
      range.hidden=!enabled||!comparing;
      if(!enabled){comparing=false;split=.5;range.value='50';drag=null;}
      if(overlay)overlay.hidden=!enabled||!comparing;
    }
    function hide(){if(canvas)canvas.hidden=true;v.classList.remove('ts-upscaled-video');syncCompare(false);}
    function release(){
      cancel();hide();canvas?.remove();overlay?.remove();overlay=line=handle=leftLabel=rightLabel=null;
      const old=gpu;gpu=null;canvas=null;old?.close();
      if(parent){parent.classList.remove('ts-upscale-anchor');parent=null;}
      checked=false;resetStats();
    }
    function resetStats(){stats=null;slowWindows=goodWindows=callbacks=presented=0;lastAdjustment=performance.now();}
    function resetPower(){tier=0;resetStats();}
    function stop(why,remember=false){if(remember)blocked=why;release();message(why);}
    function schedule(){
      if(v.paused||v.ended||closed||pending!==null||af!==null)return;
      if(typeof v.requestVideoFrameCallback==='function'){
        pending=v.requestVideoFrameCallback((now,meta)=>{pending=null;callbacks++;presented=meta?.presentedFrames||0;paint();});
      }else{
        const t=v.currentTime;
        function tick(){af=null;if(v.currentTime!==t)paint();else if(!v.paused&&!v.ended)af=requestAnimationFrame(tick);}
        af=requestAnimationFrame(tick);
      }
    }
    function geometry(){
      const host=v.parentElement,r=v.getBoundingClientRect(),hr=host.getBoundingClientRect();
      const f=Math.min(r.width/v.videoWidth,r.height/v.videoHeight);
      const width=v.videoWidth*f,height=v.videoHeight*f,dpr=window.devicePixelRatio||1;
      const limit=mode==='auto'?2073600:(mobile?3686400:8294400),pixels=v.videoWidth*v.videoHeight;
      if(f<=0||!Number.isFinite(f)||pixels>limit)return null;
      let scale=Math.min(f*dpr,Math.sqrt(limit/pixels),4)*Math.sqrt(BUDGET[tier]);
      // Anime filtering is useful at 1:1 too, never downsample the decoded
      // source just to do it. At a reduced budget preserve native pixels.
      if(mode==='anime')scale=Math.max(1,scale);
      else if(!(scale>1.025))return null;
      const w=Math.min(Math.round(v.videoWidth*scale),v.videoWidth*4),
            h=Math.min(Math.round(v.videoHeight*scale),v.videoHeight*4);
      return {x:r.left-hr.left-host.clientLeft+host.scrollLeft+(r.width-width)/2,
        y:r.top-hr.top-host.clientTop+host.scrollTop+(r.height-height)/2,width,height,w,h};
    }
    function adapt(now){
      const q=v.getVideoPlaybackQuality?.();
      if(v.paused||v.seeking){resetStats();return true;}
      const next={n:q?.totalVideoFrames||0,d:q?.droppedVideoFrames||0,callbacks,presented};
      if(stats){
        const n=next.n-stats.n, missed=next.presented-stats.presented, handled=next.callbacks-stats.callbacks;
        // Count callbacks missed by the render/compositor as well as native
        // decoder drops; two consecutive >15% windows before reducing power.
        const usable=n>=15||missed>=15;
        if(usable){
          const slow=(n>=15&&(next.d-stats.d)/n>.15)||(missed>=15&&1-handled/missed>.15);
          if(slow){slowWindows++;goodWindows=0;}else{slowWindows=0;goodWindows++;}
          if(slowWindows>=2){
            if(tier===BUDGET.length-1)return false;
            tier++;slowWindows=goodWindows=0;lastAdjustment=now;dirty=true;
          }else if(goodWindows>=6&&tier>0&&now-lastAdjustment>=12000){
            tier--;slowWindows=goodWindows=0;lastAdjustment=now;dirty=true;
          }
        }
      }
      stats=next;return true;
    }
    function queuePaint(){
      if(uiAf!==null||closed)return;
      uiAf=requestAnimationFrame(()=>{uiAf=null;paint();});
    }
    function setSplit(p){
      split=Math.max(0,Math.min(1,p));range.value=String(Math.round(split*100));
      range.setAttribute('aria-valuetext',`Оригинал ${range.value}%, обработка ${100-Number(range.value)}%`);
      queuePaint();
    }
    function createOverlay(){
      overlay=document.createElement('div');overlay.className='ts-upscale-divider';overlay.hidden=true;
      overlay.setAttribute('aria-hidden','true');
      line=document.createElement('span');line.className='ts-upscale-line';
      leftLabel=document.createElement('span');leftLabel.className='ts-upscale-badge ts-upscale-before';
      leftLabel.textContent='Оригинал';rightLabel=document.createElement('span');
      rightLabel.className='ts-upscale-badge ts-upscale-after';rightLabel.textContent='Обработка';
      handle=document.createElement('span');handle.className='ts-upscale-handle';handle.textContent='↔';
      overlay.append(line,leftLabel,rightLabel,handle);parent.append(overlay);
      // Only the small grab handle captures pointer input. The video control
      // surface, captions, episode actions and seeking remain interactive.
      handle.addEventListener('pointerdown',e=>{
        if(e.button!==0||!comparing||drag!==null)return;
        e.preventDefault();e.stopPropagation();drag=e.pointerId;handle.setPointerCapture(drag);
      });
      handle.addEventListener('pointermove',e=>{
        if(drag!==e.pointerId||!overlay)return;
        const r=overlay.getBoundingClientRect();setSplit((e.clientX-r.left)/r.width);
        e.preventDefault();e.stopPropagation();
      });
      for(const ev of ['pointerup','pointercancel','lostpointercapture'])handle.addEventListener(ev,e=>{
        if(drag===e.pointerId){drag=null;e.stopPropagation();}
      });
      handle.addEventListener('click',e=>{e.preventDefault();e.stopPropagation();});
      handle.addEventListener('dblclick',e=>e.stopPropagation());
    }
    function paint(){
      if(closed)return;
      if(mode==='off')return stop('');
      if(blocked)return stop(blocked);
      if(v.mediaKeys||encrypted)return stop('Оригинал: защищённое видео');
      if(!v.parentElement||v.readyState<2||!v.videoWidth||!v.videoHeight)return stop('Ожидание кадра');
      if(v.error||v.ended)return stop('Оригинал');
      if(document.hidden||document.pictureInPictureElement===v||document.fullscreenElement===v||
         (mobile&&document.documentElement.classList.contains('ts-inline-pip')))return stop('Оригинал в системном плеере');
      if(!v.requestVideoFrameCallback && !window.requestAnimationFrame)return stop('Оригинал: устройство не поддерживается',true);
      if(dirty||!dims){dims=geometry();dirty=false;}
      if(!dims){
        if(mode==='anime')return stop(v.videoWidth*v.videoHeight>(mobile?3686400:8294400)?'Оригинал: кадр превышает бюджет устройства':'Ожидание видимого кадра');
        return stop(tier?'Оригинал: не хватает скорости':'Оригинал: увеличивать не нужно',tier>0);
      }
      try{
        const first=!gpu;
        if(first){
          parent=v.parentElement;
          if(getComputedStyle(parent).position==='static')parent.classList.add('ts-upscale-anchor');
          canvas=document.createElement('canvas');canvas.className='ts-upscale-layer';canvas.hidden=true;canvas.setAttribute('aria-hidden','true');
          const mine=canvas;canvas.addEventListener('webglcontextlost',()=>{if(!closed&&mine===canvas)stop('Оригинал: GPU недоступен',true);},{once:true});
          parent.insertBefore(canvas,v);gpu=pipeline(canvas);createOverlay();
        }
        const {x,y,width,height,w,h}=dims;
        if(first||canvas.width!==w||canvas.height!==h||canvas.dataset.layout!==[x,y,width,height].join()){
          canvas.dataset.layout=[x,y,width,height].join();
          const style={left:x+'px',top:y+'px',width:width+'px',height:height+'px'};
          Object.assign(canvas.style,style);Object.assign(overlay.style,style);
        }
        gpu.draw(v,w,h,mode,comparing?split:0,tier);
        const now=performance.now();
        if(!checked||now-checkedAt>2000){
          if(!gpu.check())throw Error('GPU не вывел кадр');
          checked=true;checkedAt=now;
          if(!adapt(now))return stop('Оригинал: не хватает скорости',true);
        }
        canvas.hidden=false;v.classList.add('ts-upscaled-video');syncCompare(true);
        overlay.style.setProperty('--split',split*100+'%');
        leftLabel.hidden=split<.22;rightLabel.hidden=split>.78;
        rightLabel.textContent=mode==='anime'?'Anime Boost':'Обработка';
        const scaled=w>v.videoWidth||h>v.videoHeight;
        const text=mode==='anime'&&!scaled ? 'Улучшение без увеличения · '+w+'×'+h : v.videoWidth+'×'+v.videoHeight+' → '+w+'×'+h;
        message(text+(tier?' · снижена нагрузка':mode==='anime'?' · GPU, не ИИ':''));
        schedule();
      }catch(e){stop(e?.name==='SecurityError'?'Оригинал: источник не разрешает обработку':'Оригинал: GPU недоступен',true);}
    }
    function refresh(){dirty=true;cancel();paint();}
    function reset(){blocked='';encrypted=!!v.mediaKeys;dims=null;dirty=true;release();resetPower();if(mode!=='off')message('Ожидание кадра');}
    listen(select,'change',()=>{mode=select.value;try{localStorage.setItem(KEY,mode);}catch{}blocked='';release();resetPower();refresh();});
    listen(window,'tsuzuki:picturechange',()=>{try{const next=localStorage.getItem(KEY);if(MODES.includes(next)&&next!==mode){select.value=next;select.dispatchEvent(new Event('change'));}}catch{}});
    listen(compare,'click',()=>{if(compare.disabled)return;comparing=!comparing;syncCompare(true);if(comparing)setSplit(.5);else queuePaint();});
    listen(range,'input',()=>{setSplit(Number(range.value)/100);});
    listen(range,'keydown',e=>e.stopPropagation());
    for(const ev of ['loadeddata','resize','seeked','playing','pause','enterpictureinpicture','leavepictureinpicture','ended','error'])listen(v,ev,refresh);
    // A seek/pause is not a GPU performance fault.
    for(const ev of ['seeking','pause','playing','ratechange'])listen(v,ev,resetStats);
    listen(v,'emptied',reset);listen(v,'loadstart',reset);listen(v,'encrypted',()=>{encrypted=true;refresh();});
    for(const ev of ['visibilitychange','fullscreenchange'])listen(document,ev,refresh);
    listen(window,'resize',refresh);
    if(mobile)listen(window,'tsuzuki-inline-pip-layout',refresh);
    const ro=typeof ResizeObserver==='function'?new ResizeObserver(refresh):null;ro?.observe(v);
    refresh();
    return ()=>{if(closed)return;closed=true;ac.abort();ro?.disconnect();release();ui.remove();};
  }
  window.TsuzukiUpscale=Object.freeze({attach});
})();
