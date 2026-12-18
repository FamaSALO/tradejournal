import test from 'node:test';
import assert from 'node:assert/strict';
import { loadTradeJournal } from './helpers/load-tj.mjs';
import { fakeDocument } from './helpers/fake-dom.mjs';

const PNG = 'data:image/png;base64,AAAA';

function memoryAdapter() {
  const data = new Map();
  const calls = { put: 0, get: 0, remove: 0, persist: 0, persisted: 0, estimate: 0 };
  return {
    data: data,
    calls: calls,
    put: function (id, value) {
      calls.put++;
      data.set(id, value);
      return Promise.resolve();
    },
    get: function (id) {
      calls.get++;
      return Promise.resolve(data.get(id) || '');
    },
    remove: function (id) {
      calls.remove++;
      data.delete(id);
      return Promise.resolve();
    },
    list: function () {
      return Promise.resolve(Array.from(data.entries()).map(function (entry) {
        const val = entry[1];
        const size = typeof val === 'string'
          ? val.length
          : (val && typeof val.data === 'string' ? val.data.length : 0);
        const createdAt = val && typeof val === 'object' && Number.isFinite(val.createdAt)
          ? val.createdAt
          : null;
        return { id: entry[0], size: size, createdAt: createdAt };
      }));
    },
    persist: function () {
      calls.persist++;
      return Promise.resolve(true);
    },
    persisted: function () {
      calls.persisted++;
      return Promise.resolve(false);
    },
    estimate: function () {
      calls.estimate++;
      return Promise.resolve({ usage: 2048, quota: 4096 });
    }
  };
}

function createStore(adapter) {
  const loaded = loadTradeJournal();
  loaded.TJ.blobStore.configure(adapter);
  return loaded;
}

function trade() {
  return {
    id: 'trade-1',
    date: '2026-01-05',
    timeUtc: '2026-01-05T07:30:00.000Z',
    symbol: 'EURUSD',
    side: 'long',
    entry: 100,
    stop: 95,
    qty: 10,
    screenshot: PNG
  };
}

test('blob store saves, loads and removes screenshots through an adapter', async function () {
  const adapter = memoryAdapter();
  const loaded = loadTradeJournal();
  const store = loaded.TJ.blobStore.createBlobStore(adapter);

  const ref = await store.save(PNG);
  assert.ok(ref.startsWith('idb:screenshots/'));
  assert.equal(loaded.TJ.blobStore.idFromRef(ref).length > 0, true);
  assert.equal(await store.load(ref), PNG);

  const items = await store.list();
  assert.equal(items.length, 1);
  assert.equal(items[0].size, PNG.length);

  assert.equal(await store.remove(ref), true);
  assert.equal(await store.load(ref), '');
  assert.equal(adapter.data.size, 0);
});

test('blob store rejects invalid images and malformed references', async function () {
  const loaded = loadTradeJournal();
  const store = loaded.TJ.blobStore.createBlobStore(memoryAdapter());

  await assert.rejects(function () {
    return store.save('data:image/gif;base64,AAAA');
  }, /Некорректное изображение/);
  await assert.rejects(function () {
    return store.save('not an image');
  }, /Некорректное изображение/);

  assert.equal(loaded.TJ.blobStore.idFromRef('idb:screenshots/../../../etc/passwd'), '');
  assert.equal(loaded.TJ.blobStore.idFromRef('idb:screenshots/'), '');
  assert.equal(loaded.TJ.blobStore.idFromRef('file:screenshots/a.png'), '');
  assert.equal(loaded.TJ.blobStore.isRef('idb:screenshots/valid-id_1'), false);
});

test('garbage collection removes only unreferenced screenshots', async function () {
  const adapter = memoryAdapter();
  const loaded = loadTradeJournal();
  const store = loaded.TJ.blobStore.createBlobStore(adapter);

  const kept = await store.save(PNG);
  const orphan = await store.save(PNG);
  const result = await store.gc([kept, 'data:image/png;base64,BBBB']);

  assert.equal(result.deleted, 1);
  assert.equal(result.bytes, PNG.length);
  assert.equal(adapter.data.has(loaded.TJ.blobStore.idFromRef(kept)), true);
  assert.equal(adapter.data.has(loaded.TJ.blobStore.idFromRef(orphan)), false);
});

test('persistent storage and estimate are exposed as promises', async function () {
  const adapter = memoryAdapter();
  const store = loadTradeJournal().TJ.blobStore.createBlobStore(adapter);

  assert.equal(await store.persist(), true);
  assert.equal(await store.persist(), true);
  assert.equal(adapter.calls.persist, 1);
  assert.equal(adapter.calls.estimate, 0);

  const estimate = await store.estimate();
  assert.equal(estimate.usage, 2048);
  assert.equal(estimate.quota, 4096);
  assert.equal(adapter.calls.estimate, 1);
});

