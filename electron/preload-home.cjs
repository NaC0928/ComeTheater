/**
 * 内蔵ホーム＆RDP設定タブ（ui/home.html）専用のセキュア Preload スクリプト
 * 外部 Web ページには絶対に注入されない
 */

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ncoHomeApi', {
  /** 現在のアプリ設定・セッション・Widevine状態・対応サービス一覧を取得する */
  getStatus: () => ipcRenderer.invoke('home:get-status'),
  /** 指定URLを現在のタブまたは新規タブで開く */
  openUrl: (url, newTab) => ipcRenderer.invoke('home:open-url', { url, newTab: Boolean(newTab) }),
  /** アプリ設定を更新する（relaunch=true の場合はアプリ自身を再起動） */
  updateSettings: (patch, relaunch) =>
    ipcRenderer.invoke('home:update-settings', { patch, relaunch: Boolean(relaunch) }),
  /** 最前面固定または解像度プリセットを即時適用する */
  applyWindowAction: (action) => ipcRenderer.invoke('home:window-action', action),
  /** ブックマークを追加する */
  addBookmark: (title, url) => ipcRenderer.invoke('home:add-bookmark', { title, url }),
  /** ブックマークを削除する */
  removeBookmark: (id) => ipcRenderer.invoke('home:remove-bookmark', id),
  /** ローカル Chrome から NCOverlay 本体と設定を取り込んでアプリを再起動する */
  syncChromeExtension: () => ipcRenderer.invoke('home:sync-chrome'),
  /** アプリ専用の閲覧データ・キャッシュを初期化して再起動する */
  resetAppData: (confirm) => ipcRenderer.invoke('home:reset-data', Boolean(confirm)),
  /** NCOverlay 右ドッキングサイドパネルを開く */
  openSidePanel: () => ipcRenderer.invoke('home:open-side-panel'),
  /** サービスのピン留め状態を切り替える */
  togglePinService: (serviceId) => ipcRenderer.invoke('home:toggle-pin', serviceId),
  /** 現在のアップデート状態を取得する */
  getUpdateStatus: () => ipcRenderer.invoke('home:get-update-status'),
  /** 最新バージョンの確認を手動実行する */
  checkUpdates: () => ipcRenderer.invoke('home:check-updates'),
  /** 利用可能なアップデートをダウンロード・検証・適用する */
  applyUpdates: (target = 'all') => ipcRenderer.invoke('home:apply-updates', target),
  /** 更新反映のためにアプリを再起動する */
  relaunchApp: () => ipcRenderer.invoke('home:relaunch-app'),
  /** メインプロセスからの表示ビュー切替指示（例: 'settings'）を購読する */
  onSwitchView: (callback) => {
    const handler = (_event, viewName) => callback(viewName);
    ipcRenderer.on('home:switch-view', handler);
    return () => ipcRenderer.removeListener('home:switch-view', handler);
  },
  /** メインプロセスからのアップデート状態変化通知を購読する */
  onUpdateStatusChanged: (callback) => {
    const handler = (_event, state) => callback(state);
    ipcRenderer.on('home:update-status-changed', handler);
    return () => ipcRenderer.removeListener('home:update-status-changed', handler);
  },
});
