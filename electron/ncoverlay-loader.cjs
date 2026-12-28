/**
 * NCOverlay 拡張機能のランタイム展開・Electron互換シム注入・Chrome設定取り込みモジュール
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const { NCOVERLAY_EXTENSION_ID } = require('./config-store.cjs');

/** アンパックロード時に除外すべきディレクトリ */
const EXCLUDED_EXTENSION_DIRS = new Set(['_metadata']);

/** LevelDB 設定同期時に除外すべきロックファイル */
const EXCLUDED_STORAGE_FILES = new Set(['LOCK']);

/** 注入するシムファイル名 */
const SHIM_FILE_NAME = 'electron-shim.js';

/** サイドパネル・バッジ連携用の storage.local ブリッジキー */
const BRIDGE_SIDEPANEL_KEY = '__nco_standalone_bridge__';
const BRIDGE_BADGE_KEY = '__nco_standalone_badge__';

/**
 * Electron 環境で未実装・不足する Chrome 拡張機能 API を補完する互換シム本体
 */
const ELECTRON_SHIM_SOURCE = `/* コメシアター（ComeTheater）組み込み Electron 互換シム */
(function () {
  'use strict';
  const rawChrome = globalThis.chrome;
  if (!rawChrome || !rawChrome.runtime) return;

  const SIDEPANEL_KEY = '${BRIDGE_SIDEPANEL_KEY}';
  const BADGE_KEY = '${BRIDGE_BADGE_KEY}';

  const makeDummyEvent = () => ({
    addListener() {},
    removeListener() {},
    hasListener() { return false; },
    hasListeners() { return false; },
    getRules(_filter, cb) { if (typeof cb === 'function') cb([]); return Promise.resolve([]); },
    addRules(_rules, cb) { if (typeof cb === 'function') cb([]); return Promise.resolve([]); },
    removeRules(_ids, cb) { if (typeof cb === 'function') cb(); return Promise.resolve(); },
  });

  // 1. chrome.sidePanel 互換オブジェクト
  const panelOptions = new Map();
  const sidePanelShim = {
    setOptions(options, callback) {
      const key = options && options.tabId != null ? String(options.tabId) : '__default__';
      panelOptions.set(key, Object.assign({}, panelOptions.get(key) || {}, options || {}));
      if (typeof callback === 'function') { callback(); return; }
      return Promise.resolve();
    },
    getOptions(options, callback) {
      const key = options && options.tabId != null ? String(options.tabId) : '__default__';
      const result = Object.assign({ enabled: true, path: 'sidepanel.html' }, panelOptions.get(key) || {});
      if (typeof callback === 'function') { callback(result); return; }
      return Promise.resolve(result);
    },
    setPanelBehavior(_behavior, callback) {
      if (typeof callback === 'function') { callback(); return; }
      return Promise.resolve();
    },
    getPanelBehavior(callback) {
      const value = { openPanelOnActionClick: false };
      if (typeof callback === 'function') { callback(value); return; }
      return Promise.resolve(value);
    },
    open(options, callback) {
      try {
        rawChrome.storage?.local?.set({
          [SIDEPANEL_KEY]: {
            type: 'open_sidepanel',
            tabId: options && options.tabId != null ? options.tabId : null,
            ts: Date.now(),
          },
        });
      } catch (_err) {
        // 通知失敗時も継続
      }
      if (typeof callback === 'function') { callback(); return; }
      return Promise.resolve();
    },
    close(options, callback) {
      try {
        rawChrome.storage?.local?.set({
          [SIDEPANEL_KEY]: {
            type: 'close_sidepanel',
            tabId: options && options.tabId != null ? options.tabId : null,
            ts: Date.now(),
          },
        });
      } catch (_err) {
        // 通知失敗時も継続
      }
      if (typeof callback === 'function') { callback(); return; }
      return Promise.resolve();
    },
    onOpened: makeDummyEvent(),
    onClosed: makeDummyEvent(),
  };

  // 2. chrome.storage.local 互換ラッパー（getBytesInUse補完・空ターゲットProxyで不変条件違反回避）
  const wrapStorageLocal = (rawLocal) => {
    if (!rawLocal) return rawLocal;
    return new Proxy({}, {
      get(_empty, prop) {
        if (prop === 'getBytesInUse' && typeof rawLocal.getBytesInUse !== 'function') {
          return function (keys, callback) {
            const compute = (items) => {
              try {
                return new TextEncoder().encode(JSON.stringify(items || {})).length;
              } catch (_err) {
                return 0;
              }
            };
            if (typeof keys === 'function') {
              rawLocal.get(null, (items) => keys(compute(items)));
              return;
            }
            if (typeof callback === 'function') {
              rawLocal.get(keys ?? null, (items) => callback(compute(items)));
              return;
            }
            return new Promise((resolve) => {
              rawLocal.get(keys ?? null, (items) => resolve(compute(items)));
            });
          };
        }
        const value = rawLocal[prop];
        return typeof value === 'function' ? value.bind(rawLocal) : value;
      },
      has(_empty, prop) {
        return prop === 'getBytesInUse' || prop in rawLocal;
      },
    });
  };

  const storageShim = rawChrome.storage
    ? new Proxy({}, {
        get(_empty, prop) {
          if (prop === 'local') return wrapStorageLocal(rawChrome.storage.local);
          const value = rawChrome.storage[prop];
          return typeof value === 'function' ? value.bind(rawChrome.storage) : value;
        },
        has(_empty, prop) {
          return prop in rawChrome.storage;
        },
      })
    : undefined;

  // 3. chrome.action 互換ラッパー（バッジ通知＆未定義メソッド補完・空ターゲットProxy）
  const rawAction = rawChrome.action || {};
  const actionExtra = new Map();
  const actionShim = new Proxy({}, {
    get(_empty, prop) {
      if (actionExtra.has(prop)) return actionExtra.get(prop);
      if (prop === 'setBadgeText') {
        return function (details, callback) {
          try {
            rawChrome.storage?.local?.set({
              [BADGE_KEY]: {
                text: details && details.text != null ? String(details.text) : '',
                tabId: details && details.tabId != null ? details.tabId : null,
                ts: Date.now(),
              },
            });
          } catch (_err) {
            // 通知失敗時も継続
          }
          if (typeof rawAction.setBadgeText === 'function') {
            return rawAction.setBadgeText(details, callback);
          }
          if (typeof callback === 'function') { callback(); return; }
          return Promise.resolve();
        };
      }
      if (prop === 'setBadgeTextColor' || prop === 'setBadgeBackgroundColor' || prop === 'setPopup') {
        if (typeof rawAction[prop] === 'function') return rawAction[prop].bind(rawAction);
        return function (_details, callback) {
          if (typeof callback === 'function') { callback(); return; }
          return Promise.resolve();
        };
      }
      if (prop === 'onClicked') return rawAction.onClicked || makeDummyEvent();
      const value = rawAction[prop];
      return typeof value === 'function' ? value.bind(rawAction) : value;
    },
    set(_empty, prop, value) {
      actionExtra.set(prop, value);
      return true;
    },
    has(_empty, prop) {
      return (
        actionExtra.has(prop) ||
        prop === 'setBadgeText' ||
        prop === 'setBadgeTextColor' ||
        prop === 'setBadgeBackgroundColor' ||
        prop === 'setPopup' ||
        prop === 'onClicked' ||
        prop in rawAction
      );
    },
  });

  // 4. chrome.contextMenus 互換補完（background.js の起動時クラッシュ防止）
  const contextMenusShim = rawChrome.contextMenus || {
    create(_props, callback) {
      if (typeof callback === 'function') callback();
      return '';
    },
    remove(_id, callback) {
      if (typeof callback === 'function') { callback(); return; }
      return Promise.resolve();
    },
    removeAll(callback) {
      if (typeof callback === 'function') { callback(); return; }
      return Promise.resolve();
    },
    update(_id, _props, callback) {
      if (typeof callback === 'function') { callback(); return; }
      return Promise.resolve();
    },
    onClicked: makeDummyEvent(),
  };

  // 5. chrome.downloads 互換補完
  const downloadsShim = rawChrome.downloads || {
    download(options, callback) {
      try {
        if (options && options.url && typeof document !== 'undefined') {
          const anchor = document.createElement('a');
          anchor.href = options.url;
          if (options.filename) anchor.download = options.filename;
          anchor.click();
        }
      } catch (_err) {
        // 無視
      }
      if (typeof callback === 'function') { callback(1); return; }
      return Promise.resolve(1);
    },
  };

  // 6. chrome.tabs 互換ラッパー（captureVisibleTab フォールバック・空ターゲットProxy）
  const rawTabs = rawChrome.tabs;
  const tabsShim = rawTabs
    ? new Proxy({}, {
        get(_empty, prop) {
          if (prop === 'captureVisibleTab' && typeof rawTabs.captureVisibleTab !== 'function') {
            return function (_windowId, _options, callback) {
              const cb = typeof _options === 'function' ? _options : callback;
              if (typeof cb === 'function') { cb(undefined); return; }
              return Promise.reject(new Error('このモードではタブキャプチャはサポートされていません。'));
            };
          }
          if (prop === 'onUpdated' && !rawTabs.onUpdated) return makeDummyEvent();
          const value = rawTabs[prop];
          return typeof value === 'function' ? value.bind(rawTabs) : value;
        },
        has(_empty, prop) {
          return prop === 'captureVisibleTab' || prop === 'onUpdated' || prop in rawTabs;
        },
      })
    : {
        TAB_ID_NONE: -1,
        query(_q, cb) { if (typeof cb === 'function') cb([]); return Promise.resolve([]); },
        get(_id, cb) { if (typeof cb === 'function') cb(undefined); return Promise.resolve(undefined); },
        create(_p, cb) { if (typeof cb === 'function') cb({}); return Promise.resolve({}); },
        onUpdated: makeDummyEvent(),
      };

  // 空オブジェクトターゲットの Proxy により、読み取り専用プロパティの不変条件エラーを完全回避
  const extraProps = new Map();
  const chromeProxy = new Proxy({}, {
    get(_empty, prop) {
      if (extraProps.has(prop)) return extraProps.get(prop);
      if (prop === 'sidePanel') return sidePanelShim;
      if (prop === 'storage' && storageShim) return storageShim;
      if (prop === 'action') return actionShim;
      if (prop === 'contextMenus') return contextMenusShim;
      if (prop === 'downloads') return downloadsShim;
      if (prop === 'tabs') return tabsShim;
      const value = rawChrome[prop];
      return typeof value === 'function' ? value.bind(rawChrome) : value;
    },
    set(_empty, prop, value) {
      extraProps.set(prop, value);
      return true;
    },
    has(_empty, prop) {
      if (
        extraProps.has(prop) ||
        prop === 'sidePanel' ||
        prop === 'contextMenus' ||
        prop === 'downloads' ||
        prop === 'action' ||
        prop === 'tabs'
      ) {
        return true;
      }
      return prop in rawChrome;
    },
  });

  // 既に globalThis.browser が定義されていても欠落APIを補完するため無条件で Proxy を適用
  try {
    Object.defineProperty(globalThis, 'browser', {
      value: chromeProxy,
      configurable: true,
      writable: true,
    });
  } catch (_err) {
    try {
      globalThis.browser = chromeProxy;
    } catch (_err2) {
      // 上書き不可の場合はログのみ残さず安全に継続
    }
  }

  // 直接 chrome を参照するコード向けにも可能なら差し替え
  try {
    const desc = Object.getOwnPropertyDescriptor(globalThis, 'chrome');
    if (desc && desc.configurable) {
      Object.defineProperty(globalThis, 'chrome', {
        value: chromeProxy,
        configurable: true,
        writable: true,
      });
    } else if (desc && desc.writable) {
      globalThis.chrome = chromeProxy;
    }
  } catch (_err) {
    // 差し替え不可の場合は globalThis.browser 経由で動作させる
  }

  // スモークテスト・診断用にシム適用フラグを記録
  try {
    globalThis.__ncoElectronShimLoaded = true;
  } catch (_err) {
    // 無視
  }
})();
`;

