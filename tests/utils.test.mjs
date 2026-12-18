import test from 'node:test';
import assert from 'node:assert/strict';
import { loadTradeJournal } from './helpers/load-tj.mjs';
import { fakeDocument } from './helpers/fake-dom.mjs';

const { TJ } = loadTradeJournal();
const U = TJ.utils;

function roundTrip(date, time, zone) {
  const utc = U.zonedToUtc(date, time, zone);
  const back = utc ? U.utcToZoned(utc, zone) : null;
  return { utc: utc, back: back };
}

test('Berlin DST gap resolves deterministically and close to the requested time', function () {
  const first = roundTrip('2026-03-29', '02:30', 'Europe/Berlin');
  const second = roundTrip('2026-03-29', '02:30', 'Europe/Berlin');

  assert.equal(first.utc, '2026-03-29T01:30:00.000Z');
  assert.equal(second.utc, first.utc);
  assert.equal(first.back.date, '2026-03-29');
  assert.equal(first.back.time, '03:30');
});

test('Berlin ambiguous time always selects the same occurrence', function () {
  const first = roundTrip('2026-10-25', '02:30', 'Europe/Berlin');
  const second = roundTrip('2026-10-25', '02:30', 'Europe/Berlin');

  // The later occurrence (CET, UTC+1) is selected.
  assert.equal(first.utc, '2026-10-25T01:30:00.000Z');
  assert.equal(second.utc, first.utc);
  assert.equal(first.back.date, '2026-10-25');
  assert.equal(first.back.time, '02:30');
});

test('New York DST gap resolves forward deterministically to the next valid wall-clock time', function () {
  const first = roundTrip('2026-03-08', '02:30', 'America/New_York');
  const second = roundTrip('2026-03-08', '02:30', 'America/New_York');

  assert.equal(first.utc, '2026-03-08T07:30:00.000Z');
  assert.equal(second.utc, first.utc);
  assert.equal(first.back.date, '2026-03-08');
  assert.equal(first.back.time, '03:30');
});

test('New York ambiguous time always selects the same occurrence', function () {
  const first = roundTrip('2026-11-01', '01:30', 'America/New_York');
  const second = roundTrip('2026-11-01', '01:30', 'America/New_York');

  // The earlier occurrence (EDT, UTC-4) is selected.
  assert.equal(first.utc, '2026-11-01T05:30:00.000Z');
  assert.equal(second.utc, first.utc);
  assert.equal(first.back.date, '2026-11-01');
  assert.equal(first.back.time, '01:30');
});

test('ordinary wall-clock times round-trip through UTC', function () {
  const cases = [
    ['2026-01-15', '14:30', 'Europe/Berlin'],
    ['2026-07-15', '14:30', 'Europe/Berlin'],
    ['2026-01-15', '10:30', 'America/New_York'],
    ['2026-07-15', '10:30', 'America/New_York']
  ];

  cases.forEach(function (item) {
    const result = roundTrip(item[0], item[1], item[2]);
    assert.equal(result.back.date, item[0]);
    assert.equal(result.back.time, item[1]);
  });
});

test('backup reminder depends on trade count, last export and snooze time', function () {
  const now = Date.parse('2026-11-03T12:00:00.000Z');
  const day = 24 * 60 * 60 * 1000;

  assert.equal(U.shouldRemindBackup({}, now, 0), false);
  assert.equal(U.shouldRemindBackup({}, now, 1), true);
  assert.equal(U.shouldRemindBackup(null, now, 1), true);

  assert.equal(U.shouldRemindBackup({ lastExportAt: new Date(now - day).toISOString() }, now, 1), false);
  assert.equal(U.shouldRemindBackup({ lastExportAt: new Date(now - 6 * day).toISOString() }, now, 1), false);
  assert.equal(U.shouldRemindBackup({ lastExportAt: new Date(now - 7 * day).toISOString() }, now, 1), true);
  assert.equal(U.shouldRemindBackup({ lastExportAt: new Date(now - 30 * day).toISOString() }, now, 1), true);
  assert.equal(U.shouldRemindBackup({ lastExportAt: new Date(now + day).toISOString() }, now, 1), false);
});

test('backup reminder respects remindLaterUntil', function () {
  const now = Date.parse('2026-11-03T12:00:00.000Z');
  const day = 24 * 60 * 60 * 1000;

  assert.equal(U.shouldRemindBackup({
    lastExportAt: new Date(now - 30 * day).toISOString(),
    remindLaterUntil: new Date(now + day).toISOString()
  }, now, 1), false);

  assert.equal(U.shouldRemindBackup({
    lastExportAt: new Date(now - 30 * day).toISOString(),
    remindLaterUntil: new Date(now - day).toISOString()
  }, now, 1), true);

  assert.equal(U.shouldRemindBackup({
    remindLaterUntil: new Date(now + day).toISOString()
  }, now, 1), false);

  assert.equal(U.shouldRemindBackup({
    remindLaterUntil: 'not-a-date'
  }, now, 1), true);
});

