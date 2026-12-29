'use strict';
// Exercise the *packaged* cloud-api and store/sync, with synthetic responses only.
const A = require('node:assert/strict');
const {table,reply,makeWatchTable} = require('./watch-table-fixture.cjs');
const time = '2026-12-27T18:00:00Z';
const newer = '2026-12-28T18:00:00Z';
const entry = (id, more={}) => ({id:String(id),title:'Title '+id,episode:2,progressAt:time,positionMs:5200,...more});
const state = (revision,entries=[]) => ({kind:'progress',revision,entries});
async function runWatchCases({plat,test,fixture}) {
  const check=(name,fn)=>test(plat,'watch REST: '+name,fn);
  await check('no row, empty row and empty local contribution stay distinct',async()=>{
    const db=makeWatchTable(), x=fixture(plat,{watchTable:db});
    A.deepEqual(await x.api.api('progress','GET'),[]);
    db.rows.progress=state(9);
    A.deepEqual(await x.api.api('progress','GET'),[]);
    await x.api.api('progress','PUT',[]);
    A.equal(db.rows.progress.revision,9);A.deepEqual(db.calls.map(c=>c.method),['GET','GET']);
  });
  await check('update conflict re-reads both devices’ rows before second PATCH',async()=>{
    const db=makeWatchTable({progress:state(7,[entry(1)])},(c,rs)=>{
      if(c.method==='PATCH'&&c.revision==='eq.7'){
        // Other device committed after initial GET; returning [] means UPDATE matched zero.
        rs.progress=state(8,[entry(1,{episode:4,progressAt:newer}),entry(3)]);
      }
    });
    const x=fixture(plat,{watchTable:db});await x.api.api('progress','PUT',[entry(1),entry(2)]);
    A.deepEqual(db.calls.map(c=>[c.method,c.revision]),[['GET',null],['PATCH','eq.7'],['GET',null],['PATCH','eq.8']]);
    A.equal(db.rows.progress.revision,9);A.deepEqual(db.rows.progress.entries.map(r=>r.id),['1','2','3']);
    A.equal(db.rows.progress.entries[0].episode,4);
  });
  await check('concurrent first insert is merged, never blind-upserted',async()=>{
    const db=makeWatchTable({},(c,rs)=>{if(c.method==='POST')rs.progress=state(1,[entry(3)]);});
    const x=fixture(plat,{watchTable:db});await x.api.api('progress','PUT',[entry(2)]);
    A.deepEqual(db.calls.map(c=>c.method),['GET','POST','GET','PATCH']);
    A.equal(db.calls.at(-1).revision,'eq.1');A.equal(db.rows.progress.revision,2);
    A.deepEqual(db.rows.progress.entries.map(r=>r.id),['2','3']);
  });
  await check('three revision conflicts stop; no unguarded write',async()=>{
    const db=makeWatchTable({progress:state(1,[entry(1)])},(c,rs)=>{
      if(c.method==='PATCH') rs.progress=state(rs.progress.revision+1,[entry(1)]);
    }),x=fixture(plat,{watchTable:db});
    await A.rejects(x.api.api('progress','PUT',[entry(2)]),/другом устройстве/);
    A.deepEqual(db.calls.filter(c=>c.method==='PATCH').map(c=>c.revision),['eq.1','eq.2','eq.3']);
    A.equal(db.calls.length,6);A.deepEqual(db.rows.progress.entries,[entry(1)]);
  });
  await check('equal timestamp keeps existing remote position; no write',async()=>{
    const db=makeWatchTable({progress:state(4,[entry(2,{positionMs:25000})])}), x=fixture(plat,{watchTable:db});
    await x.api.api('progress','PUT',[entry(2,{positionMs:0})]);
    A.deepEqual(db.calls.map(c=>c.method),['GET']);A.equal(db.rows.progress.entries[0].positionMs,25000);
  });
  await check('positive numeric safe revisions are accepted',async()=>{
    const db=makeWatchTable({progress:state(1,[entry(1)])}),x=fixture(plat,{watchTable:db});
    A.deepEqual(await x.api.api('progress','GET'),[entry(1)]);
    db.rows.progress.revision=Number.MAX_SAFE_INTEGER;
    A.deepEqual(await x.api.api('progress','GET'),[entry(1)]);
    A.equal(db.calls.length,2);
  });
  for(const [name,value] of [
    ['null JSON',null],['object rather than list',{}],['wrong kind',[{...state(1),kind:'continue'}]],
    ['missing revision',[{entries:[],kind:'progress'}]],['zero revision',[state(0)]],
    ['null revision',[state(null)]],['empty revision',[state('')]],['blank revision',[state(' ')]],
    ['boolean true revision',[state(true)]],['boolean false revision',[state(false)]],
    ['numeric string revision',[state('1')]],['exponent string revision',[state('1e0')]],
    ['hex string revision',[state('0x1')]],['array revision',[state([1])]],['object revision',[state({})]],
    ['fractional revision',[state(1.5)]],['negative revision',[state(-1)]],
    ['unsafe revision',[state(Number.MAX_SAFE_INTEGER+1)]],
    ['multiple rows',[state(1),state(2)]],['missing entries',[{kind:'progress',revision:1}]],
    ['duplicate row entry',[state(1,[entry(1),entry(1)])]],
    ['missing timestamp in entry',[state(1,[{id:'4',episode:2,title:'Title 4'}])]],
  ]) await check(name+' is rejected; no write, no legacy fallback',async()=>{
    const db=makeWatchTable({},()=>reply(value)),x=fixture(plat,{watchTable:db});
    await A.rejects(x.api.api('progress','PUT',[entry(2)]),/истории/);
    A.equal(x.calls.length,1);A.equal(db.calls[0].method,'GET');A.ok(x.calls[0].path.startsWith(table));
    A.ok(x.db());
  });
  for(const [name,value,status] of [
    ['missing table',{code:'PGRST205'},404],['denied',{code:'42501'},403],['temporary error',{},503]
  ]) await check(name+' keeps actual local playback state after sync',async()=>{
    const db=makeWatchTable({},c=>c.kind==='progress'?reply(value,status):undefined);
    const x=fixture(plat,{watchTable:db});
    // Real local store entry. A watch-state read failure must not reset its position.
    await x.store.initStore();
    x.store.applyCloudContinue([{id:'7',title:'Title 7',episode:2,at:time}]);
    x.store.applyCloudProgress([entry(7,{episodeKey:'2',durationMs:60000})]);
    const old=structuredClone(x.store.getState().online[7]);
    x.sync.startCloudSync();await x.sync.syncNow();
    A.equal(x.events.at(-1),'failed');
    A.deepEqual(x.store.getState().online[7],old);A.ok(x.db());
    A.ok(x.calls.every(c=>!c.path.startsWith('/auth/')));
    A.ok(db.calls.filter(c=>c.kind==='progress').every(c=>c.method==='GET'));
  });
  for(const [name,response] of [
    ['no representation on INSERT',()=>reply([])],
    ['wrong saved revision',c=>reply([state(2,c.body.entries)])],
    ['boolean saved revision',c=>reply([state(true,c.body.entries)])],
    ['string saved revision',c=>reply([state('1',c.body.entries)])],
    ['fractional saved revision',c=>reply([state(1.5,c.body.entries)])],
    ['empty saved revision',c=>reply([state('',c.body.entries)])],
    ['wrong saved entries',()=>reply([state(1,[entry(99)])])],
    ['unrelated 409',()=>reply({code:'different'},409)],
    ['rate limit',()=>reply({},429)],
    ['ambiguous response to write',()=>{throw new TypeError('network offline');}],
  ]) await check(name+' is not mistaken for success or replayed',async()=>{
    const db=makeWatchTable({},c=>c.method==='POST'?response(c):undefined),x=fixture(plat,{watchTable:db});
    await A.rejects(x.api.api('progress','PUT',[entry(2)]));
    A.deepEqual(db.calls.map(c=>c.method),['GET','POST']);A.ok(x.db());
    A.ok(x.calls.every(c=>c.path.startsWith(table)));
  });
}
module.exports={runWatchCases};
