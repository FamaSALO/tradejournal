import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { loadTradeJournal } from './helpers/load-tj.mjs';
import { fakeDocument } from './helpers/fake-dom.mjs';

test('TJ.pdf.buildPdfFromJpegs produces a valid multi-page PDF 1.4 binary', function () {
  const { TJ } = loadTradeJournal();
  assert.ok(TJ.pdf && typeof TJ.pdf.buildPdfFromJpegs === 'function');

  // Minimal JPEG-like byte slices for structural PDF verification
  const page1 = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
  const page2 = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0xff, 0xd9]);

  const bytes = TJ.pdf.buildPdfFromJpegs([
    { widthPt: 595.28, heightPt: 841.89, widthPx: 1240, heightPx: 1754, jpegBytes: page1 },
    { widthPt: 595.28, heightPt: 841.89, widthPx: 1240, heightPx: 1754, jpegBytes: page2 }
  ]);

  assert.ok(ArrayBuffer.isView(bytes) && bytes.constructor && bytes.constructor.name === 'Uint8Array');
  const text = new TextDecoder('latin1').decode(bytes);
  assert.ok(text.startsWith('%PDF-1.4\n'));
  assert.match(text, /\/Type \/Catalog/);
  assert.match(text, /\/Type \/Pages \/Kids \[3 0 R 6 0 R\] \/Count 2/);
  assert.match(text, /\/Filter \/DCTDecode \/Length 12/);
  assert.match(text, /\/Filter \/DCTDecode \/Length 13/);
  assert.match(text, /xref\n0 9\n/);
  assert.ok(text.trimEnd().endsWith('%%EOF'));
});

test('TJ.pdf.buildPdfFromJpegs throws when pages array is empty', function () {
  const { TJ } = loadTradeJournal();
  assert.throws(function () {
    TJ.pdf.buildPdfFromJpegs([]);
  });
});

test('L-09: TJ.pdf.buildPdfFromJpegs accepts cross-realm Uint8Array instances', function () {
  const { TJ } = loadTradeJournal();
  const foreignBytes = vm.runInNewContext('new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xd9])');
  const bytes = TJ.pdf.buildPdfFromJpegs([
    { widthPt: 595.28, heightPt: 841.89, widthPx: 1240, heightPx: 1754, jpegBytes: foreignBytes }
  ]);
  const text = new TextDecoder('latin1').decode(bytes);
  assert.match(text, /\/Filter \/DCTDecode \/Length 6/);
});

test('M-11: renderReportCanvases paginates tall >1 page journal notes without corrupting y cursor', function () {
  const canvases = [];
  const doc = fakeDocument();
  doc.createElement = function (tag) {
    if (tag !== 'canvas') return {};
    const textCalls = [];
    const rectCalls = [];
    const ctx = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      lineJoin: '',
      lineCap: '',
      font: '',
      textAlign: '',
      textBaseline: '',
      fillRect: function (x, y, w, h) { rectCalls.push({ x: x, y: y, w: w, h: h }); },
      fillText: function (text, x, y) { textCalls.push({ text: String(text), x: x, y: y }); },
      measureText: function (text) { return { width: String(text || '').length * 8 }; },
      beginPath: function () {},
      moveTo: function () {},
      lineTo: function () {},
      quadraticCurveTo: function () {},
      closePath: function () {},
      fill: function () {},
      stroke: function () {}
    };
    const canvas = {
      width: 0,
      height: 0,
      _textCalls: textCalls,
      _rectCalls: rectCalls,
      getContext: function () { return ctx; }
    };
    canvases.push(canvas);
    return canvas;
  };
  const { TJ } = loadTradeJournal(
    ['js/preferences.js', 'js/i18n-en.js', 'js/i18n.js', 'js/utils.js', 'js/pdf.js'],
    { globals: { document: doc } }
  );

  const tallText = Array.from({ length: 130 }, function (_, i) {
    return 'Tall journal line ' + (i + 1) + ' with details';
  }).join('\n');

  const rendered = TJ.pdf.renderReportCanvases({
    title: 'Period Report',
    accountName: 'Main',
    generatedLabel: '2026-04-10',
    metaLabel: '2026-04-01 - 2026-04-10',
    kpis: [
      { label: 'Net PnL', value: '+$500', tone: 'pos' },
      { label: 'Winrate', value: '60%', tone: 'pos' }
    ],
    eqPoints: [
      { label: '2026-04-01', value: 10000 },
      { label: '2026-04-10', value: 10500 }
    ],
    setupRows: [],
    emotionRows: [],
    notes: [
      { dateLabel: '2026-04-02', moodLabel: 'Calm', title: 'Short before', text: 'Short intro note' },
      { dateLabel: '2026-04-05', moodLabel: 'Focus', title: 'Tall multi-page note', text: tallText },
      { dateLabel: '2026-04-09', moodLabel: 'Good', title: 'After tall note', text: 'Closing note after tall entry' }
    ]
  });

  assert.ok(rendered.length >= 3, 'tall note should span across pages');
  let afterTallFound = false;
  rendered.forEach(function (canvas) {
    canvas._textCalls.forEach(function (call) {
      assert.ok(Number.isFinite(call.y) && call.y >= 64 && call.y <= 1708,
        'text y out of page bounds: ' + call.y + ' for "' + call.text + '"');
      if (call.text === 'Closing note after tall entry') {
        afterTallFound = true;
        assert.ok(call.y < 1668, 'note after tall note must stay above page footer, got y=' + call.y);
      }
    });
  });
  assert.equal(afterTallFound, true, 'note after tall note must be rendered');
});
