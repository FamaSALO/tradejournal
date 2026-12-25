import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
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

test('H-03: >40 positions skip unchanged closed trades, prioritize open/changed, and synthesize close on 429/budget overflow', async function () {
  const { TJ } = loadTradeJournal();
  const s = TJ.store;
  const account = s.activeAccount();
  const marketId = 'mkt-1';
  const fetchedEventIds = [];

  // Seed 42 already-closed trades + 1 open trade (at the end) + 1 partial trade
  const seededTrades = [];
  for (let i = 0; i < 42; i++) {
    seededTrades.push(s.normalizeTrade({
      id: 't-closed-' + i,
      externalSource: 'upscale',
      externalId: 'pos-closed-' + i,
      date: '2026-04-01',
      symbol: 'BTCUSDT',
      side: 'long',
      entry: 60000,
      qty: 1,
      fees: 10,
      exits: [{ id: 'ex-' + i, qty: 1, price: 60110, date: '2026-04-01', fees: 10 }]
    }));
  }
  seededTrades.push(s.normalizeTrade({
    id: 't-just-closed',
    externalSource: 'upscale',
    externalId: 'pos-just-closed',
    date: '2026-05-01',
    symbol: 'ETHUSDT',
    side: 'long',
    entry: 2000,
    qty: 2,
    fees: 4,
    exits: []
  }));
  account.trades = seededTrades;

  const historyPositions = [];
  for (let i = 0; i < 42; i++) {
    historyPositions.push({
      idx: 'pos-closed-' + i,
      version: 2,
      openedAt: '2026-04-01T10:00:00.000Z',
      lastUpdatedAt: '2026-04-01T12:00:00.000Z',
      closedAt: '2026-04-01T12:00:00.000Z',
      status: 'closed',
      market: marketId,
      direction: 'long',
      size: '0',
      notional: '0',
      fee: '10',
      pnl: '100'
    });
  }
  // New closed positions beyond index 40 if unchanged ones weren't skipped
  historyPositions.push({
    idx: 'pos-new-closed',
    version: 2,
    openedAt: '2026-05-02T10:00:00.000Z',
    lastUpdatedAt: '2026-05-02T11:00:00.000Z',
    closedAt: '2026-05-02T11:00:00.000Z',
    status: 'closed',
    market: marketId,
    direction: 'short',
    size: '1',
    notional: '65000',
    fee: '10',
    pnl: '490'
  });
  // Existing open trade that just closed, hit by 429 error on positionEvents
  historyPositions.push({
    idx: 'pos-just-closed',
    version: 3,
    openedAt: '2026-05-01T10:00:00.000Z',
    lastUpdatedAt: '2026-05-03T12:00:00.000Z',
    closedAt: '2026-05-03T12:00:00.000Z',
    status: 'closed',
    market: 'mkt-eth',
    direction: 'long',
    size: '0',
    notional: '0',
    fee: '10',
    pnl: '390'
  });

  const desktop = {
    isDesktop: true,
    upscaleRequest: async function (tjAccId, req) {
      if (req.kind === 'markets') {
        return [
          { id: marketId, config: { ticker: 'BTC-USDT' } },
          { id: 'mkt-eth', config: { ticker: 'ETH-USDT' } }
        ];
      }
      if (req.kind === 'active') {
        return [{
          idx: 'pos-active-open',
          version: 1,
          openedAt: '2026-05-04T09:00:00.000Z',
          lastUpdatedAt: '2026-05-04T09:00:00.000Z',
          status: 'opened',
          market: marketId,
          direction: 'long',
          size: '0.5',
          notional: '32500',
          fee: '5'
        }];
      }
      if (req.kind === 'history') {
        return { data: historyPositions, totalCount: historyPositions.length };
      }
      if (req.kind === 'positionEvents') {
        fetchedEventIds.push(req.id);
        if (req.id === 'pos-just-closed') {
          throw new Error('HTTP 429 rate limit');
        }
        if (req.id === 'pos-active-open') {
          return [{
            version: 1,
            lastUpdatedAt: '2026-05-04T09:00:00.000Z',
            eventName: 'increasePosition',
            exchangedBase: '0.5',
            exchangedQuote: '32500',
            feeInEvent: '5'
          }];
        }
        if (req.id === 'pos-new-closed') {
          return [
            {
              version: 1,
              lastUpdatedAt: '2026-05-02T10:00:00.000Z',
              eventName: 'increasePosition',
              exchangedBase: '1',
              exchangedQuote: '65000',
              feeInEvent: '5'
            },
            {
              version: 2,
              lastUpdatedAt: '2026-05-02T11:00:00.000Z',
              eventName: 'closePosition',
              exchangedBase: '1',
              exchangedQuote: '64500',
              feeInEvent: '5'
            }
          ];
        }
      }
      return [];
    }
  };

  const res = await TJ.upscale.syncAccount(desktop, s, account.id, 'up-acc-h03');
  assert.equal(res.unchanged, 42, 'all 42 unchanged closed trades must be skipped');
  assert.equal(res.added, 2);
  assert.equal(res.updated, 1);
  assert.deepEqual(
    fetchedEventIds.slice(0, 2),
    ['pos-active-open', 'pos-just-closed'],
    'open and just-closed positions must be prioritized before closed history'
  );
  assert.equal(fetchedEventIds.length, 3, 'unchanged closed positions must not consume event fetches');

  const closedTarget = account.trades.find(function (t) { return t.externalId === 'pos-just-closed'; });
  assert.ok(closedTarget);
  assert.equal(s.tradeStatus(closedTarget), 'closed', 'just-closed trade must close even when events fail with 429');
  assert.equal(closedTarget.qty, 2);
  assert.equal(closedTarget.entry, 2000);
  assert.equal(s.tradePnl(closedTarget), 390);
});

