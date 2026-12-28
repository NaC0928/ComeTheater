/**
 * コメシアター（ComeTheater）起動時自動アップデート＆セキュリティ検証モジュール
 * Castlabs Electron (内蔵 Chromium + Widevine) と NCOverlay の最新安定版を安全に確認・検証・適用する
 */

const { spawn, spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  copyExtensionClean,
  injectElectronShim,
  readManifestVersion,
  validateExtensionDir,
} = require('./ncoverlay-loader.cjs');
const { buildRelaunchEnv } = require('./relaunch-helper.cjs');

/** GitHub Releases API エンドポイント定数 */
const NCO_RELEASES_API_URL = 'https://api.github.com/repos/Midra429/NCOverlay/releases/latest';
const CASTLABS_RELEASES_API_URL =
  'https://api.github.com/repos/castlabs/electron-releases/releases?per_page=15';

/** ダウンロードおよびリダイレクト先として許可する GitHub 公式ホスト集合 */
const ALLOWED_DOWNLOAD_HOSTS = new Set([
  'api.github.com',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com',
]);

/** GitHub API リクエスト用 User-Agent */
const UPDATER_USER_AGENT = 'ComeTheater-Updater/2.2';

/** 子プロセス起動時にランタイムハンドオフを明示抑止する環境変数キー */
const SKIP_HANDOFF_ENV_KEY = 'COMETHEATER_SKIP_RUNTIME_HANDOFF';

/** 各ダウンロード上限サイズおよびタイムアウト定数 */
const NCO_MAX_DOWNLOAD_BYTES = 30 * 1024 * 1024;
const CHROMIUM_MAX_DOWNLOAD_BYTES = 350 * 1024 * 1024;
const RUNTIME_VERIFY_TIMEOUT_MS = 60000;

/** ランタイムバンドルへ複製するアプリ構成要素一覧 */
const APP_BUNDLE_ENTRIES = [
  'electron',
  'ui',
  'vendor',
  'assets',
  'node_modules',
  'package.json',
  'LICENSE',
  'THIRD_PARTY_LICENSES.txt',
  'README.md',
];

/**
 * ダウンロード・APIリクエスト先URLが HTTPS かつ許可済み GitHub 公式ホストであることを検証する
 * @param {string} rawUrl 検証対象URL
 * @returns {string} 正規化済みURL文字列
 */
function validateDownloadUrl(rawUrl) {
  const cleaned = String(rawUrl || '').trim();
  if (!cleaned) {
    throw new Error('アップデートURLが空です。');
  }
  if (/[\r\n\0]/.test(cleaned)) {
    throw new Error('アップデートURLに不正な制御文字が含まれています。');
  }

  let parsed;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new Error(`有効なアップデートURL形式ではありません: ${cleaned}`);
  }

  if (parsed.protocol.toLowerCase() !== 'https:') {
    throw new Error(`HTTPS 以外のアップデートURLは許可されていません: ${parsed.protocol}`);
  }

  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_DOWNLOAD_HOSTS.has(host)) {
    throw new Error(`許可されていないダウンロードホストです: ${host}`);
  }

  return parsed.toString();
}

/**
 * バージョン文字列を [major, minor, patch] の 3 要素整数配列へ正規化する
 * @param {string} rawVersion バージョン文字列（例: v45.5.0+wvcus / v3.40.11）
 * @returns {[number, number, number]} 3要素の整数配列
 */
function parseSemver(rawVersion) {
  const core = String(rawVersion || '')
    .trim()
    .replace(/^[vV]/, '')
    .split(/[+-]/)[0];

  const parts = core.split('.');
  const toNonNegativeInt = (token) => {
    const match = String(token || '').match(/^\d+/);
    if (!match) return 0;
    const parsed = Number.parseInt(match[0], 10);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
  };

  return [
    toNonNegativeInt(parts[0]),
    toNonNegativeInt(parts[1]),
    toNonNegativeInt(parts[2]),
  ];
}

/**
 * 2つのセマンティックバージョンを比較する
 * @param {string} verA 比較対象A
 * @param {string} verB 比較対象B
 * @returns {1|-1|0} A > B なら 1、A < B なら -1、同値なら 0
 */
function compareSemver(verA, verB) {
  const parsedA = parseSemver(verA);
  const parsedB = parseSemver(verB);
  for (let i = 0; i < 3; i += 1) {
    if (parsedA[i] > parsedB[i]) return 1;
    if (parsedA[i] < parsedB[i]) return -1;
  }
  return 0;
}

/**
 * NCOverlay の GitHub Releases API 応答から最新リリース情報を抽出する
 * @param {object} releaseJson GitHub Releases API (latest) の JSON 応答
 * @param {string} currentVersion 現在インストール済みの NCOverlay バージョン
 * @returns {object} NCOverlay リリース判定結果
 */
function selectLatestNcoRelease(releaseJson, currentVersion) {
  const safeCurrent = String(currentVersion || '').trim();
  const baseError = (message, latestVersion = null, releaseUrl = null) => ({
    component: 'ncoverlay',
    status: 'error',
    currentVersion: safeCurrent,
    latestVersion,
    hasUpdate: false,
    downloadUrl: null,
    shasumsUrl: null,
    assetName: null,
    assetSize: 0,
    releaseUrl,
    error: message,
  });

  if (!releaseJson || typeof releaseJson !== 'object') {
    return baseError('NCOverlay リリース応答の形式が不正です。');
  }

  const tagName = String(releaseJson.tag_name || '').trim();
  const releaseUrl = releaseJson.html_url ? String(releaseJson.html_url) : null;
  if (!tagName) {
    return baseError('NCOverlay リリースのバージョンタグが見つかりませんでした。', null, releaseUrl);
  }

  const latestVersion = parseSemver(tagName).join('.');
  const assets = Array.isArray(releaseJson.assets) ? releaseJson.assets : [];
  const chromeAsset = assets.find(
    (asset) => asset && typeof asset.name === 'string' && /-chrome\.zip$/i.test(asset.name)
  );

  if (!chromeAsset || !chromeAsset.browser_download_url) {
    return baseError(
      'NCOverlay の Chrome 拡張アセット（*-chrome.zip）が見つかりませんでした。',
      latestVersion,
      releaseUrl
    );
  }

  let downloadUrl;
  try {
    downloadUrl = validateDownloadUrl(chromeAsset.browser_download_url);
  } catch (err) {
    return baseError(err.message, latestVersion, releaseUrl);
  }

  const hasUpdate = compareSemver(latestVersion, safeCurrent) > 0;
  return {
    component: 'ncoverlay',
    status: hasUpdate ? 'available' : 'up_to_date',
    currentVersion: safeCurrent,
    latestVersion,
    hasUpdate,
    downloadUrl,
    shasumsUrl: null,
    assetName: String(chromeAsset.name),
    assetSize: Number(chromeAsset.size) || 0,
    releaseUrl,
    error: null,
  };
}

