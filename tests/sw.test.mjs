import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const swSource = readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
const indexHtml = readFileSync(path.join(ROOT, 'index.html'), 'utf8');

function loadServiceWorker() {
  const listeners = new Map();
  let installedRequests = null;
  const cache = {
    addAll: function (requests) {
      installedRequests = requests;
      return Promise.resolve();
    }
  };
  const sandbox = {
    URL: URL,
    Request: function Request(url, options) {
      return { url: String(url), cache: options && options.cache };
    },
    caches: {
      open: function () { return Promise.resolve(cache); },
      keys: function () { return Promise.resolve([]); },
      delete: function () { return Promise.resolve(true); },
      match: function () { return Promise.resolve(null); }
    },
    self: {
      location: { origin: 'https://example.test' },
      addEventListener: function (type, handler) {
        listeners.set(type, handler);
      },
      clients: { claim: function () { return Promise.resolve(); } },
      skipWaiting: function () {}
    }
  };
  vm.runInNewContext(swSource, sandbox, { filename: 'sw.js' });

  async function install() {
    let waitUntil = null;
    listeners.get('install')({
      waitUntil: function (promise) { waitUntil = promise; }
    });
    assert.ok(waitUntil, 'install handler must call event.waitUntil');
    await waitUntil;
    return installedRequests;
  }

  return { install: install, listeners: listeners };
}

function appShellEntries(requests) {
  return requests.map(function (request) { return request.url; });
}

function normalizeRef(ref) {
  const clean = String(ref).replace(/[?#].*$/, '');
  if (!clean || clean.startsWith('data:') || /^[a-z]+:/i.test(clean)) return '';
  return './' + clean.replace(/^\.\//, '');
}

function htmlLocalRefs() {
  const refs = [];
  const pattern = /<(?:script|link)\b[^>]*?\b(?:src|href)="([^"]+)"/gi;
  let match;
  while ((match = pattern.exec(indexHtml))) {
    const ref = normalizeRef(match[1]);
    if (ref) refs.push(ref);
  }
  return refs;
}

test('install preloads the app shell with cache reload', async function () {
  const worker = loadServiceWorker();
  const requests = await worker.install();

  assert.ok(Array.isArray(requests), 'install must pass an array to cache.addAll');
  assert.ok(requests.length > 0);
  requests.forEach(function (request) {
    assert.equal(request.cache, 'reload');
  });
});

test('app shell lists existing local assets without duplicates', async function () {
  const worker = loadServiceWorker();
  const entries = appShellEntries(await worker.install());
  const seen = new Set();

  entries.forEach(function (entry) {
    assert.ok(entry.startsWith('./'), 'app shell entries must be relative: ' + entry);
    assert.equal(seen.has(entry), false, 'duplicate app shell entry: ' + entry);
    seen.add(entry);
    const target = entry === './' ? ROOT : path.join(ROOT, entry.slice(2));
    assert.ok(existsSync(target), 'missing app shell asset: ' + entry);
    assert.ok(entry === './' || statSync(target).isFile(), 'app shell entry is not a file: ' + entry);
  });
});

test('every local script and stylesheet in index.html is cached', async function () {
  const worker = loadServiceWorker();
  const shell = new Set(appShellEntries(await worker.install()));
  const refs = htmlLocalRefs();

  assert.ok(refs.includes('./js/app.js'), 'index.html must load the main script');
  assert.ok(refs.includes('./css/styles.css'), 'index.html must load the stylesheet');
  refs.forEach(function (ref) {
    assert.ok(shell.has(ref), 'index.html references an uncached asset: ' + ref);
  });
});

test('index.html does not load local scripts outside js/', function () {
  const scripts = [];
  const pattern = /<script\b[^>]*?\bsrc="([^"]+)"/gi;
  let match;
  while ((match = pattern.exec(indexHtml))) {
    const ref = normalizeRef(match[1]);
    if (ref) scripts.push(ref);
  }

  scripts.forEach(function (ref) {
    assert.ok(ref.startsWith('./js/'), 'unexpected script location: ' + ref);
  });
});

