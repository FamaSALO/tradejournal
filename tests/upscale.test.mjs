import test from 'node:test';
import assert from 'node:assert/strict';
import { loadTradeJournal } from './helpers/load-tj.mjs';
import { fakeDocument } from './helpers/fake-dom.mjs';

test('IDEA-11: store preserves externalId/externalSource on trades and strips secrets from settings.upscale', function () {
  const { TJ } = loadTradeJournal();
  const s = TJ.store;

  const trade = s.normalizeTrade({
    id: 't-up-1',
    date: '2026-05-01',
    time: '12:30',
    symbol: 'BTCUSDT',
    side: 'long',
    entry: 65000,
    qty: 0.5,
    externalSource: 'upscale',
    externalId: 'pos-uuid-111'
  });
  assert.equal(trade.externalSource, 'upscale');
  assert.equal(trade.externalId, 'pos-uuid-111');

  const plain = s.normalizeTrade({
    id: 't-plain',
    date: '2026-05-01',
    symbol: 'EURUSD',
    side: 'long',
    entry: 1.1,
    qty: 1
  });
  assert.equal(plain.externalId, undefined);
  assert.equal(plain.externalSource, undefined);

  s.state.settings = Object.assign({}, s.state.settings, {
    upscale: {
      accountId: '00000000-0000-4000-8000-000000000001',
      autoSync: true,
      intervalSec: 25,
      apiKey: 'usk_MUST_NEVER_BE_STORED',
      token: 'secret-token'
    }
  });
  const saved = s.state.settings.upscale;
  assert.equal(saved.accountId, '00000000-0000-4000-8000-000000000001');
  assert.equal(saved.autoSync, true);
  assert.equal(saved.intervalSec, 25);
  assert.equal('apiKey' in saved, false);
  assert.equal('token' in saved, false);
  assert.equal(JSON.stringify(s.state).includes('usk_MUST_NEVER_BE_STORED'), false);
});

