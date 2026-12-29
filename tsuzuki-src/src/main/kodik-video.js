// ============================================================
//  KODIK БЕЗ РЕКЛАМЫ (1.9.0)
//  Достаём прямые HLS-ссылки из плеера Kodik через /ftor,
//  чтобы играть в своём плеере и скачивать серии без рекламы.
// ============================================================
const { net, dialog, BrowserWindow } = require('electron');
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

const {fileKind,saveEpisode}=require('./episode-file');

function safeFileName(value) {
  return String(value || 'серия').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'серия';
}

async function downloadHls(event, options = {}) {
  const url = String(options.url || '');
  if (!/^https:\/\//i.test(url)) throw new Error('Недопустимая ссылка на видео');
  const quality = options.quality ? ` (${options.quality})` : '';
  const kind=fileKind(url);
  const baseName=safeFileName((options.suggested||options.title||'Серия')+quality)+'.'+kind;
  const win=BrowserWindow.getFocusedWindow()||BrowserWindow.getAllWindows()[0]||null;
  const choice=await dialog.showSaveDialog(win,{title:'Куда сохранить серию',defaultPath:baseName,
    filters:[{name:kind==='mp4'?'Видео MP4':'Видео MPEG-TS',extensions:[kind]}]});
  if(choice.canceled||!choice.filePath)return {canceled:true};
  const target=choice.filePath;
  if(path.extname(target).toLowerCase()!=='.'+kind)throw Error('Расширение файла должно быть .'+kind);
  const downloadId=typeof options.downloadId==='string'&&/^[a-zA-Z0-9._-]{1,100}$/.test(options.downloadId)?options.downloadId:'';
  const report=p=>{try{if(event.sender&&!event.sender.isDestroyed())event.sender.send('download:progress',{...p,downloadId});}catch{}};
  const result=await saveEpisode({url,target,height:parseInt(options.quality,10)||720,fetcher:(...a)=>net.fetch(...a),report});
  report({phase:'done',file:result.path,total:result.segments,bytes:result.bytes});
  return result;
}

function register(ipcMain) {
  ipcMain.handle('kodik:video', async (_event, link) => resolveKodikVideo(link));
  ipcMain.handle('download:hls', async (event, options) => downloadHls(event, options));
}

module.exports = { register, resolveKodikVideo, downloadHls };
