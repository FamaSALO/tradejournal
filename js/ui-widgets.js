(function () {
  'use strict';

  const NS = (window.TJ = window.TJ || {});

  function tr(text) {
    return NS.i18n && typeof NS.i18n.t === 'function' ? NS.i18n.t(text) : text;
  }

  function isEnglish() {
    return NS.i18n && typeof NS.i18n.lang === 'function' && NS.i18n.lang() === 'en';
  }

  const CALENDAR_SVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>' +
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

  function closeAll() {
    if (!activeMenu) return;
    const closing = activeMenu;
    activeMenu = null;
    if (typeof closing.onClose === 'function') {
      closing.onClose();
    }
    if (closing.el && closing.el.parentNode) {
      closing.el.parentNode.removeChild(closing.el);
    }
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
        const trigger = activeMenu.focusOnEscape;
        closeAll();
        if (trigger && typeof trigger.focus === 'function') {
          try { trigger.focus(); } catch (err) { /* ignore */ }
        }
      }
    });
    window.addEventListener('resize', function () {
      if (activeMenu && typeof activeMenu.reposition === 'function') {
        activeMenu.reposition();
      }
    });
    window.addEventListener('scroll', function (event) {
      if (!activeMenu) return;
      if (activeMenu.el && event.target && activeMenu.el.contains && activeMenu.el.contains(event.target)) {
        return;
      }
      if (typeof activeMenu.reposition === 'function') {
        activeMenu.reposition();
      }
    }, true);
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
      const minW = Math.max(rect.width, options.minWidth || 0);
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
    api.labelEl.textContent = selected ? selected.textContent : '';
    api.btn.disabled = Boolean(selectEl.disabled);
    api.btn.setAttribute('aria-label', selectEl.getAttribute('aria-label') || api.labelEl.textContent || '');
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
    if (selectEl.id === 'periodSelect') btn.classList.add('tj-select-period');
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

      const menu = document.createElement('div');
      menu.className = 'tj-select-menu';
      menu.setAttribute('role', 'listbox');
      let focusedIdx = Math.max(0, selectEl.selectedIndex);

      const options = Array.from(selectEl.options || []);
      const optionButtons = [];
      options.forEach(function (opt) {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'tj-select-option';
        if (opt.value === selectEl.value) item.classList.add('is-selected');
        if (opt.disabled) item.disabled = true;
        item.setAttribute('role', 'option');
        item.setAttribute('aria-selected', opt.value === selectEl.value ? 'true' : 'false');

        const textSpan = document.createElement('span');
        textSpan.textContent = opt.textContent;
        const checkSpan = document.createElement('span');
        checkSpan.className = 'tj-select-check';
        checkSpan.innerHTML = CHECK_SVG;
        item.appendChild(textSpan);
        item.appendChild(checkSpan);

        item.addEventListener('click', function () {
          if (opt.disabled) return;
          const changed = selectEl.value !== opt.value;
          selectEl.value = opt.value;
          syncSelect(selectEl);
          closeAll();
          btn.focus();
          if (changed) dispatchValueChange(selectEl);
        });
        menu.appendChild(item);
        optionButtons.push(item);
      });

      menu.addEventListener('keydown', function (event) {
        if (!optionButtons.length) return;
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          focusedIdx = (focusedIdx + 1) % optionButtons.length;
          optionButtons[focusedIdx].focus();
        } else if (event.key === 'ArrowUp') {
          event.preventDefault();
          focusedIdx = (focusedIdx - 1 + optionButtons.length) % optionButtons.length;
          optionButtons[focusedIdx].focus();
        } else if (event.key === 'Home') {
          event.preventDefault();
          focusedIdx = 0;
          optionButtons[focusedIdx].focus();
        } else if (event.key === 'End') {
          event.preventDefault();
          focusedIdx = optionButtons.length - 1;
          optionButtons[focusedIdx].focus();
        }
      });

      document.body.appendChild(menu);
      btn.setAttribute('aria-expanded', 'true');
      btn.classList.add('is-open');

      const reposition = function () {
        positionFloating(menu, btn, { matchWidth: true, minWidth: 168 });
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

      if (optionButtons[focusedIdx]) {
        optionButtons[focusedIdx].focus();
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
    const ariaLabel = inputEl.getAttribute('aria-label') || tr('Выбрать дату');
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
    if (inputEl.closest('.period-custom') || inputEl.closest('.compare-custom-ranges') || inputEl.closest('.report-custom-range')) {
      btn.classList.add('tj-date-compact');
    }
    if (inputEl.closest('.exit-row')) {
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
      pop.setAttribute('aria-label', inputEl.getAttribute('aria-label') || tr('Выбор даты'));

      function selectIso(iso) {
        const changed = inputEl.value !== iso;
        inputEl.value = iso;
        syncDate(inputEl);
        closeAll();
        btn.focus();
        if (changed) dispatchValueChange(inputEl);
      }

      function renderCalendar() {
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
          renderCalendar();
        });

        const titleBtn = document.createElement('button');
        titleBtn.type = 'button';
        titleBtn.className = 'tj-cal-title';
        titleBtn.textContent = pickingMonths ? String(viewYear) : (months[viewMonth] + ' ' + viewYear);
        titleBtn.addEventListener('click', function () {
          pickingMonths = !pickingMonths;
          renderCalendar();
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
          renderCalendar();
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
              renderCalendar();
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
     Custom Symbol Combobox
     ============================================================ */

  const GROUP_LABELS = {
    history: 'История',
    binance: 'Binance',
    classic: 'Рынки'
  };

  function filterCatalog(items, query) {
    const q = String(query || '').trim().toUpperCase();
    const list = Array.isArray(items) ? items : [];
    if (!q) return list.slice(0, 80);
    const prefix = [];
    const contains = [];
    list.forEach(function (item) {
      const sym = String(item && item.symbol ? item.symbol : '').toUpperCase();
      if (!sym) return;
      if (sym.startsWith(q)) prefix.push(item);
      else if (sym.includes(q)) contains.push(item);
    });
    return prefix.concat(contains).slice(0, 80);
  }

  function enhanceSymbolInput(inputEl, getItemsFn) {
    if (!inputEl || typeof document === 'undefined' || !document.body) return null;
    if (inputEl._tjCombo) return inputEl._tjCombo;

    bindGlobalListeners();
    inputEl.removeAttribute('list');

    const wrap = document.createElement('div');
    wrap.className = 'tj-combo-wrap';
    inputEl.parentNode.insertBefore(wrap, inputEl);
    wrap.appendChild(inputEl);

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'tj-combo-toggle';
    toggleBtn.tabIndex = -1;
    toggleBtn.setAttribute('aria-label', tr('Список инструментов'));
    toggleBtn.innerHTML = CHEVRON_SVG;
    wrap.appendChild(toggleBtn);

    let highlightIdx = -1;
    let currentMatches = [];
    let menuEl = null;

    function renderMatches() {
      if (!menuEl) return;
      const items = typeof getItemsFn === 'function' ? getItemsFn() : [];
      currentMatches = filterCatalog(items, inputEl.value);
      menuEl.innerHTML = '';

      if (!currentMatches.length) {
        const empty = document.createElement('div');
        empty.className = 'tj-combo-empty';
        empty.textContent = tr('Нажмите Enter, чтобы использовать введённый тикер');
        menuEl.appendChild(empty);
        highlightIdx = -1;
        return;
      }

      if (highlightIdx >= currentMatches.length) highlightIdx = 0;

      currentMatches.forEach(function (item, idx) {
        const opt = document.createElement('button');
        opt.type = 'button';
        opt.className = 'tj-combo-option';
        if (idx === highlightIdx) opt.classList.add('is-active');
        if (item.symbol === String(inputEl.value || '').trim().toUpperCase()) opt.classList.add('is-selected');

        const symSpan = document.createElement('span');
        symSpan.className = 'tj-combo-symbol';
        symSpan.textContent = item.symbol;

        const tagSpan = document.createElement('span');
        tagSpan.className = 'tj-combo-group is-' + (item.group || 'classic');
        tagSpan.textContent = tr(GROUP_LABELS[item.group] || 'Рынки');

        opt.appendChild(symSpan);
        opt.appendChild(tagSpan);
        opt.addEventListener('mousedown', function (event) {
          event.preventDefault();
        });
        opt.addEventListener('click', function () {
          chooseSymbol(item.symbol);
        });
        menuEl.appendChild(opt);
      });
    }

    function chooseSymbol(symbol) {
      inputEl.value = symbol;
      closeAll();
      dispatchValueChange(inputEl);
      inputEl.focus();
    }

    function openMenu(showAll) {
      if (inputEl.disabled) return;
      if (activeMenu && activeMenu.owner === inputEl) {
        renderMatches();
        if (typeof activeMenu.reposition === 'function') activeMenu.reposition();
        return;
      }
      closeAll();

      menuEl = document.createElement('div');
      menuEl.className = 'tj-combo-menu';
      menuEl.setAttribute('role', 'listbox');
      highlightIdx = -1;

      if (showAll) {
        const items = typeof getItemsFn === 'function' ? getItemsFn() : [];
        currentMatches = items.slice(0, 80);
      }

      document.body.appendChild(menuEl);
      if (showAll) {
        const prevVal = inputEl.value;
        inputEl.value = '';
        renderMatches();
        inputEl.value = prevVal;
      } else {
        renderMatches();
      }

      wrap.classList.add('is-open');
      const reposition = function () {
        positionFloating(menuEl, wrap, { matchWidth: true, minWidth: 220 });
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
          wrap.classList.remove('is-open');
        }
      };
    }

    inputEl.addEventListener('click', function () {
      openMenu(false);
    });
    inputEl.addEventListener('input', function () {
      if (!activeMenu || activeMenu.owner !== inputEl) {
        openMenu(false);
      } else {
        highlightIdx = 0;
        renderMatches();
        if (typeof activeMenu.reposition === 'function') activeMenu.reposition();
      }
    });
    inputEl.addEventListener('keydown', function (event) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        if (!activeMenu || activeMenu.owner !== inputEl) {
          openMenu(false);
          highlightIdx = 0;
          renderMatches();
        } else if (currentMatches.length) {
          highlightIdx = (highlightIdx + 1) % currentMatches.length;
          renderMatches();
          const activeEl = menuEl && menuEl.querySelector('.tj-combo-option.is-active');
          if (activeEl && typeof activeEl.scrollIntoView === 'function') activeEl.scrollIntoView({ block: 'nearest' });
        }
      } else if (event.key === 'ArrowUp') {
        if (activeMenu && activeMenu.owner === inputEl && currentMatches.length) {
          event.preventDefault();
          highlightIdx = highlightIdx <= 0 ? currentMatches.length - 1 : highlightIdx - 1;
          renderMatches();
          const activeEl = menuEl && menuEl.querySelector('.tj-combo-option.is-active');
          if (activeEl && typeof activeEl.scrollIntoView === 'function') activeEl.scrollIntoView({ block: 'nearest' });
        }
      } else if (event.key === 'Enter') {
        if (activeMenu && activeMenu.owner === inputEl && highlightIdx >= 0 && currentMatches[highlightIdx]) {
          event.preventDefault();
          chooseSymbol(currentMatches[highlightIdx].symbol);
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

  function refresh(root) {
    if (typeof document === 'undefined' || !document.body) return;
    const scope = root || document;
    if (typeof scope.querySelectorAll !== 'function') return;

    Array.prototype.slice.call(scope.querySelectorAll('select[data-custom-select], .period-wrap select, .report-period-wrap select')).forEach(function (sel) {
      enhanceSelect(sel);
    });
    Array.prototype.slice.call(scope.querySelectorAll('input[type="date"]')).forEach(function (input) {
      enhanceDateInput(input);
    });
  }

  NS.ui = {
    enhanceSelect: enhanceSelect,
    syncSelect: syncSelect,
    enhanceDateInput: enhanceDateInput,
    syncDate: syncDate,
    enhanceSymbolInput: enhanceSymbolInput,
    refresh: refresh,
    closeAll: closeAll,
    hasOpen: function () { return Boolean(activeMenu); }
  };
})();
