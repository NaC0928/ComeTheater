/**
 * コメシアター（ComeTheater）単体 Electron メインプロセス
 * 外部 Edge / Chrome を一切使用せず、内蔵 Chromium + Widevine (Castlabs ECS) + NCOverlay で完結する
 */

const {
  app,
  BrowserWindow,
  WebContentsView,
  ipcMain,
  session,
  components,
  screen,
} = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { ElectronChromeExtensions } = require('electron-chrome-extensions');

const {
  APP_NAME,
  APP_VERSION,
  NCOVERLAY_EXTENSION_ID,
  DEFAULT_SUPPORT_URL,
  INTERNAL_HOME_URL,
  RENDER_MODE_RDP_SOFTWARE,
  RENDER_MODE_LOCAL_GPU,
  WINDOW_PRESETS,
  SERVICE_CATEGORIES,
  SUPPORTED_SERVICES,
  findServiceByUrl,
  validateNavigationUrl,
  normalizeAddressInput,
  buildCleanChromeUserAgent,
  ConfigStore,
} = require('./config-store.cjs');
const { applyRdpSwitchesToApp, detectSessionInfo } = require('./rdp-flags.cjs');
const {
  BRIDGE_BADGE_KEY,
  BRIDGE_SIDEPANEL_KEY,
  prepareRuntimeExtension,
  syncChromeExtensionSettings,
} = require('./ncoverlay-loader.cjs');
const {
  buildRelaunchEnv,
  buildRuntimeHandoffArgs,
  resolveRelaunchTarget,
} = require('./relaunch-helper.cjs');
const {
  readActiveRuntimeManifest,
  isWindowsStoreRuntime,
  shouldHandoffToRuntime,
  recordRuntimeLaunchAttempt,
  markRuntimeLaunchHealthy,
  checkForUpdates,
  downloadAndApplyNcoUpdate,
  downloadAndApplyChromiumUpdate,
} = require('./updater.cjs');

/** 再起動スモークテストおよび通常スモークテストモード判定（再起動テスト判定を優先） */
const isSmokeRelaunchTest = process.argv.includes('--smoke-relaunch-test');
const isSmokeTest =
  !isSmokeRelaunchTest &&
  (process.argv.includes('--smoke-test') || process.env.NCO_BROWSER_SMOKE_TEST === '1');

/** レイアウト定数（上部シェル高さ・サイドパネル幅・全画面復帰バー） */
const SHELL_BAR_HEIGHT = 88;
const SHELL_BAR_HEIGHT_MEDIUM = 104;
const SIDE_PANEL_WIDTH_DEFAULT = 380;
const SIDE_PANEL_WIDTH_COMPACT = 300;
const REVEAL_BAR_HEIGHT = 40;
const REVEAL_BAR_HEIGHT_MEDIUM = 48;
const FULLSCREEN_HOVER_TRIGGER_PX = 12;
const FULLSCREEN_HOVER_POLL_MS = 100;
const FULLSCREEN_REVEAL_HIDE_DELAY_MS = 450;
const FULLSCREEN_INTRO_HINT_MS = 2200;

/** プロジェクトルート / アプリルート */
const APP_ROOT = path.resolve(__dirname, '..');
const UI_DIR = path.join(APP_ROOT, 'ui');
const HOME_FILE_PATH = path.join(UI_DIR, 'home.html');
const HOME_FILE_URL = pathToFileURL(HOME_FILE_PATH).toString();
const SHELL_FILE_PATH = path.join(UI_DIR, 'shell.html');
const REVEAL_BAR_FILE_PATH = path.join(UI_DIR, 'reveal-bar.html');
const REVEAL_BAR_FILE_URL = pathToFileURL(REVEAL_BAR_FILE_PATH).toString();

/** スモークテスト時の一時 userData パス（再起動テスト時も本番データ保護のため分離） */
let smokeTempUserDataDir = null;
if (isSmokeTest || isSmokeRelaunchTest) {
  smokeTempUserDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ncoverlay-standalone-smoke-'));
  app.setPath('userData', smokeTempUserDataDir);
}

/** スモークテスト時の未捕捉例外記録バッファ（通常起動時は登録しない） */
const smokeUncaughtErrors = [];
let smokeWindowAllClosed = false;
let smokeReportWritten = false;
if (isSmokeTest || isSmokeRelaunchTest) {
  process.on('uncaughtException', (err) => {
    smokeUncaughtErrors.push(
      `uncaughtException: ${err && err.stack ? err.stack : String(err)}`
    );
  });
  process.on('unhandledRejection', (reason) => {
    smokeUncaughtErrors.push(
      `unhandledRejection: ${reason && reason.stack ? reason.stack : String(reason)}`
    );
  });
  process.on('exit', () => {
    if (smokeTempUserDataDir) {
      try {
        fs.rmSync(smokeTempUserDataDir, { recursive: true, force: true });
      } catch {
        // 一時ディレクトリ削除エラーは無視
      }
    }
  });
}

/** 起動直後に設定を同期読み込みし、ready 前に RDP 黒画面回避スイッチを適用 */
const configStore = new ConfigStore(app.getPath('userData'));
const initialConfig = configStore.getAll();
const appliedSwitches = applyRdpSwitchesToApp(app, initialConfig);

/** 最序盤ランタイムハンドオフ（更新済み Chromium ランタイムが存在すればロック取得前に委譲） */
if (!isSmokeTest && !isSmokeRelaunchTest) {
  const earlyUserDataDir = app.getPath('userData');
  const activeManifest = readActiveRuntimeManifest(earlyUserDataDir);
  if (
    shouldHandoffToRuntime({
      activeManifest,
      currentElectronVersion: process.versions.electron,
      env: process.env,
      isSmokeTest,
      isSmokeRelaunchTest,
      isWindowsStore: isWindowsStoreRuntime(),
    })
  ) {
    try {
      recordRuntimeLaunchAttempt(earlyUserDataDir);
      const handoffArgs = buildRuntimeHandoffArgs(process.argv, APP_ROOT);
      const child = spawn(activeManifest.exePath, handoffArgs, {
        detached: true,
        stdio: 'ignore',
        cwd: path.dirname(activeManifest.exePath),
        env: buildRelaunchEnv(process.env),
        shell: false,
        windowsHide: false,
      });
      child.unref();
      app.exit(0);
    } catch (err) {
      console.error('[ComeTheater] 更新ランタイムへのハンドオフ失敗（同梱版で継続）:', err);
    }
  }
}

/** シングルインスタンスロック（通常スモーク時はスキップ、再起動テスト時は本番同様に取得） */
if (!isSmokeTest) {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
    process.exit(0);
  }
}

/** アプリグローバル状態 */
let mainWindow = null;
let popupWindow = null;
let sidePanelView = null;
let sidePanelOpen = Boolean(initialConfig.sidePanelOpen);
let htmlFullScreenActive = false;
let windowFullscreenActive = false;
let osFullScreenActive = false;
let htmlFullScreenTabId = null;
let enteredByHtmlFullscreen = false;
let sidePanelHiddenByFullscreen = false;
let revealBarView = null;
let fullscreenRevealVisible = false;
let fullscreenHoverTimer = null;
let fullscreenRevealHideTimer = null;
let fullscreenIntroHintTimer = null;
let syncingOsFullscreenState = false;
let chromeExtensions = null;
let loadedExtensionInfo = null;
let widevineStatus = { state: 'initializing', components: null };
let badgeText = '';
let badgeWatcherTimer = null;
let lastBridgeTimestamp = 0;
let isQuitting = false;
let isMainWindowClosing = false;
let isRelaunching = false;
let updateInFlight = false;

/** アップデート状態管理オブジェクト */
let updateState = {
  checking: false,
  applying: false,
  restartRequired: false,
  lastCheckedAt: null,
  error: null,
  ncoverlay: {
    component: 'ncoverlay',
    status: 'idle',
    currentVersion: '',
    latestVersion: null,
    hasUpdate: false,
    downloadUrl: null,
    shasumsUrl: null,
    assetName: null,
    assetSize: 0,
    releaseUrl: null,
    progressPercent: 0,
    appliedVersion: null,
    error: null,
  },
  chromium: {
    component: 'chromium',
    status: isWindowsStoreRuntime() ? 'managed_by_store' : 'idle',
    currentVersion: process.versions.electron,
    currentChromiumVersion: process.versions.chrome,
    latestVersion: null,
    tagName: null,
    hasUpdate: false,
    downloadUrl: null,
    shasumsUrl: null,
    assetName: null,
    assetSize: 0,
    releaseUrl: null,
    progressPercent: 0,
    appliedVersion: null,
    error: null,
  },
};

/** 管理中のタブ配列およびアクティブタブID */
let nextTabSeq = 1;
const tabs = [];
let activeTabId = null;

/**
 * アプリ終了またはメインウィンドウ破棄処理中かどうかを判定する
 * @returns {boolean} シャットダウン処理中の場合 true
 */
function isShuttingDown() {
  return isQuitting || isMainWindowClosing || !mainWindow || mainWindow.isDestroyed();
}

/**
 * BrowserWindow または WebContentsView から生存中の WebContents を安全に取得する
 * @param {import('electron').BrowserWindow|import('electron').WebContentsView|null|undefined} target 対象オブジェクト
 * @returns {import('electron').WebContents|null} 生存中の WebContents（破棄済み・未生成時は null）
 */
function getAliveWebContents(target) {
  if (!target) return null;
  try {
    if (typeof target.isDestroyed === 'function' && target.isDestroyed()) {
      return null;
    }
    const wc = target.webContents;
    if (!wc || (typeof wc.isDestroyed === 'function' && wc.isDestroyed())) {
      return null;
    }
    return wc;
  } catch {
    return null;
  }
}

/**
 * WebContents の数値 ID を安全に取得する（未定義・例外発生時は null）
 * @param {import('electron').WebContents|null|undefined} wc 対象 WebContents
 * @returns {number|null} 数値IDまたは null
 */
function safeGetWebContentsId(wc) {
  if (!wc) return null;
  try {
    return typeof wc.id === 'number' ? wc.id : null;
  } catch {
    return null;
  }
}

/**
 * ウィンドウ終了前に監視タイマー・拡張ブリッジ登録・補助ウィンドウを冪等クリーンアップする
 */
function cleanupBeforeWindowClose() {
  isMainWindowClosing = true;
  stopFullscreenHoverMonitor();
  if (badgeWatcherTimer) {
    clearInterval(badgeWatcherTimer);
    badgeWatcherTimer = null;
  }
  if (popupWindow && !popupWindow.isDestroyed()) {
    try {
      popupWindow.destroy();
    } catch {
      // 補助ウィンドウ破棄時のエラーは無視
    }
  }
  popupWindow = null;

  for (const tab of tabs) {
    const wc = getAliveWebContents(tab.view);
    if (wc && chromeExtensions) {
      try {
        chromeExtensions.removeTab(wc);
      } catch {
        // 終了時の拡張登録解除エラーは無視
      }
    }
  }
  tabs.length = 0;
  activeTabId = null;
}

/**
 * ポータブル実行ファイルおよび通常起動の両方で安全にアプリを再起動する
 * @param {string[]} [extraArgs] 再起動先へ追加で渡す引数配列
 */
function relaunchApplication(extraArgs = []) {
  if (isRelaunching) return;
  isRelaunching = true;
  isQuitting = true;
  cleanupBeforeWindowClose();
  try {
    app.releaseSingleInstanceLock();
  } catch {
    // シングルインスタンスロック解放時のエラーは無視
  }
  const activeManifest = readActiveRuntimeManifest(app.getPath('userData'));
  const preferredRuntimeExePath = shouldHandoffToRuntime({
    activeManifest,
    currentElectronVersion: process.versions.electron,
    env: process.env,
    isSmokeTest,
    isSmokeRelaunchTest,
    isWindowsStore: isWindowsStoreRuntime(),
  })
    ? activeManifest.exePath
    : '';
  const target = resolveRelaunchTarget({
    env: process.env,
    execPath: process.execPath,
    argv: process.argv,
    extraArgs,
    preferredRuntimeExePath,
  });
  setTimeout(() => {
    try {
      if (target.mode === 'portable' || target.mode === 'runtime') {
        if (target.mode === 'runtime') {
          recordRuntimeLaunchAttempt(app.getPath('userData'));
        }
        const child = spawn(target.execPath, target.args, {
          detached: true,
          stdio: 'ignore',
          cwd: target.cwd,
          env: buildRelaunchEnv(process.env),
          shell: false,
          windowsHide: false,
        });
        child.unref();
      } else {
        app.relaunch({ execPath: target.execPath, args: target.args });
      }
    } catch (err) {
      console.error('[ComeTheater] 再起動プロセス起動エラー:', err);
    }
    app.exit(0);
  }, 80);
}

