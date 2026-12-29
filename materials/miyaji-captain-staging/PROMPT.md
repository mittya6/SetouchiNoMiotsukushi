# 宮地清治 立ち絵生成プロンプト（2026-12-29）

Antigravity CLI (agy) headless で生成。参照画風: img/character/okabe/normal.png,
img/character/kajiwara/normal.png（手描き水彩・ファッションイラスト風、正面、
腰〜太ももあたりまで、下端は水彩がにじんでフェード）

背景: 鉄浜島航路（潮見島⇔鉄浜島）の船長が岡部茂と同じだったため、別人物
「宮地清治（みやじ せいじ、52歳）」を新設。元・鉄浜造船所の機関士で、
フェリー「はがね丸」の船長。岡部（63歳・白髪・正装の紺制服＋制帽）、
梶原（50代・日焼け・作業着＋手ぬぐい）、真鍋（40代女性）と見分けがつく姿。

## 共通スタイル指定
- Hand-painted watercolor fashion illustration, same style as the reference
  images: soft watercolor washes, delicate ink linework, muted colors,
  realistic adult proportions (not anime, not chibi), Japanese visual-novel
  character standing portrait.
- Front-facing, standing, arms relaxed at sides, cropped around mid-thigh,
  bottom edge fading out in loose watercolor wash like the references.
- Plain pure white background, single character only, no text, no scenery.
- Portrait orientation, character centered, head near top with small margin.

## 宮地清治
Japanese man in his early 50s, captain of a small island ferry, former shipyard
marine engineer. Lean build, calm intelligent face, round metal-rimmed glasses,
short salt-and-pepper hair combed straight back, clean-shaven. Pale grey-blue
single-breasted uniform jacket worn open over a light open-collar shirt, no
tie, a small dark notebook tucked in the breast pocket, dark grey trousers.
No cap, no tenugui, no beard.

- normal: calm, quietly observant expression, mouth closed, looking at viewer.
- serious: same man, same outfit, same pose/composition — grave, thoughtful
  expression, brows slightly drawn, mouth closed. Expression difference only.

## 生成経路（2026-12-29）
Antigravity（agy）で生成を試みたが、画像生成クォータ枯渇
（HTTP 429、リセットまで約4時間47分）のため、過去の枯渇時と
同じくClaude画像生成で生成した（normal は岡部・梶原の立ち絵を
画風参照、serious は normal の表情違い編集）。
materials/captains-staging/postprocess.py で透過PNG化し高さ720pxに整え、
img/character/miyaji/normal.png（368×720）・serious.png（366×720）に配置。