test('persistent storage is requested once after the first screenshot write', async function () {
  const adapter = memoryAdapter();
  const loaded = createStore(adapter);
  const store = loaded.TJ.store;
  loaded.storage.setItem('tradejournal.meta', JSON.stringify({
    lastExportAt: '2026-01-01T00:00:00.000Z',
    remindLaterUntil: '2026-02-01T00:00:00.000Z'
  }));

  const ref = await store.saveScreenshot(PNG);
  assert.ok(ref.startsWith('idb:screenshots/'));
  await store.requestPersistentStorageOnce();

  const meta = JSON.parse(loaded.storage.getItem('tradejournal.meta'));
  assert.equal(meta.persistAsked, true);
  assert.equal(meta.lastExportAt, '2026-01-01T00:00:00.000Z');
  assert.equal(meta.remindLaterUntil, '2026-02-01T00:00:00.000Z');
  assert.equal(adapter.calls.persisted, 1);
  assert.equal(adapter.calls.persist, 1);

  await store.saveScreenshot(PNG);
  await store.requestPersistentStorageOnce();
  assert.equal(adapter.calls.persisted, 1);
  assert.equal(adapter.calls.persist, 1);
});

test('does not ask for persistent storage when the browser already persists data', async function () {
  const adapter = memoryAdapter();
  adapter.persisted = function () {
    adapter.calls.persisted++;
    return Promise.resolve(true);
  };
  const loaded = createStore(adapter);
  const store = loaded.TJ.store;

  await store.saveScreenshot(PNG);
  assert.equal(await store.requestPersistentStorageOnce(), false);
  assert.equal(adapter.calls.persist, 0);
  assert.equal(loaded.storage.getItem('tradejournal.meta'), null);
});

test('does not ask for persistent storage when the API is incomplete', async function () {
  const adapter = memoryAdapter();
  adapter.persisted = undefined;
  const loaded = createStore(adapter);
  const store = loaded.TJ.store;

  await store.saveScreenshot(PNG);
  assert.equal(await store.requestPersistentStorageOnce(), false);
  assert.equal(adapter.calls.persist, 0);
  assert.equal(loaded.storage.getItem('tradejournal.meta'), null);
});

test('web migration moves embedded screenshots to IndexedDB', async function () {
  const adapter = memoryAdapter();
  const loaded = createStore(adapter);
  const store = loaded.TJ.store;
  const normalized = store.normalizeTrade(trade());
  store.state.trades = [normalized];

  const changed = await store.migrateScreenshots();
  assert.equal(changed, 1);
  assert.ok(adapter.calls.get >= 1, 'migration must verify the stored blob with a get');
  assert.ok(normalized.screenshot.startsWith('idb:screenshots/'));
  assert.equal(adapter.data.size, 1);
  const storedRecord = adapter.data.get(loaded.TJ.blobStore.idFromRef(normalized.screenshot));
  assert.equal(storedRecord.data, PNG);
  assert.equal(Number.isFinite(storedRecord.createdAt), true);

  const raw = await store.getRaw();
  assert.equal(raw.includes(PNG), false);
});

test('failed IndexedDB migration keeps the embedded screenshot', async function () {
  const adapter = memoryAdapter();
  adapter.put = function () { return Promise.reject(new Error('quota')); };
  const loaded = createStore(adapter);
  const store = loaded.TJ.store;
  const normalized = store.normalizeTrade(trade());
  store.state.trades = [normalized];

  let warnCalls = 0;
  const originalWarn = console.warn;
  console.warn = function () { warnCalls++; };
  let changed;
  try {
    changed = await store.migrateScreenshots();
  } finally {
    console.warn = originalWarn;
  }

  assert.equal(changed, 0);
  assert.equal(normalized.screenshot, PNG);
  assert.ok(warnCalls >= 1, 'migration failure should emit a warning');
});

test('IndexedDB screenshots are disabled in the desktop app', function () {
  const fakeIndexedDB = { open: function () { throw new Error('IndexedDB must not be opened on desktop'); } };
  const web = loadTradeJournal(null, { indexedDB: fakeIndexedDB });
  assert.equal(web.TJ.blobStore.available(), true);

  const desktop = loadTradeJournal(null, { indexedDB: fakeIndexedDB, desktop: { name: 'desktop' } });
  assert.equal(desktop.TJ.blobStore.available(), false);
  assert.equal(desktop.TJ.blobStore.getDefault(), null);

  const base = { id: 'trade-1', date: '2026-01-05', symbol: 'EURUSD', side: 'long', entry: 100, qty: 1 };
  const idbTrade = desktop.TJ.store.normalizeTrade(Object.assign({}, base, { screenshot: 'idb:screenshots/abc' }));
  const fileTrade = desktop.TJ.store.normalizeTrade(Object.assign({}, base, {
    screenshot: 'file:screenshots/a.png'
  }));
  assert.equal(idbTrade.screenshot, '');
  assert.equal(fileTrade.screenshot, 'file:screenshots/a.png');
});

test('web export embeds screenshots from IndexedDB', async function () {
  const adapter = memoryAdapter();
  const loaded = createStore(adapter);
  const store = loaded.TJ.store;
  store.state.trades = [store.normalizeTrade(trade())];
  await store.migrateScreenshots();

  const snapshot = await store.exportSnapshot();
  assert.equal(snapshot.accounts[0].trades[0].screenshot, PNG);
  assert.ok(store.state.trades[0].screenshot.startsWith('idb:screenshots/'));
});

