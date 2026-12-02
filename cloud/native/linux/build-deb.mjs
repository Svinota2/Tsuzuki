// Сборка .deb для Tsuzuki вручную (electron-builder на Windows не умеет: нужен fpm).
// Запуск: node build-deb.mjs <linux-unpacked> <out.deb> <version>
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';

const [, , appDirArg, outFileArg, versionArg] = process.argv;
if (!appDirArg || !outFileArg) {
  console.error('usage: node build-deb.mjs <linux-unpacked> <out.deb> [version]');
  process.exit(1);
}
const appDir = path.resolve(appDirArg);
const outFile = path.resolve(outFileArg);
const version = versionArg || '1.6.1';
const PRODUCT = 'Tsuzuki';
const EXE = 'tsuzuki';
const ROOT = `/opt/${PRODUCT}`;
const work = fs.mkdtempSync(path.join(path.dirname(outFile), 'tsuzuki-deb-'));

function walk(dir, base = '') {
  const out = [];
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    const rel = base ? `${base}/${name}` : name;
    const st = fs.statSync(full);
    if (st.isDirectory()) { out.push({ rel, full, dir: true }); out.push(...walk(full, rel)); }
    else if (st.isFile()) out.push({ rel, full, dir: false, size: st.size });
  }
  return out;
}
function octal(n, width) {
  const s = n.toString(8);
  return ('0'.repeat(Math.max(0, width - 1 - s.length)) + s + '\0');
}
function tarHeader({ name, mode, size, typeflag = '0', mtime = 1700000000 }) {
  const h = Buffer.alloc(512, 0);
  const write = (str, off, len) => h.write(str, off, len, 'utf8');
  if (Buffer.byteLength(name) > 100) throw new Error('Слишком длинный путь для tar: ' + name);
  write(name, 0, 100);
  write(octal(mode, 8), 100, 8);
  write(octal(0, 8), 108, 8);
  write(octal(0, 8), 116, 8);
  write(octal(size, 12), 124, 12);
  write(octal(mtime, 12), 136, 12);
  h.write('        ', 148, 8, 'ascii');
  h.write(typeflag, 156, 1, 'ascii');
  h.write('ustar\0', 257, 6, 'ascii');
  h.write('00', 263, 2, 'ascii');
  write('root', 265, 32);
  write('root', 297, 32);
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += h[i];
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
  return h;
}
function buildTar(entries) {
  const chunks = [];
  for (const e of entries) {
    if (e.dir) {
      chunks.push(tarHeader({ name: e.name.endsWith('/') ? e.name : e.name + '/', mode: 0o755, size: 0, typeflag: '5' }));
    } else {
      const data = fs.readFileSync(e.full);
      chunks.push(tarHeader({ name: e.name, mode: e.mode ?? (e.exec ? 0o755 : 0o644), size: data.length }));
      chunks.push(data);
      const pad = (512 - (data.length % 512)) % 512;
      if (pad) chunks.push(Buffer.alloc(pad, 0));
    }
  }
  chunks.push(Buffer.alloc(1024, 0));
  return Buffer.concat(chunks);
}

const stage = path.join(work, 'stage');
fs.mkdirSync(stage, { recursive: true });

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const name of fs.readdirSync(src)) {
    const s = path.join(src, name);
    const d = path.join(dst, name);
    const st = fs.statSync(s);
    if (st.isDirectory()) copyDir(s, d);
    else if (st.isFile()) fs.copyFileSync(s, d);
  }
}
copyDir(appDir, path.join(stage, 'opt', PRODUCT));

const appArmor = `abi <abi/4.0>,\ninclude <tunables/global>\n\nprofile "${EXE}" "${ROOT}/${EXE}" flags=(unconfined) {\n  userns,\n\n  # Site-specific additions and overrides. See local/README for details.\n  include if exists <local/${EXE}>\n}\n`;
fs.writeFileSync(path.join(stage, 'opt', PRODUCT, 'resources', 'apparmor-profile'), appArmor, 'utf8');

