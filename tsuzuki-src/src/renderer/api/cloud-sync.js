// ============================================================
//  Фоновая синхронизация аккаунта Tsuzuki (1.9.11)
//  ПК / телефон / ТВ ↔ Supabase:
//   - локальные изменения и удаления уходят почти сразу;
//   - чужие изменения и удаления подтягиваются каждую секунду;
//   - «Продолжить просмотр» синхронизируется через metadata;
//   - снимок последнего облака помогает не воскрешать удалённые тайтлы
//     даже после перезапуска приложения;
//   - в фоне сеть не опрашивается; при возврате — синхронизация сразу.
// ============================================================
import { api as request, configured } from '../views/cloud-api.js';
import * as store from '../store.js';

const SESSION_KEY = 'tsuzuki.cloud.tatnet.session.v1';
const INTERVAL_MS = 1200;
const PUSH_DEBOUNCE_MS = 120;
const CONTINUE_EVERY_TICKS = 4;
const PROGRESS_EVERY_TICKS = 4;

let started = false;
let timer = null;
let pushTimer = null;
let unsubscribe = null;
let inFlight = false;
let failedSyncs = 0, retryAt = 0;
let applyingRemote = false;
let startedAt = 0;
let tickCount = 0;
let firstPull = true;
let accountId = null;
let lastRemote = new Map();
let lastRemoteContinue = '';
let continueReady = false;
let progressReady = false;
let lastRemoteProgress = '';

function session() {
  try { return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); } catch { return null; }
}

function hasSession() {
  const value = session();
  return !!(value && value.access_token);
}

function sessionSub() {
  try {
    const token = session()?.access_token;
    if (!token) return null;
    let payload = token.split('.')[1] || '';
    payload = payload.replace(/-/g, '+').replace(/_/g, '/');
    payload += '='.repeat((4 - (payload.length % 4)) % 4);
    return JSON.parse(atob(payload)).sub || null;
  } catch {
    return null;
  }
}

function watchedCount(entry) {
  return Array.isArray(entry?.watched) ? entry.watched.length : 0;
}

function cloudBody(entry) {
  return {
    id: entry.id,
    title: entry.title || 'Без названия',
    poster: entry.poster || '',
    status: entry.status || 'planned',
    watched: watchedCount(entry),
  };
}

function isRecentLocal(entry) {
  return !!(entry && entry.updatedAt && Date.parse(entry.updatedAt) >= startedAt);
}

function dispatch() {
  try { window.dispatchEvent(new CustomEvent('tsuzuki:cloud-sync')); } catch { /* ignore */ }
}

function snapshotRows() {
  return Object.fromEntries([...lastRemote].map(([id, row]) => [id, {
    status: row.status || 'planned',
    watched: Number(row.watched) || 0,
  }]));
}

function loadSnapshot() {
  const saved = store.getCloudSnapshot ? store.getCloudSnapshot() : null;
  const sub = sessionSub();
  if (!saved || !sub || saved.account !== sub || !saved.rows) return;
  lastRemote = new Map(Object.entries(saved.rows).map(([id, row]) => [String(id), {
    id: Number(id),
    status: row.status || 'planned',
    watched: Number(row.watched) || 0,
  }]));
}

function saveSnapshot() {
  const sub = sessionSub();
  if (!sub) return;
  applyingRemote = true;
  try {
    store.setCloudSnapshot?.({
      account: sub,
      savedAt: new Date().toISOString(),
      rows: snapshotRows(),
    });
  } finally {
    applyingRemote = false;
  }
}

async function pushLocalChanges() {
  // Удаления: если тайтл был в облаке, но локально его уже нет — удаляем и в облаке.
  // Очередь удалений хранится в данных приложения, поэтому переживает перезапуск.
  const deletionSet = new Set((store.getCloudDeletes ? store.getCloudDeletes() : []).map(String));
  for (const id of lastRemote.keys()) if (!store.getEntry(id)) deletionSet.add(String(id));
  const deletions = [...deletionSet];
  for (const id of deletions) {
    await request('library', 'DELETE', { id: Number(id) });
    lastRemote.delete(String(id));
  }
  if (deletions.length) {
    store.clearCloudDeletes?.(deletions);
    saveSnapshot();
  }

  const changes = [];
  for (const entry of store.listEntries('all')) {
    if (!entry || entry.manual || !(Number(entry.id) > 0)) continue;
    const remote = lastRemote.get(String(entry.id));
    if (remote) {
      if (String(remote.status || 'planned') !== String(entry.status || 'planned') ||
          Number(remote.watched) !== watchedCount(entry)) {
        changes.push(cloudBody(entry));
      }
    } else if (isRecentLocal(entry)) {
      changes.push(cloudBody(entry));
    }
  }
  if (changes.length) {
    await request('library', 'PUT', changes);
    for (const item of changes) {
      lastRemote.set(String(item.id), {
        id: item.id, title: item.title, poster: item.poster, status: item.status, watched: item.watched,
      });
    }
    saveSnapshot();
  }

  if (continueReady) {
    const localContinue = store.getCloudContinue ? store.getCloudContinue() : [];
    const serialized = JSON.stringify(localContinue);
    if (serialized !== lastRemoteContinue) {
      await request('continue', 'PUT', localContinue);
      lastRemoteContinue = serialized;
    }
  }

  if (progressReady) {
    const localProgress = store.getCloudProgress ? store.getCloudProgress() : [];
    const serialized = JSON.stringify(localProgress);
    if (serialized !== lastRemoteProgress) {
      await request('progress', 'PUT', localProgress);
      lastRemoteProgress = serialized;
    }
  }
}