test('imported data URLs are migrated before the journal is saved', async function () {
  const adapter = memoryAdapter();
  const loaded = createStore(adapter);
  const store = loaded.TJ.store;

  const ok = await store.replaceData({
    version: 4,
    activeAccountId: 'acc',
    accounts: [{
      id: 'acc',
      name: 'Test',
      trades: [trade()],
      notes: []
    }]
  }, { strictDate: true });

  assert.equal(ok, true);
  assert.equal(store.state.trades.length, 1);
  assert.ok(store.state.trades[0].screenshot.startsWith('idb:screenshots/'));
  assert.equal(adapter.data.size, 1);
  const raw = await store.getRaw();
  assert.equal(raw.includes(PNG), false);
});

test('desktop replaceData extracts embedded screenshots before saving journal.json', async function () {
  const events = [];
  let savedRaw = '';
  const desktopMock = {
    isDesktop: true,
    saveScreenshot: function (id, dataUrl) {
      events.push('saveScreenshot');
      assert.equal(dataUrl, PNG);
      return Promise.resolve({ reference: 'file:screenshots/' + id + '.png', size: dataUrl.length });
    },
    save: function (raw) {
      events.push('save');
      savedRaw = raw;
      return Promise.resolve(true);
    }
  };
  const loaded = loadTradeJournal(null, { desktop: desktopMock });
  const store = loaded.TJ.store;

  const ok = await store.replaceData({
    version: 4,
    activeAccountId: 'acc',
    accounts: [{
      id: 'acc',
      name: 'Test',
      trades: [trade()],
      notes: []
    }]
  }, { strictDate: true });

  assert.equal(ok, true);
  assert.deepEqual(events, ['saveScreenshot', 'save']);
  assert.match(store.state.trades[0].screenshot, /^file:screenshots\/[a-z0-9_-]+\.png$/i);
  assert.equal(savedRaw.includes(PNG), false);
  assert.equal(savedRaw.includes(store.state.trades[0].screenshot), true);
});

test('successful save collects orphaned screenshots but keeps refs from undo history', async function () {
  const adapter = memoryAdapter();
  const loaded = createStore(adapter);
  const store = loaded.TJ.store;
  store.state.trades = [store.normalizeTrade(trade())];
  await store.migrateScreenshots();
  const used = loaded.TJ.blobStore.idFromRef(store.state.trades[0].screenshot);
  assert.ok(used);

  const orphan = 'orphan-1';
  await adapter.put(orphan, PNG);
  await store.save();
  assert.equal(adapter.data.has(orphan), false);
  assert.equal(adapter.data.has(used), true);

  // Removing a trade is undoable in the UI, so its ref stays protected until
  // the next application launch.
  store.state.trades = [];
  await store.save();
  assert.equal(adapter.data.has(used), true);
});

test('a fresh session collects screenshots left by earlier undo history', async function () {
  const adapter = memoryAdapter();
  const first = createStore(adapter);
  first.TJ.store.state.trades = [first.TJ.store.normalizeTrade(trade())];
  await first.TJ.store.migrateScreenshots();
  const oldId = first.TJ.blobStore.idFromRef(first.TJ.store.state.trades[0].screenshot);
  first.TJ.store.state.trades = [];
  await first.TJ.store.save();
  assert.equal(adapter.data.has(oldId), true);

  // Simulate elapsed grace period (> 5 min) from previous session
  adapter.data.get(oldId).createdAt = Date.now() - 6 * 60 * 1000;

  const second = createStore(adapter);
  const result = await second.TJ.store.gcScreenshots();
  assert.equal(result.deleted, 1);
  assert.equal(adapter.data.has(oldId), false);
});

test('garbage collection keeps screenshots referenced by another account', async function () {
  const adapter = memoryAdapter();
  const first = createStore(adapter);
  const store = first.TJ.store;
  const shotA = store.normalizeTrade(Object.assign(trade(), { id: 'trade-a' }));
  const shotB = store.normalizeTrade(Object.assign(trade(), { id: 'trade-b' }));
  store.state.accounts = [
    { id: 'account-a', name: 'A', settings: {}, trades: [shotA], notes: [] },
    { id: 'account-b', name: 'B', settings: {}, trades: [shotB], notes: [] }
  ];
  store.state.activeAccountId = 'account-a';
  await store.migrateScreenshots();

  const idA = first.TJ.blobStore.idFromRef(shotA.screenshot);
  const idB = first.TJ.blobStore.idFromRef(shotB.screenshot);
  assert.ok(idA && idB && idA !== idB);

  store.state.trades = [];
  await store.save();

  adapter.data.get(idA).createdAt = Date.now() - 6 * 60 * 1000;

  const second = createStore(adapter);
  await second.TJ.store.replaceData({
    version: 4,
    activeAccountId: 'account-a',
    accounts: [
      { id: 'account-a', name: 'A', settings: {}, trades: [], notes: [] },
      { id: 'account-b', name: 'B', settings: {}, trades: [shotB], notes: [] }
    ]
  }, { strictDate: true });
  await second.TJ.store.gcScreenshots();
  assert.equal(adapter.data.has(idA), false);
  assert.equal(adapter.data.has(idB), true);
});

