/**
 * electron-builder afterPack フック
 * Castlabs ECS の Widevine VMP 署名ファイル（electron.exe.sig）を製品名に合わせてリネームする
 */

const fs = require('fs');
const path = require('path');

module.exports = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') {
    return;
  }

  const appOutDir = context.appOutDir;
  const productName = context.packager.appInfo.productName;
  const oldSigPath = path.join(appOutDir, 'electron.exe.sig');
  const newSigPath = path.join(appOutDir, `${productName}.exe.sig`);

  if (fs.existsSync(oldSigPath)) {
    fs.renameSync(oldSigPath, newSigPath);
    console.log(`[afterPack] VMP署名ファイルをリネームしました: ${path.basename(newSigPath)}`);
  } else {
    console.warn(`[afterPack] electron.exe.sig が見つかりませんでした: ${oldSigPath}`);
  }
};
