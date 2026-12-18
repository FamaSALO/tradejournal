import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function memoryStorage() {
  const data = new Map();
  return {
    getItem: function (key) { return data.has(String(key)) ? data.get(String(key)) : null; },
    setItem: function (key, value) { data.set(String(key), String(value)); },
    removeItem: function (key) { data.delete(String(key)); },
    clear: function () { data.clear(); },
    key: function (index) { return Array.from(data.keys())[index] || null; },
    get length() { return data.size; }
  };
}

export function loadTradeJournal(extraFiles, options) {
  options = options || {};
  const storage = options.storage || memoryStorage();
  const sandbox = {
    console: console,
    Intl: Intl,
    TextEncoder: TextEncoder,
    TextDecoder: TextDecoder,
    URL: URL,
    Blob: Blob,
    Response: Response,
    CompressionStream: options.CompressionStream || CompressionStream,
    DecompressionStream: options.DecompressionStream || DecompressionStream,
    crypto: globalThis.crypto,
    btoa: globalThis.btoa,
    atob: globalThis.atob,
    localStorage: storage,
    setTimeout: setTimeout,
    clearTimeout: clearTimeout
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  Object.keys(options.globals || {}).forEach(function (key) {
    sandbox[key] = options.globals[key];
  });
  if (options.indexedDB) sandbox.indexedDB = options.indexedDB;
  if (options.desktop) sandbox.tradeJournalDesktop = options.desktop;
  vm.createContext(sandbox);

  const baseFiles = ['js/utils.js', 'js/blobstore.js', 'js/store.js', 'js/symbols.js', 'js/csv.js', 'js/crypto.js', 'js/zip.js', 'js/upscale.js', 'js/pdf.js'];
  const extra = Array.isArray(extraFiles) ? extraFiles : [];
  const needsDesktopBridge = Boolean(
    options.desktop ||
    (options.globals && options.globals.__TAURI__) ||
    extra.indexOf('js/desktop-bridge.js') !== -1
  );
  const seen = new Set();
  const files = (needsDesktopBridge ? ['js/desktop-bridge.js'] : []).concat(baseFiles, extra).filter(function (file) {
    if (!file || seen.has(file)) return false;
    seen.add(file);
    return true;
  });
  files.forEach(function (file) {
    const full = path.join(ROOT, file);
    vm.runInContext(readFileSync(full, 'utf8'), sandbox, { filename: full });
  });

  return { TJ: sandbox.TJ, storage: storage, sandbox: sandbox };
}