test('H-03: >40 brand-new/changed positions cap event fetches at 40 and reuse existingTrade beyond budget', async function () {
  const { TJ } = loadTradeJournal();
  const s = TJ.store;
  const account = s.activeAccount();
  const fetchedEventIds = [];

  const initialMultiTrade = s.normalizeTrade({
    id: 't-multi-open',
    externalSource: 'upscale',
    externalId: 'pos-existing-open',
    date: '2026-05-01',
    symbol: 'ETHUSDT',
    side: 'long',
    entry: 2000,
    qty: 2,
    entries: [
      { id: 'in-1', qty: 1, price: 1900, date: '2026-05-01' },
      { id: 'in-2', qty: 1, price: 2100, date: '2026-05-01' }
    ],
    fees: 4,
    exits: []
  });
  const beyondBudgetOpen = s.normalizeTrade({
    id: 't-beyond-budget',
    externalSource: 'upscale',
    externalId: 'pos-beyond-budget',
    date: '2026-05-01',
    symbol: 'SOLUSDT',
    side: 'long',
    entry: 150,
    qty: 4,
    fees: 2,
    exits: []
  });
  account.trades = [initialMultiTrade, beyondBudgetOpen];

  // 45 brand-new closed positions (with summary size/notional) + existing open positions closing
  const activePositions = [];
  for (let a = 0; a < 40; a++) {
    activePositions.push({
      idx: 'pos-act-' + a,
      version: 1,
      openedAt: '2026-05-04T08:00:00.000Z',
      lastUpdatedAt: '2026-05-04T08:00:00.000Z',
      status: 'opened',
      market: 'mkt-btc',
      direction: 'long',
      size: '0.1',
      notional: '5000',
      fee: '1'
    });
  }
  const history = [];
  for (let i = 0; i < 5; i++) {
    history.push({
      idx: 'pos-brand-new-' + i,
      version: 2,
      openedAt: '2026-05-01T10:00:00.000Z',
      lastUpdatedAt: new Date(Date.UTC(2026, 4, 2, 0, i)).toISOString(),
      closedAt: new Date(Date.UTC(2026, 4, 2, 0, i)).toISOString(),
      status: 'closed',
      market: 'mkt-btc',
      direction: 'long',
      size: '1',
      notional: '50000',
      fee: '10',
      pnl: '100'
    });
  }
  history.push({
    idx: 'pos-beyond-budget',
    version: 3,
    openedAt: '2026-05-01T10:00:00.000Z',
    lastUpdatedAt: '2026-05-03T12:00:00.000Z',
    closedAt: '2026-05-03T12:00:00.000Z',
    status: 'closed',
    market: 'mkt-sol',
    direction: 'long',
    size: '0',
    notional: '0',
    fee: '6',
    pnl: '194'
  });

  const desktop = {
    isDesktop: true,
    upscaleRequest: async function (tjAccId, req) {
      if (req.kind === 'markets') {
        return [
          { id: 'mkt-btc', config: { ticker: 'BTC-USDT' } },
          { id: 'mkt-eth', config: { ticker: 'ETH-USDT' } },
          { id: 'mkt-sol', config: { ticker: 'SOL-USDT' } }
        ];
      }
      if (req.kind === 'active') return activePositions;
      if (req.kind === 'history') return { data: history, totalCount: history.length };
      if (req.kind === 'positionEvents') {
        fetchedEventIds.push(req.id);
        return [
          { version: 1, lastUpdatedAt: '2026-05-04T08:00:00.000Z', eventName: 'increasePosition', exchangedBase: '0.1', exchangedQuote: '5000', feeInEvent: '1' }
        ];
      }
      return [];
    }
  };

  const res = await TJ.upscale.syncAccount(desktop, s, account.id, 'up-acc-budget');
  assert.equal(fetchedEventIds.length, 40);
  assert.ok(fetchedEventIds.every(function (id) { return id.startsWith('pos-act-'); }), '40 active open positions must consume budget before closed history');
  assert.equal(res.added, 45);
  assert.equal(res.updated, 1);

  const closedBeyondBudget = account.trades.find(function (t) { return t.externalId === 'pos-beyond-budget'; });
  assert.ok(closedBeyondBudget);
  assert.equal(s.tradeStatus(closedBeyondBudget), 'closed', 'existing trade closing past MAX_EVENT_FETCHES must still close via existingTrade fallback');
  assert.equal(closedBeyondBudget.qty, 4);
  assert.equal(closedBeyondBudget.entry, 150);
  assert.equal(s.tradePnl(closedBeyondBudget), 194);

  // Direct test of positionToTradeDraft reusing existingTrade entries when events=[] and size/notional=0
  const liquidatedDraft = TJ.upscale.positionToTradeDraft(
    {
      idx: 'pos-existing-open',
      openedAt: '2026-05-01T10:00:00.000Z',
      closedAt: '2026-05-03T12:00:00.000Z',
      status: 'liquidated',
      market: 'mkt-eth',
      direction: 'long',
      size: '0',
      notional: '0',
      fee: '10',
      pnl: '-210'
    },
    [],
    { 'mkt-eth': { ticker: 'ETHUSDT' } },
    'UTC',
    initialMultiTrade
  );
  assert.ok(liquidatedDraft);
  assert.equal(liquidatedDraft.entries.length, 2);
  assert.equal(liquidatedDraft.qty, 2);
  assert.equal(liquidatedDraft.entry, 2000);
  assert.equal(liquidatedDraft.exits.length, 1);
  assert.equal(liquidatedDraft.exits[0].qty, 2);
  assert.equal(liquidatedDraft.exits[0].price, 1900);
});

