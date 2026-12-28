"""ComeTheater ブランドアイコンおよび全15動画配信サービスのアセット生成スクリプト。

ブランドアプリアイコン（512x512 / 256x256）およびローカル動画プレイヤーアイコンはオフライン描画し、
外部14配信サービスについては公式高解像度アイコンを取得・正規化してカバー画像と合わせて生成する。
"""

from __future__ import annotations

import io
import os
import re
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Optional, Tuple

from PIL import Image, ImageDraw, ImageFont

# プロジェクトルートと出力先ディレクトリ
PROJECT_ROOT = Path(__file__).resolve().parent.parent
APP_ROOT_ICON_PATH = PROJECT_ROOT / "assets" / "app-icon.png"
BRAND_ICON_PATH = PROJECT_ROOT / "ui" / "assets" / "brand" / "app-icon.png"
ICONS_DIR = PROJECT_ROOT / "ui" / "assets" / "services" / "icons"
COVERS_DIR = PROJECT_ROOT / "ui" / "assets" / "services" / "covers"

# デザイン規約に沿ったモノトーン（Zinc / Stone）＋低彩度ウォームアンバー配色
ZINC_900 = (24, 24, 27, 255)        # #18181b
ZINC_800 = (39, 39, 42, 255)        # #27272a
ZINC_700 = (63, 63, 70, 255)        # #3f3f46
ZINC_500 = (113, 113, 122, 255)     # #71717a
ZINC_300 = (212, 212, 216, 255)     # #d4d4d8
ZINC_50 = (250, 250, 250, 255)      # #fafafa

AMBER_700 = (124, 88, 50, 255)      # #7c5832
AMBER_500 = (161, 122, 80, 255)     # #a17a50
AMBER_100 = (245, 239, 232, 255)    # #f5efe8

REQUEST_TIMEOUT_SEC = 12
HTTP_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36"
)


@dataclass(frozen=True)
class ServiceAssetSpec:
    """配信サービス別のアイコン取得元およびフォールバック定義。"""

    service_id: str
    display_name: str
    site_url: str
    domain: str
    monogram: str
    direct_icon_urls: Tuple[str, ...] = ()