/**
 * Castlabs Electron のリリース配列から最新の +wvcus Windows x64 安定版を選択する
 * @param {object[]} releasesArray GitHub Releases API の一覧配列
 * @param {string} currentElectronVersion 現在の Electron バージョン
 * @returns {object} Chromium (Castlabs Electron) リリース判定結果
 */
function selectLatestCastlabsRelease(releasesArray, currentElectronVersion) {
  const safeCurrent = String(currentElectronVersion || '').trim();
  const baseError = (message) => ({
    component: 'chromium',
    status: 'error',
    currentVersion: safeCurrent,
    latestVersion: null,
    tagName: null,
    hasUpdate: false,
    downloadUrl: null,
    shasumsUrl: null,
    assetName: null,
    assetSize: 0,
    releaseUrl: null,
    error: message,
  });

  if (!Array.isArray(releasesArray)) {
    return baseError('Castlabs Electron リリース一覧の応答形式が不正です。');
  }

  const candidates = [];
  for (const rel of releasesArray) {
    if (!rel || typeof rel !== 'object') continue;
    if (rel.draft || rel.prerelease) continue;
    const tagName = String(rel.tag_name || '').trim();
    if (!/\+wvcus$/i.test(tagName)) continue;

    const assets = Array.isArray(rel.assets) ? rel.assets : [];
    const zipAsset = assets.find(
      (asset) =>
        asset &&
        typeof asset.name === 'string' &&
        /^electron-v.+-win32-x64\.zip$/i.test(asset.name)
    );
    const shasumsAsset = assets.find(
      (asset) =>
        asset &&
        typeof asset.name === 'string' &&
        /^SHASUMS256\.txt$/i.test(asset.name)
    );
    if (!zipAsset || !zipAsset.browser_download_url || !shasumsAsset || !shasumsAsset.browser_download_url) {
      continue;
    }

    try {
      const downloadUrl = validateDownloadUrl(zipAsset.browser_download_url);
      const shasumsUrl = validateDownloadUrl(shasumsAsset.browser_download_url);
      candidates.push({
        tagName,
        latestVersion: parseSemver(tagName).join('.'),
        downloadUrl,
        shasumsUrl,
        assetName: String(zipAsset.name),
        assetSize: Number(zipAsset.size) || 0,
        releaseUrl: rel.html_url ? String(rel.html_url) : null,
      });
    } catch {
      // 許可されていないURLを含むリリースはスキップする
    }
  }

  if (candidates.length === 0) {
    return baseError('有効な Castlabs Electron (+wvcus) 安定版リリースが見つかりませんでした。');
  }

  candidates.sort((a, b) => compareSemver(b.tagName, a.tagName));
  const best = candidates[0];
  const hasUpdate = compareSemver(best.latestVersion, safeCurrent) > 0;

  return {
    component: 'chromium',
    status: hasUpdate ? 'available' : 'up_to_date',
    currentVersion: safeCurrent,
    latestVersion: best.latestVersion,
    tagName: best.tagName,
    hasUpdate,
    downloadUrl: best.downloadUrl,
    shasumsUrl: best.shasumsUrl,
    assetName: best.assetName,
    assetSize: best.assetSize,
    releaseUrl: best.releaseUrl,
    error: null,
  };
}

/**
 * SHASUMS256.txt のテキストから対象ファイルに対応する SHA-256 ハッシュを抽出する
 * @param {string} shasumsText SHASUMS256.txt の内容
 * @param {string} targetFileName 検証対象ファイル名
 * @returns {string|null} 64桁小文字 hex 文字列（見つからない場合は null）
 */
function parseShasums256(shasumsText, targetFileName) {
  const target = String(targetFileName || '').trim();
  if (!target) return null;

  const lines = String(shasumsText || '').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = line.match(/^([0-9a-fA-F]{64})\s+\*?(.+)$/);
    if (!match) continue;
    const hashHex = match[1].toLowerCase();
    const fileToken = match[2].trim();
    const baseName = fileToken.split(/[\\/]/).pop();
    if (fileToken === target || baseName === target) {
      return hashHex;
    }
  }
  return null;
}

/**
 * ZIP エントリ一覧に Zip Slip・絶対パス・NUL 文字・ドライブレターが含まれないことを検証する
 * @param {string[]} entries ZIP 内エントリ名配列
 */
function validateZipEntries(entries) {
  if (!Array.isArray(entries)) {
    throw new Error('ZIP エントリ一覧が配列ではありません。');
  }

  for (const rawEntry of entries) {
    const entry = String(rawEntry || '').replace(/\r$/, '');
    if (!entry) continue;

    if (entry.includes('\0')) {
      throw new Error(`ZIP エントリに NUL 文字が含まれています: ${entry}`);
    }
    if (entry.startsWith('/') || entry.startsWith('\\')) {
      throw new Error(`ZIP エントリに先頭パス区切り文字が含まれています: ${entry}`);
    }
    if (/^[a-zA-Z]:/.test(entry)) {
      throw new Error(`ZIP エントリにドライブレターが含まれています: ${entry}`);
    }

    const segments = entry.split(/[\\/]/);
    if (segments.includes('..')) {
      throw new Error(`ZIP エントリに親ディレクトリ参照（..）が含まれています: ${entry}`);
    }
  }
}

