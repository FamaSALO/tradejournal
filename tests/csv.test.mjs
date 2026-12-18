import test from 'node:test';
import assert from 'node:assert/strict';
import { loadTradeJournal } from './helpers/load-tj.mjs';

const { TJ } = loadTradeJournal();
const csv = TJ.csv;
const store = TJ.store;

const RUSSIAN_CSV = [
  '\uFEFFДата;Время;Инструмент;Направление;Вход;Выход;Стоп;Тейк;Количество;Множитель;Комиссия;Выходы;Сетап;Эмоция;Теги;Заметка',
  '05.01.2026;10:30;eurusd;Long;1,0850;1,0900;1,0800;1,0950;10000;1;2;4000@1,0880|6000@1,0900;Ретест;Спокоен;план,лондон;Тестовая сделка'
].join('\r\n');

test('detects semicolon, comma and tab delimiters', function () {
  assert.equal(csv.detectDelimiter('a;b;c\n1;2;3'), ';');
  assert.equal(csv.detectDelimiter('a,b,c\n1,2,3'), ',');
  assert.equal(csv.detectDelimiter('a\tb\tc\n1\t2\t3'), '\t');
});

test('parses quoted fields, BOM and embedded newlines', function () {
  const parsed = csv.parse('\uFEFFДата,Заметка\r\n2026-01-05,"строка, с запятой"\r\n2026-01-06,"первая\nвторая"\r\n');
  assert.equal(parsed.delimiter, ',');
  assert.equal(parsed.rows.length, 3);
  assert.equal(parsed.rows[1][1], 'строка, с запятой');
  assert.equal(parsed.rows[2][1], 'первая\nвторая');
});

test('normalizes numbers and dates', function () {
  assert.equal(csv.number('1 234,56'), 1234.56);
  assert.equal(csv.number('$1,234.56'), 1234.56);
  assert.equal(csv.number('(12,5)'), -12.5);
  assert.equal(csv.number('—'), null);
  assert.equal(csv.date('05.01.2026'), '2026-01-05');
  assert.equal(csv.date('2026-01-05'), '2026-01-05');
  assert.equal(csv.date('01/05/2026'), '2026-05-01');
  assert.equal(csv.date('01.13.2026'), '2026-01-13');
  assert.equal(csv.time('9:05'), '09:05');
  assert.equal(csv.time('25:00'), '');
});

test('analyzes a Russian broker CSV with partial exits', function () {
  const result = csv.analyze(RUSSIAN_CSV, []);
  assert.equal(result.errors.length, 0, result.errors.join(' '));
  assert.equal(result.trades.length, 1);
  assert.equal(result.stats.exits, 2);
  assert.equal(result.duplicates, 0);

  const trade = result.trades[0];
  assert.equal(trade.date, '2026-01-05');
  assert.equal(trade.time, '10:30');
  assert.equal(trade.symbol, 'EURUSD');
  assert.equal(trade.side, 'long');
  assert.equal(trade.entry, 1.085);
  assert.equal(trade.qty, 10000);
  assert.equal(trade.multiplier, 1);
  assert.equal(trade.fees, 2);
  assert.equal(trade.exits.length, 2);
  assert.equal(trade.exits[0].qty, 4000);
  assert.equal(trade.exits[0].price, 1.088);
  assert.equal(trade.emotion, 'calm');
  assert.deepEqual(Array.from(trade.tags), ['план', 'лондон']);
});

test('deduplicates against existing trades and inside the file', function () {
  const first = csv.analyze(RUSSIAN_CSV, []);
  const existing = first.trades.map(function (item) { return store.normalizeTrade(item); });
  const second = csv.analyze(RUSSIAN_CSV, existing);
  assert.equal(second.trades.length, 0);
  assert.equal(second.duplicates, 1);

  const doubled = RUSSIAN_CSV + '\r\n' + RUSSIAN_CSV.split('\r\n')[1];
  const third = csv.analyze(doubled, []);
  assert.equal(third.trades.length, 1);
  assert.equal(third.duplicates, 1);
});

test('reports invalid rows and oversized exits', function () {
  const text = [
    'Date,Symbol,Side,Entry,Qty,Exits',
    '2026-01-05,EURUSD,Long,1.085,100,60@1.09|60@1.10',
    '2026-01-06,,Long,1.085,100,',
    '2026-01-07,GBPUSD,Both,1.27,100,'
  ].join('\n');
  const result = csv.analyze(text, []);
  assert.equal(result.trades.length, 0);
  assert.equal(result.errors.length, 3);
  assert.ok(result.errors.some(function (line) { return line.indexOf('больше количества') !== -1; }));
  assert.ok(result.errors.some(function (line) { return line.indexOf('не указан инструмент') !== -1; }));
  assert.ok(result.errors.some(function (line) { return line.indexOf('направление') !== -1; }));
});