test('persistent storage is requested once and only when the API reports no persistence', function () {
  assert.equal(U.shouldRequestPersistentStorage({}, true, false), true);
  assert.equal(U.shouldRequestPersistentStorage(null, true, false), true);
  assert.equal(U.shouldRequestPersistentStorage({}, false, false), false);
  assert.equal(U.shouldRequestPersistentStorage({ persistAsked: true }, true, false), false);
  assert.equal(U.shouldRequestPersistentStorage({}, true, true), false);
  assert.equal(U.shouldRequestPersistentStorage({}, true, null), false);
  assert.equal(U.shouldRequestPersistentStorage({}, true, undefined), false);
});

test('Moscow and Almaty do not observe DST', function () {
  const moscowWinter = roundTrip('2026-01-15', '12:00', 'Europe/Moscow');
  const moscowSummer = roundTrip('2026-07-15', '12:00', 'Europe/Moscow');
  const almatyWinter = roundTrip('2026-01-15', '12:00', 'Asia/Almaty');
  const almatySummer = roundTrip('2026-07-15', '12:00', 'Asia/Almaty');

  assert.equal(moscowWinter.utc, '2026-01-15T09:00:00.000Z');
  assert.equal(moscowSummer.utc, '2026-07-15T09:00:00.000Z');
  assert.equal(moscowWinter.back.time, '12:00');
  assert.equal(moscowSummer.back.time, '12:00');

  assert.equal(almatyWinter.utc, '2026-01-15T07:00:00.000Z');
  assert.equal(almatySummer.utc, '2026-07-15T07:00:00.000Z');
  assert.equal(almatyWinter.back.time, '12:00');
  assert.equal(almatySummer.back.time, '12:00');
});

test('addDaysISO crosses DST transitions without shifting calendar days (FIN-02)', function () {
  assert.equal(U.addDaysISO('2026-03-07', 2), '2026-03-09');
  assert.equal(U.addDaysISO('2026-10-31', 3), '2026-11-03');
  assert.equal(U.addDaysISO('2026-03-01', -1), '2026-02-28');
  assert.equal(U.addDaysISO('2024-03-01', -1), '2024-02-29');
});

test('price and qty preserve precision for FX pipettes and micro-cap crypto (FIN-04)', function () {
  const en = loadTradeJournal(
    ['js/preferences.js', 'js/i18n-en.js', 'js/i18n.js', 'js/utils.js'],
    {
      globals: {
        document: fakeDocument(),
        NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 }
      },
      storage: {
        values: new Map([['tradejournal.preferences.v1', JSON.stringify({ lang: 'en' })]]),
        getItem: function (k) { return this.values.has(k) ? this.values.get(k) : null; },
        setItem: function () {}
      }
    }
  ).TJ.utils;

  assert.equal(en.price(0.00001234), '0.00001234');
  assert.equal(en.price(1.08532), '1.08532');
  assert.equal(en.price(245.5), '245.50');
  assert.equal(en.qty(0.000125), '0.000125');
  assert.equal(en.qty(1.23456), '1.2346');
});

test('M-01: untrimmed timeZone strings do not throw in formatter or offset helpers', function () {
  assert.equal(U.validTimeZone(' Europe/Moscow '), true);
  const utc = U.zonedToUtc('2026-01-15', '14:30', ' Europe/Moscow ');
  assert.equal(utc, '2026-01-15T11:30:00.000Z');
  const zoned = U.utcToZoned(utc, ' Europe/Moscow ');
  assert.deepEqual(JSON.parse(JSON.stringify(zoned)), { date: '2026-01-15', time: '14:30' });
  assert.equal(U.timeZoneOffsetLabel(' Europe/Moscow ', new Date('2026-01-15T12:00:00.000Z')), 'UTC+03:00');
  assert.match(U.todayISO(' UTC '), /^\d{4}-\d{2}-\d{2}$/);
  assert.match(U.nowTime(' UTC '), /^\d{2}:\d{2}$/);
});

test('L-01: TJ.WEEKDAY_LABELS reflects runtime language switches', function () {
  const doc = fakeDocument();
  const storage = {
    values: new Map(),
    getItem: function (k) { return this.values.has(k) ? this.values.get(k) : null; },
    setItem: function (k, v) { this.values.set(k, String(v)); },
    removeItem: function (k) { this.values.delete(k); }
  };
  const { TJ: loaded } = loadTradeJournal(
    ['js/preferences.js', 'js/i18n-en.js', 'js/i18n.js', 'js/utils.js'],
    {
      globals: {
        document: doc,
        NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 }
      },
      storage: storage
    }
  );
  assert.deepEqual(Array.from(loaded.WEEKDAY_LABELS), ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']);
  loaded.i18n.setLanguage('en');
  assert.deepEqual(Array.from(loaded.WEEKDAY_LABELS), ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
  loaded.i18n.setLanguage('ru');
  assert.deepEqual(Array.from(loaded.WEEKDAY_LABELS), ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']);
});
