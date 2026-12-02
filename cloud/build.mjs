// ============================================================
//  Tsuzuki — сборка сайта для двух хостов
//    pages    -> GitHub Pages, базовый путь /Tsuzuki/
//    telegram -> Telegram Serverless, корень /
//
//  Один исходник: cloud/dist
//  Telegram-обвязка: cloud/telegram-overlay
//
//  Запуск:  node build.mjs
//  Результат: cloud/build/pages, cloud/build/telegram
//             и готовый cloud/telegram/dist
// ============================================================
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const sourceDir = path.join(root, 'dist');
const overlayDir = path.join(root, 'telegram-overlay');
const buildDir = path.join(root, 'build');
const pagesDir = path.join(buildDir, 'pages');
const telegramDir = path.join(buildDir, 'telegram');
const projectDir = path.join(root, 'telegram');
const projectDist = path.join(projectDir, 'dist');

const PAGES_BASE = '/Tsuzuki/';
const PAGES_MANIFEST = {
  name: 'Tsuzuki',
  short_name: 'Tsuzuki',
  lang: 'ru',
  start_url: PAGES_BASE,
  scope: PAGES_BASE,
  display: 'standalone',
  background_color: '#0e1015',
  theme_color: '#0e1015',
  icons: [{ src: 'icon.png', type: 'image/png', sizes: 'any' }],
};
const TELEGRAM_MANIFEST = {
  ...PAGES_MANIFEST,
  start_url: './',
  scope: './',
};

function fail(message) {
  console.error('BUILD ERROR: ' + message);
  process.exit(1);
}

function assertSource() {
  for (const name of ['index.html', 'app.js', 'players.js', 'cloud-config.js', 'style.css', 'vendor/artplayer.min.js']) {
    if (!fs.existsSync(path.join(sourceDir, name))) fail('нет исходного файла dist/' + name);
  }
  if (!fs.existsSync(path.join(overlayDir, 'vendor', 'telegram-web-app.js'))) {
    fail('нет официального SDK cloud/telegram-overlay/vendor/telegram-web-app.js');
  }
  if (!fs.existsSync(path.join(overlayDir, 'telegram-webapp.js'))) {
    fail('нет cloud/telegram-overlay/telegram-webapp.js');
  }
}

function resetDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
}

function copyTree(from, to, options = {}) {
  if (!fs.existsSync(from)) fail('нет папки ' + from);
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (options.skip && options.skip(entry.name)) continue;
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) copyTree(src, dst, options);
    else if (entry.isFile()) fs.copyFileSync(src, dst);
  }
}

function writeJson(file, value) {
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

function telegramIndex(html) {
  if (!html.includes('<script type="module" src="./app.js"></script>')) {
    fail('в index.html не найден тег app.js');
  }
  return html
    .replace(
      'content="width=device-width, initial-scale=1, viewport-fit=cover"',
      'content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content"'
    )
    .replace(
      '<link rel="stylesheet" href="./style.css">',
      '<link rel="stylesheet" href="./style.css">\n  <link rel="stylesheet" href="./telegram-webapp.css">'
    )
    .replace(
      '<script type="module" src="./app.js"></script>',
      '<script src="./vendor/telegram-web-app.js"></script>\n' +
        '  <script src="./telegram-webapp.js"></script>\n' +
        '  <script type="module" src="./app.js"></script>'
    );
}

function validateLocalReferences(dir, indexFile) {
  const html = fs.readFileSync(indexFile, 'utf8');
  const refs = [...html.matchAll(/(?:href|src)="([^"]+)"/g)].map((match) => match[1]);
  for (const ref of refs) {
    if (!ref || ref.startsWith('#') || /^(?:[a-z]+:)?\/\//i.test(ref) || /^data:/i.test(ref)) continue;
    if (ref.startsWith('/')) fail('абсолютный локальный путь в ' + path.basename(indexFile) + ': ' + ref);
    const clean = ref.split('#')[0].split('?')[0];
    if (!clean) continue;
    const target = path.resolve(dir, clean);
    if (!target.startsWith(path.resolve(dir) + path.sep)) fail('путь выходит за сборку: ' + ref);
    if (!fs.existsSync(target)) fail('битая ссылка ' + ref + ' в ' + path.basename(indexFile));
  }
}

function checkNoSecrets(dir) {
  const forbidden = [
    /BOT_TOKEN\s*=/,
    /TELEGRAM_BOT_TOKEN\s*=/,
    /TGCLOUD_TOKEN\s*=/,
    /app\d+:[A-Za-z0-9_-]{20,}/,
    /\d{8,10}:[A-Za-z0-9_-]{35}/,
  ];
  for (const file of fs.readdirSync(dir, { recursive: true })) {
    const full = path.join(dir, file);
    if (!fs.statSync(full).isFile()) continue;
    if (!/\.(?:js|html|json|css|txt|md)$/i.test(full)) continue;
    const text = fs.readFileSync(full, 'utf8');
    for (const re of forbidden) {
      if (re.test(text)) fail('похоже на секрет в собранном файле ' + file);
    }
  }
}

function buildPages() {
  resetDir(pagesDir);
  copyTree(sourceDir, pagesDir, { skip: (name) => name === '.nojekyll' });
  writeJson(path.join(pagesDir, 'manifest.webmanifest'), PAGES_MANIFEST);
  fs.writeFileSync(path.join(pagesDir, '.nojekyll'), '', 'utf8');
  validateLocalReferences(pagesDir, path.join(pagesDir, 'index.html'));
  console.log('pages:   ' + pagesDir + '  base ' + PAGES_BASE);
}

function buildTelegram() {
  resetDir(telegramDir);
  copyTree(sourceDir, telegramDir, { skip: (name) => name === '.nojekyll' });
  copyTree(overlayDir, telegramDir);
  writeJson(path.join(telegramDir, 'manifest.webmanifest'), TELEGRAM_MANIFEST);
  const indexFile = path.join(telegramDir, 'index.html');
  fs.writeFileSync(indexFile, telegramIndex(fs.readFileSync(indexFile, 'utf8')), 'utf8');
  validateLocalReferences(telegramDir, indexFile);
  if (!fs.readFileSync(indexFile, 'utf8').includes('telegram-web-app.js')) fail('SDK не внедрён в Telegram index');
  console.log('telegram:' + telegramDir + '  base /');
}

function syncTelegramProject() {
  if (!fs.existsSync(path.join(projectDir, 'tgcloud.jsonc'))) fail('нет cloud/telegram/tgcloud.jsonc');
  fs.rmSync(projectDist, { recursive: true, force: true });
  copyTree(telegramDir, projectDist);
  console.log('project: ' + projectDist);
}

function main() {
  assertSource();
  buildPages();
  buildTelegram();
  checkNoSecrets(pagesDir);
  checkNoSecrets(telegramDir);
  syncTelegramProject();
  console.log('OK: сборки готовы');
}

main();
