import test from 'node:test';
import assert from 'node:assert/strict';
import { loadTradeJournal } from './helpers/load-tj.mjs';

const { TJ } = loadTradeJournal();
const store = TJ.store;
const U = TJ.utils;

function trade(overrides) {
  return store.normalizeTrade(Object.assign({
    id: 'trade-1',
    date: '2026-01-05',
    time: '10:30',
    symbol: 'EURUSD',
    side: 'long',
    entry: 100,
    stop: 95,
    target: 110,
    qty: 10,
    multiplier: 1,
    fees: 0
  }, overrides || {}));
}

test('legacy exit migrates to a single canonical exit', function () {
  const normalized = trade({ exit: 110, fees: 5 });
  assert.equal(store.SCHEMA_VERSION, 4);
  assert.equal(normalized.exits.length, 1);
  assert.equal(normalized.exits[0].qty, 10);
  assert.equal(normalized.exits[0].price, 110);
  assert.equal(normalized.exits[0].fees, 5);
  assert.equal(normalized.exit, 110);
  assert.equal(store.tradeStatus(normalized), 'closed');
  assert.equal(store.tradePnl(normalized), 95);
});

test('legacy exit without quantity is preserved without inventing P&L', function () {
  const normalized = trade({ qty: undefined, exit: 110 });
  assert.equal(normalized.exits.length, 0);
  assert.equal(normalized.exit, 110);
  assert.equal(store.tradePnl(normalized), null);
  assert.equal(store.normalizeTrade(normalized).exit, 110);
});

test('partial exits stay open and keep the realized P&L', function () {
  const normalized = trade({
    qty: 10,
    fees: 7,
    exits: [
      { id: 'e1', qty: 4, price: 110, date: '2026-01-05' },
      { id: 'e2', qty: 3, price: 120, date: '2026-01-06' }
    ]
  });
  assert.equal(normalized.exit, null);
  assert.equal(store.remainingQty(normalized), 3);
  assert.equal(store.exitedQty(normalized), 7);
  assert.equal(store.isPartial(normalized), true);
  assert.equal(store.isClosed(normalized), false);
  assert.equal(store.tradeStatus(normalized), 'partial');
  assert.equal(store.weightedExit(normalized), 800 / 7);
  assert.equal(store.tradePnl(normalized), 95.1);
  assert.equal(store.tradeFees(normalized), 4.9);
  assert.equal(normalized.exits[0].fees, 2.8);
  assert.equal(normalized.exits[1].fees, 2.1);
});

test('partial exits charge fees only for the exited quantity', function () {
  const partial = trade({
    qty: 10,
    fees: 10,
    exits: [{ qty: 4, price: 110, date: '2026-01-05' }]
  });
  assert.equal(partial.exits[0].fees, 4);
  assert.equal(store.tradeFees(partial), 4);
  assert.equal(store.tradePnl(partial), 36);

  const closed = trade({
    qty: 10,
    fees: 10,
    exits: [
      { qty: 4, price: 110, date: '2026-01-05' },
      { qty: 6, price: 120, date: '2026-01-06' }
    ]
  });
  assert.equal(closed.exits[0].fees, 4);
  assert.equal(closed.exits[1].fees, 6);
  assert.equal(store.tradeFees(closed), 10);
});

test('partial trade R uses the exited quantity as risk', function () {
  const partial = trade({
    qty: 10,
    stop: 95,
    fees: 0,
    exits: [{ qty: 4, price: 110 }]
  });
  assert.equal(store.tradeRisk(partial), 20);
  assert.equal(store.tradeR(partial), 2);

  const closed = trade({
    qty: 10,
    stop: 95,
    fees: 0,
    exits: [{ qty: 10, price: 110 }]
  });
  assert.equal(store.tradeRisk(closed), 50);
  assert.equal(store.tradeR(closed), 2);
});

test('fees are allocated proportionally and the last exit gets the remainder', function () {
  const normalized = trade({
    qty: 3,
    fees: 10,
    exits: [
      { qty: 1, price: 100 },
      { qty: 2, price: 100 }
    ]
  });
  assert.equal(normalized.exits[0].fees, 3.33333333);
  assert.equal(normalized.exits[1].fees, 6.66666667);
  assert.equal(store.tradeFees(normalized), 10);
});

test('open trades have no realized P&L and no exit price', function () {
  const normalized = trade({ qty: 10, exits: [] });
  assert.equal(normalized.exits.length, 0);
  assert.equal(normalized.exit, null);
  assert.equal(store.tradeStatus(normalized), 'open');
  assert.equal(store.tradePnl(normalized), null);
  assert.equal(store.hasRealized(normalized), false);
  assert.equal(store.remainingQty(normalized), 10);
  assert.equal(store.openRisk(normalized), 50);
});

test('daily P&L events split a Monday-to-Wednesday trade across exit dates', function () {
  const normalized = trade({
    id: 'split',
    date: '2026-01-05',
    qty: 10,
    exits: [
      { id: 'tue', qty: 4, price: 110, date: '2026-01-06' },
      { id: 'wed', qty: 6, price: 120, date: '2026-01-07' }
    ]
  });
  const events = store.tradePnlEvents(normalized);
  assert.equal(events.length, 2);
  assert.equal(events[0].date, '2026-01-06');
  assert.equal(events[0].pnl, 40);
  assert.equal(events[0].exitId, 'tue');
  assert.equal(events[1].date, '2026-01-07');
  assert.equal(events[1].pnl, 120);
  assert.equal(events.reduce(function (sum, event) { return sum + event.pnl; }, 0), store.tradePnl(normalized));

  const days = store.dayPnlMap([normalized]);
  assert.equal(days.get('2026-01-05').pnl, 0);
  assert.equal(days.get('2026-01-05').count, 1);
  assert.equal(days.get('2026-01-06').pnl, 40);
  assert.equal(days.get('2026-01-06').count, 1);
  assert.equal(days.get('2026-01-07').pnl, 120);
  assert.equal(days.get('2026-01-07').count, 1);
});

test('day event PnL includes same-day exits for trades opened that day', function () {
  const closed = trade({
    id: 'same-day',
    date: '2026-01-05',
    qty: 10,
    exits: [{ id: 'e1', qty: 10, price: 110, date: '2026-01-05' }]
  });
  const partial = trade({
    id: 'partial-same-day',
    date: '2026-01-05',
    qty: 10,
    exits: [{ id: 'e2', qty: 4, price: 110, date: '2026-01-05' }]
  });
  const later = trade({
    id: 'later',
    date: '2026-01-05',
    qty: 10,
    exits: [{ id: 'e3', qty: 10, price: 120, date: '2026-01-06' }]
  });

  const sameDay = store.dayEventPnlMap([closed, partial, later], '2026-01-05');
  assert.equal(sameDay.get('same-day'), 100);
  assert.equal(sameDay.get('partial-same-day'), 40);
  assert.equal(sameDay.has('later'), false);

  const nextDay = store.dayEventPnlMap([closed, partial, later], '2026-01-06');
  assert.equal(nextDay.has('same-day'), false);
  assert.equal(nextDay.get('later'), 200);
});

test('an exit without a date falls back to the trade entry date', function () {
  const normalized = trade({
    date: '2026-01-05',
    qty: 5,
    exits: [{ id: 'no-date', qty: 5, price: 105 }]
  });
  const events = store.tradePnlEvents(normalized);
  assert.equal(events.length, 1);
  assert.equal(events[0].date, '2026-01-05');
});

test('open trades produce no daily P&L events but still count on the entry day', function () {
  const normalized = trade({ date: '2026-01-05', qty: 10, exits: [] });
  assert.equal(store.tradePnlEvents(normalized).length, 0);
  const days = store.dayPnlMap([normalized]);
  assert.equal(days.get('2026-01-05').pnl, 0);
  assert.equal(days.get('2026-01-05').count, 1);
  assert.equal(days.size, 1);
});

test('drawdown follows exit events instead of entry order', function () {
  const first = trade({ id: 'a', date: '2026-01-01', qty: 1, exits: [{ qty: 1, price: 200, date: '2026-01-10' }] });
  const second = trade({ id: 'b', date: '2026-01-02', qty: 1, exits: [{ qty: 1, price: 50, date: '2026-01-15' }] });
  const third = trade({ id: 'c', date: '2026-01-03', qty: 1, exits: [{ qty: 1, price: 200, date: '2026-01-04' }] });
  const fourth = trade({ id: 'd', date: '2026-01-04', qty: 1, exits: [{ qty: 1, price: 0, date: '2026-01-20' }] });

  const m = store.metrics([first, second, third, fourth], 1000);
  assert.equal(m.net, 50);
  assert.equal(m.maxDD, 150);
});

