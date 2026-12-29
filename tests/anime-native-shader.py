"""Execute the exact Android Media3 GLES20 shader assets under software WebGL.
No real media or Android device required. Checks same-frame split, anti-ringing,
flat-area denoise and fallback. Requires Chromium and Python Playwright."""
import os
import shutil
from pathlib import Path
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[1]
a = root/'tsuzuki-phone-src/app/src/main/assets'
b = root/'tsuzuki-tv-src/app/src/main/assets'
for name in ('anime-boost.vert','anime-boost.frag'):
    assert (a/name).read_bytes() == (b/name).read_bytes()
with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_BIN') or shutil.which('chromium'),
        args=['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader'])
    page=browser.new_page()
    result=page.evaluate("""({vs,fs})=>{
    const c=document.createElement('canvas');c.width=128;c.height=64;
    const gl=c.getContext('webgl',{preserveDrawingBuffer:true,antialias:false});if(!gl)throw Error('WebGL missing');
    const shader=(type,source)=>{let s=gl.createShader(type);gl.shaderSource(s,source);gl.compileShader(s);
      if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(s));return s;};
    const p=gl.createProgram();gl.attachShader(p,shader(gl.VERTEX_SHADER,vs));gl.attachShader(p,shader(gl.FRAGMENT_SHADER,fs));
    gl.linkProgram(p);if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(p));gl.useProgram(p);
    let b=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,b);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1,1,1]),gl.STATIC_DRAW);
    let apos=gl.getAttribLocation(p,'aPos');gl.enableVertexAttribArray(apos);gl.vertexAttribPointer(apos,2,gl.FLOAT,false,0,0);
    const iw=32,ih=16,tex=gl.createTexture();gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,tex);
    for(const k of [gl.TEXTURE_MIN_FILTER,gl.TEXTURE_MAG_FILTER])gl.texParameteri(gl.TEXTURE_2D,k,gl.NEAREST);
    for(const k of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T])gl.texParameteri(gl.TEXTURE_2D,k,gl.CLAMP_TO_EDGE);
    const u=n=>gl.getUniformLocation(p,n),f=(name,val)=>gl.uniform1f(u(name),val);
    gl.uniform1i(u('uTexture'),0);gl.uniform2f(u('uSize'),iw,ih);f('uDivider',2/c.width);
    let seed=12345;const rnd=()=>{seed=(1103515245*seed+12345)>>>0;return ((seed>>>16)&255)/255};
    let frame=new Uint8Array(iw*ih*4);
    // Flat noisy regions with a single sharp luminance step. No protected media.
    for(let y=0;y<ih;y++)for(let x=0;x<iw;x++){
      const level=(x<16?70:180)+Math.round((rnd()-.5)*18);
      const i=4*(y*iw+x);frame.set([level,level,level,255],i);
    }
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,iw,ih,0,gl.RGBA,gl.UNSIGNED_BYTE,frame);
    const draw=(mode,split,bypass,lite=0)=>{
      f('uMode',mode);f('uSplit',split);f('uBypass',bypass);f('uLite',lite);
      gl.viewport(0,0,c.width,c.height);gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
      const a=new Uint8Array(c.width*c.height*4);gl.readPixels(0,0,c.width,c.height,gl.RGBA,gl.UNSIGNED_BYTE,a);
      if(gl.getError()!==gl.NO_ERROR)throw Error('GL error');return a;
    };
    const px=(a,x,y)=>a[(y*c.width+x)*4];
    const equal=(a,b)=>a.every((v,i)=>v===b[i]);
    let original=draw(3,1,0),anime=draw(3,0,0),split=draw(3,.5,0),lite=draw(3,0,0,1);
    let leftMismatch=0,rightMismatch=0,different=0;
    for(let y=0;y<c.height;y++)for(let x=0;x<c.width;x++){
      if(x<64 && px(split,x,y)!==px(original,x,y))leftMismatch++;
      if(x>=66 && px(split,x,y)!==px(anime,x,y))rightMismatch++;
      if(px(original,x,y)!==px(anime,x,y))different++;
    }
    let noise=(a)=>{let sum=0,n=0;for(let y=8;y<56;y++)for(let x=8;x<56;x++){
      const q=px(a,x,y)-70;sum+=q*q;n++;}return Math.sqrt(sum/n);};
    let low=255,high=0;for(let y=0;y<64;y++)for(let x=58;x<70;x++){low=Math.min(low,px(anime,x,y));high=Math.max(high,px(anime,x,y));}
    let origLow=255,origHigh=0;for(let i=0;i<frame.length;i+=4){origLow=Math.min(origLow,frame[i]);origHigh=Math.max(origHigh,frame[i]);}
    return {leftMismatch,rightMismatch,different,originalNoise:noise(original),animeNoise:noise(anime),liteNoise:noise(lite),
      antiRinging:low>=origLow&&high<=origHigh,bypass:equal(original,draw(3,.5,1)),sourceStepsPreserved:Math.abs(px(anime,50,30)-px(anime,80,30))>95,
      otherModes:[1,2].every(m=>equal(original,draw(m,1,0))&&!equal(draw(m,0,0),original))};
    }""", {'vs':(a/'anime-boost.vert').read_text(),'fs':(a/'anime-boost.frag').read_text()})
    print(result)
    assert result['leftMismatch']==0 and result['rightMismatch']==0 and result['different']>500
    assert result['animeNoise'] < result['originalNoise']*.94 and result['liteNoise'] < result['originalNoise']*.97
    assert all(result[key] for key in ('antiRinging','bypass','sourceStepsPreserved','otherModes'))
    print('PASS: actual Android GLES20 shader, split both sides same source, denoise, clamped contours and bypass')
    browser.close()