/**
 * バージョン文字列を比較可能な整数配列へ変換する
 * @param {string} versionText バージョン文字列
 * @returns {number[]} 数値配列
 */
function parseExtensionVersion(versionText) {
  const tokens = String(versionText || '').match(/\d+/g);
  return tokens ? tokens.map((t) => Number(t)) : [0];
}

/**
 * 2つのバージョン配列を比較する（a > b なら正、a < b なら負、同一なら0）
 * @param {number[]} verA バージョンA
 * @param {number[]} verB バージョンB
 * @returns {number} 比較結果
 */
function compareVersions(verA, verB) {
  const maxLen = Math.max(verA.length, verB.length);
  for (let i = 0; i < maxLen; i += 1) {
    const numA = verA[i] || 0;
    const numB = verB[i] || 0;
    if (numA !== numB) {
      return numA - numB;
    }
  }
  return 0;
}

/**
 * 拡張ディレクトリが有効な NCOverlay 本体か検証する
 * @param {string} dirPath 検証対象ディレクトリ
 * @returns {boolean} 有効なら true
 */
function validateExtensionDir(dirPath) {
  return (
    fs.existsSync(path.join(dirPath, 'manifest.json')) &&
    fs.existsSync(path.join(dirPath, 'background.js'))
  );
}

