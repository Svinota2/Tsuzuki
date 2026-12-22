import assert from 'node:assert/strict';
const {Window}=await import(process.env.HAPPY_DOM_MODULE || 'happy-dom');
const mode=process.env.DEVICE||'phone';
const base=mode==='desktop'?'../tsuzuki-src/src/renderer':'../tsuzuki-'+mode+'-src/app/src/main/assets/www';
const w=new Window({url:'https://app.example/index.html'});
Object.assign(globalThis,{window:w,document:w.document,localStorage:w.localStorage,location:w.location});
w.api={loadData:async()=>({version:2,library:{},prefs:{}}),saveData:async()=>{}};
const store=await import(base+'/store.js');
await store.initStore();
const {getAnime,searchAnimes}=await import(base+'/api/shikimori.js');
const naruto={id:20,name:'Naruto',russian:'Наруто',kind:'tv',status:'released',rating:'pg_13',episodes:220,episodes_aired:220,aired_on:'2002-10-03',image:{original:'/system/animes/original/20.jpg'}};
let gql=0, rest=[];
w.api.graphql=async()=>{gql++;throw Error('Connection reset');};
w.api.shikiGet=async path=>{rest.push(path);return path==='/api/animes/20'?naruto:[naruto];};
const rows=await searchAnimes({search:'Наруто',page:1,order:'top'});
assert.equal(rows[0].russian,'Наруто'); assert.equal(rows.rawCount,1);
assert.equal(new URL('https://shikimori.io'+rest[0]).searchParams.get('censored'),'true');
assert.equal((await getAnime(20)).airedOn.year,2002);
assert.equal(gql,4);
for(const denial of ['Shikimori ответил 403','Shikimori ответил 451','Shikimori ответил 429']) {
 const count=rest.length;
 w.api.graphql=async()=>{throw Error(denial);};
 await assert.rejects(getAnime(20));
 assert.equal(rest.length,count);
}
assert.equal(await getAnime('20/evil'),null);

if(mode==='phone'){
 const web=[];
 const native=[];
 let status=400;
 const account={postMessage(q){
  const msg=JSON.parse(q); native.push(msg.path);
  queueMicrotask(()=>this.onmessage({data:JSON.stringify({id:msg.id,status,text:'<html>rejected</html>'})}));
 }};
 globalThis.TsuzukiAccount=account;
 globalThis.fetch=async (url,options)=>{
  web.push({url,method:options.method,redirect:options.redirect});
  return {ok:true,status:200,text:async()=>JSON.stringify([naruto])};
 };
 localStorage.setItem('tsuzuki.cloud.tatnet.session.v1',JSON.stringify({access_token:'synthetic',expires_at:Math.floor(Date.now()/1000)+3600}));
 const {api}=await import(base+'/views/cloud-api.js');
 assert.equal((await api('library'))[0].id,20);
 assert.equal(web.length,1); assert.equal(web[0].method,'GET'); assert.equal(web[0].redirect,'error');
 assert.equal(new URL(web[0].url).searchParams.get('select'),'id,title,poster,status,watched');
 assert(native[0].startsWith('/rest/v1/tsuzuki_library?select='));
 for (status of [401,403,429,451]) {
  const count=web.length;await assert.rejects(api('library'));assert.equal(web.length,count);
 }
 console.log('PASS account: one same-host read on non-JSON native 400; no authentication/permission/rate/region fallback');
}
console.log('PASS',mode,'catalog and title REST compatibility, censorship preserved, denials not retried');
await w.happyDOM.abort(); await w.close();