/**
 * コマンドライン引数から --smoke-report <path> の出力先パスを取得する
 * @param {string[]} argv 引数配列
 * @returns {string|null} 出力先パス
 */
function parseSmokeReportPath(argv) {
  const idx = argv.indexOf('--smoke-report');
  if (idx >= 0 && argv[idx + 1]) {
    return String(argv[idx + 1]).replace(/^"|"$/g, '');
  }
  return null;
}

/**
 * コマンドライン引数から有効な起動URL配列を抽出する
 * @param {string[]} argv 引数配列
 * @returns {string[]} 起動URL一覧
 */
function extractLaunchUrls(argv) {
  const result = [];
  for (const arg of argv.slice(1)) {
    if (!arg || arg.startsWith('-')) continue;
    try {
      const valid = validateNavigationUrl(arg);
      if (valid !== INTERNAL_HOME_URL) {
        result.push(valid);
      }
    } catch {
      // URL以外の引数は無視する
    }
  }
  return result;
}

/**
 * 指定タブオブジェクトの論理URLを返す（home.html の実パスは nco-home://start へ正規化）
 * @param {string} rawUrl webContents の URL
 * @returns {string} 表示・状態用URL
 */
function formatDisplayUrl(rawUrl) {
  const text = String(rawUrl || '');
  if (!text || text.startsWith(HOME_FILE_URL)) {
    return INTERNAL_HOME_URL;
  }
  return text;
}

/**
 * 現在アクティブなタブを返す
 * @returns {object|null} タブオブジェクト
 */
function getActiveTab() {
  return tabs.find((item) => item.id === activeTabId) || tabs[0] || null;
}

/**
 * ウィンドウ内フルスクリーンまたはOSフルスクリーンが有効かどうかを返す
 * @returns {boolean} フルスクリーン中の場合 true
 */
function isAnyFullscreenActive() {
  return windowFullscreenActive || osFullScreenActive;
}

/**
 * 動画プレイヤーの全画面要求をウィンドウ内に収める設定が有効かどうかを返す
 * @returns {boolean} ウィンドウ内全画面が有効な場合 true
 */
function isVideoFullscreenInWindowEnabled() {
  return configStore.getAll().videoFullscreenInWindow !== false;
}

/**
 * 設定および現在のOS全画面状態に応じて mainWindow.setFullScreenable を同期する
 */
function syncMainWindowFullScreenable() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.setFullScreenable(osFullScreenActive ? true : !isVideoFullscreenInWindowEnabled());
}

/**
 * 上端ホバー復帰バー用の WebContentsView を生成・取得する
 * @returns {import('electron').WebContentsView|null} 復帰バービュー
 */
function ensureRevealBarView() {
  if (isShuttingDown()) return null;
  const existingWc = getAliveWebContents(revealBarView);
  if (existingWc) {
    return revealBarView;
  }
  revealBarView = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'preload-shell.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  const barWc = getAliveWebContents(revealBarView);
  if (!barWc) {
    revealBarView = null;
    return null;
  }
  revealBarView.setVisible(false);
  mainWindow.contentView.addChildView(revealBarView);
  // 復帰バーからの外部ウィンドウ生成と想定外の画面遷移を遮断する
  barWc.setWindowOpenHandler(() => ({ action: 'deny' }));
  barWc.on('will-navigate', (event, targetUrl) => {
    if (isShuttingDown()) {
      event.preventDefault();
      return;
    }
    const isRevealBarUrl =
      targetUrl === REVEAL_BAR_FILE_URL ||
      targetUrl.startsWith(`${REVEAL_BAR_FILE_URL}#`) ||
      targetUrl.startsWith(`${REVEAL_BAR_FILE_URL}?`);
    if (!isRevealBarUrl) {
      event.preventDefault();
    }
  });
  attachShortcutsToWebContents(barWc, { allowReload: false });
  barWc.loadFile(REVEAL_BAR_FILE_PATH).catch(() => {});
  return revealBarView;
}

/**
 * 復帰バーの遅延非表示・導入ヒント用タイマーを解放する
 */
function clearFullscreenRevealTimers() {
  if (fullscreenRevealHideTimer) {
    clearTimeout(fullscreenRevealHideTimer);
    fullscreenRevealHideTimer = null;
  }
  if (fullscreenIntroHintTimer) {
    clearTimeout(fullscreenIntroHintTimer);
    fullscreenIntroHintTimer = null;
  }
}

/**
 * 上端ホバー監視と復帰バー表示を停止する
 */
function stopFullscreenHoverMonitor() {
  if (fullscreenHoverTimer) {
    clearInterval(fullscreenHoverTimer);
    fullscreenHoverTimer = null;
  }
  clearFullscreenRevealTimers();
  fullscreenRevealVisible = false;
  if (revealBarView && getAliveWebContents(revealBarView)) {
    try {
      revealBarView.setVisible(false);
    } catch {
      // 終了時のビュー非表示エラーは無視
    }
  }
}

/**
 * マウスカーソルが上端復帰バーおよび操作余裕領域内にあるか判定する
 * @param {import('electron').Rectangle} contentBounds ウィンドウコンテンツ領域のスクリーン座標
 * @param {number} barHeight 復帰バー高さ
 * @returns {boolean} 領域内の場合 true
 */
function isCursorInsideRevealZone(contentBounds, barHeight) {
  if (!contentBounds) return false;
  const point = screen.getCursorScreenPoint();
  const relX = point.x - contentBounds.x;
  const relY = point.y - contentBounds.y;
  return (
    relX >= 0 &&
    relX <= contentBounds.width &&
    relY >= 0 &&
    relY <= barHeight + 16
  );
}

/**
 * 上端ホバー復帰バーの表示状態と最前面 Z-order を切り替える
 * @param {boolean} visible 表示する場合 true
 */
function setFullscreenRevealVisible(visible) {
  if (isShuttingDown()) return;
  if (visible) {
    ensureRevealBarView();
    const barWc = getAliveWebContents(revealBarView);
    if (!barWc) return;
    const [contentWidth] = mainWindow.getContentSize();
    const barHeight = contentWidth < 840 ? REVEAL_BAR_HEIGHT_MEDIUM : REVEAL_BAR_HEIGHT;
    // 子ビュー再追加で最前面 Z-order を確保する
    mainWindow.contentView.addChildView(revealBarView);
    revealBarView.setBounds({
      x: 0,
      y: 0,
      width: Math.max(100, contentWidth),
      height: barHeight,
    });
    revealBarView.setVisible(true);
    fullscreenRevealVisible = true;
  } else {
    fullscreenRevealVisible = false;
    if (revealBarView && getAliveWebContents(revealBarView)) {
      revealBarView.setVisible(false);
    }
  }
}

/**
 * フルスクリーン突入直後に操作案内として復帰バーを短時間表示する
 */
function showFullscreenIntroHint() {
  if (isSmokeTest || isSmokeRelaunchTest || isShuttingDown()) return;
  clearFullscreenRevealTimers();
  setFullscreenRevealVisible(true);
  fullscreenIntroHintTimer = setTimeout(() => {
    fullscreenIntroHintTimer = null;
    if (isShuttingDown() || !isAnyFullscreenActive()) return;
    const contentBounds = mainWindow.getContentBounds();
    const barHeight =
      contentBounds.width < 840 ? REVEAL_BAR_HEIGHT_MEDIUM : REVEAL_BAR_HEIGHT;
    if (!isCursorInsideRevealZone(contentBounds, barHeight)) {
      setFullscreenRevealVisible(false);
    }
  }, FULLSCREEN_INTRO_HINT_MS);
  if (typeof fullscreenIntroHintTimer.unref === 'function') {
    fullscreenIntroHintTimer.unref();
  }
}

/**
 * フルスクリーン中の上端ホバー検知ポーリングを開始する
 */
function startFullscreenHoverMonitor() {
  if (isShuttingDown() || !isAnyFullscreenActive()) return;
  if (fullscreenHoverTimer) {
    clearInterval(fullscreenHoverTimer);
    fullscreenHoverTimer = null;
  }
  fullscreenHoverTimer = setInterval(() => {
    if (isShuttingDown() || !isAnyFullscreenActive()) {
      stopFullscreenHoverMonitor();
      return;
    }
    if (!mainWindow.isVisible() || mainWindow.isMinimized()) {
      return;
    }
    const contentBounds = mainWindow.getContentBounds();
    const point = screen.getCursorScreenPoint();
    const relX = point.x - contentBounds.x;
    const relY = point.y - contentBounds.y;
    const barHeight =
      contentBounds.width < 840 ? REVEAL_BAR_HEIGHT_MEDIUM : REVEAL_BAR_HEIGHT;
    const inHorizontal = relX >= 0 && relX <= contentBounds.width;
    const canTrigger =
      mainWindow.isFocused() || mainWindow.isAlwaysOnTop() || osFullScreenActive;

    if (!fullscreenRevealVisible) {
      if (canTrigger && inHorizontal && relY >= 0 && relY <= FULLSCREEN_HOVER_TRIGGER_PX) {
        if (fullscreenRevealHideTimer) {
          clearTimeout(fullscreenRevealHideTimer);
          fullscreenRevealHideTimer = null;
        }
        setFullscreenRevealVisible(true);
      }
      return;
    }

    const insideZone = inHorizontal && relY >= 0 && relY <= barHeight + 16;
    if (insideZone) {
      if (fullscreenRevealHideTimer) {
        clearTimeout(fullscreenRevealHideTimer);
        fullscreenRevealHideTimer = null;
      }
      return;
    }

    if (!fullscreenIntroHintTimer && !fullscreenRevealHideTimer) {
      fullscreenRevealHideTimer = setTimeout(() => {
        fullscreenRevealHideTimer = null;
        if (isShuttingDown() || !isAnyFullscreenActive()) return;
        const latestBounds = mainWindow.getContentBounds();
        const latestBarHeight =
          latestBounds.width < 840 ? REVEAL_BAR_HEIGHT_MEDIUM : REVEAL_BAR_HEIGHT;
        if (!isCursorInsideRevealZone(latestBounds, latestBarHeight)) {
          setFullscreenRevealVisible(false);
        }
      }, FULLSCREEN_REVEAL_HIDE_DELAY_MS);
      if (typeof fullscreenRevealHideTimer.unref === 'function') {
        fullscreenRevealHideTimer.unref();
      }
    }
  }, FULLSCREEN_HOVER_POLL_MS);
  if (typeof fullscreenHoverTimer.unref === 'function') {
    fullscreenHoverTimer.unref();
  }
}

/**
 * フルスクリーン突入時に表示中だったサイドパネルを自動退避する
 */
function applyFullscreenSidePanelEntry() {
  if (sidePanelOpen) {
    sidePanelHiddenByFullscreen = true;
  }
}

/**
 * フルスクリーン完全解除時に自動退避していたサイドパネルを復元する
 */
function restoreFullscreenSidePanelExit() {
  if (sidePanelHiddenByFullscreen) {
    sidePanelHiddenByFullscreen = false;
  }
}

/**
 * タブ内の HTML5 Fullscreen 要素が残っていれば安全に解除する
 */
function exitHtmlFullscreenInTabs() {
  const targetIds = new Set();
  if (htmlFullScreenTabId) {
    targetIds.add(htmlFullScreenTabId);
  }
  const current = getActiveTab();
  if (current) {
    targetIds.add(current.id);
  }
  for (const tab of tabs) {
    if (!targetIds.has(tab.id)) continue;
    const wc = getAliveWebContents(tab.view);
    if (wc) {
      wc.executeJavaScript(
        'if (document.fullscreenElement) { document.exitFullscreen().catch(() => {}); }',
        true
      ).catch(() => {});
    }
  }
}

/**
 * ウィンドウ内フルスクリーン状態を設定する
 * @param {boolean} enabled 有効化する場合 true
 * @param {object} [options] 制御オプション
 */
