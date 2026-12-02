// Упаковка linux-unpacked в tar.gz с правильными POSIX-правами.
// Запуск: node build-tar.mjs <linux-unpacked> <out.tar.gz>
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const [, , dirArg, outArg] = process.argv;
const dir = path.resolve(dirArg);
const out = path.resolve(outArg);
const EXEC = new Set(['tsuzuki', 'chrome-sandbox', 'chrome_crashpad_handler']);

function walk(d, base = '') {
  const res = [];
  for (const name of fs.readdirSync(d).sort()) {
    const full = path.join(d, name);
    const rel = base ? `${base}/${name}` : name;
    const st = fs.statSync(full);
    if (st.isDirectory()) { res.push({ rel, dir: true }); res.push(...walk(full, rel)); }
    else if (st.isFile()) res.push({ rel, full, size: st.size });
  }
  return res;
}
function octal(n, w) { const s = n.toString(8); return '0'.repeat(Math.max(0, w - 1 - s.length)) + s + '\0'; }
function header(name, { mode = 0o644, size = 0, typeflag = '0' } = {}) {
  const h = Buffer.alloc(512, 0);
  if (Buffer.byteLength(name) > 100) throw new Error('long path: ' + name);
  h.write(name, 0, 100, 'utf8');
  h.write(octal(mode, 8), 100, 8); h.write(octal(0, 8), 108, 8); h.write(octal(0, 8), 116, 8);
  h.write(octal(size, 12), 124, 12); h.write(octal(1700000000, 12), 136, 12);
  h.write('        ', 148, 8, 'ascii'); h.write(typeflag, 156, 1, 'ascii');
  h.write('ustar\0', 257, 6, 'ascii'); h.write('00', 263, 2, 'ascii');
  h.write('root', 265, 32, 'utf8'); h.write('root', 297, 32, 'utf8');
  let sum = 0; for (let i = 0; i < 512; i++) sum += h[i];
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
  return h;
}
const files = walk(dir);
const chunks = [];
for (const f of files) {
  const name = './' + f.rel + (f.dir ? '/' : '');
  if (f.dir) { chunks.push(header(name, { mode: 0o755, typeflag: '5' })); continue; }
  const data = fs.readFileSync(f.full);
  const mode = EXEC.has(f.rel) ? 0o755 : 0o644;
  chunks.push(header(name, { mode, size: data.length }));
  chunks.push(data);
  const pad = (512 - (data.length % 512)) % 512;
  if (pad) chunks.push(Buffer.alloc(pad));
}
chunks.push(Buffer.alloc(1024));
const gz = zlib.gzipSync(Buffer.concat(chunks), { level: 9 });
fs.writeFileSync(out, gz);
console.log('OK', out, (gz.length / 1048576).toFixed(2) + ' MB', 'files:', files.filter(f => !f.dir).length);
