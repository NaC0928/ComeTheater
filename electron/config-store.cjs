/**
 * コメシアター（ComeTheater）の設定・ブックマーク・サービス定義永続化モジュール
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/** アプリケーション基本情報 */
const APP_NAME = 'コメシアター';
const APP_PRODUCT_NAME = 'ComeTheater';
const APP_VERSION = '2.2.0';

/** NCOverlay 拡張機能の固定ID（manifest.json の key によりアンパックロード時も同一） */
const NCOVERLAY_EXTENSION_ID = 'ofhffkmglkibpkgcfhbgajghlkgplafe';

/** 開発支援リンク（既定の OFUSE URL） */
const DEFAULT_SUPPORT_URL = 'https://ofuse.me/94af63c3';

/** 内蔵ホーム画面の論理URL */
const INTERNAL_HOME_URL = 'nco-home://start';

/** 描画モード定数 */
const RENDER_MODE_RDP_SOFTWARE = 'rdp_software';
const RENDER_MODE_LOCAL_GPU = 'local_gpu';
const VALID_RENDER_MODES = [RENDER_MODE_RDP_SOFTWARE, RENDER_MODE_LOCAL_GPU];

/** ウィンドウ解像度プリセット（RDP転送帯域と視認性のバランスを考慮） */
const WINDOW_PRESETS = {
  '1280x720': { width: 1280, height: 720 },
  '1600x900': { width: 1600, height: 900 },
  '1920x1080': { width: 1920, height: 1080 },
  '3840x2160': { width: 3840, height: 2160 },
};
const DEFAULT_WINDOW_PRESET = '1600x900';

/** 既定のピン留めサービスID一覧 */
const DEFAULT_PINNED_SERVICE_IDS = ['danime', 'abema', 'prime_video', 'niconico'];

/** 最近視聴履歴の最大保持件数 */
const MAX_RECENT_SERVICES = 6;

/** サービスカテゴリ一覧 */
const SERVICE_CATEGORIES = [
  'アニメ・国内専門配信',
  '総合VOD・映画・ドラマ',
  '放送見逃し・ニコニコ・ローカル再生',
];

/**
 * サービス定義にアイコン・カバー画像の相対パスを付与するヘルパー
 * @param {object} entry 基本サービス定義
 * @returns {object} アセットパス付きサービス定義
 */
function withServiceAssets(entry) {
  return {
    ...entry,
    iconPath: `./assets/services/icons/${entry.id}.png`,
    coverPath: `./assets/services/covers/${entry.id}.png`,
  };
}

