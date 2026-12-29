import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { deflateRawSync } from 'node:zlib';
import { loadTradeJournal } from './helpers/load-tj.mjs';

const { TJ } = loadTradeJournal();
const zip = TJ.zip;
const PNG = 'data:image/png;base64,AAAA';

function readStoredEntries(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder('utf-8');
  const entries = [];
  let offset = 0;
  while (offset + 4 <= bytes.length && view.getUint32(offset, true) === 0x04034b50) {
    const flags = view.getUint16(offset + 6, true);
    const method = view.getUint16(offset + 8, true);
    const crc = view.getUint32(offset + 14, true);
    const size = view.getUint32(offset + 18, true);
    const nameLength = view.getUint16(offset + 26, true);
    const extraLength = view.getUint16(offset + 28, true);
    const name = decoder.decode(bytes.subarray(offset + 30, offset + 30 + nameLength));
    const dataStart = offset + 30 + nameLength + extraLength;
    const data = bytes.subarray(dataStart, dataStart + size);
    entries.push({ name: name, data: data, crc: crc, flags: flags, method: method });
    offset = dataStart + size;
  }
  return { entries: entries, centralOffset: offset };
}

// Builds a ZIP archive manually so tests can control compression method,
// declared sizes, CRC and unsafe names. Central directory is included.
function buildZip(files) {
  const encoder = new TextEncoder();
  const locals = [];
  const centrals = [];
  let offset = 0;

  files.forEach(function (file) {
    const nameBytes = encoder.encode(file.name);
    const raw = file.data instanceof Uint8Array ? file.data : encoder.encode(String(file.data));
    const method = file.method === undefined ? 0 : file.method;
    const stored = method === 8 ? new Uint8Array(deflateRawSync(raw)) : raw;
    const crc = file.crc === undefined ? zip.crc32(raw) : file.crc;
    const uncompressedSize = file.uncompressedSize === undefined ? raw.length : file.uncompressedSize;

    const local = new Uint8Array(30 + nameBytes.length + stored.length);
    const localView = new DataView(local.buffer);
    localView.setUint32(0, 0x04034b50, true);
    localView.setUint16(4, 20, true);
    localView.setUint16(6, 0x0800, true);
    localView.setUint16(8, method, true);
    localView.setUint32(14, crc, true);
    localView.setUint32(18, stored.length, true);
    localView.setUint32(22, uncompressedSize, true);
    localView.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(stored, 30 + nameBytes.length);
    locals.push(local);

    const central = new Uint8Array(46 + nameBytes.length);
    const centralView = new DataView(central.buffer);
    centralView.setUint32(0, 0x02014b50, true);
    centralView.setUint16(4, 20, true);
    centralView.setUint16(6, 20, true);
    centralView.setUint16(8, 0x0800, true);
    centralView.setUint16(10, method, true);
    centralView.setUint32(16, crc, true);
    centralView.setUint32(20, stored.length, true);
    centralView.setUint32(24, uncompressedSize, true);
    centralView.setUint16(28, nameBytes.length, true);
    centralView.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centrals.push(central);

    offset += local.length;
  });

  const centralOffset = offset;
  const centralLength = centrals.reduce(function (sum, entry) { return sum + entry.length; }, 0);
  const output = new Uint8Array(centralOffset + centralLength + 22);
  let cursor = 0;
  locals.forEach(function (local) {
    output.set(local, cursor);
    cursor += local.length;
  });
  centrals.forEach(function (central) {
    output.set(central, cursor);
    cursor += central.length;
  });
  const view = new DataView(output.buffer);
  view.setUint32(cursor, 0x06054b50, true);
  view.setUint16(cursor + 8, files.length, true);
  view.setUint16(cursor + 10, files.length, true);
  view.setUint32(cursor + 12, centralLength, true);
  view.setUint32(cursor + 16, centralOffset, true);
  return output;
}