test('L-05: roundPrice preserves 1e-9 fp9 precision and avoids safe-integer overflow for large values', function () {
  const { TJ } = loadTradeJournal();
  const marketMap = { m1: { ticker: 'PEPEUSDT' } };
  const draftSmall = TJ.upscale.positionToTradeDraft(
    {
      idx: 'pos-micro',
      openedAt: '2026-05-01T10:00:00.000Z',
      status: 'opened',
      market: 'm1',
      direction: 'long',
      size: '0.000000001',
      notional: '0.000000002',
      fee: '0.000000003'
    },
    [],
    marketMap,
    'UTC'
  );
  assert.ok(draftSmall);
  assert.equal(draftSmall.qty, 1e-9);
  assert.equal(draftSmall.entry, 2);
  assert.equal(draftSmall.fees, 3e-9);

  const draftLarge = TJ.upscale.positionToTradeDraft(
    {
      idx: 'pos-large',
      openedAt: '2026-05-01T10:00:00.000Z',
      status: 'opened',
      market: 'm1',
      direction: 'long',
      size: '1000000',
      notional: '1000000123456.789',
      fee: '0.000000001'
    },
    [],
    marketMap,
    'UTC'
  );
  assert.ok(draftLarge);
  assert.equal(draftLarge.qty, 1000000);
  assert.ok(Math.abs(draftLarge.entry - 1000000.123456789) < 1e-7);
  assert.equal(draftLarge.fees, 1e-9);
});

