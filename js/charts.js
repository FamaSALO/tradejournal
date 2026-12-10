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

  function cssVar(name, fallback) {
    const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return value || fallback;
  }

  function readPalette() {
    GRID = cssVar('--border', GRID);
    AXIS = cssVar('--border-strong', AXIS);
    MUTED = cssVar('--muted-2', MUTED);
    POS = cssVar('--green', POS);
    NEG = cssVar('--red', NEG);
    HOVER = cssVar('--hover-bg', HOVER);
  }

  function tr(value) {
    return NS.i18n && NS.i18n.t ? NS.i18n.t(value) : value;
  }

  function prepare(canvas) {
    readPalette();
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(rect.width * dpr));
    canvas.height = Math.max(1, Math.round(rect.height * dpr));
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);
    return { ctx: ctx, w: rect.width, h: rect.height };
  }

  function hexToRgba(hex, alpha) {
    const clean = hex.replace('#', '');
    const value = parseInt(clean, 16);
    const r = (value >> 16) & 255;
    const g = (value >> 8) & 255;
    const b = value & 255;
    return 'rgba(' + r + ',' + g + ',' + b + ',' + alpha + ')';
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
    const move = function (clientX, clientY) {
      if (!canvas._tjMove) return;
      const rect = canvas.getBoundingClientRect();
      canvas._tjMove(clientX - rect.left, clientY - rect.top);
    };
    const leave = function () {
      if (canvas._tjLeave) canvas._tjLeave();
    };
    if (typeof window !== 'undefined' && 'PointerEvent' in window) {
      canvas.addEventListener('pointerdown', function (event) { move(event.clientX, event.clientY); }, { passive: true });
      canvas.addEventListener('pointermove', function (event) { move(event.clientX, event.clientY); }, { passive: true });
      canvas.addEventListener('pointerleave', leave);
      canvas.addEventListener('pointercancel', leave);
    } else {
      canvas.addEventListener('mousemove', function (event) { move(event.clientX, event.clientY); });
      canvas.addEventListener('mouseleave', leave);
      canvas.addEventListener('touchstart', function (event) {
        const touch = event.touches && event.touches[0];
        if (touch) move(touch.clientX, touch.clientY);
      }, { passive: true });
      canvas.addEventListener('touchmove', function (event) {
        const touch = event.touches && event.touches[0];
        if (touch) move(touch.clientX, touch.clientY);
      }, { passive: true });
      canvas.addEventListener('touchend', leave);
      canvas.addEventListener('touchcancel', leave);
    }
  }

  function tooltipFor(canvas) {
    if (!canvas.parentElement) return null;
    return canvas.parentElement.querySelector('.chart-tooltip');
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

  function safeMinMax(values) {
    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i < values.length; i++) {
      const v = values[i];
      if (!Number.isFinite(v)) continue;
      if (v < min) min = v;
      if (v > max) max = v;
    }
    return { min: min, max: max };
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
    const finitePoints = Array.isArray(points)
      ? points.filter(function (p) { return p && Number.isFinite(p.value); })
      : [];
    if (finitePoints.length < 2) {
      drawEmpty(canvas, opts.emptyText || 'Нет данных о просадках за период');
      hideTooltip(tooltipFor(canvas));
      return;
    }
    points = finitePoints;

    const env = prepare(canvas);
    if (!env) return;
    const ctx = env.ctx;
    const w = env.w;
    const h = env.h;
    const tooltip = tooltipFor(canvas);
    const pad = { l: 48, r: 12, t: 12, b: 24 };
    const plotW = w - pad.l - pad.r;
    const plotH = h - pad.t - pad.b;

    const values = new Array(points.length);
    for (let i = 0; i < points.length; i++) {
      values[i] = Math.min(0, points[i].value || 0);
    }
    const worst = safeMinMax(values).min;
    const max = 0;
    const rawSpan = Math.abs(worst) < 0.1 ? 1 : Math.abs(worst);
    const step = niceStep(rawSpan / 4);
    const roundedMin = -Math.max(step, Math.ceil(rawSpan / step) * step);
    const min = Number.isFinite(roundedMin) && roundedMin < 0 ? roundedMin : -rawSpan;
    const rawLevels = Number.isFinite(max - min) && step > 0 ? Math.round((max - min) / step) : 4;
    const gridLevels = Math.min(20, Math.max(1, Number.isFinite(rawLevels) ? rawLevels : 4));

    const xAt = function (index) {
      return pad.l + (points.length === 1 ? plotW / 2 : (index / (points.length - 1)) * plotW);
    };
    const yAt = function (value) {
      return safeLinearY(value, min, max, pad.t, plotH);
    };
    const zeroY = yAt(0);
    const color = NEG;
    const areaGradient = ctx.createLinearGradient(0, zeroY, 0, h - pad.b);
    areaGradient.addColorStop(0, hexToRgba(color, 0.04));
    areaGradient.addColorStop(1, hexToRgba(color, 0.3));
    const labelCount = w < 420 ? 3 : 5;

    const draw = function (hoverIndex) {
      ctx.clearRect(0, 0, w, h);

      for (let i = 0; i <= gridLevels; i++) {
        const value = max - ((max - min) * i) / gridLevels;
        const y = yAt(value);
        ctx.strokeStyle = value === 0 ? AXIS : GRID;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(pad.l, Math.round(y) + 0.5);
        ctx.lineTo(w - pad.r, Math.round(y) + 0.5);
        ctx.stroke();
        ctx.fillStyle = MUTED;
        ctx.font = '9px ' + FONT;
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        const pctLabel = Math.abs(value) < 0.01 ? '0%' : (Math.round(value * 10) / 10) + '%';
        ctx.fillText(pctLabel, pad.l - 8, y);
      }

      ctx.beginPath();
      ctx.moveTo(xAt(0), zeroY);
      points.forEach(function (point, index) {
        ctx.lineTo(xAt(index), yAt(Math.min(0, point.value || 0)));
      });
      ctx.lineTo(xAt(points.length - 1), zeroY);
      ctx.closePath();
      ctx.fillStyle = areaGradient;
      ctx.fill();

      ctx.beginPath();
      points.forEach(function (point, index) {
        const x = xAt(index);
        const y = yAt(Math.min(0, point.value || 0));
        if (index === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.9;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.stroke();

      ctx.fillStyle = MUTED;
      ctx.font = '9px ' + FONT;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      const usedLabels = new Set();
      for (let i = 0; i < labelCount; i++) {
        const index = Math.round((i / (labelCount - 1)) * (points.length - 1));
        if (usedLabels.has(index)) continue;
        usedLabels.add(index);
        ctx.fillText(axisDate(points[index].label), xAt(index), h - pad.b + 7);
      }

      if (hoverIndex !== null && hoverIndex !== undefined) {
        const point = points[hoverIndex];
        const x = xAt(hoverIndex);
        const y = yAt(Math.min(0, point.value || 0));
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
        ctx.strokeStyle = hexToRgba(color, 0.5);
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    };

    draw(null);
    bindHover(canvas);
    canvas._tjMove = function (mx) {
      const index = Math.max(0, Math.min(points.length - 1, Math.round(((mx - pad.l) / plotW) * (points.length - 1))));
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
      showTooltip(tooltip, html, xAt(index), yAt(Math.min(0, point.value || 0)), w, h);
    };
    canvas._tjLeave = function () {
      draw(null);
      hideTooltip(tooltip);
    };
  };

  /* ============================ Equity ============================ */
  charts.equity = function (canvas, points, opts) {
    opts = opts || {};
    if (!canvas) return;
    const finitePoints = Array.isArray(points)
      ? points.filter(function (p) { return p && Number.isFinite(p.value); })
      : [];
    if (finitePoints.length < 2) {
      drawEmpty(canvas, opts.emptyText || 'Пока нет закрытых сделок за период');
      hideTooltip(tooltipFor(canvas));
      return;
    }
    points = finitePoints;

    const env = prepare(canvas);
    if (!env) return;
    const ctx = env.ctx;
    const w = env.w;
    const h = env.h;
    const tooltip = tooltipFor(canvas);
    const pad = { l: 54, r: 12, t: 14, b: 24 };
    const plotW = w - pad.l - pad.r;
    const plotH = h - pad.t - pad.b;

    const values = new Array(points.length);
    for (let i = 0; i < points.length; i++) values[i] = points[i].value;
    const bounds = safeMinMax(values);
    let min = bounds.min;
    let max = bounds.max;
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
      return pad.l + (points.length === 1 ? plotW / 2 : (index / (points.length - 1)) * plotW);
    };
    const yAt = function (value) {
      return safeLinearY(value, min, max, pad.t, plotH);
    };

    const isPositive = values[values.length - 1] >= values[0];
    const color = isPositive ? POS : NEG;

    ctx.font = '9px ' + FONT;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let i = 0; i <= gridLevels; i++) {
      const value = gridValueAt(min, max, i, gridLevels);
      const y = yAt(value);
      ctx.strokeStyle = GRID;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(pad.l, Math.round(y) + 0.5);
      ctx.lineTo(w - pad.r, Math.round(y) + 0.5);
      ctx.stroke();
      ctx.fillStyle = MUTED;
      ctx.fillText(moneyTick(value), pad.l - 8, y);
    }

    const labelCount = w < 420 ? 3 : 5;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = MUTED;
    ctx.font = '9px ' + FONT;
    const used = new Set();
    for (let i = 0; i < labelCount; i++) {
      const index = Math.round((i / (labelCount - 1)) * (points.length - 1));
      if (used.has(index)) continue;
      used.add(index);
      const label = axisDate(points[index].label);
      ctx.fillText(label, xAt(index), h - pad.b + 7);
    }

    const areaGradient = ctx.createLinearGradient(0, pad.t, 0, h - pad.b);
    areaGradient.addColorStop(0, hexToRgba(color, 0.2));
    areaGradient.addColorStop(0.7, hexToRgba(color, 0.05));
    areaGradient.addColorStop(1, hexToRgba(color, 0));

    const draw = function (hoverIndex) {
      ctx.clearRect(0, 0, w, h);

      for (let i = 0; i <= gridLevels; i++) {
        const value = gridValueAt(min, max, i, gridLevels);
        const y = yAt(value);
        ctx.strokeStyle = GRID;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(pad.l, Math.round(y) + 0.5);
        ctx.lineTo(w - pad.r, Math.round(y) + 0.5);
        ctx.stroke();
        ctx.fillStyle = MUTED;
        ctx.font = '9px ' + FONT;
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        ctx.fillText(moneyTick(value), pad.l - 8, y);
      }

      ctx.beginPath();
      points.forEach(function (point, index) {
        const x = xAt(index);
        const y = yAt(point.value);
        if (index === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.lineTo(xAt(points.length - 1), h - pad.b);
      ctx.lineTo(xAt(0), h - pad.b);
      ctx.closePath();
      ctx.fillStyle = areaGradient;
      ctx.fill();

      ctx.beginPath();
      points.forEach(function (point, index) {
        const x = xAt(index);
        const y = yAt(point.value);
        if (index === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.shadowColor = hexToRgba(color, 0.4);
      ctx.shadowBlur = 10;
      ctx.stroke();
      ctx.shadowBlur = 0;

      const lastX = xAt(points.length - 1);
      const lastY = yAt(points[points.length - 1].value);
      ctx.beginPath();
      ctx.arc(lastX, lastY, 8, 0, Math.PI * 2);
      ctx.fillStyle = hexToRgba(color, 0.14);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(lastX, lastY, 3.2, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();

      ctx.fillStyle = MUTED;
      ctx.font = '9px ' + FONT;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      const usedLabels = new Set();
      for (let i = 0; i < labelCount; i++) {
        const index = Math.round((i / (labelCount - 1)) * (points.length - 1));
        if (usedLabels.has(index)) continue;
        usedLabels.add(index);
        ctx.fillText(axisDate(points[index].label), xAt(index), h - pad.b + 7);
      }

      if (hoverIndex !== null && hoverIndex !== undefined) {
        const point = points[hoverIndex];
        const x = xAt(hoverIndex);
        const y = yAt(point.value);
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
        ctx.strokeStyle = hexToRgba(color, 0.5);
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    };

    draw(null);
    bindHover(canvas);
    canvas._tjMove = function (mx) {
      const index = Math.max(0, Math.min(points.length - 1, Math.round(((mx - pad.l) / plotW) * (points.length - 1))));
      draw(index);
      const point = points[index];
      const pnlMeta = point.meta ? U.escapeHtml(point.meta) : '';
      const valueClass = point.value >= points[0].value ? 'pos' : 'neg';
      const label = point.label && /^\d{4}-\d{2}-\d{2}$/.test(point.label) ? U.formatDate(point.label, 'long') : (point.label || '');
      const html = '<div class="tt-label">' + U.escapeHtml(label) + '</div>' +
        '<strong class="' + valueClass + '">' + U.escapeHtml(U.money(point.value)) + '</strong>' +
        (pnlMeta ? '<div class="tt-meta" data-i18n-skip>' + pnlMeta + '</div>' : '');
      showTooltip(tooltip, html, xAt(index), yAt(point.value), w, h);
    };
    canvas._tjLeave = function () {
      draw(null);
      hideTooltip(tooltip);
    };
  };

  /* ============================ Bars ============================ */
  charts.bars = function (canvas, points, opts) {
    opts = opts || {};
    if (!canvas) return;
    const finitePoints = Array.isArray(points)
      ? points.filter(function (p) { return p && Number.isFinite(p.value); })
      : [];
    if (!finitePoints.length) {
      drawEmpty(canvas, opts.emptyText || 'Нет сделок за выбранный период');
      hideTooltip(tooltipFor(canvas));
      return;
    }
    points = finitePoints;

    const env = prepare(canvas);
    if (!env) return;
    const ctx = env.ctx;
    const w = env.w;
    const h = env.h;
    const tooltip = tooltipFor(canvas);
    const pad = { l: 52, r: 10, t: 12, b: 25 };
    const plotW = w - pad.l - pad.r;
    const plotH = h - pad.t - pad.b;

    const values = new Array(points.length + 1);
    for (let i = 0; i < points.length; i++) values[i] = points[i].value;
    values[points.length] = 0;
    const bounds = safeMinMax(values);
    let min = bounds.min;
    let max = bounds.max;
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

    const slot = plotW / points.length;
    const barWidth = Math.max(3, Math.min(36, slot * 0.62));

    const draw = function (hoverIndex) {
      ctx.clearRect(0, 0, w, h);

      const gridValues = [];
      for (let i = 0; i <= gridLevels; i++) {
        const value = gridValueAt(min, max, gridLevels - i, gridLevels);
        gridValues.push(Math.abs(value) < 1e-12 ? 0 : value);
      }
      const seen = new Set();
      ctx.font = '9px ' + FONT;
      gridValues.forEach(function (value) {
        const key = Number.isFinite(value) ? value.toPrecision(8) : '';
        if (seen.has(key)) return;
        seen.add(key);
        const y = yAt(value);
        if (y < pad.t - 4 || y > h - pad.b + 4) return;
        ctx.strokeStyle = Math.abs(value) < 0.0001 ? AXIS : GRID;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(pad.l, Math.round(y) + 0.5);
        ctx.lineTo(w - pad.r, Math.round(y) + 0.5);
        ctx.stroke();
        ctx.fillStyle = MUTED;
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        ctx.fillText(moneyTick(value), pad.l - 8, y);
      });

      if (hoverIndex !== null && hoverIndex !== undefined) {
        ctx.fillStyle = HOVER;
        ctx.fillRect(pad.l + slot * hoverIndex + 1, pad.t, Math.max(2, slot - 2), plotH);
      }

      points.forEach(function (point, index) {
        const value = point.value;
        const x = pad.l + slot * index + (slot - barWidth) / 2;
        if (Math.abs(value) < 0.0001) {
          ctx.fillStyle = MUTED;
          ctx.fillRect(x, zeroY - 1.5, barWidth, 3);
          return;
        }
        const positive = value >= 0;
        const barTop = positive ? yAt(value) : zeroY;
        const barBottom = positive ? zeroY : yAt(value);
        const barH = Math.max(2, Math.abs(barBottom - barTop));
        const y = positive ? zeroY - barH : zeroY;

        let fill;
        if (positive) {
          const gradient = ctx.createLinearGradient(0, y, 0, zeroY);
          gradient.addColorStop(0, hoverIndex === index ? POS : hexToRgba(POS, 0.78));
          gradient.addColorStop(1, hexToRgba(POS, 0.35));
          fill = gradient;
        } else {
          const gradient = ctx.createLinearGradient(0, zeroY, 0, y + barH);
          gradient.addColorStop(0, hexToRgba(NEG, 0.4));
          gradient.addColorStop(1, hoverIndex === index ? NEG : hexToRgba(NEG, 0.8));
          fill = gradient;
        }
        ctx.fillStyle = fill;
        const height = Math.max(2, barH);
        roundedBar(ctx, x, positive ? zeroY - height : zeroY, barWidth, height, Math.min(4, barWidth / 2), positive);
      });

      ctx.fillStyle = MUTED;
      ctx.font = '9px ' + FONT;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      const labelStep = Math.ceil(points.length / (w < 460 ? 4 : 8));
      points.forEach(function (point, index) {
        if (index % labelStep !== 0 && index !== points.length - 1) return;
        const x = pad.l + slot * index + slot / 2;
        ctx.fillText(axisDate(point.label), x, h - pad.b + 7);
      });

      // draw the zero line above the bars
      ctx.strokeStyle = AXIS;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(pad.l, Math.round(zeroY) + 0.5);
      ctx.lineTo(w - pad.r, Math.round(zeroY) + 0.5);
      ctx.stroke();
    };

    draw(null);
    bindHover(canvas);
    canvas._tjMove = function (mx) {
      const index = Math.max(0, Math.min(points.length - 1, Math.floor((mx - pad.l) / slot)));
      draw(index);
      const point = points[index];
      const value = point.value;
      const cl = value >= 0 ? 'pos' : 'neg';
      const label = point.label && /^\d{4}-\d{2}-\d{2}$/.test(point.label) ? U.formatDate(point.label, 'long') : point.label;
      const html = '<div class="tt-label">' + U.escapeHtml(label) + '</div>' +
        '<strong class="' + cl + '">' + U.escapeHtml(U.money(value, { sign: true })) + '</strong>' +
        (point.meta ? '<div class="tt-meta" data-i18n-skip>' + U.escapeHtml(point.meta) + '</div>' : '');
      const valueY = value >= 0 ? yAt(value) : yAt(value);
      showTooltip(tooltip, html, pad.l + slot * index + slot / 2, valueY, w, h);
    };
    canvas._tjLeave = function () {
      draw(null);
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
