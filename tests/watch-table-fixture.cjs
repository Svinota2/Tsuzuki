'use strict';
// In-memory model of the two watch rows visible to ONE test owner. This is a
// client-contract fixture, not a database/RLS implementation or test. No network.
const assert = require('node:assert/strict');
const host = 'https://synthetic.invalid';
const table = '/rest/v1/tsuzuki_watch_state_v1';
const reply = (value,status=200) => ({status,ok:status>=200 && status<300,
  text:async()=>JSON.stringify(value)});
function makeWatchTable(seed={}, intercept) {
  const rows = structuredClone(seed);
  const calls = [];
  async function fetch(url,request) {
    const u = new URL(url,host); assert.equal(u.origin,host); assert.equal(u.pathname,table);
    const q = u.searchParams;
    assert.equal(q.get('select'),'kind,entries,revision');
    const body = request.body && JSON.parse(request.body);
    const method = request.method;
    const kind = method==='POST' ? body?.kind : q.get('kind')?.replace(/^eq\./,'');
    assert.ok(kind==='progress'||kind==='continue');
    const revision = q.get('revision');
    const call = {kind,method,revision,body};
    calls.push(call);
    if(intercept) {
      const handled = await intercept(call,rows,request);
      if(handled!==undefined) return handled;
    }
    const row = rows[kind];
    if(method==='GET') {
      assert.equal(revision,null); assert.equal(body,undefined);
      return reply(row?[row]:[]);
    }
    assert.equal(request.headers.Prefer,'return=representation');
    if(method==='POST') {
      assert.equal(q.get('kind'),null); assert.equal(revision,null);
      assert.deepEqual(Object.keys(body).sort(),['entries','kind']);
      if(row) return reply({code:'23505'},409);
    } else {
      assert.equal(method,'PATCH'); assert.match(revision,/^eq\.[1-9]\d*$/);
      assert.deepEqual(Object.keys(body),['entries']);
      if(!row || revision!=='eq.'+row.revision) return reply([]);
    }
    assert.ok(Array.isArray(body.entries));
    rows[kind] = {kind,entries:structuredClone(body.entries),revision:(row?.revision||0)+1};
    return reply([rows[kind]],method==='POST'?201:200);
  }
  return {fetch,rows,calls};
}
module.exports={table,host,reply,makeWatchTable};