# 全15サービスの公式取得先・フォールバック定義
SERVICE_SPECS: List[ServiceAssetSpec] = [
    ServiceAssetSpec(
        "danime",
        "dアニメストア",
        "https://animestore.docomo.ne.jp/animestore/tp_pc",
        "animestore.docomo.ne.jp",
        "dA",
        ("https://animestore.docomo.ne.jp/favicon.ico",),
    ),
    ServiceAssetSpec(
        "abema",
        "ABEMA",
        "https://abema.tv/",
        "abema.tv",
        "AB",
        ("https://abema.tv/apple-touch-icon.png", "https://abema.tv/favicon.ico"),
    ),
    ServiceAssetSpec(
        "dmmtv",
        "DMM TV",
        "https://tv.dmm.com/",
        "tv.dmm.com",
        "DM",
        ("https://tv.dmm.com/apple-touch-icon.png", "https://tv.dmm.com/favicon.ico"),
    ),
    ServiceAssetSpec(
        "bandai_channel",
        "バンダイチャンネル",
        "https://www.b-ch.com/",
        "www.b-ch.com",
        "BC",
        ("https://www.b-ch.com/apple-touch-icon.png", "https://www.b-ch.com/favicon.ico"),
    ),
    ServiceAssetSpec(
        "prime_video",
        "Prime Video",
        "https://www.amazon.co.jp/gp/video/storefront",
        "www.amazon.co.jp",
        "PV",
        ("https://www.amazon.co.jp/favicon.ico",),
    ),
    ServiceAssetSpec(
        "netflix",
        "Netflix",
        "https://www.netflix.com/",
        "www.netflix.com",
        "NF",
        (
            "https://assets.nflxext.com/us/ffe/siteui/common/icons/nficon2023.ico",
            "https://www.netflix.com/favicon.ico",
        ),
    ),
    ServiceAssetSpec(
        "unext",
        "U-NEXT",
        "https://video.unext.jp/",
        "video.unext.jp",
        "U-N",
        ("https://video.unext.jp/apple-touch-icon.png", "https://video.unext.jp/favicon.ico"),
    ),
    ServiceAssetSpec(
        "hulu",
        "Hulu",
        "https://www.hulu.jp/",
        "www.hulu.jp",
        "HL",
        ("https://www.hulu.jp/apple-touch-icon.png", "https://www.hulu.jp/favicon.ico"),
    ),
    ServiceAssetSpec(
        "disney_plus",
        "Disney+",
        "https://www.disneyplus.com/",
        "www.disneyplus.com",
        "D+",
        ("https://www.disneyplus.com/favicon.ico",),
    ),
    ServiceAssetSpec(
        "fod",
        "FOD",
        "https://fod.fujitv.co.jp/",
        "fod.fujitv.co.jp",
        "FD",
        ("https://fod.fujitv.co.jp/apple-touch-icon.png", "https://fod.fujitv.co.jp/favicon.ico"),
    ),
    ServiceAssetSpec(
        "niconico",
        "ニコニコ動画",
        "https://www.nicovideo.jp/video_top",
        "www.nicovideo.jp",
        "NC",
        ("https://www.nicovideo.jp/apple-touch-icon.png", "https://www.nicovideo.jp/favicon.ico"),
    ),
    ServiceAssetSpec(
        "tver",
        "TVer",
        "https://tver.jp/",
        "tver.jp",
        "TV",
        ("https://tver.jp/apple-touch-icon.png", "https://tver.jp/favicon.ico"),
    ),
    ServiceAssetSpec(
        "nhk_one",
        "NHK ONE",
        "https://www.web.nhk/",
        "www.web.nhk",
        "N1",
        ("https://www.web.nhk/apple-touch-icon.png", "https://www.web.nhk/favicon.ico"),
    ),
    ServiceAssetSpec(
        "nhk_ondemand",
        "NHKオンデマンド",
        "https://www.nhk-ondemand.jp/",
        "www.nhk-ondemand.jp",
        "ND",
        (
            "https://www.nhk-ondemand.jp/apple-touch-icon.png",
            "https://www.nhk-ondemand.jp/favicon.ico",
        ),
    ),
    ServiceAssetSpec(
        "local_player",
        "ローカル動画プレイヤー",
        "",
        "",
        "LP",
        (),
    ),
]


