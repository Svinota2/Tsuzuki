#!/usr/bin/env node
// ============================================================
//  ОБНОВЛЕНИЕ README ПЕРЕД РЕЛИЗОМ (добавлено в 1.9.0)
//
//  Подставляет текущую версию из package.json в бейдж, alt-текст
//  и имена Linux-файлов в README, чтобы при публикации не оставалась
//  старая версия.
//
//  Примеры:
//    node tools/update-readme.mjs
//    node tools/update-readme.mjs --push --repo Svinota2/Tsuzuki
//
//  --readme <путь>  — какой README править (по умолчанию ../../README.md)
//  --push           — закоммитить README в GitHub через gh CLI
//  --repo            владелец/репозиторий (нужен для --push)
// ============================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const arg = (name, fallback = '') => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const has = (name) => args.includes(name);

const version = JSON.parse(fs.readFileSync(path.join(here, '..', 'package.json'), 'utf8')).version;
const readmePath = path.resolve(arg('--readme', path.join(here, '..', '..', 'README.md')));
if (!fs.existsSync(readmePath)) {
  console.error('README не найден:', readmePath);
  process.exit(1);
}

let text = fs.readFileSync(readmePath, 'utf8');
const before = text;
text = text
  .replace(/версия-\d+\.\d+\.\d+-ff5d48/g, `версия-${version}-ff5d48`)
  .replace(/Версия \d+\.\d+\.\d+/g, `Версия ${version}`)
  .replace(/Tsuzuki-\d+\.\d+\.\d+-/g, `Tsuzuki-${version}-`);

if (text === before) {
  console.log(`README уже содержит версию ${version}:`, readmePath);
} else {
  fs.writeFileSync(readmePath, text, 'utf8');
  console.log(`README обновлён до ${version}:`, readmePath);
}

if (!has('--push')) process.exit(0);

const repo = arg('--repo');
if (!repo) {
  console.error('Для --push нужен --repo владелец/репозиторий');
  process.exit(1);
}
const ghCandidates = [process.env.GH_PATH, 'C:/Program Files/GitHub CLI/gh.exe', 'gh'].filter(Boolean);
let gh = null;
for (const candidate of ghCandidates) {
  try {
    execFileSync(candidate, ['--version'], { stdio: 'ignore' });
    gh = candidate;
    break;
  } catch { /* пробуем следующий */ }
}
if (!gh) {
  console.error('GitHub CLI (gh) не найден. Установи gh или укажи GH_PATH.');
  process.exit(1);
}

const run = (ghArgs) => execFileSync(gh, ghArgs, { encoding: 'utf8' }).trim();
const sha = run(['api', `repos/${repo}/contents/README.md`, '--jq', '.sha']);
const payload = JSON.stringify({
  message: `docs: версия ${version} в README`,
  content: Buffer.from(fs.readFileSync(readmePath, 'utf8'), 'utf8').toString('base64'),
  sha,
});
const tmp = path.join(os.tmpdir(), `tsuzuki-readme-${Date.now()}.json`);
fs.writeFileSync(tmp, payload, 'utf8');
try {
  const result = run(['api', '-X', 'PUT', `repos/${repo}/contents/README.md`, '--input', tmp]);
  const parsed = JSON.parse(result);
  console.log('README отправлен в GitHub:', parsed.commit && parsed.commit.html_url ? parsed.commit.html_url : 'ok');
} finally {
  try { fs.unlinkSync(tmp); } catch { /* ignore */ }
}
