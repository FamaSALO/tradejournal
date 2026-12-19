(function () {
  'use strict';
  const NS = window.TJ;
  const U = NS.utils;
  const charts = {};

  const FONT = '"Inter", "Segoe UI", Arial, sans-serif';
  let GRID = 'rgba(148, 178, 212, 0.09)';
  let MUTED = '#617185';
  let POS = '#31e3aa';
  let NEG = '#ff6b81';
  let AXIS = 'rgba(148, 178, 212, 0.2)';
  let HOVER = 'rgba(255, 255, 255, 0.035)';

  function cssVar(style, name, fallback) {
    const value = style.getPropertyValue(name).trim();
    return value || fallback;
  }

  function readPalette() {
    if (typeof getComputedStyle !== 'function') return;
    const style = getComputedStyle(document.documentElement);
    GRID = cssVar(style, '--border', GRID);
    AXIS = cssVar(style, '--border-strong', AXIS);
    MUTED = cssVar(style, '--muted-2', MUTED);
    POS = cssVar(style, '--green', POS);
    NEG = cssVar(style, '--red', NEG);
    HOVER = cssVar(style, '--hover-bg', HOVER);
  }

  function tr(value) {
    return NS.i18n && NS.i18n.t ? NS.i18n.t(value) : value;
  }

  function createOffscreen(targetW, targetH, dpr) {
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null;
    try {
      const c = document.createElement('canvas');
      if (!c || typeof c.getContext !== 'function') return null;
      c.width = targetW;
      c.height = targetH;
      const octx = c.getContext('2d');
      if (!octx || typeof octx.setTransform !== 'function') return null;
      octx.setTransform(dpr, 0, 0, dpr, 0, 0);
      return { canvas: c, ctx: octx };
    } catch (err) {
      return null;
    }
  }

  function prepare(canvas, knownRect) {
    const rect = knownRect || canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    readPalette();
    const dpr = window.devicePixelRatio || 1;
    const targetW = Math.max(1, Math.round(rect.width * dpr));
    const targetH = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== targetW) canvas.width = targetW;
    if (canvas.height !== targetH) canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);
    canvas._tjRect = rect;
    return { ctx: ctx, w: rect.width, h: rect.height, targetW: targetW, targetH: targetH, dpr: dpr };
  }

  const rgbaCache = new Map();

  function hexToRgba(hex, alpha) {
    const key = hex + '|' + alpha;
    let cached = rgbaCache.get(key);
    if (cached) return cached;
    const clean = hex.replace('#', '');
    const value = parseInt(clean, 16);
    const r = (value >> 16) & 255;
    const g = (value >> 8) & 255;
    const b = value & 255;
    cached = 'rgba(' + r + ',' + g + ',' + b + ',' + alpha + ')';
    if (rgbaCache.size > 64) rgbaCache.clear();
    rgbaCache.set(key, cached);
    return cached;
  }

  function drawEmpty(canvas, message) {
    const env = prepare(canvas);
    if (!env) return;
    const ctx = env.ctx;
    ctx.fillStyle = GRID;
    ctx.fillRect(0, env.h / 2 - 0.5, env.w, 1);
    ctx.fillStyle = MUTED;
    ctx.font = '10.5px ' + FONT;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(tr(message || 'Нет данных за выбранный период'), env.w / 2, env.h / 2 - 14);
    canvas._tjMove = null;
    canvas._tjLeave = null;
  }

  function bindHover(canvas) {
    if (canvas._tjBound) return;
    canvas._tjBound = true;
    let rafId = 0;
    let rafSeq = 0;
    let pendingX = 0;
    let pendingY = 0;
    const cancelRaf = function () {
      rafSeq++;
      if (rafId && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
      }
      rafId = 0;
    };
    const dispatchMove = function (clientX, clientY, refreshRect) {
      if (!canvas._tjMove) return;
      const rect = (refreshRect || !canvas._tjRect) ? canvas.getBoundingClientRect() : canvas._tjRect;
      canvas._tjRect = rect;
      canvas._tjMove(clientX - rect.left, clientY - rect.top);
    };
    const scheduleMove = function (clientX, clientY) {
      if (!canvas._tjMove) return;
      if (typeof requestAnimationFrame !== 'function') {
        dispatchMove(clientX, clientY, true);
        return;
      }
      pendingX = clientX;
      pendingY = clientY;
      if (rafId) return;
      const seq = rafSeq;
      rafId = requestAnimationFrame(function () {
        if (seq !== rafSeq) return;
        rafId = 0;
        dispatchMove(pendingX, pendingY, true);
      });
    };
    const leave = function () {
      cancelRaf();
      if (canvas._tjLeave) canvas._tjLeave();
    };
    canvas._tjCancelHoverRaf = cancelRaf;
    if (typeof window !== 'undefined' && 'PointerEvent' in window) {
      canvas.addEventListener('pointerdown', function (event) { cancelRaf(); dispatchMove(event.clientX, event.clientY, true); }, { passive: true });
      canvas.addEventListener('pointermove', function (event) { scheduleMove(event.clientX, event.clientY); }, { passive: true });
      canvas.addEventListener('pointerleave', leave);
      canvas.addEventListener('pointercancel', leave);
    } else {
      canvas.addEventListener('mousemove', function (event) { scheduleMove(event.clientX, event.clientY); });
      canvas.addEventListener('mouseleave', leave);
      canvas.addEventListener('touchstart', function (event) {
        const touch = event.touches && event.touches[0];
        if (touch) { cancelRaf(); dispatchMove(touch.clientX, touch.clientY, true); }
      }, { passive: true });
      canvas.addEventListener('touchmove', function (event) {
        const touch = event.touches && event.touches[0];
        if (touch) scheduleMove(touch.clientX, touch.clientY);
      }, { passive: true });
      canvas.addEventListener('touchend', leave);
      canvas.addEventListener('touchcancel', leave);
    }
  }

  function tooltipFor(canvas) {
    if (canvas._tjTooltip) return canvas._tjTooltip;
    const found = canvas.parentElement ? canvas.parentElement.querySelector('.chart-tooltip') : null;
    if (found) canvas._tjTooltip = found;
    return found;
  }

  function showTooltip(tooltip, html, x, y, w, h) {
    if (!tooltip) return;
    tooltip.innerHTML = html;
    tooltip.classList.add('show');
    const width = tooltip.offsetWidth || 150;
    const height = tooltip.offsetHeight || 60;
    let left = x + 14;
    if (left + width > w - 6) left = x - width - 14;
    left = Math.max(6, Math.min(left, w - width - 6));
    let top = y - height - 10;
    if (top < 4) top = y + 14;
    top = Math.max(4, Math.min(top, h - height - 4));
    tooltip.style.left = left + 'px';
    tooltip.style.top = top + 'px';
  }

  function hideTooltip(tooltip) {
    if (tooltip) tooltip.classList.remove('show');
  }

  function moneyTick(value) {
    return U.compactMoney(value);
  }

  function niceStep(value) {
    if (!Number.isFinite(value) || value <= 0) return 1;
    const exp = Math.pow(10, Math.floor(Math.log10(value)));
    if (!Number.isFinite(exp) || exp <= 0) return 1;
    const fraction = value / exp;
    let multiplier = 1;
    if (fraction > 5) multiplier = 10;
    else if (fraction > 2.5) multiplier = 5;
    else if (fraction > 2) multiplier = 2.5;
    else if (fraction > 1) multiplier = 2;
    const step = multiplier * exp;
    return Number.isFinite(step) && step > 0 ? step : value;
  }

  function safeLinearY(value, min, max, padTop, plotH) {
    const span = max - min;
    if (Number.isFinite(span) && span > 0) {
      return padTop + ((max - value) / span) * plotH;
    }
    const scale = Math.max(Math.abs(min), Math.abs(max));
    if (!Number.isFinite(scale) || scale === 0) return padTop + plotH / 2;
    const sMin = min / scale;
    const sMax = max / scale;
    const sSpan = sMax - sMin;
    if (!Number.isFinite(sSpan) || sSpan <= 0) return padTop + plotH / 2;
    return padTop + ((sMax - value / scale) / sSpan) * plotH;
  }

  function gridValueAt(min, max, index, levels) {
    const span = max - min;
    if (Number.isFinite(span)) return min + (span * index) / levels;
    return min + (max / levels - min / levels) * index;
  }

  function axisDate(label) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(label || '')) return U.formatDate(label, 'short');
    return label || '';
  }

  function roundedBar(ctx, x, y, w, h, radius, positive) {
    const r = Math.min(radius, w / 2, h);
    ctx.beginPath();
    if (positive) {
      ctx.moveTo(x, y + h);
      ctx.lineTo(x, y + r);
      ctx.quadraticCurveTo(x, y, x + r, y);
      ctx.lineTo(x + w - r, y);
      ctx.quadraticCurveTo(x + w, y, x + w, y + r);
      ctx.lineTo(x + w, y + h);
    } else {
      ctx.moveTo(x, y);
      ctx.lineTo(x, y + h - r);
      ctx.quadraticCurveTo(x, y + h, x + r, y + h);
      ctx.lineTo(x + w - r, y + h);
      ctx.quadraticCurveTo(x + w, y + h, x + w, y + h - r);
      ctx.lineTo(x + w, y);
    }
    ctx.closePath();
    ctx.fill();
  }

  /* ============================ Drawdown (Underwater) ============================ */
  charts.drawdown = function (canvas, points, opts) {
    opts = opts || {};
    if (!canvas) return;
    if (canvas._tjCancelHoverRaf) canvas._tjCancelHoverRaf();
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) {
      canvas._tjMove = null;
      canvas._tjLeave = null;
      canvas._tjRect = null;
      hideTooltip(tooltipFor(canvas));
      return;
    }
    const finitePoints = Array.isArray(points)
      ? points.filter(function (p) { return p && Number.isFinite(p.value); })
      : [];
    if (finitePoints.length < 2) {
      drawEmpty(canvas, opts.emptyText || 'Нет данных о просадках за период');
      hideTooltip(tooltipFor(canvas));
      return;
    }
    points = finitePoints;

    const env = prepare(canvas, rect);
    if (!env) return;
    const ctx = env.ctx;
    const w = env.w;
    const h = env.h;
    const tooltip = tooltipFor(canvas);
    const pad = { l: 48, r: 12, t: 12, b: 24 };
    const plotW = w - pad.l - pad.r;
    const plotH = h - pad.t - pad.b;
    if (plotW <= 0 || plotH <= 0) {
      canvas._tjMove = null;
      canvas._tjLeave = null;
      hideTooltip(tooltip);
      return;
    }

    const len = points.length;
    const values = new Array(len);
    let worst = Infinity;
    for (let i = 0; i < len; i++) {
      const v = Math.min(0, points[i].value || 0);
      values[i] = v;
      if (v < worst) worst = v;
    }
    const max = 0;
    const rawSpan = Math.abs(worst) < 0.1 ? 1 : Math.abs(worst);
    const step = niceStep(rawSpan / 4);
    const roundedMin = -Math.max(step, Math.ceil(rawSpan / step) * step);
    const min = Number.isFinite(roundedMin) && roundedMin < 0 ? roundedMin : -rawSpan;
    const rawLevels = Number.isFinite(max - min) && step > 0 ? Math.round((max - min) / step) : 4;
    const gridLevels = Math.min(20, Math.max(1, Number.isFinite(rawLevels) ? rawLevels : 4));

    const xAt = function (index) {
      return pad.l + (len === 1 ? plotW / 2 : (index / (len - 1)) * plotW);
    };
    const yAt = function (value) {
      return safeLinearY(value, min, max, pad.t, plotH);
    };
    const zeroY = yAt(0);
    const color = NEG;
    const ringColor = hexToRgba(color, 0.5);
    const labelCount = w < 420 ? 3 : 5;
    const xLabels = [];
    const usedLabels = new Set();
    for (let i = 0; i < labelCount; i++) {
      const index = Math.round((i / (labelCount - 1)) * (len - 1));
      if (usedLabels.has(index)) continue;
      usedLabels.add(index);
      xLabels.push({ x: xAt(index), text: axisDate(points[index].label) });
    }

    const drawBase = function (bctx) {
      const areaGradient = bctx.createLinearGradient(0, zeroY, 0, h - pad.b);
      areaGradient.addColorStop(0, hexToRgba(color, 0.04));
      areaGradient.addColorStop(1, hexToRgba(color, 0.3));
      bctx.font = '9px ' + FONT;
      bctx.textAlign = 'right';
      bctx.textBaseline = 'middle';
      bctx.lineWidth = 1;
      for (let i = 0; i <= gridLevels; i++) {
        const value = max - ((max - min) * i) / gridLevels;
        const y = yAt(value);
        bctx.strokeStyle = value === 0 ? AXIS : GRID;
        bctx.beginPath();
        bctx.moveTo(pad.l, Math.round(y) + 0.5);
        bctx.lineTo(w - pad.r, Math.round(y) + 0.5);
        bctx.stroke();
        bctx.fillStyle = MUTED;
        const pctLabel = Math.abs(value) < 0.01 ? '0%' : (Math.round(value * 10) / 10) + '%';
        bctx.fillText(pctLabel, pad.l - 8, y);
      }

      // Draw pixel-column extremes when len >> plotW so huge series stay fast.
      const drawStep = len > Math.ceil(plotW * 2) ? Math.max(1, Math.floor(len / Math.ceil(plotW))) : 1;
      bctx.beginPath();
      bctx.moveTo(xAt(0), zeroY);
      if (drawStep === 1) {
        for (let i = 0; i < len; i++) bctx.lineTo(xAt(i), yAt(values[i]));
      } else {
        bctx.lineTo(xAt(0), yAt(values[0]));
        for (let i = 1; i < len - 1; i += drawStep) {
          const end = Math.min(len - 1, i + drawStep);
          let minI = i, maxI = i;
          for (let j = i + 1; j < end; j++) {
            if (values[j] < values[minI]) minI = j;
            if (values[j] > values[maxI]) maxI = j;
          }
          if (minI === maxI) bctx.lineTo(xAt(minI), yAt(values[minI]));
          else if (minI < maxI) { bctx.lineTo(xAt(minI), yAt(values[minI])); bctx.lineTo(xAt(maxI), yAt(values[maxI])); }
          else { bctx.lineTo(xAt(maxI), yAt(values[maxI])); bctx.lineTo(xAt(minI), yAt(values[minI])); }
        }
        bctx.lineTo(xAt(len - 1), yAt(values[len - 1]));
      }
      bctx.lineTo(xAt(len - 1), zeroY);
      bctx.closePath();
      bctx.fillStyle = areaGradient;
      bctx.fill();

      bctx.beginPath();
      if (drawStep === 1) {
        for (let i = 0; i < len; i++) {
          const x = xAt(i), y = yAt(values[i]);
          if (i === 0) bctx.moveTo(x, y);
          else bctx.lineTo(x, y);
        }
      } else {
        bctx.moveTo(xAt(0), yAt(values[0]));
        for (let i = 1; i < len - 1; i += drawStep) {
          const end = Math.min(len - 1, i + drawStep);
          let minI = i, maxI = i;
          for (let j = i + 1; j < end; j++) {
            if (values[j] < values[minI]) minI = j;
            if (values[j] > values[maxI]) maxI = j;
          }
          if (minI === maxI) bctx.lineTo(xAt(minI), yAt(values[minI]));
          else if (minI < maxI) { bctx.lineTo(xAt(minI), yAt(values[minI])); bctx.lineTo(xAt(maxI), yAt(values[maxI])); }
          else { bctx.lineTo(xAt(maxI), yAt(values[maxI])); bctx.lineTo(xAt(minI), yAt(values[minI])); }
        }
        bctx.lineTo(xAt(len - 1), yAt(values[len - 1]));
      }
      bctx.strokeStyle = color;
      bctx.lineWidth = 1.9;
      bctx.lineJoin = 'round';
      bctx.lineCap = 'round';
      bctx.stroke();

      bctx.fillStyle = MUTED;
      bctx.font = '9px ' + FONT;
      bctx.textAlign = 'center';
      bctx.textBaseline = 'top';
      for (let i = 0; i < xLabels.length; i++) {
        bctx.fillText(xLabels[i].text, xLabels[i].x, h - pad.b + 7);
      }
    };

    const canBlit = typeof ctx.drawImage === 'function';
    const baseLayer = canBlit ? createOffscreen(env.targetW, env.targetH, env.dpr) : null;
    if (baseLayer) drawBase(baseLayer.ctx);

    const draw = function (hoverIndex) {
      ctx.clearRect(0, 0, w, h);
      if (baseLayer) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(baseLayer.canvas, 0, 0);
        ctx.setTransform(env.dpr, 0, 0, env.dpr, 0, 0);
      } else drawBase(ctx);

      if (hoverIndex !== null && hoverIndex !== undefined) {
        const x = xAt(hoverIndex);
        const y = yAt(values[hoverIndex]);
        ctx.strokeStyle = AXIS;
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(x, pad.t);
        ctx.lineTo(x, h - pad.b);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.arc(x, y, 3.5, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(x, y, 7, 0, Math.PI * 2);
        ctx.strokeStyle = ringColor;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    };

    let lastHoverIndex = null;
    draw(null);
    hideTooltip(tooltip);
    bindHover(canvas);
    canvas._tjMove = function (mx) {
      const index = Math.max(0, Math.min(len - 1, Math.round(((mx - pad.l) / plotW) * (len - 1))));
      if (index === lastHoverIndex) return;
      lastHoverIndex = index;
      draw(index);
      const point = points[index];
      const dateLabel = point.label && /^\d{4}-\d{2}-\d{2}$/.test(point.label) ? U.formatDate(point.label, 'long') : (point.label || '');
      const isZero = (point.dd || 0) <= 0.004;
      const pctText = isZero ? '0%' : '-' + U.percent(point.ddPct || 0, 1);
      const moneyText = isZero ? U.money(0) : '-' + U.money(point.dd || 0);
      const metaParts = [];
      if (point.symbol) metaParts.push('<span data-i18n-skip>' + U.escapeHtml(point.symbol) + '</span>');
      metaParts.push(U.escapeHtml(isZero
        ? tr('Пик капитала')
        : tr('Длительность: {days} дн. · {trades} сд.')
          .replace('{days}', point.durationDays || 0)
          .replace('{trades}', point.durationTrades || 0)));
      const html = '<div class="tt-label">' + U.escapeHtml(dateLabel) + '</div>' +
        '<strong class="' + (isZero ? 'pos' : 'neg') + '">' + U.escapeHtml(pctText + ' (' + moneyText + ')') + '</strong>' +
        '<div class="tt-meta">' + metaParts.join(' · ') + '</div>';
      showTooltip(tooltip, html, xAt(index), yAt(values[index]), w, h);
    };
    canvas._tjLeave = function () {
      if (lastHoverIndex !== null) {
        lastHoverIndex = null;
        draw(null);
      }
      hideTooltip(tooltip);
    };
  };

  /* ============================ Equity ============================ */
  charts.equity = function (canvas, points, opts) {
    opts = opts || {};
    if (!canvas) return;
    if (canvas._tjCancelHoverRaf) canvas._tjCancelHoverRaf();
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) {
      canvas._tjMove = null;
      canvas._tjLeave = null;
      canvas._tjRect = null;
      hideTooltip(tooltipFor(canvas));
      return;
    }
    const finitePoints = Array.isArray(points)
      ? points.filter(function (p) { return p && Number.isFinite(p.value); })
      : [];
    if (finitePoints.length < 2) {
      drawEmpty(canvas, opts.emptyText || 'Пока нет закрытых сделок за период');
      hideTooltip(tooltipFor(canvas));
      return;
    }
    points = finitePoints;

    const env = prepare(canvas, rect);
    if (!env) return;
    const ctx = env.ctx;
    const w = env.w;
    const h = env.h;
    const tooltip = tooltipFor(canvas);
    const pad = { l: 54, r: 12, t: 14, b: 24 };
    const plotW = w - pad.l - pad.r;
    const plotH = h - pad.t - pad.b;
    if (plotW <= 0 || plotH <= 0) {
      canvas._tjMove = null;
      canvas._tjLeave = null;
      hideTooltip(tooltip);
      return;
    }

    const len = points.length;
    const values = new Array(len);
    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i < len; i++) {
      const v = points[i].value;
      values[i] = v;
      if (v < min) min = v;
      if (v > max) max = v;
    }
    if (min === max) {
      const delta = Math.max(1, Math.abs(max) * 0.01);
      if (Number.isFinite(min - delta) && Number.isFinite(max + delta)) {
        min -= delta;
        max += delta;
      } else {
        min = max > 0 ? max * 0.99 : -1;
        max = max < 0 ? max * 0.99 : 1;
      }
    }
    const span = max - min;
    let gridLevels = 4;
    if (Number.isFinite(span) && span > 0) {
      const step = niceStep(span / 4);
      const nextMin = Math.floor(min / step) * step;
      const nextMax = Math.ceil(max / step) * step;
      if (Number.isFinite(nextMin) && Number.isFinite(nextMax) && Number.isFinite(nextMax - nextMin) && nextMax > nextMin) {
        min = nextMin;
        max = nextMax;
        gridLevels = Math.min(20, Math.max(1, Math.round((max - min) / step)));
      }
    }

    const xAt = function (index) {
      return pad.l + (len === 1 ? plotW / 2 : (index / (len - 1)) * plotW);
    };
    const yAt = function (value) {
      return safeLinearY(value, min, max, pad.t, plotH);
    };

    const isPositive = values[len - 1] >= values[0];
    const color = isPositive ? POS : NEG;
    const shadowCol = hexToRgba(color, 0.4);
    const ringCol = hexToRgba(color, 0.5);
    const haloCol = hexToRgba(color, 0.14);
    const labelCount = w < 420 ? 3 : 5;
    const xLabels = [];
    const usedLabels = new Set();
    for (let i = 0; i < labelCount; i++) {
      const index = Math.round((i / (labelCount - 1)) * (len - 1));
      if (usedLabels.has(index)) continue;
      usedLabels.add(index);
      xLabels.push({ x: xAt(index), text: axisDate(points[index].label) });
    }

    const drawBase = function (bctx) {
      const areaGradient = bctx.createLinearGradient(0, pad.t, 0, h - pad.b);
      areaGradient.addColorStop(0, hexToRgba(color, 0.2));
      areaGradient.addColorStop(0.7, hexToRgba(color, 0.05));
      areaGradient.addColorStop(1, hexToRgba(color, 0));

      bctx.font = '9px ' + FONT;
      bctx.textAlign = 'right';
      bctx.textBaseline = 'middle';
      bctx.strokeStyle = GRID;
      bctx.lineWidth = 1;
      for (let i = 0; i <= gridLevels; i++) {
        const value = gridValueAt(min, max, i, gridLevels);
        const y = yAt(value);
        bctx.beginPath();
        bctx.moveTo(pad.l, Math.round(y) + 0.5);
        bctx.lineTo(w - pad.r, Math.round(y) + 0.5);
        bctx.stroke();
        bctx.fillStyle = MUTED;
        bctx.fillText(moneyTick(value), pad.l - 8, y);
      }

      bctx.beginPath();
      for (let i = 0; i < len; i++) {
        const x = xAt(i), y = yAt(values[i]);
        if (i === 0) bctx.moveTo(x, y);
        else bctx.lineTo(x, y);
      }
      bctx.lineTo(xAt(len - 1), h - pad.b);
      bctx.lineTo(xAt(0), h - pad.b);
      bctx.closePath();
      bctx.fillStyle = areaGradient;
      bctx.fill();

      bctx.beginPath();
      for (let i = 0; i < len; i++) {
        const x = xAt(i), y = yAt(values[i]);
        if (i === 0) bctx.moveTo(x, y);
        else bctx.lineTo(x, y);
      }
      bctx.strokeStyle = color;
      bctx.lineWidth = 2;
      bctx.lineJoin = 'round';
      bctx.lineCap = 'round';
      bctx.shadowColor = shadowCol;
      bctx.shadowBlur = 10;
      bctx.stroke();
      bctx.shadowBlur = 0;

      const lastX = xAt(len - 1);
      const lastY = yAt(values[len - 1]);
      bctx.beginPath();
      bctx.arc(lastX, lastY, 8, 0, Math.PI * 2);
      bctx.fillStyle = haloCol;
      bctx.fill();
      bctx.beginPath();
      bctx.arc(lastX, lastY, 3.2, 0, Math.PI * 2);
      bctx.fillStyle = color;
      bctx.fill();

      bctx.fillStyle = MUTED;
      bctx.font = '9px ' + FONT;
      bctx.textAlign = 'center';
      bctx.textBaseline = 'top';
      for (let i = 0; i < xLabels.length; i++) {
        bctx.fillText(xLabels[i].text, xLabels[i].x, h - pad.b + 7);
      }
    };

    const canBlit = typeof ctx.drawImage === 'function';
    const baseLayer = canBlit ? createOffscreen(env.targetW, env.targetH, env.dpr) : null;
    if (baseLayer) drawBase(baseLayer.ctx);

    const draw = function (hoverIndex) {
      ctx.clearRect(0, 0, w, h);
      if (baseLayer) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(baseLayer.canvas, 0, 0);
        ctx.setTransform(env.dpr, 0, 0, env.dpr, 0, 0);
      } else drawBase(ctx);

      if (hoverIndex !== null && hoverIndex !== undefined) {
        const x = xAt(hoverIndex);
        const y = yAt(values[hoverIndex]);
        ctx.strokeStyle = AXIS;
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(x, pad.t);
        ctx.lineTo(x, h - pad.b);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.arc(x, y, 3.5, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(x, y, 7, 0, Math.PI * 2);
        ctx.strokeStyle = ringCol;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    };

    let lastHoverIndex = null;
    draw(null);
    hideTooltip(tooltip);
    bindHover(canvas);
    canvas._tjMove = function (mx) {
      const index = Math.max(0, Math.min(len - 1, Math.round(((mx - pad.l) / plotW) * (len - 1))));
      if (index === lastHoverIndex) return;
      lastHoverIndex = index;
      draw(index);
      const point = points[index];
      const pnlMeta = point.meta ? U.escapeHtml(point.meta) : '';
      const valueClass = point.value >= points[0].value ? 'pos' : 'neg';
      const label = point.label && /^\d{4}-\d{2}-\d{2}$/.test(point.label) ? U.formatDate(point.label, 'long') : (point.label || '');
      const html = '<div class="tt-label">' + U.escapeHtml(label) + '</div>' +
        '<strong class="' + valueClass + '">' + U.escapeHtml(U.money(point.value)) + '</strong>' +
        (pnlMeta ? '<div class="tt-meta" data-i18n-skip>' + pnlMeta + '</div>' : '');
      showTooltip(tooltip, html, xAt(index), yAt(values[index]), w, h);
    };
    canvas._tjLeave = function () {
      if (lastHoverIndex !== null) {
        lastHoverIndex = null;
        draw(null);
      }
      hideTooltip(tooltip);
    };
  };

  /* ============================ Bars ============================ */
  charts.bars = function (canvas, points, opts) {
    opts = opts || {};
    if (!canvas) return;
    if (canvas._tjCancelHoverRaf) canvas._tjCancelHoverRaf();
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) {
      canvas._tjMove = null;
      canvas._tjLeave = null;
      canvas._tjRect = null;
      hideTooltip(tooltipFor(canvas));
      return;
    }
    const finitePoints = Array.isArray(points)
      ? points.filter(function (p) { return p && Number.isFinite(p.value); })
      : [];
    if (!finitePoints.length) {
      drawEmpty(canvas, opts.emptyText || 'Нет сделок за выбранный период');
      hideTooltip(tooltipFor(canvas));
      return;
    }
    points = finitePoints;

    const env = prepare(canvas, rect);
    if (!env) return;
    const ctx = env.ctx;
    const w = env.w;
    const h = env.h;
    const tooltip = tooltipFor(canvas);
    const pad = { l: 52, r: 10, t: 12, b: 25 };
    const plotW = w - pad.l - pad.r;
    const plotH = h - pad.t - pad.b;
    if (plotW <= 0 || plotH <= 0) {
      canvas._tjMove = null;
      canvas._tjLeave = null;
      hideTooltip(tooltip);
      return;
    }

    const len = points.length;
    let min = 0;
    let max = 0;
    for (let i = 0; i < len; i++) {
      const v = points[i].value;
      if (v < min) min = v;
      if (v > max) max = v;
    }
    if (min === max) {
      min = -10;
      max = 10;
    }
    const span = max - min;
    let gridLevels = 5;
    if (Number.isFinite(span) && span > 0) {
      const step = niceStep(span / 5);
      const nextMin = Math.floor(min / step) * step;
      const nextMax = Math.ceil(max / step) * step;
      if (Number.isFinite(nextMin) && Number.isFinite(nextMax) && Number.isFinite(nextMax - nextMin) && nextMax > nextMin) {
        min = nextMin;
        max = nextMax;
        gridLevels = Math.min(20, Math.max(1, Math.round((max - min) / step)));
      }
    }
    const yAt = function (value) {
      return safeLinearY(value, min, max, pad.t, plotH);
    };
    const zeroY = yAt(0);
    const slot = plotW / len;
    const barWidth = Math.max(3, Math.min(36, slot * 0.62));
    const barRadius = Math.min(4, barWidth / 2);

    const posTopCol = hexToRgba(POS, 0.78);
    const posBotCol = hexToRgba(POS, 0.35);
    const negTopCol = hexToRgba(NEG, 0.4);
    const negBotCol = hexToRgba(NEG, 0.8);

    const gridEntries = [];
    const seenGrid = new Set();
    for (let i = 0; i <= gridLevels; i++) {
      const raw = gridValueAt(min, max, gridLevels - i, gridLevels);
      const value = Math.abs(raw) < 1e-12 ? 0 : raw;
      const key = Number.isFinite(value) ? value.toPrecision(8) : '';
      if (seenGrid.has(key)) continue;
      seenGrid.add(key);
      const y = yAt(value);
      if (y < pad.t - 4 || y > h - pad.b + 4) continue;
      gridEntries.push({ y: y, isZero: Math.abs(value) < 0.0001, label: moneyTick(value) });
    }

    const labelStep = Math.ceil(len / (w < 460 ? 4 : 8));
    const xLabels = [];
    for (let i = 0; i < len; i++) {
      if (i % labelStep !== 0 && i !== len - 1) continue;
      xLabels.push({ x: pad.l + slot * i + slot / 2, text: axisDate(points[i].label) });
    }

    const drawBar = function (bctx, index, hovered) {
      const value = points[index].value;
      const x = pad.l + slot * index + (slot - barWidth) / 2;
      if (Math.abs(value) < 0.0001) {
        bctx.fillStyle = MUTED;
        bctx.fillRect(x, zeroY - 1.5, barWidth, 3);
        return;
      }
      const positive = value >= 0;
      const barTop = positive ? yAt(value) : zeroY;
      const barBottom = positive ? zeroY : yAt(value);
      const barH = Math.max(2, Math.abs(barBottom - barTop));
      const y = positive ? zeroY - barH : zeroY;
      const gradient = positive
        ? bctx.createLinearGradient(0, y, 0, zeroY)
        : bctx.createLinearGradient(0, zeroY, 0, y + barH);
      if (positive) {
        gradient.addColorStop(0, hovered ? POS : posTopCol);
        gradient.addColorStop(1, posBotCol);
      } else {
        gradient.addColorStop(0, negTopCol);
        gradient.addColorStop(1, hovered ? NEG : negBotCol);
      }
      bctx.fillStyle = gradient;
      roundedBar(bctx, x, y, barWidth, barH, barRadius, positive);
    };

    const drawZeroLine = function (bctx) {
      bctx.strokeStyle = AXIS;
      bctx.lineWidth = 1;
      bctx.beginPath();
      bctx.moveTo(pad.l, Math.round(zeroY) + 0.5);
      bctx.lineTo(w - pad.r, Math.round(zeroY) + 0.5);
      bctx.stroke();
    };

    const drawBase = function (bctx) {
      bctx.font = '9px ' + FONT;
      bctx.textAlign = 'right';
      bctx.textBaseline = 'middle';
      bctx.lineWidth = 1;
      for (let i = 0; i < gridEntries.length; i++) {
        const g = gridEntries[i];
        bctx.strokeStyle = g.isZero ? AXIS : GRID;
        bctx.beginPath();
        bctx.moveTo(pad.l, Math.round(g.y) + 0.5);
        bctx.lineTo(w - pad.r, Math.round(g.y) + 0.5);
        bctx.stroke();
        bctx.fillStyle = MUTED;
        bctx.fillText(g.label, pad.l - 8, g.y);
      }
      for (let i = 0; i < len; i++) drawBar(bctx, i, false);
      bctx.fillStyle = MUTED;
      bctx.font = '9px ' + FONT;
      bctx.textAlign = 'center';
      bctx.textBaseline = 'top';
      for (let i = 0; i < xLabels.length; i++) {
        bctx.fillText(xLabels[i].text, xLabels[i].x, h - pad.b + 7);
      }
      drawZeroLine(bctx);
    };

    const canBlit = typeof ctx.drawImage === 'function';
    const baseLayer = canBlit ? createOffscreen(env.targetW, env.targetH, env.dpr) : null;
    if (baseLayer) drawBase(baseLayer.ctx);

    const draw = function (hoverIndex) {
      ctx.clearRect(0, 0, w, h);
      if (baseLayer) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(baseLayer.canvas, 0, 0);
        ctx.setTransform(env.dpr, 0, 0, env.dpr, 0, 0);
        if (hoverIndex !== null && hoverIndex !== undefined) {
          ctx.fillStyle = HOVER;
          ctx.fillRect(pad.l + slot * hoverIndex + 1, pad.t, Math.max(2, slot - 2), plotH);
          drawBar(ctx, hoverIndex, true);
          drawZeroLine(ctx);
        }
        return;
      }
      drawBase(ctx);
      if (hoverIndex !== null && hoverIndex !== undefined) {
        ctx.fillStyle = HOVER;
        ctx.fillRect(pad.l + slot * hoverIndex + 1, pad.t, Math.max(2, slot - 2), plotH);
        drawBar(ctx, hoverIndex, true);
        drawZeroLine(ctx);
      }
    };

    let lastHoverIndex = null;
    draw(null);
    hideTooltip(tooltip);
    bindHover(canvas);
    canvas._tjMove = function (mx) {
      const index = Math.max(0, Math.min(len - 1, Math.floor((mx - pad.l) / slot)));
      if (index === lastHoverIndex) return;
      lastHoverIndex = index;
      draw(index);
      const point = points[index];
      const value = point.value;
      const cl = value >= 0 ? 'pos' : 'neg';
      const label = point.label && /^\d{4}-\d{2}-\d{2}$/.test(point.label) ? U.formatDate(point.label, 'long') : point.label;
      const html = '<div class="tt-label">' + U.escapeHtml(label) + '</div>' +
        '<strong class="' + cl + '">' + U.escapeHtml(U.money(value, { sign: true })) + '</strong>' +
        (point.meta ? '<div class="tt-meta" data-i18n-skip>' + U.escapeHtml(point.meta) + '</div>' : '');
      showTooltip(tooltip, html, pad.l + slot * index + slot / 2, yAt(value), w, h);
    };
    canvas._tjLeave = function () {
      if (lastHoverIndex !== null) {
        lastHoverIndex = null;
        draw(null);
      }
      hideTooltip(tooltip);
    };
  };

  /* ============================ Donut ============================ */
  function computeDonutArcs(segments) {
    const active = (segments || []).filter(function (s) { return s && s.value > 0; });
    if (!active.length) return [];
    if (active.length === 1) {
      return [{ start: -Math.PI / 2, end: -Math.PI / 2 + Math.PI * 2, color: active[0].color, full: true }];
    }
    const fullCircle = Math.PI * 2;
    const total = active.reduce(function (acc, s) { return acc + s.value; }, 0);
    const minSweep = Math.min(0.055, fullCircle / (active.length * 4));
    const gap = Math.min(0.04, minSweep * 0.45);
    const sweeps = active.map(function (s) { return (s.value / total) * fullCircle; });
    let deficit = 0;
    let excess = 0;
    sweeps.forEach(function (sw, i) {
      if (sw < minSweep) {
        deficit += minSweep - sw;
        sweeps[i] = minSweep;
      } else {
        excess += sw - minSweep;
      }
    });
    if (deficit > 0 && excess > 0) {
      sweeps.forEach(function (sw, i) {
        if (sw > minSweep) sweeps[i] = sw - ((sw - minSweep) / excess) * deficit;
      });
    }
    let angle = -Math.PI / 2;
    return active.map(function (segment, i) {
      const sweep = sweeps[i];
      const arc = {
        start: angle + gap / 2,
        end: angle + sweep - gap / 2,
        color: segment.color,
        full: false
      };
      angle += sweep;
      return arc;
    });
  }

  charts.donut = function (canvas, segments) {
    if (!canvas) return;
    const env = prepare(canvas);
    if (!env) return;
    const ctx = env.ctx;
    const w = env.w;
    const h = env.h;
    const cx = w / 2;
    const cy = h / 2;
    const radius = Math.max(10, Math.min(w, h) / 2 - 13);
    const lineWidth = Math.max(10, Math.min(20, radius * 0.3));

    const drawRing = function (start, end, color) {
      ctx.beginPath();
      ctx.arc(cx, cy, radius, start, end);
      ctx.strokeStyle = color;
      ctx.lineWidth = lineWidth;
      ctx.lineCap = 'butt';
      ctx.stroke();
    };

    drawRing(0, Math.PI * 2, GRID);

    computeDonutArcs(segments).forEach(function (arc) {
      if (arc.end > arc.start) drawRing(arc.start, arc.end, arc.color);
    });
  };

  charts._computeDonutArcs = computeDonutArcs;

  NS.charts = charts;
})();
