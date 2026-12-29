'use strict';
// Exercise production IPC and renderer update button with synthetic release
// metadata/download and a harmless real child process acting like NSIS.
// No real Windows executable, user data or network requests are used.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const spawn = require('node:child_process').spawn;
const { createWindowsUpdate } = require('../tsuzuki-src/src/main/windows-update');
const main = path.join(__dirname, '../tsuzuki-src/src/main/services.js');
const renderer = path.join(__dirname, '../tsuzuki-src/src/renderer/api/updater.js');
const manifestUrl = 'https://updates.example/version.json';
const exeUrl = 'https://updates.example/Tsuzuki-Setup.exe';
const page = 'https://updates.example/releases/latest';

const script = `#!/usr/bin/env node
const fs=require('node:fs'),path=require('node:path');
const token=process.env.TSUZUKI_UPDATE_TOKEN;
const dir=path.join(process.env.SIM_TMP,'Tsuzuki-Update-'+token);
const request=path.join(dir,'request'), ready=path.join(dir,'ready');
const mode=process.env.SIM_MODE;
if(process.argv[2]!='/S'||fs.readFileSync(request,'utf8')!==token||
   !process.env.TSUZUKI_UPDATE_EXE||!process.env.TSUZUKI_UPDATE_PID) process.exit(9);
if(mode==='cancel') process.exit(1);
if(mode==='wrong'){fs.writeFileSync(ready,'wrong');setTimeout(()=>process.exit(1),450);return;}
if(mode==='timeout'){setTimeout(()=>{if(fs.existsSync(request))fs.writeFileSync(ready,token);process.exit(1)},450);return;}
fs.writeFileSync(ready,token);
if(mode==='early-exit') process.exit(1);
const started=Date.now();
const timer=setInterval(()=>{
  if(fs.existsSync(path.join(process.env.SIM_TMP,'quit'))){
    fs.writeFileSync(path.join(process.env.SIM_TMP,'restarted'),'new-version');
    clearInterval(timer); process.exit(0);
  }
  if(Date.now()-started>1000){clearInterval(timer);process.exit(1);}
},10);
`;
const hash = crypto.createHash('sha256').update(script).digest('hex');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(fn, timeout = 2500) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (fn()) return; await delay(10); }
  throw Error('timed out waiting for fixture state');
}

function fixture(t, options = {}) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'tsuzuki-updater-test-'));
  const childList = [];
  t.after(async () => {
    for (const child of childList) await waitFor(() => child.exitCode !== null || child.signalCode !== null || child.pid === undefined).catch(() => {});
    fs.rmSync(temp,{recursive:true,force:true});
  });
  const calls = { quits:0, spawned:0, external:[], states:[], toasts:[] };
  const handlers = new Map(), listeners = new Set();
  const app = {
    getVersion: () => '2.3.0',
    getPath: key => key === 'temp' ? temp : path.join(temp,'installed','Tsuzuki.exe'),
    quit() {calls.quits++;if (!options.veto) fs.writeFileSync(path.join(temp,'quit'),'yes')},
  };
  const electron = {
    app, ipcMain:{handle:(name,fn)=>handlers.set(name,fn)},
    shell:{openExternal:url=>calls.external.push(url)},
    BrowserWindow:{getAllWindows:()=>[{isDestroyed:()=>false,webContents:{send:(event,state)=>{
      assert.equal(event,'updater:status');calls.states.push({...state});for(const listener of listeners)listener(state);
    }}}]},
    net:{fetch:async url=>{
      if(url===manifestUrl)return new Response(JSON.stringify({
        version:'2.3.1', url:exeUrl, page,
        restartProtocol: options.legacy ? undefined : 1,
        sha256:options.badHash ? '' : hash,
      }));
      assert.equal(url,exeUrl);
      return new Response(script,{headers:{'content-length':Buffer.byteLength(script)}});
    }},
  };
  const context = {
    require(name){
      if(name==='electron')return electron;
      if(name==='./settings')return {UPDATE_JSON_URL:manifestUrl,UPDATE_PAGE:page,UPDATE_ALLOWED_HOSTS:['updates.example'],USER_AGENT:'fixture'};
      if(name==='./windows-update')return {createWindowsUpdate(args){return createWindowsUpdate({...args,pollMs:5,timeoutMs:options.mode==='timeout'||options.mode==='wrong'?300:2000,quitDelayMs:70,spawnImpl(file,argv,opts){
        calls.spawned++;assert.equal(argv[0],'/S');assert.equal(opts.detached,true);
        assert.equal(opts.env.TSUZUKI_UPDATE_EXE,app.getPath('exe'));
        // chmod for Linux fixture execution only; production .exe is untouched.
        fs.chmodSync(file,0o700);
        const child=spawn(options.spawnError ? path.join(temp,'missing') : file,argv,{...opts,env:{...opts.env,SIM_TMP:temp,SIM_MODE:options.mode||'ok'}});
        childList.push(child);return child;
      }})}};
      return require(name);
    },
    process:{platform:options.linux?'linux':'win32',env:process.env},
    Buffer, URL, setTimeout, clearTimeout, setInterval,clearInterval,console,
    module:{exports:{}},exports:{},
  };
  vm.runInNewContext(fs.readFileSync(main,'utf8'),context,{filename:main});
  context.module.exports.registerServices();
  const invoke=(name,...args)=>handlers.get(name)({},...args);
  let banner, button;
  const document = {
    body:{appendChild:el=>{banner=el}},
    getElementById:id=>id==='update-banner'?banner:null,
    createElement:()=>({
      classList:{add(){}}, remove(){banner=null;button=null},
      set innerHTML(html){this.html=html;button=html.includes('<button')?{addEventListener:(event,fn)=>{assert.equal(event,'click');button.click=fn}}:null},
      querySelector:()=>button
    }),
  };
  const window={api:{
    updateState:()=>Promise.resolve(invoke('updater:state')),
    checkUpdates:()=>Promise.resolve(invoke('updater:check')),
    installUpdate:()=>Promise.resolve(invoke('updater:install')),
    onUpdate:fn=>{listeners.add(fn);return ()=>listeners.delete(fn)},
    deviceInfo:()=>Promise.resolve({version:'2.3.0'}),
  },dispatchEvent(){}};
  const source=fs.readFileSync(renderer,'utf8').replace(/^import .*?;[^\n]*$/gm,'').replace(/\bexport /g,'');
  const view=vm.runInNewContext(source+'\n;({initUpdater,checkUpdates,installUpdate,getUpdateState,updateText});',{
    window,document,localStorage:{getItem:()=>null,setItem(){}},
    esc:s=>s,toast:(msg)=>calls.toasts.push(msg),valueOf:()=>true,OPTIONS:[],
    requestAnimationFrame:fn=>fn(),CustomEvent:class{},setTimeout,clearTimeout,
  },{filename:renderer});
  view.initUpdater();
  return {temp,calls,invoke,view,click:()=>button.click(),banner:()=>banner?.html||''};
}
async function ready(x) {
  await x.view.checkUpdates();
  await waitFor(()=>x.view.getUpdateState().status==='ready');
  assert.match(x.banner(),/Перезапустить/);
}

