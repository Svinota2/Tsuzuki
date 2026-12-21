import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const load = async (path) => import('data:text/javascript;base64,' + (await readFile(new URL(path,import.meta.url))).toString('base64'));
const {isConnectionReset, readGraphql, regularCatalogKey, saveCatalog, cachedCatalog, MAX_AGE} = await load('../../src/renderer/api/catalog-recovery.js');
const reset = 'Нет соединения: Connection reset', dataset = {data:{animes:[]}};
const wait=async n=>assert.equal(n,450);
for(const [query,msg,expected] of [
  ['{ animes {id} }',reset,2], ['{ genres {id} }','net::ERR_CONNECTION_RESET',2],
  ['{ animes {id} }','Shikimori ответил 403: Connection reset',1],
  ['{ animes {id} }','Shikimori ответил 429: Connection reset',1],
  ['{ animes {id} }','Нет соединения: certificate_invalid',1],
  ['mutation { write }',reset,1], ['subscription { events }',reset,1]
]){
 let n=0; await assert.rejects(readGraphql(query,()=>{++n;throw new Error(msg)},wait),e=>expected===2?e.code==='SHIKI_CONNECTION_RESET':e.message===msg);
 assert.equal(n,expected);
}
let n=0;assert.equal(await readGraphql('{animes{id}}',()=>{if(++n===1)throw new Error(reset);return dataset},wait),dataset); assert.equal(n,2);
assert(!isConnectionReset({code:'GRAPHQL_RESPONSE_ERROR',message:'Connection reset'}));
const st=new Map();globalThis.localStorage={getItem:k=>st.get(k),setItem:(k,v)=>st.set(k,v),removeItem:k=>st.delete(k)};
const query={page:1,order:'top'}; const key=regularCatalogKey(query,true);
assert.equal(key,'top');for(const opt of ['search','kind','status','genre','year','season','rating'])assert.equal(regularCatalogKey({...query,[opt]:'x'},true),'');
assert.equal(regularCatalogKey(query,false),'');assert.equal(regularCatalogKey({...query,page:2},true),'');
saveCatalog(key,[{id:'20',russian:'Тест',privateTag:'NO',scoresStats:[{count:4000}]}],800);
assert.equal(cachedCatalog(key,800).rows[0].russian,'Тест');assert.equal(cachedCatalog(key,800).rows[0].privateTag,undefined);
assert.equal(cachedCatalog(key,800+MAX_AGE),null);assert.equal(cachedCatalog('different',800),null);
saveCatalog(key,[],900);assert.equal(cachedCatalog(key,901),null);console.log('PASS read-only reset recovery, no retries on denials/TLS/writes, public-only cache boundaries');
