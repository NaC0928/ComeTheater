/**
 * 生成された単体ポータブル実行ファイル（ComeTheater.exe）の実機スモーク・再起動検証スクリプト
 */

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');
const TIMEOUT_MS = 60000;
const RELAUNCH_POLL_INTERVAL_MS = 300;

/**
 * 指定PIDのプロセスツリーを終了させる
 * @param {number|undefined} pid プロセスID
 */
function killProcessTree(pid) {
  if (!pid) return;
  spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
}

/**
 * 検証対象の ComeTheater.exe パスを解決する
 * @returns {string} 存在する実行ファイルパス
 */
function resolveTargetExePath() {
  const rootExePath = path.join(ROOT_DIR, 'ComeTheater.exe');
  const releaseExePath = path.join(ROOT_DIR, 'release', 'ComeTheater.exe');
  const targetExePath = fs.existsSync(rootExePath) ? rootExePath : releaseExePath;

  if (!fs.existsSync(targetExePath)) {
    throw new Error(`検証対象の実行ファイルが見つかりません: ${rootExePath}`);
  }
  return targetExePath;
}

/**
 * 単体 .exe を --smoke-test モードで起動してレポートJSONを検証する
 * @param {string} targetExePath 検証対象の実行ファイルパス
 * @returns {Promise<void>} 検証成功時に解決する Promise
 */
function runSmokeCheck(targetExePath) {
  return new Promise((resolve, reject) => {
    const reportPath = path.join(
      os.tmpdir(),
      `ncoverlay-standalone-exe-smoke-${process.pid}-${Date.now()}.json`
    );

    console.log(`[Smoke EXE] 単体起動検証を開始します: ${targetExePath}`);

    const child = spawn(targetExePath, ['--smoke-test', '--smoke-report', reportPath], {
      cwd: ROOT_DIR,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        NCO_BROWSER_SMOKE_TEST: '1',
      },
    });

    let stdoutText = '';
    let stderrText = '';
    let finished = false;

    const timer = setTimeout(() => {
      if (finished) return;
      finished = true;
      killProcessTree(child.pid);
      reject(new Error(`単体起動検証がタイムアウト（${TIMEOUT_MS / 1000}秒）しました。`));
    }, TIMEOUT_MS);

    child.stdout.on('data', (chunk) => {
      stdoutText += chunk.toString('utf-8');
    });
    child.stderr.on('data', (chunk) => {
      stderrText += chunk.toString('utf-8');
    });

    child.on('error', (err) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      reject(new Error(`起動エラー: ${err.message}`));
    });

    child.on('close', (exitCode) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);

      let reportObj = null;
      if (fs.existsSync(reportPath)) {
        try {
          reportObj = JSON.parse(fs.readFileSync(reportPath, 'utf-8'));
        } catch {
          reportObj = null;
        }
        try {
          fs.unlinkSync(reportPath);
        } catch {
          // 一時ファイル削除エラーは無視
        }
      }

      if (reportObj) {
        console.log('[Smoke EXE] 単体起動レポート:', JSON.stringify(reportObj, null, 2));
      } else if (stdoutText.trim()) {
        console.log('[Smoke EXE] 標準出力:', stdoutText.trim());
      }
      if (stderrText.trim()) {
        console.warn('[Smoke EXE] 標準エラー出力:', stderrText.trim());
      }

      if (
        exitCode === 0 &&
        reportObj &&
        reportObj.status === 'SMOKE_TEST_OK' &&
        reportObj.renderMode === 'local_gpu' &&
        reportObj.hardwareAccelerationDisabled === false &&
        reportObj.extensionLoaded === true &&
        reportObj.shellRendered === true &&
        reportObj.homeRendered === true &&
        reportObj.sidePanelRendered === true &&
        reportObj.windowFullscreenVerified === true &&
        reportObj.cleanWindowClose === true &&
        !stderrText.includes('Uncaught Exception')
      ) {
        console.log(
          '[Smoke EXE] 単体実行ファイルの起動・ローカルGPUモード・NCOverlayロード・全画面・通常終了検証が合格しました。'
        );
        resolve();
        return;
      }

      reject(new Error(`単体起動検証に失敗しました (ExitCode: ${exitCode})`));
    });
  });
}

/**
 * ポータブル .exe の実機再起動経路（--smoke-relaunch-test）を検証する
 * @param {string} targetExePath 検証対象の実行ファイルパス
 * @returns {Promise<void>} 検証成功時に解決する Promise
 */
