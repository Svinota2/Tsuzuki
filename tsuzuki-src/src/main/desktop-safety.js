// Trust only the installed main renderer, not other local files or subframes.
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { randomUUID } = require('crypto');
const { gunzipSync } = require('zlib');

const MAIN_URL = pathToFileURL(path.join(__dirname, '..', 'renderer', 'index.html')).href;
const MAX_IMPORT_BYTES = 64 * 1024 * 1024;
const MAX_IMAGE_SAVE_BYTES = 24 * 1024 * 1024;
const IMPORT_EXTENSIONS = ['xml', 'gz', 'json', 'txt', 'csv'];

function isMainUrl(value) {
  try {
    const url = new URL(value);
    url.hash = '';
    return url.href === MAIN_URL;
  } catch { return false; }
}

function guardMainWindow(getWindow, handler) {
  return (event, ...args) => {
    const win = getWindow();
    const frame = event?.senderFrame;
    if (!win || win.isDestroyed() || event?.sender !== win.webContents || !frame
        || frame !== win.webContents.mainFrame || !isMainUrl(frame.url)) {
      throw new Error('Вызов разрешён только из главного окна Tsuzuki');
    }
    return handler(event, ...args);
  };
}

function httpUrl(value) {
  if (typeof value !== 'string' || value.length > 8192 || /[\u0000-\u0020\u007f\\]/.test(value)) {
    throw new Error('Недопустимый адрес сайта');
  }
  let u;
  try { u = new URL(value); } catch { throw new Error('Недопустимый адрес сайта'); }
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || !u.hostname || !/^https?:\/\//i.test(value)) {
    throw new Error('Можно открывать только ссылки HTTP(S) без данных входа');
  }
  return u.href;
}

function regularFileBytes(file, max = MAX_IMPORT_BYTES) {
  // Check before opening, then check the open descriptor and bound the read;
  // a FIFO/device must not block Electron's main process.
  const before = fs.statSync(file);
  if (!before.isFile()) throw new Error('Нужно выбрать обычный файл');
  if (before.size > max) throw new Error('Файл слишком большой');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0));
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw new Error('Нужно выбрать обычный файл');
    if (stat.size > max) throw new Error('Файл слишком большой');
    const chunks = [];
    const block = Buffer.allocUnsafe(Math.min(64 * 1024, max + 1));
    let total = 0;
    for (; total <= max;) {
      const n = fs.readSync(fd, block, 0, Math.min(block.length, max - total + 1), null);
      if (!n) return Buffer.concat(chunks, total);
      total += n;
      if (total > max) throw new Error('Файл слишком большой');
      chunks.push(Buffer.from(block.subarray(0, n)));
    }
    throw new Error('Файл слишком большой');
  } finally { fs.closeSync(fd); }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function requireBackup(data) {
  // Do not impose a new schema on backups from legacy releases: the only
  // stable mandatory member is the library object (which may be empty).
  if (!isRecord(data) || !Object.hasOwn(data, 'library') || !isRecord(data.library)) {
    throw new Error('Это не резервная копия Tsuzuki');
  }
  return data;
}

function backupText(data) {
  const text = JSON.stringify(requireBackup(data), null, 2);
  if (Buffer.byteLength(text, 'utf8') > MAX_IMPORT_BYTES) throw new Error('Резервная копия слишком большая');
  return text;
}

function readBackup(file) {
  return requireBackup(JSON.parse(regularFileBytes(file).toString('utf8').replace(/^\uFEFF/, '')));
}

function atomicWrite(file, data) {
  // A random exclusive temporary file also avoids following stale/colliding
  // .tmp symlinks. Never remove a temporary file we failed to create.
  const tmp = file + '.' + randomUUID() + '.tmp';
  let fd, created = false;
  try {
    fd = fs.openSync(tmp, 'wx', 0o600);
    created = true;
    fs.writeFileSync(fd, data);
    fs.fsyncSync(fd);
    fs.closeSync(fd); fd = undefined;
    fs.renameSync(tmp, file);
    created = false;
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch {}
    if (created) try { fs.unlinkSync(tmp); } catch {}
  }
}

