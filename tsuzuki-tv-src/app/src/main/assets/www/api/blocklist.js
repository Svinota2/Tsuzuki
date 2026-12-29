// ИЗМЕНЕНО В 1.7.0
const cacheKey = 'tsuzuki.blocklist.v1';
let blocked = new Set();
try { const saved = JSON.parse(localStorage.getItem(cacheKey)); if (Array.isArray(saved?.animeIds)) blocked = new Set(saved.animeIds.map(String)); } catch {}
export const isBlocked = id => blocked.has(String(id));
export async function refreshBlocklist() {
 const data = await window.api.getBlocklist();
 if (!Array.isArray(data?.animeIds) || !data.animeIds.every(n => Number.isSafeInteger(n) && n > 0)) throw new Error('Неверный список ограничений');
 localStorage.setItem(cacheKey, JSON.stringify(data));
 blocked = new Set(data.animeIds.map(String));
 window.dispatchEvent(new Event('tsuzuki:blocklist-updated'));
 return data;
}