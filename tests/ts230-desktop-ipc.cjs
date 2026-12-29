'use strict';
// Exercise actual main IPC handlers with a synthetic Electron shell and temp
// directory. No real user files, app service, browser or executable launch.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const {pathToFileURL} = require('node:url');
const {EventEmitter} = require('node:events');
const Module = require('node:module');
const source = path.resolve(process.env.TSUZUKI_MAIN_ROOT || path.join(__dirname,'../tsuzuki-src/src/main'));
const root = fs.mkdtempSync(path.join(os.tmpdir(),'tsuzuki-desktop-ipc-'));
let handles, windows, main, dialogs, shellCalls, openChoice, saveChoice;

function init() {
  handles = new Map(); windows = []; dialogs = []; shellCalls = [];
  openChoice = {canceled:true,filePaths:[]}; saveChoice = {canceled:true};
  class WebContents extends EventEmitter {
    constructor(){super();this.mainFrame={url:''};}
    setWindowOpenHandler(f){this.popup=f;}
  }
  class Window extends EventEmitter {
    constructor(opts){super();this.opts=opts;this.webContents=new WebContents();windows.push(this);}
    isDestroyed(){return false;}
    loadFile(file){this.webContents.mainFrame.url=pathToFileURL(file).href;return Promise.resolve();}
    loadURL(url){this.webContents.mainFrame.url=url;return Promise.resolve();}
  }
  const app = {getPath:key=>path.join(root,key), on(){}, whenReady:()=>({then(fn){fn();}}),setAppUserModelId(){}};
  const mock = {
    app, BrowserWindow:Window, ipcMain:{handle:(ch,fn)=>handles.set(ch,fn),on(){}},
    dialog:{showOpenDialog:async(_w,opts)=>{dialogs.push(['open',opts]);return openChoice;},showSaveDialog:async(_w,opts)=>{dialogs.push(['save',opts]);return saveChoice;}},
    shell:{openPath:async p=>{shellCalls.push(['path',p]);return ''},openExternal:async u=>{shellCalls.push(['external',u]);}},
    net:{fetch(){throw Error('Network disabled for test');}},
  };
  const old = Module._load, oldTimeout=global.setTimeout, oldInterval=global.setInterval;
  try {
    Module._load=(request,parent,...rest)=>{
      if(request==='electron')return mock;
      if(parent?.filename?.startsWith(source+path.sep)){
        if(request==='./adblock')return {install(){},setEnabled(){},getStats(){return {}}};
        if(request==='./adblock-cosmetic')return {install(){}};
        if(request==='./services')return {registerServices(){},setUpdaterAuto(){}};
        if(request==='./mini-player')return {setMainWindowGetter(){},registerIpc(){}};
        if(request==='./kodik-video')return {register(){}};
      }
      return old.call(Module,request,parent,...rest);
    };
    global.setTimeout=()=>0;global.setInterval=()=>0;
    require(path.join(source,'main.js'));
    main=windows[0];
  } finally { Module._load=old;global.setTimeout=oldTimeout;global.setInterval=oldInterval; }
}
init();
test.after(()=>fs.rmSync(root,{recursive:true,force:true}));
function event(){return {sender:main.webContents,senderFrame:main.webContents.mainFrame};}
function invoke(channel,args=[],e=event()){return Promise.resolve().then(()=>handles.get(channel)(e,...args));}
function chooseOpen(file){openChoice={canceled:false,filePaths:[file]};}
function chooseSave(file){saveChoice={canceled:false,filePath:file};}
function write(name,bytes){const file=path.join(root,name);fs.writeFileSync(file,bytes);return file;}
function checkNav(w,name,url,mainFrame=true){let denied=false;const event={preventDefault(){denied=true;},url,isMainFrame:mainFrame};w.webContents.emit(name,event,url,false,mainFrame);return denied;}
const sample={library:{'7':{id:7,title:'Synthetic'}},prefs:{},history:[]};