test('M-16 & L-09: Upscale syncAccount localizes errors and desktop-bridge handles parameterized IPC & cross-realm TypedArrays', async function () {
  const dictOverrides = {
    'Интеграция Upscale доступна только в настольном приложении.': 'Upscale integration is only available in the desktop app.',
    'Счёт TradeJournal не найден.': 'TradeJournal account was not found.',
    'Файл превышает допустимый размер ({max} байт).': 'File exceeds the allowed size ({max} bytes).',
    'Ответ сервера обновлений слишком большой (лимит {max} байт).': 'Update server response is too large (limit {max} bytes).',
    'Сервер обновлений вернул код {status}': 'Update server returned code {status}',
    'Upscale вернул ошибку HTTP {code}.': 'Upscale returned HTTP error {code}.',
    'Не удалось прочитать ключ Upscale:': 'Failed to read Upscale key:',
    'Не удалось прочитать ответ Upscale:': 'Failed to read Upscale response:',
    'Файл не является корректным UTF-8.': 'File is not valid UTF-8.'
  };

  const doc = fakeDocument();
  doc.readyState = 'complete';
  const invokeCalls = [];
  const { TJ, sandbox } = loadTradeJournal(['js/i18n-en.js', 'js/i18n.js', 'js/desktop-bridge.js'], {
    globals: {
      document: doc,
      NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 },
      __TAURI__: {
        core: {
          invoke: async function (cmd, args) {
            invokeCalls.push({ cmd: cmd, args: args });
            if (cmd === 'save_download_begin') return { ok: true, canceled: false, token: 'tok-1', path: '/tmp/out.bin' };
            if (cmd === 'save_download_chunk') return { ok: true };
            if (cmd === 'save_download_finish') return { ok: true, canceled: false, path: '/tmp/out.bin' };
            return null;
          }
        }
      }
    }
  });

  Object.assign(sandbox.TJ_I18N_EN, dictOverrides);
  const realT = TJ.i18n.t;
  TJ.i18n.setLanguage('en');
  // Patch TJ.i18n.t fallback for newly added keys in test sandbox while keeping real dictionary for existing keys
  TJ.i18n.t = function (input) {
    if (Object.prototype.hasOwnProperty.call(dictOverrides, input)) return dictOverrides[input];
    return realT(input);
  };

  await assert.rejects(
    TJ.upscale.syncAccount(null, TJ.store, TJ.store.state.activeAccountId, 'up-1'),
    function (err) {
      assert.equal(err.message, 'Upscale integration is only available in the desktop app.');
      return true;
    }
  );
  await assert.rejects(
    TJ.upscale.syncAccount({ upscaleRequest: async function () { return []; } }, TJ.store, 'missing-acc', 'up-1'),
    function (err) {
      assert.equal(err.message, 'TradeJournal account was not found.');
      return true;
    }
  );

  const bridge = sandbox.tradeJournalDesktop;
  assert.equal(
    bridge.translateMessage('Файл превышает допустимый размер (1048576 байт).'),
    'File exceeds the allowed size (1048576 bytes).'
  );
  assert.equal(
    bridge.translateMessage('Ответ сервера обновлений слишком большой (лимит 65536 байт).'),
    'Update server response is too large (limit 65536 bytes).'
  );
  assert.equal(
    bridge.translateMessage('Сервер обновлений вернул код exit status: 22'),
    'Update server returned code exit status: 22'
  );
  assert.equal(
    bridge.translateMessage('Upscale вернул ошибку HTTP 502.'),
    'Upscale returned HTTP error 502.'
  );
  assert.equal(
    bridge.translateMessage('Не удалось прочитать ключ Upscale: permission denied'),
    'Failed to read Upscale key: permission denied'
  );
  assert.equal(
    bridge.translateMessage('Не удалось прочитать ответ Upscale: timeout'),
    'Failed to read Upscale response: timeout'
  );
  assert.equal(
    bridge.translateMessage('Не удалось прочитать journal.json: Файл не является корректным UTF-8.. Очистка отменена, чтобы не удалить нужные скриншоты.'),
    'Failed to read journal.json: File is not valid UTF-8. Cleanup canceled to avoid deleting needed screenshots.'
  );
  assert.equal(
    bridge.translateMessage('Некорректный формат API-ключа Upscale: ключ должен начинаться с usk_.'),
    'Invalid Upscale API key format: the key must start with usk_.'
  );

  // L-09: cross-realm Uint8Array view in saveDownloadBytesStream
  const foreignBytes = vm.runInNewContext('new Uint8Array([72, 105, 33])');
  assert.equal(foreignBytes instanceof Uint8Array, false);
  assert.equal(vm.runInContext('(function (b) { return b instanceof Uint8Array; })', sandbox)(foreignBytes), false);
  const dlRes = await bridge.saveDownloadBytesStream('test.bin', foreignBytes);
  assert.equal(dlRes.ok, true);
  const chunkCall = invokeCalls.find(function (c) { return c.cmd === 'save_download_chunk'; });
  assert.ok(chunkCall);
  assert.equal(chunkCall.args.chunk, Buffer.from([72, 105, 33]).toString('base64'));
});