test('max drawdown in dollars and percent can peak at different points', function () {
  const first = trade({ id: 'a', date: '2026-01-01', qty: 1, exits: [{ qty: 1, price: 200, date: '2026-01-02' }] });
  const second = trade({ id: 'b', date: '2026-01-02', qty: 1, exits: [{ qty: 1, price: 10, date: '2026-01-03' }] });
  const third = trade({ id: 'c', date: '2026-01-03', qty: 1, exits: [{ qty: 1, price: 590, date: '2026-01-04' }] });
  const fourth = trade({ id: 'd', date: '2026-01-04', qty: 1, exits: [{ qty: 1, price: -20, date: '2026-01-05' }] });

  const m = store.metrics([first, second, third, fourth], 1000);
  assert.equal(m.maxDD, 120);
  assert.ok(Math.abs(m.maxDDPct - (90 / 1100) * 100) < 1e-9);
});

test('calendar month P&L equals the sum of trades exited in that month', function () {  const split = trade({
    id: 'jan-split',
    date: '2026-01-05',
    qty: 10,
    exits: [
      { qty: 4, price: 110, date: '2026-01-10' },
      { qty: 6, price: 120, date: '2026-01-12' }
    ]
  });
  const enteredEarlier = trade({
    id: 'dec-entry',
    date: '2025-12-20',
    qty: 5,
    exits: [{ qty: 5, price: 130, date: '2026-01-03' }]
  });
  const exitsNextMonth = trade({
    id: 'feb-exit',
    date: '2026-01-20',
    qty: 5,
    exits: [{ qty: 5, price: 90, date: '2026-02-02' }]
  });
  const open = trade({ id: 'open', date: '2026-01-08', qty: 10, exits: [] });
  const trades = [split, enteredEarlier, exitsNextMonth, open];

  const days = store.dayPnlMap(trades);
  const calendarMonthPnl = Array.from(days.entries()).reduce(function (sum, entry) {
    return entry[0].slice(0, 7) === '2026-01' ? sum + entry[1].pnl : sum;
  }, 0);
  const exitedInJanuary = trades
    .filter(function (item) {
      return store.tradePnlEvents(item).some(function (event) { return event.date.slice(0, 7) === '2026-01'; });
    })
    .reduce(function (sum, item) { return sum + store.tradePnl(item); }, 0);

  assert.equal(calendarMonthPnl, exitedInJanuary);
  assert.equal(calendarMonthPnl, store.tradePnl(split) + store.tradePnl(enteredEarlier));
});

test('contract multiplier scales P&L and risk', function () {
  const normalized = trade({
    qty: 2,
    multiplier: 10,
    stop: 95,
    exits: [{ qty: 2, price: 105 }]
  });
  assert.equal(normalized.multiplier, 10);
  assert.equal(store.tradePnl(normalized), 100);
  assert.equal(store.tradeRisk(normalized), 100);
  assert.equal(store.tradeR(normalized), 1);
});

test('multiplier is bounded and invalid values fall back to one', function () {
  assert.equal(store.normalizeMultiplier(0), 1);
  assert.equal(store.normalizeMultiplier(-4), 1);
  assert.equal(store.normalizeMultiplier('abc'), 1);
  assert.equal(store.normalizeMultiplier('2.5'), 2.5);
  assert.equal(store.normalizeMultiplier(1e12), store.MULTIPLIER_MAX);
});

test('trade normalization is idempotent', function () {
  const first = trade({
    qty: 10,
    fees: 4.5,
    exits: [
      { id: 'e1', qty: 4, price: 110, date: '2026-01-05' },
      { id: 'e2', qty: 6, price: 108, date: '2026-01-06' }
    ]
  });
  const second = store.normalizeTrade(first);
  assert.deepEqual(second, first);
});

test('analyzeImport reports every loss before the journal is replaced', function () {
  const raw = {
    accounts: [{
      trades: [
        {
          id: 'ok',
          date: '2026-01-05',
          symbol: 'EURUSD',
          side: 'long',
          entry: 1,
          qty: 1,
          screenshot: 'data:image/png;base64,AAAA'
        },
        {
          id: 'no-symbol',
          date: '2026-01-05',
          symbol: '',
          side: 'long',
          entry: 1,
          qty: 1
        },
        {
          id: 'bad-format',
          date: '2026-01-05',
          symbol: 'BTCUSD',
          side: 'long',
          entry: 1,
          qty: 1,
          screenshot: 'data:image/gif;base64,AAAA'
        },
        {
          id: 'too-large',
          date: '2026-01-05',
          symbol: 'ETHUSD',
          side: 'long',
          entry: 1,
          qty: 1,
          screenshot: 'data:image/png;base64,' + 'A'.repeat(3000000)
        }
      ],
      notes: [
        { id: 'n1', date: '2026-01-05', text: 'ok' },
        { id: 'n2', date: '2026-01-05', text: '' }
      ]
    }]
  };

  const stats = store.analyzeImport(raw);
  assert.equal(stats.trades, 4);
  assert.equal(stats.tradesAccepted, 3);
  assert.equal(stats.tradesDropped, 1);
  assert.equal(stats.missingSymbols, 1);
  assert.equal(stats.notes, 2);
  assert.equal(stats.notesAccepted, 1);
  assert.equal(stats.notesDropped, 1);
  assert.equal(stats.screenshots, 3);
  assert.equal(stats.screenshotsAccepted, 1);
  assert.equal(stats.screenshotsDropped, 2);
  assert.equal(stats.screenshotsInvalid, 1);
  assert.equal(stats.screenshotsTooLarge, 1);
});

test('metrics include realized partial trades and count partials separately', function () {
  const closed = trade({ id: 'closed', exit: 110, fees: 5 });
  const partial = trade({
    id: 'partial',
    qty: 10,
    fees: 7,
    exits: [
      { qty: 4, price: 110 },
      { qty: 3, price: 120 }
    ]
  });
  const open = trade({ id: 'open', qty: 10, exits: [] });

  const m = store.metrics([closed, partial, open], 1000);
  assert.equal(m.count, 2);
  assert.equal(m.partials, 1);
  assert.equal(m.closed.length, 1);
  assert.equal(m.net, 190.1);
  assert.equal(m.endBalance, 1190.1);
  assert.equal(m.rows.length, 2);
  assert.equal(m.fees, 9.9);
});

test('converts wall-clock time between UTC and IANA timezones', function () {
  assert.equal(U.zonedToUtc('2026-01-15', '14:30', 'Europe/Moscow'), '2026-01-15T11:30:00.000Z');
  const zoned = U.utcToZoned('2026-01-15T11:30:00.000Z', 'Europe/Moscow');
  assert.equal(zoned.date, '2026-01-15');
  assert.equal(zoned.time, '14:30');
  assert.equal(U.zonedToUtc('2026-07-15', '10:30', 'America/New_York'), '2026-07-15T14:30:00.000Z');
  assert.equal(U.zonedToUtc('2026-01-15', '10:30', 'America/New_York'), '2026-01-15T15:30:00.000Z');
  assert.equal(U.validTimeZone('Europe/Moscow'), true);
  assert.equal(U.validTimeZone('Not/AZone'), false);
});

test('trade time is stored in UTC and rendered in the account timezone', function () {
  const normalized = store.normalizeTrade({
    id: 'tz-1',
    date: '2026-01-15',
    time: '14:30',
    symbol: 'EURUSD',
    side: 'long',
    entry: 1,
    qty: 1
  }, { timeZone: 'Europe/Moscow' });

  assert.equal(normalized.timeUtc, '2026-01-15T11:30:00.000Z');
  assert.equal(normalized.date, '2026-01-15');
  assert.equal(normalized.time, '14:30');

  const shifted = store.normalizeTrade(normalized, { timeZone: 'America/New_York' });
  assert.equal(shifted.timeUtc, '2026-01-15T11:30:00.000Z');
  assert.equal(shifted.date, '2026-01-15');
  assert.equal(shifted.time, '06:30');
});

