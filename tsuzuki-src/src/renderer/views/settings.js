import { resetSourceChoices } from '../components/source-notice.js';
// ============================================================
//  НАСТРОЙКИ: цвет, резервные копии, импорт с Shikimori.
// ============================================================

// ------------------------------------------------------------
//  ИЗМЕНЕНО В 1.1 (02.11.2026):
//  - раздел «Внешний вид и поведение» (из custom.js)
//  - импорт из MAL-файла и AniList
// ------------------------------------------------------------

import * as store from '../store.js';
import { refreshBlocklist } from '../api/blocklist.js';
import { fetchUserList, clearFranchiseCache } from '../api/shikimori.js';
import { parseMalXml, fetchAniList, applyImport, parseAnixartBookmarks, importAnixart } from '../api/importers.js';
import { OPTIONS, GROUPS, valueOf, setOption, resetCustom, applyCustom } from '../custom.js';
import { kodikError } from '../api/kodik.js';
import { ACCENTS, applyAccent } from '../theme.js';
import { esc, toast, confirmDialog } from '../utils.js';
import { resetCatalog } from './catalog.js';
// ИЗМЕНЕНО В 1.3: синхронизация, автообновление, анонимная статистика
// ИЗМЕНЕНО В 1.6: статусы и установка обновления вынесены в api/updater.js
import { getStatus as getSyncStatus, login as syncLogin, loginWithCode, logout as syncLogout, syncNow } from '../api/shikimori-sync.js';
import { checkUpdates, getUpdateState, installUpdate, updateText } from '../api/updater.js';
import { trackDailyOpen, resetInstallId } from '../api/telemetry.js';


