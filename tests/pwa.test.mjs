import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pwaSource = readFileSync(path.join(ROOT, 'js/pwa.js'), 'utf8');

function loadPwa(options) {
  const swListeners = new Map();
  const winListeners = new Map();
  let reloadCalls = 0;
  let postedMessages = [];
  const waiting = options && options.waiting ? options.waiting : null;
  const registration = {
    waiting: waiting,
    installing: null,
    addEventListener: function () {},
    update: function () { return Promise.resolve(); }
  };
  const serviceWorker = {
    controller: options && 'controller' in options ? options.controller : null,
    register: function () { return Promise.resolve(registration); },
    addEventListener: function (type, handler) {
      swListeners.set(type, handler);
    }
  };
  const location = {
    protocol: 'https:',
    hostname: 'famasalo.github.io',
    reload: function () { reloadCalls += 1; }
  };
  const windowObj = {
    location: location,
    addEventListener: function (type, handler) {
      winListeners.set(type, handler);
    },
    TJ: {}
  };
  const sandbox = {
    window: windowObj,
    navigator: { serviceWorker: serviceWorker },
    document: { readyState: 'complete' },
    location: location,
    console: console,
    setInterval: function () { return 0; }
  };
  vm.runInNewContext(pwaSource, sandbox, { filename: 'js/pwa.js' });
  return {
    pwa: windowObj.TJ.pwa,
    serviceWorker: serviceWorker,
    triggerControllerChange: function () {
      const fn = swListeners.get('controllerchange');
      if (fn) fn();
    },
    get reloadCalls() { return reloadCalls; },
    postedMessages: postedMessages
  };
}

test('FIX-12: initial clients.claim() controllerchange without prior controller does not reload', function () {
  const ctx = loadPwa({ controller: null });
  ctx.pwa.init({});
  ctx.serviceWorker.controller = { state: 'activated' };
  ctx.triggerControllerChange();
  assert.equal(ctx.reloadCalls, 0);
});

test('FIX-12: controllerchange reloads when an existing controller is replaced', function () {
  const ctx = loadPwa({ controller: { state: 'activated' } });
  ctx.pwa.init({});
  ctx.triggerControllerChange();
  assert.equal(ctx.reloadCalls, 1);
});

test('FIX-12: applyUpdate triggers reload on subsequent controllerchange even if no initial controller', async function () {
  const messages = [];
  const waiting = { state: 'installed', postMessage: function (msg) { messages.push(msg); } };
  const ctx = loadPwa({ controller: null, waiting: waiting });
  ctx.pwa.init({});
  await Promise.resolve();
  ctx.pwa.applyUpdate();
  assert.equal(messages.length, 1);
  assert.equal(messages[0].type, 'SKIP_WAITING');
  ctx.triggerControllerChange();
  assert.equal(ctx.reloadCalls, 1);
});

test('M-17: applyUpdate reloads immediately when worker is redundant or activated instead of posting SKIP_WAITING', async function () {
  for (const state of ['redundant', 'activated']) {
    const messages = [];
    const waiting = { state: state, postMessage: function (msg) { messages.push(msg); } };
    const ctx = loadPwa({ controller: { state: 'activated' }, waiting: waiting });
    ctx.pwa.init({});
    await Promise.resolve();
    ctx.pwa.applyUpdate();
    assert.equal(messages.length, 0, 'must not post SKIP_WAITING when worker state is ' + state);
    assert.equal(ctx.reloadCalls, 1, 'must reload immediately when worker state is ' + state);
  }
});
