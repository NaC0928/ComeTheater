/**
 * リモートデスクトップ（RDP）黒画面回避スイッチ構築およびセッション判定モジュール
 */

const { RENDER_MODE_RDP_SOFTWARE } = require('./config-store.cjs');

/** RDP黒画面回避時に無効化する Chromium 機能フラグ */
const RDP_DISABLED_FEATURES = [
  'HardwareMediaKeyHandling',
  'MediaFoundationClearPlayback',
  'DirectCompositionVideoOverlays',
];

/**
 * 設定に応じた Chromium コマンドラインスイッチ一覧を返す（単体テスト可能な純粋関数）
 * @param {object} config アプリケーション設定
 * @returns {Array<{ name: string, value?: string }>} スイッチ配列
 */
function getCommandLineSwitches(config) {
  const switches = [];
  const renderMode = config && config.renderMode ? config.renderMode : RENDER_MODE_RDP_SOFTWARE;
  const preventThrottle =
    config && config.preventBackgroundThrottling !== undefined
      ? Boolean(config.preventBackgroundThrottling)
      : true;

  if (renderMode === RENDER_MODE_RDP_SOFTWARE) {
    switches.push({ name: 'disable-gpu' });
    switches.push({ name: 'disable-gpu-compositing' });
    switches.push({ name: 'disable-accelerated-video-decode' });
    switches.push({ name: 'disable-features', value: RDP_DISABLED_FEATURES.join(',') });
  }

  if (preventThrottle) {
    switches.push({ name: 'autoplay-policy', value: 'no-user-gesture-required' });
    switches.push({ name: 'disable-background-timer-throttling' });
    switches.push({ name: 'disable-renderer-backgrounding' });
    switches.push({ name: 'disable-backgrounding-occluded-windows' });
  }

  return switches;
}

/**
 * Electron app オブジェクトへ RDP 最適化設定・スイッチを適用する（ready前に呼び出し必須）
 * @param {import('electron').App} appInstance Electron app インスタンス
 * @param {object} config アプリケーション設定
 * @returns {Array<{ name: string, value?: string }>} 適用したスイッチ一覧
 */
function applyRdpSwitchesToApp(appInstance, config) {
  const renderMode = config && config.renderMode ? config.renderMode : RENDER_MODE_RDP_SOFTWARE;
  if (renderMode === RENDER_MODE_RDP_SOFTWARE) {
    appInstance.disableHardwareAcceleration();
  }

  const switches = getCommandLineSwitches(config);
  for (const item of switches) {
    if (item.value !== undefined) {
      appInstance.commandLine.appendSwitch(item.name, item.value);
    } else {
      appInstance.commandLine.appendSwitch(item.name);
    }
  }
  return switches;
}

/**
 * 現在のログオンセッションがリモートデスクトップ（RDP）かどうかを判定する
 * @returns {{ isRemoteSession: boolean, sessionName: string, sessionLabel: string }} 判定結果
 */
function detectSessionInfo() {
  const sessionName = process.env.SESSIONNAME || 'Unknown';
  const isRemoteSession = /^RDP-/i.test(sessionName);

  return {
    isRemoteSession,
    sessionName,
    sessionLabel: isRemoteSession ? 'RDP接続中' : 'ローカル表示',
  };
}

module.exports = {
  RDP_DISABLED_FEATURES,
  getCommandLineSwitches,
  applyRdpSwitchesToApp,
  detectSessionInfo,
};