test('H-01: navigate handler serves cached HTML cache-first without fetching or overwriting CACHE_NAME', async function () {
  const listeners = new Map();
  const puts = [];
  let fetchCalls = 0;
  const cachedIndex = { status: 200, ok: true, type: 'basic', body: 'cached-v2.6.7-index' };
  const cache = {
    addAll: function () { return Promise.resolve(); },
    put: function (req, res) {
      puts.push({ req: req, res: res });
      return Promise.resolve();
    },
    match: function (req) {
      if (req === './index.html') return Promise.resolve(cachedIndex);
      return Promise.resolve(null);
    }
  };
  const waitPromises = [];
  const sandbox = {
    URL: URL,
    Request: function Request(url, options) {
      return { url: String(url), cache: options && options.cache };
    },
    fetch: function () {
      fetchCalls += 1;
      return Promise.resolve({
        status: 200,
        ok: true,
        type: 'basic',
        body: 'newer-release-html',
        clone: function () { return this; }
      });
    },
    caches: {
      open: function () { return Promise.resolve(cache); },
      keys: function () { return Promise.resolve([]); },
      delete: function () { return Promise.resolve(true); },
      match: function (req) { return cache.match(req); }
    },
    self: {
      location: { origin: 'https://example.test', href: 'https://example.test/sw.js' },
      addEventListener: function (type, handler) { listeners.set(type, handler); },
      clients: { claim: function () { return Promise.resolve(); } },
      skipWaiting: function () {}
    }
  };
  vm.runInNewContext(swSource, sandbox, { filename: 'sw.js' });

  let responsePromise = null;
  listeners.get('fetch')({
    request: { method: 'GET', mode: 'navigate', url: 'https://example.test/' },
    respondWith: function (p) { responsePromise = p; },
    waitUntil: function (p) { waitPromises.push(p); }
  });
  const res = await responsePromise;
  await Promise.all(waitPromises);
  assert.equal(res, cachedIndex, 'navigate must serve cached HTML from CACHE_NAME');
  assert.equal(fetchCalls, 0, 'navigate cache hit must not fetch newer HTML from network');
  assert.equal(puts.length, 0, 'navigate must not overwrite CACHE_NAME');
});

test('H-01: navigate handler falls back to fetch on cache miss without caching HTTP 503 or overwriting CACHE_NAME', async function () {
  const listeners = new Map();
  const puts = [];
  let nextFetchResult = function () {
    return Promise.resolve({
      status: 503,
      ok: false,
      type: 'basic',
      clone: function () { return this; }
    });
  };
  const cache = {
    addAll: function () { return Promise.resolve(); },
    put: function (req, res) {
      puts.push({ req: req, res: res });
      return Promise.resolve();
    },
    match: function () { return Promise.resolve(null); }
  };
  const waitPromises = [];
  const sandbox = {
    URL: URL,
    Request: function Request(url, options) {
      return { url: String(url), cache: options && options.cache };
    },
    fetch: function () { return nextFetchResult(); },
    caches: {
      open: function () { return Promise.resolve(cache); },
      keys: function () { return Promise.resolve([]); },
      delete: function () { return Promise.resolve(true); },
      match: function (req) { return cache.match(req); }
    },
    self: {
      location: { origin: 'https://example.test', href: 'https://example.test/sw.js' },
      addEventListener: function (type, handler) { listeners.set(type, handler); },
      clients: { claim: function () { return Promise.resolve(); } },
      skipWaiting: function () {}
    }
  };
  vm.runInNewContext(swSource, sandbox, { filename: 'sw.js' });

  let responsePromise = null;
  listeners.get('fetch')({
    request: { method: 'GET', mode: 'navigate', url: 'https://example.test/' },
    respondWith: function (p) { responsePromise = p; },
    waitUntil: function (p) { waitPromises.push(p); }
  });
  const res503 = await responsePromise;
  await Promise.all(waitPromises);
  assert.equal(puts.length, 0, '503 navigate response must not be cached');
  assert.equal(res503.status, 503);

  nextFetchResult = function () {
    return Promise.resolve({
      status: 200,
      ok: true,
      type: 'basic',
      body: 'network-html',
      clone: function () { return this; }
    });
  };
  let okPromise = null;
  listeners.get('fetch')({
    request: { method: 'GET', mode: 'navigate', url: 'https://example.test/' },
    respondWith: function (p) { okPromise = p; },
    waitUntil: function (p) { waitPromises.push(p); }
  });
  const res200 = await okPromise;
  assert.equal(res200.status, 200);
  assert.equal(puts.length, 0, 'cache miss navigate 200 must not overwrite CACHE_NAME');

  nextFetchResult = function () {
    return Promise.reject(new Error('offline'));
  };
  let errPromise = null;
  listeners.get('fetch')({
    request: { method: 'GET', mode: 'navigate', url: 'https://example.test/' },
    respondWith: function (p) { errPromise = p; },
    waitUntil: function (p) { waitPromises.push(p); }
  });
  const resOffline = await errPromise;
  assert.equal(resOffline, null);
});