test('actual renderer button -> IPC -> real synthetic installer -> normal quit and modeled launch, duplicate click blocked',async t=>{
  const x=fixture(t);
  await ready(x);
  const started=x.click();
  await waitFor(()=>x.view.getUpdateState().status==='installing');
  assert.match(x.banner(),/Подготавливаем установку/);
  assert.equal((await x.invoke('updater:install')).error,'installing');
  assert.equal(x.calls.quits,0);
  await started;
  await waitFor(()=>fs.existsSync(path.join(x.temp,'restarted')));
  assert.equal(x.calls.quits,1);
  assert.equal(x.calls.spawned,1);
  assert.equal(fs.readFileSync(path.join(x.temp,'restarted'),'utf8'),'new-version');
});

for (const options of [{mode:'cancel'},{mode:'wrong'},{mode:'timeout'},{spawnError:true},{mode:'early-exit'}]) {
  test('failed handoff is retryable and does not close app: '+JSON.stringify(options),async t=>{
    const x=fixture(t,options); await ready(x);
    await x.click();
    await waitFor(()=>x.view.getUpdateState().status==='ready' && x.view.getUpdateState().installError);
    await delay(100);
    assert.equal(x.calls.quits,0); assert.equal(x.calls.spawned,1);
    assert.match(x.banner(),/Повторить/);
    assert.equal(fs.existsSync(path.join(x.temp,'restarted')),false);
  });
}
test('app quit veto: no forced exit or second launch, failure returns to retry state',async t=>{
  const x=fixture(t,{veto:true}); await ready(x); await x.click();
  await waitFor(()=>x.view.getUpdateState().status==='ready' && x.view.getUpdateState().installError);
  assert.equal(x.calls.quits,1); assert.equal(x.calls.spawned,1);
  assert.equal(fs.existsSync(path.join(x.temp,'restarted')),false);
});
test('tampered downloaded EXE fails SHA verification again before execution',async t=>{
  const x=fixture(t); await ready(x);
  fs.appendFileSync(x.view.getUpdateState().file,'tampered');
  await x.click();
  await waitFor(()=>x.view.getUpdateState().status==='error');
  assert.equal(x.view.getUpdateState().error,'sha256');assert.equal(x.calls.spawned,0);assert.equal(x.calls.quits,0);
});
test('missing hash refuses to execute or close app',async t=>{
  const x=fixture(t,{badHash:true}); await x.view.checkUpdates();
  assert.equal(x.view.getUpdateState().error,'sha256');
  assert.equal((await x.invoke('updater:install')).ok,false);assert.equal(x.calls.spawned,0);assert.equal(x.calls.quits,0);
});
for (const options of [{legacy:true},{linux:true}]) {
  test('legacy/unsupported package uses ordinary release page, not silent setup: '+JSON.stringify(options),async t=>{
    const x=fixture(t,options); await x.view.checkUpdates();await waitFor(()=>x.view.getUpdateState().status==='available');
    assert.match(x.banner(),/Скачать/);await x.click();
    assert.deepEqual(x.calls.external,[page]);assert.equal(x.calls.spawned,0);assert.equal(x.calls.quits,0);
  });
}
