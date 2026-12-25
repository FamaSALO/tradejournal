(function () {
  'use strict';

  const NS = (window.TJ = window.TJ || {});

  function tr(text) {
    return NS.i18n && typeof NS.i18n.t === 'function' ? NS.i18n.t(text) : text;
  }

  function isEnglish() {
    return NS.i18n && typeof NS.i18n.lang === 'function' && NS.i18n.lang() === 'en';
  }

  function hasClosest(el, selector) {
    return Boolean(el && typeof el.closest === 'function' && el.closest(selector));
  }

  const CALENDAR_SVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>' +
    '</svg>';

  const CLOCK_SVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>' +
    '</svg>';

  const SEARCH_SVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true">' +
    '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.2-3.2"/>' +
    '</svg>';

  const CHEVRON_SVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="m6 9 6 6 6-6"/>' +
    '</svg>';

  const CHECK_SVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M20 6 9 17l-5-5"/>' +
    '</svg>';

  let activeMenu = null;
  let globalListenersBound = false;
  let comboIdSeq = 0;

  function focusEl(el) {
    if (el && typeof el.focus === 'function') {
      try { el.focus(); } catch (err) { /* ignore */ }
    }
  }

  function getWrappingLabelText(el) {
    if (!el) return '';
    let label = typeof el.closest === 'function' ? el.closest('label') : null;
    if (!label) {
      let cur = el.parentNode;
      while (cur) {
        if (String(cur.tagName || '').toUpperCase() === 'LABEL') {
          label = cur;
          break;
        }
        cur = cur.parentNode;
      }
    }
    if (!label) return '';
    const parts = [];
    function collect(node) {
      if (!node || node === el) return;
      if (node.nodeType === 3) {
        const text = String(node.nodeValue !== undefined ? node.nodeValue : (node.textContent || '')).trim();
        if (text) parts.push(text);
        return;
      }
      const tag = String(node.tagName || '').toUpperCase();
      if (tag === 'SELECT' || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'BUTTON') return;
      if (node.classList && typeof node.classList.contains === 'function' && (
        node.classList.contains('tj-select-btn') ||
        node.classList.contains('tj-date-btn') ||
        node.classList.contains('tj-time-btn') ||
        node.classList.contains('tj-combo-wrap')
      )) return;
      const children = node.childNodes && node.childNodes.length
        ? Array.from(node.childNodes)
        : (node.children && node.children.length ? Array.from(node.children) : []);
      if (children.length) {
        children.forEach(collect);
      } else if (node.textContent) {
        const text = String(node.textContent).trim();
        if (text) parts.push(text);
      }
    }
    collect(label);
    return parts.join(' ').replace(/\s+/g, ' ').trim();
  }

  function closeAll(options) {
    if (!activeMenu) return;
    const closing = activeMenu;
    const trigger = options && options.restoreFocus ? closing.focusOnEscape : null;
    activeMenu = null;
    if (typeof closing.onClose === 'function') {
      closing.onClose();
    }
    if (closing.el && closing.el.parentNode) {
      closing.el.parentNode.removeChild(closing.el);
    }
    if (trigger) focusEl(trigger);
  }

  function bindGlobalListeners() {
    if (globalListenersBound || typeof document === 'undefined' || typeof window === 'undefined') return;
    globalListenersBound = true;
    document.addEventListener('pointerdown', function (event) {
      if (!activeMenu) return;
      const target = event.target;
      if (activeMenu.el && activeMenu.el.contains(target)) return;
      if (activeMenu.anchor && activeMenu.anchor.contains(target)) return;
      closeAll();
    });
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && activeMenu) {
        closeAll({ restoreFocus: true });
      }
    });
    let reposRaf = 0;
    const scheduleReposition = function () {
      if (!activeMenu || typeof activeMenu.reposition !== 'function') return;
      if (typeof requestAnimationFrame !== 'function') {
        activeMenu.reposition();
        return;
      }
      if (reposRaf) return;
      reposRaf = requestAnimationFrame(function () {
        reposRaf = 0;
        if (activeMenu && typeof activeMenu.reposition === 'function') {
          activeMenu.reposition();
        }
      });
    };
    window.addEventListener('resize', scheduleReposition);
    window.addEventListener('scroll', function (event) {
      if (!activeMenu) return;
      if (activeMenu.el && event.target && activeMenu.el.contains && activeMenu.el.contains(event.target)) {
        return;
      }
      scheduleReposition();
    }, { capture: true, passive: true });
  }

  function positionFloating(panel, anchor, options) {
    options = options || {};
    if (!panel || !anchor || typeof anchor.getBoundingClientRect !== 'function') return;
    const rect = anchor.getBoundingClientRect();
    const vw = window.innerWidth || 1024;
    const vh = window.innerHeight || 768;
    const margin = 8;
    const gap = 5;

    if (options.matchWidth) {
      const minW = Math.min(Math.max(rect.width, options.minWidth || 0), vw - margin * 2);
      panel.style.minWidth = Math.round(minW) + 'px';
      if (options.maxWidth) {
        panel.style.maxWidth = Math.round(Math.min(options.maxWidth, vw - margin * 2)) + 'px';
      }
    }

    const panelRect = panel.getBoundingClientRect();
    const pw = panelRect.width || Math.max(rect.width, options.minWidth || 200);
    const ph = panelRect.height || 240;

    let left = options.align === 'right' ? rect.right - pw : rect.left;
    if (left + pw > vw - margin) left = vw - margin - pw;
    if (left < margin) left = margin;

    const spaceBelow = vh - rect.bottom - margin;
    const spaceAbove = rect.top - margin;
    let top;
    if (spaceBelow >= ph + gap || spaceBelow >= spaceAbove) {
      top = Math.min(rect.bottom + gap, vh - margin - ph);
    } else {
      top = Math.max(margin, rect.top - ph - gap);
    }
    if (top < margin) top = margin;

    panel.style.left = Math.round(left) + 'px';
    panel.style.top = Math.round(top) + 'px';
  }

  function dispatchValueChange(el) {
    if (!el || typeof el.dispatchEvent !== 'function') return;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  /* ============================================================
     Custom Select
     ============================================================ */

  function syncSelect(selectEl) {
    if (!selectEl || !selectEl._tjSelect) return;
    const api = selectEl._tjSelect;
    const selected = selectEl.options && selectEl.selectedIndex >= 0
      ? selectEl.options[selectEl.selectedIndex]
      : null;
    const valueText = selected ? selected.textContent : '';
    api.labelEl.textContent = valueText;
    const shouldSkip = (typeof selectEl.hasAttribute === 'function' && selectEl.hasAttribute('data-i18n-skip')) ||
      Boolean(selected && typeof selected.hasAttribute === 'function' && selected.hasAttribute('data-i18n-skip'));
    if (shouldSkip) {
      api.labelEl.setAttribute('data-i18n-skip', '');
      api.btn.setAttribute('data-i18n-skip', '');
    } else {
      api.labelEl.removeAttribute('data-i18n-skip');
      api.btn.removeAttribute('data-i18n-skip');
    }
    api.btn.disabled = Boolean(selectEl.disabled);
    const lang = NS.i18n && typeof NS.i18n.lang === 'function' ? NS.i18n.lang() : 'ru';
    const explicitAria = selectEl.getAttribute('aria-label');
    let baseLabel = explicitAria;
    if (!baseLabel) {
      if (api.baseLabelLang !== lang) {
        api.baseLabel = getWrappingLabelText(selectEl);
        api.baseLabelLang = lang;
      }
      baseLabel = api.baseLabel;
    }
    const translatedBase = baseLabel ? tr(baseLabel) : '';
    const ariaValue = shouldSkip ? valueText : tr(valueText);
    const ariaLabel = translatedBase
      ? (ariaValue && translatedBase !== ariaValue ? translatedBase + ': ' + ariaValue : translatedBase)
      : ariaValue;
    api.btn.setAttribute('aria-label', ariaLabel);
  }

  function applySelectClasses(selectEl, btn) {
    if (selectEl.id === 'periodSelect' || selectEl.id === 'propStageSelect') btn.classList.add('tj-select-period');
    if (hasClosest(selectEl, '.account-switch')) btn.classList.add('tj-select-sidebar');
    if (hasClosest(selectEl, '.field')) btn.classList.add('tj-select-field');
    if (hasClosest(selectEl, '.trades-toolbar') || hasClosest(selectEl, '.journal-toolbar') || hasClosest(selectEl, '.select-wrap')) {
      btn.classList.add('tj-select-toolbar');
    }
    if (selectEl.classList && selectEl.classList.contains('shot-label-select')) {
      btn.classList.add('tj-select-xs');
    }
  }

  function enhanceSelect(selectEl) {
    if (!selectEl || typeof document === 'undefined' || !document.body) return null;
    if (selectEl._tjSelect) {
      syncSelect(selectEl);
      return selectEl._tjSelect;
    }

    bindGlobalListeners();
    selectEl.classList.add('tj-native-hidden');
    selectEl.tabIndex = -1;
    selectEl.setAttribute('aria-hidden', 'true');

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'tj-select-btn';
    applySelectClasses(selectEl, btn);
    btn.setAttribute('aria-haspopup', 'listbox');
    btn.setAttribute('aria-expanded', 'false');

    const labelEl = document.createElement('span');
    labelEl.className = 'tj-select-label';
    const iconEl = document.createElement('span');
    iconEl.className = 'tj-select-chevron';
    iconEl.innerHTML = CHEVRON_SVG;
    btn.appendChild(labelEl);
    btn.appendChild(iconEl);

    selectEl.parentNode.insertBefore(btn, selectEl.nextSibling);

    function openMenu() {
      if (selectEl.disabled) return;
      if (activeMenu && activeMenu.owner === selectEl) {
        closeAll();
        return;
      }
      closeAll();

      const allOptions = Array.from(selectEl.options || []);
      const searchable = allOptions.length > 12;

      const menu = document.createElement('div');
      menu.className = 'tj-select-menu';
      if (searchable) menu.classList.add('has-search');
      menu.setAttribute('role', 'listbox');

      let searchInput = null;
      if (searchable) {
        const searchWrap = document.createElement('div');
        searchWrap.className = 'tj-select-search-wrap';
        const ico = document.createElement('span');
        ico.className = 'tj-select-search-icon';
        ico.innerHTML = SEARCH_SVG;
        searchInput = document.createElement('input');
        searchInput.type = 'search';
        searchInput.className = 'tj-select-search';
        searchInput.placeholder = tr('Поиск…');
        searchInput.setAttribute('aria-label', tr('Поиск…'));
        searchInput.autocomplete = 'off';
        searchWrap.appendChild(ico);
        searchWrap.appendChild(searchInput);
        menu.appendChild(searchWrap);
      }

      const listEl = document.createElement('div');
      listEl.className = 'tj-select-list';
      menu.appendChild(listEl);

      const optionEntries = [];
      const groupEntries = [];

      const frag = typeof document.createDocumentFragment === 'function' ? document.createDocumentFragment() : null;
      const appendTarget = frag || listEl;

      function buildOptionButton(opt) {
        const item = document.createElement('button');
        const idx = optionEntries.length;
        item.type = 'button';
        item.className = 'tj-select-option';
        item.dataset.optIdx = String(idx);
        const isSelected = opt.value === selectEl.value && opt.selected !== false;
        if (opt.value === selectEl.value) item.classList.add('is-selected');
        if (opt.disabled) item.disabled = true;
        item.setAttribute('role', 'option');
        item.setAttribute('aria-selected', isSelected ? 'true' : 'false');

        const textSpan = document.createElement('span');
        textSpan.className = 'tj-select-option-text';
        textSpan.textContent = opt.textContent;
        const skipOpt = (typeof selectEl.hasAttribute === 'function' && selectEl.hasAttribute('data-i18n-skip')) ||
          (opt && typeof opt.hasAttribute === 'function' && opt.hasAttribute('data-i18n-skip'));
        if (skipOpt) textSpan.setAttribute('data-i18n-skip', '');
        const checkSpan = document.createElement('span');
        checkSpan.className = 'tj-select-check';
        checkSpan.innerHTML = CHECK_SVG;
        item.appendChild(textSpan);
        item.appendChild(checkSpan);

        appendTarget.appendChild(item);
        const entry = {
          btn: item,
          text: String(opt.textContent || '').toLowerCase(),
          value: String(opt.value || '').toLowerCase(),
          opt: opt
        };
        optionEntries.push(entry);
        return entry;
      }

      const children = selectEl.children && selectEl.children.length
        ? Array.from(selectEl.children)
        : allOptions;

      children.forEach(function (node) {
        const tag = String(node.tagName || '').toUpperCase();
        if (tag === 'OPTGROUP') {
          const groupLabel = document.createElement('div');
          groupLabel.className = 'tj-select-group-label';
          groupLabel.textContent = node.label || '';
          appendTarget.appendChild(groupLabel);
          const childrenOpts = Array.from(node.children || []).filter(function (ch) {
            return String(ch.tagName || '').toUpperCase() === 'OPTION';
          });
          const entries = childrenOpts.map(buildOptionButton);
          groupEntries.push({ el: groupLabel, entries: entries });
        } else if (tag === 'OPTION' || !tag) {
          buildOptionButton(node);
        }
      });

      const emptyEl = document.createElement('div');
      emptyEl.className = 'tj-select-empty';
      emptyEl.textContent = tr('Ничего не найдено');
      emptyEl.hidden = true;
      appendTarget.appendChild(emptyEl);
      if (frag) listEl.appendChild(frag);

      listEl.addEventListener('click', function (event) {
        const item = event.target && typeof event.target.closest === 'function'
          ? event.target.closest('.tj-select-option[data-opt-idx]')
          : null;
        if (!item) return;
        const entry = optionEntries[Number(item.dataset.optIdx)];
        if (!entry || entry.opt.disabled) return;
        const changed = selectEl.value !== entry.opt.value;
        selectEl.value = entry.opt.value;
        syncSelect(selectEl);
        closeAll();
        btn.focus();
        if (changed) dispatchValueChange(selectEl);
      });

      function visibleButtons() {
        return optionEntries.filter(function (e) { return !e.btn.hidden && !e.btn.disabled; }).map(function (e) { return e.btn; });
      }

      function applyFilter() {
        if (!searchInput) return;
        const q = String(searchInput.value || '').trim().toLowerCase();
        let visibleCount = 0;
        optionEntries.forEach(function (entry) {
          const match = !q || entry.text.indexOf(q) !== -1 || entry.value.indexOf(q) !== -1;
          entry.btn.hidden = !match;
          if (match) visibleCount += 1;
        });
        groupEntries.forEach(function (grp) {
          const anyVisible = grp.entries.some(function (e) { return !e.btn.hidden; });
          grp.el.hidden = !anyVisible;
        });
        emptyEl.hidden = visibleCount > 0;
      }

      if (searchInput) {
        searchInput.addEventListener('input', applyFilter);
        searchInput.addEventListener('keydown', function (event) {
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            const vis = visibleButtons();
            if (vis.length) vis[0].focus();
          } else if (event.key === 'Enter') {
            const vis = visibleButtons();
            if (vis.length) {
              event.preventDefault();
              vis[0].click();
            }
          }
        });
      }

      let focusedIdx = Math.max(0, selectEl.selectedIndex);

      menu.addEventListener('keydown', function (event) {
        if (searchInput && event.target === searchInput) return;
        const vis = visibleButtons();
        if (!vis.length) return;
        const curIdx = vis.indexOf(document.activeElement);
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          focusedIdx = curIdx >= 0 ? (curIdx + 1) % vis.length : 0;
          vis[focusedIdx].focus();
        } else if (event.key === 'ArrowUp') {
          event.preventDefault();
          if (curIdx === 0 && searchInput) {
            searchInput.focus();
            return;
          }
          focusedIdx = curIdx >= 0 ? (curIdx - 1 + vis.length) % vis.length : vis.length - 1;
          vis[focusedIdx].focus();
        } else if (event.key === 'Home') {
          event.preventDefault();
          vis[0].focus();
        } else if (event.key === 'End') {
          event.preventDefault();
          vis[vis.length - 1].focus();
        }
      });

      document.body.appendChild(menu);
      btn.setAttribute('aria-expanded', 'true');
      btn.classList.add('is-open');

      const minW = selectEl.classList && selectEl.classList.contains('shot-label-select') ? 136 : 168;
      const maxW = selectEl.id === 'settingTimezone' ? 420 : 340;
      const reposition = function () {
        positionFloating(menu, btn, { matchWidth: true, minWidth: minW, maxWidth: maxW });
      };
      reposition();

      activeMenu = {
        owner: selectEl,
        el: menu,
        anchor: btn,
        focusOnEscape: btn,
        reposition: reposition,
        onClose: function () {
          btn.setAttribute('aria-expanded', 'false');
          btn.classList.remove('is-open');
        }
      };

      const selectedBtn = menu.querySelector('.tj-select-option.is-selected');
      if (selectedBtn && !selectedBtn.disabled && typeof selectedBtn.scrollIntoView === 'function') {
        selectedBtn.scrollIntoView({ block: 'nearest' });
      }
      const initialVis = visibleButtons();
      if (searchInput) {
        searchInput.focus();
      } else if (selectedBtn && !selectedBtn.disabled) {
        selectedBtn.focus();
      } else if (initialVis[0]) {
        initialVis[0].focus();
      }
    }

    btn.addEventListener('click', openMenu);
    btn.addEventListener('keydown', function (event) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        openMenu();
      }
    });
    selectEl.addEventListener('change', function () {
      syncSelect(selectEl);
    });

    if (typeof MutationObserver === 'function' && !selectEl._tjObserver) {
      const observer = new MutationObserver(function () {
        syncSelect(selectEl);
      });
      observer.observe(selectEl, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['disabled']
      });
      selectEl._tjObserver = observer;
    }

    selectEl._tjSelect = { btn: btn, labelEl: labelEl };
    syncSelect(selectEl);
    return selectEl._tjSelect;
  }

  /* ============================================================
     Custom Date Picker
     ============================================================ */

  const RU_MONTHS = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
  const EN_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const RU_SHORT_MONTHS = ['Янв', 'Фев', 'Мар', 'Апр', 'Май', 'Июн', 'Июл', 'Авг', 'Сен', 'Окт', 'Ноя', 'Дек'];
  const EN_SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const RU_WEEKDAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
  const EN_WEEKDAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];

  function parseIsoDate(raw) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(raw || '').trim());
    if (!m) return null;
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    const probe = new Date(Date.UTC(y, mo - 1, d));
    if (probe.getUTCFullYear() !== y || probe.getUTCMonth() + 1 !== mo || probe.getUTCDate() !== d) return null;
    return { year: y, month: mo - 1, day: d, iso: m[1] + '-' + m[2] + '-' + m[3] };
  }

  function toIso(year, monthIndex, day) {
    const mm = String(monthIndex + 1).padStart(2, '0');
    const dd = String(day).padStart(2, '0');
    return String(year).padStart(4, '0') + '-' + mm + '-' + dd;
  }

  function todayIsoLocal() {
    const now = new Date();
    return toIso(now.getFullYear(), now.getMonth(), now.getDate());
  }

  function formatDisplayDate(iso) {
    const parsed = parseIsoDate(iso);
    if (!parsed) return '';
    if (isEnglish()) {
      return EN_SHORT_MONTHS[parsed.month] + ' ' + parsed.day + ', ' + parsed.year;
    }
    return String(parsed.day).padStart(2, '0') + '.' + String(parsed.month + 1).padStart(2, '0') + '.' + parsed.year;
  }

  function syncDate(inputEl) {
    if (!inputEl || !inputEl._tjDate) return;
    const api = inputEl._tjDate;
    const formatted = formatDisplayDate(inputEl.value);
    api.textEl.textContent = formatted || tr('дд.мм.гггг');
    api.btn.classList.toggle('is-empty', !formatted);
    api.btn.disabled = Boolean(inputEl.disabled);
    const ariaLabel = inputEl.getAttribute('aria-label') || getWrappingLabelText(inputEl) || tr('Выбрать дату');
    api.btn.setAttribute('aria-label', ariaLabel + (formatted ? ': ' + formatted : ''));
  }

  function enhanceDateInput(inputEl) {
    if (!inputEl || typeof document === 'undefined' || !document.body) return null;
    if (inputEl._tjDate) {
      syncDate(inputEl);
      return inputEl._tjDate;
    }

    bindGlobalListeners();
    inputEl.classList.add('tj-native-hidden');
    inputEl.tabIndex = -1;
    inputEl.setAttribute('aria-hidden', 'true');

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'tj-date-btn';
    if (hasClosest(inputEl, '.period-custom') || hasClosest(inputEl, '.compare-custom-ranges') || hasClosest(inputEl, '.report-custom-range')) {
      btn.classList.add('tj-date-compact');
    }
    if (hasClosest(inputEl, '.exit-row')) {
      btn.classList.add('tj-date-leg');
    }
    btn.setAttribute('aria-haspopup', 'dialog');
    btn.setAttribute('aria-expanded', 'false');

    const textEl = document.createElement('span');
    textEl.className = 'tj-date-text';
    const iconEl = document.createElement('span');
    iconEl.className = 'tj-date-icon';
    iconEl.innerHTML = CALENDAR_SVG;
    btn.appendChild(textEl);
    btn.appendChild(iconEl);

    inputEl.parentNode.insertBefore(btn, inputEl.nextSibling);

    function openPopover() {
      if (inputEl.disabled) return;
      if (activeMenu && activeMenu.owner === inputEl) {
        closeAll();
        return;
      }
      closeAll();

      const todayIso = todayIsoLocal();
      const current = parseIsoDate(inputEl.value) || parseIsoDate(todayIso);
      let viewYear = current.year;
      let viewMonth = current.month;
      let pickingMonths = false;

      const pop = document.createElement('div');
      pop.className = 'tj-date-popover';
      pop.setAttribute('role', 'dialog');
      pop.setAttribute('aria-label', inputEl.getAttribute('aria-label') || getWrappingLabelText(inputEl) || tr('Выбор даты'));

      function selectIso(iso) {
        const changed = inputEl.value !== iso;
        inputEl.value = iso;
        syncDate(inputEl);
        closeAll();
        btn.focus();
        if (changed) dispatchValueChange(inputEl);
      }

      function renderCalendar(focusHint) {
        const en = isEnglish();
        const months = en ? EN_MONTHS : RU_MONTHS;
        const shortMonths = en ? EN_SHORT_MONTHS : RU_SHORT_MONTHS;
        const weekdays = en ? EN_WEEKDAYS : RU_WEEKDAYS;
        const selectedIso = parseIsoDate(inputEl.value) ? inputEl.value : '';

        pop.innerHTML = '';

        const header = document.createElement('div');
        header.className = 'tj-cal-head';

        const prevBtn = document.createElement('button');
        prevBtn.type = 'button';
        prevBtn.className = 'tj-cal-nav';
        prevBtn.setAttribute('aria-label', pickingMonths ? tr('Предыдущий год') : tr('Предыдущий месяц'));
        prevBtn.textContent = '‹';
        prevBtn.addEventListener('click', function () {
          if (pickingMonths) {
            viewYear--;
          } else {
            viewMonth--;
            if (viewMonth < 0) { viewMonth = 11; viewYear--; }
          }
          renderCalendar('prev');
        });

        const titleBtn = document.createElement('button');
        titleBtn.type = 'button';
        titleBtn.className = 'tj-cal-title';
        titleBtn.textContent = pickingMonths ? String(viewYear) : (months[viewMonth] + ' ' + viewYear);
        titleBtn.addEventListener('click', function () {
          pickingMonths = !pickingMonths;
          renderCalendar('title');
        });

        const nextBtn = document.createElement('button');
        nextBtn.type = 'button';
        nextBtn.className = 'tj-cal-nav';
        nextBtn.setAttribute('aria-label', pickingMonths ? tr('Следующий год') : tr('Следующий месяц'));
        nextBtn.textContent = '›';
        nextBtn.addEventListener('click', function () {
          if (pickingMonths) {
            viewYear++;
          } else {
            viewMonth++;
            if (viewMonth > 11) { viewMonth = 0; viewYear++; }
          }
          renderCalendar('next');
        });

        header.appendChild(prevBtn);
        header.appendChild(titleBtn);
        header.appendChild(nextBtn);
        pop.appendChild(header);

        if (pickingMonths) {
          const monthGrid = document.createElement('div');
          monthGrid.className = 'tj-cal-months';
          shortMonths.forEach(function (label, mIdx) {
            const mBtn = document.createElement('button');
            mBtn.type = 'button';
            mBtn.className = 'tj-cal-month';
            if (mIdx === viewMonth) mBtn.classList.add('is-active');
            mBtn.textContent = label;
            mBtn.addEventListener('click', function () {
              viewMonth = mIdx;
              pickingMonths = false;
              renderCalendar('day');
            });
            monthGrid.appendChild(mBtn);
          });
          pop.appendChild(monthGrid);
        } else {
          const wkRow = document.createElement('div');
          wkRow.className = 'tj-cal-weekdays';
          weekdays.forEach(function (wd) {
            const cell = document.createElement('span');
            cell.textContent = wd;
            wkRow.appendChild(cell);
          });
          pop.appendChild(wkRow);

          const grid = document.createElement('div');
          grid.className = 'tj-cal-grid';

          const firstWeekday = (new Date(Date.UTC(viewYear, viewMonth, 1)).getUTCDay() + 6) % 7;
          const daysInMonth = new Date(Date.UTC(viewYear, viewMonth + 1, 0)).getUTCDate();
          const prevMonthYear = viewMonth === 0 ? viewYear - 1 : viewYear;
          const prevMonthIdx = viewMonth === 0 ? 11 : viewMonth - 1;
          const prevMonthDays = new Date(Date.UTC(prevMonthYear, prevMonthIdx + 1, 0)).getUTCDate();
          const nextMonthYear = viewMonth === 11 ? viewYear + 1 : viewYear;
          const nextMonthIdx = viewMonth === 11 ? 0 : viewMonth + 1;

          for (let i = 0; i < 42; i++) {
            let cellYear = viewYear;
            let cellMonth = viewMonth;
            let cellDay;
            let muted = false;

            if (i < firstWeekday) {
              cellYear = prevMonthYear;
              cellMonth = prevMonthIdx;
              cellDay = prevMonthDays - firstWeekday + i + 1;
              muted = true;
            } else if (i >= firstWeekday + daysInMonth) {
              cellYear = nextMonthYear;
              cellMonth = nextMonthIdx;
              cellDay = i - (firstWeekday + daysInMonth) + 1;
              muted = true;
            } else {
              cellDay = i - firstWeekday + 1;
            }

            const iso = toIso(cellYear, cellMonth, cellDay);
            const dayBtn = document.createElement('button');
            dayBtn.type = 'button';
            dayBtn.className = 'tj-cal-day';
            if (muted) dayBtn.classList.add('is-muted');
            if (iso === todayIso) dayBtn.classList.add('is-today');
            if (iso === selectedIso) dayBtn.classList.add('is-selected');
            dayBtn.textContent = String(cellDay);
            dayBtn.addEventListener('click', function () { selectIso(iso); });
            grid.appendChild(dayBtn);
          }
          pop.appendChild(grid);
        }

        const foot = document.createElement('div');
        foot.className = 'tj-cal-foot';

        const todayBtn = document.createElement('button');
        todayBtn.type = 'button';
        todayBtn.className = 'tj-cal-foot-btn';
        todayBtn.textContent = tr('Сегодня');
        todayBtn.addEventListener('click', function () { selectIso(todayIso); });
        foot.appendChild(todayBtn);

        if (!inputEl.required) {
          const clearBtn = document.createElement('button');
          clearBtn.type = 'button';
          clearBtn.className = 'tj-cal-foot-btn is-muted';
          clearBtn.textContent = tr('Очистить');
          clearBtn.addEventListener('click', function () { selectIso(''); });
          foot.appendChild(clearBtn);
        }

        pop.appendChild(foot);
        if (focusHint === 'prev') {
          focusEl(prevBtn);
        } else if (focusHint === 'next') {
          focusEl(nextBtn);
        } else if (focusHint === 'title') {
          focusEl(titleBtn);
        } else if (focusHint === 'day') {
          focusEl(
            pop.querySelector('.tj-cal-day.is-selected') ||
            pop.querySelector('.tj-cal-day.is-today') ||
            pop.querySelector('.tj-cal-day:not(.is-muted)') ||
            titleBtn
          );
        }
      }

      document.body.appendChild(pop);
      renderCalendar();
      btn.setAttribute('aria-expanded', 'true');
      btn.classList.add('is-open');

      const reposition = function () {
        positionFloating(pop, btn, { align: 'left', minWidth: 264 });
      };
      reposition();

      activeMenu = {
        owner: inputEl,
        el: pop,
        anchor: btn,
        focusOnEscape: btn,
        reposition: reposition,
        onClose: function () {
          btn.setAttribute('aria-expanded', 'false');
          btn.classList.remove('is-open');
        }
      };

      const focusTarget = pop.querySelector('.tj-cal-day.is-selected') || pop.querySelector('.tj-cal-day.is-today') || pop.querySelector('.tj-cal-title');
      if (focusTarget) focusTarget.focus();
    }

    btn.addEventListener('click', openPopover);
    btn.addEventListener('keydown', function (event) {
      if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        openPopover();
      }
    });
    inputEl.addEventListener('change', function () {
      syncDate(inputEl);
    });

    inputEl._tjDate = { btn: btn, textEl: textEl };
    syncDate(inputEl);
    return inputEl._tjDate;
  }

  /* ============================================================
     Custom Time Picker
     ============================================================ */

  function parseTimeStr(raw) {
    const clean = String(raw || '').trim();
    const colon = /^(\d{1,2}):(\d{2})$/.exec(clean);
    if (colon) {
      const h = Number(colon[1]);
      const m = Number(colon[2]);
      if (h >= 0 && h <= 23 && m >= 0 && m <= 59) {
        return {
          hh: String(h).padStart(2, '0'),
          mm: String(m).padStart(2, '0'),
          value: String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0')
        };
      }
      return null;
    }
    const compact = /^(\d{2})(\d{2})$/.exec(clean);
    if (compact) {
      const h = Number(compact[1]);
      const m = Number(compact[2]);
      if (h >= 0 && h <= 23 && m >= 0 && m <= 59) {
        return {
          hh: compact[1],
          mm: compact[2],
          value: compact[1] + ':' + compact[2]
        };
      }
    }
    return null;
  }

  function nowTimeLocal() {
    const now = new Date();
    return String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
  }

  function syncTime(inputEl) {
    if (!inputEl || !inputEl._tjTime) return;
    const api = inputEl._tjTime;
    const parsed = parseTimeStr(inputEl.value);
    const display = parsed ? parsed.value : '';
    api.textEl.textContent = display || tr('чч:мм');
    api.btn.classList.toggle('is-empty', !display);
    api.btn.disabled = Boolean(inputEl.disabled);
    const ariaLabel = inputEl.getAttribute('aria-label') || getWrappingLabelText(inputEl) || tr('Выбрать время');
    api.btn.setAttribute('aria-label', ariaLabel + (display ? ': ' + display : ''));
  }

  function enhanceTimeInput(inputEl) {
    if (!inputEl || typeof document === 'undefined' || !document.body) return null;
    if (inputEl._tjTime) {
      syncTime(inputEl);
      return inputEl._tjTime;
    }

    bindGlobalListeners();
    inputEl.classList.add('tj-native-hidden');
    inputEl.tabIndex = -1;
    inputEl.setAttribute('aria-hidden', 'true');

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'tj-time-btn';
    if (hasClosest(inputEl, '.session-setting-row')) {
      btn.classList.add('tj-time-compact');
    }
    btn.setAttribute('aria-haspopup', 'dialog');
    btn.setAttribute('aria-expanded', 'false');

    const textEl = document.createElement('span');
    textEl.className = 'tj-time-text';
    const iconEl = document.createElement('span');
    iconEl.className = 'tj-time-icon';
    iconEl.innerHTML = CLOCK_SVG;
    btn.appendChild(textEl);
    btn.appendChild(iconEl);

    inputEl.parentNode.insertBefore(btn, inputEl.nextSibling);

    function openPopover() {
      if (inputEl.disabled) return;
      if (activeMenu && activeMenu.owner === inputEl) {
        closeAll();
        return;
      }
      closeAll();

      const pop = document.createElement('div');
      pop.className = 'tj-time-popover';
      pop.setAttribute('role', 'dialog');
      pop.setAttribute('aria-label', inputEl.getAttribute('aria-label') || getWrappingLabelText(inputEl) || tr('Выбор времени'));

      const parsedInit = parseTimeStr(inputEl.value);
      let selHour = parsedInit ? parsedInit.hh : '09';
      let selMin = parsedInit ? parsedInit.mm : '00';

      const inputRow = document.createElement('div');
      inputRow.className = 'tj-time-input-row';
      const directInput = document.createElement('input');
      directInput.type = 'text';
      directInput.className = 'tj-time-direct';
      directInput.placeholder = tr('чч:мм');
      directInput.maxLength = 5;
      directInput.inputMode = 'numeric';
      directInput.value = parsedInit ? parsedInit.value : '';
      directInput.setAttribute('aria-label', tr('Выбор времени'));
      const applyBtn = document.createElement('button');
      applyBtn.type = 'button';
      applyBtn.className = 'tj-time-apply';
      applyBtn.innerHTML = CHECK_SVG;
      applyBtn.setAttribute('aria-label', tr('Применить'));
      inputRow.appendChild(directInput);
      inputRow.appendChild(applyBtn);
      pop.appendChild(inputRow);

      const cols = document.createElement('div');
      cols.className = 'tj-time-cols';

      const hourColWrap = document.createElement('div');
      hourColWrap.className = 'tj-time-col-wrap';
      const hourLabel = document.createElement('div');
      hourLabel.className = 'tj-time-col-label';
      hourLabel.textContent = tr('Часы');
      const hourCol = document.createElement('div');
      hourCol.className = 'tj-time-col';
      hourColWrap.appendChild(hourLabel);
      hourColWrap.appendChild(hourCol);

      const minColWrap = document.createElement('div');
      minColWrap.className = 'tj-time-col-wrap';
      const minLabel = document.createElement('div');
      minLabel.className = 'tj-time-col-label';
      minLabel.textContent = tr('Минуты');
      const minCol = document.createElement('div');
      minCol.className = 'tj-time-col';
      minColWrap.appendChild(minLabel);
      minColWrap.appendChild(minCol);

      cols.appendChild(hourColWrap);
      cols.appendChild(minColWrap);
      pop.appendChild(cols);

      const hourBtns = [];
      const minBtns = [];

      function commitValue(val, closeAfter) {
        const changed = inputEl.value !== val;
        inputEl.value = val;
        syncTime(inputEl);
        if (changed) dispatchValueChange(inputEl);
        if (closeAfter) {
          closeAll();
          btn.focus();
        }
      }

      function refreshColStates() {
        const current = parseTimeStr(inputEl.value);
        const hActive = current ? current.hh : selHour;
        const mActive = current ? current.mm : selMin;
        hourBtns.forEach(function (b) {
          b.classList.toggle('is-selected', b.dataset.val === hActive);
        });
        minBtns.forEach(function (b) {
          b.classList.toggle('is-selected', b.dataset.val === mActive);
        });
        if (current) directInput.value = current.value;
      }

      for (let h = 0; h < 24; h++) {
        const hh = String(h).padStart(2, '0');
        const hBtn = document.createElement('button');
        hBtn.type = 'button';
        hBtn.className = 'tj-time-opt';
        hBtn.dataset.val = hh;
        hBtn.textContent = hh;
        hBtn.addEventListener('click', function () {
          selHour = hh;
          const cur = parseTimeStr(inputEl.value);
          selMin = cur ? cur.mm : selMin;
          commitValue(selHour + ':' + selMin, false);
          refreshColStates();
        });
        hourCol.appendChild(hBtn);
        hourBtns.push(hBtn);
      }

      for (let m = 0; m < 60; m += 5) {
        const mm = String(m).padStart(2, '0');
        const mBtn = document.createElement('button');
        mBtn.type = 'button';
        mBtn.className = 'tj-time-opt';
        mBtn.dataset.val = mm;
        mBtn.textContent = mm;
        mBtn.addEventListener('click', function () {
          selMin = mm;
          const cur = parseTimeStr(inputEl.value);
          selHour = cur ? cur.hh : selHour;
          commitValue(selHour + ':' + selMin, false);
          refreshColStates();
        });
        minCol.appendChild(mBtn);
        minBtns.push(mBtn);
      }

      function applyDirect(closeAfter) {
        const raw = String(directInput.value || '').trim();
        if (!raw && !inputEl.required) {
          commitValue('', closeAfter);
          return true;
        }
        const parsed = parseTimeStr(raw);
        if (!parsed) return false;
        selHour = parsed.hh;
        selMin = parsed.mm;
        commitValue(parsed.value, closeAfter);
        refreshColStates();
        return true;
      }

      directInput.addEventListener('input', function () {
        const parsed = parseTimeStr(directInput.value);
        if (parsed) {
          selHour = parsed.hh;
          selMin = parsed.mm;
          const changed = inputEl.value !== parsed.value;
          inputEl.value = parsed.value;
          syncTime(inputEl);
          if (changed) dispatchValueChange(inputEl);
          hourBtns.forEach(function (b) { b.classList.toggle('is-selected', b.dataset.val === selHour); });
          minBtns.forEach(function (b) { b.classList.toggle('is-selected', b.dataset.val === selMin); });
        }
      });
      directInput.addEventListener('keydown', function (event) {
        if (event.key === 'Enter') {
          event.preventDefault();
          applyDirect(true);
        }
      });
      applyBtn.addEventListener('click', function () {
        if (!applyDirect(true)) {
          closeAll();
          btn.focus();
        }
      });

      const foot = document.createElement('div');
      foot.className = 'tj-cal-foot';

      const nowBtn = document.createElement('button');
      nowBtn.type = 'button';
      nowBtn.className = 'tj-cal-foot-btn';
      nowBtn.textContent = tr('Сейчас');
      nowBtn.addEventListener('click', function () {
        commitValue(nowTimeLocal(), true);
      });
      foot.appendChild(nowBtn);

      if (!inputEl.required) {
        const clearBtn = document.createElement('button');
        clearBtn.type = 'button';
        clearBtn.className = 'tj-cal-foot-btn is-muted';
        clearBtn.textContent = tr('Очистить');
        clearBtn.addEventListener('click', function () {
          commitValue('', true);
        });
        foot.appendChild(clearBtn);
      }

      pop.appendChild(foot);
      document.body.appendChild(pop);
      refreshColStates();

      btn.setAttribute('aria-expanded', 'true');
      btn.classList.add('is-open');

      const reposition = function () {
        positionFloating(pop, btn, { align: 'left', minWidth: 214 });
      };
      reposition();

      activeMenu = {
        owner: inputEl,
        el: pop,
        anchor: btn,
        focusOnEscape: btn,
        reposition: reposition,
        onClose: function () {
          btn.setAttribute('aria-expanded', 'false');
          btn.classList.remove('is-open');
        }
      };

      const activeH = hourCol.querySelector('.tj-time-opt.is-selected');
      const activeM = minCol.querySelector('.tj-time-opt.is-selected');
      if (activeH && typeof activeH.scrollIntoView === 'function') activeH.scrollIntoView({ block: 'center' });
      if (activeM && typeof activeM.scrollIntoView === 'function') activeM.scrollIntoView({ block: 'center' });
      directInput.focus();
      directInput.select();
    }

    btn.addEventListener('click', openPopover);
    btn.addEventListener('keydown', function (event) {
      if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        openPopover();
      }
    });
    inputEl.addEventListener('change', function () {
      syncTime(inputEl);
    });

    inputEl._tjTime = { btn: btn, textEl: textEl };
    syncTime(inputEl);
    return inputEl._tjTime;
  }

  /* ============================================================
     Custom Symbol & Setup Combobox
     ============================================================ */

  const GROUP_LABELS = {
    crypto: 'Крипто',
    forex: 'Форекс',
    indices: 'Индексы',
    commodities: 'Сырьё',
    stocks: 'Акции'
  };

  const COMBO_TABS = [
    { id: 'all', label: 'Все' },
    { id: 'crypto', label: 'Крипто' },
    { id: 'forex', label: 'Форекс' },
    { id: 'indices', label: 'Индексы' },
    { id: 'commodities', label: 'Сырьё' },
    { id: 'stocks', label: 'Акции' }
  ];

  function normalizeComboItem(raw) {
    if (typeof raw === 'string') {
      const s = raw.trim();
      return s ? { symbol: s, group: '' } : null;
    }
    if (!raw || typeof raw !== 'object') return null;
    const sym = String(raw.symbol || raw.value || raw.label || '').trim();
    if (!sym) return null;
    return {
      symbol: sym,
      group: raw.group ? String(raw.group) : ''
    };
  }

  function enhanceComboInput(inputEl, getItemsFn, options) {
    if (!inputEl || typeof document === 'undefined' || !document.body) return null;
    if (inputEl._tjCombo) return inputEl._tjCombo;

    options = options || {};
    const useTabs = Boolean(options.showTabs);
    const limit = options.limit === 0 ? 0 : (options.limit || 100);
    bindGlobalListeners();
    inputEl.removeAttribute('list');
    const comboUid = 'tj-combo-' + (++comboIdSeq);
    const listboxId = comboUid + '-list';
    inputEl.setAttribute('role', 'combobox');
    inputEl.setAttribute('aria-autocomplete', 'list');
    inputEl.setAttribute('aria-expanded', 'false');
    inputEl.setAttribute('aria-controls', listboxId);

    const wrap = document.createElement('div');
    wrap.className = 'tj-combo-wrap';
    inputEl.parentNode.insertBefore(wrap, inputEl);
    wrap.appendChild(inputEl);

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'tj-combo-toggle';
    toggleBtn.tabIndex = -1;
    toggleBtn.setAttribute('aria-label', options.ariaLabel || tr('Список инструментов'));
    toggleBtn.innerHTML = CHEVRON_SVG;
    wrap.appendChild(toggleBtn);

    let highlightIdx = -1;
    let currentMatches = [];
    let menuEl = null;
    let listEl = null;
    let activeTab = 'all';
    let ignoreInputMode = false;
    let tabButtons = [];

    function syncTabButtons() {
      tabButtons.forEach(function (tb) {
        tb.classList.toggle('is-active', tb.dataset.comboTab === activeTab);
        tb.setAttribute('aria-selected', tb.dataset.comboTab === activeTab ? 'true' : 'false');
      });
    }

    let comboCacheRef = null;
    let comboCacheLen = -1;
    let comboCacheLang = '';
    let comboCacheItems = [];

    function getNormalizedItems() {
      const rawItems = typeof getItemsFn === 'function' ? getItemsFn() : [];
      const lang = NS.i18n && typeof NS.i18n.lang === 'function' ? NS.i18n.lang() : 'ru';
      if (Array.isArray(rawItems) && rawItems === comboCacheRef && rawItems.length === comboCacheLen && lang === comboCacheLang) {
        return comboCacheItems;
      }
      const norm = [];
      if (Array.isArray(rawItems)) {
        for (let i = 0; i < rawItems.length; i++) {
          const item = normalizeComboItem(rawItems[i]);
          if (!item) continue;
          const gLabel = item.group && GROUP_LABELS[item.group] ? tr(GROUP_LABELS[item.group]) : '';
          norm.push({
            symbol: item.symbol,
            upper: item.symbol.toUpperCase(),
            group: item.group,
            groupLabel: gLabel,
            groupUpper: gLabel ? gLabel.toUpperCase() : ''
          });
        }
      }
      comboCacheRef = Array.isArray(rawItems) ? rawItems : null;
      comboCacheLen = Array.isArray(rawItems) ? rawItems.length : -1;
      comboCacheLang = lang;
      comboCacheItems = norm;
      return norm;
    }

    function filterNormalized(pool, query, maxItems, groupFilter) {
      const q = String(query || '').trim().toUpperCase();
      const tab = groupFilter && groupFilter !== 'all' ? groupFilter : '';
      const runPool = function (src) {
        if (!q) return maxItems ? src.slice(0, maxItems) : src;
        const prefix = [];
        const contains = [];
        const groupMatch = [];
        for (let i = 0; i < src.length; i++) {
          const item = src[i];
          if (item.upper.indexOf(q) === 0) prefix.push(item);
          else if (item.upper.indexOf(q) !== -1) contains.push(item);
          else if (item.groupUpper && item.groupUpper.indexOf(q) !== -1) groupMatch.push(item);
        }
        const combined = prefix.concat(contains, groupMatch);
        return maxItems ? combined.slice(0, maxItems) : combined;
      };
      if (tab) {
        const scoped = [];
        for (let i = 0; i < pool.length; i++) {
          if (pool[i].group === tab) scoped.push(pool[i]);
        }
        const scopedMatches = runPool(scoped);
        if (scopedMatches.length || !q) return scopedMatches;
      }
      return runPool(pool);
    }

    let renderedButtons = [];

    function updateActiveOption(prevIdx, nextIdx, scrollInto) {
      if (prevIdx >= 0 && renderedButtons[prevIdx]) {
        renderedButtons[prevIdx].classList.remove('is-active');
      }
      if (nextIdx >= 0 && renderedButtons[nextIdx]) {
        const nextBtn = renderedButtons[nextIdx];
        nextBtn.classList.add('is-active');
        inputEl.setAttribute('aria-activedescendant', nextBtn.id);
        if (scrollInto && typeof nextBtn.scrollIntoView === 'function') {
          nextBtn.scrollIntoView({ block: 'nearest' });
        }
      } else {
        inputEl.removeAttribute('aria-activedescendant');
      }
    }

    function renderMatches(ignoreInputValue) {
      if (!menuEl || !listEl) return;
      if (typeof ignoreInputValue === 'boolean') ignoreInputMode = ignoreInputValue;
      const normalized = getNormalizedItems();
      currentMatches = filterNormalized(normalized, ignoreInputMode ? '' : inputEl.value, limit, useTabs ? activeTab : 'all');
      listEl.innerHTML = '';
      renderedButtons = [];

      if (!currentMatches.length) {
        const empty = document.createElement('div');
        empty.className = 'tj-combo-empty';
        empty.textContent = options.emptyText || tr('Нажмите Enter, чтобы использовать введённое значение');
        listEl.appendChild(empty);
        highlightIdx = -1;
        inputEl.removeAttribute('aria-activedescendant');
        return;
      }

      if (highlightIdx >= currentMatches.length) highlightIdx = 0;
      if (highlightIdx < 0) inputEl.removeAttribute('aria-activedescendant');

      const currentNorm = String(inputEl.value || '').trim().toUpperCase();
      const frag = typeof document.createDocumentFragment === 'function' ? document.createDocumentFragment() : null;
      const target = frag || listEl;
      for (let idx = 0; idx < currentMatches.length; idx++) {
        const item = currentMatches[idx];
        const opt = document.createElement('button');
        const optId = comboUid + '-opt-' + idx;
        opt.type = 'button';
        opt.id = optId;
        opt.dataset.comboIdx = String(idx);
        opt.className = 'tj-combo-option';
        opt.setAttribute('role', 'option');
        const isSelected = item.upper === currentNorm;
        opt.setAttribute('aria-selected', isSelected ? 'true' : 'false');
        if (idx === highlightIdx) {
          opt.classList.add('is-active');
          inputEl.setAttribute('aria-activedescendant', optId);
        }
        if (isSelected) opt.classList.add('is-selected');

        const symSpan = document.createElement('span');
        symSpan.className = 'tj-combo-symbol';
        symSpan.setAttribute('data-i18n-skip', '');
        symSpan.textContent = item.symbol;
        opt.appendChild(symSpan);

        if (item.groupLabel) {
          const tagSpan = document.createElement('span');
          tagSpan.className = 'tj-combo-group is-' + item.group;
          tagSpan.textContent = item.groupLabel;
          opt.appendChild(tagSpan);
        }

        renderedButtons.push(opt);
        target.appendChild(opt);
      }
      if (frag) listEl.appendChild(frag);
    }

    function chooseValue(value) {
      inputEl.value = value;
      closeAll();
      dispatchValueChange(inputEl);
      inputEl.focus();
    }

    function openMenu(showAll) {
      if (inputEl.disabled) return;
      if (activeMenu && activeMenu.owner === inputEl) {
        renderMatches(Boolean(showAll));
        if (typeof activeMenu.reposition === 'function') activeMenu.reposition();
        return;
      }
      closeAll();

      menuEl = document.createElement('div');
      menuEl.id = listboxId;
      menuEl.className = 'tj-combo-menu';
      if (useTabs) menuEl.classList.add('has-tabs');
      menuEl.setAttribute('role', 'listbox');
      inputEl.setAttribute('aria-expanded', 'true');
      highlightIdx = -1;
      activeTab = 'all';
      tabButtons = [];

      if (useTabs) {
        const tabsBar = document.createElement('div');
        tabsBar.className = 'tj-combo-tabs';
        tabsBar.setAttribute('role', 'tablist');
        COMBO_TABS.forEach(function (tab) {
          const tBtn = document.createElement('button');
          tBtn.type = 'button';
          tBtn.className = 'tj-combo-tab';
          tBtn.dataset.comboTab = tab.id;
          tBtn.setAttribute('role', 'tab');
          tBtn.textContent = tr(tab.label);
          tBtn.addEventListener('mousedown', function (event) {
            event.preventDefault();
          });
          tBtn.addEventListener('click', function () {
            activeTab = tab.id;
            highlightIdx = -1;
            syncTabButtons();
            renderMatches(ignoreInputMode);
            if (listEl) listEl.scrollTop = 0;
            if (typeof activeMenu.reposition === 'function') activeMenu.reposition();
          });
          tabsBar.appendChild(tBtn);
          tabButtons.push(tBtn);
        });
        menuEl.appendChild(tabsBar);
        syncTabButtons();
      }

      listEl = document.createElement('div');
      listEl.className = 'tj-combo-list';
      listEl.addEventListener('mousedown', function (event) {
        if (event.target && typeof event.target.closest === 'function' && event.target.closest('.tj-combo-option')) {
          event.preventDefault();
        }
      });
      listEl.addEventListener('click', function (event) {
        const opt = event.target && typeof event.target.closest === 'function'
          ? event.target.closest('.tj-combo-option[data-combo-idx]')
          : null;
        if (!opt) return;
        const item = currentMatches[Number(opt.dataset.comboIdx)];
        if (item) chooseValue(item.symbol);
      });
      menuEl.appendChild(listEl);

      document.body.appendChild(menuEl);
      renderMatches(Boolean(showAll));

      wrap.classList.add('is-open');
      const reposition = function () {
        positionFloating(menuEl, wrap, {
          matchWidth: true,
          minWidth: options.minWidth || (useTabs ? 300 : 220),
          maxWidth: useTabs ? 420 : 340
        });
      };
      reposition();

      activeMenu = {
        owner: inputEl,
        el: menuEl,
        anchor: wrap,
        focusOnEscape: inputEl,
        reposition: reposition,
        onClose: function () {
          menuEl = null;
          listEl = null;
          tabButtons = [];
          renderedButtons = [];
          currentMatches = [];
          wrap.classList.remove('is-open');
          inputEl.setAttribute('aria-expanded', 'false');
          inputEl.removeAttribute('aria-activedescendant');
        }
      };
    }

    inputEl.addEventListener('click', function () {
      openMenu(false);
    });
    inputEl.addEventListener('input', function () {
      ignoreInputMode = false;
      if (!activeMenu || activeMenu.owner !== inputEl) {
        openMenu(false);
      } else {
        const prevCount = currentMatches.length;
        highlightIdx = 0;
        renderMatches(false);
        if ((currentMatches.length !== prevCount || prevCount < 12) && typeof activeMenu.reposition === 'function') {
          activeMenu.reposition();
        }
      }
    });
    inputEl.addEventListener('keydown', function (event) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        if (!activeMenu || activeMenu.owner !== inputEl) {
          openMenu(false);
          if (currentMatches.length) {
            const prevIdx = highlightIdx;
            highlightIdx = 0;
            updateActiveOption(prevIdx, highlightIdx, true);
          }
        } else if (currentMatches.length) {
          const prevIdx = highlightIdx;
          highlightIdx = (highlightIdx + 1) % currentMatches.length;
          updateActiveOption(prevIdx, highlightIdx, true);
        }
      } else if (event.key === 'ArrowUp') {
        if (activeMenu && activeMenu.owner === inputEl && currentMatches.length) {
          event.preventDefault();
          const prevIdx = highlightIdx;
          highlightIdx = highlightIdx <= 0 ? currentMatches.length - 1 : highlightIdx - 1;
          updateActiveOption(prevIdx, highlightIdx, true);
        }
      } else if (event.key === 'Enter') {
        if (activeMenu && activeMenu.owner === inputEl && highlightIdx >= 0 && currentMatches[highlightIdx]) {
          event.preventDefault();
          chooseValue(currentMatches[highlightIdx].symbol);
        }
      } else if (event.key === 'Tab') {
        if (activeMenu && activeMenu.owner === inputEl) closeAll();
      }
    });
    toggleBtn.addEventListener('click', function () {
      if (activeMenu && activeMenu.owner === inputEl) {
        closeAll();
      } else {
        inputEl.focus();
        openMenu(true);
      }
    });

    inputEl._tjCombo = {
      refresh: function () {
        if (activeMenu && activeMenu.owner === inputEl) renderMatches();
      }
    };
    return inputEl._tjCombo;
  }

  function enhanceSymbolInput(inputEl, getItemsFn) {
    return enhanceComboInput(inputEl, getItemsFn, {
      ariaLabel: tr('Список инструментов'),
      emptyText: tr('Нажмите Enter, чтобы использовать введённый тикер'),
      minWidth: 300,
      limit: 0,
      showTabs: true
    });
  }

  function refresh(root) {
    if (typeof document === 'undefined' || !document.body) return;
    const scope = root || document;
    if (typeof scope.querySelectorAll !== 'function') return;

    Array.prototype.slice.call(scope.querySelectorAll('select:not([data-native-select])')).forEach(function (sel) {
      enhanceSelect(sel);
    });
    Array.prototype.slice.call(scope.querySelectorAll('input[type="date"]')).forEach(function (input) {
      enhanceDateInput(input);
    });
    Array.prototype.slice.call(scope.querySelectorAll('input[type="time"]')).forEach(function (input) {
      enhanceTimeInput(input);
    });
  }

  function syncAll(root) {
    if (typeof document === 'undefined' || !document.body) return;
    const scope = root || document;
    if (typeof scope.querySelectorAll !== 'function') return;

    Array.prototype.slice.call(scope.querySelectorAll('select')).forEach(function (sel) {
      syncSelect(sel);
    });
    Array.prototype.slice.call(scope.querySelectorAll('input[type="date"]')).forEach(function (input) {
      syncDate(input);
    });
    Array.prototype.slice.call(scope.querySelectorAll('input[type="time"]')).forEach(function (input) {
      syncTime(input);
    });
  }

  NS.ui = {
    enhanceSelect: enhanceSelect,
    syncSelect: syncSelect,
    enhanceDateInput: enhanceDateInput,
    syncDate: syncDate,
    enhanceTimeInput: enhanceTimeInput,
    syncTime: syncTime,
    enhanceComboInput: enhanceComboInput,
    enhanceSymbolInput: enhanceSymbolInput,
    refresh: refresh,
    syncAll: syncAll,
    closeAll: closeAll,
    hasOpen: function () { return Boolean(activeMenu); },
    activePopover: function () { return activeMenu ? activeMenu.el : null; }
  };
})();
