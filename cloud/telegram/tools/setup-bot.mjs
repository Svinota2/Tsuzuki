#!/usr/bin/env node
// ============================================================
//  Одноразовая настройка бота через Bot API.
//  Токен и URL берутся ТОЛЬКО из окружения и не пишутся на диск.
//
//  TELEGRAM_BOT_TOKEN=... MINI_APP_URL=https://app<id>.tgcloud.ai/ \
//      node tools/setup-bot.mjs
//
//  Main Mini App и username всё равно настраиваются в BotFather:
//  Bot API не умеет назначать Main Mini App.
// ============================================================
const token = String(process.env.TELEGRAM_BOT_TOKEN || '').trim();
const miniAppUrl = String(process.env.MINI_APP_URL || '').trim();
if (!token) {
  console.error('Нужен TELEGRAM_BOT_TOKEN в окружении. Токен не сохраняется.');
  process.exit(1);
}
if (!/^https:\/\/[^/]+\/$/.test(miniAppUrl)) {
  console.error('Нужен MINI_APP_URL вида https://app<id>.tgcloud.ai/ (с завершающим /).');
  process.exit(1);
}

async function call(method, payload = {}) {
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(30000),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data?.ok) {
    throw new Error(`${method}: ${data?.description || response.status}`);
  }
  return data.result;
}

try {
  const me = await call('getMe');
  await call('setMyCommands', {
    commands: [
      { command: 'start', description: 'Открыть Tsuzuki' },
      { command: 'app', description: 'Открыть Mini App' },
    ],
    scope: { type: 'all_private_chats' },
  });
  await call('setChatMenuButton', {
    menu_button: {
      type: 'web_app',
      text: 'Открыть Tsuzuki',
      web_app: { url: miniAppUrl },
    },
  });
  console.log(`Бот @${me.username}: команды и Menu Button настроены.`);
  console.log('Main Mini App нужно назначить в BotFather: /mybots -> бот -> Main Mini App.');
} catch (error) {
  console.error('Ошибка Bot API: ' + error.message);
  process.exit(1);
}