test('FIX-12: non-shell asset revalidation registers waitUntil and app-shell assets serve strictly from versioned cache', async function () {
  const listeners = new Map();
  const puts = [];
  const cachedAppJs = { status: 200, ok: true, type: 'basic', body: 'v2.6.3-app' };
  const cachedExtra = { status: 200, ok: true, type: 'basic', body: 'old-extra' };
  let fetchCalls = 0;
  const cache = {
    addAll: function () { return Promise.resolve(); },
    put: function (req, res) {
      puts.push({ req: req, res: res });
      return Promise.resolve();
    },
    match: function (req) {
      const url = typeof req === 'string' ? req : req.url;
      if (url === 'https://example.test/js/app.js') return Promise.resolve(cachedAppJs);
      if (url === 'https://example.test/extra.json') return Promise.resolve(cachedExtra);
      return Promise.resolve(null);
    }
  };
  const waitPromises = [];
  const sandbox = {
    URL: URL,
    Request: function Request(url, options) {
      return { url: String(url), cache: options && options.cache };
    },
    fetch: function () {
      fetchCalls += 1;
      return Promise.resolve({
        status: 200,
        ok: true,
        type: 'basic',
        body: 'fresh',
        clone: function () { return { status: 200, ok: true, type: 'basic', body: 'fresh-clone' }; }
      });
    },
    caches: {
      open: function () { return Promise.resolve(cache); },
      keys: function () { return Promise.resolve([]); },
      delete: function () { return Promise.resolve(true); },
      match: function (req) { return cache.match(req); }
    },
    self: {
      location: { origin: 'https://example.test', href: 'https://example.test/sw.js' },
      addEventListener: function (type, handler) { listeners.set(type, handler); },
      clients: { claim: function () { return Promise.resolve(); } },
      skipWaiting: function () {}
    }
  };
  vm.runInNewContext(swSource, sandbox, { filename: 'sw.js' });

  // 1) App-shell script served from versioned cache without network overwrite (prevents cross-release mixing)
  let p1 = null;
  listeners.get('fetch')({
    request: { method: 'GET', mode: 'no-cors', url: 'https://example.test/js/app.js' },
    respondWith: function (p) { p1 = p; },
    waitUntil: function (p) { waitPromises.push(p); }
  });
  const res1 = await p1;
  assert.equal(res1, cachedAppJs);
  assert.equal(fetchCalls, 0, 'precached app-shell asset must not be silently overwritten from a newer release');

  // 2) Non-shell asset uses stale-while-revalidate with event.waitUntil
  let p2 = null;
  listeners.get('fetch')({
    request: { method: 'GET', mode: 'cors', url: 'https://example.test/extra.json' },
    respondWith: function (p) { p2 = p; },
    waitUntil: function (p) { waitPromises.push(p); }
  });
  const res2 = await p2;
  assert.equal(res2, cachedExtra);
  assert.ok(waitPromises.length > 0, 'background revalidation must use event.waitUntil');
  await Promise.all(waitPromises);
  assert.equal(puts.length, 1);
});