function importOptions(value) {
  if (value !== undefined && !isRecord(value)) throw new Error('Некорректные параметры импорта');
  const opts = value || {};
  const title = opts.title === undefined ? 'Выбери файл' : opts.title;
  if (typeof title !== 'string' || title.length > 160 || /[\u0000-\u001f]/.test(title)) throw new Error('Некорректный заголовок');
  const extensions = opts.extensions === undefined ? IMPORT_EXTENSIONS : opts.extensions;
  if (!Array.isArray(extensions) || extensions.length === 0 || extensions.length > IMPORT_EXTENSIONS.length
      || extensions.some(e => !IMPORT_EXTENSIONS.includes(e))) throw new Error('Недопустимый формат списка');
  return { title, extensions: [...new Set(extensions)] };
}

function readTextImport(file, extensions) {
  const extension = path.extname(file).toLowerCase().slice(1);
  if (!extensions.includes(extension)) throw new Error('Недопустимый формат списка');
  let buf = regularFileBytes(file);
  if (extension === 'gz') {
    try { buf = gunzipSync(buf, { maxOutputLength: MAX_IMPORT_BYTES }); }
    catch { throw new Error('Не удалось распаковать .gz: файл повреждён или слишком большой'); }
  }
  return { name: path.basename(file), text: buf.toString('utf8') };
}

function mediaOrDirectory(value, extensions) {
  if (typeof value !== 'string' || !value || value.length > 32767 || value.includes('\0') || !path.isAbsolute(value)) {
    throw new Error('Укажите полный путь к папке или видео');
  }
  const file = fs.realpathSync(value);
  const st = fs.statSync(file);
  if (st.isDirectory()) return file;
  // Check both the chosen name and the resolved target (including symlinks).
  if (!st.isFile() || !extensions.includes(path.extname(value).toLowerCase())
      || !extensions.includes(path.extname(file).toLowerCase())) {
    throw new Error('Можно открывать только папки и видеофайлы');
  }
  return file;
}

function decodeImage(opts) {
  if (!isRecord(opts) || typeof opts.dataUrl !== 'string' || opts.dataUrl.length > Math.ceil(MAX_IMAGE_SAVE_BYTES / 3) * 4 + 128) {
    throw new Error('Нет картинки для сохранения или она слишком большая');
  }
  const match = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/.exec(opts.dataUrl);
  if (!match || match[2].length % 4) throw new Error('Некорректный формат картинки');
  const [, format, encoded] = match;
  const buf = Buffer.from(encoded, 'base64');
  if (buf.length > MAX_IMAGE_SAVE_BYTES) throw new Error('Картинка слишком большая');
  const validSignature = format === 'png'
    ? buf.length >= 24 && buf.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) && buf.toString('ascii', 12, 16) === 'IHDR'
    : buf.length >= 4 && buf.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')) && buf.subarray(-2).equals(Buffer.from('ffd9', 'hex'));
  if (!validSignature || buf.toString('base64') !== encoded) throw new Error('Некорректный формат картинки');
  const allowed = format === 'png' ? ['png'] : ['jpg', 'jpeg'];
  let fileName = typeof opts.fileName === 'string' ? opts.fileName.split(/[/\\]/).pop() : '';
  if (!fileName || fileName.length > 200 || /[\u0000-\u001f<>:"|?*]/.test(fileName)
      || !allowed.includes(path.extname(fileName).toLowerCase().slice(1))) fileName = 'tsuzuki.' + allowed[0];
  return { buf, fileName, allowed };
}

module.exports = { isMainUrl, guardMainWindow, httpUrl, regularFileBytes, backupText, readBackup, atomicWrite, importOptions, readTextImport, mediaOrDirectory, decodeImage, MAX_IMPORT_BYTES };
