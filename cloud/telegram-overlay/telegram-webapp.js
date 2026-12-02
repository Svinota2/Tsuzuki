/* ============================================================
   Tsuzuki Telegram Mini App bridge.
   Обычный браузер: скрипт молча выходит, если Telegram.WebApp
   не содержит initData и платформа не определена.
   ============================================================ */
(() => {
  'use strict';

  const tg = window.Telegram && window.Telegram.WebApp;
  if (!tg) return;

  const insideTelegram = Boolean(tg.initData) ||
    Boolean(tg.platform && tg.platform !== 'unknown');
  window.__TSZ_TELEGRAM__ = insideTelegram;

  if (!insideTelegram) return;

  const html = document.documentElement;
  const body = document.body;
  html.classList.add('tsuzuki-telegram');
  body.classList.add('tsuzuki-telegram-body');

  const call = (method, ...args) => {
    try {
      if (tg && typeof tg[method] === 'function') return tg[method](...args);
    } catch { /* старые клиенты Telegram */ }
    return undefined;
  };
  const setPx = (name, value) => {
    html.style.setProperty(name, Math.max(0, Number(value) || 0) + 'px');
  };
  const isHome = () => {
    const hash = location.hash || '';
    return hash === '' || hash === '#' || hash === '#catalog';
  };

  function syncMetrics() {
    const safe = tg.safeAreaInset || {};
    const content = tg.contentSafeAreaInset || {};
    setPx('--tsz-safe-top', safe.top);
    setPx('--tsz-safe-right', safe.right);
    setPx('--tsz-safe-bottom', safe.bottom);
    setPx('--tsz-safe-left', safe.left);
    setPx('--tsz-content-top', content.top);
    setPx('--tsz-content-bottom', content.bottom);

    const visual = window.visualViewport;
    const layoutHeight = window.innerHeight || 0;
    const visualHeight = visual ? visual.height : layoutHeight;
    const visualTop = visual ? visual.offsetTop : 0;
    const visualKeyboard = Math.max(0, layoutHeight - visualHeight - visualTop);
    const telegramKeyboard = Math.max(0,
      (Number(tg.viewportStableHeight) || layoutHeight) - (Number(tg.viewportHeight) || layoutHeight)
    );
    const keyboard = Math.max(visualKeyboard, telegramKeyboard);
    const viewportHeight = Number(tg.viewportHeight) || visualHeight || layoutHeight || 0;
    setPx('--tsz-keyboard-offset', keyboard);
    setPx('--tsz-viewport-height', viewportHeight);
    html.classList.toggle('tsz-keyboard-open', keyboard > 80);
  }

  function refreshBackButton() {
    const back = tg.BackButton;
    if (!back || typeof back.show !== 'function') return;
    try {
      if (isHome()) back.hide();
      else back.show();
    } catch { /* ignore */ }
  }

  function handleBack() {
    if (history.length > 1) history.back();
    else location.hash = '#catalog';
    setTimeout(refreshBackButton, 260);
  }

  function focusIntoView(event) {
    const target = event.target;
    if (!target || !/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
    const reveal = () => {
      if (document.activeElement !== target) return;
      try {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } catch {
        target.scrollIntoView();
      }
    };
    setTimeout(reveal, 240);
    setTimeout(reveal, 520);
  }

  // Готовность и размеры Telegram.
  call('ready');
  call('expand');
  call('setHeaderColor', '#0e1015');
  call('setBackgroundColor', '#0e1015');
  call('setBottomBarColor', '#0e1015');

  if (tg.BackButton && typeof tg.BackButton.onClick === 'function') {
    try { tg.BackButton.onClick(handleBack); } catch { /* ignore */ }
  }

  const events = ['viewportChanged', 'safeAreaChanged', 'contentSafeAreaChanged', 'themeChanged', 'activated'];
  for (const name of events) {
    try {
      if (typeof tg.onEvent === 'function') tg.onEvent(name, syncMetrics);
    } catch { /* ignore */ }
  }

  window.addEventListener('hashchange', refreshBackButton);
  window.addEventListener('resize', syncMetrics);
  document.addEventListener('focusin', focusIntoView);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) syncMetrics();
  });
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', syncMetrics);
  }

  const init = () => {
    syncMetrics();
    refreshBackButton();
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
