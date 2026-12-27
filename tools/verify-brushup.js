#!/usr/bin/env node
/* ブラッシュアップ（ADR-0029）の検証:
 * 手帳（証拠品・人物メモ・章末推理と誤答突っ込み）／背景演出
 * （Ken Burns・時間帯・霧）／環境音・効果音／地図（現在地・移動・
 * 島移動トースト）／聞き込み順の分岐／旅情コマンドを確認する。
 * 実行: NODE_PATH=~/workspace/.setouchi-verify/node_modules \
 *         node tools/verify-brushup.js */
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright-core");

const ROOT = process.env.VERIFY_ROOT || path.dirname(__dirname);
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
  const url = `http://127.0.0.1:${server.address().port}/`;

  const browser = await chromium.launch({
    executablePath: EXE,
    args: ["--autoplay-policy=no-user-gesture-required"],
  });
  const context = await browser.newContext({ viewport: { width: 900, height: 980 } });
  const page = await context.newPage();
  const errors = [];
  const badResponses = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("response", (r) => { if (r.status() >= 400) badResponses.push(r.url()); });

  const game = () => page.evaluate(() => window.__gameState());
  const finishMessage = async () => {
    for (let i = 0; i < 40; i += 1) {
      const s = await game();
      if (s.commandsEnabled) return;
      await page.click("#text-window");
      await page.waitForTimeout(100);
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

  await page.goto(url);
  await page.waitForTimeout(700);
  await page.click("#start-button");
  await page.waitForTimeout(500);

  /* 背景演出・環境音（フェリー甲板） */
  let s = await game();
  check("開始シーンはフェリー・島は潮見島", s.sceneId === "ferry" && s.island === "shiomi");
  check("時間帯は昼", s.mood && s.mood.time === "day", JSON.stringify(s.mood));
  const fx = await page.evaluate(() => ({
    fxClass: document.getElementById("scene-fx").className,
    anim: getComputedStyle(document.getElementById("scene-image")).animationName,
  }));
  check("Ken Burnsアニメーションが背景に付いている", fx.anim === "ken-burns", fx.anim);
  check("時間帯クラスが付いている", fx.fxClass.includes("fx-time-day"), fx.fxClass);
  let audio = await page.evaluate(() => window.__bgmState());
  check("環境音（船上）が再生中", audio.ambience === "ship" && !audio.ambiencePaused,
    JSON.stringify({ amb: audio.ambience, paused: audio.ambiencePaused }));
  check("環境音はBGMより小さい", audio.ambienceVolume < audio.volume,
    `${audio.ambienceVolume} < ${audio.volume}`);

  /* 旅情コマンド */
  check("旅情コマンド（甲板の風）", await clickCmd("甲板の風"));
  await finishMessage();
  s = await game();
  check("甲板の風の本文が出る", s.textFull.includes("カモメ"), s.textFull.slice(0, 40));

  /* 証拠品と手帳 */
  check("手紙を読む", await clickCmd("和子からの手紙"));
  await finishMessage();
  await page.click('#command-menu .command-category[data-category="notebook"]');
  await page.waitForTimeout(300);
  let panel = await page.textContent("#panel-body");
  check("手帳・証拠品に和子からの手紙（章・入手場所付き）",
    panel.includes("和子からの手紙") && panel.includes("第1章") && panel.includes("フェリー"));
  // 人物メモタブ
  await page.locator(".notebook-tabs button", { hasText: "人物メモ" }).click();
  await page.waitForTimeout(200);
  panel = await page.textContent("#panel-body");
  check("人物メモに篠原圭が出る", panel.includes("篠原圭"));
  check("未入手の人物メモ（藤堂の詳細）は出ない", !panel.includes("最終フェリーがアリバイ"));
  // 推理タブ（まだ解禁前）
  await page.locator(".notebook-tabs button", { hasText: "推理" }).click();
  await page.waitForTimeout(200);
  panel = await page.textContent("#panel-body");
  check("推理は章末まで解禁されない", panel.includes("章の終わり"));
  await page.click("#panel-close");

  /* 地図（現在地と移動） */
  await finishMessage();
  await page.click('#command-menu .command-category[data-category="notebook"]');
  await page.waitForTimeout(1300);
  await page.locator(".notebook-index-tabs button", { hasText: "地図" }).click();
  await page.waitForTimeout(300);
  panel = await page.textContent("#panel-body");
  check("地図に4島と現在地", panel.includes("潮見島") && panel.includes("鉄浜島") &&
    panel.includes("神楽島") && panel.includes("蜜柑島") && panel.includes("現在地：潮見島"));
  // 地図は手帳のタブ（証拠品・人物メモ・推理の次）として開く（ADR-0048）
  const notebookTabOrder = await page.evaluate(() =>
    [...document.querySelectorAll(".notebook-index-tabs button")]
      .map((b) => b.textContent.trim()));
  check("手帳タブは証拠品・人物メモ・推理・地図の順",
    notebookTabOrder.join(",") === "証拠品,人物メモ,推理,地図",
    notebookTabOrder.join(","));
  // 地図タブは表示のみで移動ボタンはない（ADR-0064）。移動は
  // 「移動」コマンドから行う
  check("地図タブに移動ボタンがない",
    await page.locator(".map-move").count() === 0 &&
    !panel.includes("地図から移動する"));
  await page.click("#panel-close");
  await page.waitForTimeout(1300);
  /* 聞き込み順の分岐: 船の中で船長→和子（ADR-0080） */
  check("船長と話す（船の中）", await clickCmd("はなす：岡部船長"));
  await finishMessage();
  check("移動コマンドで港へ", await clickCmd("潮見島に到着する"));
  await finishMessage();
  s = await game();
  check("港へ移動できた", s.sceneId === "port", s.sceneId);
  audio = await page.evaluate(() => window.__bgmState());
  check("港の環境音に切り替わる", audio.ambience === "port", audio.ambience);

  check("民宿へ", await clickCmd("民宿「みやけ」へ"));
  await finishMessage();
  audio = await page.evaluate(() => window.__bgmState());
  check("民宿は室内の環境音", audio.ambience === "indoor", audio.ambience);
  check("和子と話す", await clickCmd("はなす：和子"));
  await finishMessage();
  s = await game();
  check("聞き込み順で和子の反応が増える（分岐）",
    s.textFull.includes("岡部さんにも聞いてきました"), s.textFull.slice(-60));

  /* 旅情: 朝ごはん */
  check("和子の朝ごはん", await clickCmd("朝ごはん"));
  await finishMessage();
  s = await game();
  check("食の場面と島の人の一言", s.textFull.includes("焼き魚") && s.textFull.includes("夕方の海は凪いで"));

  /* 章末まで進めて推理 */
  check("澪の部屋へ入る", await clickCmd("澪の部屋"));
  await finishMessage();
  check("机の引き出しを調べる", await clickCmd("机の引き出し"));
  await finishMessage();
  check("引き出しの奥で半券", await clickCmd("引き出しの奥"));
  await finishMessage();
  check("居間へ戻る", await clickCmd("居間へ戻る"));
  await finishMessage();
  check("半券を見せる→章末", await clickCmd("半券を見せる"));
  await finishMessage();
  s = await game();
  check("第1章終了シーン", s.sceneId === "chapter1_end", s.sceneId);
  check("夕景＋霧の演出", s.mood.time === "evening" && s.mood.weather === "fog",
    JSON.stringify(s.mood));
  const fx2 = await page.evaluate(() =>
    document.getElementById("scene-fx").className);
  check("霧クラスが付いている", fx2.includes("fx-weather-fog"), fx2);
  check("第1章の推理が解禁", s.deductionsUnlocked.includes("deduce_ch1"));

  await page.click('#command-menu .command-category[data-category="notebook"]');
  await page.waitForTimeout(300);
  await page.locator(".notebook-tabs button", { hasText: "推理" }).click();
  await page.waitForTimeout(200);
  // 誤答→突っ込み
  await page.locator(".deduction-choice", { hasText: "船長が見落とした" }).click();
  await page.waitForTimeout(200);
  panel = await page.textContent("#panel-body");
  check("誤推理に突っ込みが返る", panel.includes("半券の日付のずれ"));
  s = await game();
  check("誤答では解決にならない", !s.deductionsSolved.includes("deduce_ch1"));
  // 正答
  await page.locator(".deduction-choice", { hasText: "乗ったことにされた" }).click();
  await page.waitForTimeout(200);
  s = await game();
  check("正答で推理解決が記録される", s.deductionsSolved.includes("deduce_ch1"));
  await page.click("#panel-close");

  /* 島移動トースト＋次章 */
  await finishMessage();
  check("鉄浜島へ（第2章）", await clickCmd("鉄浜島へ"));
  await page.waitForTimeout(400);
  const toast = await page.evaluate(() => ({
    hidden: document.getElementById("map-toast").hidden,
    hasSvg: !!document.querySelector("#map-toast svg"),
  }));
  check("島移動で小さな地図が出る", !toast.hidden && toast.hasSvg);
  await finishMessage();
  s = await game();
  check("鉄浜島に到着", s.sceneId === "tetsuhama_port" && s.island === "tetsuhama");

  /* セーブ／ロードで手帳まわり（推理解決・既訪）が残る */
  await openGear(page); await page.click("#save-button");
  await page.waitForTimeout(400);
  await page.reload();
  await page.waitForTimeout(700);
  await page.click("#start-button");
  await page.waitForTimeout(400);
  await openGear(page); await page.click("#load-button");
  await page.waitForTimeout(600);
  await finishMessage();
  s = await game();
  check("ロードで推理解決と既訪シーンが復元",
    s.deductionsSolved.includes("deduce_ch1") &&
    s.visitedScenes.includes("chapter1_end") &&
    s.sceneId === "tetsuhama_port",
    JSON.stringify({ solved: s.deductionsSolved, scene: s.sceneId }));

  await page.screenshot({ path: path.join(ROOT, "verify", "47-brushup-map.png") });
  check("JSエラーなし", errors.length === 0, errors.join(" | "));
  check("HTTPエラーなし（404なし）", badResponses.length === 0, badResponses.join(" | "));

  await browser.close();
  server.close();
  console.log(`\nPASS ${pass} / FAIL ${fail}`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