test('session boundaries are configurable and wrap around midnight', function () {
  assert.equal(U.sessionOf('08:59'), 'Азия');
  assert.equal(U.sessionOf('09:00'), 'Лондон');
  assert.equal(U.sessionOf('13:00'), 'Нью-Йорк');
  assert.equal(U.sessionOf('18:00'), 'Вечер');
  assert.equal(U.sessionOf(''), 'Без времени');

  const custom = [
    { key: 'asia', name: 'Азия', start: '01:00' },
    { key: 'london', name: 'Лондон', start: '08:00' },
    { key: 'newYork', name: 'Нью-Йорк', start: '14:00' },
    { key: 'evening', name: 'Вечер', start: '21:00' }
  ];
  assert.equal(U.sessionOf('00:30', custom), 'Вечер');
  assert.equal(U.sessionOf('01:00', custom), 'Азия');
  assert.equal(U.sessionOf('09:15', custom), 'Лондон');
  assert.equal(U.sessionNames(custom).join(','), 'Азия,Лондон,Нью-Йорк,Вечер');
});

test('custom sessions can be added, reordered and removed', function () {
  const base = [
    { key: 'tokyo', name: 'Токио', start: '02:00' },
    { key: 'frankfurt', name: 'Франкфурт', start: '09:00' }
  ];
  assert.equal(JSON.stringify(U.normalizeSessions(base)), JSON.stringify(base));

  const key = U.newSessionKey();
  assert.match(key, /^[A-Za-z0-9_-]{1,40}$/);
  const added = U.normalizeSessions(base.concat([{ key: key, name: 'Сессия 3', start: '14:30' }]));
  assert.equal(added.map(function (session) { return session.name; }).join(','), 'Токио,Франкфурт,Сессия 3');

  const removed = U.normalizeSessions(added.filter(function (session) { return session.key !== 'frankfurt'; }));
  assert.equal(JSON.stringify(removed), JSON.stringify([
    { key: 'tokyo', name: 'Токио', start: '02:00' },
    { key: key, name: 'Сессия 3', start: '14:30' }
  ]));
});

test('session normalization accepts arbitrary keys and repairs duplicates', function () {
  const normalized = U.normalizeSessions([
    { key: 'tokyo', name: 'Токио', start: '07:30' },
    { key: 'dup', name: 'Первый', start: '12:00' },
    { key: 'dup', name: 'Второй', start: '18:00' },
    { key: 'bad key', name: 'Третий', start: 'bad' }
  ]);
  assert.equal(normalized.map(function (session) { return session.name; }).join(','), 'Токио,Первый,Второй');
  assert.equal(normalized[0].key, 'tokyo');
  assert.equal(new Set(normalized.map(function (session) { return session.key; })).size, 3);
});

test('empty or broken session settings fall back to the defaults', function () {
  const defaults = ['asia', 'london', 'newYork', 'evening'];
  assert.equal(U.normalizeSessions([]).map(function (session) { return session.key; }).join(','), defaults.join(','));
  assert.equal(
    U.normalizeSessions([{ key: 'custom', name: '', start: '' }]).map(function (session) { return session.key; }).join(','),
    defaults.join(',')
  );
});

test('sessionInfo returns the current session with its key and start', function () {
  const custom = [
    { key: 'tokyo', name: 'Токио', start: '02:00' },
    { key: 'london', name: 'Лондон', start: '09:00' },
    { key: 'newYork', name: 'Нью-Йорк', start: '14:00' }
  ];
  assert.equal(JSON.stringify(U.sessionInfo('00:30', custom)), JSON.stringify({
    key: 'newYork', name: 'Нью-Йорк', start: '14:00', label: 'Нью-Йорк'
  }));
  assert.equal(JSON.stringify(U.sessionInfo('02:00', custom)), JSON.stringify({
    key: 'tokyo', name: 'Токио', start: '02:00', label: 'Токио'
  }));
  assert.equal(JSON.stringify(U.sessionInfo('13:59', custom)), JSON.stringify({
    key: 'london', name: 'Лондон', start: '09:00', label: 'Лондон'
  }));
  assert.equal(U.sessionInfo('', custom), null);
  assert.equal(U.sessionInfo('25:00', custom), null);
});

test('time zone offset labels follow daylight saving time', function () {
  const winter = new Date('2026-01-15T12:00:00.000Z');
  const summer = new Date('2026-07-15T12:00:00.000Z');
  assert.equal(U.timeZoneOffsetLabel('UTC', winter), 'UTC+00:00');
  assert.equal(U.timeZoneOffsetLabel('Europe/Moscow', winter), 'UTC+03:00');
  assert.equal(U.timeZoneOffsetLabel('America/New_York', winter), 'UTC-05:00');
  assert.equal(U.timeZoneOffsetLabel('America/New_York', summer), 'UTC-04:00');
  assert.equal(U.timeZoneOffsetLabel('Asia/Kolkata', winter), 'UTC+05:30');
  assert.equal(U.timeZoneOffsetLabel('Asia/Kathmandu', winter), 'UTC+05:45');
});

test('import drops broken dates instead of replacing them with today', async function () {
  const raw = {
    accounts: [{
      settings: { timezone: 'Europe/Moscow' },
      trades: [
        { id: 'ok', date: '2026-01-15', time: '14:30', symbol: 'EURUSD', side: 'long', entry: 1, qty: 1 },
        { id: 'bad-date', date: '2026-02-31', time: '10:00', symbol: 'BTCUSD', side: 'long', entry: 1, qty: 1 },
        { id: 'no-symbol', date: '2026-01-15', symbol: '', side: 'long', entry: 1, qty: 1 },
        { id: 'ok-2', date: '2026-01-16', symbol: 'ETHUSD', side: 'short', entry: 2, qty: 2 }
      ],
      notes: []
    }]
  };

  const stats = store.analyzeImport(raw);
  assert.equal(stats.trades, 4);
  assert.equal(stats.tradesAccepted, 2);
  assert.equal(stats.tradesDropped, 2);
  assert.equal(stats.invalidDates, 1);
  assert.equal(stats.missingSymbols, 1);

  const { TJ: fresh } = loadTradeJournal();
  assert.equal(await fresh.store.replaceData(raw, { strictDate: true }), true);
  assert.equal(fresh.store.state.trades.length, 2);
  assert.equal(fresh.store.state.trades[0].timeUtc, '2026-01-15T11:30:00.000Z');
  assert.equal(fresh.store.state.trades[0].date, '2026-01-15');
});

test('schema v3 journal migrates to v4 with UTC time and keeps the timezone', async function () {
  const { TJ: fresh, storage } = loadTradeJournal();
  storage.setItem(fresh.store.KEY, JSON.stringify({
    version: 3,
    accounts: [{
      id: 'acc',
      name: 'Основной счёт',
      settings: { currency: '$', timezone: 'Europe/Moscow' },
      trades: [{
        id: 'legacy',
        date: '2026-01-15',
        time: '01:30',
        symbol: 'EURUSD',
        side: 'long',
        entry: 1,
        qty: 1
      }],
      notes: []
    }]
  }));

  assert.equal(await fresh.store.load(), true);
  assert.equal(fresh.store.state.version, 4);
  assert.equal(fresh.store.state.settings.timezone, 'Europe/Moscow');
  const migrated = fresh.store.state.trades[0];
  assert.equal(migrated.timeUtc, '2026-01-14T22:30:00.000Z');
  assert.equal(migrated.date, '2026-01-15');
  assert.equal(migrated.time, '01:30');

  fresh.store.state.settings = Object.assign({}, fresh.store.state.settings, {
    timezone: 'America/New_York'
  });
  assert.equal(migrated.date, '2026-01-14');
  assert.equal(migrated.time, '17:30');
});

test('v3 trade without a timezone keeps its wall-clock date and time after migration', async function () {
  const { TJ: fresh, storage } = loadTradeJournal();
  const systemZone = fresh.utils.systemTimeZone();
  storage.setItem(fresh.store.KEY, JSON.stringify({
    version: 3,
    accounts: [{
      id: 'acc',
      name: 'Основной счёт',
      settings: { currency: '$' },
      trades: [{
        id: 'legacy',
        date: '2026-01-15',
        time: '10:30',
        symbol: 'EURUSD',
        side: 'long',
        entry: 1,
        qty: 1
      }],
      notes: []
    }]
  }));
  assert.equal(await fresh.store.load(), true);
  const migrated = fresh.store.state.trades[0];
  assert.equal(migrated.date, '2026-01-15');
  assert.equal(migrated.time, '10:30');
  assert.equal(migrated.timeUtc, fresh.utils.zonedToUtc('2026-01-15', '10:30', systemZone));
});

