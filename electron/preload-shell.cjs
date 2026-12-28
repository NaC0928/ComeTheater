/**
 * 上部ブラウザシェル UI（ui/shell.html）専用のセキュア Preload スクリプト
 */

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ncoShellApi', {
  /** 現在のタブ・ウィンドウ・ステータス状態を取得する */
  getState: () => ipcRenderer.invoke('shell:get-state'),
  /** 新規タブを開く（URL省略時は内蔵ホーム） */
  newTab: (url) => ipcRenderer.invoke('shell:new-tab', url),
  /** 指定IDのタブへ切り替える */
  switchTab: (tabId) => ipcRenderer.invoke('shell:switch-tab', tabId),
  /** 指定IDのタブを閉じる */
  closeTab: (tabId) => ipcRenderer.invoke('shell:close-tab', tabId),
  /** アクティブタブを指定アドレス・検索語句へ遷移させる */
  navigate: (input) => ipcRenderer.invoke('shell:navigate', input),
  /** 履歴を戻る */
  goBack: () => ipcRenderer.invoke('shell:go-back'),
  /** 履歴を進む */
  goForward: () => ipcRenderer.invoke('shell:go-forward'),
  /** 現在のタブを再読み込みする */
  reload: () => ipcRenderer.invoke('shell:reload'),
  /** 内蔵ホーム画面へ戻る */
  goHome: () => ipcRenderer.invoke('shell:go-home'),
  /** 環境設定ビューを直接開く */
  openSettings: () => ipcRenderer.invoke('shell:open-settings'),
  /** NCOverlay ポップアップ設定ウィンドウを開く */
  openNcoPopup: () => ipcRenderer.invoke('shell:open-nco-popup'),
  /** NCOverlay 右ドッキングサイドパネルを開閉する */
  toggleSidePanel: () => ipcRenderer.invoke('shell:toggle-side-panel'),
  /** ウィンドウ最前面固定を切り替える */
  toggleAlwaysOnTop: () => ipcRenderer.invoke('shell:toggle-always-on-top'),
  /** ウィンドウ内フルスクリーンを切り替える */
  toggleWindowFullscreen: () => ipcRenderer.invoke('shell:toggle-window-fullscreen'),
  /** OS全体のフルスクリーンを切り替える */
  toggleOsFullscreen: () => ipcRenderer.invoke('shell:toggle-os-fullscreen'),
  /** すべてのフルスクリーン状態を解除する */
  exitFullscreen: () => ipcRenderer.invoke('shell:exit-fullscreen'),
  /** メインプロセスからのシェル状態更新イベントを購読する */
  onStateChanged: (callback) => {
    const handler = (_event, state) => callback(state);
    ipcRenderer.on('shell:state-changed', handler);
    return () => ipcRenderer.removeListener('shell:state-changed', handler);
  },
});
