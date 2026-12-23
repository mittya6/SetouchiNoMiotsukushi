#!/usr/bin/env node
/* 画像切替→テキスト開始の順序保証（ADR-0005）の検証:
 * キャッシュ空の状態で、人物画像（岡部）の配信を意図的に遅らせ、
 * 読み込み完了前にテキストが流れ始めないこと、完了後に
 * 画像切替→テキスト開始の順になることを確認する。
 * あわせてプリロード、同一話者で待たないこと、
 * 画像読み込み失敗時にテキストが止まらないことを確認する。
 * 実行: NODE_PATH=/tmp/setouchi-verify/node_modules node tools/verify-image-order.js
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

// okabeMode: "delay"（4000ms遅延）/ "404"（読み込み失敗）
let okabeMode = "delay";

async function main() {
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent(req.url.split("?")[0]);
    const file = path.join(ROOT, url === "/" ? "index.html" : url);
    const send = () => fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, {
        "Content-Type": MIME[path.extname(file)] || "application/octet-stream",
        "Cache-Control": "no-store",
      });
      res.end(data);
    });
    if (url.includes("img/character/okabe/serious.png")) {
      if (okabeMode === "404") { res.writeHead(404); res.end(); return; }
      setTimeout(send, 4000);
      return;
    }
    send();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}/`;

  const browser = await chromium.launch({
    executablePath: EXE,
    args: ["--autoplay-policy=no-user-gesture-required"],
  });

  const clickCmd = async (page, labelPart) => {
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
  const finishText = async (page) => {
    // 表示途中はページ全文表示、続きがあれば次ページへ（最終ページまで）
    for (let i = 0; i < 10; i += 1) {
      const s = await page.evaluate(() => window.__gameState());
      if (!s.pendingImage && s.textShown === s.textPageFull &&
          !s.hasNextPage) return;
      await page.click("#text-window");
      await page.waitForTimeout(100);
    }
  };

  /* --- 1. 遅延時: 画像が揃うまでテキストが始まらない --- */
  const context = await browser.newContext({ viewport: { width: 900, height: 980 } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });

  await page.goto(url);
  await page.waitForTimeout(400);
  await page.click("#start-button");
  await page.waitForTimeout(300);
  await finishText(page);

  // 港へ移動（背景port.pngはプリロード済みのはず）
  await clickCmd(page, "潮見島に到着する");
  await page.waitForTimeout(400);
  await finishText(page);
  const before = await page.evaluate(() => window.__gameState());
  check("港に到着し導入文が全文表示", before.sceneId === "port" &&
    before.textShown === before.textPageFull && !before.hasNextPage &&
    !before.pendingImage,
    before.sceneId);

  // テキスト速度を「ゆっくり」にして、開始直後の途中表示を観測できるようにする
  await openGear(page); await page.click("#settings-button");
  await page.selectOption("#settings-text-speed", "60");
  await page.click("#panel-close");
  await finishText(page);
  const portText = await page.evaluate(() => window.__gameState().textShown);

  // 岡部と話す（okabe.pngは4000ms遅延中）
  const t0 = Date.now();
  await clickCmd(page, "はなす：岡部船長");
  await page.waitForTimeout(400);
  const during = await page.evaluate(() => ({
    state: window.__gameState(),
    portraitHidden: document.getElementById("portrait-box").hidden,
    portraitSrc: document.getElementById("portrait").getAttribute("src"),
  }));
  check("画像待ち中はpendingImage", during.state.pendingImage === true);
  check("画像待ち中は新しいテキストが流れ始めていない",
    during.state.textShown === portText &&
    during.state.textFull !== portText,
    `shown=${during.state.textShown.length}chars`);
  check("画像待ち中は人物画像がまだ切り替わっていない",
    during.portraitHidden || !(during.portraitSrc || "").includes("okabe"),
    `hidden=${during.portraitHidden} src=${during.portraitSrc}`);

  // 読み込み完了を待つ
  await page.waitForFunction(() => !window.__gameState().pendingImage,
    null, { timeout: 8000 });
  await page.waitForTimeout(250); // タイプライターが数文字進むまで
  const waited = Date.now() - t0;
  const after = await page.evaluate(() => {
    const img = document.getElementById("portrait");
    return {
      state: window.__gameState(),
      portraitHidden: document.getElementById("portrait-box").hidden,
      portraitSrc: img.getAttribute("src"),
      portraitComplete: img.complete && img.naturalWidth > 0,
      portraitName: document.getElementById("portrait-name").textContent,
    };
  });
  check("読み込み完了後に人物画像が切り替わっている",
    !after.portraitHidden && after.portraitComplete &&
    (after.portraitSrc || "").includes("okabe") &&
    after.portraitName.includes("岡部"),
    `${after.portraitSrc} ${after.portraitName} waited=${waited}ms`);
  check("画像切替後にテキストが流れ始めた（途中表示）",
    after.state.textShown.length > 0 &&
    after.state.textShown.length < after.state.textFull.length &&
    after.state.textFull.startsWith(after.state.textShown),
    `${after.state.textShown.length}/${after.state.textFull.length}`);
  await page.screenshot({ path: path.join(ROOT, "verify/24-image-order.png") });
  await finishText(page);

  // 同一話者の連続コマンドでは待たない
  await clickCmd(page, "はなす：岡部船長");
  await page.waitForTimeout(150);
  const again = await page.evaluate(() => window.__gameState());
  check("同一話者では画像待ちなしでテキスト開始",
    !again.pendingImage && again.textShown.length > 0,
    `pending=${again.pendingImage} shown=${again.textShown.length}`);
  await finishText(page);

  // プリロード: 全キャラ＋全背景がキャッシュに載っている
  await page.waitForFunction(() => {
    const s = window.__imageState();
    return s.loaded.length >= 37;
  }, null, { timeout: 10000 });
  const images = await page.evaluate(() => window.__imageState());
  check("全画像（表情24＋背景11）がプリロード済み",
    images.loaded.length >= 37 && images.failed.length === 0,
    `loaded=${images.loaded.length} cached=${images.cached.length}`);
  check("JSエラーなし（遅延ケース）", errors.length === 0, errors.join(" | "));
  await context.close();

  /* --- 2. 読み込み失敗時: テキストを止めずに進める --- */
  okabeMode = "404";
  const context2 = await browser.newContext({ viewport: { width: 900, height: 980 } });
  const page2 = await context2.newPage();
  const errors2 = [];
  page2.on("pageerror", (e) => errors2.push(String(e)));
  await page2.goto(url);
  await page2.waitForTimeout(400);
  await page2.click("#start-button");
  await page2.waitForTimeout(300);
  await finishText(page2);
  await clickCmd(page2, "潮見島に到着する");
  await page2.waitForTimeout(400);
  await finishText(page2);
  await clickCmd(page2, "はなす：岡部船長");
  // 失敗が確定すれば待ちは解け、テキストが全文まで流れる
  await page2.waitForFunction(() => {
    const s = window.__gameState();
    return !s.pendingImage && s.textShown === s.textPageFull &&
      s.textFull.length > 0;
  }, null, { timeout: 10000 });
  const failed = await page2.evaluate(() => ({
    state: window.__gameState(),
    images: window.__imageState(),
  }));
  check("画像読み込み失敗でもテキストが表示される",
    failed.state.textShown === failed.state.textPageFull &&
    failed.state.textShown.length > 0 &&
    failed.images.failed.some((src) => src.includes("okabe")),
    `failed=${failed.images.failed.join(",")}`);
  check("JSエラーなし（失敗ケース）", errors2.length === 0, errors2.join(" | "));
  await context2.close();

  await browser.close();
  server.close();
  console.log(`\n${pass} PASS / ${fail} FAIL`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(1); });
