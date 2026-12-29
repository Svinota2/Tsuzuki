// ============================================================
//  Управление пультом (D-pad) для Android TV.
//  Стрелки переносят фокус на ближайший элемент в этом направлении,
//  OK (Enter) — нажать, «Меню» — как правый клик (например, отметить
//  все серии до этой), «Назад» обрабатывает сама Android-часть.
//
//  Если какой-то элемент не выбирается пультом — добавь его селектор
//  в FOCUSABLE.
// ============================================================
(function () {
  'use strict';

  var FOCUSABLE = [
    'a[href]', 'button:not([disabled])', 'input:not([type="hidden"])', 'select', 'textarea',
    '[data-open]', '[data-ep]', '[data-goto]', '[data-news-open]', '[data-i]',
    '.tab', '.season', '.rel', '.history-item', '.service', '.accent-dot', 'summary', '[role="button"]',
  ].join(',');

  var NATIVE = /^(A|BUTTON|INPUT|SELECT|TEXTAREA|SUMMARY)$/;

  function redesignedTV() {
    return document.body.classList.contains('ts-tv-v2');
  }

  // Делаем «кликабельные» div-ы фокусируемыми
  function markFocusable(root) {
    (root || document).querySelectorAll(FOCUSABLE).forEach(function (el) {
      if (!NATIVE.test(el.tagName) && !el.hasAttribute('tabindex')) el.tabIndex = 0;
    });
    // кнопки внутри карточек не нужны как отдельные цели — до них дойдём через карточку
    (root || document).querySelectorAll('.card-plus, .continue-hide, .news-dismiss').forEach(function (el) {
      el.tabIndex = -1;
    });
  }

  // Разделы часто перерисовываются целиком (например, после отметки серии),
  // и фокус с пульта терялся бы. Запоминаем, на чём он стоял, и возвращаем.
  var KEY_ATTRS = ['id', 'data-ts-hide', 'data-ep', 'data-open', 'data-act', 'data-goto', 'data-i', 'data-opt', 'data-accent', 'data-studio', 'data-service', 'data-web', 'data-news-open', 'href'];
  var lastKey = null;
  function keyOf(el) {
    for (var i = 0; i < KEY_ATTRS.length; i++) {
      var v = el.getAttribute(KEY_ATTRS[i]);
      if (v !== null) return KEY_ATTRS[i] === 'id' ? '#' + CSS.escape(v) : '[' + KEY_ATTRS[i] + '="' + CSS.escape(v) + '"]';
    }
    return null;
  }
  document.addEventListener('focusin', function (e) { lastKey = keyOf(e.target); });
  window.addEventListener('hashchange', function () { lastKey = null; });

  var scheduled = false;
  new MutationObserver(function () {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(function () {
      scheduled = false;
      markFocusable();
      if (syncConsentFocus()) return;
      if (document.activeElement === document.body && lastKey) {
        var el = (activeNativeDialog() || document).querySelector(lastKey);
        if (el && visible(el)) el.focus({ preventScroll: true });
        else if (redesignedTV()) {
          var replacement = firstInContent();
          if (replacement) focusEl(replacement);
        }
      }
    });
  }).observe(document.body, { childList: true, subtree: true });

  function visible(el) {
    if (el.tabIndex < 0 || el.matches(':disabled,[aria-disabled="true"]') || el.closest('[inert]')) return false;
    if (el.closest('[hidden],dialog:not([open])')) return false;
    var r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    var cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none'
      && (!redesignedTV() || !el.matches(':disabled,[aria-disabled="true"]'));
  }

  function activeNativeDialog() {
    return [...document.querySelectorAll('dialog[open]')].pop() || null;
  }
  function candidates(root) {
    return Array.prototype.filter.call((root || document).querySelectorAll(FOCUSABLE), function (el) {
      // вложенные цели (кнопка внутри карточки) пропускаем
      return visible(el) && !(el.parentElement && el.parentElement.closest('[data-open][tabindex]') && el.tabIndex < 0);
    });
  }

  // Ищем ближайший элемент в направлении dir
  function findNext(from, dir, root) {
    var a = from.getBoundingClientRect();
    var ax = a.left + a.width / 2, ay = a.top + a.height / 2;
    var best = null, bestScore = Infinity;
    candidates(root).forEach(function (el) {
      if (el === from || el.contains(from) || from.contains(el)) return;
      var b = el.getBoundingClientRect();
      var bx = b.left + b.width / 2, by = b.top + b.height / 2;
      var main, cross;
      if (dir === 'right') { if (b.left < a.right - 4 && bx <= ax + 4) return; main = Math.max(0, b.left - a.right); cross = Math.abs(by - ay); }
      if (dir === 'left')  { if (b.right > a.left + 4 && bx >= ax - 4) return; main = Math.max(0, a.left - b.right); cross = Math.abs(by - ay); }
      if (dir === 'down')  { if (b.top < a.bottom - 4 && by <= ay + 4) return; main = Math.max(0, b.top - a.bottom); cross = Math.abs(bx - ax); }
      if (dir === 'up')    { if (b.bottom > a.top + 4 && by >= ay - 4) return; main = Math.max(0, a.top - b.bottom); cross = Math.abs(bx - ax); }
      // по главной оси важнее близость, но и сильный сдвиг вбок штрафуем
      var score = main + cross * 2.2;
      if (score < bestScore) { bestScore = score; best = el; }
    });
    return best;
  }

  function focusEl(el) {
    el.focus({ preventScroll: true });
    // On TV move immediately so fast repeated D-pad presses use current geometry.
    el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: redesignedTV() ? 'auto' : 'smooth' });
    // горизонтальные ленты (сезоны) прокручиваем, чтобы элемент был виден целиком
  }

  var consentDialog = null;
  var focusBeforeConsent = null;

  function syncConsentFocus() {
    var dialog = document.getElementById('telemetry-consent');
    if (dialog !== consentDialog) {
      consentDialog = dialog;
      if (dialog) {
        focusBeforeConsent = document.activeElement;
      } else {
        if (focusBeforeConsent && focusBeforeConsent.isConnected && visible(focusBeforeConsent)) {
          focusBeforeConsent.focus({ preventScroll: true });
        }
        focusBeforeConsent = null;
      }
    }

    if (dialog && !dialog.contains(document.activeElement)) {
      var firstButton = candidates(dialog)[0];
      if (firstButton) firstButton.focus({ preventScroll: true });
    }
    return dialog;
  }

  function handleConsentKey(e, dialog, previousFocus, dir) {
    if (!dir && e.key !== 'Enter' && e.key !== 'Tab') return;
    e.preventDefault();
    e.stopPropagation();

    var active = document.activeElement;
    if (!dialog.contains(active)) return;
    if (dir) {
      var next = findNext(active, dir, dialog);
      if (next) focusEl(next);
    } else if (e.key === 'Tab') {
      var buttons = candidates(dialog);
      var index = buttons.indexOf(active) + (e.shiftKey ? -1 : 1);
      if (buttons.length) focusEl(buttons[(index + buttons.length) % buttons.length]);
    } else if (!e.repeat && previousFocus === active && active.matches('button:not([disabled])')) {
      active.click();
    }
  }

  function firstInContent() {
    var view = document.getElementById('view');
    if (!view) return null;
    var list = candidates(view);
    if (redesignedTV()) {
      // Resume at the main action, not the small hide button, search or header links.
      var primary = list.find(function (el) { return el.matches('.ts-home .ts-play, .anime-page .btn-online, .anime-page .ts-local-play'); });
      if (primary) return primary;
      var homeItem = list.find(function (el) { return el.matches('.ts-home .ts-poster-card, .ts-home [data-ts-retry]'); });
      if (homeItem) return homeItem;
    }
    // пропускаем «Назад» и поле поиска, если есть карточки — сразу к делу
    var card = list.find(function (el) { return el.matches('.card, .continue-card'); });
    return card || list[0] || null;
  }

  var longPressFired = false;
  window.__tvMenu = function () {
    var el = document.activeElement;
    if (el && el !== document.body) el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  };

  var DIRS = { ArrowRight: 'right', ArrowLeft: 'left', ArrowUp: 'up', ArrowDown: 'down' };

  document.addEventListener('keydown', function (e) {
    var el = document.activeElement;
    var dir = DIRS[e.key];
    var dialog = syncConsentFocus();
    if (dialog) {
      handleConsentKey(e, dialog, el, dir);
      return;
    }

    // Модальный выбор плеера: фокус не уходит в фон, OK нажимает выбранный
    // источник, Back/Escape закрывает и возвращает фокус на исходную карточку.
    var chooser = document.querySelector('.watch-chooser.open');
    if (chooser) {
      if (e.key === 'Escape' || e.key === 'BrowserBack' || e.key === 'GoBack') {
        e.preventDefault();
        e.stopPropagation();
        var closeButton = chooser.querySelector('.wc-close');
        if (closeButton) closeButton.click();
        return;
      }
      if (dir) {
        e.preventDefault();
        e.stopPropagation();
        var activeOption = chooser.contains(el) && el ? el : chooser.querySelector('.wc-option:not(:disabled)');
        var nextOption = activeOption ? (findNext(activeOption, dir, chooser) || activeOption) : null;
        if (nextOption) focusEl(nextOption);
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        if (e.repeat) return;
        var inChooser = chooser.contains(el) && el && el !== chooser ? el : null;
        if (!inChooser) {
          var firstOption = chooser.querySelector('.wc-option:not(:disabled)');
          if (firstOption) focusEl(firstOption);
          return;
        }
        if (inChooser.tagName === 'BUTTON' || inChooser.tagName === 'A') inChooser.click();
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        e.stopPropagation();
        var tabStops = candidates(chooser);
        if (!tabStops.length) return;
        var tabIndex = tabStops.indexOf(el);
        var tabNext = tabStops[(tabIndex + (e.shiftKey ? -1 : 1) + tabStops.length) % tabStops.length];
        if (tabNext) focusEl(tabNext);
        return;
      }
      return;
    }

    // Native dialogs use the browser's inert background. Scope spatial
    // navigation as well: otherwise focus attempts land on inaccessible items.
    var nativeDialog = activeNativeDialog();
    if (nativeDialog) {
      if (['Escape','BrowserBack','GoBack'].includes(e.key)) {
        e.preventDefault();e.stopPropagation();
        if (!window.closeTsStudio?.()) nativeDialog.close();
        return;
      }
      if (dir && !(el?.matches('input[type=range],select,input[type=text],input[type=search],textarea') && ['left','right'].includes(dir))) {
        e.preventDefault(); e.stopPropagation();
        var next = nativeDialog.contains(el) ? findNext(el,dir,nativeDialog) : candidates(nativeDialog)[0];
        if(next) focusEl(next); return;
      }
      if(e.key==='Enter' && nativeDialog.contains(el) && el.matches('button,a[href],summary,input[type=checkbox]')) {
        e.preventDefault();e.stopPropagation();if(!e.repeat)el.click();return;
      }
      return;
    }

    // Пульт: кнопка «Меню» → контекстное меню (правый клик)
    // Android's raw KEYCODE_MENU is 82, but DOM keyCode 82 is also the
    // ordinary Latin R. Never hijack a reported printable key (e.g. passwords).
    if (e.key === 'ContextMenu' || (e.keyCode === 82 && (!e.key || e.key === 'Unidentified'))) {
      if (el && el !== document.body) {
        el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
        e.preventDefault();
      }
      return;
    }

    if (e.key === 'Enter') {
      if (!el || el === document.body) return;
      // Долгое нажатие OK = «Меню» (правый клик). Повторы не нажимают кнопку ещё раз.
      if (e.repeat) {
        e.preventDefault();
        if (!longPressFired) {
          longPressFired = true;
          el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
        }
        return;
      }
      longPressFired = false;
      if (el.matches('input[type="checkbox"]')) { el.click(); e.preventDefault(); return; }
      if (el.matches('.check-row')) { var cb = el.querySelector('input'); if (cb) cb.click(); e.preventDefault(); return; }
      // OK на пульте обязан срабатывать и для нативных кнопок/ссылок: в WebView
      // и при синтетических keydown не полагаемся на default-клик браузера.
      if (el.matches('button, a[href], summary, [role="button"]') || !NATIVE.test(el.tagName)) {
        e.preventDefault();
        e.stopPropagation();
        el.click();
      }
      return;
    }

    if (!dir) return;

    // В текстовом поле влево/вправо двигают курсор, в ползунке — меняют значение
    if (el && el.matches('input[type="text"], input[type="search"], input:not([type]), textarea') && (dir === 'left' || dir === 'right')) {
      var atStart = el.selectionStart === 0, atEnd = el.selectionEnd === el.value.length;
      if (!(dir === 'left' && atStart) && !(dir === 'right' && atEnd)) return;
    }
    if (el && el.matches('select')) return;
    if (el && el.matches('input[type="range"]') && (dir === 'left' || dir === 'right')) return;

    e.preventDefault();
    if (!el || el === document.body || !visible(el)) {
      var start = firstInContent() || document.querySelector('.nav a');
      if (start) focusEl(start);
      return;
    }
    // В боковом меню вверх/вниз — только по пунктам меню, вправо — в раздел
    var inSidebar = el.closest('.sidebar');
    if (inSidebar && (dir === 'up' || dir === 'down')) {
      var items = Array.prototype.filter.call(inSidebar.querySelectorAll('a[href]'), visible);
      var i = items.indexOf(el) + (dir === 'down' ? 1 : -1);
      if (items[i]) focusEl(items[i]);
      return;
    }
    if (inSidebar && dir === 'right') {
      var first = firstInContent();
      if (first) focusEl(first);
      return;
    }
    if (redesignedTV() && !inSidebar && dir === 'left' && el.closest('.ts-home')) {
      // At the left edge of the current row, return to the current menu item.
      // Do not jump to a different content row merely because it has a left-aligned link.
      var row = el.closest('.ts-resume-list, .ts-rail, .ts-updates, .ts-profile-list, .ts-section-head, .ts-home-head, .ts-room');
      var previous = row && findNext(el, dir, row);
      var menuItem = document.querySelector('.nav a[aria-current="page"], .nav a.active') || document.querySelector('.nav a');
      if (previous || menuItem) { focusEl(previous || menuItem); return; }
    }
    var next = findNext(el, dir);
    if (next) focusEl(next);
    else if (dir === 'up') document.getElementById('view').scrollBy({ top: -300, behavior: 'smooth' });
    else if (dir === 'down') document.getElementById('view').scrollBy({ top: 300, behavior: 'smooth' });
  }, true);

  // После перехода в другой раздел ставим фокус на первый элемент раздела
  // (ждём, пока раздел дорисуется — страница аниме грузится в два этапа)
  var routeFocusToken = 0;
  window.addEventListener('hashchange', function () {
    var tries = 0;
    var target = location.hash;
    var token = ++routeFocusToken;
    function wait() {
      if (token !== routeFocusToken || target !== location.hash || activeNativeDialog()) return;
      if (syncConsentFocus()) return;
      var a = document.activeElement;
      var inContent = a && a !== document.body && document.body.contains(a) && visible(a) && !a.closest('.sidebar');
      if (inContent) return;
      var view = document.getElementById('view');
      if (!view) return;
      var resume = view.querySelector('.ts-home a.ts-play');
      if (resume && visible(resume)) { markFocusable(); focusEl(resume); return; }
      var start = view.querySelector('.spinner') ? null : firstInContent();
      if (start) { markFocusable(); focusEl(start); return; }
      if (++tries < 25) setTimeout(wait, redesignedTV() ? 80 : 300);
    }
    // app.js replaces the view on this hash change; wait for its listener first.
    if (redesignedTV()) setTimeout(wait, 0);
    else wait();
  });

  // Первый запуск: ждём, пока каталог загрузится, и ставим фокус на первую карточку
  markFocusable();
  var tries = 0;
  (function waitFirst() {
    if (syncConsentFocus() || activeNativeDialog()) return;
    var a = document.activeElement;
    // поле поиска в каталоге стоит с autofocus — на ТВ начинаем с карточек
    if (a && a !== document.body && a.id !== 'q') return; // пользователь уже что-то выбрал
    var card = redesignedTV()
      ? firstInContent()
      : document.querySelector('#view .card, #view .continue-card');
    if (card || ++tries > 20) {
      var start = card || firstInContent() || document.querySelector('.nav a');
      if (start) { markFocusable(); focusEl(start); }
      return;
    }
    setTimeout(waitFirst, 500);
  })();
})();
