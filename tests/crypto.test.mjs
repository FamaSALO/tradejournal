import test from 'node:test';
import assert from 'node:assert/strict';
import { loadTradeJournal } from './helpers/load-tj.mjs';

test('crypto encryptJson / decryptJson round-trips UTF-8 journal payload with unique salt and iv', async function () {
  const { TJ } = loadTradeJournal();
  assert.ok(TJ.crypto && TJ.crypto.isSupported(), 'Web Crypto API should be supported');

  const payload = {
    schema: 4,
    app: 'TradeJournal',
    accounts: [{ id: 'a1', name: 'Основной счёт', trades: [{ id: 't1', symbol: 'EURUSD', notes: 'Привет 🚀' }], notes: [] }]
  };

  const enc1 = await TJ.crypto.encryptJson(payload, 'S3cret-Pass!');
  const enc2 = await TJ.crypto.encryptJson(payload, 'S3cret-Pass!');

  assert.equal(TJ.crypto.isEncryptedBackup(enc1), true);
  assert.equal(TJ.crypto.isEncryptedBackup(payload), false);
  assert.equal(TJ.crypto.isEncryptedBackup(null), false);
  assert.equal(enc1.format, 'tradejournal-encrypted-v1');
  assert.equal(enc1.kdf, 'PBKDF2-SHA256');
  assert.equal(enc1.cipher, 'AES-256-GCM');
  assert.equal(enc1.payloadType, 'json');
  assert.ok(enc1.iterations >= 250000);
  assert.notEqual(enc1.salt, enc2.salt);
  assert.notEqual(enc1.iv, enc2.iv);
  assert.notEqual(enc1.ciphertext, enc2.ciphertext);
  assert.equal(JSON.stringify(enc1).includes('EURUSD'), false);
  assert.equal(JSON.stringify(enc1).includes('Привет'), false);

  const decrypted = await TJ.crypto.decryptJson(enc1, 'S3cret-Pass!');
  assert.equal(JSON.stringify(decrypted), JSON.stringify(payload));
});

test('crypto encryptBytes / decryptBytes round-trips large binary ZIP archive (>80 KB)', async function () {
  const { TJ } = loadTradeJournal();
  const raw = new Uint8Array(96000);
  let seed = 0x12345678;
  for (let i = 0; i < raw.length; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    raw[i] = (seed >>> 16) & 0xff;
  }
  const pngDataUrl = 'data:image/png;base64,' + Buffer.from(raw).toString('base64');
  const payload = {
    schema: 4,
    activeAccountId: 'a1',
    accounts: [{
      id: 'a1',
      name: 'Main',
      trades: [{
        id: 't1',
        date: '2026-04-01',
        symbol: 'BTCUSDT',
        side: 'long',
        entry: 65000,
        qty: 1,
        screenshots: [pngDataUrl]
      }],
      notes: []
    }]
  };

  const zipBytes = await TJ.zip.packJournal(payload);
  assert.ok(zipBytes.length > 80000, 'test ZIP should exceed chunk size');

  const envelope = await TJ.crypto.encryptBytes(zipBytes, 'zip-secret-42', { payloadType: 'zip' });
  assert.equal(envelope.payloadType, 'zip');
  assert.equal(TJ.crypto.isEncryptedBackup(envelope), true);

  const decoded = await TJ.crypto.decryptBytes(envelope, 'zip-secret-42');
  assert.equal(decoded.payloadType, 'zip');
  assert.equal(decoded.bytes.length, zipBytes.length);

  const restored = await TJ.zip.readJournal(decoded.bytes.buffer);
  assert.equal(restored.accounts[0].trades[0].symbol, 'BTCUSDT');
  assert.equal(restored.accounts[0].trades[0].screenshots[0].length, payload.accounts[0].trades[0].screenshots[0].length);
});

test('crypto rejects wrong password, tampered ciphertext, tampered payloadType AAD, and weak iterations', async function () {
  const { TJ } = loadTradeJournal();
  const envelope = await TJ.crypto.encryptJson({ ok: true }, 'correct-horse-battery');

  await assert.rejects(
    function () { return TJ.crypto.decryptJson(envelope, 'wrong-password'); },
    /Неверный пароль/
  );

  // Tamper ciphertext byte
  const badCipher = Object.assign({}, envelope, {
    ciphertext: (envelope.ciphertext[0] === 'A' ? 'B' : 'A') + envelope.ciphertext.slice(1)
  });
  await assert.rejects(
    function () { return TJ.crypto.decryptJson(badCipher, 'correct-horse-battery'); },
    /Неверный пароль/
  );

  // Tamper authenticated payloadType header (AAD must reject)
  const badHeader = Object.assign({}, envelope, { payloadType: 'zip' });
  await assert.rejects(
    function () { return TJ.crypto.decryptBytes(badHeader, 'correct-horse-battery'); },
    /Неверный пароль/
  );

  // Downgraded iterations
  const weakIter = Object.assign({}, envelope, { iterations: 1000 });
  await assert.rejects(
    function () { return TJ.crypto.decryptJson(weakIter, 'correct-horse-battery'); },
    /Неподдерживаемые параметры/
  );

  // Excessive iterations (DoS protection)
  const hugeIter = Object.assign({}, envelope, { iterations: 50000000 });
  await assert.rejects(
    function () { return TJ.crypto.decryptJson(hugeIter, 'correct-horse-battery'); },
    /Неподдерживаемые параметры/
  );

  // Empty password on encrypt
  await assert.rejects(
    function () { return TJ.crypto.encryptJson({ ok: true }, ''); },
    /Введите пароль/
  );
});
