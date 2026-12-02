// ============================================================
//  ДОСТИЖЕНИЯ (ДОБАВЛЕНО В 1.4).
//  Каждое достижение — простой вопрос к данным приложения:
//  сколько серий отмечено, сколько оценок, что в истории и т.п.
//  Полученные хранятся в данных (state.achievements: id → дата).
// ============================================================

const MIN = 60 * 1000;

function entries(state) { return Object.values((state && state.library) || {}); }
function episodesWatched(state) { return entries(state).reduce((s, e) => s + (e.watched?.length || 0), 0); }
function titlesCount(state) { return entries(state).length; }
function scored(state) { return entries(state).filter((e) => Number(e.score) > 0).length; }
function completed(state) { return entries(state).filter((e) => e.status === 'completed').length; }
function kindsCount(state) { return new Set(entries(state).map((e) => e.kind).filter(Boolean)).size; }
function statusesCount(state) { return new Set(entries(state).map((e) => e.status).filter(Boolean)).size; }
function historyList(state) { return Array.isArray(state && state.history) ? state.history : []; }
function nightMarks(state) {
  return historyList(state).filter((h) => {
    const d = new Date(h.at);
    const hh = d.getHours();
    return hh >= 3 && hh < 6;
  }).length;
}
function weekEpisodes(state) {
  const limit = Date.now() - 7 * 24 * 60 * MIN;
  return historyList(state).filter((h) => new Date(h.at).getTime() >= limit).length;
}
function longestCompleted(state) {
  return entries(state).reduce((max, e) => (e.status === 'completed' ? Math.max(max, Number(e.episodes) || 0) : max), 0);
}
function ratedAvg(state) {
  const list = entries(state).filter((e) => Number(e.score) > 0);
  if (!list.length) return 0;
  return list.reduce((s, e) => s + Number(e.score), 0) / list.length;
}
function hasAllStatuses(state) { return statusesCount(state) >= 5; }

function countWhere(state, fn) { return entries(state).filter(fn).length; }
function notesCount(state) { return countWhere(state, (e) => String(e.note || '').trim().length > 0); }
function folderCount(state) { return countWhere(state, (e) => !!e.folder); }
function kindCount(state, kind) { return countWhere(state, (e) => String(e.kind || '').toLowerCase() === kind); }
function completedKind(state, kind) { return countWhere(state, (e) => e.status === 'completed' && String(e.kind || '').toLowerCase() === kind); }
function statusCount(state, status) { return countWhere(state, (e) => e.status === status); }
function historyCount(state) { return historyList(state).length; }
function historyDays(state) {
  const set = new Set(historyList(state).map((h) => { const d = new Date(h.at); return isNaN(d) ? '' : d.toISOString().slice(0, 10); }).filter(Boolean));
  const byDay = state && state.stats && state.stats.byDay || {};
  for (const k of Object.keys(byDay)) set.add(k);
  return set.size;
}
function longestStreak(state) {
  const set = new Set(historyList(state).map((h) => { const d = new Date(h.at); return isNaN(d) ? '' : d.toISOString().slice(0, 10); }).filter(Boolean));
  const byDay = state && state.stats && state.stats.byDay || {};
  for (const k of Object.keys(byDay)) set.add(k);
  let best = 0, run = 0, prev = null;
  for (const key of [...set].sort()) {
    const time = new Date(key + 'T00:00:00Z').getTime();
    run = prev !== null && time - prev === 86400000 ? run + 1 : 1;
    best = Math.max(best, run); prev = time;
  }
  return best;
}
function weekendEpisodes(state) {
  return historyList(state).filter((h) => { const day = new Date(h.at).getDay(); return day === 0 || day === 6; }).length;
}
function morningEpisodes(state) {
  return historyList(state).filter((h) => { const hour = new Date(h.at).getHours(); return hour >= 6 && hour < 11; }).length;
}
function nightTen(state) { return historyList(state).filter((h) => { const hour = new Date(h.at).getHours(); return hour >= 3 && hour < 6; }).length; }
function currentYearTitles(state) { const year = new Date().getFullYear(); return countWhere(state, (e) => Number(e.year) === year || Number(e.airedOn?.year) === year); }