function setWindowFullscreen(enabled, options = {}) {
  if (isShuttingDown()) return;
  if (!enabled) {
    exitAllFullscreen();
    return;
  }
  if (!isAnyFullscreenActive()) {
    applyFullscreenSidePanelEntry();
  }
  if (osFullScreenActive) {
    osFullScreenActive = false;
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isFullScreen()) {
      syncingOsFullscreenState = true;
      mainWindow.setFullScreen(false);
      syncingOsFullscreenState = false;
    }
    syncMainWindowFullScreenable();
  }
  windowFullscreenActive = true;
  enteredByHtmlFullscreen = Boolean(options.byHtmlFullscreen);
  ensureRevealBarView();
  startFullscreenHoverMonitor();
  if (!options.suppressIntroHint) {
    showFullscreenIntroHint();
  }
  layoutViews();
  broadcastShellState();
}

/**
 * OS全体のフルスクリーン状態を設定する
 * @param {boolean} enabled 有効化する場合 true
 */
function setOsFullscreen(enabled) {
  if (isShuttingDown()) return;
  if (enabled) {
    if (!isAnyFullscreenActive()) {
      applyFullscreenSidePanelEntry();
    }
    osFullScreenActive = true;
    windowFullscreenActive = false;
    enteredByHtmlFullscreen = false;
    if (mainWindow && !mainWindow.isDestroyed()) {
      syncingOsFullscreenState = true;
      mainWindow.setFullScreenable(true);
      mainWindow.setFullScreen(true);
      syncingOsFullscreenState = false;
    }
    ensureRevealBarView();
    startFullscreenHoverMonitor();
    showFullscreenIntroHint();
    layoutViews();
    broadcastShellState();
  } else {
    osFullScreenActive = false;
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isFullScreen()) {
      syncingOsFullscreenState = true;
      mainWindow.setFullScreen(false);
      syncingOsFullscreenState = false;
    }
    syncMainWindowFullScreenable();
    if (!windowFullscreenActive) {
      stopFullscreenHoverMonitor();
      restoreFullscreenSidePanelExit();
    }
    layoutViews();
    broadcastShellState();
  }
}

/**
 * すべてのフルスクリーン状態（ウィンドウ内・OS・HTML5）を一括解除する
 */
function exitAllFullscreen() {
  const hadHtmlFs = htmlFullScreenActive;
  windowFullscreenActive = false;
  osFullScreenActive = false;
  enteredByHtmlFullscreen = false;
  htmlFullScreenActive = false;
  htmlFullScreenTabId = null;
  stopFullscreenHoverMonitor();
  restoreFullscreenSidePanelExit();
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isFullScreen()) {
    syncingOsFullscreenState = true;
    mainWindow.setFullScreen(false);
    syncingOsFullscreenState = false;
  }
  syncMainWindowFullScreenable();
  if (hadHtmlFs) {
    exitHtmlFullscreenInTabs();
  }
  layoutViews();
  broadcastShellState();
}

/**
 * ウィンドウのコンテンツ領域サイズに合わせて全 WebContentsView の座標を再計算する
 */
function layoutViews() {
  if (isShuttingDown()) return;
  const [contentWidth, contentHeight] = mainWindow.getContentSize();
  const anyFullscreen = isAnyFullscreenActive();
  const shellHeight = contentWidth < 840 ? SHELL_BAR_HEIGHT_MEDIUM : SHELL_BAR_HEIGHT;
  const topOffset = anyFullscreen ? 0 : shellHeight;
  const spWc = getAliveWebContents(sidePanelView);
  const showSidePanel =
    sidePanelOpen && (!anyFullscreen || !sidePanelHiddenByFullscreen) && spWc !== null;
  const panelWidth =
    contentWidth < 840 ? SIDE_PANEL_WIDTH_COMPACT : SIDE_PANEL_WIDTH_DEFAULT;
  const clampedPanelWidth = showSidePanel ? Math.min(panelWidth, Math.floor(contentWidth * 0.45)) : 0;
  const mainViewWidth = Math.max(100, contentWidth - clampedPanelWidth);
  const mainViewHeight = Math.max(100, contentHeight - topOffset);

  for (const tab of tabs) {
    const tabWc = getAliveWebContents(tab.view);
    if (tabWc) {
      const isCurrent = tab.id === activeTabId;
      tab.view.setVisible(isCurrent);
      if (isCurrent) {
        tab.view.setBounds({
          x: 0,
          y: topOffset,
          width: mainViewWidth,
          height: mainViewHeight,
        });
      }
    }
  }

  if (spWc) {
    sidePanelView.setVisible(showSidePanel);
    if (showSidePanel) {
      sidePanelView.setBounds({
        x: mainViewWidth,
        y: topOffset,
        width: clampedPanelWidth,
        height: mainViewHeight,
      });
    }
  }

  const barWc = getAliveWebContents(revealBarView);
  if (barWc) {
    if (anyFullscreen && fullscreenRevealVisible) {
      const barHeight = contentWidth < 840 ? REVEAL_BAR_HEIGHT_MEDIUM : REVEAL_BAR_HEIGHT;
      mainWindow.contentView.addChildView(revealBarView);
      revealBarView.setBounds({
        x: 0,
        y: 0,
        width: Math.max(100, contentWidth),
        height: barHeight,
      });
      revealBarView.setVisible(true);
    } else {
      revealBarView.setVisible(false);
    }
  }
}

/**
 * URL に対応する安全なタブ用ファビコンパスを解決する
 * @param {string} url 対象URL
 * @param {string|null} [remoteFavicon] サイトから通知された favicon URL
 * @returns {string} アイコンパスまたは空文字
 */
function resolveTabFavicon(url, remoteFavicon = null) {
  if (!url || url === INTERNAL_HOME_URL) {
    return '';
  }
  const matched = findServiceByUrl(url);
  if (matched) {
    return matched.iconPath;
  }
  if (remoteFavicon && /^https:\/\//i.test(remoteFavicon)) {
    return remoteFavicon;
  }
  return '';
}

/**
 * 上部シェル UI へ送る現在の全体状態オブジェクトを構築する
 * @returns {object} シェル状態
 */
function buildShellState() {
  const current = getActiveTab();
  const wc = current ? getAliveWebContents(current.view) : null;
  const config = configStore.getAll();
  const sessionInfo = detectSessionInfo();

  return {
    appName: APP_NAME,
    activeTabId,
    tabs: tabs.map((item) => ({
      id: item.id,
      title: item.title || '新しいタブ',
      url: item.url,
      favicon: item.favicon || resolveTabFavicon(item.url),
      isLoading: item.isLoading,
      isHome: item.isHome,
    })),
    activeUrl: current ? current.url : INTERNAL_HOME_URL,
    canGoBack: wc ? wc.navigationHistory.canGoBack() : false,
    canGoForward: wc ? wc.navigationHistory.canGoForward() : false,
    isLoading: current ? current.isLoading : false,
    badgeText,
    sidePanelOpen,
    sidePanelVisible: sidePanelOpen && (!isAnyFullscreenActive() || !sidePanelHiddenByFullscreen),
    alwaysOnTop: Boolean(config.alwaysOnTop),
    windowFullscreenActive,
    osFullScreenActive,
    htmlFullScreenActive,
    videoFullscreenInWindow: isVideoFullscreenInWindowEnabled(),
    activeTabTitle: current ? current.title || '新しいタブ' : '',
    renderMode: config.renderMode,
    sessionLabel: sessionInfo.sessionLabel,
    isRemoteSession: sessionInfo.isRemoteSession,
    extensionVersion: loadedExtensionInfo ? loadedExtensionInfo.version : '-',
  };
}

/**
 * 上部シェル UI および復帰バーへ状態変化をプッシュ通知する
 */
function broadcastShellState() {
  if (isShuttingDown()) return;
  const state = buildShellState();
  const mainWc = getAliveWebContents(mainWindow);
  if (mainWc) {
    mainWc.send('shell:state-changed', state);
  }
  const barWc = getAliveWebContents(revealBarView);
  if (barWc) {
    barWc.send('shell:state-changed', state);
  }
}

/**
 * UI へ返却・通知する現在のアップデート状態スナップショットを構築する
 * @returns {object} アップデート状態オブジェクト
 */
function buildUpdateStatusPayload() {
  const isWindowsStore = isWindowsStoreRuntime();
  const currentNcoVersion =
    (loadedExtensionInfo && loadedExtensionInfo.version) ||
    updateState.ncoverlay.currentVersion ||
    '';
  const chromiumState = isWindowsStore
    ? {
        ...updateState.chromium,
        status: 'managed_by_store',
        hasUpdate: false,
        downloadUrl: null,
        shasumsUrl: null,
        assetName: null,
        assetSize: 0,
        releaseUrl: null,
        error: null,
      }
    : { ...updateState.chromium };
  return {
    isWindowsStore,
    checking: Boolean(updateState.checking),
    applying: Boolean(updateState.applying),
    restartRequired: Boolean(updateState.restartRequired),
    lastCheckedAt: updateState.lastCheckedAt,
    error: updateState.error,
    ncoverlay: {
      ...updateState.ncoverlay,
      currentVersion: currentNcoVersion,
    },
    chromium: {
      ...chromiumState,
      currentVersion: process.versions.electron,
      currentChromiumVersion: process.versions.chrome,
    },
  };
}

/**
 * 開いているすべてのホームタブへアップデート状態変化をプッシュ通知する
 */
function broadcastUpdateState() {
  if (isShuttingDown()) return;
  const payload = buildUpdateStatusPayload();
  for (const item of tabs) {
    if (!item.isHome) continue;
    const homeWc = getAliveWebContents(item.view);
    if (homeWc) {
      homeWc.send('home:update-status-changed', payload);
    }
  }
}

/**
 * 検出済みのアップデートを選択対象に応じてダウンロード・検証・適用する内部実装
 * @param {'all'|'ncoverlay'|'chromium'} [target] 適用対象
 * @returns {Promise<object>} 更新後のアップデート状態
 */
async function applyUpdatesInternal(target = 'all') {
  const isWindowsStore = isWindowsStoreRuntime();
  const userDataDir = app.getPath('userData');
  const applyNco =
    (target === 'all' || target === 'ncoverlay') &&
    updateState.ncoverlay.hasUpdate &&
    updateState.ncoverlay.downloadUrl &&
    updateState.ncoverlay.status !== 'applied';
  const applyChromium =
    !isWindowsStore &&
    (target === 'all' || target === 'chromium') &&
    updateState.chromium.hasUpdate &&
    updateState.chromium.downloadUrl &&
    updateState.chromium.shasumsUrl &&
    updateState.chromium.status !== 'applied';

  if (isWindowsStore) {
    updateState.chromium.status = 'managed_by_store';
    updateState.chromium.hasUpdate = false;
  }

  if (!applyNco && !applyChromium) {
    return buildUpdateStatusPayload();
  }

  updateState.applying = true;
  updateState.error = null;
  broadcastUpdateState();

  try {
    if (applyNco && !isShuttingDown()) {
      updateState.ncoverlay.status = 'downloading';
      updateState.ncoverlay.progressPercent = 0;
      updateState.ncoverlay.error = null;
      broadcastUpdateState();
      try {
        const res = await downloadAndApplyNcoUpdate({
          releaseInfo: updateState.ncoverlay,
          appRoot: APP_ROOT,
          userDataDir,
          onProgress: (percent) => {
            updateState.ncoverlay.progressPercent = percent;
            broadcastUpdateState();
          },
        });
        updateState.ncoverlay.status = 'applied';
        updateState.ncoverlay.appliedVersion = res.version;
        updateState.ncoverlay.progressPercent = 100;
        updateState.ncoverlay.hasUpdate = false;
        updateState.ncoverlay.error = null;
        updateState.restartRequired = true;
      } catch (err) {
        updateState.ncoverlay.status = 'error';
        updateState.ncoverlay.error = err.message;
      }
      broadcastUpdateState();
    }

    if (applyChromium && !isShuttingDown()) {
      updateState.chromium.status = 'downloading';
      updateState.chromium.progressPercent = 0;
      updateState.chromium.error = null;
      broadcastUpdateState();
      try {
        const res = await downloadAndApplyChromiumUpdate({
          releaseInfo: updateState.chromium,
          appRoot: APP_ROOT,
          userDataDir,
          onProgress: (stage, percent) => {
            updateState.chromium.status = stage === 'verifying' ? 'verifying' : 'downloading';
            if (typeof percent === 'number') {
              updateState.chromium.progressPercent = percent;
            }
            broadcastUpdateState();
          },
        });
        updateState.chromium.status = 'applied';
        updateState.chromium.appliedVersion = res.version;
        updateState.chromium.progressPercent = 100;
        updateState.chromium.hasUpdate = false;
        updateState.chromium.error = null;
        updateState.restartRequired = true;
      } catch (err) {
        updateState.chromium.status = 'error';
        updateState.chromium.error = err.message;
      }
      broadcastUpdateState();
    }
  } finally {
    updateState.applying = false;
    broadcastUpdateState();
  }

  return buildUpdateStatusPayload();
}

