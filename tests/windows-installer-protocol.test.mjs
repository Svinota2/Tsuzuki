import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { hasRestartProtocol } from '../tsuzuki-src/tools/installer-protocol.mjs';

// Minimal synthetic PE/resource model. Both actual custom and an unmarked
// NSIS stub were also compiled and verified with this checker in QA.
function peWithVersionResource(markerType = 1, value = '1') {
  const b = Buffer.alloc(4096);
  b.write('MZ',0,'ascii');b.writeUInt32LE(128,60);
  b.writeUInt32LE(0x4550,128);
  b.writeUInt16LE(1,134);b.writeUInt16LE(224,148);
  const optional=152;b.writeUInt16LE(0x10b,optional);
  b.writeUInt32LE(0x1000,optional+112);b.writeUInt32LE(1024,optional+116);
  const section=optional+224;
  b.writeUInt32LE(0x1000,section+12);b.writeUInt32LE(1024,section+16);b.writeUInt32LE(512,section+20);
  const resource=512;
  const dir=(offset,key,target)=>{
    b.writeUInt16LE(1,resource+offset+14);
    b.writeUInt32LE(key,resource+offset+16);
    b.writeUInt32LE(target,resource+offset+20);
  };
  dir(0,16,0x80000020);dir(32,1,0x80000040);dir(64,1033,96);
  b.writeUInt32LE(0x1080,resource+96);b.writeUInt32LE(256,resource+100);
  const stamp=resource+128, key=Buffer.from('TsuzukiRestartProtocol\0','utf16le');
  const val=Buffer.from(value+'\0','utf16le'), off=Math.ceil((6+key.length)/4)*4;
  b.writeUInt16LE(off+val.length,stamp);b.writeUInt16LE(val.length/2,stamp+2);b.writeUInt16LE(markerType,stamp+4);
  key.copy(b,stamp+6);val.copy(b,stamp+off);
  return b;
}

test('restart protocol means exact marked text string inside PE RT_VERSION resource',()=>{
  assert.equal(hasRestartProtocol(peWithVersionResource()),true);
  assert.equal(hasRestartProtocol(peWithVersionResource(0)),false);
  assert.equal(hasRestartProtocol(peWithVersionResource(1,'2')),false);
  const bad=peWithVersionResource();bad.writeUInt32LE(17,512+16);
  assert.equal(hasRestartProtocol(bad),false);
  const overlay=Buffer.concat([bad,peWithVersionResource()]);
  assert.equal(hasRestartProtocol(overlay),false);
  assert.equal(hasRestartProtocol(Buffer.from('TsuzukiRestartProtocol')),false);
  assert.equal(hasRestartProtocol(peWithVersionResource().subarray(0,200)),false);
});

test('custom NSIS backward-compatible success path, privilege check, no forced termination',()=>{
  const text=fs.readFileSync(new URL('../tsuzuki-src/tools/build-installer.nsi',import.meta.url),'utf8');
  const code=text.split('\n').filter(l=>!l.trim().startsWith(';')).join('\n');
  assert.match(code,/RequestExecutionLevel user/);
  assert.doesNotMatch(code,/taskkill|TerminateProcess|runas/i);
  assert.match(code,/VIAddVersionKey "TsuzukiRestartProtocol" "1"/);
  assert.match(code,/Function PrepareUpdateHandoff[\s\S]*?StrCmp \$UpdateToken "" handoffDone/);
  assert.match(code,/Function \.onInstSuccess\s+\$\{If\} \$\{Silent\}\s+Call LaunchInstalled/);
  assert.match(code,/!define MUI_FINISHPAGE_RUN_FUNCTION LaunchInstalled/);
  const secureLaunch=code.slice(code.indexOf('Function LaunchInstalled'),code.indexOf('Function .onInstSuccess'));
  assert.ok(secureLaunch.indexOf('GetTokenInformation')<secureLaunch.indexOf('Exec '));
  assert.match(secureLaunch,/StrCmp \$2 "0" 0 launchManual/);
  const section=code.slice(code.indexOf('Section "${APPNAME} (обязательно)"'),code.indexOf('Section "Uninstall"'));
  for(const id of ['File /r','GetTempFileName','${DriveSpace}']) assert.ok(section.indexOf(id)<section.indexOf('Call PrepareUpdateHandoff'));
  assert.ok(section.indexOf('Call PrepareUpdateHandoff')<section.indexOf('CopyFiles /SILENT'));
  assert.match(section,/Push "\$\{APPNAME\}\.exe"\s+Call WaitForImage/);
  assert.match(section,/CopyFiles \/SILENT[^\n]*\n\s*IfErrors installFailed/);
  assert.match(section,/installAbort:\s+Abort/);
});
