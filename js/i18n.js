(function () {
  'use strict';
  const NS = (window.TJ = window.TJ || {});
  const DICT = window.TJ_I18N_EN && typeof window.TJ_I18N_EN === 'object' ? window.TJ_I18N_EN : {};

  const CYRILLIC = /[А-Яа-яЁё]/;
  const SKIP_SELECTOR = '[data-i18n-skip], script, style, textarea, pre, code, [contenteditable="true"]';
  const ATTR_SKIP_SELECTOR = '[data-i18n-skip], script, style, pre, code, [contenteditable="true"]';
  const ATTRS = ['placeholder', 'title', 'aria-label', 'alt', 'data-tooltip'];

  function storedLanguage() {
    try {
      if (NS.prefs && typeof NS.prefs.get === 'function') return NS.prefs.get().lang;
      const raw = localStorage.getItem('tradejournal.preferences.v1');
      if (raw) {
        const prefs = JSON.parse(raw);
        if (prefs && prefs.lang === 'en') return 'en';
      }
    } catch (err) { /* ignore */ }
    return 'ru';
  }

  let language = storedLanguage();

  function lang() {
    return language;
  }

  function locale() {
    return language === 'en' ? 'en-US' : 'ru-RU';
  }

  function isCyrillic(ch) {
    return !!ch && CYRILLIC.test(ch);
  }

  // Build the trie lazily so Russian mode skips 60k+ object allocations at startup.
  let trie = null;
  let observer = null;
  const OBSERVER_OPTS = {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ATTRS
  };

  function ensureTrie() {
    if (trie) return trie;
    const root = { children: null, word: '', startCyr: false, endCyr: false };
    const nonAlphaNum = /^[^\p{L}\p{N}]+$/u;
    const keys = Object.keys(DICT);
    for (let k = 0; k < keys.length; k++) {
      const key = String(keys[k] || '').trim();
      if (!key || key.length > 400 || !CYRILLIC.test(key)) continue;
      if (nonAlphaNum.test(key)) continue;
      let node = root;
      for (let i = 0; i < key.length; i++) {
        const ch = key.charAt(i);
        let children = node.children;
        if (!children) {
          children = Object.create(null);
          node.children = children;
        }
        let next = children[ch];
        if (!next) {
          next = { children: null, word: '', startCyr: false, endCyr: false };
          children[ch] = next;
        }
        node = next;
      }
      node.word = key;
      node.startCyr = CYRILLIC.test(key.charAt(0));
      node.endCyr = CYRILLIC.test(key.charAt(key.length - 1));
    }
    trie = root;
    return trie;
  }

  function translatePhrases(text) {
    const root = ensureTrie();
    const len = text.length;
    let result = '';
    let copyStart = 0;
    let index = 0;
    while (index < len) {
      let node = root;
      let cursor = index;
      let best = '';
      let bestEnd = index;
      while (cursor < len) {
        const children = node.children;
        if (!children) break;
        const child = children[text.charAt(cursor)];
        if (!child) break;
        node = child;
        cursor++;
        if (node.word) {
          if (node.startCyr && index > 0 && isCyrillic(text.charAt(index - 1))) continue;
          if (node.endCyr && cursor < len && isCyrillic(text.charAt(cursor))) continue;
          best = node.word;
          bestEnd = cursor;
        }
      }
      if (best) {
        if (index > copyStart) result += text.slice(copyStart, index);
        result += DICT[best];
        index = bestEnd;
        copyStart = bestEnd;
      } else {
        index++;
      }
    }
    if (copyStart === 0) return text;
    if (copyStart < len) result += text.slice(copyStart);
    return result;
  }

  function translate(input) {
    const text = String(input === null || input === undefined ? '' : input);
    if (language !== 'en' || !CYRILLIC.test(text)) return text;
    const match = /^(\s*)([\s\S]*?)(\s*)$/.exec(text);
    const lead = match ? match[1] : '';
    const core = match ? match[2] : text;
    const tail = match ? match[3] : '';
    if (!core) return text;
    const exact = DICT[core];
    if (exact) return lead + exact + tail;
    const phrase = translatePhrases(core);
    return phrase === core ? text : lead + phrase + tail;
  }

  function skipNode(node) {
    let element = node.nodeType === 1 ? node : node.parentElement;
    if (!element || typeof element.closest !== 'function') return true;
    return !!element.closest(SKIP_SELECTOR);
  }

  function translateTextNode(node) {
    if (!node || node.nodeType !== 3) return;
    const value = node.nodeValue;
    if (!value || !CYRILLIC.test(value)) return;
    if (skipNode(node)) return;
    const next = translate(value);
    if (next !== value) node.nodeValue = next;
  }

  function translateAttributes(element) {
    if (!element || element.nodeType !== 1) return;
    if (typeof element.hasAttributes === 'function' && !element.hasAttributes()) return;
    if (typeof element.closest === 'function' && element.closest(ATTR_SKIP_SELECTOR)) return;
    for (let i = 0; i < ATTRS.length; i++) {
      const name = ATTRS[i];
      const value = element.getAttribute(name);
      if (!value || !CYRILLIC.test(value)) continue;
      const next = translate(value);
      if (next !== value) element.setAttribute(name, next);
    }
  }

  function translateDom(root) {
    if (language !== 'en' || !root) return;
    if (root.nodeType === 3) {
      translateTextNode(root);
      return;
    }
    if (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11) return;
    if (root.nodeType === 1) {
      if (typeof root.closest === 'function' && root.closest(ATTR_SKIP_SELECTOR)) return;
      translateAttributes(root);
      if (typeof root.closest === 'function' && root.closest(SKIP_SELECTOR)) return;
    }
    const hasNodeFilter = typeof NodeFilter !== 'undefined' && NodeFilter && typeof NodeFilter.FILTER_REJECT === 'number';
    const filter = hasNodeFilter ? {
      acceptNode: function (node) {
        if (node.nodeType === 1 && typeof node.matches === 'function' && node.matches(ATTR_SKIP_SELECTOR)) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    } : null;
    const walker = document.createTreeWalker(root, (hasNodeFilter ? (NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT) : 5), filter);
    let node = walker.nextNode();
    while (node) {
      if (node.nodeType === 3) translateTextNode(node);
      else translateAttributes(node);
      node = walker.nextNode();
    }
  }

  function syncObserver() {
    if (language === 'en') {
      installObserver();
    } else if (observer) {
      observer.disconnect();
    }
  }

  function setLanguage(next, options) {
    options = options || {};
    const value = next === 'en' ? 'en' : 'ru';
    language = value;
    try {
      if (NS.prefs && typeof NS.prefs.save === 'function') NS.prefs.save({ lang: value });
    } catch (err) { /* ignore */ }
    if (options.reload) {
      window.location.reload();
      return value;
    }
    document.documentElement.lang = value;
    if (observer) observer.disconnect();
    translateDom(document.documentElement);
    syncObserver();
    return value;
  }

  function installObserver() {
    if (language !== 'en') return;
    if (typeof MutationObserver !== 'function' || !document.documentElement) return;
    if (!observer) {
      observer = new MutationObserver(function (mutations) {
        if (language !== 'en') return;
        for (let i = 0; i < mutations.length; i++) {
          const mutation = mutations[i];
          if (mutation.type === 'characterData') {
            translateTextNode(mutation.target);
            continue;
          }
          if (mutation.type === 'attributes') {
            translateAttributes(mutation.target);
            continue;
          }
          const added = mutation.addedNodes;
          for (let j = 0; j < added.length; j++) {
            const node = added[j];
            if (node.nodeType === 3) translateTextNode(node);
            else if (node.nodeType === 1) translateDom(node);
          }
        }
        if (observer && typeof observer.takeRecords === 'function') observer.takeRecords();
      });
    }
    observer.observe(document.documentElement, OBSERVER_OPTS);
  }

  function start() {
    document.documentElement.lang = language;
    translateDom(document.documentElement);
    syncObserver();
  }

  NS.i18n = {
    lang: lang,
    locale: locale,
    t: translate,
    translate: translate,
    translateDom: translateDom,
    setLanguage: setLanguage,
    hasDictionary: Object.keys(DICT).length > 0
  };
  NS.t = translate;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
