/**
 * Microsoft Store 配布用 MSIX（.appx）パッケージの検証・ビルドスクリプト
 * --dry-run / --check 指定時は実ビルドや npm test を行わず設定マージと必須タイルの検証のみ実行する
 */

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');
const PACKAGE_JSON_PATH = path.join(ROOT_DIR, 'package.json');
const BUILD_DIR = path.join(ROOT_DIR, 'build');
const APPX_ASSETS_DIR = path.join(BUILD_DIR, 'appx');
const STORE_CONFIG_PATH = path.join(BUILD_DIR, 'appx-store.config.json');
const EXAMPLE_CONFIG_PATH = path.join(BUILD_DIR, 'appx-store.config.example.json');
const EFFECTIVE_CONFIG_PATH = path.join(BUILD_DIR, '.appx-effective.json');

/** Microsoft Store 必須タイル定義（ファイル名と期待解像度） */
const REQUIRED_APPX_TILES = [
  { fileName: 'StoreLogo.png', width: 50, height: 50 },
  { fileName: 'Square44x44Logo.png', width: 44, height: 44 },
  { fileName: 'Square44x44Logo.scale-200.png', width: 88, height: 88 },
  { fileName: 'Square150x150Logo.png', width: 150, height: 150 },
  { fileName: 'Square150x150Logo.scale-200.png', width: 300, height: 300 },
  { fileName: 'Wide310x150Logo.png', width: 310, height: 150 },
  { fileName: 'Wide310x150Logo.scale-200.png', width: 620, height: 300 },
];

/** MSIX マージ設定の appx セクション必須キー */
const REQUIRED_APPX_KEYS = [
  'identityName',
  'publisher',
  'publisherDisplayName',
  'applicationId',
  'displayName',
  'backgroundColor',
];

/** PNG シグネチャ（先頭 8 バイト） */
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * PNG ファイルのヘッダ（IHDR）を読み取り幅・高さを返す
 * @param {string} filePath PNG ファイルパス
 * @returns {{ width: number, height: number, sizeBytes: number }} 検証済みサイズ情報
 */
function readPngDimensions(filePath) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`必須ストアタイルが見つかりません: ${path.relative(ROOT_DIR, filePath)}`);
  }
  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size < 24) {
    throw new Error(`ストアタイルが空または破損しています: ${path.relative(ROOT_DIR, filePath)}`);
  }

  const fd = fs.openSync(filePath, 'r');
  const header = Buffer.alloc(24);
  try {
    const bytesRead = fs.readSync(fd, header, 0, 24, 0);
    if (bytesRead < 24) {
      throw new Error(`PNG ヘッダを読み取れません: ${path.relative(ROOT_DIR, filePath)}`);
    }
  } finally {
    fs.closeSync(fd);
  }

  if (!header.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error(`有効な PNG 形式ではありません: ${path.relative(ROOT_DIR, filePath)}`);
  }
  if (header.subarray(12, 16).toString('ascii') !== 'IHDR') {
    throw new Error(`PNG IHDR チャンクが見つかりません: ${path.relative(ROOT_DIR, filePath)}`);
  }

  return {
    width: header.readUInt32BE(16),
    height: header.readUInt32BE(20),
    sizeBytes: stat.size,
  };
}

/**
 * build/appx 配下の必須タイル 7 枚の存在・非空・解像度を検証する
 * @returns {Array<{ fileName: string, width: number, height: number, sizeBytes: number }>} 検証結果一覧
 */
function validateRequiredTiles() {
  const results = [];
  for (const spec of REQUIRED_APPX_TILES) {
    const fullPath = path.join(APPX_ASSETS_DIR, spec.fileName);
    const actual = readPngDimensions(fullPath);
    if (actual.width !== spec.width || actual.height !== spec.height) {
      throw new Error(
        `タイルの解像度が仕様と一致しません (${spec.fileName}: 期待 ${spec.width}x${spec.height}, 実際 ${actual.width}x${actual.height})`
      );
    }
    results.push({
      fileName: spec.fileName,
      width: actual.width,
      height: actual.height,
      sizeBytes: actual.sizeBytes,
    });
  }
  return results;
}

/**
 * package.json の build 設定と Appx ストア設定をマージして有効設定を構築する
 * @param {object} appxConfig 読み込んだ Appx ストア設定オブジェクト
 * @returns {object} electron-builder 用のマージ済み設定オブジェクト
 */
function buildEffectiveAppxConfig(appxConfig) {
  const pkg = JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, 'utf-8'));
  const baseBuild = pkg && pkg.build && typeof pkg.build === 'object' ? pkg.build : {};

  return {
    ...JSON.parse(JSON.stringify(baseBuild)),
    afterPack: './scripts/after-pack.cjs',
    directories: {
      ...(baseBuild.directories || {}),
      output: (baseBuild.directories && baseBuild.directories.output) || 'release',
      buildResources: 'build',
    },
    win: {
      ...(baseBuild.win || {}),
      target: ['appx'],
    },
    appx: {
      ...appxConfig,
    },
  };
}

/**
 * マージ済み Appx 設定の必須キーとプレースホルダー残留を検証する
 * @param {object} mergedConfig マージ済み設定オブジェクト
 * @param {object} [options] 検証オプション
 * @param {boolean} [options.allowPlaceholders] プレースホルダー（REPLACE_WITH_）を許容するか
 * @returns {string[]} プレースホルダーが残っているキー一覧
 */