async function runPortableRelaunchTest(targetExePath) {
  const relaunchReportPath = path.join(
    os.tmpdir(),
    `ncoverlay-standalone-exe-relaunch-${process.pid}-${Date.now()}.json`
  );

  console.log(`[Smoke EXE] ポータブル再起動検証を開始します: ${targetExePath}`);

  // 本番に近いシングルインスタンスロック経路を検証するため NCO_BROWSER_SMOKE_TEST は渡さない
  const cleanEnv = { ...process.env };
  delete cleanEnv.NCO_BROWSER_SMOKE_TEST;

  try {
    await new Promise((resolve, reject) => {
      const child = spawn(
        targetExePath,
        ['--smoke-relaunch-test', '--smoke-report', relaunchReportPath],
        {
          cwd: ROOT_DIR,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: cleanEnv,
        }
      );

      let stderrText = '';
      let finished = false;

      const timer = setTimeout(() => {
        if (finished) return;
        finished = true;
        killProcessTree(child.pid);
        reject(
          new Error(
            `再起動テストの1回目プロセスがタイムアウト（${TIMEOUT_MS / 1000}秒）しました。`
          )
        );
      }, TIMEOUT_MS);

      child.stderr.on('data', (chunk) => {
        stderrText += chunk.toString('utf-8');
      });

      child.on('error', (err) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        reject(new Error(`再起動テスト1回目プロセスの起動エラー: ${err.message}`));
      });

      child.on('close', (exitCode) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        if (stderrText.trim()) {
          console.warn('[Smoke EXE] 再起動1回目 標準エラー出力:', stderrText.trim());
        }
        if (exitCode !== 0 || stderrText.includes('Uncaught Exception')) {
          reject(
            new Error(`再起動テスト1回目プロセスが異常終了しました (ExitCode: ${exitCode})`)
          );
          return;
        }
        resolve();
      });
    });

    // 独立起動された2回目プロセスのレポートファイル出力を最大60秒ポーリング待機
    const deadline = Date.now() + TIMEOUT_MS;
    let lastReport = null;

    while (Date.now() < deadline) {
      if (fs.existsSync(relaunchReportPath)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(relaunchReportPath, 'utf-8'));
          lastReport = parsed;
          if (
            parsed &&
            parsed.status === 'SMOKE_TEST_OK' &&
            parsed.renderMode === 'local_gpu' &&
            parsed.hardwareAccelerationDisabled === false &&
            parsed.windowFullscreenVerified === true &&
            parsed.cleanWindowClose === true &&
            Array.isArray(parsed.errors) &&
            parsed.errors.length === 0
          ) {
            console.log('[Smoke EXE] ポータブル再起動レポート:', JSON.stringify(parsed, null, 2));
            return;
          }
          if (parsed && parsed.status === 'FAILED') {
            throw new Error(
              `再起動後プロセスが失敗ステータスを報告しました: ${JSON.stringify(parsed)}`
            );
          }
        } catch (err) {
          if (err && err.message && err.message.startsWith('再起動後プロセスが失敗')) {
            throw err;
          }
          // 書き込み途中の JSON パースエラーは次周期にリトライする
        }
      }
      await new Promise((r) => setTimeout(r, RELAUNCH_POLL_INTERVAL_MS));
    }

    throw new Error(
      `再起動後プロセスの検証レポートが制限時間（${TIMEOUT_MS / 1000}秒）以内に完了しませんでした: ${JSON.stringify(lastReport)}`
    );
  } finally {
    if (fs.existsSync(relaunchReportPath)) {
      try {
        fs.unlinkSync(relaunchReportPath);
      } catch {
        // 一時ファイル削除エラーは無視
      }
    }
  }
}

/**
 * 単体起動検証およびポータブル再起動検証を順次実行する
 */
async function main() {
  try {
    const targetExePath = resolveTargetExePath();
    await runSmokeCheck(targetExePath);
    await runPortableRelaunchTest(targetExePath);
    console.log(
      '[Smoke EXE] 単体実行ファイルの起動・再起動・全画面・通常終了検証がすべて合格しました。'
    );
    process.exit(0);
  } catch (err) {
    console.error(`[Smoke EXE] ${err && err.message ? err.message : String(err)}`);
    process.exit(1);
  }
}

main();
