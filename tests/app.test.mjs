import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadTradeJournal } from './helpers/load-tj.mjs';
import { fakeDocument } from './helpers/fake-dom.mjs';

function loadApp(extraElements) {
  const doc = fakeDocument();
  doc.readyState = 'loading';
  const elements = Object.assign({}, extraElements || {});
  const baseQuery = doc.querySelector;
  doc.querySelector = function (selector) {
    if (Object.prototype.hasOwnProperty.call(elements, selector)) {
      return elements[selector];
    }
    return baseQuery.call(doc, selector);
  };
  return loadTradeJournal(['js/app.js'], {
    globals: { document: doc }
  });
}

test('buildInsights reports the weakest weekday when >= 2 weekdays have >= 2 trades', function () {
  const { TJ } = loadApp();
  const store = TJ.store;
  // 2026-01-05 is Monday, 2026-01-06 is Tuesday
  const trades = [
    store.normalizeTrade({
      id: 'm1', date: '2026-01-05', symbol: 'EURUSD', side: 'long',
      entry: 100, stop: 95, qty: 1, exits: [{ qty: 1, price: 80, date: '2026-01-05' }]
    }),
    store.normalizeTrade({
      id: 'm2', date: '2026-01-05', symbol: 'EURUSD', side: 'long',
      entry: 100, stop: 95, qty: 1, exits: [{ qty: 1, price: 90, date: '2026-01-05' }]
    }),
    store.normalizeTrade({
      id: 't1', date: '2026-01-06', symbol: 'GBPUSD', side: 'long',
      entry: 100, stop: 95, qty: 1, exits: [{ qty: 1, price: 115, date: '2026-01-06' }]
    }),
    store.normalizeTrade({
      id: 't2', date: '2026-01-06', symbol: 'GBPUSD', side: 'long',
      entry: 100, stop: 95, qty: 1, exits: [{ qty: 1, price: 105, date: '2026-01-06' }]
    })
  ];

  const m = store.metrics(trades, 10000);
  const insights = TJ.app.buildInsights(m);
  const weakest = insights.find(function (item) {
    return item.text.indexOf('Самый слабый день') !== -1;
  });
  assert.ok(weakest, 'expected weakest weekday insight to be present');
  assert.match(weakest.text, /<b>Пн<\/b>/);
  assert.match(weakest.text, /30[,.]00/);
});

test('renderDiscipline flags daily loss limit even when todayTrades is empty, and ignores future dates', function () {
  const disciplineBody = { innerHTML: '' };
  const { TJ } = loadApp({ '#disciplineBody': disciplineBody });
  const store = TJ.store;
  const tz = store.state.settings.timezone;
  const today = TJ.utils.todayISO(tz);
  const yesterday = TJ.utils.addDaysISO(today, -1);
  const tomorrow = TJ.utils.addDaysISO(today, 1);

  store.state.settings = Object.assign({}, store.state.settings, {
    startBalance: 10000,
    dailyLossLimit: 3,
    maxTradesPerDay: 3
  });
  store.state.trades = [
    store.normalizeTrade({
      id: 'yesterday-closed-today',
      date: yesterday,
      symbol: 'EURUSD',
      side: 'long',
      entry: 100,
      qty: 10,
      exits: [{ qty: 10, price: 65, date: today }]
    }),
    store.normalizeTrade({
      id: 'future-trade',
      date: tomorrow,
      symbol: 'EURUSD',
      side: 'long',
      entry: 100,
      qty: 10,
      exits: [{ qty: 10, price: 600, date: tomorrow }]
    })
  ];

  const snap = TJ.app.disciplineSnapshot();
  assert.equal(snap.todayTrades.length, 0);
  assert.equal(snap.startOfDayBalance, 10000);
  assert.equal(snap.lossLimit, 300);
  assert.equal(snap.dayPnl, -350);

  TJ.app.renderDiscipline();
  assert.match(disciplineBody.innerHTML, /class="rule-status bad"/);
  assert.match(disciplineBody.innerHTML, /Дневной лимит убытка достигнут/);
});

test('getFilteredTrades sorts partial trades by weighted exit price and keeps open trades last', function () {
  const { TJ } = loadApp();
  const store = TJ.store;
  const open = store.normalizeTrade({
    id: 'open', date: '2026-01-05', symbol: 'EURUSD', side: 'long', entry: 100, qty: 10, exits: []
  });
  const closedLow = store.normalizeTrade({
    id: 'closed-low', date: '2026-01-05', symbol: 'EURUSD', side: 'long', entry: 100, qty: 10,
    exits: [{ qty: 10, price: 105 }]
  });
  const partialMid = store.normalizeTrade({
    id: 'partial-mid', date: '2026-01-05', symbol: 'EURUSD', side: 'long', entry: 100, qty: 10,
    exits: [{ qty: 2, price: 110 }, { qty: 2, price: 120 }]
  }); // weighted = 115
  const closedHigh = store.normalizeTrade({
    id: 'closed-high', date: '2026-01-05', symbol: 'EURUSD', side: 'long', entry: 100, qty: 10,
    exits: [{ qty: 10, price: 130 }]
  });

  store.state.trades = [open, closedHigh, closedLow, partialMid];
  TJ.app.state.sort = { key: 'exit', dir: 'asc' };
  assert.deepEqual(
    TJ.app.getFilteredTrades().map(function (t) { return t.id; }),
    ['closed-low', 'partial-mid', 'closed-high', 'open']
  );

  TJ.app.state.sort = { key: 'exit', dir: 'desc' };
  assert.deepEqual(
    TJ.app.getFilteredTrades().map(function (t) { return t.id; }),
    ['closed-high', 'partial-mid', 'closed-low', 'open']
  );
});

test('collectExitRows skips empty exit rows even when date is prefilled and validates half-filled rows', function () {
  const { TJ } = loadApp();
  TJ.app.state.tradeExits = [
    { id: 'empty', qty: '', price: '', date: '2026-01-05' },
    { id: 'valid', qty: '5', price: '110', date: '2026-01-06' }
  ];
  const ok = TJ.app.collectExitRows('2026-01-05');
  assert.equal(ok.error, undefined);
  assert.equal(ok.exits.length, 1);
  assert.equal(ok.exits[0].qty, 5);

  TJ.app.state.tradeExits = [{ id: 'only-qty', qty: '5', price: '', date: '2026-01-05' }];
  const missingPrice = TJ.app.collectExitRows('2026-01-05');
  assert.match(missingPrice.error, /цену выхода/);

  TJ.app.state.tradeExits = [{ id: 'only-price', qty: '', price: '110', date: '2026-01-05' }];
  const missingQty = TJ.app.collectExitRows('2026-01-05');
  assert.match(missingQty.error, /количество/);
});

test('calcUpdate validates negative risk, non-positive entry, same-side target and scales notional by pointValue', function () {
  const els = {
    '#calcBalance': { value: '10000' },
    '#calcRisk': { value: '1' },
    '#calcEntry': { value: '100' },
    '#calcStop': { value: '95' },
    '#calcTarget': { value: '110' },
    '#calcPointValue': { value: '2' },
    '#calcQtyValue': { textContent: '' },
    '#calcNotional': { textContent: '' },
    '#calcRiskAmount': { textContent: '' },
    '#calcLoss': { textContent: '' },
    '#calcProfit': { textContent: '' },
    '#calcRR': { textContent: '' },
    '#calcError': { hidden: true, textContent: '' },
    '#rrVisual': { hidden: true },
    '#rrRisk': { style: { flexBasis: '' } },
    '#rrReward': { style: { flexBasis: '' } },
    '#rrRisk span': { textContent: '' },
    '#rrReward span': { textContent: '' },
    '#calcHint': { textContent: '', style: { display: '' } }
  };
  const { TJ } = loadApp(els);

  TJ.app.calcUpdate();
  assert.equal(els['#calcError'].hidden, true);
  assert.equal(els['#calcQtyValue'].textContent, '10');
  assert.match(els['#calcNotional'].textContent, /2[\s\u00a0]?000/);
  assert.equal(els['#rrVisual'].hidden, false);

  els['#calcRisk'].value = '-1';
  TJ.app.calcUpdate();
  assert.equal(els['#calcError'].hidden, false);
  assert.equal(els['#calcQtyValue'].textContent, '—');
  assert.equal(els['#calcLoss'].textContent, '—');
  assert.equal(els['#calcRR'].textContent, '—');
  assert.equal(els['#rrVisual'].hidden, true);

  els['#calcRisk'].value = '1';
  els['#calcTarget'].value = '90';
  TJ.app.calcUpdate();
  assert.equal(els['#calcError'].hidden, false);
  assert.equal(els['#calcQtyValue'].textContent, '—');
  assert.equal(els['#calcProfit'].textContent, '—');
  assert.equal(els['#calcRR'].textContent, '—');
  assert.equal(els['#rrVisual'].hidden, true);

  els['#calcTarget'].value = '110';
  els['#calcEntry'].value = '0';
  TJ.app.calcUpdate();
  assert.equal(els['#calcError'].hidden, false);
  assert.equal(els['#calcQtyValue'].textContent, '—');
});

test('openModal/closeModal preserves nested focus stack and traps Tab inside top modal', function () {
  const triggerBtn = {
    id: 'newTradeBtn',
    focused: false,
    focus: function () { this.focused = true; doc.activeElement = this; },
    closest: function () { return null; }
  };
  const saveBtn = {
    id: 'saveTradeBtn',
    focused: false,
    focus: function () { this.focused = true; doc.activeElement = this; },
    closest: function () { return null; }
  };
  const cancelBtn = {
    id: 'confirmCancel',
    focused: false,
    focus: function () { this.focused = true; doc.activeElement = this; },
    closest: function () { return null; }
  };
  const okBtn = {
    id: 'confirmOk',
    focused: false,
    focus: function () { this.focused = true; doc.activeElement = this; },
    closest: function () { return null; }
  };
  const confirmPanel = {
    querySelectorAll: function () { return [cancelBtn, okBtn]; },
    contains: function (el) { return el === cancelBtn || el === okBtn; }
  };
  const tradePanel = {
    querySelectorAll: function () { return [saveBtn]; },
    contains: function (el) { return el === saveBtn; }
  };
  const tradeModal = {
    id: 'tradeModal',
    hidden: true,
    querySelector: function (sel) { return sel === '.modal-panel' ? tradePanel : null; }
  };
  const confirmModal = {
    id: 'confirmModal',
    hidden: true,
    querySelector: function (sel) { return sel === '.modal-panel' ? confirmPanel : null; }
  };

  const doc = fakeDocument();
  doc.readyState = 'loading';
  doc.body = { classList: { toggle: function () {} } };
  doc.activeElement = triggerBtn;
  doc.contains = function () { return true; };
  doc.getElementById = function (id) {
    if (id === 'tradeModal') return tradeModal;
    if (id === 'confirmModal') return confirmModal;
    return null;
  };
  doc.querySelectorAll = function (sel) {
    if (sel === '.modal') return [tradeModal, confirmModal];
    return [];
  };
  const origQuery = doc.querySelector;
  doc.querySelector = function (sel, root) {
    if (sel === '.modal-panel' && root) return root.querySelector('.modal-panel');
    return origQuery.call(doc, sel);
  };

  const { TJ } = loadTradeJournal(['js/app.js'], { globals: { document: doc } });

  TJ.app.openModal('tradeModal');
  saveBtn.focus();
  TJ.app.openModal('confirmModal');
  okBtn.focus();

  let prevented = false;
  TJ.app.handleKeydown({
    key: 'Tab',
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    target: okBtn,
    preventDefault: function () { prevented = true; }
  });
  assert.equal(prevented, true);
  assert.equal(doc.activeElement, cancelBtn);

  TJ.app.closeModal('confirmModal');
  assert.equal(doc.activeElement, saveBtn);

  TJ.app.closeModal('tradeModal');
  assert.equal(doc.activeElement, triggerBtn);
});

test('desktop export cancellation does not show success toast or mark backup exported', async function () {
  let canceled = true;
  const appendedToasts = [];
  const toastsEl = {
    appendChild: function (node) { appendedToasts.push(node); }
  };
  const doc = fakeDocument();
  doc.readyState = 'loading';
  doc.createElement = function () {
    return { className: '', classList: { add: function () {} }, innerHTML: '', remove: function () {} };
  };
  const origQuery = doc.querySelector;
  doc.querySelector = function (sel) {
    if (sel === '#toasts') return toastsEl;
    return origQuery.call(doc, sel);
  };
  const desktopMock = {
    isDesktop: true,
    saveDownload: function () {
      return Promise.resolve({ ok: true, canceled: canceled, path: canceled ? null : '/tmp/out.json' });
    },
    saveDownloadBytes: function () {
      return Promise.resolve({ ok: true, canceled: canceled, path: canceled ? null : '/tmp/out.zip' });
    }
  };
  const { TJ, storage } = loadTradeJournal(['js/app.js'], {
    globals: { document: doc, setTimeout: function () { return 0; } },
    desktop: desktopMock
  });

  await TJ.app.exportJSON();
  await TJ.app.exportCSV();
  await TJ.app.exportZIP();
  assert.equal(appendedToasts.length, 0);
  assert.equal(storage.getItem(TJ.store.META_KEY), null);

  canceled = false;
  await TJ.app.exportJSON();
  assert.equal(appendedToasts.length, 1);
  assert.ok(JSON.parse(storage.getItem(TJ.store.META_KEY)).lastExportAt);
});

test('Ctrl+N does not open trade modal and failed saveTrade rolls back store.state.trades', async function () {
  const els = {
    '#tradeDate': { value: '2026-01-05' },
    '#tradeTime': { value: '10:00' },
    '#tradeSymbol': { value: 'EURUSD' },
    '#tradeEntry': { value: '100' },
    '#tradeQty': { value: '1' },
    '#tradeMultiplier': { value: '1' },
    '#tradeStop': { value: '95' },
    '#tradeCurrentStop': { value: '' },
    '#tradeTarget': { value: '110' },
    '#tradeFees': { value: '0' },
    '#tradeSide': { value: 'long' },
    '#tradeSetup': { value: '' },
    '#tradeEmotion': { value: '' },
    '#tradeDiscipline': { value: '0' },
    '#tradeTags': { value: '' },
    '#tradeNotes': { value: '' },
    '#tradeError': { hidden: true, textContent: '' },
    '#saveTradeBtn': { disabled: false, textContent: 'Сохранить сделку' },
    '#tradeModalTitleText': { textContent: 'Новая сделка' },
    '#deleteTradeBtn': { classList: { add: function () {}, remove: function () {}, contains: function () { return true; } } },
    '#tradeModal': { hidden: false },
    '#draftBadge': { hidden: true },
    '#discardDraftBtn': { classList: { toggle: function () {} } },
    '#toasts': { appendChild: function () {} }
  };
  const doc = fakeDocument();
  doc.readyState = 'loading';
  doc.querySelectorAll = function () { return []; };
  doc.createElement = function () {
    return { className: '', classList: { add: function () {} }, innerHTML: '', remove: function () {} };
  };
  const origQuery = doc.querySelector;
  doc.querySelector = function (sel) {
    if (Object.prototype.hasOwnProperty.call(els, sel)) return els[sel];
    return origQuery.call(doc, sel);
  };
  const { TJ } = loadTradeJournal(['js/app.js'], {
    globals: { document: doc, setTimeout: function () { return 0; } },
    desktop: {
      isDesktop: true,
      save: function () { return Promise.reject(new Error('disk full')); }
    }
  });

  let prevented = false;
  TJ.app.handleKeydown({
    key: 'n',
    ctrlKey: true,
    metaKey: false,
    altKey: false,
    target: { tagName: 'DIV', isContentEditable: false },
    preventDefault: function () { prevented = true; }
  });
  assert.equal(prevented, false);

  TJ.store.state.trades = [];
  await TJ.app.saveTrade({ preventDefault: function () {} });
  assert.equal(TJ.store.state.trades.length, 0);
  assert.equal(TJ.app.state.tradeId, null);
  assert.equal(els['#tradeError'].hidden, false);
  assert.match(els['#tradeError'].textContent, /Не удалось сохранить сделку/);
});

