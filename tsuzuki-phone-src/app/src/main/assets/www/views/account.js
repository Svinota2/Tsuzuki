import * as store from '../store.js';
import { CONFIG } from '../config.js';
import { api as cloudRequest, storedIdentity, accountContext, contextMatches, ensureAccountContext } from './cloud-api.js';
import { mountAuth } from './auth-form.js';
import { syncNow, cloudSyncOwnerBlocked } from '../api/cloud-sync.js';
import { ACHIEVEMENTS } from '../achievements.js'; // ИЗМЕНЕНО В 1.9.5: общая синхронизация

function element(tag, text, cls) {
  const node=document.createElement(tag);
  if(text) node.textContent=text;
  if(cls) node.className=cls;
  return node;
}

async function pickAvatar(done,request,guard,canStore){
  const input=document.createElement('input');
  input.type='file'; input.accept='image/png,image/jpeg,image/webp';
  input.addEventListener('change',async()=>{
    const file=input.files && input.files[0];
    if(!file) return;
    try{
      const data=await resizeAvatar(file);
      guard();const result=await request('friends','POST',{p_action:'avatar',p_avatar:data});guard();
      if(!result?.ok)throw Error('Не удалось изменить аватар.');
      if(canStore())store.setPref('avatar',data);
      done(data);
    }catch(e){ console.warn('avatar',e); }
  },{once:true});
  input.click();
}

async function resizeAvatar(file){
  let bitmap;
  if(window.createImageBitmap) bitmap=await createImageBitmap(file);
  else bitmap=await new Promise((resolve,reject)=>{const img=new Image();img.onload=()=>resolve(img);img.onerror=reject;img.src=URL.createObjectURL(file);});
  const size=256;
  const canvas=document.createElement('canvas'); canvas.width=size; canvas.height=size;
  const ctx=canvas.getContext('2d');
  const scale=Math.max(size/bitmap.width,size/bitmap.height);
  const w=bitmap.width*scale, h=bitmap.height*scale;
  ctx.drawImage(bitmap,(size-w)/2,(size-h)/2,w,h);
  if(bitmap.close) bitmap.close();
  return canvas.toDataURL('image/jpeg',0.86);
}