test('journal migrates from localStorage to IndexedDB and removes legacy copy after verification', async function () {
  const journalAdapter = memoryAdapter();
  const loaded = loadTradeJournal();
  loaded.TJ.blobStore.configure(journalAdapter);
  loaded.TJ.blobStore.configureJournal(journalAdapter);
  const store = loaded.TJ.store;
  const legacyPayload = JSON.stringify({
    version: 4,
    activeAccountId: 'acc-1',
    accounts: [{ id: 'acc-1', name: 'Основной', settings: {}, trades: [trade()], notes: [] }]
  });
  loaded.storage.setItem(store.KEY, legacyPayload);

  assert.equal(await store.hasStored(), true);
  assert.equal(await store.load(), true);
  assert.equal(store.usesIdbJournal, true);
  assert.equal(store.state.trades.length, 1);
  assert.equal(loaded.storage.getItem(store.KEY), null);
  assert.equal(journalAdapter.data.get(store.KEY), legacyPayload);
  assert.equal(await store.getRaw(), legacyPayload);
  assert.equal(journalAdapter.calls.persist > 0, true);

  assert.equal(await store.clearRaw(), true);
  assert.equal(await store.hasStored(), false);
  assert.equal(store.usesIdbJournal, false);
});

test('journal saves large payloads > 5 MB to IndexedDB and keeps localStorage empty', async function () {
  const journalAdapter = memoryAdapter();
  const loaded = loadTradeJournal();
  loaded.TJ.blobStore.configureJournal(journalAdapter);
  const store = loaded.TJ.store;
  const longComment = 'x'.repeat(2000);
  const bigTrades = [];
  for (let i = 0; i < 3000; i++) {
    bigTrades.push({
      id: 't-' + i,
      date: '2026-01-05',
      symbol: 'BTCUSDT',
      side: 'long',
      entry: 100,
      qty: 1,
      notes: longComment
    });
  }
  await store.replaceData({
    version: 4,
    activeAccountId: 'acc-1',
    accounts: [{ id: 'acc-1', name: 'Big', settings: {}, trades: bigTrades, notes: [] }]
  }, { strictDate: true });

  assert.equal(store.usesIdbJournal, true);
  assert.equal(loaded.storage.getItem(store.KEY), null);
  const storedRaw = journalAdapter.data.get(store.KEY);
  assert.ok(storedRaw && storedRaw.length > 5 * 1024 * 1024);

  const reloaded = loadTradeJournal();
  reloaded.TJ.blobStore.configureJournal(journalAdapter);
  assert.equal(await reloaded.TJ.store.load(), true);
  assert.equal(reloaded.TJ.store.state.trades.length, 3000);
});

test('journal falls back to localStorage on IDB write failure and preserves corrupt localStorage', async function () {
  const failingAdapter = {
    put: function () { return Promise.reject(new Error('QuotaExceededError')); },
    get: function () { return Promise.resolve(null); },
    remove: function () { return Promise.resolve(); },
    persist: function () { return Promise.resolve(false); },
    persisted: function () { return Promise.resolve(false); },
    estimate: function () { return Promise.resolve(null); }
  };
  const loaded = loadTradeJournal();
  loaded.TJ.blobStore.configureJournal(failingAdapter);
  const store = loaded.TJ.store;

  const ok = await store.save();
  assert.equal(ok, true);
  assert.equal(store.usesIdbJournal, false);
  assert.ok(loaded.storage.getItem(store.KEY));

  const corruptLoaded = loadTradeJournal();
  corruptLoaded.TJ.blobStore.configureJournal(memoryAdapter());
  corruptLoaded.storage.setItem(store.KEY, '{broken json');
  assert.equal(await corruptLoaded.TJ.store.load(), false);
  assert.ok(corruptLoaded.TJ.store.loadError);
  assert.equal(corruptLoaded.storage.getItem(store.KEY), '{broken json');
});

test('multiple screenshots (up to 4) migrate, protect GC refs, and embed on export with backwards compatibility (FEAT-06)', async function () {
  const adapter = memoryAdapter();
  const loaded = createStore(adapter);
  const store = loaded.TJ.store;
  const PNG1 = 'data:image/png;base64,AAAA';
  const PNG2 = 'data:image/png;base64,BBBB';
  const PNG3 = 'data:image/png;base64,CCCC';
  const PNG4 = 'data:image/png;base64,DDDD';
  const PNG5 = 'data:image/png;base64,EEEE';

  const normalized = store.normalizeTrade(Object.assign(trade(), {
    screenshot: '',
    screenshots: [
      { src: PNG1, label: 'HTF' },
      { src: PNG2, label: 'Вход' },
      { src: PNG3, label: 'Выход' },
      { src: PNG4, label: 'График' },
      { src: PNG5, label: 'Extra' }
    ]
  }));

  assert.equal(normalized.screenshots.length, 4);
  assert.equal(normalized.screenshot, PNG1);
  assert.equal(normalized.screenshots[1].label, 'Вход');

  store.state.trades = [normalized];
  const migrated = await store.migrateScreenshots();
  assert.equal(migrated, 4);
  assert.equal(store.state.trades[0].screenshots.every(function (s) {
    return /^idb:screenshots\//.test(s.src);
  }), true);
  assert.equal(store.state.trades[0].screenshot, store.state.trades[0].screenshots[0].src);

  await adapter.put('orphan-multi', PNG);
  await store.save();
  assert.equal(adapter.data.has('orphan-multi'), false);
  store.state.trades[0].screenshots.forEach(function (s) {
    assert.equal(adapter.data.has(loaded.TJ.blobStore.idFromRef(s.src)), true);
  });

  const exported = await store.exportSnapshot();
  const exportedTrade = exported.accounts[0].trades[0];
  assert.deepEqual(Array.from(exportedTrade.screenshots, function (s) { return s.src; }), [PNG1, PNG2, PNG3, PNG4]);
  assert.equal(exportedTrade.screenshot, PNG1);

  const legacyNormalized = store.normalizeTrade(trade());
  assert.deepEqual(JSON.parse(JSON.stringify(legacyNormalized.screenshots)), [{ src: PNG, label: '' }]);
  assert.equal(legacyNormalized.screenshot, PNG);
});