test('breakeven-sized trades contribute exact PnL to metrics.net, balanceAll and groupRows', function () {
  const { TJ: fresh } = loadTradeJournal();
  const s = fresh.store;
  const plus = s.normalizeTrade({
    id: 'be-plus',
    date: '2026-01-05',
    symbol: 'EURUSD',
    side: 'long',
    entry: 0,
    stop: 1,
    qty: 1,
    exits: [{ qty: 1, price: 0.003, date: '2026-01-05' }]
  });
  const minus = s.normalizeTrade({
    id: 'be-minus',
    date: '2026-01-06',
    symbol: 'GBPUSD',
    side: 'long',
    entry: 0,
    stop: 1,
    qty: 1,
    exits: [{ qty: 1, price: -0.003, date: '2026-01-06' }]
  });
  const secondPlus = s.normalizeTrade({
    id: 'be-plus-2',
    date: '2026-01-07',
    symbol: 'EURUSD',
    side: 'long',
    entry: 0,
    stop: 1,
    qty: 1,
    exits: [{ qty: 1, price: 0.003, date: '2026-01-07' }]
  });

  s.state.trades = [plus, minus, secondPlus];
  const m = s.metrics(s.state.trades, s.state.settings.startBalance);
  assert.equal(m.be, 3);
  assert.equal(m.wins, 0);
  assert.equal(m.losses, 0);
  assert.ok(Math.abs(m.net - 0.003) < 1e-12);
  assert.equal(m.grossProfit, 0);
  assert.equal(m.grossLoss, 0);
  assert.equal(m.profitFactor, 0);
  assert.equal(m.endBalance, s.balanceAll());

  const grouped = s.groupRows(m.rows, function (item) { return item.symbol; });
  const eurusd = grouped.find(function (g) { return g.key === 'EURUSD'; });
  const gbpusd = grouped.find(function (g) { return g.key === 'GBPUSD'; });
  assert.ok(Math.abs(eurusd.pnl - 0.006) < 1e-12);
  assert.equal(eurusd.grossProfit, 0);
  assert.equal(eurusd.profitFactor, 0);
  assert.ok(Math.abs(gbpusd.pnl - (-0.003)) < 1e-12);
  assert.equal(gbpusd.grossLoss, 0);
  assert.equal(gbpusd.profitFactor, 0);
});

test('plannedRR checks trade direction for target and initial stop (FIN-04)', function () {
  assert.equal(store.plannedRR({ side: 'long', entry: 100, stop: 95, target: 115 }), 3);
  assert.equal(store.plannedRR({ side: 'short', entry: 100, stop: 105, target: 85 }), 3);
  assert.equal(store.plannedRR({ side: 'long', entry: 100, stop: 95, target: 90 }), null);
  assert.equal(store.plannedRR({ side: 'short', entry: 100, stop: 105, target: 110 }), null);
  assert.equal(store.plannedRR({ side: 'long', entry: 100, stop: 105, target: 115 }), null);
});

test('analyzeImport counts multiple screenshots and caps beyond 4 (FEAT-06)', function () {
  const s = store;
  const stats = s.analyzeImport({
    version: 4,
    activeAccountId: 'a1',
    accounts: [{
      id: 'a1',
      name: 'Main',
      settings: {},
      trades: [{
        id: 't1',
        date: '2026-01-05',
        symbol: 'BTCUSD',
        side: 'long',
        entry: 10,
        qty: 1,
        screenshots: [
          { src: 'data:image/png;base64,AAAA', label: 'HTF' },
          { src: 'data:image/png;base64,BBBB', label: 'Вход' },
          { src: 'data:image/gif;base64,CCCC', label: 'Bad' },
          { src: 'data:image/png;base64,DDDD', label: 'Выход' },
          { src: 'data:image/png;base64,EEEE', label: 'Excess' }
        ]
      }],
      notes: []
    }]
  });
  assert.equal(stats.screenshots, 5);
  assert.equal(stats.screenshotsAccepted, 3);
  assert.equal(stats.screenshotsDropped, 2);
  assert.equal(stats.screenshotsInvalid, 1);
});

test('scale-in entries compute weighted entry price, total qty and preserve fee presets (FEAT-10, FEAT-01)', function () {
  const s = store;
  const scaled = s.normalizeTrade({
    id: 'scaled-1',
    date: '2026-02-10',
    symbol: 'BTCUSD',
    side: 'long',
    stop: 90,
    fees: 10,
    entries: [
      { id: 'en1', qty: 1, price: 100, date: '2026-02-10' },
      { id: 'en2', qty: 3, price: 120, date: '2026-02-11' }
    ],
    exits: [
      { id: 'ex1', qty: 4, price: 130, date: '2026-02-12' }
    ]
  });
  // Weighted average entry: (1*100 + 3*120) / 4 = 460 / 4 = 115
  assert.equal(scaled.qty, 4);
  assert.equal(scaled.entry, 115);
  assert.equal(s.weightedEntry(scaled), 115);
  assert.equal(s.tradeEntries(scaled).length, 2);
  // PnL = (130 - 115) * 4 - 10 = 50
  assert.equal(s.tradePnl(scaled), 50);
  // Risk = |115 - 90| * 4 = 100, R = 0.5
  assert.equal(s.tradeRisk(scaled), 100);
  assert.equal(s.tradeR(scaled), 0.5);
  assert.equal(s.isClosed(scaled), true);

  s.state.settings = Object.assign({}, s.state.settings, { feePresets: [2.5, 0, -5, 2.5, 12.75] });
  assert.deepEqual(Array.from(s.state.settings.feePresets), [2.5, 12.75]);
});

test('computes directional openRisk, openPortfolioRisk, breakeven winrate and return on closed risk (FEAT-04)', function () {
  const s = store;
  // Closed winner (+3R: entry 100, stop 95, qty 2 => risk $10, exit 115 => pnl +$30)
  const w1 = s.normalizeTrade({
    id: 'w1', date: '2026-01-05', symbol: 'BTCUSD', side: 'long',
    entry: 100, stop: 95, qty: 2, exits: [{ id: 'e1', qty: 2, price: 115, date: '2026-01-05' }]
  });
  // Closed loser (-1R: risk $10, pnl -$10)
  const l1 = s.normalizeTrade({
    id: 'l1', date: '2026-01-06', symbol: 'BTCUSD', side: 'long',
    entry: 100, stop: 95, qty: 2, exits: [{ id: 'e2', qty: 2, price: 90, date: '2026-01-06' }]
  });
  // net = +$30 - $20 = +$10, closedRisk = $20 => returnOnClosedRisk = +50%
  const m = s.metrics([w1, l1], 1000);
  assert.equal(Math.round(m.payoffRatio * 100) / 100, 1.5);
  assert.equal(Math.round(m.beWinRate), 40);
  assert.equal(m.closedRisk, 20);
  assert.equal(Math.round(m.returnOnClosedRisk), 50);

  // Open positions: normal open ($15 risk), profit-locked stop ($0 risk), missing stop (unprotected)
  const openRiskTrade = s.normalizeTrade({
    id: 'o1', date: '2026-01-07', symbol: 'ETHUSD', side: 'long', entry: 100, stop: 90, currentStop: 95, qty: 3
  });
  const lockedTrade = s.normalizeTrade({
    id: 'o2', date: '2026-01-07', symbol: 'SOLUSD', side: 'long', entry: 50, stop: 45, currentStop: 55, qty: 2
  });
  const noStopTrade = s.normalizeTrade({
    id: 'o3', date: '2026-01-07', symbol: 'XRPUSD', side: 'short', entry: 1, qty: 100
  });
  assert.equal(s.openRisk(openRiskTrade), 15);
  assert.equal(s.openRisk(lockedTrade), 0);
  assert.equal(s.openRisk(noStopTrade), null);

  const portfolio = s.openPortfolioRisk([w1, openRiskTrade, lockedTrade, noStopTrade], 1500);
  assert.equal(portfolio.openCount, 3);
  assert.equal(portfolio.protectedCount, 2);
  assert.equal(portfolio.unprotectedCount, 1);
  assert.equal(portfolio.totalRisk, 15);
  assert.equal(portfolio.riskPct, 1);
});