/**
 * 選択されたコンポーネントのアップデートを実行する（二重実行ガード付き）
 * @param {'all'|'ncoverlay'|'chromium'} [target] 適用対象
 * @returns {Promise<object>} 更新後のアップデート状態
 */
async function applySelectedUpdates(target = 'all') {
  if (isWindowsStoreRuntime()) {
    updateState.chromium.status = 'managed_by_store';
    updateState.chromium.hasUpdate = false;
    if (target === 'chromium') {
      return buildUpdateStatusPayload();
    }
  }
  if (updateInFlight) {
    return buildUpdateStatusPayload();
  }
  updateInFlight = true;
  try {
    return await applyUpdatesInternal(target);
  } finally {
    updateInFlight = false;
  }
}

/**
 * 最新バージョンの確認と（条件を満たす場合の）自動適用を実行する
 * @param {object} [options] 実行オプション
 * @param {boolean} [options.allowAutoApply] 自動適用を許可するか
 * @returns {Promise<object>} 確認・適用後のアップデート状態
 */
async function runUpdateCheck({ allowAutoApply = true } = {}) {
  if (updateInFlight) {
    return buildUpdateStatusPayload();
  }
  updateInFlight = true;
  const isWindowsStore = isWindowsStoreRuntime();
  try {
    updateState.checking = true;
    updateState.error = null;
    if (isWindowsStore) {
      updateState.chromium.status = 'managed_by_store';
      updateState.chromium.hasUpdate = false;
    }
    broadcastUpdateState();

    const currentNcoVersion = (loadedExtensionInfo && loadedExtensionInfo.version) || '';
    const result = await checkForUpdates({
      currentNcoVersion,
      currentElectronVersion: process.versions.electron,
      currentChromiumVersion: process.versions.chrome,
      isWindowsStore,
    });

    updateState.lastCheckedAt = result.checkedAt;
    if (updateState.ncoverlay.status !== 'applied') {
      updateState.ncoverlay = {
        ...result.ncoverlay,
        progressPercent: 0,
        appliedVersion: null,
      };
    }
    if (isWindowsStore) {
      updateState.chromium = {
        ...result.chromium,
        status: 'managed_by_store',
        hasUpdate: false,
        progressPercent: 0,
        appliedVersion: null,
      };
    } else if (updateState.chromium.status !== 'applied') {
      updateState.chromium = {
        ...result.chromium,
        progressPercent: 0,
        appliedVersion: null,
      };
    }
    updateState.checking = false;
    broadcastUpdateState();

    if (allowAutoApply && !isShuttingDown()) {
      const cfg = configStore.getAll();
      const applyNco =
        Boolean(cfg.autoUpdateNcoOverlay) &&
        updateState.ncoverlay.status === 'available' &&
        updateState.ncoverlay.hasUpdate;
      const applyChromium =
        !isWindowsStore &&
        Boolean(cfg.autoUpdateChromium) &&
        updateState.chromium.status === 'available' &&
        updateState.chromium.hasUpdate;

      if (applyNco && applyChromium) {
        await applyUpdatesInternal('all');
      } else if (applyNco) {
        await applyUpdatesInternal('ncoverlay');
      } else if (applyChromium) {
        await applyUpdatesInternal('chromium');
      }
    }

    return buildUpdateStatusPayload();
  } catch (err) {
    updateState.checking = false;
    updateState.applying = false;
    if (isWindowsStore) {
      updateState.chromium.status = 'managed_by_store';
      updateState.chromium.hasUpdate = false;
    }
    updateState.error = err.message;
    broadcastUpdateState();
    return buildUpdateStatusPayload();
  } finally {
    updateInFlight = false;
  }
}

/**
 * NCOverlay サイドパネルの URL を現在のアクティブタブ ID に同期更新する
 */
function syncSidePanelTarget() {
  if (isShuttingDown() || !sidePanelOpen) return;
  const spWc = getAliveWebContents(sidePanelView);
  if (!spWc) return;

  const current = getActiveTab();
  const currentWc = current ? getAliveWebContents(current.view) : null;
  const targetWcId = currentWc ? safeGetWebContentsId(currentWc) ?? '' : '';
  const panelUrl = `chrome-extension://${NCOVERLAY_EXTENSION_ID}/sidepanel.html?_FkNKtGGzui4fbUuX_tabId=${targetWcId}`;
  const currentPanelUrl = spWc.getURL();
  if (currentPanelUrl !== panelUrl) {
    spWc.loadURL(panelUrl).catch(() => {});
  }
}

/**
 * IPC 送信元がメインウィンドウの上部シェル UI であることを検証する
 * @param {import('electron').IpcMainInvokeEvent} event IPCイベント
 */
function assertShellSender(event) {
  const mainWc = getAliveWebContents(mainWindow);
  const barWc = getAliveWebContents(revealBarView);
  const isAllowed =
    event &&
    ((mainWc && event.sender === mainWc) || (barWc && event.sender === barWc));
  if (isShuttingDown() || !isAllowed) {
    throw new Error('許可されていない呼び出し元です。');
  }
}

/**
 * IPC 送信元がアプリ内蔵ホームタブであることを検証する
 * @param {import('electron').IpcMainInvokeEvent} event IPCイベント
 */
function assertHomeSender(event) {
  if (isShuttingDown() || !event) {
    throw new Error('許可されていないページからの操作です。');
  }
  const isAllowedHome = tabs.some((item) => {
    if (!item.isHome) return false;
    const itemWc = getAliveWebContents(item.view);
    return itemWc !== null && itemWc === event.sender;
  });
  if (!isAllowedHome) {
    throw new Error('許可されていないページからの操作です。');
  }
}

/**
 * 各 WebContents にアプリ共通ショートカット（F11 / F5 / Ctrl+Shift+E）を登録する
 * OS 全体のキーフック（globalShortcut）は使わず、フォーカス中のアプリ内のみ反応させる
 * @param {import('electron').WebContents} wc 対象 WebContents
 * @param {object} [options] オプション
 */
function attachShortcutsToWebContents(wc, options = {}) {
  if (!wc || (typeof wc.isDestroyed === 'function' && wc.isDestroyed())) return;
  const { allowReload = true } = options;
  wc.on('before-input-event', (event, input) => {
    if (isShuttingDown()) return;
    if (input.type !== 'keyDown') return;
    if (input.alt && !input.control && !input.meta && input.key === 'Enter') {
      event.preventDefault();
      if (windowFullscreenActive) {
        exitAllFullscreen();
      } else {
        setWindowFullscreen(true);
      }
      return;
    }
    if (input.key === 'Escape' && isAnyFullscreenActive()) {
      event.preventDefault();
      exitAllFullscreen();
      return;
    }
    if (input.key === 'F11') {
      event.preventDefault();
      setOsFullscreen(!osFullScreenActive);
      return;
    }
    if (allowReload && input.key === 'F5') {
      event.preventDefault();
      const target = getActiveTab();
      const targetWc = target ? getAliveWebContents(target.view) : null;
      if (targetWc) {
        targetWc.reload();
      }
      return;
    }
    if (input.control && input.shift && String(input.key || '').toLowerCase() === 'e') {
      event.preventDefault();
      toggleSidePanel();
    }
  });
}

/**
 * will-navigate を監視して許可されないスキームやホームからの特権残留遷移を防ぐ
 * @param {import('electron').WebContents} wc 対象 WebContents
 * @param {object|null} tabRef タブオブジェクト（サイドパネル・ポップアップ時は null）
 */
function attachNavigationGuard(wc, tabRef) {
  if (!wc || (typeof wc.isDestroyed === 'function' && wc.isDestroyed())) return;
  wc.on('will-navigate', (event, targetUrl) => {
    if (isShuttingDown()) {
      event.preventDefault();
      return;
    }
    // 内蔵ホーム自身の file:// ロードは許可（厳密一致・フラグメント/クエリのみ）
    if (
      tabRef &&
      tabRef.isHome &&
      (targetUrl === HOME_FILE_URL ||
        targetUrl.startsWith(`${HOME_FILE_URL}#`) ||
        targetUrl.startsWith(`${HOME_FILE_URL}?`))
    ) {
      return;
    }
    let validated;
    try {
      validated = validateNavigationUrl(targetUrl);
    } catch {
      event.preventDefault();
      return;
    }
    // サイドパネルやポップアップから外部ページへ遷移する場合は新規タブで開く
    if (!tabRef) {
      const isExtOwnPage = targetUrl.startsWith(`chrome-extension://${NCOVERLAY_EXTENSION_ID}/`);
      if (!isExtOwnPage) {
        event.preventDefault();
        createTab(validated, { activate: true });
      }
      return;
    }
    // ホームタブ（特権 Preload 付与済み）からの外部遷移は Preload なしビューへ差し替える
    if (tabRef.isHome && validated !== INTERNAL_HOME_URL) {
      event.preventDefault();
      navigateTab(tabRef, validated);
    }
  });
}

/**
 * NCOverlay 右ドッキングサイドパネルビューを初期化する
 */
