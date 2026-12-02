// ============================================================
//  Регрессия двух сборок Tsuzuki
//  Запуск: node --test telegram-build.test.mjs
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const pages = path.join(root, 'build', 'pages');
const telegram = path.join(root, 'build', 'telegram');
const projectDist = path.join(root, 'telegram', 'dist');

function build() {
  execFileSync(process.execPath, [path.join(root, 'build.mjs')], { cwd: root, stdio: 'pipe' });
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function assertLocalReferences(dir) {
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  const refs = [...html.matchAll(/(?:href|src)="([^"]+)"/g)].map((match) => match[1]);
  for (const ref of refs) {
    if (!ref || ref.startsWith('#') || /^(?:[a-z]+:)?\/\//i.test(ref) || /^data:/i.test(ref)) continue;
    assert.equal(ref.startsWith('/'), false, 'absolute local path: ' + ref);
    const clean = ref.split('#')[0].split('?')[0];
    if (!clean) continue;
    assert.ok(fs.existsSync(path.join(dir, clean)), 'missing asset: ' + ref);
  }
}

test('build creates both host bundles from one source', () => {
  build();
  for (const dir of [pages, telegram, projectDist]) {
    assert.ok(fs.existsSync(path.join(dir, 'index.html')), 'index.html in ' + dir);
    for (const file of ['app.js', 'players.js', 'style.css', 'icon.png', 'vendor/artplayer.min.js', 'vendor/hls.min.js']) {
      assert.ok(fs.existsSync(path.join(dir, file)), file + ' in ' + dir);
    }
  }
  assertLocalReferences(pages);
  assertLocalReferences(telegram);
});

test('manifests use correct base path for each host', () => {
  build();
  const p = readJson(path.join(pages, 'manifest.webmanifest'));
  const t = readJson(path.join(telegram, 'manifest.webmanifest'));
  assert.equal(p.start_url, '/Tsuzuki/');
  assert.equal(p.scope, '/Tsuzuki/');
  assert.equal(t.start_url, './');
  assert.equal(t.scope, './');
});

test('Telegram bundle has SDK, safe-area bridge and no Telegram code in Pages', () => {
  build();
  const t = fs.readFileSync(path.join(telegram, 'index.html'), 'utf8');
  const p = fs.readFileSync(path.join(pages, 'index.html'), 'utf8');
  assert.match(t, /vendor\/telegram-web-app\.js/);
  assert.match(t, /telegram-webapp\.js/);
  assert.match(t, /interactive-widget=resizes-content/);
  assert.ok(fs.existsSync(path.join(telegram, 'telegram-webapp.js')));
  assert.ok(fs.existsSync(path.join(telegram, 'telegram-webapp.css')));
  assert.doesNotMatch(p, /telegram-web-app|telegram-webapp\.js|interactive-widget/);

  const bridge = fs.readFileSync(path.join(telegram, 'telegram-webapp.js'), 'utf8');
  assert.match(bridge, /ready/);
  assert.match(bridge, /BackButton/);
  assert.match(bridge, /safeAreaChanged/);
  assert.match(bridge, /contentSafeAreaChanged/);
  assert.match(bridge, /visualViewport/);

  const css = fs.readFileSync(path.join(telegram, 'telegram-webapp.css'), 'utf8');
  assert.match(css, /tsz-keyboard-offset/);
  assert.match(css, /bottomnav/);
});

test('generated Telegram project points at dist and contains start handler', () => {
  build();
  const config = fs.readFileSync(path.join(root, 'telegram', 'tgcloud.jsonc'), 'utf8');
  assert.match(config, /"source"\s*:\s*"dist"/);
  const handler = fs.readFileSync(path.join(root, 'telegram', 'tgcloud', 'handlers', 'message.js'), 'utf8');
  assert.match(handler, /startapp/);
  assert.match(handler, /getMe/);
  assert.ok(fs.existsSync(path.join(root, 'telegram', 'tgcloud', 'schema.js')));
});

test('no bot/CLI secrets in browser bundles', () => {
  build();
  const forbidden = [
    /BOT_TOKEN\s*=/,
    /TELEGRAM_BOT_TOKEN\s*=/,
    /TGCLOUD_TOKEN\s*=/,
    /app\d+:[A-Za-z0-9_-]{20,}/,
    /\d{8,10}:[A-Za-z0-9_-]{35}/,
  ];
  for (const dir of [pages, telegram]) {
    for (const file of fs.readdirSync(dir, { recursive: true })) {
      const full = path.join(dir, file);
      if (!fs.statSync(full).isFile() || !/\.(?:js|json|html|css)$/i.test(full)) continue;
      const text = fs.readFileSync(full, 'utf8');
      for (const re of forbidden) assert.doesNotMatch(text, re, 'secret-like value in ' + full);
    }
  }
});