test('IDEA-11: Upscale active -> partial -> closed sync deduplicates by externalId and preserves manual notes/screenshots', async function () {
  const requests = [];
  const marketId = '11111111-1111-4111-8111-111111111111';
  const accountUuid = '22222222-2222-4222-8222-222222222222';
  const posId = '33333333-3333-4333-8333-333333333333';

  let phase = 'open';
  const desktop = {
    isDesktop: true,
    upscaleRequest: async function (tjAccId, req) {
      requests.push({ tjAccId: tjAccId, kind: req.kind, id: req.id });
      if (req.kind === 'markets') {
        return [{ id: marketId, config: { ticker: 'BTC-USDT', baseAsset: 'BTC', quoteAsset: 'USDT' } }];
      }
      if (req.kind === 'active') {
        if (phase === 'closed') return [];
        return [{
          idx: posId,
          version: phase === 'open' ? 1 : 2,
          openedAt: '2026-05-01T10:00:00.000Z',
          lastUpdatedAt: phase === 'open' ? '2026-05-01T10:00:00.000Z' : '2026-05-01T11:00:00.000Z',
          closedAt: null,
          status: 'opened',
          market: marketId,
          direction: 'long',
          size: phase === 'open' ? '2' : '1',
          notional: phase === 'open' ? '130000' : '65000',
          fee: phase === 'open' ? '10' : '15'
        }];
      }
      if (req.kind === 'history') {
        if (phase !== 'closed') return { data: [], totalCount: 0 };
        return {
          totalCount: 1,
          data: [{
            idx: posId,
            version: 3,
            openedAt: '2026-05-01T10:00:00.000Z',
            lastUpdatedAt: '2026-05-01T12:00:00.000Z',
            closedAt: '2026-05-01T12:00:00.000Z',
            status: 'closed',
            market: marketId,
            direction: 'long',
            size: '0',
            notional: '0',
            fee: '20',
            pnl: '3000'
          }]
        };
      }
      if (req.kind === 'positionEvents') {
        const events = [{
          idx: posId,
          version: 1,
          openedAt: '2026-05-01T10:00:00.000Z',
          lastUpdatedAt: '2026-05-01T10:00:00.000Z',
          eventName: 'increasePosition',
          exchangedBase: '2',
          exchangedQuote: '130000',
          feeInEvent: '10',
          order: { stopTriggerPrice: '63000', takeTriggerPrice: '69000', indexPrice: '65000' }
        }];
        if (phase === 'partial' || phase === 'closed') {
          events.push({
            idx: posId,
            version: 2,
            openedAt: '2026-05-01T10:00:00.000Z',
            lastUpdatedAt: '2026-05-01T11:00:00.000Z',
            eventName: 'closePosition',
            exchangedBase: '1',
            exchangedQuote: '66000',
            feeInEvent: '5',
            order: { indexPrice: '66000' }
          });
        }
        if (phase === 'closed') {
          events.push({
            idx: posId,
            version: 3,
            openedAt: '2026-05-01T10:00:00.000Z',
            lastUpdatedAt: '2026-05-01T12:00:00.000Z',
            closedAt: '2026-05-01T12:00:00.000Z',
            eventName: 'closePosition',
            exchangedBase: '1',
            exchangedQuote: '67000',
            feeInEvent: '5',
            order: { indexPrice: '67000' }
          });
        }
        return events;
      }
      throw new Error('Unexpected request kind: ' + req.kind);
    }
  };

  const { TJ } = loadTradeJournal([], { desktop: desktop });
  assert.ok(TJ.upscale, 'TJ.upscale module must be loaded');
  const s = TJ.store;
  const accId = s.state.activeAccountId;
  s.state.trades = [];

  // 1. Open position creates trade
  const r1 = await TJ.upscale.syncAccount(desktop, s, accId, accountUuid);
  assert.equal(r1.added, 1);
  assert.equal(r1.updated, 0);
  assert.equal(s.state.trades.length, 1);
  const tOpen = s.state.trades[0];
  assert.equal(tOpen.symbol, 'BTCUSDT');
  assert.equal(tOpen.side, 'long');
  assert.equal(tOpen.entry, 65000);
  assert.equal(tOpen.qty, 2);
  assert.equal(tOpen.stop, 63000);
  assert.equal(tOpen.target, 69000);
  assert.equal(tOpen.fees, 10);
  assert.equal(s.tradeStatus(tOpen), 'open');

  // Trader annotates the synced trade manually
  tOpen.setup = 'Breakout';
  tOpen.notes = 'Clean HTF structure';
  tOpen.tags = ['plan'];
  tOpen.emotion = 'calm';
  tOpen.discipline = 5;

  // 2. Re-polling same open position creates zero duplicates and zero unnecessary changes
  const r2 = await TJ.upscale.syncAccount(desktop, s, accId, accountUuid);
  assert.equal(r2.added, 0);
  assert.equal(r2.updated, 0);
  assert.equal(s.state.trades.length, 1);

  // 3. Partial close adds exit 1@66000 and keeps manual annotations
  phase = 'partial';
  const r3 = await TJ.upscale.syncAccount(desktop, s, accId, accountUuid);
  assert.equal(r3.added, 0);
  assert.equal(r3.updated, 1);
  assert.equal(s.state.trades.length, 1);
  const tPartial = s.state.trades[0];
  assert.equal(s.tradeStatus(tPartial), 'partial');
  assert.equal(tPartial.exits.length, 1);
  assert.equal(tPartial.exits[0].qty, 1);
  assert.equal(tPartial.exits[0].price, 66000);
  assert.equal(tPartial.fees, 15);
  assert.equal(tPartial.setup, 'Breakout');
  assert.equal(tPartial.notes, 'Clean HTF structure');
  assert.equal(tPartial.discipline, 5);

  // 4. Full close adds second exit 1@67000 -> total P&L = (1000 + 2000) - 20 = 2980
  phase = 'closed';
  const r4 = await TJ.upscale.syncAccount(desktop, s, accId, accountUuid);
  assert.equal(r4.added, 0);
  assert.equal(r4.updated, 1);
  assert.equal(s.state.trades.length, 1);
  const tClosed = s.state.trades[0];
  assert.equal(s.tradeStatus(tClosed), 'closed');
  assert.equal(tClosed.exits.length, 2);
  assert.equal(tClosed.fees, 20);
  assert.equal(s.tradePnl(tClosed), 2980);
  assert.equal(tClosed.notes, 'Clean HTF structure');

  // Verify only read-only request kinds were ever issued
  const allowedKinds = new Set(['markets', 'active', 'history', 'positionEvents']);
  requests.forEach(function (req) {
    assert.ok(allowedKinds.has(req.kind), 'unexpected kind: ' + req.kind);
  });
});

