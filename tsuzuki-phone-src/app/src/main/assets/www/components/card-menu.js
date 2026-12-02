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
    const id = card.dataset.open;
    const entry = getEntry(id);
    const dialog = document.createElement('dialog');
    dialog.className = 'card-menu';
    dialog.setAttribute('aria-label', 'Переместить в список');
    dialog.innerHTML = CONFIG.STATUSES.map(s => `<button class="btn" value="${esc(s.id)}">${entry?.status === s.id ? '✓ ' : ''}${esc(s.label)}</button>`).join('');
    document.body.append(dialog);
    dialog.showModal();
    const scale = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
    dialog.style.left = Math.max(0, Math.min(event.clientX / scale, innerWidth / scale - dialog.offsetWidth)) + 'px';
    dialog.style.top = Math.max(0, Math.min(event.clientY / scale, innerHeight / scale - dialog.offsetHeight)) + 'px';
    dialog.onclose = () => dialog.remove();
    dialog.onclick = async e => {
      const button = e.target.closest('button');
      dialog.close();
      if (!button) return;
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
