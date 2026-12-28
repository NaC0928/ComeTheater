/* 全画面上端ホバー復帰バー クライアントスクリプト */

(() => {
  'use strict';

  const api = window.ncoShellApi;
  if (!api) return;

  let lastOsFullScreenActive = false;

  /**
   * メインプロセスから受け取ったシェル状態を復帰バーへ反映する
   * @param {object} state シェル状態オブジェクト
   */
  function applyState(state) {
    if (!state) return;

    lastOsFullScreenActive = Boolean(state.osFullScreenActive);

    const modeLabel = document.getElementById('reveal-mode-label');
    if (modeLabel) {
      modeLabel.textContent = lastOsFullScreenActive ? 'OS全画面中' : 'ウィンドウ全画面中';
    }

    const tabTitle = document.getElementById('reveal-tab-title');
    if (tabTitle) {
      tabTitle.textContent = state.activeTabTitle || '';
    }

    const sidePanelBtn = document.getElementById('btn-reveal-side-panel');
    if (sidePanelBtn) {
      const isSidePanelVisible = Boolean(
        state.sidePanelVisible !== undefined ? state.sidePanelVisible : state.sidePanelOpen
      );
      sidePanelBtn.setAttribute('aria-pressed', isSidePanelVisible ? 'true' : 'false');
    }

    const topmostBtn = document.getElementById('btn-reveal-topmost');
    if (topmostBtn) {
      topmostBtn.setAttribute('aria-pressed', state.alwaysOnTop ? 'true' : 'false');
    }

    const osFsBtn = document.getElementById('btn-reveal-os-fullscreen');
    if (osFsBtn) {
      osFsBtn.textContent = lastOsFullScreenActive ? 'ウィンドウ全画面' : 'OS全画面';
      osFsBtn.title = lastOsFullScreenActive
        ? 'ウィンドウ全画面へ切り替える'
        : 'OS全画面（モニター全体）へ切り替える (F11)';
    }
  }

  /**
   * 各操作ボタンのクリックイベントを登録する
   */
  function bindEvents() {
    document.getElementById('btn-reveal-side-panel')?.addEventListener('click', () => {
      api.toggleSidePanel();
    });

    document.getElementById('btn-reveal-topmost')?.addEventListener('click', () => {
      api.toggleAlwaysOnTop();
    });

    document.getElementById('btn-reveal-os-fullscreen')?.addEventListener('click', () => {
      if (lastOsFullScreenActive) {
        api.toggleWindowFullscreen();
      } else {
        api.toggleOsFullscreen();
      }
    });

    document.getElementById('btn-reveal-exit')?.addEventListener('click', () => {
      api.exitFullscreen();
    });

    api.onStateChanged((state) => applyState(state));
  }

  document.addEventListener('DOMContentLoaded', async () => {
    bindEvents();
    const initialState = await api.getState();
    applyState(initialState);
  });
})();
