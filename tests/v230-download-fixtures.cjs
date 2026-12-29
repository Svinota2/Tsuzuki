'use strict';
// Run from repository root. Only localhost and generated, silent 64×64 video.
const {execFileSync:run}=require('node:child_process'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const http=require('node:http'),assert=require('node:assert/strict'),Module=require('node:module');
(async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'tsuzuki-media-fixture-'));let server;
 try{
  const mp=path.join(dir,'sample.mp4'),ts=path.join(dir,'sample.ts');
  run('ffmpeg',['-v','error','-f','lavfi','-i','color=c=teal:s=64x64:r=10:d=0.5','-an','-c:v','libx264','-pix_fmt','yuv420p',mp]);
  run('ffmpeg',['-v','error','-i',mp,'-map','0:v:0','-an','-c','copy','-f','mpegts',ts]);
  const m=await fs.readFile(mp),t=await fs.readFile(ts);const scrambled=Buffer.from(t);scrambled[3]|=0x80;
  const vod=(seg,flags='')=>'#EXTM3U\n'+flags+'#EXTINF:0.5,\n'+seg+'\n#EXT-X-ENDLIST\n';
  const map={'/sample.mp4':m,'/sample.ts':t,'/vod.m3u8':vod('sample.ts'),'/master.m3u8':'#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=200,RESOLUTION=1280x720\nvod.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=400,RESOLUTION=1920x1080\nno.m3u8\n','/key.m3u8':vod('sample.ts','#EXT-X-KEY:METHOD=AES-128,URI="blocked"\n'),'/other.m3u8':vod('https://other.invalid/private.ts'),'/live.m3u8':'#EXTM3U\n#EXTINF:0.5,\nsample.ts','/bad.m3u8':vod('nope.ts'),'/denied.m3u8':vod('forbidden.ts'),'/nope.ts':'<html/>','/nope.mp4':'<html>not an mp4</html>','/cut.mp4':m.subarray(0,m.length-1),'/header.mp4':m.subarray(0,12),'/empty.m3u8':vod('scrambled.ts'),'/scrambled.ts':scrambled,'/map.m3u8':vod('sample.ts','#EXT-X-MAP:URI="init"\n')};
  server=http.createServer((req,res)=>{const u=new URL(req.url,'http://127.0.0.1');const data=map[u.pathname];if(!data){res.writeHead(403);return res.end();}res.setHeader('content-length',Buffer.byteLength(data));if(Buffer.isBuffer(data)){res.write(data.subarray(0,3));setImmediate(()=>{res.write(data.subarray(3,189));setImmediate(()=>res.end(data.subarray(189)));});}else res.end(data);});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  let target,cancel=false,calls=0,progress=[],choice;
  const orig=Module._load;
  try{Module._load=function(spec,...args){if(spec==='electron')return{
    net:{fetch:(u,init)=>{const a=new URL(u);assert.equal(a.origin,'https://fixture.invalid');assert.equal(init.redirect,'error');assert.equal(init.credentials,'omit');calls++;return fetch('http://127.0.0.1:'+server.address().port+a.pathname,init);}},
    BrowserWindow:{getFocusedWindow:()=>({})},dialog:{showSaveDialog:async(w,o)=>(choice=o,{canceled:cancel,filePath:target})}};return orig.call(this,spec,...args);};
    var {downloadHls}=require('../tsuzuki-src/src/main/kodik-video.js');
  }finally{Module._load=orig;}
  async function save(file,ext){target=path.join(dir,'result.'+ext);return downloadHls({sender:{isDestroyed:()=>false,send:(_,p)=>progress.push(p)}},{url:'https://fixture.invalid/'+file,quality:'720p',suggested:'Пример',targetPath:'/ignored',downloadId:'fixture-download'});}
  for(const [file,ext,expected] of [['sample.mp4','mp4',m],['vod.m3u8','ts',t],['master.m3u8','ts',t]]){
   const result=await save(file,ext);assert(!result.canceled);assert.equal(result.bytes,expected.length);
   assert.deepEqual(await fs.readFile(target),expected);assert.equal(choice.filters[0].extensions[0],ext);
   const stream=run('ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=width,height','-of','json',target],{encoding:'utf8'});assert.equal(JSON.parse(stream).streams[0].width,64);
   assert.equal(progress.at(-1).phase,'done');assert.equal(progress.at(-1).downloadId,'fixture-download');
  }
  for(const file of ['key.m3u8','other.m3u8','live.m3u8','bad.m3u8','denied.m3u8','map.m3u8','nope.mp4','cut.mp4','header.mp4','empty.m3u8']){
   const ext=file.endsWith('.mp4')?'mp4':'ts';const out=path.join(dir,'result.'+ext);const before=await fs.readFile(out);progress=[];
   await assert.rejects(save(file,ext));assert.deepEqual(await fs.readFile(out),before);assert(!progress.some(x=>x.phase==='done'));assert(!(await fs.readdir(dir)).some(n=>n.startsWith('.tsuzuki-download-')));
  }
  cancel=true;const pre=calls;assert.deepEqual(await save('sample.mp4','mp4'),{canceled:true});assert.equal(calls,pre);
  // Same offline fixtures exercise the exact plain-Java transfer implementation used by Phone and TV.
  const j='tsuzuki-phone-src/app/src/main/java/local/tsuzuki/tv/EpisodeFile.java';
  const tv=j.replace('phone','tv');assert.deepEqual(await fs.readFile(j),await fs.readFile(tv));
  run('java',['--module','jdk.compiler/com.sun.tools.javac.Main','-d',dir,j,j.replace('EpisodeFile.java','PlayerSourceChoice.java'),'tests/EpisodeFileFixtures.java']);
  const cp=require('node:child_process').spawn('java',['-cp',dir,'local.tsuzuki.tv.EpisodeFileFixtures',String(server.address().port),mp,ts],{stdio:'inherit'});
  assert.equal(await new Promise(resolve=>cp.on('exit',resolve)),0);
  console.log('PASS desktop IPC save dialog: generated MP4/MPEG-TS HLS and master match bytes + ffprobe; atomic failure, denied/corrupt/encrypted/live/foreign/unsupported and cancel.');
 }finally{server?.closeAllConnections();server?.close();await fs.rm(dir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