/**
 * 拡張ディレクトリ内の manifest.json から version を読み取る
 * @param {string} dirPath 拡張ディレクトリ
 * @returns {string|null} バージョン文字列
 */
function readManifestVersion(dirPath) {
  const manifestPath = path.join(dirPath, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    return null;
  }
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
    return manifest && manifest.version ? String(manifest.version) : null;
  } catch {
    return null;
  }
}

/**
 * ローカル Google Chrome の User Data ディレクトリパスを返す
 * @returns {string} Chrome User Data パス
 */
function getChromeUserDataDir() {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(localAppData, 'Google', 'Chrome', 'User Data');
}

/**
 * ローカル Chrome の Default および Profile * から最新の NCOverlay 本体を検出する
 * @param {string} [chromeUserDataDir] 走査対象 User Data ディレクトリ
 * @param {string} [extensionId] 拡張機能ID
 * @returns {{ path: string, version: string, profileDir: string } | null} 検出結果
 */
function findLatestChromeExtension(
  chromeUserDataDir = getChromeUserDataDir(),
  extensionId = NCOVERLAY_EXTENSION_ID
) {
  if (!fs.existsSync(chromeUserDataDir)) {
    return null;
  }

  const profileDirs = [];
  const defaultProfile = path.join(chromeUserDataDir, 'Default');
  if (fs.existsSync(defaultProfile) && fs.statSync(defaultProfile).isDirectory()) {
    profileDirs.push(defaultProfile);
  }
  for (const name of fs.readdirSync(chromeUserDataDir).sort()) {
    if (!name.startsWith('Profile ')) continue;
    const candidate = path.join(chromeUserDataDir, name);
    if (fs.statSync(candidate).isDirectory()) {
      profileDirs.push(candidate);
    }
  }

  let best = null;
  for (const profileDir of profileDirs) {
    const extRoot = path.join(profileDir, 'Extensions', extensionId);
    if (!fs.existsSync(extRoot) || !fs.statSync(extRoot).isDirectory()) continue;

    for (const verFolder of fs.readdirSync(extRoot)) {
      const fullPath = path.join(extRoot, verFolder);
      if (!fs.statSync(fullPath).isDirectory() || !validateExtensionDir(fullPath)) continue;
      const version = readManifestVersion(fullPath) || verFolder;
      const parsed = parseExtensionVersion(version);
      if (!best || compareVersions(parsed, best.parsed) > 0) {
        best = { path: fullPath, version, parsed, profileDir };
      }
    }
  }

  return best ? { path: best.path, version: best.version, profileDir: best.profileDir } : null;
}