test('hasStored returns true and load records loadError when IndexedDB read throws (FIX-01)', async function () {
  const err = new Error('IDB transaction failed');
  const failingReadAdapter = {
    put: function () { return Promise.resolve(); },
    get: function () { return Promise.reject(err); },
    remove: function () { return Promise.resolve(); },
    persist: function () { return Promise.resolve(false); },
    persisted: function () { return Promise.resolve(false); },
    estimate: function () { return Promise.resolve(null); }
  };
  const loaded = loadTradeJournal();
  loaded.TJ.blobStore.configureJournal(failingReadAdapter);
  const store = loaded.TJ.store;
  // Simulate migrated web journal: localStorage is empty, journal lives in IDB.
  assert.equal(loaded.storage.getItem(store.KEY), null);

  const originalWarn = console.warn;
  console.warn = function () {};
  try {
    assert.equal(await store.hasStored(), true);
    assert.equal(await store.load(), false);
    assert.equal(store.loadError, err);

    // Verify app init() enters recovery mode and never replaces data with demo.
    const classes = new Set();
    let appended = 0;
    const doc = fakeDocument();
    doc.readyState = 'loading';
    doc.body = {
      classList: {
        add: function (c) { classes.add(c); },
        remove: function (c) { classes.delete(c); }
      },
      appendChild: function () { appended++; }
    };
    const dummyBtn = { disabled: false, textContent: '', addEventListener: function () {} };
    doc.createElement = function () { return { className: '', innerHTML: '' }; };
    doc.querySelector = function (sel) {
      if (sel === '#recoveryDownload' || sel === '#recoveryReload' || sel === '#recoveryReset') return dummyBtn;
      return null;
    };
    let domReadyHandler = null;
    doc.addEventListener = function (evt, fn) {
      if (evt === 'DOMContentLoaded') domReadyHandler = fn;
    };
    const appLoaded = loadTradeJournal(['js/app.js'], { globals: { document: doc } });
    appLoaded.TJ.blobStore.configureJournal(failingReadAdapter);
    let setDemoCalled = false;
    const origSetDemo = appLoaded.TJ.store.setDemo;
    appLoaded.TJ.store.setDemo = function () {
      setDemoCalled = true;
      return origSetDemo.apply(this, arguments);
    };
    domReadyHandler();
    await new Promise(function (resolve) { setTimeout(resolve, 25); });
    assert.equal(setDemoCalled, false);
    assert.equal(classes.has('recovery-mode'), true);
    assert.equal(appended, 1);
  } finally {
    console.warn = originalWarn;
  }
});

test('createIdbAdapter retries after open error and resets dbPromise on close/versionchange (FIX-02)', async function () {
  const loaded = loadTradeJournal();
  let openCalls = 0;
  let closedCount = 0;
  let lastDb = null;
  const rows = new Map([['k1', 'v1']]);

  const fakeIndexedDB = {
    open: function () {
      openCalls++;
      const req = {};
      queueMicrotask(function () {
        if (openCalls === 1) {
          req.error = new Error('transient open failure');
          if (req.onerror) req.onerror();
          return;
        }
        const db = {
          objectStoreNames: { contains: function () { return true; } },
          close: function () { closedCount++; },
          transaction: function () {
            const tx = {};
            tx.objectStore = function () {
              return {
                get: function (id) {
                  const getReq = {};
                  queueMicrotask(function () {
                    getReq.result = rows.get(id);
                    if (getReq.onsuccess) getReq.onsuccess();
                    if (tx.oncomplete) tx.oncomplete();
                  });
                  return getReq;
                }
              };
            };
            return tx;
          }
        };
        lastDb = db;
        req.result = db;
        if (req.onsuccess) req.onsuccess();
      });
      return req;
    }
  };

  const adapter = loaded.TJ.blobStore.createIdbAdapter({ indexedDB: fakeIndexedDB });
  await assert.rejects(function () { return adapter.get('k1'); }, /transient open failure/);
  assert.equal(openCalls, 1);

  // Subsequent get() must reopen instead of reusing the rejected promise.
  assert.equal(await adapter.get('k1'), 'v1');
  assert.equal(openCalls, 2);

  // onversionchange must close the connection and clear dbPromise so next call reopens.
  assert.equal(typeof lastDb.onversionchange, 'function');
  lastDb.onversionchange();
  assert.equal(closedCount, 1);
  assert.equal(await adapter.get('k1'), 'v1');
  assert.equal(openCalls, 3);

  // onclose must also clear dbPromise.
  assert.equal(typeof lastDb.onclose, 'function');
  lastDb.onclose();
  assert.equal(await adapter.get('k1'), 'v1');
  assert.equal(openCalls, 4);
});