test('current top-level local renderer may save/load its library, including legacy minimal object',async()=>{
  assert.equal(await invoke('data:save',[sample]),true);
  assert.deepEqual(await invoke('data:load'),sample);
  assert.equal(await invoke('data:save',[{library:{}}]),true);
  assert.deepEqual(await invoke('data:load'),{library:{}});
});
test('another window, subframe and missing sender cannot access local data or invoke privileged dialogs',async()=>{
  const others=[{sender:{},senderFrame:{url:main.webContents.mainFrame.url}},{sender:main.webContents,senderFrame:{url:main.webContents.mainFrame.url}},{sender:main.webContents},{}];
  const before=dialogs.length;
  for(const other of others){
    await assert.rejects(invoke('data:load',[],other));
    await assert.rejects(invoke('data:export',[sample],other));
    await assert.rejects(invoke('file:openText',[],other));
    await assert.rejects(invoke('file:saveImage',[],other));
    await assert.rejects(invoke('folder:pick',[],other));
    await assert.rejects(invoke('autostart:set',[true],other));
    await assert.rejects(invoke('web:external',['https://example.test/'],other));
    await assert.rejects(invoke('folder:subdirs',[root],other));
  }
  assert.equal(dialogs.length,before);
});
test('main window must contain exact installed page, allowing hash routes but not query or other local document',async()=>{
  const frame=main.webContents.mainFrame, original=frame.url;
  try{
    frame.url=original+'#/calendar';assert.ok(await invoke('data:path'));
    frame.url=original+'?not-the-application';await assert.rejects(invoke('data:path'));
    frame.url=pathToFileURL(path.join(root,'unrelated.html')).href;await assert.rejects(invoke('data:load'));
  }finally{frame.url=original;}
});
test('main frame navigation blocks unrelated files, internet and custom protocol; child redirects unaffected',()=>{
  const original=main.webContents.mainFrame.url;
  assert.equal(checkNav(main,'will-navigate',original+'#/settings'),false);
  assert.equal(checkNav(main,'will-navigate',pathToFileURL(path.join(root,'unrelated.html')).href),true);
  const before=shellCalls.length;
  assert.equal(checkNav(main,'will-navigate','https://example.test/'),true);
  assert.equal(checkNav(main,'will-navigate','custom:action'),true);
  assert.equal(checkNav(main,'will-redirect','https://example.test/'),true);
  assert.equal(checkNav(main,'will-redirect','https://example.test/child',false),false);
  assert.equal(shellCalls.length,before);
});
test('service window and system browser accept valid HTTP(S), reject credentials and file/special URLs',async()=>{
  shellCalls.length=0;
  await invoke('web:external',['https://example.test/title?q=%D0%90']);
  assert.deepEqual(shellCalls,[['external','https://example.test/title?q=%D0%90']]);
  await assert.rejects(invoke('web:external',['https://fake@example.test/']));
  await assert.rejects(invoke('web:open',['file:///some/nonexistent.html']));
  await assert.rejects(invoke('web:open',['https://fake@example.test/']));
  await assert.rejects(invoke('web:external',['custom:action']));
  await invoke('web:open',['https://example.test/','Service']);
  const web=windows.at(-1);
  assert.equal(web.webContents.mainFrame.url,'https://example.test/');
  assert.equal(checkNav(web,'will-navigate','https://example.test/login'),false);
  assert.equal(checkNav(web,'will-redirect','file:///some/nonexistent.html'),true);
  assert.equal(checkNav(web,'will-navigate','custom:action'),true);
  assert.deepEqual(web.webContents.popup({url:'https://example.test/about'}),{action:'deny'});
  assert.equal(web.webContents.mainFrame.url,'https://example.test/about');
  assert.deepEqual(web.webContents.popup({url:'file:///some/nonexistent.html'}),{action:'deny'});
  assert.equal(web.webContents.mainFrame.url,'https://example.test/about');
});
test('openPath retains video/folder workflow but refuses non-media and symlink to non-media',async()=>{
  shellCalls.length=0;
  const video=write('episode.mkv','synthetic');const unrelated=write('unrelated.txt','fixture');
  const deceptive=path.join(root,'alias.mp4');fs.symlinkSync(unrelated,deceptive);
  assert.equal(await invoke('path:open',[root]),'');
  assert.equal(await invoke('path:open',[video]),'');
  assert.deepEqual(shellCalls,[['path',fs.realpathSync(root)],['path',fs.realpathSync(video)]]);
  for(const invalid of [unrelated,deceptive,'episode.mkv','',null]){
    const result=await invoke('path:open',[invalid]);assert.equal(typeof result,'string');assert.notEqual(result,'');
  }
  assert.equal(shellCalls.length,2);
});
test('invalid library saves are rejected and do not replace older state',async()=>{
  await invoke('data:save',[sample]);
  for(const invalid of [null,{},[],{library:null},{library:[]},{library:'wrong'}]) await assert.rejects(invoke('data:save',[invalid]));
  assert.deepEqual(await invoke('data:load'),sample);
});
test('stale .tmp link cannot overwrite unrelated data',async()=>{
  const data=await invoke('data:path');const victim=write('untouched.txt','keep me');
  const tmp=data+'.tmp';fs.symlinkSync(victim,tmp);
  try {
    assert.equal(await invoke('data:save',[sample]),true);
    assert.equal(fs.readFileSync(victim,'utf8'),'keep me');
    assert.deepEqual(await invoke('data:load'),sample);
  } finally {if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
});
test('backup import accepts UTF8 BOM legacy JSON, rejects fake structure, handles cancel',async()=>{
  chooseOpen(write('legacy-backup','\ufeff'+JSON.stringify({library:{'7':{title:'Synthetic legacy'}}})));
  assert.deepEqual(await invoke('data:import'),{library:{'7':{title:'Synthetic legacy'}}});
  chooseOpen(write('invalid.json',JSON.stringify({library:[]})));await assert.rejects(invoke('data:import'));
  chooseOpen(write('invalid.json','{"foo":1}'));await assert.rejects(invoke('data:import'));
  openChoice={canceled:true,filePaths:[]};assert.equal(await invoke('data:import'),null);
});
test('backup export creates chosen JSON atomically; invalid structure/cancel leave destination untouched',async()=>{
  const out=write('backup.json','previous');chooseSave(out);
  assert.equal(await invoke('data:export',[sample]),true);assert.deepEqual(JSON.parse(fs.readFileSync(out,'utf8')),sample);
  const before=dialogs.length;
  await assert.rejects(invoke('data:export',[{library:[]}])) ;assert.equal(dialogs.length,before);
  const named=write('my-legacy-backup','previous');chooseSave(named);
  assert.equal(await invoke('data:export',[sample]),true);assert.deepEqual(JSON.parse(fs.readFileSync(named,'utf8')),sample);
  chooseSave(path.join(root,'missing-directory','backup.json'));await assert.rejects(invoke('data:export',[sample]));
  saveChoice={canceled:true};assert.equal(await invoke('data:export',[sample]),false);
  assert.equal(fs.readdirSync(root).filter(n=>n.endsWith('.tmp')).length,0);
});
test('text import accepts real csv, uppercase .GZ and MAL gzip; rejects malformed options/unselected extension',async()=>{
  chooseOpen(write('list.csv','title,score\nSynthetic,1\n'));
  assert.equal((await invoke('file:openText',[{title:'Import Anixart',extensions:['csv','json','txt']}])).text,'title,score\nSynthetic,1\n');
  const xml='<myanimelist><anime/></myanimelist>';chooseOpen(write('list.XML.GZ',zlib.gzipSync(xml)));
  assert.equal((await invoke('file:openText',[{extensions:['xml','gz']}])).text,xml);
  const before=dialogs.length;
  await assert.rejects(invoke('file:openText',[{extensions:['*']}])) ;assert.equal(dialogs.length,before);
  chooseOpen(write('unselected.txt','not a MAL list'));await assert.rejects(invoke('file:openText',[{extensions:['xml','gz']}]));
});
test('large regular import is rejected before loading',async()=>{
  const limit=64*1024*1024;const big=write('huge.txt','');fs.truncateSync(big,limit+1);
  chooseOpen(big);await assert.rejects(invoke('file:openText',[{extensions:['txt']}]),/слишком/);
});
test('oversize gzip decompression is bounded',async()=>{
  const limit=64*1024*1024;const bomb=write('huge.gz',zlib.gzipSync(Buffer.alloc(limit+1,'a')));chooseOpen(bomb);
  await assert.rejects(invoke('file:openText',[{extensions:['gz']}]),/большой/);
});
test('recap saves real PNG data and strips a path-like default name; fake image rejected before dialog',async()=>{
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aH68AAAAASUVORK5CYII=','base64');
  const out=path.join(root,'recap.png');chooseSave(out);
  assert.equal(await invoke('file:saveImage',[{dataUrl:'data:image/png;base64,'+png.toString('base64'),fileName:'../my-image.png'}]),out);
  assert.deepEqual(fs.readFileSync(out),png);
  assert.equal(dialogs.at(-1)[1].defaultPath,'my-image.png');
  const before=dialogs.length;
  await assert.rejects(invoke('file:saveImage',[{dataUrl:'data:image/png;base64,'+Buffer.from('not an image').toString('base64'),fileName:'recap.png'}]));
  assert.equal(dialogs.length,before);
});

test('Linux autostart is idempotent and does not follow a stale link', {skip: process.platform!=='linux'}, async()=>{
  const dir=path.join(root,'home','.config','autostart'), file=path.join(dir,'tsuzuki.desktop');
  assert.deepEqual(await invoke('autostart:set',[false]),{ok:true});
  fs.mkdirSync(dir,{recursive:true});
  const unrelated=write('autostart-untouched.txt','keep me');fs.symlinkSync(unrelated,file);
  assert.deepEqual(await invoke('autostart:set',[true]),{ok:true});
  assert.equal(fs.readFileSync(unrelated,'utf8'),'keep me');assert.match(fs.readFileSync(file,'utf8'),/Name=Tsuzuki/);
  assert.deepEqual(await invoke('autostart:set',[false]),{ok:true});
  assert.deepEqual(await invoke('autostart:set',[false]),{ok:true});
});
