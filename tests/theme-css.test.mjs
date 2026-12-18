import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const css = readFileSync(path.join(ROOT, 'css/styles.css'), 'utf8');
const app = readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');

function extractMediaBlock(mediaQuery) {
  const normalizedTarget = mediaQuery.replace(/\s+/g, ' ').trim();
  const re = /@media\s*\(([^)]+)\)\s*\{/g;
  let match;
  while ((match = re.exec(css)) !== null) {
    if (match[1].replace(/\s+/g, ' ').trim() !== normalizedTarget) continue;
    let depth = 1;
    let i = match.index + match[0].length;
    const start = i;
    while (i < css.length && depth > 0) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
      i += 1;
    }
    if (depth === 0) return css.slice(start, i - 1);
  }
  assert.fail('missing @media (' + mediaQuery + ') block');
}

function block(selector, mediaQuery) {
  const source = mediaQuery ? extractMediaBlock(mediaQuery) : css;
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = source.match(new RegExp('(?:^|[},\\s])' + escaped + '(?:\\s*,[^{]*)?\\s*\\{([^}]*)\\}'));
  assert.ok(match, 'missing CSS block for ' + selector + (mediaQuery ? ' in @media (' + mediaQuery + ')' : ''));
  return match[1];
}

test('data cards and journal entries use the selected theme surfaces', function () {
  const kpi = block('.kpi');
  assert.match(kpi, /var\(--card-bg-a\)/);
  assert.match(kpi, /var\(--card-bg-b\)/);

  const note = block('.note-card');
  assert.match(note, /var\(--card-bg-a\)/);
  assert.match(note, /var\(--card-bg-b\)/);
  assert.doesNotMatch(note, /rgba\(20,\s*29,\s*41/);

  const tooltip = block('.chart-tooltip');
  assert.match(tooltip, /background:\s*var\(--panel\)/);
});

test('warnings and secondary values use theme-aware colors', function () {
  assert.match(block('.rule-status.warn'), /color:\s*var\(--amber\)/);
  assert.match(block('.rule-top b'), /color:\s*var\(--text-strong\)/);
  assert.match(block('.legend-row b'), /color:\s*var\(--text-strong\)/);
  assert.match(block('.hb-label'), /color:\s*var\(--text-strong\)/);
});

test('light and dark themes define strong and soft text tones', function () {
  const root = block(':root');
  assert.match(root, /--text-strong:/);
  assert.match(root, /--text-soft:/);
  const light = block(':root[data-theme="light"]');
  assert.match(light, /--text-strong:\s*#243040/);
  assert.match(light, /--text-soft:\s*#41566d/);
});

test('view switching and the sticky header avoid flicker-prone effects', function () {
  assert.doesNotMatch(css, /\.view\.active[^{]*\{[^}]*animation/,
    'views must not animate on every switch: the fade left the screen blank for a frame');
  assert.doesNotMatch(css, /html\s*\{[^}]*scroll-behavior:\s*smooth/,
    'smooth page scrolling makes section changes look like a flash');
  assert.doesNotMatch(block('.topbar'), /backdrop-filter/,
    'the sticky topbar must not blur the page while scrolling in WebView2');
  assert.doesNotMatch(app, /scrollTo\(\{[^}]*behavior:\s*'smooth'/,
    'navigation must return to the top of the section instantly');
});

test('FIX-18: mobile 390px layout preserves circular avatar, non-overlapping toolbar select, and spaced partial badges', function () {
  assert.match(block('.profile-avatar'), /flex-shrink:\s*0/);
  assert.match(block('.exit-remain'), /display:\s*block|margin-left:/);
  const mobileSelect = block('.trades-toolbar .select-wrap select');
  assert.match(mobileSelect, /min-width:\s*140px/);
  assert.match(mobileSelect, /text-overflow:\s*ellipsis/);
});

test('IDEA-02: stylesheet defines @media print rules for period report', function () {
  assert.match(css, /@media\s+print\s*\{/);
  assert.match(css, /\.print-report/);
});

test('M-12 & L-03: mobile .exit-row targets .tj-date-btn without squeezing price and shared surfaces use theme variables', function () {
  for (const mq of ['max-width: 780px', 'max-width: 420px']) {
    const exitRow = block('.exit-row', mq);
    assert.match(exitRow, /grid-template-columns:\s*minmax\(0,\s*1fr\)\s+minmax\(0,\s*1fr\)\s+auto/);
    const dateSpan = block('.exit-row .tj-date-btn', mq);
    assert.match(dateSpan, /grid-column:\s*1\s*\/\s*3/);
  }
  for (const sel of ['.today-pnl', '.data-table thead th', '.setup-chip', '.insight', '.modal-foot', '.storage-stat']) {
    assert.match(block(sel), /background:\s*var\(--hover-bg\)/);
  }
  assert.match(block('#tradesTable tbody tr', 'max-width: 780px'), /border-bottom:\s*1px solid var\(--border\)/);
});
