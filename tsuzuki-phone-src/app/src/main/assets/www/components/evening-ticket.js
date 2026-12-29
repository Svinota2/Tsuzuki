import snapshot from '../api/shiki-snapshot.js';
import { isBlocked } from '../api/blocklist.js';
import { listEntries, getContinueWatching } from '../store.js';
import { CONFIG } from '../config.js';
import { esc, plural } from '../utils.js';
import { eveningPlans, guestProgramme } from './evening-plan.js';

const guest = guestProgramme(snapshot);
const source = {planned:'Из планов',watching:'Сейчас смотришь',catalog:'Из каталога'};
const budgets = [25,50,90];
const glyph = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v3a2 2 0 1 0 0 4v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-3a2 2 0 1 0 0-4zM15 5v2m0 3v1m0 3v1m0 3v1"/></svg>';

export function mountTicket(slot) {
  let budget=50, selected='', plans=[], last='';
  slot.innerHTML = '<header class="et-header"><div><p class="et-kicker">'+glyph+' Личный киносеанс</p><h2>Билет на вечер</h2><p class="et-intro">Сколько есть времени на аниме?</p></div>'+
    '<div class="et-times" role="group" aria-label="Время на просмотр">'+budgets.map(b=>'<button type="button" data-budget="'+b+'" aria-pressed="'+(b===budget)+'">'+b+' мин</button>').join('')+'</div></header>'+
    '<div class="et-body" data-result aria-live="polite" aria-atomic="true"></div>';
  const result=slot.querySelector('[data-result]');
  function paint() {
    const current=plans.find(p=>p.id===selected)||plans[0];
    selected=current?.id || '';
    const html=current ? format(current,plans.length,budget) :
      '<div class="et-empty"><strong>Не нашлось тайтла на это время</strong><p>Попробуй другой интервал или добавь тайтл с известной длительностью в планы.</p><a href="#/catalog">Открыть каталог ›</a></div>';
    if(html===last)return;
    const key=result.contains(document.activeElement)?document.activeElement?.dataset.ticketAction:null;
    result.innerHTML=last=html;
    if(key) (result.querySelector('[data-ticket-action="'+key+'"]:not(:disabled)') || slot.querySelector('[aria-pressed=true]'))?.focus({preventScroll:true});
  }
  function refresh() {
    plans=eveningPlans({entries:listEntries('all'),queue:CONFIG.SHOW_CONTINUE?getContinueWatching():[],catalog:guest,budget,blocked:isBlocked});
    paint();
  }
  function click(e) {
    const button=e.target.closest('button[data-budget]');
    if(button) {
      const next=Number(button.dataset.budget);
      if(next===budget || !budgets.includes(next)) return;
      budget=next;selected='';
      for(const opt of slot.querySelectorAll('[data-budget]'))opt.setAttribute('aria-pressed',String(opt===button));
      refresh();return;
    }
    const action=e.target.closest('[data-ticket-action]')?.dataset.ticketAction;
    if(!action) return;
    if(action==='next') {
      const choices=plans.filter(p=>!isBlocked(p.id));
      selected=choices[(choices.findIndex(p=>p.id===selected)+1)%choices.length]?.id||'';
      refresh();
    } else if(action==='open' && isBlocked(selected)) {e.preventDefault();refresh();}
  }
  slot.addEventListener('click',click);
  window.addEventListener('tsuzuki:blocklist-updated',refresh);
  return {refresh,dispose(){slot.removeEventListener('click',click);window.removeEventListener('tsuzuki:blocklist-updated',refresh);}};
}

function format(p,total,budget) {
  const count=p.end-p.start+1;
  const part=p.film ? 'Полный фильм' : (p.season>1?'Сезон '+p.season+' · ':'')+(count===1?'Серия '+p.start:'Серии '+p.start+'–'+p.end);
  const desc=p.resumed ? 'С места остановки' : source[p.source];
  const unit=p.film?'фильм':plural(count,['серия','серии','серий']);
  return '<div class="et-admit"><p class="et-source"><span></span>'+desc+'</p><h3>'+esc(p.title)+'</h3>'+
    '<p class="et-facts">'+part+'<span aria-hidden="true"> / </span>≈ '+p.minutes+' мин</p>'+
    '<div class="et-actions"><a class="et-open" data-ticket-action="open" href="'+esc(p.href)+'">'+(p.resumed?'Продолжить':'К тайтлу')+' <svg aria-hidden="true" viewBox="0 0 16 16"><path d="M3 8h9m-4-4 4 4-4 4"/></svg></a>'+
    '<button type="button" data-ticket-action="next" class="et-next"'+(total<2?' disabled':'')+'>Другой билет</button></div></div>'+
    '<div class="et-stub" aria-hidden="true"><div class="et-seat">СЕАНС / '+budget+'</div><strong>'+String(count).padStart(2,'0')+'</strong><span>'+unit+'</span><div class="et-code"></div></div>';
}
