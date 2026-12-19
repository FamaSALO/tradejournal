(function () {
  'use strict';

  const NS = window.TJ = window.TJ || {};
  const FORMAT = 'tradejournal-encrypted-v1';
  const KDF = 'PBKDF2-SHA256';
  const CIPHER = 'AES-256-GCM';
  const DEFAULT_ITERATIONS = 250000;
  const MIN_ITERATIONS = 100000;
  const MAX_ITERATIONS = 2000000;
  const SALT_BYTES = 16;
  const IV_BYTES = 12;
  const GCM_TAG_BYTES = 16;

  function T(text) {
    return NS.i18n && typeof NS.i18n.t === 'function' ? NS.i18n.t(text) : text;
  }

  function cryptoApi() {
    if (typeof window !== 'undefined' && window.crypto) return window.crypto;
    if (typeof globalThis !== 'undefined' && globalThis.crypto) return globalThis.crypto;
    return null;
  }

  function isSupported() {
    const api = cryptoApi();
    return Boolean(api && api.subtle && typeof api.getRandomValues === 'function');
  }

  let cachedEncoderRef = null;
  let cachedEncoder = null;
  let cachedDecoder = null;
  let cachedByteCtor = null;

  function textEncoder() {
    const ref = typeof TextEncoder === 'function' ? TextEncoder : null;
    if (!ref) return null;
    if (ref !== cachedEncoderRef) {
      cachedEncoderRef = ref;
      cachedEncoder = new ref();
      cachedByteCtor = null;
    }
    return cachedEncoder;
  }

  function textDecoder() {
    if (!cachedDecoder) cachedDecoder = new TextDecoder('utf-8');
    return cachedDecoder;
  }

  function byteArrayCtor() {
    const enc = textEncoder();
    if (enc) {
      if (cachedByteCtor) return cachedByteCtor;
      try {
        const sample = enc.encode('');
        if (sample && typeof sample.constructor === 'function') {
          cachedByteCtor = sample.constructor;
          return cachedByteCtor;
        }
      } catch (err) { /* fallback */ }
    }
    return Uint8Array;
  }

  function toBytes(input) {
    const Ctor = byteArrayCtor();
    if (input instanceof Ctor) return input;
    if (input instanceof ArrayBuffer) return new Ctor(input);
    if (ArrayBuffer.isView(input)) {
      return new Ctor(input.buffer, input.byteOffset, input.byteLength);
    }
    if (typeof input === 'string') {
      return textEncoder().encode(input);
    }
    throw new Error(T('Неподдерживаемый формат данных для шифрования.'));
  }

  function bytesToBase64(input) {
    const data = toBytes(input);
    const parts = [];
    const chunk = 0x8000;
    for (let i = 0; i < data.length; i += chunk) {
      parts.push(String.fromCharCode.apply(null, data.subarray(i, i + chunk)));
    }
    return btoa(parts.join(''));
  }

  function base64ToBytes(encoded) {
    const trimmed = typeof encoded === 'string' ? encoded.trim() : '';
    if (!trimmed) {
      throw new Error(T('Повреждённый зашифрованный файл.'));
    }
    let binary;
    try {
      binary = atob(trimmed);
    } catch (err) {
      throw new Error(T('Повреждённый зашифрованный файл.'), { cause: err });
    }
    const Ctor = byteArrayCtor();
    const out = new Ctor(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  }

  function buildAad(iterations, payloadType) {
    return textEncoder().encode(FORMAT + '|' + KDF + '|' + String(iterations) + '|' + CIPHER + '|' + payloadType);
  }

  function isEncryptedBackup(data) {
    return Boolean(data && typeof data === 'object' && !Array.isArray(data) && data.format === FORMAT);
  }

  async function deriveAesKey(password, salt, iterations, usages) {
    const api = cryptoApi();
    if (!api || !api.subtle) {
      throw new Error(T('Шифрование недоступно в этом окружении (нет Web Crypto API).'));
    }
    const passBytes = textEncoder().encode(password);
    const keyMaterial = await api.subtle.importKey(
      'raw',
      passBytes,
      { name: 'PBKDF2' },
      false,
      ['deriveKey']
    );
    return api.subtle.deriveKey(
      {
        name: 'PBKDF2',
        salt: salt,
        iterations: iterations,
        hash: 'SHA-256'
      },
      keyMaterial,
      { name: 'AES-GCM', length: 256 },
      false,
      usages
    );
  }

  async function encryptBytes(plainBytes, password, options) {
    options = options || {};
    if (!isSupported()) {
      throw new Error(T('Шифрование недоступно в этом окружении (нет Web Crypto API).'));
    }
    if (typeof password !== 'string' || !password.length) {
      throw new Error(T('Введите пароль для шифрования резервной копии.'));
    }
    const payloadType = options.payloadType === 'zip' ? 'zip' : 'json';
    const iterations = Number.isInteger(options.iterations) &&
      options.iterations >= MIN_ITERATIONS &&
      options.iterations <= MAX_ITERATIONS
      ? options.iterations
      : DEFAULT_ITERATIONS;

    const api = cryptoApi();
    const Ctor = byteArrayCtor();
    const salt = new Ctor(SALT_BYTES);
    const iv = new Ctor(IV_BYTES);
    api.getRandomValues(salt);
    api.getRandomValues(iv);

    const data = toBytes(plainBytes);
    const key = await deriveAesKey(password, salt, iterations, ['encrypt']);
    const aad = buildAad(iterations, payloadType);
    const encrypted = await api.subtle.encrypt(
      { name: 'AES-GCM', iv: iv, additionalData: aad },
      key,
      data
    );

    return {
      app: 'TradeJournal',
      format: FORMAT,
      kdf: KDF,
      iterations: iterations,
      cipher: CIPHER,
      payloadType: payloadType,
      salt: bytesToBase64(salt),
      iv: bytesToBase64(iv),
      ciphertext: bytesToBase64(new Ctor(encrypted)),
      exportedAt: options.exportedAt || new Date().toISOString()
    };
  }

  async function decryptBytes(envelope, password) {
    if (!isSupported()) {
      throw new Error(T('Шифрование недоступно в этом окружении (нет Web Crypto API).'));
    }
    if (!isEncryptedBackup(envelope)) {
      throw new Error(T('Файл не является зашифрованной резервной копией TradeJournal.'));
    }
    if (typeof password !== 'string' || !password.length) {
      throw new Error(T('Введите пароль для расшифровки файла.'));
    }
    const iterations = envelope.iterations;
    const payloadType = envelope.payloadType;
    if (
      envelope.kdf !== KDF ||
      envelope.cipher !== CIPHER ||
      (payloadType !== 'json' && payloadType !== 'zip') ||
      !Number.isInteger(iterations) ||
      iterations < MIN_ITERATIONS ||
      iterations > MAX_ITERATIONS
    ) {
      throw new Error(T('Неподдерживаемые параметры шифрования файла.'));
    }

    const salt = base64ToBytes(envelope.salt);
    const iv = base64ToBytes(envelope.iv);
    const ciphertext = base64ToBytes(envelope.ciphertext);
    if (salt.length !== SALT_BYTES || iv.length !== IV_BYTES || ciphertext.length < GCM_TAG_BYTES) {
      throw new Error(T('Повреждённый зашифрованный файл.'));
    }

    const api = cryptoApi();
    const key = await deriveAesKey(password, salt, iterations, ['decrypt']);
    const aad = buildAad(iterations, payloadType);
    let plainBuffer;
    try {
      plainBuffer = await api.subtle.decrypt(
        { name: 'AES-GCM', iv: iv, additionalData: aad },
        key,
        ciphertext
      );
    } catch (err) {
      throw new Error(T('Неверный пароль или повреждённый зашифрованный файл.'), { cause: err });
    }

    return {
      payloadType: payloadType,
      bytes: new Uint8Array(plainBuffer)
    };
  }

  async function encryptJson(obj, password, options) {
    const encoded = textEncoder().encode(JSON.stringify(obj));
    return encryptBytes(encoded, password, Object.assign({}, options || {}, { payloadType: 'json' }));
  }

  async function decryptJson(envelope, password) {
    const decoded = await decryptBytes(envelope, password);
    const text = textDecoder().decode(decoded.bytes);
    try {
      return JSON.parse(text);
    } catch (err) {
      throw new Error(T('Расшифрованный файл содержит некорректный JSON.'), { cause: err });
    }
  }

  NS.crypto = {
    FORMAT: FORMAT,
    DEFAULT_ITERATIONS: DEFAULT_ITERATIONS,
    isSupported: isSupported,
    isEncryptedBackup: isEncryptedBackup,
    encryptBytes: encryptBytes,
    decryptBytes: decryptBytes,
    encryptJson: encryptJson,
    decryptJson: decryptJson
  };
})();