/** NCOverlay 対応公式15サービス定義 */
const SUPPORTED_SERVICES = [
  {
    id: 'danime',
    name: 'dアニメストア',
    category: 'アニメ・国内専門配信',
    shortTag: 'アニメ特化',
    url: 'https://animestore.docomo.ne.jp/animestore/tp_pc',
    domain: 'animestore.docomo.ne.jp',
    note: 'アニメ特化配信。公式コメントおよびdアニメ対応コメント連携',
  },
  {
    id: 'abema',
    name: 'ABEMA',
    category: 'アニメ・国内専門配信',
    shortTag: '見逃し・アニメ',
    url: 'https://abema.tv/',
    domain: 'abema.tv',
    note: '見逃し配信・アニメチャンネル視聴に対応',
  },
  {
    id: 'dmmtv',
    name: 'DMM TV',
    category: 'アニメ・国内専門配信',
    shortTag: '新作アニメ',
    url: 'https://tv.dmm.com/',
    domain: 'tv.dmm.com',
    note: '新作アニメ・2.5次元等の配信視聴に対応',
  },
  {
    id: 'bandai_channel',
    name: 'バンダイチャンネル',
    category: 'アニメ・国内専門配信',
    shortTag: 'ロボット・名作',
    url: 'https://www.b-ch.com/',
    domain: 'www.b-ch.com',
    note: '作品ページ・再生画面のコメント表示に対応',
  },
  {
    id: 'prime_video',
    name: 'Prime Video',
    category: '総合VOD・映画・ドラマ',
    shortTag: '映画・アニメ',
    url: 'https://www.amazon.co.jp/gp/video/storefront',
    domain: 'www.amazon.co.jp',
    note: 'RDPモード時はWidevine L3ソフトウェア復号で再生',
  },
  {
    id: 'netflix',
    name: 'Netflix',
    category: '総合VOD・映画・ドラマ',
    shortTag: 'オリジナル・映画',
    url: 'https://www.netflix.com/',
    domain: 'www.netflix.com',
    note: 'RDPモード時はGPUオーバーレイを無効化して表示',
  },
  {
    id: 'unext',
    name: 'U-NEXT',
    category: '総合VOD・映画・ドラマ',
    shortTag: '見放題・映画',
    url: 'https://video.unext.jp/',
    domain: 'video.unext.jp',
    note: '見放題・レンタル作品の再生画面コメント連携に対応',
  },
  {
    id: 'hulu',
    name: 'Hulu',
    category: '総合VOD・映画・ドラマ',
    shortTag: 'ドラマ・アニメ',
    url: 'https://www.hulu.jp/',
    domain: 'www.hulu.jp',
    note: '国内ドラマ・アニメ・映画の再生画面に対応',
  },
  {
    id: 'disney_plus',
    name: 'Disney+',
    category: '総合VOD・映画・ドラマ',
    shortTag: '映画・シリーズ',
    url: 'https://www.disneyplus.com/',
    domain: 'www.disneyplus.com',
    note: 'RDPモード時はソフトウェア描画でブラックアウトを軽減',
  },
  {
    id: 'fod',
    name: 'FOD',
    category: '総合VOD・映画・ドラマ',
    shortTag: '国内ドラマ',
    url: 'https://fod.fujitv.co.jp/',
    domain: 'fod.fujitv.co.jp',
    note: 'フジテレビ系の見逃し・配信作品に対応',
  },
  {
    id: 'niconico',
    name: 'ニコニコ動画',
    category: '放送見逃し・ニコニコ・ローカル再生',
    shortTag: '公式・実況',
    url: 'https://www.nicovideo.jp/video_top',
    domain: 'www.nicovideo.jp',
    note: '公式動画・ログイン状態の連携確認にも利用可能',
  },
  {
    id: 'tver',
    name: 'TVer',
    category: '放送見逃し・ニコニコ・ローカル再生',
    shortTag: '民放見逃し',
    url: 'https://tver.jp/',
    domain: 'tver.jp',
    note: '民放公式テレビ配信サービス。実況コメント連携に対応',
  },
  {
    id: 'nhk_one',
    name: 'NHK ONE',
    category: '放送見逃し・ニコニコ・ローカル再生',
    shortTag: 'NHK配信',
    url: 'https://www.web.nhk/',
    domain: 'www.web.nhk',
    note: 'NHK配信コンテンツのオーバーレイ表示に対応',
  },
  {
    id: 'nhk_ondemand',
    name: 'NHKオンデマンド',
    category: '放送見逃し・ニコニコ・ローカル再生',
    shortTag: 'アーカイブ',
    url: 'https://www.nhk-ondemand.jp/',
    domain: 'www.nhk-ondemand.jp',
    note: '過去の番組アーカイブ再生時のコメント表示に対応',
  },
  {
    id: 'local_player',
    name: 'ローカル動画プレイヤー',
    category: '放送見逃し・ニコニコ・ローカル再生',
    shortTag: 'PC内ファイル',
    url: `chrome-extension://${NCOVERLAY_EXTENSION_ID}/player.html`,
    domain: `extension://${NCOVERLAY_EXTENSION_ID}`,
    note: 'PC内の動画ファイルへニコニココメントを重ねて再生',
  },
].map(withServiceAssets);