export async function render(root) {
  // ДОБАВЛЕНО В 1.8.6: на телефоне прячем настройки, которые относятся к ПК/раскладке
  const isPhone = window.__deviceType === 'phone';
  const desktop = !window.api.manualInstall;
  const isTV = !desktop && !isPhone;
  let liveUpdateListener = null;
  let disposed = false;
  const accentNames = ['Мята','Коралл','Малина','Сирень','Небо','Бирюза','Зелень','Янтарь'];
  // Refreshes must not disturb a focused control, open advanced section or
  // typed import field. Scope matching to this page; never persist these drafts.
  const keyOf = el => el?.id ? '#'+CSS.escape(el.id) : ['opt','accent','act','studio'].find(key => el?.hasAttribute('data-'+key))
    ? (()=>{const key=['opt','accent','act','studio'].find(k => el.hasAttribute('data-'+k));return '[data-'+key+'="'+CSS.escape(el.getAttribute('data-'+key))+'"]';})() : '';
  root.scrollTop = 0;
  const [dataPath, appInfo] = await Promise.all([
    window.api.dataPath(),
    window.api.deviceInfo ? window.api.deviceInfo().catch(() => ({})) : Promise.resolve({}),
  ]);
  let sync = { loggedIn: false };
  try { sync = await getSyncStatus() || { loggedIn: false }; } catch { sync = { loggedIn: false }; }
  const authUrlText = window.api.shikiAuthUrl
    ? await window.api.shikiAuthUrl().catch(() => '')
    : '';

  function draw() {
    if (disposed || !root.isConnected) return;
    const prev = root.querySelector('.settings');
    const focused = prev?.contains(document.activeElement) ? keyOf(document.activeElement) : '';
    const scroll = root.scrollTop;
    const openDetails = [...(prev?.querySelectorAll('details') || [])].map(el=>el.open);
    const drafts = new Map([...prev?.querySelectorAll('input[id]:not([type=checkbox]):not([type=range])') || []]
      .filter(el=>el.value !== el.defaultValue).map(el=>[el.id,el.value]));
    // ИЗМЕНЕНО В 1.6: строка статуса обновления обновляется «на лету»
    // (прогресс скачивания приходит из главного процесса событием tsuzuki:update)
    if (liveUpdateListener) window.removeEventListener('tsuzuki:update', liveUpdateListener);
    liveUpdateListener = (e) => {
      const el = root.querySelector('#update-status');
      if (el) el.textContent = updateText(e.detail);
      const installBtn = root.querySelector('[data-act="update-install"]');
      if (installBtn) installBtn.disabled = e.detail.status === 'installing';
    };
    window.addEventListener('tsuzuki:update', liveUpdateListener);

    const current = store.getPrefs().accent || ACCENTS[0];
    const total = store.listEntries('all').length;
    const adblockEnabled = store.getPrefs().adblock !== false;
    const showAdult = store.getPrefs().showAdult === true;
    // Блокировка рекламы возможна только в Electron (ПК/Linux): в Android WebView
    // сеть не перехватывается, поэтому на ТВ вкладку не показываем.
    const adblockBox = desktop ? `
          <div class="box">
            <h3>Блокировка рекламы</h3>
            <p>Отключает рекламные и трекерные запросы в самом приложении, внутри Kodik-плеера и в окнах сервисов. В окнах сервисов дополнительно прячутся нативные рекламные блоки по правилам скрытия RU AdList. Списки — EasyList и RU AdList.</p>
            <label class="check-row"><input type="checkbox" id="adblock" ${adblockEnabled ? 'checked' : ''}> <span>${adblockEnabled ? 'Включена' : 'Выключена'}</span></label>
            <p class="faint" id="adblock-stats" style="margin:10px 0 0"></p>
          </div>` : '';
    // ---------- ИЗМЕНЕНО В 1.3: аккаунт Shikimori, обновления, конфиденциальность ----------
    const lastSync = store.getSyncLast();
    const syncBox = `
          <div class="box">
            <h3>Аккаунт Shikimori</h3>
            ${sync.loggedIn
              ? `<p>Вы вошли${sync.user && sync.user.nickname ? ` как <b>${esc(sync.user.nickname)}</b>` : ''}.
                   Отметки серий, статусы и оценки синхронизируются в обе стороны — это же даёт общий список на ПК и ТВ.</p>
                 <p class="faint">Последняя синхронизация: ${lastSync ? esc(new Date(lastSync).toLocaleString('ru-RU')) : 'ещё не было'}</p>
                 <div class="row">
                   <button class="btn btn-accent" data-act="shiki-sync">Синхронизировать сейчас</button>
                   <button class="btn btn-ghost" data-act="shiki-logout">Выйти</button>
                 </div>`
              : `<p>Вход включает двустороннюю синхронизацию: отметки, статусы и оценки уезжают на Shikimori и приезжают с него. Это же даёт общий список на ПК и ТВ.</p>
                 ${!desktop
                   ? `<p>${isTV ? 'Открой ссылку на телефоне, разреши доступ и введи код ниже.' : 'Открой ссылку в браузере, разреши доступ и введи код ниже.'}</p>
                      ${authUrlText ? `<p class="path" style="word-break:break-all">${esc(authUrlText)}</p>` : ''}
                      <div class="row">
                        <input class="input" id="shiki-code" aria-label="Код авторизации Shikimori" placeholder="Код из 64 символов" style="flex:1">
                        <button class="btn btn-accent" data-act="shiki-code">Войти по коду</button>
                      </div>`
                   : `<div class="row"><button class="btn btn-accent" data-act="shiki-login">Войти через Shikimori</button></div>
                      <details style="margin-top:12px">
                        <summary class="faint" style="cursor:pointer">Войти по коду (если окно входа не открылось)</summary>
                        <div class="row" style="margin-top:8px">
                          <input class="input" id="shiki-code" aria-label="Код авторизации Shikimori" placeholder="Код из 64 символов" style="flex:1">
                          <button class="btn" data-act="shiki-code">Войти по коду</button>
                        </div>
                      </details>`}
                 <p class="faint" style="margin:12px 0 0">Для входа нужно OAuth-приложение Shikimori: client_id и client_secret вписываются в src/main/settings.js (раздел «Аккаунт Shikimori»).</p>`
            }
          </div>`;

    const upd = getUpdateState();
    // ИЗМЕНЕНО В 1.6: кнопки под текущий статус (обновить / скачать со страницы релиза)
    const canInstallReady = upd.status === 'ready';
    const canInstallAvailable = upd.status === 'available';
    const installLabel = window.api.manualInstall
      ? 'Скачать обновление'
      : ((upd.platform === 'linux' || upd.installerManual) ? 'Скачать (страница релиза)' : 'Скачать обновление');
    const updateBox = `
          <div class="box">
            <h3>Обновления</h3>
            <p>Версия приложения: <b>${esc(appInfo.version || '—')}</b>.
               ${window.api.manualInstall ? 'На телефоне/ТВ обновление ставится новым APK — кнопка ниже проверит и скачает его.'
                 : 'Проверка идёт автоматически, если включено «Проверять обновления автоматически». На Linux вместо установщика откроется страница релиза.'}</p>
            <div class="row">
              <button class="btn" data-act="check-updates">Проверить обновления</button>
              ${canInstallReady ? '<button class="btn btn-accent" data-act="update-install">Перезапустить и обновить</button>' : ''}
              ${canInstallAvailable ? `<button class="btn btn-accent" data-act="update-install">${esc(installLabel)}</button>` : ''}
            </div>
            <p class="faint" id="update-status" style="margin:10px 0 0">${esc(updateText(upd))}</p>
          </div>`;

    const telemetryOn = store.getPrefs().telemetry === true;
    const privacyBox = `
          <div class="box">
            <h3>Конфиденциальность</h3>
            <label class="check-row"><input type="checkbox" id="telemetry" ${telemetryOn ? 'checked' : ''}>
              <span>${telemetryOn ? 'Анонимная статистика включена' : 'Анонимная статистика выключена'}</span></label>
            <p>Отправляются только: версия, платформа, язык и число тайтлов в библиотеке (округлённое до десятков). Ни идентификаторов, ни названий, ни оценок, ни списка, ни путей к файлам. Одно событие в сутки на сервис Aptabase (ЕС); пока выключено — приложение никуда не обращается.</p>
          </div>`;

    root.innerHTML = `
      <div class="page">
        <h1 class="page-title">Настройки</h1>
        <div class="settings">
          <button type="button" class="at-open" aria-label="Оформление" title="Оформление" data-studio><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M2 7h5m6 0h9M2 17h10m6 0h4"/><circle cx="10" cy="7" r="3"/><circle cx="15" cy="17" r="3"/></svg><span>Оформление</span></button>
          <div class="box"><h3>Смотреть вместе</h3><p class="muted">Приватная комната для друзей: общий старт, пауза, перемотка и чат.</p><a class="btn btn-accent" href="#/watch-party">Открыть комнаты</a></div>
          <div class="box"><h3>Аккаунт Tsuzuki</h3><a class="btn" href="#/account">Общая библиотека и вход</a></div>
          <div class="box">
            <h3>Акцентный цвет</h3>
            <p>Дополнительная палитра. Первая точка возвращает стандартный акцент.</p>
            <div class="accents">
              ${ACCENTS.map((c,i) => `<button type="button" class="accent-dot ${c === current ? 'active' : ''}" data-accent="${c}" style="background:${c}" aria-label="${accentNames[i]}" title="${accentNames[i]}" aria-pressed="${c === current}"></button>`).join('')}
            </div>
          </div>

          ${customHtml()}

          <div class="box">
            <h3>Каталог</h3>
            <p>Shikimori по умолчанию скрывает тайтлы с рейтингом 18+ (R+ и выше). Включи, если хочешь видеть их в поиске и каталоге.</p>
            <label class="check-row"><input type="checkbox" id="show-adult" ${showAdult ? 'checked' : ''}> <span>${showAdult ? 'Показывать 18+' : '18+ скрыты'}</span></label>
          </div>

          <div class="box">
            <h3>Перенос из Anixart</h3>
            <p>В Anixart: <b>Профиль → Настройки → Управление данными → Экспорт закладок</b>. Сохрани файл
               <b>Anixart_Bookmarks.txt</b> и выбери его здесь — статусы и оценки перенесутся сюда.</p>
            <div class="row">
              <button class="btn btn-accent" data-act="import-anixart">Выбрать файл Anixart…</button>
              <label class="check-row" style="margin:0"><input type="checkbox" id="anixart-skip" checked> <span>Не трогать тайтлы, которые уже есть</span></label>
            </div>
            <div class="row" style="margin-top:10px">
              <label for="anixart-mode" class="faint" style="flex:1 1 200px">В экспорте нет статусов — импортировать как:</label>
              <select class="select" id="anixart-mode" style="flex:1 1 200px">
                <option value="">из файла (без статуса → в планах)</option>
                <option value="planned">В планах</option>
                <option value="completed">Просмотрено</option>
                <option value="watching">Смотрю</option>
              </select>
            </div>
            <p id="anixart-status" style="margin:10px 0 0"></p>
          </div>

          <div class="box settings-desktop-only" ${desktop ? '' : 'hidden'}>
            <h3>Папка с аниме</h3>
            <p>Укажи общую папку, где каждое аниме лежит в своей подпапке, — приложение само найдёт тайтлы на Shikimori и предложит связать их с папками.</p>
            <div class="row"><a class="btn" href="#/autoscan">Разложить папку с аниме…</a></div>
          </div>

          <div class="box">
            <h3>Импорт из других программ</h3>
            <p><b>Файл в формате MyAnimeList</b> (.xml или .xml.gz) — экспорт из MyAnimeList, Shikimori, Kitsu и других программ, которые умеют «экспорт в MAL».
               <b>AniList</b> — просто ник, список должен быть открытым.</p>
            <div class="row">
              <button class="btn" data-act="import-mal">Выбрать файл MAL…</button>
              <input class="input" id="anilist-nick" aria-label="Ник на AniList" placeholder="Ник на AniList" style="flex:1">
              <button class="btn" data-act="import-anilist">Импорт с AniList</button>
            </div>
            <label class="check-row" style="margin-top:10px"><input type="checkbox" id="import-skip"> <span>Не трогать тайтлы, которые уже есть в моём списке</span></label>
            <p id="import2-status" style="margin:10px 0 0"></p>
          </div>

          <div class="box">
            <h3>Импорт списка с Shikimori</h3>
            <p>Введи свой ник — заберём статусы, оценки и число просмотренных серий. Список в профиле должен быть открытым. Записи с теми же тайтлами перезапишутся.</p>
            <div class="row">
              <input class="input" id="nick" aria-label="Ник на Shikimori" placeholder="Ник на Shikimori" style="flex:1">
              <button class="btn btn-accent" data-act="import-shiki">Импортировать</button>
            </div>
            <p id="import-status" style="margin:10px 0 0"></p>
          </div>

          <div class="box">
            <h3>Kodik — онлайн-просмотр</h3>
            <p>Токен не обязателен: если поле пустое, приложение само найдёт рабочий публичный токен. Свой токен (выдаётся на support@kodikres.com) нужен, только если автоподбор не работает; на ПК можно задать переменную окружения <span class="kbd">KODIK_TOKEN</span>.</p>
            <div class="row">
              <input class="input" id="kodik-token" aria-label="Токен Kodik API" placeholder="Токен Kodik API" style="flex:1" value="${esc(store.getPrefs().kodikToken || '')}">
              <button class="btn btn-accent" data-act="save-kodik">Сохранить</button>
              <button class="btn btn-ghost" data-act="check-kodik">Проверить</button>
            </div>
            <p id="kodik-status" style="margin:10px 0 0"></p>
          </div>

          ${adblockBox}

          ${syncBox}
          ${updateBox}
          ${privacyBox}

          <div class="box">
            <h3>Резервная копия</h3>
            <p>В списке ${total} тайтлов. Данные хранятся тут:</p>
            <div class="path">${esc(dataPath)}</div>
            <div class="row">
              <button class="btn" data-act="export">Сохранить копию…</button>
              <button class="btn" data-act="import">Загрузить из копии…</button>
              <button class="btn btn-ghost btn-danger" data-act="clear">Очистить всё</button>
            </div>
          </div>

          <div class="box">
            <h3>Предупреждения перед просмотром</h3>
            <p>Если ты сохранил выбор для источника, предупреждение больше не показывается на этом устройстве.</p>
            <button type="button" class="btn" data-act="reset-source-choice">Снова показывать предупреждения</button>
          </div>
          <div class="box">
            <h3>О приложении</h3>
            <p>Tsuzuki — каталог и трекер аниме. Список, история и настройки хранятся только на твоём устройстве.</p>
            <div class="row">
              <a class="btn" href="#/privacy">Политика конфиденциальности</a>
              <a class="btn" href="#/terms">Пользовательское соглашение</a>
              <a class="btn" href="#/rights">Правообладателям</a>
              <button class="btn" data-act="refresh-blocklist">Обновить список ограничений</button>
              <a class="btn" href="#/services">Сервисы</a>
              <a class="btn" href="#/manga">Манга</a>
              <a class="btn" href="#/people">Люди</a>
              <a class="btn" href="#/history">История</a>
              <a class="btn" href="#/stats">Статистика</a>
            </div>
          </div>

          <div class="box settings-desktop-only" ${desktop ? '' : 'hidden'}>
            <h3>Для разработчика</h3>
            <p>Ctrl+R — перезагрузить интерфейс после правок в коде. Ctrl+Shift+I — инструменты разработчика (ошибки, консоль). Запуск с открытыми инструментами: <span class="kbd">npm run dev</span></p>
          </div>
        </div>
      </div>`;

    const page = root.querySelector('.page');
    page.querySelectorAll('details').forEach((el,i)=>{ if(openDetails[i] !== undefined) el.open = openDetails[i]; });
    for (const [id,value] of drafts) {
      const field=page.querySelector('#'+CSS.escape(id)); if(field) field.value=value;
    }
    const restored = focused && page.querySelector(focused);
    if (restored && !restored.disabled) restored.focus({preventScroll:true});
    root.scrollTop = scroll;
    // Счётчик заблокированных запросов (обновляется при открытии настроек)
    window.api.adblockStats()
      .then((s) => {
        const el = page.querySelector('#adblock-stats');
        if (el) el.textContent = `Заблокировано запросов: ${s.blocked} · доменов в списке: ${s.domains}`;
      })
      .catch(() => {});
    page.addEventListener('input', (e) => { if (e.target.dataset.opt) onOption(e.target, true); });
    page.addEventListener('change', (e) => { if (e.target.dataset.opt) onOption(e.target, false); });
    page.addEventListener('click', async (e) => {
      if (e.target.id === 'telemetry') {
        // ИЗМЕНЕНО В 1.3: анонимная статистика
        const on = e.target.checked;
        store.setPref('telemetry', on);
        if (on) setTimeout(() => { trackDailyOpen().catch(() => {}); }, 1500);
        toast(on ? 'Анонимная статистика включена' : 'Анонимная статистика выключена', 'ok');
        return draw();
      }
      if (e.target.id === 'show-adult') {
        const on = e.target.checked;
        store.setPref('showAdult', on);
        clearFranchiseCache(); // у уже открытых франшиз появятся/исчезнут 18+ сезоны
        resetCatalog(); // каталог перезагрузится с новым фильтром
        toast(on ? '18+ тайтлы включены' : '18+ тайтлы скрыты', 'ok');
        return draw();
      }
      if (e.target.id === 'adblock') {
        const on = e.target.checked;
        store.setPref('adblock', on);
        window.api.setAdblock(on);
        toast(on ? 'Блокировка рекламы включена' : 'Блокировка рекламы выключена', 'ok');
        return draw();
      }
      const accent = e.target.closest('[data-accent]');
      if (accent) {
        store.setPref('accent', accent.dataset.accent === ACCENTS[0] ? null : accent.dataset.accent);
        applyAccent();
        return draw();
      }
      const act = e.target.closest('[data-act]')?.dataset.act;
      try {
        if (act === 'reset-source-choice') {
          if (resetSourceChoices()) toast('Предупреждения снова включены', 'ok');
          else toast('Не удалось сбросить сохранённый выбор', 'error');
          return;
        }
        if (act === 'export' && (await store.exportBackup())) toast('Копия сохранена', 'ok');
        if (act === 'import' && (await store.importBackup())) { applyAccent(); applyCustom(); draw(); toast('Данные загружены', 'ok'); }
        if (act === 'clear' && (await confirmDialog('Удалить весь список, историю и отметки? Это нельзя отменить (если нет резервной копии).', { danger: true, ok: 'Удалить всё' }))) {
          store.clearAll(); applyAccent(); applyCustom(); draw(); toast('Всё очищено');
        }
        if (act === 'import-shiki') await importShiki(page);
        if (act === 'import-mal') await importOther(page, 'mal');
    if (act === 'import-anixart') await importAnixartFile(page);
        if (act === 'refresh-blocklist') {
          try { await refreshBlocklist(); toast('Список ограничений обновлён', 'ok'); }
          catch { toast('Список ограничений недоступен', 'error'); }
        }
        if (act === 'import-anilist') await importOther(page, 'anilist');
        if (act === 'reset-custom' && (await confirmDialog('Вернуть все настройки внешнего вида и поведения к стандартным?', { ok: 'Сбросить' }))) {
          resetCustom(); resetCatalog(); draw(); toast('Настройки сброшены', 'ok');
        }
        if (act === 'save-kodik') saveKodik(page);
        if (act === 'check-kodik') await checkKodik(page);
        // ---------- ИЗМЕНЕНО В 1.3 ----------
        if (act === 'shiki-login') {
          await syncLogin();
          sync = await getSyncStatus() || { loggedIn: false };
          return draw();
        }
        if (act === 'shiki-logout' && (await confirmDialog('Выйти из аккаунта Shikimori? Список останется на месте, синхронизация отключится.'))) {
          await syncLogout();
          sync = await getSyncStatus() || { loggedIn: false };
          return draw();
        }
        if (act === 'shiki-sync') {
          await syncNow();
          sync = await getSyncStatus() || { loggedIn: false };
          return draw();
        }
        if (act === 'shiki-code') {
          const input = page.querySelector('#shiki-code');
          const code = (input?.value || '').trim();
          if (!code) { toast('Введи код из 64 символов', 'error'); return; }
          await loginWithCode(code);
          sync = await getSyncStatus() || { loggedIn: false };
          return draw();
        }
        if (act === 'check-updates') {
          const s = await checkUpdates();
          const el = page.querySelector('#update-status');
          if (el) el.textContent = updateText(s);
          toast(updateText(s) || 'Готово', s && s.status === 'error' ? 'error' : 'ok');
          return;
        }
        // ИЗМЕНЕНО В 1.6: кнопка «Перезапустить и обновить» / «Скачать обновление»
        if (act === 'update-install') {
          const btn = page.querySelector('[data-act="update-install"]');
          if (btn) btn.disabled = true;
          await installUpdate();
          const el = page.querySelector('#update-status');
          if (el) el.textContent = updateText(getUpdateState());
          if (btn) btn.disabled = getUpdateState().status === 'installing';
          return;
        }
        if (act === 'reset-install-id') {
          resetInstallId();
          toast('Идентификатор статистики сброшен', 'ok');
          return;
        }
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  }

  function saveKodik(page) {
    const token = page.querySelector('#kodik-token').value.trim();
    store.setPref('kodikToken', token || null);
    const status = page.querySelector('#kodik-status');
    status.style.color = 'var(--text-2)';
    status.textContent = token ? 'Токен сохранён.' : 'Токен удалён.';
    toast(token ? 'Токен Kodik сохранён' : 'Токен Kodik удалён', 'ok');
  }

  async function checkKodik(page) {
    const token = page.querySelector('#kodik-token').value.trim();
    const status = page.querySelector('#kodik-status');
    status.style.color = '';
    status.textContent = 'Проверяю токен…';
    try {
      const result = await window.api.kodikCheck(token);
      const count = typeof result === 'number' ? result : result.count;
      status.style.color = 'var(--good)';
      status.textContent = `Токен рабочий. Доступно переводов: ${count}.`;
    } catch (err) {
      status.style.color = 'var(--bad)';
      status.textContent = 'Ошибка: ' + kodikError(err);
    }
  }

  // ---------- Внешний вид и поведение (пункты берутся из custom.js → OPTIONS) ----------
  function customHtml() {
    const control = (o) => {
      const v = valueOf(o);
      if (o.type === 'toggle') {
        return `<label class="check-row"><input type="checkbox" data-opt="${o.key}" ${v ? 'checked' : ''}> <span>${esc(o.label)}</span></label>`;
      }
      if (o.key === 'uiScale') {
        const levels = Array.from({ length: 11 }, (_, i) => 80 + i * 5);
        return `<label class="opt-row">${esc(o.label)}<select class="select" data-opt="uiScale" aria-label="${esc(o.label)}">
          ${levels.map(n => `<option value="${n}" ${n === Number(v) ? 'selected' : ''}>${n}%</option>`).join('')}
        </select></label>`;
      }
      if (o.type === 'select') {
        const choices = typeof o.choices === 'function' ? o.choices() : o.choices;
        return `<label class="opt-row"><span>${esc(o.label)}</span>
          <select class="select" data-opt="${o.key}" aria-label="${esc(o.label)}">${Object.entries(choices).map(([k, label]) =>
            `<option value="${esc(k)}" ${k === v ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select></label>`;
      }
      return `<label class="opt-row"><span>${esc(o.label)}</span>
        <input type="range" aria-label="${esc(o.label)}" data-opt="${o.key}" min="${o.min}" max="${o.max}" step="${o.step}" value="${v}">
        <b class="opt-val" data-val="${o.key}">${v}${o.unit || ''}</b></label>`;
    };
    return `
      <div class="box">
        <div class="block-head"><h3>Внешний вид и поведение</h3>
          <button class="btn btn-sm btn-ghost" data-act="reset-custom">Сбросить</button></div>
        <p>Изменения применяются сразу. Можно вернуться к стандартным настройкам.</p>
        ${Object.entries(GROUPS).map(([g, title]) => {
          // ДОБАВЛЕНО В 1.8.6: на телефоне убираем пункты про раскладку ПК/Discord/трей
          const PHONE_HIDDEN = new Set(['uiScale', 'radius', 'sidebarWidth', 'SHOW_SIDEBAR_STATS', 'DISCORD_PRESENCE', 'DISCORD_PRESENCE_BROWSE', 'closeToTray', 'autostart']);
          const options = OPTIONS.filter((o) => o.group === g && o.key !== 'telemetry' && !(isTV && ['DISCORD_PRESENCE','DISCORD_PRESENCE_BROWSE','closeToTray','autostart'].includes(o.key)) && !(isPhone && (PHONE_HIDDEN.has(o.key) || (o.type === 'range' && o.key !== 'cardWidth'))));
          if (!options.length) return '';
          return `<div class="opt-group">
            <div class="opt-title">${esc(title)}</div>
            ${options.map(control).join('')}
          </div>`;
        }).join('')}
      </div>`;
  }

  // Эти настройки влияют на выдачу каталога — после них каталог перезагрузится
  const CATALOG_KEYS = ['STRICT_SEARCH', 'DEFAULT_ORDER', 'MIN_VOTES', 'PAGE_SIZE', 'STACK_FRANCHISES', 'HIDE_JUNK_KINDS', 'HIDE_NO_POSTER', 'HIDE_ANONS'];

  // ИЗМЕНЕНО В 1.6.2: ползунки больше не «трясутся».
  // Раньше на каждое движение ползунка настройки сохранялись на диск целиком,
  // а «Масштаб интерфейса» и «Ширина бокового меню» сразу меняли окно —
  // ползунок уезжал из-под мышки, и значение прыгало (80 → 130 → 80…).
  // Теперь пока тянешь — только подпись и лёгкий предпросмотр (карточки, углы),
  // а сохранение и масштаб/ширина меню применяются, когда отпустишь ползунок.
  const PREVIEW = {
    cardWidth: (v) => document.documentElement.style.setProperty('--card-width', v + 'px'),
    radius: (v) => {
      document.documentElement.style.setProperty('--radius', v + 'px');
      document.documentElement.style.setProperty('--radius-sm', Math.round(v * 0.66) + 'px');
    },
  };
  let previewFrame = 0;

  function onOption(el, live) {
    const key = el.dataset.opt;
    const o = OPTIONS.find((x) => x.key === key);
    const value = o.type === 'toggle' ? el.checked : o.type === 'range' ? Number(el.value) : el.value;
    const label = root.querySelector(`[data-val="${key}"]`);
    if (label) label.textContent = value + (o.unit || '');
    if (live) {
      // пока тянешь: без сохранения; предпросмотр — не чаще раза за кадр
      if (PREVIEW[key]) {
        cancelAnimationFrame(previewFrame);
        previewFrame = requestAnimationFrame(() => PREVIEW[key](value));
      }
      return;
    }
    setOption(key, value);
    if (CATALOG_KEYS.includes(key)) resetCatalog();
  }

  // ---------- Импорт MAL / AniList ----------
  async function importOther(page, kind) {
    const status = page.querySelector('#import2-status');
    const mode = page.querySelector('#import-skip').checked ? 'skip' : 'overwrite';
    let rates, note = '';
    if (kind === 'mal') {
      const file = await window.api.openTextFile({ title: 'Файл экспорта в формате MyAnimeList', extensions: ['xml', 'gz'] });
      if (!file) return;
      rates = parseMalXml(file.text);
      status.textContent = `${file.name}: найдено ${rates.length} тайтлов, загружаю сведения…`;
    } else {
      const nick = page.querySelector('#anilist-nick').value.trim();
      if (!nick) return toast('Введи ник на AniList');
      status.textContent = 'Загружаю список с AniList…';
      const res = await fetchAniList(nick);
      rates = res.rates;
      if (res.noMal) note = ` ${res.noMal} шт. нет на Shikimori — пропущены.`;
      status.textContent = `Найдено ${rates.length} тайтлов, загружаю сведения…`;
    }
    const r = await applyImport(rates, {
      mode,
      onProgress: (done, total) => (status.textContent = `Загружаю сведения с Shikimori: ${done} из ${total}…`),
    });
    status.textContent = `Готово: добавлено ${r.added}` +
      (r.skipped ? `, оставлено как было ${r.skipped}` : '') +
      (r.notFound ? `, не найдено на Shikimori ${r.notFound}` : '') +
      '.' + note;
    toast(`Импортировано ${r.added} тайтлов`, 'ok');
  }

  // ДОБАВЛЕНО В 1.8.8: перенос закладок из Anixart (экспорт .txt/.json)
  async function importAnixartFile(page) {
    const status = page.querySelector('#anixart-status');
    const skip = page.querySelector('#anixart-skip')?.checked !== false;
    const file = await window.api.openTextFile({ title: 'Файл закладок Anixart', extensions: ['txt', 'json', 'csv'] });
    if (!file) return;
    let entries;
    try {
      entries = parseAnixartBookmarks(file.text);
    } catch (err) {
      status.textContent = 'Ошибка: ' + err.message;
      return;
    }
    if (!entries.length) { status.textContent = 'В файле не нашлось закладок.'; return; }
    status.textContent = `${file.name}: найдено ${entries.length} закладок, ищу на Shikimori…`;
    const defaultStatus = page.querySelector('#anixart-mode')?.value || '';
    const r = await importAnixart(entries, {
      mode: skip ? 'skip' : 'overwrite',
      defaultStatus,
      onProgress: (done, total) => { status.textContent = `Ищу на Shikimori: ${done} из ${total}…`; },
    });
    const summary = `Готово: добавлено ${r.added}` +
      (r.skipped ? `, пропущено (уже есть) ${r.skipped}` : '') +
      (r.notFound ? `, не найдено на Shikimori ${r.notFound}` : '') + '.' +
      (r.failed?.length ? ' Не найдены: ' + r.failed.slice(0, 5).join(', ') + (r.notFound > 5 ? '…' : '') : '');
    draw();
    const freshStatus = document.querySelector('#anixart-status');
    if (freshStatus) freshStatus.textContent = summary;
    toast(r.added > 0 ? `Импортировано ${r.added} тайтлов` : 'Ничего не импортировано', r.added > 0 ? 'ok' : 'err');
  }

  async function importShiki(page) {
    const nick = page.querySelector('#nick').value.trim();
    if (!nick) return toast('Введи ник');
    const status = page.querySelector('#import-status');
    const btn = page.querySelector('[data-act="import-shiki"]');
    btn.disabled = true;
    status.textContent = 'Ищу пользователя…';
    try {
      const { user, rates } = await fetchUserList(nick, (n) => (status.textContent = `Загружено записей: ${n}…`));
      const added = store.importShikimoriRates(rates);
      toast(`Импортировано ${added} тайтлов от ${user.nickname}`, 'ok');
      draw();
    } catch (err) {
      status.textContent = 'Ошибка: ' + err.message;
      btn.disabled = false;
    }
  }

  if (disposed || !root.isConnected) return;
  draw();
  window.addEventListener('studio-saved', draw);
  // Ctrl+R здесь работает как обычно — ничего снимать не нужно
  // ИЗМЕНЕНО В 1.6: при уходе со страницы снимаем «живой» слушатель статуса
  return () => {
    disposed = true;
    cancelAnimationFrame(previewFrame);
    window.removeEventListener('studio-saved', draw);
    if (liveUpdateListener) {
      window.removeEventListener('tsuzuki:update', liveUpdateListener);
      liveUpdateListener = null;
    }
  };
}