function ensureSidePanelView() {
  if (isShuttingDown()) return null;
  const existingWc = getAliveWebContents(sidePanelView);
  if (existingWc) {
    return sidePanelView;
  }
  sidePanelView = new WebContentsView({
    webPreferences: {
      session: session.defaultSession,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  const spWc = getAliveWebContents(sidePanelView);
  if (!spWc) {
    sidePanelView = null;
    return null;
  }
  sidePanelView.setVisible(false);
  mainWindow.contentView.addChildView(sidePanelView);

  // サイドパネル内から開かれたリンクも外部ブラウザではなくアプリ内新規タブへ誘導
  spWc.setWindowOpenHandler(({ url }) => {
    try {
      const valid = validateNavigationUrl(url);
      createTab(valid, { activate: true });
    } catch {
      // 不正URLはブロック
    }
    return { action: 'deny' };
  });
  attachNavigationGuard(spWc, null);
  attachShortcutsToWebContents(spWc, { allowReload: true });

  return sidePanelView;
}

/**
 * サイドパネルの開閉状態を切り替える
 * @param {boolean} [forceState] 明示的な開閉指定（省略時はトグル）
 * @returns {boolean} 切替後の開閉状態
 */
function toggleSidePanel(forceState) {
  if (isShuttingDown()) return false;
  if (forceState === undefined && isAnyFullscreenActive() && sidePanelHiddenByFullscreen) {
    sidePanelHiddenByFullscreen = false;
    sidePanelOpen = true;
  } else {
    sidePanelHiddenByFullscreen = false;
    sidePanelOpen = forceState !== undefined ? Boolean(forceState) : !sidePanelOpen;
  }
  if (sidePanelOpen) {
    ensureSidePanelView();
    syncSidePanelTarget();
  }
  configStore.update({ sidePanelOpen });
  layoutViews();
  broadcastShellState();
  return sidePanelOpen;
}

/**
 * NCOverlay の設定ポップアップ（popup.html）をアプリ内子ウィンドウとして開く
 */
function openNcoPopup() {
  if (isShuttingDown()) return false;
  if (popupWindow && !popupWindow.isDestroyed()) {
    popupWindow.focus();
    return true;
  }
  const current = getActiveTab();
  const currentWc = current ? getAliveWebContents(current.view) : null;
  const targetWcId = currentWc ? safeGetWebContentsId(currentWc) ?? '' : '';
  const popupUrl = `chrome-extension://${NCOVERLAY_EXTENSION_ID}/popup.html?_FkNKtGGzui4fbUuX_tabId=${targetWcId}`;

  const appIconPath = path.join(APP_ROOT, 'assets', 'app-icon.png');
  popupWindow = new BrowserWindow({
    width: 440,
    height: 620,
    parent: mainWindow,
    autoHideMenuBar: true,
    title: 'NCOverlay 設定',
    ...(fs.existsSync(appIconPath) ? { icon: appIconPath } : {}),
    webPreferences: {
      session: session.defaultSession,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  const popWc = getAliveWebContents(popupWindow);
  if (popWc) {
    popWc.setWindowOpenHandler(({ url }) => {
      try {
        const valid = validateNavigationUrl(url);
        createTab(valid, { activate: true });
      } catch {
        // 不正URLはブロック
      }
      return { action: 'deny' };
    });
    attachNavigationGuard(popWc, null);
    attachShortcutsToWebContents(popWc, { allowReload: false });
  }
  popupWindow.on('closed', () => {
    popupWindow = null;
  });
  popupWindow.loadURL(popupUrl).catch(() => {});
  return true;
}

/**
 * 新しいアプリ内タブ（WebContentsView）を作成する
 * @param {string} [rawUrl] 開くURL（省略時は内蔵ホーム）
 * @param {object} [options] オプション
 * @returns {object|null} 作成したタブオブジェクト（終了中は null）
 */
function createTab(rawUrl = INTERNAL_HOME_URL, options = {}) {
  if (isShuttingDown()) return null;
  const { activate = true } = options;
  let targetUrl = INTERNAL_HOME_URL;
  try {
    targetUrl = validateNavigationUrl(rawUrl);
  } catch {
    targetUrl = INTERNAL_HOME_URL;
  }

  const isHome = targetUrl === INTERNAL_HOME_URL;
  const webPreferences = {
    session: session.defaultSession,
    contextIsolation: true,
    nodeIntegration: false,
    // 外部Webページには特権 Preload を一切付与しない（ホーム画面専用分離）
    ...(isHome ? { preload: path.join(__dirname, 'preload-home.cjs') } : {}),
  };

  const view = new WebContentsView({ webPreferences });
  const wc = getAliveWebContents(view);
  if (!wc) {
    return null;
  }
  view.setVisible(false);
  mainWindow.contentView.addChildView(view);

  const tabId = `tab-${nextTabSeq++}`;
  const tab = {
    id: tabId,
    view,
    webContentsId: safeGetWebContentsId(wc),
    title: isHome ? 'ホーム' : '読み込み中...',
    url: targetUrl,
    favicon: resolveTabFavicon(targetUrl),
    isLoading: !isHome,
    isHome,
  };
  tabs.push(tab);

  const matchedInitService = findServiceByUrl(targetUrl);
  if (matchedInitService && !isSmokeTest && !isSmokeRelaunchTest) {
    configStore.recordRecentService(matchedInitService.id);
  }

  if (chromeExtensions && mainWindow && !mainWindow.isDestroyed()) {
    try {
      chromeExtensions.addTab(wc, mainWindow);
    } catch {
      // 拡張ブリッジ登録エラー時もタブ動作を継続
    }
  }

  // 外部ブラウザ起動を完全に防ぎ、すべてのリンクをアプリ内新規タブへ統一する
  wc.setWindowOpenHandler(({ url }) => {
    try {
      const valid = validateNavigationUrl(url);
      createTab(valid, { activate: true });
    } catch {
      // 不正URLは拒否
    }
    return { action: 'deny' };
  });
  attachNavigationGuard(wc, tab);
  attachShortcutsToWebContents(wc, { allowReload: true });

  // ナビゲーション・タイトル・全画面イベント監視
  const syncFromWebContents = () => {
    if (isShuttingDown()) return;
    const liveWc = getAliveWebContents(view);
    if (!liveWc) return;
    tab.url = formatDisplayUrl(liveWc.getURL());
    tab.isHome = tab.url === INTERNAL_HOME_URL;
    if (tab.id === activeTabId) {
      broadcastShellState();
    }
  };

  wc.on('did-start-loading', () => {
    if (isShuttingDown()) return;
    tab.isLoading = true;
    broadcastShellState();
  });
  wc.on('did-stop-loading', () => {
    if (isShuttingDown()) return;
    tab.isLoading = false;
    syncFromWebContents();
    broadcastShellState();
  });
  wc.on('did-navigate', (_e, navigatedUrl) => {
    if (isShuttingDown()) return;
    tab.url = formatDisplayUrl(navigatedUrl);
    tab.isHome = tab.url === INTERNAL_HOME_URL;
    tab.favicon = resolveTabFavicon(tab.url);
    if (tab.isHome) {
      tab.title = 'ホーム';
    }
    broadcastShellState();
  });
  wc.on('did-navigate-in-page', (_e, navigatedUrl) => {
    if (isShuttingDown()) return;
    tab.url = formatDisplayUrl(navigatedUrl);
    broadcastShellState();
  });
  wc.on('page-favicon-updated', (_e, favicons) => {
    if (isShuttingDown()) return;
    const first = Array.isArray(favicons) && favicons.length > 0 ? favicons[0] : null;
    tab.favicon = resolveTabFavicon(tab.url, first);
    broadcastShellState();
  });
  wc.on('page-title-updated', (_e, title) => {
    if (isShuttingDown()) return;
    tab.title = tab.isHome ? 'ホーム' : title || tab.url;
    broadcastShellState();
  });
  wc.on('enter-html-full-screen', () => {
    if (isShuttingDown()) return;
    htmlFullScreenActive = true;
    htmlFullScreenTabId = tab.id;
    if (osFullScreenActive) {
      layoutViews();
      broadcastShellState();
    } else if (isVideoFullscreenInWindowEnabled()) {
      setWindowFullscreen(true, { byHtmlFullscreen: !windowFullscreenActive });
    } else {
      setOsFullscreen(true);
      enteredByHtmlFullscreen = true;
    }
  });
  wc.on('leave-html-full-screen', () => {
    if (isShuttingDown()) return;
    if (htmlFullScreenTabId === tab.id || !htmlFullScreenTabId) {
      htmlFullScreenActive = false;
      htmlFullScreenTabId = null;
    }
    if (enteredByHtmlFullscreen) {
      exitAllFullscreen();
    } else {
      broadcastShellState();
    }
  });

  if (isHome) {
    wc.loadFile(HOME_FILE_PATH).catch(() => {});
  } else {
    wc.loadURL(targetUrl).catch(() => {});
  }

  if (activate || activeTabId === null) {
    switchTab(tabId);
  } else {
    layoutViews();
    broadcastShellState();
  }
  return tab;
}

/**
 * 指定タブをアクティブ表示に切り替える
 * @param {string} tabId タブID
 * @param {object} [options] オプション
 * @param {boolean} [options.notifyExtension] 拡張ブリッジへ選択通知するか
 * @returns {boolean} 切替成否
 */
function switchTab(tabId, options = {}) {
  if (isShuttingDown()) return false;
  const { notifyExtension = true } = options;
  const target = tabs.find((item) => item.id === tabId);
  if (!target) return false;
  activeTabId = target.id;
  const targetWc = getAliveWebContents(target.view);
  if (notifyExtension && chromeExtensions && targetWc) {
    try {
      chromeExtensions.selectTab(targetWc);
    } catch {
      // 同期エラーは無視
    }
  }
  layoutViews();
  syncSidePanelTarget();
  broadcastShellState();
  return true;
}

/**
 * 指定タブを閉じる（最後の1枚を閉じた場合は内蔵ホームへ切り替える）
 * @param {string} tabId タブID
 * @param {object} [options] オプション
 * @param {boolean} [options.fromExtension] 拡張ブリッジからの削除通知かどうか
 * @param {boolean} [options.webContentsDestroyed] WebContents が既に破棄されているか
 * @returns {boolean} 削除成否
 */
function closeTab(tabId, options = {}) {
  const { fromExtension = false, webContentsDestroyed = false } = options;
  const idx = tabs.findIndex((item) => item.id === tabId);
  if (idx < 0) return false;

  if (isShuttingDown()) {
    tabs.splice(idx, 1);
    if (activeTabId === tabId) {
      activeTabId = tabs[0] ? tabs[0].id : null;
    }
    return false;
  }

  if (tabs.length === 1) {
    if (!webContentsDestroyed) {
      const onlyTab = tabs[0];
      navigateTab(onlyTab, INTERNAL_HOME_URL);
      return true;
    }
    const [onlyTab] = tabs.splice(0, 1);
    activeTabId = null;
    if (onlyTab && onlyTab.id === htmlFullScreenTabId) {
      const wasEnteredByRemovedHtmlFs = enteredByHtmlFullscreen;
      htmlFullScreenActive = false;
      htmlFullScreenTabId = null;
      if (wasEnteredByRemovedHtmlFs && !isShuttingDown()) {
        exitAllFullscreen();
      }
    }
    if (onlyTab && onlyTab.view && mainWindow && !mainWindow.isDestroyed()) {
      try {
        mainWindow.contentView.removeChildView(onlyTab.view);
      } catch {
        // ビュー除去エラーは無視
      }
    }
    setImmediate(() => {
      if (!isShuttingDown() && tabs.length === 0) {
        createTab(INTERNAL_HOME_URL, { activate: true });
      }
    });
    return true;
  }

  const [removed] = tabs.splice(idx, 1);
  if (removed.id === htmlFullScreenTabId) {
    const wasEnteredByRemovedHtmlFs = enteredByHtmlFullscreen;
    htmlFullScreenActive = false;
    htmlFullScreenTabId = null;
    if (wasEnteredByRemovedHtmlFs && !isShuttingDown()) {
      exitAllFullscreen();
    }
  }
  const removedWc = getAliveWebContents(removed.view);
  if (!fromExtension && removedWc && chromeExtensions) {
    try {
      chromeExtensions.removeTab(removedWc);
    } catch {
      // 削除時エラーは無視
    }
  }
  if (removed.view && mainWindow && !mainWindow.isDestroyed()) {
    try {
      mainWindow.contentView.removeChildView(removed.view);
    } catch {
      // ビュー除去エラーは無視
    }
  }
  if (removedWc) {
    try {
      removedWc.close();
    } catch {
      // WebContents クローズ時エラーは無視
    }
  }

  if (activeTabId === removed.id) {
    const nextIdx = Math.min(idx, tabs.length - 1);
    activeTabId = tabs[nextIdx].id;
  }
  layoutViews();
  syncSidePanelTarget();
  broadcastShellState();
  return true;
}

/**
 * 既存タブを指定URLへ遷移させる（ホーム⇔外部サイト切替時はPreload分離のためタブを差し替え）
 * @param {object} tab 対象タブ
 * @param {string} targetUrl 検証済みURL
 * @returns {object|null} 遷移後タブ
 */
function navigateTab(tab, targetUrl) {
  if (isShuttingDown() || !tab) return tab;
  const targetIsHome = targetUrl === INTERNAL_HOME_URL;
  const liveWc = getAliveWebContents(tab.view);
  if (tab.isHome !== targetIsHome || !liveWc) {
    // Preload 特権分離を厳密に保つため、ホームと外部ページの相互遷移は新しいビューで差し替える
    const newTab = createTab(targetUrl, { activate: tab.id === activeTabId });
    if (newTab) {
      const oldIdx = tabs.findIndex((t) => t.id === tab.id);
      if (oldIdx >= 0) {
        closeTab(tab.id);
      }
    }
    return newTab;
  }

  tab.url = targetUrl;
  if (targetIsHome) {
    tab.title = 'ホーム';
    liveWc.loadFile(HOME_FILE_PATH).catch(() => {});
  } else {
    tab.isLoading = true;
    liveWc.loadURL(targetUrl).catch(() => {});
  }
  broadcastShellState();
  return tab;
}

/**
 * 拡張機能互換シムから書き込まれた storage.local ブリッジキーを監視する
 * サイドパネル開閉リクエストとバッジ件数をアプリ上部シェルへリアルタイム反映する
 */
function startExtensionBridgeMonitor() {
  if (isShuttingDown()) return;
  if (badgeWatcherTimer) {
    clearInterval(badgeWatcherTimer);
  }
  badgeWatcherTimer = setInterval(async () => {
    if (isShuttingDown()) return;
    // サイドパネルまたはポップアップが開いている場合、その拡張コンテキストからブリッジ値を読み取る
    const spWc = getAliveWebContents(sidePanelView);
    const popWc = getAliveWebContents(popupWindow);
    const probeWc =
      (spWc && spWc.getURL().startsWith(`chrome-extension://${NCOVERLAY_EXTENSION_ID}/`)
        ? spWc
        : null) ||
      (popWc && popWc.getURL().startsWith(`chrome-extension://${NCOVERLAY_EXTENSION_ID}/`)
        ? popWc
        : null);

    if (!probeWc) return;
    try {
      const data = await probeWc.executeJavaScript(
        `new Promise((resolve) => {
          if (!chrome?.storage?.local) { resolve(null); return; }
          chrome.storage.local.get(['${BRIDGE_SIDEPANEL_KEY}', '${BRIDGE_BADGE_KEY}'], (res) => resolve(res || null));
        })`,
        false
      );
      if (isShuttingDown() || !data) return;

      const bridgeEvent = data[BRIDGE_SIDEPANEL_KEY];
      if (bridgeEvent && bridgeEvent.ts && bridgeEvent.ts > lastBridgeTimestamp) {
        lastBridgeTimestamp = bridgeEvent.ts;
        if (bridgeEvent.type === 'open_sidepanel') {
          toggleSidePanel(true);
        } else if (bridgeEvent.type === 'close_sidepanel') {
          toggleSidePanel(false);
        }
      }

      const badgeEvent = data[BRIDGE_BADGE_KEY];
      if (badgeEvent && typeof badgeEvent.text === 'string' && badgeEvent.text !== badgeText) {
        badgeText = badgeEvent.text;
        broadcastShellState();
      }
    } catch {
      // 読み込み遷移中の一時エラーは無視
    }
  }, 1200);
}

/**
 * Castlabs Widevine CDM コンポーネントをタイムアウト付きで初期化する
 */
async function initializeWidevine() {
  if (!components || typeof components.whenReady !== 'function') {
    widevineStatus = { state: 'unavailable', components: null };
    return;
  }
  try {
    await Promise.race([
      components.whenReady(),
      new Promise((_resolve, reject) =>
        setTimeout(() => reject(new Error('Widevine初期化がタイムアウトしました')), 8000)
      ),
    ]);
    widevineStatus = {
      state: 'ready',
      components: typeof components.status === 'function' ? components.status() : null,
    };
  } catch (err) {
    widevineStatus = {
      state: 'warning',
      error: err.message,
      components: typeof components.status === 'function' ? components.status() : null,
    };
  }
}

/**
 * ホーム画面向けのステータス情報オブジェクトを構築する
 * @returns {object} ホームステータス
 */
function buildHomeStatusPayload() {
  const isWindowsStore = isWindowsStoreRuntime();
  const currentConfig = configStore.getAll();
  return {
    appName: APP_NAME,
    appVersion: APP_VERSION,
    extensionId: NCOVERLAY_EXTENSION_ID,
    supportUrl: DEFAULT_SUPPORT_URL,
    electronVersion: process.versions.electron,
    chromiumVersion: process.versions.chrome,
    isWindowsStore,
    hardwareAccelerationDisabled:
      initialConfig.renderMode === RENDER_MODE_RDP_SOFTWARE,
    widevine: widevineStatus,
    session: detectSessionInfo(),
    extension: loadedExtensionInfo || { version: 'unknown', shimInjected: false },
    appliedSwitches: appliedSwitches.map((item) =>
      item.value !== undefined ? `--${item.name}=${item.value}` : `--${item.name}`
    ),
    config: isWindowsStore
      ? { ...currentConfig, autoUpdateChromium: false }
      : currentConfig,
    windowPresets: Object.keys(WINDOW_PRESETS),
    serviceCategories: SERVICE_CATEGORIES,
    services: SUPPORTED_SERVICES,
  };
}

/**
 * すべての IPC ハンドラを登録する
 */
function registerIpcHandlers() {
  ipcMain.handle('shell:get-state', (e) => {
    assertShellSender(e);
    return buildShellState();
  });
  ipcMain.handle('shell:new-tab', (e, url) => {
    assertShellSender(e);
    const tab = createTab(url || INTERNAL_HOME_URL, { activate: true });
    return { id: tab ? tab.id : null, state: buildShellState() };
  });
  ipcMain.handle('shell:switch-tab', (e, tabId) => {
    assertShellSender(e);
    switchTab(String(tabId));
    return buildShellState();
  });
  ipcMain.handle('shell:close-tab', (e, tabId) => {
    assertShellSender(e);
    closeTab(String(tabId));
    return buildShellState();
  });
  ipcMain.handle('shell:navigate', (e, rawInput) => {
    assertShellSender(e);
    const current = getActiveTab();
    if (!current) return buildShellState();
    const targetUrl = normalizeAddressInput(rawInput);
    navigateTab(current, targetUrl);
    return buildShellState();
  });
  ipcMain.handle('shell:go-back', (e) => {
    assertShellSender(e);
    const current = getActiveTab();
    const currentWc = current ? getAliveWebContents(current.view) : null;
    if (currentWc && currentWc.navigationHistory.canGoBack()) {
      currentWc.navigationHistory.goBack();
    }
    return buildShellState();
  });
  ipcMain.handle('shell:go-forward', (e) => {
    assertShellSender(e);
    const current = getActiveTab();
    const currentWc = current ? getAliveWebContents(current.view) : null;
    if (currentWc && currentWc.navigationHistory.canGoForward()) {
      currentWc.navigationHistory.goForward();
    }
    return buildShellState();
  });
  ipcMain.handle('shell:reload', (e) => {
    assertShellSender(e);
    const current = getActiveTab();
    const currentWc = current ? getAliveWebContents(current.view) : null;
    if (currentWc) {
      currentWc.reload();
    }
    return buildShellState();
  });
  ipcMain.handle('shell:go-home', (e) => {
    assertShellSender(e);
    const current = getActiveTab();
    if (current) {
      navigateTab(current, INTERNAL_HOME_URL);
      const updated = getActiveTab();
      const updatedWc = updated ? getAliveWebContents(updated.view) : null;
      if (updated && updated.isHome && updatedWc) {
        updatedWc.send('home:switch-view', 'launcher');
      }
    }
    return buildShellState();
  });
  ipcMain.handle('shell:open-settings', (e) => {
    assertShellSender(e);
    let homeTab = tabs.find((item) => item.isHome);
    if (!homeTab) {
      homeTab = createTab(INTERNAL_HOME_URL, { activate: true });
      const homeWc = homeTab ? getAliveWebContents(homeTab.view) : null;
      if (homeWc) {
        homeWc.once('did-finish-load', () => {
          const liveWc = getAliveWebContents(homeTab.view);
          if (liveWc && !isShuttingDown()) {
            liveWc.send('home:switch-view', 'settings');
          }
        });
      }
    } else {
      switchTab(homeTab.id);
      const homeWc = getAliveWebContents(homeTab.view);
      if (homeWc) {
        homeWc.send('home:switch-view', 'settings');
      }
    }
    return buildShellState();
  });
  ipcMain.handle('shell:open-nco-popup', (e) => {
    assertShellSender(e);
    return { opened: openNcoPopup() };
  });
  ipcMain.handle('shell:toggle-side-panel', (e) => {
    assertShellSender(e);
    return { open: toggleSidePanel(), state: buildShellState() };
  });
  ipcMain.handle('shell:toggle-always-on-top', (e) => {
    assertShellSender(e);
    const next = !configStore.getAll().alwaysOnTop;
    configStore.update({ alwaysOnTop: next });
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setAlwaysOnTop(next);
    }
    broadcastShellState();
    return { alwaysOnTop: next, state: buildShellState() };
  });
  ipcMain.handle('shell:toggle-window-fullscreen', (e) => {
    assertShellSender(e);
    if (windowFullscreenActive) {
      exitAllFullscreen();
    } else {
      setWindowFullscreen(true);
    }
    return { active: windowFullscreenActive, state: buildShellState() };
  });
  ipcMain.handle('shell:toggle-os-fullscreen', (e) => {
    assertShellSender(e);
    setOsFullscreen(!osFullScreenActive);
    return { active: osFullScreenActive, state: buildShellState() };
  });
  ipcMain.handle('shell:exit-fullscreen', (e) => {
    assertShellSender(e);
    exitAllFullscreen();
    return { active: false, state: buildShellState() };
  });

  // ホーム画面専用 IPC（ホームタブからの呼び出しのみ許可）
  ipcMain.handle('home:get-status', (e) => {
    assertHomeSender(e);
    return buildHomeStatusPayload();
  });
  ipcMain.handle('home:open-side-panel', (e) => {
    assertHomeSender(e);
    return { open: toggleSidePanel(true) };
  });
  ipcMain.handle('home:toggle-pin', (e, serviceId) => {
    assertHomeSender(e);
    return configStore.togglePinnedService(serviceId);
  });
  ipcMain.handle('home:open-url', (e, payload) => {
    assertHomeSender(e);
    const validUrl = validateNavigationUrl(payload && payload.url);
    const matched = findServiceByUrl(validUrl);
    if (matched) {
      configStore.recordRecentService(matched.id);
    }
    if (payload && payload.newTab) {
      createTab(validUrl, { activate: true });
    } else {
      const current = getActiveTab();
      if (current) {
        navigateTab(current, validUrl);
      } else {
        createTab(validUrl, { activate: true });
      }
    }
    return { ok: true, url: validUrl, recentServiceIds: configStore.getAll().recentServiceIds };
  });
  ipcMain.handle('home:update-settings', (e, payload) => {
    assertHomeSender(e);
    const patch = { ...((payload && payload.patch) || {}) };
    if (isWindowsStoreRuntime() && 'autoUpdateChromium' in patch) {
      patch.autoUpdateChromium = false;
    }
    const relaunch = Boolean(payload && payload.relaunch);
    const updated = configStore.update(patch);
    if ('alwaysOnTop' in patch && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setAlwaysOnTop(Boolean(updated.alwaysOnTop));
    }
    if ('videoFullscreenInWindow' in patch) {
      syncMainWindowFullScreenable();
    }
    broadcastShellState();
    if (relaunch) {
      setTimeout(() => {
        relaunchApplication();
      }, 250);
    }
    return { config: updated, relaunching: relaunch };
  });
  ipcMain.handle('home:window-action', (e, action) => {
    assertHomeSender(e);
    if (!action || typeof action !== 'object') {
      throw new Error('不正なウィンドウ操作です。');
    }
    if (action.alwaysOnTop !== undefined) {
      const next = Boolean(action.alwaysOnTop);
      configStore.update({ alwaysOnTop: next });
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.setAlwaysOnTop(next);
      }
    }
    if (action.toggleWindowFullscreen) {
      if (windowFullscreenActive) {
        exitAllFullscreen();
      } else {
        setWindowFullscreen(true);
      }
    }
    if (action.windowPreset) {
      const preset = String(action.windowPreset);
      if (!Object.prototype.hasOwnProperty.call(WINDOW_PRESETS, preset)) {
        throw new Error(`不正な解像度プリセットです: ${preset}`);
      }
      const { width, height } = WINDOW_PRESETS[preset];
      configStore.update({ defaultWindowPreset: preset });
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMaximized()) {
          mainWindow.unmaximize();
        }
        mainWindow.setContentSize(width, height);
        layoutViews();
      }
    }
    broadcastShellState();
    return { config: configStore.getAll() };
  });
  ipcMain.handle('home:add-bookmark', (e, payload) => {
    assertHomeSender(e);
    const entry = configStore.addBookmark(payload && payload.title, payload && payload.url);
    return { bookmark: entry, bookmarks: configStore.getAll().bookmarks };
  });
  ipcMain.handle('home:remove-bookmark', (e, id) => {
    assertHomeSender(e);
    const removed = configStore.removeBookmark(id);
    if (!removed) {
      throw new Error('指定されたブックマークが見つかりません。');
    }
    return { removed: true, bookmarks: configStore.getAll().bookmarks };
  });
  ipcMain.handle('home:sync-chrome', (e) => {
    assertHomeSender(e);
    // 次回起動時に Chrome 設定 LevelDB を安全に引き継ぐマーカーを作成し再起動
    const markerPath = path.join(app.getPath('userData'), '.sync-chrome-settings-pending');
    fs.writeFileSync(markerPath, '1', 'utf-8');
    setTimeout(() => {
      relaunchApplication();
    }, 250);
    return { relaunching: true };
  });
  ipcMain.handle('home:reset-data', (e, confirm) => {
    assertHomeSender(e);
    if (!confirm) {
      throw new Error('初期化の確認が必要です。');
    }
    setTimeout(async () => {
      try {
        await session.defaultSession.clearStorageData();
        await session.defaultSession.clearCache();
      } catch {
        // 削除失敗時も再起動を続行
      }
      relaunchApplication();
    }, 250);
    return { relaunching: true };
  });
  ipcMain.handle('home:get-update-status', (e) => {
    assertHomeSender(e);
    return buildUpdateStatusPayload();
  });
  ipcMain.handle('home:check-updates', async (e) => {
    assertHomeSender(e);
    return await runUpdateCheck({ allowAutoApply: false });
  });
  ipcMain.handle('home:apply-updates', async (e, rawTarget) => {
    assertHomeSender(e);
    const target = ['all', 'ncoverlay', 'chromium'].includes(rawTarget) ? rawTarget : 'all';
    return await applySelectedUpdates(target);
  });
  ipcMain.handle('home:relaunch-app', (e) => {
    assertHomeSender(e);
    setTimeout(() => {
      relaunchApplication();
    }, 250);
    return { relaunching: true };
  });
}

/**
 * メインブラウザウィンドウとマルチ WebContentsView 環境を構築する
 * @param {string[]} startupUrls 起動時に追加で開くURL一覧
 */
function createMainWindow(startupUrls = []) {
  const config = configStore.getAll();
  const preset = WINDOW_PRESETS[config.defaultWindowPreset] || WINDOW_PRESETS['1600x900'];
  const appIconPath = path.join(APP_ROOT, 'assets', 'app-icon.png');

  mainWindow = new BrowserWindow({
    width: preset.width,
    height: preset.height,
    minWidth: 640,
    minHeight: 480,
    autoHideMenuBar: true,
    fullscreenable: !isVideoFullscreenInWindowEnabled(),
    show: !isSmokeTest && !isSmokeRelaunchTest,
    title: APP_NAME,
    alwaysOnTop: Boolean(config.alwaysOnTop),
    ...(fs.existsSync(appIconPath) ? { icon: appIconPath } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload-shell.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  isMainWindowClosing = false;
  mainWindow.loadFile(SHELL_FILE_PATH).catch(() => {});
  const mainWc = getAliveWebContents(mainWindow);
  if (mainWc) {
    attachShortcutsToWebContents(mainWc, { allowReload: true });
  }

  mainWindow.on('resize', layoutViews);
  mainWindow.on('maximize', layoutViews);
  mainWindow.on('unmaximize', layoutViews);
  mainWindow.on('enter-full-screen', () => {
    if (isShuttingDown() || syncingOsFullscreenState) return;
    if (!isAnyFullscreenActive()) {
      applyFullscreenSidePanelEntry();
    }
    osFullScreenActive = true;
    windowFullscreenActive = false;
    enteredByHtmlFullscreen = false;
    ensureRevealBarView();
    startFullscreenHoverMonitor();
    showFullscreenIntroHint();
    layoutViews();
    broadcastShellState();
  });
  mainWindow.on('leave-full-screen', () => {
    if (isShuttingDown() || syncingOsFullscreenState) return;
    if (!windowFullscreenActive && osFullScreenActive) {
      osFullScreenActive = false;
      syncMainWindowFullScreenable();
      stopFullscreenHoverMonitor();
      restoreFullscreenSidePanelExit();
      layoutViews();
      broadcastShellState();
    }
  });
  mainWindow.on('close', cleanupBeforeWindowClose);
  mainWindow.on('closed', () => {
    cleanupBeforeWindowClose();
    sidePanelView = null;
    revealBarView = null;
    mainWindow = null;
  });

  // 初期タブとして内蔵ホームを開く
  createTab(INTERNAL_HOME_URL, { activate: startupUrls.length === 0 });
  for (const extraUrl of startupUrls) {
    createTab(extraUrl, { activate: true });
  }

  if (sidePanelOpen) {
    ensureSidePanelView();
    syncSidePanelTarget();
  }
  layoutViews();
  startExtensionBridgeMonitor();

  // 更新済みランタイムで正常にメインウィンドウが構築された場合はクラッシュカウンタをリセット
  if (!isSmokeTest && !isSmokeRelaunchTest) {
    const runtimeUserDataDir = app.getPath('userData');
    const activeManifest = readActiveRuntimeManifest(runtimeUserDataDir);
    if (
      activeManifest &&
      typeof activeManifest.exePath === 'string' &&
      activeManifest.exePath.trim() &&
      path.resolve(process.execPath).toLowerCase() ===
        path.resolve(activeManifest.exePath).toLowerCase()
    ) {
      markRuntimeLaunchHealthy(runtimeUserDataDir);
    }
  }
}

/**
 * アプリ単体の自動スモークテストを実行し、レポートJSON出力後に終了する
 */
async function runSmokeTestSequence() {
  const reportPath = parseSmokeReportPath(process.argv);
  const report = {
    status: 'FAILED',
    standaloneEngine: 'castlabs-electron',
    electronVersion: process.versions.electron,
    chromiumVersion: process.versions.chrome,
    renderMode: initialConfig.renderMode,
    hardwareAccelerationDisabled:
      initialConfig.renderMode === RENDER_MODE_RDP_SOFTWARE,
    widevineState: widevineStatus.state,
    extensionLoaded: false,
    extensionVersion: null,
    shellRendered: false,
    homeRendered: false,
    sidePanelRendered: false,
    windowFullscreenVerified: false,
    cleanWindowClose: false,
    errors: [],
  };

  try {
    // 1. NCOverlay ロード検証
    const ext = session.defaultSession.extensions.getExtension(NCOVERLAY_EXTENSION_ID);
    if (ext) {
      report.extensionLoaded = true;
      report.extensionVersion = ext.version;
    } else {
      report.errors.push('NCOverlay 拡張機能がロードされていません。');
    }

    // 2. 描画待機
    await new Promise((resolve) => setTimeout(resolve, 1500));

    // 3. シェル UI 検証
    const mainWc = getAliveWebContents(mainWindow);
    if (mainWc) {
      const shellCheck = await mainWc.executeJavaScript(
        `Boolean(document.getElementById('tab-strip') && document.getElementById('url-input'))`
      );
      report.shellRendered = Boolean(shellCheck);
      if (!report.shellRendered) {
        report.errors.push('上部シェル UI の DOM が描画されていません。');
      }
    }

    // 4. 内蔵ホーム UI 検証（ランチャー初期表示・設定ビュー分離・画像ロード確認）
    const homeTab = getActiveTab();
    const homeWc = homeTab ? getAliveWebContents(homeTab.view) : null;
    if (homeWc) {
      const homeDetails = await homeWc.executeJavaScript(
        `(() => {
          const images = Array.from(document.querySelectorAll('#view-launcher img'));
          const brokenImages = images.filter((img) => !img.complete || img.naturalWidth === 0).map((img) => img.getAttribute('src'));
          const settingsView = document.getElementById('view-settings');
          const launcherView = document.getElementById('view-launcher');
          return {
            hasServicesContainer: Boolean(document.getElementById('services-container')),
            hasFeaturedGrid: Boolean(document.getElementById('featured-grid')),
            hasSupportLink: Boolean(document.getElementById('link-ofuse-support')),
            launcherVisible: Boolean(launcherView && !launcherView.hidden),
            settingsHiddenByDefault: Boolean(settingsView && settingsView.hidden),
            loadedImageCount: images.length - brokenImages.length,
            brokenImages,
          };
        })()`
      );
      report.homeDetails = homeDetails;
      report.homeRendered = Boolean(
        homeDetails.hasServicesContainer &&
          homeDetails.hasFeaturedGrid &&
          homeDetails.hasSupportLink &&
          homeDetails.launcherVisible &&
          homeDetails.settingsHiddenByDefault &&
          homeDetails.loadedImageCount >= 15 &&
          homeDetails.brokenImages.length === 0
      );
      if (!report.homeRendered) {
        report.errors.push(`内蔵ホーム画面の検証に失敗しました: ${JSON.stringify(homeDetails)}`);
      }
    }

    // 任意の --capture-dir 指定時に実画面スクリーンショットを保存（ウィンドウ表示有効時のみ）
    const capIdx = process.argv.indexOf('--capture-dir');
    if (capIdx >= 0 && process.argv[capIdx + 1]) {
      const captureDir = path.resolve(String(process.argv[capIdx + 1]).replace(/^"|"$/g, ''));
      fs.mkdirSync(captureDir, { recursive: true });
      try {
        const capMainWc = getAliveWebContents(mainWindow);
        if (mainWindow && !mainWindow.isDestroyed() && capMainWc) {
          mainWindow.setContentSize(1280, 860);
          mainWindow.showInactive();
          layoutViews();
          await new Promise((r) => setTimeout(r, 700));
          const shellImg = await capMainWc.capturePage({ x: 0, y: 0, width: 1280, height: 88 });
          fs.writeFileSync(path.join(captureDir, 'shell.png'), shellImg.toPNG());
        }
        const capHomeWc = homeTab ? getAliveWebContents(homeTab.view) : null;
        if (capHomeWc) {
          const launcherImg = await capHomeWc.capturePage();
          fs.writeFileSync(path.join(captureDir, 'home-launcher.png'), launcherImg.toPNG());
          await capHomeWc.executeJavaScript(
            `document.querySelector('.nav-item[data-nav="アニメ・国内専門配信"]')?.click();`
          );
          await new Promise((r) => setTimeout(r, 400));
          const catImg = await capHomeWc.capturePage();
          fs.writeFileSync(path.join(captureDir, 'home-category.png'), catImg.toPNG());
          await capHomeWc.executeJavaScript(
            `document.querySelector('.nav-item[data-nav="settings"]')?.click();`
          );
          await new Promise((r) => setTimeout(r, 400));
          const settingsImg = await capHomeWc.capturePage();
          fs.writeFileSync(path.join(captureDir, 'home-settings.png'), settingsImg.toPNG());
          await capHomeWc.executeJavaScript(
            `document.querySelector('.nav-item[data-nav="all"]')?.click();`
          );
        }
        report.capturedTo = captureDir;
      } catch (capErr) {
        report.captureWarning = capErr.message;
      }
    }

    // 5. 右サイドパネル（本物の NCOverlay sidepanel.html）実描画検証
    toggleSidePanel(true);
    await new Promise((resolve) => setTimeout(resolve, 1800));
    const spWc = getAliveWebContents(sidePanelView);
    if (spWc) {
      const spUrl = spWc.getURL();
      const spDetails = await spWc.executeJavaScript(
        `(() => {
          const root = document.getElementById('root');
          return {
            hasRoot: Boolean(root),
            rootChildren: root ? root.children.length : 0,
            shimLoaded: Boolean(globalThis.__ncoElectronShimLoaded),
            hasBrowserRuntimeId: Boolean(globalThis.browser?.runtime?.id),
            hasSidePanelShim: Boolean((globalThis.browser || globalThis.chrome)?.sidePanel?.open),
            hasContextMenusShim: Boolean((globalThis.browser || globalThis.chrome)?.contextMenus?.create),
          };
        })()`
      );
      report.sidePanelUrl = spUrl;
      report.sidePanelDetails = spDetails;
      report.sidePanelRendered = Boolean(
        spDetails.hasRoot &&
          spDetails.rootChildren > 0 &&
          spDetails.hasSidePanelShim &&
          spUrl.startsWith(`chrome-extension://${NCOVERLAY_EXTENSION_ID}/sidepanel.html`)
      );
      if (!report.sidePanelRendered) {
        report.errors.push(`サイドパネルの描画確認に失敗しました: ${JSON.stringify(spDetails)}`);
      }
    }

    // 5.5. Windowフルスクリーン実動作検証（既定 fullscreenable=false・上端0配置・復帰バー描画・サイドパネル自動退避/復元・解除）
    const activeFsTab = getActiveTab();
    const initialFullScreenable =
      mainWindow && !mainWindow.isDestroyed() ? mainWindow.isFullScreenable() : null;
    const initialSidePanelVisible = buildShellState().sidePanelVisible;
    setWindowFullscreen(true, { suppressIntroHint: true });
    setFullscreenRevealVisible(true);
    await new Promise((resolve) => setTimeout(resolve, 250));

    let revealDom = null;
    const barWc = getAliveWebContents(revealBarView);
    if (barWc) {
      for (let attempt = 0; attempt < 10; attempt += 1) {
        try {
          revealDom = await barWc.executeJavaScript(
            `(() => {
              const exitBtn = document.getElementById('btn-reveal-exit');
              const modeLabel = document.getElementById('reveal-mode-label');
              const sidePanelBtn = document.getElementById('btn-reveal-side-panel');
              return {
                hasExitBtn: Boolean(exitBtn),
                hasModeLabel: Boolean(modeLabel),
                modeText: modeLabel ? modeLabel.textContent : '',
                sidePanelAriaPressed: sidePanelBtn ? sidePanelBtn.getAttribute('aria-pressed') : null,
              };
            })()`
          );
          if (revealDom && revealDom.hasExitBtn && revealDom.hasModeLabel && revealDom.modeText) {
            break;
          }
        } catch {
          // ロード完了前の再試行
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }

    const activeBoundsDuringFs =
      activeFsTab && activeFsTab.view && getAliveWebContents(activeFsTab.view)
        ? activeFsTab.view.getBounds()
        : null;
    const duringFsState = {
      windowFullscreenActive,
      isOsFullScreen: mainWindow && !mainWindow.isDestroyed() ? mainWindow.isFullScreen() : null,
      activeViewY: activeBoundsDuringFs ? activeBoundsDuringFs.y : null,
      fullscreenRevealVisible,
      sidePanelVisible: buildShellState().sidePanelVisible,
      revealDom,
    };

    exitAllFullscreen();
    await new Promise((resolve) => setTimeout(resolve, 100));

    const activeBoundsAfterExit =
      activeFsTab && activeFsTab.view && getAliveWebContents(activeFsTab.view)
        ? activeFsTab.view.getBounds()
        : null;
    const afterExitState = {
      windowFullscreenActive,
      fullscreenRevealVisible,
      activeViewY: activeBoundsAfterExit ? activeBoundsAfterExit.y : null,
      sidePanelVisible: buildShellState().sidePanelVisible,
    };

    report.windowFullscreenDetails = {
      initialFullScreenable,
      initialSidePanelVisible,
      duringFsState,
      afterExitState,
    };
    report.windowFullscreenVerified = Boolean(
      initialFullScreenable === false &&
        initialSidePanelVisible === true &&
        duringFsState.windowFullscreenActive === true &&
        duringFsState.isOsFullScreen === false &&
        duringFsState.activeViewY === 0 &&
        duringFsState.fullscreenRevealVisible === true &&
        duringFsState.sidePanelVisible === false &&
        duringFsState.revealDom &&
        duringFsState.revealDom.hasExitBtn &&
        duringFsState.revealDom.hasModeLabel &&
        duringFsState.revealDom.modeText === 'ウィンドウ全画面中' &&
        duringFsState.revealDom.sidePanelAriaPressed === 'false' &&
        afterExitState.windowFullscreenActive === false &&
        afterExitState.fullscreenRevealVisible === false &&
        afterExitState.sidePanelVisible === true &&
        typeof afterExitState.activeViewY === 'number' &&
        afterExitState.activeViewY > 0
    );
    if (!report.windowFullscreenVerified) {
      report.errors.push(
        `Windowフルスクリーン検証に失敗しました: ${JSON.stringify(report.windowFullscreenDetails)}`
      );
    }

    // 6. 複数タブ開閉＋通常ウィンドウクローズ検証
    const extraTab1 = createTab(INTERNAL_HOME_URL, { activate: true });
    createTab(INTERNAL_HOME_URL, { activate: true });
    await new Promise((resolve) => setTimeout(resolve, 300));
    if (extraTab1) {
      closeTab(extraTab1.id);
      await new Promise((resolve) => setTimeout(resolve, 200));
    }

    let windowClosedCleanly = false;
    if (mainWindow && !mainWindow.isDestroyed()) {
      const targetWindow = mainWindow;
      const closedPromise = new Promise((resolve) => {
        targetWindow.once('closed', () => resolve(true));
        setTimeout(() => resolve(false), 8000).unref();
      });
      targetWindow.close();
      const closedInTime = await closedPromise;
      await new Promise((resolve) => setTimeout(resolve, 250));
      windowClosedCleanly = Boolean(closedInTime && mainWindow === null);
    }

    if (smokeUncaughtErrors.length > 0) {
      for (const uncaughtMsg of smokeUncaughtErrors) {
        report.errors.push(uncaughtMsg);
      }
    }
    report.cleanWindowClose = Boolean(windowClosedCleanly && smokeUncaughtErrors.length === 0);
    if (!report.cleanWindowClose && smokeUncaughtErrors.length === 0) {
      report.errors.push('通常ウィンドウクローズ時の終了検証に失敗しました。');
    }

    if (
      report.extensionLoaded &&
      report.shellRendered &&
      report.homeRendered &&
      report.sidePanelRendered &&
      report.windowFullscreenVerified &&
      report.renderMode === RENDER_MODE_LOCAL_GPU &&
      report.hardwareAccelerationDisabled === false &&
      report.cleanWindowClose &&
      report.errors.length === 0
    ) {
      report.status = 'SMOKE_TEST_OK';
    }
  } catch (err) {
    report.errors.push(err.message);
  }

  const serialized = JSON.stringify(report, null, 2);
  if (reportPath) {
    fs.mkdirSync(path.dirname(reportPath), { recursive: true });
    fs.writeFileSync(reportPath, serialized, 'utf-8');
  }
  console.log(serialized);

  // window-all-closed → app.quit() による自然終了を実行し、残留時のみフォールバック終了する
  smokeReportWritten = true;
  const exitCode = report.status === 'SMOKE_TEST_OK' ? 0 : 1;
  process.exitCode = exitCode;
  console.log(
    `[Smoke] 自然終了へ移行します (windowAllClosed=${smokeWindowAllClosed}, exitCode=${exitCode})`
  );
  app.quit();
  setTimeout(() => {
    console.warn(`[Smoke] 3秒以内に自然終了しなかったためフォールバック終了します (exitCode=${exitCode})`);
    app.exit(exitCode);
  }, 3000).unref();
}

/** 二重起動時は既存ウィンドウを前面化して引数URLを新規タブで開く */
app.on('second-instance', (_event, commandLine) => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
  for (const url of extractLaunchUrls(commandLine)) {
    createTab(url, { activate: true });
  }
});

app.whenReady().then(async () => {
  // 1. Castlabs Widevine CDM 初期化
  await initializeWidevine();

  // 2. VOD サイトの Electron UA ブロックを回避するため標準 Chrome UA を設定
  const cleanUa = buildCleanChromeUserAgent(session.defaultSession.getUserAgent());
  session.defaultSession.setUserAgent(cleanUa);

  // 3. 初回起動時または再起動同期マーカーがある場合は Chrome 側から NCOverlay 設定を引き継ぐ
  const userDataDir = app.getPath('userData');
  const syncMarkerPath = path.join(userDataDir, '.sync-chrome-settings-pending');
  const ncoStorageDir = path.join(userDataDir, 'Local Extension Settings', NCOVERLAY_EXTENSION_ID);
  if (
    !isSmokeTest &&
    !isSmokeRelaunchTest &&
    (fs.existsSync(syncMarkerPath) || !fs.existsSync(ncoStorageDir))
  ) {
    try {
      syncChromeExtensionSettings(userDataDir);
      if (fs.existsSync(syncMarkerPath)) fs.unlinkSync(syncMarkerPath);
    } catch {
      // 引き継ぎ失敗時は新規状態で起動を継続
    }
  }

  // 4. NCOverlay ランタイム展開と互換シム注入
  loadedExtensionInfo = prepareRuntimeExtension({
    appRoot: APP_ROOT,
    userDataDir,
    autoSyncChrome:
      !isSmokeTest &&
      !isSmokeRelaunchTest &&
      Boolean(configStore.getAll().autoSyncChromeExtension),
    forceSync: false,
  });

  // 5. electron-chrome-extensions ブリッジ初期化
  try {
    chromeExtensions = new ElectronChromeExtensions({
      session: session.defaultSession,
      createTab: async (details) => {
        if (isShuttingDown()) {
          throw new Error('ウィンドウ終了中のためタブを作成できません。');
        }
        const tab = createTab(details && details.url ? details.url : INTERNAL_HOME_URL, {
          activate: details ? details.active !== false : true,
        });
        const wc = tab ? getAliveWebContents(tab.view) : null;
        if (!tab || !wc || !mainWindow || mainWindow.isDestroyed()) {
          throw new Error('タブの作成に失敗しました。');
        }
        return [wc, mainWindow];
      },
      selectTab: (tabWc) => {
        if (isShuttingDown()) return;
        const targetWcId = safeGetWebContentsId(tabWc);
        if (targetWcId === null) return;
        const found = tabs.find((item) => item.webContentsId === targetWcId);
        if (found && activeTabId !== found.id) {
          switchTab(found.id, { notifyExtension: false });
        }
      },
      removeTab: (tabWc) => {
        if (isShuttingDown()) return;
        const targetWcId = safeGetWebContentsId(tabWc);
        if (targetWcId === null) return;
        const found = tabs.find((item) => item.webContentsId === targetWcId);
        if (!found) return;
        let wcDestroyed = false;
        try {
          wcDestroyed = Boolean(
            tabWc && typeof tabWc.isDestroyed === 'function' && tabWc.isDestroyed()
          );
        } catch {
          wcDestroyed = true;
        }
        closeTab(found.id, { fromExtension: true, webContentsDestroyed: wcDestroyed });
      },
      createWindow: async (details) => {
        if (isShuttingDown()) {
          throw new Error('ウィンドウ終了中のためウィンドウを作成できません。');
        }
        const firstUrl =
          details && Array.isArray(details.url)
            ? details.url[0]
            : details && details.url
            ? details.url
            : INTERNAL_HOME_URL;
        const tab = createTab(firstUrl, { activate: true });
        if (!tab || !mainWindow || mainWindow.isDestroyed()) {
          throw new Error('ウィンドウ内タブの作成に失敗しました。');
        }
        return mainWindow;
      },
    });
  } catch (err) {
    console.warn('[ComeTheater] 拡張ブリッジ初期化警告:', err.message);
  }

  // 6. NCOverlay 拡張機能を内蔵 Chromium へ直接ロード
  try {
    const ext = await session.defaultSession.extensions.loadExtension(loadedExtensionInfo.path, {
      allowFileAccess: true,
    });
    loadedExtensionInfo.version = ext.version || loadedExtensionInfo.version;
  } catch (err) {
    console.error('[ComeTheater] NCOverlay ロードエラー:', err);
  }

  // 7. IPC 登録とメインウィンドウ起動
  registerIpcHandlers();
  createMainWindow(isSmokeTest || isSmokeRelaunchTest ? [] : extractLaunchUrls(process.argv));

  if (isSmokeRelaunchTest) {
    const reportPath = parseSmokeReportPath(process.argv);
    const extraArgs = reportPath
      ? ['--smoke-test', '--smoke-report', reportPath]
      : ['--smoke-test'];
    setTimeout(() => {
      relaunchApplication(extraArgs);
    }, 300);
  } else if (isSmokeTest) {
    await runSmokeTestSequence();
  } else if (configStore.getAll().autoCheckUpdates) {
    setTimeout(() => {
      runUpdateCheck({ allowAutoApply: true }).catch(() => {});
    }, 1500).unref();
  }
});

app.on('before-quit', () => {
  isQuitting = true;
  cleanupBeforeWindowClose();
});

app.on('will-quit', () => {
  if (badgeWatcherTimer) {
    clearInterval(badgeWatcherTimer);
    badgeWatcherTimer = null;
  }
  if (isSmokeTest) {
    console.log('[Smoke] will-quit イベントに到達しました（自然終了）。');
  }
});

app.on('window-all-closed', () => {
  if (isSmokeTest) {
    smokeWindowAllClosed = true;
    console.log('[Smoke] window-all-closed イベントを受信しました。');
    if (!smokeReportWritten) {
      return;
    }
  }
  app.quit();
});