/** サービスID検証用の集合 */
const VALID_SERVICE_IDS = new Set(SUPPORTED_SERVICES.map((item) => item.id));

/**
 * URLから該当する公式サービス定義を逆引きする
 * @param {string} rawUrl 対象URL
 * @returns {object|null} 一致したサービス定義
 */
function findServiceByUrl(rawUrl) {
  const text = String(rawUrl || '').trim();
  if (!text) return null;
  if (text.startsWith(`chrome-extension://${NCOVERLAY_EXTENSION_ID}/player.html`)) {
    return SUPPORTED_SERVICES.find((item) => item.id === 'local_player') || null;
  }
  let hostname = '';
  try {
    hostname = new URL(text).hostname.toLowerCase();
  } catch {
    return null;
  }
  for (const svc of SUPPORTED_SERVICES) {
    if (svc.id === 'local_player') continue;
    const baseDomain = svc.domain.replace(/^www\./, '').toLowerCase();
    if (hostname === baseDomain || hostname.endsWith(`.${baseDomain}`)) {
      return svc;
    }
  }
  return null;
}

/**
 * 既定のアプリケーション設定オブジェクトを生成する
 * @returns {object} 既定設定
 */
function createDefaultConfig() {
  return {
    renderMode: RENDER_MODE_LOCAL_GPU,
    preventBackgroundThrottling: true,
    alwaysOnTop: false,
    defaultWindowPreset: DEFAULT_WINDOW_PRESET,
    autoSyncChromeExtension: true,
    autoCheckUpdates: true,
    autoUpdateNcoOverlay: true,
    autoUpdateChromium: true,
    sidePanelOpen: false,
    hideSupportLink: false,
    videoFullscreenInWindow: true,
    pinnedServiceIds: [...DEFAULT_PINNED_SERVICE_IDS],
    recentServiceIds: [],
    bookmarks: [],
  };
}

/**
 * 遷移先URLのスキームと構造を検証し、安全な正規化URLを返す
 * @param {string} rawUrl 検証対象URL
 * @returns {string} 正規化済みURL
 */
function validateNavigationUrl(rawUrl) {
  const cleaned = String(rawUrl || '').trim();
  if (!cleaned) {
    throw new Error('URLを入力してください。');
  }
  if (cleaned.length > 2048) {
    throw new Error('URLが長すぎます（2048文字以内にしてください）。');
  }
  if (/[\r\n\0]/.test(cleaned)) {
    throw new Error('URLに不正な制御文字が含まれています。');
  }
  if (cleaned === INTERNAL_HOME_URL) {
    return INTERNAL_HOME_URL;
  }

  let parsed;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new Error('有効なURL形式で入力してください。');
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol === 'http:' || protocol === 'https:') {
    if (!parsed.hostname) {
      throw new Error('有効なホスト名を含むURLを指定してください。');
    }
    return parsed.toString();
  }
  if (protocol === 'chrome-extension:') {
    if (parsed.hostname.toLowerCase() !== NCOVERLAY_EXTENSION_ID) {
      throw new Error('許可されていない拡張機能URLです。NCOverlay内蔵ページのみ指定できます。');
    }
    return parsed.toString();
  }

  throw new Error('http:// または https:// で始まるURLのみ指定できます。');
}

/**
 * アドレスバー入力文字列（URL・ドメイン・検索語句）を遷移先URLへ変換する
 * @param {string} rawInput アドレスバーの入力文字列
 * @returns {string} 正規化済みURL
 */
