// Shared by the renderer and Pages. Preview only changes presentation.
const defaults = {theme:'dark', accent:'#74e3ca', uiScale:100, cardWidth:172, radius:12,
  compact:false, animations:true, contrast:false, spoilers:false};
const groups = [
  ['theme','Тема',[['dark','Ночь'],['dusk','Сумерки'],['oled','OLED'],['light','Бумага']]],
  ['accent','Акцент',[['#74e3ca','Мята'],['#ffac83','Персик'],['#c6abff','Сирень'],['#89caff','Лёд'],['#ff93b2','Сакура']]],
  ['uiScale','Интерфейс',[[90,'90%'],[100,'100%'],[110,'110%'],[120,'120%']]],
  ['cardWidth','Карточки',[[128,'Мелкие'],[172,'Средние'],[216,'Крупные']]],
  ['radius','Углы',[[0,'Прямые'],[12,'Мягкие'],[22,'Круглые']]],
  ['compact','Плотность',[[false,'Свободно'],[true,'Плотно']]],
  ['contrast','Контраст',[[false,'Обычный'],[true,'Высокий']]],
  ['animations','Анимация',[[true,'Системная'],[false,'Без движения']]],
  ['spoilers','Постеры',[[false,'Показать'],[true,'Скрыть']]]
];
const root = document.documentElement;
function normalize(raw) {
  const v = {...defaults};
  for (const [key,,choices] of groups)
    if (choices.some(([value])=>value===raw[key])) v[key] = raw[key];
  for (const [key,lo,hi] of [['uiScale',80,130],['cardWidth',120,260],['radius',0,22]])
    if (Number.isFinite(raw[key])) v[key] = Math.min(hi,Math.max(lo,raw[key]));
  if (/^#[0-9a-f]{6}$/i.test(raw.accent)) v.accent = raw.accent;
  return v;
}
export function paint(raw) {
  const v = normalize(raw);
  root.dataset.theme = v.theme;
  const caption = document.querySelector('.ts-window-caption');
  if (caption && window.api?.integratedCaption) {
    caption.hidden = false;
    window.api.setCaptionTheme(v.theme);
  }
  root.dataset.atelier = '';
  root.classList.toggle('no-anim', !v.animations);
  for (const key of ['compact','contrast','spoilers']) root.classList.toggle('at-'+key,v[key]);
  root.style.zoom = v.uiScale/100;
  const css = (key,value)=>root.style.setProperty('--'+key,value);
  css('card-width',v.cardWidth+'px');
  css('radius',v.radius+'px');
  css('radius-sm',Math.round(v.radius*.66)+'px');
  const colors = v.accent.slice(1).match(/../g).map(c=>parseInt(c,16));
  const light = v.theme==='light';
  const accent = light ? 'rgb('+colors.map(c=>Math.round(c*.45)).join(',')+')' : v.accent;
  css('accent',accent);
  css('at-ink',light || colors[0]*.3+colors[1]*.59+colors[2]*.11<135 ? '#fff':'#091515');
  css('at-tint','rgba('+colors.join(',')+','+(light ? .23 : .13)+')');
  css('at-swatch',v.accent);
}
export function installStudio(read, save) {
  const panel = document.createElement('dialog');
  panel.id='studio';
  panel.setAttribute('aria-labelledby','studio-title');
  panel.innerHTML = `<header><h2 id="studio-title">Оформление</h2><button type="button" data-cancel aria-label="Отменить и закрыть">✕</button></header>
    <section><div class="at-sample"><i></i><div>Предпросмотр<b>Лунная станция</b><progress value="42" max="100"></progress></div><span>▶</span></div>
    ${groups.map(([key,label,choices])=>`<fieldset><legend>${label}</legend><div>${choices.map(([value,text],i)=>
      `<button type="button" data-key="${key}" data-index="${i}" aria-label="${text}">${key==='accent'?`<i style="background:${value}"></i>`:text}</button>`).join('')}</div></fieldset>`).join('')}
    <p role="status"></p></section>
    <footer><button type="button" data-reset>Сбросить</button><button type="button" data-save>Сохранить</button></footer>`;
  document.body.append(panel);
  let draft, opener, route;
  function update(){
    paint(draft);
    for(const button of panel.querySelectorAll('[data-key]')){
      const {key,index}=button.dataset;
      button.setAttribute('aria-pressed',String(draft[key]===groups.find(g=>g[0]===key)[2][index][0]));
    }
    for(const field of panel.querySelectorAll('fieldset')){
      const key=field.querySelector('button').dataset.key;
      const group=groups.find(g=>g[0]===key);
      field.querySelector('legend').textContent=group[1]+(field.querySelector('[aria-pressed=true]')?'':' · '+draft[key]);
    }
  }
  function close(){
    panel.close();
    paint(read());
    if (location.hash === route) (opener?.isConnected ? opener : document.querySelector('#view [data-studio]'))?.focus({preventScroll:true});
  }
  window.closeTsStudio=()=>{if (!panel.open) return false; close(); return true;};
  document.addEventListener('click',event=>{
    const button=event.target.closest('[data-studio]');
    if(!button) return;
    if(panel.open) return;
    opener=button; route=location.hash;
    draft=normalize(read());
    panel.querySelector('[role=status]').textContent='';
    update();
    panel.showModal();
    panel.querySelector('section').scrollTop=0;
    (panel.querySelector('fieldset [aria-pressed=true]') || panel.querySelector('fieldset button'))?.focus();
  });
  panel.addEventListener('click',event=>{
    const b=event.target.closest('button');
    if(!b) return;
    if(b.hasAttribute('data-cancel')) return close();
    if(b.hasAttribute('data-save')){
      try { save(draft); close(); }
      catch { panel.querySelector('[role=status]').textContent='Не удалось сохранить. Проверь доступ к хранилищу.'; }
      return;
    }
    if(b.hasAttribute('data-reset')) draft={...defaults};
    else {
      const {key,index}=b.dataset;
      draft[key]=groups.find(g=>g[0]===key)[2][index][0];
    }
    update();
    b.scrollIntoView({block:'nearest'});
  });
  panel.oncancel=e=>{e.preventDefault();close();};
  window.addEventListener('hashchange',window.closeTsStudio);
  window.addEventListener('keydown',e=>{
    if(!panel.open || !panel.contains(e.target)) return;
    e.stopImmediatePropagation();
    if(['Escape','BrowserBack','Backspace'].includes(e.key)){e.preventDefault();close();return;}
    if(e.key==='Enter' && e.target.tagName==='BUTTON'){
      e.preventDefault();
      if (!e.repeat) e.target.click();
      return;
    }
    if(!e.key.startsWith('Arrow')) return;
    e.preventDefault();
    const rows=[...panel.querySelectorAll('header,fieldset,footer')];
    const row=e.target.closest('header,fieldset,footer');
    if(!row) return;
    const pos=rows.indexOf(row), col=[...row.querySelectorAll('button')].indexOf(e.target);
    const dy=Number(e.key==='ArrowDown')-Number(e.key==='ArrowUp');
    const dx=Number(e.key==='ArrowRight')-Number(e.key==='ArrowLeft');
    const dest=rows[pos+dy]||row;
    const choices=dest.querySelectorAll('button');
    const focus=dy && dest.querySelector('[aria-pressed=true]') || choices[Math.max(0,Math.min(choices.length-1,col+dx))];
    focus.focus();
    dest.scrollIntoView({block:'nearest'});
  },true);
  paint(read());
}
