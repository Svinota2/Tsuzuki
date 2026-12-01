import { api, configured } from './cloud-api.js';
import { mountAuth } from './auth-form.js';
import { initPlayer, openPlayer, enterPlayer, pausePlayer } from './players.js';

const $ = id => document.getElementById(id);
let login=null, pending=null, version=0, toastTimer, localUrl;
const labels={planned:'Р‘СѓРґСѓ СЃРјРѕС‚СЂРµС‚СЊ',watching:'РЎРјРѕС‚СЂСЋ',completed:'РџСЂРѕСЃРјРѕС‚СЂРµРЅРѕ',on_hold:'РћС‚Р»РѕР¶РµРЅРѕ',dropped:'Р‘СЂРѕС€РµРЅРѕ'};
function note(text) {
  $('message').textContent=text;
  clearTimeout(toastTimer);
  toastTimer=setTimeout(()=>$('message').textContent='',4500);
}
function setUser(value){
  login=value;
  $('profile').textContent=login ? '@'+login : 'Р’РѕР№С‚Рё';
  $('logged').hidden=!login; $('auth').hidden=!!login;
  $('who').textContent=login||'';
  if(!login){$('account-count').textContent='вЂ”';$('account-watching').textContent='вЂ”';$('account-completed').textContent='вЂ”';}
}
async function accountStats(){
  if(!login)return;
  try{
    const rows=await api('library');
    $('account-count').textContent=rows.length;
    $('account-watching').textContent=rows.filter(a=>a.status==='watching').length;
    $('account-completed').textContent=rows.filter(a=>a.status==='completed').length;
  }catch(e){note(e.message);}
}
function el(tag,text,cls){
  const n=document.createElement(tag); if(text)n.textContent=text; if(cls)n.className=cls; return n;
}
function button(label,act,cls){
  const b=el('button',label,cls);
  b.onclick=async()=>{b.disabled=true;try{await act();}catch(e){note(e.message);}finally{b.disabled=false;}};
  return b;
}
async function catalog(){
  const rev=++version;
  $('catalog-state').textContent='Р—Р°РіСЂСѓР¶Р°РµРј РєР°С‚Р°Р»РѕРівЂ¦'; $('titles').replaceChildren();
  try{
    const rows=await api('catalog?q='+encodeURIComponent($('search').elements.q.value.trim()));
    if(rev!==version)return;
    $('catalog-state').textContent=rows.length?'':'РџРѕ СЌС‚РѕРјСѓ Р·Р°РїСЂРѕСЃСѓ РЅРёС‡РµРіРѕ РЅРµ РЅР°Р№РґРµРЅРѕ.';
    if(rows.length && !$('search').elements.q.value.trim()){
      const a=rows[0], feature=el('article',null,'feature');
      const art=el('img');art.src=a.poster;art.alt='';feature.append(art);
      const copy=el('div',null,'feature-copy');
      copy.append(el('small',[a.year,...a.genres.slice(0,2)].filter(Boolean).join('  В·  ')),el('h2',a.title));
      if(a.original!==a.title)copy.append(el('p',a.original));
      copy.append(button('Р”РѕР±Р°РІРёС‚СЊ РІ Р±РёР±Р»РёРѕС‚РµРєСѓ',async()=>{
        if(!login){pending=a;location.hash='account';return;}
        await api('library','POST',a);note('РўР°Р№С‚Р» РІ Р±РёР±Р»РёРѕС‚РµРєРµ');
      },'add'));
      copy.append(button('РЎРјРѕС‚СЂРµС‚СЊ',()=>openPlayer(a.title,a.original,a.episodes,a.id)));
      feature.append(copy);$('titles').append(feature,el('h2','РџРѕРїСѓР»СЏСЂРЅС‹Рµ С‚Р°Р№С‚Р»С‹','shelf-title'));
    }
    for(const a of rows){
      const card=el('article',null,'card');
      const poster=el(a.poster?'img':'div',null,'poster');
      if(a.poster){poster.src=a.poster;poster.alt='';poster.loading='lazy';}
      const meta=[a.year,a.episodes ? a.episodes+' СЃРµСЂ.' : '',Number(a.score)>0?'в… '+a.score:''].filter(Boolean).join(' В· ');
      card.append(poster,el('strong',a.title),el('small',meta),button('Р’ Р±РёР±Р»РёРѕС‚РµРєСѓ',async()=>{
        if(!login){pending=a;location.hash='account';note('Р’РѕР№РґРёС‚Рµ, С‡С‚РѕР±С‹ СЃРѕС…СЂР°РЅРёС‚СЊ С‚Р°Р№С‚Р»');return;}
        await api('library','POST',a);note('РўР°Р№С‚Р» РІ Р±РёР±Р»РёРѕС‚РµРєРµ');
      },'add'),button('РЎРјРѕС‚СЂРµС‚СЊ',()=>openPlayer(a.title,a.original,a.episodes,a.id)));
      $('titles').append(card);
    }
  }catch(e){if(rev===version)$('catalog-state').textContent=e.message;}
}
async function library(){
  const rev=++version, root=$('entries');root.replaceChildren();
  if(!login){root.append(button('Р’РѕР№С‚Рё РІ Р°РєРєР°СѓРЅС‚',()=>location.hash='account'));return;}
  const rows=await api('library');
  if(rev!==version)return;
  if(!rows.length)root.append(el('p','РџРѕРєР° РїСѓСЃС‚Рѕ. Р”РѕР±Р°РІСЊС‚Рµ РїРµСЂРІС‹Р№ С‚Р°Р№С‚Р» РёР· РєР°С‚Р°Р»РѕРіР°.'));
  for(const a of rows){
    const row=el('article',null,'row'),controls=el('div',null,'controls'),select=el('select');
    select.setAttribute('aria-label','РЎС‚Р°С‚СѓСЃ '+a.title);
    for(const [key,value] of Object.entries(labels))select.add(new Option(value,key,false,key===a.status));
    select.onchange=async()=>{
      select.disabled=true;
      try{await api('library','PATCH',{id:a.id,status:select.value});a.status=select.value;}
      catch(e){select.value=a.status;note(e.message);}finally{select.disabled=false;}
    };
    const counter=el('span','РЎРµСЂРёР№: '+a.watched);
    const change=async delta=>{await api('library','PATCH',{id:a.id,delta});await library();};
    controls.append(button('в€’',()=>change(-1)),counter,button('+',()=>change(1)),button('РЎРјРѕС‚СЂРµС‚СЊ',()=>openPlayer(a.title,'',0,a.id)),select,button('РЈРґР°Р»РёС‚СЊ',async()=>{
      if(confirm('РЈРґР°Р»РёС‚СЊ В«'+a.title+'В» РёР· Р±РёР±Р»РёРѕС‚РµРєРё?')){await api('library','DELETE',{id:a.id});await library();}
    }));
    row.append(el('h2',a.title),controls);root.append(row);
  }
}
async function render(){
  const section=location.hash.slice(1);
  const current=['library','player','account'].includes(section)?section:'catalog';
  version++;
  document.querySelectorAll('main section').forEach(n=>n.hidden=n.id!==current);
  document.querySelectorAll('nav a').forEach(a=>a.setAttribute('aria-current',a.hash==='#'+current?'page':'false'));
  if(current==='player')enterPlayer();else pausePlayer();
  try{if(current==='catalog')await catalog();if(current==='library')await library();if(current==='account')await accountStats();}catch(e){note(e.message);}
}
$('logout').onclick=async()=>{try{await api('logout','POST',{});pending=null;setUser(null);$('entries').replaceChildren();note('Р’С‹ РІС‹С€Р»Рё РёР· Р°РєРєР°СѓРЅС‚Р°');}catch(e){note(e.message);}};
$('search').onsubmit=e=>{e.preventDefault();catalog();};
function accountHint(text) {
  const hint=$('auth-hint');
  hint.textContent=text; hint.hidden=!text;
}
if(configured){
  mountAuth($('auth'),{
    initial:new URLSearchParams(location.search).get('mode')==='register'?'register':'login',
    notify: accountHint,
    async onLogin(email){
      setUser(email);
      accountHint('');
      if(pending){
        try{await api('library','POST',pending);pending=null;}
        catch(err){note(err.message);}
      }
      location.hash='library';
    }
  });
}else{
  accountHint('РћР±Р»Р°С‡РЅС‹Рµ Р°РєРєР°СѓРЅС‚С‹ РµС‰С‘ РЅРµ РїРѕРґРєР»СЋС‡РµРЅС‹.');
}try{setUser((await api('me')).login);}catch(e){note('РќРµ СѓРґР°Р»РѕСЃСЊ РїСЂРѕРІРµСЂРёС‚СЊ РІС…РѕРґ');}
window.addEventListener('hashchange',render);
window.addEventListener('pageshow',async e=>{if(e.persisted){try{setUser((await api('me')).login);render();}catch(err){note(err.message);}}});
render();