test('parses exits with their own dates', function () {
  const parsed = csv.parseExits('2@110@2026-01-06|3@120', '2026-01-05');
  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.exits[0].date, '2026-01-06');
  assert.equal(parsed.exits[1].date, '2026-01-05');
});

test('normalizes Unicode minus signs and maps English emotion aliases (DATA-01)', function () {
  assert.equal(csv.number('−1 234,50 $'), -1234.5);
  assert.equal(csv.number('–42.25'), -42.25);
  assert.equal(csv.number('(−150)'), -150);

  const text = [
    'Date,Symbol,Side,Entry,Qty,Emotion',
    '2026-01-05,EURUSD,Long,1.085,100,Calm',
    '2026-01-06,GBPUSD,Short,1.27,50,GREED',
    '2026-01-07,USDJPY,Long,150,10,Confident'
  ].join('\n');
  const res = csv.analyze(text, [], { timeZone: 'UTC' });
  assert.equal(res.errors.length, 0);
  assert.equal(res.trades[0].emotion, 'calm');
  assert.equal(res.trades[1].emotion, 'greed');
  assert.equal(res.trades[2].emotion, 'confident');
});

test('extracts time from ISO datetime column when Time column is empty (DATA-01)', function () {
  const text = [
    'Date,Time,Symbol,Side,Entry,Qty',
    '2026-01-05T23:30:00Z,,BTCUSD,Long,90000,1',
    '2026-01-05T14:30:00+02:00,,ETHUSD,Long,3000,1',
    '2026-01-05 16:45,,AAPL,Long,200,10',
    '2026-01-05T14:30:00Z,09:15,SOLUSD,Long,150,5'
  ].join('\n');
  const res = csv.analyze(text, [], { timeZone: 'Europe/Moscow' });
  assert.equal(res.errors.length, 0);
  assert.equal(res.trades[0].date, '2026-01-06');
  assert.equal(res.trades[0].time, '02:30');
  assert.equal(res.trades[1].date, '2026-01-05');
  assert.equal(res.trades[1].time, '15:30');
  assert.equal(res.trades[2].date, '2026-01-05');
  assert.equal(res.trades[2].time, '16:45');
  assert.equal(res.trades[3].time, '09:15');
});

test('imports multi-entry scale-in legs and computes weighted entry price (FEAT-10)', function () {
  const text = [
    'Date;Symbol;Side;Entry;Qty;Entries;Exits',
    '2026-02-01;BTCUSD;Long;;;1@100|3@120@2026-02-02;4@130@2026-02-03'
  ].join('\n');
  const res = csv.analyze(text, [], { timeZone: 'UTC' });
  assert.equal(res.errors.length, 0);
  assert.equal(res.trades.length, 1);
  assert.equal(res.trades[0].qty, 4);
  assert.equal(res.trades[0].entry, 115);
  assert.equal(res.trades[0].entries.length, 2);
  assert.equal(res.trades[0].entries[1].date, '2026-02-02');
  assert.equal(res.trades[0].exits[0].date, '2026-02-03');

  const dup = csv.analyze(text, res.trades, { timeZone: 'UTC' });
  assert.equal(dup.duplicates, 1);
  assert.equal(dup.trades.length, 0);
});

