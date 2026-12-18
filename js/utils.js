(function () {
  'use strict';
  const NS = (window.TJ = window.TJ || {});

  function language() {
    return NS.i18n && typeof NS.i18n.lang === 'function' ? NS.i18n.lang() : 'ru';
  }

  function isEnglish() {
    return language() === 'en';
  }

  function locale() {
    return isEnglish() ? 'en-US' : 'ru-RU';
  }

  function tr(value) {
    return NS.i18n && typeof NS.i18n.t === 'function' ? NS.i18n.t(value) : value;
  }

  function decimalSep() {
    return isEnglish() ? '.' : ',';
  }

  function fixed(value, digits) {
    return Number(value).toFixed(digits).replace('.', decimalSep());
  }

  let moneyFmtLocale = '';
  let moneyFmt = null;
  let intFmtLocale = '';
  let intFmt = null;

  function moneyFormatter() {
    if (moneyFmtLocale !== locale()) {
      moneyFmtLocale = locale();
      moneyFmt = new Intl.NumberFormat(locale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }
    return moneyFmt;
  }

  function intFormatter() {
    if (intFmtLocale !== locale()) {
      intFmtLocale = locale();
      intFmt = new Intl.NumberFormat(locale(), { maximumFractionDigits: 0 });
    }
    return intFmt;
  }

  const MONTHS_NOM = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
  const MONTHS_GEN = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
  const MONTHS_SHORT = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
  const WEEKDAYS_FULL = ['понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота', 'воскресенье'];
  const WEEKDAYS_SHORT = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'];

  const MONTHS_NOM_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const MONTHS_SHORT_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const WEEKDAYS_FULL_EN = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const WEEKDAYS_SHORT_EN = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

  const MOODS = {
    great: { label: 'Отлично', emoji: '🚀', score: 5, color: '#31e3aa' },
    good: { label: 'Хорошо', emoji: '🙂', score: 4, color: '#7ed9a0' },
    neutral: { label: 'Нейтрально', emoji: '😐', score: 3, color: '#93a3b8' },
    bad: { label: 'Плохо', emoji: '😕', score: 2, color: '#f5b544' },
    awful: { label: 'Ужасно', emoji: '😖', score: 1, color: '#ff6b81' }
  };

  const EMOTIONS = [
    { key: 'calm', label: 'Спокоен', emoji: '😌' },
    { key: 'confident', label: 'Уверен', emoji: '😎' },
    { key: 'neutral', label: 'Нейтрально', emoji: '😐' },
    { key: 'fomo', label: 'FOMO', emoji: '😬' },
    { key: 'fear', label: 'Страх', emoji: '😰' },
    { key: 'greed', label: 'Жадность', emoji: '🤑' },
    { key: 'revenge', label: 'Месть', emoji: '😤' },
    { key: 'boredom', label: 'Скука', emoji: '😑' },
    { key: 'euphoria', label: 'Эйфория', emoji: '🤩' }
  ];

  const SETUPS = [
    'Пробой уровня',
    'Откат к уровню',
    'Ретест',
    'Тренд по старшему ТФ',
    'Контртренд',
    'Новости',
    'Скальпинг',
    'Пин-бар',
    'Двойное дно / вершина'
  ];

  function weekdayLabels() {
    return isEnglish()
      ? ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
      : ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
  }

  // Session boundaries are stored as start times in the account's timezone.
  // The last session wraps around midnight and lasts until the first one.
  const DEFAULT_SESSIONS = [
    { key: 'asia', name: 'Азия', start: '00:00' },
    { key: 'london', name: 'Лондон', start: '09:00' },
    { key: 'newYork', name: 'Нью-Йорк', start: '13:00' },
    { key: 'evening', name: 'Вечер', start: '18:00' }
  ];

  const zoneValidity = new Map();
  const zoneFormatters = new Map();
  let sessionCacheRef = null;
  let sessionCacheKey = '';
  let sessionCache = null;

  function systemTimeZone() {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch (err) {
      return 'UTC';
    }
  }

  function validTimeZone(value) {
    if (!value || typeof value !== 'string') return false;
    const name = value.trim();
    if (!name) return false;
    if (zoneValidity.has(name)) return zoneValidity.get(name);
    let valid;
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: name }).format(new Date());
      valid = true;
    } catch (err) {
      valid = false;
    }
    zoneValidity.set(name, valid);
    return valid;
  }

  function normalizeTimeZone(timeZone) {
    const trimmed = typeof timeZone === 'string' ? timeZone.trim() : '';
    return validTimeZone(trimmed) ? trimmed : systemTimeZone();
  }

  function zoneFormatter(timeZone) {
    const zone = normalizeTimeZone(timeZone);
    if (!zoneFormatters.has(zone)) {
      zoneFormatters.set(zone, new Intl.DateTimeFormat('en-CA', {
        timeZone: zone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23'
      }));
    }
    return zoneFormatters.get(zone);
  }

  function zonedParts(epochMs, timeZone) {
    const parts = zoneFormatter(timeZone).formatToParts(new Date(epochMs));
    const values = {};
    parts.forEach(function (part) {
      if (part.type !== 'literal') values[part.type] = part.value;
    });
    let hour = Number(values.hour);
    if (hour === 24) hour = 0;
    return {
      year: Number(values.year),
      month: Number(values.month),
      day: Number(values.day),
      hour: hour,
      minute: Number(values.minute),
      second: Number(values.second || 0)
    };
  }

  function utcToZoned(iso, timeZone) {
    if (typeof iso !== 'string' || !iso) return null;
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return null;
    const parts = zonedParts(ms, timeZone);
    return {
      date: parts.year + '-' + pad(parts.month) + '-' + pad(parts.day),
      time: pad(parts.hour) + ':' + pad(parts.minute)
    };
  }

  function validDateISO(value) {
    if (typeof value !== 'string') return '';
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
    if (!match) return '';
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return '';
    return match[0].slice(0, 10);
  }

  function validTimeHM(value) {
    if (typeof value !== 'string') return '';
    const match = /^(\d{1,2}):(\d{2})/.exec(value.trim());
    if (!match) return '';
    const hours = Number(match[1]);
    const minutes = Number(match[2]);
    if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return '';
    return pad(hours) + ':' + pad(minutes);
  }

  function normalizeUtc(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return null;
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }

  // Converts a wall-clock date/time in the selected IANA timezone to a UTC
  // instant. Two passes cover DST offsets; a third settles unusual zones.
  function zonedToUtc(dateISO, timeHM, timeZone) {
    const date = validDateISO(dateISO);
    const time = validTimeHM(timeHM);
    if (!date || !time) return null;
    const year = Number(date.slice(0, 4));
    const month = Number(date.slice(5, 7));
    const day = Number(date.slice(8, 10));
    const hours = Number(time.slice(0, 2));
    const minutes = Number(time.slice(3, 5));
    const desired = Date.UTC(year, month - 1, day, hours, minutes, 0, 0);
    let guess = desired;
    let matched = false;
    for (let i = 0; i < 4; i++) {
      const parts = zonedParts(guess, timeZone);
      const actual = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second || 0);
      const diff = desired - actual;
      if (diff === 0) { matched = true; break; }
      guess += diff;
    }
    if (!matched) {
      // Spring DST gap: always resolve forward past the skipped wall-clock hour.
      const parts = zonedParts(guess, timeZone);
      const actual = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second || 0);
      if (actual < desired) guess += desired - actual;
    }
    return new Date(guess).toISOString();
  }

  function validSessionKey(value) {
    return typeof value === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(value);
  }

  let sessionKeySeq = 0;

  function newSessionKey() {
    sessionKeySeq += 1;
    return 'session-' + Date.now().toString(36) + '-' + sessionKeySeq.toString(36);
  }

  function asString(value) {
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    return '';
  }

  function sessionsSignature(source) {
    if (!source.length) return '__DEFAULT__';
    let sig = String(source.length);
    for (let i = 0; i < source.length; i++) {
      const item = source[i];
      if (!item || typeof item !== 'object') {
        sig += '|_';
      } else {
        sig += '|' + String(item.key || '') + '\x1f' + String(item.name || '') + '\x1f' + String(item.start || '');
      }
    }
    return sig;
  }

  function sessionList(sessions) {
    const isArr = Array.isArray(sessions);
    const len = isArr ? Math.min(sessions.length, 24) : 0;
    if (sessionCache && isArr && sessions === sessionCacheRef && len === sessionCache.length) {
      let unchanged = true;
      for (let i = 0; i < len; i++) {
        const raw = sessions[i];
        const cached = sessionCache[i];
        if (!raw || raw.key !== cached.key || raw.name !== cached.name || raw.start !== cached.start) {
          unchanged = false;
          break;
        }
      }
      if (unchanged) return sessionCache;
    }
    const source = isArr ? (sessions.length > 24 ? sessions.slice(0, 24) : sessions) : [];
    const key = sessionsSignature(source);
    if (sessionCache && key === sessionCacheKey) {
      if (isArr && len === sessionCache.length) sessionCacheRef = sessions;
      return sessionCache;
    }
    const seenKeys = new Set();
    const list = [];
    source.forEach(function (item, index) {
      if (!item || typeof item !== 'object') return;
      const definition = DEFAULT_SESSIONS.find(function (session) { return session.key === item.key; });
      let itemKey = asString(item.key).trim();
      if (!validSessionKey(itemKey) || seenKeys.has(itemKey)) {
        itemKey = 'session-' + (index + 1);
        while (seenKeys.has(itemKey)) itemKey += '-x';
      }
      const name = asString(item.name).trim().slice(0, 24) || (definition ? definition.name : '');
      const start = validTimeHM(item.start) || (definition ? definition.start : '');
      if (!name || !start) return;
      seenKeys.add(itemKey);
      list.push({ key: itemKey, name: name, start: start });
    });
    if (!list.length) {
      DEFAULT_SESSIONS.forEach(function (session) {
        list.push({ key: session.key, name: session.name, start: session.start });
      });
    }
    list.sort(function (a, b) {
      return a.start.localeCompare(b.start) || a.key.localeCompare(b.key);
    });
    sessionCacheRef = isArr && len === list.length ? sessions : null;
    sessionCacheKey = key;
    sessionCache = list;
    return list;
  }

  function normalizeSessions(sessions) {
    return sessionList(sessions).map(function (session) {
      return { key: session.key, name: session.name, start: session.start };
    });
  }

  function sessionStartMinutes(session) {
    return Number(session.start.slice(0, 2)) * 60 + Number(session.start.slice(3, 5));
  }

  function sessionInfo(time, sessions) {
    if (!time || typeof time !== 'string') return null;
    const value = validTimeHM(time);
    if (!value) return null;
    const minutes = Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
    const list = sessionList(sessions);
    let current = list[list.length - 1];
    list.forEach(function (session) {
      if (minutes >= sessionStartMinutes(session)) current = session;
    });
    return {
      key: current.key,
      name: current.name,
      start: current.start,
      label: sessionLabel(current.name)
    };
  }

  function sessionOf(time, sessions) {
    const info = sessionInfo(time, sessions);
    return info ? info.label : tr('Без времени');
  }

  function sessionNames(sessions) {
    return sessionList(sessions).map(function (session) { return sessionLabel(session.name); });
  }

  function timeZoneOffsetLabel(timeZone, date) {
    const zone = normalizeTimeZone(timeZone);
    const moment = date && typeof date.getTime === 'function' && Number.isFinite(date.getTime()) ? date : new Date();
    const parts = zonedParts(moment.getTime(), zone);
    const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second || 0);
    const minutes = Math.round((asUtc - moment.getTime()) / 60000);
    const sign = minutes < 0 ? '-' : '+';
    const abs = Math.abs(minutes);
    return 'UTC' + sign + pad(Math.floor(abs / 60)) + ':' + pad(abs % 60);
  }

  function symbol() {
    return (NS.config && NS.config.currency) || '$';
  }

  function escapeHtml(value) {
    return String(value === null || value === undefined ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function parseNum(value) {
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value !== 'string') return null;
    const cleaned = value.trim().replace(/\s|'/g, '').replace(',', '.');
    if (!cleaned) return null;
    const num = Number(cleaned);
    return Number.isFinite(num) ? num : null;
  }

  function money(value, opts) {
    opts = opts || {};
    const num = parseNum(value);
    if (num === null) return '—';
    let sign = '';
    if (num < 0) sign = '−';
    else if (opts.sign && Math.abs(num) > 0.0000001) sign = '+';
    const body = opts.compact ? compactBody(Math.abs(num)) : moneyFormatter().format(Math.abs(num));
    return sign + symbol() + body;
  }

  function compactBody(abs) {
    if (abs >= 1e9) return trim(abs / 1e9) + 'B';
    if (abs >= 1e6) return trim(abs / 1e6) + 'M';
    if (abs >= 100000) return Math.round(abs / 1000) + 'k';
    if (abs >= 1000) return trim(abs / 1000) + 'k';
    return intFormatter().format(Math.round(abs));
  }

  function compactMoney(value, opts) {
    opts = opts || {};
    const num = parseNum(value);
    if (num === null) return '—';
    const sign = num < 0 ? '−' : (opts.sign && Math.abs(num) > 0.0000001 ? '+' : '');
    return sign + symbol() + compactBody(Math.abs(num));
  }

  function trim(num) {
    return Number(num.toFixed(1)).toString().replace('.', decimalSep());
  }

  function percent(value, digits) {
    const num = parseNum(value);
    if (num === null) return '—';
    const d = digits === undefined ? 1 : digits;
    return fixed(num, d).replace('-', '−') + '%';
  }

  function rfmt(value, opts) {
    opts = opts || {};
    const num = parseNum(value);
    if (num === null) return '—';
    const sign = num > 0 && opts.sign ? '+' : (num < 0 ? '−' : '');
    return sign + fixed(Math.abs(num), 2) + 'R';
  }

  function price(value) {
    const num = parseNum(value);
    if (num === null) return '—';
    const abs = Math.abs(num);
    let digits = 2;
    if (abs === 0) digits = 2;
    else if (abs < 0.01) digits = 8;
    else if (abs < 1) digits = 6;
    else if (abs < 10) digits = 5;
    const rounded = Number(num.toFixed(digits));
    return new Intl.NumberFormat(locale(), { minimumFractionDigits: 2, maximumFractionDigits: digits }).format(rounded);
  }

  function qty(value) {
    const num = parseNum(value);
    if (num === null) return '—';
    const abs = Math.abs(num);
    const maxDigits = abs > 0 && abs < 1 ? 8 : 4;
    return new Intl.NumberFormat(locale(), { maximumFractionDigits: maxDigits }).format(num);
  }

  function pad(n) { return n < 10 ? '0' + n : String(n); }

  function isoOf(date) {
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
  }

  function todayISO(timeZone) {
    if (timeZone) {
      const zoned = utcToZoned(new Date().toISOString(), timeZone);
      if (zoned) return zoned.date;
    }
    return isoOf(new Date());
  }

  function parseISO(iso) {
    if (!iso || typeof iso !== 'string') return null;
    const parts = iso.slice(0, 10).split('-').map(Number);
    if (parts.length !== 3 || parts.some(isNaN)) return null;
    return new Date(parts[0], parts[1] - 1, parts[2]);
  }

  function addDaysISO(iso, days) {
    if (!iso || typeof iso !== 'string') return iso;
    const parts = iso.slice(0, 10).split('-').map(Number);
    if (parts.length !== 3 || parts.some(isNaN)) return iso;
    const utc = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + (Number(days) || 0)));
    return utc.getUTCFullYear() + '-' + pad(utc.getUTCMonth() + 1) + '-' + pad(utc.getUTCDate());
  }

  function formatDate(iso, mode) {
    const d = parseISO(iso);
    if (!d) return '—';
    const day = d.getDate();
    const month = d.getMonth();
    const year = d.getFullYear();
    const weekdayIndex = (d.getDay() + 6) % 7;
    if (isEnglish()) {
      if (mode === 'short') return pad(month + 1) + '/' + pad(day);
      if (mode === 'med') return MONTHS_SHORT_EN[month] + ' ' + day;
      if (mode === 'full') return WEEKDAYS_SHORT_EN[weekdayIndex] + ', ' + MONTHS_SHORT_EN[month] + ' ' + day + ', ' + year;
      if (mode === 'weekday') return WEEKDAYS_SHORT_EN[weekdayIndex];
      if (mode === 'weekday-full') return WEEKDAYS_FULL_EN[weekdayIndex];
      if (mode === 'month') return MONTHS_NOM_EN[month] + ' ' + year;
      return MONTHS_NOM_EN[month] + ' ' + day + ', ' + year;
    }
    if (mode === 'short') return pad(day) + '.' + pad(month + 1);
    if (mode === 'med') return day + ' ' + MONTHS_SHORT[month];
    if (mode === 'full') return day + ' ' + MONTHS_GEN[month] + ' ' + year + ', ' + WEEKDAYS_SHORT[weekdayIndex];
    if (mode === 'weekday') return WEEKDAYS_SHORT[weekdayIndex];
    if (mode === 'weekday-full') return WEEKDAYS_FULL[weekdayIndex];
    if (mode === 'month') return MONTHS_NOM[month] + ' ' + year;
    return day + ' ' + MONTHS_GEN[month] + ' ' + year;
  }

  function weekdayIndex(iso) {
    const d = parseISO(iso);
    if (!d) return 0;
    return (d.getDay() + 6) % 7;
  }

  function monthTitle(year, month) {
    return (isEnglish() ? MONTHS_NOM_EN[month] : MONTHS_NOM[month]) + ' ' + year;
  }

  function capitalize(str) {
    return str ? str.charAt(0).toUpperCase() + str.slice(1) : str;
  }

  function nowTime(timeZone) {
    if (timeZone) {
      const zoned = utcToZoned(new Date().toISOString(), timeZone);
      if (zoned) return zoned.time;
    }
    const d = new Date();
    return pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function uid() {
    try {
      if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID();
    } catch (err) { /* ignore */ }
    return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 9);
  }

  function plural(n, forms) {
    if (isEnglish()) {
      const one = tr(forms[0]);
      const many = tr(forms[2]);
      return Math.abs(n) === 1 ? one : many;
    }
    const abs = Math.abs(n) % 100;
    const last = abs % 10;
    if (abs > 10 && abs < 20) return forms[2];
    if (last > 1 && last < 5) return forms[1];
    if (last === 1) return forms[0];
    return forms[2];
  }

  function emotionMeta(key) {
    const base = EMOTIONS.find(function (e) { return e.key === key; }) || { key: key || '', label: key || '—', emoji: '•' };
    return { key: base.key, label: tr(base.label), emoji: base.emoji };
  }

  function moodMeta(key) {
    const base = typeof key === 'string' && Object.prototype.hasOwnProperty.call(MOODS, key) ? MOODS[key] : MOODS.neutral;
    return Object.assign({}, base, { label: tr(base.label) });
  }

  function sessionLabel(name) {
    if (!isEnglish()) return name;
    const preset = DEFAULT_SESSIONS.some(function (session) { return session.name === name; });
    return preset ? tr(name) : name;
  }

  function sum(list, fn) {
    return (list || []).reduce(function (acc, item) {
      const v = fn ? fn(item) : item;
      return acc + (Number.isFinite(v) ? v : 0);
    }, 0);
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function debounce(fn, wait) {
    let timer = null;
    return function () {
      const args = arguments;
      const ctx = this;
      clearTimeout(timer);
      timer = setTimeout(function () { fn.apply(ctx, args); }, wait);
    };
  }

  function saveWebBlob(filename, blob) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function download(filename, content, mime) {
    const desktop = window.tradeJournalDesktop;
    if (desktop && typeof desktop.saveDownload === 'function') {
      return Promise.resolve().then(function () {
        return desktop.saveDownload(filename, String(content), mime || '');
      }).then(function (result) {
        return {
          ok: !!(result && result.ok !== false),
          canceled: !!(result && result.canceled),
          path: result && result.path ? result.path : null
        };
      }, function (err) {
        const message = err && err.message ? tr(err.message) : tr('Не удалось сохранить файл.');
        window.dispatchEvent(new CustomEvent('tj:download-error', { detail: message }));
        return { ok: false, canceled: false, error: message };
      });
    }

    saveWebBlob(filename, new Blob([content], { type: mime || 'text/plain;charset=utf-8' }));
    return Promise.resolve({ ok: true, canceled: false });
  }

  function bytesToBase64(bytes) {
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < data.length; i += chunk) {
      binary += String.fromCharCode.apply(null, data.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  function downloadBytes(filename, bytes, mime) {
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const desktop = window.tradeJournalDesktop;
    if (desktop && typeof desktop.saveDownloadBytesStream === 'function') {
      return Promise.resolve().then(function () {
        return desktop.saveDownloadBytesStream(filename, data);
      }).then(function (result) {
        return {
          ok: !!(result && result.ok !== false),
          canceled: !!(result && result.canceled),
          path: result && result.path ? result.path : null
        };
      }, function (err) {
        const message = err && err.message ? tr(err.message) : tr('Не удалось сохранить файл.');
        window.dispatchEvent(new CustomEvent('tj:download-error', { detail: message }));
        return { ok: false, canceled: false, error: message };
      });
    }
    if (desktop && typeof desktop.saveDownloadBytes === 'function') {
      let encoded;
      try {
        encoded = bytesToBase64(data);
      } catch (err) {
        const message = tr('Не удалось подготовить файл для сохранения.');
        window.dispatchEvent(new CustomEvent('tj:download-error', { detail: message }));
        return Promise.resolve({ ok: false, canceled: false, error: message });
      }
      return Promise.resolve().then(function () {
        return desktop.saveDownloadBytes(filename, encoded, mime || '');
      }).then(function (result) {
        return {
          ok: !!(result && result.ok !== false),
          canceled: !!(result && result.canceled),
          path: result && result.path ? result.path : null
        };
      }, function (err) {
        const message = err && err.message ? tr(err.message) : tr('Не удалось сохранить файл.');
        window.dispatchEvent(new CustomEvent('tj:download-error', { detail: message }));
        return { ok: false, canceled: false, error: message };
      });
    }
    saveWebBlob(filename, new Blob([data], { type: mime || 'application/octet-stream' }));
    return Promise.resolve({ ok: true, canceled: false });
  }

  function bytes(value) {
    if (!Number.isFinite(value)) return '—';
    if (value >= 1024 * 1024) return fixed(value / (1024 * 1024), 2) + (isEnglish() ? ' MB' : ' МБ');
    if (value >= 1024) return Math.round(value / 1024) + (isEnglish() ? ' KB' : ' КБ');
    return Math.round(value) + (isEnglish() ? ' B' : ' Б');
  }

  const BACKUP_REMIND_MS = 7 * 24 * 60 * 60 * 1000;

  function shouldRemindBackup(meta, nowMs, tradesCount) {
    const count = Number(tradesCount);
    if (!Number.isFinite(count) || count <= 0) return false;
    const now = Number.isFinite(nowMs) ? nowMs : Date.now();
    const remindLater = Date.parse(meta && meta.remindLaterUntil);
    if (Number.isFinite(remindLater) && remindLater > now) return false;
    const lastExport = Date.parse(meta && meta.lastExportAt);
    if (!Number.isFinite(lastExport)) return true;
    return now - lastExport >= BACKUP_REMIND_MS;
  }

  function shouldRequestPersistentStorage(meta, supported, persisted) {
    if (!supported) return false;
    if (meta && meta.persistAsked) return false;
    return persisted === false;
  }

  function truncate(str, length) {
    const text = String(str || '');
    return text.length > length ? text.slice(0, length - 1).trim() + '…' : text;
  }

  NS.utils = {
    asString: asString,
    escapeHtml: escapeHtml,
    locale: locale,
    parseNum: parseNum,
    money: money,
    compactMoney: compactMoney,
    percent: percent,
    rfmt: rfmt,
    price: price,
    qty: qty,
    todayISO: todayISO,
    isoOf: isoOf,
    parseISO: parseISO,
    addDaysISO: addDaysISO,
    formatDate: formatDate,
    weekdayIndex: weekdayIndex,
    weekdayLabels: weekdayLabels,
    monthTitle: monthTitle,
    capitalize: capitalize,
    nowTime: nowTime,
    uid: uid,
    plural: plural,
    sessionOf: sessionOf,
    sessionInfo: sessionInfo,
    sessionNames: sessionNames,
    normalizeSessions: normalizeSessions,
    newSessionKey: newSessionKey,
    timeZoneOffsetLabel: timeZoneOffsetLabel,
    systemTimeZone: systemTimeZone,
    validTimeZone: validTimeZone,
    validDateISO: validDateISO,
    validTimeHM: validTimeHM,
    normalizeUtc: normalizeUtc,
    utcToZoned: utcToZoned,
    zonedToUtc: zonedToUtc,
    emotionMeta: emotionMeta,
    moodMeta: moodMeta,
    sum: sum,
    clamp: clamp,
    debounce: debounce,
    download: download,
    downloadBytes: downloadBytes,
    bytesToBase64: bytesToBase64,
    bytes: bytes,
    shouldRemindBackup: shouldRemindBackup,
    shouldRequestPersistentStorage: shouldRequestPersistentStorage,
    BACKUP_REMIND_MS: BACKUP_REMIND_MS,
    truncate: truncate
  };

  NS.MOODS = MOODS;
  NS.EMOTIONS = EMOTIONS;
  NS.SETUPS = SETUPS;
  Object.defineProperty(NS, 'WEEKDAY_LABELS', {
    enumerable: true,
    configurable: true,
    get: weekdayLabels
  });
  NS.DEFAULT_SESSIONS = DEFAULT_SESSIONS;
  NS.config = { currency: '$' };
})();