function archiveBuffer(bytes) {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

function countingDecompressionStream(counter) {
  return class CountingDecompressionStream {
    constructor(format) {
      const inner = new globalThis.DecompressionStream(format);
      const reader = inner.readable.getReader();
      this.writable = inner.writable;
      this.readable = new globalThis.ReadableStream({
        pull: async function (controller) {
          const step = await reader.read();
          if (step.done) {
            controller.close();
            return;
          }
          counter.chunks++;
          counter.bytes += step.value.byteLength;
          controller.enqueue(step.value);
        },
        cancel: function (reason) {
          counter.cancelled = true;
          return reader.cancel(reason);
        }
      });
    }
  };
}

test('computes standard CRC32 values', function () {
  assert.equal(zip.crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  assert.equal(zip.crc32(new TextEncoder().encode('hello')), 0x3610a686);
});

test('creates a valid stored ZIP archive with UTF-8 names', function () {
  const archive = zip.create([
    { name: 'journal.json', data: '{"ok":true}', date: new Date(2026, 0, 5, 10, 30, 0) },
    { name: 'скриншоты/заметка.txt', data: 'привет', date: new Date(2026, 0, 5, 10, 30, 0) }
  ]);

  assert.deepEqual(Array.from(archive.subarray(0, 4)), [0x50, 0x4b, 0x03, 0x04]);
  const parsed = readStoredEntries(archive);
  assert.equal(parsed.entries.length, 2);
  assert.equal(parsed.entries[0].name, 'journal.json');
  assert.equal(parsed.entries[1].name, 'скриншоты/заметка.txt');
  assert.equal(parsed.entries[0].method, 0);
  assert.equal(parsed.entries[0].flags & 0x0800, 0x0800);
  assert.equal(parsed.entries[0].crc, zip.crc32(new TextEncoder().encode('{"ok":true}')));
  assert.equal(new TextDecoder('utf-8').decode(parsed.entries[1].data), 'привет');

  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  assert.equal(view.getUint32(parsed.centralOffset, true), 0x02014b50);
  assert.equal(view.getUint32(archive.length - 22, true), 0x06054b50);
  assert.equal(view.getUint16(archive.length - 12, true), 2);
  assert.equal(view.getUint16(archive.length - 14, true), 2);
});

test('rejects unsafe archive names', function () {
  assert.throws(function () { zip.create([{ name: '/absolute.txt', data: 'x' }]); });
  assert.throws(function () { zip.create([{ name: '', data: 'x' }]); });
});

test('reads stored and deflate entries through the central directory', async function () {
  const archive = buildZip([
    { name: 'stored.txt', data: 'stored payload', method: 0 },
    { name: 'deflate.txt', data: 'deflate payload '.repeat(50), method: 8 }
  ]);
  const entries = await zip.read(archiveBuffer(archive));
  assert.equal(entries.length, 2);
  assert.equal(entries[0].name, 'stored.txt');
  assert.equal(new TextDecoder().decode(entries[0].data), 'stored payload');
  assert.equal(entries[1].name, 'deflate.txt');
  assert.equal(new TextDecoder().decode(entries[1].data), 'deflate payload '.repeat(50));
});

test('round-trips the ZIP export into analyzeImport without losses', async function () {
  const loaded = loadTradeJournal();
  const store = loaded.TJ.store;
  store.state.trades = [store.normalizeTrade({
    id: 'trade-1',
    date: '2026-01-05',
    time: '10:30',
    symbol: 'EURUSD',
    side: 'long',
    entry: 100,
    stop: 95,
    qty: 10,
    multiplier: 1,
    fees: 1,
    screenshot: PNG
  })];

  const snapshot = await store.exportSnapshot();
  const payload = Object.assign({}, snapshot, {
    app: 'TradeJournal',
    appVersion: '2.4.0',
    exportedAt: new Date().toISOString()
  });
  const archive = zip.create([
    { name: 'journal.json', data: JSON.stringify(payload) },
    { name: 'README.txt', data: 'backup' }
  ]);

  const entries = await zip.read(archiveBuffer(archive));
  assert.deepEqual(Array.from(entries, function (entry) { return String(entry.name); }), ['journal.json', 'README.txt']);

  const data = await zip.readJournal(archiveBuffer(archive));
  assert.equal(data.accounts[0].trades[0].screenshot, PNG);
  const stats = store.analyzeImport(data);
  assert.equal(stats.trades, 1);
  assert.equal(stats.tradesAccepted, 1);
  assert.equal(stats.tradesDropped, 0);
  assert.equal(stats.screenshotsAccepted, 1);
  assert.equal(stats.screenshotsDropped, 0);
});

test('rejects a deflate entry that exceeds its declared size before draining the stream', async function () {
  const payload = new Uint8Array(2 * 1024 * 1024);
  payload.fill(0x41);
  const archive = buildZip([{
    name: 'journal.json',
    data: payload,
    method: 8,
    uncompressedSize: 10
  }]);
  const counter = { chunks: 0, bytes: 0, cancelled: false };
  const loaded = loadTradeJournal(null, {
    DecompressionStream: countingDecompressionStream(counter)
  });

  await assert.rejects(function () {
    return loaded.TJ.zip.read(archiveBuffer(archive));
  }, /не совпадает с заявленным/);

  assert.equal(counter.cancelled, true, 'the decompression stream must be cancelled');
  assert.ok(counter.chunks <= 2, 'only the first chunks may be read, got ' + counter.chunks);
  assert.ok(counter.bytes < payload.length,
    'must reject before accumulating the full payload, read ' + counter.bytes + ' bytes');
});

test('rejects a corrupted CRC', async function () {
  const archive = buildZip([{ name: 'journal.json', data: '{"accounts":[]}', crc: 0x12345678 }]);
  await assert.rejects(function () { return zip.read(archiveBuffer(archive)); }, /CRC-32/);
});

test('rejects an entry whose declared size exceeds the limit', async function () {
  const archive = buildZip([{
    name: 'journal.json',
    data: 'small',
    uncompressedSize: zip.MAX_ENTRY_SIZE + 1
  }]);
  await assert.rejects(function () { return zip.read(archiveBuffer(archive)); }, /слишком большой/);
});

test('rejects names with a parent-directory segment', async function () {
  const archive = buildZip([{ name: '../evil.txt', data: 'x' }]);
  await assert.rejects(function () { return zip.read(archiveBuffer(archive)); }, /Некорректное имя/);
});

test('rejects an archive without journal.json', async function () {
  const archive = buildZip([{ name: 'README.txt', data: 'no journal here' }]);
  await assert.rejects(function () { return zip.readJournal(archiveBuffer(archive)); }, /journal\.json/);
});

test('rejects a file without the ZIP signature', async function () {
  const bytes = new TextEncoder().encode('{"accounts":[]} padded to look long enough');
  await assert.rejects(function () { return zip.read(archiveBuffer(bytes)); }, /сигнатура/);
});

test('rejects a truncated archive', async function () {
  const archive = buildZip([{ name: 'journal.json', data: '{"accounts":[]}' }]);
  const truncated = archive.slice(0, archive.length - 10);
  await assert.rejects(function () { return zip.read(archiveBuffer(truncated)); }, /повреждён или обрезан/);
});

test('reads journal.json with UTF-8 BOM and 1-level subfolder fallback, and ignores fake EOCD signature in comment (UX-02)', async function () {
  const bomPayload = new TextEncoder().encode('\uFEFF{"version":4,"accounts":[{"id":"a1","name":"Main","trades":[],"notes":[]}]}');
  const subArchive = buildZip([
    { name: 'TradeJournal-backup/journal.json', data: bomPayload },
    { name: 'TradeJournal-backup/README.txt', data: 'info' }
  ]);
  const parsed = await zip.readJournal(archiveBuffer(subArchive));
  assert.equal(parsed.version, 4);
  assert.equal(parsed.accounts[0].id, 'a1');

  const withTrailingGarbage = new Uint8Array(subArchive.length + 4);
  withTrailingGarbage.set(subArchive, 0);
  await assert.rejects(function () { return zip.read(archiveBuffer(withTrailingGarbage)); }, /повреждён или обрезан/);
});

test('createAsync compresses compressible payloads with Deflate (method 8) and round-trips (FEAT-08)', async function () {
  const repeated = JSON.stringify({
    version: 4,
    accounts: [{
      id: 'a1',
      name: 'Main',
      trades: Array.from({ length: 120 }, function (_, i) {
        return { id: 't-' + i, date: '2026-01-05', symbol: 'BTCUSD', side: 'long', entry: 50000, qty: 1, notes: 'trend continuation breakout' };
      }),
      notes: []
    }]
  });
  const stored = zip.create([
    { name: 'journal.json', data: repeated },
    { name: 'tiny.txt', data: 'ok' }
  ]);
  const compressed = await zip.createAsync([
    { name: 'journal.json', data: repeated },
    { name: 'tiny.txt', data: 'ok' }
  ]);

  assert.ok(compressed.length < stored.length * 0.4, 'expected strong deflate compression: ' + compressed.length + ' vs ' + stored.length);
  const view = new DataView(compressed.buffer, compressed.byteOffset, compressed.byteLength);
  // First entry header compression method at offset 8 should be 8 (Deflate)
  assert.equal(view.getUint16(8, true), 8);

  const parsed = await zip.readJournal(archiveBuffer(compressed));
  assert.equal(parsed.accounts[0].trades.length, 120);

  // Without CompressionStream, createAsync cleanly falls back to Stored (method 0)
  const noStream = loadTradeJournal(null, { globals: { CompressionStream: undefined } });
  const fallbackZip = await noStream.TJ.zip.createAsync([{ name: 'journal.json', data: repeated }]);
  assert.equal(new DataView(fallbackZip.buffer, fallbackZip.byteOffset, fallbackZip.byteLength).getUint16(8, true), 0);
});

test('zip.create rejects path traversal and unsafe entry names (FIX-07)', function () {
  assert.throws(function () { zip.create([{ name: '../evil.txt', data: 'x' }]); }, /Некорректное имя/);
  assert.throws(function () { zip.create([{ name: 'a/../b.txt', data: 'x' }]); }, /Некорректное имя/);
  assert.throws(function () { zip.create([{ name: 'C:/evil.txt', data: 'x' }]); }, /Некорректное имя/);
  assert.throws(function () { zip.create([{ name: 'bad\x00name.txt', data: 'x' }]); }, /Некорректное имя/);
});

test('zip.read rejects overlapping local entry ranges, duplicate names, and tampered cdSize (FIX-07)', async function () {
  // (a) Overlapping localOffset ranges (4 entries pointing to the same local header)
  const payload = new Uint8Array(64 * 1024);
  payload.fill(0x42);
  const single = buildZip([{ name: 'a.bin', data: payload, method: 8 }]);
  const singleView = new DataView(single.buffer);
  const eocdPos = single.length - 22;
  const cdOffset = singleView.getUint32(eocdPos + 16, true);
  const cdEntry = single.slice(cdOffset, eocdPos);
  const encoder = new TextEncoder();
  const names = ['a.bin', 'b.bin', 'c.bin', 'd.bin'];
  const dupCentrals = names.map(function (n) {
    const copy = new Uint8Array(cdEntry);
    copy.set(encoder.encode(n), 46);
    return copy;
  });
  const totalCd = dupCentrals.reduce(function (s, c) { return s + c.length; }, 0);
  const overlapZip = new Uint8Array(cdOffset + totalCd + 22);
  overlapZip.set(single.subarray(0, cdOffset), 0);
  let cursor = cdOffset;
  dupCentrals.forEach(function (c) {
    overlapZip.set(c, cursor);
    cursor += c.length;
  });
  const ovView = new DataView(overlapZip.buffer);
  ovView.setUint32(cursor, 0x06054b50, true);
  ovView.setUint16(cursor + 8, names.length, true);
  ovView.setUint16(cursor + 10, names.length, true);
  ovView.setUint32(cursor + 12, totalCd, true);
  ovView.setUint32(cursor + 16, cdOffset, true);
  await assert.rejects(function () { return zip.read(archiveBuffer(overlapZip)); }, /перекрывающиеся|локальный заголовок/i);

  // (b) Duplicate journal.json names in central directory
  const dupArchive = buildZip([
    { name: 'journal.json', data: '{"version":4,"accounts":[]}' },
    { name: 'JOURNAL.JSON', data: '{"version":4,"accounts":[]}' }
  ]);
  await assert.rejects(function () { return zip.read(archiveBuffer(dupArchive)); }, /Дублирующееся/);

  // (c) Tampered cdSize = 0 or cdOffset + cdSize > eocd
  const valid = buildZip([{ name: 'journal.json', data: '{"version":4,"accounts":[]}' }]);
  const zeroCdSize = new Uint8Array(valid);
  new DataView(zeroCdSize.buffer).setUint32(zeroCdSize.length - 22 + 12, 0, true);
  await assert.rejects(function () { return zip.read(archiveBuffer(zeroCdSize)); }, /каталог ZIP/);

  const hugeCdSize = new Uint8Array(valid);
  const vHuge = new DataView(hugeCdSize.buffer);
  const origCdSize = vHuge.getUint32(hugeCdSize.length - 22 + 12, true);
  vHuge.setUint32(hugeCdSize.length - 22 + 12, origCdSize + 10, true);
  await assert.rejects(function () { return zip.read(archiveBuffer(hugeCdSize)); }, /каталог ZIP/);
});

test('zip.read rejects deflate bomb with anomalous compression ratio (FIX-07)', async function () {
  const zeros = new Uint8Array(2 * 1024 * 1024);
  const bomb = buildZip([{ name: 'screenshots/bomb.png', data: zeros, method: 8 }]);
  await assert.rejects(function () { return zip.read(archiveBuffer(bomb)); }, /степень сжатия|ZIP-бомб/i);
});

test('zip.packJournal externalizes screenshots so >50 MB backups round-trip cleanly (FIX-07)', async function () {
  // Build 11 PNG screenshots (~4.8 MB raw binary each -> >52 MB total, >70 MB as base64)
  const rawLen = 4_800_000;
  const rawBytes = new Uint8Array(rawLen);
  rawBytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  for (let i = 8; i < rawLen; i += 4096) rawBytes[i] = (i * 31) & 0xff;
  const bigPng = 'data:image/png;base64,' + Buffer.from(rawBytes).toString('base64');

  const trades = [];
  for (let i = 0; i < 11; i++) {
    trades.push({
      id: 't-' + i,
      date: '2026-04-01',
      symbol: 'BTCUSD',
      side: 'long',
      entry: 100,
      qty: 1,
      screenshot: bigPng,
      screenshots: [{ src: bigPng, label: 'Shot ' + i }]
    });
  }
  const payload = {
    version: 4,
    activeAccountId: 'acc-1',
    accounts: [{ id: 'acc-1', name: 'Main', settings: {}, trades: trades, notes: [] }]
  };

  assert.equal(typeof zip.packJournal, 'function');
  const archive = await zip.packJournal(payload, [{ name: 'README.txt', data: 'backup' }]);
  assert.ok(archive.length > 50 * 1024 * 1024);

  const restored = await zip.readJournal(archiveBuffer(archive));
  assert.equal(restored.accounts[0].trades.length, 11);
  assert.equal(restored.accounts[0].trades[0].screenshot, bigPng);
  assert.equal(restored.accounts[0].trades[10].screenshots[0].src, bigPng);
});

test('L-01: zip.create accepts cross-realm ArrayBufferView and readJournal caps oversized screenshots at 5.5 MiB', async function () {
  const crossRealmBytes = vm.runInNewContext('new Uint8Array([123, 34, 111, 107, 34, 58, 49, 125])');
  const crossRealmInt16 = new Int16Array([0x4241]);
  const archive = zip.create([
    { name: 'journal.json', data: crossRealmBytes },
    { name: 'extra.bin', data: crossRealmInt16 }
  ]);
  const entries = await zip.read(archiveBuffer(archive));
  assert.equal(new TextDecoder().decode(entries[0].data), '{"ok":1}');
  assert.deepEqual(Array.from(entries[1].data), [0x41, 0x42]);

  assert.equal(zip.MAX_ZIP_SHOT_BYTES, 5.5 * 1024 * 1024);
  const oversized = new Uint8Array(Math.floor(5.6 * 1024 * 1024));
  const payload = {
    version: 4,
    activeAccountId: 'acc-1',
    accounts: [{
      id: 'acc-1',
      name: 'Main',
      trades: [{
        id: 't1',
        date: '2026-04-01',
        symbol: 'BTCUSD',
        side: 'long',
        entry: 100,
        qty: 1,
        screenshot: 'zip:screenshots/shot-0001.png'
      }],
      notes: []
    }]
  };
  const oversizeZip = buildZip([
    { name: 'journal.json', data: JSON.stringify(payload) },
    { name: 'screenshots/shot-0001.png', data: oversized }
  ]);
  const restored = await zip.readJournal(archiveBuffer(oversizeZip));
  assert.equal(restored.accounts[0].trades[0].screenshot, '');
});

test('packAccountBundle creates per-trade folders with sibling screenshots, clean JSON, CSV paths, and notes', async function () {
  const shotA = 'data:image/png;base64,QUFBQQ==';
  const shotB = 'data:image/jpeg;base64,QkJCQg==';
  const archive = await zip.packAccountBundle({
    account: {
      id: 'acc-1',
      name: 'Основной счёт',
      settings: { currency: 'USD', timezone: 'Europe/Moscow', startBalance: 10000 }
    },
    trades: [
      {
        id: 't-1',
        date: '2026-05-01',
        time: '14:30',
        symbol: 'BTCUSDT',
        side: 'long',
        status: 'closed',
        entry: 60000,
        weightedExit: 61200,
        qty: 0.5,
        fees: 10,
        pnl: 590,
        r: 2.1,
        setup: 'Breakout',
        emotionLabel: 'Calm',
        discipline: 5,
        tags: ['btc', 'trend'],
        notes: 'Clean breakout entry.',
        screenshots: [
          { src: shotA, label: 'Вход' },
          { src: shotB, label: 'Exit chart' }
        ]
      }
    ],
    notes: [{ id: 'n-1', date: '2026-05-01', mood: 'calm', title: 'Review', text: 'Followed plan.' }],
    metrics: {
      count: 1,
      closed: [{ id: 't-1' }],
      partials: 0,
      wins: 1,
      losses: 0,
      be: 0,
      winRate: 100,
      net: 590,
      grossProfit: 590,
      grossLoss: 0,
      avgWin: 590,
      avgLoss: 0,
      profitFactor: Infinity,
      expectancy: 590,
      avgR: 2.1,
      totalR: 2.1,
      fees: 10,
      maxDD: 0,
      maxDDPct: 0,
      maxWinStreak: 1,
      maxLossStreak: 0,
      avgDiscipline: 5,
      startBalance: 10000,
      endBalance: 10590
    },
    exportedAt: '2026-05-02T10:00:00.000Z',
    appVersion: '2.7.0',
    lang: 'ru',
    buildCsv: function (pathsByTradeId) {
      return 'ID;Screenshots\n' + 't-1;' + (pathsByTradeId['t-1'] || []).join(' | ');
    }
  });

  const entries = await zip.read(archiveBuffer(archive));
  const byName = new Map(entries.map(function (e) { return [e.name, e.data]; }));
  const decoder = new TextDecoder('utf-8');

  assert.ok(byName.has('README.txt'));
  assert.ok(byName.has('summary.md'));
  assert.ok(byName.has('analytics.json'));
  assert.ok(byName.has('trades.csv'));
  assert.ok(byName.has('notes.md'));

  const folder = 'trades/2026-05-01_14-30_BTCUSDT_long_001';
  const expectedShot1 = folder + '/2026-05-01_BTCUSDT_long_01-Vhod.png';
  const expectedShot2 = folder + '/2026-05-01_BTCUSDT_long_02-Exit-chart.jpg';
  assert.ok(byName.has(folder + '/trade.md'));
  assert.ok(byName.has(folder + '/trade.json'));
  assert.ok(byName.has(expectedShot1));
  assert.ok(byName.has(expectedShot2));

  assert.equal(decoder.decode(byName.get(expectedShot1)), 'AAAA');
  assert.equal(decoder.decode(byName.get(expectedShot2)), 'BBBB');

  const analyticsText = decoder.decode(byName.get('analytics.json'));
  assert.equal(analyticsText.includes('data:image/'), false);
  const analytics = JSON.parse(analyticsText);
  assert.equal(analytics.trades[0].folder, folder);
  assert.equal(analytics.trades[0].screenshots.length, 2);
  assert.equal(analytics.trades[0].screenshots[0].file, '2026-05-01_BTCUSDT_long_01-Vhod.png');

  const tradeMd = decoder.decode(byName.get(folder + '/trade.md'));
  assert.ok(tradeMd.includes('![Вход](2026-05-01_BTCUSDT_long_01-Vhod.png)'));
  assert.ok(tradeMd.includes('![Exit chart](2026-05-01_BTCUSDT_long_02-Exit-chart.jpg)'));

  const csvText = decoder.decode(byName.get('trades.csv'));
  assert.ok(csvText.includes(expectedShot1));
  assert.ok(csvText.includes(expectedShot2));
});

test('packAccountBundle handles empty accounts and English output', async function () {
  const archive = await zip.packAccountBundle({
    account: { id: 'acc-empty', name: 'Empty Account', settings: { currency: 'USD' } },
    trades: [],
    notes: [],
    metrics: { count: 0, closed: [], startBalance: 1000, endBalance: 1000 },
    exportedAt: '2026-05-02T10:00:00.000Z',
    appVersion: '2.7.0',
    lang: 'en'
  });
  const entries = await zip.read(archiveBuffer(archive));
  const names = entries.map(function (e) { return e.name; });
  assert.deepEqual(Array.from(names), ['README.txt', 'summary.md', 'analytics.json']);
  const summary = new TextDecoder('utf-8').decode(entries[1].data);
  assert.ok(summary.includes('## Account Overview'));
  assert.ok(summary.includes('_No trades in this account._'));
  assert.doesNotMatch(summary, /[А-Яа-яЁё]/);
});

test('packTradeBundle packs a single trade with sibling screenshots at archive root', async function () {
  const archive = await zip.packTradeBundle({
    account: { id: 'acc-1', name: 'Prop', settings: { currency: 'USD' } },
    trade: {
      id: 't-42',
      date: '2026-05-04',
      time: '09:15',
      symbol: 'XAUUSD',
      side: 'short',
      status: 'closed',
      entry: 2400,
      weightedExit: 2380,
      qty: 1,
      pnl: 20,
      r: 1.5,
      screenshots: [{ src: 'data:image/png;base64,Q0NDQw==', label: 'Setup' }]
    },
    exportedAt: '2026-05-04T12:00:00.000Z',
    appVersion: '2.7.0',
    lang: 'en'
  });

  const entries = await zip.read(archiveBuffer(archive));
  const byName = new Map(entries.map(function (e) { return [e.name, e.data]; }));
  const decoder = new TextDecoder('utf-8');
  assert.deepEqual(Array.from(byName.keys()).sort(), [
    '2026-05-04_XAUUSD_short_01-Setup.png',
    'trade.json',
    'trade.md'
  ]);
  assert.equal(decoder.decode(byName.get('2026-05-04_XAUUSD_short_01-Setup.png')), 'CCCC');
  const tradeJson = decoder.decode(byName.get('trade.json'));
  assert.equal(tradeJson.includes('data:image/'), false);
  const tradeMd = decoder.decode(byName.get('trade.md'));
  assert.ok(tradeMd.includes('![Setup](2026-05-04_XAUUSD_short_01-Setup.png)'));
});