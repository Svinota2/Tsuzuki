# Tsuzuki Cloud — аккаунты и общая библиотека

Исходники сайта и интеграция облачных аккаунтов (Supabase).

## Что здесь
- `dist/` — единый исходник статического сайта (каталог, библиотека, аккаунт, плеер).
- `build.mjs` — воспроизводимая сборка двух хостов: GitHub Pages (`/Tsuzuki/`)
  и Telegram Serverless (`/`).
- `telegram-overlay/` — официальный Telegram WebApp SDK и обвязка Mini App.
- `telegram/` — проект Telegram Serverless (`tgcloud`), бот и настройка.
- `HANDOFF-TELEGRAM.md` — сборка, деплой в Telegram и оставшиеся действия BotFather.
- `supabase/` — SQL-схема библиотеки и триггер регистрации по логину.
- `native/` — интеграция аккаунтов в ПК/Android: `account.js`, `auth-form.js`, `cloud-api.js`,
  скрипты установки в исходники и перепаковки сборок.
- `configure.mjs` — подставляет URL проекта Supabase и publishable-ключ в `dist/cloud-config.js`.
- `cloud.test.mjs` — тест клиента Supabase (`node --test cloud.test.mjs`).
- `telegram-build.test.mjs` — тест двух сборок и Telegram-обвязки.

## Telegram Mini App

```powershell
node build.mjs
node --test telegram-build.test.mjs
```

Подробности деплоя, BotFather и проверки — в `HANDOFF-TELEGRAM.md`.
Токены ботов и `.tgcloud/` в репозиторий не добавляются.

## В приложении
Экран «Аккаунт Tsuzuki» доступен из «Настроек» и «Моей библиотеки»:
создание аккаунта по логину/паролю, вход, общая библиотека, перенос тайтлов
в аккаунт и обратно на устройство. Подробности — в `HANDOFF.md`.

## Действующий проект
- Supabase: `auqfgnvoigtvooqhcfsi`
- Сайт: https://tsuzuki-anime.fragrantapple5.chatgpt.site
- Логины хранятся как служебные адреса `<логин>@accounts.tsuzuki.invalid`,
  настоящая почта не запрашивается, восстановление по почте пока не подключено.