// { id, icon, title, desc, value(state), target }
export const ACHIEVEMENTS = [
  { id: 'first_ep', icon: '🎬', title: 'Первая серия', desc: 'Отметь первую серию', value: episodesWatched, target: 1 },
  { id: 'ep100', icon: '💯', title: 'Сотня', desc: '100 отмеченных серий', value: episodesWatched, target: 100 },
  { id: 'ep1000', icon: '🏆', title: 'Тысяча', desc: '1000 отмеченных серий', value: episodesWatched, target: 1000 },
  { id: 'ep5000', icon: '🚀', title: 'Космонавт', desc: '5000 отмеченных серий', value: episodesWatched, target: 5000 },
  { id: 'titles10', icon: '📚', title: 'Начало коллекции', desc: '10 тайтлов в библиотеке', value: titlesCount, target: 10 },
  { id: 'titles50', icon: '🗂', title: 'Коллекционер', desc: '50 тайтлов в библиотеке', value: titlesCount, target: 50 },
  { id: 'scored10', icon: '⭐', title: 'Первый десяток оценок', desc: 'Оцени 10 тайтлов', value: scored, target: 10 },
  { id: 'scored50', icon: '🌟', title: 'Ценитель', desc: 'Оцени 50 тайтлов', value: scored, target: 50 },
  { id: 'completed3', icon: '✅', title: 'До конца', desc: '3 досмотренных тайтла', value: completed, target: 3 },
  { id: 'completed10', icon: '🏁', title: 'Марафонец-финишёр', desc: '10 досмотренных тайтлов', value: completed, target: 10 },
  { id: 'long100', icon: '🐉', title: 'Долгострой', desc: 'Досмотри тайтл на 100+ серий', value: longestCompleted, target: 100 },
  { id: 'week50', icon: '⚡', title: 'Неделя марафона', desc: '50 серий за 7 дней', value: weekEpisodes, target: 50 },
  { id: 'night', icon: '🌙', title: 'Ночная смена', desc: 'Отметь серию после 3:00', value: nightMarks, target: 1 },
  { id: 'kinds', icon: '🎭', title: 'Всеядный', desc: 'Тайтлы 4 разных типов (ТВ, фильм, OVA, ONA…)', value: kindsCount, target: 4 },
  { id: 'statuses', icon: '🧭', title: 'Полный набор', desc: 'Есть тайтлы во всех пяти статусах', value: (s) => (hasAllStatuses(s) ? 5 : statusesCount(s)), target: 5 },
  { id: 'avg', icon: '⚖️', title: 'Своя мера', desc: 'Поставь оценки и держи среднюю выше 8', value: (s) => (scored(s) >= 10 ? Math.floor(ratedAvg(s) * 10) : 0), target: 80 },
  { id: 'first_title', icon: '📚', title: 'Первый тайтл', desc: 'Добавь первый тайтл в библиотеку', value: titlesCount, target: 1 },
  { id: 'first_complete', icon: '🏁', title: 'Первый финиш', desc: 'Досмотри первый тайтл до конца', value: completed, target: 1 },
  { id: 'first_score', icon: '⭐', title: 'Первая оценка', desc: 'Оцени первый тайтл', value: scored, target: 1 },
  { id: 'first_note', icon: '📝', title: 'На память', desc: 'Оставь первую заметку к тайтлу', value: notesCount, target: 1 },
  { id: 'first_folder', icon: '📁', title: 'Своя полка', desc: 'Привяжи первую папку с сериями', value: folderCount, target: 1 },
  { id: 'ep500', icon: '🎞️', title: 'Пятьсот', desc: 'Отметь 500 серий', value: episodesWatched, target: 500 },
  { id: 'ep10000', icon: '🌌', title: 'Легенда', desc: 'Отметь 10 000 серий', value: episodesWatched, target: 10000 },
  { id: 'titles100', icon: '📚', title: 'Сто томов', desc: '100 тайтлов в библиотеке', value: titlesCount, target: 100 },
  { id: 'completed50', icon: '🏆', title: 'Полсотни финишей', desc: 'Досмотри 50 тайтлов', value: completed, target: 50 },
  { id: 'dropped10', icon: '🚪', title: 'Не моё', desc: 'Брось 10 тайтлов — тоже выбор', value: (s) => statusCount(s, 'dropped'), target: 10 },
  { id: 'onhold10', icon: '⏸️', title: 'На паузе', desc: '10 тайтлов в отложенных', value: (s) => statusCount(s, 'on_hold'), target: 10 },
  { id: 'planned100', icon: '🗓️', title: 'Планы на век', desc: '100 тайтлов в планах', value: (s) => statusCount(s, 'planned'), target: 100 },
  { id: 'rated100', icon: '🌟', title: 'Сто оценок', desc: 'Оцени 100 тайтлов', value: scored, target: 100 },
  { id: 'history100', icon: '📖', title: 'Сто отметок', desc: '100 записей в истории', value: historyCount, target: 100 },
  { id: 'history1000', icon: '🗃️', title: 'Архивист', desc: '1000 записей в истории', value: historyCount, target: 1000 },
  { id: 'active30', icon: '📅', title: 'Месяц вместе', desc: 'Смотри аниме 30 разных дней', value: historyDays, target: 30 },
  { id: 'active100', icon: '🧭', title: 'Сто дней пути', desc: 'Смотри аниме 100 разных дней', value: historyDays, target: 100 },
  { id: 'streak7', icon: '🔥', title: 'Неделя подряд', desc: '7 дней подряд с просмотром', value: longestStreak, target: 7 },
  { id: 'streak30', icon: '☄️', title: 'Месяц подряд', desc: '30 дней подряд с просмотром', value: longestStreak, target: 30 },
  { id: 'night10', icon: '🌙', title: 'Ночной марафон', desc: '10 серий после 3:00', value: nightTen, target: 10 },
  { id: 'weekend50', icon: '🎈', title: 'Выходной', desc: '50 серий на выходных', value: weekendEpisodes, target: 50 },
  { id: 'morning10', icon: '☀️', title: 'Утренний сеанс', desc: '10 серий утром (6:00–11:00)', value: morningEpisodes, target: 10 },
  { id: 'movie10', icon: '🎬', title: 'Киноман', desc: 'Досмотри 10 фильмов', value: (s) => completedKind(s, 'movie'), target: 10 },
  { id: 'ova10', icon: '💿', title: 'Коллекционер OVA', desc: '10 OVA в библиотеке', value: (s) => kindCount(s, 'ova'), target: 10 },
  { id: 'tv100', icon: '📺', title: 'Сериальный', desc: '100 ТВ-сериалов в библиотеке', value: (s) => kindCount(s, 'tv'), target: 100 },
  { id: 'long200', icon: '🐉', title: 'Долгий путь', desc: 'Досмотри тайтл на 200+ серий', value: longestCompleted, target: 200 },
  { id: 'avg90', icon: '💎', title: 'Высокая планка', desc: 'Средняя оценка 9+ при 20 оценках', value: (s) => (scored(s) >= 20 ? Math.floor(ratedAvg(s) * 10) : 0), target: 90 },
  { id: 'this_year', icon: '🎆', title: 'В ногу с сезоном', desc: '10 тайтлов текущего года в библиотеке', value: currentYearTitles, target: 10 },
];

export function earned(state) {
  return (state && state.achievements) || {};
}

// Проверяем, что уже получено и что открылось только что.
// Возвращает { fresh: [...достижения], map: {...все полученные} } — данные не меняет.
export function checkAchievements(state) {
  const have = { ...earned(state) };
  const fresh = [];
  for (const a of ACHIEVEMENTS) {
    if (have[a.id]) continue;
    let value = 0;
    try { value = Number(a.value(state)) || 0; } catch { value = 0; }
    if (value >= a.target) {
      have[a.id] = new Date().toISOString();
      fresh.push(a);
    }
  }
  return { fresh, map: have };
}

// Прогресс по достижению (для экрана «Достижения»)
export function progressOf(a, state) {
  let current = 0;
  try { current = Number(a.value(state)) || 0; } catch { current = 0; }
  const got = earned(state)[a.id];
  return { current: Math.min(current, a.target), target: a.target, done: !!got, date: got || null };
}
