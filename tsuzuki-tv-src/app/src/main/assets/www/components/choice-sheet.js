// Older WebViews do not implement ::picker(select). Keep the original form
// controls (name, value, validation and all change listeners) as source of truth.
if ((window.__deviceType === 'tv' || !CSS.supports('appearance: base-select')) && typeof HTMLDialogElement !== 'undefined' && HTMLDialogElement.prototype.showModal) {
  let openSheet = null;
  const eligible = target => target instanceof HTMLSelectElement && !target.multiple && target.size <= 1 && !target.disabled;
  function show(select) {
    if (openSheet || !select.isConnected) return;
    const entries = Array.from(select.options).filter(o => !o.hidden && !o.parentElement?.hidden);
    if (!entries.length) return;
    const sheet = document.createElement('dialog');
    sheet.className = 'ts-choice-sheet'; sheet.setAttribute('aria-labelledby', 'ts-choice-title');
    const label = select.labels?.[0]?.cloneNode(true); label?.querySelectorAll('select,button,input').forEach(n => n.remove());
    const title = document.createElement('h2'); title.id = 'ts-choice-title';
    title.textContent = select.getAttribute('aria-label') || select.title || label?.textContent.trim() || 'Выбери вариант';
    const list = document.createElement('div'); list.className = 'ts-choice-options';
    const cancel = document.createElement('button'); cancel.type = 'button'; cancel.textContent = 'Отмена';
    const previous = window.closeTsStudio;
    const dismiss = () => { if (!sheet.open) return false; sheet.close(); return true; };
    const closeOnRoute = () => dismiss();
    const keys = e => {
      if (!sheet.open) return;
      if (['Escape','BrowserBack','GoBack'].includes(e.key)) { e.preventDefault(); e.stopImmediatePropagation(); dismiss(); return; }
      const buttons = [...sheet.querySelectorAll('button:not(:disabled)')], i = buttons.indexOf(document.activeElement);
      if (['ArrowDown','ArrowUp','ArrowLeft','ArrowRight','Home','End'].includes(e.key)) {
        e.preventDefault(); e.stopImmediatePropagation();
        const next = e.key==='Home'?0:e.key==='End'?buttons.length-1:(i+(['ArrowUp','ArrowLeft'].includes(e.key)?-1:1)+buttons.length)%buttons.length;
        buttons[next]?.focus();
      } else if (['Enter',' '].includes(e.key) && i>=0) { e.preventDefault(); e.stopImmediatePropagation(); if (!e.repeat) buttons[i].click(); }
    };
    for (const opt of entries) {
      const row = document.createElement('button'); row.type = 'button';
      row.disabled = opt.disabled || Boolean(opt.closest('optgroup')?.disabled);
      row.textContent = (opt.closest('optgroup')?.label ? opt.closest('optgroup').label + ' · ' : '') + opt.label;
      row.setAttribute('aria-pressed',String(opt.selected));
      row.onclick = () => {
        if (row.disabled || select.disabled || !select.isConnected || !select.contains(opt)) { dismiss(); return; }
        const changed = !opt.selected; select.selectedIndex = opt.index; dismiss();
        if (changed) for (const type of ['input','change']) select.dispatchEvent(new Event(type,{bubbles:true}));
      };
      list.append(row);
    }
    cancel.onclick = dismiss; sheet.onclick = e => { if(e.target === sheet) dismiss(); };
    sheet.onclose = () => {
      window.removeEventListener('keydown',keys,true); window.removeEventListener('hashchange',closeOnRoute);
      if (window.closeTsStudio===dismiss) window.closeTsStudio=previous;
      openSheet=null; sheet.remove(); if (select.isConnected) select.focus({preventScroll:true});
    };
    sheet.append(title,list,cancel); (document.fullscreenElement||document.body).append(sheet);
    try { sheet.showModal(); } catch {sheet.remove();return;}
    openSheet=sheet; window.closeTsStudio=dismiss; window.addEventListener('keydown',keys,true); window.addEventListener('hashchange',closeOnRoute);
    (list.querySelector('[aria-pressed="true"]:not(:disabled)')||list.querySelector(':not(:disabled)')||cancel).focus();
  }
  document.addEventListener('mousedown',e=>{ if (eligible(e.target) && e.button===0) {e.preventDefault();show(e.target);} },true);
  document.addEventListener('click',e=>{ if(eligible(e.target)) {e.preventDefault();show(e.target);} },true);
  window.addEventListener('keydown',e=>{ if(eligible(e.target)&&([' ','Enter','F4'].includes(e.key)||e.altKey&&e.key==='ArrowDown')) {e.preventDefault();e.stopImmediatePropagation();if(!e.repeat)show(e.target);} },true);
}
