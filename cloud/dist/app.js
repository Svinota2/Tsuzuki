import { mountWatchParty } from './watch-party/watch-party.js';
import { api, configured } from './cloud-api.js';
import { mountAuth } from './auth-form.js';
import { initPlayer, openPlayer, enterPlayer, pausePlayer } from './players.js';

const $ = id => document.getElementById(id);
let unmountWatchParty;
let login=null, pending=null, version=0, toastTimer, localUrl;
const labels={planned:'Буду смотреть',watching:'Смотрю',completed:'Просмотрено',on_hold:'Отложено',dropped:'Брошено'};
function note(text) {
  $('message').textContent=text;
  clearTimeout(toastTimer);
  toastTimer=setTimeout(()=>$('message').textContent='',4500);
}
const AVATAR_KEY='tsuzuki.avatar.v1';
function getAvatar(){try{return localStorage.getItem(AVATAR_KEY)||'';}catch{return '';}}
function paintAvatar(){
  const avatar=document.querySelector('#logged .avatar');
  if(!avatar)return;
  avatar.replaceChildren();
  const data=getAvatar();
  if(data){
    const img=el('img');img.src=data;img.alt='';avatar.append(img);
  } else {
    avatar.textContent=login ? login.slice(0,1).toUpperCase() : '';
  }
  avatar.title=login?'Сменить аватар':'';
}
function pickAvatar(){
  if(!login)return;
  const input=el('input');input.type='file';input.accept='image/png,image/jpeg,image/webp';
  input.addEventListener('change',async()=>{
    const file=input.files && input.files[0];
    if(!file)return;
    try{
      let bitmap=window.createImageBitmap?await createImageBitmap(file):await new Promise((res,rej)=>{const i=new Image();i.onload=()=>res(i);i.onerror=rej;i.src=URL.createObjectURL(file);});
      const size=256, canvas=document.createElement('canvas');canvas.width=size;canvas.height=size;
      const ctx=canvas.getContext('2d');
      const scale=Math.max(size/bitmap.width,size/bitmap.height), w=bitmap.width*scale, h=bitmap.height*scale;
      ctx.drawImage(bitmap,(size-w)/2,(size-h)/2,w,h);
      if(bitmap.close)bitmap.close();
      const dataUrl=canvas.toDataURL('image/jpeg',0.86);
      localStorage.setItem(AVATAR_KEY,dataUrl);
      api('friends','POST',{p_action:'avatar',p_avatar:dataUrl}).catch(()=>{});
      paintAvatar();
      note('Аватар обновлён');
    }catch(e){note('Не удалось прочитать изображение');}
  },{once:true});
  input.click();
}

