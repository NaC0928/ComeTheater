/**
 * 単体ポータブル実行ファイル（ComeTheater.exe）のビルド・配置・スモーク検証一括スクリプト
 */

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');

/**
 * 指定コマンドを同期実行し、失敗時は即時終了する
 * @param {string} command 実行コマンド
 * @param {Record<string, string>} [extraEnv] 追加環境変数
 */
function runStep(command, extraEnv = {}) {
  console.log(`\n[Build] 実行中: ${command}`);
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
 * ビルド全体を実行するメイン処理
 */
function main() {
  // 1. 単体テスト・UIデザイン規約・外部ブラウザ非依存テスト
  runStep('npm test');

  // 2. electron-builder による Windows ポータブル .exe 生成（VMP維持設定）
  runStep('npx electron-builder --win portable', {
    CSC_IDENTITY_AUTO_DISCOVERY: 'false',
  });

  // 3. 成果物をプロジェクトルート直下へコピー
  const releaseExePath = path.join(ROOT_DIR, 'release', 'ComeTheater.exe');
  const rootExePath = path.join(ROOT_DIR, 'ComeTheater.exe');
  if (!fs.existsSync(releaseExePath)) {
    throw new Error(`生成された実行ファイルが見つかりません: ${releaseExePath}`);
  }
  fs.copyFileSync(releaseExePath, rootExePath);
  const sizeMb = (fs.statSync(rootExePath).size / (1024 * 1024)).toFixed(1);
  console.log(`\n[Build] 単体実行ファイルを配置しました: ${rootExePath} (${sizeMb} MB)`);

  // 4. 生成された .exe 単体のスモーク検証
  runStep('node scripts/smoke-exe.cjs');
  console.log('\n[Build] すべてのビルド・検証ステップが正常に完了しました。');
}

main();