test('renderCalendar hides $0 on open-only days, scores month winrate by realized month PnL, and renderDayPanel shows BE and carried-over status (FIN-02)', function () {
  const els = {
    '#calTitle': { textContent: '' },
    '#calWeekdays': { innerHTML: '' },
    '#calSummary': { innerHTML: '' },
    '#calGrid': { innerHTML: '' },
    '#dayCard': { innerHTML: '' }
  };
  const doc = fakeDocument();
  doc.readyState = 'loading';
  doc.querySelectorAll = function () { return []; };
  const origQuery = doc.querySelector;
  doc.querySelector = function (sel) {
    if (Object.prototype.hasOwnProperty.call(els, sel)) return els[sel];
    return origQuery.call(doc, sel);
  };
  const { TJ } = loadTradeJournal(['js/app.js'], { globals: { document: doc } });
  TJ.store.state.trades = [
    TJ.store.normalizeTrade({
      id: 't-cross',
      date: '2026-01-10',
      time: '10:00',
      symbol: 'BTCUSD',
      side: 'long',
      entry: 100,
      qty: 2,
      exits: [
        { id: 'e1', qty: 1, price: 200, date: '2026-01-12' },
        { id: 'e2', qty: 1, price: 80, date: '2026-02-05' }
      ]
    }),
    TJ.store.normalizeTrade({
      id: 't-be',
      date: '2026-02-06',
      time: '11:00',
      symbol: 'ETHUSD',
      side: 'long',
      entry: 100,
      qty: 1,
      exits: [{ id: 'e3', qty: 1, price: 100, date: '2026-02-06' }]
    }),
    TJ.store.normalizeTrade({
      id: 't-open',
      date: '2026-02-07',
      time: '12:00',
      symbol: 'SOLUSD',
      side: 'long',
      entry: 50,
      qty: 1,
      exits: []
    })
  ];

  TJ.app.state.calCursor = new Date(2026, 1, 1);
  TJ.app.state.selectedDay = '2026-02-06';
  TJ.app.renderCalendar();

  assert.match(els['#calSummary'].innerHTML, /Винрейт 0%/);
  assert.doesNotMatch(els['#calGrid'].innerHTML, /data-date="2026-02-07"[^>]*>[^]*?<span class="cal-pnl/);
  assert.match(els['#dayCard'].innerHTML, /0W \/ 0L \/ 1BE/);

  TJ.app.state.calCursor = new Date(2026, 0, 1);
  TJ.app.state.selectedDay = '2026-01-10';
  TJ.app.renderCalendar();
  assert.match(els['#dayCard'].innerHTML, /выход в другой день/);
});

test('store caches dayPnlMap/balanceAll, fillTimezoneOptions caches HTML, and 10k trade sort completes fast (PERF-01)', function () {
  let innerSetCount = 0;
  let tzHtml = '';
  const tzSelect = {
    value: 'UTC',
    set innerHTML(v) { innerSetCount++; tzHtml = v; },
    get innerHTML() { return tzHtml; }
  };
  const doc = fakeDocument();
  doc.readyState = 'loading';
  doc.querySelectorAll = function () { return []; };
  const origQuery = doc.querySelector;
  doc.querySelector = function (sel) {
    if (sel === '#settingTimezone') return tzSelect;
    return origQuery.call(doc, sel);
  };
  const { TJ } = loadTradeJournal(['js/app.js'], { globals: { document: doc } });

  const manyTrades = [];
  for (let i = 0; i < 10000; i++) {
    manyTrades.push(TJ.store.normalizeTrade({
      id: 't-' + i,
      date: '2026-01-' + String((i % 28) + 1).padStart(2, '0'),
      time: '10:00',
      symbol: i % 2 ? 'BTCUSD' : 'ETHUSD',
      side: i % 3 ? 'long' : 'short',
      entry: 100 + (i % 50),
      qty: 1,
      exits: [{ id: 'e-' + i, qty: 1, price: 105 + (i % 40), date: '2026-01-' + String((i % 28) + 1).padStart(2, '0') }]
    }));
  }
  TJ.store.state.trades = manyTrades;

  const mapA = TJ.store.dayPnlMap(manyTrades);
  const mapB = TJ.store.dayPnlMap(manyTrades);
  assert.equal(mapA, mapB);
  const balA = TJ.store.balanceAll();
  const balB = TJ.store.balanceAll();
  assert.equal(balA, balB);

  TJ.store.invalidateCache();
  const mapC = TJ.store.dayPnlMap(manyTrades);
  assert.notEqual(mapA, mapC);

  TJ.app.fillTimezoneOptions('UTC');
  TJ.app.fillTimezoneOptions('Europe/Moscow');
  assert.equal(innerSetCount, 1);
  assert.equal(tzSelect.value, 'Europe/Moscow');

  TJ.app.state.sort = { key: 'pnl', dir: 'desc' };
  const startMs = Date.now();
  const sorted = TJ.app.getFilteredTrades();
  const elapsedMs = Date.now() - startMs;
  assert.equal(sorted.length, 10000);
  assert.ok(elapsedMs < 1500, '10k trade sort took too long: ' + elapsedMs + 'ms');
});

test('desktop-bridge syncs platform from data_info with UA fallback (UX-02)', async function () {
  const doc = fakeDocument();
  const { sandbox } = loadTradeJournal(['js/desktop-bridge.js'], {
    globals: {
      document: doc,
      navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
      __TAURI__: {
        core: {
          invoke: async function (cmd) {
            if (cmd === 'data_info') return { platform: 'macos', dataDir: '/tmp/tj', version: '2.5.2' };
            return {};
          }
        }
      }
    }
  });
  assert.equal(sandbox.tradeJournalDesktop.platform, 'win32');
  await sandbox.tradeJournalDesktop.getDataInfo();
  assert.equal(sandbox.tradeJournalDesktop.platform, 'darwin');
});

test('getFilteredTrades supports search, side, result buckets and R/symbol/date sorting, and CSP narrows default-src (TEST-01)', function () {
  const { TJ } = loadApp();
  const s = TJ.store;
  const trades = [
    s.normalizeTrade({
      id: 'w1', date: '2026-01-05', time: '09:30', symbol: 'AAPL', side: 'long',
      entry: 100, stop: 95, qty: 10, setup: 'Breakout', tags: ['momentum'],
      exits: [{ id: 'e1', qty: 10, price: 110, date: '2026-01-05' }]
    }),
    s.normalizeTrade({
      id: 'l1', date: '2026-01-06', time: '14:00', symbol: 'BTCUSD', side: 'short',
      entry: 200, stop: 210, qty: 2, setup: 'Fade', notes: 'rushed entry',
      exits: [{ id: 'e2', qty: 2, price: 215, date: '2026-01-06' }]
    }),
    s.normalizeTrade({
      id: 'b1', date: '2026-01-07', time: '10:00', symbol: 'EURUSD', side: 'long',
      entry: 10, stop: 9, qty: 1, exits: [{ id: 'e3', qty: 1, price: 10, date: '2026-01-07' }]
    }),
    s.normalizeTrade({
      id: 'p1', date: '2026-01-08', time: '11:00', symbol: 'ETHUSD', side: 'long',
      entry: 100, stop: 90, qty: 2, exits: [{ id: 'e4', qty: 1, price: 130, date: '2026-01-08' }]
    }),
    s.normalizeTrade({
      id: 'o1', date: '2026-01-09', time: '12:00', symbol: 'SOLUSD', side: 'long',
      entry: 50, stop: 45, qty: 4, exits: []
    })
  ];
  s.state.trades = trades;

  TJ.app.state.filters = { search: 'rushed', side: 'all', result: 'all', setup: 'all' };
  assert.deepEqual(TJ.app.getFilteredTrades().map(function (t) { return t.id; }), ['l1']);

  TJ.app.state.filters = { search: '', side: 'long', result: 'all', setup: 'all' };
  assert.equal(TJ.app.getFilteredTrades().length, 4);

  const buckets = { win: ['w1', 'p1'], loss: ['l1'], be: ['b1'], open: ['o1'], partial: ['p1'] };
  Object.keys(buckets).forEach(function (bucket) {
    TJ.app.state.filters = { search: '', side: 'all', result: bucket, setup: 'all' };
    const got = TJ.app.getFilteredTrades().map(function (t) { return t.id; }).sort();
    assert.deepEqual(got, buckets[bucket].slice().sort(), 'bucket ' + bucket);
  });

  TJ.app.state.filters = { search: '', side: 'all', result: 'all', setup: 'all' };
  TJ.app.state.sort = { key: 'r', dir: 'desc' };
  const byR = TJ.app.getFilteredTrades().map(function (t) { return t.id; });
  assert.equal(byR[0], 'p1');
  assert.equal(byR[byR.length - 1], 'o1');

  TJ.app.state.sort = { key: 'symbol', dir: 'asc' };
  assert.equal(TJ.app.getFilteredTrades()[0].symbol, 'AAPL');

  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /Content-Security-Policy" content="default-src 'self';/);
});

test('multi-screenshot badge renders on trade row and lightbox cycles through screenshots (FEAT-06)', async function () {
  const imgEl = {
    attrs: {},
    setAttribute: function (k, v) { this.attrs[k] = v; },
    removeAttribute: function (k) { delete this.attrs[k]; },
    src: '',
    alt: ''
  };
  const prevBtn = { hidden: true };
  const nextBtn = { hidden: true };
  const bar = { hidden: true };
  const captionEl = { textContent: '' };
  const counterEl = { textContent: '' };
  const closeBtn = { focus: function () {} };
  const lightbox = { hidden: true };
  const { TJ } = loadApp({
    '#shotLightbox': lightbox,
    '#shotLightboxImage': imgEl,
    '#shotLightboxPrev': prevBtn,
    '#shotLightboxNext': nextBtn,
    '#shotLightboxBar': bar,
    '#shotLightboxCaption': captionEl,
    '#shotLightboxCounter': counterEl,
    '#shotLightboxClose': closeBtn
  });
  const t = TJ.store.normalizeTrade({
    id: 'mshot-1',
    date: '2026-02-01',
    time: '10:00',
    symbol: 'BTCUSD',
    side: 'long',
    entry: 100,
    qty: 1,
    screenshots: [
      { src: 'data:image/png;base64,AAAA', label: 'HTF' },
      { src: 'data:image/png;base64,BBBB', label: 'Вход' }
    ]
  });
  TJ.store.state.trades = [t];

  const html = TJ.app.tradeRowHtml(t);
  assert.match(html, /class="thumb-count">2<\/span>/);

  TJ.app.openTradeScreenshot('mshot-1');
  await new Promise(function (resolve) { setTimeout(resolve, 10); });
  assert.equal(lightbox.hidden, false);
  assert.equal(prevBtn.hidden, false);
  assert.equal(nextBtn.hidden, false);
  assert.equal(captionEl.textContent, 'HTF');
  assert.equal(counterEl.textContent, '1 / 2');
  assert.equal(imgEl.src, 'data:image/png;base64,AAAA');

  TJ.app.stepLightbox(1);
  await new Promise(function (resolve) { setTimeout(resolve, 10); });
  assert.equal(captionEl.textContent, 'Вход');
  assert.equal(counterEl.textContent, '2 / 2');
  assert.equal(imgEl.src, 'data:image/png;base64,BBBB');

  TJ.app.stepLightbox(1);
  await new Promise(function (resolve) { setTimeout(resolve, 10); });
  assert.equal(counterEl.textContent, '1 / 2');
});

test('moveStopToBreakeven copies entry price and collectEntryRows validates scale-ins (FEAT-01, FEAT-10)', function () {
  const els = {
    '#tradeEntry': { value: '105.5', focus: function () {} },
    '#tradeCurrentStop': { value: '95' },
    '#tradeSide': { value: 'long' },
    '#tradeStop': { value: '95' },
    '#tradeTarget': { value: '125' },
    '#tradeQty': { value: '2' },
    '#tradeMultiplier': { value: '1' },
    '#tradeFees': { value: '4' },
    '#previewPnl': { textContent: '', className: '' },
    '#previewR': { textContent: '', className: '' },
    '#previewRR': { textContent: '', className: '' },
    '#previewRemaining': { textContent: '', className: '' },
    '#exitsHint': { textContent: '' },
    '#closeRemainingBtn': { disabled: false },
    '#positionHistory': { hidden: true, innerHTML: '' },
    '#feePresetsBar': { innerHTML: '' },
    '#toasts': {
      appendChild: function () {},
      remove: function () {}
    }
  };
  const { TJ, sandbox } = loadApp(els);
  sandbox.document.createElement = function () {
    return {
      className: '',
      innerHTML: '',
      textContent: '',
      classList: { add: function () {}, remove: function () {}, toggle: function () {} },
      style: {},
      setAttribute: function () {},
      remove: function () {}
    };
  };
  TJ.app.moveStopToBreakeven();
  assert.equal(els['#tradeCurrentStop'].value, '105.5');

  TJ.app.state.tradeEntries = [
    { id: 'e1', qty: '1', price: '100', date: '2026-02-01' },
    { id: 'e2', qty: '0', price: '110', date: '2026-02-02' }
  ];
  const bad = TJ.app.collectEntryRows('2026-02-01');
  assert.match(bad.error, /Вход 2/);

  TJ.app.state.tradeEntries[1].qty = '2';
  const ok = TJ.app.collectEntryRows('2026-02-01');
  assert.equal(ok.entries.length, 2);
  assert.equal(ok.entries[1].date, '2026-02-02');
});

test('dateMode exit and custom range split swing exits accurately and render 8 KPIs (FEAT-02, FEAT-04)', function () {
  const kpiGrid = { innerHTML: '' };
  const qualityBlock = { innerHTML: '' };
  const { TJ } = loadApp({ '#kpiGrid': kpiGrid, '#qualityBlock': qualityBlock });
  const s = TJ.store;
  // Swing trade entered Jan 25, partial exit Jan 28 (+10), final exit Feb 05 (+30)
  s.state.trades = [
    s.normalizeTrade({
      id: 'sw1', date: '2026-01-25', time: '10:00', symbol: 'BTCUSD', side: 'long',
      entry: 100, stop: 90, qty: 2,
      exits: [
        { id: 'x1', qty: 1, price: 110, date: '2026-01-28' },
        { id: 'x2', qty: 1, price: 130, date: '2026-02-05' }
      ]
    }),
    s.normalizeTrade({
      id: 'op1', date: '2026-02-06', time: '11:00', symbol: 'ETHUSD', side: 'long',
      entry: 200, stop: 190, qty: 5, exits: []
    })
  ];

  TJ.app.state.period = 'custom';
  TJ.app.state.periodFrom = '2026-02-01';
  TJ.app.state.periodTo = '2026-02-28';

  TJ.app.state.dateMode = 'entry';
  const byEntry = TJ.app.buildPeriodMetrics();
  assert.equal(byEntry.m.count, 0);

  TJ.app.state.dateMode = 'exit';
  const byExit = TJ.app.buildPeriodMetrics();
  assert.equal(byExit.m.count, 1);
  assert.equal(byExit.m.net, 30);
  // Base balance includes Jan 28 partial exit (+10)
  assert.equal(byExit.base, s.state.settings.startBalance + 10);

  TJ.app.renderKpis(byExit.m, byExit.base);
  assert.match(kpiGrid.innerHTML, /Безубыточный WR/);
  assert.match(kpiGrid.innerHTML, /Открытый риск/);
  assert.match(kpiGrid.innerHTML, /50/);

  TJ.app.renderQuality(byExit.m);
  assert.match(qualityBlock.innerHTML, /Доходность на закрытый риск/);
});

test('renderAnalytics populates drawdown chip, monthly table, and tag table (FEAT-03)', function () {
  const els = {
    '#insights': { innerHTML: '' },
    '#analyticsKpis': { innerHTML: '' },
    '#drawdownChart': null,
    '#drawdownChip': { textContent: '', className: '' },
    '#rHistogram': { innerHTML: '' },
    '#sideBreakdown': { innerHTML: '' },
    '#symbolBreakdown': { innerHTML: '' },
    '#setupBreakdown': { innerHTML: '' },
    '#weekdayBreakdown': { innerHTML: '' },
    '#emotionBreakdown': { innerHTML: '' },
    '#sessionBreakdown': { innerHTML: '' },
    '#qualityBlock': { innerHTML: '' },
    '#setupTableBody': { innerHTML: '' },
    '#monthTableBody': { innerHTML: '' },
    '#tagTableBody': { innerHTML: '' }
  };
  const { TJ } = loadApp(els);
  const s = TJ.store;
  s.state.trades = [
    s.normalizeTrade({
      id: 'm1', date: '2026-01-10', symbol: 'BTCUSD', side: 'long', entry: 100, stop: 95, qty: 2,
      tags: ['momentum'], exits: [{ id: 'e1', qty: 2, price: 110, date: '2026-01-10' }]
    }),
    s.normalizeTrade({
      id: 'm2', date: '2026-02-05', symbol: 'ETHUSD', side: 'long', entry: 100, stop: 95, qty: 2,
      tags: ['momentum', 'plan'], exits: [{ id: 'e2', qty: 2, price: 90, date: '2026-02-05' }]
    })
  ];
  TJ.app.renderAnalytics();
  assert.match(els['#drawdownChip'].textContent, /%/);
  assert.equal(els['#drawdownChip'].className, 'chip neg');
  assert.match(els['#monthTableBody'].innerHTML, /2026/);
  assert.match(els['#tagTableBody'].innerHTML, /momentum/);
  assert.match(els['#tagTableBody'].innerHTML, /plan/);
});

