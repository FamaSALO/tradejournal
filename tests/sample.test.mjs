import test from 'node:test';
import assert from 'node:assert/strict';
import { loadTradeJournal } from './helpers/load-tj.mjs';

test('TJ.sample.generate produces valid demo data accepted by replaceData and metrics (H-04)', async function () {
  const { TJ } = loadTradeJournal(['js/sample.js']);
  const sample = TJ.sample;
  const store = TJ.store;

  assert.equal(typeof sample.generate, 'function');
  const data = sample.generate();
  assert.equal(data.demo, true);
  assert.ok(Array.isArray(data.trades) && data.trades.length >= 20);
  assert.ok(Array.isArray(data.notes) && data.notes.length >= 1);

  const stats = store.analyzeImport(data);
  assert.equal(stats.trades, data.trades.length);
  assert.equal(stats.tradesAccepted, data.trades.length);
  assert.equal(stats.tradesDropped, 0);
  assert.equal(stats.notes, data.notes.length);
  assert.equal(stats.notesAccepted, data.notes.length);
  assert.equal(stats.notesDropped, 0);

  const ok = await store.replaceData(data, { strictDate: true });
  assert.equal(ok, true);
  assert.equal(store.state.version, store.SCHEMA_VERSION);
  assert.equal(store.state.accounts.length, 1);
  assert.equal(store.state.trades.length, data.trades.length);
  assert.equal(store.state.notes.length, data.notes.length);
  assert.equal(store.state.demo, true);

  const metrics = store.metrics(store.state.trades, store.state.settings.startBalance);
  assert.ok(metrics.count > 0);
  assert.ok(metrics.partials > 0);
  assert.ok(metrics.closed.length > 0);
  assert.equal(Number.isFinite(metrics.net), true);
  assert.equal(Number.isFinite(metrics.endBalance), true);
  assert.equal(metrics.endBalance, store.balanceAll());
  assert.ok(metrics.maxDD >= 0);

  const openRisk = store.openPortfolioRisk(store.state.trades, store.balanceAll());
  assert.ok(openRisk.openCount > 0);
  assert.equal(Number.isFinite(openRisk.totalRisk), true);
});

test('TJ.sample.generate is deterministic for a fixed seed', function () {
  const { TJ } = loadTradeJournal(['js/sample.js']);
  const first = TJ.sample.generate(42);
  const second = TJ.sample.generate(42);

  assert.equal(first.trades.length, second.trades.length);
  assert.equal(first.notes.length, second.notes.length);
  assert.deepEqual(
    first.trades.map(function (t) { return [t.date, t.time, t.symbol, t.side, t.entry, t.qty]; }),
    second.trades.map(function (t) { return [t.date, t.time, t.symbol, t.side, t.entry, t.qty]; })
  );
  assert.deepEqual(
    first.notes.map(function (n) { return [n.date, n.mood, n.title]; }),
    second.notes.map(function (n) { return [n.date, n.mood, n.title]; })
  );
});
