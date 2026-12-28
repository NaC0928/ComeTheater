# コメシアター（ComeTheater）v2.2.0 Microsoft Store 公開・申請手順書

本書は、Windows デスクトップアプリ「**コメシアター（ComeTheater）**」を Microsoft Store へ MSIX（`.appx`）パッケージとして登録・申請するための手順およびストア掲載用原稿をまとめたドキュメントです。

---

## 1. Microsoft Partner Center 個人開発者アカウント登録〜本人確認

Microsoft Store では、個人開発者向けの登録費用無料化（2025年以降の制度変更）により、クレジットカード登録なしでアカウントを開設できます。

1. **Partner Center へアクセス**
   - [Microsoft Partner Center](https://partner.microsoft.com/dashboard) を開き、アプリ公開に使用する Microsoft アカウントでサインインします（個人用 Microsoft アカウント推奨）。
2. **Windows アプリ開発者プログラムへ登録**
   - 「開発者アカウントの登録」から対象国/地域（日本）を選択し、アカウント種別で **「個人（Individual）」** を選択します。
   - 発行元表示名（ストア上に公開される開発者名）および連絡先メールアドレス・電話番号を入力し、開発者契約に同意して登録を完了します。
3. **本人確認（ID 検証：身分証＋セルフィー）**
   - 登録後、Partner Center 上の「アカウント設定」＞「法的情報」または「検証ステータス」から本人確認を進めます。
   - 案内に従い、スマートフォンのカメラ等を使用して **公的身分証明書（運転免許証・パスポート・マイナンバーカード等）の撮影** と **ライブセルフィー撮影** を実施します。
   - 検証完了まで数時間〜数営業日かかる場合があります。ステータスが「承認済み（Authorized）」になるまで待機してください。

---

## 2. アプリ名の予約と 3 つの必須識別子の取得

パッケージビルド設定（`build/appx-store.config.json`）に埋め込む値は、Partner Center 側で発行される正式な識別子と完全一致させる必要があります。

1. **新しいアプリの作成と名前予約**
   - Partner Center 左メニューの **「アプリとゲーム」** ＞ **「新しいアプリ」** をクリックします。
   - 日本語ストア用の名称として **`コメシアター`** を予約します。
   - 英語/グローバル向けの別名を追加する場合は、**「製品管理」** ＞ **「アプリ名の管理」** から **`ComeTheater`** も併せて予約しておきます（日本語・英語両方の掲載ページを作成する場合）。
2. **3 つの必須識別子の確認場所**
   - 作成したアプリの左メニューから **「製品管理」** ＞ **「製品 ID（Product Identity）」** を開きます。
   - 画面に表示される以下の 3 項目をそのままコピーして控えます（スペースや大文字/小文字、`CN=` プレフィックスを含め一字一句一致させること）。

| Partner Center 項目名 | `build/appx-store.config.json` のキー | 記述形式の例 |
| :--- | :--- | :--- |
| パッケージ/ID/名前（Package/Identity/Name） | `identityName` | `12345PublisherName.ComeTheater` |
| 発行元（Package/Identity/Publisher） | `publisher` | `CN=XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX` |
| 発行元表示名（PublisherDisplayName） | `publisherDisplayName` | `Your Display Name` |

---

## 3. MSIX（`.appx`）パッケージの生成とアップロード手順

### 3-1. ストアタイル画像の確認（必要時のみ再生成）

MSIX 必須タイル 7 枚は `build/appx/` に出力されます。再生成が必要な場合は以下を実行してください（Python と Pillow が必要です）。

```bash
python scripts/generate-msix-assets.py
```

### 3-2. ビルド設定ファイルの作成

テンプレート `build/appx-store.config.example.json` を同階層に `build/appx-store.config.json` としてコピーします（`.gitignore` 対象のため Git にはコミットされません）。

```bash
cp build/appx-store.config.example.json build/appx-store.config.json
```

`build/appx-store.config.json` を開き、`REPLACE_WITH_...` の 3 箇所を Partner Center で確認した値へ書き換えます。

```json
{
  "identityName": "12345PublisherName.ComeTheater",
  "publisher": "CN=XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX",
  "publisherDisplayName": "Your Display Name",
  "applicationId": "ComeTheater",
  "displayName": "コメシアター",
  "backgroundColor": "#18181b",
  "languages": ["ja-JP", "en-US"],
  "artifactName": "ComeTheater-${version}.appx"
}
```

### 3-3. 事前検証（ドライラン）と `.appx` ビルド

まず必須タイルと設定マージに問題がないかドライランで確認します。

```bash
node scripts/build-msix.cjs --dry-run
```

問題なければ本番パッケージを生成します（内部で `npm test` と `electron-builder --win appx` が順に実行されます）。

```bash
npm run pack:msix
```

ビルドが成功すると、`release/ComeTheater-2.2.0.appx` が生成されます。

### 3-4. Partner Center へのアップロード

1. 対象アプリのダッシュボードから **「申請の開始（Start your submission）」** をクリックします。
2. **「パッケージ（Packages）」** セクションへ進み、`release/ComeTheater-2.2.0.appx` をドラッグ＆ドロップでアップロードします。
3. 自動検証エラーが出ないこと（アーキテクチャ `x64`、対象 OS Windows 10/11 として認識されること）を確認して保存します。

---

## 4. コピペ用ストア掲載情報原稿（日本語 / 英語）

### 4-1. 共通リンク・連絡先情報

| 項目 | 設定値（そのまま入力） |
| :--- | :--- |
| サポート連絡先 URL（Support URL） | `https://nac0928.com/home/index.php/contact-form/` |
| プライバシーポリシー URL（Privacy policy URL） | `https://nac0928.com/home/index.php/cometheater-privacy-policy/` |
| Web サイト URL（Website） | `https://nac0928.com/home/index.php/cometheater-windows-browser/` |
| カテゴリ（Category） | `エンターテイメント`（または `ユーティリティとツール`） |

---

### 4-2. 日本語ストア掲載原稿（ja-JP）

#### タイトル（Title）
```text
コメシアター
```

#### 短い説明（Short description）
```text
動画配信サービスやローカル動画を、流れるコメントとウィンドウ全画面で視聴できる Windows 専用シアターブラウザです。
```

#### 説明文（Description）
```text
コメシアター（ComeTheater）は、動画配信サービスや PC 内のローカル動画ファイルを流れるコメント付きで快適に視聴するための Windows 専用デスクトップブラウザです。

ブラウザ本体・コメントオーバーレイエンジン（NCOverlay）・マルチタブ UI・右ドッキングコメントパネルを 1 つの専用ウィンドウに統合しており、外部ブラウザへの依存なく単体で動作します。

【主な特長】
・ウィンドウ内全画面（Alt+Enter）でモニター全体を占有せず、作業やチャットと並べて視聴できます
・全画面表示中に画面上端へカーソルを合わせると復帰バーが現れ、パネル開閉・最前面固定・解除を即座に操作できます
・右サイドパネル（Ctrl+Shift+E）で、動画視聴中にコメント設定や検索・NG管理をシームレスに操作できます
・ローカル GPU 高画質モードに加え、リモートデスクトップ（RDP）や画面共有時の黒画面を回避するソフトウェア描画モードを搭載しています
・dアニメストア、ABEMA、DMM TV、Prime Video、Netflix、U-NEXT、TVer、ニコニコ動画など主要配信サイトおよびローカル動画ファイルの再生に対応しています

※本アプリは各動画配信サービスの公式クライアントではありません。各配信サービスの利用には、それぞれのサービス側でのアカウントや契約が必要です。
```

#### 主な機能（Product features / 最大 20 個まで登録可能・箇条書き）
```text
ウィンドウ内全画面表示（Alt+Enter）と上端ホバー復帰バー
NCOverlay 統合によるコメント表示・右ドッキングサイドパネル（Ctrl+Shift+E）
リモートデスクトップ（RDP）や画面共有時の黒画面を回避する描画モード切替
マルチタブブラウジングと最前面固定・解像度プリセット（720p〜4K）
主要動画配信サイトおよび PC 内ローカル動画ファイル再生への対応
ピン留め「よく使うサービス」・カテゴリ絞り込み・カスタムブックマーク
```

#### 検索キーワード（Search terms / 最大 7 個）
```text
コメント
動画視聴
シアターブラウザ
オーバーレイ
NCOverlay
マルチタブ
ローカル動画再生
```

---

### 4-3. 英語ストア掲載原稿（en-US）

#### Title
```text
ComeTheater
```

#### Short description
```text
A Windows desktop theater browser for watching streaming videos and local video files with scrolling comments and in-window fullscreen.
```

#### Description
```text
ComeTheater is a dedicated Windows desktop browser designed for watching streaming video services and local video files with synchronized scrolling comments.

Built on an integrated Chromium runtime with NCOverlay, multi-tab navigation, and a dockable right-hand comment side panel, ComeTheater runs as a self-contained desktop experience without relying on an external browser.

Key Highlights:
- In-window fullscreen (Alt+Enter) fills the browser window without taking over your entire monitor, making multitasking effortless.
- Hover near the top edge during fullscreen to reveal the quick control bar for side panel toggle, always-on-top pinning, and instant exit.
- Dockable NCOverlay side panel (Ctrl+Shift+E) lets you manage comment settings and filters alongside playback.
- Switch between Local GPU mode and a software rendering mode designed to prevent black-screen issues over Remote Desktop (RDP) or screen sharing.
- Includes quick-launch tiles for major streaming platforms, a built-in local video file player, service pinning, and custom bookmarks.

Note: ComeTheater is an independent browser application and is not affiliated with or endorsed by any third-party streaming service. Subscriptions or accounts required by individual streaming services must be maintained separately.
```

#### Product features
```text
In-window fullscreen mode (Alt+Enter) with top-edge hover control bar
Integrated NCOverlay comment engine and dockable side panel (Ctrl+Shift+E)
Render mode switch for Remote Desktop (RDP) black-screen mitigation
Multi-tab browsing, always-on-top pinning, and 720p to 4K window presets
Built-in local video file player with scrolling comment overlay
Pinned services, category filtering, and custom bookmarks
```

#### Search terms
```text
video browser
comment overlay
NCOverlay
theater player
multi-tab
local video
desktop browser
```

---

### 4-4. 年齢レーティング（IARC）回答目安

Partner Center の **「年齢レーティング（Age ratings）」** 質問票では、アプリ種別として **「Web ブラウザ / ユーティリティまたは情報アクセスツール」** 相当のカテゴリを選択します。

| 質問項目（目安） | 推奨回答 | 理由・補足 |
| :--- | :--- | :--- |
| アプリの主なカテゴリ | ユーティリティ / ブラウザ / メディア閲覧 | 汎用 Web ブラウザおよびローカル動画再生ツールであるため |
| アプリ自体に暴力・性的・違法表現が含まれるか | **いいえ（No）** | アプリ本体には成人向け・暴力等のコンテンツは同梱されていない |
| ユーザーがインターネット上の外部コンテンツへアクセスできるか | **はい（Yes）** | 任意の Web サイト・動画配信サービスへ遷移可能であるため |
| ユーザー同士の通信・外部共有（UGC）を含むか | 動画視聴プラットフォーム上の公開コメント表示に該当する場合は案内に従い回答 | 本アプリ自体が独自 SNS を提供するわけではないが、外部配信サイトのページ表示を行うため質問文言に合わせて選択 |
| 位置情報共有・課金・ギャンブル | **いいえ（No）** | 位置情報取得・アプリ内課金・ギャンブル要素なし |

※ 汎用 Web ブラウザとして判定された場合、IARC により `12+` または `3+` 相当のレーティングが自動発行されます（外部 Web アクセス可否の選択により変動します）。

---

### 4-5. 審査担当者向けメモ（Notes for certification）

Partner Center の **「提出のオプション（Submission options）」** ＞ **「認定に関するメモ（Notes for certification）」** に以下をそのまま貼り付けてください（英語・日本語併記を推奨）。

```text
[App Overview & Certification Notes]
ComeTheater is a standalone desktop media browser built on Electron (Castlabs ECS for Widevine DRM playback support) and integrates the open-source browser extension "NCOverlay" (MIT License, by Midra429) and "electron-chrome-extensions" (MIT License).

1. Store Policy 10.2.7 Compliance (No self-updating binaries in Store package):
When running as a Microsoft Store (MSIX / Windows Store) package (detected via process.windowsStore), all self-updating and binary download/handoff mechanisms for the embedded Chromium/Electron runtime are strictly disabled. Runtime updates are managed exclusively through Microsoft Store package updates. In the Settings UI, the Chromium auto-update toggle is locked/disabled and clearly states that updates are managed by Microsoft Store.

2. Third-Party Services & Accounts:
The launcher screen provides shortcut links to streaming websites and a built-in local video player ("ローカル動画プレイヤー"). Reviewers can test core functionality immediately without any external subscription by opening the built-in local video player, opening any public webpage via the address bar, toggling the NCOverlay side panel (Ctrl+Shift+E), and testing in-window fullscreen (Alt+Enter).

3. Privacy & Support:
No personal data, browsing history, or telemetry is collected or transmitted by ComeTheater to the developer. All user preferences and bookmarks are stored locally in the app's userData folder.

【審査担当者様向け補足（日本語）】
コメシアターは Electron（Castlabs ECS）および MIT ライセンスのコメント表示拡張「NCOverlay」を統合した単体デスクトップブラウザです。
・Microsoft Store 版（MSIX 実行時）では Store Policy 10.2.7 に準拠し、内蔵 Chromium バイナリの自己ダウンロードおよび外部ランタイムへの自動切替機能を完全に無効化しています（ストア経由でのみ更新されます）。
・有料配信サイトのアカウントをお持ちでない場合でも、ホーム画面の「ローカル動画プレイヤー」、アドレスバーからの一般 Web サイト閲覧、右サイドパネル（Ctrl+Shift+E）、ウィンドウ内全画面（Alt+Enter）等の主要機能を単体でご確認いただけます。
```

---

## 5. Microsoft Store 審査上の留意点と技術補足

### 5-1. 公式サービスアイコンと Store Policy 10.1.3（商標・誤認防止）

- 本アプリの通常配布版には、利用者が配信サービスを識別しやすくするために各配信サービスのファビコン等から正規化したアイコンおよびシアターカバー画像を含めています。
- Microsoft Store 審査（Store Policy 10.1.3 / Intellectual Property）では、第三者企業のロゴや商標をアプリ内アイコン・ストアスクリーンショットへ使用している点について、**「各サービスの公式アプリと誤認されないか」「商標利用の許諾があるか」** の確認・差し戻しを受ける可能性があります。
- **対策・代替案**:
  1. ストア提出用のスクリーンショットは、サービスロゴが前面に出すぎない「設定画面」や「ローカル動画プレイヤー」を中心に構成する。
  2. 審査で商標アイコンの削除を求められた場合は、外部 14 サービスの PNG（`ui/assets/services/icons/*.png` および `covers/*.png`）を本アプリ独自のモノグラム（テキスト頭文字＋Zinc-900 背景）デザインへ差し替えて再ビルドし、再申請してください。

### 5-2. Store Policy 10.2.7 準拠（外部バイナリ自動更新の抑止）

- Microsoft Store Policy 10.2.7 では、アプリ自身の実行バイナリや実行エンジンを Microsoft Store 以外の外部経路（GitHub Releases 等）からダウンロードして自己更新・実行差し替えすることを禁止しています。
- 本アプリでは `process.windowsStore === true` を検知した場合に以下を多層防御で抑止しています。
  - 起動時および再起動時の外部ランタイムハンドオフ（`shouldHandoffToRuntime`）を無効化
  - アップデート確認処理（`checkForUpdates`）で Castlabs GitHub Releases API へのアクセスを完全にスキップし、`managed_by_store` 状態を返却
  - Chromium バイナリのダウンロード・適用関数（`downloadAndApplyChromiumUpdate`）の実行を例外送出でブロック
  - 環境設定 UI 上の「内蔵 Chromium の更新を自動適用」チェックボックスを無効化し、ストア自動管理である旨を明示

### 5-3. MSIX 無料コード署名による SmartScreen 警告の解消

- ポータブル `.exe` 配布時は Authenticode 署名がないため Windows Defender SmartScreen の警告が表示されますが、Microsoft Store 経由で公開した MSIX（`.appx`）パッケージは **Microsoft が審査通過後に公式証明書で無料署名して配信** するため、ユーザー環境の SmartScreen 保護警告は発生しません。
- なお、`npm run pack:msix` でローカル生成した `.appx` は Store 提出用の未署名パッケージであるため、ローカル環境へ直接ダブルクリックでサイドローディングインストールすることはできません（テストインストールが必要な場合は自己署名証明書での一時署名が必要です）。

### 5-4. Castlabs ECS / Widevine VMP 本番署名に関する補足

- 本ビルドに同梱している Castlabs Electron（`v45.5.0+wvcus`）は、開発用 VMP（Verified Media Path）構成で動作します。
- 多くの配信サイトや Widevine L3 再生環境ではそのまま視聴できますが、一部の厳格な商用 VMP 検証を要求する配信コンテンツでは再生制限（エラー）が発生する場合があります。
- 商用レベルの完全な VMP 検証を通過させる必要がある場合は、castLabs の EVS（Electron Signing Service）アカウントを取得し、ビルド成果物へ本番 VMP 署名（`.sig`）を付与した上でパッケージ化してください。
