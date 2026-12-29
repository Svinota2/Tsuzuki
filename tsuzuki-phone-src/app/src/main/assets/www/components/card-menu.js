import { CONFIG } from '../config.js';
import { getEntry, setStatus } from '../store.js';
import { getAnime } from '../api/shikimori.js';
import { esc, toast } from '../utils.js';
import { animeFromEntry } from '../views/anime.js';

export function installCardMenu() {
  document.addEventListener('contextmenu', event => {
    const card = event.target.closest('.card[data-open]');
    if (!card) return;
    event.preventDefault();
    if (document.querySelector('.card-menu[open]')) return;
    const opener = document.activeElement;
    const route = location.hash;
    const id = card.dataset.open;
    const entry = getEntry(id);
    const dialog = document.createElement('dialog');
    dialog.className = 'card-menu';
    dialog.setAttribute('aria-label', 'Переместить в список');
    dialog.innerHTML = '<header class="card-menu-head">Переместить в список</header>' + CONFIG.STATUSES.map(s => `<button class="btn" value="${esc(s.id)}">${entry?.status === s.id ? '✓ ' : ''}${esc(s.label)}</button>`).join('') + '<button type="button" class="btn btn-ghost" data-cancel>Отмена</button>';
    document.body.append(dialog);
    dialog.showModal();
    dialog.querySelector('[data-cancel]').focus({preventScroll:true});
    const scale = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
    const rect = card.getBoundingClientRect();
    const x = event.clientX || rect.left + rect.width/2;
    const y = event.clientY || rect.top + rect.height/2;
    dialog.style.left = Math.max(8, Math.min(x/scale, innerWidth/scale-dialog.offsetWidth-8)) + 'px';
    dialog.style.top = Math.max(8, Math.min(y/scale, innerHeight/scale-dialog.offsetHeight-8)) + 'px';
    const previousBack = window.closeTsStudio;
    const dismiss = () => { if (!dialog.open) return false; dialog.close(); return true; };
    window.closeTsStudio = dismiss;
    window.addEventListener('hashchange',dismiss);
    dialog.onclose = () => {
      window.removeEventListener('hashchange',dismiss);
      if(window.closeTsStudio===dismiss) window.closeTsStudio=previousBack;
      dialog.remove();
      if(location.hash===route && opener?.isConnected && opener!==document.body) opener.focus({preventScroll:true});
    };
    dialog.onclick = async e => {
      const button = e.target.closest('button');
      if (!button && e.target!==dialog) return;
      dialog.close();
      if (!button || button.hasAttribute('data-cancel')) return;
      try {
        const anime = entry ? { ...animeFromEntry(entry), genres: undefined, score: entry.shikiScore } : await getAnime(id);
        if (!anime) throw new Error('Тайтл не найден');
        setStatus(anime, button.value);
        const badge = card.querySelector('.card-badge') || document.createElement('span');
        const status = CONFIG.STATUSES.find(s => s.id === button.value);
        badge.className = 'card-badge';
        badge.style.background = status.color;
        badge.title = status.label;
        card.querySelector('.card-poster')?.append(badge);
        toast(status.label, 'ok');
      } catch (err) { toast(err.message, 'error'); }
    };
  });
}