function friendAvatar(person){
  const node=el('span','','friend-avatar');
  if(person && person.avatar){
    const img=el('img');img.src=person.avatar;img.alt='';node.append(img);
  } else node.textContent=String(person && person.login || '?').slice(0,1).toUpperCase();
  return node;
}
function friendRow(person,actions){
  const row=el('div','','friend-row');
  const body=el('div','','friend-body');
  const name=el('div','','friend-name');
  name.append(el('b',person.login),el('span','друг в Tsuzuki','faint'));
  body.append(friendAvatar(person),name);
  row.append(body,actions);
  return row;
}
function friendActions(){ return el('div','','friend-actions'); }
function friendAction(label,act,cls){
  const b=el('button',label,cls||'btn btn-sm');
  b.type='button';
  b.onclick=async()=>{b.disabled=true;try{await act();}catch(e){note(e.message);}finally{b.disabled=false;}};
  return b;
}
async function loadFriends(){
  if(!login)return;
  const lists=$('friend-lists'); if(!lists)return;
  try{
    const data=await api('friends','POST',{p_action:'list'});
    if(!data || !data.ok)return;
    api('profile','POST',{p_login:login}).then(self=>{const v=$('friend-visibility');if(self&&self.found&&v)v.value=self.library_visibility;}).catch(()=>{});
    const local=getAvatar(), remote=data.me && data.me.avatar || '';
    if(!local && remote){ localStorage.setItem(AVATAR_KEY,remote); paintAvatar(); }
    else if(local && local!==remote){ api('friends','POST',{p_action:'avatar',p_avatar:local}).catch(()=>{}); }
    lists.replaceChildren();
    if(data.incoming && data.incoming.length){
      lists.append(el('h4','Заявки в друзья'));
      for(const person of data.incoming){
        const acts=friendActions();
        acts.append(friendAction('Принять',async()=>{const r=await api('friends','POST',{p_action:'respond',p_id:person.id,p_login:person.login,p_accept:true});if(r&&r.ok){note('Теперь вы друзья');loadFriends();}},'btn btn-sm accent'));
        acts.append(friendAction('Отклонить',async()=>{const r=await api('friends','POST',{p_action:'respond',p_id:person.id,p_login:person.login,p_accept:false});if(r&&r.ok){note('Заявка отклонена');loadFriends();}},'btn btn-sm ghost'));
        lists.append(friendRow(person,acts));
      }
    }
    if(data.friends && data.friends.length){
      lists.append(el('h4','Мои друзья'));
      for(const person of data.friends){
        const acts=friendActions();
        acts.append(friendAction('Библиотека',()=>showFriendProfile(person.login),'btn btn-sm ghost'));
        let allowedHere=true;
        const accessBtn=friendAction('Скрыть библиотеку',async()=>{allowedHere=!allowedHere;const r=await api('friend-access','POST',{p_login:person.login,p_allowed:allowedHere});if(r&&r.ok)accessBtn.textContent=allowedHere?'Скрыть библиотеку':'Разрешить библиотеку';},'btn btn-sm ghost');
        acts.append(accessBtn);
        acts.append(friendAction('Удалить',async()=>{const r=await api('friends','POST',{p_action:'remove',p_login:person.login});if(r&&r.ok){note('Удалён из друзей');loadFriends();}},'btn btn-sm ghost'));
        lists.append(friendRow(person,acts));
      }
    }
    if(data.outgoing && data.outgoing.length){
      lists.append(el('h4','Отправленные заявки'));
      for(const person of data.outgoing) lists.append(friendRow(person,el('span','ждём ответа','faint')));
    }
    if(!data.friends?.length && !data.incoming?.length && !data.outgoing?.length){
      lists.append(el('p','Пока никого нет. Найди друга по логину.','muted'));
    }
  }catch(e){ lists.replaceChildren(el('p','Друзья временно недоступны: '+e.message,'muted')); }
}
function bindFriends(){
  const visibility=$('friend-visibility');
  if(visibility){
    visibility.onchange=async()=>{try{await api('profile-settings','POST',{p_visibility:visibility.value});note('Настройки библиотеки сохранены');}catch(e){note(e.message);}};
  }
  const form=$('friend-search'); if(!form)return;
  form.onsubmit=async(e)=>{
    e.preventDefault();
    if(!login){note('Войдите в аккаунт');return;}
    const loginValue=$('friend-login').value.trim().toLowerCase();
    if(!loginValue)return;
    const result=$('friend-search-result');
    result.replaceChildren(el('p','Ищем…','muted'));
    try{
      const data=await api('friends','POST',{p_action:'find',p_login:loginValue});
      result.replaceChildren();
      if(!data || !data.found){ result.append(el('p',data&&data.self?'Это ты':'Пользователь с таким логином не найден','muted')); return; }
      const acts=friendActions();
      if(data.relation==='friend'){
        acts.append(friendAction('Удалить',async()=>{const r=await api('friends','POST',{p_action:'remove',p_login:data.login});if(r&&r.ok){note('Удалён из друзей');result.replaceChildren();loadFriends();}},'btn btn-sm ghost'));
      } else if(data.relation==='outgoing'){
        acts.append(el('span','Заявка уже отправлена','faint'));
      } else if(data.relation==='incoming'){
        acts.append(friendAction('Принять',async()=>{const r=await api('friends','POST',{p_action:'respond',p_id:data.request_id,p_login:data.login,p_accept:true});if(r&&r.ok){note('Теперь вы друзья');result.replaceChildren();loadFriends();}},'btn btn-sm accent'));
      } else {
        acts.append(friendAction('Добавить',async()=>{const r=await api('friends','POST',{p_action:'request',p_login:data.login});if(r&&r.ok){note(r.accepted?'Теперь вы друзья':'Заявка отправлена');result.replaceChildren();loadFriends();}else note(r&&r.error==='already_friends'?'Уже в друзьях':'Не удалось отправить заявку');},'btn btn-sm accent'));
      }
      result.append(friendRow({login:data.login,avatar:data.avatar},acts));
    }catch(err){ result.replaceChildren(el('p','Поиск недоступен: '+err.message,'muted')); }
  };
}