test('concurrent web store.save() calls serialize so the newer snapshot wins without round-trip failure (FIX-02)', async function () {
  const data = new Map();
  let putIndex = 0;
  const slowFirstAdapter = {
    put: function (id, value) {
      putIndex++;
      const delay = putIndex === 1 ? 35 : 5;
      return new Promise(function (resolve) {
        setTimeout(function () {
          data.set(id, value);
          resolve();
        }, delay);
      });
    },
    get: function (id) {
      return Promise.resolve(data.get(id) || null);
    },
    remove: function (id) {
      data.delete(id);
      return Promise.resolve();
    },
    persist: function () { return Promise.resolve(false); },
    persisted: function () { return Promise.resolve(false); },
    estimate: function () { return Promise.resolve(null); }
  };

  const loaded = loadTradeJournal();
  loaded.TJ.blobStore.configureJournal(slowFirstAdapter);
  const store = loaded.TJ.store;

  store.state.trades = [store.normalizeTrade(Object.assign(trade(), { id: 'first-1', screenshot: '' }))];
  const p1 = store.save();

  store.state.trades = [
    store.normalizeTrade(Object.assign(trade(), { id: 'first-1', screenshot: '' })),
    store.normalizeTrade(Object.assign(trade(), { id: 'second-2', screenshot: '' }))
  ];
  const p2 = store.save();

  const [ok1, ok2] = await Promise.all([p1, p2]);
  assert.equal(ok1, true);
  assert.equal(ok2, true);
  assert.equal(store.usesIdbJournal, true);

  const saved = JSON.parse(data.get(store.KEY));
  assert.deepEqual(saved.accounts[0].trades.map(function (t) { return t.id; }), ['first-1', 'second-2']);
});

test('load picks fresher localStorage snapshot over stale IndexedDB after fallback save and resyncs IDB (FIX-03)', async function () {
  let failPut = false;
  let failRemove = false;
  const idbData = new Map();
  const flakyAdapter = {
    put: function (id, value) {
      if (failPut) return Promise.reject(new Error('QuotaExceededError'));
      idbData.set(id, value);
      return Promise.resolve();
    },
    get: function (id) {
      return Promise.resolve(idbData.has(id) ? idbData.get(id) : null);
    },
    remove: function (id) {
      if (failRemove) return Promise.reject(new Error('IDB locked'));
      idbData.delete(id);
      return Promise.resolve();
    },
    persist: function () { return Promise.resolve(false); },
    persisted: function () { return Promise.resolve(false); },
    estimate: function () { return Promise.resolve(null); }
  };

  const first = loadTradeJournal();
  first.TJ.blobStore.configureJournal(flakyAdapter);
  const store1 = first.TJ.store;

  store1.state.trades = [store1.normalizeTrade(Object.assign(trade(), { id: 'old-1', screenshot: '' }))];
  assert.equal(await store1.save(), true);
  assert.equal(store1.usesIdbJournal, true);

  // Now IDB fails both put and remove so stale old-1 stays in IDB while fallback writes to localStorage.
  failPut = true;
  failRemove = true;
  store1.state.trades = [
    store1.normalizeTrade(Object.assign(trade(), { id: 'old-1', screenshot: '' })),
    store1.normalizeTrade(Object.assign(trade(), { id: 'new-2', screenshot: '' }))
  ];
  const originalWarn = console.warn;
  console.warn = function () {};
  try {
    assert.equal(await store1.save(), true);
  } finally {
    console.warn = originalWarn;
  }
  assert.equal(store1.usesIdbJournal, false);
  assert.ok(first.storage.getItem(store1.KEY));

  // Page reloads and IDB is healthy again, still holding stale old-1 alongside fresher localStorage.
  failPut = false;
  failRemove = false;
  const second = loadTradeJournal(null, { storage: first.storage });
  second.TJ.blobStore.configureJournal(flakyAdapter);
  assert.equal(await second.TJ.store.load(), true);
  assert.deepEqual(
    Array.from(second.TJ.store.state.trades, function (t) { return t.id; }),
    ['old-1', 'new-2']
  );
  // Fresher snapshot must be resynced back to IDB and localStorage cleaned up.
  assert.equal(second.TJ.store.usesIdbJournal, true);
  assert.equal(first.storage.getItem(store1.KEY), null);
  const resynced = JSON.parse(idbData.get(store1.KEY));
  assert.deepEqual(
    resynced.accounts[0].trades.map(function (t) { return t.id; }),
    ['old-1', 'new-2']
  );
});

