import test from 'node:test';
import assert from 'node:assert/strict';
import { loadTradeJournal } from './helpers/load-tj.mjs';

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
