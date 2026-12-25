import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTradeJournal } from './helpers/load-tj.mjs';
import { fakeDocument } from './helpers/fake-dom.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadI18n(language) {
  const document = fakeDocument();
  const storage = {
    values: new Map(),
    getItem: function (key) { return this.values.has(key) ? this.values.get(key) : null; },
    setItem: function (key, value) { this.values.set(key, String(value)); },
    removeItem: function (key) { this.values.delete(key); }
  };
  if (language === 'en') {
    storage.setItem('tradejournal.preferences.v1', JSON.stringify({ lang: 'en' }));
  }
  const loaded = loadTradeJournal(
    ['js/preferences.js', 'js/i18n-en.js', 'js/i18n.js'],
    {
      globals: {
        document: document,
        NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 }
      },
      storage: storage
    }
  );
  return loaded;
}

const dictionary = loadTradeJournal(['js/i18n-en.js']).sandbox.TJ_I18N_EN;

test('English dictionary is complete and contains no untranslated interface text', function () {
  const keys = Object.keys(dictionary);
  assert.ok(keys.length >= 800, 'expected at least 800 entries, got ' + keys.length);
  keys.forEach(function (key) {
    assert.match(key, /[А-Яа-яЁё]/, 'source key must contain Cyrillic: ' + key);
    assert.equal(typeof dictionary[key], 'string');
    assert.ok(dictionary[key].trim().length > 0, 'empty translation for: ' + key);
    assert.doesNotMatch(dictionary[key], /[А-Яа-яЁё]/, 'translation still contains Cyrillic: ' + key);
  });
});

test('critical interface strings are translated', function () {
  const expected = {
    'Настройки': 'Settings',
    'Сделки': 'Trades',
    'Обзор': 'Overview',
    'Календарь': 'Calendar',
    'Аналитика': 'Analytics',
    'Журнал': 'Journal',
    'Калькулятор': 'Calculator',
    'Светлая': 'Light',
    'Тёмная': 'Dark',
    'Язык интерфейса': 'Interface language',
    'Тема оформления': 'Interface theme',
    'Сбросить оформление': 'Reset appearance',
    'Редактировать сделку': 'Edit trade',
    'Сохранить сделку': 'Save trade',
    'Сохранить изменения': 'Save changes',
    'Удалить сделку?': 'Delete trade?',
    'Закрыта': 'Closed',
    'Количество выхода': 'Exit quantity',
    'Вход': 'Entry',
    'вход': 'entry',
    'Загрузить': 'Upload',
    'Скриншот графика': 'Chart screenshot',
    'Вт': 'Tue',
    'Обновить': 'Update',
    'Расчёт': 'Calculation',
    'от пика счёта': 'from account peak',
    'Транзакция IndexedDB отменена.': 'IndexedDB transaction aborted.'
  };
  Object.keys(expected).forEach(function (key) {
    assert.equal(dictionary[key], expected[key]);
  });
});

test('default language stays Russian', function () {
  const { TJ } = loadI18n();
  assert.equal(TJ.i18n.lang(), 'ru');
  assert.equal(TJ.i18n.locale(), 'ru-RU');
  assert.equal(TJ.i18n.t('Настройки'), 'Настройки');
  assert.equal(TJ.i18n.t('Сделки 79'), 'Сделки 79');
});

test('English mode translates exact strings, phrases and whitespace', function () {
  const { TJ } = loadI18n('en');
  assert.equal(TJ.i18n.lang(), 'en');
  assert.equal(TJ.i18n.locale(), 'en-US');
  assert.equal(TJ.i18n.t('Настройки'), 'Settings');
  assert.equal(TJ.i18n.t('  Настройки  '), '  Settings  ');
  assert.equal(TJ.i18n.t('Сделки 79'), 'Trades 79');
  assert.equal(TJ.i18n.t('Все сделки →'), 'All trades →');
  assert.equal(TJ.i18n.t(''), '');
  assert.equal(TJ.i18n.t(null), '');
});

test('English mode does not translate unknown text or partial words', function () {
  const { TJ } = loadI18n('en');
  assert.equal(TJ.i18n.t('Неизвестная строка'), 'Неизвестная строка');
  assert.equal(TJ.i18n.t('Сделкинг'), 'Сделкинг');
});

