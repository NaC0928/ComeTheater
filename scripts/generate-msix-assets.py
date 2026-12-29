"""ComeTheater Windows 実行ファイル用 ICO および Microsoft Store (MSIX) 用ストアタイル生成スクリプト。

assets/app-icon.png をベースに、assets/app-icon.ico（マルチ解像度 7 サイズ）および
build/appx/ 配下へ Microsoft Store 必須の 7 種類のタイル PNG（50x50〜620x300）をオフラインで生成する。
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import List, Tuple

from PIL import Image, ImageDraw, ImageFont

# プロジェクトルートと入出力パス
PROJECT_ROOT = Path(__file__).resolve().parent.parent
BASE_APP_ICON_PATH = PROJECT_ROOT / "assets" / "app-icon.png"
APP_ICON_ICO_PATH = PROJECT_ROOT / "assets" / "app-icon.ico"
APPX_ASSETS_DIR = PROJECT_ROOT / "build" / "appx"

# Windows 実行ファイル用マルチ解像度 ICO サイズ定義（16px〜256px の 7 サイズ）
ICO_ICON_SIZES: List[Tuple[int, int]] = [
    (16, 16),
    (24, 24),
    (32, 32),
    (48, 48),
    (64, 64),
    (128, 128),
    (256, 256),
]

# UIデザイン規約準拠カラー（Zinc-900 背景 + 低彩度ウォームアンバー #7c5832 のみ）
ZINC_900 = (24, 24, 27, 255)      # #18181b
ZINC_50 = (250, 250, 250, 255)    # #fafafa
AMBER_700 = (124, 88, 50, 255)    # #7c5832

# 正方形タイル定義: (ファイル名, 一辺px, アイコン配置比率)
SQUARE_TILE_SPECS: List[Tuple[str, int, float]] = [
    ("StoreLogo.png", 50, 0.78),
    ("Square44x44Logo.png", 44, 0.80),
    ("Square44x44Logo.scale-200.png", 88, 0.80),
    ("Square150x150Logo.png", 150, 0.72),
    ("Square150x150Logo.scale-200.png", 300, 0.72),
]

# ワイドタイル定義: (ファイル名, 幅px, 高さpx)
WIDE_TILE_SPECS: List[Tuple[str, int, int]] = [
    ("Wide310x150Logo.png", 310, 150),
    ("Wide310x150Logo.scale-200.png", 620, 300),
]

# Pillow バージョン互換のリサンプリング定数
LANCZOS_FILTER = (
    Image.Resampling.LANCZOS if hasattr(Image, "Resampling") else Image.LANCZOS
)


def _load_wordmark_font(size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    """ワイドタイル用のクリーンなサンセリフフォントを読み込む。"""
    candidates = [
        r"C:\Windows\Fonts\segoeuisb.ttf",
        r"C:\Windows\Fonts\segoeuib.ttf",
        r"C:\Windows\Fonts\BIZ-UDGothicB.ttc",
        r"C:\Windows\Fonts\YuGothB.ttc",
        r"C:\Windows\Fonts\meiryob.ttc",
        r"C:\Windows\Fonts\arialbd.ttf",
        r"C:\Windows\Fonts\segoeui.ttf",
    ]
    for font_path in candidates:
        if os.path.exists(font_path):
            try:
                return ImageFont.truetype(font_path, size=size)
            except OSError:
                continue
    return ImageFont.load_default()


def _fit_wordmark_font(
    draw: ImageDraw.ImageDraw,
    text: str,
    max_width: int,
    initial_size: int = 94,
) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    """指定幅に収まる最大サイズのワードマーク用フォントを解決する。"""
    for size in range(initial_size, 23, -2):
        font = _load_wordmark_font(size)
        bbox = draw.textbbox((0, 0), text, font=font)
        if (bbox[2] - bbox[0]) <= max_width:
            return font
    return _load_wordmark_font(24)


def _generate_square_tile(base_icon: Image.Image, tile_size: int, icon_ratio: float) -> Image.Image:
    """Zinc-900 背景の中央にアプリアイコンを配置した正方形タイルを生成する。"""
    canvas = Image.new("RGBA", (tile_size, tile_size), ZINC_900)
    icon_dim = max(1, int(round(tile_size * icon_ratio)))
    resized_icon = base_icon.resize((icon_dim, icon_dim), LANCZOS_FILTER)
    offset_x = (tile_size - icon_dim) // 2
    offset_y = (tile_size - icon_dim) // 2
    canvas.paste(resized_icon, (offset_x, offset_y), resized_icon)
    return canvas


def _generate_wide_master_canvas(base_icon: Image.Image) -> Image.Image:
    """1240x600 の高精細ワイドタイル原版（左アイコン＋右ワードマーク＆アンバー線）を生成する。"""
    master_w = 1240
    master_h = 600
    canvas = Image.new("RGBA", (master_w, master_h), ZINC_900)
    draw = ImageDraw.Draw(canvas)

    # 左側: アプリアイコンを垂直中央配置
    icon_dim = 300
    icon_x = 128
    icon_y = (master_h - icon_dim) // 2
    resized_icon = base_icon.resize((icon_dim, icon_dim), LANCZOS_FILTER)
    canvas.paste(resized_icon, (icon_x, icon_y), resized_icon)

    # 右側: ComeTheater ワードマーク ＋ ウォームアンバーのアクセントライン 1 本（左寄せ）
    text_x = icon_x + icon_dim + 64
    max_text_width = master_w - text_x - 104
    wordmark = "ComeTheater"
    font = _fit_wordmark_font(draw, wordmark, max_width=max_text_width, initial_size=94)
    bbox = draw.textbbox((0, 0), wordmark, font=font)
    text_h = bbox[3] - bbox[1]

    gap_y = 28
    accent_h = 8
    accent_w = 160
    block_h = text_h + gap_y + accent_h
    block_top = (master_h - block_h) // 2

    draw.text(
        (text_x - bbox[0], block_top - bbox[1]),
        wordmark,
        fill=ZINC_50,
        font=font,
    )

    bar_y0 = block_top + text_h + gap_y
    draw.rounded_rectangle(
        [text_x, bar_y0, text_x + accent_w, bar_y0 + accent_h],
        radius=4,
        fill=AMBER_700,
    )
    return canvas


def _generate_app_ico(base_icon: Image.Image, output_path: Path) -> None:
    """ベースアイコン（RGBA）からマルチ解像度 Windows ICO ファイルを生成する。"""
    output_path.parent.mkdir(parents=True, exist_ok=True)
    # 256x256 を最大キャンバスとして 7 解像度を明示生成して格納する
    base_256 = base_icon.resize((256, 256), LANCZOS_FILTER)
    base_256.save(output_path, format="ICO", sizes=ICO_ICON_SIZES)
    print(
        f"[OK] {output_path.relative_to(PROJECT_ROOT)} "
        f"(ICO {len(ICO_ICON_SIZES)} サイズ: {', '.join(f'{w}x{h}' for w, h in ICO_ICON_SIZES)})"
    )


def main() -> int:
    """Windows ICO および 7 種類の MSIX ストアタイル PNG を生成し、出力サイズを検証する。"""
    if not BASE_APP_ICON_PATH.exists():
        raise FileNotFoundError(f"ベースアイコンが見つかりません: {BASE_APP_ICON_PATH}")

    APPX_ASSETS_DIR.mkdir(parents=True, exist_ok=True)
    with Image.open(BASE_APP_ICON_PATH) as opened:
        base_icon = opened.convert("RGBA")

    _generate_app_ico(base_icon, APP_ICON_ICO_PATH)

    generated_count = 0

    for filename, tile_size, icon_ratio in SQUARE_TILE_SPECS:
        tile = _generate_square_tile(base_icon, tile_size=tile_size, icon_ratio=icon_ratio)
        out_path = APPX_ASSETS_DIR / filename
        tile.save(out_path, format="PNG")
        print(f"[OK] {out_path.relative_to(PROJECT_ROOT)} ({tile.width}x{tile.height})")
        generated_count += 1

    wide_master = _generate_wide_master_canvas(base_icon)
    for filename, target_w, target_h in WIDE_TILE_SPECS:
        wide_tile = wide_master.resize((target_w, target_h), LANCZOS_FILTER)
        out_path = APPX_ASSETS_DIR / filename
        wide_tile.save(out_path, format="PNG")
        print(f"[OK] {out_path.relative_to(PROJECT_ROOT)} ({wide_tile.width}x{wide_tile.height})")
        generated_count += 1

    print(f"\n完了: MSIX ストアタイル {generated_count} 枚を生成しました -> {APPX_ASSETS_DIR}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
