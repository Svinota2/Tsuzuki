# Tsuzuki — Telegram Mini App: сборка, деплой и проверка

Дата подготовки: 2026-12-02

## Что уже готово локально

- Единый исходник сайта: `dist/`.
- Воспроизводимая сборка двух хостов: `node build.mjs`.
  - `build/pages/` — GitHub Pages, базовый путь `/Tsuzuki/`.
  - `build/telegram/` — Telegram Serverless, корень `/`.
  - `telegram/dist/` — та же Telegram-сборка, указанная в `tgcloud.jsonc`.
- Telegram-сборка содержит:
  - официальный `vendor/telegram-web-app.js` (локальная копия);
  - `telegram-webapp.js` — `ready()`, `expand()`, safe-area/content-safe-area,
    события `viewportChanged`, BackButton, учёт клавиатуры через `visualViewport`;
  - `telegram-webapp.css` — отступы safe-area, нижняя навигация, поля входа;
  - `viewport-fit=cover, interactive-widget=resizes-content`.
- Обычная браузерная сборка не содержит Telegram-кода и не меняет текущий сайт.
- Проект бота: `telegram/`.
  - `tgcloud.jsonc` → `static.source = "dist"`.
  - `tgcloud/handlers/message.js` — `/start`, `/app`, `/open` отвечают кнопкой
    «Открыть Tsuzuki» на `https://t.me/<bot>?startapp`.
  - `tools/setup-bot.mjs` — необязательная настройка команд и Menu Button через Bot API.
- Секреты не нужны для сборки браузера. В `telegram/dist` не попадают токены.

## Проверки, выполненные здесь

- `node --test telegram-build.test.mjs` — 5/5.
- `node --test cloud.test.mjs` — 1/1.
- Локальный запуск Telegram-сборки **без Telegram**: сайт работает,
  Telegram-классы не включаются, кнопки не ломаются.
- Локальный запуск Pages-сборки по пути `/Tsuzuki/`: каталог, стили и vendor
  грузятся, Telegram-кода нет.
- Mock Telegram WebApp (headless Edge):
  - вызваны `ready`, `expand`, установка цветов;
  - safe-area и content-safe-area переменные применились (`47px`, `34px`, `10px`);
  - BackButton скрыт на каталоге, показан на `#library` и возвращает на каталог;
  - `viewportHeight` записан в CSS-переменную.
- Функциональный прогон Telegram-сборки с mock Telegram:
  - каталог загрузился (31 карточка);
  - поиск «Врата Штейна» вернул релевантные тайтлы;
  - «Смотреть» → страница плеера → 25 серий;
  - выбор релиза и серии → ArtPlayer с 10 контролами;
  - `#account` показал форму входа с двумя полями.
- Проверены относительные пути скриптов, стилей, vendor, иконки и манифеста
  для обеих сборок. Секретов в собранных файлах нет.

## Чего не было в окружении

В этом окружении **нет доступа к BotFather** и нет токена нового бота/CLI:
не найдено `.tgcloud/credentials`, токена бота или папки `TsuzukiPublisher`.
Также нет `npx`/`npm` в PATH. Поэтому:

- облачный проект Telegram Serverless **не создан**;
- `tgcloud status`/`push` **не выполнялись**;
- реальная ссылка `https://app<id>.tgcloud.ai/` **не получена**;
- вход/выход в Supabase из Telegram, изменение прогресса и его видимость
  на обычном сайте **не проверены** (нет тестового аккаунта и Telegram-клиента);
- клавиатура, safe-area и BackButton в реальном Telegram на iPhone/Android
  **не проверены** — только в mock WebView;
- канал `@TsuzukiAnime` и бот-публикатор **не трогались**, постов не было.

Ниже — точные действия, которые остались.

## 1. Собрать сайт

```powershell
cd C:\Users\dmitr\Downloads\Tsuzuki\Исходники\cloud
node build.mjs
node --test telegram-build.test.mjs
```

Повторная сборка полностью перезаписывает `build/pages`, `build/telegram` и
`telegram/dist`; исходники `dist/` не меняются.

## 2. Создать отдельного бота

В Telegram, **не трогая бота-публикатора канала**:

1. Открыть [@BotFather](https://t.me/BotFather).
2. `/newbot` → имя `Tsuzuki`, username вида `TsuzukiMiniAppBot`
   (username должен быть свободным).
3. Открыть **этого бота** в BotFather → **Serverless** → включить.
4. BotFather → бот → **Serverless** → **CLI Access** → скопировать токен
   вида `app<id>:<secret>`.

Токен канала `@TsuzukiAnime` не использовать и не менять: публикация постов
остаётся отдельной командой владельца.

## 3. Подключить проект и задеплоить

```powershell
cd C:\Users\dmitr\Downloads\Tsuzuki\Исходники\cloud\telegram
npm install
npx tgcloud login
npx tgcloud status
npx tgcloud push
```

- `login` — единственная команда, которая спрашивает CLI-токен; он сохраняется
  в `telegram/.tgcloud/credentials` и **не должен попадать в Git/архив**.
- Если в облаке уже есть обработчики, для обновления **только статики**
  используйте целевой деплой:
  ```powershell
  npx tgcloud push dist/
  ```
  Для нового бота можно делать полный `npx tgcloud push`.
- `push` печатает точный адрес вида
  `https://app<id>.tgcloud.ai/` — это URL Telegram-хостинга.

В CI вместо логина:

```powershell
$env:TGCLOUD_TOKEN = 'app<id>:<secret>'
npx tgcloud push
```

Токен не коммитить и не включать в архивы.

## 4. Настроить BotFather

1. В BotFather открыть бота → **Main Mini App**.
2. Указать точный HTTPS-адрес из `npx tgcloud push`
   (`https://app<id>.tgcloud.ai/`).
3. При желании заполнить описание/обложку Mini App.
4. В личном чате бота кнопка «Открыть Tsuzuki»:
   - Menu Button: `npx`-скрипт ниже или BotFather `/setmenubutton`;
   - `/start` уже отвечает inline-кнопкой на `https://t.me/<bot>?startapp`.
5. Команды:
   ```powershell
   cd C:\Users\dmitr\Downloads\Tsuzuki\Исходники\cloud\telegram
   $env:TELEGRAM_BOT_TOKEN = '<токен бота>'
   $env:MINI_APP_URL = 'https://app<id>.tgcloud.ai/'
   node tools/setup-bot.mjs
   ```
   Скрипт ставит команды `/start`, `/app` и Menu Button типа `web_app`.
6. Проверить публичную ссылку:

```text
https://t.me/<bot_username>?startapp
```

Main Mini App обязательно назначить в BotFather: без этого `?startapp`
не откроет полноценное приложение.

## 5. Supabase

Используется тот же Supabase-проект и текущий вход Tsuzuki (логин/пароль).
Секретные ключи Supabase в браузерную сборку не добавлялись.

Для текущего входа по логину/паролю **redirect URL не нужен**: письма и OAuth
не используются. Если позже включить восстановление по почте/OAuth — добавить
`https://app<id>.tgcloud.ai/**` в Supabase → Authentication → URL Configuration
(Site URL / Redirect URLs) и проверить вход.

Автоматический вход по Telegram ID, SQLite и привязка Telegram к аккаунту
Tsuzuki в этой версии **не реализованы** — по требованию отложены.

## 6. Проверка после деплоя

Выполнить в Telegram на iPhone и Android:

- открыть `https://t.me/<bot>?startapp` и кнопку из `/start`;
- каталог, поиск, карточка, «Смотреть», плеер AniLibria, Kodik;
- вход существующим аккаунтом Tsuzuki, выход, повторный вход;
- изменить прогресс/статус в Mini App и увидеть изменение на
  `https://svinota2.github.io/Tsuzuki/` под тем же аккаунтом;
- проверить клавиатуру в полях логина/пароля;
- проверить системную кнопку «Назад» на `#library`, `#player`, `#account`;
- проверить нижнюю навигацию над safe-area и клавиатурой.

Пункты, которые нельзя проверить без Telegram-клиента, аккаунта и
BotFather, остаются невыполненными до появления доступа.

## 7. Что не трогать

- Не публиковать посты в `@TsuzukiAnime` от этого бота.
- Не менять бота-публикатора канала.
- Не коммитить `.tgcloud/`, `node_modules/`, `.env`, пароли и токены.
- Не заменять текущий сайт GitHub Pages этой сборкой: сборка `build/pages`
  предназначена только для проверки/отдельной публикации.
- `.tgcloud/` и секреты исключены из Git; `telegram/dist/` — генерируемая папка,
  её можно не коммитить, но она нужна локально для `tgcloud push`.