def _load_bold_font(size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    """Windows 環境の太字ゴシック・サンセリフフォントを読み込む。"""
    candidates = [
        r"C:\Windows\Fonts\BIZ-UDGothicB.ttc",
        r"C:\Windows\Fonts\YuGothB.ttc",
        r"C:\Windows\Fonts\meiryob.ttc",
        r"C:\Windows\Fonts\segoeuib.ttf",
        r"C:\Windows\Fonts\arialbd.ttf",
        r"C:\Windows\Fonts\BIZ-UDGothicR.ttc",
    ]
    for font_path in candidates:
        if os.path.exists(font_path):
            try:
                return ImageFont.truetype(font_path, size=size)
            except OSError:
                continue
    return ImageFont.load_default()


def _make_rounded_mask(width: int, height: int, radius: int) -> Image.Image:
    """角丸切り抜き用の高精細アルファマスクを生成する。"""
    mask = Image.new("L", (width, height), 0)
    draw = ImageDraw.Draw(mask)
    draw.rounded_rectangle([0, 0, width - 1, height - 1], radius=radius, fill=255)
    return mask


def _finalize_tile(canvas_hi: Image.Image, target_size: int, radius_ratio: float = 0.16) -> Image.Image:
    """4x 高解像度キャンバスを角丸切り抜きし、LANCZOS 縮小して返す。"""
    hi = canvas_hi.width
    radius = int(round(hi * radius_ratio))
    mask = _make_rounded_mask(hi, hi, radius=radius)
    rounded = Image.new("RGBA", (hi, hi), (0, 0, 0, 0))
    rounded.paste(canvas_hi, (0, 0), mask)
    return rounded.resize((target_size, target_size), Image.Resampling.LANCZOS)


def _draw_theater_play_and_comments(draw: ImageDraw.ImageDraw, hi: int) -> None:
    """再生トライアングル＋流れるコメントライン3本の共通ブランドモチーフを描画する。"""
    # 左端ウォームアンバー縦ライン
    bar_x0 = int(hi * 0.13)
    bar_x1 = int(hi * 0.195)
    draw.rounded_rectangle(
        [bar_x0, int(hi * 0.22), bar_x1, int(hi * 0.78)],
        radius=int(hi * 0.025),
        fill=AMBER_700,
    )

    # 中央やや左寄りのクリーンな再生トライアングル
    cx = int(hi * 0.43)
    cy = int(hi * 0.50)
    tri_r = int(hi * 0.175)
    triangle = [
        (cx - int(tri_r * 0.65), cy - tri_r),
        (cx - int(tri_r * 0.65), cy + tri_r),
        (cx + int(tri_r * 1.15), cy),
    ]
    draw.polygon(triangle, fill=AMBER_100)

    # 右側の流れるコメントライン3本
    comment_lines = [
        (0.63, 0.30, 0.87, 0.36, (250, 250, 250, 235)),
        (0.67, 0.47, 0.90, 0.53, (212, 212, 216, 205)),
        (0.61, 0.64, 0.83, 0.70, AMBER_500),
    ]
    for x0, y0, x1, y1, color in comment_lines:
        draw.rounded_rectangle(
            [int(hi * x0), int(hi * y0), int(hi * x1), int(hi * y1)],
            radius=int(hi * 0.022),
            fill=color,
        )


def generate_brand_app_icon(target_size: int) -> Image.Image:
    """ComeTheater ブランドアプリアイコンを指定サイズ（4x スーパーサンプリング）で生成する。"""
    scale = 4
    hi = target_size * scale
    canvas = Image.new("RGBA", (hi, hi), ZINC_900)
    draw = ImageDraw.Draw(canvas)

    # 繊細な外周1px相当の内枠で視認性を確保
    inset = max(2, scale // 2)
    draw.rounded_rectangle(
        [inset, inset, hi - inset - 1, hi - inset - 1],
        radius=int(round(hi * 0.16)),
        outline=(255, 255, 255, 36),
        width=scale,
    )

    _draw_theater_play_and_comments(draw, hi)
    return _finalize_tile(canvas, target_size=target_size, radius_ratio=0.16)


def _generate_local_player_icon(target_size: int = 128) -> Image.Image:
    """内蔵ローカル動画プレイヤー用のアイコンをオフライン描画で生成する。"""
    scale = 4
    hi = target_size * scale
    canvas = Image.new("RGBA", (hi, hi), ZINC_900)
    draw = ImageDraw.Draw(canvas)
    draw.rounded_rectangle(
        [2, 2, hi - 3, hi - 3],
        radius=int(round(hi * 0.14)),
        outline=(255, 255, 255, 40),
        width=4,
    )
    _draw_theater_play_and_comments(draw, hi)
    return _finalize_tile(canvas, target_size=target_size, radius_ratio=0.14)


def _generate_fallback_monogram_icon(monogram: str, target_size: int = 128) -> Image.Image:
    """公式アイコン取得に失敗した際のフォールバック用モノグラムアイコンを生成する。"""
    scale = 4
    hi = target_size * scale
    canvas = Image.new("RGBA", (hi, hi), ZINC_900)
    draw = ImageDraw.Draw(canvas)
    draw.rounded_rectangle(
        [2, 2, hi - 3, hi - 3],
        radius=int(round(hi * 0.14)),
        outline=(255, 255, 255, 36),
        width=4,
    )
    font_ratio = 0.30 if len(monogram) >= 3 else 0.38
    font = _load_bold_font(int(round(hi * font_ratio)))
    bbox = draw.textbbox((0, 0), monogram, font=font)
    text_w = bbox[2] - bbox[0]
    text_h = bbox[3] - bbox[1]
    pos_x = (hi - text_w) / 2.0 - bbox[0]
    pos_y = (hi - text_h) / 2.0 - bbox[1]
    draw.text((round(pos_x), round(pos_y)), monogram, fill=AMBER_100, font=font)
    return _finalize_tile(canvas, target_size=target_size, radius_ratio=0.14)


def _http_get_bytes(url: str) -> Tuple[bytes, str]:
    """指定URLからバイト列と Content-Type を取得する。"""
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": HTTP_USER_AGENT,
            "Accept": "image/avif,image/webp,image/png,image/jpeg,image/x-icon,text/html,*/*;q=0.8",
        },
    )
    with urllib.request.urlopen(req, timeout=REQUEST_TIMEOUT_SEC) as resp:
        content_type = str(resp.headers.get("Content-Type", "")).lower()
        return resp.read(), content_type


