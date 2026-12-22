import { esc, titleOf } from '../utils.js';

export function sourceHtml(anime) {
  const types = { manga: 'Манга', light_novel: 'Ранобэ', novel: 'Роман', original: 'Оригинальное произведение', game: 'Игра', visual_novel: 'Визуальная новелла', web_manga: 'Веб-манга', four_koma_manga: 'Ёнкома' };
  const origin = anime.origin;
  const works = new Map((anime.related || []).filter(r => /^[0-9]+$/.test(String(r.manga?.id)) &&
    String(r.relationKind).toLowerCase() === 'adaptation').map(r => [String(r.manga.id),r.manga]));
  if (!origin && !works.size) return '';
  const buttons = [...works.values()].map(manga => `<button type="button" class="btn title-source-link" data-external="https://shikimori.io/mangas/${Number(manga.id)}">${esc(titleOf(manga))}</button>`).join('');
  return `<section class="title-origin"><h2>Первоисточник</h2>${origin ? `<p>${esc(types[origin] || origin)}</p>` : ''}<div class="title-source-list">${buttons}</div></section>`;
}

export async function titleExtras(mal) {
  try {
    const data = await window.api.anilist(`query($id:Int!){Media(type:ANIME,idMal:$id){reviews(perPage:4,sort:RATING_DESC){nodes{summary siteUrl user{name}}}}}`, {id:Number(mal)});
    const reviews = data?.Media?.reviews?.nodes || [];
    if (!reviews.length) return '';
    return '<h2>Рецензии AniList</h2><div class="title-review-list">' + reviews.map(r => `<article class="box"><p>${esc(r.summary)}</p><button class="btn" data-external="${esc(r.siteUrl)}">Читать · ${esc(r.user?.name || 'AniList')}</button></article>`).join('') + '</div>';
  } catch { return '<p class="muted">Не удалось загрузить рецензии AniList.</p>'; }
}
