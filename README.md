<p align="center">
  <img src="docs/images/banner.svg" alt="Tsuzuki — трекер аниме для Windows, Linux, Android TV и телефона" width="100%">
</p>


<p align="center">
  <a href="#скачать-для-своего-устройства"><img src="https://img.shields.io/github/v/release/Svinota2/Tsuzuki?sort=semver&amp;label=%D0%B2%D0%B5%D1%80%D1%81%D0%B8%D1%8F&amp;color=ff5d48&amp;style=for-the-badge" alt="Последняя версия Tsuzuki"></a>
  <a href="#скачать-для-своего-устройства"><img src="https://img.shields.io/badge/Windows-10%20%7C%2011-0078D6?style=for-the-badge&logo=windows&logoColor=white" alt="Windows"></a>
  <a href="#скачать-для-своего-устройства"><img src="https://img.shields.io/badge/Linux-deb%20%7C%20tar.gz-FCC624?style=for-the-badge&logo=linux&logoColor=black" alt="Linux"></a>
  <a href="#скачать-для-своего-устройства"><img src="https://img.shields.io/badge/Android-6.0+-3DDC84?style=for-the-badge&logo=android&logoColor=white" alt="Android 6.0+"></a>
  <a href="https://shikimori.io"><img src="https://img.shields.io/badge/Shikimori-синхронизация-343434?style=for-the-badge" alt="Shikimori"></a>
  <a href="https://t.me/TsuzukiAnime"><img src="https://img.shields.io/badge/Telegram-канал-26A5E4?style=for-the-badge&logo=telegram&logoColor=white" alt="Telegram"></a>
</p>


<p align="center">
  <b>Каталог, трекер серий и встроенный плеер в одном приложении.<br>
  На компьютере, телевизоре и телефоне. Прогресс синхронизируется через Shikimori.</b>
</p>


<p align="center">
  <a href="#скачать-для-своего-устройства"><b>⬇&nbsp;&nbsp;Скачать Tsuzuki</b></a>
  &nbsp;·&nbsp; <a href="#скачать-для-своего-устройства">Установка</a>
  &nbsp;·&nbsp; <a href="#возможности">Возможности</a>
  &nbsp;·&nbsp; <a href="#-сборка">Сборка</a>
  &nbsp;·&nbsp; <a href="https://t.me/TsuzukiAnime">Новости</a>
  &nbsp;·&nbsp; <a href="https://tsuzukianime.pages.dev/">Веб-версия</a>
</p>

---

## Скачать для своего устройства

Сборки Tsuzuki 2.3.0. Выбери файл для своей платформы:

| Платформа | Файл | Как установить |
|---|---|---|
| Windows 10/11 | [Установщик 2.3.0](https://github.com/Svinota2/Tsuzuki/releases/download/v2.3.0/Tsuzuki-Setup.exe) | Запусти EXE. |
| Windows без установки | [ZIP 2.3.0](https://github.com/Svinota2/Tsuzuki/releases/download/v2.3.0/Tsuzuki-2.3.0-win.zip) | Распакуй архив целиком и запусти приложение. |
| Android | [Телефон 2.3.0](https://github.com/Svinota2/Tsuzuki/releases/download/v2.3.0/Tsuzuki-Phone.apk) | Открой APK на телефоне. |
| Android TV | [Телевизор 2.3.0](https://github.com/Svinota2/Tsuzuki/releases/download/v2.3.0/Tsuzuki-TV.apk) | Перенеси APK на ТВ и открой файловым менеджером. |
| Linux x86-64 | [DEB 2.3.0](https://github.com/Svinota2/Tsuzuki/releases/download/v2.3.0/Tsuzuki-2.3.0-amd64.deb) · [Архив 2.3.0](https://github.com/Svinota2/Tsuzuki/releases/download/v2.3.0/Tsuzuki-2.3.0-x64.tar.gz) | В Debian/Ubuntu открой DEB менеджером пакетов. Для архива распакуй файлы целиком и запусти приложение из полученной папки. Если система не поддерживает изоляцию Electron, используй DEB или настрой штатную песочницу; не отключай её. |

На Android при необходимости разреши установку для конкретного приложения, которым открываешь APK. Перед установкой проверь источник и сравни сумму файла с опубликованной в соответствующем выпуске, если она указана. Для старых версий Android-приложения с другой подписью заранее сохрани библиотеку перед переустановкой.

[Все предыдущие выпуски](https://github.com/Svinota2/Tsuzuki/releases) остаются доступны.

[Исходники версии 2.3.0](https://github.com/Svinota2/Tsuzuki/releases/download/v2.3.0/Tsuzuki-2.3.0-source.zip) · [Контрольные суммы файлов](https://github.com/Svinota2/Tsuzuki/releases/download/v2.3.0/SHA256.txt).

### Что нового в 2.3.0

- **Anime Boost** делает контуры чётче и сглаживает шум сжатия. Сравнить оригинал и результат можно прямо на одном кадре: потяни разделитель. Обработка выполняется на устройстве, без сервера; по умолчанию выключена. В стороннем встроенном плеере и системном мини-окне остаётся исходное видео.
- **«Смотреть вместе» и «Билет на вечер».** Обновилась комната совместного просмотра. «Билет» поможет выбрать, что посмотреть, если есть 25, 50 или 90 минут.
- **Плеер и каталог.** Доработаны возврат из полноэкранного режима, выбор качества, переход к следующей серии, поиск частей и календарь. Для пропуска опенинга нужны тайминги именно этой серии и версии видео.
- **Установка и библиотека.** Изменён порядок перезапуска на Windows и сохранения истории просмотра. На Android запуск после обновления зависит от версии ОС: если система не вернула в приложение, нажми «Открыть». Не удаляй установленную версию и не очищай её данные перед обновлением.

## Возможности

- Каталог, календарь и карточки помогают выбрать тайтл; библиотека хранит списки и отметки о просмотренных сериях.
- На Windows, Linux и Android в поддерживаемом собственном плеере кнопка пропуска появляется при наличии разметки опенинга. Переход к следующей серии относится к окончанию серии, а не к её началу.
- На телефоне поддерживаемый собственный плеер работает прямо на странице серии в портретной ориентации; выбор серий и отметки остаются доступны. Можно развернуть видео на полный экран.
- На Android 8+ с поддержкой «Картинка в картинке» собственный плеер предлагает мини-окно; при активном просмотре выход на домашний экран может автоматически открыть его с кнопкой воспроизведения/паузы. Включение зависит от разрешений системы и возможностей устройства. Полноэкранный режим скрывает системные панели штатными средствами Android, свайп временно возвращает их. Внешние встроенные страницы имеют собственные ограничения. Раскладки телефона и телевизора различаются. Качество, субтитры, перемотка и оконные режимы зависят от платформы и источника.
- Внешним каталогам, изображениям, синхронизации и онлайн-видео требуется сеть. Доступность может различаться у разных провайдеров.

## 🧩 Как устроено

```
                ┌───────────────────────────────┐
                │  Интерфейс (HTML/CSS/JS)       │   tsuzuki-src/src/renderer
                │  каталог · трекер · плеер ·    │
                │  статистика · настройки        │
                └───────┬───────────────┬───────┘
                        │               │  sync-www.sh копирует интерфейс
          preload.js    │               │  в Android-проекты
                        ▼               ▼
        ┌──────────────────────┐   ┌──────────────────────────┐
        │  Electron (ПК)       │   │  Android WebView          │
        │  main.js, services.js│   │  NativeBridge.java        │
        │  трей, файлы, плеер, │   │  уведомления (WorkManager)│
        │  автообновление      │   │  установка APK            │
        └──────────┬───────────┘   └────────────┬─────────────┘
                   │                            │
                   ▼                            ▼
          ┌─────────────────────────────────────────────┐
          │  Shikimori API · GitHub Releases (version.json) │
          └─────────────────────────────────────────────┘
```

Часть данных сохраняется на устройстве; сетевые функции обращаются к соответствующим сервисам. Документация находится в [docs](docs/).

## 🔧 Сборка

**ПК (Electron 45):**
```bash
cd tsuzuki-src
npm ci
npm start                  # запуск из исходников
npx electron-builder --win --dir  # подготовить dist/win-unpacked
makensis tools/build-installer.nsi  # фирменный установщик Windows (NSIS 3)
npm run build:linux        # deb и tar.gz
npm run release            # файлы релиза + version.json
```

**Android TV:** (в релизном архиве платформенные ресурсы уже подготовлены; не перезаписывай их при сборке)
```bash
cd tsuzuki-tv-src
./gradlew assembleRelease
```

**Android-телефон:** (используй подготовленные ресурсы)
```bash
cd tsuzuki-phone-src
./gradlew assembleRelease
```

**Релиз:** `node tools/make-release.mjs` в `tsuzuki-src` собирает файлы с постоянными именами, считает SHA-256 и пишет `version*.json` для автообновления. Перед публикацией сверяй версии, имена файлов и SHA-256 по фактическим собранным артефактам.

> [!WARNING]
> Ключ подписи и пароли в репозитории не хранятся. Для релизной сборки Android нужен `keystore.properties` рядом с проектом — создать ключ и этот файл: `tsuzuki-src\tools\make-keystore.bat`. Храни ключ в надёжном месте: без того же ключа обновление не встанет поверх установленной версии.

## 📁 Структура

```
Tsuzuki/
├── tsuzuki-src/            ПК: Electron (Windows, Linux) и общий интерфейс
│   ├── src/main/           главный процесс: окна, файлы, сервисы, обновления
│   ├── src/renderer/       интерфейс: views/, api/, components/, styles/
│   ├── tools/              установщик NSIS, make-release.mjs, тесты
│   └── CHANGES-*.md        что менялось в каждой версии
├── tsuzuki-tv-src/         Android TV: Java-мост, tv-web/, gradle
├── tsuzuki-phone-src/      Android-телефон: phone-web/phone.css, gradle
└── docs/                   история разработки, политика, инструкции
```

## 📜 Лицензия

Открытая лицензия пока не выбрана: все права принадлежат автору.

---

<p align="center">
  Сделано с любовью к аниме · <a href="https://t.me/TsuzukiAnime">t.me/TsuzukiAnime</a><br>
  <sub>続き (tsuzuki) — по-японски «продолжение»</sub>
</p>