test('two tabs sharing storage detect revision conflict, preserve Tab B trade and screenshot, and skip GC (FIX-04)', async function () {
  const journalAdapter = memoryAdapter();
  const blobAdapter = memoryAdapter();
  const sharedStorage = loadTradeJournal().storage;

  const tabA = loadTradeJournal(null, { storage: sharedStorage });
  tabA.TJ.blobStore.configure(blobAdapter);
  tabA.TJ.blobStore.configureJournal(journalAdapter);

  // Seed initial state (rev 1)
  tabA.TJ.store.state.trades = [tabA.TJ.store.normalizeTrade(Object.assign(trade(), { id: 'seed-1', screenshot: '' }))];
  assert.equal(await tabA.TJ.store.save(), true);

  // Open Tab B on the same storage + IDB and load rev 1
  const tabB = loadTradeJournal(null, { storage: sharedStorage });
  tabB.TJ.blobStore.configure(blobAdapter);
  tabB.TJ.blobStore.configureJournal(journalAdapter);
  assert.equal(await tabB.TJ.store.load(), true);

  // Tab B adds a trade with a new screenshot and saves (rev 2)
  const shotRefB = await tabB.TJ.store.saveScreenshot(PNG);
  const shotIdB = tabB.TJ.blobStore.idFromRef(shotRefB);
  assert.equal(blobAdapter.data.has(shotIdB), true);
  tabB.TJ.store.state.trades.push(tabB.TJ.store.normalizeTrade(Object.assign(trade(), {
    id: 'tabB-2',
    screenshot: shotRefB
  })));
  assert.equal(await tabB.TJ.store.save(), true);

  // Tab A still holds stale rev 1 and tries to save its own edit -> must reject with conflict
  tabA.TJ.store.state.trades.push(tabA.TJ.store.normalizeTrade(Object.assign(trade(), {
    id: 'tabA-stale',
    screenshot: ''
  })));
  const okA = await tabA.TJ.store.save();
  assert.equal(okA, false);
  assert.equal(tabA.TJ.store.lastSaveConflict, true);

  // Tab B's trade and screenshot must remain intact
  const stored = JSON.parse(journalAdapter.data.get(tabA.TJ.store.KEY));
  assert.deepEqual(
    stored.accounts[0].trades.map(function (t) { return t.id; }),
    ['seed-1', 'tabB-2']
  );
  assert.equal(blobAdapter.data.has(shotIdB), true);
});

test('saveScreenshot and localStorage drafts protect screenshots from GC across saves and reload (FIX-05)', async function () {
  const blobAdapter = memoryAdapter();
  const journalAdapter = memoryAdapter();
  const first = loadTradeJournal();
  first.TJ.blobStore.configure(blobAdapter);
  first.TJ.blobStore.configureJournal(journalAdapter);

  // 1) Uploaded in open trade modal (not saved to trade yet) must survive store.save() / GC
  const openModalRef = await first.TJ.store.saveScreenshot(PNG);
  const openModalId = first.TJ.blobStore.idFromRef(openModalRef);
  assert.equal(await first.TJ.store.save(), true);
  assert.equal(blobAdapter.data.has(openModalId), true);

  // 2) Screenshot stored in a trade draft must survive GC even in a fresh session (reload)
  const draftRef = await first.TJ.store.saveScreenshot(PNG);
  const draftId = first.TJ.blobStore.idFromRef(draftRef);
  first.storage.setItem('tradejournal.draft.v1.acc-1.new', JSON.stringify({
    screenshots: [{ src: draftRef, label: 'HTF' }],
    screenshot: draftRef
  }));

  const reloaded = loadTradeJournal(null, { storage: first.storage });
  reloaded.TJ.blobStore.configure(blobAdapter);
  reloaded.TJ.blobStore.configureJournal(journalAdapter);
  await reloaded.TJ.store.load();
  // Within the 5-minute grace period, another tab/session must not delete a fresh upload.
  await reloaded.TJ.store.gcScreenshots();
  assert.equal(blobAdapter.data.has(draftId), true);
  assert.equal(blobAdapter.data.has(openModalId), true);

  // Once older than the grace period, only the draft screenshot stays protected.
  blobAdapter.data.get(openModalId).createdAt = Date.now() - 6 * 60 * 1000;
  await reloaded.TJ.store.gcScreenshots();

  assert.equal(blobAdapter.data.has(draftId), true);
  assert.equal(blobAdapter.data.has(openModalId), false);
});

