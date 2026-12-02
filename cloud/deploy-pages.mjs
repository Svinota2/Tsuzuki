#!/usr/bin/env node
// ============================================================
//  ПУБЛИКАЦИЯ САЙТА НА GITHUB PAGES (Tsuzuki)
//
//  Загружает cloud/dist в ветку gh-pages репозитория Svinota2/Tsuzuki
//  через GitHub API. После каждого запуска GitHub Pages обновляется
//  автоматически (сборка 1–2 минуты).
//
//  Запуск:
//    node cloud/deploy-pages.mjs
//
//  Переменные окружения:
//    GH_TOKEN / GH_PATH — токен или путь к gh CLI (по умолчанию gh auth token)
//    SITE_REPO           — владелец/репозиторий (Svinota2/Tsuzuki)
//    SITE_BRANCH         — ветка сайта (gh-pages)
// ============================================================
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(here, 'dist');
const REPO = process.env.SITE_REPO || 'Svinota2/Tsuzuki';
const BRANCH = process.env.SITE_BRANCH || 'gh-pages';
const GH = process.env.GH_PATH || 'C:/Program Files/GitHub CLI/gh.exe';

function token() {
  if (process.env.GH_TOKEN) return process.env.GH_TOKEN.trim();
  try {
    return execFileSync(GH, ['auth', 'token'], { encoding: 'utf8' }).trim();
  } catch {
    throw new Error('Нет токена GitHub: авторизуйся через `gh auth login` или задай GH_TOKEN.');
  }
}
const AUTH = token();

async function api(method, endpoint, body) {
  const response = await fetch(`https://api.github.com/repos/${REPO}${endpoint}`, {
    method,
    headers: {
      Authorization: `Bearer ${AUTH}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'Tsuzuki-site-deploy',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* not json */ }
  if (!response.ok) {
    const message = data && data.message ? data.message : text.slice(0, 300);
    const error = new Error(`${method} ${endpoint}: ${response.status} ${message}`);
    error.status = response.status;
    throw error;
  }
  return data;
}

function collectFiles() {
  const files = [];
  const walk = (dir, prefix = '') => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const relative = prefix + entry.name;
      if (entry.isDirectory()) walk(full, relative + '/');
      else files.push({ path: relative, content: fs.readFileSync(full) });
    }
  };
  if (!fs.existsSync(ROOT)) throw new Error('Нет папки cloud/dist — сначала собери сайт.');
  walk(ROOT);
  return files;
}

async function main() {
  const files = collectFiles();
  console.log(`Файлов: ${files.length}, репозиторий: ${REPO}, ветка: ${BRANCH}`);
  const blobs = await Promise.all(files.map(async (file) => {
    const blob = await api('POST', '/git/blobs', {
      content: file.content.toString('base64'),
      encoding: 'base64',
    });
    return { path: file.path, sha: blob.sha };
  }));
  const tree = await api('POST', '/git/trees', {
    tree: blobs.map((blob) => ({ path: blob.path, mode: '100644', type: 'blob', sha: blob.sha })),
  });
  let parent = null;
  try {
    parent = (await api('GET', `/git/ref/heads/${BRANCH}`)).object.sha;
  } catch (error) {
    if (error.status !== 404) throw error;
    console.log('Ветки ещё нет — создаю первую версию сайта.');
  }
  const commit = await api('POST', '/git/commits', {
    message: `site: обновление ${new Date().toISOString()}`,
    tree: tree.sha,
    parents: parent ? [parent] : [],
  });
  if (parent) {
    await api('PATCH', `/git/refs/heads/${BRANCH}`, { sha: commit.sha, force: true });
  } else {
    await api('POST', '/git/refs', { ref: `refs/heads/${BRANCH}`, sha: commit.sha });
  }
  const [owner, repo] = REPO.split('/');
  const url = `https://${owner.toLowerCase()}.github.io/${repo}/`;
  console.log('Опубликовано:', url);
  console.log('Коммит:', commit.sha);
  console.log('GitHub Pages соберёт сайт за 1–2 минуты.');
}

main().catch((error) => {
  console.error('Не удалось опубликовать сайт:', error.message);
  process.exit(1);
});
