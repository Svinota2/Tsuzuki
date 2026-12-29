'use strict';
// Store explicitly supplied plain media only. Never decrypt protected HLS,
// parse provider pages, copy credentials, or retry a denied request.
const fs=require('node:fs/promises'),path=require('node:path');
const MAX=4*1024**3, MAX_LIST=512*1024;
function safeUrl(link,base) {
  const u=new URL(link,base);
  if(u.protocol!=='https:'||u.username||u.password||(base && u.origin!==new URL(base).origin))
    throw Error('Для загрузки нужна прямая HTTPS-ссылка с того же сервера');
  return u.href;
}
async function request(fetcher,url) {
  const response=await fetcher(url,{credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(240000)});
  if(response.status!==200||!response.body)throw Error('Источник не отдал файл (HTTP '+response.status+')');
  return response;
}
async function consume(response,limit,write) {
  if(Number(response.headers.get('content-length'))>limit)throw Error('Файл слишком большой');
  const reader=response.body.getReader();let n=0,finished=false;
  try {for(;;){const {value,done}=await reader.read();if(done){finished=true;break;}
    n+=value.length;if(n>limit)throw Error('Превышен размер файла');await write(Buffer.from(value));}}
  finally {if(!finished)await reader.cancel().catch(()=>{});reader.releaseLock();}
  const len=response.headers.get('content-length');
  if(!n || (len && !response.headers.get('content-encoding') && Number(len)!==n))throw Error('Загрузка оборвалась');
  return n;
}
async function playlist(fetcher,url,height,depth=0){
  const rr=await request(fetcher,url),parts=[];await consume(rr,MAX_LIST,b=>parts.push(b));
  const lines=Buffer.concat(parts).toString('utf8').trim().split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
  if(lines[0]!=='#EXTM3U')throw Error('Источник не вернул HLS-плейлист');
  if(lines.some(l=>/^#EXT-X-(?:KEY|SESSION-KEY):/.test(l)&&!/^#EXT-X-KEY:METHOD=NONE$/.test(l)))throw Error('Защищённый поток: сохранение недоступно');
  if(lines.some(l=>/^#EXT-X-(?:MAP:|BYTERANGE:|I-FRAME|MEDIA:|DISCONTINUITY|GAP|PART:|SKIP:)/.test(l)))throw Error('Это оформление HLS не поддерживает сохранение; выбери прямой MP4');
  const variants=[];
  for(let i=0;i<lines.length;i++)if(lines[i].startsWith('#EXT-X-STREAM-INF:')){
    const next=lines[i+1];if(!next||next[0]==='#')throw Error('Неполная ссылка на качество');
    variants.push({h:Number((/RESOLUTION=\d+x(\d+)/i.exec(lines[i])||[])[1])||0, url:safeUrl(next,url)});
  }
  if(variants.length){
    if(depth>0)throw Error('Вложенный плейлист не поддерживается');
    variants.sort((a,b)=>a.h-b.h);return playlist(fetcher,(variants.filter(x=>x.h<=height).at(-1)||variants[0]).url,height,depth+1);
  }
  if(!lines.includes('#EXT-X-ENDLIST'))throw Error('Прямой эфир нельзя сохранить как серию');
  const uris=lines.filter(x=>x[0]!=='#').map(x=>safeUrl(x,url));
  if(!uris.length||uris.length>4000||lines.filter(x=>x.startsWith('#EXTINF:')).length!==uris.length)throw Error('Неполный плейлист серии');
  return uris;
}
function fileKind(url){
  const link=safeUrl(url);return /\.mp4$/i.test(new URL(link).pathname)?'mp4':'ts';
}
// A valid magic header alone is not a complete media file. Check the streamed
// container structure without decoding any content or touching encryption keys.
class MediaGate{
  constructor(kind){this.kind=kind;this.header=Buffer.alloc(16);this.have=0;this.need=8;this.offset=0;this.left=0;this.moov=false;this.mdat=false;this.boxes=0;this.toEnd=false;this.tail=0;}
  add(chunk){
    if(this.kind==='ts'){
      for(let j=0;j<chunk.length;){
        const i=this.offset%188;
        if(i>=4){const n=Math.min(chunk.length-j,188-i);j+=n;this.offset+=n;continue;}
        const byte=chunk[j++];this.offset++;
        if((i===0&&byte!==0x47)||(i===1&&(byte&0x80))||(i===3&&((byte&0xc0)||!(byte&0x30))))throw Error('Повреждённый или защищённый MPEG-TS пакет');
      }
      return;
    }
    let i=0;
    while(i<chunk.length){
      if(this.toEnd){this.tail+=chunk.length-i;return;}
      if(this.left){const n=Math.min(this.left,chunk.length-i);this.left-=n;i+=n;continue;}
      const n=Math.min(this.need-this.have,chunk.length-i);chunk.copy(this.header,this.have,i,i+n);this.have+=n;i+=n;
      if(this.have<this.need)continue;
      let size=this.header.readUInt32BE(0),type=this.header.toString('ascii',4,8);
      if(size===1&&this.need===8){this.need=16;continue;}
      if(this.need===16){const wide=this.header.readBigUInt64BE(8);if(wide>BigInt(MAX))throw Error('Недопустимый размер MP4');size=Number(wide);}
      if(this.boxes++===0&&type!=='ftyp')throw Error('Источник не вернул MP4');
      if(!size){
        if(type!=='mdat'||this.need===16)throw Error('Неполный MP4 блок');
        this.toEnd=true;this.mdat=true;continue;
      }
      if(size<this.need||size>MAX||(type==='ftyp'&&size<this.need+8)||(['moov','mdat'].includes(type)&&size===this.need))throw Error('Недопустимый MP4 блок');
      if(type==='moov')this.moov=true;if(type==='mdat')this.mdat=true;
      this.left=size-this.need;this.have=0;this.need=8;
    }
  }
  finish(){
    if(this.kind==='ts'){
      if(this.offset<188||this.offset%188)throw Error('Неполный MPEG-TS сегмент');
    }else if(!this.moov||!this.mdat||this.left||(!this.toEnd&&this.have)||(this.toEnd&&!this.tail))throw Error('Неполный MP4 файл');
  }
}
async function saveEpisode({url,target,height=720,fetcher,report=()=>{}}){
  url=safeUrl(url);const kind=fileKind(url), dir=path.dirname(target);
  const work=await fs.mkdtemp(path.join(dir,'.tsuzuki-download-')),temp=path.join(work,'episode.part');
  let file;let total=0;
  try{
    const urls=kind==='mp4'?[url]:await playlist(fetcher,url,height);
    file=await fs.open(temp,'wx');
    for(let i=0;i<urls.length;i++){
      const res=await request(fetcher,urls[i]),gate=new MediaGate(kind);
      const amount=await consume(res,MAX-total,async chunk=>{gate.add(chunk);await file.writeFile(chunk);});
      gate.finish();
      total+=amount;report({phase:'progress',done:i+1,total:urls.length,bytes:total});
    }
    await file.sync();await file.close();file=null;await fs.rename(temp,target);
    return {path:target,bytes:total,segments:urls.length,canceled:false};
  } finally {if(file)await file.close().catch(()=>{});await fs.rm(work,{recursive:true,force:true}).catch(()=>{});}
}
module.exports={fileKind,saveEpisode};