def _extract_html_icon_urls(page_url: str, html_bytes: bytes) -> List[str]:
    """HTML ヘッダ内の apple-touch-icon / icon リンクから高解像度候補URLを抽出する。"""
    html_text = html_bytes.decode("utf-8", errors="ignore")
    links = re.findall(r"<link\b[^>]*>", html_text, flags=re.IGNORECASE)
    prioritized: List[Tuple[int, str]] = []

    for tag in links:
        rel_match = re.search(r'\brel=["\']([^"\']+)["\']', tag, flags=re.IGNORECASE)
        href_match = re.search(r'\bhref=["\']([^"\']+)["\']', tag, flags=re.IGNORECASE)
        if not rel_match or not href_match:
            continue
        rel = rel_match.group(1).lower()
        href = href_match.group(1).strip()
        if not href or href.startswith("data:") or href.lower().endswith(".svg"):
            continue
        if "apple-touch-icon" in rel:
            score = 100
        elif "icon" in rel:
            score = 50
        else:
            continue
        size_match = re.search(r'\bsizes=["\'](\d+)x(\d+)["\']', tag, flags=re.IGNORECASE)
        if size_match:
            score += min(int(size_match.group(1)), 512)
        resolved = urllib.parse.urljoin(page_url, href)
        prioritized.append((score, resolved))

    prioritized.sort(key=lambda item: item[0], reverse=True)
    return [url for _, url in prioritized]


def _decode_image_bytes(data: bytes) -> Optional[Image.Image]:
    """画像バイト列を RGBA Image としてデコードする（ICO 複数サイズ時は最大面を選択）。"""
    try:
        with Image.open(io.BytesIO(data)) as img:
            if getattr(img, "format", "") == "ICO" and hasattr(img, "ico"):
                sizes = img.info.get("sizes") or []
                if sizes:
                    best_size = max(sizes, key=lambda s: s[0] * s[1])
                    img.size = best_size
            return img.convert("RGBA")
    except Exception:
        return None


def _fetch_official_icon(spec: ServiceAssetSpec) -> Image.Image:
    """公式サイトまたは高解像度ファビコンAPIから公式アイコン画像を取得する。"""
    candidate_urls: List[str] = list(spec.direct_icon_urls)

    # 公式サイトのHTMLから apple-touch-icon / icon を探索
    if spec.site_url:
        try:
            html_bytes, _ = _http_get_bytes(spec.site_url)
            for extracted in _extract_html_icon_urls(spec.site_url, html_bytes):
                if extracted not in candidate_urls:
                    candidate_urls.insert(0, extracted)
        except (urllib.error.URLError, TimeoutError, OSError):
            pass

    # 高解像度フォールバックとして Google Favicon API (sz=128) を末尾に追加
    if spec.domain:
        google_favicon_url = f"https://www.google.com/s2/favicons?domain={spec.domain}&sz=128"
        if google_favicon_url not in candidate_urls:
            candidate_urls.append(google_favicon_url)

    best_image: Optional[Image.Image] = None
    best_pixels = 0

    for url in candidate_urls:
        try:
            data, content_type = _http_get_bytes(url)
        except (urllib.error.URLError, TimeoutError, OSError, ValueError):
            continue
        if "svg" in content_type or not data:
            continue
        decoded = _decode_image_bytes(data)
        if decoded is None:
            continue
        pixels = decoded.width * decoded.height
        if pixels > best_pixels:
            best_pixels = pixels
            best_image = decoded
        # 十分な解像度（128px以上）を取得できた時点で採用する
        if decoded.width >= 128 and decoded.height >= 128:
            break

    if best_image is not None:
        return best_image

    print(f"[WARN] {spec.service_id}: 公式アイコン取得に失敗したためモノグラムを生成します")
    return _generate_fallback_monogram_icon(spec.monogram, target_size=128)