test('every Russian interface string in index.html has an English translation', function () {
  const { TJ } = loadI18n('en');
  const html = readFileSync(path.join(ROOT, 'index.html'), 'utf8')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ');
  const CYRILLIC = /[А-Яа-яЁё]/;
  const keys = Object.keys(dictionary).sort(function (a, b) { return b.length - a.length; });

  function covered(text) {
    if (dictionary[text]) return true;
    let index = 0;
    while (index < text.length) {
      if (!CYRILLIC.test(text.charAt(index))) {
        index++;
        continue;
      }
      const key = keys.find(function (candidate) { return text.startsWith(candidate, index); });
      if (!key) return false;
      index += key.length;
    }
    return true;
  }

  const samples = [];
  let depth = 0;
  let buffer = '';
  html.split(/(<[^>]+>)/).forEach(function (token) {
    if (token.charAt(0) === '<') {
      if (buffer.trim()) samples.push(buffer.replace(/\s+/g, ' ').trim());
      buffer = '';
      const name = (token.match(/^<\/?([a-zA-Z0-9-]+)/) || [])[1] || '';
      if (/^(textarea|pre|code)$/i.test(name)) depth += token.charAt(1) === '/' ? -1 : 1;
      return;
    }
    if (depth <= 0) buffer += ' ' + token;
  });
  if (buffer.trim()) samples.push(buffer.replace(/\s+/g, ' ').trim());

  const missing = samples.filter(function (text) {
    return CYRILLIC.test(text) && !covered(text);
  });
  assert.deepEqual(missing, [], 'untranslated interface strings: ' + JSON.stringify(missing));

  const untranslatedAttrs = [];
  for (const attrMatch of html.matchAll(/\b(?:aria-label|title|placeholder)="([^"]*?[А-Яа-яЁё][^"]*?)"/g)) {
    const out = TJ.i18n.t(attrMatch[1]);
    if (CYRILLIC.test(out)) untranslatedAttrs.push(attrMatch[1] + ' -> ' + out);
  }
  assert.deepEqual(untranslatedAttrs, [], 'untranslated attributes: ' + JSON.stringify(untranslatedAttrs));
});

test('switching language persists the preference', function () {
  const { TJ, storage } = loadI18n();
  assert.equal(TJ.i18n.setLanguage('en', { reload: false }), 'en');
  assert.equal(TJ.i18n.lang(), 'en');
  assert.equal(TJ.i18n.t('Настройки'), 'Settings');
  assert.equal(JSON.parse(storage.getItem('tradejournal.preferences.v1')).lang, 'en');

  assert.equal(TJ.i18n.setLanguage('ru', { reload: false }), 'ru');
  assert.equal(TJ.i18n.t('Настройки'), 'Настройки');
  assert.equal(JSON.parse(storage.getItem('tradejournal.preferences.v1')).lang, 'ru');
});

