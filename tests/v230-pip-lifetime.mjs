import assert from 'node:assert/strict';
globalThis.document={documentElement:{classList:{s:new Set(),toggle(k,v){if(v)this.s.add(k);else this.s.delete(k)},remove(k){this.s.delete(k)}}}};
let listeners=new Set(),messages=[];
globalThis.window={addEventListener:(k,fn)=>listeners.add(fn),removeEventListener:(k,fn)=>listeners.delete(fn),TsuzukiInlinePip:{postMessage:x=>messages.push(JSON.parse(x))}};
globalThis.location={hash:'#/watch/20/1/1'};
const {bindInlinePip}=await import('../tsuzuki-phone-src/app/src/main/assets/www/inline-pip.js');
function bind(){
 const page={isConnected:true,closest:()=>({scrollTop:0,isConnected:true})},v={ended:false,error:null,readyState:2,videoWidth:100,videoHeight:100,paused:false,pause(){this.paused=true},play(){this.paused=false;return Promise.resolve()}};
 const expected=location.hash,obj=bindInlinePip({page,video:()=>v,ready:()=>true,save:()=>{},routeMatches:()=>location.hash===expected});
 return {v,obj};
}
const emit=(o)=>window.TsuzukiInlinePip.onmessage({data:JSON.stringify(o)});
const old=bind();old.obj.refresh();emit({type:'mode',active:true});
assert(document.documentElement.classList.s.has('ts-inline-pip'));
location.hash='#/watch/20/1/2';
const next=bind();next.obj.refresh();
assert(!document.documentElement.classList.s.has('ts-inline-pip'));
emit({type:'mode',active:true});
const count=messages.length;
old.obj.destroy();old.obj.refresh();old.obj.clear();
assert.equal(messages.length,count);
assert(document.documentElement.classList.s.has('ts-inline-pip'));
emit(null);emit({type:'pause'});assert(next.v.paused);
emit({type:'play'});assert(!next.v.paused);
next.obj.destroy();assert(!document.documentElement.classList.s.has('ts-inline-pip'));
assert.equal(listeners.size,0);
console.log('PASS PiP ownership: delayed old-page cleanup cannot clear new player, current pause/play still works; teardown and malformed message.');
