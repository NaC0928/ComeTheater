/* 上部ブラウザシェル UI クライアントスクリプト */

(() => {
  'use strict';

  const api = window.ncoShellApi;
  if (!api) return;

  const urlInput = document.getElementById('url-input');
  let isEditingAddress = false;

  /**
   * タブ用の最小限 SVG アイコン（ホームまたは一般ページ）を生成する
   * @param {boolean} isHome ホームタブならtrue
   * @returns {SVGElement} SVG要素
   */
  function createFallbackTabIcon(isHome) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'tab-favicon-svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');

    if (isHome) {
      const p1 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      p1.setAttribute('d', 'M3 10.5L12 3l9 7.5');
      const p2 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      p2.setAttribute('d', 'M5 9.5V20h14V9.5');
      svg.appendChild(p1);
      svg.appendChild(p2);
    } else {
      const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      rect.setAttribute('x', '4');
      rect.setAttribute('y', '4');
      rect.setAttribute('width', '16');
      rect.setAttribute('height', '16');
      rect.setAttribute('rx', '2');
      svg.appendChild(rect);
    }
    return svg;
  }

  /**
   * 閉じる用のミニマルな × アイコン SVG を生成する
   * @returns {SVGElement} SVG要素
   */
  function createCloseIcon() {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'ui-icon');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M18 6L6 18M6 6l12 12');
    svg.appendChild(path);
    return svg;
  }

  /**
   * タブストリップを描画する
   * @param {Array<object>} tabs タブ一覧
   * @param {string} activeTabId アクティブタブID
   */
  function renderTabs(tabs, activeTabId) {
    const strip = document.getElementById('tab-strip');
    if (!strip) return;
    strip.textContent = '';

    tabs.forEach((tab) => {
      const item = document.createElement('div');
      item.className = 'tab-item' + (tab.id === activeTabId ? ' is-active' : '');
      item.setAttribute('role', 'tab');
      item.setAttribute('aria-selected', tab.id === activeTabId ? 'true' : 'false');
      item.tabIndex = 0;

      if (tab.favicon && !tab.isHome) {
        const img = document.createElement('img');
        img.className = 'tab-favicon';
        img.src = tab.favicon;
        img.alt = '';
        img.addEventListener('error', () => {
          img.replaceWith(createFallbackTabIcon(false));
        }, { once: true });
        item.appendChild(img);
      } else {
        item.appendChild(createFallbackTabIcon(Boolean(tab.isHome)));
      }

      const title = document.createElement('span');
      title.className = 'tab-title';
      title.textContent = tab.title || '新しいタブ';
      item.appendChild(title);

      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'tab-close-btn';
      closeBtn.setAttribute('aria-label', `${tab.title || 'タブ'}を閉じる`);
      closeBtn.appendChild(createCloseIcon());
      closeBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        api.closeTab(tab.id);
      });
      item.appendChild(closeBtn);

      item.addEventListener('click', () => {
        api.switchTab(tab.id);
      });
      item.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          api.switchTab(tab.id);
        }
      });

      strip.appendChild(item);
    });
  }

  /**
   * メインプロセスから受け取った全体状態をシェルUIへ反映する
   * @param {object} state シェル状態オブジェクト
   */
  function applyState(state) {
    if (!state) return;
    renderTabs(state.tabs || [], state.activeTabId);

    const backBtn = document.getElementById('btn-back');
    const fwdBtn = document.getElementById('btn-forward');
    if (backBtn) backBtn.disabled = !state.canGoBack;
    if (fwdBtn) fwdBtn.disabled = !state.canGoForward;

    if (urlInput && !isEditingAddress) {
      urlInput.value = state.activeUrl === 'nco-home://start' ? '' : state.activeUrl || '';
    }

    const badge = document.getElementById('nco-badge');
    if (badge) {
      const text = String(state.badgeText || '').trim();
      badge.hidden = !text;
      badge.textContent = text;
    }

    const sidePanelBtn = document.getElementById('btn-side-panel');
    if (sidePanelBtn) {
      sidePanelBtn.setAttribute('aria-pressed', state.sidePanelOpen ? 'true' : 'false');
    }

    const topmostBtn = document.getElementById('btn-topmost');
    if (topmostBtn) {
      topmostBtn.setAttribute('aria-pressed', state.alwaysOnTop ? 'true' : 'false');
    }

    const windowFsBtn = document.getElementById('btn-window-fullscreen');
    if (windowFsBtn) {
      const isFsActive = Boolean(state.windowFullscreenActive || state.osFullScreenActive);
      windowFsBtn.setAttribute('aria-pressed', isFsActive ? 'true' : 'false');
    }
  }

  function bindEvents() {
    document.getElementById('btn-new-tab')?.addEventListener('click', () => api.newTab());
    document.getElementById('btn-back')?.addEventListener('click', () => api.goBack());
    document.getElementById('btn-forward')?.addEventListener('click', () => api.goForward());
    document.getElementById('btn-reload')?.addEventListener('click', () => api.reload());
    document.getElementById('btn-home')?.addEventListener('click', () => api.goHome());
    document.getElementById('btn-settings')?.addEventListener('click', () => api.openSettings());
    document.getElementById('btn-nco-popup')?.addEventListener('click', () => api.openNcoPopup());
    document.getElementById('btn-side-panel')?.addEventListener('click', () => api.toggleSidePanel());
    document.getElementById('btn-topmost')?.addEventListener('click', () => api.toggleAlwaysOnTop());
    document.getElementById('btn-window-fullscreen')?.addEventListener('click', () =>
      api.toggleWindowFullscreen()
    );

    urlInput?.addEventListener('focus', () => {
      isEditingAddress = true;
      urlInput.select();
    });
    urlInput?.addEventListener('blur', () => {
      isEditingAddress = false;
    });

    document.getElementById('address-form')?.addEventListener('submit', (event) => {
      event.preventDefault();
      isEditingAddress = false;
      api.navigate(urlInput ? urlInput.value : '');
      urlInput?.blur();
    });

    api.onStateChanged((state) => applyState(state));
  }

  document.addEventListener('DOMContentLoaded', async () => {
    bindEvents();
    const initialState = await api.getState();
    applyState(initialState);
  });
})();
