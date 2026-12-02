import { esc, titleOf } from '../utils.js';

export function sourceHtml(anime) {
  const types = { manga: 'Манга', light_novel: 'Ранобэ', novel: 'Роман', original: 'Оригинальное произведение', game: 'Игра', visual_novel: 'Визуальная новелла', web_manga: 'Веб-манга', four_koma_manga: 'Ёнкома' };
  const origin = anime.origin;
  const works = (anime.related || []).filter(r => r.manga && String(r.relationKind).toLowerCase() === 'adaptation');
  if (!origin && !works.length) return '';
  return `<h2>Первоисточник</h2><p>${esc(types[origin] || origin || '')}</p>` +
    works.map(r => `<button class="btn" data-external="https://shikimori.io/mangas/${Number(r.manga.id)}">${esc(titleOf(r.manga))}</button>`).join('');
}

export async function titleExtras(mal) {
  try {
    const data = await window.api.anilist(`query($id:Int!){Media(type:ANIME,idMal:$id){reviews(perPage:4,sort:RATING_DESC){nodes{summary siteUrl user{name}}}}}`, {id:Number(mal)});
    const reviews = data?.Media?.reviews?.nodes || [];
    if (!reviews.length) return '';
    return '<h2>Рецензии AniList</h2>' + reviews.map(r => `<article class="box"><p>${esc(r.summary)}</p><button class="btn" data-external="${esc(r.siteUrl)}">Читать · ${esc(r.user?.name || 'AniList')}</button></article>`).join('');
  } catch { return '<p class="muted">Не удалось загрузить рецензии AniList.</p>'; }
}
