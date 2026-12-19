// ============================================================
//  KODIK БЕЗ РЕКЛАМЫ (1.9.0)
//  Достаём прямые HLS-ссылки из плеера Kodik через /ftor,
//  чтобы играть в своём плеере и скачивать серии без рекламы.
// ============================================================
const { net, dialog, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const KODIK_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const PLAYER_HOSTS = /^https:\/\/([a-z0-9-]+\.)*(kodikplayer\.com|kodik\.info|kodik\.biz)\//i;

function normalizePlayerUrl(link) {
  let value = String(link || '').trim();
  if (value.startsWith('//')) value = 'https:' + value;
  value = value.replace(/^http:/, 'https:');
  if (!PLAYER_HOSTS.test(value + '/')) {
    // PLAYER_HOSTS рассчитан на наличие пути — проверим домен отдельно
    const host = (() => { try { return new URL(value).hostname; } catch { return ''; } })();
    if (!/(^|\.)(kodikplayer\.com|kodik\.info|kodik\.biz)$/i.test(host)) throw new Error('Недопустимая ссылка Kodik');
  }
  return value;
}

function parseVars(html) {
  const vars = {};
  for (const match of String(html).matchAll(/var\s+([A-Za-z_$][\w$]*)\s*=\s*"([^"]*)"/g)) {
    vars[match[1]] = match[2];
  }
  return vars;
}

function rot18decode(value) {
  const rotated = String(value).replace(/[a-zA-Z]/g, (char) => {
    let code = char.charCodeAt(0) + 18;
    const limit = char <= 'Z' ? 90 : 122;
    if (code > limit) code -= 26;
    return String.fromCharCode(code);
  });
  return Buffer.from(rotated, 'base64').toString('utf8');
}