function normalizeAddressInput(rawInput) {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) {
    return INTERNAL_HOME_URL;
  }
  if (trimmed === INTERNAL_HOME_URL || /^(https?|chrome-extension):\/\//i.test(trimmed)) {
    return validateNavigationUrl(trimmed);
  }
  if (!/\s/.test(trimmed) && /^[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+([/:?#].*)?$/.test(trimmed)) {
    return validateNavigationUrl(`https://${trimmed}`);
  }
  return `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`;
}

/**
 * Electron 固有トークンを除去し、VODサイト互換の標準 Chrome User-Agent を返す
 * @param {string} rawUserAgent 元の User-Agent 文字列
 * @returns {string} 整形済み User-Agent 文字列
 */
function buildCleanChromeUserAgent(rawUserAgent) {
  const base = String(rawUserAgent || '');
  const cleaned = base
    .replace(/\s+Electron\/[^\s]+/gi, '')
    .replace(/\s+ComeTheater\/[^\s]+/gi, '')
    .replace(/\s+cometheater\/[^\s]+/gi, '')
    .replace(/\s+NCOverlayBrowser\/[^\s]+/gi, '')
    .replace(/\s+ncoverlay-dedicated-browser\/[^\s]+/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return cleaned || base;
}

/**
 * サービスID配列を重複排除・検証して返す
 * @param {unknown} rawList 生の配列
 * @param {string[]} fallback 既定値
 * @returns {string[]} 検証済み配列
 */
function sanitizeServiceIdList(rawList, fallback) {
  if (!Array.isArray(rawList)) {
    return [...fallback];
  }
  const seen = new Set();
  const result = [];
  for (const item of rawList) {
    const id = String(item || '').trim();
    if (VALID_SERVICE_IDS.has(id) && !seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  return result;
}

/**
 * JSON設定ファイル（config.json）を読み書きする永続化クラス
 */
class ConfigStore {
  /**
   * @param {string} dataDir ユーザーデータ保存先ディレクトリ
   */
  constructor(dataDir) {
    this.dataDir = path.resolve(dataDir);
    this.configPath = path.join(this.dataDir, 'config.json');
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.config = this.loadFromDisk();
  }

  /**
   * 設定オブジェクトを検証・正規化して既定値で補完する
   * @param {object} raw 読み込みまたは更新対象の設定
   * @returns {object} 正規化済み設定
   */
  sanitizeConfig(raw) {
    const defaults = createDefaultConfig();
    const input = raw && typeof raw === 'object' ? raw : {};

    const renderMode = VALID_RENDER_MODES.includes(input.renderMode)
      ? input.renderMode
      : defaults.renderMode;

    const defaultWindowPreset = Object.prototype.hasOwnProperty.call(
      WINDOW_PRESETS,
      input.defaultWindowPreset
    )
      ? input.defaultWindowPreset
      : defaults.defaultWindowPreset;

    const cleanBookmarks = [];
    if (Array.isArray(input.bookmarks)) {
      for (const entry of input.bookmarks) {
        if (!entry || typeof entry !== 'object') continue;
        try {
          const validUrl = validateNavigationUrl(entry.url);
          const title = String(entry.title || '').trim().slice(0, 80) || validUrl;
          cleanBookmarks.push({
            id: String(entry.id || '').trim() || crypto.randomUUID(),
            title,
            url: validUrl,
            createdAt: String(entry.createdAt || '').trim() || new Date().toISOString(),
          });
        } catch {
          // 不正なブックマーク項目は除外して読み込みを継続する
        }
      }
    }

    const pinnedServiceIds = sanitizeServiceIdList(
      input.pinnedServiceIds,
      defaults.pinnedServiceIds
    );
    const recentServiceIds = sanitizeServiceIdList(input.recentServiceIds, []).slice(
      0,
      MAX_RECENT_SERVICES
    );

    return {
      renderMode,
      preventBackgroundThrottling:
        input.preventBackgroundThrottling !== undefined
          ? Boolean(input.preventBackgroundThrottling)
          : defaults.preventBackgroundThrottling,
      alwaysOnTop:
        input.alwaysOnTop !== undefined ? Boolean(input.alwaysOnTop) : defaults.alwaysOnTop,
      defaultWindowPreset,
      autoSyncChromeExtension:
        input.autoSyncChromeExtension !== undefined
          ? Boolean(input.autoSyncChromeExtension)
          : defaults.autoSyncChromeExtension,
      autoCheckUpdates:
        input.autoCheckUpdates !== undefined
          ? Boolean(input.autoCheckUpdates)
          : defaults.autoCheckUpdates,
      autoUpdateNcoOverlay:
        input.autoUpdateNcoOverlay !== undefined
          ? Boolean(input.autoUpdateNcoOverlay)
          : defaults.autoUpdateNcoOverlay,
      autoUpdateChromium:
        input.autoUpdateChromium !== undefined
          ? Boolean(input.autoUpdateChromium)
          : defaults.autoUpdateChromium,
      sidePanelOpen:
        input.sidePanelOpen !== undefined ? Boolean(input.sidePanelOpen) : defaults.sidePanelOpen,
      hideSupportLink:
        input.hideSupportLink !== undefined
          ? Boolean(input.hideSupportLink)
          : defaults.hideSupportLink,
      videoFullscreenInWindow:
        input.videoFullscreenInWindow !== undefined
          ? Boolean(input.videoFullscreenInWindow)
          : defaults.videoFullscreenInWindow,
      pinnedServiceIds,
      recentServiceIds,
      bookmarks: cleanBookmarks,
    };
  }

  /**
   * ディスクから設定を読み込む（不在・破損時は既定値）
   * @returns {object} 読み込んだ設定
   */
  loadFromDisk() {
    if (!fs.existsSync(this.configPath)) {
      return createDefaultConfig();
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.configPath, 'utf-8'));
      return this.sanitizeConfig(parsed);
    } catch {
      return createDefaultConfig();
    }
  }

  /**
   * 現在の設定を一時ファイル経由でアトミック保存する
   */
  saveToDisk() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const tempPath = `${this.configPath}.tmp`;
    fs.writeFileSync(tempPath, JSON.stringify(this.config, null, 2), 'utf-8');
    fs.renameSync(tempPath, this.configPath);
  }

  /**
   * 現在の設定のディープコピーを返す
   * @returns {object} 設定オブジェクト
   */
  getAll() {
    return JSON.parse(JSON.stringify(this.config));
  }

  /**
   * 指定された項目のみを検証付きで更新して保存する
   * @param {object} patch 更新内容
   * @returns {object} 更新後の設定コピー
   */
  update(patch) {
    const input = patch && typeof patch === 'object' ? patch : {};
    const merged = { ...this.config };

    if ('renderMode' in input) {
      if (!VALID_RENDER_MODES.includes(input.renderMode)) {
        throw new Error(`不正な描画モードです: ${input.renderMode}`);
      }
      merged.renderMode = input.renderMode;
    }

    if ('defaultWindowPreset' in input) {
      if (!Object.prototype.hasOwnProperty.call(WINDOW_PRESETS, input.defaultWindowPreset)) {
        throw new Error(`不正な解像度プリセットです: ${input.defaultWindowPreset}`);
      }
      merged.defaultWindowPreset = input.defaultWindowPreset;
    }

    if ('pinnedServiceIds' in input) {
      merged.pinnedServiceIds = sanitizeServiceIdList(
        input.pinnedServiceIds,
        DEFAULT_PINNED_SERVICE_IDS
      );
    }

    if ('recentServiceIds' in input) {
      merged.recentServiceIds = sanitizeServiceIdList(input.recentServiceIds, []).slice(
        0,
        MAX_RECENT_SERVICES
      );
    }

    for (const boolKey of [
      'preventBackgroundThrottling',
      'alwaysOnTop',
      'autoSyncChromeExtension',
      'autoCheckUpdates',
      'autoUpdateNcoOverlay',
      'autoUpdateChromium',
      'sidePanelOpen',
      'hideSupportLink',
      'videoFullscreenInWindow',
    ]) {
      if (boolKey in input) {
        merged[boolKey] = Boolean(input[boolKey]);
      }
    }

    this.config = this.sanitizeConfig(merged);
    this.saveToDisk();
    return this.getAll();
  }

  /**
   * 指定サービスのピン留め状態を切り替えて保存する
   * @param {string} serviceId サービスID
   * @returns {{ pinned: boolean, pinnedServiceIds: string[] }} 更新後の状態
   */
  togglePinnedService(serviceId) {
    const id = String(serviceId || '').trim();
    if (!VALID_SERVICE_IDS.has(id)) {
      throw new Error(`不明なサービスIDです: ${id}`);
    }
    const list = [...this.config.pinnedServiceIds];
    const index = list.indexOf(id);
    let pinned;
    if (index >= 0) {
      list.splice(index, 1);
      pinned = false;
    } else {
      list.push(id);
      pinned = true;
    }
    this.config.pinnedServiceIds = list;
    this.saveToDisk();
    return { pinned, pinnedServiceIds: [...list] };
  }

  /**
   * 最近開いたサービス履歴の先頭へ記録する
   * @param {string} serviceId サービスID
   * @returns {string[]} 更新後の履歴一覧
   */
  recordRecentService(serviceId) {
    const id = String(serviceId || '').trim();
    if (!VALID_SERVICE_IDS.has(id)) {
      return [...this.config.recentServiceIds];
    }
    const filtered = this.config.recentServiceIds.filter((item) => item !== id);
    filtered.unshift(id);
    this.config.recentServiceIds = filtered.slice(0, MAX_RECENT_SERVICES);
    this.saveToDisk();
    return [...this.config.recentServiceIds];
  }

  /**
   * カスタムブックマークを追加して保存する
   * @param {string} title 表示名
   * @param {string} rawUrl 登録URL
   * @returns {object} 追加したブックマーク
   */
  addBookmark(title, rawUrl) {
    const validUrl = validateNavigationUrl(rawUrl);
    let cleanTitle = String(title || '').trim();
    if (!cleanTitle) {
      try {
        cleanTitle = new URL(validUrl).hostname || validUrl;
      } catch {
        cleanTitle = validUrl;
      }
    }
    const entry = {
      id: crypto.randomUUID(),
      title: cleanTitle.slice(0, 80),
      url: validUrl,
      createdAt: new Date().toISOString(),
    };
    this.config.bookmarks.push(entry);
    this.saveToDisk();
    return { ...entry };
  }

  /**
   * 指定IDのカスタムブックマークを削除する
   * @param {string} bookmarkId 削除対象ID
   * @returns {boolean} 削除できた場合 true
   */
  removeBookmark(bookmarkId) {
    const targetId = String(bookmarkId || '').trim();
    if (!targetId) {
      return false;
    }
    const beforeCount = this.config.bookmarks.length;
    this.config.bookmarks = this.config.bookmarks.filter((item) => item.id !== targetId);
    const removed = this.config.bookmarks.length < beforeCount;
    if (removed) {
      this.saveToDisk();
    }
    return removed;
  }
}

module.exports = {
  APP_NAME,
  APP_PRODUCT_NAME,
  APP_VERSION,
  NCOVERLAY_EXTENSION_ID,
  DEFAULT_SUPPORT_URL,
  INTERNAL_HOME_URL,
  RENDER_MODE_RDP_SOFTWARE,
  RENDER_MODE_LOCAL_GPU,
  VALID_RENDER_MODES,
  WINDOW_PRESETS,
  DEFAULT_WINDOW_PRESET,
  DEFAULT_PINNED_SERVICE_IDS,
  SERVICE_CATEGORIES,
  SUPPORTED_SERVICES,
  findServiceByUrl,
  createDefaultConfig,
  validateNavigationUrl,
  normalizeAddressInput,
  buildCleanChromeUserAgent,
  ConfigStore,
};