/**
 * _metadata を除外してディレクトリを再帰コピーする
 * @param {string} sourceDir コピー元
 * @param {string} destinationDir コピー先
 */
function copyDirectoryExcludingMetadata(sourceDir, destinationDir) {
  fs.mkdirSync(destinationDir, { recursive: true });
  for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
    if (EXCLUDED_EXTENSION_DIRS.has(entry.name)) {
      continue;
    }
    const srcPath = path.join(sourceDir, entry.name);
    const dstPath = path.join(destinationDir, entry.name);
    if (entry.isDirectory()) {
      copyDirectoryExcludingMetadata(srcPath, dstPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

/**
 * 展開先ディレクトリをクリーン化し _metadata 除外でコピーする
 * @param {string} sourceDir コピー元
 * @param {string} destinationDir コピー先
 */
function copyExtensionClean(sourceDir, destinationDir) {
  if (!validateExtensionDir(sourceDir)) {
    throw new Error(`有効なNCOverlay拡張機能が見つかりません: ${sourceDir}`);
  }
  if (fs.existsSync(destinationDir)) {
    for (const child of fs.readdirSync(destinationDir)) {
      fs.rmSync(path.join(destinationDir, child), { recursive: true, force: true });
    }
  } else {
    fs.mkdirSync(destinationDir, { recursive: true });
  }
  copyDirectoryExcludingMetadata(sourceDir, destinationDir);
  if (!validateExtensionDir(destinationDir)) {
    throw new Error(`拡張機能コピー後の検証に失敗しました: ${destinationDir}`);
  }
}

/**
 * ランタイム展開済み NCOverlay へ electron-shim.js を冪等注入する
 * @param {string} runtimeExtDir ランタイム拡張ディレクトリ
 */
function injectElectronShim(runtimeExtDir) {
  const shimPath = path.join(runtimeExtDir, SHIM_FILE_NAME);
  fs.writeFileSync(shimPath, ELECTRON_SHIM_SOURCE, 'utf-8');

  // 1. Service Worker (background.js) 先頭へ import を冪等追加
  const backgroundPath = path.join(runtimeExtDir, 'background.js');
  if (fs.existsSync(backgroundPath)) {
    const bgText = fs.readFileSync(backgroundPath, 'utf-8');
    const importLine = `import"./${SHIM_FILE_NAME}";\n`;
    if (!bgText.includes(SHIM_FILE_NAME)) {
      fs.writeFileSync(backgroundPath, `${importLine}${bgText}`, 'utf-8');
    }
  }

  // 2. 拡張ページ HTML の <head> 先頭へ <script src="/electron-shim.js"> を冪等追加
  for (const htmlName of ['popup.html', 'sidepanel.html', 'popout.html', 'player.html']) {
    const htmlPath = path.join(runtimeExtDir, htmlName);
    if (!fs.existsSync(htmlPath)) continue;
    const htmlText = fs.readFileSync(htmlPath, 'utf-8');
    if (htmlText.includes(SHIM_FILE_NAME)) continue;
    const scriptTag = `<script src="/${SHIM_FILE_NAME}"></script>`;
    const updated = htmlText.includes('<head>')
      ? htmlText.replace('<head>', `<head>\n    ${scriptTag}`)
      : `${scriptTag}\n${htmlText}`;
    fs.writeFileSync(htmlPath, updated, 'utf-8');
  }
}

/**
 * 実行用ディレクトリへ最新の NCOverlay を展開し互換シムを適用する
 * @param {object} options オプション
 * @param {string} options.appRoot アプリルートパス
 * @param {string} options.userDataDir Electron userData パス
 * @param {boolean} [options.autoSyncChrome] Chromeから最新版を自動取り込みするか
 * @param {boolean} [options.forceSync] 同一版でも強制再コピーするか
 * @param {string} [options.chromeUserDataDir] テスト用Chromeディレクトリ上書き
 * @returns {object} 展開結果情報
 */
function prepareRuntimeExtension(options) {
  const {
    appRoot,
    userDataDir,
    autoSyncChrome = true,
    forceSync = false,
    chromeUserDataDir = getChromeUserDataDir(),
  } = options;

  const targetDir = path.join(userDataDir, 'runtime-extension', 'ncoverlay');
  const bundledDir = path.join(appRoot, 'vendor', 'ncoverlay');
  const existingVersion = validateExtensionDir(targetDir) ? readManifestVersion(targetDir) : null;
  const existingParsed = parseExtensionVersion(existingVersion || '');

  const candidates = [];
  if (validateExtensionDir(bundledDir)) {
    const bundledVer = readManifestVersion(bundledDir) || '0.0.0';
    candidates.push({
      source: 'bundled',
      path: bundledDir,
      version: bundledVer,
      parsed: parseExtensionVersion(bundledVer),
    });
  }

  if (autoSyncChrome || forceSync) {
    const chromeFound = findLatestChromeExtension(chromeUserDataDir, NCOVERLAY_EXTENSION_ID);
    if (chromeFound) {
      candidates.push({
        source: 'chrome',
        path: chromeFound.path,
        version: chromeFound.version,
        parsed: parseExtensionVersion(chromeFound.version),
      });
    }
  }

  let version = existingVersion;
  let sourceUsed = 'existing';
  let updated = false;

  if (candidates.length > 0) {
    candidates.sort((a, b) => {
      const cmp = compareVersions(b.parsed, a.parsed);
      if (cmp !== 0) return cmp;
      return b.source === 'bundled' ? 1 : -1;
    });
    const best = candidates[0];
    const shouldCopy =
      !existingVersion ||
      compareVersions(best.parsed, existingParsed) > 0 ||
      forceSync;

    if (shouldCopy) {
      copyExtensionClean(best.path, targetDir);
      version = readManifestVersion(targetDir) || best.version;
      sourceUsed = best.source;
      updated = true;
    }
  } else if (!existingVersion) {
    throw new Error('同梱 NCOverlay 拡張機能が見つかりませんでした。');
  }

  // 既存コピーでもシムが常に最新になるよう冪等適用する
  injectElectronShim(targetDir);

  return {
    extensionId: NCOVERLAY_EXTENSION_ID,
    path: targetDir,
    version: version || 'unknown',
    source: sourceUsed,
    updated,
    metadataExcluded: !fs.existsSync(path.join(targetDir, '_metadata')),
    shimInjected: fs.existsSync(path.join(targetDir, SHIM_FILE_NAME)),
  };
}

/**
 * Chrome の Default / Profile * から最新の NCOverlay 設定ディレクトリを探す
 * @param {string} chromeUserDataDir Chrome User Data ディレクトリ
 * @param {string} extensionId 拡張機能ID
 * @returns {string|null} 設定ディレクトリパス
 */
function findChromeSettingsDir(chromeUserDataDir, extensionId) {
  if (!fs.existsSync(chromeUserDataDir)) {
    return null;
  }
  const latestExt = findLatestChromeExtension(chromeUserDataDir, extensionId);
  const preferredProfile = latestExt ? latestExt.profileDir : null;

  const profileDirs = [];
  const defaultDir = path.join(chromeUserDataDir, 'Default');
  if (fs.existsSync(defaultDir) && fs.statSync(defaultDir).isDirectory()) {
    profileDirs.push(defaultDir);
  }
  for (const name of fs.readdirSync(chromeUserDataDir).sort()) {
    if (!name.startsWith('Profile ')) continue;
    const candidate = path.join(chromeUserDataDir, name);
    if (fs.statSync(candidate).isDirectory()) {
      profileDirs.push(candidate);
    }
  }

  let bestDir = null;
  let bestScore = null;
  for (const profileDir of profileDirs) {
    const settingsDir = path.join(profileDir, 'Local Extension Settings', extensionId);
    if (!fs.existsSync(settingsDir) || !fs.statSync(settingsDir).isDirectory()) continue;

    const isPreferred = preferredProfile && profileDir === preferredProfile ? 1 : 0;
    let latestMtime = fs.statSync(settingsDir).mtimeMs;
    for (const fileName of fs.readdirSync(settingsDir)) {
      const fPath = path.join(settingsDir, fileName);
      try {
        const stat = fs.statSync(fPath);
        if (stat.isFile() && stat.mtimeMs > latestMtime) {
          latestMtime = stat.mtimeMs;
        }
      } catch {
        // 読み取り不可ファイルは無視する
      }
    }

    if (
      !bestScore ||
      isPreferred > bestScore.isPreferred ||
      (isPreferred === bestScore.isPreferred && latestMtime > bestScore.latestMtime)
    ) {
      bestScore = { isPreferred, latestMtime };
      bestDir = settingsDir;
    }
  }
  return bestDir;
}

/**
 * ローカル Chrome に保存された NCOverlay 設定 LevelDB をアプリ領域へ安全に複製する
 * @param {string} userDataDir アプリ userData ディレクトリ
 * @param {string} [chromeUserDataDir] テスト用 Chrome User Data ディレクトリ
 * @param {string} [extensionId] 拡張機能ID
 * @returns {object} 同期結果
 */
function syncChromeExtensionSettings(
  userDataDir,
  chromeUserDataDir = getChromeUserDataDir(),
  extensionId = NCOVERLAY_EXTENSION_ID
) {
  const sourceDir = findChromeSettingsDir(chromeUserDataDir, extensionId);
  const destinationDir = path.join(userDataDir, 'Local Extension Settings', extensionId);

  if (!sourceDir) {
    return {
      synced: false,
      copiedFiles: 0,
      skippedFiles: [],
      reason: 'Chrome側にNCOverlayの保存設定ディレクトリが見つかりません。',
    };
  }

  fs.mkdirSync(destinationDir, { recursive: true });
  let copiedFiles = 0;
  const skippedFiles = [];

  for (const name of fs.readdirSync(sourceDir)) {
    if (EXCLUDED_STORAGE_FILES.has(name)) {
      continue;
    }
    const srcFile = path.join(sourceDir, name);
    try {
      if (!fs.statSync(srcFile).isFile()) continue;
      fs.copyFileSync(srcFile, path.join(destinationDir, name));
      copiedFiles += 1;
    } catch (err) {
      skippedFiles.push(`${name}: ${err.message}`);
    }
  }

  return {
    synced: copiedFiles > 0,
    copiedFiles,
    skippedFiles,
    reason: copiedFiles > 0 ? '' : 'コピーできる設定ファイルがありませんでした。',
  };
}

module.exports = {
  SHIM_FILE_NAME,
  BRIDGE_SIDEPANEL_KEY,
  BRIDGE_BADGE_KEY,
  validateExtensionDir,
  readManifestVersion,
  findLatestChromeExtension,
  copyExtensionClean,
  injectElectronShim,
  prepareRuntimeExtension,
  syncChromeExtensionSettings,
};
