(function () {
  'use strict';
  const NS = (window.TJ = window.TJ || {});

  function tr(value) {
    return NS.i18n && typeof NS.i18n.t === 'function' ? NS.i18n.t(value) : value;
  }

  const CRC_TABLES = (function () {
    const tables = [];
    const t0 = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let value = i;
      for (let bit = 0; bit < 8; bit++) {
        value = (value & 1) ? (0xEDB88320 ^ (value >>> 1)) : (value >>> 1);
      }
      t0[i] = value >>> 0;
    }
    tables.push(t0);
    for (let k = 1; k < 8; k++) {
      const prev = tables[k - 1];
      const cur = new Uint32Array(256);
      for (let i = 0; i < 256; i++) {
        cur[i] = (prev[i] >>> 8) ^ t0[prev[i] & 0xFF];
      }
      tables.push(cur);
    }
    return tables;
  })();
  const T0 = CRC_TABLES[0], T1 = CRC_TABLES[1], T2 = CRC_TABLES[2], T3 = CRC_TABLES[3];
  const T4 = CRC_TABLES[4], T5 = CRC_TABLES[5], T6 = CRC_TABLES[6], T7 = CRC_TABLES[7];

  function crc32(bytes) {
    let crc = 0xFFFFFFFF;
    const len = bytes.length;
    let i = 0;
    const end8 = len - 7;
    while (i < end8) {
      const d1 = (bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16) | (bytes[i + 3] << 24)) ^ crc;
      const d2 = bytes[i + 4] | (bytes[i + 5] << 8) | (bytes[i + 6] << 16) | (bytes[i + 7] << 24);
      crc = (
        T7[d1 & 0xFF] ^
        T6[(d1 >>> 8) & 0xFF] ^
        T5[(d1 >>> 16) & 0xFF] ^
        T4[(d1 >>> 24) & 0xFF] ^
        T3[d2 & 0xFF] ^
        T2[(d2 >>> 8) & 0xFF] ^
        T1[(d2 >>> 16) & 0xFF] ^
        T0[(d2 >>> 24) & 0xFF]
      ) >>> 0;
      i += 8;
    }
    while (i < len) {
      crc = T0[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
      i++;
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  let cachedEncoder = null;
  let cachedDecoderFatal = null;
  let cachedDecoder = null;

  function utf8(text) {
    if (typeof TextEncoder !== 'undefined') {
      if (!cachedEncoder) cachedEncoder = new TextEncoder();
      return cachedEncoder.encode(String(text));
    }
    const encoded = unescape(encodeURIComponent(String(text)));
    const bytes = new Uint8Array(encoded.length);
    for (let i = 0; i < encoded.length; i++) bytes[i] = encoded.charCodeAt(i);
    return bytes;
  }

  function asBytes(value) {
    if (ArrayBuffer.isView(value)) {
      if (value instanceof Uint8Array) return value;
      return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    }
    if (value instanceof ArrayBuffer || Object.prototype.toString.call(value) === '[object ArrayBuffer]') {
      return new Uint8Array(value);
    }
    if (Array.isArray(value)) return new Uint8Array(value);
    return utf8(value);
  }

  function dosDateTime(value) {
    let date = value instanceof Date ? value : new Date(value || Date.now());
    if (isNaN(date.getTime())) date = new Date();
    let year = date.getFullYear();
    if (year < 1980) year = 1980;
    if (year > 2107) year = 2107;
    const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
    const dosDate = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
    return { time: dosTime, date: dosDate };
  }

  function writeU16(view, offset, value) {
    view.setUint16(offset, value & 0xFFFF, true);
  }

  function writeU32(view, offset, value) {
    view.setUint32(offset, value >>> 0, true);
  }

  function prepareEntry(entry) {
    const name = String(entry && entry.name || '').replace(/\\/g, '/');
    if (!isValidName(name)) throw invalidEntryName(name);
    const data = asBytes(entry && entry.data);
    const nameBytes = utf8(name);
    if (nameBytes.length > 0xFFFF) throw invalidEntryName(name);
    if (data.length > 0xFFFFFFFF) throw zipLimitError(tr('Файл {name} слишком большой для импорта.').replace('{name}', JSON.stringify(name)));
    const stamp = dosDateTime(entry && entry.date);
    return {
      name: name,
      nameBytes: nameBytes,
      data: data,
      packed: data,
      method: 0,
      compress: !(entry && entry.compress === false),
      crc: crc32(data),
      time: stamp.time,
      date: stamp.date
    };
  }

  function assembleZip(files) {
    if (files.length > 0xFFFF) throw zip64Warning();
    let localSize = 0;
    let centralSize = 0;
    files.forEach(function (file) {
      localSize += 30 + file.nameBytes.length + file.packed.length;
      centralSize += 46 + file.nameBytes.length;
    });
    if (localSize > 0xFFFFFFFF || centralSize > 0xFFFFFFFF || localSize + centralSize + 22 > 0xFFFFFFFF) {
      throw zip64Warning();
    }

    const output = new Uint8Array(localSize + centralSize + 22);
    const view = new DataView(output.buffer);
    let offset = 0;
    const offsets = [];

    files.forEach(function (file) {
      offsets.push(offset);
      writeU32(view, offset, 0x04034b50);
      writeU16(view, offset + 4, 20);
      writeU16(view, offset + 6, 0x0800);
      writeU16(view, offset + 8, file.method);
      writeU16(view, offset + 10, file.time);
      writeU16(view, offset + 12, file.date);
      writeU32(view, offset + 14, file.crc);
      writeU32(view, offset + 18, file.packed.length);
      writeU32(view, offset + 22, file.data.length);
      writeU16(view, offset + 26, file.nameBytes.length);
      writeU16(view, offset + 28, 0);
      output.set(file.nameBytes, offset + 30);
      output.set(file.packed, offset + 30 + file.nameBytes.length);
      offset += 30 + file.nameBytes.length + file.packed.length;
    });

    const centralOffset = offset;
    files.forEach(function (file, index) {
      writeU32(view, offset, 0x02014b50);
      writeU16(view, offset + 4, 20);
      writeU16(view, offset + 6, 20);
      writeU16(view, offset + 8, 0x0800);
      writeU16(view, offset + 10, file.method);
      writeU16(view, offset + 12, file.time);
      writeU16(view, offset + 14, file.date);
      writeU32(view, offset + 16, file.crc);
      writeU32(view, offset + 20, file.packed.length);
      writeU32(view, offset + 24, file.data.length);
      writeU16(view, offset + 28, file.nameBytes.length);
      writeU16(view, offset + 30, 0);
      writeU16(view, offset + 32, 0);
      writeU16(view, offset + 34, 0);
      writeU16(view, offset + 36, 0);
      writeU32(view, offset + 38, 0);
      writeU32(view, offset + 42, offsets[index]);
      output.set(file.nameBytes, offset + 46);
      offset += 46 + file.nameBytes.length;
    });

    writeU32(view, offset, 0x06054b50);
    writeU16(view, offset + 4, 0);
    writeU16(view, offset + 6, 0);
    writeU16(view, offset + 8, files.length);
    writeU16(view, offset + 10, files.length);
    writeU32(view, offset + 12, offset - centralOffset);
    writeU32(view, offset + 16, centralOffset);
    writeU16(view, offset + 20, 0);
    return output;
  }

  function create(entries) {
    const files = (entries || []).map(prepareEntry);
    return assembleZip(files);
  }

  async function deflateRaw(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    const buffer = await new Response(stream).arrayBuffer();
    return new Uint8Array(buffer);
  }

  async function createAsync(entries, opts) {
    const compress = !(opts && opts.compress === false) && typeof CompressionStream === 'function' && typeof Blob === 'function' && typeof Response === 'function';
    const files = (entries || []).map(prepareEntry);
    if (compress) {
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        if (!file.compress || file.data.length <= 64) continue;
        try {
          const packed = await deflateRaw(file.data);
          if (packed && packed.length > 0 && packed.length < file.data.length) {
            file.packed = packed;
            file.method = 8;
          }
        } catch (err) {
          // Keep stored (method 0) if the browser CompressionStream fails for this entry.
        }
      }
    }
    return assembleZip(files);
  }

  var MAX_ENTRIES = 2000;
  var MAX_TOTAL_SIZE = 200 * 1024 * 1024;
  var MAX_ENTRY_SIZE = 50 * 1024 * 1024;

  function zip64Warning() {
    return new Error(tr('Архив использует ZIP64, который не поддерживается.'));
  }

  function unsupportedMethod(method) {
    return new Error(tr('Неподдерживаемый метод сжатия: {method}. Поддерживаются stored (0) и Deflate (8).').replace('{method}', method));
  }

  function invalidEntryName(name) {
    return new Error(tr('Некорректное имя файла в архиве: {name}.').replace('{name}', JSON.stringify(name)));
  }

  function zipLimitError(message) {
    var error = new Error(message);
    error.zipLimit = true;
    return error;
  }

  async function cancelReader(reader, reason) {
    try {
      await reader.cancel(reason);
    } catch (err) {
      // A stream that has already errored can reject cancellation; the import
      // is aborted either way.
    }
  }

  function findEocd(view, length) {
    var min = Math.max(0, length - 22 - 0xFFFF);
    for (var i = length - 22; i >= min; i--) {
      if (view.getUint32(i, true) === 0x06054b50) {
        var commentLen = view.getUint16(i + 20, true);
        if (i + 22 + commentLen === length) return i;
      }
    }
    return -1;
  }

  function decodeName(bytes) {
    try {
      if (!cachedDecoderFatal) cachedDecoderFatal = new TextDecoder('utf-8', { fatal: true });
      return cachedDecoderFatal.decode(bytes);
    } catch (err) {
      throw invalidEntryName('');
    }
  }

  function isValidName(name) {
    if (!name) return false;
    if (name.charAt(0) === '/' || /^[a-z]:/i.test(name)) return false;
    if (name.indexOf('\\') >= 0) return false;
    for (var c = 0; c < name.length; c++) {
      var code = name.charCodeAt(c);
      if (code < 0x20 || code === 0x7f) return false;
    }
    var parts = name.split('/');
    for (var i = 0; i < parts.length; i++) {
      if (parts[i] === '..') return false;
    }
    return true;
  }

  function isTextEntryName(name) {
    return /\.(?:json|txt|csv|md)$/i.test(name);
  }

  function checkCompressionRatio(name, method, compressedSize, uncompressedSize) {
    if (method !== 8) return;
    if (uncompressedSize > 0 && compressedSize === 0) {
      throw zipLimitError(tr('Подозрительно высокая степень сжатия в файле {name} (возможна ZIP-бомба).').replace('{name}', JSON.stringify(name)));
    }
    if (compressedSize <= 0) return;
    var ratio = uncompressedSize / compressedSize;
    var isText = isTextEntryName(name);
    if ((!isText && uncompressedSize > 65536 && ratio > 50) ||
        (isText && uncompressedSize > 1024 * 1024 && ratio > 200)) {
      throw zipLimitError(tr('Подозрительно высокая степень сжатия в файле {name} (возможна ZIP-бомба).').replace('{name}', JSON.stringify(name)));
    }
  }

  function bytesEqual(a, b) {
    if (a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  async function inflateRaw(data, name, uncompressedSize, totalBefore) {
    if (typeof DecompressionStream !== 'function') {
      var unsupported = new Error(tr('Браузер не поддерживает распаковку Deflate.'));
      unsupported.zipUnsupported = true;
      throw unsupported;
    }
    var stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    var reader = stream.getReader();
    var output = new Uint8Array(uncompressedSize);
    var received = 0;
    var totalLimit = MAX_TOTAL_SIZE - totalBefore;
    try {
      for (;;) {
        var step = await reader.read();
        if (step.done) break;
        var value = step.value;
        if (!value || typeof value.byteLength !== 'number') {
          throw new Error(tr('Не удалось распаковать файл {name}: данные повреждены.').replace('{name}', JSON.stringify(name)));
        }
        var chunk = typeof value.length === 'number' ? value : new Uint8Array(value);
        if (received + chunk.length > uncompressedSize) {
          await cancelReader(reader, 'declared size exceeded');
          throw zipLimitError(tr('Размер распакованного файла {name} не совпадает с заявленным.').replace('{name}', JSON.stringify(name)));
        }
        if (received + chunk.length > MAX_ENTRY_SIZE) {
          await cancelReader(reader, 'entry size limit exceeded');
          throw zipLimitError(tr('Файл {name} слишком большой для импорта.').replace('{name}', JSON.stringify(name)));
        }
        if (received + chunk.length > totalLimit) {
          await cancelReader(reader, 'total size limit exceeded');
          throw zipLimitError(
            tr('Общий распакованный размер превышает лимит {limit} МБ.')
              .replace('{limit}', MAX_TOTAL_SIZE / 1024 / 1024)
          );
        }
        output.set(chunk, received);
        received += chunk.length;
      }
    } finally {
      try {
        reader.releaseLock();
      } catch (err) {
        // The reader is already released when the stream was cancelled.
      }
    }
    return received === uncompressedSize ? output : output.subarray(0, received);
  }

  function parseDirectory(arrayBuffer) {
    if (!arrayBuffer || typeof arrayBuffer.byteLength !== 'number') {
      throw new Error(tr('zip.read ожидает ArrayBuffer.'));
    }
    var bytes = new Uint8Array(arrayBuffer);
    if (bytes.length < 22) {
      throw new Error(tr('Файл слишком короткий для ZIP-архива.'));
    }
    var isLocalHeader = bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
    var isEmptyArchive = bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x05 && bytes[3] === 0x06;
    if (!isLocalHeader && !isEmptyArchive) {
      throw new Error(tr('Файл не является ZIP-архивом: неверная сигнатура.'));
    }
    var view = new DataView(arrayBuffer);
    var eocd = findEocd(view, bytes.length);
    if (eocd < 0) {
      throw new Error(tr('Не найден центральный каталог ZIP: файл повреждён или обрезан.'));
    }

    var diskNumber = view.getUint16(eocd + 4, true);
    var cdDisk = view.getUint16(eocd + 6, true);
    var recordsOnDisk = view.getUint16(eocd + 8, true);
    var totalRecords = view.getUint16(eocd + 10, true);
    var cdSize = view.getUint32(eocd + 12, true);
    var cdOffset = view.getUint32(eocd + 16, true);

    if (diskNumber !== 0 || cdDisk !== 0 || recordsOnDisk !== totalRecords) {
      throw zip64Warning();
    }
    if (totalRecords === 0xFFFF || cdSize === 0xFFFFFFFF || cdOffset === 0xFFFFFFFF) {
      throw zip64Warning();
    }
    if (totalRecords > MAX_ENTRIES) {
      throw new Error(
        tr('Слишком много файлов в архиве: {count} (максимум {max}).')
          .replace('{count}', totalRecords)
          .replace('{max}', MAX_ENTRIES)
      );
    }
    if (cdOffset < 0 || cdOffset + cdSize > eocd || (totalRecords > 0 && cdSize === 0)) {
      throw new Error(tr('Центральный каталог ZIP выходит за пределы файла.'));
    }
    if (totalRecords === 0) return { bytes: bytes, records: [] };

    var cdEnd = cdOffset + cdSize;
    var offset = cdOffset;
    var records = [];
    var seenNames = new Set();

    for (var index = 0; index < totalRecords; index++) {
      if (offset + 46 > cdEnd || view.getUint32(offset, true) !== 0x02014b50) {
        throw new Error(tr('Повреждён центральный каталог ZIP.'));
      }
      var flags = view.getUint16(offset + 8, true);
      var method = view.getUint16(offset + 10, true);
      var crc = view.getUint32(offset + 16, true);
      var compressedSize = view.getUint32(offset + 20, true);
      var uncompressedSize = view.getUint32(offset + 24, true);
      var nameLength = view.getUint16(offset + 28, true);
      var extraLength = view.getUint16(offset + 30, true);
      var commentLength = view.getUint16(offset + 32, true);
      var localOffset = view.getUint32(offset + 42, true);

      if (compressedSize === 0xFFFFFFFF || uncompressedSize === 0xFFFFFFFF ||
          localOffset === 0xFFFFFFFF) {
        throw zip64Warning();
      }
      if (offset + 46 + nameLength + extraLength + commentLength > cdEnd) {
        throw new Error(tr('Повреждён центральный каталог ZIP.'));
      }

      var cdNameBytes = bytes.subarray(offset + 46, offset + 46 + nameLength);
      var name = decodeName(cdNameBytes);
      if (!isValidName(name)) {
        throw invalidEntryName(name);
      }
      var lowerName = name.toLowerCase();
      if (seenNames.has(lowerName)) {
        throw new Error(tr('Дублирующееся имя файла в архиве: {name}.').replace('{name}', JSON.stringify(name)));
      }
      seenNames.add(lowerName);

      if (flags & 0x0001) {
        throw new Error(tr('Зашифрованные файлы в архиве не поддерживаются: {name}.').replace('{name}', JSON.stringify(name)));
      }
      if (method !== 0 && method !== 8) {
        throw unsupportedMethod(method);
      }
      if (compressedSize > MAX_ENTRY_SIZE || uncompressedSize > MAX_ENTRY_SIZE) {
        throw new Error(tr('Файл {name} слишком большой для импорта.').replace('{name}', JSON.stringify(name)));
      }
      checkCompressionRatio(name, method, compressedSize, uncompressedSize);

      if (localOffset + 30 > cdOffset || view.getUint32(localOffset, true) !== 0x04034b50) {
        throw new Error(tr('Повреждён локальный заголовок файла {name}.').replace('{name}', JSON.stringify(name)));
      }
      var localMethod = view.getUint16(localOffset + 8, true);
      var localCrc = view.getUint32(localOffset + 14, true);
      var localCompSize = view.getUint32(localOffset + 18, true);
      var localUncompSize = view.getUint32(localOffset + 22, true);
      var localNameLength = view.getUint16(localOffset + 26, true);
      var localExtraLength = view.getUint16(localOffset + 28, true);
      var dataStart = localOffset + 30 + localNameLength + localExtraLength;
      var dataEnd = dataStart + compressedSize;
      if (dataEnd > cdOffset) {
        throw new Error(tr('Файл {name} выходит за пределы архива.').replace('{name}', JSON.stringify(name)));
      }
      var localNameBytes = bytes.subarray(localOffset + 30, localOffset + 30 + localNameLength);
      if (localMethod !== method || localNameLength !== nameLength || !bytesEqual(localNameBytes, cdNameBytes)) {
        throw new Error(tr('Повреждён локальный заголовок файла {name}.').replace('{name}', JSON.stringify(name)));
      }
      if ((flags & 0x0008) === 0 && (localCrc !== crc || localCompSize !== compressedSize || localUncompSize !== uncompressedSize)) {
        throw new Error(tr('Повреждён локальный заголовок файла {name}.').replace('{name}', JSON.stringify(name)));
      }

      records.push({
        name: name,
        lowerName: lowerName,
        method: method,
        crc: crc,
        compressedSize: compressedSize,
        uncompressedSize: uncompressedSize,
        localOffset: localOffset,
        dataStart: dataStart,
        dataEnd: dataEnd
      });
      offset += 46 + nameLength + extraLength + commentLength;
    }

    if (offset !== cdEnd) {
      throw new Error(tr('Повреждён центральный каталог ZIP.'));
    }

    var spans = records.slice().sort(function (a, b) {
      return a.localOffset - b.localOffset || a.dataEnd - b.dataEnd;
    });
    for (var s = 1; s < spans.length; s++) {
      if (spans[s].localOffset < spans[s - 1].dataEnd) {
        throw new Error(tr('Обнаружены перекрывающиеся файлы в ZIP-архиве.'));
      }
    }

    return { bytes: bytes, records: records };
  }

  async function extractRecord(bytes, rec, totalBefore) {
    var raw = bytes.subarray(rec.dataStart, rec.dataEnd);
    var data;
    if (rec.method === 0) {
      if (rec.compressedSize !== rec.uncompressedSize) {
        throw new Error(tr('Размер файла {name} не совпадает с заявленным.').replace('{name}', JSON.stringify(rec.name)));
      }
      data = raw;
    } else {
      try {
        data = await inflateRaw(raw, rec.name, rec.uncompressedSize, totalBefore);
      } catch (err) {
        if (err && (err.zipLimit || err.zipUnsupported)) throw err;
        throw new Error(
          tr('Не удалось распаковать файл {name}: данные повреждены.').replace('{name}', JSON.stringify(rec.name)),
          { cause: err }
        );
      }
      if (data.length !== rec.uncompressedSize) {
        throw new Error(tr('Размер распакованного файла {name} не совпадает с заявленным.').replace('{name}', JSON.stringify(rec.name)));
      }
    }
    if (crc32(data) !== rec.crc) {
      throw new Error(tr('CRC-32 не совпадает для файла {name}.').replace('{name}', JSON.stringify(rec.name)));
    }
    return data;
  }

  async function read(arrayBuffer) {
    var parsed = parseDirectory(arrayBuffer);
    var entries = [];
    var totalUncompressed = 0;
    for (var i = 0; i < parsed.records.length; i++) {
      var rec = parsed.records[i];
      var totalBefore = totalUncompressed;
      totalUncompressed += rec.uncompressedSize;
      if (totalUncompressed > MAX_TOTAL_SIZE) {
        throw new Error(
          tr('Общий распакованный размер превышает лимит {limit} МБ.')
            .replace('{limit}', MAX_TOTAL_SIZE / 1024 / 1024)
        );
      }
      var data = await extractRecord(parsed.bytes, rec, totalBefore);
      entries.push({ name: rec.name, data: data });
    }
    return entries;
  }

  var DATA_IMAGE_PREFIX_RE = /^data:image\/(png|jpe?g|webp);base64,/i;
  var BASE64_BODY_RE = /^[a-z0-9+/=]+$/i;
  var ZIP_SHOT_REF_RE = /^zip:(screenshots\/[a-z0-9_-]{1,80}\.(?:png|jpe?g|webp))$/i;
  var MAX_ZIP_SHOT_BYTES = 5.5 * 1024 * 1024;

  function base64ToBytes(b64) {
    var binary = atob(b64);
    var len = binary.length;
    var out = new Uint8Array(len);
    for (var i = 0; i < len; i++) out[i] = binary.charCodeAt(i);
    return out;
  }

  function bytesToBase64(bytes) {
    if (NS.utils && typeof NS.utils.bytesToBase64 === 'function') {
      return NS.utils.bytesToBase64(bytes);
    }
    var step = 0x8000;
    var binary = '';
    for (var i = 0; i < bytes.length; i += step) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(bytes.length, i + step)));
    }
    return btoa(binary);
  }

  function extToMime(ext) {
    var lower = String(ext || '').toLowerCase();
    if (lower === 'png') return 'image/png';
    if (lower === 'jpg' || lower === 'jpeg') return 'image/jpeg';
    if (lower === 'webp') return 'image/webp';
    return '';
  }

  function shallowCloneForPack(payload) {
    if (!payload || typeof payload !== 'object') return payload;
    var out = Object.assign({}, payload);
    if (Array.isArray(payload.accounts)) {
      out.accounts = payload.accounts.map(function (acc) {
        if (!acc || typeof acc !== 'object') return acc;
        var accCopy = Object.assign({}, acc);
        if (Array.isArray(acc.trades)) {
          accCopy.trades = acc.trades.map(function (trade) {
            if (!trade || typeof trade !== 'object') return trade;
            var tCopy = Object.assign({}, trade);
            if (Array.isArray(trade.screenshots)) {
              tCopy.screenshots = trade.screenshots.map(function (item) {
                return item && typeof item === 'object' ? Object.assign({}, item) : item;
              });
            }
            return tCopy;
          });
        }
        return accCopy;
      });
    }
    return out;
  }

  async function packJournal(payload, extraEntries, opts) {
    // Shallow-clone only the containers mutated during externalization so multi-MB base64 strings are never re-serialized.
    var cloned = shallowCloneForPack(payload);
    var now = new Date();
    var shotEntries = [];
    var counter = 0;

    function externalizeDataUrl(src) {
      if (typeof src !== 'string' || src.length < 24) return src;
      var c0 = src.charCodeAt(0);
      if (c0 !== 100 && c0 !== 68) return src;
      var comma = src.indexOf(',');
      if (comma <= 16 || comma > 48) return src;
      var head = DATA_IMAGE_PREFIX_RE.exec(src.slice(0, comma + 1));
      if (!head) return src;
      var b64 = src.slice(comma + 1);
      if (!b64 || !BASE64_BODY_RE.test(b64)) return src;
      var ext = head[1].toLowerCase() === 'jpeg' ? 'jpg' : head[1].toLowerCase();
      var bytes;
      try {
        bytes = base64ToBytes(b64);
      } catch (err) {
        return src;
      }
      counter++;
      var pad = String(counter).padStart(4, '0');
      var entryName = 'screenshots/shot-' + pad + '.' + ext;
      shotEntries.push({ name: entryName, data: bytes, compress: false, date: now });
      return 'zip:' + entryName;
    }

    var accounts = Array.isArray(cloned.accounts) ? cloned.accounts : [];
    for (var a = 0; a < accounts.length; a++) {
      var trades = Array.isArray(accounts[a].trades) ? accounts[a].trades : [];
      for (var t = 0; t < trades.length; t++) {
        var trade = trades[t];
        if (!trade || typeof trade !== 'object') continue;
        if (Array.isArray(trade.screenshots) && trade.screenshots.length) {
          for (var s = 0; s < trade.screenshots.length; s++) {
            var item = trade.screenshots[s];
            if (item && typeof item === 'object' && typeof item.src === 'string') {
              item.src = externalizeDataUrl(item.src);
            }
          }
          if (trade.screenshots[0] && typeof trade.screenshots[0].src === 'string') {
            trade.screenshot = trade.screenshots[0].src;
          }
        } else if (typeof trade.screenshot === 'string' && trade.screenshot) {
          trade.screenshot = externalizeDataUrl(trade.screenshot);
        }
      }
    }

    var entries = [{ name: 'journal.json', data: JSON.stringify(cloned), date: now }]
      .concat(shotEntries)
      .concat(Array.isArray(extraEntries) ? extraEntries : []);
    return createAsync(entries, opts);
  }

  async function readJournal(arrayBuffer) {
    var parsed = parseDirectory(arrayBuffer);
    var journalRec = null;
    var prefix = '';
    for (var i = 0; i < parsed.records.length; i++) {
      if (parsed.records[i].lowerName === 'journal.json') {
        journalRec = parsed.records[i];
        break;
      }
    }
    if (!journalRec) {
      for (var j = 0; j < parsed.records.length; j++) {
        if (/^[^/]+\/journal\.json$/i.test(parsed.records[j].name)) {
          journalRec = parsed.records[j];
          prefix = journalRec.name.slice(0, journalRec.name.lastIndexOf('/') + 1).toLowerCase();
          break;
        }
      }
    }
    if (!journalRec) {
      throw new Error(tr('В архиве не найден journal.json.'));
    }

    var totalExtracted = journalRec.uncompressedSize;
    if (totalExtracted > MAX_TOTAL_SIZE) {
      throw new Error(
        tr('Общий распакованный размер превышает лимит {limit} МБ.')
          .replace('{limit}', MAX_TOTAL_SIZE / 1024 / 1024)
      );
    }
    var journalData = await extractRecord(parsed.bytes, journalRec, 0);
    var text;
    try {
      if (!cachedDecoder) cachedDecoder = new TextDecoder('utf-8');
      text = cachedDecoder.decode(journalData).replace(/^\uFEFF/, '');
    } catch (err) {
      throw new Error(tr('Не удалось прочитать journal.json из архива.'), { cause: err });
    }
    var data;
    try {
      data = JSON.parse(text);
    } catch (err) {
      throw new Error(tr('journal.json в архиве не является корректным JSON.'), { cause: err });
    }

    // Re-inline any externalized screenshots (zip:screenshots/...) from the archive.
    var byLower = new Map();
    for (var r = 0; r < parsed.records.length; r++) {
      byLower.set(parsed.records[r].lowerName, parsed.records[r]);
    }
    var resolvedShots = new Map();

    async function resolveZipShot(ref) {
      if (typeof ref !== 'string') return ref;
      var match = ZIP_SHOT_REF_RE.exec(ref);
      if (!match) return ref;
      var relPath = match[1].toLowerCase();
      if (resolvedShots.has(relPath)) return resolvedShots.get(relPath);
      var rec = byLower.get(prefix + relPath) || byLower.get(relPath);
      if (!rec || rec.uncompressedSize > MAX_ZIP_SHOT_BYTES) {
        resolvedShots.set(relPath, '');
        return '';
      }
      var totalBefore = totalExtracted;
      totalExtracted += rec.uncompressedSize;
      if (totalExtracted > MAX_TOTAL_SIZE) {
        throw new Error(
          tr('Общий распакованный размер превышает лимит {limit} МБ.')
            .replace('{limit}', MAX_TOTAL_SIZE / 1024 / 1024)
        );
      }
      var imgBytes = await extractRecord(parsed.bytes, rec, totalBefore);
      var ext = relPath.slice(relPath.lastIndexOf('.') + 1);
      var mime = extToMime(ext);
      var dataUrl = mime ? ('data:' + mime + ';base64,' + bytesToBase64(imgBytes)) : '';
      resolvedShots.set(relPath, dataUrl);
      return dataUrl;
    }

    var accounts = data && Array.isArray(data.accounts) ? data.accounts : [];
    for (var a = 0; a < accounts.length; a++) {
      var trades = accounts[a] && Array.isArray(accounts[a].trades) ? accounts[a].trades : [];
      for (var t = 0; t < trades.length; t++) {
        var trade = trades[t];
        if (!trade || typeof trade !== 'object') continue;
        if (Array.isArray(trade.screenshots) && trade.screenshots.length) {
          for (var s = 0; s < trade.screenshots.length; s++) {
            var item = trade.screenshots[s];
            if (item && typeof item === 'object' && typeof item.src === 'string' && ZIP_SHOT_REF_RE.test(item.src)) {
              item.src = await resolveZipShot(item.src);
            }
          }
          if (typeof trade.screenshot === 'string' && ZIP_SHOT_REF_RE.test(trade.screenshot)) {
            trade.screenshot = await resolveZipShot(trade.screenshot);
          }
        } else if (typeof trade.screenshot === 'string' && ZIP_SHOT_REF_RE.test(trade.screenshot)) {
          trade.screenshot = await resolveZipShot(trade.screenshot);
        }
      }
    }

    return data;
  }

  NS.zip = {
    crc32: crc32,
    utf8: utf8,
    create: create,
    createAsync: createAsync,
    packJournal: packJournal,
    read: read,
    readJournal: readJournal,
    MAX_ENTRIES: MAX_ENTRIES,
    MAX_TOTAL_SIZE: MAX_TOTAL_SIZE,
    MAX_ENTRY_SIZE: MAX_ENTRY_SIZE,
    MAX_ZIP_SHOT_BYTES: MAX_ZIP_SHOT_BYTES
  };
})();