/**
 * Windows 標準の tar.exe を使い、事前パス検証付きで ZIP ファイルを展開する
 * @param {string} zipPath 展開元 ZIP ファイルパス
 * @param {string} destDir 展開先ディレクトリパス
 */
function extractZipSafely(zipPath, destDir) {
  fs.mkdirSync(destDir, { recursive: true });

  const listResult = spawnSync('tar.exe', ['-tf', zipPath], {
    encoding: 'utf-8',
    shell: false,
    windowsHide: true,
  });
  if (listResult.error || listResult.status !== 0) {
    const detail = listResult.error ? listResult.error.message : (listResult.stderr || '').trim();
    throw new Error(`ZIP 一覧の取得に失敗しました: ${detail || `終了コード ${listResult.status}`}`);
  }

  const entries = String(listResult.stdout || '').split(/\r?\n/);
  validateZipEntries(entries);

  const extractResult = spawnSync('tar.exe', ['-xf', zipPath, '-C', destDir], {
    encoding: 'utf-8',
    shell: false,
    windowsHide: true,
  });
  if (extractResult.error || extractResult.status !== 0) {
    const detail = extractResult.error
      ? extractResult.error.message
      : (extractResult.stderr || '').trim();
    throw new Error(`ZIP の展開に失敗しました: ${detail || `終了コード ${extractResult.status}`}`);
  }
}

/**
 * 更新版拡張機能の manifest.json に key が欠落している場合、同梱版の固定 key を引き継ぐ
 * @param {string} targetExtDir 対象拡張ディレクトリ
 * @param {string} bundledExtDir 同梱拡張ディレクトリ
 * @returns {boolean} key を書き戻した場合 true
 */
function preserveExtensionKeyInManifest(targetExtDir, bundledExtDir) {
  const targetManifestPath = path.join(targetExtDir, 'manifest.json');
  const bundledManifestPath = path.join(bundledExtDir, 'manifest.json');
  if (!fs.existsSync(targetManifestPath) || !fs.existsSync(bundledManifestPath)) {
    return false;
  }

  const targetManifest = JSON.parse(fs.readFileSync(targetManifestPath, 'utf-8'));
  if (typeof targetManifest.key === 'string' && targetManifest.key.trim().length > 0) {
    return false;
  }

  const bundledManifest = JSON.parse(fs.readFileSync(bundledManifestPath, 'utf-8'));
  if (typeof bundledManifest.key !== 'string' || bundledManifest.key.trim().length === 0) {
    return false;
  }

  targetManifest.key = bundledManifest.key;
  fs.writeFileSync(targetManifestPath, JSON.stringify(targetManifest, null, 2), 'utf-8');
  return true;
}

/**
 * リダイレクト先を毎回ホワイトリスト検証しながら GET リクエストを実行する
 * signal 指定時は呼び出し元のタイマー/中断シグナルを直接 fetch へ引き継ぎ、
 * ヘッダー受信後のボディ読込まで含めて中断伝播を維持する
 * @param {string} url 初期URL
 * @param {object} [options] オプション
 * @param {number} [options.timeoutMs] タイムアウト（ミリ秒、signal 未指定時のみ有効）
 * @param {number} [options.maxRedirects] 最大リダイレクト回数
 * @param {string} [options.accept] Accept ヘッダー
 * @param {AbortSignal} [options.signal] 外部から引き継ぐ AbortSignal
 * @returns {Promise<Response>} 成功レスポンス
 */
async function fetchWithRedirectGuard(url, options = {}) {
  const {
    timeoutMs = 15000,
    maxRedirects = 5,
    accept,
    signal: externalSignal,
  } = options;

  let currentUrl = validateDownloadUrl(url);
  const ownController = externalSignal ? null : new AbortController();
  const requestSignal = externalSignal || ownController.signal;
  const timer = ownController
    ? setTimeout(() => {
        ownController.abort(new Error(`通信がタイムアウトしました (${timeoutMs}ms)`));
      }, timeoutMs)
    : null;

  try {
    for (let redirectCount = 0; redirectCount <= maxRedirects; redirectCount += 1) {
      const headers = {
        'User-Agent': UPDATER_USER_AGENT,
      };
      if (accept) {
        headers.Accept = accept;
      }

      const response = await fetch(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        headers,
        signal: requestSignal,
      });

      if (response.status >= 300 && response.status < 400) {
        // 未読ボディを破棄して接続リークを防ぐ
        try {
          await response.body?.cancel();
        } catch {
          // 無視
        }
        const location = response.headers.get('location');
        if (!location) {
          throw new Error(`リダイレクト応答に Location ヘッダーがありません (HTTP ${response.status})`);
        }
        if (redirectCount >= maxRedirects) {
          throw new Error(`リダイレクト回数が上限 (${maxRedirects}回) を超えました。`);
        }
        const resolved = new URL(location, currentUrl).toString();
        currentUrl = validateDownloadUrl(resolved);
        continue;
      }

      if (!response.ok) {
        throw new Error(`ダウンロード元からエラーが返されました (HTTP ${response.status})`);
      }

      return response;
    }

    throw new Error('リダイレクト処理が完了しませんでした。');
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

/**
 * ホワイトリスト＆タイムアウト検証付きで JSON を取得する
 * @param {string} url 取得URL
 * @param {number} [timeoutMs] タイムアウト（ミリ秒）
 * @returns {Promise<any>} パース済み JSON
 */
async function fetchJsonWithGuard(url, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`JSON取得がタイムアウトしました (${timeoutMs}ms)`));
  }, timeoutMs);
  try {
    const response = await fetchWithRedirectGuard(url, {
      timeoutMs,
      accept: 'application/vnd.github+json',
      signal: controller.signal,
    });
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * ホワイトリスト＆タイムアウト検証付きでテキストを取得する
 * @param {string} url 取得URL
 * @param {number} [timeoutMs] タイムアウト（ミリ秒）
 * @returns {Promise<string>} 取得テキスト
 */
async function fetchTextWithGuard(url, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`テキスト取得がタイムアウトしました (${timeoutMs}ms)`));
  }, timeoutMs);
  try {
    const response = await fetchWithRedirectGuard(url, {
      timeoutMs,
      accept: 'text/plain',
      signal: controller.signal,
    });
    return await response.text();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * AbortSignal から Error インスタンスの中断理由を生成する
 * @param {AbortSignal|undefined} signal 中断シグナル
 * @returns {Error} 中断エラー
 */
function toAbortError(signal) {
  const reason = signal ? signal.reason : undefined;
  if (reason instanceof Error) {
    return reason;
  }
  return new Error(reason ? String(reason) : 'ダウンロードが中断されました。');
}

/**
 * WriteStream を確実に破棄し、ファイルハンドル解放（close イベント）まで待機する
 * @param {import('fs').WriteStream|null} writeStream 破棄対象の書き込みストリーム
 * @returns {Promise<void>} 解放完了時に解決する Promise
 */
function destroyWriteStreamAndWait(writeStream) {
  if (!writeStream || writeStream.closed) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(fallbackTimer);
      writeStream.off('close', finish);
      writeStream.off('error', finish);
      resolve();
    };
    const fallbackTimer = setTimeout(finish, 300);
    if (typeof fallbackTimer.unref === 'function') {
      fallbackTimer.unref();
    }
    writeStream.once('close', finish);
    writeStream.once('error', finish);
    try {
      writeStream.destroy();
    } catch {
      finish();
    }
  });
}