def _normalize_icon_tile(raw_icon: Image.Image, target_size: int = 128) -> Image.Image:
    """取得した公式アイコンを正方形の角丸タイル（128x128 RGBA）へ正規化する。"""
    rgba = raw_icon.convert("RGBA")
    bbox = rgba.getbbox()
    if bbox:
        cropped = rgba.crop(bbox)
    else:
        cropped = rgba

    # 透明余白を残した透過ロゴか、塗りつぶしスクエアアイコンかを判定
    alpha_extrema = rgba.getchannel("A").getextrema()
    has_transparency = alpha_extrema[0] < 245

    scale = 4
    hi = target_size * scale
    if has_transparency and (cropped.width < rgba.width * 0.9 or cropped.height < rgba.height * 0.9):
        # 透過ロゴはクリーンライト下地の中央へ適度な余白付きで配置
        canvas = Image.new("RGBA", (hi, hi), ZINC_50)
        inner_max = int(hi * 0.76)
        ratio = min(inner_max / max(1, cropped.width), inner_max / max(1, cropped.height))
        new_w = max(1, int(round(cropped.width * ratio)))
        new_h = max(1, int(round(cropped.height * ratio)))
        resized = cropped.resize((new_w, new_h), Image.Resampling.LANCZOS)
        offset_x = (hi - new_w) // 2
        offset_y = (hi - new_h) // 2
        canvas.paste(resized, (offset_x, offset_y), resized)
    else:
        # 全面アイコンはアスペクト比を維持してフィット配置
        canvas = Image.new("RGBA", (hi, hi), ZINC_900)
        ratio = max(hi / max(1, rgba.width), hi / max(1, rgba.height))
        new_w = max(1, int(round(rgba.width * ratio)))
        new_h = max(1, int(round(rgba.height * ratio)))
        resized = rgba.resize((new_w, new_h), Image.Resampling.LANCZOS)
        offset_x = (hi - new_w) // 2
        offset_y = (hi - new_h) // 2
        canvas.paste(resized, (offset_x, offset_y), resized)

    return _finalize_tile(canvas, target_size=target_size, radius_ratio=0.14)