async function fetchText(url, headers = {}) {
  const res = await net.fetch(url, {
    headers: { 'User-Agent': KODIK_UA, Accept: 'text/html,application/json,application/xhtml+xml,*/*;q=0.8', ...headers },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Kodik ответил ${res.status}`);
  return text;
}

async function resolveKodikVideo(rawLink) {
  const pageUrl = normalizePlayerUrl(rawLink);
  const html = await fetchText(pageUrl, { Referer: 'https://kodik.info/' });
  const vars = parseVars(html);
  let parsed;
  try { parsed = new URL(pageUrl); } catch { throw new Error('Некорректная ссылка Kodik'); }
  const parts = parsed.pathname.split('/').filter(Boolean); // seria/<id>/<hash>/<quality>
  const type = vars.type || parts[0] || 'seria';
  const videoId = vars.videoId || parts[1] || '';
  const hash = parts[2] || '';
  if (!videoId || !hash) throw new Error('Kodik не отдал параметры серии');

  const form = {
    d: vars.domain || 'kodik.info',
    d_sign: vars.d_sign || '',
    pd: vars.pd || 'kodikplayer.com',
    pd_sign: vars.pd_sign || '',
    ref: vars.ref || 'https://kodik.info/',
    ref_sign: vars.ref_sign || '',
    bad_user: 'false',
    cdn_is_working: 'true',
    type,
    id: videoId,
    hash,
  };
  const body = Object.entries(form).map(([key, value]) => `${key}=${value}`).join('&');
  const apiRes = await net.fetch('https://kodikplayer.com/ftor', {
    method: 'POST',
    headers: {
      'User-Agent': KODIK_UA,
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'X-Requested-With': 'XMLHttpRequest',
      Accept: 'application/json, text/javascript, */*; q=0.01',
      Referer: pageUrl,
      Origin: 'https://kodikplayer.com',
    },
    body,
  });
  const data = await apiRes.json();
  if (!data || !data.links) throw new Error('Kodik не вернул ссылки на видео');
  const qualities = [];
  for (const [label, rows] of Object.entries(data.links)) {
    const src = rows && rows[0] && rows[0].src;
    if (!src) continue;
    try {
      let url = rot18decode(src).trim();
      // Kodik теперь отдаёт protocol-relative ссылки //cloud....mp4:hls:manifest.m3u8
      if (url.startsWith('//')) url = 'https:' + url;
      if (url.startsWith('http://')) url = 'https://' + url.slice(7);
      if (/^https:\/\//.test(url)) qualities.push({ label: `${label}p`, url, size: Number(label) || 0 });
    } catch { /* пропускаем битое качество */ }
  }
  qualities.sort((a, b) => b.size - a.size);
  if (!qualities.length) throw new Error('Не удалось расшифровать ссылки Kodik');
  return {
    qualities,
    title: vars.translationTitle || '',
    translationId: vars.translationId || '',
  };
}

// Разбор HLS-плейлиста: поддерживаем master и media плейлисты
async function loadMediaPlaylist(url) {
  const text = await fetchText(url, { Referer: 'https://kodikplayer.com/' });
  if (!text.includes('#EXTM3U')) throw new Error('Это не HLS-плейлист');
  const base = new URL(url);
  if (text.includes('#EXT-X-STREAM-INF')) {
    const lines = text.split(/\r?\n/);
    let best = '';
    for (let i = 0; i < lines.length; i++) {
      if (/^#EXT-X-STREAM-INF/i.test(lines[i])) {
        const next = lines[i + 1] && lines[i + 1].trim();
        if (next && !next.startsWith('#')) best = new URL(next, base).toString();
      }
    }
    if (best && best !== url) return loadMediaPlaylist(best);
  }
  const segments = [];
  for (const line of text.split(/\r?\n/)) {
    const value = line.trim();
    if (!value || value.startsWith('#')) continue;
    segments.push(new URL(value, base).toString());
  }
  if (!segments.length) throw new Error('В плейлисте нет сегментов');
  return segments;
}

function safeFileName(value) {
  return String(value || 'серия').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'серия';
}

async function downloadHls(event, options = {}) {
  const url = String(options.url || '');
  if (!/^https:\/\//i.test(url)) throw new Error('Недопустимая ссылка на видео');
  const quality = options.quality ? ` (${options.quality})` : '';
  const baseName = safeFileName(`${options.suggested || options.title || 'Серия'}${quality}`) + '.mp4';

  let target = String(options.targetPath || '');
  if (!target) {
    const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0] || null;
    const result = await dialog.showSaveDialog(win, {
      title: 'Куда сохранить серию',
      defaultPath: baseName,
      filters: [{ name: 'Видео MP4', extensions: ['mp4'] }],
    });
    if (result.canceled || !result.filePath) return { canceled: true };
    target = result.filePath;
  }
  if (!target.toLowerCase().endsWith('.mp4')) target += '.mp4';

  let segments = await loadMediaPlaylist(url);
  if (options.maxSegments) segments = segments.slice(0, Math.max(1, Number(options.maxSegments)));
  const total = segments.length;
  const sender = event && event.sender;
  const report = (payload) => {
    try { if (sender && !sender.isDestroyed()) sender.send('download:progress', payload); } catch { /* ignore */ }
  };
  report({ phase: 'start', total, file: target });

  const muxjs = require('mux.js');
  const transmuxer = new muxjs.mp4.Transmuxer();
  const stream = fs.createWriteStream(target);
  let initWritten = false;
  let bytes = 0;
  let pending = 0;
  const writeChunk = (buffer) => new Promise((resolve) => { stream.write(buffer, resolve); });

  transmuxer.on('data', (segment) => {
    const parts = [];
    if (segment.initSegment && !initWritten) {
      parts.push(Buffer.from(segment.initSegment));
      initWritten = true;
    }
    if (segment.data) parts.push(Buffer.from(segment.data));
    if (!parts.length) return;
    const chunk = parts.length === 1 ? parts[0] : Buffer.concat(parts);
    bytes += chunk.length;
    stream.write(chunk);
    pending += 1;
  });

  try {
    for (let index = 0; index < segments.length; index++) {
      const segmentRes = await net.fetch(segments[index], { headers: { 'User-Agent': KODIK_UA, Referer: 'https://kodikplayer.com/' } });
      if (!segmentRes.ok) throw new Error(`Сегмент ${index + 1} не скачался (${segmentRes.status})`);
      const buffer = Buffer.from(await segmentRes.arrayBuffer());
      transmuxer.push(new Uint8Array(buffer));
      transmuxer.flush();
      report({ phase: 'progress', done: index + 1, total, bytes });
    }
    await new Promise((resolve) => { stream.on('finish', resolve); stream.end(); });
    report({ phase: 'done', file: target, total, bytes });
    return { canceled: false, path: target, bytes, segments: total };
  } catch (error) {
    try { stream.destroy(); } catch { /* ignore */ }
    try { fs.unlinkSync(target); } catch { /* ignore */ }
    throw new Error('Не удалось скачать: ' + (error && error.message ? error.message : error));
  }
}

function register(ipcMain) {
  ipcMain.handle('kodik:video', async (_event, link) => resolveKodikVideo(link));
  ipcMain.handle('download:hls', async (event, options) => downloadHls(event, options));
}

module.exports = { register, resolveKodikVideo, downloadHls };