function validateMergedAppxConfig(mergedConfig, { allowPlaceholders = false } = {}) {
  const appx = mergedConfig && mergedConfig.appx;
  if (!appx || typeof appx !== 'object') {
    throw new Error('マージ後の設定に appx セクションが存在しません。');
  }

  for (const key of REQUIRED_APPX_KEYS) {
    const val = appx[key];
    if (typeof val !== 'string' || !val.trim()) {
      throw new Error(`appx 設定の必須キーが未設定または空です: ${key}`);
    }
  }

  if (!/^CN=\S+/.test(appx.publisher.trim())) {
    throw new Error(
      'appx 設定の publisher は "CN=..." の形式（例: CN=XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX）で指定してください。'
    );
  }

  const placeholderKeys = [];
  for (const [key, val] of Object.entries(appx)) {
    if (typeof val === 'string' && val.includes('REPLACE_WITH_')) {
      placeholderKeys.push(key);
    }
  }

  if (!allowPlaceholders && placeholderKeys.length > 0) {
    throw new Error(
      `build/appx-store.config.json に未置換のプレースホルダー（REPLACE_WITH_）が残っています: ${placeholderKeys.join(', ')}`
    );
  }

  return placeholderKeys;
}

/**
 * 指定コマンドを同期実行し、失敗時は例外を送出する
 * @param {string} command 実行コマンド
 * @param {Record<string, string>} [extraEnv] 追加環境変数
 */
function runStep(command, extraEnv = {}) {
  console.log(`\n[MSIX Build] 実行中: ${command}`);
  const result = spawnSync(command, {
    cwd: ROOT_DIR,
    shell: true,
    stdio: 'inherit',
    env: {
      ...process.env,
      ...extraEnv,
    },
  });
  if (result.status !== 0) {
    throw new Error(`コマンドが失敗しました (ExitCode: ${result.status}): ${command}`);
  }
}

/**
 * メイン処理
 */
function main() {
  const args = process.argv.slice(2);
  const isDryRun = args.includes('--dry-run') || args.includes('--check');

  if (isDryRun) {
    console.log('[MSIX DryRun] 必須ストアタイルとマージ設定の事前検証を開始します...');
    const tileSummary = validateRequiredTiles();

    const hasRealConfig = fs.existsSync(STORE_CONFIG_PATH);
    const configSourcePath = hasRealConfig ? STORE_CONFIG_PATH : EXAMPLE_CONFIG_PATH;
    if (!fs.existsSync(configSourcePath)) {
      throw new Error(
        `Appx 設定ファイルが見つかりません: ${path.relative(ROOT_DIR, configSourcePath)}`
      );
    }

    const appxConfig = JSON.parse(fs.readFileSync(configSourcePath, 'utf-8'));
    const mergedConfig = buildEffectiveAppxConfig(appxConfig);
    const placeholderKeys = validateMergedAppxConfig(mergedConfig, { allowPlaceholders: true });

    const report = {
      status: 'DRY_RUN_OK',
      configSource: path.relative(ROOT_DIR, configSourcePath),
      hasProductionStoreConfig: hasRealConfig,
      placeholderKeysRemaining: placeholderKeys,
      validatedTiles: tileSummary,
      mergedBuildPreview: {
        appId: mergedConfig.appId,
        productName: mergedConfig.productName,
        afterPack: mergedConfig.afterPack,
        directories: mergedConfig.directories,
        win: mergedConfig.win,
        appx: mergedConfig.appx,
      },
    };

    console.log('[MSIX DryRun] 検証完了:');
    console.log(JSON.stringify(report, null, 2));
    if (placeholderKeys.length > 0) {
      console.log(
        `\n[MSIX DryRun] 補足: 本番ビルド前に build/appx-store.config.json を作成し、次のプレースホルダーを Partner Center の値へ置換してください: ${placeholderKeys.join(', ')}`
      );
    }
    return;
  }

  // 通常ビルド実行フロー
  if (!fs.existsSync(STORE_CONFIG_PATH)) {
    throw new Error(
      'build/appx-store.config.json が見つかりません。build/appx-store.config.example.json をコピーして Partner Center の値を設定してください。'
    );
  }

  const appxConfig = JSON.parse(fs.readFileSync(STORE_CONFIG_PATH, 'utf-8'));
  const mergedConfig = buildEffectiveAppxConfig(appxConfig);
  validateMergedAppxConfig(mergedConfig, { allowPlaceholders: false });
  validateRequiredTiles();

  runStep('npm test');

  fs.mkdirSync(BUILD_DIR, { recursive: true });
  fs.writeFileSync(EFFECTIVE_CONFIG_PATH, JSON.stringify(mergedConfig, null, 2), 'utf-8');

  try {
    runStep('npx electron-builder --win appx --config build/.appx-effective.json', {
      CSC_IDENTITY_AUTO_DISCOVERY: 'false',
    });
  } finally {
    if (fs.existsSync(EFFECTIVE_CONFIG_PATH)) {
      try {
        fs.unlinkSync(EFFECTIVE_CONFIG_PATH);
      } catch {
        // 一時ファイル削除エラーは無視
      }
    }
  }

  console.log('\n[MSIX Build] MSIX（.appx）パッケージのビルドが完了しました。');
}

try {
  main();
} catch (err) {
  console.error(`\n[MSIX Error] ${err.message}`);
  process.exit(1);
}
