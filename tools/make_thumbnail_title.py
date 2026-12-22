#!/usr/bin/env python3
"""『瀬戸内の澪標』パッケージ画像にタイトル文字を合成する。

原画（文字なし）materials/package-fashion-staging/package-base.webp から
docs/package-20261216.png を作り直す。画像生成AIで文字を入れると崩れるため、
Pillow で明朝系フォントを影・縁取り付きで合成する。
2026-12-16: 画風をファッションイラスト風キャラ＋手描き水彩背景へ変更（ADR-0027）。
明るい水彩原画に合わせ、採用パターンDは墨色文字＋紙色ハローに変更した。
旧原画は docs/keyvisual-suspense-candidates/suspense-1.png、
旧パッケージは materials/pre-package-fashion-2026-12-16/ に退避。

使い方:
    python3 tools/make_thumbnail_title.py            # 採用パターンを package-20261216.png へ
    python3 tools/make_thumbnail_title.py --candidates /tmp/dir
        # 候補パターンを指定フォルダへ書き出す（目視比較用）
"""
import argparse
import os
import sys

from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "materials", "package-fashion-staging", "package-base.webp")
DST = os.path.join(ROOT, "docs", "package-20261216.png")
TITLE = "瀬戸内の澪標"
# サブタイトル候補（真相のネタバレなし）:
#   1. 消えた看護婦と、潮の満ち引きの謎  ← 採用。失踪という導入と
#      謎解きの鍵（時刻表と潮）が一文で伝わる
#   2. フェリーの半券が語る、島の秘密
#   3. 島を出た者と、残った者の物語
SUBTITLE = "消えた看護婦と、潮の満ち引きの謎"

# 明朝系（Noto Serif CJK JP Bold）。TTC の JP は index=2。
FONT_CANDIDATES = [
    ("/usr/share/fonts/opentype/noto/NotoSerifCJK-Bold.ttc", 2),
    ("/usr/share/fonts/opentype/noto/NotoSerifCJK-Regular.ttc", 2),
]


def load_font(size):
    for path, index in FONT_CANDIDATES:
        if os.path.exists(path):
            return ImageFont.truetype(path, size, index=index)
    raise SystemExit("明朝系フォントが見つからない")


def text_layer(size, draw_fn, shadow_rgb=(5, 8, 14), blur=6):
    """透明レイヤーに描いて影（ぼかした色）を付けた画像を返す。"""
    layer = Image.new("RGBA", size, (0, 0, 0, 0))
    draw_fn(ImageDraw.Draw(layer))
    shadow = Image.new("RGBA", size, (0, 0, 0, 0))
    alpha = layer.split()[3].point(lambda a: int(a * 0.85))
    shadow.putalpha(alpha)
    shadow = Image.composite(
        Image.new("RGBA", size, shadow_rgb + (255,)), shadow, alpha
    )
    shadow = shadow.filter(ImageFilter.GaussianBlur(blur))
    shadow.alpha_composite(layer)
    return shadow


def draw_spaced(draw, xy, text, font, tracking, fill, stroke_width, stroke_fill):
    """字間を空けて横書きする。戻り値は描画幅。"""
    x, y = xy
    for ch in text:
        draw.text(
            (x, y), ch, font=font, fill=fill,
            stroke_width=stroke_width, stroke_fill=stroke_fill,
        )
        x += draw.textlength(ch, font=font) + tracking
    return x - tracking - xy[0]


def spaced_width(draw, text, font, tracking):
    return sum(draw.textlength(c, font=font) for c in text) + tracking * (len(text) - 1)


def pattern_top(base):
    """A: 上部・空の余白に横書き（中央やや右、篠原の頭を避ける）。"""
    img = base.copy()
    font = load_font(92)
    tracking = 26
    probe = ImageDraw.Draw(img)
    w = spaced_width(probe, TITLE, font, tracking)
    # 篠原の頭（左〜中央）が下にあるので、右寄せで空に収める
    x = img.width - 48 - w
    y = 36

    def draw(d):
        draw_spaced(d, (x, y), TITLE, font, tracking,
                    fill=(243, 238, 226, 255), stroke_width=3,
                    stroke_fill=(10, 14, 22, 255))

    img.alpha_composite(text_layer(img.size, draw))
    return img


