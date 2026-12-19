(function () {
  'use strict';

  const tauri = window.__TAURI__ && window.__TAURI__.core;
  if (!tauri || typeof tauri.invoke !== 'function' || window.tradeJournalDesktop) return;

  const invoke = tauri.invoke;
  const userAgent = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  let platform = /Mac/i.test(userAgent) ? 'darwin' : /Win/i.test(userAgent) ? 'win32' : 'linux';
  let storageChain = Promise.resolve();

  function syncPlatform(rawPlatform) {
    if (rawPlatform === 'macos' || rawPlatform === 'darwin') platform = 'darwin';
    else if (rawPlatform === 'windows' || rawPlatform === 'win32') platform = 'win32';
    else if (rawPlatform === 'linux') platform = 'linux';
  }

  function tr(text) {
    const i18n = window.TJ && window.TJ.i18n;
    return i18n && typeof i18n.t === 'function' ? i18n.t(text) : text;
  }

  function translateDesktopCore(core) {
    const dict = window.TJ_I18N_EN;
    if (dict && Object.prototype.hasOwnProperty.call(dict, core)) {
      return dict[core];
    }

    const corruptFile = /^Файл (.+) повреждён\.$/.exec(core);
    if (corruptFile) {
      return tr('Файл {name} повреждён.').replace('{name}', corruptFile[1]);
    }

    const sizeLimit = /^Файл превышает допустимый размер \((\d+) байт\)\.$/.exec(core);
    if (sizeLimit) {
      return tr('Файл превышает допустимый размер ({max} байт).').replace('{max}', sizeLimit[1]);
    }

    const manifestLimit = /^Ответ сервера обновлений слишком большой \(лимит (\d+) байт\)\.$/.exec(core);
    if (manifestLimit) {
      return tr('Ответ сервера обновлений слишком большой (лимит {max} байт).').replace('{max}', manifestLimit[1]);
    }

    const updateStatus = /^Сервер обновлений вернул код ([\s\S]+)$/.exec(core);
    if (updateStatus) {
      return tr('Сервер обновлений вернул код {status}').replace('{status}', updateStatus[1]);
    }

    const upscaleHttp = /^Upscale вернул ошибку HTTP (\d+)\.$/.exec(core);
    if (upscaleHttp) {
      return tr('Upscale вернул ошибку HTTP {code}.').replace('{code}', upscaleHttp[1]);
    }

    const readNamed = /^Не удалось прочитать ([^:]+): ([\s\S]+)$/.exec(core);
    if (readNamed) {
      const target = readNamed[1];
      const exactPrefix = 'Не удалось прочитать ' + target + ':';
      const hasDictPrefix = dict && Object.prototype.hasOwnProperty.call(dict, exactPrefix);
      if (!hasDictPrefix && !/^(список копий|папку резервных копий|папку скриншотов|файл журнала|ключ Upscale|ответ Upscale|ответ сервера обновлений)$/.test(target)) {
        let errText = readNamed[2];
        if (/[А-Яа-яЁё]/.test(errText)) {
          const normalizedErr = errText.endsWith('..') ? errText.slice(0, -1) : errText;
          errText = translateDesktopCore(normalizedErr);
        }
        return tr('Не удалось прочитать {name}: {error}').replace('{name}', target).replace('{error}', errText);
      }
    }

    const colonIndex = core.indexOf(': ');
    if (colonIndex > 0) {
      const prefix = core.slice(0, colonIndex + 1);
      const rest = core.slice(colonIndex + 2);
      const translatedPrefix = tr(prefix);
      if (translatedPrefix !== prefix && !/[А-Яа-яЁё]/.test(translatedPrefix)) {
        const translatedRest = /[А-Яа-яЁё]/.test(rest) ? translateDesktopCore(rest) : rest;
        return translatedPrefix + ' ' + translatedRest;
      }
    }
    return tr(core);
  }

  function translateDesktopMessage(message) {
    const text = String(message || tr('Ошибка Tauri'));
    const i18n = window.TJ && window.TJ.i18n;
    if (!i18n || typeof i18n.lang !== 'function' || i18n.lang() !== 'en') return text;

    const cleanupSuffix = ' Очистка отменена, чтобы не удалить нужные скриншоты.';
    let suffix = '';
    let core = text;
    if (core.endsWith(cleanupSuffix)) {
      suffix = ' ' + tr(cleanupSuffix.trim());
      core = core.slice(0, -cleanupSuffix.length).trim();
    }

    return translateDesktopCore(core) + suffix;
  }

  function call(command, args) {
    return invoke(command, args || {}).catch(function (err) {
      const raw = err && err.message ? err.message : String(err || 'Ошибка Tauri');
      throw new Error(translateDesktopMessage(raw));
    });
  }

  function enqueueStorageOp(fn) {
    const task = storageChain.then(function () {
      return fn();
    });
    storageChain = task.catch(function () { /* subsequent storage operations must still run */ });
    return task;
  }

  function waitForStorageOps() {
    return storageChain;
  }

  window.tradeJournalDesktop = {
    isDesktop: true,
    get platform() { return platform; },
    translateMessage: translateDesktopMessage,

    hasData: function () {
      return waitForStorageOps().then(function () {
        return call('storage_has');
      });
    },

    load: function () {
      return waitForStorageOps().then(function () {
        return call('storage_load');
      });
    },

    save: function (raw) {
      return enqueueStorageOp(function () {
        return call('storage_save', { raw: raw });
      }).then(function () {
        return true;
      });
    },

    clear: function () {
      return enqueueStorageOp(function () {
        return call('storage_clear');
      }).then(function () {
        return true;
      });
    },

    backup: function () {
      return enqueueStorageOp(function () {
        return call('storage_backup');
      }).then(function (backup) {
        return { ok: true, backup: backup };
      });
    },

    listBackups: function () {
      return waitForStorageOps().then(function () {
        return call('storage_list_backups');
      });
    },

    restoreBackup: function (name) {
      return enqueueStorageOp(function () {
        return call('storage_restore', { name: name });
      }).then(function (raw) {
        return { ok: true, name: name, raw: raw };
      });
    },

    restorePrevious: function () {
      return enqueueStorageOp(function () {
        return call('storage_restore_previous');
      }).then(function (raw) {
        return { ok: true, raw: raw };
      });
    },

    saveScreenshot: function (id, dataUrl) {
      return call('screenshot_save', { id: id, dataUrl: dataUrl });
    },

    loadScreenshot: function (reference) {
      return call('screenshot_load', { reference: reference });
    },

    getDataInfo: function () {
      return call('data_info').then(function (info) {
        if (info && info.platform) syncPlatform(info.platform);
        return info;
      });
    },

    storageHealth: function (protectedRefs) {
      return waitForStorageOps().then(function () {
        return call('storage_health', {
          protectedRefs: Array.isArray(protectedRefs) ? protectedRefs : []
        });
      });
    },

    cleanupUnusedScreenshots: function (names, protectedRefs) {
      return enqueueStorageOp(function () {
        return call('storage_cleanup_unused', {
          names: names || [],
          protectedRefs: Array.isArray(protectedRefs) ? protectedRefs : []
        });
      });
    },

    openDataFolder: function () {
      return call('open_data_folder');
    },

    saveDownload: function (filename, content) {
      return call('save_download', { filename: filename, content: content });
    },

    saveDownloadBytes: function (filename, base64Content) {
      return call('save_download_bytes', { filename: filename, content: base64Content });
    },

    saveDownloadBytesStream: async function (filename, bytes) {
      let data;
      if (bytes instanceof Uint8Array) {
        data = bytes;
      } else if (ArrayBuffer.isView(bytes)) {
        data = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      } else {
        data = new Uint8Array(bytes || 0);
      }
      const began = await call('save_download_begin', { filename: filename });
      if (!began || began.canceled || !began.token) {
        return { ok: true, canceled: true, path: null };
      }
      const token = began.token;
      const chunkSize = 4 * 1024 * 1024;
      const encode = (window.TJ && window.TJ.utils && window.TJ.utils.bytesToBase64)
        ? window.TJ.utils.bytesToBase64
        : function (slice) {
          let binary = '';
          const step = 0x8000;
          for (let i = 0; i < slice.length; i += step) {
            binary += String.fromCharCode.apply(null, slice.subarray(i, i + step));
          }
          return btoa(binary);
        };
      try {
        for (let offset = 0; offset < data.length; offset += chunkSize) {
          const slice = data.subarray(offset, Math.min(data.length, offset + chunkSize));
          await call('save_download_chunk', { token: token, chunk: encode(slice) });
        }
        return await call('save_download_finish', { token: token });
      } catch (err) {
        await call('save_download_abort', { token: token }).catch(function () { /* ignore */ });
        throw err;
      }
    },

    checkUpdate: function () {
      return call('update_check');
    },

    installUpdate: function () {
      return call('update_install');
    },

    openReleasePage: function (url) {
      return call('open_release_page', { url: url || '' });
    },

    upscaleStatus: function (accountId) {
      return call('upscale_status', { accountId: accountId });
    },

    upscaleSaveKey: function (accountId, apiKey) {
      return call('upscale_save_key', { accountId: accountId, apiKey: apiKey });
    },

    upscaleDeleteKey: function (accountId) {
      return call('upscale_delete_key', { accountId: accountId });
    },

    upscaleRequest: function (accountId, request) {
      return call('upscale_request', { accountId: accountId, request: request });
    }
  };
})();