/**
 * Fetch レスポンスボディをサイズ上限・SHA-256計算・中断時部分ファイル削除付きで保存する
 * @param {Response} response Fetch レスポンスオブジェクト
 * @param {string} destPath 保存先ファイルパス
 * @param {object} [options] オプション
 * @param {number} [options.maxBytes] 最大許容バイト数
 * @param {AbortSignal} [options.signal] 中断シグナル
 * @param {(percent: number) => void} [options.onProgress] 進捗コールバック（0〜100）
 * @returns {Promise<{ path: string, sizeBytes: number, sha256: string }>} ダウンロード結果
 */
async function downloadResponseBodyToFile(response, destPath, options = {}) {
  const {
    maxBytes = CHROMIUM_MAX_DOWNLOAD_BYTES,
    signal,
    onProgress,
  } = options;

  if (signal && signal.aborted) {
    throw toAbortError(signal);
  }

  const contentLengthHeader = response.headers.get('content-length');
  const totalBytes = contentLengthHeader ? Number.parseInt(contentLengthHeader, 10) : 0;
  if (Number.isFinite(totalBytes) && totalBytes > maxBytes) {
    throw new Error(
      `ダウンロードサイズが上限 (${maxBytes} bytes) を超えています (${totalBytes} bytes)`
    );
  }

  if (!response.body || typeof response.body.getReader !== 'function') {
    throw new Error('レスポンスストリームを読み取れませんでした。');
  }

  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const hash = crypto.createHash('sha256');
  let writeStream = fs.createWriteStream(destPath);
  const reader = response.body.getReader();

  const onAbort = () => {
    reader?.cancel().catch(() => {});
    writeStream?.destroy();
  };
  if (signal) {
    signal.addEventListener('abort', onAbort, { once: true });
  }

  let sizeBytes = 0;
  let lastPercent = -1;

  try {
    while (true) {
      if (signal && signal.aborted) {
        throw toAbortError(signal);
      }
      const { done, value } = await reader.read();
      if (signal && signal.aborted) {
        throw toAbortError(signal);
      }
      if (done) break;

      const chunk = Buffer.from(value);
      sizeBytes += chunk.length;
      if (sizeBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(`ダウンロードサイズが上限 (${maxBytes} bytes) を超過したため中断しました。`);
      }

      hash.update(chunk);
      if (!writeStream.write(chunk)) {
        await new Promise((resolve, reject) => {
          const cleanup = () => {
            writeStream.off('drain', onDrain);
            writeStream.off('error', onError);
            writeStream.off('close', onClose);
            if (signal) {
              signal.removeEventListener('abort', onSignalAbort);
            }
          };
          const onDrain = () => {
            cleanup();
            resolve();
          };
          const onError = (err) => {
            cleanup();
            reject(err);
          };
          const onClose = () => {
            cleanup();
            reject(
              signal && signal.aborted
                ? toAbortError(signal)
                : new Error('書き込みストリームが閉じられました。')
            );
          };
          const onSignalAbort = () => {
            cleanup();
            reject(toAbortError(signal));
          };
          writeStream.once('drain', onDrain);
          writeStream.once('error', onError);
          writeStream.once('close', onClose);
          if (signal) {
            if (signal.aborted) {
              onSignalAbort();
              return;
            }
            signal.addEventListener('abort', onSignalAbort, { once: true });
          }
        });
      }

      if (typeof onProgress === 'function' && totalBytes > 0) {
        const percent = Math.min(100, Math.round((sizeBytes / totalBytes) * 100));
        if (percent !== lastPercent) {
          lastPercent = percent;
          onProgress(percent);
        }
      }
    }

    if (signal && signal.aborted) {
      throw toAbortError(signal);
    }

    await new Promise((resolve, reject) => {
      const cleanup = () => {
        writeStream.off('finish', onFinish);
        writeStream.off('error', onError);
        writeStream.off('close', onClose);
        if (signal) {
          signal.removeEventListener('abort', onSignalAbort);
        }
      };
      const onFinish = () => {
        cleanup();
        resolve();
      };
      const onError = (err) => {
        cleanup();
        reject(err);
      };
      const onClose = () => {
        cleanup();
        reject(
          signal && signal.aborted
            ? toAbortError(signal)
            : new Error('書き込み完了前にストリームが閉じられました。')
        );
      };
      const onSignalAbort = () => {
        cleanup();
        reject(toAbortError(signal));
      };
      writeStream.once('finish', onFinish);
      writeStream.once('error', onError);
      writeStream.once('close', onClose);
      if (signal) {
        if (signal.aborted) {
          onSignalAbort();
          return;
        }
        signal.addEventListener('abort', onSignalAbort, { once: true });
      }
      writeStream.end();
    });
    writeStream = null;

    if (typeof onProgress === 'function' && lastPercent < 100) {
      onProgress(100);
    }

    return {
      path: destPath,
      sizeBytes,
      sha256: hash.digest('hex'),
    };
  } catch (err) {
    await reader.cancel().catch(() => {});
    await destroyWriteStreamAndWait(writeStream);
    writeStream = null;
    if (fs.existsSync(destPath)) {
      try {
        fs.unlinkSync(destPath);
      } catch {
        try {
          fs.rmSync(destPath, { force: true });
        } catch {
          // 無視
        }
      }
    }
    throw err;
  } finally {
    if (signal) {
      signal.removeEventListener('abort', onAbort);
    }
  }
}