test('IDEA-11: saveUpscaleKey clears input, never stores raw secret in journal, and deleteActiveAccount wipes OS key', async function () {
  const savedKeys = new Map();
  const deletedAccounts = [];
  const desktop = {
    isDesktop: true,
    save: async function () { return true; },
    upscaleStatus: async function (accId) {
      const k = savedKeys.get(accId);
      return { connected: Boolean(k), maskedKey: k ? 'usk_••••' + k.slice(-4) : null };
    },
    upscaleSaveKey: async function (accId, key) {
      savedKeys.set(accId, key);
      return { connected: true, maskedKey: 'usk_••••' + key.slice(-4) };
    },
    upscaleDeleteKey: async function (accId) {
      savedKeys.delete(accId);
      deletedAccounts.push(accId);
      return { ok: true };
    },
    upscaleRequest: async function (accId, req) {
      if (req.kind === 'accounts') {
        return [{ accountId: '44444444-4444-4444-8444-444444444444', status: 'active', currentPhase: 'Funded', apiTrading: true, accountBalance: '50000' }];
      }
      return [];
    }
  };

  const els = {
    '#upscaleCard': { hidden: true },
    '#upscaleApiKey': { value: 'usk_SecretLiveKey_9876' },
    '#upscaleKeyStatus': { innerHTML: '', textContent: '', classList: { toggle: function () {} } },
    '#upscaleAccountSelect': { innerHTML: '', value: '' },
    '#upscaleAutoSyncToggle': { checked: false, disabled: true },
    '#upscaleIntervalSelect': { value: '20' },
    '#upscaleDisconnectBtn': { disabled: true },
    '#upscaleCheckBtn': { disabled: true },
    '#upscaleSyncNowBtn': { disabled: true },
    '#upscaleSyncStatus': { textContent: '', className: '' },
    '#toasts': { appendChild: function () {} },
    '#confirmModal': { hidden: true, querySelector: function () { return null; }, querySelectorAll: function () { return []; } },
    '#confirmTitle': { textContent: '' },
    '#confirmText': { textContent: '' },
    '#confirmOk': { textContent: '', className: '' },
    '#confirmCancel': { focus: function () {} }
  };

  const fakeDoc = fakeDocument();
  fakeDoc.readyState = 'loading';
  fakeDoc.hidden = false;
  fakeDoc.body = { classList: { add: function () {}, remove: function () {}, toggle: function () {}, contains: function () { return false; } } };
  function makeStub() {
    return {
      hidden: false, value: '', textContent: '', innerHTML: '', className: '', disabled: false, checked: false,
      style: {}, dataset: {},
      classList: { add: function () {}, remove: function () {}, toggle: function () {}, contains: function () { return false; } },
      setAttribute: function () {}, removeAttribute: function () {},
      appendChild: function () {}, remove: function () {}, focus: function () {},
      querySelector: function () { return { addEventListener: function () {}, textContent: '' }; }, querySelectorAll: function () { return []; },
      addEventListener: function () {}
    };
  }
  const stubs = new Map();
  fakeDoc.querySelector = function (sel) {
    if (Object.prototype.hasOwnProperty.call(els, sel)) return els[sel];
    if (!stubs.has(sel)) stubs.set(sel, makeStub());
    return stubs.get(sel);
  };
  fakeDoc.querySelectorAll = function () { return []; };
  fakeDoc.getElementById = function (id) { return fakeDoc.querySelector('#' + id); };
  fakeDoc.createElement = makeStub;

  const { TJ } = loadTradeJournal(['js/charts.js', 'js/app.js'], {
    desktop: desktop,
    globals: { document: fakeDoc }
  });
  TJ.app.state.view = 'settings';

  // Add second account so active account can be deleted
  const acc1 = TJ.store.state.activeAccountId;
  TJ.store.addAccount('Secondary');
  TJ.store.setActiveAccount(acc1);

  const ok = await TJ.app.saveUpscaleKey();
  assert.equal(ok, true);
  assert.equal(els['#upscaleApiKey'].value, '', 'API key input must be cleared immediately');
  assert.match(els['#upscaleKeyStatus'].innerHTML, /usk_••••9876/);
  assert.equal(els['#upscaleKeyStatus'].innerHTML.includes('SecretLiveKey'), false);
  assert.equal(JSON.stringify(TJ.store.state).includes('SecretLiveKey'), false, 'raw key must never enter store.state');

  // Deleting account must wipe OS secret key
  TJ.app.deleteActiveAccount();
  TJ.app.resolveConfirm(true);
  await new Promise(function (resolve) { setTimeout(resolve, 20); });
  assert.ok(deletedAccounts.includes(acc1), 'deleting account must call upscaleDeleteKey');
});

