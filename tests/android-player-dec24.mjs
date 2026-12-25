import assert from 'node:assert/strict';
import fs from 'node:fs';
const root='tsuzuki-phone-src/app/src/main';
const mem=new Map();
globalThis.localStorage={getItem:k=>mem.get(k),setItem:(k,v)=>mem.set(k,v),removeItem:k=>mem.delete(k)};
globalThis.document={addEventListener:()=>{}};
globalThis.window={navigator:{onLine:true},addEventListener:()=>{},api:{
 graphql:async()=>{throw Error('Failed to fetch')},
 shikiGet:async path=>({id:Number(path.split('/').pop()),name:'Fixture',episodes:220,kind:'tv'})
}};
const shiki=await import('../'+root+'/assets/www/api/shikimori.js');
assert.equal(Number((await shiki.getAnime(20)).malId),20);
const unknown=999999999;assert.equal((await shiki.getAnime(unknown)).malId,null);
window.api.graphql=async()=>({data:{animes:[{id:'20',malId:'123'}]}});
assert.equal((await shiki.getAnime(20)).malId,'123');
const src=fs.readFileSync(root+'/assets/www/views/watch.js','utf8');
const cond=src.match(/if \((window\.api\.episodeActions[^]*?)\) \{\n      try \{\n        const \{fetchEpisodeCueCandidates\}/)[1];
const gate=new Function('window','manual','movie','anime','startEp','id','startTr','lengths','return '+cond);
const calls=(opts={})=>gate({api:{episodeActions:true}},opts.manual||null,false,{malId:20,episodes:220},{cueTitleId:'20',season:1,episode:2,...opts.ep},20,{episodes:(opts.seasons||[1,1]).map(season=>({season}))},new Map([[1,220],[2,24]]));
assert.equal(calls(),true);assert.equal(calls({seasons:[1,2]}),false);assert.equal(calls({ep:{cueTitleId:'21'}}),false);assert.equal(calls({ep:{episode:221}}),false);assert.equal(calls({manual:true}),false);
const java=fs.readFileSync(root+'/java/local/tsuzuki/tv/DirectVideoActivity.java','utf8');
assert.match(java,/windowButton = makeButton\("В окне", -1, v -> openVideoWindow\(\)\)/);
assert.match(java,/windowButton.setContentDescription\("Картинка в картинке"\)/);
assert.match(java,/boolean ready = supported && canControlPip\(\)/);
assert.match(java,/if \(!PhoneVideoWindow.available\(this\)\)/);
assert.match(java,/android.settings.PICTURE_IN_PICTURE_SETTINGS/);
assert.match(java,/setNegativeButton\("Отмена", null\)/);
assert.match(src,/Режим «В окне» и пропуск опенинга доступны только в собственном плеере/);
const pip=fs.readFileSync(root+'/java/local/tsuzuki/tv/PhoneVideoWindow.java','utf8');
assert.match(pip,/Build.VERSION.SDK_INT >= 26 && activity.getPackageManager/);
assert.match(pip,/FEATURE_PICTURE_IN_PICTURE/);
assert.match(java,/Math\.abs\(d-duration\)>1000/);
const manifest=fs.readFileSync(root+'/AndroidManifest.xml','utf8');
assert.match(manifest,/android:supportsPictureInPicture="true"/);
assert.doesNotMatch(manifest,/SYSTEM_ALERT_WINDOW/);
assert.match(manifest,/android:screenOrientation="user"/);
console.log('PASS actual getAnime REST same-ID/unknown/GraphQL priority; actual selected-translation condition; native PiP wiring and cue duration guard');
