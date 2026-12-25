(function () {
  'use strict';

  const NS = window.TJ = window.TJ || {};
  const U = NS.utils;
  const MAX_HISTORY_PAGES = 4;
  const HISTORY_PAGE_SIZE = 50;
  const MAX_EVENT_FETCHES = 40;

  function tr(text) {
    return NS.i18n && typeof NS.i18n.t === 'function' ? NS.i18n.t(text) : text;
  }

  function num(value) {
    if (value === null || value === undefined || value === '') return null;
    const parsed = U.parseNum(value);
    return parsed !== null && Number.isFinite(parsed) ? parsed : null;
  }

  function absNum(value) {
    const parsed = num(value);
    return parsed === null ? null : Math.abs(parsed);
  }

  function positiveNum(value) {
    const parsed = absNum(value);
    return parsed !== null && parsed > 0 ? parsed : null;
  }

  function roundPrice(value) {
    if (!Number.isFinite(value)) return null;
    const abs = Math.abs(value);
    if (abs >= 1e15) return Math.round(value);
    const scale = abs < 1e6
      ? 1e9
      : Math.pow(10, Math.max(0, 14 - Math.floor(Math.log10(abs))));
    const rounded = Math.round(value * scale) / scale;
    return rounded === 0 ? 0 : rounded;
  }

  function normalizeTicker(raw) {
    const text = U.asString(raw).trim().toUpperCase().replace(/[^A-Z0-9._/]/g, '');
    return text.replace(/[-/]/g, '').slice(0, 40);
  }

  function buildMarketMap(markets) {
    const map = {};
    (Array.isArray(markets) ? markets : []).forEach(function (market) {
      if (!market || typeof market !== 'object' || !market.id) return;
      const cfg = market.config && typeof market.config === 'object' ? market.config : {};
      const ticker = normalizeTicker(cfg.ticker || (U.asString(cfg.baseAsset) + U.asString(cfg.quoteAsset)) || cfg.name);
      if (ticker) {
        map[String(market.id)] = {
          ticker: ticker,
          baseAsset: U.asString(cfg.baseAsset).trim(),
          quoteAsset: U.asString(cfg.quoteAsset).trim(),
          name: U.asString(cfg.name).trim()
        };
      }
    });
    return map;
  }

  function dateInZone(isoUtc, timeZone, fallbackDate) {
    const utc = U.normalizeUtc(isoUtc);
    if (utc) {
      const zoned = U.utcToZoned(utc, timeZone);
      if (zoned && zoned.date) return zoned.date;
    }
    return fallbackDate || U.todayISO(timeZone);
  }

  function eventExecutionPrice(event) {
    const quote = absNum(event && event.exchangedQuote);
    const base = positiveNum(event && event.exchangedBase);
    if (quote !== null && quote > 0 && base !== null) {
      return roundPrice(quote / base);
    }
    const order = event && event.order && typeof event.order === 'object' ? event.order : null;
    const idxPrice = order ? positiveNum(order.indexPrice) : null;
    if (idxPrice !== null) return roundPrice(idxPrice);
    const trigger = order ? positiveNum(order.triggerPrice) : null;
    return trigger !== null ? roundPrice(trigger) : null;
  }

  function sortEventsAsc(events) {
    const list = Array.isArray(events) ? events : [];
    if (list.length <= 1) return list.slice();
    const decorated = list.map(function (ev, idx) {
      const v = Number(ev && ev.version);
      return {
        ev: ev,
        idx: idx,
        v: Number.isFinite(v) ? v : null,
        ts: Date.parse(ev && ev.lastUpdatedAt ? ev.lastUpdatedAt : '') || 0
      };
    });
    decorated.sort(function (a, b) {
      if (a.v !== null && b.v !== null && a.v !== b.v) return a.v - b.v;
      if (a.ts !== b.ts) return a.ts - b.ts;
      return a.idx - b.idx;
    });
    return decorated.map(function (d) { return d.ev; });
  }

  function positionToTradeDraft(position, events, marketMap, timeZone, existingTrade) {
    if (!position || typeof position !== 'object') return null;
    const externalId = U.asString(position.idx || position.id).trim().slice(0, 80);
    if (!externalId) return null;

    const tz = U.validTimeZone(timeZone) ? timeZone : U.systemTimeZone();
    const openedUtc = U.normalizeUtc(position.openedAt);
    const openedZoned = openedUtc ? U.utcToZoned(openedUtc, tz) : null;
    const openDate = openedZoned ? openedZoned.date : U.todayISO(tz);
    const openTime = openedZoned ? openedZoned.time : '';

    const marketEntry = marketMap && position.market ? marketMap[String(position.market)] : null;
    const symbol = (marketEntry && marketEntry.ticker)
      || normalizeTicker(position.symbol || position.ticker)
      || ('UPSCALE-' + U.asString(position.market || externalId).slice(0, 8).toUpperCase());
    if (!symbol) return null;

    const side = position.direction === 'short' ? 'short' : 'long';
    const orderedEvents = sortEventsAsc(events);
    const entries = [];
    const exits = [];
    let initialStop = null;
    let currentStop = null;
    let target = null;
    let eventFeesSum = 0;
    let hasEventFees = false;

    orderedEvents.forEach(function (ev, idx) {
      if (!ev || typeof ev !== 'object') return;
      const evName = U.asString(ev.eventName);
      const evDate = dateInZone(ev.lastUpdatedAt || ev.closedAt || ev.openedAt, tz, openDate);
      const evFee = absNum(ev.feeInEvent);
      if (evFee !== null) {
        eventFeesSum += evFee;
        hasEventFees = true;
      }
      const order = ev.order && typeof ev.order === 'object' ? ev.order : null;
      if (order) {
        const sl = positiveNum(order.stopTriggerPrice);
        if (sl !== null) {
          if (initialStop === null) initialStop = roundPrice(sl);
          currentStop = roundPrice(sl);
        }
        const tp = positiveNum(order.takeTriggerPrice);
        if (tp !== null) target = roundPrice(tp);
      }

      if (evName === 'increasePosition') {
        const qty = positiveNum(ev.exchangedBase) || positiveNum(ev.size);
        const price = eventExecutionPrice(ev);
        if (qty !== null && price !== null) {
          entries.push({
            id: 'up-in-' + externalId.slice(0, 24) + '-' + (ev.version !== undefined ? ev.version : idx),
            qty: roundPrice(qty),
            price: price,
            date: evDate
          });
        }
      } else if (evName === 'closePosition' || evName === 'liquidate' || evName === 'forceClose') {
        const qty = positiveNum(ev.exchangedBase);
        const price = eventExecutionPrice(ev);
        if (qty !== null && price !== null) {
          exits.push({
            id: 'up-out-' + externalId.slice(0, 24) + '-' + (ev.version !== undefined ? ev.version : idx),
            qty: roundPrice(qty),
            price: price,
            date: evDate,
            fees: evFee !== null ? roundPrice(evFee) : 0
          });
        }
      }
    });

    const summarySize = positiveNum(position.size);
    const summaryNotional = positiveNum(position.notional);
    const summaryEntry = (summarySize !== null && summaryNotional !== null)
      ? roundPrice(summaryNotional / summarySize)
      : null;

    let entryPrice = summaryEntry;
    let qty = summarySize;
    if (!entries.length && existingTrade && Array.isArray(existingTrade.entries) && existingTrade.entries.length) {
      existingTrade.entries.forEach(function (leg, idx) {
        const legQty = positiveNum(leg && leg.qty);
        const legPrice = positiveNum(leg && leg.price);
        if (legQty !== null && legPrice !== null) {
          entries.push({
            id: U.asString(leg.id).trim() || ('up-in-' + externalId.slice(0, 24) + '-' + idx),
            qty: roundPrice(legQty),
            price: roundPrice(legPrice),
            date: U.validDateISO(leg.date) || openDate
          });
        }
      });
    }
    if (entries.length) {
      let totalQty = 0;
      let weighted = 0;
      entries.forEach(function (leg) {
        totalQty += leg.qty;
        weighted += leg.qty * leg.price;
      });
      if (totalQty > 0) {
        qty = roundPrice(totalQty);
        entryPrice = roundPrice(weighted / totalQty);
      }
    }
    if ((entryPrice === null || qty === null || qty <= 0) && existingTrade) {
      if (entryPrice === null) {
        const prevEntry = positiveNum(existingTrade.entry);
        if (prevEntry !== null) entryPrice = roundPrice(prevEntry);
      }
      if (qty === null || qty <= 0) {
        const prevQty = positiveNum(existingTrade.qty);
        if (prevQty !== null) qty = roundPrice(prevQty);
      }
    }

    const totalFees = absNum(position.fee);
    const fees = totalFees !== null ? roundPrice(totalFees) : (hasEventFees ? roundPrice(eventFeesSum) : 0);

    // Fallback for closed positions when event history wasn't fetched
    const isClosed = position.status === 'closed' || position.status === 'liquidated';
    if (isClosed && !exits.length && qty !== null && entryPrice !== null) {
      let fallbackExitPrice = eventExecutionPrice(position);
      const realizedPnl = num(position.pnl);
      if (fallbackExitPrice === null && realizedPnl !== null && qty > 0) {
        const gross = realizedPnl + (fees || 0);
        const diff = gross / qty;
        const computed = side === 'long' ? entryPrice + diff : entryPrice - diff;
        if (Number.isFinite(computed) && computed > 0) fallbackExitPrice = roundPrice(computed);
      }
      if (fallbackExitPrice !== null) {
        exits.push({
          id: 'up-out-' + externalId.slice(0, 24) + '-close',
          qty: qty,
          price: fallbackExitPrice,
          date: dateInZone(position.closedAt || position.lastUpdatedAt, tz, openDate),
          fees: fees || 0
        });
      }
    }

    if (entryPrice === null || qty === null || qty <= 0) return null;

    const draft = {
      externalSource: 'upscale',
      externalId: externalId,
      date: openDate,
      time: openTime,
      timeUtc: openedUtc,
      symbol: symbol,
      side: side,
      entry: entryPrice,
      qty: qty,
      multiplier: 1,
      fees: fees || 0,
      stop: initialStop,
      currentStop: currentStop !== null && currentStop !== initialStop ? currentStop : null,
      target: target,
      entries: entries.length > 1 ? entries : [],
      exits: exits
    };
    return draft;
  }

  function syncSignature(trade) {
    if (!trade) return '';
    return JSON.stringify({
      date: trade.date,
      time: trade.time,
      timeUtc: trade.timeUtc,
      symbol: trade.symbol,
      side: trade.side,
      entry: trade.entry,
      exit: trade.exit,
      qty: trade.qty,
      fees: trade.fees,
      stop: trade.stop,
      currentStop: trade.currentStop,
      target: trade.target,
      entries: (trade.entries || []).map(function (e) { return [e.qty, e.price, e.date]; }),
      exits: (trade.exits || []).map(function (e) { return [e.qty, e.price, e.date, e.fees]; })
    });
  }

  function mergePositionsIntoTrades(existingTrades, drafts, storeApi, timeZone, options) {
    options = options || {};
    const list = Array.isArray(existingTrades) ? existingTrades.slice() : [];
    const byExternalId = new Map();
    list.forEach(function (trade, index) {
      if (trade && trade.externalSource === 'upscale' && trade.externalId) {
        byExternalId.set(trade.externalId, index);
      }
    });

    let added = 0;
    let updated = 0;
    let unchanged = 0;

    (Array.isArray(drafts) ? drafts : []).forEach(function (draft) {
      if (!draft || !draft.externalId) return;
      const existingIdx = byExternalId.get(draft.externalId);
      if (existingIdx === undefined) {
        const createInput = options.propStageId
          ? Object.assign({}, draft, { propStageId: options.propStageId })
          : draft;
        const created = storeApi.normalizeTrade(createInput, { timeZone: timeZone });
        if (!created) return;
        byExternalId.set(draft.externalId, list.length);
        list.push(created);
        added++;
        return;
      }

      const current = list[existingIdx];
      const mergedRaw = Object.assign({}, current, {
        id: current.id,
        externalSource: 'upscale',
        externalId: draft.externalId,
        date: draft.date,
        time: draft.time,
        timeUtc: draft.timeUtc || current.timeUtc,
        symbol: draft.symbol,
        side: draft.side,
        entry: draft.entry,
        qty: draft.qty,
        fees: draft.fees,
        entries: draft.entries,
        exits: draft.exits,
        stop: current.stop !== null && current.stop !== undefined ? current.stop : draft.stop,
        currentStop: draft.currentStop !== null && draft.currentStop !== undefined ? draft.currentStop : current.currentStop,
        target: current.target !== null && current.target !== undefined ? current.target : draft.target,
        // Preserve manual trader annotations
        setup: current.setup,
        emotion: current.emotion,
        discipline: current.discipline,
        tags: current.tags,
        notes: current.notes,
        checklist: current.checklist,
        screenshot: current.screenshot,
        screenshots: current.screenshots
      });
      const normalized = storeApi.normalizeTrade(mergedRaw, { timeZone: timeZone });
      if (!normalized) return;
      if (syncSignature(current) === syncSignature(normalized)) {
        unchanged++;
        return;
      }
      list[existingIdx] = normalized;
      updated++;
    });

    return {
      trades: list,
      added: added,
      updated: updated,
      unchanged: unchanged,
      changed: added > 0 || updated > 0
    };
  }

  function extractApiBalance(upscaleAccount) {
    if (!upscaleAccount || typeof upscaleAccount !== 'object') return null;
    const candidates = [
      upscaleAccount.accountBalance,
      upscaleAccount.currentEquity,
      upscaleAccount.initialAccountBalance
    ];
    for (let i = 0; i < candidates.length; i++) {
      const val = num(candidates[i]);
      if (val !== null && val >= 0) return Math.round(val * 100) / 100;
    }
    return null;
  }

  function syncAccountBalance(targetAccount, upscaleAccount, storeApi) {
    if (!targetAccount || !targetAccount.settings || !storeApi) {
      return { changed: false, apiBalance: null };
    }
    const apiBalance = extractApiBalance(upscaleAccount);
    if (apiBalance === null) {
      return { changed: false, apiBalance: null };
    }
    if (typeof storeApi.isPropAccount === 'function' && storeApi.isPropAccount(targetAccount)) {
      const activeStage = typeof storeApi.activePropStage === 'function'
        ? storeApi.activePropStage(targetAccount)
        : null;
      if (!activeStage) {
        return { changed: false, apiBalance: apiBalance };
      }
      const stageTrades = typeof storeApi.tradesForPropStage === 'function'
        ? storeApi.tradesForPropStage(targetAccount.trades, targetAccount, 'current')
        : (Array.isArray(targetAccount.trades) ? targetAccount.trades : []);
      let realizedPnl = 0;
      stageTrades.forEach(function (trade) {
        const pnl = typeof storeApi.tradePnl === 'function' ? storeApi.tradePnl(trade) : null;
        if (pnl !== null && Number.isFinite(pnl)) realizedPnl += pnl;
      });
      const startBalance = num(targetAccount.settings.startBalance) || 0;
      const desiredAdj = Math.round((apiBalance - startBalance - realizedPnl) * 100) / 100;
      const normalizedAdj = Math.abs(desiredAdj) < 0.005 ? 0 : desiredAdj;
      const currentAdj = num(activeStage.balanceAdjustment) || 0;
      if (Math.abs(normalizedAdj - currentAdj) < 0.01) {
        return { changed: false, apiBalance: apiBalance, startBalance: startBalance };
      }
      activeStage.balanceAdjustment = normalizedAdj;
      if (typeof storeApi.invalidateCache === 'function') storeApi.invalidateCache();
      return { changed: true, apiBalance: apiBalance, startBalance: startBalance };
    }
    let realizedPnl = 0;
    (Array.isArray(targetAccount.trades) ? targetAccount.trades : []).forEach(function (trade) {
      const pnl = typeof storeApi.tradePnl === 'function' ? storeApi.tradePnl(trade) : null;
      if (pnl !== null && Number.isFinite(pnl)) realizedPnl += pnl;
    });
    const desiredStart = Math.max(0, Math.round((apiBalance - realizedPnl) * 100) / 100);
    const currentStart = num(targetAccount.settings.startBalance) || 0;
    const hasAdj = targetAccount.settings.balanceAdjustment !== undefined && Math.abs(num(targetAccount.settings.balanceAdjustment) || 0) >= 0.005;
    if (Math.abs(desiredStart - currentStart) < 0.01 && !hasAdj) {
      return { changed: false, apiBalance: apiBalance, startBalance: currentStart };
    }
    targetAccount.settings.startBalance = desiredStart;
    if (hasAdj) delete targetAccount.settings.balanceAdjustment;
    if (typeof storeApi.invalidateCache === 'function') storeApi.invalidateCache();
    return { changed: true, apiBalance: apiBalance, startBalance: desiredStart };
  }

  function isClosedPositionStatus(status) {
    return status === 'closed' || status === 'liquidated';
  }

  function isUnchangedClosedPosition(pos, existingTrade, storeApi, timeZone) {
    if (!pos || !existingTrade) return false;
    if (!isClosedPositionStatus(pos.status)) return false;
    const tradeStatus = typeof storeApi.tradeStatus === 'function'
      ? storeApi.tradeStatus(existingTrade)
      : ((Array.isArray(existingTrade.exits) && existingTrade.exits.length) ? 'closed' : 'open');
    if (tradeStatus !== 'closed') return false;

    const posFees = absNum(pos.fee);
    const existingFees = num(existingTrade.fees) || 0;
    if (posFees !== null && Math.abs(roundPrice(posFees) - existingFees) > 1e-6) {
      return false;
    }

    const tz = U.validTimeZone(timeZone) ? timeZone : U.systemTimeZone();
    const posCloseIso = pos.closedAt || pos.lastUpdatedAt;
    if (posCloseIso) {
      const posCloseDate = dateInZone(posCloseIso, tz, existingTrade.date);
      const exits = Array.isArray(existingTrade.exits) ? existingTrade.exits : [];
      const lastExitDate = exits.length && exits[exits.length - 1].date
        ? exits[exits.length - 1].date
        : existingTrade.date;
      if (posCloseDate && lastExitDate && posCloseDate !== lastExitDate) {
        return false;
      }
    }

    const posPnl = num(pos.pnl);
    if (posPnl !== null && typeof storeApi.tradePnl === 'function') {
      const existingNetPnl = storeApi.tradePnl(existingTrade);
      if (existingNetPnl !== null) {
        const existingGrossPnl = existingNetPnl + existingFees;
        if (Math.abs(posPnl - existingNetPnl) > 0.02 && Math.abs(posPnl - existingGrossPnl) > 0.02) {
          return false;
        }
      }
    }

    return true;
  }

  function positionSortTime(pos) {
    const raw = pos && (pos.closedAt || pos.lastUpdatedAt || pos.openedAt);
    const ts = raw ? Date.parse(raw) : 0;
    return Number.isFinite(ts) ? ts : 0;
  }

  async function syncAccount(desktop, storeApi, tjAccountId, upscaleAccountId, options) {
    options = options || {};
    if (!desktop || typeof desktop.upscaleRequest !== 'function') {
      throw new Error(tr('Интеграция Upscale доступна только в настольном приложении.'));
    }
    const account = storeApi.accountById(tjAccountId);
    if (!account) {
      throw new Error(tr('Счёт TradeJournal не найден.'));
    }
    const timeZone = (account.settings && account.settings.timezone) || U.systemTimeZone();
    const existingByExternalId = new Map();
    (Array.isArray(account.trades) ? account.trades : []).forEach(function (trade) {
      if (trade && trade.externalSource === 'upscale' && trade.externalId) {
        existingByExternalId.set(trade.externalId, trade);
      }
    });

    let matchedAccount = options.upscaleAccount || null;
    const accountsPromise = (!matchedAccount && options.syncBalance)
      ? desktop.upscaleRequest(tjAccountId, { kind: 'accounts' }).catch(function () { return null; })
      : Promise.resolve(null);
    const marketsPromise = desktop.upscaleRequest(tjAccountId, {
      kind: 'markets',
      id: upscaleAccountId
    });
    const activePromise = desktop.upscaleRequest(tjAccountId, {
      kind: 'active',
      id: upscaleAccountId
    });
    const firstHistoryPromise = desktop.upscaleRequest(tjAccountId, {
      kind: 'history',
      id: upscaleAccountId,
      limit: HISTORY_PAGE_SIZE,
      offset: 0
    });

    const initialResults = await Promise.all([accountsPromise, marketsPromise, activePromise, firstHistoryPromise]);
    const accountsRaw = initialResults[0];
    const marketsRaw = initialResults[1];
    const activeRaw = initialResults[2];
    let historyPage = initialResults[3];

    if (!matchedAccount && options.syncBalance && Array.isArray(accountsRaw)) {
      matchedAccount = accountsRaw.find(function (a) {
        return a && String(a.accountId || '') === String(upscaleAccountId || '');
      }) || null;
    }
    const marketMap = buildMarketMap(marketsRaw);

    const positionsById = new Map();
    const recordPos = function (pos) {
      if (!pos || typeof pos !== 'object') return;
      const id = U.asString(pos.idx || pos.id).trim();
      if (!id) return;
      const prev = positionsById.get(id);
      if (!prev || Number(pos.version || 0) >= Number(prev.version || 0)) {
        positionsById.set(id, pos);
      }
    };

    (Array.isArray(activeRaw) ? activeRaw : []).forEach(recordPos);

    for (let page = 0; page < MAX_HISTORY_PAGES; page++) {
      if (page > 0) {
        historyPage = await desktop.upscaleRequest(tjAccountId, {
          kind: 'history',
          id: upscaleAccountId,
          limit: HISTORY_PAGE_SIZE,
          offset: page * HISTORY_PAGE_SIZE
        });
      }
      const items = historyPage && Array.isArray(historyPage.data)
        ? historyPage.data
        : (Array.isArray(historyPage) ? historyPage : []);
      items.forEach(recordPos);
      const totalCount = historyPage && Number.isFinite(Number(historyPage.totalCount))
        ? Number(historyPage.totalCount)
        : items.length;
      if (items.length < HISTORY_PAGE_SIZE || page * HISTORY_PAGE_SIZE + items.length >= totalCount) break;
    }

    const positions = Array.from(positionsById.values());
    const highPriority = [];
    const normalPriority = [];
    let unchangedSkipped = 0;

    positions.forEach(function (pos, index) {
      const posId = U.asString(pos.idx || pos.id).trim();
      const existingTrade = posId ? existingByExternalId.get(posId) : null;
      if (isUnchangedClosedPosition(pos, existingTrade, storeApi, timeZone)) {
        unchangedSkipped++;
        return;
      }
      const existingClosed = existingTrade
        && (typeof storeApi.tradeStatus === 'function'
          ? storeApi.tradeStatus(existingTrade) === 'closed'
          : (Array.isArray(existingTrade.exits) && existingTrade.exits.length > 0));
      const isHigh = !isClosedPositionStatus(pos.status) || (existingTrade && !existingClosed);
      const item = { pos: pos, posId: posId, existingTrade: existingTrade, index: index, sortTime: isHigh ? 0 : positionSortTime(pos) };
      if (isHigh) highPriority.push(item);
      else normalPriority.push(item);
    });

    normalPriority.sort(function (a, b) {
      const diff = b.sortTime - a.sortTime;
      return diff !== 0 ? diff : a.index - b.index;
    });

    const orderedPositions = highPriority.concat(normalPriority);
    const toFetch = [];
    for (let i = 0; i < orderedPositions.length && toFetch.length < MAX_EVENT_FETCHES; i++) {
      if (orderedPositions[i].posId) toFetch.push(i);
    }
    const eventResults = new Array(orderedPositions.length);
    const fetchPool = Math.min(4, toFetch.length);
    let fetchCursor = 0;
    async function eventWorker() {
      while (fetchCursor < toFetch.length) {
        const orderIdx = toFetch[fetchCursor++];
        const posId = orderedPositions[orderIdx].posId;
        try {
          const rawEvents = await desktop.upscaleRequest(tjAccountId, {
            kind: 'positionEvents',
            id: posId
          });
          eventResults[orderIdx] = { events: Array.isArray(rawEvents) ? rawEvents : [], failed: false };
        } catch (err) {
          eventResults[orderIdx] = { events: [], failed: true };
        }
      }
    }
    if (fetchPool > 0) {
      const workers = [];
      for (let w = 0; w < fetchPool; w++) workers.push(eventWorker());
      await Promise.all(workers);
    }

    const drafts = [];
    for (let i = 0; i < orderedPositions.length; i++) {
      const item = orderedPositions[i];
      const pos = item.pos;
      const existingTrade = item.existingTrade;
      const res = eventResults[i];
      const events = res ? res.events : [];
      const eventFetchFailed = res ? res.failed : false;
      if (eventFetchFailed && !isClosedPositionStatus(pos.status) && existingTrade) {
        unchangedSkipped++;
        continue;
      }
      const draft = positionToTradeDraft(pos, events, marketMap, timeZone, existingTrade);
      if (draft) drafts.push(draft);
    }

    // Re-lookup target account in case accounts changed during network I/O
    const targetAccount = storeApi.accountById(tjAccountId);
    if (!targetAccount) {
      return {
        added: 0,
        updated: 0,
        unchanged: 0,
        total: positions.length,
        balanceChanged: false,
        apiBalance: null,
        changed: false
      };
    }
    const activeStage = (typeof storeApi.isPropAccount === 'function' && storeApi.isPropAccount(targetAccount) && typeof storeApi.activePropStage === 'function')
      ? storeApi.activePropStage(targetAccount)
      : null;
    const merged = mergePositionsIntoTrades(targetAccount.trades, drafts, storeApi, timeZone, {
      propStageId: activeStage ? activeStage.id : ''
    });
    if (merged.changed) {
      targetAccount.trades = merged.trades;
      targetAccount.demo = false;
      storeApi.invalidateCache();
    }
    const balanceRes = matchedAccount
      ? syncAccountBalance(targetAccount, matchedAccount, storeApi)
      : { changed: false, apiBalance: null };
    if (balanceRes.changed) {
      targetAccount.demo = false;
    }
    return {
      added: merged.added,
      updated: merged.updated,
      unchanged: merged.unchanged + unchangedSkipped,
      total: positions.length,
      balanceChanged: balanceRes.changed,
      apiBalance: balanceRes.apiBalance,
      changed: merged.changed || balanceRes.changed
    };
  }

  NS.upscale = {
    buildMarketMap: buildMarketMap,
    positionToTradeDraft: positionToTradeDraft,
    mergePositionsIntoTrades: mergePositionsIntoTrades,
    extractApiBalance: extractApiBalance,
    syncAccountBalance: syncAccountBalance,
    syncAccount: syncAccount
  };
})();
