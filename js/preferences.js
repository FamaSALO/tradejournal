(function () {
  'use strict';
  const NS = (window.TJ = window.TJ || {});
  const KEY = 'tradejournal.preferences.v1';

  const ACCENTS = [
    { color: '#31e3aa', label: 'Мята' },
    { color: '#4d9fff', label: 'Синий' },
    { color: '#9d7bff', label: 'Фиолетовый' },
    { color: '#f5b544', label: 'Янтарь' },
    { color: '#ff6b9d', label: 'Розовый' },
    { color: '#5dd6ff', label: 'Голубой' }
  ];

  const DARK = {
    accent: '#31e3aa',
    bg: '#070a0f',
    panel: '#101822'
  };

  const LIGHT = {
    accent: '#0b7a5c',
    bg: '#f4f7fb',
    panel: '#ffffff'
  };

  // Curated presets: every one keeps readable text contrast and keeps
  // profit/loss colors untouched.
  const PRESETS = [
    { id: 'mint', label: 'Мята', theme: 'dark', accent: '#31e3aa', bg: '#070a0f', panel: '#101822' },
    { id: 'graphite', label: 'Графит', theme: 'dark', accent: '#9db4d4', bg: '#0c0f13', panel: '#171c23' },
    { id: 'midnight', label: 'Полночь', theme: 'dark', accent: '#b9a3ff', bg: '#0a0813', panel: '#15112a' },
    { id: 'ocean', label: 'Океан', theme: 'dark', accent: '#38bdf8', bg: '#05131a', panel: '#0c1e28' },
    { id: 'sunset', label: 'Закат', theme: 'dark', accent: '#f5a524', bg: '#150e0b', panel: '#221714' },
    { id: 'daylight', label: 'Утро', theme: 'light', accent: '#0b7a5c', bg: '#f4f7fb', panel: '#ffffff' },
    { id: 'cream', label: 'Крем', theme: 'light', accent: '#a16207', bg: '#faf6ee', panel: '#fffdf7' },
    { id: 'steel', label: 'Сталь', theme: 'light', accent: '#2563eb', bg: '#eef2f7', panel: '#ffffff' }
  ];

  function defaultsFor(theme) {
    return theme === 'light' ? LIGHT : DARK;
  }

  function parseHex(value) {
    const text = String(value || '').trim();
    if (!/^#[0-9a-f]{6}$/i.test(text)) return null;
    return {
      r: parseInt(text.slice(1, 3), 16),
      g: parseInt(text.slice(3, 5), 16),
      b: parseInt(text.slice(5, 7), 16)
    };
  }

  function toHex(rgb) {
    const part = function (value) {
      const clamped = Math.max(0, Math.min(255, Math.round(value)));
      return clamped.toString(16).padStart(2, '0');
    };
    return '#' + part(rgb.r) + part(rgb.g) + part(rgb.b);
  }

  function mix(a, b, amount) {
    const left = parseHex(a);
    const right = parseHex(b);
    if (!left || !right) return a;
    return toHex({
      r: left.r + (right.r - left.r) * amount,
      g: left.g + (right.g - left.g) * amount,
      b: left.b + (right.b - left.b) * amount
    });
  }

  function shade(hex, amount) {
    return amount >= 0 ? mix(hex, '#ffffff', amount) : mix(hex, '#000000', -amount);
  }

  function rgba(hex, alpha) {
    const rgb = parseHex(hex);
    if (!rgb) return hex;
    return 'rgba(' + rgb.r + ', ' + rgb.g + ', ' + rgb.b + ', ' + alpha + ')';
  }

  function luminance(hex) {
    const rgb = parseHex(hex);
    if (!rgb) return 0;
    const channel = function (value) {
      const v = value / 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b);
  }

  function contrastRatio(a, b) {
    const la = luminance(a);
    const lb = luminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  }

  function contrastText(hex) {
    return luminance(hex) > 0.42 ? '#07130f' : '#ffffff';
  }

  const PRESET_MAP = Object.create(null);
  for (let i = 0; i < PRESETS.length; i++) {
    PRESET_MAP[PRESETS[i].id] = PRESETS[i];
  }

  const RGB_WHITE = { r: 255, g: 255, b: 255 };
  const RGB_BLACK = { r: 0, g: 0, b: 0 };
  const RGB_DARK_TEXT = { r: 26, g: 38, b: 51 };
  const RGB_DARK_BORDER = { r: 148, g: 178, b: 212 };
  const DARK_ONLY_VARS = ['--green', '--green-2', '--green-soft', '--red', '--red-soft', '--pos-rgb', '--neg-rgb', '--amber', '--amber-soft', '--violet', '--violet-soft'];

  function mixRgb(left, right, amount) {
    return toHex({
      r: left.r + (right.r - left.r) * amount,
      g: left.g + (right.g - left.g) * amount,
      b: left.b + (right.b - left.b) * amount
    });
  }

  function shadeRgb(rgb, amount) {
    return amount >= 0 ? mixRgb(rgb, RGB_WHITE, amount) : mixRgb(rgb, RGB_BLACK, -amount);
  }

  function rgbaRgb(rgb, alpha) {
    return 'rgba(' + rgb.r + ', ' + rgb.g + ', ' + rgb.b + ', ' + alpha + ')';
  }

  function luminanceRgb(rgb) {
    const channel = function (value) {
      const v = value / 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b);
  }

  function validColor(value) {
    return parseHex(value) ? String(value).trim().toLowerCase() : '';
  }

  function normalize(raw) {
    const source = raw && typeof raw === 'object' ? raw : {};
    const theme = source.theme === 'light' ? 'light' : 'dark';
    const accent = validColor(source.accent);
    const bg = validColor(source.bg);
    const panel = validColor(source.panel);
    const known = typeof source.preset === 'string' ? PRESET_MAP[source.preset] : null;
    // The preset id is only meaningful while theme and colors still match it.
    const preset = known &&
      known.theme === theme &&
      known.accent === accent &&
      known.bg === bg &&
      known.panel === panel
      ? known.id
      : '';
    return {
      theme: theme,
      lang: source.lang === 'en' ? 'en' : 'ru',
      accent: accent,
      bg: bg,
      panel: panel,
      preset: preset
    };
  }

  function findPreset(id) {
    return (typeof id === 'string' && PRESET_MAP[id]) || null;
  }

  // A preset replaces theme and all three colors at once.
  function usePreset(id) {
    const preset = findPreset(id);
    if (!preset) return read();
    return save({
      theme: preset.theme,
      accent: preset.accent,
      bg: preset.bg,
      panel: preset.panel,
      preset: preset.id
    });
  }

  // Any manual color or theme change stops the interface from claiming a preset.
  function matchesPreset(state) {
    return PRESETS.some(function (item) {
      return item.theme === state.theme &&
        item.accent.toLowerCase() === state.accent.toLowerCase() &&
        item.bg.toLowerCase() === state.bg.toLowerCase() &&
        item.panel.toLowerCase() === state.panel.toLowerCase();
    });
  }

  let memoryPrefs = null;
  let lastRaw = undefined;
  let lastParsed = null;
  let lastAppliedStyle = null;
  let lastAppliedVars = Object.create(null);
  let metaDocRef = null;
  let metaSchemeEl = null;
  let metaThemeColorEl = null;

  function clonePrefs(obj) {
    return { theme: obj.theme, lang: obj.lang, accent: obj.accent, bg: obj.bg, panel: obj.panel, preset: obj.preset };
  }

  function read() {
    if (memoryPrefs) return clonePrefs(memoryPrefs);
    try {
      const raw = localStorage.getItem(KEY);
      if (raw === lastRaw && lastParsed) return clonePrefs(lastParsed);
      const parsed = normalize(raw ? JSON.parse(raw) : {});
      lastRaw = raw;
      lastParsed = parsed;
      return clonePrefs(parsed);
    } catch (err) {
      lastRaw = undefined;
      lastParsed = null;
      return normalize({});
    }
  }

  function setVar(style, name, value) {
    if (!style) return;
    if (lastAppliedVars[name] === value) return;
    if (value === null || value === undefined || value === '') {
      if (typeof style.removeProperty === 'function') style.removeProperty(name);
      lastAppliedVars[name] = '';
      return;
    }
    style.setProperty(name, value);
    lastAppliedVars[name] = value;
  }

  function applyNormalized(state) {
    const base = defaultsFor(state.theme);
    const root = document.documentElement;
    const style = root.style;
    if (style !== lastAppliedStyle) {
      lastAppliedStyle = style;
      lastAppliedVars = Object.create(null);
    }
    const accent = state.accent || base.accent;
    const bg = state.bg || base.bg;
    const panel = state.panel || base.panel;
    const accentRgb = parseHex(accent);
    const bgRgb = parseHex(bg);
    const panelRgb = parseHex(panel);
    const lightBg = bgRgb ? luminanceRgb(bgRgb) > 0.22 : false;
    const lightPanel = panelRgb ? luminanceRgb(panelRgb) > 0.22 : false;
    const accentLum = accentRgb ? luminanceRgb(accentRgb) : 0;
    const text = lightBg ? '#1a2633' : '#e9eff7';
    const muted = lightBg ? '#4c5c6f' : '#8fa1b8';
    const muted2 = lightBg ? '#526275' : '#7c8fa6';
    const panelText = lightPanel ? '#1a2633' : '#e9eff7';
    const panelMuted = lightPanel ? '#4c5c6f' : '#8fa1b8';

    root.dataset.theme = state.theme;
    root.dataset.accent = state.accent ? 'custom' : 'default';
    root.dataset.background = state.bg ? 'custom' : 'default';
    root.dataset.panel = state.panel ? 'custom' : 'default';
    root.lang = state.lang;

    setVar(style, '--accent', accent);
    setVar(style, '--accent-2', accentRgb ? shadeRgb(accentRgb, -0.18) : accent);
    setVar(style, '--accent-3', accentRgb ? shadeRgb(accentRgb, 0.18) : accent);
    setVar(style, '--accent-soft', accentRgb ? rgbaRgb(accentRgb, 0.12) : accent);
    setVar(style, '--accent-softer', accentRgb ? rgbaRgb(accentRgb, 0.06) : accent);
    setVar(style, '--accent-border', accentRgb ? rgbaRgb(accentRgb, 0.28) : accent);
    setVar(style, '--accent-ring', accentRgb ? rgbaRgb(accentRgb, 0.55) : accent);
    setVar(style, '--accent-contrast', accentLum > 0.42 ? '#07130f' : '#ffffff');

    setVar(style, '--bg', bg);
    setVar(style, '--bg-soft', bgRgb ? shadeRgb(bgRgb, lightBg ? -0.03 : 0.035) : bg);
    setVar(style, '--panel', panel);
    setVar(style, '--panel-2', panelRgb ? shadeRgb(panelRgb, lightPanel ? -0.03 : -0.04) : panel);
    setVar(style, '--text', text);
    setVar(style, '--text-strong', lightBg ? '#243040' : '#cfdae8');
    setVar(style, '--text-soft', lightBg ? '#41566d' : '#aebdd0');
    setVar(style, '--muted', muted);
    setVar(style, '--muted-2', muted2);
    const borderRgb = lightBg ? RGB_DARK_TEXT : RGB_DARK_BORDER;
    setVar(style, '--border', rgbaRgb(borderRgb, 0.16));
    setVar(style, '--border-strong', rgbaRgb(borderRgb, 0.28));
    setVar(style, '--panel-text', panelText);
    setVar(style, '--panel-muted', panelMuted);
    setVar(style, '--panel-2-text', lightPanel ? '#243040' : '#dbe6f3');
    setVar(style, '--shadow', state.theme === 'light'
      ? '0 22px 60px rgba(23, 43, 77, 0.12)'
      : '0 24px 70px rgba(0, 0, 0, 0.45)');
    setVar(style, '--topbar-bg', bgRgb ? shadeRgb(bgRgb, lightBg ? -0.04 : 0.02) : bg);
    setVar(style, '--sidebar-bg', bgRgb ? shadeRgb(bgRgb, lightBg ? -0.025 : 0.02) : bg);
    setVar(style, '--card-bg-a', panelRgb ? shadeRgb(panelRgb, lightPanel ? -0.012 : 0.03) : panel);
    setVar(style, '--card-bg-b', panelRgb ? shadeRgb(panelRgb, lightPanel ? -0.03 : -0.02) : panel);
    setVar(style, '--input-bg', panelRgb ? shadeRgb(panelRgb, lightPanel ? -0.02 : -0.055) : panel);
    const hoverRgb = lightBg ? RGB_DARK_TEXT : RGB_WHITE;
    setVar(style, '--hover-bg', rgbaRgb(hoverRgb, lightBg ? 0.055 : 0.035));
    setVar(style, '--hover-bg-strong', rgbaRgb(hoverRgb, lightBg ? 0.09 : 0.06));
    if (lightPanel) {
      setVar(style, '--green', '#067a57');
      setVar(style, '--green-2', '#087a59');
      setVar(style, '--green-soft', 'rgba(6, 122, 87, 0.1)');
      setVar(style, '--red', '#c22a41');
      setVar(style, '--red-soft', 'rgba(194, 42, 65, 0.09)');
      setVar(style, '--pos-rgb', '6, 122, 87');
      setVar(style, '--neg-rgb', '194, 42, 65');
      setVar(style, '--amber', '#8a5a04');
      setVar(style, '--amber-soft', 'rgba(138, 90, 4, 0.12)');
      setVar(style, '--violet', '#6d48e5');
      setVar(style, '--violet-soft', 'rgba(109, 72, 229, 0.1)');
    } else if (state.theme === 'light') {
      setVar(style, '--green', '#31e3aa');
      setVar(style, '--green-2', '#14b888');
      setVar(style, '--green-soft', 'rgba(49, 227, 170, 0.11)');
      setVar(style, '--red', '#ff6b81');
      setVar(style, '--red-soft', 'rgba(255, 107, 129, 0.11)');
      setVar(style, '--pos-rgb', '49, 227, 170');
      setVar(style, '--neg-rgb', '255, 107, 129');
      setVar(style, '--amber', '#f5b544');
      setVar(style, '--amber-soft', 'rgba(245, 181, 68, 0.12)');
      setVar(style, '--violet', '#9d7bff');
      setVar(style, '--violet-soft', 'rgba(157, 123, 255, 0.12)');
    } else {
      for (let i = 0; i < DARK_ONLY_VARS.length; i++) {
        setVar(style, DARK_ONLY_VARS[i], '');
      }
    }

    if (metaDocRef !== document) {
      metaDocRef = document;
      metaSchemeEl = document.querySelector('meta[name="color-scheme"]');
      metaThemeColorEl = document.querySelector('meta[name="theme-color"]');
    }
    if (metaSchemeEl) metaSchemeEl.setAttribute('content', state.theme === 'light' ? 'light' : 'dark');
    if (metaThemeColorEl) metaThemeColorEl.setAttribute('content', bg);
    return state;
  }

  function apply(prefs) {
    return applyNormalized(normalize(prefs));
  }

  function save(patch) {
    const current = read();
    const source = patch && typeof patch === 'object' ? patch : {};
    const hasTheme = Object.prototype.hasOwnProperty.call(source, 'theme');
    const hasBg = Object.prototype.hasOwnProperty.call(source, 'bg');
    const hasPanel = Object.prototype.hasOwnProperty.call(source, 'panel');
    const hasAccent = Object.prototype.hasOwnProperty.call(source, 'accent');
    const nextTheme = hasTheme ? (source.theme === 'light' ? 'light' : 'dark') : current.theme;
    const merged = Object.assign({}, current, source);
    if (hasTheme && nextTheme !== current.theme) {
      // Clear carried-over background/panel overrides when flipping light <-> dark
      // unless the caller explicitly sets new surfaces in the same patch.
      if (!hasBg) merged.bg = '';
      if (!hasPanel) merged.panel = '';
      if (!hasAccent && merged.accent) {
        const targetPanel = validColor(merged.panel) || defaultsFor(nextTheme).panel;
        if (current.preset || matchesPreset(current) || contrastRatio(merged.accent, targetPanel) < 3) {
          merged.accent = '';
        }
      }
    }
    const next = normalize(merged);
    try {
      const raw = JSON.stringify(next);
      localStorage.setItem(KEY, raw);
      memoryPrefs = null;
      lastRaw = raw;
      lastParsed = next;
    } catch (err) {
      memoryPrefs = next;
      lastRaw = undefined;
      lastParsed = null;
    }
    applyNormalized(next);
    return clonePrefs(next);
  }

  function reset(options) {
    const current = read();
    const keepLanguage = !!(options && options.keepLanguage);
    const next = normalize(keepLanguage ? { lang: current.lang } : {});
    try {
      const raw = JSON.stringify(next);
      localStorage.setItem(KEY, raw);
      memoryPrefs = null;
      lastRaw = raw;
      lastParsed = next;
    } catch (err) {
      memoryPrefs = next;
      lastRaw = undefined;
      lastParsed = null;
    }
    applyNormalized(next);
    return clonePrefs(next);
  }

  NS.prefs = {
    KEY: KEY,
    ACCENTS: ACCENTS,
    PRESETS: PRESETS,
    usePreset: usePreset,
    findPreset: findPreset,
    matchesPreset: matchesPreset,
    defaultsFor: defaultsFor,
    get: read,
    save: save,
    apply: apply,
    reset: reset,
    normalize: normalize,
    luminance: luminance,
    contrastText: contrastText,
    shade: shade,
    rgba: rgba,
    parseHex: parseHex
  };

  apply(read());
})();
