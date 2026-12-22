// Confirmed choices are local only and do not establish playback rights.
import { CONFIG } from '../config.js';
import { esc, titleOf } from '../utils.js';

const accepted = new Set();
const providerKeys = new Set(['kodik', 'libria', 'watch-party:anilibria']);
const choiceKey = provider => 'tsuzuki.source-notice.v1.' + provider;
const providerFor = key => providerKeys.has(key) ? key : /^(kodik|libria):[0-9]+$/.exec(key)?.[1];
function remembered(provider) {
  try { return provider && localStorage.getItem(choiceKey(provider)) === 'yes'; }
  catch { return false; }
}
export function resetSourceChoices() {
  accepted.clear();
  try { for (const provider of providerKeys) localStorage.removeItem(choiceKey(provider)); }
  catch { return false; }
  return true;
}
let dismissActive = null;

export function officialSearchHtml() {
  return `<section class="wc-official" aria-label="Официальные сервисы"><h3>Искать в онлайн-кинотеатрах</h3>
    <p class="wc-sub">Наличие тайтла зависит от сервиса.</p>
    <div class="wc-service-grid">${CONFIG.SERVICES.map((s, i) => `<button type="button" class="btn wc-service" data-official-search="${i}" aria-label="Искать на сервисе ${esc(s.name)}"><span>${esc(s.name)}</span><span class="wc-external-mark" aria-hidden="true">↗</span></button>`).join('')}</div></section>`;
}

export function openOfficialSearch(button, anime) {
  const service = CONFIG.SERVICES[button.dataset.officialSearch];
  if (!service?.search || !service.search.includes('{q}')) return;
  const title = service.lang === 'en' ? (anime.english || anime.name || titleOf(anime)) : titleOf(anime);
  const url = new URL(service.search.replace('{q}', encodeURIComponent(title)));
  if (url.protocol === 'https:' && !url.username && !url.password) window.api.openExternal(url.href);
}

export function allowSource(root, key, label) {
  if (!root.isConnected) return Promise.resolve(false);
  if (dismissActive) return Promise.resolve(false); // ignore a duplicate action; never open a second source
  const provider = providerFor(key);
  if (accepted.has(key) || remembered(provider)) return Promise.resolve(true);
  const route = location.hash;
  const opener = document.activeElement;
  const back = document.createElement('div');
  back.className = 'modal-backdrop'; back.dataset.sourceNotice = '';
  back.innerHTML = `<section class="modal-box" role="dialog" aria-modal="true" aria-labelledby="source-notice-title" aria-describedby="source-notice-text">
    <div class="modal-head"><h2 id="source-notice-title" class="modal-title">Сторонний источник</h2></div>
    <p class="modal-text" id="source-notice-text">Вы собираетесь открыть <strong data-label></strong>. Доступность видео и условия просмотра определяет сторонний сервис. Разрешение правообладателя на показ конкретного видео не подтверждено. Используйте источники, у которых есть разрешение правообладателя.</p>
    ${provider ? '<label class="source-remember"><input type="checkbox" data-remember> Больше не спрашивать для этого источника</label>' : ''}
    <a class="btn btn-ghost" href="#/rights" data-rights>Правообладателям</a>
    <div class="modal-actions"><button class="btn btn-ghost" type="button" data-cancel>Отмена</button><button class="btn btn-accent" type="button" data-open>Понятно, открыть</button></div></section>`;
  back.querySelector('[data-label]').textContent = label;
  const cancel = back.querySelector('[data-cancel]'), ok = back.querySelector('[data-open]'), rights = back.querySelector('[data-rights]');
  const remember = back.querySelector('[data-remember]');
  const items = [rights, ...(remember ? [remember] : []), cancel, ok];
  const previous = window.closeTsStudio;
  return new Promise(resolve => {
    let done = false;
    function finish(yes) {
      if (done) return;
      done = true;
      const sameRoute = route === location.hash && root.isConnected;
      const result = yes === true && sameRoute;
      if (result) {
        accepted.add(key);
        if (provider && remember?.checked) {
          try { localStorage.setItem(choiceKey(provider), 'yes'); } catch { /* local storage unavailable */ }
        }
      }
      if (window.closeTsStudio === goBack) window.closeTsStudio = previous;
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('hashchange', onNavigate);
      document.removeEventListener('focusin', keepFocus, true);
      dismissActive = null;
      back.remove();
      if (sameRoute && opener?.isConnected && opener !== document.body) opener.focus?.({preventScroll:true});
      resolve(result);
    }
    function goBack() { finish(false); return true; }
    function onNavigate() { finish(false); }
    function keepFocus(e) { if (!back.contains(e.target)) cancel.focus(); }
    function onKey(e) {
      const active = document.activeElement, i = items.indexOf(active);
      const stop = () => { e.preventDefault(); e.stopImmediatePropagation(); };
      if (['Escape','BrowserBack','GoBack'].includes(e.key)) { stop(); finish(false); }
      else if (['Tab','ArrowLeft','ArrowUp','ArrowDown','ArrowRight'].includes(e.key)) {
        stop(); const step = (e.key === 'Tab' && e.shiftKey) || e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1;
        items[(i + step + items.length) % items.length].focus();
      } else if (e.key === 'Enter' || e.key === ' ') {
        stop(); if (!e.repeat) (items[i] || cancel).click();
      }
    }
    cancel.onclick = goBack; ok.onclick = () => finish(true);
    rights.onclick = () => finish(false);
    back.onclick = e => { if (e.target === back) finish(false); };
    window.closeTsStudio = goBack;
    dismissActive = goBack;
    window.addEventListener('keydown',onKey,true);
    window.addEventListener('hashchange',onNavigate);
    document.addEventListener('focusin',keepFocus,true);
    document.body.appendChild(back); cancel.focus();
  });
}