test('journal search/mood/tag filters and trade checklist rendering work together (FEAT-05)', function () {
  const els = {
    '#journalMoodFilter': { innerHTML: '', value: 'all' },
    '#journalTagFilter': { innerHTML: '', value: 'all' },
    '#journalCountLabel': { textContent: '' },
    '#journalStats': { innerHTML: '' },
    '#journalList': { innerHTML: '' },
    '#tradeChecklistField': { hidden: true },
    '#tradeChecklistBox': { innerHTML: '' },
    '#tradeChecklistProgress': {
      textContent: '',
      classList: { toggle: function () {} }
    },
    '#tradeChecklistWarn': { hidden: true }
  };
  const { TJ } = loadApp(els);
  TJ.store.state.notes = [
    { id: 'n1', date: '2026-02-01', mood: 'great', title: 'Утренняя сессия', text: 'Отличный вход по тренду', tags: ['план', 'тренд'], createdAt: '1' },
    { id: 'n2', date: '2026-02-02', mood: 'tilt', title: 'Вечер', text: 'Переторговал на новостях', tags: ['ошибка'], createdAt: '2' }
  ];

  TJ.app.renderJournal();
  assert.match(els['#journalCountLabel'].textContent, /2 из 2/);

  TJ.app.state.journalFilters = { search: 'тренду', mood: 'all', tag: 'all' };
  assert.deepEqual(TJ.app.getFilteredNotes().map(function (n) { return n.id; }), ['n1']);

  TJ.app.state.journalFilters = { search: '', mood: 'tilt', tag: 'all' };
  assert.deepEqual(TJ.app.getFilteredNotes().map(function (n) { return n.id; }), ['n2']);

  TJ.app.state.journalFilters = { search: '', mood: 'all', tag: 'ошибка' };
  TJ.app.renderJournal();
  assert.match(els['#journalCountLabel'].textContent, /1 из 2/);
  assert.match(els['#journalList'].innerHTML, /Вечер/);

  TJ.app.state.tradeChecklist = [
    { text: 'Тренд', done: true },
    { text: 'R:R > 2', done: false }
  ];
  TJ.app.renderTradeChecklist();
  assert.equal(els['#tradeChecklistField'].hidden, false);
  assert.equal(els['#tradeChecklistProgress'].textContent, '1 / 2');
  assert.equal(els['#tradeChecklistWarn'].hidden, false);
});

test('downloadBytes uses desktop chunked streaming IPC without encoding on cancel (FEAT-08)', async function () {
  const calls = [];
  const doc = fakeDocument();
  const payload = new Uint8Array(5 * 1024 * 1024); // > 4 MB -> 2 chunks
  payload.fill(65);

  const loadedCancel = loadTradeJournal(['js/desktop-bridge.js'], {
    globals: {
      document: doc,
      __TAURI__: {
        core: {
          invoke: async function (cmd) {
            calls.push(cmd);
            if (cmd === 'data_info') return { platform: 'windows' };
            if (cmd === 'save_download_begin') return { ok: true, canceled: true, token: null };
            return { ok: true };
          }
        }
      }
    }
  });
  const canceled = await loadedCancel.TJ.utils.downloadBytes('big.zip', payload, 'application/zip');
  assert.equal(canceled.canceled, true);
  assert.equal(calls.includes('save_download_chunk'), false);

  const streamCalls = [];
  const receivedChunks = [];
  const loadedOk = loadTradeJournal(['js/desktop-bridge.js'], {
    globals: {
      document: doc,
      __TAURI__: {
        core: {
          invoke: async function (cmd, args) {
            streamCalls.push(cmd);
            if (cmd === 'data_info') return { platform: 'windows' };
            if (cmd === 'save_download_begin') return { ok: true, canceled: false, token: 'dl-1' };
            if (cmd === 'save_download_chunk') {
              receivedChunks.push(Buffer.from(args.chunk, 'base64'));
              return { ok: true };
            }
            if (cmd === 'save_download_finish') return { ok: true, canceled: false, path: 'C:/tmp/big.zip' };
            return { ok: true };
          }
        }
      }
    }
  });
  const ok = await loadedOk.TJ.utils.downloadBytes('big.zip', payload, 'application/zip');
  assert.equal(ok.ok, true);
  assert.equal(ok.canceled, false);
  assert.equal(receivedChunks.length, 2);
  assert.equal(Buffer.concat(receivedChunks).length, payload.length);
  assert.equal(streamCalls.filter(function (c) { return c === 'save_download_finish'; }).length, 1);
});

test('applyRiskPercentSizing uses current capital (startBalance + realized PnL) and updates risk preview', function () {
  const els = {
    '#tradeSide': { value: 'long' },
    '#tradeEntry': { value: '100', focus: function () {} },
    '#tradeStop': { value: '95', focus: function () {} },
    '#tradeTarget': { value: '115' },
    '#tradeQty': { value: '' },
    '#tradeMultiplier': { value: '1' },
    '#tradeFees': { value: '0' },
    '#tradeCapitalMeta': { textContent: '' },
    '#riskPresetsBar': { innerHTML: '' },
    '#previewRisk': { textContent: '', className: '' },
    '#previewPnl': { textContent: '', className: '' },
    '#previewR': { textContent: '', className: '' },
    '#previewRR': { textContent: '', className: '' },
    '#previewRemaining': { textContent: '', className: '' },
    '#exitsHint': { textContent: '' },
    '#closeRemainingBtn': { disabled: false },
    '#positionHistory': { hidden: true, innerHTML: '' },
    '#feePresetsBar': { innerHTML: '' },
    '#toasts': { appendChild: function () {} }
  };
  const { TJ, sandbox } = loadApp(els);
  sandbox.document.createElement = function () {
    return {
      className: '',
      innerHTML: '',
      textContent: '',
      classList: { add: function () {}, remove: function () {}, toggle: function () {} },
      style: {},
      setAttribute: function () {},
      remove: function () {}
    };
  };
  TJ.store.state.settings = Object.assign({}, TJ.store.state.settings, { startBalance: 10000, riskPercent: 1, currency: '$' });
  TJ.store.state.trades = [
    TJ.store.normalizeTrade({
      id: 'gain-1', date: '2026-02-01', symbol: 'AAPL', side: 'long',
      entry: 100, qty: 100, exits: [{ id: 'e1', qty: 100, price: 120, date: '2026-02-01' }]
    })
  ];
  assert.equal(TJ.store.balanceAll(), 12000);

  TJ.app.applyRiskPercentSizing(1);
  assert.equal(els['#tradeQty'].value, '24');
  assert.match(els['#tradeCapitalMeta'].textContent, /12\s*000/);
  assert.match(els['#previewRisk'].textContent, /\$120/);
  assert.match(els['#previewRisk'].textContent, /1%/);
  assert.match(els['#riskPresetsBar'].innerHTML, /class="fee-chip risk-chip active" data-risk-pct="1"/);

  TJ.app.applyRiskPercentSizing(2);
  assert.equal(els['#tradeQty'].value, '48');
  assert.equal(els['#previewRisk'].className, 'neg');

  // Wrong-side stop should not overwrite qty
  els['#tradeSide'].value = 'short';
  TJ.app.applyRiskPercentSizing(0.5);
  assert.equal(els['#tradeQty'].value, '48');
});