def _generate_cover_image(
    icon_img: Image.Image,
    service_index: int,
    out_w: int = 640,
    out_h: int = 280,
) -> Image.Image:
    """ダークシアターフレーム上にアイコンを配置したカバー画像（640x280 RGB）を生成する。"""
    scale = 4
    hi_w = out_w * scale
    hi_h = out_h * scale

    canvas = Image.new("RGBA", (hi_w, hi_h), ZINC_900)
    overlay = Image.new("RGBA", (hi_w, hi_h), (0, 0, 0, 0))
    draw = ImageDraw.Draw(canvas)
    odraw = ImageDraw.Draw(overlay)

    # 上下のシネマレターボックス境界
    letterbox = int(hi_h * 0.08)
    draw.rectangle([0, letterbox, hi_w, hi_h - letterbox], fill=ZINC_800)
    odraw.line([0, letterbox, hi_w, letterbox], fill=(255, 255, 255, 26), width=4)
    odraw.line([0, hi_h - letterbox, hi_w, hi_h - letterbox], fill=(255, 255, 255, 26), width=4)

    # 背景の微細な水平シアターガイドライン
    for step in range(1, 5):
        gy = letterbox + int((hi_h - letterbox * 2) * (step / 5))
        odraw.line([0, gy, hi_w, gy], fill=(255, 255, 255, 8), width=3)

    # 流れるコメントを想起させる水平ライン（サービスごとに位置へ微変化を付与）
    shift = (service_index * 86) % 240
    lines = [
        (0.05, 0.24, 0.23, 0.258, (250, 250, 250, 28)),
        (0.74, 0.20, 0.94, 0.218, (212, 212, 216, 20)),
        (0.08, 0.72, 0.26, 0.738, (212, 212, 216, 20)),
        (0.71, 0.75, 0.92, 0.768, (250, 250, 250, 26)),
        (0.78, 0.49, 0.95, 0.506, (212, 212, 216, 18)),
        (0.04, 0.49, 0.19, 0.506, (161, 122, 80, 34)),
    ]
    for x0, y0, x1, y1, color in lines:
        dx = shift if x0 > 0.5 else -shift // 3
        odraw.rounded_rectangle(
            [int(hi_w * x0) + dx, int(hi_h * y0), int(hi_w * x1) + dx, int(hi_h * y1)],
            radius=12,
            fill=color,
        )

    # 左端ウォームアンバーのシアター細帯
    draw.rectangle([0, letterbox, 12, hi_h - letterbox], fill=AMBER_700)

    # 中央に正規化アイコンをハロープレート付きで配置
    badge_size = int(hi_h * 0.52)
    badge = icon_img.resize((badge_size, badge_size), Image.Resampling.LANCZOS)
    bx = (hi_w - badge_size) // 2
    by = (hi_h - badge_size) // 2

    halo_pad = 28
    odraw.rounded_rectangle(
        [bx - halo_pad, by - halo_pad, bx + badge_size + halo_pad, by + badge_size + halo_pad],
        radius=int(badge_size * 0.18),
        fill=(24, 24, 27, 138),
        outline=(255, 255, 255, 38),
        width=4,
    )

    merged = Image.alpha_composite(canvas, overlay)
    merged.paste(badge, (bx, by), badge)
    return merged.convert("RGB").resize((out_w, out_h), Image.Resampling.LANCZOS)


def main() -> int:
    """ブランドアイコンおよび全15サービスの公式アイコン・カバー画像を生成する。"""
    APP_ROOT_ICON_PATH.parent.mkdir(parents=True, exist_ok=True)
    BRAND_ICON_PATH.parent.mkdir(parents=True, exist_ok=True)
    ICONS_DIR.mkdir(parents=True, exist_ok=True)
    COVERS_DIR.mkdir(parents=True, exist_ok=True)

    # 1. ComeTheater ブランドアプリアイコン生成（512x512 および 256x256）
    app_icon_512 = generate_brand_app_icon(512)
    app_icon_512.save(APP_ROOT_ICON_PATH, format="PNG")
    app_icon_256 = generate_brand_app_icon(256)
    app_icon_256.save(BRAND_ICON_PATH, format="PNG")
    print(f"[OK] app-icon         512x512 -> {APP_ROOT_ICON_PATH.relative_to(PROJECT_ROOT)}")
    print(f"[OK] brand-icon       256x256 -> {BRAND_ICON_PATH.relative_to(PROJECT_ROOT)}")

    # 2. 全15サービスの公式アイコン（128x128）およびシアターカバー画像（640x280）生成
    service_map: Dict[str, ServiceAssetSpec] = {spec.service_id: spec for spec in SERVICE_SPECS}
    for idx, spec in enumerate(SERVICE_SPECS):
        if spec.service_id == "local_player":
            icon = _generate_local_player_icon(target_size=128)
        else:
            raw_icon = _fetch_official_icon(spec)
            icon = _normalize_icon_tile(raw_icon, target_size=128)

        icon_path = ICONS_DIR / f"{spec.service_id}.png"
        icon.save(icon_path, format="PNG")

        cover = _generate_cover_image(icon, service_index=idx)
        cover_path = COVERS_DIR / f"{spec.service_id}.png"
        cover.save(cover_path, format="PNG", optimize=True)

        print(f"[OK] {spec.service_id:16s} ({spec.display_name})")

    print(
        f"\n完了: brand=2, icons={len(list(ICONS_DIR.glob('*.png')))}, "
        f"covers={len(list(COVERS_DIR.glob('*.png')))} (total_specs={len(service_map)})"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
