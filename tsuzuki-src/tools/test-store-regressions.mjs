// ============================================================
//  РЕГРЕССИИ STORE.JS (добавлено 26.11.2026)
//
//  Два бага, которые проявляются только на втором шаге:
//   1) анонс (episodes: 12, episodesAired: 0) после перезагрузки
//      не должен получать 12 «вышедших» серий;
//   2) удалённый вручную тайтл не должен оставаться в подборках,
//      иначе новый тайтл с тем же номером «попадёт» в чужую подборку.
//
//  Запуск: npm run test:store
// ============================================================
import assert from 'node:assert';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));

// Минимальные заглушки браузерного окружения для store.js
const saved = {
  version: 2,
  library: {
    101: { id: 101, title: 'Анонс', name: 'Announce', episodes: 12, episodesAired: 0, watched: [], positions: {} },
    102: { id: 102, title: 'Старая запись', name: 'Old', episodes: 12, watched: [], positions: {} },
  },
  collections: [
    { id: 'c1', name: 'Моя подборка', color: '#ff5d48', ids: ['101', '555'] },
  ],
  prefs: {},
  history: [],
};
let savedState = saved;

globalThis.window = {
  addEventListener: () => {},
  removeEventListener: () => {},
  api: {
    loadData: async () => savedState,
    saveData: (data) => { savedState = data; },
    exportData: async () => {},
    importData: async () => null,
  },
};
globalThis.document = {
  addEventListener: () => {},
  removeEventListener: () => {},
  hidden: false,
  activeElement: null,
  body: { appendChild: () => {} },
  getElementById: () => null,
  createElement: () => ({
    style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {} },
    appendChild() {}, setAttribute() {}, remove() {},
  }),
};
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };

const store = await import(pathToFileURL(path.join(here, '..', 'src', 'renderer', 'store.js')).href);
await store.initStore();

// 1. Ноль вышедших серий сохраняется после перезапуска
assert.strictEqual(store.getEntry(101).episodesAired, 0, 'Анонс: episodesAired=0 должен остаться нулём');
assert.strictEqual(store.getEntry(101).episodes, 12, 'Анонс: всего серий не должно меняться');
// Старые записи, где поля нет вообще, по-прежнему получают episodes
assert.strictEqual(store.getEntry(102).episodesAired, 12, 'Старая запись без episodesAired: ожидается episodes');

// 2. Удаление тайтла убирает его из подборок
store.ensureEntry({ id: 555, name: 'New', russian: 'Новый', episodes: 12, episodesAired: 5 });
assert.strictEqual(store.isInCollection('c1', 555), true, 'Тайтл должен быть в подборке до удаления');
store.removeEntry(555);
assert.strictEqual(store.getEntry(555), null, 'Запись удалена из библиотеки');
assert.strictEqual(store.isInCollection('c1', 555), false, 'Удалённый тайтл не должен остаться в подборке');
const collection = store.getCollectionEntries('c1');
assert.ok(collection && collection.entries.every((entry) => String(entry.id) !== '555'), 'Подборка не должна содержать удалённый id');

console.log('OK: регрессии store.js пройдены');
console.log('  • episodesAired=0 сохраняется у анонса');
console.log('  • старые записи без episodesAired получают episodes');
console.log('  • удалённый тайтл исчезает из подборок');
