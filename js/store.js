(function () {
  'use strict';
  const NS = window.TJ;
  const U = NS.utils;
  const desktop = window.tradeJournalDesktop || null;

  // The storage key is intentionally kept as v1: existing web journals must be
  // discovered and migrated in place instead of being replaced with demo data.
  const KEY = 'tradejournal.v1';
  const META_KEY = 'tradejournal.meta';
  const SYNC_KEY = 'tradejournal.sync';
  const DRAFT_PREFIX = 'tradejournal.draft.v1.';
  const TAB_ID = U.uid();
  const SCHEMA_VERSION = 4;
  const DEFAULT_ACCOUNT_NAME = 'Основной счёт';
  const MAX_EXITS = 50;
  const MAX_ENTRIES = 50;
  const MAX_FEE_PRESETS = 8;
  const MAX_CHECKLIST = 20;
  const MAX_SCREENSHOTS = 4;
  const MAX_ACCOUNTS = 50;
  const MAX_PROP_STAGES = 10;
  const MAX_ABS_NUM = 1e15;
  const MULTIPLIER_MIN = 0.000000001;
  const MULTIPLIER_MAX = 1000000000;
  const QTY_EPSILON = 1e-9;
  // Desktop exports can embed screenshots up to 7.2M chars (see app.js). Web
  // with IndexedDB raises the limit to 7.5M chars so desktop backups restore
  // cleanly; localStorage-only fallback keeps the conservative 3M limit.
  const MAX_SCREENSHOT_LENGTH_DESKTOP = 8000000;
  const MAX_SCREENSHOT_LENGTH_WEB_IDB = 7500000;
  const MAX_SCREENSHOT_LENGTH_WEB_LS = 3000000;
  function maxScreenshotLength() {
    if (desktop) return MAX_SCREENSHOT_LENGTH_DESKTOP;
    if (getBlobStore()) return MAX_SCREENSHOT_LENGTH_WEB_IDB;
    return MAX_SCREENSHOT_LENGTH_WEB_LS;
  }
  const SAFE_SCREENSHOT_RE = /^data:image\/(?:png|jpe?g|webp);base64,[a-z0-9+/=]+$/i;
  const SAFE_SCREENSHOT_FILE_RE = /^file:screenshots\/([a-z0-9_-]{1,80})\.(?:jpe?g|png|webp)$/i;
  const WINDOWS_RESERVED_NAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
  const IDB_SCREENSHOT_RE = /^idb:screenshots\/[a-z0-9-]{1,80}$/i;
  // Refs used earlier in this session stay protected so that undo can restore
  // a deleted or replaced screenshot. They are collected on the next launch.
  const sessionScreenshotRefs = new Set();
  const MAX_AVATAR_LENGTH = 2000000;
  const SAFE_AVATAR_RE = SAFE_SCREENSHOT_RE;
  const DEFAULT_SETTINGS = {
    currency: '$',
    startBalance: 10000,
    riskPercent: 1,
    riskBase: 'current',
    dailyLossLimit: 3,
    maxTradesPerDay: 3,
    timezone: U.systemTimeZone(),
    sessions: U.normalizeSessions(),
    feePresets: [],
    checklist: []
  };

  let root = blankRoot();
  let loadError = null;
  let pendingMigration = false;
  let idbJournalActive = false;
  let storageRevision = 0;
  let lastSaveConflict = false;
  let webSaveChain = Promise.resolve();
  let syncChannel = null;
  let cacheRevision = 0;
  let storageSizeVersion = 0;
  let cachedTextEncoder = null;
  let dayPnlCache = null;
  let dayIndexCache = null;
  let pnlEventsCache = null;
  let balanceCache = null;
  let storageSizeCache = null;
  let activeAccountCache = null;

  function invalidateCache() {
    cacheRevision++;
    storageSizeVersion++;
    dayPnlCache = null;
    dayIndexCache = null;
    pnlEventsCache = null;
    balanceCache = null;
    storageSizeCache = null;
    activeAccountCache = null;
  }

  function sameTradeList(entry, trades) {
    if (!entry || entry.rev !== cacheRevision || entry.trades !== trades || !Array.isArray(trades)) return false;
    const len = trades.length;
    if (entry.len !== len) return false;
    if (len > 0 && (entry.first !== trades[0] || entry.last !== trades[len - 1])) return false;
    return true;
  }

  const state = {};
  Object.defineProperties(state, {
    version: {
      enumerable: true,
      get: function () { return root.version; }
    },
    profile: {
      enumerable: true,
      get: function () { return root.profile; },
      set: function (value) { root.profile = normalizeProfile(value); storageSizeCache = null; storageSizeVersion++; }
    },
    accounts: {
      enumerable: true,
      get: function () { return root.accounts; },
      set: function (value) { root.accounts = Array.isArray(value) ? value : []; invalidateCache(); }
    },
    activeAccountId: {
      enumerable: true,
      get: function () { return root.activeAccountId; },
      set: function (value) { root.activeAccountId = String(value || ''); invalidateCache(); }
    },
    demo: {
      get: function () { const account = activeAccount(); return !!(account && account.demo); },
      set: function (value) { const account = activeAccount(); if (account) account.demo = !!value; storageSizeCache = null; storageSizeVersion++; }
    },
    settings: {
      get: function () { const account = activeAccount(); return account ? account.settings : DEFAULT_SETTINGS; },
      set: function (value) {
        const account = activeAccount();
        if (!account) return;
        account.settings = normalizeSettings(value);
        retimeAccountTrades(account);
        invalidateCache();
      }
    },
    trades: {
      get: function () { const account = activeAccount(); return account ? account.trades : []; },
      set: function (value) { const account = activeAccount(); if (account) { account.trades = Array.isArray(value) ? value : []; invalidateCache(); } }
    },
    notes: {
      get: function () { const account = activeAccount(); return account ? account.notes : []; },
      set: function (value) { const account = activeAccount(); if (account) { account.notes = Array.isArray(value) ? value : []; storageSizeCache = null; storageSizeVersion++; } }
    }
  });

  function activeAccount() {
    if (!root || !Array.isArray(root.accounts) || !root.accounts.length) return null;
    if (activeAccountCache &&
        activeAccountCache.accounts === root.accounts &&
        activeAccountCache.id === root.activeAccountId &&
        activeAccountCache.len === root.accounts.length) {
      return activeAccountCache.account;
    }
    let account = null;
    for (let i = 0; i < root.accounts.length; i++) {
      if (root.accounts[i].id === root.activeAccountId) {
        account = root.accounts[i];
        break;
      }
    }
    if (!account) {
      account = root.accounts[0];
      root.activeAccountId = account.id;
    }
    activeAccountCache = {
      accounts: root.accounts,
      id: root.activeAccountId,
      len: root.accounts.length,
      account: account
    };
    return account;
  }

  function localizedDefaultName() {
    return NS.i18n && typeof NS.i18n.t === 'function' ? NS.i18n.t(DEFAULT_ACCOUNT_NAME) : DEFAULT_ACCOUNT_NAME;
  }

  function asString(value) {
    return U.asString(value);
  }

  function boundedNum(value) {
    const num = U.parseNum(value);
    if (num === null || !Number.isFinite(num) || Math.abs(num) > MAX_ABS_NUM) return null;
    return num;
  }

  function accountName(value, index) {
    const text = asString(value).trim().slice(0, 40);
    if (text) return text;
    if (index === 0) return localizedDefaultName();
    return (NS.i18n && typeof NS.i18n.t === 'function' ? NS.i18n.t('Счёт') : 'Счёт') + ' ' + (index + 1);
  }

  function normalizePropStage(raw, index, fundedByDefault) {
    raw = raw && typeof raw === 'object' ? raw : {};
    const funded = raw.funded !== undefined ? Boolean(raw.funded) : Boolean(fundedByDefault);
    const rawId = asString(raw.id).trim().slice(0, 40);
    const rawName = asString(raw.name).trim().slice(0, 40);
    const fallbackName = funded ? 'Funded' : (tr('Фаза') + ' ' + (index + 1));
    let targetPct;
    if (raw.targetPct === null || raw.targetPct === undefined || raw.targetPct === '') {
      targetPct = funded ? null : 10;
    } else {
      const parsed = U.parseNum(raw.targetPct);
      if (parsed !== null && Number.isFinite(parsed) && parsed > 0) {
        targetPct = Math.round(U.clamp(parsed, 0.01, 10000) * 100) / 100;
      } else {
        targetPct = funded ? null : 10;
      }
    }
    const rawAdj = boundedNum(raw.balanceAdjustment);
    const balanceAdjustment = rawAdj !== null && Math.abs(rawAdj) >= 0.005
      ? Math.round(rawAdj * 100) / 100
      : 0;
    return {
      id: rawId || U.uid(),
      name: rawName || fallbackName,
      funded: funded,
      targetPct: targetPct,
      startedAt: U.validDateISO(raw.startedAt) || '',
      passedAt: U.validDateISO(raw.passedAt) || '',
      balanceAdjustment: balanceAdjustment,
      status: raw.status === 'passed' ? 'passed' : (raw.status === 'active' ? 'active' : 'pending')
    };
  }

  function normalizePropDrawdownPct(rawVal) {
    if (rawVal === null || rawVal === undefined || rawVal === '') return null;
    const parsed = U.parseNum(rawVal);
    if (parsed === null || !Number.isFinite(parsed) || parsed <= 0) return null;
    return Math.round(U.clamp(parsed, 0.01, 100) * 100) / 100;
  }

  function normalizePropBreach(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const reason = raw.reason === 'daily' ? 'daily' : (raw.reason === 'total' ? 'total' : 'manual');
    return {
      reason: reason,
      date: U.validDateISO(raw.date) || '',
      limitPct: U.parseNum(raw.limitPct),
      actualPct: U.parseNum(raw.actualPct),
      lossAmount: U.parseNum(raw.lossAmount) || 0,
      balance: U.parseNum(raw.balance) || 0,
      stageId: asString(raw.stageId).trim().slice(0, 40),
      stageName: asString(raw.stageName).trim().slice(0, 40),
      at: U.normalizeUtc(raw.at) || ''
    };
  }

  function normalizeProp(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    if (!Array.isArray(raw.stages) || !raw.stages.length) return null;
    const seenIds = new Set();
    const stages = raw.stages.slice(0, MAX_PROP_STAGES).map(function (stage, index) {
      const normalized = normalizePropStage(stage, index, false);
      if (seenIds.has(normalized.id)) normalized.id = U.uid();
      seenIds.add(normalized.id);
      return normalized;
    });
    if (!stages.length) return null;
    const rawIdx = U.parseNum(raw.currentStageIndex);
    const currentStageIndex = rawIdx !== null && Number.isFinite(rawIdx)
      ? U.clamp(Math.floor(rawIdx), 0, stages.length - 1)
      : 0;
    for (let i = 0; i < stages.length; i++) {
      stages[i].status = i < currentStageIndex ? 'passed' : (i === currentStageIndex ? 'active' : 'pending');
    }
    const status = raw.status === 'breached' ? 'breached' : 'active';
    const breach = status === 'breached' ? normalizePropBreach(raw.breach) : null;
    return {
      stages: stages,
      currentStageIndex: currentStageIndex,
      dailyLossLimitPct: normalizePropDrawdownPct(raw.dailyLossLimitPct),
      maxDrawdownPct: normalizePropDrawdownPct(raw.maxDrawdownPct),
      maxDrawdownType: raw.maxDrawdownType === 'trailing' ? 'trailing' : 'static',
      status: status,
      breach: breach
    };
  }

  function createAccount(name, settings, index, prop) {
    const account = {
      id: U.uid(),
      name: accountName(name, index || 0),
      createdAt: new Date().toISOString(),
      demo: false,
      settings: normalizeSettings(settings),
      trades: [],
      notes: []
    };
    const normalizedProp = normalizeProp(prop);
    if (normalizedProp) account.prop = normalizedProp;
    return account;
  }

  function blankRoot() {
    const account = createAccount(localizedDefaultName(), DEFAULT_SETTINGS, 0);
    return {
      version: SCHEMA_VERSION,
      profile: { name: '', avatar: '' },
      activeAccountId: account.id,
      accounts: [account]
    };
  }

  function getJournalStore() {
    if (desktop || !NS.blobStore || typeof NS.blobStore.getJournalStore !== 'function') return null;
    return NS.blobStore.getJournalStore();
  }

  function readLocalJournalRaw() {
    try { return localStorage.getItem(KEY); } catch (err) { return null; }
  }

  function removeLocalJournalRaw() {
    try { localStorage.removeItem(KEY); } catch (err) { /* ignore */ }
  }

  function hasStored() {
    if (desktop) {
      return Promise.resolve().then(function () {
        return desktop.hasData();
      }).catch(function (err) {
        // If the file cannot be checked, report that data may exist so the app
        // does not silently replace it with demo data.
        console.warn('TradeJournal: не удалось проверить файл журнала', err);
        return true;
      });
    }
    if (readLocalJournalRaw() !== null) return Promise.resolve(true);
    const journalStore = getJournalStore();
    if (!journalStore || typeof journalStore.get !== 'function') return Promise.resolve(false);
    return Promise.resolve().then(function () {
      return journalStore.get(KEY);
    }).then(function (raw) {
      return raw !== null && raw !== undefined && raw !== '';
    }).catch(function (err) {
      // If IndexedDB cannot be read, assume data may exist so startup shows
      // the recovery screen instead of overwriting the journal with demo data.
      loadError = err;
      console.warn('TradeJournal: не удалось проверить IndexedDB журнала', err);
      return true;
    });
  }

  function parseTags(value) {
    if (Array.isArray(value)) {
      return value.map(function (tag) { return asString(tag).trim().slice(0, 40); }).filter(Boolean).slice(0, 12);
    }
    if (typeof value === 'string') {
      return value.split(',').map(function (tag) { return tag.trim().slice(0, 40); }).filter(Boolean).slice(0, 12);
    }
    return [];
  }

  function normalizeMultiplier(value) {
    const parsed = U.parseNum(value);
    if (parsed === null || !isFinite(parsed) || parsed <= 0) return 1;
    return U.clamp(parsed, MULTIPLIER_MIN, MULTIPLIER_MAX);
  }

  function normalizeExitDate(value, fallback) {
    return U.validDateISO(value) || fallback;
  }

  function normalizeExit(raw, fallbackDate) {
    if (!raw || typeof raw !== 'object') return null;
    const qty = boundedNum(raw.qty);
    let price = boundedNum(raw.price);
    if (price === null && raw.price === undefined) price = boundedNum(raw.exit);
    if (qty === null || qty <= 0 || price === null) return null;
    const rawId = asString(raw.id).trim().slice(0, 80);
    return {
      id: rawId || U.uid(),
      qty: qty,
      price: price,
      date: normalizeExitDate(raw.date, fallbackDate),
      fees: Math.max(0, boundedNum(raw.fees) || 0)
    };
  }

  function allocateExitFees(exits, totalFees, positionQty) {
    if (!exits.length) return;
    const total = Math.max(0, totalFees || 0);
    const qtySum = exits.reduce(function (sum, exit) { return sum + exit.qty; }, 0);
    if (qtySum <= QTY_EPSILON) {
      exits.forEach(function (exit) { exit.fees = 0; });
      return;
    }
    const quantity = U.parseNum(positionQty);
    const position = quantity !== null && quantity > 0 ? quantity : qtySum;
    const fullyClosed = qtySum >= position - QTY_EPSILON;
    // Over-closing is normalised by the actual exits sum. A partial position
    // keeps the uncharged fee share until another exit is added.
    const denominator = Math.max(position, qtySum);
    let assigned = 0;
    exits.forEach(function (exit, index) {
      if (fullyClosed && index === exits.length - 1) {
        exit.fees = Math.round(Math.max(0, total - assigned) * 1e8) / 1e8;
        return;
      }
      const share = Math.round((total * exit.qty / denominator) * 1e8) / 1e8;
      exit.fees = share;
      assigned += share;
    });
  }

  function sumLegQty(legs) {
    return (legs || []).reduce(function (sum, leg) {
      const qty = U.parseNum(leg && leg.qty);
      return sum + (qty !== null && qty > 0 ? qty : 0);
    }, 0);
  }

  function sumExitQty(exits) {
    return sumLegQty(exits);
  }

  function weightedPriceFromLegs(legs) {
    const list = legs || [];
    let qtySum = 0;
    let value = 0;
    list.forEach(function (leg) {
      const qty = U.parseNum(leg && leg.qty);
      const price = U.parseNum(leg && leg.price);
      if (qty === null || qty <= 0 || price === null) return;
      qtySum += qty;
      value += qty * price;
    });
    return qtySum > QTY_EPSILON ? value / qtySum : null;
  }

  function weightedExitFromExits(exits) {
    return weightedPriceFromLegs(exits);
  }

  function normalizeEntry(raw, fallbackDate) {
    if (!raw || typeof raw !== 'object') return null;
    const qty = boundedNum(raw.qty);
    let price = boundedNum(raw.price);
    if (price === null && raw.price === undefined) price = boundedNum(raw.entry);
    if (qty === null || qty <= 0 || price === null || price <= 0) return null;
    const rawId = asString(raw.id).trim().slice(0, 80);
    return {
      id: rawId || U.uid(),
      qty: qty,
      price: price,
      date: normalizeExitDate(raw.date, fallbackDate)
    };
  }

  function normalizeEntries(raw, trade) {
    const entries = [];
    const seenIds = new Set();
    const source = Array.isArray(raw && raw.entries) ? raw.entries.slice(0, MAX_ENTRIES) : [];
    source.forEach(function (item) {
      const leg = normalizeEntry(item, trade.date);
      if (!leg) return;
      if (seenIds.has(leg.id)) leg.id = U.uid();
      seenIds.add(leg.id);
      entries.push(leg);
    });
    return entries;
  }

  function normalizeExits(raw, trade) {
    const exits = [];
    const seenIds = new Set();
    const source = Array.isArray(raw.exits) ? raw.exits.slice(0, MAX_EXITS) : [];
    source.forEach(function (item) {
      const exit = normalizeExit(item, trade.date);
      if (!exit) return;
      if (seenIds.has(exit.id)) exit.id = U.uid();
      seenIds.add(exit.id);
      exits.push(exit);
    });

    const quantity = U.parseNum(trade && trade.qty !== undefined ? trade.qty : raw.qty);
    if (!exits.length && quantity !== null && quantity > 0) {
      const legacyPrice = U.parseNum(raw.exit);
      if (legacyPrice !== null) {
        exits.push({
          id: U.uid(),
          qty: quantity,
          price: legacyPrice,
          date: trade.date,
          fees: 0
        });
      }
    }

    const explicitFeeSum = exits.reduce(function (sum, exit) { return sum + exit.fees; }, 0);
    const hasExplicitFees = exits.some(function (exit) { return exit.fees > 0; });
    const preserveFees = !!(trade && trade.preserveExitFees) ||
      (hasExplicitFees && Math.abs(explicitFeeSum - Math.max(0, (trade && trade.fees) || 0)) <= 1e-6);
    if (!preserveFees) {
      allocateExitFees(exits, trade.fees, trade.qty);
    }
    return exits;
  }

  function normalizeTrade(raw, options) {
    if (!raw || typeof raw !== 'object') return null;
    options = options || {};
    const rawZone = typeof options.timeZone === 'string' ? options.timeZone.trim() : '';
    const timeZone = U.validTimeZone(rawZone) ? rawZone : U.systemTimeZone();
    const rawDate = U.validDateISO(raw.date);
    const rawTime = U.validTimeHM(raw.time);
    let timeUtc = U.normalizeUtc(raw.timeUtc);
    let date = rawDate;
    let time = rawTime;

    if (timeUtc) {
      const zoned = U.utcToZoned(timeUtc, timeZone);
      if (zoned) {
        date = zoned.date;
        time = zoned.time;
      } else {
        timeUtc = null;
      }
    }

    if (!date) {
      // A broken date is data loss on import, so strict mode drops the trade
      // instead of silently moving it to today.
      if (options.strictDate) return null;
      date = U.todayISO(timeZone);
    }
    if (!timeUtc && date && time) timeUtc = U.zonedToUtc(date, time, timeZone);

    const symbol = asString(raw.symbol).trim().toUpperCase().slice(0, 40);
    if (!symbol) return null;
    const side = raw.side === 'short' ? 'short' : 'long';
    const discipline = U.clamp(Math.round(U.parseNum(raw.discipline) || 0), 0, 5);
    const screenshots = normalizeScreenshots(raw);
    const shot = screenshots.length ? screenshots[0].src : '';
    const entries = normalizeEntries(raw, { date: date });
    const rawEntry = U.parseNum(raw.entry);
    const entryPrice = entries.length ? weightedPriceFromLegs(entries) : boundedNum(raw.entry);
    if (entries.length === 0 && raw.entry !== undefined && raw.entry !== null && raw.entry !== '') {
      if (rawEntry === null || entryPrice === null || entryPrice < 0) return null;
    } else if (entryPrice !== null && entryPrice < 0) {
      return null;
    }
    const rawQty = U.parseNum(raw.qty);
    const qty = entries.length ? sumLegQty(entries) : boundedNum(raw.qty);
    if (entries.length === 0 && raw.qty !== undefined && raw.qty !== null && raw.qty !== '') {
      if (rawQty === null || qty === null || qty <= 0) return null;
    } else if (qty !== null && qty <= 0) {
      return null;
    }
    const feesOmitted = raw.fees === undefined || raw.fees === null || raw.fees === '';
    let fees = feesOmitted ? null : boundedNum(raw.fees);
    const multiplier = normalizeMultiplier(raw.multiplier);
    const exits = normalizeExits(raw, {
      date: date,
      qty: qty,
      fees: fees === null ? 0 : Math.max(0, fees),
      preserveExitFees: fees === null
    });
    if (fees === null) {
      fees = exits.reduce(function (sum, exit) { return sum + exit.fees; }, 0);
    }
    fees = Math.max(0, fees || 0);
    const fullyClosed = qty !== null && qty > 0 && sumExitQty(exits) >= qty - QTY_EPSILON;
    // A malformed legacy trade may have an exit price but no quantity. Keep the
    // original exit value instead of dropping data that cannot become a canonical exit.
    const legacyExit = boundedNum(raw.exit);
    const keepLegacyExit = !exits.length && legacyExit !== null && (qty === null || qty <= 0);
    const rawId = asString(raw.id).trim().slice(0, 80);
    const stopVal = boundedNum(raw.stop);
    const currentStopVal = boundedNum(raw.currentStop);
    const targetVal = boundedNum(raw.target);
    const externalSource = asString(raw.externalSource).trim().slice(0, 32);
    const externalId = asString(raw.externalId).trim().slice(0, 80);
    const propStageId = asString(raw.propStageId).trim().slice(0, 40);
    const normalized = {
      id: rawId || U.uid(),
      date: date,
      time: time,
      timeUtc: timeUtc,
      symbol: symbol,
      side: side,
      entry: entryPrice,
      exit: fullyClosed ? weightedExitFromExits(exits) : (keepLegacyExit ? legacyExit : null),
      stop: stopVal !== null && stopVal >= 0 ? stopVal : null,
      currentStop: currentStopVal !== null && currentStopVal >= 0 ? currentStopVal : null,
      target: targetVal !== null && targetVal >= 0 ? targetVal : null,
      qty: qty,
      multiplier: multiplier,
      fees: fees,
      entries: entries,
      exits: exits,
      setup: asString(raw.setup).trim().slice(0, 80),
      emotion: asString(raw.emotion).trim().slice(0, 40),
      discipline: discipline,
      tags: parseTags(raw.tags),
      notes: asString(raw.notes).slice(0, 20000),
      checklist: normalizeTradeChecklist(raw.checklist),
      screenshot: shot,
      screenshots: screenshots
    };
    if (externalSource) normalized.externalSource = externalSource;
    if (externalId) normalized.externalId = externalId;
    if (propStageId) normalized.propStageId = propStageId;
    return normalized;
  }

  function normalizeTradeChecklist(raw) {
    const out = [];
    (Array.isArray(raw) ? raw : []).forEach(function (item) {
      if (out.length >= MAX_CHECKLIST) return;
      if (typeof item === 'string') {
        const text = item.trim().slice(0, 120);
        if (text) out.push({ text: text, done: false });
        return;
      }
      if (item && typeof item === 'object') {
        const text = asString(item.text).trim().slice(0, 120);
        if (text) out.push({ text: text, done: !!item.done });
      }
    });
    return out;
  }

  function normalizeChecklistRules(raw) {
    const out = [];
    const seen = new Set();
    (Array.isArray(raw) ? raw : []).forEach(function (item) {
      if (out.length >= MAX_CHECKLIST) return;
      const text = asString(item).trim().slice(0, 120);
      if (!text) return;
      const key = text.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      out.push(text);
    });
    return out;
  }

  function isAllowedScreenshotRef(value) {
    if (typeof value !== 'string' || !value) return false;
    const fileMatch = SAFE_SCREENSHOT_FILE_RE.exec(value);
    if (fileMatch) return !WINDOWS_RESERVED_NAME_RE.test(fileMatch[1]);
    if (!desktop && IDB_SCREENSHOT_RE.test(value)) return true;
    return value.length <= maxScreenshotLength() && SAFE_SCREENSHOT_RE.test(value);
  }

  function rawScreenshotList(rawTrade) {
    const seen = new Set();
    const list = [];
    const items = Array.isArray(rawTrade && rawTrade.screenshots) ? rawTrade.screenshots : [];
    items.forEach(function (item) {
      if (typeof item === 'string') {
        if (item && !seen.has(item)) {
          seen.add(item);
          list.push({ src: item, label: '' });
        }
        return;
      }
      if (item && typeof item === 'object') {
        const src = typeof item.src === 'string' ? item.src : '';
        if (src && !seen.has(src)) {
          seen.add(src);
          list.push({ src: src, label: asString(item.label).trim().slice(0, 32) });
        }
      }
    });
    const legacy = rawTrade && typeof rawTrade.screenshot === 'string' ? rawTrade.screenshot : '';
    if (legacy && !items.length && !seen.has(legacy)) {
      list.push({ src: legacy, label: '' });
    }
    return list;
  }

  function normalizeScreenshots(rawTrade) {
    const out = [];
    rawScreenshotList(rawTrade).forEach(function (item) {
      if (out.length >= MAX_SCREENSHOTS) return;
      if (isAllowedScreenshotRef(item.src)) {
        out.push({ src: item.src, label: item.label });
      }
    });
    return out;
  }

  function tradeScreenshots(trade) {
    if (!trade || typeof trade !== 'object') return [];
    return normalizeScreenshots(trade);
  }

  function normalizeNote(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const date = U.validDateISO(raw.date) || U.todayISO();
    const text = asString(raw.text).trim().slice(0, 50000);
    if (!text) return null;
    const rawMood = asString(raw.mood);
    const mood = Object.prototype.hasOwnProperty.call(NS.MOODS, rawMood) ? rawMood : 'neutral';
    const rawId = asString(raw.id).trim().slice(0, 80);
    const rawCreated = asString(raw.createdAt).trim();
    return {
      id: rawId || U.uid(),
      date: date,
      mood: mood,
      title: asString(raw.title).trim().slice(0, 120),
      text: text,
      tags: parseTags(raw.tags),
      createdAt: rawCreated || new Date().toISOString()
    };
  }

  function retimeAccountTrades(account) {
    if (!account || !account.settings || !Array.isArray(account.trades)) return;
    const timeZone = account.settings.timezone;
    account.trades.forEach(function (trade) {
      if (!trade || !trade.timeUtc) return;
      const oldDate = trade.date;
      const zoned = U.utcToZoned(trade.timeUtc, timeZone);
      if (!zoned) return;
      trade.date = zoned.date;
      trade.time = zoned.time;
      if (oldDate && zoned.date !== oldDate) {
        if (Array.isArray(trade.entries)) {
          trade.entries.forEach(function (leg) {
            if (leg && leg.date === oldDate) leg.date = zoned.date;
          });
        }
        if (Array.isArray(trade.exits)) {
          trade.exits.forEach(function (exit) {
            if (exit && (exit.date === oldDate || (exit.date && exit.date < zoned.date))) {
              exit.date = zoned.date;
            }
          });
        }
      }
    });
  }

  function normalizeFeePresets(rawList) {
    const out = [];
    const seen = new Set();
    (Array.isArray(rawList) ? rawList : []).forEach(function (val) {
      if (out.length >= MAX_FEE_PRESETS) return;
      const num = U.parseNum(val);
      if (num === null || !isFinite(num) || num <= 0) return;
      const key = String(Math.round(num * 1e6) / 1e6);
      if (seen.has(key)) return;
      seen.add(key);
      out.push(Math.round(num * 1e6) / 1e6);
    });
    return out;
  }

  function normalizeUpscaleSettings(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    // Strict whitelist: API keys and tokens must NEVER be persisted in journal settings.
    const accountId = asString(raw.accountId).trim().slice(0, 80);
    const intervalRaw = U.parseNum(raw.intervalSec);
    const intervalSec = intervalRaw !== null ? U.clamp(Math.round(intervalRaw), 15, 60) : 20;
    const lastSyncAt = U.normalizeUtc(raw.lastSyncAt) || '';
    if (!accountId && !raw.autoSync && !lastSyncAt) return null;
    return {
      accountId: accountId,
      autoSync: Boolean(raw.autoSync),
      intervalSec: intervalSec,
      lastSyncAt: lastSyncAt
    };
  }

  function normalizeSettings(raw) {
    raw = raw && typeof raw === 'object' ? raw : {};
    const currency = asString(raw.currency).trim().slice(0, 3);
    const startBalance = boundedNum(raw.startBalance);
    const risk = U.parseNum(raw.riskPercent);
    const daily = U.parseNum(raw.dailyLossLimit);
    const maxTrades = U.parseNum(raw.maxTradesPerDay);
    const rawTimezone = typeof raw.timezone === 'string' ? raw.timezone.trim() : '';
    const settings = {
      currency: currency || '$',
      startBalance: startBalance !== null && startBalance >= 0 ? startBalance : 10000,
      riskPercent: risk !== null && risk >= 0 ? U.clamp(risk, 0, 100) : 1,
      riskBase: raw.riskBase === 'initial' ? 'initial' : 'current',
      dailyLossLimit: daily !== null && daily >= 0 ? U.clamp(daily, 0, 100) : 3,
      maxTradesPerDay: maxTrades !== null && maxTrades >= 0 ? U.clamp(Math.round(maxTrades), 0, 100) : 3,
      timezone: U.validTimeZone(rawTimezone) ? rawTimezone : U.systemTimeZone(),
      sessions: U.normalizeSessions(raw.sessions),
      feePresets: normalizeFeePresets(raw.feePresets),
      checklist: normalizeChecklistRules(raw.checklist)
    };
    const rawBalAdj = boundedNum(raw.balanceAdjustment);
    if (rawBalAdj !== null && Math.abs(rawBalAdj) >= 0.005) {
      settings.balanceAdjustment = Math.round(rawBalAdj * 100) / 100;
    }
    const upscale = normalizeUpscaleSettings(raw.upscale);
    if (upscale) settings.upscale = upscale;
    return settings;
  }

  function normalizeProfile(raw, legacyName) {
    raw = raw && typeof raw === 'object' ? raw : {};
    const name = asString(raw.name !== undefined ? raw.name : legacyName).trim().slice(0, 40);
    let avatar = typeof raw.avatar === 'string' ? raw.avatar : '';
    if (avatar && (avatar.length > MAX_AVATAR_LENGTH || !SAFE_AVATAR_RE.test(avatar))) avatar = '';
    return { name: name, avatar: avatar };
  }

  function normalizeAccount(raw, index, legacy, options) {
    raw = raw || {};
    legacy = legacy || {};
    const settingsSource = raw.settings !== undefined ? raw.settings : legacy.settings;
    const tradesSource = raw.trades !== undefined ? raw.trades : legacy.trades;
    const notesSource = raw.notes !== undefined ? raw.notes : legacy.notes;
    const settings = normalizeSettings(settingsSource);
    const tradeOptions = {
      timeZone: settings.timezone,
      strictDate: !!(options && options.strictDate)
    };

    const seenTradeIds = new Set();
    const trades = (Array.isArray(tradesSource) ? tradesSource : []).map(function (rawTrade) {
      return normalizeTrade(rawTrade, tradeOptions);
    }).filter(Boolean).map(function (trade) {
      if (seenTradeIds.has(trade.id)) trade.id = U.uid();
      seenTradeIds.add(trade.id);
      return trade;
    });

    const seenNoteIds = new Set();
    const notes = (Array.isArray(notesSource) ? notesSource : []).map(normalizeNote).filter(Boolean).map(function (note) {
      if (seenNoteIds.has(note.id)) note.id = U.uid();
      seenNoteIds.add(note.id);
      return note;
    });

    const rawId = asString(raw.id).trim().slice(0, 80);
    const rawCreated = asString(raw.createdAt).trim();
    const account = {
      id: rawId || U.uid(),
      name: accountName(raw.name, index),
      createdAt: rawCreated || new Date().toISOString(),
      demo: raw.demo !== undefined ? !!raw.demo : !!legacy.demo,
      settings: settings,
      trades: trades,
      notes: notes
    };
    const prop = normalizeProp(raw.prop);
    if (prop) account.prop = prop;
    return account;
  }

  function isJournalData(raw) {
    return !!raw && typeof raw === 'object' && !Array.isArray(raw)
      && (Array.isArray(raw.accounts) || (Array.isArray(raw.trades) && Array.isArray(raw.notes)));
  }

  function analyzeImport(raw) {
    const stats = {
      accounts: 0,
      trades: 0,
      tradesAccepted: 0,
      notes: 0,
      notesAccepted: 0,
      screenshots: 0,
      screenshotsAccepted: 0,
      screenshotsDropped: 0,
      screenshotsTooLarge: 0,
      screenshotsInvalid: 0,
      fileScreenshots: 0,
      idbScreenshots: 0,
      invalidDates: 0,
      missingSymbols: 0,
      tradesDropped: 0,
      notesDropped: 0,
      closedTrades: 0,
      partialTrades: 0,
      openTrades: 0,
      exitRecords: 0,
      multiplierTrades: 0,
      invalidExits: 0
    };
    if (!isJournalData(raw)) return stats;

    const accounts = Array.isArray(raw.accounts)
      ? raw.accounts.slice(0, MAX_ACCOUNTS)
      : [{ trades: raw.trades, notes: raw.notes }];

    accounts.forEach(function (account) {
      stats.accounts++;
      const settings = normalizeSettings(
        account && account.settings !== undefined ? account.settings : raw.settings
      );
      const trades = account && Array.isArray(account.trades) ? account.trades : [];
      trades.forEach(function (trade) {
        if (!trade || typeof trade !== 'object') return;
        stats.trades++;
        const symbol = asString(trade.symbol).trim();
        const hasDate = !!U.validDateISO(trade.date);
        const hasUtc = !!U.normalizeUtc(trade.timeUtc);
        if (!symbol) stats.missingSymbols++;
        else if (!hasDate && !hasUtc) stats.invalidDates++;

        const normalized = normalizeTrade(trade, {
          timeZone: settings.timezone,
          strictDate: true
        });
        if (!normalized) return;
        stats.tradesAccepted++;
        stats.exitRecords += normalized.exits.length;
        if (normalized.multiplier !== 1) stats.multiplierTrades++;
        if (isClosed(normalized)) stats.closedTrades++;
        else if (isPartial(normalized)) stats.partialTrades++;
        else stats.openTrades++;

        const rawExits = Array.isArray(trade.exits) ? trade.exits : [];
        if (rawExits.length) {
          const validExits = rawExits.filter(function (exit) {
            return !!normalizeExit(exit, normalized.date);
          }).length;
          stats.invalidExits += Math.max(0, rawExits.length - validExits);
        }

        const rawShots = rawScreenshotList(trade);
        const limitedShots = rawShots.slice(0, MAX_SCREENSHOTS);
        const excessShots = Math.max(0, rawShots.length - limitedShots.length);
        if (excessShots) {
          stats.screenshots += excessShots;
          stats.screenshotsDropped += excessShots;
        }
        const shotLimit = maxScreenshotLength();
        limitedShots.forEach(function (item) {
          const shot = item.src;
          stats.screenshots++;
          const fileMatch = SAFE_SCREENSHOT_FILE_RE.exec(shot);
          if (fileMatch && !WINDOWS_RESERVED_NAME_RE.test(fileMatch[1])) {
            stats.fileScreenshots++;
            stats.screenshotsAccepted++;
          } else if (!desktop && IDB_SCREENSHOT_RE.test(shot)) {
            stats.idbScreenshots++;
            stats.screenshotsAccepted++;
          } else if (shot.length <= shotLimit && SAFE_SCREENSHOT_RE.test(shot)) {
            stats.screenshotsAccepted++;
          } else {
            stats.screenshotsDropped++;
            if (shot.length > shotLimit) stats.screenshotsTooLarge++;
            else stats.screenshotsInvalid++;
          }
        });
      });

      const notes = account && Array.isArray(account.notes) ? account.notes : [];
      notes.forEach(function (note) {
        if (!note || typeof note !== 'object') return;
        stats.notes++;
        if (normalizeNote(note)) stats.notesAccepted++;
      });
    });

    stats.tradesDropped = stats.trades - stats.tradesAccepted;
    stats.notesDropped = stats.notes - stats.notesAccepted;
    return stats;
  }

  function normalizeData(raw, options) {
    raw = raw || {};
    const isV2 = Array.isArray(raw.accounts);
    let accounts;

    if (isV2) {
      accounts = raw.accounts.slice(0, MAX_ACCOUNTS).map(function (account, index) {
        return normalizeAccount(account, index, null, options);
      });
    } else {
      accounts = [normalizeAccount({}, 0, {
        settings: raw.settings,
        trades: raw.trades,
        notes: raw.notes,
        demo: raw.demo
      }, options)];
    }

    if (!accounts.length) {
      accounts = [createAccount(localizedDefaultName(), raw.settings, 0)];
    }

    const seenAccountIds = new Set();
    accounts.forEach(function (account) {
      if (seenAccountIds.has(account.id)) account.id = U.uid();
      seenAccountIds.add(account.id);
    });

    const profile = normalizeProfile(raw.profile, raw.settings && raw.settings.name);
    let activeAccountId = asString(raw.activeAccountId).trim();
    if (!accounts.some(function (account) { return account.id === activeAccountId; })) {
      activeAccountId = accounts[0].id;
    }

    return {
      version: SCHEMA_VERSION,
      profile: profile,
      activeAccountId: activeAccountId,
      accounts: accounts
    };
  }

  function snapshotRevision(parsed) {
    if (!parsed || typeof parsed !== 'object') return 0;
    const rev = parsed.revision;
    return Number.isInteger(rev) && rev >= 0 ? rev : 0;
  }

  function snapshotSavedAt(parsed) {
    if (!parsed || typeof parsed !== 'object' || typeof parsed.savedAt !== 'string') return 0;
    const ts = Date.parse(parsed.savedAt);
    return Number.isFinite(ts) ? ts : 0;
  }

  function parseJournalCandidate(raw) {
    if (raw === null || raw === undefined || raw === '') return null;
    try {
      const parsed = JSON.parse(raw);
      if (!isJournalData(parsed)) throw new Error('Неожиданная структура журнала');
      return {
        raw: raw,
        parsed: parsed,
        revision: snapshotRevision(parsed),
        savedAt: snapshotSavedAt(parsed),
        error: null
      };
    } catch (err) {
      return { raw: raw, parsed: null, revision: 0, savedAt: 0, error: err };
    }
  }

  function isFresherCandidate(candidate, baseline) {
    if (candidate.revision !== baseline.revision) return candidate.revision > baseline.revision;
    return candidate.savedAt > baseline.savedAt;
  }

  async function load() {
    if (desktop) {
      try {
        const raw = await desktop.load();
        if (raw === null || raw === undefined) return false;
        const parsed = JSON.parse(raw);
        if (!isJournalData(parsed)) throw new Error('Неожиданная структура журнала');
        root = normalizeData(parsed);
        storageRevision = snapshotRevision(parsed);
        invalidateCache();
        pendingMigration = !(parsed.version === SCHEMA_VERSION && Array.isArray(parsed.accounts));
        loadError = null;
        return true;
      } catch (err) {
        loadError = err;
        console.warn('TradeJournal: не удалось прочитать данные', err);
        return false;
      }
    }

    const journalStore = getJournalStore();
    let idbRaw = null;
    let idbReadError = null;
    if (journalStore && typeof journalStore.get === 'function') {
      try {
        const stored = await journalStore.get(KEY);
        if (stored !== null && stored !== undefined && stored !== '') {
          idbRaw = stored;
        }
      } catch (err) {
        idbReadError = err;
        console.warn('TradeJournal: не удалось прочитать журнал из IndexedDB', err);
      }
    }
    const localRaw = readLocalJournalRaw();
    if (idbRaw === null && localRaw === null) {
      idbJournalActive = false;
      if (idbReadError) loadError = idbReadError;
      return false;
    }

    const idbCand = parseJournalCandidate(idbRaw);
    const localCand = parseJournalCandidate(localRaw);
    let winner;
    let fromLocal = false;
    if (idbCand && !idbCand.error && localCand && !localCand.error) {
      if (isFresherCandidate(localCand, idbCand)) {
        winner = localCand;
        fromLocal = true;
      } else {
        winner = idbCand;
      }
    } else if (idbCand && !idbCand.error) {
      winner = idbCand;
    } else if (localCand && !localCand.error) {
      winner = localCand;
      fromLocal = true;
    } else {
      loadError = (localCand && localCand.error) || (idbCand && idbCand.error) || idbReadError || new Error('Не удалось прочитать данные');
      idbJournalActive = false;
      console.warn('TradeJournal: не удалось прочитать данные', loadError);
      return false;
    }

    root = normalizeData(winner.parsed);
    storageRevision = winner.revision;
    lastSaveConflict = false;
    invalidateCache();
    pendingMigration = !(winner.parsed.version === SCHEMA_VERSION && Array.isArray(winner.parsed.accounts));
    loadError = null;
    idbJournalActive = !fromLocal;

    if (fromLocal && journalStore && typeof journalStore.put === 'function') {
      try {
        await journalStore.put(KEY, winner.raw);
        const verified = await journalStore.get(KEY);
        if (verified === winner.raw) {
          removeLocalJournalRaw();
          idbJournalActive = true;
          requestPersistentStorageOnce();
        }
      } catch (err) {
        console.warn('TradeJournal: не удалось перенести журнал в IndexedDB', err);
      }
    } else if (!fromLocal && localCand && !localCand.error) {
      removeLocalJournalRaw();
    }
    return true;
  }

  async function getRaw() {
    if (desktop) {
      try { return await desktop.load(); } catch (err) { return null; }
    }
    const journalStore = getJournalStore();
    let idbRaw = null;
    if (journalStore && typeof journalStore.get === 'function') {
      try {
        const raw = await journalStore.get(KEY);
        if (raw !== null && raw !== undefined && raw !== '') idbRaw = raw;
      } catch (err) { /* ignore */ }
    }
    const localRaw = readLocalJournalRaw();
    if (idbRaw && localRaw) {
      const idbCand = parseJournalCandidate(idbRaw);
      const localCand = parseJournalCandidate(localRaw);
      if (idbCand && !idbCand.error && localCand && !localCand.error && isFresherCandidate(localCand, idbCand)) {
        return localRaw;
      }
      return idbRaw;
    }
    return idbRaw !== null ? idbRaw : localRaw;
  }

  function getSyncChannel() {
    if (desktop || syncChannel) return syncChannel;
    if (typeof BroadcastChannel !== 'function') return null;
    try {
      syncChannel = new BroadcastChannel('tradejournal-sync');
    } catch (err) {
      syncChannel = null;
    }
    return syncChannel;
  }

  function broadcastSync(type, revision) {
    if (desktop) return;
    const payload = { type: type, rev: revision, tabId: TAB_ID, ts: Date.now() };
    try {
      localStorage.setItem(SYNC_KEY, JSON.stringify(payload));
    } catch (err) { /* ignore */ }
    const ch = getSyncChannel();
    if (ch) {
      try { ch.postMessage(payload); } catch (err) { /* ignore */ }
    }
  }

  function withStorageLock(task) {
    if (typeof navigator !== 'undefined' && navigator.locks && typeof navigator.locks.request === 'function') {
      return navigator.locks.request('tradejournal-storage', task);
    }
    return Promise.resolve().then(task);
  }

  async function readStoredRevision() {
    const journalStore = getJournalStore();
    let idbRaw = null;
    if (journalStore && typeof journalStore.get === 'function') {
      try {
        const stored = await journalStore.get(KEY);
        if (stored !== null && stored !== undefined && stored !== '') idbRaw = stored;
      } catch (err) { /* ignore */ }
    }
    const localRaw = readLocalJournalRaw();
    const idbCand = parseJournalCandidate(idbRaw);
    const localCand = parseJournalCandidate(localRaw);
    let rev = 0;
    if (idbCand && !idbCand.error && idbCand.revision > rev) rev = idbCand.revision;
    if (localCand && !localCand.error && localCand.revision > rev) rev = localCand.revision;
    return rev;
  }

  function enqueueWebWrite(task) {
    const run = webSaveChain.then(task, task);
    webSaveChain = run.then(function () {}, function () {});
    return run;
  }

  async function clearRaw() {
    if (desktop) {
      try {
        await desktop.clear();
        storageRevision = 0;
        lastSaveConflict = false;
        return true;
      } catch (err) {
        return false;
      }
    }
    return enqueueWebWrite(function () {
      return withStorageLock(async function () {
        let cleared = true;
        const journalStore = getJournalStore();
        if (journalStore && typeof journalStore.remove === 'function') {
          try { await journalStore.remove(KEY); } catch (err) { cleared = false; }
        }
        try { localStorage.removeItem(KEY); } catch (err) { cleared = false; }
        idbJournalActive = false;
        if (cleared) {
          storageRevision = 0;
          lastSaveConflict = false;
          broadcastSync('cleared', 0);
        }
        return cleared;
      });
    });
  }

  function utf8ByteLength(str) {
    if (typeof TextEncoder === 'function') {
      try {
        if (!cachedTextEncoder) cachedTextEncoder = new TextEncoder();
        return cachedTextEncoder.encode(str).byteLength;
      } catch (err) { /* ignore */ }
    }
    if (typeof Blob === 'function') {
      try { return new Blob([str]).size; } catch (err) { /* ignore */ }
    }
    return null;
  }

  async function save(options) {
    const opts = options && typeof options === 'object' ? options : {};
    if (!opts.keepCache) invalidateCache();
    else {
      storageSizeCache = null;
      storageSizeVersion++;
    }
    const sizeVer = storageSizeVersion;
    const sizeRev = cacheRevision;
    lastSaveConflict = false;
    if (desktop) {
      const raw = JSON.stringify(root);
      try {
        await desktop.save(raw);
        if (storageSizeVersion === sizeVer) {
          const savedSize = utf8ByteLength(raw);
          if (savedSize !== null) storageSizeCache = { rev: sizeRev, size: savedSize };
        }
        pendingMigration = false;
        return true;
      } catch (err) {
        console.warn('TradeJournal: не удалось сохранить данные', err);
        return false;
      }
    }
    // Serialize once synchronously without a JSON.parse(JSON.stringify(root)) deep clone,
    // keeping revision/savedAt at the top level once the storage lock assigns nextRevision.
    const bodyObj = Object.assign({}, root);
    delete bodyObj.revision;
    delete bodyObj.savedAt;
    const bodyRaw = JSON.stringify(bodyObj);
    const hasBodyFields = bodyRaw.length > 2;
    return enqueueWebWrite(function () {
      return withStorageLock(async function () {
        const storedRev = await readStoredRevision();
        if (storedRev !== storageRevision) {
          lastSaveConflict = true;
          console.warn('TradeJournal: конфликт ревизии — данные изменены в другой вкладке');
          return false;
        }
        const nextRevision = storageRevision + 1;
        const savedAt = new Date().toISOString();
        const header = '{"revision":' + nextRevision + ',"savedAt":' + JSON.stringify(savedAt);
        const raw = hasBodyFields ? header + ',' + bodyRaw.slice(1) : header + '}';
        const journalStore = getJournalStore();
        if (journalStore && typeof journalStore.put === 'function' && typeof journalStore.get === 'function') {
          try {
            await journalStore.put(KEY, raw);
            const verified = await journalStore.get(KEY);
            if (verified !== raw) throw new Error('Round-trip check failed');
            removeLocalJournalRaw();
            storageRevision = nextRevision;
            idbJournalActive = true;
            pendingMigration = false;
            if (storageSizeVersion === sizeVer) {
              const savedSize = utf8ByteLength(bodyRaw);
              if (savedSize !== null) storageSizeCache = { rev: sizeRev, size: savedSize };
            }
            broadcastSync('saved', nextRevision);
            requestPersistentStorageOnce();
            if (!opts.skipGc) {
              try { await gcScreenshots(); } catch (err) { /* ignore */ }
            }
            return true;
          } catch (err) {
            console.warn('TradeJournal: не удалось сохранить журнал в IndexedDB, пробуем localStorage', err);
          }
        }
        try {
          localStorage.setItem(KEY, raw);
          if (journalStore && typeof journalStore.remove === 'function') {
            try { await journalStore.remove(KEY); } catch (err) { /* ignore */ }
          }
          storageRevision = nextRevision;
          idbJournalActive = false;
          pendingMigration = false;
          if (storageSizeVersion === sizeVer) {
            const savedSize = utf8ByteLength(bodyRaw);
            if (savedSize !== null) storageSizeCache = { rev: sizeRev, size: savedSize };
          }
          broadcastSync('saved', nextRevision);
          if (!opts.skipGc) {
            try { await gcScreenshots(); } catch (err) { /* ignore */ }
          }
          return true;
        } catch (err) {
          console.warn('TradeJournal: не удалось сохранить данные', err);
          return false;
        }
      });
    });
  }

  async function replaceData(raw, options) {
    if (!isJournalData(raw)) return false;
    root = normalizeData(raw, options);
    invalidateCache();
    // Move embedded screenshots out of the journal before the first save so a
    // large import does not exceed localStorage quota or desktop storage limits.
    await migrateScreenshotData();
    return save();
  }

  function setDemo(data) {
    const account = activeAccount();
    const source = data && Array.isArray(data.accounts) ? data.accounts[0] : data;
    if (!account || !source || typeof source !== 'object') return Promise.resolve(false);
    // Demo values may change risk settings, but the account timezone and
    // session boundaries stay under the user's control.
    const settings = normalizeSettings(Object.assign({}, source.settings || {}, {
      timezone: account.settings.timezone,
      sessions: account.settings.sessions
    }));
    account.settings = settings;
    account.trades = (Array.isArray(source.trades) ? source.trades : [])
      .map(function (raw) { return normalizeTrade(raw, { timeZone: settings.timezone }); })
      .filter(Boolean);
    account.notes = (Array.isArray(source.notes) ? source.notes : []).map(normalizeNote).filter(Boolean);
    account.demo = true;
    invalidateCache();
    return save();
  }

  function isPropAccount(account) {
    const acc = account || activeAccount();
    return Boolean(acc && acc.prop && Array.isArray(acc.prop.stages) && acc.prop.stages.length);
  }

  function activePropStage(account) {
    const acc = account || activeAccount();
    if (!isPropAccount(acc)) return null;
    const idx = U.clamp(Math.floor(U.parseNum(acc.prop.currentStageIndex) || 0), 0, acc.prop.stages.length - 1);
    return acc.prop.stages[idx] || null;
  }

  function propStageById(account, stageId) {
    const acc = account || activeAccount();
    if (!isPropAccount(acc) || !stageId) return null;
    const id = String(stageId);
    for (let i = 0; i < acc.prop.stages.length; i++) {
      if (acc.prop.stages[i].id === id) return acc.prop.stages[i];
    }
    return null;
  }

  function accountBalanceAdjustment(account, stageFilter) {
    const acc = account || activeAccount();
    if (!acc) return 0;
    if (isPropAccount(acc)) {
      if (stageFilter === 'all') return 0;
      const targetStage = (!stageFilter || stageFilter === 'current')
        ? activePropStage(acc)
        : propStageById(acc, stageFilter);
      return (targetStage && U.parseNum(targetStage.balanceAdjustment)) || 0;
    }
    return (acc.settings && U.parseNum(acc.settings.balanceAdjustment)) || 0;
  }

  function tradesForPropStage(trades, account, stageFilter) {
    const acc = account || activeAccount();
    if (!Array.isArray(trades) || !isPropAccount(acc) || stageFilter === 'all') return trades || [];
    const targetStage = (!stageFilter || stageFilter === 'current')
      ? activePropStage(acc)
      : propStageById(acc, stageFilter);
    if (!targetStage) return trades;
    const firstStageId = acc.prop.stages[0].id;
    return trades.filter(function (trade) {
      if (!trade) return false;
      return trade.propStageId ? trade.propStageId === targetStage.id : targetStage.id === firstStageId;
    });
  }

  function propStageProgress(account, stageIndex) {
    const acc = account || activeAccount();
    if (!isPropAccount(acc)) return null;
    const stages = acc.prop.stages;
    const idx = Number.isInteger(stageIndex)
      ? U.clamp(stageIndex, 0, stages.length - 1)
      : U.clamp(Math.floor(U.parseNum(acc.prop.currentStageIndex) || 0), 0, stages.length - 1);
    const stage = stages[idx];
    const startBalance = U.parseNum(acc.settings && acc.settings.startBalance) || 0;
    const adjustment = U.parseNum(stage.balanceAdjustment) || 0;
    const stageTrades = tradesForPropStage(acc.trades || [], acc, stage.id);
    let realizedPnl = 0;
    for (let i = 0; i < stageTrades.length; i++) {
      const pnl = tradePnl(stageTrades[i]);
      if (pnl !== null && Number.isFinite(pnl)) realizedPnl += pnl;
    }
    const balance = startBalance + adjustment + realizedPnl;
    const profit = balance - startBalance;
    const profitPct = startBalance > 0 ? (profit / startBalance) * 100 : 0;
    const targetPct = stage.targetPct !== null && stage.targetPct !== undefined
      ? U.parseNum(stage.targetPct)
      : null;
    const targetAmount = targetPct !== null && targetPct > 0 && startBalance > 0
      ? (startBalance * targetPct) / 100
      : null;
    const targetBalance = targetAmount !== null ? startBalance + targetAmount : null;
    const remainingAmount = targetAmount !== null ? Math.max(0, targetAmount - profit) : null;
    const progressPct = targetPct !== null && targetPct > 0
      ? U.clamp((profitPct / targetPct) * 100, 0, 100)
      : null;
    const targetReached = targetPct !== null && targetPct > 0 && profitPct + 1e-9 >= targetPct;

    const tz = (acc.settings && acc.settings.timezone) || U.systemTimeZone();
    const today = U.todayISO(tz);
    const dMap = dayPnlMap(stageTrades);
    const todayInfo = dMap.get(today);
    const todayPnl = todayInfo ? todayInfo.pnl : 0;
    let netBeforeToday = 0;
    dMap.forEach(function (info, day) {
      if (day < today) netBeforeToday += info.pnl;
    });
    const startOfDayBalance = Math.max(0, startBalance + adjustment + netBeforeToday);
    const dailyLossAmount = todayPnl < 0 ? -todayPnl : 0;
    const dailyLossPct = startOfDayBalance > 0 ? (dailyLossAmount / startOfDayBalance) * 100 : 0;
    const dailyLossLimitPct = acc.prop.dailyLossLimitPct !== undefined && acc.prop.dailyLossLimitPct !== null
      ? U.parseNum(acc.prop.dailyLossLimitPct)
      : null;
    const dailyLossLimitAmount = dailyLossLimitPct !== null && startOfDayBalance > 0
      ? (startOfDayBalance * dailyLossLimitPct) / 100
      : null;
    const dailyLossProgressPct = dailyLossLimitPct !== null && dailyLossLimitPct > 0
      ? U.clamp((dailyLossPct / dailyLossLimitPct) * 100, 0, 100)
      : null;
    const dailyBreached = dailyLossLimitPct !== null && dailyLossLimitPct > 0 && dailyLossPct + 1e-9 >= dailyLossLimitPct;

    const maxDrawdownPct = acc.prop.maxDrawdownPct !== undefined && acc.prop.maxDrawdownPct !== null
      ? U.parseNum(acc.prop.maxDrawdownPct)
      : null;
    const maxDrawdownType = acc.prop.maxDrawdownType === 'trailing' ? 'trailing' : 'static';
    let refEquity = startBalance;
    if (maxDrawdownType === 'trailing') {
      let eq = startBalance + adjustment;
      let peak = Math.max(startBalance, eq);
      const events = buildPnlEvents(stageTrades);
      for (let i = 0; i < events.length; i++) {
        eq += events[i].pnl;
        if (eq > peak) peak = eq;
      }
      refEquity = peak;
    }
    const totalLossAmount = Math.max(0, refEquity - balance);
    const totalDrawdownPct = refEquity > 0 ? (totalLossAmount / refEquity) * 100 : 0;
    const maxDrawdownAmount = maxDrawdownPct !== null && refEquity > 0
      ? (refEquity * maxDrawdownPct) / 100
      : null;
    const drawdownFloor = maxDrawdownAmount !== null ? Math.max(0, refEquity - maxDrawdownAmount) : null;
    const totalDrawdownProgressPct = maxDrawdownPct !== null && maxDrawdownPct > 0
      ? U.clamp((totalDrawdownPct / maxDrawdownPct) * 100, 0, 100)
      : null;
    const totalBreached = maxDrawdownPct !== null && maxDrawdownPct > 0 && totalDrawdownPct + 1e-9 >= maxDrawdownPct;

    return {
      stage: stage,
      index: idx,
      totalStages: stages.length,
      isFunded: Boolean(stage.funded),
      hasNextStage: idx < stages.length - 1,
      nextStage: stages[idx + 1] || null,
      startBalance: startBalance,
      adjustment: adjustment,
      realizedPnl: realizedPnl,
      balance: balance,
      profit: profit,
      profitPct: profitPct,
      targetPct: targetPct,
      targetAmount: targetAmount,
      targetBalance: targetBalance,
      remainingAmount: remainingAmount,
      progressPct: progressPct,
      targetReached: targetReached,
      tradeCount: stageTrades.length,
      startOfDayBalance: startOfDayBalance,
      todayPnl: todayPnl,
      dailyLossAmount: dailyLossAmount,
      dailyLossPct: dailyLossPct,
      dailyLossLimitPct: dailyLossLimitPct,
      dailyLossLimitAmount: dailyLossLimitAmount,
      dailyLossProgressPct: dailyLossProgressPct,
      dailyBreached: dailyBreached,
      maxDrawdownPct: maxDrawdownPct,
      maxDrawdownType: maxDrawdownType,
      refEquity: refEquity,
      totalLossAmount: totalLossAmount,
      totalDrawdownPct: totalDrawdownPct,
      maxDrawdownAmount: maxDrawdownAmount,
      drawdownFloor: drawdownFloor,
      totalDrawdownProgressPct: totalDrawdownProgressPct,
      totalBreached: totalBreached,
      propStatus: acc.prop.status === 'breached' ? 'breached' : 'active',
      breach: acc.prop.breach || null
    };
  }

  function isPropBreached(account) {
    const acc = account || activeAccount();
    return Boolean(isPropAccount(acc) && acc.prop.status === 'breached');
  }

  function evaluatePropBreach(account, options) {
    const acc = account || activeAccount();
    if (!isPropAccount(acc)) return null;
    const prog = propStageProgress(acc);
    if (!prog) return null;
    const tz = (acc.settings && acc.settings.timezone) || U.systemTimeZone();
    const today = U.todayISO(tz);
    const checkDateOpt = options && U.validDateISO(options.checkDate);
    if (prog.totalBreached) {
      return {
        reason: 'total',
        date: checkDateOpt || today,
        limitPct: prog.maxDrawdownPct,
        actualPct: Math.round(prog.totalDrawdownPct * 100) / 100,
        lossAmount: Math.round(prog.totalLossAmount * 100) / 100,
        balance: Math.round(prog.balance * 100) / 100,
        stageId: prog.stage.id,
        stageName: prog.stage.name
      };
    }
    if (prog.dailyLossLimitPct !== null && prog.dailyLossLimitPct > 0) {
      const datesToCheck = [today];
      if (checkDateOpt && checkDateOpt !== today) datesToCheck.push(checkDateOpt);
      const dMap = dayPnlMap(tradesForPropStage(acc.trades || [], acc, 'current'));
      for (let i = 0; i < datesToCheck.length; i++) {
        const checkDay = datesToCheck[i];
        const info = dMap.get(checkDay);
        const dayPnl = info ? info.pnl : 0;
        if (dayPnl >= 0) continue;
        let netBeforeDay = 0;
        dMap.forEach(function (entry, day) {
          if (day < checkDay) netBeforeDay += entry.pnl;
        });
        const sodBal = Math.max(0, prog.startBalance + prog.adjustment + netBeforeDay);
        if (sodBal <= 0) continue;
        const lossPct = (-dayPnl / sodBal) * 100;
        if (lossPct + 1e-9 >= prog.dailyLossLimitPct) {
          return {
            reason: 'daily',
            date: checkDay,
            limitPct: prog.dailyLossLimitPct,
            actualPct: Math.round(lossPct * 100) / 100,
            lossAmount: Math.round(-dayPnl * 100) / 100,
            balance: Math.round(prog.balance * 100) / 100,
            stageId: prog.stage.id,
            stageName: prog.stage.name
          };
        }
      }
    }
    return null;
  }

  function applyPropBreachCheck(id, options) {
    const acc = accountById(id);
    if (!acc || !isPropAccount(acc)) return { breached: false, alreadyBreached: false };
    if (acc.prop.status === 'breached') {
      return { breached: false, alreadyBreached: true, breach: acc.prop.breach };
    }
    const breach = evaluatePropBreach(acc, options);
    if (!breach) return { breached: false, alreadyBreached: false };
    acc.prop.status = 'breached';
    acc.prop.breach = Object.assign({}, breach, { at: new Date().toISOString() });
    invalidateCache();
    return { breached: true, alreadyBreached: false, breach: acc.prop.breach };
  }

  function reopenPropAccount(id) {
    const acc = accountById(id);
    if (!acc || !isPropAccount(acc)) return false;
    acc.prop.status = 'active';
    acc.prop.breach = null;
    invalidateCache();
    return true;
  }

  function resetData(keepSettings) {
    const account = activeAccount();
    if (!account) return Promise.resolve(false);
    account.trades = [];
    account.notes = [];
    account.demo = false;
    if (!keepSettings) {
      account.settings = normalizeSettings(DEFAULT_SETTINGS);
      delete account.prop;
    } else if (isPropAccount(account)) {
      const today = U.todayISO(account.settings && account.settings.timezone);
      account.prop.currentStageIndex = 0;
      account.prop.status = 'active';
      account.prop.breach = null;
      account.prop.stages.forEach(function (stage, index) {
        stage.status = index === 0 ? 'active' : 'pending';
        stage.startedAt = index === 0 ? today : '';
        stage.passedAt = '';
        stage.balanceAdjustment = 0;
      });
    } else if (account.settings) {
      delete account.settings.balanceAdjustment;
    }
    invalidateCache();
    return save();
  }

  function setActiveAccount(id) {
    const next = String(id || '');
    if (!root.accounts.some(function (account) { return account.id === next; })) return false;
    root.activeAccountId = next;
    invalidateCache();
    return true;
  }

  function accountById(id) {
    return root.accounts.find(function (account) { return account.id === id; }) || null;
  }

  function addAccount(name, options) {
    if (root.accounts.length >= MAX_ACCOUNTS) return null;
    const current = activeAccount();
    const settings = Object.assign({}, DEFAULT_SETTINGS, current ? current.settings : {});
    delete settings.upscale;
    delete settings.balanceAdjustment;
    let prop = null;
    if (options && typeof options === 'object') {
      if (options.startBalance !== undefined) {
        const sb = boundedNum(options.startBalance);
        if (sb !== null && sb >= 0) settings.startBalance = Math.round(sb * 100) / 100;
      }
      if (options.currency) settings.currency = asString(options.currency).trim().slice(0, 3) || settings.currency;
      if (options.prop) {
        prop = normalizeProp(options.prop);
        if (prop) {
          const today = U.todayISO(settings.timezone);
          const active = prop.stages[prop.currentStageIndex];
          if (active && !active.startedAt) active.startedAt = today;
        }
      }
    }
    const account = createAccount(name, settings, root.accounts.length, prop);
    root.accounts.push(account);
    root.activeAccountId = account.id;
    invalidateCache();
    return account;
  }

  function updateAccount(id, patch) {
    const account = accountById(id);
    if (!account || !patch || typeof patch !== 'object') return false;
    if (patch.name !== undefined) {
      const nextName = String(patch.name || '').trim().slice(0, 40);
      if (!nextName) return false;
      account.name = nextName;
    }
    if (patch.startBalance !== undefined) {
      const sb = boundedNum(patch.startBalance);
      if (sb !== null && sb >= 0) account.settings.startBalance = Math.round(sb * 100) / 100;
    }
    if (patch.prop !== undefined) {
      if (patch.prop === null) {
        delete account.prop;
        if (account.settings) delete account.settings.balanceAdjustment;
        if (Array.isArray(account.trades)) {
          account.trades.forEach(function (trade) {
            if (trade && trade.propStageId !== undefined) delete trade.propStageId;
          });
        }
      } else {
        const wasProp = isPropAccount(account);
        const prevStagesById = new Map();
        if (wasProp) {
          account.prop.stages.forEach(function (stage) {
            prevStagesById.set(stage.id, stage);
          });
        }
        const nextProp = normalizeProp(patch.prop);
        if (!nextProp) return false;
        if (wasProp && patch.prop.status === undefined && account.prop.status === 'breached') {
          nextProp.status = 'breached';
          nextProp.breach = account.prop.breach || null;
        }
        const today = U.todayISO(account.settings && account.settings.timezone);
        nextProp.stages.forEach(function (stage) {
          const prev = prevStagesById.get(stage.id);
          if (prev) {
            if (!stage.startedAt && prev.startedAt) stage.startedAt = prev.startedAt;
            if (!stage.passedAt && prev.passedAt) stage.passedAt = prev.passedAt;
            if (!stage.balanceAdjustment && prev.balanceAdjustment) stage.balanceAdjustment = prev.balanceAdjustment;
          }
        });
        const newActiveStage = nextProp.stages[nextProp.currentStageIndex];
        if (!wasProp) {
          const oldAdj = (account.settings && U.parseNum(account.settings.balanceAdjustment)) || 0;
          if (Math.abs(oldAdj) >= 0.005) {
            newActiveStage.balanceAdjustment = Math.round(oldAdj * 100) / 100;
          }
          if (account.settings) delete account.settings.balanceAdjustment;
          if (!newActiveStage.startedAt) newActiveStage.startedAt = today;
          if (Array.isArray(account.trades)) {
            account.trades.forEach(function (trade) {
              if (trade && !trade.propStageId) trade.propStageId = newActiveStage.id;
            });
          }
        } else {
          const validIds = new Set(nextProp.stages.map(function (s) { return s.id; }));
          if (!newActiveStage.startedAt) newActiveStage.startedAt = today;
          if (Array.isArray(account.trades)) {
            account.trades.forEach(function (trade) {
              if (trade && (!trade.propStageId || !validIds.has(trade.propStageId))) {
                trade.propStageId = newActiveStage.id;
              }
            });
          }
        }
        account.prop = nextProp;
      }
    }
    invalidateCache();
    return true;
  }

  function setAccountBalance(id, mode, targetValue, options) {
    const account = accountById(id);
    if (!account || !account.settings) return { ok: false, error: tr('Счёт не найден.') };
    const val = boundedNum(targetValue);
    if (val === null || val < 0) return { ok: false, error: tr('Сумма должна быть неотрицательным числом.') };
    const roundedTarget = Math.round(val * 100) / 100;
    const isProp = isPropAccount(account);
    const activeStage = isProp ? activePropStage(account) : null;
    if (mode === 'initial') {
      account.settings.startBalance = roundedTarget;
      if (options && options.resetAdjustment) {
        if (isProp && activeStage) activeStage.balanceAdjustment = 0;
        else delete account.settings.balanceAdjustment;
      }
    } else {
      const scopeTrades = isProp ? tradesForPropStage(account.trades, account, 'current') : account.trades;
      let realizedPnl = 0;
      (Array.isArray(scopeTrades) ? scopeTrades : []).forEach(function (trade) {
        const pnl = tradePnl(trade);
        if (pnl !== null && Number.isFinite(pnl)) realizedPnl += pnl;
      });
      const start = U.parseNum(account.settings.startBalance) || 0;
      const rawAdj = Math.round((roundedTarget - start - realizedPnl) * 100) / 100;
      const adj = Math.abs(rawAdj) < 0.005 ? 0 : rawAdj;
      if (isProp && activeStage) {
        activeStage.balanceAdjustment = adj;
      } else if (adj === 0) {
        delete account.settings.balanceAdjustment;
      } else {
        account.settings.balanceAdjustment = adj;
      }
    }
    invalidateCache();
    const scopeNow = isProp ? tradesForPropStage(account.trades, account, 'current') : account.trades;
    let netNow = 0;
    (Array.isArray(scopeNow) ? scopeNow : []).forEach(function (trade) {
      const pnl = tradePnl(trade);
      if (pnl !== null && Number.isFinite(pnl)) netNow += pnl;
    });
    const adjNow = accountBalanceAdjustment(account, 'current');
    return {
      ok: true,
      startBalance: account.settings.startBalance,
      balanceAdjustment: adjNow,
      currentBalance: (U.parseNum(account.settings.startBalance) || 0) + adjNow + netNow
    };
  }

  function advancePropStage(id) {
    const account = accountById(id);
    if (!account || !isPropAccount(account)) return { ok: false, error: tr('Это не проп-счёт.') };
    if (isPropBreached(account)) return { ok: false, error: tr('Счёт закрыт из-за превышения просадки.') };
    const stages = account.prop.stages;
    const curIdx = U.clamp(Math.floor(U.parseNum(account.prop.currentStageIndex) || 0), 0, stages.length - 1);
    if (curIdx >= stages.length - 1) return { ok: false, error: tr('Это уже последняя стадия.') };
    const today = U.todayISO(account.settings && account.settings.timezone);
    const prevStage = stages[curIdx];
    if (Array.isArray(account.trades)) {
      account.trades.forEach(function (trade) {
        if (trade && !trade.propStageId) trade.propStageId = prevStage.id;
      });
    }
    prevStage.status = 'passed';
    prevStage.passedAt = today;
    account.prop.currentStageIndex = curIdx + 1;
    const nextStage = stages[account.prop.currentStageIndex];
    nextStage.status = 'active';
    nextStage.startedAt = today;
    nextStage.passedAt = '';
    nextStage.balanceAdjustment = 0;
    invalidateCache();
    return {
      ok: true,
      prevStage: prevStage,
      nextStage: nextStage,
      currentStageIndex: account.prop.currentStageIndex
    };
  }

  function renameAccount(id, name) {
    const account = accountById(id);
    const next = String(name || '').trim().slice(0, 40);
    if (!account || !next) return false;
    account.name = next;
    storageSizeCache = null;
    storageSizeVersion++;
    return true;
  }

  function deleteAccount(id) {
    if (root.accounts.length <= 1) return false;
    const index = root.accounts.findIndex(function (account) { return account.id === id; });
    if (index === -1) return false;
    root.accounts.splice(index, 1);
    if (root.activeAccountId === id) {
      const next = root.accounts[Math.min(index, root.accounts.length - 1)];
      root.activeAccountId = next.id;
    }
    invalidateCache();
    return true;
  }

  function getBlobStore() {
    if (desktop || !NS.blobStore || typeof NS.blobStore.getDefault !== 'function') return null;
    return NS.blobStore.getDefault();
  }

  function tr(value) {
    return NS.i18n && typeof NS.i18n.t === 'function' ? NS.i18n.t(value) : value;
  }

  function saveScreenshotData(dataUrl) {
    const value = String(dataUrl || '');
    if (!SAFE_SCREENSHOT_RE.test(value)) {
      return Promise.reject(new Error(tr('Некорректное изображение скриншота.')));
    }
    if (desktop) {
      return desktop.saveScreenshot(U.uid(), value).then(function (result) {
        if (result && result.reference) return result.reference;
        if (typeof result === 'string') return result;
        throw new Error(tr('Не удалось сохранить скриншот.'));
      });
    }
    const blobs = getBlobStore();
    if (!blobs) return Promise.resolve(value);
    return blobs.save(value).then(function (ref) {
      sessionScreenshotRefs.add(ref);
      // The browser prompt is only useful after a screenshot has actually
      // landed in IndexedDB, so startup and migrations stay silent.
      requestPersistentStorageOnce();
      return ref;
    }, function (err) {
      // Keep the journal usable when IndexedDB is unavailable (for example in
      // a private window); the caller stores the data URL as before.
      console.warn('TradeJournal: не удалось сохранить скриншот в IndexedDB', err);
      return value;
    });
  }

  function screenshotSource(value) {
    if (!value) return Promise.resolve('');
    if (SAFE_SCREENSHOT_RE.test(value)) return Promise.resolve(value);
    if (desktop && SAFE_SCREENSHOT_FILE_RE.test(value)) {
      return Promise.resolve().then(function () {
        return desktop.loadScreenshot(value);
      }).catch(function (err) {
        console.warn('TradeJournal: не удалось загрузить скриншот', err);
        return '';
      });
    }
    if (!desktop && IDB_SCREENSHOT_RE.test(value)) {
      const blobs = getBlobStore();
      if (!blobs) return Promise.resolve('');
      return blobs.load(value);
    }
    return Promise.resolve('');
  }

  async function migrateScreenshotData() {
    let changed = 0;
    const ensureList = function (trade) {
      if (!Array.isArray(trade.screenshots) || !trade.screenshots.length) {
        trade.screenshots = trade.screenshot ? [{ src: trade.screenshot, label: '' }] : [];
      }
      return trade.screenshots;
    };
    if (desktop) {
      if (typeof desktop.saveScreenshot !== 'function') return 0;
      for (const account of root.accounts) {
        for (const trade of account.trades) {
          const shots = ensureList(trade);
          for (const item of shots) {
            if (!SAFE_SCREENSHOT_RE.test(item && item.src ? item.src : '')) continue;
            try {
              const result = await desktop.saveScreenshot(U.uid(), item.src);
              const reference = result && result.reference
                ? result.reference
                : (typeof result === 'string' ? result : '');
              if (reference) {
                item.src = reference;
                changed++;
              }
            } catch (err) {
              console.warn('TradeJournal: не удалось вынести скриншот в файл', err);
            }
          }
          trade.screenshot = shots[0] ? shots[0].src : '';
        }
      }
      return changed;
    }

    const blobs = getBlobStore();
    if (!blobs) return 0;
    for (const account of root.accounts) {
      for (const trade of account.trades) {
        const shots = ensureList(trade);
        for (const item of shots) {
          if (!SAFE_SCREENSHOT_RE.test(item && item.src ? item.src : '')) continue;
          try {
            // Persist to IndexedDB first, verify the value round-trips, and
            // only then replace the inline reference and save the journal.
            // Any failure leaves the original inline data URL intact.
            var ref = await blobs.save(item.src);
            var roundtrip = await blobs.load(ref);
            if (!roundtrip) throw new Error('Round-trip check failed');
            item.src = ref;
            sessionScreenshotRefs.add(ref);
            changed++;
          } catch (err) {
            console.warn('TradeJournal: не удалось перенести скриншот в IndexedDB', err);
          }
        }
        trade.screenshot = shots[0] ? shots[0].src : '';
      }
    }
    return changed;
  }

  async function migrateScreenshots() {
    const changed = await migrateScreenshotData();
    if (changed) await save();
    return changed;
  }

  function screenshotRefs() {
    const refs = [];
    for (let a = 0; a < root.accounts.length; a++) {
      const trades = root.accounts[a].trades;
      for (let t = 0; t < trades.length; t++) {
        const trade = trades[t];
        if (Array.isArray(trade.screenshots) && trade.screenshots.length) {
          for (let s = 0; s < trade.screenshots.length; s++) {
            const item = trade.screenshots[s];
            const src = typeof item === 'string' ? item : (item && item.src ? item.src : '');
            if (src) {
              const c0 = src.charCodeAt(0);
              if ((c0 === 105 || c0 === 73) && IDB_SCREENSHOT_RE.test(src)) refs.push(src);
            }
          }
        } else if (typeof trade.screenshot === 'string' && trade.screenshot) {
          const c0 = trade.screenshot.charCodeAt(0);
          if ((c0 === 105 || c0 === 73) && IDB_SCREENSHOT_RE.test(trade.screenshot)) {
            refs.push(trade.screenshot);
          }
        }
      }
    }
    return refs;
  }

  function draftScreenshotRefs(pattern) {
    const refs = [];
    try {
      const len = typeof localStorage !== 'undefined' && localStorage ? localStorage.length : 0;
      for (let i = 0; i < len; i++) {
        const key = localStorage.key(i);
        if (!key || key.indexOf(DRAFT_PREFIX) !== 0) continue;
        const raw = localStorage.getItem(key);
        if (!raw) continue;
        let draft;
        try { draft = JSON.parse(raw); } catch (err) { continue; }
        if (!draft || typeof draft !== 'object') continue;
        if (typeof draft.screenshot === 'string' && pattern.test(draft.screenshot)) {
          refs.push(draft.screenshot);
        }
        if (Array.isArray(draft.screenshots)) {
          draft.screenshots.forEach(function (item) {
            const src = typeof item === 'string' ? item : (item && typeof item.src === 'string' ? item.src : '');
            if (src && pattern.test(src)) refs.push(src);
          });
        }
      }
    } catch (err) { /* ignore storage enumeration errors */ }
    return refs;
  }

  async function gcScreenshots() {
    const blobs = getBlobStore();
    if (!blobs) return { deleted: 0, bytes: 0 };
    const refs = screenshotRefs();
    refs.forEach(function (ref) { sessionScreenshotRefs.add(ref); });
    const keep = new Set(sessionScreenshotRefs);
    draftScreenshotRefs(IDB_SCREENSHOT_RE).forEach(function (ref) { keep.add(ref); });
    return blobs.gc(Array.from(keep), { graceMs: 5 * 60 * 1000 });
  }

  function requestPersistentStorage() {
    const blobs = getBlobStore();
    return blobs ? blobs.persist() : Promise.resolve(false);
  }

  let persistRequest = null;

  function readPersistMeta() {
    try {
      const raw = localStorage.getItem(META_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (err) {
      return {};
    }
  }

  function markPersistAsked() {
    const meta = Object.assign({}, readPersistMeta(), { persistAsked: true });
    try {
      localStorage.setItem(META_KEY, JSON.stringify(meta));
    } catch (err) {
      // The flag only prevents repeated prompts; failing to store it leaves
      // the journal itself untouched.
    }
  }

  function supportsPersistentStorage() {
    const blobs = getBlobStore();
    return !!(blobs && typeof blobs.supportsPersistence === 'function' && blobs.supportsPersistence());
  }

  function isStoragePersisted() {
    const blobs = getBlobStore();
    if (!blobs || typeof blobs.persisted !== 'function') return Promise.resolve(null);
    return blobs.persisted();
  }

  function requestPersistentStorageOnce() {
    if (desktop) return Promise.resolve(false);
    if (persistRequest) return persistRequest;
    const blobs = getBlobStore();
    if (!blobs || typeof blobs.supportsPersistence !== 'function' || !blobs.supportsPersistence()) {
      return Promise.resolve(false);
    }
    persistRequest = blobs.persisted().then(function (persisted) {
      const meta = readPersistMeta();
      if (!U.shouldRequestPersistentStorage(meta, true, persisted)) return false;
      markPersistAsked();
      return blobs.persist().then(function (granted) {
        return !!granted;
      });
    }).catch(function () {
      return false;
    });
    return persistRequest;
  }

  function storageEstimate() {
    const blobs = getBlobStore();
    return blobs ? blobs.estimate() : Promise.resolve(null);
  }

  function cloneJsonValue(value) {
    if (!value || typeof value !== 'object') return value;
    if (Array.isArray(value)) {
      const out = new Array(value.length);
      for (let i = 0; i < value.length; i++) {
        const item = value[i];
        out[i] = item === undefined ? null : cloneJsonValue(item);
      }
      return out;
    }
    const copy = {};
    const keys = Object.keys(value);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const v = value[k];
      if (v !== undefined) copy[k] = cloneJsonValue(v);
    }
    return copy;
  }

  function cloneExportSnapshot(srcRoot) {
    // Deep-clone containers without JSON-serializing multi-MB immutable screenshot strings.
    return cloneJsonValue(srcRoot);
  }

  async function resolveTradeScreenshots(trade) {
    if (!trade || typeof trade !== 'object') return trade;
    const shots = (Array.isArray(trade.screenshots) && trade.screenshots.length)
      ? trade.screenshots
      : (trade.screenshot ? [{ src: trade.screenshot, label: '' }] : []);
    if (!shots.length) return trade;

    if (desktop) {
      for (const item of shots) {
        if (!SAFE_SCREENSHOT_FILE_RE.test(item && item.src ? item.src : '')) continue;
        try {
          const dataUrl = await desktop.loadScreenshot(item.src);
          if (dataUrl) item.src = dataUrl;
        } catch (err) {
          console.warn('TradeJournal: не удалось вложить скриншот в экспорт', err);
        }
      }
      trade.screenshot = shots[0].src;
      return trade;
    }

    const blobs = getBlobStore();
    if (!blobs) return trade;
    for (const item of shots) {
      if (!IDB_SCREENSHOT_RE.test(item && item.src ? item.src : '')) continue;
      const dataUrl = await blobs.load(item.src);
      if (dataUrl) item.src = dataUrl;
    }
    trade.screenshot = shots[0].src;
    return trade;
  }

  async function exportSnapshot(sourceRoot) {
    const snapshot = cloneExportSnapshot(sourceRoot || root);
    if (!desktop && !getBlobStore()) return snapshot;
    for (const account of snapshot.accounts) {
      for (const trade of account.trades) {
        await resolveTradeScreenshots(trade);
      }
    }
    return snapshot;
  }

  async function exportAccountSnapshot(id) {
    const acc = accountById(id);
    if (!acc) return null;
    return exportSnapshot({
      version: SCHEMA_VERSION,
      profile: root.profile,
      activeAccountId: acc.id,
      accounts: [acc]
    });
  }

  async function exportTradeSnapshot(accountId, tradeId) {
    const acc = accountById(accountId);
    if (!acc || !Array.isArray(acc.trades)) return null;
    const trade = acc.trades.find(function (t) { return t && t.id === tradeId; });
    if (!trade) return null;
    const resolvedTrade = cloneExportSnapshot(trade);
    await resolveTradeScreenshots(resolvedTrade);
    return {
      account: {
        id: acc.id,
        name: acc.name,
        settings: cloneExportSnapshot(acc.settings || {}),
        prop: acc.prop ? cloneExportSnapshot(acc.prop) : null
      },
      trade: resolvedTrade
    };
  }

  function tradeEntries(trade) {
    if (!trade) return [];
    if (Array.isArray(trade.entries) && trade.entries.length) return trade.entries;
    const price = U.parseNum(trade.entry);
    const quantity = U.parseNum(trade.qty);
    if (price === null || quantity === null || quantity <= 0) return [];
    return [{
      id: 'legacy-entry',
      qty: quantity,
      price: price,
      date: trade.date || ''
    }];
  }

  function weightedEntry(trade) {
    return weightedPriceFromLegs(tradeEntries(trade));
  }

  function tradeExits(trade) {
    if (!trade) return [];
    if (Array.isArray(trade.exits) && trade.exits.length) return trade.exits;
    const price = U.parseNum(trade.exit);
    const quantity = U.parseNum(trade.qty);
    if (price === null || quantity === null || quantity <= 0) return [];
    return [{
      id: 'legacy',
      qty: quantity,
      price: price,
      date: trade.date || '',
      fees: Math.max(0, U.parseNum(trade.fees) || 0)
    }];
  }

  function exitedQty(trade) {
    return sumExitQty(tradeExits(trade));
  }

  function remainingQty(trade) {
    const quantity = U.parseNum(trade && trade.qty);
    if (quantity === null) return null;
    if (quantity <= 0) return 0;
    return Math.max(0, quantity - exitedQty(trade));
  }

  function isClosed(trade) {
    if (!trade) return false;
    const exits = tradeExits(trade);
    if (!exits.length) return false;
    const quantity = U.parseNum(trade.qty);
    if (quantity === null || quantity <= 0) return true;
    return remainingQty(trade) <= QTY_EPSILON;
  }

  function isPartial(trade) {
    if (!trade) return false;
    const quantity = U.parseNum(trade.qty);
    const exits = tradeExits(trade);
    if (quantity === null || quantity <= 0 || !exits.length) return false;
    return remainingQty(trade) > QTY_EPSILON;
  }

  function weightedExit(trade) {
    return weightedExitFromExits(tradeExits(trade));
  }

  function tradePnl(trade) {
    if (!trade) return null;
    const entry = U.parseNum(trade.entry);
    const quantity = U.parseNum(trade.qty);
    const exits = tradeExits(trade);
    if (entry === null || quantity === null || !exits.length) return null;
    const dir = trade.side === 'short' ? -1 : 1;
    const multiplier = normalizeMultiplier(trade.multiplier);
    let pnl = 0;
    let validCount = 0;
    exits.forEach(function (exit) {
      const exitQty = U.parseNum(exit.qty);
      const exitPrice = U.parseNum(exit.price);
      if (exitQty === null || exitQty <= 0 || exitPrice === null) return;
      validCount++;
      const fees = Math.max(0, U.parseNum(exit.fees) || 0);
      pnl += (exitPrice - entry) * exitQty * multiplier * dir - fees;
    });
    return validCount > 0 ? pnl : null;
  }

  // Daily views are based on the day a position was exited. A trade can
  // contribute to several days when it is scaled out, while the sum of its
  // events always matches tradePnl().
  function tradePnlEvents(trade) {
    if (!trade) return [];
    const entry = U.parseNum(trade.entry);
    const quantity = U.parseNum(trade.qty);
    const exits = tradeExits(trade);
    if (entry === null || quantity === null || !exits.length) return [];
    const dir = trade.side === 'short' ? -1 : 1;
    const multiplier = normalizeMultiplier(trade.multiplier);
    const events = [];
    exits.forEach(function (exit) {
      const exitQty = U.parseNum(exit.qty);
      const exitPrice = U.parseNum(exit.price);
      if (exitQty === null || exitQty <= 0 || exitPrice === null) return;
      const fees = Math.max(0, U.parseNum(exit.fees) || 0);
      events.push({
        date: exit.date || trade.date || '',
        pnl: (exitPrice - entry) * exitQty * multiplier * dir - fees,
        exitId: exit.id ? String(exit.id) : ''
      });
    });
    return events;
  }

  function cmpStr(a, b) {
    return a < b ? -1 : (a > b ? 1 : 0);
  }

  function summarizeTrade(trade) {
    if (!trade) {
      return {
        entry: null,
        qty: null,
        exits: [],
        exited: 0,
        remaining: null,
        pnl: null,
        fees: 0,
        isClosed: false,
        isPartial: false,
        risk: null,
        r: null
      };
    }
    const entry = U.parseNum(trade.entry);
    const quantity = U.parseNum(trade.qty);
    const exits = tradeExits(trade);
    const exitCount = exits.length;
    const dir = trade.side === 'short' ? -1 : 1;
    const multiplier = normalizeMultiplier(trade.multiplier);
    let exited = 0;
    let fees = 0;
    let pnlAcc = 0;
    let validPnlCount = 0;
    for (let i = 0; i < exitCount; i++) {
      const exit = exits[i];
      if (!exit) continue;
      const exitQty = U.parseNum(exit.qty);
      const exitFees = Math.max(0, U.parseNum(exit.fees) || 0);
      fees += exitFees;
      if (exitQty !== null && exitQty > 0) {
        exited += exitQty;
        if (entry !== null && quantity !== null) {
          const exitPrice = U.parseNum(exit.price);
          if (exitPrice !== null) {
            validPnlCount++;
            pnlAcc += (exitPrice - entry) * exitQty * multiplier * dir - exitFees;
          }
        }
      }
    }
    const remaining = quantity === null ? null : (quantity <= 0 ? 0 : Math.max(0, quantity - exited));
    const closed = exitCount > 0 && (quantity === null || quantity <= 0 || remaining <= QTY_EPSILON);
    const partial = exitCount > 0 && quantity !== null && quantity > 0 && remaining > QTY_EPSILON;
    const pnl = entry !== null && quantity !== null && validPnlCount > 0 ? pnlAcc : null;
    let riskQty = quantity;
    if (exitCount > 0 && (partial || (quantity !== null && exited > quantity))) {
      riskQty = exited;
    }
    let risk = null;
    if (entry !== null && riskQty !== null && riskQty > 0) {
      const stop = U.parseNum(trade.stop);
      if (stop !== null) {
        const diff = (entry - stop) * dir;
        if (diff > 0) {
          const rv = diff * riskQty * multiplier;
          if (rv > 0) risk = rv;
        }
      }
    }
    const r = pnl !== null && risk !== null ? pnl / risk : null;
    return {
      entry: entry,
      qty: quantity,
      exits: exits,
      exited: exited,
      remaining: remaining,
      pnl: pnl,
      fees: fees,
      isClosed: closed,
      isPartial: partial,
      risk: risk,
      r: r
    };
  }

  function appendPnlEvents(target, trade, exits, entry, quantity, dir, multiplier) {
    if (entry === null || quantity === null || !exits.length) return;
    const tradeDate = trade.date || '';
    const tradeTime = trade.time || '00:00';
    const tradeId = trade.id || '';
    for (let i = 0; i < exits.length; i++) {
      const exit = exits[i];
      if (!exit) continue;
      const exitQty = U.parseNum(exit.qty);
      const exitPrice = U.parseNum(exit.price);
      if (exitQty === null || exitQty <= 0 || exitPrice === null) continue;
      const fees = Math.max(0, U.parseNum(exit.fees) || 0);
      target.push({
        date: exit.date || tradeDate,
        time: tradeTime,
        tradeId: tradeId,
        exitId: exit.id ? String(exit.id) : '',
        index: i,
        pnl: (exitPrice - entry) * exitQty * multiplier * dir - fees,
        trade: trade
      });
    }
  }

  function sortPnlEvents(rows) {
    rows.sort(function (a, b) {
      return cmpStr(a.date || '', b.date || '') ||
        cmpStr(a.time || '', b.time || '') ||
        cmpStr(a.tradeId || '', b.tradeId || '') ||
        (a.index - b.index) ||
        cmpStr(a.exitId || '', b.exitId || '');
    });
    return rows;
  }

  function buildPnlEvents(trades) {
    const rows = [];
    const list = trades || [];
    for (let i = 0; i < list.length; i++) {
      const trade = list[i];
      if (!trade) continue;
      const exits = tradeExits(trade);
      if (!exits.length) continue;
      const entry = U.parseNum(trade.entry);
      const quantity = U.parseNum(trade.qty);
      const dir = trade.side === 'short' ? -1 : 1;
      const multiplier = normalizeMultiplier(trade.multiplier);
      appendPnlEvents(rows, trade, exits, entry, quantity, dir, multiplier);
    }
    return sortPnlEvents(rows);
  }

  // Counts distinct trades that were opened or exited on each day.
  function dayPnlMap(trades) {
    if (sameTradeList(dayPnlCache, trades)) return dayPnlCache.map;
    const map = new Map();
    let totalPnl = 0;
    const list = trades || [];
    for (let i = 0; i < list.length; i++) {
      const trade = list[i];
      if (!trade) continue;
      const entryDate = trade.date || '';
      const exits = tradeExits(trade);
      const exitCount = exits.length;
      if (!exitCount) {
        if (entryDate) {
          let item = map.get(entryDate);
          if (!item) { item = { pnl: 0, count: 0, realizedCount: 0 }; map.set(entryDate, item); }
          item.count++;
        }
        continue;
      }
      const entry = U.parseNum(trade.entry);
      const quantity = U.parseNum(trade.qty);
      if (entry === null || quantity === null) {
        if (entryDate) {
          let item = map.get(entryDate);
          if (!item) { item = { pnl: 0, count: 0, realizedCount: 0 }; map.set(entryDate, item); }
          item.count++;
        }
        continue;
      }
      const dir = trade.side === 'short' ? -1 : 1;
      const multiplier = normalizeMultiplier(trade.multiplier);
      let firstExitDate = '';
      let secondDistinct = false;
      let extraRealized = null;
      for (let j = 0; j < exitCount; j++) {
        const exit = exits[j];
        if (!exit) continue;
        const exitQty = U.parseNum(exit.qty);
        const exitPrice = U.parseNum(exit.price);
        if (exitQty === null || exitQty <= 0 || exitPrice === null) continue;
        const fees = Math.max(0, U.parseNum(exit.fees) || 0);
        const evPnl = (exitPrice - entry) * exitQty * multiplier * dir - fees;
        totalPnl += evPnl;
        const evDate = exit.date || entryDate;
        if (!evDate) continue;
        let item = map.get(evDate);
        if (!item) { item = { pnl: 0, count: 0, realizedCount: 0 }; map.set(evDate, item); }
        item.pnl += evPnl;
        if (!firstExitDate) {
          firstExitDate = evDate;
        } else if (evDate !== firstExitDate) {
          if (!extraRealized) {
            extraRealized = new Set();
            extraRealized.add(firstExitDate);
          }
          extraRealized.add(evDate);
          secondDistinct = true;
        }
      }
      if (!secondDistinct) {
        if (firstExitDate) {
          const item = map.get(firstExitDate);
          if (item) {
            item.realizedCount++;
            item.count++;
          }
        }
        if (entryDate && entryDate !== firstExitDate) {
          let item = map.get(entryDate);
          if (!item) { item = { pnl: 0, count: 0, realizedCount: 0 }; map.set(entryDate, item); }
          item.count++;
        }
      } else {
        const extraDays = new Set(extraRealized);
        if (entryDate) extraDays.add(entryDate);
        extraDays.forEach(function (day) {
          let item = map.get(day);
          if (!item) { item = { pnl: 0, count: 0, realizedCount: 0 }; map.set(day, item); }
          item.count++;
        });
        extraRealized.forEach(function (day) {
          const item = map.get(day);
          if (item) item.realizedCount++;
        });
      }
    }
    if (Array.isArray(trades)) {
      dayPnlCache = {
        rev: cacheRevision,
        trades: trades,
        len: trades.length,
        first: trades[0],
        last: trades[trades.length - 1],
        map: map,
        totalPnl: totalPnl
      };
    }
    return map;
  }

  function ensureDayIndex(trades) {
    if (sameTradeList(dayIndexCache, trades)) return dayIndexCache;
    const byDayEventPnl = new Map();
    const byDayTrades = new Map();
    const byMonthRealized = new Map();
    const list = trades || [];
    for (let i = 0; i < list.length; i++) {
      const trade = list[i];
      if (!trade) continue;
      const entryDate = trade.date || '';
      const exits = tradeExits(trade);
      const entry = exits.length ? U.parseNum(trade.entry) : null;
      const quantity = exits.length ? U.parseNum(trade.qty) : null;
      const dir = trade.side === 'short' ? -1 : 1;
      const multiplier = exits.length ? normalizeMultiplier(trade.multiplier) : 1;
      let firstDay = '';
      let extraDays = null;
      let monthSingle = '';
      let monthPnlSingle = 0;
      let monthMap = null;

      if (exits.length && entry !== null && quantity !== null) {
        for (let j = 0; j < exits.length; j++) {
          const exit = exits[j];
          if (!exit) continue;
          const exitQty = U.parseNum(exit.qty);
          const exitPrice = U.parseNum(exit.price);
          if (exitQty === null || exitQty <= 0 || exitPrice === null) continue;
          const fees = Math.max(0, U.parseNum(exit.fees) || 0);
          const evDate = exit.date || entryDate;
          if (!evDate) continue;
          const evPnl = (exitPrice - entry) * exitQty * multiplier * dir - fees;
          let dayMap = byDayEventPnl.get(evDate);
          if (!dayMap) { dayMap = new Map(); byDayEventPnl.set(evDate, dayMap); }
          dayMap.set(trade.id, (dayMap.get(trade.id) || 0) + evPnl);
          if (!firstDay) firstDay = evDate;
          else if (evDate !== firstDay) {
            if (!extraDays) { extraDays = new Set(); extraDays.add(firstDay); }
            extraDays.add(evDate);
          }
          const m = evDate.slice(0, 7);
          if (!monthMap) {
            if (!monthSingle) {
              monthSingle = m;
              monthPnlSingle = evPnl;
            } else if (m === monthSingle) {
              monthPnlSingle += evPnl;
            } else {
              monthMap = new Map();
              monthMap.set(monthSingle, monthPnlSingle);
              monthMap.set(m, evPnl);
            }
          } else {
            monthMap.set(m, (monthMap.get(m) || 0) + evPnl);
          }
        }
      }

      if (!monthMap && monthSingle) {
        let ms = byMonthRealized.get(monthSingle);
        if (!ms) { ms = { count: 0, wins: 0 }; byMonthRealized.set(monthSingle, ms); }
        ms.count++;
        if (monthPnlSingle > 0.004) ms.wins++;
      } else if (monthMap) {
        monthMap.forEach(function (mpnl, m) {
          let ms = byMonthRealized.get(m);
          if (!ms) { ms = { count: 0, wins: 0 }; byMonthRealized.set(m, ms); }
          ms.count++;
          if (mpnl > 0.004) ms.wins++;
        });
      }

      if (!extraDays) {
        if (firstDay) {
          let arr = byDayTrades.get(firstDay);
          if (!arr) { arr = []; byDayTrades.set(firstDay, arr); }
          arr.push(trade);
        }
        if (entryDate && entryDate !== firstDay) {
          let arr = byDayTrades.get(entryDate);
          if (!arr) { arr = []; byDayTrades.set(entryDate, arr); }
          arr.push(trade);
        }
      } else {
        if (entryDate) extraDays.add(entryDate);
        extraDays.forEach(function (day) {
          let arr = byDayTrades.get(day);
          if (!arr) { arr = []; byDayTrades.set(day, arr); }
          arr.push(trade);
        });
      }
    }
    const entry = {
      rev: cacheRevision,
      trades: trades,
      len: list.length,
      first: list[0],
      last: list[list.length - 1],
      byDayEventPnl: byDayEventPnl,
      byDayTrades: byDayTrades,
      byMonthRealized: byMonthRealized
    };
    if (Array.isArray(trades)) dayIndexCache = entry;
    return entry;
  }

  // Returns the P&L realized on a specific day for each trade, including
  // trades that were both opened and exited on that day. The day panel uses
  // this map both to build its trade list and to show per-trade results.
  function dayEventPnlMap(trades, day) {
    if (!day) return new Map();
    const index = ensureDayIndex(trades);
    return index.byDayEventPnl.get(day) || new Map();
  }

  function dayTrades(trades, day) {
    if (!day) return [];
    const index = ensureDayIndex(trades);
    return index.byDayTrades.get(day) || [];
  }

  function monthRealizedSummary(trades, monthPrefix) {
    const index = ensureDayIndex(trades);
    return index.byMonthRealized.get(monthPrefix) || { count: 0, wins: 0 };
  }

  // Stable exit-event order used by the equity curve and drawdown.
  function pnlEventRows(trades) {
    if (sameTradeList(pnlEventsCache, trades)) return pnlEventsCache.rows;
    const rows = buildPnlEvents(trades);
    if (Array.isArray(trades)) {
      pnlEventsCache = {
        rev: cacheRevision,
        trades: trades,
        len: trades.length,
        first: trades[0],
        last: trades[trades.length - 1],
        rows: rows
      };
    }
    return rows;
  }

  function hasRealized(trade) {
    return tradePnl(trade) !== null;
  }

  function tradeFees(trade) {
    return tradeExits(trade).reduce(function (sum, exit) {
      return sum + Math.max(0, U.parseNum(exit && exit.fees) || 0);
    }, 0);
  }

  function tradeRisk(trade, options) {
    if (!trade) return null;
    const entry = U.parseNum(trade.entry);
    const stop = U.parseNum(trade.stop);
    let quantity = U.parseNum(trade.qty);
    const exits = tradeExits(trade);
    if (!(options && options.full) && exits.length) {
      const exited = exitedQty(trade);
      if (isPartial(trade) || (quantity !== null && exited > quantity)) {
        quantity = exited;
      }
    }
    if (entry === null || stop === null || quantity === null || quantity <= 0) return null;
    const dir = trade.side === 'short' ? -1 : 1;
    const diff = (entry - stop) * dir;
    if (diff <= 0) return null;
    const risk = diff * quantity * normalizeMultiplier(trade.multiplier);
    return risk > 0 ? risk : null;
  }

  function tradeRiskPct(trade, balance) {
    const risk = tradeRisk(trade);
    const capital = U.parseNum(balance);
    if (risk === null || capital === null || capital <= 0) return null;
    return (risk / capital) * 100;
  }

  function positionQtyForRisk(options) {
    options = options || {};
    const balance = U.parseNum(options.balance);
    const riskPercent = U.parseNum(options.riskPercent);
    const entry = U.parseNum(options.entry);
    const stop = U.parseNum(options.stop);
    const multiplier = normalizeMultiplier(options.multiplier);
    const side = options.side === 'short' ? 'short' : (options.side === 'long' ? 'long' : '');
    if (balance === null || balance <= 0) {
      return { error: tr('Текущий капитал должен быть больше нуля.') };
    }
    if (riskPercent === null || riskPercent <= 0 || riskPercent > 100) {
      return { error: tr('Процент риска должен быть больше 0 и не выше 100%.') };
    }
    if (entry === null || entry <= 0 || stop === null || stop < 0) {
      return { error: tr('Укажите цену входа и стоп при входе для расчёта объёма.') };
    }
    const distance = Math.abs(entry - stop);
    if (distance < 1e-12) {
      return { error: tr('Стоп при входе не может совпадать с ценой входа.') };
    }
    if (side === 'long' && stop >= entry) {
      return { error: tr('Для Long стоп при входе должен быть ниже цены входа.') };
    }
    if (side === 'short' && stop <= entry) {
      return { error: tr('Для Short стоп при входе должен быть выше цены входа.') };
    }
    const riskAmount = (balance * riskPercent) / 100;
    const rawQty = riskAmount / (distance * multiplier);
    const digits = rawQty >= 100 ? 2 : (rawQty >= 1 ? 4 : 6);
    const rounded = Number(rawQty.toFixed(digits));
    return {
      qty: rounded > 0 ? rounded : rawQty,
      riskAmount: riskAmount,
      riskPercent: riskPercent,
      balance: balance
    };
  }

  function openRisk(trade, knownRemaining) {
    if (!trade) return null;
    const remaining = knownRemaining !== undefined ? knownRemaining : remainingQty(trade);
    if (remaining === null) return null;
    if (remaining <= QTY_EPSILON) return 0;
    const entry = U.parseNum(trade.entry);
    const currentStop = U.parseNum(trade.currentStop);
    const initialStop = U.parseNum(trade.stop);
    const stop = currentStop !== null ? currentStop : initialStop;
    if (entry === null || stop === null) return null;
    const dir = trade.side === 'short' ? -1 : 1;
    const diff = (entry - stop) * dir;
    if (diff <= 0) return 0;
    const risk = diff * remaining * normalizeMultiplier(trade.multiplier);
    return risk > 0 ? risk : 0;
  }

  function openPortfolioRisk(trades, currentBalance) {
    let openCount = 0;
    let protectedCount = 0;
    let unprotectedCount = 0;
    let totalRisk = 0;
    const list = trades || [];
    for (let i = 0; i < list.length; i++) {
      const trade = list[i];
      if (!trade) continue;
      const rem = remainingQty(trade);
      if (rem === null || rem <= QTY_EPSILON) continue;
      openCount++;
      const risk = openRisk(trade, rem);
      if (risk === null) {
        unprotectedCount++;
        continue;
      }
      protectedCount++;
      totalRisk += risk;
    }
    const balance = U.parseNum(currentBalance) || 0;
    return {
      openCount: openCount,
      protectedCount: protectedCount,
      unprotectedCount: unprotectedCount,
      totalRisk: totalRisk,
      riskPct: balance > 0 ? (totalRisk / balance) * 100 : 0
    };
  }

  function tradeStatus(trade) {
    if (isClosed(trade)) return 'closed';
    if (isPartial(trade)) return 'partial';
    return 'open';
  }

  function tradeR(trade) {
    const pnl = tradePnl(trade);
    const risk = tradeRisk(trade);
    if (pnl === null || risk === null) return null;
    return pnl / risk;
  }

  function plannedRR(trade) {
    if (!trade) return null;
    const entry = U.parseNum(trade.entry);
    const stop = U.parseNum(trade.stop);
    const target = U.parseNum(trade.target);
    if (entry === null || stop === null || target === null) return null;
    const dir = trade.side === 'short' ? -1 : 1;
    const risk = (entry - stop) * dir;
    const reward = (target - entry) * dir;
    if (risk <= 0 || reward <= 0) return null;
    return reward / risk;
  }

  function sortKey(trade) {
    return (trade.date || '') + ' ' + (trade.time || '00:00');
  }

  function sortTrades(list, dir) {
    const src = list || [];
    const len = src.length;
    if (len <= 1) return src.slice();
    const factor = dir === 'asc' ? 1 : -1;
    const decorated = new Array(len);
    for (let i = 0; i < len; i++) {
      const t = src[i];
      decorated[i] = { trade: t, key: sortKey(t) };
    }
    decorated.sort(function (a, b) {
      if (a.key === b.key) return 0;
      return (a.key < b.key ? -1 : 1) * factor;
    });
    const out = new Array(len);
    for (let i = 0; i < len; i++) out[i] = decorated[i].trade;
    return out;
  }

  function metrics(trades, startBalance, options) {
    const opts = options && typeof options === 'object' ? options : null;
    const src = trades || [];
    const ordered = opts && opts.sortedAsc ? src : sortTrades(src, 'asc');
    const closed = [];
    const rows = [];
    const inlineEvents = (opts && Array.isArray(opts.events)) ? null : (sameTradeList(pnlEventsCache, src) ? null : []);
    let partials = 0;
    let wins = 0, losses = 0, be = 0;
    let net = 0, grossProfit = 0, grossLoss = 0, fees = 0;
    let rSum = 0, rCount = 0;
    let winRSum = 0, winRCount = 0, lossRSum = 0, lossRCount = 0;
    let closedRisk = 0, closedRiskNet = 0;
    let discSum = 0, discCount = 0;
    let best = null, worst = null;
    let maxWinStreak = 0, maxLossStreak = 0;
    let currentType = null, currentLen = 0;

    for (let i = 0; i < ordered.length; i++) {
      const trade = ordered[i];
      const info = summarizeTrade(trade);
      if (info.pnl === null) continue;
      if (info.isClosed) closed.push(trade);
      else if (info.isPartial) partials++;
      const pnl = info.pnl;
      const riskAmt = info.risk;
      const r = info.r;
      const row = { trade: trade, pnl: pnl, r: r, _risk: riskAmt };
      rows.push(row);

      net += pnl;
      if (pnl > 0.004) {
        wins++;
        grossProfit += pnl;
        if (currentType === 'win') currentLen++;
        else { currentType = 'win'; currentLen = 1; }
        if (currentLen > maxWinStreak) maxWinStreak = currentLen;
      } else if (pnl < -0.004) {
        losses++;
        grossLoss += pnl;
        if (currentType === 'loss') currentLen++;
        else { currentType = 'loss'; currentLen = 1; }
        if (currentLen > maxLossStreak) maxLossStreak = currentLen;
      } else {
        be++;
        currentType = null;
        currentLen = 0;
      }
      fees += info.fees;
      if (riskAmt !== null && riskAmt > 0) {
        closedRisk += riskAmt;
        closedRiskNet += pnl;
      }
      if (r !== null) {
        rSum += r;
        rCount++;
        if (pnl > 0.004 && r > 0) { winRSum += r; winRCount++; }
        else if (pnl < -0.004 && r < 0) { lossRSum += Math.abs(r); lossRCount++; }
      }
      const disc = U.parseNum(trade.discipline);
      if (disc !== null && disc > 0) { discSum += disc; discCount++; }
      if (!best || pnl > best.pnl) best = row;
      if (!worst || pnl < worst.pnl) worst = row;

      if (inlineEvents) {
        const dir = trade.side === 'short' ? -1 : 1;
        const multiplier = normalizeMultiplier(trade.multiplier);
        appendPnlEvents(inlineEvents, trade, info.exits, info.entry, info.qty, dir, multiplier);
      }
    }

    const count = rows.length;
    const base = U.parseNum(startBalance) || 0;
    const avgWin = wins ? grossProfit / wins : 0;
    const avgLoss = losses ? Math.abs(grossLoss) / losses : 0;
    const avgWinR = winRCount ? winRSum / winRCount : 0;
    const avgLossR = lossRCount ? lossRSum / lossRCount : 0;
    let payoffRatio = null;
    let beWinRate = null;
    const nonBeShare = count > 0 ? (wins + losses) / count : 0;
    if (winRCount > 0 && lossRCount > 0 && avgLossR > 0) {
      payoffRatio = avgWinR / avgLossR;
      beWinRate = nonBeShare * (avgLossR / (avgWinR + avgLossR)) * 100;
    } else if (wins > 0 && losses > 0 && avgLoss > 0) {
      payoffRatio = avgWin / avgLoss;
      beWinRate = nonBeShare * (avgLoss / (avgWin + avgLoss)) * 100;
    }
    const returnOnClosedRisk = closedRisk > 0 ? (closedRiskNet / closedRisk) * 100 : null;

    let eventRows;
    if (opts && Array.isArray(opts.events)) {
      eventRows = opts.events;
    } else if (inlineEvents) {
      eventRows = sortPnlEvents(inlineEvents);
    } else {
      eventRows = pnlEventsCache.rows;
    }

    let equity = 0, peak = 0, maxDD = 0, maxDDPct = 0;
    for (let i = 0; i < eventRows.length; i++) {
      equity += eventRows[i].pnl;
      if (equity > peak) peak = equity;
      const dd = peak - equity;
      if (dd > maxDD) maxDD = dd;
      const peakBalance = base + peak;
      const ddPct = peakBalance > 0 ? (dd / peakBalance) * 100 : 0;
      if (ddPct > maxDDPct) maxDDPct = ddPct;
    }

    return {
      rows: rows,
      closed: closed,
      count: count,
      partials: partials,
      wins: wins,
      losses: losses,
      be: be,
      winRate: count ? (wins / count) * 100 : 0,
      net: net,
      grossProfit: grossProfit,
      grossLoss: grossLoss,
      avgWin: avgWin,
      avgLoss: avgLoss,
      payoffRatio: payoffRatio,
      beWinRate: beWinRate,
      closedRisk: closedRisk,
      returnOnClosedRisk: returnOnClosedRisk,
      profitFactor: grossLoss < -0.0001 ? grossProfit / Math.abs(grossLoss) : (grossProfit > 0.0001 ? Infinity : 0),
      expectancy: count ? net / count : 0,
      avgR: rCount ? rSum / rCount : 0,
      totalR: rSum,
      rCount: rCount,
      fees: fees,
      maxDD: maxDD,
      maxDDPct: maxDDPct,
      maxWinStreak: maxWinStreak,
      maxLossStreak: maxLossStreak,
      currentStreak: currentType ? { type: currentType, n: currentLen } : null,
      best: best,
      worst: worst,
      avgDiscipline: discCount ? discSum / discCount : 0,
      startBalance: base,
      endBalance: base + net,
      _events: eventRows
    };
  }

  function groupRows(rows, keyFn) {
    const map = new Map();
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      const rawKey = keyFn(row.trade);
      if (Array.isArray(rawKey)) {
        if (!rawKey.length) continue;
        const seen = rawKey.length > 1 ? new Set() : null;
        for (let k = 0; k < rawKey.length; k++) {
          const rawItem = rawKey[k];
          const key = (rawItem === null || rawItem === undefined || rawItem === '') ? '—' : String(rawItem);
          if (seen) {
            if (seen.has(key)) continue;
            seen.add(key);
          }
          let group = map.get(key);
          if (!group) {
            group = { key: key, count: 0, pnl: 0, wins: 0, losses: 0, be: 0, grossProfit: 0, grossLoss: 0, rSum: 0, rCount: 0 };
            map.set(key, group);
          }
          group.count++;
          group.pnl += row.pnl;
          if (row.pnl > 0.004) { group.wins++; group.grossProfit += row.pnl; }
          else if (row.pnl < -0.004) { group.losses++; group.grossLoss += row.pnl; }
          else { group.be++; }
          if (row.r !== null) { group.rSum += row.r; group.rCount++; }
        }
      } else {
        const key = (rawKey === null || rawKey === undefined || rawKey === '') ? '—' : String(rawKey);
        let group = map.get(key);
        if (!group) {
          group = { key: key, count: 0, pnl: 0, wins: 0, losses: 0, be: 0, grossProfit: 0, grossLoss: 0, rSum: 0, rCount: 0 };
          map.set(key, group);
        }
        group.count++;
        group.pnl += row.pnl;
        if (row.pnl > 0.004) { group.wins++; group.grossProfit += row.pnl; }
        else if (row.pnl < -0.004) { group.losses++; group.grossLoss += row.pnl; }
        else { group.be++; }
        if (row.r !== null) { group.rSum += row.r; group.rCount++; }
      }
    }
    return Array.from(map.values()).map(function (group) {
      return {
        key: group.key,
        count: group.count,
        pnl: group.pnl,
        wins: group.wins,
        losses: group.losses,
        be: group.be,
        winRate: group.count ? (group.wins / group.count) * 100 : 0,
        avgR: group.rCount ? group.rSum / group.rCount : 0,
        rCount: group.rCount,
        grossProfit: group.grossProfit,
        grossLoss: group.grossLoss,
        profitFactor: group.grossLoss < -0.0001 ? group.grossProfit / Math.abs(group.grossLoss) : (group.grossProfit > 0.0001 ? Infinity : 0)
      };
    });
  }

  function isoEpochDay(iso) {
    if (typeof iso !== 'string' || iso.length !== 10) return null;
    if (iso.charCodeAt(4) !== 45 || iso.charCodeAt(7) !== 45) return null;
    const c0 = iso.charCodeAt(0), c1 = iso.charCodeAt(1), c2 = iso.charCodeAt(2), c3 = iso.charCodeAt(3);
    const c5 = iso.charCodeAt(5), c6 = iso.charCodeAt(6);
    const c8 = iso.charCodeAt(8), c9 = iso.charCodeAt(9);
    if (c0 < 48 || c0 > 57 || c1 < 48 || c1 > 57 || c2 < 48 || c2 > 57 || c3 < 48 || c3 > 57 ||
        c5 < 48 || c5 > 57 || c6 < 48 || c6 > 57 || c8 < 48 || c8 > 57 || c9 < 48 || c9 > 57) return null;
    const y = (c0 - 48) * 1000 + (c1 - 48) * 100 + (c2 - 48) * 10 + (c3 - 48);
    const m = (c5 - 48) * 10 + (c6 - 48);
    const d = (c8 - 48) * 10 + (c9 - 48);
    // Howard Hinnant civil-from-days inverse (exact proleptic Gregorian day count)
    const yr = y - (m <= 2 ? 1 : 0);
    const era = Math.floor(yr / 400);
    const yoe = yr - era * 400;
    const mp = m > 2 ? m - 3 : m + 9;
    const doy = Math.floor((153 * mp + 2) / 5) + d - 1;
    const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
    return era * 146097 + doe - 719468;
  }

  function decimateDrawdownPoints(points, maxPoints) {
    const len = points.length;
    if (!maxPoints || len <= maxPoints || maxPoints < 4) return points;
    const buckets = Math.max(1, Math.floor((maxPoints - 2) / 2));
    const inner = len - 2;
    const step = inner / buckets;
    const out = [points[0]];
    for (let b = 0; b < buckets; b++) {
      const start = 1 + Math.floor(b * step);
      const end = Math.min(len - 1, 1 + Math.floor((b + 1) * step));
      if (start >= end) continue;
      let minIdx = start;
      let maxIdx = start;
      let minVal = points[start].value;
      let maxVal = points[start].value;
      for (let i = start + 1; i < end; i++) {
        const v = points[i].value;
        if (v < minVal) { minVal = v; minIdx = i; }
        if (v > maxVal) { maxVal = v; maxIdx = i; }
      }
      if (minIdx === maxIdx) {
        out.push(points[minIdx]);
      } else if (minIdx < maxIdx) {
        out.push(points[minIdx], points[maxIdx]);
      } else {
        out.push(points[maxIdx], points[minIdx]);
      }
    }
    out.push(points[len - 1]);
    return out;
  }

  function drawdownSeries(trades, startBalance, options) {
    const opts = options && typeof options === 'object' ? options : null;
    let events;
    if (opts && Array.isArray(opts.events) && !opts.byEntry) {
      events = opts.events;
    } else if (opts && opts.byEntry) {
      const realized = opts.sortedAsc ? (trades || []) : sortTrades((trades || []).filter(hasRealized), 'asc');
      events = [];
      for (let i = 0; i < realized.length; i++) {
        const trade = realized[i];
        const pnl = tradePnl(trade);
        if (pnl !== null) events.push({ trade: trade, date: trade.date || '', pnl: pnl });
      }
    } else if (sameTradeList(pnlEventsCache, trades)) {
      events = pnlEventsCache.rows;
    } else {
      events = buildPnlEvents(trades);
    }
    const base = U.parseNum(startBalance) || 0;
    if (!events.length) {
      return {
        points: [],
        maxDD: 0,
        maxDDPct: 0,
        maxDurationDays: 0,
        maxDurationTrades: 0,
        currentDD: 0,
        currentDDPct: 0
      };
    }
    let equity = 0;
    let peak = 0;
    const initialDate = events[0].date || '';
    let peakDay = isoEpochDay(initialDate);
    let lastDate = '';
    let lastDay = null;
    let maxDD = 0;
    let maxDDPct = 0;
    let maxDurationDays = 0;
    let maxDurationTrades = 0;
    let ddTrades = 0;
    const points = [{
      label: initialDate,
      value: 0,
      dd: 0,
      ddPct: 0,
      equity: base,
      peak: base,
      durationDays: 0,
      durationTrades: 0,
      symbol: ''
    }];

    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      equity += ev.pnl;
      const evDate = ev.date || '';
      let evDay = null;
      if (evDate === lastDate) {
        evDay = lastDay;
      } else if (evDate) {
        evDay = isoEpochDay(evDate);
        lastDate = evDate;
        lastDay = evDay;
      }
      if (equity >= peak - 1e-9) {
        peak = equity;
        if (evDate) peakDay = evDay;
        ddTrades = 0;
      } else {
        ddTrades++;
      }
      const peakBalance = base + peak;
      const curBalance = base + equity;
      const dd = Math.max(0, peak - equity);
      const ddPct = peakBalance > 0 ? (dd / peakBalance) * 100 : 0;
      const durDays = (dd > 0.004 && peakDay !== null && evDay !== null) ? Math.max(0, evDay - peakDay) : 0;
      if (dd > maxDD) maxDD = dd;
      if (ddPct > maxDDPct) maxDDPct = ddPct;
      if (durDays > maxDurationDays) maxDurationDays = durDays;
      if (ddTrades > maxDurationTrades) maxDurationTrades = ddTrades;
      points.push({
        label: evDate,
        value: -ddPct,
        dd: dd,
        ddPct: ddPct,
        equity: curBalance,
        peak: peakBalance,
        durationDays: durDays,
        durationTrades: ddTrades,
        symbol: ev.trade ? ev.trade.symbol : ''
      });
    }

    const last = points[points.length - 1];
    return {
      points: (opts && opts.maxPoints) ? decimateDrawdownPoints(points, opts.maxPoints) : points,
      maxDD: maxDD,
      maxDDPct: maxDDPct,
      maxDurationDays: maxDurationDays,
      maxDurationTrades: maxDurationTrades,
      currentDD: last ? last.dd : 0,
      currentDDPct: last ? last.ddPct : 0
    };
  }

  function balanceAll() {
    const acc = activeAccount();
    const base = U.parseNum(state.settings.startBalance) || 0;
    const adj = accountBalanceAdjustment(acc, 'current');
    const isProp = isPropAccount(acc);
    const activeStage = isProp ? activePropStage(acc) : null;
    const stageKey = activeStage ? activeStage.id : '';
    const trades = state.trades;
    if (sameTradeList(balanceCache, trades) &&
        balanceCache.base === base &&
        balanceCache.adj === adj &&
        balanceCache.stageKey === stageKey) {
      return balanceCache.value;
    }
    let net = 0;
    if (!isProp) {
      if (sameTradeList(dayPnlCache, trades)) {
        net = dayPnlCache.totalPnl;
      } else {
        for (let i = 0; i < trades.length; i++) {
          const pnl = tradePnl(trades[i]);
          if (pnl !== null) net += pnl;
        }
      }
    } else {
      const stageTrades = tradesForPropStage(trades, acc, 'current');
      for (let i = 0; i < stageTrades.length; i++) {
        const pnl = tradePnl(stageTrades[i]);
        if (pnl !== null) net += pnl;
      }
    }
    const value = base + adj + net;
    balanceCache = {
      rev: cacheRevision,
      trades: trades,
      len: trades.length,
      first: trades[0],
      last: trades[trades.length - 1],
      base: base,
      adj: adj,
      stageKey: stageKey,
      value: value
    };
    return value;
  }

  function riskCapital(modeOrSettings) {
    const mode = typeof modeOrSettings === 'string'
      ? modeOrSettings
      : ((modeOrSettings && modeOrSettings.riskBase) || (state.settings && state.settings.riskBase));
    if (mode === 'initial') return U.parseNum(state.settings.startBalance) || 0;
    return balanceAll();
  }

  function storageSize() {
    if (storageSizeCache && storageSizeCache.rev === cacheRevision) return storageSizeCache.size;
    try {
      const size = utf8ByteLength(JSON.stringify(root));
      if (size === null) return 0;
      storageSizeCache = { rev: cacheRevision, size: size };
      return size;
    } catch (err) { return 0; }
  }

  NS.store = {
    KEY: KEY,
    META_KEY: META_KEY,
    SYNC_KEY: SYNC_KEY,
    TAB_ID: TAB_ID,
    SCHEMA_VERSION: SCHEMA_VERSION,
    DEFAULT_ACCOUNT_NAME: DEFAULT_ACCOUNT_NAME,
    DEFAULT_SETTINGS: DEFAULT_SETTINGS,
    MAX_EXITS: MAX_EXITS,
    MAX_ENTRIES: MAX_ENTRIES,
    MAX_FEE_PRESETS: MAX_FEE_PRESETS,
    MAX_CHECKLIST: MAX_CHECKLIST,
    MAX_SCREENSHOTS: MAX_SCREENSHOTS,
    MAX_ACCOUNTS: MAX_ACCOUNTS,
    MAX_PROP_STAGES: MAX_PROP_STAGES,
    MULTIPLIER_MIN: MULTIPLIER_MIN,
    MULTIPLIER_MAX: MULTIPLIER_MAX,
    QTY_EPSILON: QTY_EPSILON,
    get state() { return state; },
    get loadError() { return loadError; },
    get needsMigration() { return pendingMigration; },
    get usesIdbJournal() { return idbJournalActive; },
    get revision() { return storageRevision; },
    get lastSaveConflict() { return lastSaveConflict; },
    hasStored: hasStored,
    isJournalData: isJournalData,
    analyzeImport: analyzeImport,
    load: load,
    getRaw: getRaw,
    clearRaw: clearRaw,
    save: save,
    replaceData: replaceData,
    setDemo: setDemo,
    resetData: resetData,
    activeAccount: activeAccount,
    accountById: accountById,
    setActiveAccount: setActiveAccount,
    addAccount: addAccount,
    updateAccount: updateAccount,
    setAccountBalance: setAccountBalance,
    advancePropStage: advancePropStage,
    isPropAccount: isPropAccount,
    isPropBreached: isPropBreached,
    evaluatePropBreach: evaluatePropBreach,
    applyPropBreachCheck: applyPropBreachCheck,
    reopenPropAccount: reopenPropAccount,
    activePropStage: activePropStage,
    propStageById: propStageById,
    accountBalanceAdjustment: accountBalanceAdjustment,
    tradesForPropStage: tradesForPropStage,
    propStageProgress: propStageProgress,
    exportAccountSnapshot: exportAccountSnapshot,
    exportTradeSnapshot: exportTradeSnapshot,
    renameAccount: renameAccount,
    deleteAccount: deleteAccount,
    saveScreenshot: saveScreenshotData,
    screenshotSource: screenshotSource,
    tradeScreenshots: tradeScreenshots,
    migrateScreenshots: migrateScreenshots,
    gcScreenshots: gcScreenshots,
    requestPersistentStorage: requestPersistentStorage,
    requestPersistentStorageOnce: requestPersistentStorageOnce,
    supportsPersistentStorage: supportsPersistentStorage,
    isStoragePersisted: isStoragePersisted,
    storageEstimate: storageEstimate,
    exportSnapshot: exportSnapshot,
    tradeEntries: tradeEntries,
    weightedEntry: weightedEntry,
    tradeExits: tradeExits,
    exitedQty: exitedQty,
    remainingQty: remainingQty,
    isClosed: isClosed,
    isPartial: isPartial,
    allocateExitFees: allocateExitFees,
    hasRealized: hasRealized,
    weightedExit: weightedExit,
    tradePnl: tradePnl,
    tradePnlEvents: tradePnlEvents,
    dayPnlMap: dayPnlMap,
    dayEventPnlMap: dayEventPnlMap,
    dayTrades: dayTrades,
    monthRealizedSummary: monthRealizedSummary,
    pnlEventRows: pnlEventRows,
    invalidateCache: invalidateCache,
    cacheVersion: function () { return cacheRevision; },
    tradeFees: tradeFees,
    tradeRisk: tradeRisk,
    tradeRiskPct: tradeRiskPct,
    positionQtyForRisk: positionQtyForRisk,
    openRisk: openRisk,
    openPortfolioRisk: openPortfolioRisk,
    tradeStatus: tradeStatus,
    tradeR: tradeR,
    normalizeMultiplier: normalizeMultiplier,
    plannedRR: plannedRR,
    sortTrades: sortTrades,
    metrics: metrics,
    drawdownSeries: drawdownSeries,
    groupRows: groupRows,
    balanceAll: balanceAll,
    riskCapital: riskCapital,
    storageSize: storageSize,
    normalizeTrade: normalizeTrade
  };
})();