/**
 * サイズ上限・SHA-256 ハッシュ計算・進捗通知付きでファイルをダウンロードする
 * @param {string} url ダウンロード元URL
 * @param {string} destPath 保存先ファイルパス
 * @param {object} [options] オプション
 * @param {number} [options.maxBytes] 最大許容バイト数
 * @param {number} [options.timeoutMs] タイムアウト（ミリ秒）
 * @param {(percent: number) => void} [options.onProgress] 進捗コールバック（0〜100）
 * @returns {Promise<{ path: string, sizeBytes: number, sha256: string }>} ダウンロード結果
 */
async function downloadFileWithGuard(url, destPath, options = {}) {
  const {
    maxBytes = CHROMIUM_MAX_DOWNLOAD_BYTES,
    timeoutMs = 120000,
    onProgress,
  } = options;

  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`ダウンロードがタイムアウトしました (${timeoutMs}ms)`));
  }, timeoutMs);

  try {
    const response = await fetchWithRedirectGuard(url, {
      timeoutMs,
      accept: 'application/octet-stream',
      signal: controller.signal,
    });
    return await downloadResponseBodyToFile(response, destPath, {
      maxBytes,
      signal: controller.signal,
      onProgress,
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 動的更新版 Chromium ランタイムのルートディレクトリを返す
 * @param {string} userDataDir Electron userData パス
 * @returns {string} ランタイムルートパス
 */
function getRuntimeRootDir(userDataDir) {
  return path.join(path.resolve(userDataDir), 'runtime-chromium');
}

/**
 * アクティブランタイム管理マニフェスト（active.json）のパスを返す
 * @param {string} userDataDir Electron userData パス
 * @returns {string} active.json パス
 */
function getActiveManifestPath(userDataDir) {
  return path.join(getRuntimeRootDir(userDataDir), 'active.json');
}

/**
 * active.json を読み込む（存在しない・破損時は null）
 * @param {string} userDataDir Electron userData パス
 * @returns {object|null} マニフェストオブジェクト
 */
function readActiveRuntimeManifest(userDataDir) {
  const manifestPath = getActiveManifestPath(userDataDir);
  if (!fs.existsSync(manifestPath)) {
    return null;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * active.json を一時ファイル経由でアトミック保存する
 * @param {string} userDataDir Electron userData パス
 * @param {object} manifest 保存するマニフェスト
 */
function writeActiveRuntimeManifest(userDataDir, manifest) {
  const runtimeRoot = getRuntimeRootDir(userDataDir);
  fs.mkdirSync(runtimeRoot, { recursive: true });
  const manifestPath = getActiveManifestPath(userDataDir);
  const tempPath = `${manifestPath}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(manifest, null, 2), 'utf-8');
  fs.renameSync(tempPath, manifestPath);
}

/**
 * Microsoft Store（MSIX / Appx）パッケージとして実行中かどうかを判定する
 * @param {NodeJS.Process|{ windowsStore?: boolean }|null|undefined} [proc] 判定対象のプロセスオブジェクト
 * @returns {boolean} Microsoft Store ランタイムの場合 true
 */
function isWindowsStoreRuntime(proc = process) {
  return Boolean(proc && proc.windowsStore);
}

/**
 * 起動中のバイナリから更新済みランタイムへハンドオフすべきか判定する
 * @param {object} params 判定パラメータ
 * @param {object|null} params.activeManifest active.json の内容
 * @param {string} params.currentElectronVersion 現在の Electron バージョン
 * @param {NodeJS.ProcessEnv} [params.env] 環境変数
 * @param {boolean} [params.isSmokeTest] スモークテスト中か
 * @param {boolean} [params.isSmokeRelaunchTest] 再起動スモークテスト中か
 * @param {boolean} [params.isWindowsStore] Microsoft Store 版として起動中か
 * @param {(filePath: string) => boolean} [params.fileExists] ファイル存在確認関数
 * @returns {boolean} ハンドオフすべき場合 true
 */
function shouldHandoffToRuntime({
  activeManifest,
  currentElectronVersion,
  env = process.env,
  isSmokeTest = false,
  isSmokeRelaunchTest = false,
  isWindowsStore = isWindowsStoreRuntime(),
  fileExists = fs.existsSync,
}) {
  if (isWindowsStore || isSmokeTest || isSmokeRelaunchTest) {
    return false;
  }
  if (env && env[SKIP_HANDOFF_ENV_KEY] === '1') {
    return false;
  }
  if (!activeManifest || typeof activeManifest !== 'object') {
    return false;
  }

  const exePath = typeof activeManifest.exePath === 'string' ? activeManifest.exePath.trim() : '';
  const appPkgPath =
    typeof activeManifest.appPackageJsonPath === 'string'
      ? activeManifest.appPackageJsonPath.trim()
      : '';
  const version = typeof activeManifest.version === 'string' ? activeManifest.version.trim() : '';

  if (!exePath || !appPkgPath || !version) {
    return false;
  }
  if (compareSemver(version, currentElectronVersion) <= 0) {
    return false;
  }
  if ((activeManifest.consecutiveCrashCount || 0) >= 2) {
    return false;
  }
  if (!fileExists(exePath) || !fileExists(appPkgPath)) {
    return false;
  }
  return true;
}

/**
 * 更新済みランタイムの起動試行を記録（consecutiveCrashCount + 1）する
 * @param {string} userDataDir Electron userData パス
 * @returns {object|null} 更新後のマニフェスト
 */
function recordRuntimeLaunchAttempt(userDataDir) {
  const manifest = readActiveRuntimeManifest(userDataDir);
  if (!manifest) return null;
  const updated = {
    ...manifest,
    consecutiveCrashCount: (Number(manifest.consecutiveCrashCount) || 0) + 1,
    lastAttemptAt: new Date().toISOString(),
  };
  writeActiveRuntimeManifest(userDataDir, updated);
  return updated;
}

/**
 * 更新済みランタイムの正常起動をマークし連続クラッシュ回数を 0 にリセットする
 * @param {string} userDataDir Electron userData パス
 * @returns {object|null} 更新後のマニフェスト
 */
function markRuntimeLaunchHealthy(userDataDir) {
  const manifest = readActiveRuntimeManifest(userDataDir);
  if (!manifest) return null;
  if ((Number(manifest.consecutiveCrashCount) || 0) === 0) {
    return manifest;
  }
  const updated = {
    ...manifest,
    consecutiveCrashCount: 0,
    lastHealthyAt: new Date().toISOString(),
  };
  writeActiveRuntimeManifest(userDataDir, updated);
  return updated;
}

/**
 * NCOverlay と Castlabs Electron の最新リリースを並列で確認する
 * Microsoft Store 版実行時は Store Policy 10.2.7 準拠のため Chromium 確認を行わない
 * @param {object} params 現在のバージョン情報
 * @param {string} params.currentNcoVersion 現在の NCOverlay バージョン
 * @param {string} params.currentElectronVersion 現在の Electron バージョン
 * @param {string} [params.currentChromiumVersion] 現在の Chromium バージョン
 * @param {boolean} [params.isWindowsStore] Microsoft Store 版として起動中か
 * @returns {Promise<{ checkedAt: string, ncoverlay: object, chromium: object }>} 確認結果
 */
async function checkForUpdates({
  currentNcoVersion,
  currentElectronVersion,
  currentChromiumVersion = '',
  isWindowsStore = isWindowsStoreRuntime(),
}) {
  const ncoPromise = fetchJsonWithGuard(NCO_RELEASES_API_URL);
  const chromiumPromise = isWindowsStore
    ? Promise.resolve(null)
    : fetchJsonWithGuard(CASTLABS_RELEASES_API_URL);

  const [ncoSettled, chromiumSettled] = await Promise.allSettled([
    ncoPromise,
    chromiumPromise,
  ]);

  let ncoverlay;
  if (ncoSettled.status === 'fulfilled') {
    ncoverlay = selectLatestNcoRelease(ncoSettled.value, currentNcoVersion);
  } else {
    ncoverlay = {
      component: 'ncoverlay',
      status: 'error',
      currentVersion: String(currentNcoVersion || ''),
      latestVersion: null,
      hasUpdate: false,
      downloadUrl: null,
      shasumsUrl: null,
      assetName: null,
      assetSize: 0,
      releaseUrl: null,
      error: `確認に失敗しました: ${ncoSettled.reason?.message || String(ncoSettled.reason)}`,
    };
  }

  let chromium;
  if (isWindowsStore) {
    chromium = {
      component: 'chromium',
      status: 'managed_by_store',
      currentVersion: String(currentElectronVersion || ''),
      currentChromiumVersion: String(currentChromiumVersion || ''),
      latestVersion: null,
      tagName: null,
      hasUpdate: false,
      downloadUrl: null,
      shasumsUrl: null,
      assetName: null,
      assetSize: 0,
      releaseUrl: null,
      error: null,
    };
  } else if (chromiumSettled.status === 'fulfilled') {
    chromium = selectLatestCastlabsRelease(chromiumSettled.value, currentElectronVersion);
    chromium.currentChromiumVersion = String(currentChromiumVersion || '');
  } else {
    chromium = {
      component: 'chromium',
      status: 'error',
      currentVersion: String(currentElectronVersion || ''),
      latestVersion: null,
      tagName: null,
      hasUpdate: false,
      downloadUrl: null,
      shasumsUrl: null,
      assetName: null,
      assetSize: 0,
      releaseUrl: null,
      error: `確認に失敗しました: ${chromiumSettled.reason?.message || String(chromiumSettled.reason)}`,
    };
    chromium.currentChromiumVersion = String(currentChromiumVersion || '');
  }

  return {
    checkedAt: new Date().toISOString(),
    ncoverlay,
    chromium,
  };
}

/**
 * 展開済みディレクトリ直下または 1 階層下から有効な拡張ルートディレクトリを解決する
 * @param {string} extractRoot 展開先ルート
 * @returns {string} 有効な拡張ディレクトリパス
 */
function resolveExtractedExtensionDir(extractRoot) {
  if (validateExtensionDir(extractRoot)) {
    return extractRoot;
  }
  for (const entry of fs.readdirSync(extractRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const candidate = path.join(extractRoot, entry.name);
    if (validateExtensionDir(candidate)) {
      return candidate;
    }
  }
  throw new Error('展開された NCOverlay ZIP 内に manifest.json と background.js が見つかりません。');
}

/**
 * 最新版 NCOverlay ZIP をダウンロード・安全展開しランタイム拡張領域へ適用する
 * @param {object} params 適用パラメータ
 * @param {object} params.releaseInfo selectLatestNcoRelease の結果
 * @param {string} params.appRoot アプリケーションルートディレクトリ
 * @param {string} params.userDataDir Electron userData ディレクトリ
 * @param {(percent: number) => void} [params.onProgress] ダウンロード進捗コールバック
 * @returns {Promise<{ ok: true, version: string, path: string }>} 適用結果
 */
async function downloadAndApplyNcoUpdate({ releaseInfo, appRoot, userDataDir, onProgress }) {
  if (!releaseInfo || !releaseInfo.downloadUrl) {
    throw new Error('NCOverlay のダウンロードURLが指定されていません。');
  }
  const downloadUrl = validateDownloadUrl(releaseInfo.downloadUrl);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cometheater-nco-upd-'));

  try {
    const zipPath = path.join(tmpDir, 'ncoverlay-chrome.zip');
    await downloadFileWithGuard(downloadUrl, zipPath, {
      maxBytes: NCO_MAX_DOWNLOAD_BYTES,
      onProgress,
    });

    const extractRoot = path.join(tmpDir, 'extracted');
    extractZipSafely(zipPath, extractRoot);
    const extractedExtDir = resolveExtractedExtensionDir(extractRoot);

    const bundledExtDir = path.join(appRoot, 'vendor', 'ncoverlay');
    preserveExtensionKeyInManifest(extractedExtDir, bundledExtDir);

    const targetDir = path.join(path.resolve(userDataDir), 'runtime-extension', 'ncoverlay');
    const parentDir = path.dirname(targetDir);
    fs.mkdirSync(parentDir, { recursive: true });

    const suffix = `${Date.now()}-${process.pid}`;
    const stagingDir = `${targetDir}.staging-${suffix}`;
    const backupDir = `${targetDir}.backup-${suffix}`;
    let movedToBackup = false;
    let promoted = false;

    try {
      // ステージング領域でコピー・シム注入・必須ファイル検証を完了させてから本番へ切り替える
      copyExtensionClean(extractedExtDir, stagingDir);
      injectElectronShim(stagingDir);
      if (!validateExtensionDir(stagingDir)) {
        throw new Error('ステージング済み NCOverlay に manifest.json または background.js がありません。');
      }

      if (fs.existsSync(targetDir)) {
        fs.renameSync(targetDir, backupDir);
        movedToBackup = true;
      }
      fs.renameSync(stagingDir, targetDir);
      promoted = true;

      if (movedToBackup && fs.existsSync(backupDir)) {
        try {
          fs.rmSync(backupDir, { recursive: true, force: true });
        } catch {
          // バックアップ削除失敗時は処理を継続する
        }
      }
    } catch (err) {
      // 切替失敗時は退避済みバックアップを元のパスへ戻し、既存バージョンを保護する
      if (movedToBackup && !promoted && !fs.existsSync(targetDir) && fs.existsSync(backupDir)) {
        try {
          fs.renameSync(backupDir, targetDir);
        } catch {
          // 復元失敗時は元の例外を優先して送出する
        }
      }
      throw err;
    } finally {
      if (fs.existsSync(stagingDir)) {
        try {
          fs.rmSync(stagingDir, { recursive: true, force: true });
        } catch {
          // ステージング削除エラーは無視
        }
      }
    }

    const version = readManifestVersion(targetDir) || String(releaseInfo.latestVersion || '');
    return {
      ok: true,
      version,
      path: targetDir,
    };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // 一時フォルダ削除エラーは無視
    }
  }
}

/**
 * ディレクトリを再帰コピーするヘルパー
 * @param {string} sourceDir コピー元ディレクトリ
 * @param {string} destDir コピー先ディレクトリ
 */
function copyDirectoryRecursive(sourceDir, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
    const src = path.join(sourceDir, entry.name);
    const dst = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyDirectoryRecursive(src, dst);
    } else if (entry.isFile()) {
      fs.copyFileSync(src, dst);
    }
  }
}

/**
 * 新 Chromium ランタイム用の resources/app へアプリ構成一式を複製する
 * @param {string} appRoot 元のアプリルートディレクトリ
 * @param {string} destAppDir コピー先の resources/app ディレクトリ
 */
function copyAppBundleForRuntime(appRoot, destAppDir) {
  fs.mkdirSync(destAppDir, { recursive: true });
  for (const entryName of APP_BUNDLE_ENTRIES) {
    const srcPath = path.join(appRoot, entryName);
    if (!fs.existsSync(srcPath)) continue;
    const dstPath = path.join(destAppDir, entryName);
    const stat = fs.statSync(srcPath);
    if (stat.isDirectory()) {
      copyDirectoryRecursive(srcPath, dstPath);
    } else if (stat.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

/**
 * ステージングした新 Chromium ランタイムをスモークテストモードで起動し互換性を事前検証する
 * @param {string} exePath 検証対象 electron.exe パス
 * @param {string} cwd 作業ディレクトリ
 * @param {string} reportPath スモークレポート出力先パス
 * @returns {Promise<void>} 合格時に解決
 */
function verifyStagedRuntimeWithSmokeTest(exePath, cwd, reportPath) {
  return new Promise((resolve, reject) => {
    const env = {
      ...buildRelaunchEnv(process.env),
      [SKIP_HANDOFF_ENV_KEY]: '1',
      NCO_BROWSER_SMOKE_TEST: '1',
    };

    const child = spawn(exePath, ['--smoke-test', '--smoke-report', reportPath], {
      cwd,
      env,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stderrText = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      if (child.pid) {
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
          shell: false,
          windowsHide: true,
          stdio: 'ignore',
        });
      }
      reject(new Error('新ランタイムの互換性検証がタイムアウト（60秒）しました。'));
    }, RUNTIME_VERIFY_TIMEOUT_MS);

    child.stderr?.on('data', (chunk) => {
      stderrText += chunk.toString('utf-8');
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`新ランタイムの検証起動に失敗しました: ${err.message}`));
    });

    child.on('close', (exitCode) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);

      let report = null;
      if (fs.existsSync(reportPath)) {
        try {
          report = JSON.parse(fs.readFileSync(reportPath, 'utf-8'));
        } catch {
          report = null;
        }
      }

      const verified =
        exitCode === 0 &&
        report &&
        report.status === 'SMOKE_TEST_OK' &&
        report.extensionLoaded === true &&
        report.cleanWindowClose === true;

      if (!verified) {
        const detail =
          report && Array.isArray(report.errors) && report.errors.length > 0
            ? report.errors.join('; ')
            : stderrText.trim() || `終了コード ${exitCode}`;
        reject(new Error(`新ランタイムの互換性検証に失敗したため適用を中止しました: ${detail}`));
        return;
      }

      resolve();
    });
  });
}

/**
 * 最新版 Castlabs Electron ランタイムを検証・ダウンロード・スモークテスト後に適用する
 * @param {object} params 適用パラメータ
 * @param {object} params.releaseInfo selectLatestCastlabsRelease の結果
 * @param {string} params.appRoot アプリケーションルートディレクトリ
 * @param {string} params.userDataDir Electron userData ディレクトリ
 * @param {(stage: string, percent?: number) => void} [params.onProgress] 進捗通知コールバック
 * @returns {Promise<{ ok: true, version: string, exePath: string }>} 適用結果
 */
async function downloadAndApplyChromiumUpdate({ releaseInfo, appRoot, userDataDir, onProgress }) {
  if (isWindowsStoreRuntime()) {
    throw new Error(
      'Microsoft Store 版では内蔵 Chromium の個別更新はストア経由で管理されるため実行できません。'
    );
  }
  if (!releaseInfo || !releaseInfo.downloadUrl || !releaseInfo.shasumsUrl || !releaseInfo.assetName) {
    throw new Error('Chromium ランタイム更新に必要なリリース情報が不足しています。');
  }

  const downloadUrl = validateDownloadUrl(releaseInfo.downloadUrl);
  const shasumsUrl = validateDownloadUrl(releaseInfo.shasumsUrl);
  const version = String(releaseInfo.latestVersion || '').trim();
  if (!version) {
    throw new Error('Chromium ランタイムのバージョン情報が空です。');
  }

  const shasumsText = await fetchTextWithGuard(shasumsUrl);
  const expectedSha256 = parseShasums256(shasumsText, releaseInfo.assetName);
  if (!expectedSha256) {
    throw new Error(`SHASUMS256.txt に対象ファイル (${releaseInfo.assetName}) のハッシュが見つかりません。`);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cometheater-cr-upd-'));
  const runtimeRoot = getRuntimeRootDir(userDataDir);
  const stagingVersionDir = path.join(runtimeRoot, '_staging', version);
  const stagingRuntimeDir = path.join(stagingVersionDir, 'runtime');

  try {
    const zipPath = path.join(tmpDir, releaseInfo.assetName);
    const downloaded = await downloadFileWithGuard(downloadUrl, zipPath, {
      maxBytes: CHROMIUM_MAX_DOWNLOAD_BYTES,
      onProgress: (percent) => {
        if (typeof onProgress === 'function') {
          onProgress('downloading', percent);
        }
      },
    });

    if (downloaded.sha256 !== expectedSha256) {
      throw new Error(
        `SHA-256 チェックサムが一致しません (期待: ${expectedSha256}, 実際: ${downloaded.sha256})`
      );
    }

    if (typeof onProgress === 'function') {
      onProgress('verifying', 100);
    }

    if (fs.existsSync(stagingVersionDir)) {
      fs.rmSync(stagingVersionDir, { recursive: true, force: true });
    }
    extractZipSafely(zipPath, stagingRuntimeDir);

    const stagingExePath = path.join(stagingRuntimeDir, 'electron.exe');
    if (!fs.existsSync(stagingExePath)) {
      throw new Error('展開されたランタイム内に electron.exe が見つかりません。');
    }

    const stagedAppDir = path.join(stagingRuntimeDir, 'resources', 'app');
    copyAppBundleForRuntime(appRoot, stagedAppDir);

    const verifyReportPath = path.join(tmpDir, 'smoke-verify.json');
    await verifyStagedRuntimeWithSmokeTest(stagingExePath, stagingRuntimeDir, verifyReportPath);

    // 検証合格後に本番ランタイムディレクトリへ昇格
    const finalVersionDir = path.join(runtimeRoot, version);
    const finalRuntimeDir = path.join(finalVersionDir, 'runtime');
    if (fs.existsSync(finalVersionDir)) {
      fs.rmSync(finalVersionDir, { recursive: true, force: true });
    }
    fs.mkdirSync(finalVersionDir, { recursive: true });
    fs.renameSync(stagingRuntimeDir, finalRuntimeDir);

    const finalExePath = path.join(finalRuntimeDir, 'electron.exe');
    const finalAppPkgPath = path.join(finalRuntimeDir, 'resources', 'app', 'package.json');
    writeActiveRuntimeManifest(userDataDir, {
      version,
      tagName: releaseInfo.tagName || `v${version}+wvcus`,
      exePath: finalExePath,
      appPackageJsonPath: finalAppPkgPath,
      installedAt: new Date().toISOString(),
      consecutiveCrashCount: 0,
    });

    // 古いバージョンフォルダをベストエフォートで整理
    for (const entry of fs.readdirSync(runtimeRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (entry.name === version || entry.name === '_staging') continue;
      try {
        fs.rmSync(path.join(runtimeRoot, entry.name), { recursive: true, force: true });
      } catch {
        // 使用中などの削除エラーは無視
      }
    }

    return {
      ok: true,
      version,
      exePath: finalExePath,
    };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // 無視
    }
    if (fs.existsSync(stagingVersionDir)) {
      try {
        fs.rmSync(stagingVersionDir, { recursive: true, force: true });
      } catch {
        // 無視
      }
    }
  }
}

module.exports = {
  NCO_RELEASES_API_URL,
  CASTLABS_RELEASES_API_URL,
  ALLOWED_DOWNLOAD_HOSTS,
  UPDATER_USER_AGENT,
  SKIP_HANDOFF_ENV_KEY,
  NCO_MAX_DOWNLOAD_BYTES,
  CHROMIUM_MAX_DOWNLOAD_BYTES,
  validateDownloadUrl,
  parseSemver,
  compareSemver,
  selectLatestNcoRelease,
  selectLatestCastlabsRelease,
  parseShasums256,
  validateZipEntries,
  extractZipSafely,
  preserveExtensionKeyInManifest,
  fetchWithRedirectGuard,
  fetchJsonWithGuard,
  fetchTextWithGuard,
  downloadResponseBodyToFile,
  downloadFileWithGuard,
  getRuntimeRootDir,
  getActiveManifestPath,
  readActiveRuntimeManifest,
  writeActiveRuntimeManifest,
  isWindowsStoreRuntime,
  shouldHandoffToRuntime,
  recordRuntimeLaunchAttempt,
  markRuntimeLaunchHealthy,
  checkForUpdates,
  downloadAndApplyNcoUpdate,
  downloadAndApplyChromiumUpdate,
};