test('Upscale sync tags new trades with active propStageId and reconciles balance via adjustment', async function () {
  const { TJ } = loadTradeJournal();
  const s = TJ.store;
  const acc = s.addAccount('Upscale Prop', {
    startBalance: 10000,
    prop: {
      stages: [
        { id: 'up-p1', name: 'Phase 1', targetPct: 10, funded: false },
        { id: 'up-p2', name: 'Phase 2', targetPct: 5, funded: false }
      ],
      currentStageIndex: 0
    }
  });
  const desktop = {
    isDesktop: true,
    upscaleRequest: async function (tjAccId, req) {
      if (req.kind === 'accounts') return [{ accountId: 'up-prop-1', accountBalance: '10450' }];
      if (req.kind === 'markets') return [{ id: 'm1', config: { ticker: 'BTC-USDT' } }];
      if (req.kind === 'active') return [];
      if (req.kind === 'history') {
        return {
          totalCount: 1,
          data: [{
            idx: 'pos-p1',
            version: 1,
            openedAt: '2026-06-01T10:00:00.000Z',
            closedAt: '2026-06-01T12:00:00.000Z',
            status: 'closed',
            market: 'm1',
            direction: 'long',
            size: '1',
            notional: '60000',
            fee: '0',
            pnl: '400'
          }]
        };
      }
      if (req.kind === 'positionEvents') return [];
      return [];
    }
  };
  const r1 = await TJ.upscale.syncAccount(desktop, s, acc.id, 'up-prop-1', { syncBalance: true });
  assert.equal(r1.added, 1);
  assert.equal(acc.trades[0].propStageId, 'up-p1');
  // Nominal startBalance remains 10000; extra +50 goes into balanceAdjustment
  assert.equal(acc.settings.startBalance, 10000);
  assert.equal(s.activePropStage(acc).balanceAdjustment, 50);
  assert.equal(s.balanceAll(), 10450);
});
