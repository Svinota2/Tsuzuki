'use strict';
const A=require('node:assert/strict');
const {table,reply,makeWatchTable}=require('./watch-table-fixture.cjs');
async function runRemovalCases({plat,test,fixture,reseed,row,entry,def,past,present}){
  const check=(name,fn)=>test(plat,'watch removal: '+name,fn);
  const oldCard={id:'7',title:'Fixture 7',episode:2,at:past,hidden:false};
  const oldProgress={id:'7',title:'Fixture 7',episode:2,episodeKey:'2',positionMs:22000,durationMs:60000,progressAt:past,hidden:false};
  const oldCloud=()=>({
    continue:{kind:'continue',revision:2,entries:[oldCard]},
    progress:{kind:'progress',revision:3,entries:[oldProgress]}
  });
  const remoteLibrary=()=>{let rows=[row(7,2)];return {
    handler:(p,i,b,res)=>{A.ok(p.includes('library'));if(i.method==='DELETE'){rows=[];return res('');}return res(rows);},
    gone:()=>{rows=[];}
  }};
  await check('local removal clears visible history and writes hidden rows, including after restart',async()=>{
    const db=makeWatchTable(oldCloud()),lib=remoteLibrary(),x=fixture(plat,{state:reseed('A',{'7':row(7,2)}, {},{'7':entry(7,[1,2])},{'7':{...oldCard,...oldProgress}}),watchTable:db,handler:lib.handler});
    await x.store.initStore();x.store.removeEntry(7);x.sync.startCloudSync();await x.sync.syncNow();x.store.flushPending();
    A.equal(x.store.getEntry(7),null);A.equal(x.store.getState().online[7],undefined);
    A.equal(db.rows.continue.entries[0].hidden,true);A.equal(db.rows.progress.entries[0].hidden,true);A.equal(db.rows.progress.entries[0].positionMs,null);
    A.ok(x.saves.at(-1).prefs.cloudWatchRemoved['7']);A.equal(x.saves.at(-1).prefs.cloudWatchRemoved['7'].owner,'A');
    A.ok(x.calls.every(c=>!c.path.startsWith('/auth/')));
    const y=fixture(plat,{state:x.saves.at(-1),watchTable:makeWatchTable(oldCloud()),handler:lib.handler});
    await y.store.initStore();y.sync.startCloudSync();await y.sync.syncNow();
    A.equal(y.store.getState().online[7],undefined);A.equal(y.store.getEntry(7),null);A.equal(y.events.at(-1),'synced');
  });
  await check('fresh device receives hidden history and cleared position',async()=>{
    const db=makeWatchTable(oldCloud());db.rows.continue.entries[0]={...oldCard,hidden:true,at:present};db.rows.progress.entries[0]={...oldProgress,hidden:true,positionMs:null,durationMs:null,episodeKey:'',progressAt:present};
    const x=fixture(plat,{watchTable:db});await x.store.initStore();x.sync.startCloudSync();await x.sync.syncNow();
    A.equal(x.store.getState().online[7].hidden,true);A.equal(x.store.getState().online[7].positionMs,null);A.equal(x.store.getEntry(7),null);
  });
  await check('deletion on other device creates marker even with no local playback yet',async()=>{
    const db=makeWatchTable(oldCloud()),lib=remoteLibrary();lib.gone();
    const x=fixture(plat,{state:reseed('A',{'7':row(7,2)}, {},{'7':entry(7,[1,2])}),watchTable:db,handler:lib.handler});
    await x.store.initStore();x.sync.startCloudSync();await x.sync.syncNow();
    A.equal(x.store.getEntry(7),null);A.equal(x.store.getState().online[7],undefined);A.equal(x.store.getPrefs().cloudWatchRemoved['7'].owner,'A');
    A.equal(db.rows.continue.entries[0].hidden,true);A.equal(db.rows.progress.entries[0].positionMs,null);
  });
  await check('opening title explicitly after deletion synchronizes new card and valid progress',async()=>{
    const db=makeWatchTable(oldCloud()),lib=remoteLibrary(),x=fixture(plat,{state:reseed('A',{'7':row(7,2)}, {},{'7':entry(7,[1,2])},{'7':{...oldCard,...oldProgress}}),watchTable:db,handler:lib.handler});
    await x.store.initStore();x.store.removeEntry(7);x.sync.startCloudSync();await x.sync.syncNow();
    const next=new Date(Date.parse(x.store.getPrefs().cloudWatchRemoved['7'].at)+1000).toISOString();
    x.store.setOnlineState(7,{title:'Fixture 7',episode:3,positionMs:5000,durationMs:65000,episodeKey:'3',progressAt:next});
    await x.sync.syncNow();
    A.equal(db.rows.continue.entries[0].hidden,false);A.equal(db.rows.continue.entries[0].episode,3);
    A.equal(db.rows.progress.entries[0].hidden,false);A.equal(db.rows.progress.entries[0].positionMs,5000);
  });
  await check('A markers never serialize for B even if backup contains an old A marker',async()=>{
    const x=fixture(plat,{state:{...reseed('B'),prefs:{cloudOwner:'B',cloudWatchRemoved:{7:{owner:'A',at:present,row:oldCard}}}},session:def('B'),watchTable:makeWatchTable()});
    await x.store.initStore();
    A.deepEqual(x.store.getCloudContinue(),[]);A.deepEqual(x.store.getCloudProgress(),[]);
    x.sync.startCloudSync();await x.sync.syncNow();A.ok(x.calls.every(c=>c.method==='GET'));
  });
  for (const [label,value] of [['boolean',true],['array',[1]],['object',{}],['whitespace',' '],['unsafe number',Number.MAX_SAFE_INTEGER+1],['negative',-1]]){
    await check('invalid '+label+' remote progress rejected without mutating local position',async()=>{
      const db=makeWatchTable(oldCloud(),c=>c.kind==='progress'?reply([{kind:'progress',revision:3,entries:[{...oldProgress,positionMs:value,progressAt:present}]}]):undefined);
      const x=fixture(plat,{state:reseed('A',{}, {},{}, {'7':{...oldProgress,at:past}}),watchTable:db});
      await x.store.initStore();const prior=structuredClone(x.store.getState().online[7]);
      x.sync.startCloudSync();await x.sync.syncNow();
      A.equal(x.events.at(-1),'failed');A.deepEqual(x.store.getState().online[7],prior);
      A.ok(db.calls.filter(c=>c.kind==='progress').every(c=>c.method==='GET'));
    });
  }
  await check('legacy canonical decimal and null timecodes remain valid',async()=>{
    const db=makeWatchTable({progress:{kind:'progress',revision:3,entries:[{...oldProgress,positionMs:'22500',durationMs:null}]}});
    const x=fixture(plat,{watchTable:db});
    A.equal((await x.api.api('progress','GET'))[0].positionMs,'22500');
  });
}
module.exports={runRemovalCases};