async function showFriendProfile(loginValue){
  const host=$('friend-profile'); if(!host)return;
  host.replaceChildren(el('p','Загружаем профиль…','muted'));
  try{
    const data=await api('profile','POST',{p_login:loginValue});
    host.replaceChildren();
    if(!data || !data.ok || !data.found){ host.append(el('p',data&&data.error==='not_friends'?'Библиотека доступна только друзьям':'Профиль не найден','muted')); return; }
    const head=el('div','','friend-profile-head');
    head.append(friendAvatar(data),el('h4',data.login),friendAction('Закрыть',async()=>host.replaceChildren(),'btn btn-sm ghost'));
    host.append(head);
    if(data.achievements && data.achievements.length){
      const badges=el('div','','friend-badges');
      for(const a of data.achievements) badges.append(el('span',`${a.icon||'★'} ${a.title||a.id}`,'friend-badge'));
      host.append(el('h5','Достижения'),badges);
    }
    if(!data.library_visible){ host.append(el('p','Пользователь скрыл библиотеку.','muted')); return; }
    host.append(el('h5','Библиотека'));
    if(!data.library || !data.library.length){ host.append(el('p','Библиотека пуста.','muted')); return; }
    const lib=el('div','','friend-library');
    for(const item of data.library){
      const card=el('article','','friend-library-card');
      if(item.poster){const img=el('img');img.src=item.poster;img.alt='';img.loading='lazy';card.append(img);} else card.append(el('div','','friend-library-ph'));
      const info=el('div','','friend-library-info');
      const status=(labels[item.status]||item.status||'');
      info.append(el('b',item.title),el('span',`${status} · серий: ${item.watched||0}`,'faint'));
      card.append(info);lib.append(card);
    }
    host.append(lib);
  }catch(e){ host.replaceChildren(el('p','Профиль недоступен: '+e.message,'muted')); }
}