test('all T()/tr() message keys in JS modules exist and contain no Cyrillic after translation', function () {
  const { TJ } = loadI18n('en');
  const files = readdirSync(path.join(ROOT, 'js'))
    .filter(function (name) { return name.endsWith('.js') && name !== 'i18n-en.js'; })
    .sort()
    .map(function (name) { return 'js/' + name; });
  const missing = [];
  const untranslated = [];
  files.forEach(function (file) {
    const src = readFileSync(path.join(ROOT, file), 'utf8');
    const re = /\b(?:T|tr)\(\s*(['"])((?:\\.|(?!\1).)*[А-Яа-яЁё](?:\\.|(?!\1).)*)\1\s*\)/g;
    let match;
    while ((match = re.exec(src))) {
      const key = match[2];
      if (!Object.prototype.hasOwnProperty.call(dictionary, key)) missing.push(file + ': ' + key);
      const translated = TJ.i18n.t(key);
      if (/[А-Яа-яЁё]/.test(translated)) untranslated.push(file + ': ' + key + ' -> ' + translated);
    }
  });
  assert.deepEqual(missing, [], 'missing dictionary keys: ' + JSON.stringify(missing));
  assert.deepEqual(untranslated, [], 'untranslated keys: ' + JSON.stringify(untranslated));
});

test('utils, csv, zip and desktop-bridge return English messages in EN mode', async function () {
  const document = fakeDocument();
  const storage = {
    values: new Map([['tradejournal.preferences.v1', JSON.stringify({ lang: 'en' })]]),
    getItem: function (key) { return this.values.has(key) ? this.values.get(key) : null; },
    setItem: function (key, value) { this.values.set(key, String(value)); },
    removeItem: function (key) { this.values.delete(key); }
  };
  let nextInvokeError = 'Не удалось прочитать файл журнала: Permission denied';
  const { TJ, sandbox } = loadTradeJournal(
    ['js/preferences.js', 'js/i18n-en.js', 'js/i18n.js', 'js/utils.js', 'js/desktop-bridge.js', 'js/csv.js', 'js/zip.js'],
    {
      globals: {
        document: document,
        NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 },
        __TAURI__: {
          core: {
            invoke: function () { return Promise.reject(new Error(nextInvokeError)); }
          }
        }
      },
      storage: storage
    }
  );

  assert.deepEqual(Array.from(TJ.utils.weekdayLabels()), ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
  assert.match(TJ.utils.bytes(2048), /KB$/);

  const emptyCsv = TJ.csv.analyze('', []);
  assert.ok(emptyCsv.errors.length > 0);
  assert.doesNotMatch(emptyCsv.errors.join(' '), /[А-Яа-яЁё]/);

  const badRows = TJ.csv.analyze('date;symbol;side;entry;qty\n2026-01-10;;long;100;1\nbad-date;AAPL;flat;0;-5', []);
  assert.ok(badRows.errors.length > 0);
  assert.doesNotMatch(badRows.errors.join(' '), /[А-Яа-яЁё]/);

  await assert.rejects(
    function () { return TJ.zip.readJournal(new Uint8Array([1, 2, 3, 4]).buffer); },
    function (err) {
      assert.ok(err && err.message);
      assert.doesNotMatch(err.message, /[А-Яа-яЁё]/);
      return true;
    }
  );

  await assert.rejects(
    function () { return sandbox.tradeJournalDesktop.load(); },
    function (err) {
      assert.match(err.message, /Failed to read journal file: Permission denied/);
      assert.doesNotMatch(err.message, /[А-Яа-яЁё]/);
      return true;
    }
  );

  nextInvokeError = 'Файл journal-bad.json повреждён. Очистка отменена, чтобы не удалить нужные скриншоты.';
  await assert.rejects(
    function () { return sandbox.tradeJournalDesktop.storageHealth(); },
    function (err) {
      assert.match(err.message, /journal-bad\.json is corrupted/);
      assert.doesNotMatch(err.message, /[А-Яа-яЁё]/);
      return true;
    }
  );
});

test('FIX-17: EN sessionOf fallback, textarea placeholder translation, trimmed validColor, blobstore EN errors, and fixed dictionary entries', async function () {
  const { TJ } = loadI18n('en');
  assert.equal(dictionary['От него считается R'], 'Used to calculate R');
  assert.equal(dictionary['Оставить демо'], 'Keep demo');
  assert.equal(dictionary['Скриншот ещё сохраняется, подождите пару секунд.'], 'The screenshot is still saving, wait a couple of seconds.');
  assert.equal(dictionary['Оценка браузера:'], 'Browser estimate:');

  // validColor trims surrounding spaces
  const norm = TJ.prefs.normalize({ accent: ' #AABBCC ', bg: ' #112233 ', panel: ' #445566 ' });
  assert.equal(norm.accent, '#aabbcc');
  assert.equal(norm.bg, '#112233');
  assert.equal(norm.panel, '#445566');

  // translateDom translates attributes on dynamically added <textarea>, while preserving its text content
  const attrs = new Map([['placeholder', 'Опишите день, эмоции и выводы']]);
  const textNode = { nodeType: 3, nodeValue: 'Настройки', parentElement: null };
  const textarea = {
    nodeType: 1,
    tagName: 'TEXTAREA',
    closest: function (sel) {
      if (sel.indexOf('textarea') !== -1) return this;
      return null;
    },
    hasAttribute: function (n) { return attrs.has(n); },
    getAttribute: function (n) { return attrs.get(n); },
    setAttribute: function (n, v) { attrs.set(n, v); }
  };
  textNode.parentElement = textarea;
  TJ.i18n.translateDom(textarea);
  assert.equal(attrs.get('placeholder'), 'Describe the day, emotions and conclusions');
  assert.equal(textNode.nodeValue, 'Настройки');

  // U.sessionOf fallback & blobstore errors are localized in EN
  const doc = fakeDocument();
  const storage = {
    values: new Map([['tradejournal.preferences.v1', JSON.stringify({ lang: 'en' })]]),
    getItem: function (k) { return this.values.has(k) ? this.values.get(k) : null; },
    setItem: function (k, v) { this.values.set(k, String(v)); },
    removeItem: function (k) { this.values.delete(k); }
  };
  const loaded = loadTradeJournal(['js/preferences.js', 'js/i18n-en.js', 'js/i18n.js', 'js/utils.js', 'js/blobstore.js'], {
    globals: { document: doc, NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 } },
    storage: storage
  });
  assert.equal(loaded.TJ.utils.sessionOf('', []), 'No time');
  assert.throws(function () {
    loaded.TJ.blobStore.createStore(null);
  }, function (err) {
    assert.doesNotMatch(err.message, /[А-Яа-яЁё]/);
    return true;
  });
});

test('M-16 & L-07: Upscale, store, and Rust IPC error messages translate cleanly to English without Cyrillic fragments', async function () {
  const doc = fakeDocument();
  const storage = {
    values: new Map([['tradejournal.preferences.v1', JSON.stringify({ lang: 'en' })]]),
    getItem: function (k) { return this.values.has(k) ? this.values.get(k) : null; },
    setItem: function (k, v) { this.values.set(k, String(v)); },
    removeItem: function (k) { this.values.delete(k); }
  };
  let nextInvokeError = 'Upscale вернул ошибку HTTP 502.';
  const { TJ, sandbox } = loadTradeJournal(
    ['js/preferences.js', 'js/i18n-en.js', 'js/i18n.js', 'js/desktop-bridge.js'],
    {
      globals: {
        document: doc,
        NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 },
        __TAURI__: {
          core: {
            invoke: function () { return Promise.reject(new Error(nextInvokeError)); }
          }
        }
      },
      storage: storage
    }
  );

  // L-07 dictionary fixes
  assert.match(dictionary['. Очистка данных сайта удалит журнал — держите резервную копию. Глубокая проверка неиспользуемых скриншотов доступна в Windows-приложении.'], /in the desktop app\.$/);
  assert.match(dictionary['. Сделки вне плана заметно ухудшают результат — начните с чек-листа перед входом.'], /^\. Trades outside/);
  assert.equal(dictionary['копий. Остальные лежат в папке backups.'], 'copies. The rest are in the backups folder.');
  assert.equal(dictionary['файла'], 'files');

  // M-16 JS user-facing error strings & colon-prefix dictionary entries
  [
    'Интеграция Upscale доступна только в настольном приложении.',
    'Счёт TradeJournal не найден.',
    'Достигнут лимит счетов (50).',
    'Сделка ещё сохраняется, подождите секунду.',
    'Не удалось прочитать данные',
    'Не удалось прочитать ответ сервера обновлений:',
    'Не удалось прочитать ответ Upscale:',
    'Не удалось прочитать ключ Upscale:'
  ].forEach(function (msg) {
    const out = TJ.i18n.t(msg);
    assert.notEqual(out, msg, 'expected translation for: ' + msg);
    assert.doesNotMatch(out, /[А-Яа-яЁё]/, 'half-translated string: ' + out);
  });

  // M-16 Rust IPC messages from lib.rs & upscale.rs
  const rustMessages = [
    'Файл не является обычным файлом.',
    'Файл превышает допустимый размер (104857600 байт).',
    'Файл не является корректным UTF-8.',
    'Резервная копия не найдена или повреждена.',
    'Предыдущая версия журнала не найдена.',
    'Не удалось определить папку данных приложения: Access denied',
    'Некорректный формат latest.json: expected value',
    'В манифесте указана некорректная версия.',
    'Не удалось сравнить версии приложения.',
    'Ответ сервера обновлений слишком большой (лимит 65536 байт).',
    'Не удалось запустить проверку обновлений: spawn failed',
    'Сервер обновлений вернул код exit code 22',
    'Сбой фоновой проверки обновлений: join error',
    'Разрешены только ссылки на страницу релизов TradeJournal на GitHub.',
    'Не удалось открыть страницу релиза: process failed',
    'Некорректный идентификатор Upscale.',
    'Неизвестный запрос Upscale.',
    'Некорректный ответ Upscale.',
    'Upscale вернул некорректный JSON.',
    'Upscale вернул ошибку HTTP 502.',
    'Некорректный формат API-ключа Upscale.',
    'Не удалось запустить запрос к Upscale: curl missing',
    'Не удалось передать параметры запроса к Upscale.',
    'Не удалось завершить запрос к Upscale: broken pipe',
    'Ответ Upscale слишком большой.',
    'Не удалось подключиться к Upscale.',
    'Не удалось подключиться к Upscale: Could not resolve host',
    'Ответ Upscale не является UTF-8.',
    'Не удалось сохранить ключ Upscale: disk full',
    'Ключ Upscale повреждён.',
    'Не удалось удалить ключ Upscale: locked',
    'Ключ слишком длинный.',
    'Ключ повреждён.',
    'Не удалось расшифровать ключ Upscale.',
    'Некорректный идентификатор счёта.',
    'Сбой фоновой операции: panic'
  ];

  rustMessages.forEach(function (msg) {
    const out = sandbox.tradeJournalDesktop.translateMessage(msg);
    assert.notEqual(out, msg, 'expected desktop translation for: ' + msg);
    assert.doesNotMatch(out, /[А-Яа-яЁё]/, 'Cyrillic remained in desktop translation: ' + msg + ' -> ' + out);
  });

  await assert.rejects(
    function () { return sandbox.tradeJournalDesktop.upscaleRequest('acc-1', { kind: 'accounts' }); },
    function (err) {
      assert.equal(err.message, 'Upscale returned HTTP error 502.');
      return true;
    }
  );

  nextInvokeError = 'Ключ Upscale не подключён для этого счёта.';
  await assert.rejects(
    function () { return sandbox.tradeJournalDesktop.upscaleRequest('acc-1', { kind: 'accounts' }); },
    function (err) {
      assert.doesNotMatch(err.message, /[А-Яа-яЁё]/);
      return true;
    }
  );
});

test('Bug #3: syncSelect preserves user-entered account name in aria-label in EN mode', function () {
  function makeEl(tag) {
    const attrs = new Map();
    const children = [];
    const el = {
      nodeType: 1,
      tagName: String(tag || 'DIV').toUpperCase(),
      value: '',
      textContent: '',
      disabled: false,
      tabIndex: 0,
      innerHTML: '',
      parentNode: null,
      children: children,
      childNodes: children,
      options: [],
      selectedIndex: 0,
      classList: {
        set: new Set(),
        add: function (c) { this.set.add(c); },
        remove: function (c) { this.set.delete(c); },
        contains: function (c) { return this.set.has(c); }
      },
      hasAttribute: function (n) { return attrs.has(n); },
      getAttribute: function (n) { return attrs.has(n) ? attrs.get(n) : null; },
      setAttribute: function (n, v) { attrs.set(n, String(v)); },
      removeAttribute: function (n) { attrs.delete(n); },
      appendChild: function (child) { child.parentNode = el; children.push(child); return child; },
      insertBefore: function (node) { node.parentNode = el; children.push(node); return node; },
      addEventListener: function () {},
      closest: function (sel) {
        if (sel === 'label' && el.parentNode && el.parentNode.tagName === 'LABEL') return el.parentNode;
        if (sel && sel.indexOf('data-i18n-skip') !== -1 && el.hasAttribute('data-i18n-skip')) return el;
        return null;
      },
      matches: function (sel) {
        return Boolean(sel && sel.indexOf('data-i18n-skip') !== -1 && el.hasAttribute('data-i18n-skip'));
      }
    };
    return el;
  }
  const doc = fakeDocument();
  doc.addEventListener = function () {};
  doc.body = makeEl('body');
  doc.createElement = makeEl;
  const label = makeEl('label');
  const labelSpan = makeEl('span');
  labelSpan.textContent = 'Счёт';
  label.appendChild(labelSpan);
  const select = makeEl('select');
  select.id = 'accountSelect';
  const opt = makeEl('option');
  opt.value = 'acc-1';
  opt.textContent = 'Основной счёт';
  opt.setAttribute('data-i18n-skip', '');
  select.options = [opt];
  select.selectedIndex = 0;
  select.value = 'acc-1';
  label.appendChild(select);
  doc.body.appendChild(label);

  const storage = {
    values: new Map([['tradejournal.preferences.v1', JSON.stringify({ lang: 'en' })]]),
    getItem: function (k) { return this.values.has(k) ? this.values.get(k) : null; },
    setItem: function (k, v) { this.values.set(k, String(v)); },
    removeItem: function (k) { this.values.delete(k); }
  };
  const { TJ } = loadTradeJournal(
    ['js/preferences.js', 'js/i18n-en.js', 'js/i18n.js', 'js/ui-widgets.js'],
    {
      globals: {
        document: doc,
        addEventListener: function () {},
        innerWidth: 1280,
        innerHeight: 800,
        NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1, FILTER_ACCEPT: 1, FILTER_REJECT: 2 }
      },
      storage: storage
    }
  );
  const enhanced = TJ.ui.enhanceSelect(select);
  assert.ok(enhanced);
  assert.equal(enhanced.labelEl.textContent, 'Основной счёт');
  assert.equal(enhanced.labelEl.hasAttribute('data-i18n-skip'), true);
  assert.equal(enhanced.btn.hasAttribute('data-i18n-skip'), true);
  assert.equal(enhanced.btn.getAttribute('aria-label'), 'Account: Основной счёт');
});