test('createIdbAdapter handles onupgradeneeded, put, get, remove and list cursor (H-04)', async function () {
  const loaded = loadTradeJournal();
  const stores = new Map();
  let upgradeCalls = 0;

  const fakeIndexedDB = {
    open: function () {
      const req = {};
      queueMicrotask(function () {
        const db = {
          objectStoreNames: {
            contains: function (name) { return stores.has(name); }
          },
          createObjectStore: function (name) {
            stores.set(name, new Map());
          },
          close: function () {},
          transaction: function (storeName) {
            const tx = {};
            const map = stores.get(storeName);
            tx.objectStore = function () {
              return {
                put: function (value, id) {
                  const r = {};
                  queueMicrotask(function () {
                    map.set(id, value);
                    r.result = id;
                    if (r.onsuccess) r.onsuccess();
                    if (tx.oncomplete) tx.oncomplete();
                  });
                  return r;
                },
                get: function (id) {
                  const r = {};
                  queueMicrotask(function () {
                    r.result = map.get(id);
                    if (r.onsuccess) r.onsuccess();
                    if (tx.oncomplete) tx.oncomplete();
                  });
                  return r;
                },
                delete: function (id) {
                  const r = {};
                  queueMicrotask(function () {
                    map.delete(id);
                    if (r.onsuccess) r.onsuccess();
                    if (tx.oncomplete) tx.oncomplete();
                  });
                  return r;
                },
                openCursor: function () {
                  const r = {};
                  const entries = Array.from(map.entries());
                  let idx = 0;
                  function step() {
                    queueMicrotask(function () {
                      if (idx >= entries.length) {
                        r.result = null;
                        if (r.onsuccess) r.onsuccess();
                        if (tx.oncomplete) tx.oncomplete();
                        return;
                      }
                      const [key, value] = entries[idx++];
                      r.result = {
                        key: key,
                        value: value,
                        continue: step
                      };
                      if (r.onsuccess) r.onsuccess();
                    });
                  }
                  step();
                  return r;
                }
              };
            };
            return tx;
          }
        };
        req.result = db;
        if (typeof req.onupgradeneeded === 'function' && !stores.has('screenshots')) {
          upgradeCalls++;
          req.onupgradeneeded();
        }
        if (typeof req.onsuccess === 'function') req.onsuccess();
      });
      return req;
    }
  };

  const adapter = loaded.TJ.blobStore.createIdbAdapter({ indexedDB: fakeIndexedDB });
  const blobStore = loaded.TJ.blobStore.createBlobStore(adapter);

  const ref = await blobStore.save(PNG);
  const id = loaded.TJ.blobStore.idFromRef(ref);
  assert.equal(upgradeCalls, 1);
  assert.equal(stores.has('screenshots'), true);
  assert.equal(await blobStore.load(ref), PNG);

  // Also seed a legacy string record directly in the IDB store to test cursor backward compatibility
  await adapter.put('legacy-shot', PNG);
  const items = await blobStore.list();
  assert.equal(items.length, 2);
  const savedItem = items.find(function (item) { return item.id === id; });
  const legacyItem = items.find(function (item) { return item.id === 'legacy-shot'; });
  assert.equal(savedItem.size, PNG.length);
  assert.equal(Number.isFinite(savedItem.createdAt), true);
  assert.equal(legacyItem.size, PNG.length);
  assert.equal(legacyItem.createdAt, null);

  assert.equal(await blobStore.remove(ref), true);
  assert.equal(await blobStore.load(ref), '');
  assert.equal((await blobStore.list()).length, 1);
});

test('M-04: cross-tab gcScreenshots respects graceMs and migrateScreenshotData protects session refs', async function () {
  const blobAdapter = memoryAdapter();
  const journalAdapter = memoryAdapter();
  const sharedStorage = loadTradeJournal().storage;

  // 1) Direct blobs.gc skips records within graceMs and deletes expired/legacy ones
  const direct = loadTradeJournal().TJ.blobStore.createBlobStore(blobAdapter);
  const freshRef = await direct.save(PNG);
  const oldRef = await direct.save(PNG);
  const freshId = loadTradeJournal().TJ.blobStore.idFromRef(freshRef);
  const oldId = loadTradeJournal().TJ.blobStore.idFromRef(oldRef);
  const now = Date.now();
  blobAdapter.data.get(freshId).createdAt = now - 60 * 1000;
  blobAdapter.data.get(oldId).createdAt = now - 10 * 60 * 1000;
  await blobAdapter.put('legacy-orphan', PNG);

  const gcRes = await direct.gc([], { graceMs: 5 * 60 * 1000, now: now });
  assert.equal(gcRes.deleted, 2);
  assert.equal(blobAdapter.data.has(freshId), true);
  assert.equal(blobAdapter.data.has(oldId), false);
  assert.equal(blobAdapter.data.has('legacy-orphan'), false);

  // 2) Cross-tab race: Tab A uploads screenshot (not yet saved to journal); Tab B saves & runs gcScreenshots
  const tabA = loadTradeJournal(null, { storage: sharedStorage });
  tabA.TJ.blobStore.configure(blobAdapter);
  tabA.TJ.blobStore.configureJournal(journalAdapter);
  const tabB = loadTradeJournal(null, { storage: sharedStorage });
  tabB.TJ.blobStore.configure(blobAdapter);
  tabB.TJ.blobStore.configureJournal(journalAdapter);

  const tabARef = await tabA.TJ.store.saveScreenshot(PNG);
  const tabAId = tabA.TJ.blobStore.idFromRef(tabARef);
  await tabB.TJ.store.save();
  assert.equal(blobAdapter.data.has(tabAId), true);

  // 3) Migrated refs are added to sessionScreenshotRefs so same-session trade deletion keeps undo safety
  const migratedTab = loadTradeJournal();
  const migAdapter = memoryAdapter();
  migratedTab.TJ.blobStore.configure(migAdapter);
  migratedTab.TJ.blobStore.configureJournal(memoryAdapter());
  migratedTab.TJ.store.state.trades = [migratedTab.TJ.store.normalizeTrade(trade())];
  assert.equal(await migratedTab.TJ.store.migrateScreenshots(), 1);
  const migId = migratedTab.TJ.blobStore.idFromRef(migratedTab.TJ.store.state.trades[0].screenshot);
  migratedTab.TJ.store.state.trades = [];
  await migratedTab.TJ.store.save();
  assert.equal(migAdapter.data.has(migId), true);
});
