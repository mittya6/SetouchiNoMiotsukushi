#!/usr/bin/env python3
"""岡部船長の肌（顔・首・手）だけを日焼け色に加工する（ADR-0034）。

シナリオ本文の「日に焼けた顔」と、ADR-0026 のファッションイラスト風
立ち絵（肌が白い）の食い違いを直すための色調整。生成し直すと顔立ち・
制服・構図が変わってしまうため、既存画像の肌色ピクセルだけを
暗く茶色寄りに寄せ、線画・水彩の質感・陰影はそのまま残す。

肌判定: 顔・首の範囲（上部中央）と手の範囲（下部左右）に限定し、
R>=G>=B 寄りで赤みのあるピクセルだけを選ぶ。白シャツ（赤みが弱い）、
金ボタン・金モール（赤みが強すぎる）、白髪・白髭（無彩色）、紺の制服は
この条件で外れる。マスクはぼかして境界をなじませる。

使い方:
  python3 tools/tan_okabe.py            # img/character/okabe/*.png と
                                         # img/character/okabe.png を上書き
  python3 tools/tan_okabe.py --check    # 書き込まず対象ピクセル数だけ表示

元画像は materials/pre-tanned-okabe-2026-12-18/ に退避してから実行すること。
再実行すると日焼けが重なるので、やり直す場合は退避した元画像から始める。
"""
import argparse
import os
import sys

import numpy as np
from PIL import Image, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TARGETS = [
    "img/character/okabe/normal.png",
    "img/character/okabe/serious.png",
    "img/character/okabe/smile.png",
    "img/character/okabe.png",  # 既定表情（normal）由来のポートレート
]
STRENGTH = 0.3  # 2026-12-23 安田指摘: 0.8 は焼けすぎて画風がアニメ調にずれる。
# 他の人よりほんのり日焼け程度に弱めた（元画像から再適用すること）


def tan(im, strength=STRENGTH):
    a = np.asarray(im).astype(np.float32)
    h, w = a.shape[:2]
    yy, xx = np.mgrid[0:h, 0:w]
    xn, yn = xx / w, yy / h
    r, g, b, al = a[..., 0], a[..., 1], a[..., 2], a[..., 3]
    # 顔・首（帽子と襟の金章を避けた範囲）と、両手（袖の金モールより下）
    region = (
        ((yn > 0.115) & (yn < 0.345) & (xn > 0.27) & (xn < 0.73))
        | ((yn > 0.835) & (((xn > 0.03) & (xn < 0.30))
                           | ((xn > 0.70) & (xn < 0.97))))
    )
    skin = (
        region & (al > 10) & (r > 85) & (r >= g) & (g >= b - 8)
        & ((r - b) > 24) & ((r - b) < 0.44 * r)
        & ((r - g) < 0.24 * r) & ((g - b) < 0.30 * np.maximum(g, 1))
    )
    # 赤みの強さでマスクを滑らかにし、境界をぼかす
    m = np.clip(((r - b) - 24) / 30, 0, 1) * skin
    mm = Image.fromarray((m * 255).astype(np.uint8)).filter(
        ImageFilter.GaussianBlur(1.2))
    m = np.asarray(mm).astype(np.float32) / 255 * strength
    # 日焼け色へ: 明るさを落とし、青を強く引いて茶色に寄せる。
    # 元の陰影・水彩のムラは比例変換で残る
    out = a.copy()
    for i, t in enumerate([r * 0.86, g * 0.66, b * 0.50]):
        out[..., i] = a[..., i] * (1 - m) + t * m
    return (Image.fromarray(np.clip(out, 0, 255).astype(np.uint8), "RGBA"),
            int(skin.sum()))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true",
                    help="書き込まず対象ピクセル数だけ表示")
    args = ap.parse_args()
    for rel in TARGETS:
        path = os.path.join(ROOT, rel)
        im = Image.open(path).convert("RGBA")
        out, count = tan(im)
        print(f"{rel}: 肌ピクセル {count}")
        if not args.check:
            out.save(path)
    return 0


if __name__ == "__main__":
    sys.exit(main())