test('drawdownSeries computes depth, duration and groupRows supports multi-tag arrays (FEAT-03)', function () {
  const s = store;
  const t1 = s.normalizeTrade({
    id: 'd1', date: '2026-01-01', symbol: 'BTCUSD', side: 'long', entry: 100, qty: 1,
    tags: ['breakout', 'trend'], exits: [{ id: 'e1', qty: 1, price: 200, date: '2026-01-01' }] // equity +100, peak 1100
  });
  const t2 = s.normalizeTrade({
    id: 'd2', date: '2026-01-02', symbol: 'BTCUSD', side: 'long', entry: 100, qty: 1,
    tags: ['breakout'], exits: [{ id: 'e2', qty: 1, price: 45, date: '2026-01-04' }] // equity +45, dd 55 (5%), duration 3 days, 1 trade
  });
  const t3 = s.normalizeTrade({
    id: 'd3', date: '2026-01-05', symbol: 'ETHUSD', side: 'long', entry: 100, qty: 1,
    tags: ['trend'], exits: [{ id: 'e3', qty: 1, price: 80, date: '2026-01-11' }] // equity +25, dd 75, duration 10 days, 2 trades
  });
  const t4 = s.normalizeTrade({
    id: 'd4', date: '2026-01-12', symbol: 'SOLUSD', side: 'long', entry: 100, qty: 1,
    tags: [], exits: [{ id: 'e4', qty: 1, price: 200, date: '2026-01-12' }] // equity +125, new peak, dd 0
  });

  const dd = s.drawdownSeries([t1, t2, t3, t4], 1000);
  assert.equal(dd.points.length, 5);
  assert.equal(dd.maxDD, 75);
  assert.equal(Math.round((dd.maxDDPct) * 100) / 100, Math.round((75 / 1100) * 10000) / 100);
  assert.equal(dd.maxDurationDays, 10);
  assert.equal(dd.maxDurationTrades, 2);
  assert.equal(dd.currentDD, 0);

  const m = s.metrics([t1, t2, t3, t4], 1000);
  const byTags = s.groupRows(m.rows, function (t) { return t.tags && t.tags.length ? t.tags : ['__EMPTY__']; });
  const breakout = byTags.find(function (g) { return g.key === 'breakout'; });
  const trend = byTags.find(function (g) { return g.key === 'trend'; });
  assert.equal(breakout.count, 2);
  assert.equal(breakout.pnl, 45);
  assert.equal(trend.count, 2);
  assert.equal(trend.pnl, 80);
});

test('normalizes settings pre-trade checklist and trade checklist items (FEAT-05)', function () {
  const s = store;
  s.state.settings = Object.assign({}, s.state.settings, {
    checklist: ['  Тренд подтверждён ', '', 'тренд подтверждён', 'Стоп выставлен']
  });
  assert.deepEqual(Array.from(s.state.settings.checklist), ['Тренд подтверждён', 'Стоп выставлен']);

  const t = s.normalizeTrade({
    id: 'chk-1', date: '2026-02-01', symbol: 'BTCUSD', side: 'long', entry: 100, qty: 1,
    checklist: [{ text: 'Тренд подтверждён', done: true }, { text: '   ', done: true }, { text: 'Стоп выставлен', done: false }]
  });
  assert.deepEqual(JSON.parse(JSON.stringify(t.checklist)), [
    { text: 'Тренд подтверждён', done: true },
    { text: 'Стоп выставлен', done: false }
  ]);
});

test('positionQtyForRisk and tradeRiskPct compute sizes and % against current capital', function () {
  const s = store;
  const longSize = s.positionQtyForRisk({
    balance: 12000,
    riskPercent: 1,
    entry: 100,
    stop: 95,
    multiplier: 1,
    side: 'long'
  });
  assert.equal(longSize.qty, 24);
  assert.equal(longSize.riskAmount, 120);

  const shortMult = s.positionQtyForRisk({
    balance: 10000,
    riskPercent: 0.5,
    entry: 200,
    stop: 210,
    multiplier: 2,
    side: 'short'
  });
  assert.equal(shortMult.qty, 2.5);
  assert.equal(shortMult.riskAmount, 50);

  assert.match(s.positionQtyForRisk({ balance: 0, riskPercent: 1, entry: 100, stop: 95 }).error, /капитал/);
  assert.match(s.positionQtyForRisk({ balance: 10000, riskPercent: 1, entry: 100, stop: 105, side: 'long' }).error, /Long/);
  assert.match(s.positionQtyForRisk({ balance: 10000, riskPercent: 1, entry: 100, stop: 95, side: 'short' }).error, /Short/);

  const pct = s.tradeRiskPct({ entry: 100, stop: 95, qty: 24, multiplier: 1 }, 12000);
  assert.equal(pct, 1);
  assert.equal(s.tradeRiskPct({ entry: 100, qty: 24 }, 12000), null);
});

test('riskBase setting and riskCapital distinguish current vs initial capital', function () {
  const s = store;
  const origSettings = Object.assign({}, s.state.settings);
  const origTrades = s.state.trades.slice();
  try {
    s.state.settings = {};
    assert.equal(s.state.settings.riskBase, 'current');
    s.state.settings = Object.assign({}, s.state.settings, { riskBase: 'weird' });
    assert.equal(s.state.settings.riskBase, 'current');
    s.state.settings = Object.assign({}, s.state.settings, { startBalance: 10000, riskPercent: 1, riskBase: 'initial', currency: '$' });
    assert.equal(s.state.settings.riskBase, 'initial');

    s.state.trades = [
      s.normalizeTrade({
        id: 'profit-1', date: '2026-03-01', symbol: 'NVDA', side: 'long',
        entry: 100, qty: 100, exits: [{ id: 'e1', qty: 100, price: 150, date: '2026-03-01' }]
      }),
      s.normalizeTrade({
        id: 'open-1', date: '2026-03-02', symbol: 'MSFT', side: 'long',
        entry: 100, stop: 95, qty: 30
      })
    ];

    assert.equal(s.balanceAll(), 15000);
    assert.equal(s.riskCapital('current'), 15000);
    assert.equal(s.riskCapital('initial'), 10000);
    assert.equal(s.riskCapital(), 10000);

    const openFromCurrent = s.openPortfolioRisk(s.state.trades, s.riskCapital('current'));
    const openFromInitial = s.openPortfolioRisk(s.state.trades, s.riskCapital('initial'));
    assert.equal(openFromCurrent.totalRisk, 150);
    assert.equal(openFromCurrent.riskPct, 1);
    assert.equal(openFromInitial.riskPct, 1.5);
  } finally {
    s.state.settings = origSettings;
    s.state.trades = origTrades;
  }
});

test('hostile JSON objects without toString, non-positive entry/qty, huge numbers, and Object.prototype keys are handled safely (FIX-09)', async function () {
  const nullProto = Object.create(null);
  const hostile = { toString: null, valueOf: null };

  // analyzeImport and normalizeTrade must not throw TypeError on hostile objects
  const stats = store.analyzeImport({
    version: 4,
    activeAccountId: hostile,
    profile: { name: hostile },
    accounts: [{
      id: hostile,
      name: hostile,
      settings: { currency: hostile },
      trades: [{
        id: hostile,
        date: '2026-04-01',
        symbol: hostile,
        side: 'long',
        entry: 100,
        qty: 1,
        notes: hostile,
        setup: hostile,
        tags: [hostile, nullProto]
      }],
      notes: [{
        id: hostile,
        date: '2026-04-01',
        mood: 'toString',
        title: hostile,
        text: 'valid text'
      }]
    }]
  });
  assert.equal(stats.trades, 1);
  assert.equal(stats.tradesAccepted, 0);

  // Negative entry, non-positive qty, and numbers > 1e15 must be rejected
  assert.equal(store.normalizeTrade({ date: '2026-04-01', symbol: 'BTC', entry: -10, qty: 1 }), null);
  assert.equal(store.normalizeTrade({ date: '2026-04-01', symbol: 'BTC', entry: 100, qty: -5 }), null);
  assert.equal(store.normalizeTrade({ date: '2026-04-01', symbol: 'BTC', entry: 100, qty: 0 }), null);
  assert.equal(store.normalizeTrade({ date: '2026-04-01', symbol: 'BTC', entry: 1e20, qty: 1 }), null);
  assert.equal(store.normalizeTrade({ date: '2026-04-01', symbol: 'BTC', entry: 100, qty: 1e20 }), null);

  // Object.prototype keys in moodMeta / note normalization must fall back to neutral
  assert.equal(U.moodMeta('toString').score, 3);
  assert.equal(U.moodMeta('constructor').score, 3);
  const { TJ: fresh } = loadTradeJournal();
  await fresh.store.replaceData({
    version: 4,
    activeAccountId: 'acc-1',
    accounts: [{
      id: 'acc-1',
      name: 'Main',
      trades: [],
      notes: [{ date: '2026-04-01', mood: 'constructor', text: 'hello' }]
    }]
  });
  assert.equal(fresh.store.state.notes[0].mood, 'neutral');
});

