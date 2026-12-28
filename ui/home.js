/* ビジュアル配信ランチャー＆設定画面クライアントスクリプト */

(() => {
  'use strict';

  const api = window.ncoHomeApi;
  let currentStatus = null;
  let currentUpdateState = null;
  let lastRestartRequired = false;
  let activeNav = 'all';
  let requestedInitialView = null;
  let hasInitialRendered = false;
  let searchQuery = '';
  let noticeTimer = null;

  /**
   * 上部通知バナーへメッセージを表示する
   * @param {string} message メッセージ本文
   * @param {'info'|'accent'|'error'} [tone] 通知トーン
   * @param {number} [durationMs] 自動非表示までの時間（0で固定）
   * @param {{ showRelaunch?: boolean }} [options] 追加表示オプション
   */
  function showNotice(message, tone = 'info', durationMs = 5000, options = {}) {
    const region = document.getElementById('notice-region');
    const textEl = document.getElementById('notice-message');
    const relaunchBtn = document.getElementById('btn-notice-relaunch');
    if (!region || !textEl) return;

    if (noticeTimer) {
      clearTimeout(noticeTimer);
      noticeTimer = null;
    }
    textEl.textContent = message;
    if (relaunchBtn) {
      relaunchBtn.hidden = !Boolean(options && options.showRelaunch);
    }
    region.classList.remove('notice-error', 'notice-accent');
    if (tone === 'error') region.classList.add('notice-error');
    if (tone === 'accent') region.classList.add('notice-accent');
    region.hidden = false;

    if (durationMs > 0) {
      noticeTimer = setTimeout(() => {
        region.hidden = true;
      }, durationMs);
    }
  }

  function hideNotice() {
    const region = document.getElementById('notice-region');
    const relaunchBtn = document.getElementById('btn-notice-relaunch');
    if (relaunchBtn) relaunchBtn.hidden = true;
    if (region) region.hidden = true;
  }

  /**
   * ピン留め星アイコンの SVG 要素を生成する
   * @returns {SVGElement} SVG要素
   */
  function createStarSvg() {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'tile-svg tile-svg-star');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute(
      'd',
      'M12 2.5l2.92 5.91 6.53.95-4.73 4.6 1.12 6.5L12 17.39 6.16 20.46l1.12-6.5-4.73-4.6 6.53-.95L12 2.5z'
    );
    svg.appendChild(path);
    return svg;
  }

  /**
   * 別タブ起動アイコンの SVG 要素を生成する
   * @returns {SVGElement} SVG要素
   */
  function createNewTabSvg() {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'tile-svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const p1 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p1.setAttribute('d', 'M14 4h6v6');
    const p2 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p2.setAttribute('d', 'M10 14L20 4');
    const p3 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p3.setAttribute('d', 'M19 13v6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h6');
    svg.appendChild(p1);
    svg.appendChild(p2);
    svg.appendChild(p3);
    return svg;
  }

  async function openTargetUrl(url, newTab = false) {
    if (!api) return;
    try {
      const res = await api.openUrl(url, newTab);
      if (currentStatus && res && Array.isArray(res.recentServiceIds)) {
        currentStatus.config.recentServiceIds = res.recentServiceIds;
      }
    } catch (error) {
      showNotice(error.message || 'ページを開けませんでした。', 'error', 6000);
    }
  }

  async function handleTogglePin(serviceId) {
    if (!api || !currentStatus) return;
    try {
      const res = await api.togglePinService(serviceId);
      currentStatus.config.pinnedServiceIds = res.pinnedServiceIds;
      renderLauncher();
      showNotice(
        res.pinned ? '「よく使うサービス」に固定しました。' : '固定を解除しました。',
        'info',
        2500
      );
    } catch (error) {
      showNotice(error.message || 'ピン留め更新に失敗しました。', 'error', 5000);
    }
  }

  function createTileSubActions(service, isPinned) {
    const actions = document.createElement('div');
    actions.className = 'tile-sub-actions';

    const pinBtn = document.createElement('button');
    pinBtn.type = 'button';
    pinBtn.className = 'icon-action-btn' + (isPinned ? ' is-pinned' : '');
    pinBtn.title = isPinned ? '固定を解除' : 'よく使うサービスに固定';
    pinBtn.setAttribute('aria-label', `${service.name}を${isPinned ? '固定解除' : '固定'}`);
    pinBtn.setAttribute('aria-pressed', isPinned ? 'true' : 'false');
    pinBtn.appendChild(createStarSvg());
    pinBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      handleTogglePin(service.id);
    });

    const newTabBtn = document.createElement('button');
    newTabBtn.type = 'button';
    newTabBtn.className = 'icon-action-btn';
    newTabBtn.title = '新しいタブで開く';
    newTabBtn.setAttribute('aria-label', `${service.name}を新しいタブで開く`);
    newTabBtn.appendChild(createNewTabSvg());
    newTabBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      openTargetUrl(service.url, true);
    });

    actions.appendChild(pinBtn);
    actions.appendChild(newTabBtn);
    return actions;
  }

  function createCoverTile(service, isPinned, isMostRecent) {
    const article = document.createElement('article');
    article.className = 'cover-tile';

    const coverBtn = document.createElement('button');
    coverBtn.type = 'button';
    coverBtn.className = 'cover-launch-area';
    coverBtn.setAttribute('aria-label', `${service.name}を開く`);
    coverBtn.addEventListener('click', () => openTargetUrl(service.url, false));

    const coverImg = document.createElement('img');
    coverImg.className = 'cover-image';
    coverImg.src = service.coverPath;
    coverImg.alt = `${service.name} カバー画像`;
    coverBtn.appendChild(coverImg);

    if (isMostRecent) {
      const chip = document.createElement('span');
      chip.className = 'recent-chip';
      chip.textContent = '前回視聴';
      coverBtn.appendChild(chip);
    }

    const metaBar = document.createElement('div');
    metaBar.className = 'cover-meta-bar';

    const mainBtn = document.createElement('button');
    mainBtn.type = 'button';
    mainBtn.className = 'tile-main-trigger';
    mainBtn.addEventListener('click', () => openTargetUrl(service.url, false));

    const icon = document.createElement('img');
    icon.className = 'tile-icon-sm';
    icon.src = service.iconPath;
    icon.alt = '';
    mainBtn.appendChild(icon);

    const copy = document.createElement('div');
    copy.className = 'tile-copy';

    const nameEl = document.createElement('span');
    nameEl.className = 'tile-name';
    nameEl.textContent = service.name;
    copy.appendChild(nameEl);

    const tagEl = document.createElement('span');
    tagEl.className = 'tile-tag';
    tagEl.textContent = service.shortTag || service.category;
    copy.appendChild(tagEl);

    mainBtn.appendChild(copy);
    metaBar.appendChild(mainBtn);
    metaBar.appendChild(createTileSubActions(service, isPinned));

    article.appendChild(coverBtn);
    article.appendChild(metaBar);
    return article;
  }

  function createCompactTile(service, isPinned) {
    const article = document.createElement('article');
    article.className = 'compact-tile';

    const mainBtn = document.createElement('button');
    mainBtn.type = 'button';
    mainBtn.className = 'tile-main-trigger';
    mainBtn.addEventListener('click', () => openTargetUrl(service.url, false));

    const icon = document.createElement('img');
    icon.className = 'tile-icon-lg';
    icon.src = service.iconPath;
    icon.alt = '';
    mainBtn.appendChild(icon);

    const copy = document.createElement('div');
    copy.className = 'tile-copy';

    const nameEl = document.createElement('span');
    nameEl.className = 'tile-name';
    nameEl.textContent = service.name;
    copy.appendChild(nameEl);

    const tagEl = document.createElement('span');
    tagEl.className = 'tile-tag';
    tagEl.textContent = service.shortTag || service.category;
    copy.appendChild(tagEl);

    mainBtn.appendChild(copy);
    article.appendChild(mainBtn);
    article.appendChild(createTileSubActions(service, isPinned));
    return article;
  }

  function renderNavCounts() {
    if (!currentStatus) return;
    const services = currentStatus.services || [];
    const setCount = (id, num) => {
      const el = document.getElementById(id);
      if (el) el.textContent = String(num);
    };
    setCount('count-all', services.length);
    setCount('count-anime', services.filter((s) => s.category === 'アニメ・国内専門配信').length);
    setCount('count-vod', services.filter((s) => s.category === '総合VOD・映画・ドラマ').length);
    setCount('count-broadcast', services.filter((s) => s.category === '放送見逃し・ニコニコ・ローカル再生').length);
    setCount('count-bookmarks', (currentStatus.config.bookmarks || []).length);
  }

  function renderLauncher() {
    if (!currentStatus) return;
    const services = currentStatus.services || [];
    const pinnedIds = currentStatus.config.pinnedServiceIds || [];
    const recentIds = currentStatus.config.recentServiceIds || [];
    const mostRecentId = recentIds[0] || null;
    const normalizedQuery = searchQuery.trim().toLowerCase();

    const featuredSection = document.getElementById('featured-section');
    const featuredGrid = document.getElementById('featured-grid');
    const pinnedCountEl = document.getElementById('pinned-count');
    const directoryHeading = document.getElementById('directory-heading');
    const servicesContainer = document.getElementById('services-container');
    const visibleCountEl = document.getElementById('visible-count');
    const emptyEl = document.getElementById('services-empty');
    const titleEl = document.getElementById('launcher-title');
    const subtitleEl = document.getElementById('launcher-subtitle');

    if (!servicesContainer || !featuredGrid || !featuredSection) return;

    const isAllView = activeNav === 'all';
    const showFeatured = isAllView && !normalizedQuery && pinnedIds.length > 0;

    // タイトルとサブタイトルを現在カテゴリに同期
    if (titleEl && subtitleEl) {
      if (normalizedQuery) {
        titleEl.textContent = '配信サービスを検索';
        subtitleEl.textContent = isAllView
          ? `「${searchQuery.trim()}」に一致するサービスを表示しています。`
          : `カテゴリ「${activeNav}」内で「${searchQuery.trim()}」に一致するサービスを表示しています。`;
      } else if (isAllView) {
        titleEl.textContent = '配信サービスを選択';
        subtitleEl.textContent = 'クリックするとその場で開きます。星ボタンで上段に固定できます。';
      } else {
        titleEl.textContent = activeNav;
        subtitleEl.textContent = '選択中のカテゴリに属するサービスをカバー付きで表示しています。';
      }
    }

    // 上段：よく使う（ピン留め）ワイドカバー表示
    featuredSection.hidden = !showFeatured;
    featuredGrid.textContent = '';
    if (showFeatured) {
      const pinnedServices = pinnedIds
        .map((id) => services.find((svc) => svc.id === id))
        .filter(Boolean);
      if (pinnedCountEl) pinnedCountEl.textContent = String(pinnedServices.length);
      pinnedServices.forEach((svc) => {
        featuredGrid.appendChild(createCoverTile(svc, true, svc.id === mostRecentId));
      });
    }

    // 下段：フィルタ済みサービス一覧
    const filtered = services.filter((svc) => {
      if (!isAllView && svc.category !== activeNav) return false;
      if (!normalizedQuery) return true;
      const haystack = `${svc.name} ${svc.shortTag || ''} ${svc.domain} ${svc.category}`.toLowerCase();
      return haystack.includes(normalizedQuery);
    });

    if (directoryHeading) {
      directoryHeading.textContent = isAllView ? 'すべての対応サービス' : 'サービス一覧';
    }
    if (visibleCountEl) visibleCountEl.textContent = String(filtered.length);

    const useCoverCards = !isAllView;
    servicesContainer.className = useCoverCards ? 'featured-grid' : 'compact-grid';
    servicesContainer.textContent = '';

    filtered.forEach((svc) => {
      const isPinned = pinnedIds.includes(svc.id);
      if (useCoverCards) {
        servicesContainer.appendChild(createCoverTile(svc, isPinned, svc.id === mostRecentId));
      } else {
        servicesContainer.appendChild(createCompactTile(svc, isPinned));
      }
    });

    if (emptyEl) emptyEl.hidden = filtered.length > 0;
  }

  function renderBookmarks() {
    if (!currentStatus) return;
    const container = document.getElementById('bookmarks-container');
    if (!container) return;
    const bookmarks = currentStatus.config.bookmarks || [];
    container.textContent = '';
    renderNavCounts();

    if (bookmarks.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'bookmark-empty';
      empty.textContent = 'まだブックマークはありません。右上の「ブックマークを追加」から登録できます。';
      container.appendChild(empty);
      return;
    }

    const list = document.createElement('ul');
    list.className = 'service-list';

    bookmarks.forEach((item) => {
      const row = document.createElement('li');
      row.className = 'bookmark-row';

      const info = document.createElement('div');
      info.className = 'bookmark-info';

      const nameEl = document.createElement('span');
      nameEl.className = 'tile-name';
      nameEl.textContent = item.title;

      const urlEl = document.createElement('span');
      urlEl.className = 'bookmark-domain';
      urlEl.textContent = item.url;

      info.appendChild(nameEl);
      info.appendChild(urlEl);

      const actions = document.createElement('div');
      actions.className = 'bookmark-actions';

      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'btn btn-secondary';
      openBtn.textContent = '開く';
      openBtn.addEventListener('click', () => openTargetUrl(item.url, false));

      const deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = 'btn-text btn-text-danger';
      deleteBtn.textContent = '削除';
      deleteBtn.addEventListener('click', async () => {
        try {
          const data = await api.removeBookmark(item.id);
          currentStatus.config.bookmarks = data.bookmarks;
          renderBookmarks();
          showNotice('ブックマークを削除しました。', 'info', 3000);
        } catch (error) {
          showNotice(error.message || '削除に失敗しました。', 'error', 6000);
        }
      });

      actions.appendChild(openBtn);
      actions.appendChild(deleteBtn);
      row.appendChild(info);
      row.appendChild(actions);
      list.appendChild(row);
    });

    container.appendChild(list);
  }

  function switchNavigation(navKey) {
    activeNav = navKey;
    document.querySelectorAll('.nav-item').forEach((btn) => {
      const matched = btn.dataset.nav === navKey;
      btn.classList.toggle('is-active', matched);
      if (matched) {
        btn.setAttribute('aria-current', 'page');
      } else {
        btn.removeAttribute('aria-current');
      }
    });

    const launcherView = document.getElementById('view-launcher');
    const bookmarksView = document.getElementById('view-bookmarks');
    const settingsView = document.getElementById('view-settings');

    if (launcherView) launcherView.hidden = navKey === 'bookmarks' || navKey === 'settings';
    if (bookmarksView) bookmarksView.hidden = navKey !== 'bookmarks';
    if (settingsView) settingsView.hidden = navKey !== 'settings';

    if (navKey === 'bookmarks') {
      renderBookmarks();
    } else if (navKey !== 'settings') {
      renderLauncher();
    }
  }

  function updateTopmostUi(active) {
    const btn = document.getElementById('btn-toggle-topmost');
    if (!btn) return;
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    btn.textContent = active ? '最前面固定を解除' : '最前面固定を切り替え';
  }

  function updateResolutionUi(preset) {
    const metricEl = document.getElementById('metric-resolution');
    if (metricEl) {
      metricEl.textContent = String(preset).replace('x', '×');
    }
    document.querySelectorAll('.preset-btn').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.preset === preset);
    });
  }

  const DEFAULT_CHROMIUM_UPDATE_HINT =
    '適用前に動作互換性を自動検証し、失敗時は元の版を維持します。';
  const STORE_CHROMIUM_UPDATE_HINT =
    'Microsoft Store 版の内蔵 Chromium はストア経由で自動更新されます。';

  /**
   * Microsoft Store 版の実行状態に応じて Chromium 自動更新設定 UI を制御する
   * @param {boolean} isWindowsStore Microsoft Store ランタイムかどうか
   */
  function syncChromiumAutoUpdateControl(isWindowsStore) {
    const autoUpdateCrChk = document.getElementById('chk-auto-update-chromium');
    if (!autoUpdateCrChk) return;
    const optionContainer = autoUpdateCrChk.closest('.checkbox-option');
    const hintEl = optionContainer ? optionContainer.querySelector('.option-hint') : null;
    if (isWindowsStore) {
      autoUpdateCrChk.checked = false;
      autoUpdateCrChk.disabled = true;
      if (hintEl) {
        hintEl.textContent = STORE_CHROMIUM_UPDATE_HINT;
      }
      return;
    }
    autoUpdateCrChk.disabled = false;
    if (currentStatus && currentStatus.config) {
      autoUpdateCrChk.checked = currentStatus.config.autoUpdateChromium !== false;
    }
    if (hintEl) {
      hintEl.textContent = DEFAULT_CHROMIUM_UPDATE_HINT;
    }
  }

  function applyStatusToUi(status) {
    currentStatus = status;
    const config = status.config;

    const modeDot = document.getElementById('status-render-dot');
    const modeText = document.getElementById('status-render-text');
    const isRdpSoftware = config.renderMode === 'rdp_software';
    if (modeDot && modeText) {
      modeDot.classList.toggle('status-dot-active', !isRdpSoftware);
      modeDot.classList.toggle('status-dot-warn', isRdpSoftware);
      modeText.textContent = isRdpSoftware ? '黒画面回避 有効' : 'ローカルGPUモード';
    }

    const sessionDot = document.getElementById('status-session-dot');
    const sessionText = document.getElementById('status-session-text');
    if (sessionDot && sessionText) {
      sessionDot.classList.toggle('status-dot-active', Boolean(status.session.isRemoteSession));
      sessionText.textContent = status.session.sessionLabel;
    }

    const navVerEl = document.getElementById('nav-app-version');
    if (navVerEl) navVerEl.textContent = status.appVersion || '2.2.0';

    const creditVerEl = document.getElementById('credit-app-version');
    if (creditVerEl) creditVerEl.textContent = status.appVersion || '2.2.0';

    const extVerEl = document.getElementById('info-extension-version');
    if (extVerEl) extVerEl.textContent = (status.extension && status.extension.version) || 'unknown';

    const chromeVerEl = document.getElementById('info-chromium-version');
    if (chromeVerEl) chromeVerEl.textContent = status.chromiumVersion || '-';

    const extIdEl = document.getElementById('info-extension-id');
    if (extIdEl) extIdEl.textContent = status.extensionId;

    const widevineEl = document.getElementById('info-widevine-state');
    if (widevineEl) {
      const stateMap = {
        ready: '準備完了（Castlabs ECS）',
        warning: '待機中（一部制限の可能性）',
        unavailable: 'モジュール未検出',
      };
      widevineEl.textContent = stateMap[status.widevine && status.widevine.state] || '初期化中';
    }

    updateTopmostUi(Boolean(config.alwaysOnTop));
    updateResolutionUi(String(config.defaultWindowPreset));

    const modeRadio = document.querySelector(`input[name="renderMode"][value="${config.renderMode}"]`);
    if (modeRadio) modeRadio.checked = true;

    const throttleChk = document.getElementById('chk-prevent-throttle');
    if (throttleChk) throttleChk.checked = Boolean(config.preventBackgroundThrottling);

    const autoSyncChk = document.getElementById('chk-auto-sync');
    if (autoSyncChk) autoSyncChk.checked = Boolean(config.autoSyncChromeExtension);

    const autoCheckUpdatesChk = document.getElementById('chk-auto-check-updates');
    if (autoCheckUpdatesChk) autoCheckUpdatesChk.checked = config.autoCheckUpdates !== false;

    const autoUpdateNcoChk = document.getElementById('chk-auto-update-nco');
    if (autoUpdateNcoChk) autoUpdateNcoChk.checked = config.autoUpdateNcoOverlay !== false;

    const autoUpdateCrChk = document.getElementById('chk-auto-update-chromium');
    if (autoUpdateCrChk) autoUpdateCrChk.checked = config.autoUpdateChromium !== false;
    syncChromiumAutoUpdateControl(Boolean(status && status.isWindowsStore));

    const videoFsInWindowChk = document.getElementById('chk-video-fullscreen-in-window');
    if (videoFsInWindowChk) videoFsInWindowChk.checked = config.videoFullscreenInWindow !== false;

    const showSupportChk = document.getElementById('chk-show-support');
    if (showSupportChk) showSupportChk.checked = !config.hideSupportLink;

    const appFooter = document.getElementById('app-footer');
    const supportArea = document.getElementById('footer-support-area');
    const hideSupport = Boolean(config.hideSupportLink);
    if (appFooter) appFooter.hidden = hideSupport;
    if (supportArea) supportArea.hidden = hideSupport;

    const supportLink = document.getElementById('link-ofuse-support');
    if (supportLink && status.supportUrl) supportLink.href = status.supportUrl;

    renderNavCounts();
    renderLauncher();
    renderBookmarks();
  }

  /**
   * コンポーネント単位の更新状態から表示用ラベル文字列を生成する
   * @param {object|null|undefined} compState コンポーネント状態
   * @param {boolean} isChecking 全体確認中フラグ
   * @returns {string} 日本語状態ラベル
   */
  function formatComponentUpdateLabel(compState, isChecking) {
    if (!compState) return '未確認';
    if (isChecking && compState.status !== 'applied' && compState.status !== 'managed_by_store') {
      return '確認中';
    }
    switch (compState.status) {
      case 'managed_by_store':
        return 'Microsoft Store で自動管理';
      case 'up_to_date':
        return '最新です';
      case 'available':
        return compState.latestVersion ? `v${compState.latestVersion} が利用可能` : '更新が利用可能';
      case 'downloading':
        return `ダウンロード中 ${Number(compState.progressPercent) || 0}%`;
      case 'verifying':
        return '互換性検証中...';
      case 'applied':
        return '再起動で適用';
      case 'error':
        return compState.error || '確認エラー';
      default:
        return '未確認';
    }
  }

  /**
   * アップデート状態オブジェクトを画面の診断項目・ボタン・通知へ同期反映する
   * @param {object} state アップデート状態
   */
  function applyUpdateStateToUi(state) {
    if (!state || typeof state !== 'object') return;
    currentUpdateState = state;

    const crCurrentEl = document.getElementById('update-chromium-current');
    const crStatusEl = document.getElementById('update-chromium-status');
    const ncoCurrentEl = document.getElementById('update-nco-current');
    const ncoStatusEl = document.getElementById('update-nco-status');
    const checkBtn = document.getElementById('btn-check-updates');
    const applyBtn = document.getElementById('btn-apply-updates');
    const relaunchBtn = document.getElementById('btn-relaunch-for-update');

    const cr = state.chromium || {};
    const nco = state.ncoverlay || {};
    const isStoreManaged = Boolean(
      state.isWindowsStore ||
        cr.status === 'managed_by_store' ||
        (currentStatus && currentStatus.isWindowsStore)
    );
    syncChromiumAutoUpdateControl(isStoreManaged);

    if (crCurrentEl) {
      crCurrentEl.textContent = cr.currentChromiumVersion || '-';
    }
    if (ncoCurrentEl) {
      ncoCurrentEl.textContent = nco.currentVersion ? `v${nco.currentVersion}` : '-';
    }

    const applyStatusTone = (el, compState) => {
      if (!el) return;
      el.classList.remove('diag-ok', 'diag-warn');
      el.textContent = formatComponentUpdateLabel(compState, Boolean(state.checking));
      if (compState && (compState.status === 'up_to_date' || compState.status === 'applied')) {
        el.classList.add('diag-ok');
      } else if (compState && (compState.status === 'available' || compState.status === 'error')) {
        el.classList.add('diag-warn');
      }
    };

    applyStatusTone(crStatusEl, cr);
    applyStatusTone(ncoStatusEl, nco);

    const busy = Boolean(state.checking || state.applying);
    const hasAvailable = Boolean(
      (nco.status === 'available' && nco.hasUpdate) ||
        (!isStoreManaged && cr.status === 'available' && cr.hasUpdate)
    );

    if (checkBtn) {
      checkBtn.disabled = busy;
      checkBtn.textContent = state.checking ? '最新バージョンを確認中...' : '今すぐアップデートを確認';
    }
    if (applyBtn) {
      applyBtn.hidden = busy || !hasAvailable;
      applyBtn.disabled = busy;
    }
    if (relaunchBtn) {
      relaunchBtn.hidden = !state.restartRequired;
      relaunchBtn.disabled = Boolean(state.applying);
    }

    const restartNowRequired = Boolean(state.restartRequired);
    if (!lastRestartRequired && restartNowRequired) {
      showNotice('アップデートの準備が完了しました。', 'accent', 0, { showRelaunch: true });
    }
    lastRestartRequired = restartNowRequired;
  }

  async function runDiagnostics() {
    const widevineEl = document.getElementById('diag-widevine');
    const rendererEl = document.getElementById('diag-renderer');
    const button = document.getElementById('btn-run-diagnostics');

    if (button) button.disabled = true;
    if (widevineEl) widevineEl.textContent = '計測中...';
    if (rendererEl) rendererEl.textContent = '計測中...';

    if (widevineEl) {
      widevineEl.classList.remove('diag-ok', 'diag-warn');
      if (!navigator.requestMediaKeySystemAccess) {
        widevineEl.textContent = 'API非対応';
        widevineEl.classList.add('diag-warn');
      } else {
        try {
          await navigator.requestMediaKeySystemAccess('com.widevine.alpha', [
            {
              initDataTypes: ['cenc'],
              videoCapabilities: [
                {
                  contentType: 'video/mp4; codecs="avc1.42E01E"',
                  robustness: 'SW_SECURE_CRYPTO',
                },
              ],
            },
          ]);
          widevineEl.textContent = '利用可能（L3適合）';
          widevineEl.classList.add('diag-ok');
        } catch (_err) {
          widevineEl.textContent = '利用不可（再起動・設定確認を推奨）';
          widevineEl.classList.add('diag-warn');
        }
      }
    }

    if (rendererEl) {
      rendererEl.classList.remove('diag-ok', 'diag-warn');
      try {
        const canvas = document.createElement('canvas');
        const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
        if (!gl) {
          rendererEl.textContent = 'ソフトウェア描画（WebGL無効）';
          rendererEl.classList.add('diag-ok');
        } else {
          const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
          const rendererName = debugInfo
            ? String(gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL))
            : String(gl.getParameter(gl.RENDERER));
          const isSoftware = /swiftshader|software|llvmpipe|basic render/i.test(rendererName);
          rendererEl.textContent = isSoftware
            ? 'ソフトウェア描画（RDP適合）'
            : `GPU描画（${rendererName.slice(0, 32)}）`;
          rendererEl.classList.add(isSoftware ? 'diag-ok' : 'diag-warn');
        }
      } catch (_err) {
        rendererEl.textContent = '取得できませんでした';
      }
    }

    if (button) button.disabled = false;
    showNotice('DRM再生互換性と描画レンダラーの診断が完了しました。', 'info', 4000);
  }

  async function updateSupportVisibility(hide) {
    if (!api) return;
    try {
      const res = await api.updateSettings({ hideSupportLink: hide }, false);
      if (currentStatus) currentStatus.config = res.config;
      const appFooter = document.getElementById('app-footer');
      const area = document.getElementById('footer-support-area');
      const chk = document.getElementById('chk-show-support');
      if (appFooter) appFooter.hidden = Boolean(hide);
      if (area) area.hidden = Boolean(hide);
      if (chk) chk.checked = !hide;
      showNotice(
        hide ? '開発支援リンクを非表示にしました。設定画面から再表示できます。' : '開発支援リンクを表示しました。',
        'info',
        3500
      );
    } catch (error) {
      showNotice(error.message || '設定の保存に失敗しました。', 'error', 6000);
    }
  }

  function bindEvents() {
    document.getElementById('btn-dismiss-notice')?.addEventListener('click', hideNotice);

    // 左ナビ切り替え
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        const navKey = btn.dataset.nav;
        if (navKey) switchNavigation(navKey);
      });
    });

    // 検索絞り込み
    const searchInput = document.getElementById('service-search-input');
    searchInput?.addEventListener('input', () => {
      searchQuery = searchInput.value || '';
      if (activeNav === 'bookmarks' || activeNav === 'settings') {
        switchNavigation('all');
      } else {
        renderLauncher();
      }
    });
    document.getElementById('btn-clear-search')?.addEventListener('click', () => {
      searchQuery = '';
      if (searchInput) searchInput.value = '';
      renderLauncher();
    });

    // ブックマーク追加フォーム開閉
    const bookmarkForm = document.getElementById('bookmark-form');
    document.getElementById('btn-toggle-bookmark-form')?.addEventListener('click', () => {
      if (!bookmarkForm) return;
      bookmarkForm.hidden = !bookmarkForm.hidden;
      if (!bookmarkForm.hidden) {
        document.getElementById('input-bookmark-title')?.focus();
      }
    });
    document.getElementById('btn-cancel-bookmark-form')?.addEventListener('click', () => {
      if (bookmarkForm) bookmarkForm.hidden = true;
    });

    bookmarkForm?.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!api) return;
      const titleInput = document.getElementById('input-bookmark-title');
      const urlInput = document.getElementById('input-bookmark-url');
      try {
        const res = await api.addBookmark(
          titleInput ? titleInput.value : '',
          urlInput ? urlInput.value : ''
        );
        currentStatus.config.bookmarks = res.bookmarks;
        renderBookmarks();
        if (titleInput) titleInput.value = '';
        if (urlInput) urlInput.value = '';
        bookmarkForm.hidden = true;
        showNotice('ブックマークを追加しました。', 'info', 3000);
      } catch (error) {
        showNotice(error.message || '追加に失敗しました。', 'error', 6000);
      }
    });

    // OFUSE 開発支援リンク（アプリ内新規タブ）
    document.getElementById('link-ofuse-support')?.addEventListener('click', (event) => {
      event.preventDefault();
      const href = event.currentTarget.getAttribute('href');
      if (href) openTargetUrl(href, true);
    });

    document.getElementById('btn-open-sidepanel')?.addEventListener('click', () => {
      api?.openSidePanel();
    });

    document.getElementById('btn-toggle-window-fullscreen')?.addEventListener('click', async () => {
      if (!api) return;
      try {
        await api.applyWindowAction({ toggleWindowFullscreen: true });
      } catch (error) {
        showNotice(error.message || 'ウィンドウ全画面の切り替えに失敗しました。', 'error', 6000);
      }
    });

    document.getElementById('btn-toggle-topmost')?.addEventListener('click', async () => {
      if (!api || !currentStatus) return;
      const nextState = !currentStatus.config.alwaysOnTop;
      try {
        const res = await api.applyWindowAction({ alwaysOnTop: nextState });
        currentStatus.config.alwaysOnTop = Boolean(res.config.alwaysOnTop);
        updateTopmostUi(currentStatus.config.alwaysOnTop);
        showNotice(nextState ? 'ウィンドウを最前面に固定しました。' : '最前面固定を解除しました。', 'info', 3000);
      } catch (error) {
        showNotice(error.message || '切り替えに失敗しました。', 'error', 6000);
      }
    });

    document.querySelectorAll('.preset-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!api) return;
        const preset = btn.dataset.preset;
        if (!preset) return;
        try {
          const res = await api.applyWindowAction({ windowPreset: preset });
          if (currentStatus) currentStatus.config.defaultWindowPreset = res.config.defaultWindowPreset;
          updateResolutionUi(res.config.defaultWindowPreset);
          showNotice(`ウィンドウ解像度を ${preset.replace('x', '×')} に変更しました。`, 'info', 3000);
        } catch (error) {
          showNotice(error.message || '解像度変更に失敗しました。', 'error', 6000);
        }
      });
    });

    document.getElementById('settings-form')?.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!api) return;
      const selectedMode = document.querySelector('input[name="renderMode"]:checked');
      const throttleChk = document.getElementById('chk-prevent-throttle');
      const autoSyncChk = document.getElementById('chk-auto-sync');
      const videoFsInWindowChk = document.getElementById('chk-video-fullscreen-in-window');
      const showSupportChk = document.getElementById('chk-show-support');
      try {
        showNotice('設定を保存し、アプリを再起動しています...', 'accent', 0);
        await api.updateSettings(
          {
            renderMode: selectedMode ? selectedMode.value : 'local_gpu',
            preventBackgroundThrottling: throttleChk ? throttleChk.checked : true,
            autoSyncChromeExtension: autoSyncChk ? autoSyncChk.checked : true,
            videoFullscreenInWindow: videoFsInWindowChk ? videoFsInWindowChk.checked : true,
            hideSupportLink: showSupportChk ? !showSupportChk.checked : false,
          },
          true
        );
      } catch (error) {
        showNotice(error.message || '設定の保存に失敗しました。', 'error', 7000);
      }
    });

    document
      .getElementById('chk-video-fullscreen-in-window')
      ?.addEventListener('change', async (event) => {
        if (!api) return;
        const checked = Boolean(event.target.checked);
        try {
          const res = await api.updateSettings({ videoFullscreenInWindow: checked }, false);
          if (currentStatus) currentStatus.config = res.config;
          showNotice(
            checked
              ? '動画の全画面をウィンドウ内に収める設定を有効にしました（即時反映）。'
              : '動画の全画面をOSモニター全体へ広げる設定に変更しました（即時反映）。',
            'info',
            3500
          );
        } catch (error) {
          event.target.checked = !checked;
          showNotice(error.message || '設定の保存に失敗しました。', 'error', 6000);
        }
      });

    document.getElementById('chk-show-support')?.addEventListener('change', (event) => {
      updateSupportVisibility(!event.target.checked);
    });

    const bindImmediateBooleanSetting = (elementId, configKey, labelText) => {
      document.getElementById(elementId)?.addEventListener('change', async (event) => {
        if (!api) return;
        if (configKey === 'autoUpdateChromium' && currentStatus && currentStatus.isWindowsStore) {
          event.target.checked = false;
          event.target.disabled = true;
          return;
        }
        const checked = Boolean(event.target.checked);
        try {
          const res = await api.updateSettings({ [configKey]: checked }, false);
          if (currentStatus) currentStatus.config = res.config;
          showNotice(
            `${labelText}を${checked ? '有効' : '無効'}にしました。`,
            'info',
            3000
          );
        } catch (error) {
          event.target.checked = !checked;
          showNotice(error.message || '設定の保存に失敗しました。', 'error', 6000);
        }
      });
    };

    bindImmediateBooleanSetting(
      'chk-auto-check-updates',
      'autoCheckUpdates',
      '起動時の最新バージョン自動確認'
    );
    bindImmediateBooleanSetting(
      'chk-auto-update-nco',
      'autoUpdateNcoOverlay',
      'NCOverlay の自動更新'
    );
    bindImmediateBooleanSetting(
      'chk-auto-update-chromium',
      'autoUpdateChromium',
      '内蔵 Chromium の自動更新'
    );

    document.getElementById('btn-check-updates')?.addEventListener('click', async () => {
      if (!api) return;
      try {
        const nextState = await api.checkUpdates();
        applyUpdateStateToUi(nextState);
        if (nextState.error) {
          showNotice(nextState.error, 'error', 6000);
        }
      } catch (error) {
        showNotice(error.message || 'アップデートの確認に失敗しました。', 'error', 6000);
      }
    });

    document.getElementById('btn-apply-updates')?.addEventListener('click', async () => {
      if (!api) return;
      try {
        const nextState = await api.applyUpdates('all');
        applyUpdateStateToUi(nextState);
      } catch (error) {
        showNotice(error.message || 'アップデートの適用に失敗しました。', 'error', 6000);
      }
    });

    const handleRelaunchForUpdate = async () => {
      if (!api) return;
      try {
        showNotice('アップデートを適用するため、アプリを再起動しています...', 'accent', 0);
        await api.relaunchApp();
      } catch (error) {
        showNotice(error.message || '再起動に失敗しました。', 'error', 6000);
      }
    };
    document.getElementById('btn-relaunch-for-update')?.addEventListener('click', handleRelaunchForUpdate);
    document.getElementById('btn-notice-relaunch')?.addEventListener('click', handleRelaunchForUpdate);

    document.getElementById('btn-run-diagnostics')?.addEventListener('click', runDiagnostics);

    document.getElementById('btn-sync-chrome')?.addEventListener('click', async () => {
      if (!api) return;
      try {
        showNotice('保存済みNCOverlay設定を取り込み、アプリを再起動しています...', 'accent', 0);
        await api.syncChromeExtension();
      } catch (error) {
        showNotice(error.message || '設定取り込みに失敗しました。', 'error', 7000);
      }
    });

    const initialArea = document.getElementById('reset-initial-action');
    const confirmArea = document.getElementById('reset-confirm-actions');
    document.getElementById('btn-request-reset')?.addEventListener('click', () => {
      if (initialArea) initialArea.hidden = true;
      if (confirmArea) confirmArea.hidden = false;
    });
    document.getElementById('btn-cancel-reset')?.addEventListener('click', () => {
      if (confirmArea) confirmArea.hidden = true;
      if (initialArea) initialArea.hidden = false;
    });
    document.getElementById('btn-confirm-reset')?.addEventListener('click', async () => {
      if (!api) return;
      try {
        showNotice('アプリ内データを初期化して再起動しています...', 'accent', 0);
        await api.resetAppData(true);
      } catch (error) {
        showNotice(error.message || '初期化に失敗しました。', 'error', 7000);
      }
    });

    // 上部シェルバーからのビュー切替指示を受け取る（初期化完了前のレース防止）
    if (api && typeof api.onSwitchView === 'function') {
      api.onSwitchView((viewName) => {
        const nextView = viewName === 'settings' ? 'settings' : 'all';
        if (!hasInitialRendered) {
          requestedInitialView = nextView;
          return;
        }
        switchNavigation(nextView);
      });
    }

    if (api && typeof api.onUpdateStatusChanged === 'function') {
      api.onUpdateStatusChanged((nextState) => {
        applyUpdateStateToUi(nextState);
      });
    }
  }

  document.addEventListener('DOMContentLoaded', async () => {
    bindEvents();
    if (!api) return;
    try {
      const status = await api.getStatus();
      applyStatusToUi(status);
      if (typeof api.getUpdateStatus === 'function') {
        const updateState = await api.getUpdateStatus();
        applyUpdateStateToUi(updateState);
      }
      hasInitialRendered = true;
      switchNavigation(requestedInitialView || 'all');
    } catch (error) {
      showNotice(`状態の読み込みに失敗しました: ${error.message}`, 'error', 0);
    }
  });
})();
