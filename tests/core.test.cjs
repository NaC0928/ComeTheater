/**
 * 単体版 コメシアター（ComeTheater）のロジック・セキュリティ・UI規約・外部ブラウザ非依存テスト
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { describe, it } = require('node:test');

const {
  APP_NAME,
  APP_PRODUCT_NAME,
  APP_VERSION,
  NCOVERLAY_EXTENSION_ID,
  DEFAULT_SUPPORT_URL,
  INTERNAL_HOME_URL,
  RENDER_MODE_RDP_SOFTWARE,
  RENDER_MODE_LOCAL_GPU,
  WINDOW_PRESETS,
  SUPPORTED_SERVICES,
  findServiceByUrl,
  validateNavigationUrl,
  normalizeAddressInput,
  buildCleanChromeUserAgent,
  ConfigStore,
} = require('../electron/config-store.cjs');
const { getCommandLineSwitches, RDP_DISABLED_FEATURES } = require('../electron/rdp-flags.cjs');
const {
  SHIM_FILE_NAME,
  prepareRuntimeExtension,
  syncChromeExtensionSettings,
} = require('../electron/ncoverlay-loader.cjs');
const {
  PORTABLE_ENV_KEYS,
  RELAUNCH_STRIP_ENV_KEYS,
  buildRelaunchEnv,
  buildRuntimeHandoffArgs,
  resolveRelaunchTarget,
} = require('../electron/relaunch-helper.cjs');
const {
  NCO_RELEASES_API_URL,
  CASTLABS_RELEASES_API_URL,
  SKIP_HANDOFF_ENV_KEY,
  validateDownloadUrl,
  parseSemver,
  compareSemver,
  selectLatestNcoRelease,
  selectLatestCastlabsRelease,
  parseShasums256,
  validateZipEntries,
  preserveExtensionKeyInManifest,
  downloadResponseBodyToFile,
  isWindowsStoreRuntime,
  shouldHandoffToRuntime,
  checkForUpdates,
  downloadAndApplyChromiumUpdate,
} = require('../electron/updater.cjs');

const ROOT_DIR = path.resolve(__dirname, '..');

describe('設定・URL検証・User-Agent整形', () => {
  it('安全なURLとNCOverlay固定IDのみ許可し、不正URL・他拡張IDを拒否する', () => {
    assert.equal(validateNavigationUrl('https://abema.tv/'), 'https://abema.tv/');
    assert.equal(validateNavigationUrl(INTERNAL_HOME_URL), INTERNAL_HOME_URL);
    assert.equal(
      validateNavigationUrl(`chrome-extension://${NCOVERLAY_EXTENSION_ID}/player.html`),
      `chrome-extension://${NCOVERLAY_EXTENSION_ID}/player.html`
    );
    assert.throws(() =>
      validateNavigationUrl('chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/evil.html')
    );
    assert.throws(() => validateNavigationUrl('javascript:alert(1)'));
    assert.throws(() => validateNavigationUrl('file:///C:/Windows/System32/cmd.exe'));
    assert.throws(() => validateNavigationUrl(''));
  });

  it('アドレスバー入力のURL・ドメイン・検索語句変換が正しく動作する', () => {
    assert.equal(normalizeAddressInput(''), INTERNAL_HOME_URL);
    assert.equal(normalizeAddressInput('tver.jp'), 'https://tver.jp/');
    assert.equal(
      normalizeAddressInput('アニメ 2026'),
      'https://www.google.com/search?q=%E3%82%A2%E3%83%8B%E3%83%A1%202026'
    );
  });

  it('アプリ基本情報がコメシアターへ更新され、Electron/アプリ固有用トークンを除去した標準 Chrome UA を生成する', () => {
    assert.equal(APP_NAME, 'コメシアター');
    assert.equal(APP_PRODUCT_NAME, 'ComeTheater');
    assert.equal(APP_VERSION, '2.2.0');

    const raw =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) ComeTheater/2.2.0 cometheater/2.2.0 NCOverlayBrowser/2.0.0 Chrome/150.0.0.0 Electron/45.5.0 Safari/537.36';
    const clean = buildCleanChromeUserAgent(raw);
    assert.ok(!clean.includes('Electron/'));
    assert.ok(!clean.includes('ComeTheater/'));
    assert.ok(!clean.includes('cometheater/'));
    assert.ok(!clean.includes('NCOverlayBrowser/'));
    assert.ok(clean.includes('Chrome/150.0.0.0'));
  });

  it('設定とブックマークがディスクに永続化される', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nco-cfg-test-'));
    try {
      const store = new ConfigStore(tmpDir);
      assert.equal(store.getAll().renderMode, RENDER_MODE_LOCAL_GPU);
      assert.equal(store.getAll().videoFullscreenInWindow, true);
      assert.equal(store.getAll().autoCheckUpdates, true);
      assert.equal(store.getAll().autoUpdateNcoOverlay, true);
      assert.equal(store.getAll().autoUpdateChromium, true);
      assert.equal(SUPPORTED_SERVICES.length, 15);
      assert.deepEqual(WINDOW_PRESETS['3840x2160'], { width: 3840, height: 2160 });

      store.update({
        renderMode: RENDER_MODE_RDP_SOFTWARE,
        defaultWindowPreset: '3840x2160',
        hideSupportLink: true,
        videoFullscreenInWindow: false,
        autoCheckUpdates: false,
        autoUpdateNcoOverlay: false,
        autoUpdateChromium: false,
      });
      const bm = store.addBookmark('テスト動画', 'https://tver.jp/');

      const reloaded = new ConfigStore(tmpDir);
      assert.equal(reloaded.getAll().renderMode, RENDER_MODE_RDP_SOFTWARE);
      assert.equal(reloaded.getAll().defaultWindowPreset, '3840x2160');
      assert.equal(reloaded.getAll().hideSupportLink, true);
      assert.equal(reloaded.getAll().videoFullscreenInWindow, false);
      assert.equal(reloaded.getAll().autoCheckUpdates, false);
      assert.equal(reloaded.getAll().autoUpdateNcoOverlay, false);
      assert.equal(reloaded.getAll().autoUpdateChromium, false);
      assert.equal(reloaded.getAll().bookmarks.length, 1);
      assert.equal(reloaded.removeBookmark(bm.id), true);
      assert.equal(reloaded.getAll().bookmarks.length, 0);

      // ピン留め切替と最近視聴履歴の永続化検証
      const pinRes = reloaded.togglePinnedService('netflix');
      assert.equal(pinRes.pinned, true);
      assert.ok(pinRes.pinnedServiceIds.includes('netflix'));
      const unpinRes = reloaded.togglePinnedService('netflix');
      assert.equal(unpinRes.pinned, false);
      assert.ok(!unpinRes.pinnedServiceIds.includes('netflix'));

      reloaded.recordRecentService('abema');
      reloaded.recordRecentService('danime');
      assert.deepEqual(reloaded.getAll().recentServiceIds.slice(0, 2), ['danime', 'abema']);
      assert.equal(findServiceByUrl('https://animestore.docomo.ne.jp/animestore/ci_pc?workId=1')?.id, 'danime');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('全15サービスのアイコンPNG・カバー画像PNGとブランドアプリアイコンが存在する', () => {
    const rootAppIcon = path.join(ROOT_DIR, 'assets', 'app-icon.png');
    const rootAppIco = path.join(ROOT_DIR, 'assets', 'app-icon.ico');
    const uiBrandIcon = path.join(ROOT_DIR, 'ui', 'assets', 'brand', 'app-icon.png');
    assert.ok(fs.existsSync(rootAppIcon), 'assets/app-icon.png が見つかりません');
    assert.ok(fs.existsSync(rootAppIco), 'assets/app-icon.ico が見つかりません');
    assert.ok(fs.existsSync(uiBrandIcon), 'ui/assets/brand/app-icon.png が見つかりません');
    assert.ok(fs.statSync(rootAppIcon).size > 500, 'assets/app-icon.png が空または極小です');

    // Windows ICO ヘッダ検証（reserved=0, type=1, 7解像度収録）
    const icoBuf = fs.readFileSync(rootAppIco);
    assert.ok(icoBuf.length >= 6 + 16 * 7, 'assets/app-icon.ico のサイズが不足しています');
    assert.equal(icoBuf.readUInt16LE(0), 0, 'ICO reserved フィールドが 0 ではありません');
    assert.equal(icoBuf.readUInt16LE(2), 1, 'ICO type フィールドが 1（ICON）ではありません');
    assert.equal(icoBuf.readUInt16LE(4), 7, 'assets/app-icon.ico に 7 解像度が収録されていません');

    // package.json の win.icon と VMP 保護設定を検証
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf-8'));
    assert.equal(pkg.build.win.icon, 'assets/app-icon.ico');
    assert.equal(pkg.build.win.signAndEditExecutable, false);
    assert.ok(fs.statSync(uiBrandIcon).size > 500, 'ui/assets/brand/app-icon.png が空または極小です');

    for (const svc of SUPPORTED_SERVICES) {
      const iconFull = path.join(ROOT_DIR, 'ui', svc.iconPath.replace(/^\.\//, ''));
      const coverFull = path.join(ROOT_DIR, 'ui', svc.coverPath.replace(/^\.\//, ''));
      assert.ok(fs.existsSync(iconFull), `アイコンが見つかりません: ${svc.iconPath}`);
      assert.ok(fs.existsSync(coverFull), `カバー画像が見つかりません: ${svc.coverPath}`);
      assert.ok(fs.statSync(iconFull).size > 500, `アイコンが空または極小です: ${svc.iconPath}`);
      assert.ok(fs.statSync(coverFull).size > 1000, `カバー画像が空または極小です: ${svc.coverPath}`);
    }
  });

  it('LICENSE / THIRD_PARTY_LICENSES.txt とアセット生成スクリプトが規約を満たす', () => {
    const licensePath = path.join(ROOT_DIR, 'LICENSE');
    const thirdPartyPath = path.join(ROOT_DIR, 'THIRD_PARTY_LICENSES.txt');
    const assetScriptPath = path.join(ROOT_DIR, 'scripts', 'generate-service-assets.py');

    assert.ok(fs.existsSync(licensePath), 'LICENSE が見つかりません');
    assert.ok(fs.existsSync(thirdPartyPath), 'THIRD_PARTY_LICENSES.txt が見つかりません');
    const licenseText = fs.readFileSync(licensePath, 'utf-8');
    const thirdPartyText = fs.readFileSync(thirdPartyPath, 'utf-8');
    const assetScriptText = fs.readFileSync(assetScriptPath, 'utf-8');

    assert.ok(licenseText.includes('MIT License'));
    assert.ok(licenseText.includes('Copyright (c) 2026 ComeTheater'));
    assert.ok(thirdPartyText.includes('NCOverlay'));
    assert.ok(thirdPartyText.includes('electron-chrome-extensions'));
    assert.ok(thirdPartyText.includes('MIT License'));

    assert.ok(assetScriptText.includes('generate_brand_app_icon'));
    assert.ok(assetScriptText.includes('_normalize_icon_tile'));
    assert.ok(assetScriptText.includes('_generate_cover_image'));
  });
});

describe('RDP黒画面回避フラグ構築', () => {
  it('rdp_software モード時にGPU無効・オーバーレイ無効・スロットリング防止スイッチが含まれる', () => {
    const switches = getCommandLineSwitches({
      renderMode: RENDER_MODE_RDP_SOFTWARE,
      preventBackgroundThrottling: true,
    });
    const names = switches.map((s) => s.name);
    assert.ok(names.includes('disable-gpu'));
    assert.ok(names.includes('disable-gpu-compositing'));
    assert.ok(names.includes('disable-accelerated-video-decode'));
    assert.ok(names.includes('autoplay-policy'));
    assert.ok(names.includes('disable-background-timer-throttling'));
    const disabledFeat = switches.find((s) => s.name === 'disable-features');
    assert.ok(disabledFeat);
    for (const feat of RDP_DISABLED_FEATURES) {
      assert.ok(disabledFeat.value.includes(feat));
    }
  });

  it('local_gpu モード時はGPU無効化スイッチが付与されない', () => {
    const switches = getCommandLineSwitches({
      renderMode: RENDER_MODE_LOCAL_GPU,
      preventBackgroundThrottling: false,
    });
    const names = switches.map((s) => s.name);
    assert.ok(!names.includes('disable-gpu'));
    assert.ok(!names.includes('disable-background-timer-throttling'));
  });
});

describe('NCOverlay展開・互換シム注入・Chrome設定同期', () => {
  it('_metadata を除外してコピーし、electron-shim.js を冪等注入する', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nco-ext-test-'));
    try {
      const fakeAppRoot = path.join(tmpDir, 'app');
      const fakeBundled = path.join(fakeAppRoot, 'vendor', 'ncoverlay');
      fs.mkdirSync(path.join(fakeBundled, '_metadata'), { recursive: true });
      fs.writeFileSync(path.join(fakeBundled, '_metadata', 'verified_contents.json'), '{}');
      fs.writeFileSync(path.join(fakeBundled, 'manifest.json'), JSON.stringify({ version: '3.40.11' }));
      fs.writeFileSync(path.join(fakeBundled, 'background.js'), 'console.log("bg");');
      fs.writeFileSync(path.join(fakeBundled, 'sidepanel.html'), '<html><head></head><body></body></html>');

      const userDataDir = path.join(tmpDir, 'userdata');
      const info = prepareRuntimeExtension({
        appRoot: fakeAppRoot,
        userDataDir,
        autoSyncChrome: false,
      });

      assert.equal(info.metadataExcluded, true);
      assert.equal(info.shimInjected, true);
      assert.ok(fs.existsSync(path.join(info.path, SHIM_FILE_NAME)));

      const bg1 = fs.readFileSync(path.join(info.path, 'background.js'), 'utf-8');
      assert.equal((bg1.match(/electron-shim\.js/g) || []).length, 1);

      // 2回目実行でも二重注入されないことを確認
      prepareRuntimeExtension({ appRoot: fakeAppRoot, userDataDir, autoSyncChrome: false });
      const bg2 = fs.readFileSync(path.join(info.path, 'background.js'), 'utf-8');
      assert.equal((bg2.match(/electron-shim\.js/g) || []).length, 1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('Chrome のサブプロファイル（Profile 1）からも LOCK を除外して設定を取り込める', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nco-sync-test-'));
    try {
      const chromeDir = path.join(tmpDir, 'chrome');
      const extDir = path.join(chromeDir, 'Profile 1', 'Extensions', NCOVERLAY_EXTENSION_ID, '3.40.11_0');
      fs.mkdirSync(extDir, { recursive: true });
      fs.writeFileSync(path.join(extDir, 'manifest.json'), JSON.stringify({ version: '3.40.11' }));
      fs.writeFileSync(path.join(extDir, 'background.js'), '// bg');

      const settingsDir = path.join(chromeDir, 'Profile 1', 'Local Extension Settings', NCOVERLAY_EXTENSION_ID);
      fs.mkdirSync(settingsDir, { recursive: true });
      fs.writeFileSync(path.join(settingsDir, '000001.ldb'), 'test-data');
      fs.writeFileSync(path.join(settingsDir, 'LOCK'), '');

      const userDataDir = path.join(tmpDir, 'userdata');
      const res = syncChromeExtensionSettings(userDataDir, chromeDir, NCOVERLAY_EXTENSION_ID);
      assert.equal(res.synced, true);
      assert.equal(res.copiedFiles, 1);
      const dstDir = path.join(userDataDir, 'Local Extension Settings', NCOVERLAY_EXTENSION_ID);
      assert.ok(fs.existsSync(path.join(dstDir, '000001.ldb')));
      assert.ok(!fs.existsSync(path.join(dstDir, 'LOCK')));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('同梱 vendor/ncoverlay に必須ファイルが揃い _metadata が含まれていない', () => {
    const vendorDir = path.join(ROOT_DIR, 'vendor', 'ncoverlay');
    assert.ok(fs.existsSync(path.join(vendorDir, 'manifest.json')));
    assert.ok(fs.existsSync(path.join(vendorDir, 'background.js')));
    assert.ok(fs.existsSync(path.join(vendorDir, 'sidepanel.html')));
    assert.ok(fs.existsSync(path.join(vendorDir, 'player.html')));
    assert.ok(!fs.existsSync(path.join(vendorDir, '_metadata')));
  });
});

describe('外部ブラウザ非依存および UI デザイン規約監査', () => {
  it('electron/ および ui/ に msedge.exe / chrome.exe / shell.openExternal への依存が存在しない', () => {
    const targets = ['electron', 'ui'];
    for (const dirName of targets) {
      const fullDir = path.join(ROOT_DIR, dirName);
      for (const entry of fs.readdirSync(fullDir, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const text = fs.readFileSync(path.join(fullDir, entry.name), 'utf-8');
        assert.ok(!/msedge\.exe/i.test(text), `${dirName}/${entry.name} に msedge.exe 参照があります`);
        assert.ok(!/chrome\.exe/i.test(text), `${dirName}/${entry.name} に chrome.exe 参照があります`);
        assert.ok(!/openExternal/.test(text), `${dirName}/${entry.name} に shell.openExternal 参照があります`);
      }
    }
  });

  it('ui/ に絵文字・グラデーション・寒色・tokens.css以外の生HEX直書きが存在しない', () => {
    const uiDir = path.join(ROOT_DIR, 'ui');
    const emojiRe = /[\u{1F300}-\u{1FAFF}\u2600-\u27BF\u2300-\u23FF]/u;
    const forbiddenWords = ['linear-gradient', 'radial-gradient', 'shadow-lg', 'indigo', 'violet', 'purple', 'cyan', 'sky', 'box-shadow'];

    for (const entry of fs.readdirSync(uiDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const fileName = entry.name;
      const content = fs.readFileSync(path.join(uiDir, fileName), 'utf-8');
      assert.equal(emojiRe.test(content), false, `${fileName} に絵文字が混入しています`);
      for (const word of forbiddenWords) {
        assert.ok(!content.toLowerCase().includes(word), `${fileName} に禁止語 ${word} があります`);
      }
      if (fileName.endsWith('.css') && fileName !== 'tokens.css') {
        const hexMatches = content.match(/#[0-9a-fA-F]{3,8}\b/g);
        assert.equal(hexMatches, null, `${fileName} に生HEX直書きがあります: ${hexMatches}`);
        assert.ok(!content.includes('--primitive-'), `${fileName} に --primitive- 直接参照があります`);
      }
    }

    const homeHtml = fs.readFileSync(path.join(uiDir, 'home.html'), 'utf-8');
    assert.equal(
      homeHtml.includes('外部ブラウザ不要の単体アプリとして動作しています'),
      false,
      'ui/home.html に削除対象の下部文言が残っています'
    );
    assert.equal(
      homeHtml.includes('NCオーバーレイ専用ブラウザ'),
      false,
      'ui/home.html に旧アプリ名表記が残っています'
    );
    assert.ok(homeHtml.includes('ローカルGPU高画質モード（標準）'));
    assert.ok(homeHtml.includes('黒画面回避モード'));
    assert.ok(homeHtml.includes('画面共有時に黒画面になる際はこのモードにしてください'));
    assert.equal(homeHtml.includes('btn-hide-support'), false);
    assert.ok(homeHtml.includes(DEFAULT_SUPPORT_URL));
    assert.ok(homeHtml.includes('chk-show-support'));
    assert.ok(homeHtml.includes('data-preset="3840x2160"'));
    assert.equal(homeHtml.includes('RDP視聴・環境設定'), false);
    assert.ok(homeHtml.includes('chk-video-fullscreen-in-window'));
    assert.ok(homeHtml.includes('btn-toggle-window-fullscreen'));
    assert.ok(homeHtml.includes('credits-block'));
    assert.ok(homeHtml.includes('id="panel-updates"'));
    assert.ok(homeHtml.includes('id="btn-check-updates"'));
    assert.ok(homeHtml.includes('id="chk-auto-check-updates"'));
    assert.ok(homeHtml.includes('id="chk-auto-update-nco"'));
    assert.ok(homeHtml.includes('id="chk-auto-update-chromium"'));
    assert.ok(homeHtml.includes('Chrome <span class="mono-value" id="update-chromium-current">'));
    // 初期トップ画面では設定・ブックマークビューが非表示分離されていること
    assert.match(homeHtml, /id="view-settings"[^>]*hidden/);
    assert.match(homeHtml, /id="view-bookmarks"[^>]*hidden/);

    const shellHtml = fs.readFileSync(path.join(uiDir, 'shell.html'), 'utf-8');
    assert.ok(shellHtml.includes('btn-window-fullscreen'));
    assert.equal(shellHtml.includes('shell-render-text'), false);
    assert.equal(shellHtml.includes('shell-session-text'), false);

    assert.ok(fs.existsSync(path.join(uiDir, 'reveal-bar.html')));
    assert.ok(fs.existsSync(path.join(uiDir, 'reveal-bar.css')));
    assert.ok(fs.existsSync(path.join(uiDir, 'reveal-bar.js')));
  });
});

describe('メインプロセス終了時ライフサイクル保護の回帰テスト', () => {
  it('electron/main.cjs に危険な .view.webContents 直接参照が存在せず、終了保護ヘルパーが実装されている', () => {
    const mainSource = fs.readFileSync(path.join(ROOT_DIR, 'electron', 'main.cjs'), 'utf-8');
    const smokeExeSource = fs.readFileSync(
      path.join(ROOT_DIR, 'scripts', 'smoke-exe.cjs'),
      'utf-8'
    );

    assert.equal(
      /\.view\.webContents\.id\b/.test(mainSource),
      false,
      'electron/main.cjs に危険な .view.webContents.id 参照が残っています'
    );
    assert.equal(
      /\.view\.webContents\b/.test(mainSource),
      false,
      'electron/main.cjs に getAliveWebContents を経由しない .view.webContents 参照が残っています'
    );
    assert.equal(
      /\b(mainWindow|sidePanelView|revealBarView)\.webContents\b/.test(mainSource),
      false,
      'electron/main.cjs に getAliveWebContents を経由しない生 .webContents 参照が残っています'
    );

    assert.ok(mainSource.includes('function isShuttingDown('));
    assert.ok(mainSource.includes('function getAliveWebContents('));
    assert.ok(mainSource.includes('function safeGetWebContentsId('));
    assert.ok(mainSource.includes('function cleanupBeforeWindowClose('));
    assert.ok(mainSource.includes('function relaunchApplication('));
    assert.ok(mainSource.includes('buildRuntimeHandoffArgs(process.argv, APP_ROOT)'));
    assert.equal(mainSource.includes('COMETHEATER_PORTABLE_SOURCE'), false);
    assert.ok(mainSource.includes('releaseSingleInstanceLock'));
    assert.equal(mainSource.includes('app.relaunch();'), false, '生の app.relaunch(); が残っています');
    assert.ok(mainSource.includes('cleanWindowClose'));
    assert.ok(mainSource.includes("mainWindow.on('close', cleanupBeforeWindowClose)"));
    assert.ok(mainSource.includes("app.on('before-quit'"));
    assert.ok(smokeExeSource.includes('cleanWindowClose'));
    assert.ok(smokeExeSource.includes('windowFullscreenVerified'));
    assert.ok(smokeExeSource.includes('Uncaught Exception'));
  });
});

describe('ポータブル実行ファイル再起動ヘルパー', () => {
  it('buildRelaunchEnv は PORTABLE_EXECUTABLE_* と COMETHEATER_SKIP_RUNTIME_HANDOFF 環境変数を除外したコピーを返す', () => {
    const baseEnv = {
      PATH: 'C:\\Windows\\System32',
      PORTABLE_EXECUTABLE_FILE: 'C:\\Tools\\ComeTheater.exe',
      PORTABLE_EXECUTABLE_DIR: 'C:\\Tools',
      PORTABLE_EXECUTABLE_APP_FILENAME: 'ComeTheater.exe',
      COMETHEATER_SKIP_RUNTIME_HANDOFF: '1',
      NCO_CUSTOM_FLAG: 'keep',
    };
    const cleaned = buildRelaunchEnv(baseEnv);
    for (const key of PORTABLE_ENV_KEYS) {
      assert.equal(Object.prototype.hasOwnProperty.call(cleaned, key), false);
    }
    for (const key of RELAUNCH_STRIP_ENV_KEYS) {
      assert.equal(Object.prototype.hasOwnProperty.call(cleaned, key), false);
    }
    assert.equal(Object.prototype.hasOwnProperty.call(cleaned, SKIP_HANDOFF_ENV_KEY), false);
    assert.equal(cleaned.PATH, baseEnv.PATH);
    assert.equal(cleaned.NCO_CUSTOM_FLAG, 'keep');
    assert.equal(baseEnv.PORTABLE_EXECUTABLE_FILE, 'C:\\Tools\\ComeTheater.exe');
  });

  it('resolveRelaunchTarget は実在する preferredRuntimeExePath をポータブル実行ファイルより優先する', () => {
    const runtimeExe = 'C:\\Users\\test\\AppData\\Roaming\\cometheater\\runtime-chromium\\46.0.0\\runtime\\electron.exe';
    const portablePath = 'C:\\Apps\\ComeTheater.exe';
    const target = resolveRelaunchTarget({
      env: { PORTABLE_EXECUTABLE_FILE: portablePath },
      execPath: portablePath,
      argv: [portablePath, '.'],
      extraArgs: ['--smoke-test'],
      preferredRuntimeExePath: ` ${runtimeExe} `,
      fileExists: (p) => p === runtimeExe || p === portablePath,
    });
    assert.equal(target.mode, 'runtime');
    assert.equal(target.execPath, runtimeExe);
    assert.deepEqual(target.args, ['--smoke-test']);
    assert.equal(target.cwd, path.dirname(runtimeExe));
  });

  it('resolveRelaunchTarget は実在する PORTABLE_EXECUTABLE_FILE を最優先して portable モードを返す', () => {
    const portablePath = 'C:\\Apps\\ComeTheater.exe';
    const target = resolveRelaunchTarget({
      env: { PORTABLE_EXECUTABLE_FILE: `  ${portablePath}  ` },
      execPath: 'C:\\Users\\test\\AppData\\Local\\Temp\\abc\\ComeTheater.exe',
      argv: ['C:\\Users\\test\\AppData\\Local\\Temp\\abc\\ComeTheater.exe', '--smoke-relaunch-test'],
      extraArgs: ['--smoke-test', '--smoke-report', 'C:\\tmp\\report.json'],
      fileExists: (p) => p === portablePath,
    });
    assert.equal(target.mode, 'portable');
    assert.equal(target.execPath, portablePath);
    assert.deepEqual(target.args, ['--smoke-test', '--smoke-report', 'C:\\tmp\\report.json']);
    assert.equal(target.cwd, path.dirname(portablePath));
  });

  it('resolveRelaunchTarget は非ポータブル時に --smoke-* 引数を除外しつつ開発起動引数を維持する', () => {
    const execPath = 'C:\\dev\\electron.exe';
    const targetNoExtra = resolveRelaunchTarget({
      env: {},
      execPath,
      argv: [execPath, '.', '--enable-logging'],
      extraArgs: [],
      fileExists: () => false,
    });
    assert.equal(targetNoExtra.mode, 'relaunch');
    assert.equal(targetNoExtra.execPath, execPath);
    assert.deepEqual(targetNoExtra.args, ['.', '--enable-logging']);

    const targetWithExtra = resolveRelaunchTarget({
      env: { PORTABLE_EXECUTABLE_FILE: 'C:\\missing\\ComeTheater.exe' },
      execPath,
      argv: [
        execPath,
        '.',
        '--smoke-relaunch-test',
        '--smoke-report',
        'C:\\tmp\\old.json',
        '--smoke-test',
        '--custom-arg',
      ],
      extraArgs: ['--smoke-test', '--smoke-report', 'C:\\tmp\\next.json'],
      fileExists: () => false,
    });
    assert.equal(targetWithExtra.mode, 'relaunch');
    assert.equal(targetWithExtra.execPath, execPath);
    assert.deepEqual(targetWithExtra.args, [
      '.',
      '--custom-arg',
      '--smoke-test',
      '--smoke-report',
      'C:\\tmp\\next.json',
    ]);
  });

  it('buildRuntimeHandoffArgs は . やアプリルートパスを除外し安全なフラグと URL のみを残す', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nco-handoff-args-'));
    const prevCwd = process.cwd();
    try {
      const fakeAppDir = path.join(tmpDir, 'my-app');
      fs.mkdirSync(fakeAppDir, { recursive: true });
      fs.writeFileSync(path.join(fakeAppDir, 'package.json'), '{"name":"dummy"}');

      assert.deepEqual(
        buildRuntimeHandoffArgs(
          ['electron.exe', '.', 'https://tver.jp/', '--flag', '--user-data-dir=foo'],
          ROOT_DIR
        ),
        ['https://tver.jp/', '--flag', '--user-data-dir=foo']
      );

      process.chdir(tmpDir);
      assert.deepEqual(
        buildRuntimeHandoffArgs(
          [
            'electron.exe',
            ROOT_DIR,
            './my-app',
            'C:\\unknown\\dir',
            'http://localhost:8080/',
            'chrome-extension://abcdefghijklmnop/sidepanel.html',
            '--enable-logging',
          ],
          ROOT_DIR
        ),
        [
          'http://localhost:8080/',
          'chrome-extension://abcdefghijklmnop/sidepanel.html',
          '--enable-logging',
        ]
      );
    } finally {
      process.chdir(prevCwd);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('起動時アップデータ純粋ロジック・セキュリティ検証', () => {
  it('parseSemver と compareSemver が接頭辞 v とサフィックスを適切に正規化・比較する', () => {
    assert.deepEqual(parseSemver('v45.5.0+wvcus'), [45, 5, 0]);
    assert.deepEqual(parseSemver('V3.40.11'), [3, 40, 11]);
    assert.deepEqual(parseSemver('46.0.1-alpha.1'), [46, 0, 1]);
    assert.equal(compareSemver('v46.0.0+wvcus', '45.5.0'), 1);
    assert.equal(compareSemver('v45.5.0+wvcus', '45.5.0'), 0);
    assert.equal(compareSemver('3.40.10', 'v3.40.11'), -1);
  });

  it('validateDownloadUrl が GitHub 公式 HTTPS ホストのみを許可する', () => {
    assert.equal(
      validateDownloadUrl('https://github.com/castlabs/electron-releases/releases/download/v45.5.0+wvcus/electron-v45.5.0+wvcus-win32-x64.zip'),
      'https://github.com/castlabs/electron-releases/releases/download/v45.5.0+wvcus/electron-v45.5.0+wvcus-win32-x64.zip'
    );
    assert.equal(
      validateDownloadUrl('https://objects.githubusercontent.com/github-production-release-asset/test.zip'),
      'https://objects.githubusercontent.com/github-production-release-asset/test.zip'
    );
    assert.throws(() => validateDownloadUrl('http://github.com/test.zip'));
    assert.throws(() => validateDownloadUrl('https://evil.example.com/test.zip'));
    assert.throws(() => validateDownloadUrl('https://github.com.evil.com/test.zip'));
    assert.throws(() => validateDownloadUrl(''));
  });

  it('selectLatestNcoRelease が chrome.zip アセット有無と更新判定を正しく返す', () => {
    const validRelease = {
      tag_name: 'v3.41.0',
      html_url: 'https://github.com/Midra429/NCOverlay/releases/tag/v3.41.0',
      assets: [
        {
          name: 'NCOverlay-3.41.0-firefox.zip',
          size: 1000,
          browser_download_url: 'https://github.com/Midra429/NCOverlay/releases/download/v3.41.0/NCOverlay-3.41.0-firefox.zip',
        },
        {
          name: 'NCOverlay-3.41.0-chrome.zip',
          size: 2048,
          browser_download_url: 'https://github.com/Midra429/NCOverlay/releases/download/v3.41.0/NCOverlay-3.41.0-chrome.zip',
        },
      ],
    };

    const available = selectLatestNcoRelease(validRelease, '3.40.11');
    assert.equal(available.status, 'available');
    assert.equal(available.hasUpdate, true);
    assert.equal(available.latestVersion, '3.41.0');
    assert.equal(available.assetName, 'NCOverlay-3.41.0-chrome.zip');

    const upToDate = selectLatestNcoRelease(validRelease, '3.41.0');
    assert.equal(upToDate.status, 'up_to_date');
    assert.equal(upToDate.hasUpdate, false);

    const missingAsset = selectLatestNcoRelease({ tag_name: 'v3.41.0', assets: [] }, '3.40.11');
    assert.equal(missingAsset.status, 'error');
    assert.equal(missingAsset.hasUpdate, false);
    assert.ok(missingAsset.error);
  });

  it('selectLatestCastlabsRelease が安定版 +wvcus かつ SHASUMS256 完備の最大版を選択する', () => {
    const releases = [
      {
        tag_name: 'v47.0.0+wvcus',
        draft: false,
        prerelease: true,
        assets: [
          { name: 'electron-v47.0.0+wvcus-win32-x64.zip', size: 10, browser_download_url: 'https://github.com/castlabs/electron-releases/releases/download/v47.0.0+wvcus/electron-v47.0.0+wvcus-win32-x64.zip' },
          { name: 'SHASUMS256.txt', size: 10, browser_download_url: 'https://github.com/castlabs/electron-releases/releases/download/v47.0.0+wvcus/SHASUMS256.txt' },
        ],
      },
      {
        tag_name: 'v46.1.0',
        draft: false,
        prerelease: false,
        assets: [
          { name: 'electron-v46.1.0-win32-x64.zip', size: 10, browser_download_url: 'https://github.com/castlabs/electron-releases/releases/download/v46.1.0/electron-v46.1.0-win32-x64.zip' },
          { name: 'SHASUMS256.txt', size: 10, browser_download_url: 'https://github.com/castlabs/electron-releases/releases/download/v46.1.0/SHASUMS256.txt' },
        ],
      },
      {
        tag_name: 'v46.0.2+wvcus',
        draft: false,
        prerelease: false,
        assets: [
          { name: 'electron-v46.0.2+wvcus-win32-x64.zip', size: 100000, browser_download_url: 'https://github.com/castlabs/electron-releases/releases/download/v46.0.2+wvcus/electron-v46.0.2+wvcus-win32-x64.zip' },
          { name: 'SHASUMS256.txt', size: 500, browser_download_url: 'https://github.com/castlabs/electron-releases/releases/download/v46.0.2+wvcus/SHASUMS256.txt' },
        ],
      },
    ];

    const selected = selectLatestCastlabsRelease(releases, '45.5.0');
    assert.equal(selected.status, 'available');
    assert.equal(selected.hasUpdate, true);
    assert.equal(selected.latestVersion, '46.0.2');
    assert.equal(selected.tagName, 'v46.0.2+wvcus');
    assert.ok(selected.shasumsUrl.endsWith('/SHASUMS256.txt'));
  });

  it('parseShasums256 が対象ファイル名の SHA-256 ハッシュを抽出し、不在時は null を返す', () => {
    const hashA = 'a'.repeat(64);
    const hashB = 'B'.repeat(64);
    const text = [
      `${hashA}  electron-v46.0.2+wvcus-linux-x64.zip`,
      `${hashB} *electron-v46.0.2+wvcus-win32-x64.zip`,
    ].join('\n');

    assert.equal(
      parseShasums256(text, 'electron-v46.0.2+wvcus-win32-x64.zip'),
      'b'.repeat(64)
    );
    assert.equal(parseShasums256(text, 'missing.zip'), null);
  });

  it('validateZipEntries が正常パスを通し、Zip Slip や絶対パスを拒否する', () => {
    assert.doesNotThrow(() =>
      validateZipEntries(['manifest.json', 'locales/ja/messages.json', 'resources/app.asar'])
    );
    assert.throws(() => validateZipEntries(['../evil.txt']));
    assert.throws(() => validateZipEntries(['sub\\..\\evil.txt']));
    assert.throws(() => validateZipEntries(['/etc/passwd']));
    assert.throws(() => validateZipEntries(['\\Windows\\System32\\cmd.exe']));
    assert.throws(() => validateZipEntries(['C:\\evil.txt']));
    assert.throws(() => validateZipEntries(['evil\0.txt']));
  });

  it('preserveExtensionKeyInManifest が欠落時のみ同梱版 key を引き継ぐ', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nco-key-test-'));
    try {
      const bundledDir = path.join(tmpDir, 'bundled');
      const targetNoKeyDir = path.join(tmpDir, 'target-no-key');
      const targetHasKeyDir = path.join(tmpDir, 'target-has-key');
      fs.mkdirSync(bundledDir, { recursive: true });
      fs.mkdirSync(targetNoKeyDir, { recursive: true });
      fs.mkdirSync(targetHasKeyDir, { recursive: true });

      fs.writeFileSync(
        path.join(bundledDir, 'manifest.json'),
        JSON.stringify({ version: '3.40.11', key: 'BUNDLED_PUBLIC_KEY' })
      );
      fs.writeFileSync(
        path.join(targetNoKeyDir, 'manifest.json'),
        JSON.stringify({ version: '3.41.0' })
      );
      fs.writeFileSync(
        path.join(targetHasKeyDir, 'manifest.json'),
        JSON.stringify({ version: '3.41.0', key: 'EXISTING_KEY' })
      );

      assert.equal(preserveExtensionKeyInManifest(targetNoKeyDir, bundledDir), true);
      const restored = JSON.parse(
        fs.readFileSync(path.join(targetNoKeyDir, 'manifest.json'), 'utf-8')
      );
      assert.equal(restored.key, 'BUNDLED_PUBLIC_KEY');

      assert.equal(preserveExtensionKeyInManifest(targetHasKeyDir, bundledDir), false);
      const kept = JSON.parse(
        fs.readFileSync(path.join(targetHasKeyDir, 'manifest.json'), 'utf-8')
      );
      assert.equal(kept.key, 'EXISTING_KEY');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('shouldHandoffToRuntime がバージョン・クラッシュ回数・抑止フラグ・実体存在に応じて正しく判定する', () => {
    const manifest = {
      version: '46.0.0',
      exePath: 'C:\\runtime\\electron.exe',
      appPackageJsonPath: 'C:\\runtime\\resources\\app\\package.json',
      consecutiveCrashCount: 0,
    };
    const allExists = () => true;

    assert.equal(
      shouldHandoffToRuntime({
        activeManifest: manifest,
        currentElectronVersion: '45.5.0',
        env: {},
        fileExists: allExists,
      }),
      true
    );
    assert.equal(
      shouldHandoffToRuntime({
        activeManifest: manifest,
        currentElectronVersion: '46.0.0',
        env: {},
        fileExists: allExists,
      }),
      false
    );
    assert.equal(
      shouldHandoffToRuntime({
        activeManifest: { ...manifest, consecutiveCrashCount: 2 },
        currentElectronVersion: '45.5.0',
        env: {},
        fileExists: allExists,
      }),
      false
    );
    assert.equal(
      shouldHandoffToRuntime({
        activeManifest: manifest,
        currentElectronVersion: '45.5.0',
        env: { [SKIP_HANDOFF_ENV_KEY]: '1' },
        fileExists: allExists,
      }),
      false
    );
    assert.equal(
      shouldHandoffToRuntime({
        activeManifest: manifest,
        currentElectronVersion: '45.5.0',
        isSmokeTest: true,
        fileExists: allExists,
      }),
      false
    );
    assert.equal(
      shouldHandoffToRuntime({
        activeManifest: manifest,
        currentElectronVersion: '45.5.0',
        env: {},
        fileExists: () => false,
      }),
      false
    );
    assert.equal(
      shouldHandoffToRuntime({
        activeManifest: manifest,
        currentElectronVersion: '45.5.0',
        env: {},
        isWindowsStore: true,
        fileExists: allExists,
      }),
      false
    );
  });

  it('isWindowsStoreRuntime が windowsStore プロパティ有無を正しく判定する', () => {
    assert.equal(isWindowsStoreRuntime({ windowsStore: true }), true);
    assert.equal(isWindowsStoreRuntime({}), false);
    assert.equal(isWindowsStoreRuntime(null), false);
  });

  it('checkForUpdates は isWindowsStore=true のとき Castlabs API に接続せず managed_by_store を返す', async () => {
    const originalFetch = globalThis.fetch;
    const requestedUrls = [];
    globalThis.fetch = async (url) => {
      const targetUrl = String(url);
      requestedUrls.push(targetUrl);
      if (targetUrl === CASTLABS_RELEASES_API_URL) {
        throw new Error('Microsoft Store 版では Castlabs API を呼び出してはいけません');
      }
      if (targetUrl === NCO_RELEASES_API_URL) {
        return new Response(
          JSON.stringify({
            tag_name: 'v3.40.11',
            html_url: 'https://github.com/Midra429/NCOverlay/releases/tag/v3.40.11',
            assets: [
              {
                name: 'NCOverlay-3.40.11-chrome.zip',
                size: 4096,
                browser_download_url:
                  'https://github.com/Midra429/NCOverlay/releases/download/v3.40.11/NCOverlay-3.40.11-chrome.zip',
              },
            ],
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }
        );
      }
      throw new Error(`想定外の fetch URL です: ${targetUrl}`);
    };

    try {
      const result = await checkForUpdates({
        currentNcoVersion: '3.40.11',
        currentElectronVersion: '45.5.0',
        currentChromiumVersion: '156.0.0.0',
        isWindowsStore: true,
      });

      assert.equal(requestedUrls.includes(CASTLABS_RELEASES_API_URL), false);
      assert.equal(requestedUrls.includes(NCO_RELEASES_API_URL), true);
      assert.equal(result.ncoverlay.status, 'up_to_date');
      assert.equal(result.chromium.component, 'chromium');
      assert.equal(result.chromium.status, 'managed_by_store');
      assert.equal(result.chromium.currentVersion, '45.5.0');
      assert.equal(result.chromium.currentChromiumVersion, '156.0.0.0');
      assert.equal(result.chromium.hasUpdate, false);
      assert.equal(result.chromium.downloadUrl, null);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('downloadAndApplyChromiumUpdate は process.windowsStore=true のときエラーを送出してブロックする', async () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(process, 'windowsStore');
    Object.defineProperty(process, 'windowsStore', {
      value: true,
      configurable: true,
      writable: true,
      enumerable: true,
    });

    try {
      await assert.rejects(
        () =>
          downloadAndApplyChromiumUpdate({
            releaseInfo: {
              latestVersion: '46.0.0',
              downloadUrl:
                'https://github.com/castlabs/electron-releases/releases/download/v46.0.0+wvcus/electron-v46.0.0+wvcus-win32-x64.zip',
              shasumsUrl:
                'https://github.com/castlabs/electron-releases/releases/download/v46.0.0+wvcus/SHASUMS256.txt',
              assetName: 'electron-v46.0.0+wvcus-win32-x64.zip',
            },
            appRoot: ROOT_DIR,
            userDataDir: os.tmpdir(),
          }),
        /Microsoft Store 版では内蔵 Chromium の個別更新はストア経由で管理されるため実行できません/
      );
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(process, 'windowsStore', originalDescriptor);
      } else {
        delete process.windowsStore;
      }
    }
  });

  it('downloadResponseBodyToFile はヘッダー受信後のボディ読込ハングを AbortSignal で中断し部分ファイルを削除する', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nco-body-hang-'));
    const destPath = path.join(tmpDir, 'partial.zip');
    const serverSockets = new Set();
    const server = http.createServer((_req, res) => {
      // ステータスヘッダーと一部データのみ送信し、ボディを完了させず保持する
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': '2048',
      });
      res.flushHeaders();
      res.write(Buffer.from('partial-body-chunk'));
    });
    server.on('connection', (socket) => {
      serverSockets.add(socket);
      socket.once('close', () => serverSockets.delete(socket));
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const localUrl = `http://127.0.0.1:${address.port}/hang.zip`;

    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort(new Error('ボディ読込がタイムアウトしました'));
    }, 150);

    try {
      const response = await fetch(localUrl, { signal: controller.signal });
      await assert.rejects(
        () =>
          downloadResponseBodyToFile(response, destPath, {
            maxBytes: 4096,
            signal: controller.signal,
          }),
        /タイムアウト|abort/i
      );
      assert.equal(fs.existsSync(destPath), false, '中断後の部分ファイルが削除されていません');
    } finally {
      clearTimeout(timer);
      for (const socket of serverSockets) {
        socket.destroy();
      }
      if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
      }
      await new Promise((resolve) => server.close(resolve));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