test('changing settings.timezone invalidates dayPnlMap cache and shifts same-day exits with trade.date (FIX-10)', function () {
  const { TJ: fresh } = loadTradeJournal();
  const s = fresh.store;
  s.state.settings = Object.assign({}, s.state.settings, { timezone: 'UTC' });
  const t = s.normalizeTrade({
    id: 'tz-1',
    date: '2026-01-05',
    time: '23:30',
    symbol: 'BTCUSD',
    side: 'long',
    entry: 100,
    qty: 1,
    exits: [{ id: 'e1', qty: 1, price: 150, date: '2026-01-05' }]
  }, { timeZone: 'UTC' });
  s.state.trades = [t];

  // Warm cache in UTC: 2026-01-05 has +50
  const mapUtc = s.dayPnlMap(s.state.trades);
  assert.equal(mapUtc.get('2026-01-05').pnl, 50);

  // Switch timezone to UTC+3 (Europe/Moscow): 23:30 UTC -> 02:30 next day (2026-01-06)
  s.state.settings = Object.assign({}, s.state.settings, { timezone: 'Europe/Moscow' });
  assert.equal(s.state.trades[0].date, '2026-01-06');
  assert.equal(s.state.trades[0].exits[0].date, '2026-01-06');
  const mapMsk = s.dayPnlMap(s.state.trades);
  assert.equal(mapMsk.has('2026-01-05'), false);
  assert.equal(mapMsk.get('2026-01-06').pnl, 50);
});

test('normalizeTrade rejects Windows reserved device names in file screenshot refs (FIX-15)', function () {
  const t = store.normalizeTrade({
    id: 'win-res-1',
    date: '2026-04-10',
    symbol: 'BTCUSD',
    side: 'long',
    entry: 100,
    qty: 1,
    screenshots: [
      { src: 'file:screenshots/CON.png', label: 'bad1' },
      { src: 'file:screenshots/nul.jpg', label: 'bad2' },
      { src: 'file:screenshots/COM1.webp', label: 'bad3' },
      { src: 'file:screenshots/lpt9.png', label: 'bad4' },
      { src: 'file:screenshots/shot-ok-1.png', label: 'good' }
    ]
  });
  assert.equal(t.screenshots.length, 1);
  assert.equal(t.screenshots[0].src, 'file:screenshots/shot-ok-1.png');
});

test('FIX-16: same-day exit order, BE grossProfit/PF, BE-adjusted beWinRate, directional tradeRisk, and strict calendar dates', async function () {
  const { TJ: fresh } = loadTradeJournal();
  const s = fresh.store;

  // 1) Same-day exits keep array index order even when exitId sorts inversely
  const tOrder = s.normalizeTrade({
    id: 'ord-1',
    date: '2026-04-10',
    time: '10:00',
    symbol: 'BTCUSD',
    side: 'long',
    entry: 100,
    qty: 2,
    exits: [
      { id: 'z-first', qty: 1, price: 80, date: '2026-04-10' },  // -20 first
      { id: 'a-second', qty: 1, price: 150, date: '2026-04-10' } // +50 second
    ]
  });
  const ev = s.pnlEventRows([tOrder]);
  assert.equal(ev[0].exitId, 'z-first');
  assert.equal(ev[1].exitId, 'a-second');
  const mOrder = s.metrics([tOrder], 1000);
  assert.equal(mOrder.maxDD, 20);

  // 2) Two BE trades of +$0.003 must not yield profitFactor: Infinity
  const be1 = s.normalizeTrade({ id: 'b1', date: '2026-04-10', symbol: 'EURUSD', side: 'long', entry: 100, qty: 1, exits: [{ qty: 1, price: 100.003, date: '2026-04-10' }] });
  const be2 = s.normalizeTrade({ id: 'b2', date: '2026-04-11', symbol: 'EURUSD', side: 'long', entry: 100, qty: 1, exits: [{ qty: 1, price: 100.003, date: '2026-04-11' }] });
  const mBe = s.metrics([be1, be2], 1000);
  assert.equal(mBe.grossProfit, 0);
  assert.equal(mBe.grossLoss, 0);
  assert.equal(mBe.profitFactor, 0);
  assert.ok(Math.abs(mBe.net - 0.006) < 1e-9);

  // 3) Decision #4: winRate = wins / count, beWinRate adjusts for BE share so 0-PnL is not below beWinRate
  const w1 = s.normalizeTrade({ id: 'w1', date: '2026-04-10', symbol: 'BTC', side: 'long', entry: 100, stop: 90, qty: 10, exits: [{ qty: 10, price: 110, date: '2026-04-10' }] }); // +100
  const l1 = s.normalizeTrade({ id: 'l1', date: '2026-04-11', symbol: 'BTC', side: 'long', entry: 100, stop: 90, qty: 10, exits: [{ qty: 10, price: 90, date: '2026-04-11' }] });  // -100
  const z1 = s.normalizeTrade({ id: 'z1', date: '2026-04-12', symbol: 'BTC', side: 'long', entry: 100, stop: 90, qty: 10, exits: [{ qty: 10, price: 100, date: '2026-04-12' }] }); // 0
  const z2 = s.normalizeTrade({ id: 'z2', date: '2026-04-13', symbol: 'BTC', side: 'long', entry: 100, stop: 90, qty: 10, exits: [{ qty: 10, price: 100, date: '2026-04-13' }] }); // 0
  const mMix = s.metrics([w1, l1, z1, z2], 10000);
  assert.equal(mMix.winRate, 25);
  assert.equal(mMix.beWinRate, 25);

  // 4) tradeRisk rejects wrong-side stops (stop in profit zone)
  assert.equal(s.tradeRisk({ side: 'long', entry: 100, stop: 105, qty: 10, multiplier: 1 }), null);
  assert.equal(s.tradeRisk({ side: 'short', entry: 100, stop: 95, qty: 10, multiplier: 1 }), null);
  assert.equal(s.tradeRisk({ side: 'long', entry: 100, stop: 95, qty: 10, multiplier: 1 }), 50);
  assert.equal(s.tradeRisk({ side: 'short', entry: 100, stop: 105, qty: 10, multiplier: 1 }), 50);

  // 5) normalizeExitDate & normalizeNote reject impossible dates like 2026-02-31
  const tBadExitDate = s.normalizeTrade({
    id: 'bad-ed', date: '2026-02-28', symbol: 'ETH', side: 'long', entry: 100, qty: 1,
    exits: [{ qty: 1, price: 110, date: '2026-02-31' }]
  });
  assert.equal(tBadExitDate.exits[0].date, '2026-02-28');
  await s.replaceData({
    version: 4,
    activeAccountId: 'acc-nd',
    accounts: [{ id: 'acc-nd', name: 'Main', trades: [], notes: [{ id: 'bad-nd', date: '2026-02-31', text: 'note' }] }]
  });
  assert.notEqual(s.state.notes[0].date, '2026-02-31');
});

test('FIX-18: Web with IndexedDB imports 4MB desktop screenshot without dropping it', function () {
  const { TJ: fresh } = loadTradeJournal([], {
    globals: {
      indexedDB: { open: function () {} }
    }
  });
  const bigBase64 = 'data:image/png;base64,' + 'A'.repeat(4200000);
  const stats = fresh.store.analyzeImport({
    version: 4,
    activeAccountId: 'a1',
    accounts: [{
      id: 'a1',
      name: 'Main',
      trades: [{
        id: 't-big',
        date: '2026-04-01',
        symbol: 'BTCUSD',
        side: 'long',
        entry: 100,
        qty: 1,
        screenshots: [{ src: bigBase64, label: '4MB' }]
      }],
      notes: []
    }]
  });
  assert.equal(stats.screenshotsTooLarge, 0);
  assert.equal(stats.screenshots, 1);
});

test('M-01: store trims untrimmed timezone in normalizeTrade and normalizeSettings', function () {
  const { TJ: fresh } = loadTradeJournal();
  const s = fresh.store;

  s.state.settings = { timezone: '  Europe/Moscow  ' };
  assert.equal(s.state.settings.timezone, 'Europe/Moscow');

  const t = s.normalizeTrade({
    id: 'tz-trim',
    date: '2026-01-15',
    time: '14:30',
    symbol: 'EURUSD',
    side: 'long',
    entry: 1.1,
    qty: 1
  }, { timeZone: '  America/New_York  ' });
  assert.equal(t.timeUtc, '2026-01-15T19:30:00.000Z');
  assert.equal(t.date, '2026-01-15');
  assert.equal(t.time, '14:30');
});