test('macOS update check surfaces update banner and redirects to GitHub release on install', async function () {
  const openedUrls = [];
  const doc = fakeDocument();
  const els = {
    '#updateBanner': { hidden: true },
    '#updateBannerTitle': { textContent: '' },
    '#updateBannerText': { textContent: '' },
    '#installUpdateBtn': { textContent: '', disabled: false },
    '#downloadUpdateBtn': { hidden: true, disabled: false, textContent: '' },
    '#checkUpdateBtn': { disabled: false, textContent: '' },
    '#updateStatus': { textContent: '', className: '' },
    '#desktopVersion': { textContent: '' },
    '#appVersion': { textContent: '' },
    '#toasts': { appendChild: function () {} }
  };
  const origQS = doc.querySelector;
  doc.querySelector = function (sel) {
    return Object.prototype.hasOwnProperty.call(els, sel) ? els[sel] : origQS.call(doc, sel);
  };
  doc.createElement = function () {
    return {
      className: '',
      innerHTML: '',
      textContent: '',
      classList: { add: function () {}, remove: function () {}, toggle: function () {} },
      style: {},
      setAttribute: function () {},
      remove: function () {}
    };
  };

  const { TJ } = loadTradeJournal([
    'js/desktop-bridge.js',
    'js/utils.js',
    'js/blobstore.js',
    'js/store.js',
    'js/charts.js',
    'js/app.js'
  ], {
    globals: {
      document: doc,
      navigator: { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' },
      __TAURI__: {
        core: {
          invoke: async function (cmd, args) {
            if (cmd === 'data_info') return { platform: 'macos', version: '2.6.1' };
            if (cmd === 'update_check') {
              return {
                available: true,
                currentVersion: '2.6.1',
                version: '2.6.2',
                releaseUrl: 'https://github.com/FamaSALO/tradejournal/releases/tag/v2.6.2',
                manual: true
              };
            }
            if (cmd === 'open_release_page') {
              openedUrls.push(args && args.url ? args.url : '');
              return { ok: true };
            }
            return {};
          }
        }
      }
    }
  });

  await TJ.app.checkDesktopUpdate(true);
  assert.equal(els['#updateBanner'].hidden, false);
  assert.equal(els['#downloadUpdateBtn'].hidden, false);
  assert.match(els['#updateStatus'].textContent, /2\.6\.2/);

  await TJ.app.installDesktopUpdate();
  assert.deepEqual(openedUrls, ['https://github.com/FamaSALO/tradejournal/releases/tag/v2.6.2']);
  assert.equal(els['#updateBanner'].hidden, true);
});

test('trade risk sizing and preview compare both current and initial capital bases', function () {
  function makeSegBtn(base) {
    const classes = new Set();
    return {
      dataset: { riskBase: base },
      classList: {
        toggle: function (cls, on) {
          if (on) classes.add(cls);
          else classes.delete(cls);
        },
        contains: function (cls) { return classes.has(cls); }
      }
    };
  }
  const btnCurrent = makeSegBtn('current');
  const btnInitial = makeSegBtn('initial');
  const els = {
    '#tradeSide': { value: 'long' },
    '#tradeEntry': { value: '100', focus: function () {} },
    '#tradeStop': { value: '95', focus: function () {} },
    '#tradeTarget': { value: '115' },
    '#tradeQty': { value: '' },
    '#tradeMultiplier': { value: '1' },
    '#tradeFees': { value: '0' },
    '#tradeCapitalMeta': { textContent: '' },
    '#riskPresetsBar': { innerHTML: '' },
    '#riskBaseSegmented': {
      querySelectorAll: function () { return [btnCurrent, btnInitial]; }
    },
    '#previewRisk': { textContent: '', className: '' },
    '#previewRiskCompare': { textContent: '', hidden: true },
    '#previewPnl': { textContent: '', className: '' },
    '#previewR': { textContent: '', className: '' },
    '#previewRR': { textContent: '', className: '' },
    '#previewRemaining': { textContent: '', className: '' },
    '#exitsHint': { textContent: '' },
    '#closeRemainingBtn': { disabled: false },
    '#positionHistory': { hidden: true, innerHTML: '' },
    '#feePresetsBar': { innerHTML: '' },
    '#toasts': { appendChild: function () {} }
  };
  const { TJ, sandbox } = loadApp(els);
  sandbox.document.createElement = function () {
    return {
      className: '',
      innerHTML: '',
      textContent: '',
      classList: { add: function () {}, remove: function () {}, toggle: function () {} },
      style: {},
      setAttribute: function () {},
      remove: function () {}
    };
  };
  TJ.store.state.settings = Object.assign({}, TJ.store.state.settings, {
    startBalance: 10000,
    riskPercent: 1,
    riskBase: 'current',
    currency: '$'
  });
  TJ.store.state.trades = [
    TJ.store.normalizeTrade({
      id: 'gain-5k', date: '2026-03-01', symbol: 'NVDA', side: 'long',
      entry: 100, qty: 100, exits: [{ id: 'e1', qty: 100, price: 150, date: '2026-03-01' }]
    })
  ];
  assert.equal(TJ.store.balanceAll(), 15000);

  // Current capital base: 1% of $15,000 = $150 => qty 30, secondary comparison shows 1,5% of initial
  TJ.app.state.riskBase = 'current';
  TJ.app.applyRiskPercentSizing(1);
  assert.equal(els['#tradeQty'].value, '30');
  assert.match(els['#tradeCapitalMeta'].textContent, /Тек\. капитал.*15\s*000/);
  assert.equal(btnCurrent.classList.contains('active'), true);
  assert.equal(btnInitial.classList.contains('active'), false);
  assert.match(els['#previewRisk'].textContent, /\$150.*1%/);
  assert.equal(els['#previewRiskCompare'].hidden, false);
  assert.match(els['#previewRiskCompare'].textContent, /От нач\.:.*1[,.]5%/);

  // Switch to initial capital base without changing qty yet: primary flips to 1,5%, comparison shows 1% of current
  TJ.app.state.riskBase = 'initial';
  TJ.app.updateTradePreview();
  assert.match(els['#tradeCapitalMeta'].textContent, /Нач\. капитал.*10\s*000/);
  assert.equal(btnCurrent.classList.contains('active'), false);
  assert.equal(btnInitial.classList.contains('active'), true);
  assert.match(els['#previewRisk'].textContent, /\$150.*1[,.]5%/);
  assert.match(els['#previewRiskCompare'].textContent, /От тек\.:.*1%/);

  // Click 1% in initial capital mode: 1% of $10,000 = $100 => qty 20, comparison shows 0,67% of current
  TJ.app.applyRiskPercentSizing(1);
  assert.equal(els['#tradeQty'].value, '20');
  assert.match(els['#previewRisk'].textContent, /\$100.*1%/);
  assert.match(els['#previewRiskCompare'].textContent, /От тек\.:.*0[,.]67%/);

  // When current == initial, secondary comparison stays hidden
  TJ.store.state.trades = [];
  TJ.app.updateTradePreview();
  assert.equal(els['#previewRiskCompare'].hidden, true);
});

test('handleCrossTabSync shows conflict banner while trade modal is open and ignores own tabId (FIX-04)', async function () {
  const banner = { hidden: true };
  const tradeModal = { hidden: false };
  const { TJ } = loadApp({
    '#syncConflictBanner': banner,
    '#tradeModal': tradeModal
  });
  // Own tab event is ignored
  assert.equal(await TJ.app.handleCrossTabSync({ type: 'saved', rev: 5, tabId: TJ.store.TAB_ID }), false);
  assert.equal(banner.hidden, true);
  // External tab event while editor is open shows conflict banner without overwriting editor
  assert.equal(await TJ.app.handleCrossTabSync({ type: 'saved', rev: 5, tabId: 'other-tab' }), false);
  assert.equal(banner.hidden, false);
});

test('collectProtectedScreenshotRefs gathers open-modal and localStorage draft file refs (FIX-05)', function () {
  const { TJ, storage } = loadApp();
  TJ.app.state.screenshots = [
    { src: 'file:screenshots/modal-1.png', label: 'Entry' },
    { src: 'file:screenshots/../escape.png', label: 'Bad' }
  ];
  storage.setItem('tradejournal.draft.v1.acc-1.new', JSON.stringify({
    screenshot: 'file:screenshots/legacy-draft.webp',
    screenshots: [
      { src: 'file:screenshots/draft-2.jpg', label: 'HTF' },
      { src: 'idb:screenshots/web-only', label: '' }
    ]
  }));
  const refs = Array.from(TJ.app.collectProtectedScreenshotRefs()).sort();
  assert.deepEqual(refs, [
    'file:screenshots/draft-2.jpg',
    'file:screenshots/legacy-draft.webp',
    'file:screenshots/modal-1.png'
  ]);
});

test('discardTradeDraft restores state.screenshots from baseline and clears previews (FIX-06)', async function () {
  const noopEl = function () {
    const classes = new Set();
    return {
      value: '',
      textContent: '',
      innerHTML: '',
      hidden: false,
      disabled: false,
      dataset: {},
      style: {},
      classList: {
        add: function (c) { classes.add(c); },
        remove: function (c) { classes.delete(c); },
        toggle: function (c, force) { if (force === undefined ? !classes.has(c) : force) classes.add(c); else classes.delete(c); },
        contains: function (c) { return classes.has(c); }
      },
      querySelector: function () { return null; },
      querySelectorAll: function () { return []; },
      appendChild: function () {},
      addEventListener: function () {},
      setAttribute: function () {},
      removeAttribute: function () {},
      getAttribute: function () { return null; },
      remove: function () {}
    };
  };
  const els = {};
  const ids = [
    '#tradeDate', '#tradeTime', '#tradeSymbol', '#tradeSide', '#tradeEntry', '#tradeExit',
    '#tradeExitDate', '#tradeStop', '#tradeCurrentStop', '#tradeTarget', '#tradeQty',
    '#tradeMultiplier', '#tradeFees', '#tradeSetup', '#tradeEmotion', '#tradePlan',
    '#tradeTags', '#tradeNotes', '#tradeError', '#tradeEntriesList', '#tradeEntriesSummary',
    '#tradeExitsList', '#tradeExitsSummary', '#tradeEntriesWrap', '#tradeExitsWrap',
    '#tradeChecklistWrap', '#tradeChecklistList', '#tradeDraftBanner', '#discardDraftBtn',
    '#previewPnl', '#previewR', '#previewRR', '#previewRisk', '#previewRiskCompare',
    '#previewStatus', '#tradeCapitalMeta', '#tradeRiskBar', '#tradeFeeBar',
    '#shotGrid', '#shotEmpty', '#shotAddBtn', '#shotCountBadge', '#shotField', '#toasts',
    '#tradeRiskBaseToggle'
  ];
  ids.forEach(function (id) { els[id] = noopEl(); });
  const { TJ, sandbox } = loadApp(els);
  sandbox.setTimeout = function (fn, ms) {
    const t = setTimeout(fn, ms);
    if (t && typeof t.unref === 'function') t.unref();
    return t;
  };
  sandbox.document.createElement = function () { return noopEl(); };
  sandbox.document.querySelectorAll = function () { return []; };
  sandbox.document.getElementById = function (id) { return els['#' + id] || noopEl(); };
  sandbox.document.contains = function () { return true; };
  const origQuery1 = sandbox.document.querySelector;
  sandbox.document.querySelector = function (sel) { return origQuery1(sel) || noopEl(); };

  TJ.app.state.tradeBaseline = {
    date: '2026-04-01', time: '10:00', symbol: 'BTCUSD', side: 'long',
    entry: '100', exit: '', exitDate: '', stop: '95', currentStop: '', target: '115',
    qty: '1', multiplier: '1', fees: '0', setup: '', emotion: '', plan: '5', tags: '', notes: '',
    entries: [], exits: [], checklist: []
  };
  TJ.app.state.tradeBaselineScreenshots = [{ src: 'data:image/png;base64,AAAA', label: 'Entry' }];
  TJ.app.state.screenshots = [];
  TJ.app.state.screenshotPreviews = { stale: 'data:image/png;base64,BBBB' };
  TJ.app.state.tradeDirty = true;

  TJ.app.discardTradeDraft();
  await new Promise(function (resolve) { setTimeout(resolve, 10); });

  assert.equal(TJ.app.state.screenshots.length, 1);
  assert.equal(TJ.app.state.screenshots[0].src, 'data:image/png;base64,AAAA');
  assert.equal(TJ.app.state.screenshots[0].label, 'Entry');
  assert.equal(Object.prototype.hasOwnProperty.call(TJ.app.state.screenshotPreviews, 'stale'), false);
});

test('undo after deleting a trade or note restores into original account even after switching accounts (FIX-06)', async function () {
  const undoCallbacks = [];
  const noopEl = function () {
    const classes = new Set();
    return {
      value: '',
      textContent: '',
      innerHTML: '',
      hidden: true,
      disabled: false,
      dataset: {},
      style: {},
      classList: {
        add: function (c) { classes.add(c); },
        remove: function (c) { classes.delete(c); },
        toggle: function (c, force) { if (force === undefined ? !classes.has(c) : force) classes.add(c); else classes.delete(c); },
        contains: function (c) { return classes.has(c); }
      },
      querySelector: function (sel) {
        if (sel === '.toast-action') {
          return {
            addEventListener: function (evt, fn) {
              if (evt === 'click') undoCallbacks.push(fn);
            }
          };
        }
        return null;
      },
      querySelectorAll: function () { return []; },
      appendChild: function () {},
      addEventListener: function () {},
      setAttribute: function () {},
      removeAttribute: function () {},
      getAttribute: function () { return null; },
      focus: function () {},
      remove: function () {}
    };
  };
  const els = {
    '#confirmModal': noopEl(),
    '#confirmTitle': noopEl(),
    '#confirmText': noopEl(),
    '#confirmOk': noopEl(),
    '#confirmCancel': noopEl(),
    '#tradeModal': noopEl(),
    '#noteModal': noopEl(),
    '#toasts': noopEl()
  };
  const { TJ, sandbox } = loadApp(els);
  sandbox.setTimeout = function (fn, ms) {
    const t = setTimeout(fn, ms);
    if (t && typeof t.unref === 'function') t.unref();
    return t;
  };
  TJ.app.state.view = 'trades';
  sandbox.document.body = noopEl();
  sandbox.document.createElement = function () { return noopEl(); };
  sandbox.document.querySelectorAll = function () { return []; };
  sandbox.document.getElementById = function (id) { return els['#' + id] || noopEl(); };
  sandbox.document.contains = function () { return true; };
  const origQuery2 = sandbox.document.querySelector;
  sandbox.document.querySelector = function (sel) { return origQuery2(sel) || noopEl(); };

  const store = TJ.store;
  const accA = store.activeAccount();
  accA.trades = [store.normalizeTrade({
    id: 't-acc-a', date: '2026-04-01', symbol: 'ETHUSD', side: 'long', entry: 100, qty: 1
  })];
  accA.notes = [{ id: 'n-acc-a', date: '2026-04-01', mood: 'calm', title: 'A', text: 'Note A', tags: [] }];
  const accB = store.addAccount('Account B');
  store.setActiveAccount(accA.id);

  // Delete trade in Account A
  TJ.app.state.tradeId = 't-acc-a';
  TJ.app.state.tradeAccountId = accA.id;
  TJ.app.deleteTrade();
  TJ.app.resolveConfirm(true);
  await new Promise(function (r) { setTimeout(r, 20); });
  assert.equal(accA.trades.length, 0);

  // Delete note in Account A
  TJ.app.deleteNote('n-acc-a');
  TJ.app.resolveConfirm(true);
  await new Promise(function (r) { setTimeout(r, 20); });
  assert.equal(accA.notes.length, 0);

  // Switch active account to Account B before clicking Undo
  store.setActiveAccount(accB.id);
  assert.equal(undoCallbacks.length, 2);

  await undoCallbacks[0]();
  await undoCallbacks[1]();
  await new Promise(function (r) { setTimeout(r, 20); });

  assert.equal(accA.trades.length, 1);
  assert.equal(accA.trades[0].id, 't-acc-a');
  assert.equal(accB.trades.length, 0);
  assert.equal(accA.notes.length, 1);
  assert.equal(accA.notes[0].id, 'n-acc-a');
  assert.equal(accB.notes.length, 0);
});

test('exportCSV preserves micro-qty/multiplier, empty emotion, and neutralizes formula injection with leading whitespace/newline (FIX-08)', async function () {
  let capturedCsv = '';
  const desktopMock = {
    isDesktop: true,
    saveDownload: function (_filename, content) {
      capturedCsv = String(content || '');
      return Promise.resolve({ ok: true, canceled: false, path: '/tmp/out.csv' });
    }
  };
  const doc = fakeDocument();
  doc.readyState = 'loading';
  doc.createElement = function () {
    return { className: '', classList: { add: function () {} }, innerHTML: '', remove: function () {} };
  };
  const origQ = doc.querySelector;
  doc.querySelector = function (sel) {
    if (sel === '#toasts') return { appendChild: function () {} };
    return origQ.call(doc, sel);
  };
  const { TJ } = loadTradeJournal(['js/app.js'], {
    globals: { document: doc, setTimeout: function () { return 0; } },
    desktop: desktopMock
  });

  TJ.store.state.trades = [
    TJ.store.normalizeTrade({
      id: 'c1', date: '2026-04-01', symbol: 'BTCUSD', side: 'long',
      entry: 65000.123456, qty: 0.01564, multiplier: 1e-9, emotion: '', notes: '\n=CMD()',
      exits: [{ id: 'e1', qty: 0.01564, price: 66000, date: '2026-04-01' }]
    }),
    TJ.store.normalizeTrade({
      id: 'c2', date: '2026-04-02', symbol: 'BTCUSD', side: 'long',
      entry: 65000, qty: 0.01566, multiplier: 1, emotion: '', notes: ' =SUM(1,2)',
      exits: [{ id: 'e2', qty: 0.01566, price: 66000, date: '2026-04-02' }]
    })
  ];

  await TJ.app.exportCSV();
  assert.ok(capturedCsv.length > 0);
  // Formula cells starting with newline or space + '=' must be prefixed with apostrophe
  assert.match(capturedCsv, /"'\n=CMD\(\)"/);
  assert.match(capturedCsv, /"' =SUM\(1,2\)"/);

  // Round-trip via csv.analyze preserves precision and empty emotion
  const analyzed = TJ.csv.analyze(capturedCsv, [], { timeZone: 'UTC' });
  assert.equal(analyzed.errors.length, 0, analyzed.errors.join('; '));
  assert.equal(analyzed.trades.length, 2);
  const byQty = analyzed.trades.slice().sort(function (a, b) { return a.qty - b.qty; });
  assert.equal(byQty[0].qty, 0.01564);
  assert.equal(byQty[0].multiplier, 1e-9);
  assert.equal(byQty[0].emotion, '');
  assert.equal(byQty[1].qty, 0.01566);
  assert.equal(byQty[1].emotion, '');
});

test('dateMode consistency: partial status preserved, entry charts stay in window, weekday insights match breakdown, exit month table splits partials (FIX-10)', function () {
  const els = {
    '#drawdownChip': { textContent: '', className: '' },
    '#insights': { innerHTML: '' },
    '#analyticsKpis': { innerHTML: '' },
    '#rHistogram': { innerHTML: '' },
    '#sideBreakdown': { innerHTML: '' },
    '#symbolBreakdown': { innerHTML: '' },
    '#setupBreakdown': { innerHTML: '' },
    '#weekdayBreakdown': { innerHTML: '' },
    '#emotionBreakdown': { innerHTML: '' },
    '#sessionBreakdown': { innerHTML: '' },
    '#qualityBlock': { innerHTML: '' },
    '#setupTableBody': { innerHTML: '' },
    '#monthTableBody': { innerHTML: '' },
    '#tagTableBody': { innerHTML: '' }
  };
  const { TJ } = loadApp(els);
  const store = TJ.store;

  // 1) Open partial trade split across March and April must stay status='partial' when projected for April
  store.state.trades = [
    store.normalizeTrade({
      id: 'open-partial',
      date: '2026-03-28',
      symbol: 'BTCUSD',
      side: 'long',
      entry: 100,
      qty: 10,
      exits: [
        { id: 'e1', qty: 3, price: 110, date: '2026-03-29' },
        { id: 'e2', qty: 2, price: 120, date: '2026-04-05' }
      ]
    })
  ];
  TJ.app.state.dateMode = 'exit';
  TJ.app.state.period = 'custom';
  TJ.app.state.periodFrom = '2026-04-01';
  TJ.app.state.periodTo = '2026-04-30';
  const aprExit = TJ.app.buildPeriodMetrics();
  assert.equal(aprExit.filtered.length, 1);
  assert.equal(store.tradeStatus(aprExit.filtered[0]), 'partial');
  assert.equal(aprExit.m.partials, 1);

  // 2) In exit mode with period='all', renderMonthTable splits partial exits into both March (+30) and April (+40)
  TJ.app.state.period = 'all';
  TJ.app.renderAnalytics();
  assert.match(els['#monthTableBody'].innerHTML, /30[,.]00/);
  assert.match(els['#monthTableBody'].innerHTML, /40[,.]00/);

  // 3) In entry mode for April: trade entered 2026-04-30 and exited 2026-05-05 stays inside April on charts
  store.state.trades = [
    // Two Monday entries that exit on Wednesday with losses (-20 each) and two Tuesday entries that exit on Monday with wins (+30 each)
    store.normalizeTrade({
      id: 'mon-1', date: '2026-04-06', symbol: 'EURUSD', side: 'long', entry: 100, qty: 1,
      exits: [{ id: 'x1', qty: 1, price: 80, date: '2026-04-08' }]
    }),
    store.normalizeTrade({
      id: 'mon-2', date: '2026-04-13', symbol: 'EURUSD', side: 'long', entry: 100, qty: 1,
      exits: [{ id: 'x2', qty: 1, price: 80, date: '2026-04-15' }]
    }),
    store.normalizeTrade({
      id: 'tue-1', date: '2026-04-07', symbol: 'GBPUSD', side: 'long', entry: 100, qty: 1,
      exits: [{ id: 'x3', qty: 1, price: 130, date: '2026-04-13' }]
    }),
    store.normalizeTrade({
      id: 'tue-2', date: '2026-04-14', symbol: 'GBPUSD', side: 'long', entry: 100, qty: 1,
      exits: [{ id: 'x4', qty: 1, price: 130, date: '2026-04-20' }]
    }),
    store.normalizeTrade({
      id: 'apr-30', date: '2026-04-30', symbol: 'GBPUSD', side: 'long', entry: 100, qty: 1,
      exits: [{ id: 'x5', qty: 1, price: 130, date: '2026-05-05' }]
    })
  ];
  TJ.app.state.dateMode = 'entry';
  TJ.app.state.period = 'custom';
  TJ.app.state.periodFrom = '2026-04-01';
  TJ.app.state.periodTo = '2026-04-30';
  const aprEntry = TJ.app.buildPeriodMetrics();

  // Insights in entry mode must report Monday (Пн) as weakest weekday (matching #weekdayBreakdown), NOT Wednesday (Ср)
  const insights = TJ.app.buildInsights(aprEntry.m);
  const weak = insights.find(function (i) { return i.text.indexOf('Самый слабый день') !== -1; });
  assert.ok(weak, 'expected weakest weekday insight');
  assert.match(weak.text, /<b>Пн<\/b>/);

  // Charts in entry mode must plot the Apr 30 trade on 2026-04-30, never spilling onto 2026-05-05
  const eqPts = TJ.app.buildEquityPoints(aprEntry.filtered, aprEntry.base);
  const dailyPts = TJ.app.dailySeries(aprEntry.filtered, 30);
  assert.equal(eqPts.some(function (p) { return p.label === '2026-05-05'; }), false);
  assert.equal(dailyPts.some(function (p) { return p.label === '2026-05-05'; }), false);
  assert.equal(dailyPts.some(function (p) { return p.label === '2026-04-30'; }), true);
});

test('FIX-11: preset bars update DOM in place without eating clicks, single-entry risk sizing stays synced, and switchAccount resets calculator', async function () {
  function makePresetBar() {
    let html = '';
    let writes = 0;
    let children = [];
    function makeClassList(initial) {
      const set = new Set((initial || '').split(/\s+/).filter(Boolean));
      return {
        add: function (c) { set.add(c); },
        remove: function (c) { set.delete(c); },
        toggle: function (c, force) {
          if (force === undefined) {
            if (set.has(c)) { set.delete(c); return false; }
            set.add(c); return true;
          }
          if (force) set.add(c); else set.delete(c);
          return Boolean(force);
        },
        contains: function (c) { return set.has(c); }
      };
    }
    return {
      get writes() { return writes; },
      get children() { return children; },
      get innerHTML() { return html; },
      set innerHTML(val) {
        writes += 1;
        html = String(val);
        children = [];
        const attrVal = function (attrs, name) {
          const re = new RegExp('\\b' + name + '="([^"]*)"');
          const mAttr = re.exec(attrs);
          return mAttr ? mAttr[1] : '';
        };
        const riskRe = /<button\b([^>]*)>([^<]*)<\/button>/g;
        let m;
        while ((m = riskRe.exec(html)) !== null) {
          const attrs = m[1];
          const riskPct = attrVal(attrs, 'data-risk-pct');
          if (!riskPct) continue;
          children.push({
            tagName: 'BUTTON',
            classList: makeClassList(attrVal(attrs, 'class')),
            dataset: { riskPct: riskPct },
            disabled: /\bdisabled\b/.test(attrs),
            title: attrVal(attrs, 'title'),
            textContent: m[2]
          });
        }
        html.split(/(?=<span\b[^>]*\bdata-fee-value=)/).forEach(function (chunk) {
          const fm = /^<span\b([^>]*)>([\s\S]*)<\/span>\s*$/.exec(chunk);
          if (!fm) return;
          const attrs = fm[1];
          const feeValue = attrVal(attrs, 'data-fee-value');
          if (!feeValue) return;
          const hasRemove = /data-remove-fee-preset=/.test(fm[2]);
          children.push({
            tagName: 'SPAN',
            classList: makeClassList(attrVal(attrs, 'class')),
            dataset: { feeValue: feeValue, feeLabel: attrVal(attrs, 'data-fee-label') },
            querySelector: function (sel) {
              if (sel === '[data-remove-fee-preset]') return hasRemove ? {} : null;
              return null;
            }
          });
        });
      },
      querySelectorAll: function (sel) {
        if (sel === 'button[data-risk-pct]') return children.filter(function (c) { return c.tagName === 'BUTTON'; });
        if (sel === '[data-fee-value]') return children.filter(function (c) { return c.tagName === 'SPAN'; });
        return [];
      }
    };
  }

  const riskBar = makePresetBar();
  const feeBar = makePresetBar();
  const els = {
    '#riskPresetsBar': riskBar,
    '#feePresetsBar': feeBar,
    '#tradeCapitalMeta': { textContent: '' },
    '#riskBaseSegmented': { querySelectorAll: function () { return []; } },
    '#tradeSide': { value: 'long' },
    '#tradeEntry': { value: '100', readOnly: false },
    '#tradeStop': { value: '95' },
    '#tradeCurrentStop': { value: '' },
    '#tradeTarget': { value: '' },
    '#tradeQty': { value: '', readOnly: false },
    '#tradeMultiplier': { value: '1' },
    '#tradeFees': { value: '0' },
    '#tradeDate': { value: '2026-04-10' },
    '#previewRisk': { textContent: '', className: '' },
    '#previewPnl': { textContent: '', className: '' },
    '#previewR': { textContent: '', className: '' },
    '#previewRR': { textContent: '', className: '' },
    '#previewRemaining': { textContent: '', className: '' },
    '#exitsHint': { textContent: '' },
    '#closeRemainingBtn': { disabled: false },
    '#entriesEditor': { hidden: true, innerHTML: '' },
    '#positionHistory': { hidden: true, innerHTML: '' },
    '#entriesHint': { textContent: '' },
    '#tradeModal': { hidden: true },
    '#sidebarBalance': { textContent: '' },
    '#sidebarDelta': { textContent: '', classList: { toggle: function () {} } },
    '#sidebarToday': { innerHTML: '' },
    '#navTradesCount': { textContent: '' },
    '#sidebarAccountSelect': { innerHTML: '', value: '' },
    '#calcBalance': { value: '99999' },
    '#calcRisk': { value: '5' },
    '#calcPointValue': { value: '1' },
    '#calcEntry': { value: '100' },
    '#calcStop': { value: '95' },
    '#calcTarget': { value: '115' },
    '#calcBalanceBaseBtns': { querySelectorAll: function () { return []; } },
    '#calcError': { hidden: true, textContent: '' },
    '#calcQtyValue': { textContent: '' },
    '#calcRiskAmount': { textContent: '' },
    '#calcNotional': { textContent: '' },
    '#calcLoss': { textContent: '' },
    '#calcProfit': { textContent: '' },
    '#calcRR': { textContent: '' },
    '#rrVisual': { hidden: true },
    '#rrRisk': { style: { flexBasis: '' } },
    '#rrReward': { style: { flexBasis: '' } },
    '#rrRisk span': { textContent: '' },
    '#rrReward span': { textContent: '' },
    '#calcHint': { textContent: '', style: { display: '' } },
    '#toasts': { appendChild: function () {} }
  };
  const { TJ, sandbox } = loadApp(els);
  sandbox.document.createElement = function () {
    return {
      className: '',
      innerHTML: '',
      textContent: '',
      classList: { add: function () {}, remove: function () {}, toggle: function () {} },
      style: {},
      setAttribute: function () {},
      remove: function () {}
    };
  };
  const realSetTimeout = sandbox.setTimeout;
  sandbox.setTimeout = function (fn, ms) {
    const t = realSetTimeout(fn, ms);
    if (t && typeof t.unref === 'function') t.unref();
    return t;
  };
  const store = TJ.store;
  store.state.settings.startBalance = 10000;
  store.state.settings.riskPercent = 1;
  store.state.settings.feePresets = [2.5];

  // (a) Risk presets & fee presets must preserve DOM button references across value changes
  TJ.app.renderRiskPresets();
  assert.equal(riskBar.writes, 1);
  const firstRiskBtn = riskBar.children[1]; // 1%
  assert.ok(firstRiskBtn);
  els['#tradeQty'].value = '20'; // risk = 5 * 20 = 100 = 1% of 10000
  TJ.app.renderRiskPresets();
  assert.equal(riskBar.writes, 1, 'renderRiskPresets should update existing buttons in place without replacing innerHTML');
  assert.strictEqual(riskBar.children[1], firstRiskBtn);
  assert.equal(firstRiskBtn.classList.contains('active'), true);

  TJ.app.renderFeePresets();
  assert.equal(feeBar.writes, 1);
  const secondFeeChip = feeBar.children[1]; // $2.5
  assert.ok(secondFeeChip);
  els['#tradeFees'].value = '2.5';
  TJ.app.renderFeePresets();
  assert.equal(feeBar.writes, 1, 'renderFeePresets should update existing chips in place without replacing innerHTML');
  assert.strictEqual(feeBar.children[1], secondFeeChip);
  assert.equal(secondFeeChip.classList.contains('active'), true);

  // (b) When state.tradeEntries.length === 1, applyRiskPercentSizing must update state.tradeEntries[0].qty too
  TJ.app.state.tradeEntries = [{ id: 'ent-1', qty: '5', price: '100', date: '2026-04-10' }];
  TJ.app.applyRiskPercentSizing(2); // 2% of 10000 = 200 / (100-95) = 40
  assert.equal(TJ.app.state.tradeEntries[0].qty, '40');
  assert.equal(els['#tradeQty'].value, '40');

  // (c) switchAccount resets calculator custom balance/risk and updates fields to new account settings
  const acc2 = store.addAccount('Prop 50k');
  acc2.settings.startBalance = 50000;
  acc2.settings.riskPercent = 0.5;
  const firstAccId = store.state.accounts[0].id;
  store.setActiveAccount(firstAccId);
  els['#calcBalance'].value = '77777';
  els['#calcRisk'].value = '3.5';
  TJ.app.state.view = 'calculator';
  await TJ.app.switchAccount(acc2.id);
  assert.equal(els['#calcBalance'].value, '50000');
  assert.equal(els['#calcRisk'].value, '0.5');
});

test('FIX-15: desktop-bridge serializes mutating storage operations through a single queue', async function () {
  const order = [];
  let releaseRestore;
  const invoke = function (cmd) {
    order.push('start:' + cmd);
    if (cmd === 'storage_restore') {
      return new Promise(function (resolve) {
        releaseRestore = function () {
          order.push('end:' + cmd);
          resolve('{}');
        };
      });
    }
    return Promise.resolve().then(function () {
      order.push('end:' + cmd);
      return cmd === 'storage_cleanup_unused' ? { deleted_count: 0 } : true;
    });
  };
  const { sandbox } = loadTradeJournal(['js/desktop-bridge.js'], {
    globals: {
      __TAURI__: { core: { invoke: invoke } },
      navigator: { userAgent: 'Windows' }
    }
  });
  const desk = sandbox.window.tradeJournalDesktop;
  const pRestore = desk.restoreBackup('journal-1-manual.json');
  const pSave = desk.save('{"version":4}');
  const pCleanup = desk.cleanupUnusedScreenshots(['a.png'], []);
  await new Promise(function (r) { setTimeout(r, 15); });
  assert.deepEqual(order, ['start:storage_restore'], 'save and cleanup must wait for in-flight restoreBackup');
  releaseRestore();
  await Promise.all([pRestore, pSave, pCleanup]);
  assert.deepEqual(order, [
    'start:storage_restore',
    'end:storage_restore',
    'start:storage_save',
    'end:storage_save',
    'start:storage_cleanup_unused',
    'end:storage_cleanup_unused'
  ]);
});

test('FIX-16: partial trade capital risk preview, zero limits, target===entry error, and autumn DST timeUtc preservation', async function () {
  const els = {
    '#tradeSide': { value: 'long' },
    '#tradeEntry': { value: '100', focus: function () {} },
    '#tradeStop': { value: '95', focus: function () {} },
    '#tradeCurrentStop': { value: '' },
    '#tradeTarget': { value: '115' },
    '#tradeQty': { value: '100' }, // full risk = 500 = 5% of 10000
    '#tradeMultiplier': { value: '1' },
    '#tradeFees': { value: '0' },
    '#tradeDate': { value: '2026-10-25' },
    '#tradeTime': { value: '02:30' },
    '#tradeSymbol': { value: 'BTCUSD' },
    '#tradeSetup': { value: '' },
    '#tradeEmotion': { value: '' },
    '#tradeDiscipline': { value: '0' },
    '#tradeTags': { value: '' },
    '#tradeNotes': { value: 'updated note' },
    '#tradeError': { hidden: true, textContent: '' },
    '#tradeCapitalMeta': { textContent: '' },
    '#riskPresetsBar': { innerHTML: '' },
    '#feePresetsBar': { innerHTML: '' },
    '#previewRisk': { textContent: '', className: '' },
    '#previewRiskCompare': { textContent: '', hidden: true },
    '#previewPnl': { textContent: '', className: '' },
    '#previewR': { textContent: '', className: '' },
    '#previewRR': { textContent: '', className: '' },
    '#previewRemaining': { textContent: '', className: '' },
    '#exitsHint': { textContent: '' },
    '#closeRemainingBtn': { disabled: false },
    '#positionHistory': { hidden: true, innerHTML: '' },
    '#kpiGrid': { innerHTML: '' },
    '#calcBalance': { value: '10000' },
    '#calcRisk': { value: '1' },
    '#calcEntry': { value: '100' },
    '#calcStop': { value: '95' },
    '#calcTarget': { value: '100' }, // target === entry
    '#calcPointValue': { value: '1' },
    '#calcQtyValue': { textContent: '' },
    '#calcNotional': { textContent: '' },
    '#calcRiskAmount': { textContent: '' },
    '#calcLoss': { textContent: '' },
    '#calcProfit': { textContent: '' },
    '#calcRR': { textContent: '' },
    '#calcError': { hidden: true, textContent: '' },
    '#rrVisual': { hidden: true },
    '#rrRisk': { style: { flexBasis: '' } },
    '#rrReward': { style: { flexBasis: '' } },
    '#rrRisk span': { textContent: '' },
    '#rrReward span': { textContent: '' },
    '#calcHint': { textContent: '', style: { display: '' } },
    '#toasts': { appendChild: function () {} }
  };
  const { TJ, sandbox } = loadApp(els);
  const realSetTimeout = sandbox.setTimeout;
  sandbox.setTimeout = function (fn, ms) {
    const t = realSetTimeout(fn, ms);
    if (t && typeof t.unref === 'function') t.unref();
    return t;
  };
  sandbox.document.createElement = function () {
    return {
      className: '', innerHTML: '', textContent: '',
      classList: { add: function () {}, remove: function () {}, toggle: function () {} },
      style: {}, setAttribute: function () {}, remove: function () {}
    };
  };
  const s = TJ.store;
  s.state.settings = Object.assign({}, s.state.settings, {
    startBalance: 10000,
    riskPercent: 1,
    dailyLossLimit: 0,
    timezone: 'Europe/Berlin'
  });

  // 1) Partial trade (exited 10 of 100): #previewRisk must show full risk ($500 / 5%, class 'neg'), not 0.5%!
  TJ.app.state.tradeExits = [{ id: 'ex1', qty: '10', price: '110', date: '2026-10-25' }];
  TJ.app.updateTradePreview();
  assert.match(els['#previewRisk'].textContent, /500/);
  assert.equal(els['#previewRisk'].className, 'neg');

  // 2) riskPercent = 0 disables risk-limit violation coloring instead of falling back to 1%
  s.state.settings.riskPercent = 0;
  TJ.app.updateTradePreview();
  assert.equal(els['#previewRisk'].className, 'neutral');

  // 3) dailyLossLimit = 0 disables open-risk red highlight instead of falling back to 3%
  s.state.trades = [
    s.normalizeTrade({ id: 'open-1', date: '2026-10-25', symbol: 'BTC', side: 'long', entry: 100, stop: 95, qty: 100, exits: [] })
  ];
  TJ.app.renderKpis(s.metrics([], 10000), 10000);
  assert.doesNotMatch(els['#kpiGrid'].innerHTML, /Открытый риск<\/span><strong class="kpi-value neg"/);

  // 4) calcUpdate rejects target === entry with a clear error
  TJ.app.calcUpdate();
  assert.equal(els['#calcError'].hidden, false);
  assert.match(els['#calcError'].textContent, /Тейк-профит/);

  // 5) saveTrade preserves existing.timeUtc on autumn DST (first occurrence 00:30Z) when date/time unchanged
  const dstTrade = s.normalizeTrade({
    id: 'dst-edit-1',
    date: '2026-10-25',
    time: '02:30',
    timeUtc: '2026-10-25T00:30:00.000Z', // CEST (first 02:30 occurrence)
    symbol: 'BTCUSD',
    side: 'long',
    entry: 100,
    qty: 1,
    exits: []
  }, { timeZone: 'Europe/Berlin' });
  s.state.trades = [dstTrade];
  TJ.app.state.editingTradeId = 'dst-edit-1';
  TJ.app.state.tradeExits = [];
  TJ.app.state.tradeEntries = [];
  await TJ.app.saveTrade({ preventDefault: function () {} });
  assert.equal(s.state.trades[0].timeUtc, '2026-10-25T00:30:00.000Z');
});

test('FIX-17: buildInsights is safe against $-metacharacters and {pnl} injection and skips user text from i18n', function () {
  const els = { '#kpiGrid': { innerHTML: '' } };
  const { TJ } = loadApp(els);
  const s = TJ.store;
  const evilSetup = '$`{pnl}$&';
  const trades = [
    s.normalizeTrade({ id: 'i1', date: '2026-04-01', symbol: 'BTCUSD', side: 'long', entry: 100, qty: 1, setup: evilSetup, exits: [{ qty: 1, price: 150, date: '2026-04-01' }] }),
    s.normalizeTrade({ id: 'i2', date: '2026-04-02', symbol: 'BTCUSD', side: 'long', entry: 100, qty: 1, setup: evilSetup, exits: [{ qty: 1, price: 160, date: '2026-04-02' }] }),
    s.normalizeTrade({ id: 'i3', date: '2026-04-03', symbol: 'BTCUSD', side: 'long', entry: 100, qty: 1, setup: evilSetup, exits: [{ qty: 1, price: 170, date: '2026-04-03' }] })
  ];
  const m = s.metrics(trades, 10000);
  const insights = TJ.app.buildInsights(m);
  const best = insights.find(function (item) { return item.text.indexOf('Лучший сетап') !== -1; });
  assert.ok(best, 'expected best setup insight');
  assert.match(best.text, /<span data-i18n-skip>\$`\{pnl\}\$&amp;<\/span>/);
  assert.doesNotMatch(best.text, /Лучший сетап.*Лучший сетап/);
});

test('FIX-18: saveAccount/saveProfile/saveSettings roll back state on persist failure and partial rows separate labels', async function () {
  const els = {
    '#accountName': { value: 'Duplicate Test' },
    '#accountError': { hidden: true, textContent: '' },
    '#profileName': { value: 'New Trader' },
    '#profileSavedAt': { textContent: '' },
    '#sidebarBalance': { textContent: '' },
    '#sidebarDelta': { textContent: '', classList: { toggle: function () {} } },
    '#sidebarToday': { innerHTML: '' },
    '#navTradesCount': { textContent: '' },
    '#sidebarAccountSelect': { innerHTML: '', value: '' },
    '#toasts': { appendChild: function () {} }
  };
  const { TJ, sandbox } = loadApp(els);
  const realSetTimeout = sandbox.setTimeout;
  sandbox.setTimeout = function (fn, ms) {
    const t = realSetTimeout(fn, ms);
    if (t && typeof t.unref === 'function') t.unref();
    return t;
  };
  sandbox.document.createElement = function () {
    return {
      className: '', innerHTML: '', textContent: '',
      classList: { add: function () {}, remove: function () {}, toggle: function () {} },
      style: {}, setAttribute: function () {}, remove: function () {}
    };
  };
  const s = TJ.store;
  const origSave = s.save;
  s.save = async function () { return false; };

  try {
    const initialCount = s.state.accounts.length;
    const origProfile = Object.assign({}, s.state.profile);
    TJ.app.state.accountModalMode = 'create';
    await TJ.app.saveAccount({ preventDefault: function () {} });
    assert.equal(s.state.accounts.length, initialCount, 'failed saveAccount create must roll back added account');

    TJ.app.state.profileAvatarDraft = 'data:image/png;base64,AAAA';
    await TJ.app.saveProfile({ preventDefault: function () {} });
    assert.equal(s.state.profile.name, origProfile.name, 'failed saveProfile must roll back profile name');
    assert.equal(s.state.profile.avatar, origProfile.avatar, 'failed saveProfile must roll back avatar');
  } finally {
    s.save = origSave;
  }

  // Partial trade row must separate price/PnL from .exit-remain badge with whitespace
  const partialTrade = s.normalizeTrade({
    id: 'p-1', date: '2026-04-10', symbol: 'BTC', side: 'long', entry: 100, qty: 10,
    exits: [{ id: 'x1', qty: 4, price: 110, date: '2026-04-10' }]
  });
  const html = TJ.app.tradeRowHtml(partialTrade);
  assert.match(html, /<\/span> <small class="exit-remain">/);
});

test('IDEA-02: buildPeriodReportHtml builds printable HTML with KPIs, SVG equity curve, setups, notes, and XSS escaping', function () {
  const els = {};
  const { TJ } = loadApp(els);
  const s = TJ.store;
  s.renameAccount(s.state.activeAccountId, '<b>Main</b>');
  s.state.trades = [
    s.normalizeTrade({
      id: 'rep-1', date: '2026-04-02', symbol: 'BTCUSD', side: 'long', entry: 100, stop: 95, qty: 10,
      setup: 'Breakout <script>alert(1)</script>',
      exits: [{ id: 'e1', qty: 10, price: 115, date: '2026-04-03' }]
    }),
    s.normalizeTrade({
      id: 'rep-2', date: '2026-04-05', symbol: 'ETHUSD', side: 'short', entry: 200, stop: 210, qty: 5,
      setup: 'Pullback',
      exits: [{ id: 'e2', qty: 5, price: 210, date: '2026-04-06' }]
    })
  ];
  s.state.notes = [
    { id: 'n1', date: '2026-04-03', mood: 'good', title: 'Great session', text: 'Followed <img src=x onerror=1> plan', tags: ['discipline'], createdAt: '2026-04-03T18:00:00Z' },
    { id: 'n2', date: '2026-02-01', mood: 'bad', title: 'Out of range', text: 'Old note', tags: [], createdAt: '2026-02-01T18:00:00Z' }
  ];
  TJ.app.state.period = 'custom';
  TJ.app.state.periodFrom = '2026-04-01';
  TJ.app.state.periodTo = '2026-04-30';
  TJ.app.state.dateMode = 'exit';

  const html = TJ.app.buildPeriodReportHtml();
  assert.match(html, /&lt;b&gt;Main&lt;\/b&gt;/);
  assert.match(html, /<svg\b[^>]*class="report-equity-svg"/);
  assert.match(html, /<polyline\b/);
  assert.match(html, /Breakout &lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /Great session/);
  assert.match(html, /&lt;img src=x onerror=1&gt;/);
  assert.doesNotMatch(html, /Out of range/);
});

test('IDEA-05: calendar highlights unreviewed trading days and day panel prefills day review note summary', function () {
  const els = {
    '#calTitle': { textContent: '' },
    '#calWeekdays': { innerHTML: '' },
    '#calSummary': { innerHTML: '' },
    '#calGrid': { innerHTML: '' },
    '#dayCard': { innerHTML: '' }
  };
  const { TJ } = loadApp(els);
  const s = TJ.store;
  s.state.trades = [
    s.normalizeTrade({ id: 'c1', date: '2026-04-10', time: '10:00', symbol: 'BTCUSD', side: 'long', entry: 100, qty: 2, exits: [{ id: 'x1', qty: 2, price: 130, date: '2026-04-10' }] }),
    s.normalizeTrade({ id: 'c2', date: '2026-04-11', time: '11:00', symbol: 'ETHUSD', side: 'short', entry: 200, qty: 1, exits: [{ id: 'x2', qty: 1, price: 220, date: '2026-04-11' }] })
  ];
  s.state.notes = [
    { id: 'n1', date: '2026-04-11', mood: 'bad', title: 'Reviewed', text: 'Already reviewed', tags: [], createdAt: '2026-04-11T18:00:00Z' }
  ];
  TJ.app.state.calCursor = new Date(2026, 3, 1);
  TJ.app.state.selectedDay = '2026-04-10';
  TJ.app.renderCalendar();

  // 2026-04-10 has trades but no note -> soft review indicator; 2026-04-11 has note -> cal-note-dot
  assert.match(els['#calGrid'].innerHTML, /data-date="2026-04-10"[^>]*>[^]*?cal-review-dot/);
  assert.match(els['#calGrid'].innerHTML, /data-date="2026-04-11"[^>]*>[^]*?cal-note-dot/);
  assert.match(els['#dayCard'].innerHTML, /data-action="review-day" data-date="2026-04-10"/);
  assert.match(els['#dayCard'].innerHTML, /Заметка за этот день/);

  // Auto-summary preset contains date, PnL, trade list, and positive mood
  const preset = TJ.app.buildDayReviewPreset('2026-04-10');
  assert.equal(preset.date, '2026-04-10');
  assert.equal(preset.mood, 'good');
  assert.match(preset.text, /BTCUSD/);
  assert.match(preset.text, /60/);
  assert.ok(preset.tags.length > 0);
});

test('IDEA-07: buildPeriodComparison computes previous period deltas for winRate, avgR, drawdown, and setups', function () {
  const els = {
    '#comparePeriodToggle': { checked: false },
    '#analyticsCompareCard': { hidden: true, innerHTML: '' },
    '#drawdownChip': { textContent: '', className: '' },
    '#insights': { innerHTML: '' },
    '#analyticsKpis': { innerHTML: '' },
    '#rHistogram': { innerHTML: '' },
    '#sideBreakdown': { innerHTML: '' },
    '#symbolBreakdown': { innerHTML: '' },
    '#setupBreakdown': { innerHTML: '' },
    '#weekdayBreakdown': { innerHTML: '' },
    '#emotionBreakdown': { innerHTML: '' },
    '#sessionBreakdown': { innerHTML: '' },
    '#qualityBlock': { innerHTML: '' },
    '#setupTableBody': { innerHTML: '' },
    '#monthTableBody': { innerHTML: '' },
    '#tagTableBody': { innerHTML: '' }
  };
  const { TJ } = loadApp(els);
  const s = TJ.store;
  // Previous period (March 2026): 1 win +100 (+1R), 1 loss -100 (-1R) -> WR 50%, avgR 0, maxDD 100
  // Current period (April 2026): 2 wins +200 (+2R each) -> WR 100%, avgR +2R, maxDD 0
  s.state.trades = [
    s.normalizeTrade({ id: 'm1', date: '2026-03-05', symbol: 'BTC', side: 'long', entry: 100, stop: 90, qty: 10, setup: 'Breakout', exits: [{ id: 'e1', qty: 10, price: 110, date: '2026-03-05' }] }),
    s.normalizeTrade({ id: 'm2', date: '2026-03-10', symbol: 'BTC', side: 'long', entry: 100, stop: 90, qty: 10, setup: 'Breakout', exits: [{ id: 'e2', qty: 10, price: 90, date: '2026-03-10' }] }),
    s.normalizeTrade({ id: 'a1', date: '2026-04-05', symbol: 'BTC', side: 'long', entry: 100, stop: 90, qty: 10, setup: 'Breakout', exits: [{ id: 'e3', qty: 10, price: 120, date: '2026-04-05' }] }),
    s.normalizeTrade({ id: 'a2', date: '2026-04-12', symbol: 'BTC', side: 'long', entry: 100, stop: 90, qty: 10, setup: 'Breakout', exits: [{ id: 'e4', qty: 10, price: 120, date: '2026-04-12' }] })
  ];
  TJ.app.state.dateMode = 'exit';
  TJ.app.state.period = 'custom';
  TJ.app.state.periodFrom = '2026-04-01';
  TJ.app.state.periodTo = '2026-04-30';
  TJ.app.state.comparePeriods = true;

  const cmp = TJ.app.buildPeriodComparison();
  assert.ok(cmp, 'expected comparison object');
  assert.equal(cmp.prevRange.from, '2026-03-02');
  assert.equal(cmp.prevRange.to, '2026-03-31');
  assert.equal(cmp.deltas.winRate, 50);
  assert.equal(cmp.deltas.avgR, 2);
  assert.equal(cmp.deltas.maxDD, -100);
  assert.equal(cmp.setups.length, 1);
  assert.equal(cmp.setups[0].key, 'Breakout');
  assert.equal(cmp.setups[0].deltaPnl, 400);

  TJ.app.renderAnalytics();
  assert.equal(els['#analyticsCompareCard'].hidden, false);
  assert.match(els['#analyticsCompareCard'].innerHTML, /Breakout/);
  assert.match(els['#analyticsCompareCard'].innerHTML, /\+50/);
});

test('IDEA-08: encrypted JSON and ZIP exports decrypt and trigger import confirmation pipeline', async function () {
  let confirmTitle = '';
  let confirmText = '';
  let downloadedJson = null;
  let downloadedZipBytes = null;
  const toasts = { appendChild: function () {} };
  const els = {
    '#toasts': toasts,
    '#confirmModal': { hidden: true },
    '#confirmTitle': { set textContent(v) { confirmTitle = v; } },
    '#confirmText': { set textContent(v) { confirmText = v; } },
    '#confirmOk': { textContent: '', className: '' },
    '#confirmCancel': { focus: function () {} },
    '#backupMetaText': { textContent: '' }
  };
  const { TJ, sandbox } = loadApp(els);
  sandbox.document.createElement = function () {
    return {
      className: '',
      innerHTML: '',
      textContent: '',
      classList: { add: function () {}, remove: function () {}, toggle: function () {} },
      style: {},
      setAttribute: function () {},
      appendChild: function () {},
      querySelector: function () { return null; },
      addEventListener: function () {},
      remove: function () {}
    };
  };
  sandbox.document.getElementById = function (id) {
    return els['#' + id] || null;
  };
  sandbox.document.body = {
    classList: { add: function () {}, remove: function () {}, toggle: function () {}, contains: function () { return false; } },
    appendChild: function () {}
  };
  els['#confirmModal'].querySelector = function () { return null; };
  els['#confirmModal'].querySelectorAll = function () { return []; };
  sandbox.document.querySelectorAll = function () { return []; };
  TJ.utils.download = async function (name, content) {
    downloadedJson = { name: name, content: content };
    return { ok: true, canceled: false };
  };
  TJ.utils.downloadBytes = async function (name, bytes) {
    downloadedZipBytes = { name: name, bytes: bytes };
    return { ok: true, canceled: false };
  };
  TJ.store.state.trades = [
    TJ.store.normalizeTrade({ id: 'enc1', date: '2026-04-02', symbol: 'XAUUSD', side: 'long', entry: 2300, qty: 2 })
  ];

  // Encrypted JSON export -> importEncryptedEnvelope
  await TJ.app.exportJSON({ encrypt: true, password: 'VaultPassword#1' });
  assert.ok(downloadedJson, 'expected encrypted JSON download');
  assert.match(downloadedJson.name, /encrypted.*\.json$/);
  assert.equal(downloadedJson.content.includes('XAUUSD'), false);
  const jsonEnv = JSON.parse(downloadedJson.content);
  assert.equal(TJ.crypto.isEncryptedBackup(jsonEnv), true);
  assert.equal(jsonEnv.payloadType, 'json');

  const okJson = await TJ.app.importEncryptedEnvelope(jsonEnv, 'VaultPassword#1');
  assert.equal(okJson, true);
  assert.equal(confirmTitle, 'Импортировать данные?');
  assert.match(confirmText, /сделок 1/);
  TJ.app.resolveConfirm(false);

  // Encrypted ZIP export -> importEncryptedEnvelope
  confirmTitle = '';
  confirmText = '';
  await TJ.app.exportZIP({ encrypt: true, password: 'VaultPassword#2' });
  assert.ok(downloadedZipBytes, 'expected encrypted ZIP download');
  assert.match(downloadedZipBytes.name, /encrypted.*\.json$/);
  const zipEnvText = new TextDecoder('utf-8').decode(downloadedZipBytes.bytes);
  assert.equal(zipEnvText.includes('XAUUSD'), false);
  const zipEnv = JSON.parse(zipEnvText);
  assert.equal(TJ.crypto.isEncryptedBackup(zipEnv), true);
  assert.equal(zipEnv.payloadType, 'zip');

  const okZip = await TJ.app.importEncryptedEnvelope(zipEnv, 'VaultPassword#2');
  assert.equal(okZip, true);
  assert.equal(confirmTitle, 'Импортировать данные?');
  assert.match(confirmText, /сделок 1/);
  TJ.app.resolveConfirm(false);
});

test('TJ.symbols provides deduplicated crypto, forex, indices, commodities, and stocks without exchange names', function () {
  const { TJ } = loadApp();
  assert.ok(TJ.symbols.CRYPTO_PAIRS.length >= 180);
  assert.ok(TJ.symbols.CRYPTO_PAIRS.includes('BTCUSDT'));
  assert.ok(TJ.symbols.CRYPTO_PAIRS.includes('SOLUSDT'));
  assert.ok(TJ.symbols.CRYPTO_PAIRS.includes('PEPEUSDT'));
  assert.ok(TJ.symbols.CRYPTO_PAIRS.includes('HYPEUSDT'));
  assert.ok(TJ.symbols.CRYPTO_PAIRS.includes('SUIUSDT'));
  assert.ok(TJ.symbols.CRYPTO_PAIRS.includes('IPUSDT'));
  assert.ok(TJ.symbols.CRYPTO_PAIRS.includes('BERAUSDT'));
  assert.ok(TJ.symbols.CRYPTO_PAIRS.includes('TAOUSDT'));

  assert.ok(TJ.symbols.FOREX_PAIRS.includes('EURUSD'));
  assert.ok(TJ.symbols.FOREX_PAIRS.includes('GBPJPY'));
  assert.ok(TJ.symbols.INDEX_PAIRS.includes('SPX500'));
  assert.ok(TJ.symbols.INDEX_PAIRS.includes('NAS100'));
  assert.ok(TJ.symbols.INDEX_PAIRS.includes('GER40'));
  assert.ok(TJ.symbols.INDEX_PAIRS.includes('JP225'));
  assert.ok(TJ.symbols.COMMODITY_PAIRS.includes('XAUUSD'));
  assert.ok(TJ.symbols.COMMODITY_PAIRS.includes('SILVER'));
  assert.ok(TJ.symbols.COMMODITY_PAIRS.includes('USOIL'));
  assert.ok(TJ.symbols.STOCK_PAIRS.includes('AAPL'));
  assert.ok(TJ.symbols.STOCK_PAIRS.includes('NVDA'));
  assert.ok(TJ.symbols.STOCK_PAIRS.includes('TSLA'));

  const baseCatalog = TJ.symbols.getCatalog([]);
  const seen = new Set();
  baseCatalog.forEach(function (item) {
    assert.equal(seen.has(item.symbol), false, 'duplicate symbol in catalog: ' + item.symbol);
    seen.add(item.symbol);
    assert.ok(['crypto', 'forex', 'indices', 'commodities', 'stocks'].includes(item.group), 'unexpected group: ' + item.group);
    assert.doesNotMatch(item.group, /binance|bybit|okx/i);
  });
  assert.equal(seen.has('BTCUSD'), false);
  assert.equal(seen.has('ETHUSD'), false);

  const catalog = TJ.symbols.getCatalog(['mycoinusdt', 'BTCUSDT']);
  assert.equal(catalog[0].symbol, 'MYCOINUSDT');
  assert.equal(catalog[0].group, '');
  assert.equal(catalog[1].symbol, 'BTCUSDT');
  assert.equal(catalog[1].group, 'crypto');
  const btcEntries = catalog.filter(function (item) { return item.symbol === 'BTCUSDT'; });
  assert.equal(btcEntries.length, 1);
  assert.equal(catalog.some(function (item) { return item.group === 'history'; }), false);

  const uiLoaded = loadTradeJournal(['js/ui-widgets.js']);
  assert.ok(uiLoaded.TJ.ui);
  const uiSrc = readFileSync('js/ui-widgets.js', 'utf8');
  assert.doesNotMatch(uiSrc, /Binance|Bybit|OKX/i);
  assert.doesNotMatch(uiSrc, /history\s*:/i);
});

test('custom period comparison compares two arbitrary date ranges', function () {
  const { TJ } = loadApp();
  const s = TJ.store;
  s.state.trades = [
    s.normalizeTrade({ id: 'c1', date: '2026-01-10', symbol: 'BTCUSDT', side: 'long', entry: 100, qty: 1, exits: [{ qty: 1, price: 140, date: '2026-01-10' }] }),
    s.normalizeTrade({ id: 'c2', date: '2026-03-15', symbol: 'ETHUSDT', side: 'long', entry: 100, qty: 1, exits: [{ qty: 1, price: 90, date: '2026-03-15' }] })
  ];
  TJ.app.state.compareMode = 'custom';
  TJ.app.state.compareAFrom = '2026-03-01';
  TJ.app.state.compareATo = '2026-03-31';
  TJ.app.state.compareBFrom = '2026-01-01';
  TJ.app.state.compareBTo = '2026-01-31';

  const cmp = TJ.app.buildPeriodComparison();
  assert.ok(cmp);
  assert.equal(cmp.isCustom, true);
  assert.equal(cmp.currentRange.from, '2026-03-01');
  assert.equal(cmp.prevRange.from, '2026-01-01');
  assert.equal(cmp.current.net, -10);
  assert.equal(cmp.prev.net, 40);
  assert.equal(cmp.deltas.net, -50);
});

test('buildPeriodReportData respects reportPeriod and custom report dates', function () {
  const { TJ } = loadApp();
  const s = TJ.store;
  s.state.trades = [
    s.normalizeTrade({ id: 'r1', date: '2026-01-05', symbol: 'BTCUSDT', side: 'long', entry: 100, qty: 1, exits: [{ qty: 1, price: 120, date: '2026-01-05' }] }),
    s.normalizeTrade({ id: 'r2', date: '2026-02-05', symbol: 'ETHUSDT', side: 'long', entry: 100, qty: 1, exits: [{ qty: 1, price: 150, date: '2026-02-05' }] })
  ];
  TJ.app.state.period = 'all';
  TJ.app.state.reportPeriod = 'custom';
  TJ.app.state.reportFrom = '2026-02-01';
  TJ.app.state.reportTo = '2026-02-28';

  const report = TJ.app.buildPeriodReportData();
  assert.equal(report.range.from, '2026-02-01');
  assert.equal(report.range.to, '2026-02-28');
  assert.equal(report.kpis[0].value.includes('50'), true);
});

test('H-02 & M-13 & M-14 & M-15: TJ.ui widgets handle focus trap, Escape focus restore, label fallback, disabled skip, calendar focus, combobox ARIA, and data-i18n-skip', function () {
  function createRichDom() {
    const docListeners = new Map();
    function makeClassList() {
      const set = new Set();
      return {
        add: function () {
          for (let i = 0; i < arguments.length; i++) set.add(arguments[i]);
        },
        remove: function () {
          for (let i = 0; i < arguments.length; i++) set.delete(arguments[i]);
        },
        toggle: function (c, force) {
          if (force === undefined) {
            if (set.has(c)) { set.delete(c); return false; }
            set.add(c); return true;
          }
          if (force) set.add(c); else set.delete(c);
          return Boolean(force);
        },
        contains: function (c) { return set.has(c); }
      };
    }
    function matchesSelector(el, sel) {
      if (!el || el.nodeType !== 1) return false;
      const parts = sel.split(',').map(function (s) { return s.trim(); });
      return parts.some(function (part) {
        if (part === 'button:not([disabled])') return el.tagName === 'BUTTON' && !el.disabled;
        if (part === 'input:not([disabled]):not([type="hidden"])') return el.tagName === 'INPUT' && !el.disabled && el.type !== 'hidden';
        if (part.indexOf('button:not([disabled])') !== -1) return el.tagName === 'BUTTON' && !el.disabled;
        if (part.startsWith('.')) {
          const tokens = part.slice(1).split('.');
          return tokens.every(function (t) { return el.classList.contains(t); });
        }
        return el.tagName.toLowerCase() === part.toLowerCase();
      });
    }
    function makeNode(tag, text) {
      const listeners = new Map();
      const attrs = Object.create(null);
      const children = [];
      let textVal = text || '';
      const node = {
        nodeType: 1,
        tagName: String(tag || 'DIV').toUpperCase(),
        parentNode: null,
        childNodes: children,
        children: children,
        dataset: {},
        style: {},
        hidden: false,
        disabled: false,
        required: false,
        tabIndex: 0,
        value: '',
        type: '',
        selectedIndex: 0,
        options: [],
        attributes: attrs,
        listeners: listeners,
        get className() { return attrs.class || ''; },
        set className(v) {
          attrs.class = String(v);
          String(v).split(/\s+/).filter(Boolean).forEach(function (c) { node.classList.add(c); });
        },
        get textContent() {
          if (children.length) return children.map(function (c) { return c.textContent; }).join('');
          return textVal;
        },
        set textContent(v) {
          children.length = 0;
          textVal = String(v == null ? '' : v);
        },
        set innerHTML(v) {
          if (String(v) === '') {
            children.length = 0;
            textVal = '';
          } else {
            textVal = String(v);
          }
        },
        get innerHTML() { return textVal; },
        get nextSibling() {
          if (!this.parentNode) return null;
          const idx = this.parentNode.children.indexOf(this);
          return idx >= 0 ? (this.parentNode.children[idx + 1] || null) : null;
        },
        appendChild: function (child) {
          child.parentNode = this;
          children.push(child);
          return child;
        },
        removeChild: function (child) {
          const idx = children.indexOf(child);
          if (idx >= 0) children.splice(idx, 1);
          child.parentNode = null;
          return child;
        },
        insertBefore: function (child, ref) {
          child.parentNode = this;
          const idx = ref ? children.indexOf(ref) : -1;
          if (idx >= 0) children.splice(idx, 0, child);
          else children.push(child);
          return child;
        },
        setAttribute: function (k, v) { attrs[k] = String(v); if (k === 'id') node.id = String(v); },
        getAttribute: function (k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
        hasAttribute: function (k) { return Object.prototype.hasOwnProperty.call(attrs, k); },
        removeAttribute: function (k) { delete attrs[k]; },
        addEventListener: function (type, fn) {
          if (!listeners.has(type)) listeners.set(type, []);
          listeners.get(type).push(fn);
        },
        dispatchEvent: function (ev) {
          const list = listeners.get(ev.type) || [];
          list.forEach(function (fn) { fn.call(node, ev); });
          return true;
        },
        click: function () {
          node.dispatchEvent({ type: 'click', target: node, preventDefault: function () {} });
        },
        focus: function () { doc.activeElement = node; },
        select: function () {},
        closest: function (sel) {
          let cur = node;
          while (cur) {
            if (sel === 'label' && cur.tagName === 'LABEL') return cur;
            if (sel.startsWith('.') && cur.classList && cur.classList.contains(sel.slice(1))) return cur;
            if ((sel === '[hidden]' || sel === '.hidden') && (cur.hidden || (cur.classList && cur.classList.contains('hidden')))) return cur;
            cur = cur.parentNode;
          }
          return null;
        },
        contains: function (target) {
          let cur = target;
          while (cur) {
            if (cur === node) return true;
            cur = cur.parentNode;
          }
          return false;
        },
        getBoundingClientRect: function () { return { left: 10, top: 10, right: 160, bottom: 40, width: 150, height: 30 }; },
        querySelectorAll: function (sel) {
          const out = [];
          (function walk(el) {
            el.children.forEach(function (ch) {
              if (matchesSelector(ch, sel)) out.push(ch);
              walk(ch);
            });
          })(node);
          return out;
        },
        querySelector: function (sel) {
          return node.querySelectorAll(sel)[0] || null;
        }
      };
      node.classList = makeClassList(node);
      return node;
    }
    const body = makeNode('BODY');
    const doc = {
      readyState: 'loading',
      documentElement: makeNode('HTML'),
      body: body,
      activeElement: null,
      createElement: function (tag) { return makeNode(tag); },
      createTreeWalker: function () { return { nextNode: function () { return null; } }; },
      addEventListener: function (type, fn) {
        if (!docListeners.has(type)) docListeners.set(type, []);
        docListeners.get(type).push(fn);
      },
      dispatchDocEvent: function (type, ev) {
        const list = docListeners.get(type) || [];
        list.forEach(function (fn) { fn(ev); });
      },
      getElementById: function (id) {
        return body.querySelectorAll('*').find(function (el) { return el.id === id; }) || null;
      },
      querySelector: function (sel, root) {
        const scope = root || body;
        if (sel === '.modal-panel') return scope.querySelector('.modal-panel');
        if (sel === '#shotLightbox') return null;
        return scope.querySelector(sel);
      },
      querySelectorAll: function (sel, root) {
        const scope = root || body;
        if (sel === '.modal') return body.children.filter(function (el) { return el.classList.contains('modal'); });
        return scope.querySelectorAll(sel);
      },
      contains: function (el) { return body.contains(el); }
    };
    return { doc: doc, makeNode: makeNode };
  }

  const { doc, makeNode } = createRichDom();
  const modal = makeNode('DIV');
  modal.id = 'tradeModal';
  modal.classList.add('modal');
  modal.hidden = false;
  const modalPanel = makeNode('DIV');
  modalPanel.classList.add('modal-panel');
  const modalOutsideBtn = makeNode('BUTTON', 'Cancel');
  modalPanel.appendChild(modalOutsideBtn);
  modal.appendChild(modalPanel);
  doc.body.appendChild(modal);

  // Select wrapped in <label class="field"> with disabled option and mixed data-i18n-skip options
  const selLabel = makeNode('LABEL');
  selLabel.classList.add('field');
  const selSpan = makeNode('SPAN', 'Сетап');
  const sel = makeNode('SELECT');
  const optAll = makeNode('OPTION', 'Все сетапы');
  optAll.value = 'all';
  const optDisabled = makeNode('OPTION', 'Отключено');
  optDisabled.value = 'dis';
  optDisabled.disabled = true;
  const optUser = makeNode('OPTION', 'Разворот');
  optUser.value = 'Разворот';
  optUser.setAttribute('data-i18n-skip', '');
  sel.options = [optAll, optDisabled, optUser];
  sel.appendChild(optAll);
  sel.appendChild(optDisabled);
  sel.appendChild(optUser);
  sel.value = 'all';
  sel.selectedIndex = 0;
  selLabel.appendChild(selSpan);
  selLabel.appendChild(sel);
  modalPanel.appendChild(selLabel);

  // Date wrapped in <label class="field">
  const dateLabel = makeNode('LABEL');
  dateLabel.classList.add('field');
  dateLabel.appendChild(makeNode('SPAN', 'Дата входа'));
  const dateInput = makeNode('INPUT');
  dateInput.type = 'date';
  dateInput.value = '2026-04-10';
  dateLabel.appendChild(dateInput);
  modalPanel.appendChild(dateLabel);

  // Combo input
  const comboInput = makeNode('INPUT');
  comboInput.type = 'text';
  comboInput.value = '';
  modalPanel.appendChild(comboInput);

  const { TJ, sandbox } = loadTradeJournal(['js/ui-widgets.js', 'js/app.js'], {
    globals: {
      document: doc,
      addEventListener: function () {},
      Event: function (type) { this.type = type; }
    }
  });
  sandbox.window.innerWidth = 1280;
  sandbox.window.innerHeight = 800;

  const selApi = TJ.ui.enhanceSelect(sel);
  assert.match(selApi.btn.getAttribute('aria-label'), /^Сетап/);
  assert.equal(selApi.labelEl.hasAttribute('data-i18n-skip'), false);

  // Switch to user option with data-i18n-skip, then back to "Все сетапы"
  sel.value = 'Разворот';
  sel.selectedIndex = 2;
  TJ.ui.syncSelect(sel);
  assert.equal(selApi.labelEl.hasAttribute('data-i18n-skip'), true);

  sel.value = 'all';
  sel.selectedIndex = 0;
  TJ.ui.syncSelect(sel);
  assert.equal(selApi.labelEl.hasAttribute('data-i18n-skip'), false);

  // Open select menu -> activePopover() returns menu; Tab is trapped inside menu, not ejected to modalPanel
  assert.equal(TJ.ui.activePopover(), null);
  selApi.btn.click();
  const pop = TJ.ui.activePopover();
  assert.ok(pop);
  const optBtns = pop.querySelectorAll('.tj-select-option');
  assert.equal(optBtns[2].querySelector('.tj-select-option-text').hasAttribute('data-i18n-skip'), true);

  // ArrowDown from optBtns[0] skips disabled optBtns[1] and lands on optBtns[2]
  optBtns[0].focus();
  pop.dispatchEvent({ type: 'keydown', key: 'ArrowDown', target: optBtns[0], preventDefault: function () {} });
  assert.equal(doc.activeElement, optBtns[2]);

  // Tab on last focusable item inside popover wraps back to first item inside popover
  let tabPrevented = false;
  TJ.app.handleKeydown({
    key: 'Tab', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false,
    target: optBtns[2],
    preventDefault: function () { tabPrevented = true; }
  });
  assert.equal(tabPrevented, true);
  assert.equal(doc.activeElement, optBtns[0]);
  assert.equal(modalPanel.contains(doc.activeElement), false);

  // Escape closes popover and restores focus to trigger button (selApi.btn)
  TJ.app.handleKeydown({
    key: 'Escape', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false,
    target: optBtns[0],
    preventDefault: function () {}
  });
  assert.equal(TJ.ui.activePopover(), null);
  assert.equal(doc.activeElement, selApi.btn);

  // Date picker fallback aria-label & calendar rebuild focus preservation
  const dateApi = TJ.ui.enhanceDateInput(dateInput);
  assert.match(dateApi.btn.getAttribute('aria-label'), /^Дата входа: /);
  dateApi.btn.click();
  const calPop = TJ.ui.activePopover();
  assert.ok(calPop);
  const navBtns = calPop.querySelectorAll('.tj-cal-nav');
  navBtns[1].click(); // next month
  assert.ok(doc.activeElement && doc.activeElement.classList.contains('tj-cal-nav'));
  assert.equal(doc.activeElement.getAttribute('aria-label'), 'Следующий месяц');
  TJ.ui.closeAll({ restoreFocus: true });
  assert.equal(doc.activeElement, dateApi.btn);

  // Combo ARIA attributes & data-i18n-skip on .tj-combo-symbol
  TJ.ui.enhanceComboInput(comboInput, function () {
    return [{ symbol: 'MyCustomSetup', group: '' }];
  });
  assert.equal(comboInput.getAttribute('role'), 'combobox');
  assert.equal(comboInput.getAttribute('aria-expanded'), 'false');
  comboInput.click();
  assert.equal(comboInput.getAttribute('aria-expanded'), 'true');
  const comboMenu = TJ.ui.activePopover();
  const comboOpt = comboMenu.querySelector('.tj-combo-option');
  assert.equal(comboOpt.getAttribute('role'), 'option');
  assert.ok(comboOpt.id);
  assert.equal(comboOpt.querySelector('.tj-combo-symbol').hasAttribute('data-i18n-skip'), true);
  comboInput.dispatchEvent({ type: 'keydown', key: 'ArrowDown', target: comboInput, preventDefault: function () {} });
  assert.equal(comboInput.getAttribute('aria-activedescendant'), comboOpt.id);
  TJ.ui.closeAll({ restoreFocus: true });
  assert.equal(comboInput.getAttribute('aria-expanded'), 'false');
  assert.equal(comboInput.hasAttribute('aria-activedescendant'), false);
});

test('H-04 & M-07: DOMContentLoaded boots app and hasActiveEditor covers csvModal, confirmModal, backupPasswordModal', async function () {
  const doc = fakeDocument();
  doc.readyState = 'loading';
  const listeners = new Map();
  doc.addEventListener = function (type, fn) {
    listeners.set(type, fn);
  };
  const modals = {
    '#tradeModal': { hidden: true },
    '#noteModal': { hidden: true },
    '#csvModal': { hidden: true },
    '#accountModal': { hidden: true },
    '#confirmModal': { hidden: true },
    '#backupPasswordModal': { hidden: true },
    '#syncConflictBanner': { hidden: true }
  };
  const noop = function () {
    return {
      value: '', textContent: '', innerHTML: '', hidden: true, disabled: false,
      style: {}, dataset: {},
      classList: { add: function () {}, remove: function () {}, toggle: function () {} },
      querySelector: function () { return null; },
      querySelectorAll: function () { return []; },
      appendChild: function () {},
      addEventListener: function () {},
      setAttribute: function () {},
      removeAttribute: function () {},
      remove: function () {}
    };
  };
  doc.createElement = function () { return noop(); };
  const origQuery = doc.querySelector;
  doc.querySelector = function (sel) {
    return Object.prototype.hasOwnProperty.call(modals, sel) ? modals[sel] : (origQuery.call(doc, sel) || noop());
  };
  let booted = false;
  const { TJ, sandbox } = loadTradeJournal(['js/app.js'], {
    globals: { document: doc },
    desktop: {
      isDesktop: true,
      load: async function () {
        booted = true;
        return '{}';
      }
    }
  });
  const realSetTimeout = sandbox.setTimeout;
  sandbox.setTimeout = function (fn, ms) {
    const t = realSetTimeout(fn, ms);
    if (t && typeof t.unref === 'function') t.unref();
    return t;
  };
  assert.equal(listeners.has('DOMContentLoaded'), true);
  assert.equal(booted, false);
  listeners.get('DOMContentLoaded')();
  await new Promise(function (r) { setTimeout(r, 15); });
  assert.equal(booted, true);

  assert.equal(TJ.app.hasActiveEditor(), false);
  for (const sel of ['#csvModal', '#confirmModal', '#backupPasswordModal']) {
    modals[sel].hidden = false;
    assert.equal(TJ.app.hasActiveEditor(), true, sel + ' must count as active editor');
    modals[sel].hidden = true;
  }
});

test('M-10: saveAccount guards against double-submit and reports 50-account limit cleanly', async function () {
  let releaseSave;
  const noop = function () {
    return {
      value: '', textContent: '', innerHTML: '', hidden: true, disabled: false,
      style: {}, dataset: {},
      classList: { add: function () {}, remove: function () {}, toggle: function () {}, contains: function () { return false; } },
      querySelector: function () { return null; },
      querySelectorAll: function () { return []; },
      appendChild: function () {},
      addEventListener: function () {},
      setAttribute: function () {},
      removeAttribute: function () {},
      focus: function () {},
      remove: function () {}
    };
  };
  const els = {
    '#accountName': { value: 'Second Account' },
    '#accountError': { hidden: true, textContent: '' },
    '#saveAccountBtn': { disabled: false },
    '#accountModal': { hidden: false, querySelector: function () { return null; } },
    '#sidebarBalance': { textContent: '' },
    '#sidebarDelta': { textContent: '', classList: { toggle: function () {} } },
    '#sidebarToday': { innerHTML: '' },
    '#navTradesCount': { textContent: '' },
    '#sidebarAccountSelect': { innerHTML: '', value: '' },
    '#toasts': { appendChild: function () {} }
  };
  const { TJ, sandbox } = loadApp(els);
  const realSetTimeout = sandbox.setTimeout;
  sandbox.setTimeout = function (fn, ms) {
    const t = realSetTimeout(fn, ms);
    if (t && typeof t.unref === 'function') t.unref();
    return t;
  };
  const origQuery = sandbox.document.querySelector;
  sandbox.document.querySelector = function (sel) { return origQuery(sel) || noop(); };
  sandbox.document.body = { classList: { toggle: function () {} } };
  sandbox.document.getElementById = function (id) { return els['#' + id] || noop(); };
  sandbox.document.querySelectorAll = function () { return []; };
  sandbox.document.createElement = function () { return noop(); };
  TJ.app.state.view = 'trades';
  TJ.store.save = function () {
    return new Promise(function (resolve) {
      releaseSave = function () { resolve(true); };
    });
  };

  TJ.app.state.accountModalMode = 'create';
  const p1 = TJ.app.saveAccount({ preventDefault: function () {} });
  assert.equal(TJ.app.state.accountSaving, true);
  assert.equal(els['#saveAccountBtn'].disabled, true);

  // Concurrent second submit must be ignored
  const p2 = TJ.app.saveAccount({ preventDefault: function () {} });
  releaseSave();
  await Promise.all([p1, p2]);
  assert.equal(TJ.store.state.accounts.length, 2);
  assert.equal(TJ.app.state.accountSaving, false);
  assert.equal(els['#saveAccountBtn'].disabled, false);

  // Fill up to 50 accounts and verify limit error when store.addAccount returns null
  const origAdd = TJ.store.addAccount;
  TJ.store.addAccount = function (name) {
    if (TJ.store.state.accounts.length >= 50) return null;
    return origAdd.call(TJ.store, name);
  };
  while (TJ.store.state.accounts.length < 50) {
    TJ.store.addAccount('Acc ' + (TJ.store.state.accounts.length + 1));
  }
  assert.equal(TJ.store.state.accounts.length, 50);
  els['#accountName'].value = 'Account 51';
  await TJ.app.saveAccount({ preventDefault: function () {} });
  assert.equal(els['#accountError'].hidden, false);
  assert.equal(els['#accountError'].textContent, 'Достигнут лимит счетов (50).');
});

test('M-08: switchAccount aborts when tradeSaving is true and saveTrade mutates/rolls back target account', async function () {
  const toastMsgs = [];
  const noop = function () {
    return {
      value: '', textContent: '', innerHTML: '', hidden: true, disabled: false,
      style: {}, dataset: {},
      classList: { add: function () {}, remove: function () {}, toggle: function () {} },
      querySelector: function () { return null; },
      querySelectorAll: function () { return []; },
      appendChild: function () {},
      addEventListener: function () {},
      setAttribute: function () {},
      removeAttribute: function () {},
      remove: function () {}
    };
  };
  const els = {
    '#sidebarAccountSelect': { innerHTML: '', value: '' },
    '#accountSelect': { innerHTML: '', value: '' },
    '#tradeModal': { hidden: false },
    '#tradeDate': { value: '2026-04-10' },
    '#tradeTime': { value: '10:00' },
    '#tradeSymbol': { value: 'BTCUSDT' },
    '#tradeSide': { value: 'long' },
    '#tradeEntry': { value: '100' },
    '#tradeQty': { value: '1' },
    '#tradeMultiplier': { value: '1' },
    '#tradeStop': { value: '95' },
    '#tradeCurrentStop': { value: '' },
    '#tradeTarget': { value: '110' },
    '#tradeFees': { value: '0' },
    '#tradeSetup': { value: '' },
    '#tradeEmotion': { value: '' },
    '#tradeDiscipline': { value: '0' },
    '#tradeTags': { value: '' },
    '#tradeNotes': { value: '' },
    '#tradeError': { hidden: true, textContent: '' },
    '#saveTradeBtn': { disabled: false, textContent: '' },
    '#toasts': { appendChild: function (node) { toastMsgs.push(node.innerHTML); } }
  };
  const { TJ, sandbox } = loadApp(els);
  const realSetTimeout = sandbox.setTimeout;
  sandbox.setTimeout = function (fn, ms) {
    const t = realSetTimeout(fn, ms);
    if (t && typeof t.unref === 'function') t.unref();
    return t;
  };
  const origQuery = sandbox.document.querySelector;
  sandbox.document.querySelector = function (sel) { return origQuery(sel) || noop(); };
  sandbox.document.querySelectorAll = function () { return []; };
  sandbox.document.createElement = function () {
    return {
      className: '', innerHTML: '', textContent: '',
      classList: { add: function () {} }, remove: function () {}
    };
  };
  const acc1 = TJ.store.activeAccount();
  const acc2 = TJ.store.addAccount('Account 2');
  TJ.store.setActiveAccount(acc1.id);

  TJ.app.state.tradeSaving = true;
  await TJ.app.switchAccount(acc2.id);
  assert.equal(TJ.store.state.activeAccountId, acc1.id);
  assert.match(toastMsgs[0] || '', /Сделка ещё сохраняется/);
  assert.equal(els['#sidebarAccountSelect'].value, acc1.id);

  // saveTrade targets acc1 even if activeAccountId changes mid-flight, and rolls back on acc1
  TJ.app.state.tradeSaving = false;
  TJ.app.state.tradeAccountId = acc1.id;
  TJ.store.save = async function () {
    TJ.store.setActiveAccount(acc2.id);
    return false;
  };
  await TJ.app.saveTrade({ preventDefault: function () {} });
  assert.equal(acc1.trades.length, 0);
  assert.equal(acc2.trades.length, 0);
});

test('M-09: async Upscale handlers update target account and do not clobber switched account UI', async function () {
  let resolveAccounts;
  let resolveDelete;
  let resolveHistory;
  let accountsCallCount = 0;
  const els = {
    '#upscaleCard': { hidden: false },
    '#upscaleKeyStatus': { textContent: '', innerHTML: '', classList: { toggle: function () {} } },
    '#upscaleAccountSelect': { innerHTML: '', value: '' },
    '#upscaleAutoSyncToggle': { checked: false, disabled: false },
    '#upscaleIntervalSelect': { value: '20' },
    '#upscaleDisconnectBtn': { disabled: false },
    '#upscaleCheckBtn': { disabled: false },
    '#upscaleSyncNowBtn': { disabled: false },
    '#upscaleSyncStatus': { textContent: '', className: '' },
    '#upscaleApiKey': { value: '' },
    '#toasts': { appendChild: function () {} }
  };
  const doc = fakeDocument();
  doc.readyState = 'loading';
  doc.querySelectorAll = function () { return []; };
  doc.createElement = function () {
    return { className: '', innerHTML: '', classList: { add: function () {} }, remove: function () {} };
  };
  const origQuery = doc.querySelector;
  doc.querySelector = function (sel) {
    return Object.prototype.hasOwnProperty.call(els, sel) ? els[sel] : origQuery.call(doc, sel);
  };

  const { TJ, sandbox } = loadTradeJournal(
    ['js/desktop-bridge.js', 'js/utils.js', 'js/blobstore.js', 'js/store.js', 'js/upscale.js', 'js/charts.js', 'js/app.js'],
    {
      globals: { document: doc },
      desktop: {
        isDesktop: true,
        load: async function () { return '{}'; },
        save: async function () { return true; },
        upscaleStatus: async function () { return { connected: true, maskedKey: 'usk_B' }; },
        upscaleSaveKey: async function () { return { connected: true, maskedKey: 'usk_A' }; },
        upscaleDeleteKey: function () {
          return new Promise(function (resolve) { resolveDelete = resolve; });
        },
        upscaleRequest: function (_id, req) {
          if (req && req.kind === 'accounts') {
            accountsCallCount += 1;
            if (accountsCallCount === 1) {
              return new Promise(function (resolve) { resolveAccounts = resolve; });
            }
            return Promise.resolve([{ accountId: 'up-A', status: 'active', apiTrading: true }]);
          }
          if (req && req.kind === 'markets') return Promise.resolve([]);
          if (req && req.kind === 'active') return Promise.resolve([]);
          if (req && req.kind === 'history') {
            return new Promise(function (resolve) { resolveHistory = resolve; });
          }
          return Promise.resolve([]);
        }
      }
    }
  );
  const realSetTimeout = sandbox.setTimeout;
  sandbox.setTimeout = function (fn, ms) {
    const t = realSetTimeout(fn, ms);
    if (t && typeof t.unref === 'function') t.unref();
    return t;
  };

  const accA = TJ.store.activeAccount();
  const accB = TJ.store.addAccount('Prop B');
  accB.settings.upscale = { accountId: 'up-B', autoSync: true, intervalSec: 20, lastSyncAt: '' };
  TJ.store.setActiveAccount(accA.id);

  // 1) checkUpscaleAccounts switches to B mid-flight -> updates accA settings, leaves B status intact
  const checkPromise = TJ.app.checkUpscaleAccounts(true);
  TJ.store.setActiveAccount(accB.id);
  els['#upscaleSyncStatus'].textContent = 'Status B';
  resolveAccounts([{ accountId: 'up-A', status: 'active', apiTrading: true }]);
  await checkPromise;
  assert.equal(accA.settings.upscale.accountId, 'up-A');
  assert.equal(accB.settings.upscale.accountId, 'up-B');
  assert.equal(els['#upscaleSyncStatus'].textContent, 'Status B');

  // 2) syncUpscaleNow starts on A, switches to B mid-flight -> updates accA lastSyncAt, preserves B status
  TJ.store.setActiveAccount(accA.id);
  els['#upscaleApiKey'].value = 'usk_secret_123';
  await TJ.app.saveUpscaleKey();

  const syncP = TJ.app.syncUpscaleNow({ manual: true });
  await new Promise(function (r) { setTimeout(r, 10); });
  assert.equal(typeof resolveHistory, 'function');
  TJ.store.setActiveAccount(accB.id);
  els['#upscaleSyncStatus'].textContent = 'Status B';
  resolveHistory({ items: [], nextCursor: null });
  await syncP;
  assert.ok(accA.settings.upscale.lastSyncAt);
  assert.equal(accB.settings.upscale.lastSyncAt, '');
  assert.equal(els['#upscaleSyncStatus'].textContent, 'Status B');

  // 3) disconnectUpscale starts on A, switches to B mid-flight -> deletes accA config, preserves accB config & UI
  TJ.store.setActiveAccount(accA.id);
  const discP = TJ.app.disconnectUpscale();
  TJ.store.setActiveAccount(accB.id);
  els['#upscaleSyncStatus'].textContent = 'Status B';
  resolveDelete({ ok: true });
  await discP;
  assert.equal(accA.settings.upscale, undefined);
  assert.equal(accB.settings.upscale.accountId, 'up-B');
  assert.equal(els['#upscaleSyncStatus'].textContent, 'Status B');
});

test('saveBalance updates balance with rollback on failure and saveSettings preserves balanceAdjustment', async function () {
  let saveOk = true;
  const noop = function () {
    return {
      value: '', textContent: '', innerHTML: '', hidden: true, disabled: false,
      style: {}, dataset: {},
      classList: { add: function () {}, remove: function () {}, toggle: function () {} },
      querySelector: function () { return null; },
      querySelectorAll: function () { return []; },
      appendChild: function () {},
      addEventListener: function () {},
      focus: function () {},
      remove: function () {}
    };
  };
  const els = {
    '#balanceInput': { value: '12345' },
    '#balanceError': { hidden: true, textContent: '' },
    '#saveBalanceBtn': { disabled: false },
    '#balanceModal': { hidden: false, querySelector: function () { return null; } },
    '#sidebarBalance': { textContent: '' },
    '#sidebarDelta': { textContent: '', classList: { toggle: function () {} } },
    '#sidebarToday': { innerHTML: '' },
    '#navTradesCount': { textContent: '' },
    '#sidebarAccountSelect': { innerHTML: '', value: '' },
    '#settingCurrency': { value: '$' },
    '#settingBalance': { value: '10000' },
    '#settingRisk': { value: '1' },
    '#settingRiskBase': { value: 'current' },
    '#settingDailyLimit': { value: '3' },
    '#settingMaxTrades': { value: '3' },
    '#settingTimezone': { value: 'UTC' },
    '#sessionSettings': { querySelectorAll: function () { return [{ querySelector: function (sel) { return sel.indexOf('name') !== -1 ? { value: 'Main' } : (sel.indexOf('start') !== -1 ? { value: '00:00' } : { value: 'main' }); }, dataset: { sessionKey: 'main' } }]; } },
    '#checklistSettings': { querySelectorAll: function () { return []; } },
    '#settingsSavedAt': { textContent: '' },
    '#toasts': { appendChild: function () {} }
  };
  const { TJ, sandbox } = loadApp(els);
  sandbox.document.body = { classList: { toggle: function () {} } };
  sandbox.document.getElementById = function (id) { return els['#' + id] || noop(); };
  sandbox.document.querySelectorAll = function () { return []; };
  sandbox.document.createElement = function () { return noop(); };
  TJ.store.save = async function () { return saveOk; };
  TJ.store.state.trades = [];
  TJ.store.state.settings.startBalance = 10000;
  TJ.app.state.view = 'calculator';
  TJ.app.state.balanceModalMode = 'current';

  // Failure rolls back cleanly
  saveOk = false;
  await TJ.app.saveBalance({ preventDefault: function () {} });
  assert.equal(TJ.store.balanceAll(), 10000);
  assert.equal(els['#balanceError'].hidden, false);

  // Success applies adjustment
  saveOk = true;
  await TJ.app.saveBalance({ preventDefault: function () {} });
  assert.equal(TJ.store.balanceAll(), 12345);
  assert.equal(TJ.store.state.settings.balanceAdjustment, 2345);

  // saveSettings preserves balanceAdjustment
  await TJ.app.saveSettings({ preventDefault: function () {} });
  assert.equal(TJ.store.state.settings.balanceAdjustment, 2345);
  assert.equal(TJ.store.balanceAll(), 12345);
});
