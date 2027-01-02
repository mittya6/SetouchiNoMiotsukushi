#!/usr/bin/env node
/* UI指摘対応（ADR-0004）の検証:
 * ローカルサーバー＋ヘッドレスChromiumで第1章を操作し、
 * 座布団・ガイド明度・2列均等割り・スライダー・ログ/セーブ/ロード/設定・
 * 既読マーク・タイプライターを確認する。スクリーンショットは verify/14〜19。
 * 実行: NODE_PATH=/tmp/setouchi-verify/node_modules node tools/verify-ui.js
 * （playwright-core と chromium_headless_shell が必要） */
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright-core");

const ROOT = path.dirname(__dirname);
const EXE = process.env.CHROMIUM_EXE ||
  path.join(process.env.HOME,
    ".cache/ms-playwright/chromium_headless_shell-1259/" +
    "chrome-headless-shell-linux64/chrome-headless-shell");
const MIME = { ".html": "text/html", ".js": "text/javascript",
  ".css": "text/css", ".json": "application/json", ".png": "image/png",
  ".ogg": "audio/ogg", ".mid": "audio/midi" };

let pass = 0, fail = 0;
function check(name, ok, extra) {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? " " + extra : ""}`);
  if (ok) pass += 1; else fail += 1;
}

// ログ・セーブなどの各種ボタンはギアパネルの中（ADR-0032）なので、
// 押す前にギアボタンを押してパネルを開く
async function openGear(pg) {
  if (!(await pg.locator("#gear-panel").isVisible())) {
    await pg.click("#gear-button");
    await pg.waitForTimeout(120);
  }
}

async function closeGear(pg) {
  if (await pg.locator("#gear-panel").isVisible()) {
    await pg.click("#gear-close");
    await pg.waitForTimeout(120);
  }
}

async function main() {
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent(req.url.split("?")[0]);
    const file = path.join(ROOT, url === "/" ? "index.html" : url);
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream" });
      res.end(data);
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const url = `http://127.0.0.1:${port}/`;

  const browser = await chromium.launch({
    executablePath: EXE,
    args: ["--autoplay-policy=no-user-gesture-required"],
  });
  const context = await browser.newContext({ viewport: { width: 900, height: 980 } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  const badResponses = [];
  page.on("response", (r) => { if (r.status() >= 400) badResponses.push(r.url()); });

  const game = () => page.evaluate(() => window.__gameState());
  // メッセージが続く間はコマンドを選べない（ADR-0015）ため、
  // コマンド実行前に本文クリックで最後のページまで読み切る
  const finishMessage = async () => {
    for (let i = 0; i < 30; i += 1) {
      const s = await page.evaluate(() => window.__gameState());
      if (s.commandsEnabled) return;
      await page.click("#text-window");
      await page.waitForTimeout(120);
    }
  };
  const clickCmd = async (labelPart) => {
    await closeGear(page); // パネルがコマンドを覆うので先に閉じる
    await finishMessage();
    // アイコンUI（ADR-0047）: 展開中の対象になければ、種類の
    // アイコンを順に開いて対象を探す。手帳アイコンは押すと開いて
    // しまうので、手帳自体を探すとき以外は開かない。
    const findAndClick = async () => {
      const btns = page.locator("#command-menu [data-command-index]");
      for (let i = 0; i < await btns.count(); i += 1) {
        const btn = btns.nth(i);
        const label = (await btn.getAttribute("data-label")) ||
          (await btn.textContent()) || "";
        if (label.includes(labelPart) && await btn.isEnabled()) {
          await btn.click();
        await page.waitForTimeout(300);
          return true;
        }
      }
      return false;
    };
    if (await findAndClick()) return true;
    const categories = await page.evaluate(() =>
      [...document.querySelectorAll("#command-menu .command-category")]
        .map((b) => b.dataset.category));
    for (const category of categories) {
      if (category === "notebook" &&
          !labelPart.includes("てちょう") && !labelPart.includes("手帳")) {
        continue;
      }
      await page.locator(
        `#command-menu .command-category[data-category="${category}"]`)
        .click();
      await page.waitForTimeout(50);
      if (await findAndClick()) return true;
    }
    return false;
  };
  // タイプライター完了＋最終ページまでページ送りする
  const waitText = async () => {
    for (let i = 0; i < 10; i += 1) {
      await page.waitForFunction(() => {
        const s = window.__gameState();
        return !s.pendingImage && s.textShown === s.textPageFull;
      }, null, { timeout: 15000 });
      if (!(await game()).hasNextPage) return;
      await page.click("#text-window");
      await page.waitForTimeout(120);
    }
  };

  await page.goto(url);
  await page.waitForTimeout(600);
  // 0. 最初はオープニング画面だけ（モーダルではなくタイトル画面）
  check("最初はオープニング画面のみ表示",
    await page.locator("#opening-screen").isVisible() &&
    !(await page.locator("#game-screen").isVisible()));
  const openingRect = await page.evaluate(() => {
    const rect = (id) => {
      const r = document.getElementById(id).getBoundingClientRect();
      return { h: r.height, w: r.width, left: r.left, right: r.right,
        top: r.top, bottom: r.bottom };
    };
    return { ...rect("opening-screen"), scene: rect("opening-scene"),
      card: rect("opening-card"), text: rect("opening-text"),
      footer: rect("opening-footer") };
  });
  const eraStartAt = Date.now();
  await page.click("#start-button");
  await page.waitForTimeout(1600);
  // 時代表示（ADR-0093）：黒い背景に白い文字で「1984年 秋」
  const eraStyle = await page.evaluate(() => {
    const card = document.getElementById("era-card");
    const text = document.getElementById("era-card-text");
    const cs = getComputedStyle(card);
    const ts = getComputedStyle(text);
    return { visible: !card.hidden, bg: cs.backgroundColor,
      color: ts.color, opacity: Number(ts.opacity),
      text: text.textContent.trim(),
      fontSize: parseFloat(ts.fontSize) };
  });
  check("はじめる直後に黒背景・白文字の時代表示「1984年 秋」",
    eraStyle.visible && eraStyle.text === "1984年 秋" &&
    eraStyle.bg === "rgb(0, 0, 0)" &&
    eraStyle.color === "rgb(255, 255, 255)" &&
    eraStyle.opacity > 0.9 && eraStyle.fontSize >= 40,
    JSON.stringify(eraStyle));
  await page.screenshot({ path: path.join(ROOT, "verify", "183-era-card.png") });
  // フェードアウトは2.85秒（ADR-0094。0.85秒から約2秒延長）
  await page.waitForFunction(() =>
    document.getElementById("era-card").classList.contains("is-leaving"),
    null, { timeout: 10000 });
  const eraFade = await page.evaluate(() => {
    const card = document.getElementById("era-card");
    const text = document.getElementById("era-card-text");
    const ts = getComputedStyle(text);
    const r = text.getBoundingClientRect();
    return { card: getComputedStyle(card).transitionDuration,
      text: ts.transitionDuration,
      letterSpacing: parseFloat(ts.letterSpacing),
      fontSize: parseFloat(ts.fontSize),
      transform: ts.transform,
      x: r.x, y: r.y, w: r.width };
  });
  check("時代表示のフェードアウトは2.85秒（文字は1.7秒）",
    eraFade.card === "2.85s" &&
    eraFade.text.split(", ").every((d) => d === "1.7s"),
    JSON.stringify(eraFade));
  // フェードアウト開始で文字が跳ばないこと（ADR-0095）。
  // is-showing を外したときに基本値（字間0.55em・下へ10px）へ
  // 一瞬で戻ると文章がカクつく。表示中の字間0.38em・位置のまま
  // 薄れるだけになっているかを見る
  check("時代表示の文字はフェードアウト開始で跳ばない",
    Math.abs(eraFade.letterSpacing - eraFade.fontSize * 0.38) < 1 &&
    (eraFade.transform === "none" ||
      eraFade.transform === "matrix(1, 0, 0, 1, 0, 0)"),
    JSON.stringify(eraFade));
  await page.waitForFunction(() => !window.__gameState().eraCardVisible,
    null, { timeout: 10000 });
  check("時代表示の合計は約4.9秒（4.5秒以上）",
    Date.now() - eraStartAt >= 4500,
    `${Date.now() - eraStartAt}ms`);
  check("時代表示のフェードアウト後にゲーム画面へ切り替わる",
    !(await page.locator("#opening-screen").isVisible()) &&
    await page.locator("#game-screen").isVisible());
  check("導入文の先頭に「1984年秋」は書かれていない",
    !(await game()).textFull.includes("1984年秋"),
    (await game()).textFull.slice(0, 40));
  // オープニングの高さはUI含めたゲーム画面全体と揃える（ADR-0033）
  const gameRect = await page.evaluate(() => {
    const rect = (id) => {
      const r = document.getElementById(id).getBoundingClientRect();
      return { h: r.height, w: r.width, left: r.left, right: r.right,
        top: r.top, bottom: r.bottom };
    };
    return { ...rect("game-screen"), scene: rect("scene-view"),
      commands: rect("command-menu"), footer: rect("footer-bar") };
  });
  check("オープニング高さ＝ゲーム画面全体の高さ",
    Math.abs(openingRect.h - gameRect.h) <= 1,
    JSON.stringify({ openingH: Math.round(openingRect.h),
      gameH: Math.round(gameRect.h) }));
  // オープニングの幅・左右位置もゲーム画面と揃える（ADR-0035）
  check("オープニング幅・左右位置＝ゲーム画面",
    Math.abs(openingRect.w - gameRect.w) <= 1 &&
    Math.abs(openingRect.left - gameRect.left) <= 1 &&
    Math.abs(openingRect.right - gameRect.right) <= 1,
    JSON.stringify({ opening: { w: Math.round(openingRect.w),
        left: Math.round(openingRect.left),
        right: Math.round(openingRect.right) },
      game: { w: Math.round(gameRect.w),
        left: Math.round(gameRect.left),
        right: Math.round(gameRect.right) } }));

  // オープニングもプレイ中と同じ列の幅・高さ（ADR-0042）：情景画像は
  // 同じ大きさ・位置、フッターも同じ位置。間の並びは情景→タイトル・
  // はじめる枠→説明文枠→フッター（ADR-0054）
  const sameRect = (a, b) =>
    Math.abs(a.h - b.h) <= 1 && Math.abs(a.w - b.w) <= 1 &&
    Math.abs(a.left - b.left) <= 1 && Math.abs(a.top - b.top) <= 1;
  check("オープニング情景＝プレイ中の情景（大きさ・位置）",
    sameRect(openingRect.scene, gameRect.scene),
    JSON.stringify({ opening: openingRect.scene, game: gameRect.scene }));
  check("オープニングの並びは情景→タイトル→説明文→フッター",
    openingRect.scene.bottom <= openingRect.card.top &&
    openingRect.card.bottom <= openingRect.text.top &&
    openingRect.text.bottom <= openingRect.footer.top,
    JSON.stringify({ sceneBottom: Math.round(openingRect.scene.bottom),
      cardTop: Math.round(openingRect.card.top),
      cardBottom: Math.round(openingRect.card.bottom),
      textTop: Math.round(openingRect.text.top),
      textBottom: Math.round(openingRect.text.bottom),
      footerTop: Math.round(openingRect.footer.top) }));
  // フッターは画面下部固定で流れの外（ADR-0060）なので、その分だけ
  // タイトル枠がコマンド枠より高くなる
  check("タイトル・はじめる枠の高さ≧コマンド枠の高さ・幅は同じ",
    openingRect.card.h >= gameRect.commands.h - 1 &&
    Math.abs(openingRect.card.w - gameRect.commands.w) <= 1,
    JSON.stringify({ card: openingRect.card, commands: gameRect.commands }));
  check("オープニングフッター＝プレイ中のフッター位置",
    Math.abs(openingRect.footer.top - gameRect.footer.top) <= 1 &&
    Math.abs(openingRect.footer.bottom - gameRect.footer.bottom) <= 1,
    JSON.stringify({ opening: openingRect.footer, game: gameRect.footer }));

  // 1. シーンタイトルの座布団
  const placeStyle = await page.evaluate(() => {
    const el = document.getElementById("place-label");
    const cs = getComputedStyle(el);
    return { bg: cs.backgroundImage, text: el.textContent };
  });
  check("シーンタイトルに座布団（暗グラデーション）",
    placeStyle.bg.includes("linear-gradient") &&
    placeStyle.text.includes("しおかぜ"), JSON.stringify(placeStyle));

  // 2. 操作ガイドの明度（旧 #71839a より明るい）
  const hintColor = await page.evaluate(() =>
    getComputedStyle(document.getElementById("hint")).color);
  const rgb = hintColor.match(/\d+/g).map(Number);
  check("操作ガイドが明るい", rgb[0] + rgb[1] + rgb[2] > 0x71 + 0x83 + 0x9a,
    hintColor);

  // 2b. 場面入場時は種類も対象も未選択（ADR-0055）。Enterでは
  // 何も実行されず、矢印キーで初めて種類・対象が選ばれる
  await finishMessage();
  const initialCommand = await page.evaluate(() => {
    const s = window.__gameState();
    return {
      selected: s.selected,
      category: s.commandCategory,
      backlogLength: s.backlogLength,
      active: [...document.querySelectorAll(
        "#command-menu .command-category.active")]
        .map((b) => b.dataset.category),
      expanded: [...document.querySelectorAll(
        "#command-menu .command-category")]
        .map((b) => b.getAttribute("aria-expanded")),
      subcommands: document.querySelectorAll(
        "#command-menu .command-subcommand").length,
    };
  });
  await page.keyboard.press("Enter");
  await page.waitForTimeout(120);
  const afterInitialEnter = await game();
  check("場面入場時は未選択でEnterでも実行されない",
    initialCommand.selected === -1 &&
    initialCommand.category === null &&
    initialCommand.active.length === 0 &&
    // 手帳は展開しないので aria-expanded 自体が無い（ADR-0063）
    initialCommand.expanded.every((v) => v === "false" || v === null) &&
    initialCommand.subcommands === 0 &&
    afterInitialEnter.selected === -1 &&
    afterInitialEnter.commandCategory === null &&
    afterInitialEnter.backlogLength === initialCommand.backlogLength,
    JSON.stringify({ initialCommand,
      selected: afterInitialEnter.selected,
      category: afterInitialEnter.commandCategory }));
  await page.keyboard.press("ArrowLeft");
  await page.waitForTimeout(120);
  const afterInitialLeft = await game();
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(120);
  const afterInitialRight = await game();
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(120);
  await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(120);
  const afterInitialDown = await game();
  check("未選択から矢印キーで種類と対象を選べる",
    afterInitialLeft.commandCategory === "notebook" &&
    afterInitialRight.commandCategory === "move" &&
    // 船の中にも「話す」（岡部船長）がある（ADR-0080）
    afterInitialDown.commandCategory === "talk" &&
    afterInitialDown.selected === 3,
    JSON.stringify({
      left: afterInitialLeft.commandCategory,
      right: afterInitialRight.commandCategory,
      down: afterInitialDown.commandCategory,
      selected: afterInitialDown.selected,
    }));

  // 2c. カーソルがコマンド領域外へ出たら未選択に戻る（ADR-0056）。
  // サブコマンドの上では維持し、キーボードで選んだ場合は
  // カーソルを文章・画像へ移しても解除しない
  const centerOf = async (selector) => {
    const box = await page.locator(selector).first().boundingBox();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const moveMouseTo = async (selector) => {
    const p = await centerOf(selector);
    await page.mouse.move(p.x, p.y);
    await page.waitForTimeout(150);
  };
  await page.locator(
    '#command-menu .command-category[data-category="search"]').hover();
  await page.waitForTimeout(150);
  await page.keyboard.press("ArrowLeft"); // キーボードで「話す」へ
  await page.waitForTimeout(150);
  await moveMouseTo("#text-window");
  const keyboardKept = await game();
  await page.locator(
    '#command-menu .command-category[data-category="move"]').hover();
  await page.waitForTimeout(150);
  await moveMouseTo("#command-menu .command-subcommand");
  const onSubcommand = await game();
  await moveMouseTo("#text-window");
  const afterLeaveToText = await page.evaluate(() => {
    const s = window.__gameState();
    return {
      selected: s.selected,
      category: s.commandCategory,
      active: document.querySelectorAll(
        "#command-menu .command-category.active").length,
      subcommands: document.querySelectorAll(
        "#command-menu .command-subcommand").length,
    };
  });
  await page.locator(
    '#command-menu .command-category[data-category="search"]').hover();
  await page.waitForTimeout(150);
  const hoverSearch = await game();
  await moveMouseTo("#scene-view");
  const afterLeaveToScene = await game();
  check("カーソルがコマンド領域外へ出たら未選択に戻る" +
      "（サブコマンド上・キーボード選択は維持）",
    keyboardKept.commandCategory === "talk" &&
    onSubcommand.commandCategory === "move" &&
    afterLeaveToText.selected === -1 &&
    afterLeaveToText.category === null &&
    afterLeaveToText.active === 0 &&
    afterLeaveToText.subcommands === 0 &&
    hoverSearch.commandCategory === "search" &&
    afterLeaveToScene.selected === -1 &&
    afterLeaveToScene.commandCategory === null,
    JSON.stringify({
      keyboardKept: keyboardKept.commandCategory,
      onSubcommand: onSubcommand.commandCategory,
      afterLeaveToText,
      hoverSearch: hoverSearch.commandCategory,
      afterLeaveToScene: {
        selected: afterLeaveToScene.selected,
        category: afterLeaveToScene.commandCategory,
      },
    }));
  // 後続の配置チェック用に「調べる」を開き直す
  await page.locator(
    '#command-menu .command-category[data-category="search"]').hover();
  await page.waitForTimeout(150);

  // 2c2. 情景画の「調べる」ホットスポット（ADR-0081、カーソルは
  // ADR-0096）: 画の上に虫眼鏡アイコン／マーカーは置かず、画の上に
  // カーソルがある間ずっと虫眼鏡で、調べられる場所に当たると
  // 虫眼鏡自体が光って対象名が出る。クリックでサブコマンドと
  // 同じ結果になる。メッセージ表示中は無効化され、同じ場所の
  // クリックは本文送りになる
  const hotspotSel =
    '.scene-hotspot[data-label="しらべる：海と島々"]';
  const hotspotBefore = await game();
  // 調べられない場所でも虫眼鏡（光らない）になっていること
  const plainScenePoint = await page.evaluate(() => {
    const view = document.getElementById("scene-view");
    const r = view.getBoundingClientRect();
    for (let fy = 0.06; fy < 0.95; fy += 0.04) {
      for (let fx = 0.04; fx < 0.97; fx += 0.04) {
        const x = r.left + r.width * fx;
        const y = r.top + r.height * fy;
        const under = document.elementFromPoint(x, y);
        if (under && view.contains(under) &&
            !under.closest(".scene-hotspot")) {
          return { x, y };
        }
      }
    }
    return null;
  });
  await page.mouse.move(plainScenePoint.x, plainScenePoint.y);
  await page.waitForTimeout(250);
  const plainCursor = await page.evaluate(() => {
    const cur = document.getElementById("scene-cursor");
    const view = document.getElementById("scene-view");
    return {
      visible: !cur.hidden,
      glowing: cur.classList.contains("is-glowing"),
      nativeCursor: getComputedStyle(view).cursor,
      stateVisible: window.__gameState().sceneCursorVisible,
      stateGlowing: window.__gameState().sceneCursorGlowing,
    };
  });
  check("情景画カーソル: 調べられない場所でも虫眼鏡で光らない",
    plainCursor.visible && !plainCursor.glowing &&
    plainCursor.nativeCursor === "none" &&
    plainCursor.stateVisible && !plainCursor.stateGlowing,
    JSON.stringify(plainCursor));
  await page.screenshot({
    path: path.join(ROOT, "verify/185-scene-cursor-plain.png") });
  await page.locator(hotspotSel).hover();
  await page.waitForTimeout(300);
  const hotspotHover = await page.evaluate((sel) => {
    const btn = document.querySelector(sel);
    const marker = btn.querySelector(".scene-hotspot-marker");
    const name = btn.querySelector(".scene-hotspot-name");
    const cur = document.getElementById("scene-cursor");
    return {
      nativeCursor: getComputedStyle(btn).cursor,
      cursorVisible: !cur.hidden,
      glowing: cur.classList.contains("is-glowing"),
      glowFilter: getComputedStyle(cur.querySelector("svg")).filter,
      markerDisplay: getComputedStyle(marker).display,
      nameOpacity: Number(getComputedStyle(name).opacity),
      nameText: name.textContent,
      labels: window.__gameState().hotspotLabels,
      enabled: window.__gameState().hotspotsEnabled,
      stateGlowing: window.__gameState().sceneCursorGlowing,
    };
  }, hotspotSel);
  check("情景画ホットスポット: ホバーで虫眼鏡が赤よりのピンク色に光り対象名が出る（画の上にマーカーなし）",
    hotspotHover.nativeCursor === "none" &&
    hotspotHover.cursorVisible && hotspotHover.glowing &&
    hotspotHover.glowFilter.includes("drop-shadow") &&
    hotspotHover.glowFilter.includes("255, 90, 140") &&
    hotspotHover.markerDisplay === "none" &&
    hotspotHover.nameOpacity > 0.95 &&
    hotspotHover.nameText === "海と島々" &&
    hotspotHover.enabled &&
    hotspotHover.labels.length === 3 &&
    hotspotHover.stateGlowing,
    JSON.stringify(hotspotHover));
  await page.screenshot({
    path: path.join(ROOT, "verify/176-scene-hotspot-cursor.png") });
  await page.locator(hotspotSel).click();
  await page.waitForTimeout(300);
  const hotspotClicked = await game();
  check("情景画ホットスポット: クリックで調べるサブコマンドと同じ実行",
    hotspotClicked.backlogLength > hotspotBefore.backlogLength &&
    (hotspotClicked.visited.ferry || [])
      .includes("しらべる：海と島々") &&
    hotspotClicked.messageInProgress &&
    !hotspotClicked.hotspotsEnabled,
    JSON.stringify({
      backlog: [hotspotBefore.backlogLength, hotspotClicked.backlogLength],
      visited: hotspotClicked.visited.ferry,
      messageInProgress: hotspotClicked.messageInProgress,
      hotspotsEnabled: hotspotClicked.hotspotsEnabled,
    }));
  // 画が切り替わらない「調べる」は対象部分をズームする（ADR-0083）
  check("情景画ホットスポット: 画が変わらない調べるは対象をズーム",
    hotspotClicked.hotspotZoom &&
    hotspotClicked.hotspotZoom.label === "しらべる：海と島々" &&
    hotspotClicked.hotspotZoom.scale >= 1.45 &&
    hotspotClicked.hotspotZoom.scale <= 2.0 &&
    hotspotClicked.sceneImageZoomed,
    JSON.stringify(hotspotClicked.hotspotZoom));
  // ズームは最初から対象位置を原点に直線的に寄る（ADR-0092）。
  // 遷移の途中で原点が対象位置に固定され、原点自体は
  // 遷移対象になっていないこと（中央寄りに拡大してから
  // 対象へ寄るカーブにならない）
  const zoomOriginMid = await page.evaluate(() => {
    const img = document.getElementById("scene-image");
    const st = getComputedStyle(img);
    const origin = st.transformOrigin.split(/\s+/).map(parseFloat);
    return {
      originXPct: origin[0] / img.offsetWidth * 100,
      originYPct: origin[1] / img.offsetHeight * 100,
      transitionProperty: st.transitionProperty,
    };
  });
  check("情景画ホットスポット: ズーム原点は最初から対象位置で固定",
    Math.abs(zoomOriginMid.originXPct - 35) < 0.5 &&
    Math.abs(zoomOriginMid.originYPct - 26) < 0.5 &&
    !zoomOriginMid.transitionProperty.includes("transform-origin"),
    JSON.stringify(zoomOriginMid));
  await page.waitForTimeout(250);
  const hotspotZoomVisual = await page.evaluate(() => {
    const img = document.getElementById("scene-image");
    const m = /matrix\(([^,]+),/.exec(getComputedStyle(img).transform);
    return {
      scale: m ? Number(m[1]) : null,
      animationName: getComputedStyle(img).animationName,
    };
  });
  check("情景画ホットスポット: ズーム中は拡大表示でKen Burns停止",
    hotspotZoomVisual.scale > 1.3 &&
    hotspotZoomVisual.animationName === "none",
    JSON.stringify(hotspotZoomVisual));
  await page.screenshot({
    path: path.join(ROOT, "verify/177-scene-hotspot-zoom.png") });
  // メッセージ表示中に同じ場所をクリックしても調べ直さず本文送り
  const backlogDuringMessage = hotspotClicked.backlogLength;
  await page.locator(hotspotSel).click({ force: true });
  await page.waitForTimeout(200);
  const afterHotspotAdvance = await game();
  check("メッセージ表示中のホットスポット位置クリックは本文送り",
    afterHotspotAdvance.backlogLength === backlogDuringMessage,
    JSON.stringify({
      backlog: [backlogDuringMessage, afterHotspotAdvance.backlogLength],
    }));
  await finishMessage();
  // 文章が最後まで到達しても自動では戻らない（ADR-0090）。
  // 最終ページでは文章送りアイコン（▼）が表示され続け、
  // 約1.5秒待ってもズームしたままであること
  await page.waitForTimeout(1500);
  const zoomHeld = await game();
  check("情景画ホットスポット: 最終ページでも自動で戻らず▼表示",
    zoomHeld.hotspotZoom &&
    zoomHeld.hotspotZoom.label === "しらべる：海と島々" &&
    zoomHeld.sceneImageZoomed &&
    !zoomHeld.messageInProgress &&
    !zoomHeld.hasNextPage &&
    zoomHeld.pageIndicatorVisible &&
    zoomHeld.examineReturnPending &&
    zoomHeld.examineReturnPending.kind === "zoom" &&
    !zoomHeld.hotspotsEnabled,
    JSON.stringify({
      zoom: zoomHeld.hotspotZoom,
      indicator: zoomHeld.pageIndicatorVisible,
      pending: zoomHeld.examineReturnPending,
    }));
  await page.screenshot({
    path: path.join(ROOT,
      "verify/179-examine-final-page-indicator.png") });
  await page.screenshot({
    path: path.join(ROOT,
      "verify/examine-return-20261230a.png") });
  // 最後にもう一度クリックしたらズームが元に戻る（ADR-0090）
  await page.click("#text-window");
  await page.waitForFunction(
    () => window.__gameState().hotspotsEnabled &&
      !window.__gameState().sceneImageZoomed, null,
    { timeout: 5000 });
  const hotspotVisited = await page.evaluate((sel) => {
    const btn = document.querySelector(sel);
    return {
      visitedClass: btn.classList.contains("visited"),
      enabled: window.__gameState().hotspotsEnabled,
    };
  }, hotspotSel);
  check("調べた対象のホットスポットは既読表示で再び有効",
    hotspotVisited.visitedClass && hotspotVisited.enabled,
    JSON.stringify(hotspotVisited));
  // 画の外（文章エリア）へ出たら虫眼鏡は消えて通常カーソルに戻る
  const textBox = await page.locator("#text-window").boundingBox();
  await page.mouse.move(
    textBox.x + textBox.width / 2, textBox.y + textBox.height / 2);
  await page.waitForTimeout(200);
  const cursorOutside = await page.evaluate(() => ({
    hidden: document.getElementById("scene-cursor").hidden,
    stateVisible: window.__gameState().sceneCursorVisible,
    textCursor: getComputedStyle(
      document.getElementById("text-window")).cursor,
  }));
  check("情景画カーソル: 画の外では虫眼鏡が消える",
    cursorOutside.hidden && !cursorOutside.stateVisible &&
    cursorOutside.textCursor !== "none",
    JSON.stringify(cursorOutside));
  // 最後のクリックでズームは戻り、Ken Burns が再開し、
  // 文章送りアイコンも消える（ADR-0083、復帰はADR-0090）
  const hotspotZoomReturned = await page.evaluate(() => {
    const img = document.getElementById("scene-image");
    const st = window.__gameState();
    return {
      zoom: st.hotspotZoom,
      zoomedClass: img.classList.contains("hotspot-zoomed"),
      animationName: getComputedStyle(img).animationName,
      indicator: st.pageIndicatorVisible,
      pending: st.examineReturnPending,
    };
  });
  check("情景画ホットスポット: 最後のクリックでズームが戻る",
    hotspotZoomReturned.zoom === null &&
    !hotspotZoomReturned.zoomedClass &&
    hotspotZoomReturned.animationName === "ken-burns" &&
    !hotspotZoomReturned.indicator &&
    hotspotZoomReturned.pending === null,
    JSON.stringify(hotspotZoomReturned));
  // コマンドメニュー経由の「調べる」でも同じズームになる
  check("コマンド経由の調べるも実行できる",
    await clickCmd("海と島々"));
  const menuZoom = await game();
  check("コマンド経由の調べるでも対象をズーム",
    menuZoom.hotspotZoom &&
    menuZoom.hotspotZoom.label === "しらべる：海と島々" &&
    menuZoom.sceneImageZoomed,
    JSON.stringify(menuZoom.hotspotZoom));
  await finishMessage();
  // 最後のクリックを待つ間でも次の操作はブロックされない
  // （ADR-0090）。もう一度「調べる」を実行でき、前のズームを
  // 戻して新しい文章とズームが始まること
  check("最後のクリック待ちでも次のコマンドを実行できる",
    await clickCmd("海と島々"));
  const menuZoomAgain = await game();
  check("最後のクリック待ち中の再実行でも対象をズーム",
    menuZoomAgain.hotspotZoom &&
    menuZoomAgain.hotspotZoom.label === "しらべる：海と島々" &&
    menuZoomAgain.sceneImageZoomed &&
    menuZoomAgain.messageInProgress,
    JSON.stringify(menuZoomAgain.hotspotZoom));
  await finishMessage();
  // コマンド経由でも最終ページで▼が出て、最後のクリックで戻る
  const menuZoomFinal = await game();
  check("コマンド経由の調べるも最終ページで▼表示",
    menuZoomFinal.pageIndicatorVisible &&
    menuZoomFinal.examineReturnPending &&
    menuZoomFinal.examineReturnPending.kind === "zoom" &&
    menuZoomFinal.sceneImageZoomed,
    JSON.stringify(menuZoomFinal.examineReturnPending));
  await page.click("#text-window");
  await page.waitForFunction(
    () => window.__gameState().hotspotsEnabled &&
      !window.__gameState().sceneImageZoomed &&
      !window.__gameState().pageIndicatorVisible, null,
    { timeout: 5000 });
  // 後続の種類名ホバー検証用に「調べる」を開き直す
  await page.locator(
    '#command-menu .command-category[data-category="search"]').hover();
  await page.waitForTimeout(150);

  // 2d. 種類名のホバーアニメーション（ADR-0059）: ホバー中の
  // 「調べる」は元の文字が消え、広がった複製文字が引き締まって
  // 浮かび上がり切ること。ホバーしていない種類は元のまま。
  // ホバーインは0.9sで、途中（約150ms）でも広がった文字が
  // 薄く見えていること（不透明度の前倒し）
  const labelSwapMid = await page.evaluate(() => {
    const label = document.querySelector(
      '#command-menu .command-category[data-category="search"]' +
      " .command-category-label");
    const after = getComputedStyle(label, "::after");
    const match = /matrix\(([^,]+),/.exec(after.transform || "");
    return {
      afterOpacity: Number(after.opacity),
      afterLetterSpacing: parseFloat(after.letterSpacing),
      afterScale: match ? Number(match[1]) : null,
      transitionDuration: after.transitionDuration,
    };
  });
  check("種類名ホバーインはゆっくりで、広がった文字が薄く見える",
    labelSwapMid.transitionDuration.includes("0.9s") &&
    labelSwapMid.afterOpacity > 0.25 &&
    labelSwapMid.afterOpacity < 0.95 &&
    labelSwapMid.afterScale !== null &&
    labelSwapMid.afterScale > 1.1,
    JSON.stringify(labelSwapMid));
  await page.screenshot({
    path: path.join(ROOT, "verify/124-command-label-hover-swap-mid.png") });
  await page.waitForTimeout(900);
  const labelSwap = await page.evaluate(() => {
    const stateOf = (category) => {
      const label = document.querySelector(
        `#command-menu .command-category[data-category="${category}"]` +
        " .command-category-label");
      const after = getComputedStyle(label, "::after");
      const match = /matrix\(([^,]+),/.exec(after.transform || "");
      return {
        color: getComputedStyle(label).color,
        afterOpacity: Number(after.opacity),
        afterLetterSpacing: parseFloat(after.letterSpacing),
        afterScale: match ? Number(match[1]) : null,
        afterContent: after.content,
      };
    };
    return { search: stateOf("search"), move: stateOf("move") };
  });
  check("種類名ホバーで文字が入れ替わる（他は元のまま）",
    labelSwap.search.color === "rgba(0, 0, 0, 0)" &&
    labelSwap.search.afterOpacity > 0.95 &&
    labelSwap.search.afterLetterSpacing < 1 &&
    labelSwap.search.afterScale !== null &&
    Math.abs(labelSwap.search.afterScale - 1) < 0.02 &&
    labelSwap.search.afterContent.includes("調べる") &&
    labelSwap.move.afterOpacity < 0.05 &&
    labelSwap.move.color !== "rgba(0, 0, 0, 0)",
    JSON.stringify(labelSwap));
  await page.screenshot({
    path: path.join(ROOT, "verify/123-command-label-hover-swap.png") });

  // 3. アイコンUI（ADR-0047／0049）: 種類の丸アイコンが1行に
  // 同じ大きさで並び、展開中の対象は2列で均等幅
  // （対象のポップアニメーションが終わってから配置を測る）
  await page.waitForTimeout(550);
  const boxes = await page.evaluate(() => {
    const rects = (selector) =>
      [...document.querySelectorAll(selector)].map((b) => {
        const r = b.getBoundingClientRect();
        return { x: Math.round(r.x), y: Math.round(r.y),
          w: Math.round(r.width), h: Math.round(r.height),
          text: b.textContent.trim() };
      });
    return {
      categories: rects("#command-menu .command-category"),
      subcommands: rects("#command-menu .command-subcommand"),
    };
  });
  check("丸アイコン4つが1行同寸・対象3つが2列均等幅",
    boxes.categories.length === 4 &&
    boxes.categories.every(
      (b) => Math.abs(b.y - boxes.categories[0].y) <= 2) &&
    boxes.categories.every(
      (b) => Math.abs(b.w - boxes.categories[0].w) <= 1 &&
        Math.abs(b.w - b.h) <= 1) &&
    boxes.subcommands.length === 3 &&
    boxes.subcommands[0].y === boxes.subcommands[1].y &&
    boxes.subcommands[2].y !== boxes.subcommands[0].y &&
    Math.abs(boxes.subcommands[0].w - boxes.subcommands[1].w) <= 1,
    JSON.stringify(boxes));

  // 3b. 手帳は必ず一番最後（ADR-0048）。種類名は線画と一緒に
  // 丸いアイコンの中へ収め、余白（種類同士の間隔）も広く取る
  // （ADR-0049）
  const notebookLast = await page.evaluate(() => {
    const cats = [...document.querySelectorAll(
      "#command-menu .command-category")];
    const icon = cats[0] &&
      cats[0].querySelector(".command-category-icon");
    const label = icon &&
      icon.querySelector(".command-category-label");
    const row = document.querySelector(".command-categories");
    const iconRect = icon && icon.getBoundingClientRect();
    const labelRect = label && label.getBoundingClientRect();
    return {
      order: cats.map((b) => b.dataset.category),
      iconRadius: icon ? getComputedStyle(icon).borderRadius : "",
      iconSize: iconRect ? Math.round(iconRect.width) : 0,
      iconHeight: iconRect ? Math.round(iconRect.height) : 0,
      labelText: label ? label.textContent : "",
      labelInside: !!iconRect && !!labelRect &&
        labelRect.left >= iconRect.left &&
        labelRect.right <= iconRect.right &&
        labelRect.top >= iconRect.top &&
        labelRect.bottom <= iconRect.bottom,
      gap: row ? parseFloat(getComputedStyle(row).gap) : 0,
      labels: window.__gameState().commandLabels,
    };
  });
  check("手帳が一番最後・種類名が丸アイコンの中・余白広め",
    notebookLast.order[notebookLast.order.length - 1] === "notebook" &&
    notebookLast.labels[notebookLast.labels.length - 1] === "てちょう" &&
    notebookLast.iconRadius.includes("50%") &&
    notebookLast.iconSize >= 70 &&
    Math.abs(notebookLast.iconSize - notebookLast.iconHeight) <= 1 &&
    notebookLast.labelText === "移動" && notebookLast.labelInside &&
    notebookLast.gap >= 12,
    JSON.stringify(notebookLast));

  // 3c. サブコマンド展開のポップはゆっくりめ（2026-12-25 安田指示で
  // 0.22s→0.44s、段階の遅延も2倍）。表示途中から押せる
  const subcommandPop = await page.evaluate(() =>
    [...document.querySelectorAll("#command-menu .command-subcommand")]
      .map((el) => {
        const cs = getComputedStyle(el);
        return { duration: cs.animationDuration, delay: cs.animationDelay,
          name: cs.animationName, pointerEvents: cs.pointerEvents };
      }));
  check("サブコマンド表示アニメーションは0.44s・遅延も2倍・途中から押せる",
    subcommandPop.length === 3 &&
    subcommandPop.every((s) => s.name === "command-subcommand-pop" &&
      s.duration === "0.44s" && s.pointerEvents === "auto") &&
    subcommandPop[0].delay === "0s" &&
    subcommandPop[1].delay === "0.05s" &&
    subcommandPop[2].delay === "0.1s",
    JSON.stringify(subcommandPop));

  // 3d. 手帳コマンドは万年筆付きの絵（正方形に近い形、
  // ADR-0070・0072）で、下の「手帳」の文字はなく、他の
  // コマンドと余白を空けて右側に置く。ホバーしても
  // サブコマンドは出ない（2026-12-25 安田指示、ADR-0063）
  const notebookFloat = await page.evaluate(() => {
    const cats = [...document.querySelectorAll(
      "#command-menu .command-category")];
    const notebook = cats[cats.length - 1];
    const prev = cats[cats.length - 2];
    const first = cats[0];
    const second = cats[1];
    const gapToNotebook = notebook.getBoundingClientRect().left -
      prev.getBoundingClientRect().right;
    const gapOthers = second.getBoundingClientRect().left -
      first.getBoundingClientRect().right;
    const book = notebook.querySelector(".notebook-float-book");
    const shadow = notebook.querySelector(".notebook-float-shadow");
    const img = notebook.querySelector("img.notebook-float-book");
    // 右から左に開く向き（ADR-0073）: 金のゴムバンドが左側にある。
    // 左右の帯の金色っぽさ（R+Bの差）を画素で比べる
    let goldLeft = 0;
    let goldRight = 0;
    if (img && img.complete && img.naturalWidth > 0) {
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0);
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      const stripGold = (x0, x1) => {
        let sum = 0;
        let count = 0;
        for (let y = Math.floor(canvas.height * 0.05);
          y < canvas.height * 0.95; y += 4) {
          for (let x = Math.floor(canvas.width * x0);
            x < canvas.width * x1; x += 2) {
            const i = (y * canvas.width + x) * 4;
            if (data[i + 3] > 200) {
              sum += Math.max(0, data[i] - data[i + 2]);
              count += 1;
            }
          }
        }
        return count ? sum / count : 0;
      };
      goldLeft = stripGold(0.04, 0.14);
      goldRight = stripGold(0.86, 0.96);
    }
    return {
      isNotebookClass:
        notebook.classList.contains("command-category-notebook"),
      hasCircleIcon: !!notebook.querySelector(".command-category-icon"),
      hasBook: !!book,
      bookAnimation: book ? getComputedStyle(book).animationName : "",
      hasShadow: !!shadow,
      label: notebook.querySelector(".command-category-label")
        ?.textContent ?? null,
      imgSrc: img ? img.getAttribute("src") : null,
      imgLoaded: !!img && img.complete && img.naturalWidth > 0,
      imgRatio: img && img.naturalHeight
        ? img.naturalWidth / img.naturalHeight : 0,
      bookRatio: book && book.getBoundingClientRect().height
        ? book.getBoundingClientRect().width /
          book.getBoundingClientRect().height : 0,
      ariaLabel: notebook.getAttribute("aria-label"),
      ariaExpanded: notebook.getAttribute("aria-expanded"),
      gapToNotebook: Math.round(gapToNotebook),
      gapOthers: Math.round(gapOthers),
      goldLeft: Math.round(goldLeft),
      goldRight: Math.round(goldRight),
    };
  });
  await page.locator(
    '#command-menu .command-category[data-category="notebook"]').hover();
  await page.waitForTimeout(400);
  const notebookHover = await page.evaluate(() => {
    const notebook = document.querySelector(
      '#command-menu .command-category[data-category="notebook"]');
    const book = notebook.querySelector(".notebook-float-book");
    const lift = notebook.querySelector(".notebook-float-lift");
    return {
      category: window.__gameState().commandCategory,
      subcommands: document.querySelectorAll(
        "#command-menu .command-subcommand").length,
      filter: getComputedStyle(book).filter,
      liftTransform: getComputedStyle(lift).transform,
    };
  });
  check("手帳は右から左に開く向きの正方形に近い万年筆付きの絵・文字なし・右側に余白・サブコマンドなし",
    notebookFloat.isNotebookClass &&
    !notebookFloat.hasCircleIcon &&
    notebookFloat.hasBook &&
    notebookFloat.bookAnimation === "notebook-float-bob" &&
    notebookFloat.hasShadow &&
    notebookFloat.label === null &&
    (notebookFloat.imgSrc || "").includes("img/ui/notebook-icon.png") &&
    notebookFloat.goldLeft > notebookFloat.goldRight + 20 &&
    notebookFloat.imgLoaded &&
    notebookFloat.imgRatio > 0.8 && notebookFloat.imgRatio < 1.05 &&
    notebookFloat.bookRatio > 0.75 && notebookFloat.bookRatio < 1.1 &&
    notebookFloat.ariaLabel === "手帳を開く" &&
    notebookFloat.ariaExpanded === null &&
    notebookFloat.gapToNotebook > notebookFloat.gapOthers + 30 &&
    notebookHover.category === "notebook" &&
    notebookHover.subcommands === 0,
    JSON.stringify({ notebookFloat, notebookHover }));
  await page.screenshot({
    path: path.join(ROOT, "verify/162-notebook-command-right-to-left.png") });

  // 3e. 手帳の光りはカーソルが乗っている間だけ（ADR-0075）。
  // カーソルをコマンド領域内の空き（サブコマンド欄）へ移すと、
  // 種類は手帳のまま（.active）でも光りと持ち上がりは消える
  const subBox = await page.evaluate(() => {
    const r = document.querySelector(
      "#command-menu .command-subcommands").getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await page.mouse.move(subBox.x, subBox.y);
  await page.waitForTimeout(450);
  const notebookLeft = await page.evaluate(() => {
    const notebook = document.querySelector(
      '#command-menu .command-category[data-category="notebook"]');
    const book = notebook.querySelector(".notebook-float-book");
    const lift = notebook.querySelector(".notebook-float-lift");
    return {
      category: window.__gameState().commandCategory,
      active: notebook.classList.contains("active"),
      hovering: notebook.matches(":hover"),
      filter: getComputedStyle(book).filter,
      liftTransform: getComputedStyle(lift).transform,
      buttonTransform: getComputedStyle(notebook).transform,
    };
  });
  check("手帳はホバー中だけ光り、カーソルが離れたら光りと持ち上がりが消える",
    notebookHover.filter.includes("drop-shadow") &&
    notebookHover.liftTransform !== "none" &&
    notebookLeft.category === "notebook" &&
    notebookLeft.active &&
    !notebookLeft.hovering &&
    notebookLeft.filter === "none" &&
    notebookLeft.liftTransform === "none" &&
    notebookLeft.buttonTransform === "none",
    JSON.stringify({ notebookHover, notebookLeft }));
  await page.screenshot({
    path: path.join(ROOT, "verify/166-notebook-glow-off-after-leave.png") });
  // 後続のチェック用に「調べる」を開き直す
  await page.locator(
    '#command-menu .command-category[data-category="search"]').hover();
  await page.waitForTimeout(650);

  // 4. フッター常時表示はタイトル・章タイトル・ギアボタンのみ（ADR-0032）
  const footerOnly = await page.evaluate(() => {
    const visible = (id) => {
      const el = document.getElementById(id);
      const r = el.getBoundingClientRect();
      return getComputedStyle(el).display !== "none" && r.width > 0;
    };
    return {
      title: visible("game-title"),
      chapter: visible("chapter-label"),
      gear: visible("gear-button"),
      gearSvg: !!document.querySelector("#gear-button svg"),
      panelHidden: document.getElementById("gear-panel").hidden,
      expanded: document.getElementById("gear-button")
        .getAttribute("aria-expanded"),
      hiddenButtons: ["backlog-button",
        "save-button", "load-button", "settings-button", "mute-button",
        "volume-slider", "system-message", "hint"]
        .every((id) => !visible(id)),
    };
  });
  check("フッターはタイトル・章タイトル・ギアのみ、各種UIは非表示",
    footerOnly.title && footerOnly.chapter && footerOnly.gear &&
    footerOnly.gearSvg && footerOnly.panelHidden &&
    footerOnly.expanded === "false" && footerOnly.hiddenButtons,
    JSON.stringify(footerOnly));

  // 4b. 画像が一番上、フッターはコマンドより下
  const layout = await page.evaluate(() => {
    const top = (id) => document.getElementById(id).getBoundingClientRect().top;
    const bottom = (id) =>
      document.getElementById(id).getBoundingClientRect().bottom;
    return {
      sceneTop: Math.round(top("scene-view")),
      sceneBottom: Math.round(bottom("scene-view")),
      textTop: Math.round(top("text-window")),
      menuBottom: Math.round(bottom("command-menu")),
      footerTop: Math.round(top("footer-bar")),
      titleInFooter: !!document.querySelector("#footer-bar #game-title"),
      chapterInFooter: !!document.querySelector("#footer-bar #chapter-label"),
      gearInFooter: !!document.querySelector("#footer-bar #gear-button"),
      buttonsInGearPanel: ["backlog-button",
        "save-button", "load-button", "settings-button", "mute-button",
        "volume-slider", "system-message", "hint"]
        .every((id) => document.querySelector(`#gear-panel #${id}`)),
    };
  });
  check("画像が最上部・フッターはタイトルと章とギア・各種UIはギアパネル内",
    layout.sceneTop <= 10 && layout.sceneBottom <= layout.textTop &&
    layout.menuBottom <= layout.footerTop &&
    layout.titleInFooter && layout.chapterInFooter && layout.gearInFooter &&
    layout.buttonsInGearPanel,
    JSON.stringify(layout));

  // 4b2. フッターは画面下部固定。画面が低くてコマンド部がフッターと
  // 重なりそうなときは、コマンド部がアニメーションで押し上がって
  // 文章部に重なり（コマンドが前面）、フッターとは重ならない（ADR-0060）
  await page.setViewportSize({ width: 900, height: 560 });
  // 押し上げはサブコマンドが出て溢れるときだけ（ADR-0062）なので、
  // 「調べる」（対象3つ・2行）を展開してから測る
  await page.locator('#command-menu .command-category[data-category="search"]').hover();
  await page.waitForTimeout(700); // margin-top の遷移（0.35s）完了待ち
  const pushed = await page.evaluate(() => {
    const rect = (id) => document.getElementById(id).getBoundingClientRect();
    const menu = document.getElementById("command-menu");
    const cs = getComputedStyle(menu);
    return {
      footerBottom: Math.round(rect("footer-bar").bottom),
      innerH: window.innerHeight,
      footerPosition: getComputedStyle(
        document.getElementById("footer-bar")).position,
      menuTop: Math.round(rect("command-menu").top),
      menuBottom: Math.round(rect("command-menu").bottom),
      textBottom: Math.round(rect("text-window").bottom),
      footerTop: Math.round(rect("footer-bar").top),
      marginTop: menu.style.marginTop,
      shifted: menu.classList.contains("is-shifted"),
      transition: cs.transitionProperty + " " + cs.transitionDuration,
      menuZ: Number(cs.zIndex),
      textZ: Number(getComputedStyle(
        document.getElementById("text-window")).zIndex),
    };
  });
  check("フッター画面下部固定・コマンド押し上げで文章に重なりフッターと重ならない",
    pushed.footerPosition === "fixed" &&
    pushed.footerBottom === pushed.innerH &&
    pushed.shifted && pushed.marginTop.startsWith("-") &&
    pushed.menuBottom <= pushed.footerTop - 7 &&
    pushed.menuTop < pushed.textBottom &&
    pushed.menuZ > pushed.textZ &&
    pushed.transition.includes("margin-top") &&
    pushed.transition.includes("0.35s"),
    JSON.stringify(pushed));
  await page.screenshot({
    path: path.join(ROOT, "verify/126-footer-fixed-command-pushed.png") });
  await page.setViewportSize({ width: 900, height: 980 });
  await page.waitForTimeout(600);
  const restored = await page.evaluate(() => {
    const menu = document.getElementById("command-menu");
    return { marginTop: menu.style.marginTop,
      shifted: menu.classList.contains("is-shifted"),
      menuBottom: Math.round(menu.getBoundingClientRect().bottom),
      footerTop: Math.round(
        document.getElementById("footer-bar").getBoundingClientRect().top) };
  });
  check("画面が高くなるとコマンド部は元の位置へ戻る",
    restored.marginTop === "" && !restored.shifted &&
    restored.menuBottom <= restored.footerTop,
    JSON.stringify(restored));

  // 4b3. サブコマンドが表示されていないときは、低い画面でも
  // 押し上がらず文章部と重ならない（ADR-0062）。サブコマンド欄の
  // 空き領域（2行分の最小高さ）を押し上げ判定に含めない。
  // 展開して高さが溢れるときだけ押し上がって文章部に重なる
  await page.setViewportSize({ width: 1200, height: 600 });
  await page.mouse.move(600, 60); // 情景へ移して未選択に戻す
  await page.waitForTimeout(600);
  const unselectedLow = await page.evaluate(() => {
    const rect = (id) => document.getElementById(id).getBoundingClientRect();
    const menu = document.getElementById("command-menu");
    return {
      subCount: document.querySelectorAll(
        "#command-menu .command-subcommand").length,
      shifted: menu.classList.contains("is-shifted"),
      marginTop: menu.style.marginTop,
      menuTop: Math.round(rect("command-menu").top),
      textBottom: Math.round(rect("text-window").bottom),
      categoryBottom: Math.round(document.querySelector(
        ".command-categories").getBoundingClientRect().bottom),
      footerTop: Math.round(rect("footer-bar").top),
    };
  });
  check("初期状態（サブコマンド非表示）は押し上がらず文章部と重ならない",
    unselectedLow.subCount === 0 && !unselectedLow.shifted &&
    unselectedLow.marginTop === "" &&
    unselectedLow.menuTop >= unselectedLow.textBottom + 7 &&
    unselectedLow.categoryBottom <= unselectedLow.footerTop,
    JSON.stringify(unselectedLow));
  await page.screenshot({
    path: path.join(ROOT, "verify/136-command-no-overlap-initial.png") });
  await page.locator('#command-menu .command-category[data-category="search"]').hover();
  await page.waitForTimeout(700); // 押し上げアニメーション完了待ち
  const expandedLow = await page.evaluate(() => {
    const rect = (id) => document.getElementById(id).getBoundingClientRect();
    const menu = document.getElementById("command-menu");
    return {
      subCount: document.querySelectorAll(
        "#command-menu .command-subcommand").length,
      shifted: menu.classList.contains("is-shifted"),
      marginTop: menu.style.marginTop,
      menuTop: Math.round(rect("command-menu").top),
      menuBottom: Math.round(rect("command-menu").bottom),
      textBottom: Math.round(rect("text-window").bottom),
      footerTop: Math.round(rect("footer-bar").top),
    };
  });
  check("サブコマンド展開で溢れるときだけ押し上がって文章部に重なる",
    expandedLow.subCount >= 3 && expandedLow.shifted &&
    expandedLow.marginTop.startsWith("-") &&
    expandedLow.menuTop < expandedLow.textBottom &&
    expandedLow.menuBottom <= expandedLow.footerTop - 7,
    JSON.stringify(expandedLow));
  await page.screenshot({
    path: path.join(ROOT, "verify/137-command-pushed-expanded-low.png") });

  // 4b3b. サブコマンドが1行分（対象1〜2件）しか出ていなくても、
  // 2行表示された想定で押し上げる（ADR-0071）。2行出る「調べる」
  // と押し上げ量が同じで、種類を移してもコマンド部が上下しない。
  // 未選択のときは従来どおり押し上がらない（上の4b3で確認済み）
  await page.locator(
    '#command-menu .command-category[data-category="move"]').hover();
  await page.waitForTimeout(700); // 押し上げアニメーション完了待ち
  const oneRowLow = await page.evaluate(() => {
    const rect = (id) => document.getElementById(id).getBoundingClientRect();
    const menu = document.getElementById("command-menu");
    const subs = [...document.querySelectorAll(
      "#command-menu .command-subcommand")];
    return {
      subCount: subs.length,
      shifted: menu.classList.contains("is-shifted"),
      marginTop: menu.style.marginTop,
      menuTop: Math.round(rect("command-menu").top),
      subBottom: subs.length
        ? Math.round(Math.max(...subs.map(
            (s) => s.getBoundingClientRect().bottom)))
        : null,
      footerTop: Math.round(rect("footer-bar").top),
    };
  });
  check("サブコマンド1行でも2行分の想定で押し上がる",
    oneRowLow.subCount >= 1 && oneRowLow.subCount <= 2 &&
    oneRowLow.shifted &&
    oneRowLow.marginTop === expandedLow.marginTop &&
    oneRowLow.menuTop === expandedLow.menuTop &&
    oneRowLow.subBottom <= oneRowLow.footerTop - 7,
    JSON.stringify({ oneRowLow, expandedLow }));
  await page.screenshot({
    path: path.join(ROOT, "verify/157-one-row-two-row-shift.png") });

  // 4b4. ページ全体はスクロールしない（ADR-0068）。タッチパッドの
  // ホイール操作で画面がずれないよう、低い画面（中身が溢れる高さ）
  // でもホイールを送っても scrollY と情景の位置が変わらないこと。
  // 手帳・ログ等の内側スクロールは対象外（overflow-y: auto のまま）
  const beforeWheel = await page.evaluate(() => ({
    scrollY: window.scrollY,
    sceneTop: Math.round(
      document.getElementById("scene-view").getBoundingClientRect().top),
    htmlOverflow: getComputedStyle(document.documentElement).overflow,
    bodyOverflow: getComputedStyle(document.body).overflow,
  }));
  await page.mouse.move(600, 100);
  await page.mouse.wheel(0, 800);
  await page.waitForTimeout(400);
  const afterWheel = await page.evaluate(() => ({
    scrollY: window.scrollY,
    sceneTop: Math.round(
      document.getElementById("scene-view").getBoundingClientRect().top),
  }));
  check("ページ全体はスクロールしない（ホイールでもずれない）",
    beforeWheel.htmlOverflow === "hidden" &&
    beforeWheel.bodyOverflow === "hidden" &&
    afterWheel.scrollY === 0 &&
    afterWheel.sceneTop === beforeWheel.sceneTop,
    JSON.stringify({ beforeWheel, afterWheel }));
  await page.screenshot({
    path: path.join(ROOT, "verify/149-page-no-scroll-low.png") });
  await page.mouse.move(600, 60);
  await page.setViewportSize({ width: 900, height: 980 });
  await page.waitForTimeout(600);

  // 4c. ギアボタンでパネルが開き、各種ボタン・音量・ガイドが見える
  await page.click("#gear-button");
  await page.waitForTimeout(200);
  const gearOpen = await page.evaluate(() => {
    const visible = (id) => {
      const r = document.getElementById(id).getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const s = document.getElementById("volume-slider");
    const panel = document.getElementById("gear-panel").getBoundingClientRect();
    const footer = document.getElementById("footer-bar").getBoundingClientRect();
    return {
      expanded: document.getElementById("gear-button")
        .getAttribute("aria-expanded"),
      buttonsVisible: ["backlog-button",
        "save-button", "load-button", "settings-button", "mute-button",
        "volume-slider", "hint"].every(visible),
      volVar: s.style.getPropertyValue("--vol"),
      panelAboveFooter: Math.round(panel.bottom) <= Math.round(footer.top),
      panelRightAligned: Math.abs(panel.right - footer.right) <= 1,
      // 手帳・地図はコマンド側で開けるのでギアパネルには置かない（ADR-0058）
      noNotebookMap: !document.getElementById("notebook-button") &&
        !document.getElementById("map-button"),
    };
  });
  check("ギアでパネル展開・各種UI表示（手帳・地図なし）・音量塗り分け・フッターの上に右寄せ",
    gearOpen.expanded === "true" && gearOpen.buttonsVisible &&
    gearOpen.volVar !== "" && gearOpen.panelAboveFooter &&
    gearOpen.panelRightAligned && gearOpen.noNotebookMap,
    JSON.stringify(gearOpen));

  // 4c2. 音量スライダーは左が小さい・右が大きい（金色バーは左側、ADR-0033）
  const sliderDir = await page.evaluate(() => {
    const s = document.getElementById("volume-slider");
    // 擬似要素の計算スタイルは取れないので、スタイルシートのルールを見る
    let rule = "";
    for (const sheet of document.styleSheets) {
      for (const r of sheet.cssRules) {
        if (r.selectorText &&
            r.selectorText.includes("::-webkit-slider-runnable-track")) {
          rule = r.cssText;
        }
      }
    }
    return { value: s.value, volVar: s.style.getPropertyValue("--vol"),
      rule };
  });
  check("音量スライダーの金色バーは左側（to right）",
    sliderDir.rule.includes("linear-gradient(to right") &&
    !sliderDir.rule.includes("to left") &&
    sliderDir.volVar === `${sliderDir.value}%`,
    JSON.stringify(sliderDir));

  // 4d. 閉じるボタン／ギア再押下／外側クリック／Escapeで閉じる
  await page.click("#gear-close");
  await page.waitForTimeout(120);
  const closedByClose = !(await page.locator("#gear-panel").isVisible());
  await page.click("#gear-button");
  await page.waitForTimeout(120);
  await page.click("#gear-button");
  await page.waitForTimeout(120);
  const closedByGear = !(await page.locator("#gear-panel").isVisible());
  await page.click("#gear-button");
  await page.waitForTimeout(120);
  await page.click("#scene-view", { position: { x: 30, y: 30 } });
  await page.waitForTimeout(120);
  const closedByOutside = !(await page.locator("#gear-panel").isVisible());
  await page.click("#gear-button");
  await page.waitForTimeout(120);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(120);
  const closedByEscape = !(await page.locator("#gear-panel").isVisible()) &&
    await page.evaluate(() =>
      document.getElementById("gear-button").getAttribute("aria-expanded") ===
        "false");
  check("ギアパネルは閉じるボタン・ギア再押下・外側クリック・Escapeで閉じる",
    closedByClose && closedByGear && closedByOutside && closedByEscape,
    JSON.stringify({ closedByClose, closedByGear, closedByOutside,
      closedByEscape }));

  await waitText();
  await page.screenshot({ path: path.join(ROOT, "verify/14-ui-ferry.png") });

  // 6. 既読マーク（選んだコマンドに✓、未選択には付かない）
  // 6a. 手紙は初回だけ甲板で読む1枚画（ADR-0036）。ノートPC寸法で撮る
  await page.setViewportSize({ width: 1366, height: 768 });
  check("手紙コマンド", await clickCmd("和子からの手紙"));
  // 初回1枚画へ切り替わる場合はズームしない（ADR-0083）
  const letterZoom = await game();
  check("初回1枚画へ切り替わる調べるはズームしない",
    letterZoom.hotspotZoom === null && !letterZoom.sceneImageZoomed,
    JSON.stringify(letterZoom.hotspotZoom));
  // 6b. 初回だけ「澪（みお）」と読みを教える（ADR-0039）。
  // ふりがなのあるページで実画面を撮る
  let furiganaShot = false;
  for (let i = 0; i < 10 && !furiganaShot; i += 1) {
    await page.waitForFunction(() => {
      const st = window.__gameState();
      return !st.pendingImage && st.textShown === st.textPageFull;
    }, null, { timeout: 15000 });
    const st = await game();
    if (st.textPageFull.includes("澪（みお）")) {
      await page.screenshot({
        path: path.join(ROOT, "verify/59-letter-furigana-first.png") });
      furiganaShot = true;
    } else if (st.hasNextPage) {
      await page.click("#text-window");
      await page.waitForTimeout(120);
    } else break;
  }
  const firstFurigana = await game();
  check("手紙の初回は澪（みお）とふりがなが1回だけ付く",
    furiganaShot &&
    firstFurigana.textFull.split("（みお）").length - 1 === 1 &&
    firstFurigana.textFull.includes("娘の澪（みお）が帰省中"),
    firstFurigana.textFull.slice(0, 80));
  await waitText();
  const firstLetter = await page.evaluate(() => ({
    displayed: window.__imageState().displayedSceneSrc,
    portraitVisible:
      !document.getElementById("portrait-box").hidden,
    restore: window.__gameState().sceneImageRestore,
    indicator: window.__gameState().pageIndicatorVisible,
    pending: window.__gameState().examineReturnPending,
  }));
  check("手紙の初回は1枚画・人物表示なし・戻し先は甲板画",
    firstLetter.displayed ===
      "img/scene/ferry_letter.png?v=20261218b" &&
    !firstLetter.portraitVisible &&
    firstLetter.restore === "img/scene/ferry.png?v=20261229f",
    JSON.stringify(firstLetter));
  // 画像が切り替わる「調べる」も最終ページで▼が出て、
  // 最後のクリックで元に戻る（ADR-0090）
  check("切り替え画の調べるも最終ページで▼表示",
    firstLetter.indicator &&
    firstLetter.pending &&
    firstLetter.pending.kind === "image",
    JSON.stringify(firstLetter.pending));
  await page.screenshot({
    path: path.join(ROOT, "verify/57-ferry-letter-first.png") });
  // 初回表示中にセーブ→リロード→ロードしても1枚画と戻し先が保たれる
  await openGear(page); await page.click("#save-button");
  await page.waitForTimeout(500);
  await page.reload();
  await page.waitForTimeout(600);
  await page.click("#start-button");
  await page.waitForTimeout(400);
  await openGear(page); await page.click("#load-button");
  await page.waitForTimeout(600);
  await waitText();
  const loadedLetter = await page.evaluate(() => ({
    displayed: window.__imageState().displayedSceneSrc,
    restore: window.__gameState().sceneImageRestore,
    visited: window.__gameState().visited,
  }));
  check("ロード後も手紙の1枚画と戻し先・既読が保たれる",
    loadedLetter.displayed ===
      "img/scene/ferry_letter.png?v=20261218b" &&
    loadedLetter.restore === "img/scene/ferry.png?v=20261229f" &&
    (loadedLetter.visited.ferry || [])
      .includes("しらべる：和子からの手紙"),
    JSON.stringify(loadedLetter));
  // 2回目は従来通り甲板画に戻る
  check("手紙を読み直す", await clickCmd("和子からの手紙"));
  await waitText();
  const secondLetter = await page.evaluate(() => ({
    displayed: window.__imageState().displayedSceneSrc,
    portraitVisible:
      !document.getElementById("portrait-box").hidden,
    restore: window.__gameState().sceneImageRestore,
  }));
  check("手紙の2回目は通常の甲板画・人物表示なし",
    secondLetter.displayed === "img/scene/ferry.png?v=20261229f" &&
    !secondLetter.portraitVisible &&
    secondLetter.restore === null,
    JSON.stringify(secondLetter));
  const secondFurigana = await game();
  check("手紙の2回目はふりがななしの通常表記",
    !secondFurigana.textFull.includes("（みお）") &&
    secondFurigana.textFull.includes("娘の澪が帰省中"),
    secondFurigana.textFull.slice(0, 80));
  await page.setViewportSize({ width: 900, height: 980 });
  // 本文クリックでカーソルがコマンド領域外へ出て未選択に戻る
  // （ADR-0056）ので、既読マークは「調べる」を開き直して測る
  await page.locator(
    '#command-menu .command-category[data-category="search"]').hover();
  await page.waitForTimeout(150);
  const visitedInfo = await page.evaluate(() =>
    [...document.querySelectorAll("#command-menu button")].map((b) => ({
      text: b.textContent, visited: b.classList.contains("visited"),
    })));
  // 海と島々は情景画ホットスポット（ADR-0081）で実行済みなので✓が付く
  check("既読マーク: 手紙と海と島々に✓、他はなし",
    visitedInfo.some((b) => b.text.includes("✓") && b.text.includes("手紙") && b.visited) &&
    visitedInfo.some((b) => b.text.includes("✓") && b.text.includes("海と島々") && b.visited) &&
    visitedInfo.filter((b) => b.visited).length === 2,
    JSON.stringify(visitedInfo));
  await page.screenshot({ path: path.join(ROOT, "verify/15-ui-visited.png") });

  // 5a. バックログ
  await openGear(page); await page.click("#backlog-button");
  await page.waitForTimeout(300);
  const backlogText = await page.locator("#panel-body").textContent();
  check("バックログに導入文とコマンドと手紙が載る",
    await page.locator("#panel-overlay").isVisible() &&
    backlogText.includes("瀬戸内の海は") &&
    backlogText.includes("▶ しらべる：和子からの手紙") &&
    backlogText.includes("家出なんかじゃありません") === false &&
    backlogText.includes("娘の澪（みお）が帰省中"),
    backlogText.slice(0, 120));
  await page.screenshot({ path: path.join(ROOT, "verify/16-ui-backlog.png") });
  await page.click("#panel-close");

  // 進行: 船の中で船長→港→民宿→和子（ADR-0080）
  check("船長コマンド（船の中）", await clickCmd("岡部船長"));
  await waitText();
  const captainState = await game();
  check("岡部船長とは船の中で話し、証言フラグが立つ",
    captainState.sceneId === "ferry" &&
    captainState.flags.includes("heard_captain") &&
    captainState.textFull.includes("澪ちゃんの姿を見とらん"),
    JSON.stringify({ scene: captainState.sceneId,
      flags: captainState.flags }));
  await page.screenshot({ path: path.join(ROOT,
    "verify/173-captain-on-ferry.png") });
  check("到着コマンド", await clickCmd("潮見島に到着する"));
  await waitText();
  const afterSceneChange = await page.evaluate(() => {
    const s = window.__gameState();
    return {
      sceneId: s.sceneId,
      selected: s.selected,
      category: s.commandCategory,
      subcommands: document.querySelectorAll(
        "#command-menu .command-subcommand").length,
    };
  });
  await page.keyboard.press("ArrowUp");
  await page.waitForTimeout(120);
  const afterSceneChangeUp = await game();
  check("場面が変わると未選択に戻り、↑で末尾の種類を選べる",
    afterSceneChange.selected === -1 &&
    afterSceneChange.category === null &&
    afterSceneChange.subcommands === 0 &&
    afterSceneChangeUp.commandCategory === "notebook",
    JSON.stringify({ afterSceneChange,
      up: afterSceneChangeUp.commandCategory }));
  const portState = await game();
  check("到着直後の港に船長コマンドはない（半券発見後の追加会話のみ）",
    !portState.commandLabels.some((label) => label.includes("岡部船長")),
    JSON.stringify(portState.commandLabels));
  check("民宿へ移動", await clickCmd("民宿「みやけ」へ"));
  await waitText();
  check("和子と話す", await clickCmd("はなす：和子"));
  await waitText();
  // サブコマンドを選んだら消して未選択に戻す（2026-12-26 安田指示、
  // ADR-0069）。展開したままだと押し上がったコマンド部が文章部に
  // 重なって、表示された文章が隠れることがある
  const afterSubcommand = await page.evaluate(() => {
    const s = window.__gameState();
    return {
      selected: s.selected,
      category: s.commandCategory,
      subcommands: document.querySelectorAll(
        "#command-menu .command-subcommand").length,
      activeCategories: document.querySelectorAll(
        "#command-menu .command-category.active").length,
    };
  });
  await page.screenshot({
    path: path.join(ROOT, "verify/152-subcommand-unselected.png") });
  check("サブコマンド選択後は消えて未選択に戻る",
    afterSubcommand.selected === -1 &&
    afterSubcommand.category === null &&
    afterSubcommand.subcommands === 0 &&
    afterSubcommand.activeCategories === 0,
    JSON.stringify(afterSubcommand));
  let s = await game();
  check("民宿でフラグ保持", s.sceneId === "minshuku" &&
    s.flags.includes("talked_kazuko") && s.items.includes("letter"),
    JSON.stringify(s));

  // 5b. セーブ→リロード→ロードで復元
  await openGear(page); await page.click("#save-button");
  await page.waitForTimeout(200);
  const savedRaw = (await page.evaluate(() => window.__idbDump())).save;
  check("セーブがIndexedDBに保存", !!savedRaw &&
    JSON.parse(savedRaw).sceneId === "minshuku");
  const beforeReload = await game();

  await page.reload();
  await page.waitForTimeout(600);
  await page.click("#start-button");
  await page.waitForTimeout(300);
  s = await game();
  check("リロード後は最初から", s.sceneId === "ferry", JSON.stringify(s.sceneId));
  await openGear(page); await page.click("#load-button");
  await page.waitForTimeout(300);
  await waitText();
  s = await game();
  check("ロードでシーン・フラグ・持ち物・ログ・既読を復元",
    s.sceneId === "minshuku" &&
    s.flags.includes("talked_kazuko") &&
    s.flags.includes("heard_captain") &&
    s.items.includes("letter") &&
    s.backlogLength === beforeReload.backlogLength &&
    (s.visited.minshuku || []).includes("はなす：和子") &&
    !s.hasNextPage && s.textShown === s.textPageFull &&
    s.textFull.includes("家出なんかじゃありません"),
    JSON.stringify(s));
  const roomVisible = await page.evaluate(() =>
    window.__gameState().commandLabels
      .some((label) => label.includes("澪の部屋")));
  check("ロード後に澪の部屋コマンドが出る", roomVisible);
  if (await page.locator("#gear-panel").isVisible()) {
    await page.click("#gear-close");
    await page.waitForTimeout(120);
  }
  await page.screenshot({ path: path.join(ROOT, "verify/17-ui-loaded.png") });

  // 5c. 設定: テキスト速度とBGM音量が実際に効く
  await openGear(page); await page.click("#settings-button");
  await page.waitForTimeout(300);
  check("設定パネル表示", await page.locator("#panel-overlay").isVisible() &&
    await page.locator("#settings-text-speed").isVisible() &&
    await page.locator("#settings-volume").isVisible());
  await page.selectOption("#settings-text-speed", "0"); // 一瞬
  await page.evaluate(() => {
    const sliderEl = document.getElementById("settings-volume");
    sliderEl.value = "25";
    sliderEl.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.waitForTimeout(200);
  const bgmState = await page.evaluate(() => window.__bgmState());
  s = await game();
  check("設定: 音量25%反映・速度=一瞬",
    Math.abs(bgmState.volume - 0.25) < 0.01 && s.textSpeed === 0,
    JSON.stringify({ volume: bgmState.volume, textSpeed: s.textSpeed }));
  await page.screenshot({ path: path.join(ROOT, "verify/18-ui-settings.png") });
  await page.click("#panel-close");

  // 一瞬設定ではコマンド実行直後に全文が出る
  check("澪の部屋へ", await clickCmd("澪の部屋"));
  check("机の引き出し", await clickCmd("机の引き出し"));
  check("引き出しの奥（半券）", await clickCmd("引き出しの奥"));
  s = await game();
  check("一瞬設定で1ページ目が即時全文表示",
    s.textShown === s.textPageFull && s.textFull.includes("半券"),
    s.textShown.slice(0, 60));
  // 澪の部屋は初回だけ引き出しの半券の1枚画（ADR-0039）
  const ticketFirst = await page.evaluate(() => ({
    displayed: window.__imageState().displayedSceneSrc,
    portraitVisible:
      !document.getElementById("portrait-box").hidden,
    restore: window.__gameState().sceneImageRestore,
  }));
  check("引き出しの奥の初回は半券の1枚画・人物表示なし・戻し先は澪の部屋画",
    ticketFirst.displayed ===
      "img/scene/mio_room_ticket.png?v=20261218a" &&
    !ticketFirst.portraitVisible &&
    ticketFirst.restore === "img/scene/mio_room.png?v=20261223c",
    JSON.stringify(ticketFirst));
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.waitForTimeout(200);
  await page.screenshot({
    path: path.join(ROOT, "verify/60-mio-room-ticket-first.png") });
  await page.setViewportSize({ width: 900, height: 980 });
  await waitText(); // 最終ページまで送る
  // 切り替え画（半券の1枚画）は最終ページでも自動で戻らず▼が
  // 出続け、最後のクリックで澪の部屋画へ戻る（ADR-0090）
  await page.waitForTimeout(1300);
  const ticketHeld = await page.evaluate(() => ({
    displayed: window.__imageState().displayedSceneSrc,
    indicator: window.__gameState().pageIndicatorVisible,
    pending: window.__gameState().examineReturnPending,
  }));
  check("切り替え画は最終ページでも自動で戻らず▼表示",
    ticketHeld.displayed ===
      "img/scene/mio_room_ticket.png?v=20261218a" &&
    ticketHeld.indicator &&
    ticketHeld.pending &&
    ticketHeld.pending.kind === "image",
    JSON.stringify(ticketHeld));
  await page.click("#text-window");
  await page.waitForTimeout(200);
  const ticketReturned = await page.evaluate(() => ({
    displayed: window.__imageState().displayedSceneSrc,
    indicator: window.__gameState().pageIndicatorVisible,
    pending: window.__gameState().examineReturnPending,
    hotspotsEnabled: window.__gameState().hotspotsEnabled,
  }));
  check("切り替え画は最後のクリックで元の画へ戻る",
    ticketReturned.displayed ===
      "img/scene/mio_room.png?v=20261223c" &&
    !ticketReturned.indicator &&
    ticketReturned.pending === null &&
    ticketReturned.hotspotsEnabled,
    JSON.stringify(ticketReturned));

  // ゆっくり設定では表示途中で止められ、クリックで全文になる
  await openGear(page); await page.click("#settings-button");
  await page.waitForTimeout(200);
  await page.selectOption("#settings-text-speed", "60");
  await page.click("#panel-close");
  await page.waitForTimeout(250);
  s = await game();
  check("ゆっくり設定でタイプライター表示中",
    s.textShown.length > 0 && s.textShown.length < s.textPageFull.length,
    `${s.textShown.length}/${s.textPageFull.length}`);
  await page.click("#text-window");
  await page.waitForTimeout(150);
  s = await game();
  check("本文クリックでそのページの全文表示",
    s.textShown === s.textPageFull);

  // 章終了まで通し（速度を一瞬に戻す）
  await openGear(page); await page.click("#settings-button");
  await page.waitForTimeout(200);
  await page.selectOption("#settings-text-speed", "0");
  await page.click("#panel-close");
  check("居間へ戻る", await clickCmd("居間へ戻る"));
  // 和子の出迎え文で人物演出が切り替わりページが分かれるため、
  // コマンドを展開する前に最後のページまで送る（ADR-0085）
  await waitText();
  // 2階層まで（ADR-0050）: 見せるを展開すると人物×証拠品が直接並び、
  // 人物だけのサブコマンドや証拠品一覧の3階層目はない
  const twoLevel = await page.evaluate(() => {
    document.querySelector(
      '#command-menu .command-category[data-category="show"]')?.click();
    const subs = [...document.querySelectorAll(
      "#command-menu .command-subcommand")]
      .map((b) => b.textContent.trim());
    return {
      subs,
      flat: !!document.querySelector("#command-menu .command-flat"),
      cats: [...document.querySelectorAll("#command-menu .command-category")]
        .map((b) => b.dataset.category),
    };
  });
  check("見せるは人物×証拠品の2階層・手帳が最後",
    twoLevel.subs.some((t) => t.includes("和子にフェリー")) &&
    !twoLevel.subs.some((t) => t === "和子" || t.includes("やめる")) &&
    !twoLevel.flat &&
    twoLevel.cats[twoLevel.cats.length - 1] === "notebook",
    JSON.stringify(twoLevel));
  // 相手・問い自体が新しいときの「新」は種類アイコンだけに出し、
  // サブコマンドの代表1つ（推理では1つ目の選択肢）には出さない
  // （2026-12-25 安田指摘、ADR-0066）
  const showFresh = await page.evaluate(() => {
    const icon = document.querySelector(
      '#command-menu .command-category[data-category="show"]');
    const subs = [...document.querySelectorAll(
      "#command-menu .command-subcommand")];
    return {
      iconBadge: icon?.querySelector(".command-category-badge")
        ?.textContent.trim() || null,
      // 半券の組み合わせ自体が増えたので、その組み合わせにだけ付く
      freshLabels: subs.filter((b) => b.querySelector(".fresh-mark"))
        .map((b) => b.dataset.label),
    };
  });
  check("見せるアイコンに「新」・増えた組み合わせにだけ「新」",
    showFresh.iconBadge === "新" &&
    showFresh.freshLabels.length === 1 &&
    showFresh.freshLabels[0].includes("半券"),
    JSON.stringify(showFresh));
  const shownTicket = await clickCmd("和子にフェリー");
  await finishMessage();
  // 推理に入った直後も例外なく一旦未選択に戻る（ADR-0069）。
  // 問い・選択肢は推理アイコンを開き直せば出る
  const afterShowToDeduce = await page.evaluate(() => {
    const s = window.__gameState();
    return {
      selected: s.selected,
      category: s.commandCategory,
      subcommands: document.querySelectorAll(
        "#command-menu .command-subcommand").length,
    };
  });
  check("見せる→推理突入でも一旦未選択に戻る",
    afterShowToDeduce.selected === -1 &&
    afterShowToDeduce.category === null &&
    afterShowToDeduce.subcommands === 0,
    JSON.stringify(afterShowToDeduce));
  await page.locator(
    '#command-menu .command-category[data-category="deduce"]').click();
  await page.waitForTimeout(150);
  const deduceFresh = await page.evaluate(() => {
    const icon = document.querySelector(
      '#command-menu .command-category[data-category="deduce"]');
    const choices = [...document.querySelectorAll(
      "#command-menu .command-subcommand")];
    return {
      iconBadge: icon?.querySelector(".command-category-badge")
        ?.textContent.trim() || null,
      choiceLabels: choices.map((b) => b.dataset.label),
      choiceFresh: choices.filter((b) =>
        b.classList.contains("fresh") ||
        b.querySelector(".fresh-mark")).length,
    };
  });
  await page.screenshot({
    path: path.join(ROOT, "verify/147-deduce-no-fresh-on-choices.png") });
  check("推理アイコンに「新」・選択肢に「新」なし",
    deduceFresh.iconBadge === "新" && deduceFresh.choiceFresh === 0 &&
    deduceFresh.choiceLabels.some((t) => t.includes("出ていない")),
    JSON.stringify(deduceFresh));
  check("半券を見せる→推理の選択肢を直接選ぶ",
    shownTicket && await clickCmd("出ていない"));
  await page.waitForTimeout(400);
  s = await game();
  check("章終了シーン到達", s.sceneId === "chapter1_end", s.sceneId);

  // スマホ幅で崩れない（コマンド2列・横スクロールなし）
  const mobile = await context.newPage();
  await mobile.setViewportSize({ width: 390, height: 844 });
  await mobile.goto(url);
  await mobile.waitForTimeout(600);
  const mobileOpening = await mobile.evaluate(() => {
    const r = document.getElementById("opening-screen")
      .getBoundingClientRect();
    return { h: Math.round(r.height), w: Math.round(r.width),
      left: Math.round(r.left), right: Math.round(r.right),
      bottom: Math.round(r.bottom),
      scrollW: document.documentElement.scrollWidth,
      innerW: window.innerWidth };
  });
  await mobile.screenshot({
    path: path.join(ROOT, "verify/56-opening-mobile.png") });
  await mobile.click("#start-button");
  await mobile.waitForTimeout(1500);
  // 初期は未選択なので、本文を読み終えて「調べる」を開いてから測る
  for (let i = 0; i < 30; i += 1) {
    const enabled = await mobile.evaluate(() =>
      window.__gameState().commandsEnabled);
    if (enabled) break;
    await mobile.click("#text-window");
    await mobile.waitForTimeout(120);
  }
  await mobile.click(
    '#command-menu .command-category[data-category="search"]');
  await mobile.waitForTimeout(650);
  const mobileInfo = await mobile.evaluate(() => {
    const cats = [...document.querySelectorAll(
      "#command-menu .command-category")]
      .map((b) => b.getBoundingClientRect());
    const subs = [...document.querySelectorAll(
      "#command-menu .command-subcommand")]
      .map((b) => b.getBoundingClientRect());
    const g = document.getElementById("game-screen")
      .getBoundingClientRect();
    return {
      scrollW: document.documentElement.scrollWidth,
      innerW: window.innerWidth,
      twoCol: cats.length === 4 &&
        cats.every((r) =>
          Math.abs(Math.round(r.y) - Math.round(cats[0].y)) <= 2 &&
          Math.abs(r.width - r.height) <= 1) &&
        subs.length === 3 &&
        Math.round(subs[0].y) === Math.round(subs[1].y) &&
        Math.round(subs[2].y) !== Math.round(subs[0].y),
      game: { h: Math.round(g.height), w: Math.round(g.width),
        left: Math.round(g.left), right: Math.round(g.right),
        bottom: Math.round(g.bottom) },
    };
  });
  check("スマホ幅390pxで横スクロールなし・アイコン1行と対象2列維持",
    mobileInfo.scrollW <= mobileInfo.innerW && mobileInfo.twoCol,
    JSON.stringify(mobileInfo));
  check("スマホ幅390px オープニング幅・高さ・左右位置＝ゲーム画面",
    Math.abs(mobileOpening.w - mobileInfo.game.w) <= 1 &&
    Math.abs(mobileOpening.h - mobileInfo.game.h) <= 1 &&
    Math.abs(mobileOpening.left - mobileInfo.game.left) <= 1 &&
    Math.abs(mobileOpening.right - mobileInfo.game.right) <= 1 &&
    Math.abs(mobileOpening.bottom - mobileInfo.game.bottom) <= 1 &&
    mobileOpening.scrollW <= mobileOpening.innerW,
    JSON.stringify({ mobileOpening, game: mobileInfo.game }));
  await mobile.screenshot({ path: path.join(ROOT, "verify/19-ui-mobile.png") });

  // スマホ幅の手帳は画像と文章を縦並びにする（ADR-0079）。
  // 横並びだと文章の1行が数文字しか入らないため。
  // 証拠品は持ち物のある第1章終了時点のページをスマホ幅にして測る
  const measureEntry = (pg, entrySel, imgSel, textSel) => pg.evaluate(
    ([e, i, t]) => {
      const entry = document.querySelector(e);
      const img = entry?.querySelector(i);
      const text = entry?.querySelector(t);
      const body = document.querySelector(".notebook-body");
      if (!entry || !img || !text) return null;
      const ir = img.getBoundingClientRect();
      const tr = text.getBoundingClientRect();
      return {
        direction: getComputedStyle(entry).flexDirection,
        imgBottom: Math.round(ir.bottom), textTop: Math.round(tr.top),
        imgRight: Math.round(ir.right), textLeft: Math.round(tr.left),
        textWidth: Math.round(tr.width),
        bodyScrollW: body.scrollWidth, bodyClientW: body.clientWidth,
        scrollW: document.documentElement.scrollWidth,
        innerW: window.innerWidth,
      };
    }, [entrySel, imgSel, textSel]);
  await page.setViewportSize({ width: 390, height: 844 });
  await finishMessage();
  await page.click(
    '#command-menu .command-category[data-category="notebook"]');
  await page.waitForTimeout(2000); // イントロ＋表紙フリップ待ち
  const mobileEvidence = await measureEntry(page,
    ".evidence-entry", ".evidence-image", ".evidence-text");
  await page.screenshot({
    path: path.join(ROOT, "verify/170-notebook-mobile-evidence.png") });
  await page.click("#panel-close");
  await page.waitForTimeout(1000);
  await page.setViewportSize({ width: 900, height: 980 });
  await mobile.click(
    '#command-menu .command-category[data-category="notebook"]');
  await mobile.waitForTimeout(2000);
  await mobile.click('.notebook-index-tabs button[data-tab="people"]');
  await mobile.waitForTimeout(900); // ページめくり待ち
  const mobilePeople = await measureEntry(mobile,
    ".people-entry", ".people-image", ".people-text");
  await mobile.screenshot({
    path: path.join(ROOT, "verify/171-notebook-mobile-people.png") });
  const stacked = (m) => m && m.direction === "column" &&
    m.imgBottom <= m.textTop + 1 && m.textWidth >= 160 &&
    m.bodyScrollW <= m.bodyClientW + 1 && m.scrollW <= m.innerW;
  check("スマホ幅390px 手帳の証拠品・人物メモは画像と文章が縦並び",
    stacked(mobileEvidence) && stacked(mobilePeople),
    JSON.stringify({ mobileEvidence, mobilePeople }));
  // デスクトップ幅では従来どおり横並び（画像が左、文章が右）
  await mobile.setViewportSize({ width: 1366, height: 768 });
  await mobile.waitForTimeout(400);
  const desktopPeople = await measureEntry(mobile,
    ".people-entry", ".people-image", ".people-text");
  await mobile.screenshot({
    path: path.join(ROOT, "verify/172-notebook-desktop-people.png") });
  check("デスクトップ幅1366px 手帳の人物メモは横並びのまま",
    desktopPeople && desktopPeople.direction === "row" &&
    desktopPeople.imgRight <= desktopPeople.textLeft + 1,
    JSON.stringify(desktopPeople));
  await mobile.click("#panel-close");
  await mobile.waitForTimeout(1000);

  // ノートPC 1366x768: フッター通常時とギアパネル展開時の見た目
  const laptopGear = await context.newPage();
  await laptopGear.setViewportSize({ width: 1366, height: 768 });
  await laptopGear.goto(url);
  await laptopGear.waitForTimeout(600);
  const laptopOpening = await laptopGear.evaluate(() => {
    const r = document.getElementById("opening-screen")
      .getBoundingClientRect();
    return { h: Math.round(r.height), w: Math.round(r.width),
      left: Math.round(r.left), right: Math.round(r.right),
      bottom: Math.round(r.bottom),
      scrollH: document.documentElement.scrollHeight,
      innerH: window.innerHeight };
  });
  await laptopGear.screenshot({
    path: path.join(ROOT, "verify/50-opening-laptop.png") });
  await laptopGear.click("#start-button");
  await laptopGear.waitForFunction(
    () => !window.__gameState().eraCardVisible, null, { timeout: 10000 });
  await laptopGear.waitForTimeout(400);
  const laptopFit = await laptopGear.evaluate(() => {
    const g = document.getElementById("game-screen")
      .getBoundingClientRect();
    return {
      scrollH: document.documentElement.scrollHeight,
      innerH: window.innerHeight,
      footerBottom: Math.round(document.getElementById("footer-bar")
        .getBoundingClientRect().bottom),
      game: { h: Math.round(g.height), w: Math.round(g.width),
        left: Math.round(g.left), right: Math.round(g.right) },
    };
  });
  check("ノートPC 1366x768 フッター通常時スクロールなし",
    laptopFit.scrollH <= laptopFit.innerH &&
    laptopFit.footerBottom <= laptopFit.innerH,
    JSON.stringify(laptopFit));
  // フッターは画面下部固定（ADR-0060）なので下端は画面下端と一致する
  check("ノートPC 1366x768 フッター下端＝画面下端・オープニングもスクロールなし",
    laptopFit.footerBottom === laptopFit.innerH &&
    laptopOpening.scrollH <= laptopOpening.innerH,
    JSON.stringify({ laptopOpening, footerBottom: laptopFit.footerBottom }));
  check("ノートPC 1366x768 オープニング幅・左右位置＝ゲーム画面",
    Math.abs(laptopOpening.w - laptopFit.game.w) <= 1 &&
    Math.abs(laptopOpening.left - laptopFit.game.left) <= 1 &&
    Math.abs(laptopOpening.right - laptopFit.game.right) <= 1,
    JSON.stringify({ laptopOpening, game: laptopFit.game }));
  await laptopGear.screenshot({
    path: path.join(ROOT, "verify/51-game-laptop.png") });
  await laptopGear.click("#gear-button");
  await laptopGear.waitForTimeout(300);
  const gearFit = await laptopGear.evaluate(() => {
    const panel = document.getElementById("gear-panel").getBoundingClientRect();
    return {
      scrollH: document.documentElement.scrollHeight,
      innerH: window.innerHeight,
      panelTop: Math.round(panel.top),
      panelBottom: Math.round(panel.bottom),
      panelVisible: panel.width > 0 && panel.top >= 0 &&
        panel.bottom <= window.innerHeight,
    };
  });
  check("ノートPC 1366x768 ギアパネル展開時も画面内に収まる",
    gearFit.scrollH <= gearFit.innerH && gearFit.panelVisible,
    JSON.stringify(gearFit));
  await laptopGear.screenshot({
    path: path.join(ROOT, "verify/52-gear-panel-laptop.png") });

  // ミュート時はつまみが一番左・音符に斜線、解除で元の音量に戻る（ADR-0033）
  const volBeforeMute = await laptopGear.evaluate(() =>
    document.getElementById("volume-slider").value);
  await laptopGear.click("#mute-button");
  await laptopGear.waitForTimeout(200);
  const mutedInfo = await laptopGear.evaluate(() => {
    const s = document.getElementById("volume-slider");
    const btn = document.getElementById("mute-button");
    const slash = btn.querySelector(".mute-slash");
    return {
      sliderValue: s.value,
      volVar: s.style.getPropertyValue("--vol"),
      slashVisible: !!slash &&
        getComputedStyle(slash).display !== "none",
      hasNoteSvg: !!btn.querySelector("svg"),
      hasCross: btn.textContent.includes("✕"),
      pressed: btn.getAttribute("aria-pressed"),
      bgm: window.__bgmState(),
    };
  });
  check("ミュート時はつまみ左端・音符に斜線・元の音量は保持",
    mutedInfo.sliderValue === "0" && mutedInfo.volVar === "0%" &&
    mutedInfo.slashVisible && mutedInfo.hasNoteSvg && !mutedInfo.hasCross &&
    mutedInfo.pressed === "true" && mutedInfo.bgm.muted &&
    mutedInfo.bgm.playerVolume === 0 &&
    Math.abs(mutedInfo.bgm.volume - Number(volBeforeMute) / 100) < 0.01,
    JSON.stringify(mutedInfo));
  await laptopGear.screenshot({
    path: path.join(ROOT, "verify/53-gear-panel-muted-laptop.png") });
  await laptopGear.click("#mute-button");
  await laptopGear.waitForTimeout(200);
  const unmutedInfo = await laptopGear.evaluate(() => {
    const s = document.getElementById("volume-slider");
    const btn = document.getElementById("mute-button");
    const slash = btn.querySelector(".mute-slash");
    return {
      sliderValue: s.value,
      volVar: s.style.getPropertyValue("--vol"),
      slashVisible: !!slash &&
        getComputedStyle(slash).display !== "none",
      pressed: btn.getAttribute("aria-pressed"),
      bgm: window.__bgmState(),
    };
  });
  check("ミュート解除でつまみと音量が元に戻る・斜線は消える",
    unmutedInfo.sliderValue === volBeforeMute &&
    unmutedInfo.volVar === `${volBeforeMute}%` &&
    !unmutedInfo.slashVisible && unmutedInfo.pressed === "false" &&
    !unmutedInfo.bgm.muted &&
    Math.abs(unmutedInfo.bgm.playerVolume -
      Number(volBeforeMute) / 100) < 0.01,
    JSON.stringify(unmutedInfo));
  await laptopGear.close();

  // ノートPCの表示領域でスクロールなしに収まる
  // （アイコン6種・対象6つの最悪ケース含む、ADR-0047）
  for (const [w, h, shot] of [[1366, 768, "verify/48-ui-laptop-1366x768.png"],
                               [1920, 1080, "verify/49-ui-laptop-1920x1080.png"]]) {
    const laptop = await context.newPage();
    await laptop.setViewportSize({ width: w, height: h });
    await laptop.goto(url);
    await laptop.waitForTimeout(600);
    await laptop.click("#start-button");
    await laptop.waitForTimeout(900);
    // 初期は未選択なので、本文を読み終えて「調べる」を開いてから
    // 対象を複製して最悪ケースを測る
    for (let i = 0; i < 30; i += 1) {
      const enabled = await laptop.evaluate(() =>
        window.__gameState().commandsEnabled);
      if (enabled) break;
      await laptop.click("#text-window");
      await laptop.waitForTimeout(120);
    }
    await laptop.click(
      '#command-menu .command-category[data-category="search"]');
    await laptop.waitForTimeout(150);
    const fit = await laptop.evaluate(() => {
      const categories = document.querySelector(".command-categories");
      while (categories.children.length < 6) {
        categories.appendChild(categories.children[0].cloneNode(true));
      }
      const subcommands = document.querySelector(".command-subcommands");
      while (subcommands.children.length < 6) {
        subcommands.appendChild(subcommands.children[0].cloneNode(true));
      }
      // 複製で伸びた分を押し上げ判定に反映させる（ADR-0060）
      window.dispatchEvent(new Event("resize"));
      const footer = document.getElementById("footer-bar")
        .getBoundingClientRect();
      return {
        scrollH: document.documentElement.scrollHeight,
        innerH: window.innerHeight,
        footerBottom: Math.round(footer.bottom),
        footerTop: Math.round(footer.top),
        menuBottom: Math.round(document.getElementById("command-menu")
          .getBoundingClientRect().bottom),
        sceneTop: Math.round(document.getElementById("scene-view")
          .getBoundingClientRect().top),
      };
    });
    await laptop.waitForTimeout(500); // 押し上げアニメーション完了待ち
    const fitAfter = await laptop.evaluate(() => ({
      menuBottom: Math.round(document.getElementById("command-menu")
        .getBoundingClientRect().bottom),
      footerTop: Math.round(document.getElementById("footer-bar")
        .getBoundingClientRect().top),
    }));
    check(`ノートPC ${w}x${h} でアイコン6種・対象6つでもスクロールなし`,
      fit.scrollH <= fit.innerH && fit.footerBottom <= fit.innerH &&
      fit.sceneTop <= 10 &&
      fitAfter.menuBottom <= fitAfter.footerTop,
      JSON.stringify({ ...fit, ...fitAfter }));
    await laptop.screenshot({ path: path.join(ROOT, shot) });
    await laptop.close();
  }

  // オープニングのちらつき回帰チェック（ADR-0037）:
  // シナリオと背景画像の読み込みを遅らせても、表示された後の
  // オープニング高さが変わらないこと（旧実装は fonts.ready の同期が
  // コマンド未描画のゲーム画面を測り、一旦約133px縮んでから戻っていた）
  const slow = await context.newPage();
  await slow.route("**/data/scenario.json", async (route) => {
    await new Promise((r) => setTimeout(r, 800));
    await route.continue();
  });
  await slow.route("**/img/scene/ferry.png", async (route) => {
    await new Promise((r) => setTimeout(r, 1200));
    await route.continue();
  });
  await slow.addInitScript(() => {
    window.__openingSamples = [];
    const tick = () => {
      const o = document.getElementById("opening-screen");
      if (o) {
        const cs = getComputedStyle(o);
        if (cs.visibility === "visible" && Number(cs.opacity) > 0) {
          window.__openingSamples.push(
            Math.round(o.getBoundingClientRect().height * 10) / 10);
        }
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await slow.goto(url);
  await slow.waitForFunction(() => {
    const o = document.getElementById("opening-screen");
    return o && o.classList.contains("is-ready") &&
      getComputedStyle(o).opacity === "1";
  }, null, { timeout: 10000 });
  await slow.waitForTimeout(400);
  const slowInfo = await slow.evaluate(() => {
    const o = document.getElementById("opening-screen");
    return {
      samples: window.__openingSamples,
      openingH: o.getBoundingClientRect().height,
    };
  });
  const sampleMin = Math.min(...slowInfo.samples);
  const sampleMax = Math.max(...slowInfo.samples);
  check("読み込みが遅くてもオープニング表示後の高さが変わらない",
    slowInfo.samples.length > 0 && sampleMax - sampleMin <= 1,
    JSON.stringify({ min: sampleMin, max: sampleMax,
      samples: slowInfo.samples.length }));
  await slow.click("#start-button");
  await slow.waitForFunction(
    () => !window.__gameState().eraCardVisible, null, { timeout: 10000 });
  await slow.waitForTimeout(400);
  const slowGameH = await slow.evaluate(() =>
    document.getElementById("game-screen").getBoundingClientRect().height);
  check("遅延読み込みでもオープニング高さ＝ゲーム画面全体の高さ",
    Math.abs(slowInfo.openingH - slowGameH) <= 1,
    JSON.stringify({ openingH: Math.round(slowInfo.openingH),
      gameH: Math.round(slowGameH) }));
  await slow.close();

  // 手帳の表紙フリップ（ADR-0051）: 開く→タブ切替→閉じるで
  // フリップ層が出て、終われば消えて操作を塞がない。
  // 手帳はコマンド側から開くので（ADR-0058）、文章を読み切って
  // コマンドが有効な状態にしてから押す
  await closeGear(page);
  await finishMessage();
  const flipProbe = await page.evaluate(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const mode = () => window.__gameState().notebookFlip;
    const overlay = () => !document.getElementById("panel-overlay").hidden;
    if (!document.getElementById("gear-panel").hidden) {
      document.getElementById("gear-close").click();
      await sleep(150);
    }
    // 手帳モーダルの開閉で背景（ゲーム画面）が左右にずれないか
    const gameLeft = () =>
      document.getElementById("game").getBoundingClientRect().left;
    const gameLeftBefore = gameLeft();
    // 出し入れの途中状態（ADR-0061）: パネルの不透明度と拡大率
    const stageState = () => {
      const panel = document.getElementById("panel");
      const cs = getComputedStyle(panel);
      const m = /matrix\(([^)]+)\)/.exec(cs.transform || "");
      return {
        opacity: parseFloat(cs.opacity),
        scale: m ? parseFloat(m[1].split(",")[0]) : 1,
        intro: panel.classList.contains("notebook-intro"),
        outro: panel.classList.contains("notebook-outro"),
        coverLayer: !document.getElementById("notebook-flip").hidden,
      };
    };
    const openStart = performance.now();
    document.querySelector(
      '#command-menu .command-category[data-category="notebook"]').click();
    // イントロ（500ms）の途中: 閉じた表紙のまま薄く小さく出ている。
    // 負荷で時刻がずれるので、途中状態を拾うまで短く刻んで測る
    let intro = stageState();
    for (let i = 0; i < 20; i += 1) {
      await sleep(30);
      intro = stageState();
      if (intro.intro && intro.opacity > 0.2) break;
    }
    const introMode = mode();
    // イントロが終わって表紙をめくっている途中（開始から約700ms）
    await sleep(Math.max(0, 700 - (performance.now() - openStart)));
    const opening = mode();
    // モーダルの中に本（見開き＋付箋タブ）が置かれているか（ADR-0052）
    const bookEl = document.querySelector(".notebook-book");
    const bookRect = bookEl.getBoundingClientRect();
    const panelRect = document.getElementById("panel")
      .getBoundingClientRect();
    const tabRect = document.querySelector(".notebook-index-tabs button")
      .getBoundingClientRect();
    const book = {
      insideModal: bookRect.left > panelRect.left &&
        bookRect.top > panelRect.top &&
        bookRect.right < panelRect.right + 1,
      spread: !!document.querySelector(".notebook-left-page") &&
        !!document.querySelector(".notebook-spread .notebook-body"),
      tabProtrudes: tabRect.right > bookRect.right,
      tabOrder: [...document.querySelectorAll(
        ".notebook-index-tabs button")].map((b) => b.textContent.trim()),
    };
    await sleep(1100);
    for (let i = 0; i < 20 && mode() !== null; i += 1) await sleep(100);
    const opened = mode();
    const gameLeftOpen = gameLeft();
    // ページめくりの途中状態（軸・紙の位置と幅）を測る。
    // 進む・戻るどちらも軸は綴じ目（右ページの左端）で、
    // 紙は右ページの左端から右へ広がる（2026-12-25 安田指示:
    // 戻りは左ページの上でめくらず、進むめくりの逆再生にする）
    const sheetState = () => {
      const layer = document.getElementById("notebook-flip");
      const sheet = layer.querySelector(".notebook-page-sheet");
      const body = document.querySelector(".notebook-body");
      if (!sheet || !body) return null;
      const sr = sheet.getBoundingClientRect();
      const br = body.getBoundingClientRect();
      return {
        direction: layer.dataset.direction || null,
        originX: parseFloat(getComputedStyle(sheet).transformOrigin),
        sheetLeft: sr.left, bodyLeft: br.left,
        sheetWidth: sr.width, bodyWidth: br.width,
      };
    };
    const notebookContent = () => ({
      section: document.querySelector(".notebook-left-section")
        ?.textContent.trim() || null,
      hasMap: !!document.querySelector(".notebook-body .map-svg"),
      // 地図タブは表示のみ（2026-12-25 安田指示で移動機能を削除）
      hasMapMove: !!document.querySelector(".notebook-body .map-move") ||
        document.querySelector(".notebook-body")
          ?.textContent.includes("地図から移動する"),
      activeTab: document.querySelector(
        ".notebook-index-tabs button.active")?.dataset.tab || null,
    });
    const flipStart = performance.now();
    [...document.querySelectorAll(".notebook-tabs button")]
      .find((b) => b.textContent === "地図").click();
    // めくり始めは紙幅がほぼ全幅で、負荷で進み具合がずれるため、
    // 紙が縮んだ途中状態を拾うまで短く刻んで測る
    let tabFlip = mode();
    let forwardSheet = sheetState();
    for (let i = 0; i < 10; i += 1) {
      await sleep(50);
      tabFlip = mode();
      forwardSheet = sheetState();
      if (forwardSheet &&
          forwardSheet.sheetWidth < forwardSheet.bodyWidth * 0.95) break;
    }
    await sleep(Math.max(0, 900 - (performance.now() - flipStart)));
    const beforeBack = notebookContent();
    [...document.querySelectorAll(".notebook-tabs button")]
      .find((b) => b.textContent === "証拠品").click();
    // 戻る方向は紙が着地するまで古いページを残すこと。着地前に
    // 新しいページが見えると、紙に覆われて再表示されちらつく
    // （2026-12-25 安田指摘）。クリック直後・次フレーム・途中・
    // 着地直前まで地図のままで、着地後に証拠品へ切り替わること。
    const backImmediate = notebookContent();
    await new Promise((r) =>
      requestAnimationFrame(() => requestAnimationFrame(r)));
    const backNextFrames = notebookContent();
    await sleep(200);
    const tabFlipBack = mode();
    const backSheet = sheetState();
    const backEarly = notebookContent();
    await sleep(250);
    const backBeforeLand = notebookContent();
    await sleep(300);
    const backAfterLand = notebookContent();
    const backDone = mode();
    document.getElementById("panel-close").click();
    await sleep(250);
    const closing = mode();
    const stillOpen = overlay();
    // 表紙が閉じたあとのアウトロ（350ms）の途中:
    // 閉じた表紙を残したまま薄く小さくなっている。
    // 表紙を閉じる時間は負荷でずれるので、途中状態を拾うまで待つ
    let outro = stageState();
    for (let i = 0; i < 30; i += 1) {
      await sleep(50);
      outro = stageState();
      // 薄く小さくなった途中状態を確実に拾う（早すぎると
      // 不透明度・倍率の判定境界で不安定になる）
      if (outro.outro && outro.opacity < 0.9 && outro.scale < 0.99) break;
    }
    const outroStillOpen = overlay();
    for (let i = 0; i < 30 && overlay(); i += 1) await sleep(100);
    return { intro, introMode, outro, outroStillOpen,
      opening, opened, tabFlip, tabFlipBack, backDone,
      forwardSheet, backSheet, beforeBack, backImmediate,
      backNextFrames, backEarly, backBeforeLand, backAfterLand,
      closing, stillOpen, book,
      gameLeftBefore, gameLeftOpen, gameLeftAfter: gameLeft(),
      closed: !overlay(), tab: window.__gameState().notebookTab };
  });
  const sheetOk = (s, dir) => !!s && s.direction === dir &&
    Math.abs(s.originX) <= 1 &&
    Math.abs(s.sheetLeft - s.bodyLeft) <= 2 &&
    s.sheetWidth < s.bodyWidth * 0.95;
  const backContentOk = (c) => !!c && c.section === "地図" &&
    c.hasMap && c.activeTab === "evidence";
  check("手帳フリップ: 表紙が開き、タブでページがめくれ（戻りは逆再生・着地まで旧ページ保持）、閉じて消える",
    (flipProbe.opening === "html-in-canvas" ||
      flipProbe.opening === "css-3d") &&
    flipProbe.opened === null && flipProbe.tabFlip === "page" &&
    flipProbe.tabFlipBack === "page" && flipProbe.backDone === null &&
    sheetOk(flipProbe.forwardSheet, "forward") &&
    sheetOk(flipProbe.backSheet, "back") &&
    flipProbe.beforeBack.section === "地図" &&
    flipProbe.beforeBack.hasMap &&
    !flipProbe.beforeBack.hasMapMove &&
    backContentOk(flipProbe.backImmediate) &&
    backContentOk(flipProbe.backNextFrames) &&
    backContentOk(flipProbe.backEarly) &&
    backContentOk(flipProbe.backBeforeLand) &&
    flipProbe.backAfterLand.section === "証拠品" &&
    !flipProbe.backAfterLand.hasMap &&
    flipProbe.backAfterLand.activeTab === "evidence" &&
    (flipProbe.closing === "html-in-canvas" ||
      flipProbe.closing === "css-3d") &&
    flipProbe.stillOpen && flipProbe.closed &&
    flipProbe.book.insideModal && flipProbe.book.spread &&
    flipProbe.book.tabProtrudes &&
    flipProbe.book.tabOrder.join(",") === "証拠品,人物メモ,推理,地図",
    JSON.stringify(flipProbe));
  // 地図タブは表示のみで、移動ボタンはないこと（ADR-0064）
  check("手帳の地図タブに移動機能がない（表示のみ）",
    flipProbe.beforeBack.hasMap && !flipProbe.beforeBack.hasMapMove,
    JSON.stringify(flipProbe.beforeBack));
  // 手帳の出し入れ（ADR-0061）: 開くときは閉じた表紙のまま
  // フェードイン＆スケールアップしてから表紙をめくり、閉じるときは
  // 表紙を閉じてからフェードアウト＆スケールダウンすること
  check("手帳の出し入れ: 閉じたまま薄く小さく出てから開き、閉じてから薄く小さく消える",
    flipProbe.intro.intro && flipProbe.intro.coverLayer &&
    flipProbe.intro.opacity > 0.05 && flipProbe.intro.opacity < 0.95 &&
    flipProbe.intro.scale > 0.9 && flipProbe.intro.scale < 0.995 &&
    (flipProbe.introMode === "html-in-canvas" ||
      flipProbe.introMode === "css-3d") &&
    flipProbe.outro.outro && flipProbe.outro.coverLayer &&
    flipProbe.outro.opacity > 0.05 && flipProbe.outro.opacity < 0.95 &&
    flipProbe.outro.scale > 0.92 && flipProbe.outro.scale < 0.995 &&
    flipProbe.outroStillOpen && flipProbe.closed,
    JSON.stringify({ intro: flipProbe.intro, outro: flipProbe.outro }));

  // scrollbar-gutter: stable（2026-12-24 安田指示）: html に付いていて、
  // 中央寄せのゲーム画面が左右にずれないこと。手帳モーダルの
  // 開閉でも背景がずれないこと。ページ自体はスクロールしない
  // （ADR-0068）ので、背の高い要素を足してもスクロール可能には
  // ならず、位置も変わらない
  const gutterProbe = await page.evaluate(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const gameLeft = () =>
      document.getElementById("game").getBoundingClientRect().left;
    const gutter = getComputedStyle(document.documentElement)
      .scrollbarGutter;
    const leftShort = gameLeft();
    const spacer = document.createElement("div");
    spacer.style.height = "300vh";
    document.body.appendChild(spacer);
    await sleep(100);
    const leftTall = gameLeft();
    const scrollable =
      document.documentElement.scrollHeight > window.innerHeight;
    spacer.remove();
    await sleep(100);
    return { gutter, leftShort, leftTall, leftRestored: gameLeft(),
      scrollable };
  });
  check("scrollbar-gutter: stable で背景がずれず、ページはスクロールしない",
    gutterProbe.gutter === "stable" && !gutterProbe.scrollable &&
    Math.abs(gutterProbe.leftTall - gutterProbe.leftShort) <= 0.5 &&
    Math.abs(gutterProbe.leftRestored - gutterProbe.leftShort) <= 0.5 &&
    Math.abs(flipProbe.gameLeftOpen - flipProbe.gameLeftBefore) <= 0.5 &&
    Math.abs(flipProbe.gameLeftAfter - flipProbe.gameLeftBefore) <= 0.5,
    JSON.stringify({ gutterProbe,
      gameLeftBefore: flipProbe.gameLeftBefore,
      gameLeftOpen: flipProbe.gameLeftOpen,
      gameLeftAfter: flipProbe.gameLeftAfter }));

  // 本文枠・種類ボタンのツールチップなし（2026-12-25 安田指示）:
  // 読んでいる最中に「クリックで次へ」が出てストレスになるため。
  // 種類名は円の中に見えているので title は重複。ギア・音楽の
  // アイコンだけのボタンは説明として残す
  const titleProbe = await page.evaluate(() => ({
    text: document.getElementById("text-window").getAttribute("title"),
    categories: [...document.querySelectorAll(".command-category")]
      .map((b) => b.getAttribute("title")),
    gear: document.getElementById("gear-button").getAttribute("title"),
  }));
  check("本文枠・種類ボタンにツールチップ（title）がない",
    titleProbe.text === null &&
    titleProbe.categories.length > 0 &&
    titleProbe.categories.every((t) => t === null) &&
    titleProbe.gear === "メニュー",
    JSON.stringify(titleProbe));

  check("JSエラーなし", errors.length === 0, errors.join(" | "));
  check("HTTPエラーなし", badResponses.length === 0, badResponses.join(" | "));

  await browser.close();
  server.close();
  console.log(`\nPASS ${pass} / FAIL ${fail}`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