const desktop = `[Desktop Entry]
Name=${PRODUCT}
Exec=${ROOT}/${EXE} %U
Terminal=false
Type=Application
Icon=${EXE}
StartupWMClass=${PRODUCT}
Comment=Каталог и трекер аниме: Shikimori, онлайн-просмотр Kodik, свои файлы
Categories=AudioVideo;
`;
fs.mkdirSync(path.join(stage, 'usr', 'share', 'applications'), { recursive: true });
fs.writeFileSync(path.join(stage, 'usr', 'share', 'applications', `${EXE}.desktop`), desktop, 'utf8');

const iconSrc = process.env.TSUZUKI_PACKAGE_ICON || '';
fs.mkdirSync(path.join(stage, 'usr', 'share', 'icons', 'hicolor', '512x512', 'apps'), { recursive: true });
if (fs.existsSync(iconSrc)) fs.copyFileSync(iconSrc, path.join(stage, 'usr', 'share', 'icons', 'hicolor', '512x512', 'apps', `${EXE}.png`));

const changelog = `tsuzuki (${version}) unstable; urgency=medium

  * Подтверждение почты, восстановление пароля и общая библиотека.

 -- Tsuzuki <tsuzuki@localhost>  Thu, 26 Nov 2026 00:00:00 +0000
`;
fs.mkdirSync(path.join(stage, 'usr', 'share', 'doc', 'tsuzuki'), { recursive: true });
fs.writeFileSync(path.join(stage, 'usr', 'share', 'doc', 'tsuzuki', 'changelog.gz'), zlib.gzipSync(Buffer.from(changelog, 'utf8'), { level: 9 }));

const controlDir = path.join(work, 'control');
fs.mkdirSync(controlDir, { recursive: true });
const files = walk(stage);
const installedKb = Math.ceil(files.reduce((s, f) => s + (f.size || 0), 0) / 1024);
const md5lines = files.filter((f) => !f.dir).map((f) => {
  const sum = crypto.createHash('md5').update(fs.readFileSync(f.full)).digest('hex');
  return `${sum}  ${f.rel}`;
});
fs.writeFileSync(path.join(controlDir, 'md5sums'), md5lines.join('\n') + '\n', 'utf8');

const control = `Package: ${EXE}
Version: ${version}
License: MIT
Vendor: Tsuzuki
Architecture: amd64
Maintainer: Tsuzuki <tsuzuki@localhost>
Installed-Size: ${installedKb}
Depends: libgtk-3-0, libnotify4, libnss3, libxss1, libxtst6, xdg-utils, libatspi2.0-0, libuuid1, libsecret-1-0
Recommends: libappindicator3-1
Section: default
Priority: optional
Homepage: https://tsuzuki-anime.fragrantapple5.chatgpt.site/
Description: Каталог и трекер аниме
  Каталог и трекер аниме: Shikimori, онлайн-просмотр Kodik, свои файлы, блокировка рекламы
`;
fs.writeFileSync(path.join(controlDir, 'control'), control, 'utf8');