test('M-02: analyzeImport counts all dropped trades including negative entry, zero qty, and oversized numbers', function () {
  const stats = store.analyzeImport({
    accounts: [{
      trades: [
        { date: '2026-01-05', symbol: 'BTC', side: 'long', entry: 100, qty: 1 },
        { date: '2026-01-05', symbol: 'BTC', side: 'long', entry: -10, qty: 1 },
        { date: '2026-01-05', symbol: 'BTC', side: 'long', entry: 100, qty: 0 },
        { date: '2026-01-05', symbol: 'BTC', side: 'long', entry: 1e20, qty: 1 },
        { date: '2026-01-05', symbol: '', side: 'long', entry: 100, qty: 1 },
        { date: '2026-02-31', symbol: 'BTC', side: 'long', entry: 100, qty: 1 }
      ],
      notes: []
    }]
  });
  assert.equal(stats.trades, 6);
  assert.equal(stats.tradesAccepted, 1);
  assert.equal(stats.tradesDropped, 5);
});

test('M-03: addAccount enforces MAX_ACCOUNTS and omits upscale settings from cloned active account', function () {
  const { TJ: fresh } = loadTradeJournal();
  const s = fresh.store;
  assert.equal(s.MAX_ACCOUNTS, 50);

  s.state.settings = Object.assign({}, s.state.settings, {
    currency: '€',
    riskPercent: 2.5,
    upscale: { accountId: 'up-123', autoSync: true, intervalSec: 30 }
  });

  const second = s.addAccount('Second');
  assert.ok(second);
  assert.equal(second.settings.currency, '€');
  assert.equal(second.settings.riskPercent, 2.5);
  assert.equal(second.settings.upscale, undefined);

  while (s.state.accounts.length < s.MAX_ACCOUNTS) {
    assert.ok(s.addAccount('Acc ' + (s.state.accounts.length + 1)));
  }
  assert.equal(s.state.accounts.length, s.MAX_ACCOUNTS);
  assert.equal(s.addAccount('Overflow'), null);
  assert.equal(s.state.accounts.length, s.MAX_ACCOUNTS);
});

test('M-05: tradePnl returns null when all exits are invalid and tradeRisk matches over-exited qty', function () {
  assert.equal(store.tradePnl({
    entry: 100,
    qty: 10,
    side: 'long',
    exits: [{ qty: 0, price: 110 }, { qty: -2, price: 120 }, { qty: 1, price: null }]
  }), null);

  const overExited = store.normalizeTrade({
    id: 'over-1',
    date: '2026-01-05',
    symbol: 'BTCUSD',
    side: 'long',
    entry: 100,
    stop: 95,
    qty: 10,
    exits: [{ id: 'e1', qty: 15, price: 110, date: '2026-01-05' }]
  });
  assert.equal(store.tradePnl(overExited), 150);
  assert.equal(store.tradeRisk(overExited), 75);
  assert.equal(store.tradeR(overExited), 2);
  assert.equal(store.tradeRisk(overExited, { full: true }), 50);
});

test('L-01: normalizeTrade preserves distinct per-exit fees when raw.fees is omitted and stays idempotent', function () {
  const omitted = store.normalizeTrade({
    id: 'distinct-fees',
    date: '2026-01-05',
    symbol: 'ETHUSD',
    side: 'long',
    entry: 100,
    qty: 10,
    exits: [
      { id: 'e1', qty: 5, price: 110, date: '2026-01-05', fees: 1 },
      { id: 'e2', qty: 5, price: 120, date: '2026-01-06', fees: 9 }
    ]
  });
  assert.equal(omitted.fees, 10);
  assert.equal(omitted.exits[0].fees, 1);
  assert.equal(omitted.exits[1].fees, 9);
  assert.deepEqual(store.normalizeTrade(omitted), omitted);

  const explicitZero = store.normalizeTrade({
    id: 'explicit-zero',
    date: '2026-01-05',
    symbol: 'ETHUSD',
    side: 'long',
    entry: 100,
    qty: 10,
    fees: 0,
    exits: [
      { id: 'e1', qty: 5, price: 110, date: '2026-01-05', fees: 1 },
      { id: 'e2', qty: 5, price: 120, date: '2026-01-06', fees: 9 }
    ]
  });
  assert.equal(explicitZero.fees, 0);
  assert.equal(explicitZero.exits[0].fees, 0);
  assert.equal(explicitZero.exits[1].fees, 0);
});

test('prop accounts: stage progress, advance resets balance, preserve past trades, and account conversion', async function () {
  const { TJ } = loadTradeJournal();
  const s = TJ.store;

  const propAcc = s.addAccount('FTMO 10k', {
    startBalance: 10000,
    prop: {
      stages: [
        { id: 'st-1', name: 'Phase 1', targetPct: 10, funded: false },
        { id: 'st-2', name: 'Phase 2', targetPct: 5, funded: false },
        { id: 'st-f', name: 'Funded', targetPct: null, funded: true }
      ],
      currentStageIndex: 0
    }
  });
  assert.equal(s.isPropAccount(propAcc), true);
  assert.equal(s.activePropStage(propAcc).id, 'st-1');
  assert.equal(s.balanceAll(), 10000);

  // Add +1000 trade in Phase 1 (10% target reached)
  propAcc.trades.push(s.normalizeTrade({
    id: 'p1-t1',
    date: '2026-06-01',
    symbol: 'EURUSD',
    side: 'long',
    entry: 100,
    qty: 100,
    fees: 0,
    exits: [{ qty: 100, price: 110, date: '2026-06-01' }],
    propStageId: 'st-1'
  }));
  s.invalidateCache();
  const p1 = s.propStageProgress(propAcc);
  assert.equal(p1.balance, 11000);
  assert.equal(p1.profitPct, 10);
  assert.equal(p1.targetReached, true);
  assert.equal(s.balanceAll(), 11000);

  // Advance to Phase 2 -> balance resets to 10000, Phase 1 trade stays in st-1
  const adv1 = s.advancePropStage(propAcc.id);
  assert.equal(adv1.ok, true);
  assert.equal(s.activePropStage(propAcc).id, 'st-2');
  assert.equal(s.balanceAll(), 10000);
  assert.equal(s.tradesForPropStage(propAcc.trades, propAcc, 'st-1').length, 1);
  assert.equal(s.tradesForPropStage(propAcc.trades, propAcc, 'current').length, 0);
  assert.equal(s.propStageProgress(propAcc).balance, 10000);

  // Add +500 trade in Phase 2 (5% target reached) and advance to Funded
  propAcc.trades.push(s.normalizeTrade({
    id: 'p2-t1',
    date: '2026-06-05',
    symbol: 'GBPUSD',
    side: 'long',
    entry: 100,
    qty: 50,
    fees: 0,
    exits: [{ qty: 50, price: 110, date: '2026-06-05' }],
    propStageId: 'st-2'
  }));
  s.invalidateCache();
  assert.equal(s.propStageProgress(propAcc).targetReached, true);
  const adv2 = s.advancePropStage(propAcc.id);
  assert.equal(adv2.ok, true);
  assert.equal(s.activePropStage(propAcc).funded, true);
  assert.equal(s.balanceAll(), 10000);

  // Convert back to personal -> all trades kept, balance sums both trades (10000 + 1000 + 500)
  assert.equal(s.updateAccount(propAcc.id, { prop: null }), true);
  assert.equal(s.isPropAccount(propAcc), false);
  assert.equal(propAcc.trades.length, 2);
  assert.equal(s.balanceAll(), 11500);

  // Convert personal account with trades back to prop -> trades tagged to active stage
  assert.equal(s.updateAccount(propAcc.id, {
    prop: {
      stages: [
        { id: 'np-1', name: 'Challenge', targetPct: 8, funded: false },
        { id: 'np-2', name: 'Funded', targetPct: null, funded: true }
      ],
      currentStageIndex: 0
    }
  }), true);
  assert.equal(s.isPropAccount(propAcc), true);
  assert.equal(propAcc.trades.every(function (t) { return t.propStageId === 'np-1'; }), true);
  assert.equal(s.balanceAll(), 11500);

  // Editing stages (removing stage with trades) reassigns orphaned trades to active stage
  assert.equal(s.updateAccount(propAcc.id, {
    prop: {
      stages: [
        { id: 'np-new', name: 'Only Funded', targetPct: null, funded: true }
      ],
      currentStageIndex: 0
    }
  }), true);
  assert.equal(propAcc.trades.length, 2);
  assert.equal(propAcc.trades.every(function (t) { return t.propStageId === 'np-new'; }), true);
});

