// ============================================================
//  Мост между интерфейсом и главным процессом.
//  Всё, что здесь перечислено, доступно в интерфейсе как window.api.xxx()
//  Хочешь новую возможность (например, удалить файл) — добавь обработчик
//  в main.js (ipcMain.handle) и строчку сюда.
// ============================================================

// ------------------------------------------------------------
//  ИЗМЕНЕНО В 1.1 (02.11.2026):
//  - window.api.openTextFile и window.api.anilist (импорт из других программ)
// ------------------------------------------------------------

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  integratedCaption: ['win32','linux'].includes(process.platform),
  setCaptionTheme: name => ipcRenderer.send('window:caption-theme', name),
  getBlocklist: () => ipcRenderer.invoke('blocklist:get'),
  // Данные (твой список)
  loadData: () => ipcRenderer.invoke('data:load'),
  saveData: (data) => ipcRenderer.invoke('data:save', data),
  dataPath: () => ipcRenderer.invoke('data:path'),
  exportData: (data) => ipcRenderer.invoke('data:export', data),
  importData: () => ipcRenderer.invoke('data:import'),

  // Импорт списков из других программ
  downloadManga: volume => ipcRenderer.invoke('manga:download', volume),
  openTextFile: (opts) => ipcRenderer.invoke('file:openText', opts),
  anilist: (query, variables) => ipcRenderer.invoke('anilist:graphql', query, variables),

  // Shikimori
  graphql: (query, variables) => ipcRenderer.invoke('shiki:graphql', query, variables),
  // ДОБАВЛЕНО В 1.9.0: Kodik без рекламы + скачивание HLS
  kodikVideo: (link) => ipcRenderer.invoke('kodik:video', link),
  downloadHls: (options) => ipcRenderer.invoke('download:hls', options),
  onDownloadProgress: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('download:progress', handler);
    return () => ipcRenderer.removeListener('download:progress', handler);
  },
  shikiGet: (path) => ipcRenderer.invoke('shiki:get', path),

  // Kodik (онлайн-просмотр с озвучками)
  kodikSearch: (params) => ipcRenderer.invoke('kodik:search', params),
  kodikCheck: (token) => ipcRenderer.invoke('kodik:check', token),
  // ДОБАВЛЕНО В 1.8.3: AniLibria — каталог и HLS-серии
  anilibriaRequest: (path) => ipcRenderer.invoke('anilibria:request', path),
  // ДОБАВЛЕНО В 1.8.0: онлайн-каталог и читалка манги (MangaDex)
  mangaRequest: (path) => ipcRenderer.invoke('manga:request', path),

  // Папки с сериями
  pickFolder: () => ipcRenderer.invoke('folder:pick'),
  listVideos: (folder) => ipcRenderer.invoke('folder:videos', folder),
  openPath: (p) => ipcRenderer.invoke('path:open', p), // открыть папку или файл программой по умолчанию

  // ДОБАВЛЕНО В 1.5: «Итоги года», статус в Discord, автораскладка папки с аниме
  imageDataUrl: (url) => ipcRenderer.invoke('image:dataUrl', url),
  saveImage: (dataUrl, fileName) => ipcRenderer.invoke('file:saveImage', { dataUrl, fileName }),
  discordSet: (data) => ipcRenderer.invoke('discord:set', data),
  discordAvailable: () => ipcRenderer.invoke('discord:available'),
  listSubfolders: (root) => ipcRenderer.invoke('folder:subdirs', root),

  // Субтитры (ДОБАВЛЕНО В 1.4)
  subtitleFind: (videoPath) => ipcRenderer.invoke('subtitles:find', videoPath),
  subtitleRead: (subPath) => ipcRenderer.invoke('subtitles:read', subPath),

  // Веб-окна
  openWeb: (url, title) => ipcRenderer.invoke('web:open', url, title),
  openPlayer: (url, title) => ipcRenderer.invoke('player:open', url, title),
  // ДОБАВЛЕНО В 1.6.3: отдельное окно мини-плеера (без рамки, поверх всех окон)
  openMini: (data) => ipcRenderer.invoke('player:mini', data),
  miniAvailable: () => ipcRenderer.invoke('player:mini-available'),
  onMiniEvent: (fn) => {
    const h = (_e, data) => fn(data);
    ipcRenderer.on('mini:event', h);
    return () => ipcRenderer.removeListener('mini:event', h);
  },
  openExternal: (url) => ipcRenderer.invoke('web:external', url),

  // Блокировка рекламы
  setAdblock: (enabled) => ipcRenderer.invoke('adblock:set', enabled),
  adblockStats: () => ipcRenderer.invoke('adblock:stats'),

  // ---------- Аккаунт Shikimori (ИЗМЕНЕНО В 1.3) ----------
  shikiAuthStart: () => ipcRenderer.invoke('shiki:auth-start'),
  shikiAuthUrl: () => ipcRenderer.invoke('shiki:auth-url'),
  shikiAuthCode: (code) => ipcRenderer.invoke('shiki:auth-code', code),
  shikiAuthStatus: () => ipcRenderer.invoke('shiki:auth-status'),
  shikiAuthLogout: () => ipcRenderer.invoke('shiki:auth-logout'),
  shikiApi: (path, opts) => ipcRenderer.invoke('shiki:api', { path, ...(opts || {}) }),

  // ---------- Анонимная статистика (ИЗМЕНЕНО В 1.3) ----------
  telemetrySend: (payload) => ipcRenderer.invoke('telemetry:send', payload),
  deviceInfo: () => ipcRenderer.invoke('device:info'),

  // ---------- Автообновление (ИЗМЕНЕНО В 1.3) ----------
  checkUpdates: () => ipcRenderer.invoke('updater:check'),
  updateState: () => ipcRenderer.invoke('updater:state'),
  installUpdate: () => ipcRenderer.invoke('updater:install'),
  // ИЗМЕНЕНО В 1.6: выключатель «Автообновление» управляет фоновой проверкой
  updateSetAuto: (enabled) => ipcRenderer.invoke('updater:set-auto', enabled),
  onUpdate: (fn) => {
    const h = (_e, state) => fn(state);
    ipcRenderer.on('updater:status', h);
    return () => ipcRenderer.removeListener('updater:status', h);
  },

  // ---------- Трей, уведомления, автозапуск (ИЗМЕНЕНО В 1.3) ----------
  setCloseToTray: (enabled) => ipcRenderer.invoke('tray:set-close', enabled),
  setAutostart: (enabled) => ipcRenderer.invoke('autostart:set', enabled),
  checkNewEpisodesNow: () => ipcRenderer.invoke('notifications:check-now'),
  setBackgroundNotify: (enabled) => ipcRenderer.invoke('notifications:set-enabled', enabled),
  onNavigate: (fn) => {
    const h = (_e, id) => fn(id);
    ipcRenderer.on('nav:anime', h);
    return () => ipcRenderer.removeListener('nav:anime', h);
  },
  onEpisodesNews: (fn) => {
    const h = (_e, list) => fn(list);
    ipcRenderer.on('episodes:news', h);
    return () => ipcRenderer.removeListener('episodes:news', h);
  },
});