export async function render(root) {
  let login, binding=accountContext(), remoteAvatar='';
  const guard=()=>ensureAccountContext(binding);
  const canStore=()=>Boolean(binding?.owner && store.getCloudOwner?.()===binding.owner);
  const request=async(path,method='GET',body,expected=binding)=>{
    ensureAccountContext(expected);
    const result=await cloudRequest(path,method,body,{context:expected});
    if(path!=='logout' && !(path==='me'&&!result?.login))ensureAccountContext(expected);
    return result;
  };
  let actionsOpen=false, friendsOpen=false;
  async function signOut(){
    await request('logout','POST',{});
    if(accountContext())throw Error('На устройстве уже открыт другой аккаунт. Открой профиль снова.');
    binding=null;login=null;actionsOpen=false;friendsOpen=false;feedback.textContent='';form();
  }
  const page=element('div',null,'page account-page');
  const head=element('div',null,'page-head account-page-head');
  const headText=element('div',null,'account-page-title');
  headText.append(element('h1','Профиль','page-title'));
  const syncBadge=element('span',null,'account-sync-badge');
  function syncLabel(text,state='idle'){
    syncBadge.textContent=text;
    syncBadge.setAttribute('data-sync-state',state);
  }
  syncLabel('Подключение…');
  headText.append(syncBadge);
  head.append(headText);
  const feedback=element('p',null,'muted account-feedback');
  feedback.setAttribute('role','status');
  const box=element('div',null,'box account-box');
  root.replaceChildren(page);
  page.append(head,feedback,box);

  function button(text,action,cls='btn') {
    const b=element('button',text,cls);
    b.type='button';
    b.onclick=async()=>{
      b.disabled=true;feedback.textContent='';
      try { if(login)guard();await action(); } catch(e) { feedback.textContent=e.message; }
      finally { b.disabled=false; }
    };
    return b;
  }

  function form(reauthLogin = '') {
    syncLabel(reauthLogin?'Подтверждение входа':'Не выполнен вход');
    box.className='box account-auth-box';
    const intro=element('div',null,'account-auth-intro');
    intro.append(
      element('span','ВХОД','account-overline'),
      element('h3',reauthLogin?'Войти снова в '+reauthLogin:'Войди в Tsuzuki'),
      element('p','Аккаунт по логину и паролю — без почты. Один вход на всех устройствах.','muted')
    );
    const host=element('div',null,'account-auth-host');
    box.replaceChildren(intro,host);
    mountAuth(host,{
      reauthLogin,
      notify:text=>{feedback.textContent=text;},
      inputClass:'input',
      buttonClass:'btn',
      async onLogin(email){binding=accountContext();remoteAvatar='';login=email;syncNow();await openProfile();}
    });
  }

  function stat(value,label) {
    const node=element('div',null,'account-stat');
    node.append(element('strong',String(value)),element('span',label));
    return node;
  }


  function friendAvatar(person){
    const node=element('span',null,'friend-avatar');
    if(person?.avatar){
      const img=element('img',null,'friend-avatar-img'); img.src=person.avatar; img.alt=''; node.append(img);
    } else {
      node.textContent=String(person?.login||'?').slice(0,1).toUpperCase();
    }
    return node;
  }

  function friendRow(person,actions){
    const row=element('div',null,'friend-row');
    const body=element('div',null,'friend-body');
    body.append(friendAvatar(person),element('div',null,'friend-name'));
    body.lastChild.append(element('b',person.login),element('span','друг в Tsuzuki','faint'));
    row.append(body,actions);
    return row;
  }

  function friendsPanel(){
    const expected=binding;
    const request=(path,method,body)=>cloudRequest(path,method,body,{context:expected});
    const guard=()=>ensureAccountContext(expected);
    const panel=element('details',null,'account-friends');
    panel.open=friendsOpen;
    panel.addEventListener('toggle',()=>{if(panel.isConnected)friendsOpen=panel.open;});
    const summary=element('summary',null,'profile-friends-toggle');
    const count=element('span',null,'profile-friends-count');
    summary.append(element('span','Друзья'),count);
    panel.append(summary);
    const form=element('form',null,'friend-search');
    const input=element('input',null,'input');input.placeholder='Логин друга';input.setAttribute('aria-label','Логин друга');input.autocomplete='off';input.name='login';
    const submit=element('button','Найти','btn btn-sm');submit.type='submit';
    form.append(input,submit);
    const settings=element('div',null,'friend-settings');
    const visLabel=element('label',null,'friend-setting-label');
    visLabel.append(element('span','Библиотека для друзей'));
    const vis=element('select',null,'input friend-visibility');
    vis.append(new Option('Показывать всем друзьям','friends'),new Option('Не показывать никому','nobody'));
    visLabel.append(vis);
    vis.onchange=async()=>{try{await request('profile-settings','POST',{p_visibility:vis.value});result.textContent='Настройки библиотеки сохранены';}catch(e){result.textContent=e.message;}};
    settings.append(visLabel);
    const result=element('div',null,'friend-search-result');
    const lists=element('div',null,'friend-lists');
    const profileHost=element('div',null,'friend-profile');
    panel.append(settings,form,result,lists,profileHost);

    const showProfile=async(loginValue)=>{
      profileHost.replaceChildren(element('p','Загружаем профиль…','muted'));
      try{
        const data=await request('profile','POST',{p_login:loginValue});
        profileHost.replaceChildren();
        if(!data?.ok || !data.found){ profileHost.append(element('p',data?.error==='not_friends'?'Библиотека доступна только друзьям':'Профиль не найден','muted')); return; }
        const head=element('div',null,'friend-profile-head');
        head.append(friendAvatar(data),element('h4',data.login),button('Закрыть',()=>profileHost.replaceChildren(),'btn btn-sm btn-ghost'));
        profileHost.append(head);
        if(data.achievements?.length){
          const badges=element('div',null,'friend-badges');
          for(const a of data.achievements) badges.append(element('span',`${a.icon||'★'} ${a.title||a.id}`,'friend-badge'));
          profileHost.append(element('h5','Достижения'),badges);
        }
        if(!data.library_visible){ profileHost.append(element('p','Пользователь скрыл библиотеку.','muted')); return; }
        profileHost.append(element('h5','Библиотека'));
        if(!data.library?.length){ profileHost.append(element('p','Библиотека пуста.','muted')); return; }
        const lib=element('div',null,'friend-library');
        for(const item of data.library){
          const card=element('article',null,'friend-library-card');
          if(item.poster){const img=element('img');img.src=item.poster;img.alt='';img.loading='lazy';card.append(img);}
          else card.append(element('div','','friend-library-ph'));
          const info=element('div',null,'friend-library-info');
          const status=(CONFIG.STATUSES.find(s=>s.id===item.status)||{}).label||item.status||'';
          info.append(element('b',item.title),element('span',`${status} · серий: ${item.watched||0}`,'faint'));
          card.append(info); lib.append(card);
        }
        profileHost.append(lib);
      }catch(e){ profileHost.replaceChildren(element('p','Профиль недоступен: '+e.message,'muted')); }
    };


    const refresh=async()=>{
      try{
        const data=await request('friends','POST',{p_action:'list'});
        guard();if(!data || !data.ok)return;
        const n=data.incoming?.length||0;
        count.textContent=n?'Заявки: '+n:String(data.friends?.length||0);
        count.setAttribute('aria-label',n?'Входящие заявки: '+n:'Друзей: '+count.textContent);
        request('profile','POST',{p_login:login}).then(self=>{ if(self?.found) vis.value=self.library_visibility; }).catch(()=>{});
        guard();
        remoteAvatar=typeof data.me?.avatar==='string'?data.me.avatar:'';
        // Profile refresh is read-only. Only explicit avatar/achievement edits upload.
        const avatar=box.querySelector?.('.account-avatar');
        if(avatar){avatar.replaceChildren();if(remoteAvatar){const img=element('img',null,'account-avatar-img');img.src=remoteAvatar;img.alt='';avatar.append(img);}else avatar.append(element('span',String(login||'?').slice(0,1).toUpperCase(),'account-initial'));}
        lists.replaceChildren();
        if(data.incoming?.length){
          lists.append(element('h4','Заявки в друзья'));
          for(const p of data.incoming){
            const actions=element('div',null,'friend-actions');
            actions.append(button('Принять',async()=>{const r=await request('friends','POST',{p_action:'respond',p_id:p.id,p_login:p.login,p_accept:true});if(r?.ok){result.textContent='Теперь вы друзья';refresh();}},'btn btn-sm btn-accent'));
            actions.append(button('Отклонить',async()=>{const r=await request('friends','POST',{p_action:'respond',p_id:p.id,p_login:p.login,p_accept:false});if(r?.ok){result.textContent='Заявка отклонена';refresh();}},'btn btn-sm btn-ghost'));
            lists.append(friendRow(p,actions));
          }
        }
        if(data.friends?.length){
          lists.append(element('h4','Мои друзья'));
          for(const p of data.friends){
            const actions=element('div',null,'friend-actions');
            actions.append(button('Библиотека',()=>showProfile(p.login),'btn btn-sm btn-ghost'));
            let allowedForFriend=true;
            const accessBtn=button('Скрыть библиотеку',async()=>{allowedForFriend=!allowedForFriend;const r=await request('friend-access','POST',{p_login:p.login,p_allowed:allowedForFriend});if(r?.ok)accessBtn.textContent=allowedForFriend?'Скрыть библиотеку':'Разрешить библиотеку';},'btn btn-sm btn-ghost');
            actions.append(accessBtn);
            actions.append(button('Удалить',async()=>{const r=await request('friends','POST',{p_action:'remove',p_login:p.login});if(r?.ok){result.textContent='Удалён из друзей';refresh();}},'btn btn-sm btn-ghost'));
            lists.append(friendRow(p,actions));
          }
        }
        if(data.outgoing?.length){
          lists.append(element('h4','Отправленные заявки'));
          for(const p of data.outgoing){
            lists.append(friendRow(p,element('span','ждём ответа','faint')));
          }
        }
        if(!data.friends?.length && !data.incoming?.length && !data.outgoing?.length){
          lists.append(element('p','Пока никого нет. Найди друга по логину.','account-empty muted'));
        }
      }catch(e){
        lists.replaceChildren(element('p','Друзья временно недоступны: '+e.message,'account-empty muted'));
      }
    };

    form.onsubmit=async event=>{
      event.preventDefault();
      const loginValue=input.value.trim().toLowerCase();
      if(!loginValue) return;
      result.textContent='Ищем…';
      try{
        const data=await request('friends','POST',{p_action:'find',p_login:loginValue});
        result.replaceChildren();
        if(!data?.found){ result.textContent=data?.self?'Это ты':'Пользователь с таким логином не найден'; return; }
        const actions=element('div',null,'friend-actions');
        if(data.relation==='friend'){
          actions.append(button('Удалить',async()=>{const r=await request('friends','POST',{p_action:'remove',p_login:data.login});if(r?.ok){result.textContent='Удалён из друзей';refresh();}},'btn btn-sm btn-ghost'));
        } else if(data.relation==='outgoing'){
          actions.append(element('span','Заявка уже отправлена','faint'));
        } else if(data.relation==='incoming'){
          actions.append(button('Принять',async()=>{const r=await request('friends','POST',{p_action:'respond',p_id:data.request_id,p_login:data.login,p_accept:true});if(r?.ok){result.textContent='Теперь вы друзья';refresh();}},'btn btn-sm btn-accent'));
        } else {
          actions.append(button('Добавить',async()=>{const r=await request('friends','POST',{p_action:'request',p_login:data.login});if(r?.ok){result.textContent=r.accepted?'Теперь вы друзья':'Заявка отправлена';refresh();}else result.textContent=r?.error==='already_friends'?'Уже в друзьях':'Не удалось отправить заявку';},'btn btn-sm btn-accent'));
        }
        result.append(friendRow({login:data.login,avatar:data.avatar},actions));
      }catch(e){ result.textContent='Поиск недоступен: '+e.message; }
    };
    setTimeout(refresh,0);
    return panel;
  }

  let revision=0;
  async function openProfile(){
    box.className='box account-box';
    box.replaceChildren(element('h3',login),element('p','Вход выполнен. Загружаем библиотеку…','muted'));
    const owner=login;
    try { await library(); }
    catch(error){
      if(!page.isConnected || login!==owner) return;
      if(error.status===401 && !storedIdentity()){
        login=null;
        form();
        feedback.textContent='Сессия истекла. Войди ещё раз.';
        return;
      }
      syncLabel('Библиотека не загружена','warn');
      if(storedIdentity()?.login && storedIdentity().login!==owner){login=null;await restoreProfile();return;}
      box.replaceChildren(element('h3',owner),
        element('p','Вход сохранён. Облачная библиотека пока недоступна. '+error.message,'muted'),
        element('p','Тайтлы и история на устройстве остаются доступны. Можно повторить загрузку позже.','muted'),
        button('Повторить загрузку',openProfile),
        button('Выйти',signOut,'btn btn-ghost'));
    }
  }
  async function library() {
    const current=++revision;
    const owner=login;
    let rows;
    try { rows=await request('library'); }
    catch(error) {
      if(current===revision && page.isConnected && login===owner)
        syncLabel('Библиотека не синхронизирована','warn');
      throw error;
    }
    if(current!==revision || !page.isConnected || !login || login!==owner || !contextMatches(binding))return;
    const blocked=cloudSyncOwnerBlocked(binding), unbound=store.needsCloudBinding?.()||false;
    syncLabel(blocked?'Библиотека другого аккаунта':unbound?'Библиотека не привязана':'Автосинхронизация',blocked||unbound?'warn':'ready');
    box.className='box account-box';
    box.replaceChildren();
    const profile=element('div',null,'account-profile');
    const avatar=element('button',null,'account-avatar');
    avatar.type='button';
    avatar.title='Сменить аватар';
    avatar.setAttribute('aria-label','Сменить аватар');
    const paintAvatar=()=>{
      avatar.replaceChildren();
      const url=remoteAvatar;
      if(url){
        const img=element('img',null,'account-avatar-img');
        img.src=url; img.alt='';
        avatar.append(img);
      } else {
        avatar.append(element('span',String(login||'?').slice(0,1).toUpperCase(),'account-initial'));
      }
    };
    paintAvatar();
    const expected=binding;
    const ownedRequest=(path,method,body)=>request(path,method,body,expected);
    const ownedGuard=()=>ensureAccountContext(expected);
    avatar.addEventListener('click',()=>pickAvatar(data=>{remoteAvatar=data;paintAvatar();},ownedRequest,ownedGuard,canStore));
    const who=element('div',null,'account-who');
    who.append(element('span','Аккаунт Tsuzuki','account-overline'),element('h3',login));
    const refreshButton=button('Обновить',async()=>{await library();syncNow();box.querySelector?.('.profile-refresh')?.focus();},'btn profile-refresh');
    refreshButton.setAttribute('aria-label','Обновить библиотеку');
    refreshButton.title='Обновить библиотеку';
    const more=element('button','Ещё','btn profile-more');
    more.type='button';more.id='profile-actions-toggle';
    more.setAttribute('aria-label','Действия аккаунта');more.title='Действия аккаунта';
    more.setAttribute('aria-controls','profile-action-panel');
    const toolbar=element('div',null,'account-toolbar');
    toolbar.id='profile-action-panel';
    toolbar.setAttribute('role','group');toolbar.setAttribute('aria-labelledby',more.id);
    function showActions(open){
      actionsOpen=open;toolbar.hidden=!open;more.setAttribute('aria-expanded',String(open));
    }
    showActions(actionsOpen||unbound);
    more.onclick=()=>showActions(toolbar.hidden);
    toolbar.addEventListener('keydown',e=>{if(e.key==='Escape'){showActions(false);more.focus();}});
    profile.append(avatar,who,refreshButton,more);
    const resetPhoto=button('Сбросить фото',async()=>{
      const result=await ownedRequest('friends','POST',{p_action:'avatar',p_avatar:''});ownedGuard();
      if(!result?.ok)throw Error('Не удалось сбросить аватар.');
      if(canStore())store.setPref('avatar',null);
      remoteAvatar='';paintAvatar();
    },'btn btn-sm btn-ghost');
    box.append(profile);

    const stats=element('div',null,'account-stats');
    stats.append(
      stat(rows.length,'в облаке'),
      stat(rows.filter(a=>a.status==='watching').length,'смотрю'),
      stat(rows.filter(a=>a.status==='completed').length,'просмотрено')
    );
    box.append(stats);

    toolbar.append(
      button(unbound?'Привязать локальную библиотеку':'Мои тайтлы в аккаунт',async()=>{
        ownedGuard();if(cloudSyncOwnerBlocked(expected))throw Error('Локальные данные принадлежат другому аккаунту. Войди в него для синхронизации.');
        // Commit the explicitly selected owner before the first network write.
        if(!expected?.owner || !await store.persistCloudBinding(expected.owner))throw Error('Не удалось привязать локальную библиотеку.');
        ownedGuard();
        const existing=new Set(rows.map(a=>a.id));
        const entries=store.listEntries().filter(e=>e.id>0 && !existing.has(e.id))
          .map(entry=>({id:entry.id,title:entry.title,poster:entry.poster,status:entry.status,watched:entry.watched.length}));
        for(let offset=0;offset<entries.length;offset+=100){
          await ownedRequest('library','POST',entries.slice(offset,offset+100));
        }
        ownedGuard();
        await library();syncNow();
        feedback.textContent=entries.length ? 'Отправлено тайтлов: '+entries.length : 'Все местные тайтлы уже в аккаунте.';
      },'btn btn-sm'),
      button('Недостающие на устройство',async()=>{
        ownedGuard();if(cloudSyncOwnerBlocked(expected)||unbound)throw Error('Сначала привяжи локальную библиотеку к этому аккаунту.');
        const missing=rows.filter(a=>!store.getEntry(a.id));
        const result=store.importRates(missing.map(a=>({anime:{id:a.id,russian:a.title,poster:{mainUrl:a.poster}},status:a.status,episodes:a.watched})),'skip');
        feedback.textContent='Добавлено на устройство: '+result.added;
      },'btn btn-sm btn-ghost')
    );
    toolbar.append(resetPhoto,button('Выйти',signOut,'btn btn-sm btn-ghost profile-logout'));
    box.append(toolbar);
    if(blocked)box.append(element('p','Автосинхронизация остановлена: локальная библиотека принадлежит другому аккаунту. Данные не удалены и не отправляются. Войди в исходный аккаунт для синхронизации.','muted'));
    else if(unbound)box.append(element('p','У этой локальной библиотеки пока нет подтверждённого владельца. Чтобы объединить её с текущим аккаунтом, нажми «Привязать локальную библиотеку». До этого данные не отправляются.','muted'));

    box.append(friendsPanel());

    if(!rows.length){
      box.append(element('p','В облаке пока пусто. Добавь тайтлы из каталога или перенеси локальную библиотеку.','account-empty muted'));
      return;
    }

    const phoneList=window.__deviceType==='phone';
    const list=element('div',null,'account-cloud-list'+(phoneList?' compact-shelf':''));
    if(phoneList){
      const heading=element('h3','Мои тайтлы','compact-shelf-heading');
      heading.append(element('span',String(rows.length),'compact-shelf-total'));
      list.append(heading);
    }
    for(const a of rows){
      const card=element('article',null,'account-cloud-card');
      const poster=element(a.poster?'img':'span',null,'account-cloud-poster');
      if(a.poster){poster.src=a.poster;poster.alt='';poster.loading='lazy';}
      const content=element(phoneList?'span':'div',null,'account-cloud-content');
      const title=element(phoneList?'strong':'h3',a.title,'account-cloud-title');
      content.append(title);
      const meta=element('div',null,'account-cloud-meta');
      let refreshSummary=()=>{};
      const inlineError=phoneList?element('span',null,'compact-shelf-error'):null;
      if(inlineError)inlineError.setAttribute('role','status');

      const select=element('select',null,'input');
      select.setAttribute('aria-label','Статус '+a.title);
      for(const s of CONFIG.STATUSES) select.add(new Option(s.label,s.id,false,s.id===a.status));
      select.onchange=async()=>{
        select.disabled=true;
        if(inlineError)inlineError.textContent='';
        try{await ownedRequest('library','PATCH',{id:a.id,status:select.value});a.status=select.value;refreshSummary();}
        catch(e){select.value=a.status;(inlineError||feedback).textContent=e.message;}finally{select.disabled=false;}
      };
      const counter=element('span','Серий: '+a.watched,'account-count');
      const actions=element('div',null,'account-cloud-actions');
      const adjust=async delta=>{
        if(inlineError)inlineError.textContent='';
        try{await ownedRequest('library','PATCH',{id:a.id,delta});}
        catch(e){if(!inlineError)throw e;inlineError.textContent=e.message;return;}
        a.watched=Math.max(0,Number(a.watched)+delta);counter.textContent='Серий: '+a.watched;refreshSummary();
      };
      const less=button('−',()=>adjust(-1),'btn btn-sm'),more=button('+',()=>adjust(1),'btn btn-sm');
      less.setAttribute('aria-label','Уменьшить число серий: '+a.title);
      more.setAttribute('aria-label','Увеличить число серий: '+a.title);
      actions.append(less,counter,more);
      meta.append(select,actions);
      if(phoneList){
        const toggle=element('button',null,'compact-shelf-toggle');toggle.type='button';
        const sub=element('span',null,'compact-shelf-sub');
        const status=element('span',null,'compact-shelf-status');
        const episodes=element('span',null,'compact-shelf-episodes');
        const mark=element('span',null,'compact-shelf-chevron');mark.setAttribute('aria-hidden','true');
        sub.append(status,episodes);content.append(sub);toggle.append(poster,content,mark);
        const editor=element('div',null,'compact-shelf-editor');
        editor.id='cloud-edit-'+a.id;editor.hidden=true;editor.append(meta,inlineError);
        toggle.setAttribute('aria-controls',editor.id);toggle.setAttribute('aria-expanded','false');
        toggle.onclick=()=>{
          editor.hidden=!editor.hidden;
          toggle.setAttribute('aria-expanded',String(!editor.hidden));
        };
        editor.addEventListener('keydown',e=>{
          if(e.key==='Escape' && !select.matches(':focus')){e.stopPropagation();editor.hidden=true;toggle.setAttribute('aria-expanded','false');toggle.focus();}
        });
        refreshSummary=()=>{
          const item=CONFIG.STATUSES.find(s=>s.id===a.status);
          status.textContent=item?.label||a.status;
          status.style.setProperty('--shelf-status',item?.color||'var(--accent)');
          episodes.textContent=a.watched+' сер.';
        };
        refreshSummary();card.append(toggle,editor);
      }else{
        content.append(meta);card.append(poster,content);
      }
      list.append(card);
    }
    box.append(list);
  }

  async function restoreProfile(){
    const saved=storedIdentity();
    if(!saved){form();return;}
    syncLabel('Подключение…','idle');
    box.replaceChildren(element('p','Открываем профиль…','muted'));
    try {
      const me=await request('me');
      if(!page.isConnected) return;
      if(!me.login){form();return;}
      login=me.login;feedback.textContent='';await openProfile();
    } catch(e) {
      if(!page.isConnected || (accountContext() && !contextMatches(binding)))return;
      syncLabel('Не синхронизировано','warn');
      feedback.textContent=e.message;
      const currentIdentity=storedIdentity();
      if(!currentIdentity){form();return;}
      box.replaceChildren(element('h3',currentIdentity.login || 'Твой профиль'),
        element('p','Не удалось подтвердить соединение. Вход сохранён на устройстве.','muted'),
        button('Повторить подключение',restoreProfile),
        button('Войти снова без выхода',async()=>{feedback.textContent='';form(currentIdentity.login || '');},'btn btn-ghost'),
        button('Выйти на этом устройстве',signOut,'btn btn-ghost'));
    }
  }
  await restoreProfile();

  const refreshFromCloud=event=>{
    if(!login||!contextMatches(binding))return;
    const status=event?.detail?.status;
    if(status==='owner-blocked')syncLabel('Библиотека другого аккаунта','warn');
    else if(status==='needs-binding')syncLabel('Библиотека не привязана','warn');
    else if(status==='failed')syncLabel('Повторим синхронизацию позже','warn');
    else if(status==='synced')syncLabel('Синхронизировано','ready');
  };
  window.addEventListener('tsuzuki:cloud-sync',refreshFromCloud);
  return ()=>{
    revision++;
    window.removeEventListener('tsuzuki:cloud-sync',refreshFromCloud);
  };
}