test('setAccountBalance safely adjusts initial and current balance without mutating trades', function () {
  const { TJ } = loadTradeJournal();
  const s = TJ.store;
  const acc = s.activeAccount();
  acc.settings.startBalance = 10000;
  acc.trades = [
    s.normalizeTrade({
      id: 'b1',
      date: '2026-06-01',
      symbol: 'BTCUSDT',
      side: 'long',
      entry: 60000,
      qty: 1,
      fees: 0,
      exits: [{ qty: 1, price: 61500, date: '2026-06-01' }]
    })
  ];
  s.invalidateCache();
  assert.equal(s.balanceAll(), 11500);

  // Set current balance to 9000 (e.g. withdrawal of 2500) -> trade untouched, adj = -2500
  const r1 = s.setAccountBalance(acc.id, 'current', 9000);
  assert.equal(r1.ok, true);
  assert.equal(r1.startBalance, 10000);
  assert.equal(r1.balanceAdjustment, -2500);
  assert.equal(s.balanceAll(), 9000);
  assert.equal(s.riskCapital('current'), 9000);
  assert.equal(s.tradePnl(acc.trades[0]), 1500);

  // Set starting capital to 12000 and reset adjustment -> balance = 12000 + 1500 = 13500
  const r2 = s.setAccountBalance(acc.id, 'initial', 12000, { resetAdjustment: true });
  assert.equal(r2.ok, true);
  assert.equal(r2.startBalance, 12000);
  assert.equal(r2.balanceAdjustment, 0);
  assert.equal(s.balanceAll(), 13500);
});

test('prop drawdown limits: editing limits, daily/total static & trailing breach, archive export, reopen', async function () {
  const { TJ } = loadTradeJournal();
  const s = TJ.store;
  const today = TJ.utils.todayISO();
  const yesterday = TJ.utils.addDaysISO(today, -1);

  const acc = s.addAccount('Prop Risk 10k', {
    startBalance: 10000,
    prop: {
      stages: [
        { id: 'r1', name: 'Phase 1', targetPct: 10, funded: false },
        { id: 'r2', name: 'Funded', targetPct: null, funded: true }
      ],
      currentStageIndex: 0,
      dailyLossLimitPct: 5,
      maxDrawdownPct: 10,
      maxDrawdownType: 'static'
    }
  });
  assert.equal(acc.prop.dailyLossLimitPct, 5);
  assert.equal(acc.prop.maxDrawdownPct, 10);
  assert.equal(acc.prop.maxDrawdownType, 'static');
  assert.equal(s.isPropBreached(acc), false);

  // Edit stage target and drawdown limits
  assert.equal(s.updateAccount(acc.id, {
    prop: {
      stages: [
        { id: 'r1', name: 'Step 1', targetPct: 8, funded: false },
        { id: 'r2', name: 'Funded Live', targetPct: null, funded: true }
      ],
      currentStageIndex: 0,
      dailyLossLimitPct: 4,
      maxDrawdownPct: 8,
      maxDrawdownType: 'static'
    }
  }), true);
  assert.equal(acc.prop.stages[0].name, 'Step 1');
  assert.equal(acc.prop.stages[0].targetPct, 8);
  assert.equal(acc.prop.dailyLossLimitPct, 4);
  assert.equal(acc.prop.maxDrawdownPct, 8);

  // Losing trade -400 today (= 4% daily loss) triggers daily breach without deleting trades
  acc.trades.push(s.normalizeTrade({
    id: 'loss-daily',
    date: today,
    symbol: 'EURUSD',
    side: 'long',
    entry: 100,
    qty: 40,
    fees: 0,
    exits: [{ qty: 40, price: 90, date: today }],
    propStageId: 'r1'
  }));
  s.invalidateCache();
  const dailyBreach = s.applyPropBreachCheck(acc.id, { checkDate: today });
  assert.equal(dailyBreach.breached, true);
  assert.equal(dailyBreach.breach.reason, 'daily');
  assert.equal(s.isPropBreached(acc), true);
  assert.equal(acc.trades.length, 1);
  assert.equal(s.advancePropStage(acc.id).ok, false);

  // Export single-account archive snapshot contains only this account and its trades
  const archive = await s.exportAccountSnapshot(acc.id);
  assert.equal(archive.accounts.length, 1);
  assert.equal(archive.accounts[0].id, acc.id);
  assert.equal(archive.accounts[0].trades.length, 1);

  // Reopen account and test static total drawdown across 2 days (-450 yesterday, -400 today => 8.5% >= 8%)
  assert.equal(s.reopenPropAccount(acc.id), true);
  assert.equal(s.isPropBreached(acc), false);
  acc.trades = [
    s.normalizeTrade({
      id: 'ld1',
      date: yesterday,
      symbol: 'EURUSD',
      side: 'long',
      entry: 100,
      qty: 45,
      fees: 0,
      exits: [{ qty: 45, price: 90, date: yesterday }],
      propStageId: 'r1'
    }),
    s.normalizeTrade({
      id: 'ld2',
      date: today,
      symbol: 'GBPUSD',
      side: 'long',
      entry: 100,
      qty: 40,
      fees: 0,
      exits: [{ qty: 40, price: 90, date: today }],
      propStageId: 'r1'
    })
  ];
  s.invalidateCache();
  // Raise daily limit to 6% so total static drawdown (8.5% >= 8%) is hit instead
  acc.prop.dailyLossLimitPct = 6;
  const totalBreach = s.applyPropBreachCheck(acc.id, { checkDate: today });
  assert.equal(totalBreach.breached, true);
  assert.equal(totalBreach.breach.reason, 'total');

  // Trailing drawdown: +1000 peak to 11000, then -1000 back to 10000 => 1000 / 11000 = 9.09% >= 8%
  s.reopenPropAccount(acc.id);
  acc.prop.maxDrawdownType = 'trailing';
  acc.trades = [
    s.normalizeTrade({
      id: 'tr1',
      date: yesterday,
      symbol: 'XAUUSD',
      side: 'long',
      entry: 100,
      qty: 100,
      fees: 0,
      exits: [{ qty: 100, price: 110, date: yesterday }],
      propStageId: 'r1'
    }),
    s.normalizeTrade({
      id: 'tr2',
      date: today,
      symbol: 'XAUUSD',
      side: 'long',
      entry: 100,
      qty: 100,
      fees: 0,
      exits: [{ qty: 100, price: 90, date: today }],
      propStageId: 'r1'
    })
  ];
  s.invalidateCache();
  const trailingBreach = s.applyPropBreachCheck(acc.id, { checkDate: today });
  assert.equal(trailingBreach.breached, true);
  assert.equal(trailingBreach.breach.reason, 'total');
});

test('exportTradeSnapshot returns only the requested trade with resolved screenshots', async function () {
  const { TJ } = loadTradeJournal(['js/utils.js', 'js/blobstore.js', 'js/store.js']);
  const s = TJ.store;
  const acc1 = s.activeAccount();
  acc1.name = 'Primary';
  acc1.trades = [
    s.normalizeTrade({
      id: 't1',
      date: '2026-05-01',
      time: '10:30',
      symbol: 'BTCUSDT',
      side: 'long',
      entry: 60000,
      qty: 1,
      screenshots: [{ src: 'data:image/png;base64,AAAA', label: 'Entry' }]
    }),
    s.normalizeTrade({
      id: 't2',
      date: '2026-05-02',
      symbol: 'ETHUSDT',
      side: 'short',
      entry: 3000,
      qty: 2,
      screenshots: [{ src: 'data:image/png;base64,BBBB', label: 'Other' }]
    })
  ];
  const acc2 = s.addAccount('Secondary', { startBalance: 5000 });
  acc2.trades = [
    s.normalizeTrade({
      id: 't3',
      date: '2026-05-03',
      symbol: 'SOLUSDT',
      side: 'long',
      entry: 150,
      qty: 10,
      screenshots: [{ src: 'data:image/png;base64,CCCC', label: 'Wrong account' }]
    })
  ];

  const snap = await s.exportTradeSnapshot(acc1.id, 't1');
  assert.ok(snap);
  assert.equal(snap.account.id, acc1.id);
  assert.equal(snap.account.name, 'Primary');
  assert.equal(snap.trade.id, 't1');
  assert.equal(snap.trade.symbol, 'BTCUSDT');
  assert.equal(snap.trade.screenshots[0].src, 'data:image/png;base64,AAAA');
  assert.equal(await s.exportTradeSnapshot(acc1.id, 't3'), null);
  assert.equal(await s.exportTradeSnapshot('missing', 't1'), null);
});
