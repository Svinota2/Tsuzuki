import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('cloud client signs in, refreshes the session once and sends the library update', async t => {
  const source = await readFile(new URL('./dist/cloud-api.js', import.meta.url), 'utf8');
  const values = new Map(), requests = [];
  const storage = { getItem: k => values.get(k) ?? null, setItem: (k,v) => values.set(k,v), removeItem: k => values.delete(k) };
  const user = { email: 'tester@accounts.tsuzuki.invalid' };
  const reply = data => new Response(data === null ? null : JSON.stringify(data));
  const fetch = async (url, options) => {
    requests.push({ url, ...options });
    if (url.endsWith('grant_type=password')) {
      assert.equal(JSON.parse(options.body).email,user.email);
      return reply({ access_token:'first', refresh_token:'refresh', expires_in:1, user });
    }
    if (url.endsWith('grant_type=refresh_token')) {
      assert.equal(JSON.parse(options.body).refresh_token,'refresh');
      return reply({ access_token:'renewed', refresh_token:'new-refresh', expires_in:3600 });
    }
    if (url.endsWith('/signup')) return reply({ access_token:'first', refresh_token:'refresh', expires_in:1, user });
    assert.equal(options.headers.Authorization,'Bearer renewed');
    if (url.endsWith('/auth/v1/user')) return reply(user);
    if (url.endsWith('tsuzuki_mark_episode')) assert.deepEqual(JSON.parse(options.body),{title_id:5,step:1});
    return reply(url.includes('?select=') ? [] : null);
  };
  globalThis.tsuzukiTest={fetch,localStorage:storage};
  t.after(()=>{delete globalThis.tsuzukiTest;});
  const module = await import('data:text/javascript;base64,' + Buffer.from(source.replace(
    "import { projectUrl, publishableKey } from './cloud-config.js';",
    "const projectUrl='https://fixture.supabase.co', publishableKey='sb_publishable_fixture', webOrigin='https://site.example';\n" +
    "const { fetch, localStorage }=globalThis.tsuzukiTest;"
  )).toString('base64'));
  assert.equal((await module.api('login','POST',{login:'Tester',password:'test-password'})).login,'tester');
  await Promise.all([module.api('me'), module.api('library')]);
  assert.equal(requests.filter(r=>r.url.endsWith('grant_type=refresh_token')).length,1);
  await module.api('library','PATCH',{id:5,delta:1});
  await module.api('logout','POST',{});
  assert.equal((await module.api('me')).login,null);
  assert.equal((await module.api('register','POST',{login:'Tester',password:'test-password'})).login,'tester');
});
