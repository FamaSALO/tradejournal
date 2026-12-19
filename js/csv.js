(function () {
  'use strict';
  const NS = (window.TJ = window.TJ || {});
  const U = NS.utils;

  function tr(value) {
    return NS.i18n && typeof NS.i18n.t === 'function' ? NS.i18n.t(value) : value;
  }

  // Header aliases are deliberately permissive: journals are often exported
  // from brokers and spreadsheet apps with Russian or English column names.
  const HEADER_ALIASES = {
    date: ['дата', 'date', 'дата сделки', 'trade date', 'дата открытия', 'open date'],
    time: ['время', 'time', 'время входа', 'entry time', 'время открытия'],
    symbol: ['инструмент', 'symbol', 'ticker', 'тикер', 'актив', 'instrument', 'pair', 'торговая пара'],
    side: ['направление', 'side', 'direction', 'тип', 'позиция', 'long/short'],
    entry: ['вход', 'entry', 'цена входа', 'entry price', 'open price', 'цена открытия'],
    exit: ['выход', 'exit', 'цена выхода', 'exit price', 'close price', 'цена закрытия'],
    stop: ['стоп', 'stop', 'stop loss', 'стоп лосс', 'стоп при входе', 'stop price', 'initial stop'],
    currentStop: ['текущий стоп', 'current stop', 'trailing stop', 'стоп текущий'],
    target: ['тейк', 'take profit', 'target', 'tp', 'тейк профит', 'take-profit'],
    qty: ['количество', 'qty', 'quantity', 'объем', 'объём', 'size', 'volume', 'кол-во', 'колво'],
    multiplier: ['множитель', 'multiplier', 'контракт', 'contract', 'contract size', 'множитель контракта', 'размер контракта'],
    fees: ['комиссия', 'fees', 'fee', 'commission', 'издержки'],
    setup: ['сетап', 'setup', 'стратегия', 'strategy'],
    emotion: ['эмоция', 'emotion', 'состояние', 'mood'],
    discipline: ['дисциплина', 'discipline', 'оценка'],
    tags: ['теги', 'tags', 'tag'],
    notes: ['заметка', 'заметки', 'notes', 'note', 'комментарий', 'comment'],
    entries: ['входы', 'entries', 'доборы', 'усреднения', 'scale in', 'entry legs'],
    exits: ['выходы', 'exits', 'частичные выходы', 'partial exits', 'exit legs', 'закрытия']
  };

  const EMOTION_ALIASES = {
    'спокоен': 'calm',
    'спокойно': 'calm',
    'calm': 'calm',
    'уверен': 'confident',
    'уверенно': 'confident',
    'confident': 'confident',
    'нейтрально': 'neutral',
    'нейтрален': 'neutral',
    'neutral': 'neutral',
    'fomo': 'fomo',
    'страх': 'fear',
    'fear': 'fear',
    'жадность': 'greed',
    'greed': 'greed',
    'месть': 'revenge',
    'revenge': 'revenge',
    'скука': 'boredom',
    'boredom': 'boredom',
    'эйфория': 'euphoria',
    'euphoria': 'euphoria'
  };

  const MAX_ROWS = 50000;
  const MAX_CELL_LENGTH = 50000;
  const MAX_ENTRIES = 50;
  const MAX_EXITS = 50;
  const MAX_ABS_NUM = 1e15;

  function boundedNum(value) {
    const parsed = number(value);
    if (parsed === null || Math.abs(parsed) > MAX_ABS_NUM) return null;
    return parsed;
  }

  function todayISO(timeZone) {
    if (U && typeof U.todayISO === 'function') return U.todayISO(timeZone);
    const now = new Date();
    return now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
  }

  function normalizeHeader(value) {
    return String(value === null || value === undefined ? '' : value)
      .replace(/^\uFEFF/, '')
      .trim()
      .toLowerCase()
      .replace(/[.:()]/g, '')
      .replace(/[_-]+/g, ' ')
      .replace(/\s+/g, ' ');
  }

  function splitSampleLine(line, delimiter) {
    const cells = [];
    let field = '';
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quoted) {
        if (ch === '"') {
          if (line[i + 1] === '"') { field += '"'; i++; }
          else quoted = false;
        } else {
          field += ch;
        }
        continue;
      }
      if (ch === '"' && field === '') {
        quoted = true;
      } else if (ch === delimiter) {
        cells.push(field);
        field = '';
      } else {
        field += ch;
      }
    }
    cells.push(field);
    return cells;
  }

  function sanitizeCsvText(text) {
    let s = String(text === null || text === undefined ? '' : text);
    if (s.charCodeAt(0) === 0xFEFF) s = s.slice(1);
    if (s.indexOf('\0') !== -1) s = s.replace(/\0/g, '');
    return s;
  }

  function detectDelimiter(text) {
    const raw = sanitizeCsvText(text);
    const lines = [];
    let pos = 0;
    const len = raw.length;
    let noNl = false;
    let noCr = false;
    while (pos < len && lines.length < 12) {
      const nl = noNl ? -1 : raw.indexOf('\n', pos);
      if (nl === -1) noNl = true;
      const cr = noCr ? -1 : raw.indexOf('\r', pos);
      if (cr === -1) noCr = true;
      let end;
      let nextPos;
      if (nl === -1 && cr === -1) {
        end = len;
        nextPos = len;
      } else if (cr !== -1 && (nl === -1 || cr < nl)) {
        end = cr;
        nextPos = (cr + 1 < len && raw.charCodeAt(cr + 1) === 10) ? cr + 2 : cr + 1;
      } else {
        end = nl;
        nextPos = nl + 1;
      }
      const line = raw.slice(pos, end);
      if (line.trim() !== '') lines.push(line);
      pos = nextPos;
    }
    if (!lines.length) return ';';
    const candidates = [';', ',', '\t'];
    let best = ';';
    let bestScore = -1;
    candidates.forEach(function (delimiter) {
      const counts = lines.map(function (line) { return splitSampleLine(line, delimiter).length; });
      const headerCols = counts[0];
      if (headerCols <= 1) return;
      const mapped = Object.keys(mapHeaders(splitSampleLine(lines[0], delimiter))).length;
      let consistent = 0;
      let totalDelims = headerCols - 1;
      for (let i = 1; i < counts.length; i++) {
        totalDelims += counts[i] - 1;
        if (counts[i] === headerCols) consistent++;
      }
      const consistency = counts.length > 1 ? consistent / (counts.length - 1) : 1;
      const score = mapped * 1000 + Math.round(consistency * 100) + Math.min(totalDelims, 50) * 0.01;
      if (score > bestScore) {
        bestScore = score;
        best = delimiter;
      }
    });
    return best;
  }

  function parse(text, options) {
    const source = sanitizeCsvText(text);
    const delimiter = (options && options.delimiter) || detectDelimiter(source);
    const delimCode = delimiter.charCodeAt(0);
    const len = source.length;
    const rows = [];
    let row = [];
    let field = '';
    let quoted = false;
    let rowLimitExceeded = false;
    let cellLimitExceeded = false;

    function appendSlice(start, end) {
      if (end <= start) return;
      const room = MAX_CELL_LENGTH - field.length;
      if (room <= 0) {
        cellLimitExceeded = true;
        return;
      }
      const sliceLen = end - start;
      if (sliceLen <= room) {
        field = field ? field + source.slice(start, end) : source.slice(start, end);
      } else {
        field = field ? field + source.slice(start, start + room) : source.slice(start, start + room);
        cellLimitExceeded = true;
      }
    }

    function pushRow() {
      row.push(field);
      field = '';
      if (rows.length >= MAX_ROWS) {
        rowLimitExceeded = true;
        row = [];
        return false;
      }
      rows.push(row);
      row = [];
      return true;
    }

    let i = 0;
    while (i < len) {
      if (quoted) {
        const nextQuote = source.indexOf('"', i);
        if (nextQuote === -1) {
          appendSlice(i, len);
          break;
        }
        appendSlice(i, nextQuote);
        if (nextQuote + 1 < len && source.charCodeAt(nextQuote + 1) === 34) {
          if (field.length < MAX_CELL_LENGTH) field += '"';
          else cellLimitExceeded = true;
          i = nextQuote + 2;
        } else {
          quoted = false;
          i = nextQuote + 1;
        }
        continue;
      }

      const start = i;
      let code = 0;
      while (i < len) {
        code = source.charCodeAt(i);
        if (code === delimCode || code === 10 || code === 13 || (code === 34 && i === start && field === '')) break;
        i++;
      }
      if (i > start) appendSlice(start, i);
      if (i >= len) break;
      if (code === 34 && field === '') {
        quoted = true;
        i++;
      } else if (code === delimCode) {
        row.push(field);
        field = '';
        i++;
      } else if (code === 10) {
        i++;
        if (!pushRow()) break;
      } else {
        // CR: skip following LF if CRLF.
        i = (i + 1 < len && source.charCodeAt(i + 1) === 10) ? i + 2 : i + 1;
        if (!pushRow()) break;
      }
    }
    if (!rowLimitExceeded && (field !== '' || row.length)) {
      pushRow();
    }

    while (rows.length && rows[rows.length - 1].every(function (cell) { return String(cell).trim() === ''; })) {
      rows.pop();
    }

    return {
      delimiter: delimiter,
      rows: rows,
      unclosedQuote: quoted,
      rowLimitExceeded: rowLimitExceeded,
      cellLimitExceeded: cellLimitExceeded
    };
  }

  function decodeBytes(arrayBuffer) {
    const bytes = arrayBuffer instanceof Uint8Array ? arrayBuffer : new Uint8Array(arrayBuffer || 0);
    if (typeof TextDecoder === 'function') {
      try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch (err) {
        try {
          return new TextDecoder('windows-1251').decode(bytes);
        } catch (err2) {
          return new TextDecoder('utf-8').decode(bytes);
        }
      }
    }
    let out = '';
    for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
    return out;
  }

  function mapHeaders(headers) {
    const normalized = (headers || []).map(normalizeHeader);
    const mapping = {};
    Object.keys(HEADER_ALIASES).forEach(function (field) {
      const aliases = HEADER_ALIASES[field];
      const index = normalized.findIndex(function (header) {
        return aliases.indexOf(header) !== -1;
      });
      if (index !== -1) mapping[field] = index;
    });
    return mapping;
  }

  function cell(row, mapping, field) {
    const index = mapping[field];
    return index === undefined ? '' : (row[index] === undefined ? '' : row[index]);
  }

  const PLAIN_NUM_RE = /^[+-]?\d+(?:\.\d+)?$/;
  const CSV_DAYS_IN_MONTH = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

  function number(value) {
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    let text = String(value === null || value === undefined ? '' : value).trim();
    if (!text) return null;
    if (PLAIN_NUM_RE.test(text)) {
      const fast = Number(text);
      if (!Number.isFinite(fast)) return null;
      return fast === 0 ? 0 : fast;
    }
    let negative = false;
    if (/^\(.*\)$/.test(text)) { negative = true; text = text.slice(1, -1); }
    text = text
      .replace(/[\u2212\u2013]/g, '-')
      .replace(/[\s\u00a0\u202f']/g, '')
      .replace(/[€$£¥₽₸]/g, '')
      .replace(/%$/, '');
    if (!text) return null;
    const signMatch = /^([+-])(.*)$/.exec(text);
    const sign = signMatch ? signMatch[1] : '';
    let body = signMatch ? signMatch[2] : text;
    if (!body) return null;
    if (body.indexOf(',') !== -1 && body.indexOf('.') !== -1) {
      if (body.lastIndexOf(',') > body.lastIndexOf('.')) {
        body = body.replace(/\./g, '').replace(',', '.');
      } else {
        body = body.replace(/,/g, '');
      }
    } else if (/^[1-9]\d{0,2}(?:,\d{3})+$/.test(body)) {
      body = body.replace(/,/g, '');
    } else if (/^[1-9]\d{0,2}(?:\.\d{3}){2,}$/.test(body)) {
      body = body.replace(/\./g, '');
    } else if (body.indexOf(',') !== -1) {
      body = body.replace(',', '.');
    }
    const parsed = Number(sign + body);
    if (!Number.isFinite(parsed)) return null;
    if (parsed === 0) return 0;
    return negative ? (parsed < 0 ? parsed : -parsed) : parsed;
  }

  function isoDate(year, month, day) {
    if (year < 100 || month < 1 || month > 12 || day < 1) return '';
    const maxDay = month === 2
      ? (((year % 4 === 0 && year % 100 !== 0) || year % 400 === 0) ? 29 : 28)
      : CSV_DAYS_IN_MONTH[month];
    if (day > maxDay) return '';
    return year + '-' + (month < 10 ? '0' + month : String(month)) + '-' + (day < 10 ? '0' + day : String(day));
  }

  function date(value) {
    const text = String(value === null || value === undefined ? '' : value).trim();
    if (!text) return '';
    const iso = text.match(/^(\d{4})[./-](\d{1,2})[./-](\d{1,2})(?:$|[\sT])/);
    if (iso) return isoDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    const dotted = text.match(/^(\d{1,2})[./](\d{1,2})[./](\d{2,4})(?:$|[\sT])/);
    if (dotted) {
      let day = Number(dotted[1]);
      let month = Number(dotted[2]);
      let year = Number(dotted[3]);
      if (year < 100) year += year >= 70 ? 1900 : 2000;
      if (month > 12 && day <= 12) {
        const swap = day;
        day = month;
        month = swap;
      }
      return isoDate(year, month, day);
    }
    if (/^\d{5}(?:\.\d+)?$/.test(text)) {
      const serial = Number(text);
      if (serial > 20000 && serial < 80000) {
        const epoch = new Date(Date.UTC(1899, 11, 30));
        const dateValue = new Date(epoch.getTime() + serial * 86400000);
        return dateValue.getUTCFullYear() + '-' + String(dateValue.getUTCMonth() + 1).padStart(2, '0') + '-' + String(dateValue.getUTCDate()).padStart(2, '0');
      }
    }
    return '';
  }

  function time(value) {
    const match = String(value === null || value === undefined ? '' : value).trim().match(/^(\d{1,2}):(\d{2})/);
    if (!match) return '';
    const hours = Number(match[1]);
    const minutes = Number(match[2]);
    if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return '';
    return String(hours).padStart(2, '0') + ':' + String(minutes).padStart(2, '0');
  }

  function side(value) {
    const text = String(value === null || value === undefined ? '' : value).trim().toLowerCase();
    if (!text) return 'long';
    if (/short|шорт|sell|прода|^s$/.test(text)) return 'short';
    if (/long|лонг|buy|покуп|^l$/.test(text)) return 'long';
    return '';
  }

  function emotion(value) {
    const text = String(value === null || value === undefined ? '' : value).trim();
    if (!text || text === '—' || text === '-') return '';
    const lower = text.toLowerCase();
    return Object.prototype.hasOwnProperty.call(EMOTION_ALIASES, lower) ? EMOTION_ALIASES[lower] : text;
  }

  function tags(value) {
    return String(value === null || value === undefined ? '' : value)
      .split(/[,;|]/)
      .map(function (tag) { return tag.trim(); })
      .filter(Boolean)
      .slice(0, 12);
  }

  function parseLegs(value, fallbackDate, kind) {
    const text = String(value === null || value === undefined ? '' : value).trim();
    if (!text) return { legs: [], errors: [] };
    const isEntry = kind === 'entry';
    const maxLegs = isEntry ? MAX_ENTRIES : MAX_EXITS;
    const parts = text.split(/\s*[|;]\s*/).filter(Boolean);
    const legs = [];
    const errors = [];
    if (parts.length > maxLegs) {
      errors.push(
        tr(isEntry ? 'Слишком много входов: максимум {max}.' : 'Слишком много выходов: максимум {max}.')
          .replace('{max}', maxLegs)
      );
      return { legs: legs, errors: errors };
    }
    parts.forEach(function (part, index) {
      const match = part.match(/^([^@]+)@([^@]+)(?:@(.+))?$/);
      if (!match) {
        errors.push(tr(isEntry ? 'вход {index}: ожидается формат «количество@цена»' : 'выход {index}: ожидается формат «количество@цена»').replace('{index}', index + 1));
        return;
      }
      const qty = number(match[1]);
      const price = number(match[2]);
      if (qty === null || qty <= 0 || Math.abs(qty) > MAX_ABS_NUM) {
        errors.push(tr(isEntry ? 'вход {index}: некорректное количество' : 'выход {index}: некорректное количество').replace('{index}', index + 1));
        return;
      }
      if (price === null || Math.abs(price) > MAX_ABS_NUM || (isEntry && price <= 0)) {
        errors.push(tr(isEntry ? 'вход {index}: некорректная цена' : 'выход {index}: некорректная цена').replace('{index}', index + 1));
        return;
      }
      let legDate = fallbackDate;
      if (match[3] !== undefined && match[3] !== '') {
        const parsedDate = date(match[3]);
        if (!parsedDate) {
          errors.push(tr(isEntry ? 'вход {index}: некорректная дата' : 'выход {index}: некорректная дата').replace('{index}', index + 1));
          return;
        }
        legDate = parsedDate;
      }
      legs.push({ qty: qty, price: price, date: legDate });
    });
    return { legs: legs, errors: errors };
  }

  function parseExits(value, fallbackDate) {
    const res = parseLegs(value, fallbackDate, 'exit');
    return { exits: res.legs, errors: res.errors };
  }

  function parseEntries(value, fallbackDate) {
    const res = parseLegs(value, fallbackDate, 'entry');
    return { entries: res.legs, errors: res.errors };
  }

  function roundKey(value) {
    const num = number(value);
    return num === null ? '' : String(Math.round(num * 1e8) / 1e8);
  }

  function exitsOf(trade) {
    if (trade && Array.isArray(trade.exits) && trade.exits.length) return trade.exits;
    if (trade && trade.exit !== null && trade.exit !== undefined && trade.exit !== '') {
      return [{ qty: trade.qty, price: trade.exit, date: trade.date }];
    }
    return [];
  }

  function entriesOf(trade) {
    if (trade && Array.isArray(trade.entries) && trade.entries.length > 1) return trade.entries;
    return [];
  }

  function fingerprint(trade) {
    if (!trade) return '';
    const exits = exitsOf(trade).map(function (exit) {
      return roundKey(exit.qty) + '@' + roundKey(exit.price);
    }).join('|');
    const entries = entriesOf(trade).map(function (leg) {
      return roundKey(leg.qty) + '@' + roundKey(leg.price);
    }).join('|');
    const parts = [
      String(trade.date || ''),
      String(trade.time || ''),
      String(trade.symbol || '').trim().toUpperCase(),
      trade.side === 'short' ? 'short' : 'long',
      roundKey(trade.entry),
      roundKey(trade.qty),
      roundKey(trade.multiplier === undefined ? 1 : trade.multiplier),
      exits
    ];
    if (entries) parts.push(entries);
    return parts.join('~');
  }

  function analyze(text, existingTrades, options) {
    options = options || {};
    const parsed = parse(text);
    const result = {
      delimiter: parsed.delimiter,
      headers: [],
      mapping: {},
      trades: [],
      errors: [],
      warnings: [],
      duplicates: 0,
      stats: { rows: 0, valid: 0, duplicates: 0, errors: 0, warnings: 0, exits: 0 }
    };
    if (!parsed.rows.length) {
      result.errors.push(tr('Файл пуст.'));
      result.stats.errors = 1;
      return result;
    }
    if (parsed.unclosedQuote) {
      result.errors.push(tr('В CSV-файле обнаружена незакрытая кавычка.'));
      result.stats.errors = 1;
      return result;
    }
    if (parsed.rowLimitExceeded) {
      result.warnings.push(tr('CSV-файл обрезан до {max} строк.').replace('{max}', MAX_ROWS));
    }

    result.headers = parsed.rows[0].map(function (header) { return String(header).trim(); });
    result.mapping = mapHeaders(result.headers);
    const hasEntriesCol = result.mapping.entries !== undefined;
    const required = hasEntriesCol ? ['symbol'] : ['symbol', 'entry', 'qty'];
    const missing = required.filter(function (field) { return result.mapping[field] === undefined; });
    if (missing.length) {
      const labels = { symbol: tr('Инструмент'), entry: tr('Вход'), qty: tr('Количество') };
      result.errors.push(
        tr('Не найдены обязательные колонки: {cols}.')
          .replace('{cols}', missing.map(function (field) { return labels[field]; }).join(', '))
      );
      result.stats.errors = 1;
      return result;
    }

    const existingKeys = new Set((existingTrades || []).map(fingerprint).filter(Boolean));
    const rowCount = parsed.rows.length - 1;
    let fallbackToday = '';
    result.stats.rows = rowCount;

    for (let index = 0; index < rowCount; index++) {
      const row = parsed.rows[index + 1];
      const line = index + 2;
      if (!row.length) continue;
      let allEmpty = true;
      for (let c = 0; c < row.length; c++) {
        if (String(row[c]).trim() !== '') { allEmpty = false; break; }
      }
      if (allEmpty) continue;

      const symbol = String(cell(row, result.mapping, 'symbol')).trim().toUpperCase();
      if (!symbol) {
        result.errors.push(tr('Строка {line}: не указан инструмент.').replace('{line}', line));
        continue;
      }

      const rawDate = cell(row, result.mapping, 'date');
      const rawDateText = String(rawDate === null || rawDate === undefined ? '' : rawDate).trim();
      let tradeDate = date(rawDate);
      let tradeTime = time(cell(row, result.mapping, 'time'));
      if (rawDateText && !tradeDate) {
        result.errors.push(
          tr('Строка {line}: дата «{date}» не распознана.')
            .replace('{line}', line)
            .replace('{date}', rawDateText)
        );
        continue;
      } else if (tradeDate && !tradeTime && rawDateText) {
        const tzMatch = rawDateText.match(/^(\d{4})-(\d{1,2})-(\d{1,2})[T\s](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})$/i);
        if (tzMatch) {
          const offset = tzMatch[7].toUpperCase() === 'Z'
            ? 'Z'
            : (tzMatch[7].length === 5 ? tzMatch[7].slice(0, 3) + ':' + tzMatch[7].slice(3) : tzMatch[7]);
          const normalizedIso =
            tzMatch[1] + '-' + String(Number(tzMatch[2])).padStart(2, '0') + '-' + String(Number(tzMatch[3])).padStart(2, '0') +
            'T' + String(Number(tzMatch[4])).padStart(2, '0') + ':' + tzMatch[5] + ':' + (tzMatch[6] || '00') + offset;
          const hours = Number(tzMatch[4]);
          const minutes = Number(tzMatch[5]);
          const seconds = Number(tzMatch[6] || 0);
          if (hours <= 23 && minutes <= 59 && seconds <= 59 && U && typeof U.utcToZoned === 'function') {
            const zoned = U.utcToZoned(normalizedIso, options.timeZone);
            if (zoned && zoned.date && zoned.time) {
              tradeDate = zoned.date;
              tradeTime = zoned.time;
            }
          }
        } else {
          const localMatch = rawDateText.match(/(?:T|\s)(\d{1,2}:\d{2})(?::\d{2}(?:\.\d+)?)?\s*$/);
          if (localMatch) tradeTime = time(localMatch[1]);
        }
      }
      if (!tradeDate) {
        if (!fallbackToday) fallbackToday = todayISO(options.timeZone);
        tradeDate = fallbackToday;
      }

      const rawEntriesCell = cell(row, result.mapping, 'entries');
      let entries = [];
      if (rawEntriesCell && String(rawEntriesCell).trim()) {
        const parsedEntries = parseEntries(rawEntriesCell, tradeDate);
        if (parsedEntries.errors.length) {
          result.errors.push(
            tr('Строка {line}: {details}.')
              .replace('{line}', line)
              .replace('{details}', parsedEntries.errors.join('; '))
          );
          continue;
        }
        entries = parsedEntries.entries;
      }
      let entry = boundedNum(cell(row, result.mapping, 'entry'));
      let qty = boundedNum(cell(row, result.mapping, 'qty'));
      if (entries.length) {
        const eQty = entries.reduce(function (sum, leg) { return sum + leg.qty; }, 0);
        const eVal = entries.reduce(function (sum, leg) { return sum + leg.qty * leg.price; }, 0);
        if (eQty > 0) {
          qty = eQty;
          entry = eVal / eQty;
        }
      }
      if (entry === null || entry < 0 || !Number.isFinite(entry) || Math.abs(entry) > MAX_ABS_NUM) {
        result.errors.push(tr('Строка {line}: некорректная цена входа.').replace('{line}', line));
        continue;
      }
      if (qty === null || qty <= 0 || !Number.isFinite(qty) || Math.abs(qty) > MAX_ABS_NUM) {
        result.errors.push(tr('Строка {line}: количество должно быть больше нуля.').replace('{line}', line));
        continue;
      }

      const tradeSide = side(cell(row, result.mapping, 'side'));
      if (!tradeSide) {
        result.errors.push(tr('Строка {line}: направление должно быть Long/Short (или покупка/продажа).').replace('{line}', line));
        continue;
      }

      const stopRaw = boundedNum(cell(row, result.mapping, 'stop'));
      const stop = stopRaw !== null && stopRaw >= 0 ? stopRaw : null;
      const currentStopRaw = boundedNum(cell(row, result.mapping, 'currentStop'));
      const currentStop = currentStopRaw !== null && currentStopRaw >= 0 ? currentStopRaw : null;
      const targetRaw = boundedNum(cell(row, result.mapping, 'target'));
      const target = targetRaw !== null && targetRaw >= 0 ? targetRaw : null;
      const multiplierRaw = number(cell(row, result.mapping, 'multiplier'));
      const multiplier = multiplierRaw !== null && multiplierRaw > 0 ? multiplierRaw : 1;
      if (multiplierRaw !== null && multiplierRaw <= 0) {
        result.warnings.push(tr('Строка {line}: множитель должен быть больше нуля, использован 1.').replace('{line}', line));
      }
      let fees = number(cell(row, result.mapping, 'fees'));
      if (fees === null || fees < 0 || Math.abs(fees) > MAX_ABS_NUM) {
        if (fees !== null && fees < 0) result.warnings.push(tr('Строка {line}: комиссия не может быть отрицательной, использован 0.').replace('{line}', line));
        fees = 0;
      }

      const rawExitsCell = cell(row, result.mapping, 'exits');
      const parsedExits = (rawExitsCell && String(rawExitsCell).trim())
        ? parseExits(rawExitsCell, tradeDate)
        : { exits: [], errors: [] };
      if (parsedExits.errors.length) {
        result.errors.push(
          tr('Строка {line}: {details}.')
            .replace('{line}', line)
            .replace('{details}', parsedExits.errors.join('; '))
        );
        continue;
      }
      let exits = parsedExits.exits;
      if (!exits.length) {
        const exitPrice = number(cell(row, result.mapping, 'exit'));
        if (exitPrice !== null) {
          if (Math.abs(exitPrice) > MAX_ABS_NUM) {
            result.errors.push(
              tr('Строка {line}: {details}.')
                .replace('{line}', line)
                .replace('{details}', tr('выход {index}: некорректная цена').replace('{index}', 1))
            );
            continue;
          }
          exits = [{ qty: qty, price: exitPrice, date: tradeDate }];
        }
      }
      const exitQty = exits.reduce(function (sum, exit) { return sum + exit.qty; }, 0);
      if (exitQty > qty + 1e-9) {
        result.errors.push(
          tr('Строка {line}: сумма частичных выходов больше количества ({closed} > {qty}).')
            .replace('{line}', line)
            .replace('{closed}', exitQty)
            .replace('{qty}', qty)
        );
        continue;
      }

      const trade = {
        date: tradeDate,
        time: tradeTime,
        symbol: symbol,
        side: tradeSide,
        entry: entry,
        stop: stop,
        currentStop: currentStop,
        target: target,
        qty: qty,
        multiplier: multiplier,
        fees: fees,
        entries: entries,
        exits: exits,
        setup: String(cell(row, result.mapping, 'setup')).trim(),
        emotion: emotion(cell(row, result.mapping, 'emotion')),
        discipline: number(cell(row, result.mapping, 'discipline')),
        tags: tags(cell(row, result.mapping, 'tags')),
        notes: String(cell(row, result.mapping, 'notes')).trim()
      };

      const key = fingerprint(trade);
      if (existingKeys.has(key)) {
        result.duplicates++;
        continue;
      }
      existingKeys.add(key);
      result.trades.push(trade);
      result.stats.exits += exits.length;
    }

    result.stats.valid = result.trades.length;
    result.stats.duplicates = result.duplicates;
    result.stats.errors = result.errors.length;
    result.stats.warnings = result.warnings.length;
    return result;
  }

  NS.csv = {
    HEADER_ALIASES: HEADER_ALIASES,
    detectDelimiter: detectDelimiter,
    decodeBytes: decodeBytes,
    parse: parse,
    mapHeaders: mapHeaders,
    number: number,
    date: date,
    time: time,
    side: side,
    parseEntries: parseEntries,
    parseExits: parseExits,
    MAX_ENTRIES: MAX_ENTRIES,
    MAX_EXITS: MAX_EXITS,
    fingerprint: fingerprint,
    analyze: analyze
  };
})();