test('Upscale balance reconciliation adjusts startBalance so current balance matches API balance', async function () {
  const { TJ } = loadTradeJournal();
  const s = TJ.store;
  const account = s.activeAccount();
  account.settings.startBalance = 10000;

  // Case 1: No trades -> startBalance becomes exact API balance
  const res1 = TJ.upscale.syncAccountBalance(account, { accountBalance: '50000', currentEquity: '50000' }, s);
  assert.equal(res1.changed, true);
  assert.equal(res1.apiBalance, 50000);
  assert.equal(account.settings.startBalance, 50000);
  assert.equal(s.riskCapital('current'), 50000);

  // Case 2: With realized PnL (+1200) and API balance 51250 (e.g. funding +50) -> startBalance becomes 50050
  account.trades = [
    s.normalizeTrade({
      id: 'up-bal-1',
      date: '2026-06-01',
      symbol: 'BTCUSDT',
      side: 'long',
      entry: 60000,
      qty: 1,
      fees: 0,
      exits: [{ qty: 1, price: 61200, date: '2026-06-01' }]
    })
  ];
  const res2 = TJ.upscale.syncAccountBalance(account, { accountBalance: '51250' }, s);
  assert.equal(res2.changed, true);
  assert.equal(account.settings.startBalance, 50050);
  assert.equal(s.riskCapital('current'), 51250);

  // Case 3: syncAccount reconciles balance automatically when syncBalance is enabled
  const desktop = {
    isDesktop: true,
    upscaleRequest: async function (tjAccId, req) {
      if (req.kind === 'accounts') return [{ accountId: 'up-acc-2', accountBalance: '52000' }];
      if (req.kind === 'markets') return [];
      if (req.kind === 'active') return [];
      if (req.kind === 'history') return { data: [], totalCount: 0 };
      return [];
    }
  };
  const syncRes = await TJ.upscale.syncAccount(desktop, s, account.id, 'up-acc-2', { syncBalance: true });
  assert.equal(syncRes.balanceChanged, true);
  assert.equal(syncRes.changed, true);
  assert.equal(syncRes.apiBalance, 52000);
  assert.equal(s.riskCapital('current'), 52000);
});