async function pullRemote() {
  const rows = await request('library');
  const next = new Map();
  for (const row of rows) next.set(String(row.id), row);

  // Удаления в облаке. Если локально тайтл только что вернули/изменили — не удаляем,
  // а отправим его обратно на следующем проходе.
  const removed = [...lastRemote.keys()]
    .filter((id) => !next.has(id))
    .filter((id) => {
      const local = store.getEntry(id);
      if (!local) return false; // локально уже удалён — нечего делать
      const old = lastRemote.get(String(id));
      if (!old) return true;
      // Если локальные данные отличаются от последнего известного облака,
      // значит пользователь вернул/изменил тайтл — отправим его обратно.
      return String(local.status || 'planned') === String(old.status || 'planned') &&
        watchedCount(local) === Number(old.watched);
    });

  const rowsToApply = firstPull
    ? rows.filter((row) => {
        const local = store.getEntry(row.id);
        if (!local || !isRecentLocal(local)) return true;
        return String(local.status || 'planned') === String(row.status || 'planned') &&
          watchedCount(local) === Number(row.watched);
      })
    : rows;

  applyingRemote = true;
  let changed = 0;
  let removedCount = 0;
  try {
    changed = store.applyCloudRows(rowsToApply);
    if (removed.length) removedCount = store.applyCloudDeletions(removed);
  } finally { applyingRemote = false; }

  lastRemote = next;
  saveSnapshot();

  let continueChanged = 0;
  const shouldPullContinue = !continueReady || firstPull || tickCount % CONTINUE_EVERY_TICKS === 0;
  if (shouldPullContinue && store.applyCloudContinue) {
    const gone = new Set(removed.map(String));
    const continueRows = (await request('continue')).filter((item) => !gone.has(String(item.id)));
    applyingRemote = true;
    try { continueChanged = store.applyCloudContinue(continueRows); } finally { applyingRemote = false; }
    continueReady = true;
    lastRemoteContinue = JSON.stringify(store.getCloudContinue());
  }

  let progressChanged = 0;
  const shouldPullProgress = !progressReady || firstPull || tickCount % PROGRESS_EVERY_TICKS === 0;
  if (shouldPullProgress && store.applyCloudProgress) {
    const progressRows = await request('progress');
    applyingRemote = true;
    try { progressChanged = store.applyCloudProgress(progressRows); } finally { applyingRemote = false; }
    progressReady = true;
    lastRemoteProgress = JSON.stringify(store.getCloudProgress());
  }

  firstPull = false;
  if (changed || removedCount || continueChanged || progressChanged) dispatch();
}

async function tick() {
  if (!started || inFlight || !configured || !hasSession() || document.hidden) return;
  const sub = sessionSub();
  if (!sub) return;
  if (sub !== accountId) {
    accountId = sub;
    failedSyncs=0;retryAt=0;
    lastRemote = new Map();
    lastRemoteContinue = '';
    continueReady = false;
    progressReady = false;
    lastRemoteProgress = '';
    firstPull = true;
    loadSnapshot();
  }
  if(performance.now()<retryAt)return;
  inFlight = true;
  tickCount += 1;
  try {
    await pushLocalChanges();
    await pullRemote();
    failedSyncs=0;retryAt=0;
  } catch (error) {
    // Background polling is not an aggressive retry loop after a failed read.
    failedSyncs=Math.min(failedSyncs+1,6);
    retryAt=performance.now()+Math.min(60000,1000*Math.pow(2,failedSyncs));

    if (error && error.status !== 401) console.warn('Облачная синхронизация:', error.message || error);
  } finally {
    inFlight = false;
  }
}

function scheduleSync() {
  if (!started || !hasSession()) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    pushTimer = null;
    tick();
  }, PUSH_DEBOUNCE_MS);
}

export function syncNow() {
  if (!started) return;
  clearTimeout(pushTimer);
  pushTimer = null;
  tick();
}

export function startCloudSync() {
  if (started) return;
  started = true;
  startedAt = Date.now();
  if (!configured) return;

  unsubscribe = store.onChange(() => {
    if (applyingRemote) return;
    scheduleSync();
  });

  timer = setInterval(tick, INTERVAL_MS);
  setTimeout(tick, 800);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) tick();
  });
}

export function stopCloudSync() {
  started = false;
  clearInterval(timer);
  timer = null;
  clearTimeout(pushTimer);
  pushTimer = null;
  if (unsubscribe) unsubscribe();
  unsubscribe = null;
  lastRemote = new Map();
  lastRemoteContinue = '';
  continueReady = false;
  progressReady = false;
  lastRemoteProgress = '';
  firstPull = true;
  tickCount = 0;
  inFlight = false;
  accountId = null;
  failedSyncs=0;retryAt=0;
}