const postinst = `#!/bin/bash

if type update-alternatives >/dev/null 2>&1; then
    if [ -L '/usr/bin/${EXE}' -a -e '/usr/bin/${EXE}' -a "\`readlink '/usr/bin/${EXE}'\`" != '/etc/alternatives/${EXE}' ]; then
        rm -f '/usr/bin/${EXE}'
    fi
    update-alternatives --install '/usr/bin/${EXE}' '${EXE}' '${ROOT}/${EXE}' 100 || ln -sf '${ROOT}/${EXE}' '/usr/bin/${EXE}'
else
    ln -sf '${ROOT}/${EXE}' '/usr/bin/${EXE}'
fi

if ! { [[ -L /proc/self/ns/user ]] && unshare --user true; }; then
    chmod 4755 '${ROOT}/chrome-sandbox' || true
else
    chmod 0755 '${ROOT}/chrome-sandbox' || true
fi

if hash update-mime-database 2>/dev/null; then update-mime-database /usr/share/mime || true; fi
if hash update-desktop-database 2>/dev/null; then update-desktop-database /usr/share/applications || true; fi

if apparmor_status --enabled > /dev/null 2>&1; then
  APPARMOR_PROFILE_SOURCE='${ROOT}/resources/apparmor-profile'
  APPARMOR_PROFILE_TARGET='/etc/apparmor.d/${EXE}'
  if apparmor_parser --skip-kernel-load --debug "$APPARMOR_PROFILE_SOURCE" > /dev/null 2>&1; then
    cp -f "$APPARMOR_PROFILE_SOURCE" "$APPARMOR_PROFILE_TARGET"
    if ! { [ -x '/usr/bin/ischroot' ] && /usr/bin/ischroot; } && hash apparmor_parser 2>/dev/null; then
      apparmor_parser --replace --write-cache --skip-read-cache "$APPARMOR_PROFILE_TARGET"
    fi
  fi
fi
`;
fs.writeFileSync(path.join(controlDir, 'postinst'), postinst, 'utf8');

const postrm = `#!/bin/bash

if type update-alternatives >/dev/null 2>&1; then
    update-alternatives --remove '${EXE}' '${ROOT}/${EXE}'
else
    rm -f '/usr/bin/${EXE}'
fi

APPARMOR_PROFILE_DEST='/etc/apparmor.d/${EXE}'
if [ -f "$APPARMOR_PROFILE_DEST" ]; then
  if apparmor_status --enabled > /dev/null 2>&1; then
    if ! { [ -x '/usr/bin/ischroot' ] && /usr/bin/ischroot; } && hash apparmor_parser 2>/dev/null; then
      apparmor_parser --remove "$APPARMOR_PROFILE_DEST" || true
    fi
  fi
  rm -f "$APPARMOR_PROFILE_DEST"
fi
`;
fs.writeFileSync(path.join(controlDir, 'postrm'), postrm, 'utf8');

const dataEntries = files.map((f) => ({ ...f, name: './' + f.rel, exec: f.rel === `opt/${PRODUCT}/${EXE}` || f.rel === `opt/${PRODUCT}/chrome-sandbox` || f.rel === `opt/${PRODUCT}/chrome_crashpad_handler` }));
const dataGz = zlib.gzipSync(buildTar(dataEntries), { level: 9 });
const controlEntries = ['control', 'md5sums', 'postinst', 'postrm'].map((n) => ({ name: './' + n, full: path.join(controlDir, n), exec: n === 'postinst' || n === 'postrm' }));
const controlGz = zlib.gzipSync(buildTar(controlEntries), { level: 9 });

function arMember(name, data) {
  const h = Buffer.alloc(60, 32);
  h.write(name, 0, 16, 'ascii');
  h.write('0', 16, 12, 'ascii');
  h.write('0', 28, 6, 'ascii');
  h.write('0', 34, 6, 'ascii');
  h.write('100644', 40, 8, 'ascii');
  h.write(String(data.length), 48, 10, 'ascii');
  h.write('`\n', 58, 2, 'ascii');
  const pad = data.length % 2 ? Buffer.from('\n') : Buffer.alloc(0);
  return Buffer.concat([h, data, pad]);
}
const ar = Buffer.concat([
  Buffer.from('!<arch>\n', 'ascii'),
  arMember('debian-binary', Buffer.from('2.0\n', 'ascii')),
  arMember('control.tar.gz', controlGz),
  arMember('data.tar.gz', dataGz),
]);
fs.writeFileSync(outFile, ar);
console.log('OK', outFile, (ar.length / 1048576).toFixed(2) + ' MB', 'files:', files.filter((f) => !f.dir).length, 'installedKb:', installedKb);
fs.rmSync(work, { recursive: true, force: true });