test('parses thousands separators, YYYY/MM/DD dates, snake_case headers, and rejects bad dates/quotes (FIX-08)', function () {
  // Thousands separators must not shrink 1000x
  assert.equal(csv.number('1,000'), 1000);
  assert.equal(csv.number('$50,000'), 50000);
  assert.equal(csv.number('1,000,000'), 1000000);
  assert.equal(csv.number('1.000.000'), 1000000);
  assert.equal(csv.number('0,125'), 0.125);
  assert.equal(csv.number('1,0850'), 1.085);
  assert.equal(csv.number('3,50'), 3.5);

  // YYYY/MM/DD and YYYY.MM.DD with trailing boundary checks
  assert.equal(csv.date('2026/02/01'), '2026-02-01');
  assert.equal(csv.date('2026.02.01'), '2026-02-01');
  assert.equal(csv.date('2026-02-01extra'), '');

  // Unrecognized date becomes an error (not silently replaced with today)
  const badDateCsv = 'trade_date,symbol,side,entry_price,qty,stop_loss,take_profit\nnot-a-date,BTCUSD,Long,50000,1,49000,52000\n2026/02/01,BTCUSD,Long,50000,1,49000,52000';
  const res = csv.analyze(badDateCsv, [], { timeZone: 'UTC' });
  assert.equal(res.errors.length, 1);
  assert.equal(res.trades.length, 1);
  assert.equal(res.trades[0].date, '2026-02-01');
  assert.equal(res.trades[0].stop, 49000);
  assert.equal(res.trades[0].target, 52000);

  // Unclosed quote is reported as error
  const unclosed = csv.analyze('Date,Symbol,Entry,Qty,Notes\n2026-02-01,BTCUSD,100,1,"unclosed note', [], { timeZone: 'UTC' });
  assert.ok(unclosed.errors.length >= 1);
  assert.equal(unclosed.trades.length, 0);

  // Windows-1251 Cyrillic decoding
  assert.equal(typeof csv.decodeBytes, 'function');
  // "Дата;Инструмент" in Windows-1251
  const cp1251 = new Uint8Array([
    0xc4, 0xe0, 0xf2, 0xe0, 0x3b,
    0xc8, 0xed, 0xf1, 0xf2, 0xf0, 0xf3, 0xec, 0xe5, 0xed, 0xf2
  ]);
  assert.equal(csv.decodeBytes(cp1251.buffer), 'Дата;Инструмент');
});

test('M-06: CSV parseLegs and analyze match store.normalizeTrade validation rules', function () {
  // Entry legs require price > 0
  const zeroEntryLeg = csv.parseEntries('1@0', '2026-01-05');
  assert.equal(zeroEntryLeg.entries.length, 0);
  assert.equal(zeroEntryLeg.errors.length, 1);
  const negEntryLeg = csv.parseEntries('1@-10', '2026-01-05');
  assert.equal(negEntryLeg.entries.length, 0);
  assert.equal(negEntryLeg.errors.length, 1);

  // Invalid non-empty leg date reports an error instead of falling back to fallbackDate
  const badLegDate = csv.parseExits('1@100@not-a-date|1@110@2026-02-31', '2026-01-05');
  assert.equal(badLegDate.exits.length, 0);
  assert.equal(badLegDate.errors.length, 2);
  assert.match(badLegDate.errors[0], /некорректная дата/);

  // > 50 entry or exit legs reports an error
  const fiftyOneExits = Array.from({ length: 51 }, function () { return '1@100'; }).join('|');
  const tooManyExits = csv.parseExits(fiftyOneExits, '2026-01-05');
  assert.equal(tooManyExits.errors.length, 1);
  assert.match(tooManyExits.errors[0], /максимум 50/);

  const fiftyOneEntries = Array.from({ length: 51 }, function () { return '1@100'; }).join('|');
  const tooManyEntries = csv.parseEntries(fiftyOneEntries, '2026-01-05');
  assert.equal(tooManyEntries.errors.length, 1);
  assert.match(tooManyEntries.errors[0], /максимум 50/);

  // Out-of-range numbers (> 1e15) and negative entry in analyze
  const invalidRows = [
    'Date,Symbol,Side,Entry,Qty,Exit,Entries,Exits',
    '2026-01-05,BTCUSD,Long,-5,1,,,,',
    '2026-01-05,BTCUSD,Long,1e20,1,,,,',
    '2026-01-05,BTCUSD,Long,100,1e20,,,,',
    '2026-01-05,BTCUSD,Long,100,1,1e20,,,',
    '2026-01-05,BTCUSD,Long,,,1@0,',
    '2026-01-05,BTCUSD,Long,100,1,,,1@120@2026-02-31'
  ].join('\n');
  const res = csv.analyze(invalidRows, [], { timeZone: 'UTC' });
  assert.equal(res.trades.length, 0);
  assert.equal(res.errors.length, 6);

  // Out-of-range stop/target/fees are sanitized like store.normalizeTrade
  const sanitized = csv.analyze(
    'Date,Symbol,Side,Entry,Qty,Stop,Target,Fees\n2026-01-05,BTCUSD,Long,100,1,1e20,1e20,1e20',
    [],
    { timeZone: 'UTC' }
  );
  assert.equal(sanitized.errors.length, 0);
  assert.equal(sanitized.trades.length, 1);
  assert.equal(sanitized.trades[0].stop, null);
  assert.equal(sanitized.trades[0].target, null);
  assert.equal(sanitized.trades[0].fees, 0);
});