def pattern_bottom(base):
    """B: 下部・海の上に横書き＋暗いグラデーション帯。"""
    img = base.copy()
    # 下部に暗グラデーションを敷く
    grad = Image.new("L", (1, img.height), 0)
    for yy in range(img.height):
        t = max(0.0, (yy - (img.height - 210)) / 210)
        grad.putpixel((0, yy), int(185 * t * t))
    grad = grad.resize(img.size)
    img = Image.composite(Image.new("RGBA", img.size, (6, 10, 18, 255)), img, grad)

    font = load_font(88)
    tracking = 30
    probe = ImageDraw.Draw(img)
    w = spaced_width(probe, TITLE, font, tracking)
    x = (img.width - w) / 2 + 90  # 篠原（左下）を避けて少し右へ
    y = img.height - 148

    def draw(d):
        draw_spaced(d, (x, y), TITLE, font, tracking,
                    fill=(246, 241, 230, 255), stroke_width=3,
                    stroke_fill=(8, 12, 20, 255))

    img.alpha_composite(text_layer(img.size, draw))
    return img


def pattern_vertical(base):
    """C: 右端に縦書き（パッケージの背表紙風）。"""
    img = base.copy()
    font = load_font(76)
    tracking = 20
    x = img.width - 128
    y = 44

    def draw(d):
        cy = y
        for ch in TITLE:
            d.text(
                (x, cy), ch, font=font, fill=(243, 238, 226, 255),
                stroke_width=3, stroke_fill=(10, 14, 22, 255),
            )
            cy += font.size + tracking

    img.alpha_composite(text_layer(img.size, draw))
    return img


def pattern_bottom_right(base):
    """D: 右下にタイトル＋その下にサブタイトル（安田指示 2026-12-15）。

    2026-12-16の水彩原画は明るいため、暗グラデーションの座布団は敷かず、
    墨色文字＋紙色ハローで読ませる。桟橋の澪（中央右）やフェリーを
    隠さないよう、文字ブロックは y≈500 以下に収める。
    """
    img = base.copy()

    probe = ImageDraw.Draw(img)
    title_font = load_font(84)
    title_tracking = 22
    tw = spaced_width(probe, TITLE, title_font, title_tracking)
    sub_font = load_font(31)
    sub_tracking = 5
    sw = spaced_width(probe, SUBTITLE, sub_font, sub_tracking)

    right = img.width - 44
    title_x = right - tw
    title_y = img.height - 168
    sub_x = right - sw
    sub_y = title_y + 104

    def draw(d):
        draw_spaced(d, (title_x, title_y), TITLE, title_font, title_tracking,
                    fill=(22, 36, 54, 255), stroke_width=2,
                    stroke_fill=(246, 243, 235, 255))
        draw_spaced(d, (sub_x, sub_y), SUBTITLE, sub_font, sub_tracking,
                    fill=(46, 60, 76, 255), stroke_width=1,
                    stroke_fill=(246, 243, 235, 255))

    img.alpha_composite(
        text_layer(img.size, draw, shadow_rgb=(248, 245, 238), blur=8)
    )
    return img


PATTERNS = {
    "a-top": pattern_top,
    "b-bottom": pattern_bottom,
    "c-vertical": pattern_vertical,
    "d-bottom-right": pattern_bottom_right,
}
ADOPTED = "d-bottom-right"


def save(img, path):
    # 元画像と同じく減色して容量を抑える（1200x675 維持）
    img.convert("RGB").quantize(colors=256, method=Image.MEDIANCUT).save(
        path, optimize=True
    )
    print(f"wrote {path} ({os.path.getsize(path)} bytes)")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--candidates", metavar="DIR",
                    help="候補3パターンをこのフォルダへ書き出す")
    ap.add_argument("--pattern", choices=sorted(PATTERNS), default=ADOPTED,
                    help="thumbnail.png に採用するパターン")
    args = ap.parse_args()

    base = Image.open(SRC).convert("RGBA")
    if base.size != (1200, 675):
        base = base.resize((1200, 675), Image.LANCZOS)

    if args.candidates:
        os.makedirs(args.candidates, exist_ok=True)
        for name, fn in PATTERNS.items():
            save(fn(base), os.path.join(args.candidates, f"title-{name}.png"))
        return

    save(PATTERNS[args.pattern](base), DST)


if __name__ == "__main__":
    sys.exit(main())
