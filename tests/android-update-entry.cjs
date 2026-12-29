// The release/manifest/download transport is synthetic; the WebView's installed JS is real.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

(async () => {
  for (const kind of ['phone', 'tv']) {
    const src = path.resolve(__dirname, '../tsuzuki-' + kind + '-src/app/src/main');
    const read = f => fs.readFileSync(path.join(src, f), 'utf8');
    const calls = [];
    const prefix = 'https://github.com/Svinota2/Tsuzuki/releases/download/test/';
    const hash = 'a'.repeat(64);
    const apk = prefix + 'synthetic-' + kind + '.apk';
    const window = { __deviceType: kind, addEventListener() {} };
    const resolve = (id, value) => window.__nativeResolve(id, true, value);
    window.AndroidBridge = {
      getVersionCode: () => 1,
      request(id, method, url) {
        assert.equal(method, 'GET');
        calls.push(url);
        if (url.startsWith('https://api.github.com/')) resolve(id, {status:200, text:JSON.stringify({
          assets: ['phone', 'tv'].map(k => ({name:'version-' + k + '.json', browser_download_url:prefix + k + '.json'}))
        })});
        else {
          assert.equal(url, prefix + kind + '.json');
          resolve(id,{status:200, text: JSON.stringify({versionName:'test',versionCode:2,apk,sha256:hash})});
        }
      },
      downloadAndInstall(id, url, expected) {
        assert.equal(url, apk); assert.equal(expected, hash); calls.push('install');
        resolve(id, true);
      }
    };
    const document = { documentElement: {style:{setProperty(){}}}, createElement:()=>new URL('https://example.invalid/') };
    vm.runInNewContext(read('assets/www/android-api.js'),{window,document,URL});
    assert.equal((await window.api.checkUpdates()).status,'available');
    assert.equal((await window.api.installUpdate()).ok,true);
    assert.deepEqual(calls.slice(-2),[prefix + kind + '.json','install']);
    // No implicit browser redirects on hash failure.
    window.AndroidBridge.downloadAndInstall = id => window.__nativeResolve(id,false,'Файл не прошёл проверку SHA-256');
    await assert.rejects(window.api.installUpdate(), /SHA-256/);
    const m=read('AndroidManifest.xml'), n=read('java/local/tsuzuki/tv/NativeBridge.java');
    assert.match(m, /receiver android:name="\.UpdateReturnReceiver" android:exported="false">\s*<intent-filter>\s*<action android:name="android.intent.action.MY_PACKAGE_REPLACED"/);
    const flow=n.slice(n.indexOf('public void downloadAndInstall('),n.indexOf('private String sha256Of('));
    assert.ok(flow.indexOf('UpdateReturnReceiver.target(') > flow.indexOf('if (!expected.equals(actual))'));
    assert.ok(flow.indexOf('UpdateReturnReceiver.arm(') < flow.indexOf('activity.startActivity(i)'));
    assert.match(flow,/EXTRA_RETURN_RESULT, false/);
    console.log(kind+': release lookup, manifest choice, APK/hash dispatch, rejected hash, native handoff and receiver registration OK');
  }
  const rel='app/src/main/java/local/tsuzuki/tv/UpdateReturnReceiver.java';
  const base=path.join(__dirname,'..');
  assert.equal(fs.readFileSync(path.join(base,'tsuzuki-phone-src',rel),'utf8'),fs.readFileSync(path.join(base,'tsuzuki-tv-src',rel),'utf8'));
})().catch(err=>{console.error(err); process.exitCode=1;});
