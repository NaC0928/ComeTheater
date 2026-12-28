/**
 * アプリケーション再起動ターゲット解決および環境変数クリーンアップモジュール
 */

const fs = require('fs');
const path = require('path');

/** electron-builder ポータブル版ラッパーが付与する環境変数キー一覧 */
const PORTABLE_ENV_KEYS = [
  'PORTABLE_EXECUTABLE_FILE',
  'PORTABLE_EXECUTABLE_DIR',
  'PORTABLE_EXECUTABLE_APP_FILENAME',
];

/** 再起動時に引き継がず除外すべきランタイム制御用環境変数キー一覧 */
const RELAUNCH_STRIP_ENV_KEYS = ['COMETHEATER_SKIP_RUNTIME_HANDOFF'];

/**
 * 再起動子プロセスへ渡すクリーンな環境変数オブジェクトを構築する
 * @param {NodeJS.ProcessEnv} [baseEnv] ベースとなる環境変数オブジェクト
 * @returns {NodeJS.ProcessEnv} ポータブル実行時固有変数とハンドオフ抑止変数を除外した環境変数コピー
 */
function buildRelaunchEnv(baseEnv = process.env) {
  const envCopy = { ...(baseEnv || {}) };
  for (const key of PORTABLE_ENV_KEYS) {
    delete envCopy[key];
  }
  for (const key of RELAUNCH_STRIP_ENV_KEYS) {
    delete envCopy[key];
  }
  return envCopy;
}

/**
 * コマンドライン引数からスモークテスト専用フラグとレポートパス指定を除外する
 * @param {string[]} rawArgs process.argv.slice(1) 相当の引数配列
 * @returns {string[]} スモーク専用引数を除外した引数配列
 */
function stripSmokeArgs(rawArgs) {
  const cleaned = [];
  for (let i = 0; i < rawArgs.length; i += 1) {
    const arg = rawArgs[i];
    if (arg === '--smoke-test' || arg === '--smoke-relaunch-test') {
      continue;
    }
    if (arg === '--smoke-report') {
      i += 1;
      continue;
    }
    if (typeof arg === 'string' && arg.startsWith('--smoke-report=')) {
      continue;
    }
    cleaned.push(arg);
  }
  return cleaned;
}

/**
 * 更新済みランタイムへの最序盤ハンドオフ時に引き継ぐ安全なコマンドライン引数を構築する
 * 開発起動時の '.' やアプリルートパス指定は別 cwd での破綻を防ぐため除外し、
 * 安全なフラグ（--*）および許可対象 URL（http:// / https:// / chrome-extension://）のみを残す
 * @param {string[]} [argv] process.argv 相当のコマンドライン引数配列
 * @param {string} [appRoot] アプリルートディレクトリパス
 * @returns {string[]} ハンドオフ先に渡す安全な引数配列
 */
function buildRuntimeHandoffArgs(argv = process.argv, appRoot = '') {
  if (!Array.isArray(argv) || argv.length <= 1) {
    return [];
  }

  const trimmedAppRoot = typeof appRoot === 'string' ? appRoot.trim() : '';
  const resolvedAppRoot = trimmedAppRoot ? path.resolve(trimmedAppRoot) : '';
  const isSamePath = (candidatePath, targetResolvedPath) => {
    if (!targetResolvedPath) return false;
    const resolvedCandidate = path.resolve(candidatePath);
    if (process.platform === 'win32') {
      return resolvedCandidate.toLowerCase() === targetResolvedPath.toLowerCase();
    }
    return resolvedCandidate === targetResolvedPath;
  };

  const handoffArgs = [];
  for (const rawArg of argv.slice(1)) {
    if (typeof rawArg !== 'string') continue;
    const trimmed = rawArg.trim();
    if (!trimmed) continue;

    // 開発起動時の '.'、appRoot 一致パス、および package.json を含む相対アプリディレクトリ指定を除外
    if (trimmed === '.' || isSamePath(trimmed, resolvedAppRoot)) {
      continue;
    }
    if (!path.isAbsolute(trimmed) && !trimmed.startsWith('--') && !/^(https?:\/\/|chrome-extension:\/\/)/i.test(trimmed)) {
      try {
        if (fs.existsSync(path.resolve(trimmed, 'package.json'))) {
          continue;
        }
      } catch {
        // パス解決エラー時は後続の許可リスト判定へ委ねる
      }
    }

    // 安全なフラグ（--*）および URL（http:// / https:// / chrome-extension://）のみを保持
    if (trimmed.startsWith('--') || /^(https?:\/\/|chrome-extension:\/\/)/i.test(trimmed)) {
      handoffArgs.push(trimmed);
    }
  }

  return handoffArgs;
}

/**
 * 実行形態（動的更新ランタイム / ポータブル .exe / 通常・開発起動）に応じた再起動ターゲットを解決する
 * @param {object} [options] 解決オプション
 * @param {NodeJS.ProcessEnv} [options.env] 参照する環境変数
 * @param {string} [options.execPath] 現在の実行ファイルパス
 * @param {string[]} [options.argv] 現在のコマンドライン引数配列
 * @param {string[]} [options.extraArgs] 再起動先へ追加で渡す引数配列
 * @param {string} [options.preferredRuntimeExePath] 更新済みランタイムの実行ファイルパス（存在時に最優先）
 * @param {(filePath: string) => boolean} [options.fileExists] ファイル存在確認関数
 * @returns {{ mode: 'runtime'|'portable'|'relaunch', execPath: string, args: string[], cwd: string }} 再起動ターゲット情報
 */
function resolveRelaunchTarget({
  env = process.env,
  execPath = process.execPath,
  argv = process.argv,
  extraArgs = [],
  preferredRuntimeExePath = '',
  fileExists = fs.existsSync,
} = {}) {
  const trimmedRuntimeExe =
    typeof preferredRuntimeExePath === 'string' ? preferredRuntimeExePath.trim() : '';
  if (trimmedRuntimeExe && fileExists(trimmedRuntimeExe)) {
    return {
      mode: 'runtime',
      execPath: trimmedRuntimeExe,
      args: [...extraArgs],
      cwd: path.dirname(trimmedRuntimeExe),
    };
  }

  const safeEnv = env || {};
  const portableExe =
    typeof safeEnv.PORTABLE_EXECUTABLE_FILE === 'string'
      ? safeEnv.PORTABLE_EXECUTABLE_FILE.trim()
      : '';

  if (portableExe && fileExists(portableExe)) {
    return {
      mode: 'portable',
      execPath: portableExe,
      args: [...extraArgs],
      cwd: path.dirname(portableExe),
    };
  }

  const tailArgs = Array.isArray(argv) ? argv.slice(1) : [];
  const args =
    extraArgs.length === 0
      ? tailArgs
      : [...stripSmokeArgs(tailArgs), ...extraArgs];

  return {
    mode: 'relaunch',
    execPath,
    args,
    cwd: process.cwd(),
  };
}

module.exports = {
  PORTABLE_ENV_KEYS,
  RELAUNCH_STRIP_ENV_KEYS,
  buildRelaunchEnv,
  buildRuntimeHandoffArgs,
  resolveRelaunchTarget,
};
