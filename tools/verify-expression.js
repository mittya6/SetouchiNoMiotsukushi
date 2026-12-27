#!/usr/bin/env node
/* 人物の風景前表示と表情切替（ADR-0012／0016）の検証:
 * - 人物が情景（scene-view）の真ん中に顔ズームで写る
 *   （高さ176%＝従来135%の約1.3倍、下89%は情景の外。顔中心は
 *    素材高さの約15%位置なので情景の約40%＝中央やや上に収まる）
 * - 名前プレートも人物の中央にそろう
 * - 全表情画像に端のフェードがない（半透明ピクセルがわずか）
 * - speaker＋expression で表情画像が切り替わる（和子 normal→sad、岡部 serious）
 * - 岡部の帽子左端が風景左端から十分内側にある（切り抜き欠けの再発防止）
 * - 話者なしコマンドでは人物が隠れる
 * - シナリオの全表情画像ファイルが存在する
 * - スマホ幅で横スクロールが出ない
 * 実行: NODE_PATH=/tmp/setouchi-verify/node_modules node tools/verify-expression.js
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

// 手帳・地図などの各種ボタンはギアパネルの中（ADR-0032）なので、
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
  // データ整合: 全表情ファイルが存在し、expression指定が解決できる
  const data = JSON.parse(fs.readFileSync(
    path.join(ROOT, "data/scenario.json"), "utf8"));
  let exprFiles = 0, exprMissing = [];
  Object.values(data.characters).forEach((def) => {
    Object.values(def.expressions || {}).forEach((src) => {
      exprFiles += 1;
      if (!fs.existsSync(path.join(ROOT, src.split("?")[0]))) exprMissing.push(src);
    });
  });
  check("全表情画像ファイルが存在する",
    exprFiles === 33 && exprMissing.length === 0,
    `${exprFiles} files missing=${exprMissing.join(",")}`);
  let badAssign = [];
  Object.entries(data.scenes).forEach(([sceneId, scene]) => {
    const targets = [{ speaker: scene.speaker, expression: scene.expression },
      ...(scene.commands || [])];
    targets.forEach((t) => {
      if (t.expression && (!t.speaker ||
          !(data.characters[t.speaker].expressions || {})[t.expression])) {
        badAssign.push(`${sceneId}:${t.speaker}/${t.expression}`);
      }
    });
  });
  check("expression指定が全て解決できる", badAssign.length === 0,
    badAssign.join(","));

  const server = http.createServer((req, res) => {
    const url = decodeURIComponent(req.url.split("?")[0]);
    const file = path.join(ROOT, url === "/" ? "index.html" : url);
    fs.readFile(file, (err, body) => {
      if (err) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, {
        "Content-Type": MIME[path.extname(file)] || "application/octet-stream",
        "Cache-Control": "no-store",
      });
      res.end(body);
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}/`;

  const browser = await chromium.launch({
    executablePath: EXE,
    args: ["--autoplay-policy=no-user-gesture-required"],
  });
  const context = await browser.newContext({ viewport: { width: 900, height: 1080 } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });

  const clickCmd = async (labelPart) => {
    await closeGear(page); // パネルがコマンドを覆うので先に閉じる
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
  const waitText = async () => {
    for (let i = 0; i < 10; i += 1) {
      await page.waitForFunction(() => {
        const s = window.__gameState();
        return !s.pendingImage && s.textShown === s.textPageFull;
      }, null, { timeout: 15000 });
      const s = await page.evaluate(() => window.__gameState());
      if (!s.hasNextPage) return;
      await page.click("#text-window");
      await page.waitForTimeout(120);
    }
  };
  const portraitInfo = () => page.evaluate(() => {
    const box = document.getElementById("portrait-box");
    const scene = document.getElementById("scene-view");
    const img = document.getElementById("portrait");
    const name = document.getElementById("portrait-name");
    const label = document.getElementById("place-label");
    const br = box.getBoundingClientRect();
    const sr = scene.getBoundingClientRect();
    const nr = name.getBoundingClientRect();
    const lr = label.getBoundingClientRect();
    const sceneCenter = sr.left + sr.width / 2;
    return {
      hidden: box.hidden,
      src: img.getAttribute("src"),
      inScene: scene.contains(box),
      bottomGap: Math.round(sr.bottom - br.bottom),
      topGap: Math.round(br.top - sr.top),
      nameBottomGap: Math.round(sr.bottom - nr.bottom),
      heightRatio: br.height / sr.height,
      leftGap: Math.round(br.left - sr.left),
      // 人物・名前プレートの中心と情景中心のずれ（中央表示の確認）
      centerOffset: (br.left + br.width / 2) - sceneCenter,
      nameCenterOffset: (nr.left + nr.width / 2) - sceneCenter,
      // 場所ラベル（右上）と人物ボックスの重なり面積
      labelOverlap: Math.max(0,
        Math.min(br.right, lr.right) - Math.max(br.left, lr.left)) *
        Math.max(0, Math.min(br.bottom, lr.bottom) -
          Math.max(br.top, lr.top)),
      // 人物ボックス上端と場所ラベル下端の差（スマホで頭と重ならない確認）
      labelBottomGap: br.top - lr.bottom,
      // 顔中心の推定位置（素材高さの約15%）が情景高さの何%か
      faceCenterRatio: ((br.top - sr.top) + br.height * 0.15) / sr.height,
      sceneWidth: sr.width,
      sceneHeight: sr.height,
      boxWidth: br.width,
      boxHeight: br.height,
      state: window.__gameState(),
    };
  });
  // 全表情画像の半透明ピクセル率。端フェードがあると10%以上になる
  // （2026-12-15実測: フェードあり10〜19%、なし約2%）。
  const semiRatios = (srcs) => page.evaluate(async (list) => {
    const ratios = {};
    for (const src of list) {
      const img = new Image();
      img.src = src;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(img, 0, 0);
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let semi = 0;
      for (let i = 3; i < pixels.length; i += 4) {
        if (pixels[i] > 0 && pixels[i] < 250) semi += 1;
      }
      ratios[src] = semi / (canvas.width * canvas.height);
    }
    return ratios;
  }, srcs);
  // 画像上部45%（帽子・頭部）の不透明ピクセル左端を、現在の表示倍率で
  // 風景左端からの距離に換算する。素材自体で帽子が欠けていても、
  // 透明余白だけではこの値が大きくならない場合があるため目視も併用する。
  const okabeHatMargins = () => page.evaluate(async () => {
    const box = document.getElementById("portrait-box");
    const scene = document.getElementById("scene-view");
    const br = box.getBoundingClientRect();
    const sr = scene.getBoundingClientRect();
    const margins = {};
    for (const expression of ["normal", "smile", "serious"]) {
      const img = new Image();
      img.src = `img/character/okabe/${expression}.png`;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(img, 0, 0);
      const topHeight = Math.floor(canvas.height * 0.45);
      const pixels = ctx.getImageData(0, 0, canvas.width, topHeight).data;
      let minX = canvas.width;
      for (let y = 0; y < topHeight; y += 1) {
        for (let x = 0; x < canvas.width; x += 1) {
          if (pixels[(y * canvas.width + x) * 4 + 3] > 16 && x < minX) {
            minX = x;
          }
        }
      }
      const scale = br.height / img.naturalHeight;
      margins[expression] = {
        naturalWidth: img.naturalWidth,
        naturalHeight: img.naturalHeight,
        alphaTopLeft: minX,
        displayedHatLeft: (br.left - sr.left) + minX * scale,
      };
    }
    return margins;
  });

  await page.goto(url);
  await page.waitForTimeout(500);
  await page.click("#start-button");
  await waitText();

  // 開始シーン: 篠原 normal が風景の前に立つ
  let info = await portraitInfo();
  check("開始時: 篠原normalが表示",
    !info.hidden && info.src.startsWith("img/character/shinohara/normal.png") &&
    info.state.speaker === "shinohara" && info.state.expression === "normal",
    JSON.stringify(info.src));
  check("人物が情景の真ん中に顔ズームで写る",
    info.inScene &&
    // 高さ176%・下へ89%：顔中心は情景の約40%（中央やや上）、頭頂は切れない
    Math.abs(info.heightRatio - 1.76) <= 0.03 &&
    Math.abs(info.bottomGap + info.sceneHeight * 0.89) <= 4 &&
    info.topGap >= info.sceneHeight * 0.08 &&
    info.topGap <= info.sceneHeight * 0.18 &&
    info.faceCenterRatio >= 0.35 && info.faceCenterRatio <= 0.45 &&
    // 名前プレートは情景の下端から6pxの位置に残る
    Math.abs(info.nameBottomGap - 6) <= 2 &&
    Math.abs(info.centerOffset) <= 2 &&
    Math.abs(info.nameCenterOffset) <= 2,
    `bottomGap=${info.bottomGap} topGap=${info.topGap} ` +
    `nameBottomGap=${info.nameBottomGap} ` +
    `ratio=${info.heightRatio.toFixed(2)} ` +
    `faceCenter=${(info.faceCenterRatio * 100).toFixed(1)}% ` +
    `centerOffset=${info.centerOffset.toFixed(1)} ` +
    `nameOffset=${info.nameCenterOffset.toFixed(1)}`);
  const exprSrcs = Object.values(data.characters)
    .flatMap((def) => Object.values(def.expressions || {}));
  const ratios = await semiRatios(exprSrcs);
  const worst = Object.entries(ratios)
    .sort((a, b) => b[1] - a[1])[0];
  check("全表情画像に端のフェードがない（半透明率5%未満）",
    Object.values(ratios).every((r) => r < 0.05),
    `worst=${worst[0]} ${(worst[1] * 100).toFixed(2)}%`);
  await page.screenshot({ path: path.join(ROOT, "verify/25-expression-ferry.png") });

  // 手紙を読む場面: 和子はその場にいないので人物を表示しない
  await clickCmd("しらべる：和子からの手紙");
  await waitText();
  info = await portraitInfo();
  check("手紙では和子を表示しない",
    info.hidden === true && !info.state.speaker,
    JSON.stringify(info.state.speaker));

  // 話者なしコマンドでは人物が隠れる
  await clickCmd("しらべる：海と島々");
  await waitText();
  info = await portraitInfo();
  check("話者なしでは人物が隠れる", info.hidden === true);

  // 船の中→岡部 serious（ADR-0080）
  await clickCmd("はなす：岡部船長");
  await waitText();
  info = await portraitInfo();
  check("岡部seriousに切り替わる",
    !info.hidden && info.src.startsWith("img/character/okabe/serious.png") &&
    info.state.expression === "serious", JSON.stringify(info.src));
  const hatMargins = await okabeHatMargins();
  check("岡部の帽子左端が風景左端から35px以上内側",
    Object.values(hatMargins).every((m) => m.displayedHatLeft >= 35),
    `scene=${info.sceneWidth}x${info.sceneHeight} ` +
    `box=${info.boxWidth.toFixed(1)}x${info.boxHeight.toFixed(1)} ` +
    Object.entries(hatMargins).map(([expression, m]) =>
      `${expression}=${m.displayedHatLeft.toFixed(1)}px`).join(" "));
  await page.screenshot({ path: path.join(ROOT, "verify/26-expression-okabe.png") });

  // 港→民宿→和子 normal、会話で sad（2026-12-21 安田指示で怒り→悲しみ）
  await clickCmd("潮見島に到着する");
  await waitText();
  await clickCmd("民宿「みやけ」へ");
  await waitText();
  info = await portraitInfo();
  check("民宿入場: 和子normal",
    info.src.startsWith("img/character/kazuko/normal.png"), JSON.stringify(info.src));
  await clickCmd("はなす：和子");
  await waitText();
  info = await portraitInfo();
  check("和子sad（悲しみ）に切り替わる",
    info.src.startsWith("img/character/kazuko/sad.png") &&
    info.state.expression === "sad", JSON.stringify(info.src));
  await page.screenshot({ path: path.join(ROOT, "verify/27-expression-kazuko.png") });

  // セーブ→表情を変えてからロードで表情も戻る
  await openGear(page); await page.click("#save-button");
  await page.waitForTimeout(200);
  await clickCmd("港へ戻る");
  await waitText();
  await openGear(page); await page.click("#load-button");
  await waitText();
  info = await portraitInfo();
  check("ロードで表情も復元される",
    info.src.startsWith("img/character/kazuko/sad.png"), JSON.stringify(info.src));

  // スマホ幅: 横スクロールなし・人物が情景内
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  const mobile = await page.evaluate(() => ({
    scrollW: document.documentElement.scrollWidth,
    innerW: window.innerWidth,
  }));
  info = await portraitInfo();
  check("スマホ幅で横スクロールなし・人物は情景の真ん中に顔ズーム",
    mobile.scrollW <= mobile.innerW && info.inScene &&
    Math.abs(info.heightRatio - 1.76) <= 0.03 &&
    Math.abs(info.bottomGap + info.sceneHeight * 0.89) <= 4 &&
    info.topGap >= info.sceneHeight * 0.08 &&
    info.topGap <= info.sceneHeight * 0.18 &&
    info.faceCenterRatio >= 0.35 && info.faceCenterRatio <= 0.45 &&
    Math.abs(info.nameBottomGap - 6) <= 2 &&
    Math.abs(info.centerOffset) <= 2 && info.leftGap >= 0,
    `${JSON.stringify(mobile)} centerOffset=${info.centerOffset.toFixed(1)} ` +
    `left=${info.leftGap} topGap=${info.topGap} ` +
    `bottomGap=${info.bottomGap} ratio=${info.heightRatio.toFixed(2)} ` +
    `faceCenter=${(info.faceCenterRatio * 100).toFixed(1)}% ` +
    `labelBottomGap=${info.labelBottomGap.toFixed(1)}`);
  await page.screenshot({ path: path.join(ROOT, "verify/28-expression-mobile.png") });

  check("JSエラーなし", errors.length === 0, errors.join(" | "));
  await context.close();
  await browser.close();
  server.close();
  console.log(`\n${pass} PASS / ${fail} FAIL`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(1); });
