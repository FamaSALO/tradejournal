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

  var CYRILLIC_MAP = {
    'а': 'a', 'б': 'b', 'в': 'v', 'г': 'g', 'д': 'd', 'е': 'e', 'ё': 'yo',
    'ж': 'zh', 'з': 'z', 'и': 'i', 'й': 'y', 'к': 'k', 'л': 'l', 'м': 'm',
    'н': 'n', 'о': 'o', 'п': 'p', 'р': 'r', 'с': 's', 'т': 't', 'у': 'u',
    'ф': 'f', 'х': 'h', 'ц': 'ts', 'ч': 'ch', 'ш': 'sh', 'щ': 'sch',
    'ъ': '', 'ы': 'y', 'ь': '', 'э': 'e', 'ю': 'yu', 'я': 'ya'
  };

  function transliterateCyrillic(text) {
    var src = String(text || '');
    var out = '';
    for (var i = 0; i < src.length; i++) {
      var ch = src.charAt(i);
      var lower = ch.toLowerCase();
      if (Object.prototype.hasOwnProperty.call(CYRILLIC_MAP, lower)) {
        var mapped = CYRILLIC_MAP[lower];
        out += ch !== lower && mapped ? mapped.charAt(0).toUpperCase() + mapped.slice(1) : mapped;
      } else {
        out += ch;
      }
    }
    return out;
  }

  function sanitizeSlug(value, fallback, maxLen) {
    var limit = maxLen && maxLen > 0 ? maxLen : 40;
    var text = transliterateCyrillic(value)
      .replace(/[^A-Za-z0-9_-]+/g, '-')
      .replace(/[-_]{2,}/g, '-')
      .replace(/^[-_]+|[-_]+$/g, '')
      .slice(0, limit)
      .replace(/[-_]+$/g, '');
    return text || (fallback || 'item');
  }

  function decodeDataImage(src) {
    if (typeof src !== 'string' || src.length < 24) return null;
    var c0 = src.charCodeAt(0);
    if (c0 !== 100 && c0 !== 68) return null;
    var comma = src.indexOf(',');
    if (comma <= 16 || comma > 48) return null;
    var head = DATA_IMAGE_PREFIX_RE.exec(src.slice(0, comma + 1));
    if (!head) return null;
    var b64 = src.slice(comma + 1);
    if (!b64 || !BASE64_BODY_RE.test(b64)) return null;
    var ext = head[1].toLowerCase() === 'jpeg' ? 'jpg' : head[1].toLowerCase();
    try {
      return { ext: ext, bytes: base64ToBytes(b64) };
    } catch (err) {
      return null;
    }
  }

  function buildTradeFolderName(trade, index) {
    var date = sanitizeSlug(trade && trade.date ? trade.date : 'undated', 'undated', 10);
    var timeRaw = trade && trade.time ? String(trade.time).replace(':', '-') : '';
    var time = timeRaw ? sanitizeSlug(timeRaw, '', 5) : '';
    var symbol = sanitizeSlug(trade && trade.symbol ? String(trade.symbol).toUpperCase() : 'TRADE', 'TRADE', 20);
    var side = trade && trade.side === 'short' ? 'short' : 'long';
    var pad = String((index || 0) + 1).padStart(3, '0');
    var parts = [date];
    if (time) parts.push(time);
    parts.push(symbol, side, pad);
    return parts.join('_');
  }

  function buildShotFileName(trade, shotIndex, label, ext) {
    var date = sanitizeSlug(trade && trade.date ? trade.date : 'undated', 'undated', 10);
    var symbol = sanitizeSlug(trade && trade.symbol ? String(trade.symbol).toUpperCase() : 'TRADE', 'TRADE', 20);
    var side = trade && trade.side === 'short' ? 'short' : 'long';
    var pad = String((shotIndex || 0) + 1).padStart(2, '0');
    var base = date + '_' + symbol + '_' + side + '_' + pad;
    var labelSlug = label ? sanitizeSlug(label, '', 24) : '';
    if (labelSlug) base += '-' + labelSlug;
    return base + '.' + ext;
  }

  function stripRawScreenshots(trade, screenshotFiles) {
    var copy = Object.assign({}, trade);
    delete copy.screenshot;
    copy.screenshots = screenshotFiles.map(function (item) {
      var entry = { file: item.file };
      if (item.label) entry.label = item.label;
      return entry;
    });
    return copy;
  }

  function mdEscape(value) {
    return String(value === null || value === undefined ? '' : value)
      .replace(/\|/g, '\\|')
      .replace(/\r?\n/g, ' ');
  }

  function fmtVal(value, digits) {
    if (value === null || value === undefined || value === '') return '—';
    if (typeof value === 'number') {
      if (!isFinite(value)) return '∞';
      return digits !== undefined ? value.toFixed(digits) : String(value);
    }
    return String(value);
  }

  function fmtMoney(value, currency) {
    if (value === null || value === undefined || typeof value !== 'number' || !isFinite(value)) return '—';
    var sign = value > 0 ? '+' : '';
    return sign + value.toFixed(2) + (currency ? ' ' + currency : '');
  }

  function fmtLegs(legs) {
    if (!Array.isArray(legs) || !legs.length) return '';
    return legs.map(function (leg) {
      var date = leg.date ? ' (' + leg.date + ')' : '';
      return fmtVal(leg.qty) + ' @ ' + fmtVal(leg.price) + date;
    }).join(', ');
  }

  function statusLabel(status, en) {
    if (status === 'closed') return en ? 'Closed' : 'Закрыта';
    if (status === 'partial') return en ? 'Partial' : 'Частично закрыта';
    if (status === 'open') return en ? 'Open' : 'Открыта';
    return status || '—';
  }

  function formatTradeMarkdown(trade, accountName, screenshotFiles, lang, currency) {
    var en = lang === 'en';
    var sideLabel = trade.side === 'short' ? 'Short' : 'Long';
    var titleParts = [];
    if (trade.date) titleParts.push(trade.date);
    if (trade.time) titleParts.push(trade.time);
    var header = '# ' + (titleParts.length ? titleParts.join(' ') + ' — ' : '') + (trade.symbol || 'TRADE') + ' (' + sideLabel + ')';
    var lines = [header, ''];

    var rows = [];
    if (accountName) rows.push([en ? 'Account' : 'Счёт', accountName]);
    rows.push([en ? 'Status' : 'Статус', statusLabel(trade.status, en)]);
    if (trade.propStageName) rows.push([en ? 'Prop stage' : 'Этап проп-счёта', trade.propStageName]);
    rows.push([en ? 'Entry' : 'Вход', fmtVal(trade.entry)]);
    rows.push([en ? 'Exit (weighted)' : 'Выход (средневзв.)', fmtVal(trade.weightedExit)]);
    if (trade.stop !== null && trade.stop !== undefined) rows.push([en ? 'Initial stop' : 'Стоп при входе', fmtVal(trade.stop)]);
    if (trade.currentStop !== null && trade.currentStop !== undefined) rows.push([en ? 'Current stop' : 'Текущий стоп', fmtVal(trade.currentStop)]);
    if (trade.target !== null && trade.target !== undefined) rows.push([en ? 'Target' : 'Тейк', fmtVal(trade.target)]);
    rows.push([en ? 'Quantity' : 'Количество', fmtVal(trade.qty)]);
    if (trade.remainingQty !== null && trade.remainingQty !== undefined && trade.remainingQty > 0) {
      rows.push([en ? 'Remaining' : 'Остаток', fmtVal(trade.remainingQty)]);
    }
    if (trade.multiplier !== null && trade.multiplier !== undefined && trade.multiplier !== 1) {
      rows.push([en ? 'Multiplier' : 'Множитель', fmtVal(trade.multiplier)]);
    }
    if (trade.fees !== null && trade.fees !== undefined && trade.fees !== 0) {
      rows.push([en ? 'Fees' : 'Комиссия', fmtVal(trade.fees, 2) + (currency ? ' ' + currency : '')]);
    }
    if (trade.pnl !== null && trade.pnl !== undefined) rows.push(['P&L', fmtMoney(trade.pnl, currency)]);
    if (trade.r !== null && trade.r !== undefined) rows.push(['R', (trade.r > 0 ? '+' : '') + fmtVal(trade.r, 2) + 'R']);
    if (trade.risk !== null && trade.risk !== undefined) rows.push([en ? 'Risk' : 'Риск', fmtVal(trade.risk, 2) + (currency ? ' ' + currency : '')]);
    if (trade.setup) rows.push([en ? 'Setup' : 'Сетап', trade.setup]);
    if (trade.emotionLabel || trade.emotion) rows.push([en ? 'Emotion' : 'Эмоция', trade.emotionLabel || trade.emotion]);
    if (trade.discipline) rows.push([en ? 'Discipline' : 'Дисциплина', trade.discipline + '/5']);
    if (Array.isArray(trade.tags) && trade.tags.length) rows.push([en ? 'Tags' : 'Теги', trade.tags.join(', ')]);
    if (Array.isArray(trade.entries) && trade.entries.length > 1) rows.push([en ? 'Entries' : 'Входы', fmtLegs(trade.entries)]);
    if (Array.isArray(trade.exits) && trade.exits.length > 0) rows.push([en ? 'Exits' : 'Выходы', fmtLegs(trade.exits)]);

    lines.push(en ? '| Field | Value |' : '| Поле | Значение |');
    lines.push('| --- | --- |');
    for (var i = 0; i < rows.length; i++) {
      lines.push('| ' + mdEscape(rows[i][0]) + ' | ' + mdEscape(rows[i][1]) + ' |');
    }

    if (Array.isArray(trade.checklist) && trade.checklist.length) {
      lines.push('', en ? '## Checklist' : '## Чек-лист', '');
      for (var c = 0; c < trade.checklist.length; c++) {
        var chk = trade.checklist[c];
        if (!chk) continue;
        lines.push('- [' + (chk.checked ? 'x' : ' ') + '] ' + (chk.text || chk.label || chk.id || ''));
      }
    }

    if (trade.notes) {
      lines.push('', en ? '## Notes' : '## Заметка', '', String(trade.notes));
    }

    lines.push('', en ? '## Screenshots' : '## Скриншоты', '');
    if (screenshotFiles.length) {
      for (var s = 0; s < screenshotFiles.length; s++) {
        var shot = screenshotFiles[s];
        var alt = shot.label || ((en ? 'Screenshot ' : 'Скриншот ') + (s + 1));
        lines.push('![' + alt + '](' + shot.file + ')');
        lines.push('');
      }
    } else {
      lines.push(en ? '_No screenshots attached._' : '_Скриншоты не прикреплены._');
    }

    return lines.join('\n').trimEnd() + '\n';
  }

  function formatAccountSummaryMarkdown(opts) {
    var en = opts.lang === 'en';
    var acc = opts.account || {};
    var settings = acc.settings || {};
    var currency = settings.currency || '';
    var m = opts.metrics || {};
    var propInfo = opts.propInfo || null;
    var lines = ['# ' + (acc.name || (en ? 'Account' : 'Счёт')), ''];

    lines.push(en ? '## Account Overview' : '## Параметры счёта', '');
    lines.push(en ? '| Field | Value |' : '| Поле | Значение |');
    lines.push('| --- | --- |');
    lines.push('| ' + (en ? 'Type' : 'Тип') + ' | ' + (propInfo ? (en ? 'Prop account' : 'Проп-счёт') : (en ? 'Personal account' : 'Личный счёт')) + ' |');
    if (propInfo) {
      if (propInfo.stageName) lines.push('| ' + (en ? 'Current stage' : 'Текущий этап') + ' | ' + mdEscape(propInfo.stageName) + ' |');
      lines.push('| ' + (en ? 'Status' : 'Статус') + ' | ' + (propInfo.breached ? (en ? 'Breached (closed)' : 'Закрыт (просадка)') : (en ? 'Active' : 'Активный')) + ' |');
      if (propInfo.dailyLossLimitPct) lines.push('| ' + (en ? 'Daily loss limit' : 'Дневной лимит убытка') + ' | ' + propInfo.dailyLossLimitPct + '% |');
      if (propInfo.maxDrawdownPct) {
        var ddMode = propInfo.maxDrawdownType === 'trailing' ? (en ? 'trailing' : 'трейлинг') : (en ? 'static' : 'статический');
        lines.push('| ' + (en ? 'Max drawdown limit' : 'Макс. просадка') + ' | ' + propInfo.maxDrawdownPct + '% (' + ddMode + ') |');
      }
    }
    if (currency) lines.push('| ' + (en ? 'Currency' : 'Валюта') + ' | ' + mdEscape(currency) + ' |');
    if (settings.timezone) lines.push('| ' + (en ? 'Timezone' : 'Часовой пояс') + ' | ' + mdEscape(settings.timezone) + ' |');
    if (m.startBalance !== undefined) lines.push('| ' + (en ? 'Start balance' : 'Стартовый баланс') + ' | ' + fmtVal(m.startBalance, 2) + (currency ? ' ' + currency : '') + ' |');
    if (m.endBalance !== undefined) lines.push('| ' + (en ? 'Current balance' : 'Текущий баланс') + ' | ' + fmtVal(m.endBalance, 2) + (currency ? ' ' + currency : '') + ' |');
    if (opts.balanceAdjustment) {
      lines.push('| ' + (en ? 'Balance adjustment' : 'Корректировка баланса') + ' | ' + fmtMoney(opts.balanceAdjustment, currency) + ' |');
    }
    if (opts.exportedAt) lines.push('| ' + (en ? 'Exported at' : 'Дата экспорта') + ' | ' + opts.exportedAt + ' |');

    lines.push('', en ? '## Key Metrics' : '## Ключевые метрики', '');
    lines.push(en ? '| Metric | Value |' : '| Метрика | Значение |');
    lines.push('| --- | --- |');
    lines.push('| ' + (en ? 'Total trades' : 'Всего сделок') + ' | ' + (opts.totalTrades || 0) + ' |');
    lines.push('| ' + (en ? 'Closed / Partial / Open' : 'Закрытые / Частичные / Открытые') + ' | ' +
      ((m.closed && m.closed.length) || 0) + ' / ' + (m.partials || 0) + ' / ' +
      Math.max(0, (opts.totalTrades || 0) - ((m.closed && m.closed.length) || 0) - (m.partials || 0)) + ' |');
    lines.push('| ' + (en ? 'Wins / Losses / BE' : 'Победы / Убытки / БУ') + ' | ' + (m.wins || 0) + ' / ' + (m.losses || 0) + ' / ' + (m.be || 0) + ' |');
    lines.push('| ' + (en ? 'Win rate' : 'Винрейт') + ' | ' + fmtVal(m.winRate || 0, 1) + '% |');
    lines.push('| ' + (en ? 'Net P&L' : 'Чистый P&L') + ' | ' + fmtMoney(m.net || 0, currency) + ' |');
    lines.push('| ' + (en ? 'Gross profit / loss' : 'Валовая прибыль / убыток') + ' | ' + fmtMoney(m.grossProfit || 0, currency) + ' / ' + fmtMoney(m.grossLoss || 0, currency) + ' |');
    lines.push('| Profit Factor | ' + (m.profitFactor === Infinity ? '∞' : fmtVal(m.profitFactor || 0, 2)) + ' |');
    lines.push('| ' + (en ? 'Expectancy' : 'Матожидание') + ' | ' + fmtMoney(m.expectancy || 0, currency) + ' |');
    lines.push('| ' + (en ? 'Avg win / Avg loss' : 'Сред. прибыль / убыток') + ' | ' + fmtMoney(m.avgWin || 0, currency) + ' / ' + fmtVal(m.avgLoss || 0, 2) + (currency ? ' ' + currency : '') + ' |');
    lines.push('| ' + (en ? 'Avg R / Total R' : 'Сред. R / Суммарный R') + ' | ' + fmtVal(m.avgR || 0, 2) + 'R / ' + fmtVal(m.totalR || 0, 2) + 'R |');
    lines.push('| ' + (en ? 'Max drawdown' : 'Макс. просадка') + ' | ' + fmtVal(m.maxDD || 0, 2) + (currency ? ' ' + currency : '') + ' (' + fmtVal(m.maxDDPct || 0, 2) + '%) |');
    lines.push('| ' + (en ? 'Fees' : 'Комиссии') + ' | ' + fmtVal(m.fees || 0, 2) + (currency ? ' ' + currency : '') + ' |');
    lines.push('| ' + (en ? 'Avg discipline' : 'Сред. дисциплина') + ' | ' + (m.avgDiscipline ? fmtVal(m.avgDiscipline, 2) + '/5' : '—') + ' |');
    lines.push('| ' + (en ? 'Max win / loss streak' : 'Макс. серия побед / убытков') + ' | ' + (m.maxWinStreak || 0) + ' / ' + (m.maxLossStreak || 0) + ' |');
    if (m.best && m.best.trade) {
      lines.push('| ' + (en ? 'Best trade' : 'Лучшая сделка') + ' | ' + mdEscape((m.best.trade.date || '') + ' ' + (m.best.trade.symbol || '') + ': ' + fmtMoney(m.best.pnl, currency)) + ' |');
    }
    if (m.worst && m.worst.trade) {
      lines.push('| ' + (en ? 'Worst trade' : 'Худшая сделка') + ' | ' + mdEscape((m.worst.trade.date || '') + ' ' + (m.worst.trade.symbol || '') + ': ' + fmtMoney(m.worst.pnl, currency)) + ' |');
    }

    var setupMap = new Map();
    var rows = Array.isArray(opts.tradeIndex) ? opts.tradeIndex : [];
    for (var i = 0; i < rows.length; i++) {
      var t = rows[i].trade;
      if (!t || !t.setup || t.pnl === null || t.pnl === undefined) continue;
      var key = String(t.setup);
      var stat = setupMap.get(key) || { setup: key, count: 0, wins: 0, pnl: 0, rSum: 0, rCount: 0 };
      stat.count++;
      if (t.pnl > 0.004) stat.wins++;
      stat.pnl += t.pnl;
      if (t.r !== null && t.r !== undefined && isFinite(t.r)) {
        stat.rSum += t.r;
        stat.rCount++;
      }
      setupMap.set(key, stat);
    }
    if (setupMap.size > 0) {
      var setupStats = Array.from(setupMap.values()).sort(function (a, b) { return b.pnl - a.pnl; });
      lines.push('', en ? '## By Setup' : '## По сетапам', '');
      lines.push(en ? '| Setup | Trades | Win rate | P&L | Avg R |' : '| Сетап | Сделок | Винрейт | P&L | Сред. R |');
      lines.push('| --- | --- | --- | --- | --- |');
      for (var st = 0; st < setupStats.length; st++) {
        var sRow = setupStats[st];
        lines.push('| ' + mdEscape(sRow.setup) + ' | ' + sRow.count + ' | ' + ((sRow.wins / sRow.count) * 100).toFixed(1) + '% | ' + fmtMoney(sRow.pnl, currency) + ' | ' + (sRow.rCount ? (sRow.rSum / sRow.rCount).toFixed(2) + 'R' : '—') + ' |');
      }
    }

    lines.push('', en ? '## Trades' : '## Сделки', '');
    if (rows.length) {
      lines.push(en
        ? '| # | Date | Time | Symbol | Side | Status | P&L | R | Folder | Screenshots |'
        : '| # | Дата | Время | Инструмент | Сторона | Статус | P&L | R | Папка | Скриншоты |');
      lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
      for (var r = 0; r < rows.length; r++) {
        var item = rows[r];
        var trd = item.trade;
        var shotsCell = item.screenshotPaths.length
          ? item.screenshotPaths.map(function (p) { return '`' + p + '`'; }).join(', ')
          : '—';
        lines.push('| ' + (r + 1) + ' | ' + mdEscape(trd.date || '—') + ' | ' + mdEscape(trd.time || '—') + ' | ' +
          mdEscape(trd.symbol || '—') + ' | ' + (trd.side === 'short' ? 'Short' : 'Long') + ' | ' +
          mdEscape(statusLabel(trd.status, en)) + ' | ' +
          (trd.pnl !== null && trd.pnl !== undefined ? fmtMoney(trd.pnl, currency) : '—') + ' | ' +
          (trd.r !== null && trd.r !== undefined ? (trd.r > 0 ? '+' : '') + fmtVal(trd.r, 2) + 'R' : '—') + ' | ' +
          '[`' + item.folder + '`](' + item.folderPath + '/trade.md) | ' + shotsCell + ' |');
      }
    } else {
      lines.push(en ? '_No trades in this account._' : '_В этом счёте нет сделок._');
    }

    if (opts.hasNotes) {
      lines.push('', en ? '## Daily Notes' : '## Заметки', '', en ? 'See [notes.md](notes.md).' : 'См. [notes.md](notes.md).');
    }

    return lines.join('\n').trimEnd() + '\n';
  }

  function formatNotesMarkdown(notes, accountName, lang) {
    var en = lang === 'en';
    var lines = ['# ' + (en ? 'Daily Notes' : 'Дневник заметок') + (accountName ? ' — ' + accountName : ''), ''];
    var sorted = (Array.isArray(notes) ? notes.slice() : []).sort(function (a, b) {
      return String(a && a.date || '').localeCompare(String(b && b.date || ''));
    });
    for (var i = 0; i < sorted.length; i++) {
      var note = sorted[i];
      if (!note) continue;
      lines.push('## ' + (note.date || (en ? 'Undated' : 'Без даты')) + (note.mood ? ' (' + note.mood + ')' : ''), '');
      if (note.title) lines.push('**' + note.title + '**', '');
      if (note.text || note.body) lines.push(String(note.text || note.body), '');
      if (note.plan) lines.push((en ? '**Plan:** ' : '**План:** ') + String(note.plan), '');
    }
    return lines.join('\n').trimEnd() + '\n';
  }

  async function packAccountBundle(options, zipOpts) {
    var opts = options || {};
    var lang = opts.lang === 'en' ? 'en' : 'ru';
    var en = lang === 'en';
    var now = new Date();
    var exportedAt = opts.exportedAt || now.toISOString();
    var account = opts.account || {};
    var settings = account.settings || {};
    var currency = settings.currency || '';
    var rawTrades = Array.isArray(opts.trades) ? opts.trades : [];
    var notes = Array.isArray(opts.notes) ? opts.notes : [];
    var metrics = opts.metrics || {};

    var entries = [];
    var usedFolders = new Set();
    var tradeIndex = [];
    var cleanTrades = [];
    var screenshotPathsByTradeId = {};
    var totalShots = 0;

    for (var i = 0; i < rawTrades.length; i++) {
      var trade = rawTrades[i];
      if (!trade || typeof trade !== 'object') continue;
      var folder = buildTradeFolderName(trade, i);
      var suffix = 2;
      while (usedFolders.has(folder.toLowerCase())) {
        folder = buildTradeFolderName(trade, i) + '_' + suffix;
        suffix++;
      }
      usedFolders.add(folder.toLowerCase());
      var folderPath = 'trades/' + folder;

      var rawShots = Array.isArray(trade.screenshots) && trade.screenshots.length
        ? trade.screenshots
        : (trade.screenshot ? [{ src: trade.screenshot, label: '' }] : []);
      var shotFiles = [];
      var relPaths = [];
      var usedShotNames = new Set();

      for (var s = 0; s < rawShots.length; s++) {
        var shotItem = rawShots[s];
        var src = typeof shotItem === 'string' ? shotItem : (shotItem && shotItem.src);
        var label = shotItem && typeof shotItem === 'object' && shotItem.label ? String(shotItem.label) : '';
        var decoded = decodeDataImage(src);
        if (!decoded) continue;
        var fileName = buildShotFileName(trade, shotFiles.length, label, decoded.ext);
        var sSuffix = 2;
        while (usedShotNames.has(fileName.toLowerCase())) {
          var dot = fileName.lastIndexOf('.');
          fileName = fileName.slice(0, dot) + '_' + sSuffix + fileName.slice(dot);
          sSuffix++;
        }
        usedShotNames.add(fileName.toLowerCase());
        var relPath = folderPath + '/' + fileName;
        entries.push({ name: relPath, data: decoded.bytes, compress: false, date: now });
        shotFiles.push({ file: fileName, label: label });
        relPaths.push(relPath);
        totalShots++;
      }

      if (trade.id) screenshotPathsByTradeId[trade.id] = relPaths;
      var cleanTrade = stripRawScreenshots(trade, shotFiles);
      cleanTrade.folder = folderPath;
      cleanTrades.push(cleanTrade);

      var tradeMd = formatTradeMarkdown(trade, account.name || '', shotFiles, lang, currency);
      var tradeJson = JSON.stringify({
        format: 'tradejournal-trade-bundle',
        version: 1,
        app: 'TradeJournal',
        appVersion: opts.appVersion || '',
        exportedAt: exportedAt,
        account: { id: account.id || '', name: account.name || '', currency: currency, timezone: settings.timezone || '' },
        trade: cleanTrade
      }, null, 2);

      entries.push({ name: folderPath + '/trade.md', data: tradeMd, date: now });
      entries.push({ name: folderPath + '/trade.json', data: tradeJson, date: now });
      tradeIndex.push({
        trade: cleanTrade,
        folder: folder,
        folderPath: folderPath,
        screenshotPaths: relPaths
      });
    }

    var readmeLines = en ? [
      'TradeJournal — Account Export Bundle',
      '',
      'Account: ' + (account.name || '—'),
      'Exported at: ' + exportedAt,
      'Trades: ' + cleanTrades.length + ', screenshots: ' + totalShots + ', notes: ' + notes.length,
      '',
      'Contents:',
      '- summary.md — account overview, key metrics, setup breakdown, and trade index',
      '- analytics.json — structured account metrics, trades, and notes (no embedded base64)',
      '- trades.csv — spreadsheet-friendly trade table with relative screenshot paths',
      notes.length ? '- notes.md — daily journal notes' : null,
      '- trades/<date>_<symbol>_<side>_<num>/ — per-trade folder with trade.md, trade.json, and screenshots',
      ''
    ] : [
      'TradeJournal — пакет экспорта счёта',
      '',
      'Счёт: ' + (account.name || '—'),
      'Дата экспорта: ' + exportedAt,
      'Сделок: ' + cleanTrades.length + ', скриншотов: ' + totalShots + ', заметок: ' + notes.length,
      '',
      'Структура архива:',
      '- summary.md — обзор счёта, ключевые метрики, разбивка по сетапам и список сделок',
      '- analytics.json — структурированные метрики, сделки и заметки (без base64)',
      '- trades.csv — таблица сделок с относительными путями к скриншотам',
      notes.length ? '- notes.md — дневник заметок' : null,
      '- trades/<дата>_<инструмент>_<сторона>_<номер>/ — папка сделки с trade.md, trade.json и скриншотами',
      ''
    ];

    var summaryMd = formatAccountSummaryMarkdown({
      lang: lang,
      account: account,
      metrics: metrics,
      propInfo: opts.propInfo || null,
      balanceAdjustment: opts.balanceAdjustment || 0,
      exportedAt: exportedAt,
      totalTrades: cleanTrades.length,
      tradeIndex: tradeIndex,
      hasNotes: notes.length > 0
    });

    var analyticsPayload = {
      format: 'tradejournal-account-bundle',
      version: 1,
      app: 'TradeJournal',
      appVersion: opts.appVersion || '',
      exportedAt: exportedAt,
      account: {
        id: account.id || '',
        name: account.name || '',
        settings: settings,
        prop: opts.propInfo || null,
        balanceAdjustment: opts.balanceAdjustment || 0
      },
      metrics: {
        count: metrics.count || 0,
        closedCount: Array.isArray(metrics.closed) ? metrics.closed.length : 0,
        partials: metrics.partials || 0,
        wins: metrics.wins || 0,
        losses: metrics.losses || 0,
        be: metrics.be || 0,
        winRate: metrics.winRate || 0,
        net: metrics.net || 0,
        grossProfit: metrics.grossProfit || 0,
        grossLoss: metrics.grossLoss || 0,
        avgWin: metrics.avgWin || 0,
        avgLoss: metrics.avgLoss || 0,
        payoffRatio: metrics.payoffRatio === undefined ? null : metrics.payoffRatio,
        beWinRate: metrics.beWinRate === undefined ? null : metrics.beWinRate,
        profitFactor: metrics.profitFactor === Infinity ? null : (metrics.profitFactor || 0),
        expectancy: metrics.expectancy || 0,
        avgR: metrics.avgR || 0,
        totalR: metrics.totalR || 0,
        fees: metrics.fees || 0,
        maxDD: metrics.maxDD || 0,
        maxDDPct: metrics.maxDDPct || 0,
        maxWinStreak: metrics.maxWinStreak || 0,
        maxLossStreak: metrics.maxLossStreak || 0,
        avgDiscipline: metrics.avgDiscipline || 0,
        startBalance: metrics.startBalance || 0,
        endBalance: metrics.endBalance || 0
      },
      trades: cleanTrades,
      notes: notes
    };

    var headEntries = [
      { name: 'README.txt', data: readmeLines.filter(function (l) { return l !== null; }).join('\r\n'), date: now },
      { name: 'summary.md', data: summaryMd, date: now },
      { name: 'analytics.json', data: JSON.stringify(analyticsPayload, null, 2), date: now }
    ];

    var csvText = typeof opts.buildCsv === 'function'
      ? opts.buildCsv(screenshotPathsByTradeId)
      : (typeof opts.csv === 'string' ? opts.csv : '');
    if (csvText) {
      headEntries.push({ name: 'trades.csv', data: csvText, date: now });
    }
    if (notes.length > 0) {
      headEntries.push({ name: 'notes.md', data: formatNotesMarkdown(notes, account.name || '', lang), date: now });
    }

    return createAsync(headEntries.concat(entries), zipOpts);
  }

  async function packTradeBundle(options, zipOpts) {
    var opts = options || {};
    var lang = opts.lang === 'en' ? 'en' : 'ru';
    var now = new Date();
    var exportedAt = opts.exportedAt || now.toISOString();
    var account = opts.account || {};
    var settings = account.settings || {};
    var currency = settings.currency || '';
    var trade = opts.trade || {};

    var rawShots = Array.isArray(trade.screenshots) && trade.screenshots.length
      ? trade.screenshots
      : (trade.screenshot ? [{ src: trade.screenshot, label: '' }] : []);
    var shotFiles = [];
    var shotEntries = [];
    var usedShotNames = new Set();

    for (var s = 0; s < rawShots.length; s++) {
      var shotItem = rawShots[s];
      var src = typeof shotItem === 'string' ? shotItem : (shotItem && shotItem.src);
      var label = shotItem && typeof shotItem === 'object' && shotItem.label ? String(shotItem.label) : '';
      var decoded = decodeDataImage(src);
      if (!decoded) continue;
      var fileName = buildShotFileName(trade, shotFiles.length, label, decoded.ext);
      var sSuffix = 2;
      while (usedShotNames.has(fileName.toLowerCase())) {
        var dot = fileName.lastIndexOf('.');
        fileName = fileName.slice(0, dot) + '_' + sSuffix + fileName.slice(dot);
        sSuffix++;
      }
      usedShotNames.add(fileName.toLowerCase());
      shotEntries.push({ name: fileName, data: decoded.bytes, compress: false, date: now });
      shotFiles.push({ file: fileName, label: label });
    }

    var cleanTrade = stripRawScreenshots(trade, shotFiles);
    var tradeMd = formatTradeMarkdown(trade, account.name || '', shotFiles, lang, currency);
    var tradeJson = JSON.stringify({
      format: 'tradejournal-trade-bundle',
      version: 1,
      app: 'TradeJournal',
      appVersion: opts.appVersion || '',
      exportedAt: exportedAt,
      account: { id: account.id || '', name: account.name || '', currency: currency, timezone: settings.timezone || '' },
      trade: cleanTrade
    }, null, 2);

    var entries = [
      { name: 'trade.md', data: tradeMd, date: now },
      { name: 'trade.json', data: tradeJson, date: now }
    ].concat(shotEntries);

    return createAsync(entries, zipOpts);
  }

  NS.zip = {
    crc32: crc32,
    utf8: utf8,
    create: create,
    createAsync: createAsync,
    packJournal: packJournal,
    packAccountBundle: packAccountBundle,
    packTradeBundle: packTradeBundle,
    sanitizeSlug: sanitizeSlug,
    read: read,
    readJournal: readJournal,
    MAX_ENTRIES: MAX_ENTRIES,
    MAX_TOTAL_SIZE: MAX_TOTAL_SIZE,
    MAX_ENTRY_SIZE: MAX_ENTRY_SIZE,
    MAX_ZIP_SHOT_BYTES: MAX_ZIP_SHOT_BYTES
  };
})();