function setUser(value){
  login=value;
  $('profile').textContent=login ? '@'+login : 'Войти';
  $('logged').hidden=!login; $('auth').hidden=!!login;
  $('who').textContent=login||'';
  paintAvatar();
  if(login){ setTimeout(loadFriends,0); } else { const fl=$('friend-lists'); if(fl) fl.replaceChildren(); }
  if(!login){$('account-count').textContent='—';$('account-watching').textContent='—';$('account-completed').textContent='—';}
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
  const b=el('button',label,cls); b.type='button';
  b.onclick=async()=>{b.disabled=true;try{await act();}catch(e){note(e.message);}finally{b.disabled=false;}};
  return b;
}
async function catalog(){
  const rev=++version;
  $('catalog-state').textContent='Загружаем каталог…'; $('titles').replaceChildren();
  try{
    const rows=await api('catalog?q='+encodeURIComponent($('search').elements.q.value.trim()));
    if(rev!==version)return;
    $('catalog-state').textContent=rows.length?'':'По этому запросу ничего не найдено.';
    if(rows.length && !$('search').elements.q.value.trim()){
      const a=rows[0], feature=el('article',null,'feature');
      if(a.poster){const art=el('img');art.src=a.poster;art.alt='';feature.append(art);}
      const copy=el('div',null,'feature-copy');
      copy.append(el('small',[a.year,...(Array.isArray(a.genres)?a.genres.slice(0,2):[])].filter(Boolean).join('  ·  ')),el('h2',a.title));
      if(a.original!==a.title)copy.append(el('p',a.original));
      copy.append(button('Смотреть',()=>openPlayer(a.title,a.original,a.episodes,a.id),'watch-primary'));
      copy.append(button('Добавить в библиотеку',async()=>{
        if(!login){pending=a;location.hash='account';return;}
        await api('library','POST',a);note('Тайтл в библиотеке');
      },'add'));
      feature.append(copy);$('titles').append(feature,el('h2','Популярные тайтлы','shelf-title'));
    }
    for(const a of rows){
      const card=el('article',null,'card');
      const poster=el(a.poster?'img':'div',null,'poster');
      if(a.poster){poster.src=a.poster;poster.alt='';poster.loading='lazy';}
      const meta=[a.year,a.episodes ? a.episodes+' сер.' : '',Number(a.score)>0?'★ '+a.score:''].filter(Boolean).join(' · ');
      card.append(poster,el('strong',a.title),el('small',meta),button('Смотреть',()=>openPlayer(a.title,a.original,a.episodes,a.id),'watch-primary'),button('В библиотеку',async()=>{
        if(!login){pending=a;location.hash='account';note('Войдите, чтобы сохранить тайтл');return;}
        await api('library','POST',a);note('Тайтл в библиотеке');
      },'add'));
      $('titles').append(card);
    }
  }catch(e){if(rev===version)$('catalog-state').textContent=e.message;}
}
async function library(){
  const rev=++version, root=$('entries');root.replaceChildren();
  if(!login){root.append(button('Войти в аккаунт',()=>location.hash='account'));return;}
  const rows=await api('library');
  if(rev!==version)return;
  if(!rows.length)root.append(el('p','Пока пусто. Добавьте первый тайтл из каталога.'));
  for(const a of rows){
    const row=el('article',null,'row'),controls=el('div',null,'controls'),select=el('select');
    select.setAttribute('aria-label','Статус '+a.title);
    for(const [key,value] of Object.entries(labels))select.add(new Option(value,key,false,key===a.status));
    select.onchange=async()=>{
      select.disabled=true;
      try{await api('library','PATCH',{id:a.id,status:select.value});a.status=select.value;}
      catch(e){select.value=a.status;note(e.message);}finally{select.disabled=false;}
    };
    const counter=el('span','Серий: '+a.watched);
    const change=async delta=>{await api('library','PATCH',{id:a.id,delta});await library();};
    controls.append(button('−',()=>change(-1)),counter,button('+',()=>change(1)),button('Смотреть',()=>openPlayer(a.title,'',0,a.id)),select,button('Удалить',async()=>{
      if(confirm('Удалить «'+a.title+'» из библиотеки?')){await api('library','DELETE',{id:a.id});await library();}
    }));
    row.append(el('h2',a.title),controls);root.append(row);
  }
}
const catalogAnchors=new Set(['anime-search','manga','download','telegram','features']);
let lastRoute='';
async function render(){
  const section=location.hash.slice(1);
  const current=['library','player','account','watch-party'].includes(section)?section:'catalog';
  const routeChanged=current!==lastRoute;
  const jump=catalogAnchors.has(section)?$(section):null;
  if(routeChanged){
    try { window.Telegram?.WebApp?.hideKeyboard?.(); } catch { /* ignore */ }
  }
  document.body.classList.toggle('player-route', current==='player');
  if(routeChanged)version++;
  document.querySelectorAll('main > section').forEach(n=>n.hidden=n.id!==current);
  if(current==='watch-party') {
    unmountWatchParty ??= mountWatchParty($('watch-party'));
  } else if(unmountWatchParty) {
    unmountWatchParty();
    unmountWatchParty=undefined;
    $('watch-party').replaceChildren();
  }
  document.querySelectorAll('.topnav a,.bottomnav a').forEach(a=>a.setAttribute('aria-current',a.hash==='#'+(section==='manga'?'manga':current)?'page':'false'));
  lastRoute=current;
  if(jump){
    jump.scrollIntoView({block:'start'});
    if(section==='anime-search')$('search').elements.q.focus({preventScroll:true});
  }else if(routeChanged){
    window.scrollTo(0,0);
    const heading=$(current).querySelector('h1,h2');
    if(heading&&document.activeElement?.closest('a')){
      heading.tabIndex=-1;
      heading.focus({preventScroll:true});
    }
  }
  if(current==='player')enterPlayer();else pausePlayer();
  try{if(current==='catalog'&&routeChanged)await catalog();if(current==='library')await library();if(current==='account')await accountStats();}catch(e){note(e.message);}
}
$('logout').onclick=async()=>{try{await api('logout','POST',{});pending=null;setUser(null);$('entries').replaceChildren();note('Вы вышли из аккаунта');}catch(e){note(e.message);}};
const avatarEl=document.querySelector('#logged .avatar');
if(avatarEl){
  avatarEl.tabIndex=0;avatarEl.setAttribute('role','button');avatarEl.setAttribute('aria-label','Сменить аватар');
  avatarEl.addEventListener('click',pickAvatar);
  avatarEl.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();pickAvatar();}});
}

bindFriends();
document.querySelector('.skip-link')?.addEventListener('click',event=>{
  event.preventDefault();
  $('main-content').focus();
});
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
  accountHint('Облачные аккаунты ещё не подключены.');
}try{setUser((await api('me')).login);}catch(e){note('Не удалось проверить вход');}
window.addEventListener('hashchange',render);
window.addEventListener('pageshow',async e=>{if(e.persisted){try{setUser((await api('me')).login);render();}catch(err){note(err.message);}}});
render();
