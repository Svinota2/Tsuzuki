import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const source = await readFile(new URL('../tsuzuki-phone-src/app/src/main/assets/www/api/episode-cues.js',import.meta.url));
const {fetchEpisodeCueCandidates:lookup} = await import('data:text/javascript;base64,'+source.toString('base64'));
const key = {verifiedMapping:true,malId:20,episode:2};
const op = {skipType:'op', episodeLength:1400, interval:{startTime:12,endTime:100}};
const ed = {...op,skipType:'ed',interval:{startTime:1290,endTime:1360}};
const mock = (rows) => ({fetchImpl:async(url,opts) => {
 assert.equal(new URL(url).pathname,'/v2/skip-times/20/2');
 assert.equal(opts.credentials,'omit');
 return {ok:true,json:async()=>({found:true,results:rows})};
}});
assert.deepEqual(await lookup(key,mock([op,ed])),[{durationMs:1400000,openStartMs:12000,openEndMs:100000,endingStartMs:1290000,endingEndMs:1360000}]);
for(const rows of [[op,{...op,interval:{startTime:9,endTime:60}}],[{...op,episodeLength:5}],[{...op,interval:null}],[],Array(65).fill(op)])assert.deepEqual(await lookup(key,mock(rows)),[]);
let calls=0;
assert.deepEqual(await lookup({...key,verifiedMapping:false},{fetchImpl:()=>calls++}),[]);assert.equal(calls,0);
assert.deepEqual(await lookup(key,{fetchImpl:async()=>({ok:false})}),[]);
assert.deepEqual(await lookup(key,{fetchImpl:async()=>{throw Error()}}),[]);
assert.equal((await lookup(key,mock([op,{...op,episodeLength:1500}]))).length,2);
assert.deepEqual(await lookup(key,{fetchImpl:(_,{signal})=>new Promise((_,no)=>signal.addEventListener('abort',()=>no(Error()))) }),[]);
console.log('Episode cue scenarios passed');

const desktopSrc = await readFile(new URL('../tsuzuki-src/src/renderer/api/episode-cues.js',import.meta.url));
const {fetchEpisodeCueCandidates:desktop}=await import('data:text/javascript;base64,'+desktopSrc.toString('base64'));
const conflictOP={...op,interval:{startTime:9,endTime:60}}, conflictED={...ed,interval:{startTime:1300,endTime:1370}};
const one=async rows=>(await desktop(key,mock(rows)))[0];
assert.equal((await one([op,ed,conflictED,ed])).openEndMs,100000);
assert.equal((await one([op,ed,conflictED,ed])).endingStartMs,null);
assert.equal((await one([op,ed,conflictOP,op])).openEndMs,null);
assert.equal((await one([op,ed,conflictOP,op])).endingStartMs,1290000);
assert.deepEqual(await desktop(key,mock([op,conflictOP])),[]);
assert.equal((await desktop(key,mock([op,conflictOP,{...op,episodeLength:1500}])))[0].durationMs,1500000);
console.log('Desktop conflicting cues isolated by marker and media duration');

for(const root of ['../tsuzuki-phone-src/app/src/main/assets/www','../tsuzuki-tv-src/app/src/main/assets/www','../tsuzuki-src/src/renderer']){
 const raw=await readFile(new URL(root+'/seek-input.js',import.meta.url));
 const {matchOpeningCut:match}=await import('data:text/javascript;base64,'+raw.toString('base64'));
 const evidence=await lookup(key,mock([op,conflictOP,{...op,episodeLength:1400.5},{...ed,episodeLength:1400.5}]));
 const near=match(evidence,1400400);assert(near);assert.equal(near.openEndMs,null);assert.equal(near.endingStartMs,1290000);
 const far=match(evidence,1401400);assert(far);assert.equal(far.openEndMs,100000);
}
console.log('PASS ambiguity propagation across neighboring durations without suppressing a genuinely different cut');
