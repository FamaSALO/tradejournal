(function () {
  'use strict';

  const NS = (window.TJ = window.TJ || {});
  const A4_WIDTH_PT = 595.28;
  const A4_HEIGHT_PT = 841.89;
  const PAGE_W = 1240;
  const PAGE_H = 1754;
  const MARGIN_X = 64;
  const MARGIN_TOP = 64;
  const FOOTER_Y = PAGE_H - 46;
  const CONTENT_BOTTOM = PAGE_H - 86;
  const CONTENT_W = PAGE_W - MARGIN_X * 2;
  const FONT_FAMILY = 'Inter, "Segoe UI", Arial, sans-serif';

  function tr(text) {
    return NS.i18n && typeof NS.i18n.t === 'function' ? NS.i18n.t(text) : text;
  }

  function asciiBytes(str) {
    const out = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) {
      out[i] = str.charCodeAt(i) & 0xff;
    }
    return out;
  }

  function concatChunks(chunks) {
    let total = 0;
    for (let i = 0; i < chunks.length; i++) total += chunks[i].length;
    const out = new Uint8Array(total);
    let offset = 0;
    for (let i = 0; i < chunks.length; i++) {
      out.set(chunks[i], offset);
      offset += chunks[i].length;
    }
    return out;
  }

  function buildPdfFromJpegs(pages) {
    const list = Array.isArray(pages) ? pages : [];
    if (!list.length) throw new Error('PDF report has no pages.');

    const chunks = [];
    let offset = 0;
    const offsets = [0];

    function pushBytes(bytes) {
      chunks.push(bytes);
      offset += bytes.length;
    }

    function pushAscii(str) {
      pushBytes(asciiBytes(str));
    }

    pushBytes(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

    const pageCount = list.length;
    const kidRefs = [];
    for (let i = 0; i < pageCount; i++) {
      kidRefs.push((3 + i * 3) + ' 0 R');
    }

    // Object 1: Catalog
    offsets.push(offset);
    pushAscii('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

    // Object 2: Pages
    offsets.push(offset);
    pushAscii('2 0 obj\n<< /Type /Pages /Kids [' + kidRefs.join(' ') + '] /Count ' + pageCount + ' >>\nendobj\n');

    for (let i = 0; i < pageCount; i++) {
      const page = list[i];
      const wPt = Number(page.widthPt || A4_WIDTH_PT).toFixed(2);
      const hPt = Number(page.heightPt || A4_HEIGHT_PT).toFixed(2);
      const wPx = Math.max(1, Math.round(Number(page.widthPx || PAGE_W)));
      const hPx = Math.max(1, Math.round(Number(page.heightPx || PAGE_H)));
      const rawBytes = page.jpegBytes;
      const jpeg = ArrayBuffer.isView(rawBytes)
        ? new Uint8Array(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength)
        : new Uint8Array(rawBytes || 0);

      const pageObjId = 3 + i * 3;
      const contentObjId = pageObjId + 1;
      const imageObjId = pageObjId + 2;

      offsets.push(offset);
      pushAscii(
        pageObjId + ' 0 obj\n' +
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + wPt + ' ' + hPt + '] ' +
        '/Resources << /XObject << /Im0 ' + imageObjId + ' 0 R >> >> ' +
        '/Contents ' + contentObjId + ' 0 R >>\n' +
        'endobj\n'
      );

      const contentStream = 'q\n' + wPt + ' 0 0 ' + hPt + ' 0 0 cm\n/Im0 Do\nQ\n';
      offsets.push(offset);
      pushAscii(
        contentObjId + ' 0 obj\n' +
        '<< /Length ' + contentStream.length + ' >>\n' +
        'stream\n' + contentStream + 'endstream\n' +
        'endobj\n'
      );

      offsets.push(offset);
      pushAscii(
        imageObjId + ' 0 obj\n' +
        '<< /Type /XObject /Subtype /Image /Width ' + wPx + ' /Height ' + hPx +
        ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + jpeg.length + ' >>\n' +
        'stream\n'
      );
      pushBytes(jpeg);
      pushAscii('\nendstream\nendobj\n');
    }

    const xrefOffset = offset;
    pushAscii('xref\n0 ' + offsets.length + '\n');
    pushAscii('0000000000 65535 f \n');
    for (let i = 1; i < offsets.length; i++) {
      pushAscii(String(offsets[i]).padStart(10, '0') + ' 00000 n \n');
    }
    pushAscii(
      'trailer\n<< /Size ' + offsets.length + ' /Root 1 0 R >>\n' +
      'startxref\n' + xrefOffset + '\n%%EOF\n'
    );

    return concatChunks(chunks);
  }

  function dataUrlToBytes(dataUrl) {
    const comma = String(dataUrl || '').indexOf(',');
    const b64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function drawRoundedRect(ctx, x, y, w, h, r, fill, stroke) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }

  function wrapLines(ctx, text, maxWidth) {
    const paragraphs = String(text || '').replace(/\r/g, '').split('\n');
    const lines = [];
    paragraphs.forEach(function (para) {
      if (!para.trim()) {
        lines.push('');
        return;
      }
      const words = para.split(/\s+/);
      let line = '';
      words.forEach(function (word) {
        const candidate = line ? line + ' ' + word : word;
        if (ctx.measureText(candidate).width <= maxWidth) {
          line = candidate;
          return;
        }
        if (line) {
          lines.push(line);
          line = '';
        }
        if (ctx.measureText(word).width <= maxWidth) {
          line = word;
        } else {
          let pos = 0;
          const wLen = word.length;
          while (pos < wLen) {
            if (ctx.measureText(word.slice(pos)).width <= maxWidth) {
              line = word.slice(pos);
              break;
            }
            let lo = 1;
            let hi = wLen - pos;
            while (lo < hi) {
              const mid = (lo + hi + 1) >> 1;
              if (ctx.measureText(word.slice(pos, pos + mid)).width <= maxWidth) lo = mid;
              else hi = mid - 1;
            }
            lines.push(word.slice(pos, pos + lo));
            pos += lo;
          }
        }
      });
      if (line) lines.push(line);
    });
    return lines;
  }

  function truncateText(ctx, text, maxWidth) {
    const raw = String(text || '');
    if (ctx.measureText(raw).width <= maxWidth) return raw;
    let lo = 1;
    let hi = raw.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (ctx.measureText(raw.slice(0, mid) + '…').width <= maxWidth) lo = mid;
      else hi = mid - 1;
    }
    return raw.slice(0, lo) + '…';
  }

  function toneColor(tone) {
    if (tone === 'pos') return '#047857';
    if (tone === 'neg') return '#be123c';
    return '#0f172a';
  }

  function createPageCanvas() {
    const canvas = document.createElement('canvas');
    canvas.width = PAGE_W;
    canvas.height = PAGE_H;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, PAGE_W, PAGE_H);
    ctx.textBaseline = 'top';
    return { canvas: canvas, ctx: ctx };
  }

  function renderReportCanvases(reportData) {
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
      throw new Error('PDF rendering requires a browser canvas environment.');
    }

    const pages = [];
    let current = createPageCanvas();
    let ctx = current.ctx;
    let y = MARGIN_TOP;

    function newPage() {
      current = createPageCanvas();
      ctx = current.ctx;
      pages.push(current);
      y = MARGIN_TOP;
    }

    function ensureSpace(heightNeeded) {
      if (y + heightNeeded > CONTENT_BOTTOM) {
        newPage();
        return true;
      }
      return false;
    }

    pages.push(current);

    // Header
    ctx.fillStyle = '#0f172a';
    ctx.font = '700 32px ' + FONT_FAMILY;
    ctx.fillText(truncateText(ctx, (reportData.title || tr('Разбор периода')) + ' — ' + (reportData.accountName || ''), CONTENT_W - 220), MARGIN_X, y);

    ctx.fillStyle = '#64748b';
    ctx.font = '500 18px ' + FONT_FAMILY;
    ctx.textAlign = 'right';
    ctx.fillText(String(reportData.generatedLabel || ''), PAGE_W - MARGIN_X, y + 8);
    ctx.textAlign = 'left';
    y += 44;

    ctx.fillStyle = '#475569';
    ctx.font = '500 19px ' + FONT_FAMILY;
    ctx.fillText(truncateText(ctx, String(reportData.metaLabel || ''), CONTENT_W), MARGIN_X, y);
    y += 34;

    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(MARGIN_X, y);
    ctx.lineTo(PAGE_W - MARGIN_X, y);
    ctx.stroke();
    y += 22;

    // KPI grid (4 columns x 2 rows)
    const kpis = Array.isArray(reportData.kpis) ? reportData.kpis : [];
    if (kpis.length) {
      const gap = 14;
      const cols = 4;
      const tileW = (CONTENT_W - gap * (cols - 1)) / cols;
      const tileH = 104;
      const rows = Math.ceil(kpis.length / cols);
      ensureSpace(rows * (tileH + gap));
      kpis.forEach(function (item, idx) {
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        const tx = MARGIN_X + col * (tileW + gap);
        const ty = y + row * (tileH + gap);
        drawRoundedRect(ctx, tx, ty, tileW, tileH, 12, '#f8fafc', '#cbd5e1');
        ctx.fillStyle = '#64748b';
        ctx.font = '600 15px ' + FONT_FAMILY;
        ctx.fillText(truncateText(ctx, item.label, tileW - 24), tx + 14, ty + 14);
        ctx.fillStyle = toneColor(item.tone);
        ctx.font = '700 24px ' + FONT_FAMILY;
        ctx.fillText(truncateText(ctx, item.value, tileW - 24), tx + 14, ty + 40);
        if (item.sub) {
          ctx.fillStyle = '#64748b';
          ctx.font = '500 14px ' + FONT_FAMILY;
          ctx.fillText(truncateText(ctx, item.sub, tileW - 24), tx + 14, ty + 74);
        }
      });
      y += rows * (tileH + gap) + 12;
    }

    // Equity curve
    ensureSpace(260);
    ctx.fillStyle = '#0f172a';
    ctx.font = '700 20px ' + FONT_FAMILY;
    ctx.fillText(tr('Кривая капитала'), MARGIN_X, y);
    y += 30;

    const validPoints = (reportData.eqPoints || []).filter(function (p) { return p && Number.isFinite(p.value); });
    const boxH = 204;
    drawRoundedRect(ctx, MARGIN_X, y, CONTENT_W, boxH, 12, '#f8fafc', '#cbd5e1');
    if (validPoints.length < 2) {
      ctx.fillStyle = '#64748b';
      ctx.font = '500 17px ' + FONT_FAMILY;
      ctx.fillText(tr('Недостаточно закрытых сделок для кривой капитала.'), MARGIN_X + 22, y + 88);
    } else {
      let min = validPoints[0].value;
      let max = validPoints[0].value;
      for (let i = 1; i < validPoints.length; i++) {
        if (validPoints[i].value < min) min = validPoints[i].value;
        if (validPoints[i].value > max) max = validPoints[i].value;
      }
      const span = max - min;
      const padX = 28;
      const padY = 24;
      const plotW = CONTENT_W - padX * 2;
      const plotH = boxH - padY * 2;
      ctx.strokeStyle = '#cbd5e1';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(MARGIN_X + padX, y + boxH - padY);
      ctx.lineTo(MARGIN_X + CONTENT_W - padX, y + boxH - padY);
      ctx.stroke();

      const positive = validPoints[validPoints.length - 1].value >= validPoints[0].value;
      ctx.strokeStyle = positive ? '#059669' : '#e11d48';
      ctx.lineWidth = 3.2;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.beginPath();
      validPoints.forEach(function (p, i) {
        const px = MARGIN_X + padX + (i / (validPoints.length - 1)) * plotW;
        const py = span > 1e-9
          ? (y + boxH - padY) - ((p.value - min) / span) * plotH
          : y + boxH / 2;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
    }
    y += boxH + 26;

    // Helper for tables
    function drawTableSection(title, columns, rows, emptyText) {
      ensureSpace(120);
      ctx.fillStyle = '#0f172a';
      ctx.font = '700 20px ' + FONT_FAMILY;
      ctx.fillText(title, MARGIN_X, y);
      y += 30;

      function drawHeaderRow() {
        ctx.fillStyle = '#f1f5f9';
        ctx.fillRect(MARGIN_X, y, CONTENT_W, 36);
        ctx.strokeStyle = '#cbd5e1';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(MARGIN_X, y + 36);
        ctx.lineTo(PAGE_W - MARGIN_X, y + 36);
        ctx.stroke();
        ctx.fillStyle = '#475569';
        ctx.font = '700 15px ' + FONT_FAMILY;
        let colX = MARGIN_X;
        columns.forEach(function (col) {
          const w = col.width;
          ctx.textAlign = col.align === 'right' ? 'right' : 'left';
          const textX = col.align === 'right' ? colX + w - 10 : colX + 10;
          ctx.fillText(truncateText(ctx, col.label, w - 20), textX, y + 10);
          colX += w;
        });
        ctx.textAlign = 'left';
        y += 38;
      }

      drawHeaderRow();

      if (!rows.length) {
        ctx.fillStyle = '#64748b';
        ctx.font = '500 16px ' + FONT_FAMILY;
        ctx.fillText(emptyText, MARGIN_X + 10, y + 10);
        y += 42;
        return;
      }

      rows.forEach(function (cells) {
        if (y + 38 > CONTENT_BOTTOM) {
          newPage();
          ctx.fillStyle = '#0f172a';
          ctx.font = '700 20px ' + FONT_FAMILY;
          ctx.fillText(title, MARGIN_X, y);
          y += 30;
          drawHeaderRow();
        }
        let colX = MARGIN_X;
        cells.forEach(function (cell, cIdx) {
          const col = columns[cIdx];
          const w = col.width;
          ctx.fillStyle = toneColor(cell.tone);
          ctx.font = (cell.bold ? '600 ' : '500 ') + '16px ' + FONT_FAMILY;
          ctx.textAlign = col.align === 'right' ? 'right' : 'left';
          const textX = col.align === 'right' ? colX + w - 10 : colX + 10;
          ctx.fillText(truncateText(ctx, cell.text, w - 20), textX, y + 10);
          colX += w;
        });
        ctx.textAlign = 'left';
        ctx.strokeStyle = '#e2e8f0';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(MARGIN_X, y + 36);
        ctx.lineTo(PAGE_W - MARGIN_X, y + 36);
        ctx.stroke();
        y += 36;
      });
      y += 24;
    }

    const setupCols = [
      { label: tr('Сетап'), width: 412, align: 'left' },
      { label: tr('Сделок'), width: 120, align: 'right' },
      { label: tr('Винрейт'), width: 130, align: 'right' },
      { label: tr('Средний R'), width: 140, align: 'right' },
      { label: 'P&L', width: 180, align: 'right' },
      { label: tr('Профит-фактор'), width: 130, align: 'right' }
    ];
    drawTableSection(tr('Эффективность сетапов'), setupCols, reportData.setupRows || [], tr('Нет данных за период'));

    if (reportData.emotionRows && reportData.emotionRows.length) {
      const emotionCols = [
        { label: tr('Эмоция'), width: 552, align: 'left' },
        { label: tr('Сделок'), width: 160, align: 'right' },
        { label: tr('Винрейт'), width: 180, align: 'right' },
        { label: 'P&L', width: 220, align: 'right' }
      ];
      drawTableSection(tr('Эмоции и психология'), emotionCols, reportData.emotionRows, '');
    }

    // Journal notes
    const notes = Array.isArray(reportData.notes) ? reportData.notes : [];
    ensureSpace(100);
    ctx.fillStyle = '#0f172a';
    ctx.font = '700 20px ' + FONT_FAMILY;
    ctx.fillText(tr('Записи журнала'), MARGIN_X, y);
    y += 32;

    if (!notes.length) {
      ctx.fillStyle = '#64748b';
      ctx.font = '500 16px ' + FONT_FAMILY;
      ctx.fillText(tr('Записей дневника за выбранный период нет.'), MARGIN_X, y);
      y += 32;
    } else {
      notes.forEach(function (note) {
        ctx.font = '400 16px ' + FONT_FAMILY;
        const bodyLines = wrapLines(ctx, note.text || '', CONTENT_W - 32);
        const titleH = note.title ? 26 : 0;
        const cardH = Math.max(76, 44 + titleH + bodyLines.length * 23 + 14);

        ensureSpace(80);
        if (cardH <= CONTENT_BOTTOM - MARGIN_TOP && y + cardH > CONTENT_BOTTOM) {
          newPage();
        }
        drawRoundedRect(ctx, MARGIN_X, y, CONTENT_W, Math.min(cardH, CONTENT_BOTTOM - y), 10, '#f8fafc', '#cbd5e1');
        ctx.fillStyle = '#0f172a';
        ctx.font = '700 16px ' + FONT_FAMILY;
        ctx.fillText(truncateText(ctx, note.dateLabel || '', CONTENT_W - 240), MARGIN_X + 16, y + 14);
        ctx.fillStyle = '#475569';
        ctx.font = '500 15px ' + FONT_FAMILY;
        ctx.textAlign = 'right';
        ctx.fillText(truncateText(ctx, note.moodLabel || '', 210), PAGE_W - MARGIN_X - 16, y + 14);
        ctx.textAlign = 'left';

        let ny = y + 40;
        if (note.title) {
          ctx.fillStyle = '#0f172a';
          ctx.font = '600 17px ' + FONT_FAMILY;
          ctx.fillText(truncateText(ctx, note.title, CONTENT_W - 32), MARGIN_X + 16, ny);
          ny += 26;
        }
        ctx.fillStyle = '#334155';
        ctx.font = '400 16px ' + FONT_FAMILY;
        let brokePage = false;
        for (let li = 0; li < bodyLines.length; li++) {
          if (ny + 24 > CONTENT_BOTTOM) {
            newPage();
            brokePage = true;
            ny = y + 16;
          }
          ctx.fillText(bodyLines[li], MARGIN_X + 16, ny);
          ny += 23;
        }
        y = brokePage ? (ny + 18) : Math.max(y + cardH + 12, ny + 18);
      });
    }

    // Page footers
    const total = pages.length;
    pages.forEach(function (page, idx) {
      const pCtx = page.ctx;
      pCtx.strokeStyle = '#e2e8f0';
      pCtx.lineWidth = 1;
      pCtx.beginPath();
      pCtx.moveTo(MARGIN_X, FOOTER_Y - 12);
      pCtx.lineTo(PAGE_W - MARGIN_X, FOOTER_Y - 12);
      pCtx.stroke();
      pCtx.fillStyle = '#64748b';
      pCtx.font = '500 14px ' + FONT_FAMILY;
      pCtx.textAlign = 'left';
      pCtx.fillText('TradeJournal', MARGIN_X, FOOTER_Y);
      pCtx.textAlign = 'right';
      pCtx.fillText((idx + 1) + ' / ' + total, PAGE_W - MARGIN_X, FOOTER_Y);
      pCtx.textAlign = 'left';
    });

    return pages.map(function (p) { return p.canvas; });
  }

  function generatePeriodReportPdf(reportData) {
    const canvases = renderReportCanvases(reportData);
    const pdfPages = canvases.map(function (canvas) {
      const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
      return {
        widthPt: A4_WIDTH_PT,
        heightPt: A4_HEIGHT_PT,
        widthPx: canvas.width,
        heightPx: canvas.height,
        jpegBytes: dataUrlToBytes(dataUrl)
      };
    });
    return buildPdfFromJpegs(pdfPages);
  }

  NS.pdf = {
    buildPdfFromJpegs: buildPdfFromJpegs,
    renderReportCanvases: renderReportCanvases,
    generatePeriodReportPdf: generatePeriodReportPdf
  };
})();
