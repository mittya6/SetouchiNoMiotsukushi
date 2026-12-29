#!/usr/bin/env node
/* 第2章「鉄浜島――錆びたドック」の検証:
 * ローカルサーバー＋ヘッドレスChromiumで第1章→第2章→章終了まで通し操作し、
 * シーン遷移・フラグ・持ち物（日誌の破れたページ／署名簿の写し）・画像表示・
 * BGM切り替え・詰みがないことを確認する。スクリーンショットは verify/20〜23。
 * 実行: NODE_PATH=/tmp/setouchi-verify/node_modules node tools/verify-chapter2.js */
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
  const page = await (await browser.newContext({ viewport: { width: 900, height: 980 } })).newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  const bad = [];
  page.on("response", (r) => { if (r.status() >= 400) bad.push(r.url()); });

  const game = () => page.evaluate(() => window.__gameState());
  const bgm = () => page.evaluate(() => window.__bgmState());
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
  const commandLabels = async () => page.evaluate(() =>
    window.__gameState().commandLabels);
  // 章終了後は自由移動なし・次章（最終章は最初から）一択。
  // 手帳だけは必ず最後に表示される（ADR-0048）
  const checkOnlyCommand = async (name, label) => {
    await finishMessage();
    const labels = await commandLabels();
    check(name, labels.length === 2 && labels[0] === label &&
      labels[1] === "てちょう", labels.join(" | "));
  };
  const waitText = async () => {
    for (let i = 0; i < 10; i += 1) {
      await page.waitForFunction(() => {
        const s = window.__gameState();
        return !s.pendingImage && s.textShown === s.textPageFull;
      }, null, { timeout: 20000 });
      if (!(await game()).hasNextPage) return;
      await page.click("#text-window");
      await page.waitForTimeout(120);
    }
  };
  const shot = (name) => page.screenshot({ path: path.join(ROOT, "verify", name) });
  const imgSrc = () => page.evaluate(() =>
    document.getElementById("scene-image").getAttribute("src"));

  await page.goto(url);
  await page.waitForTimeout(600);
  await page.click("#start-button");
  await page.waitForTimeout(400);

  // 第1章を最速で抜ける
  check("ch1 ferry->port", await clickCmd("潮見島に到着する"));
  check("ch1 port->minshuku", await clickCmd("民宿「みやけ」へ"));
  check("ch1 talk kazuko", await clickCmd("はなす：和子"));
  check("ch1 room ticket enter", await clickCmd("澪の部屋"));
  check("ch1 room ticket drawer", await clickCmd("机の引き出し"));
  check("ch1 room ticket", await clickCmd("引き出しの奥"));
  check("ch1 room ticket return", await clickCmd("居間へ戻る"));
  check("ch1 show ticket", await clickCmd("和子にフェリー"));
  check("ch1 deduce ticket", await clickCmd("出ていない"));
  await waitText();
  check("at chapter1_end", (await game()).sceneId === "chapter1_end");
  await checkOnlyCommand("chapter1_end only next command", "いどう：鉄浜島へ（第2章へ）");
  // 第2章へ
  check("goto chapter2", await clickCmd("鉄浜島へ（第2章へ）"));
  // 鉄浜島へ向かうシーンは第1章のフェリー画の使い回しでなく別アングル（ADR-0040）
  check("ferry to tetsuhama image",
    (await imgSrc() || "").includes("ferry_tetsuhama"));
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.waitForTimeout(200);
  await shot("61-ch2-ferry-tetsuhama.png");
  await page.setViewportSize({ width: 900, height: 980 });
  await waitText();
  let s = await game();
  check("at tetsuhama_port", s.sceneId === "tetsuhama_port", s.sceneId);
  check("tetsuhama image", (await imgSrc() || "").includes("tetsuhama_port"));
  check("bgm explore", (await bgm()).desired === "explore");
  await shot("20-ch2-tetsuhama-port.png");

  check("talk miyaji ch2", await clickCmd("はなす：宮地船長"));
  check("goto dock", await clickCmd("鉄浜造船所へ"));
  await waitText();
  check("at dock", (await game()).sceneId === "dock");
  check("dock image", (await imgSrc() || "").includes("dock.png"));
  await shot("21-ch2-dock.png");
  check("check dock bottom", await clickCmd("ドックの底"));
  check("talk kubota", await clickCmd("はなす：久保田源三"));
  check("office notice", await clickCmd("事務所の掲示"));
  s = await game();
  check("land sale flag", s.flags.includes("saw_land_sale"));

  check("goto takuya lodging", await clickCmd("拓也の下宿へ"));
  // 到着前の移動文では大家はまだ出ない（2026-12-29 安田指摘。
  // 港から向かう文でも大家が出ていた）
  check("landlady hidden while travelling to lodging",
    await page.evaluate(() =>
      document.getElementById("portrait-box").hidden));
  check("dock kept while travelling to lodging",
    (await imgSrc() || "").includes("dock.png"));
  await shot("178-lodging-transit-no-landlady.png");
  await waitText();
  check("at takuya_lodging", (await game()).sceneId === "takuya_lodging");
  // 玄関に着いたら大家が出る
  check("landlady visible at lodging entrance", await page.evaluate(() => {
    const box = document.getElementById("portrait-box");
    const img = document.getElementById("portrait");
    return !box.hidden &&
      (img.getAttribute("src") || "").includes("landlady/normal");
  }));
  // 玄関専用背景（ADR-0078、部屋の絵の流用でないこと）
  check("lodging entrance image",
    (await imgSrc() || "").includes("takuya_entrance"));
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.waitForTimeout(300);
  await shot("169-takuya-entrance.png");
  await page.setViewportSize({ width: 900, height: 980 });
  // 大家と話す前は拓也の部屋に入れない（断りのテキストが出て玄関に留まる）
  check("room blocked before landlady", await clickCmd("拓也の部屋へ"));
  await waitText();
  s = await game();
  check("still at lodging before talk",
    s.sceneId === "takuya_lodging" && !s.flags.includes("landlady_permission"),
    s.sceneId);
  check("talk landlady for permission", await clickCmd("はなす：大家"));
  await waitText();
  s = await game();
  check("landlady permission flag", s.flags.includes("landlady_permission"));
  check("goto takuya room after talk", await clickCmd("拓也の部屋へ"));
  await waitText();
  check("at takuya_room", (await game()).sceneId === "takuya_room");
  check("room image", (await imgSrc() || "").includes("takuya_room"));
  await shot("22-ch2-takuya-room.png");
  check("desk diary", await clickCmd("机の引き出し"));
  check("diary in drawer back", await clickCmd("引き出しの奥"));
  // 初回だけ破り取られた作業日誌の1枚画（ADR-0040）
  check("diary first-time image",
    (await imgSrc() || "").includes("takuya_diary") &&
    await page.evaluate(() =>
      document.getElementById("portrait-box").hidden));
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.waitForTimeout(200);
  await shot("62-ch2-diary-first.png");
  await page.setViewportSize({ width: 900, height: 980 });
  s = await game();
  check("got diary_page", s.items.includes("diary_page"));
  check("bgm tension on diary", (await bgm()).desired === "tension");
  check("closet signature", await clickCmd("押し入れ"));
  check("signature under futon", await clickCmd("布団の下"));
  // 初回だけ署名簿の写しの1枚画（ADR-0040）
  check("signature first-time image",
    (await imgSrc() || "").includes("takuya_signature") &&
    await page.evaluate(() =>
      document.getElementById("portrait-box").hidden));
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.waitForTimeout(200);
  await shot("63-ch2-signature-first.png");
  await page.setViewportSize({ width: 900, height: 980 });
  s = await game();
  check("got signature_copy", s.items.includes("signature_copy"));
  check("talk landlady", await clickCmd("はなす：大家"));
  // 大家さんの立ち絵が出る（ADR-0040）
  check("landlady portrait", await page.evaluate(() => {
    const box = document.getElementById("portrait-box");
    const img = document.getElementById("portrait");
    return !box.hidden &&
      (img.getAttribute("src") || "").includes("landlady/normal");
  }));
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.waitForTimeout(200);
  await shot("64-ch2-landlady.png");
  await page.setViewportSize({ width: 900, height: 980 });

  check("back to dock", await clickCmd("造船所へ戻る"));
  check("show signature to kubota", await clickCmd("久保田源三に閉鎖反対署名簿の写し"));
  check("deduce ch2", await clickCmd("補助金の帳簿の写し"));
  await waitText();
  s = await game();
  check("at chapter2_end", s.sceneId === "chapter2_end", s.sceneId);
  await checkOnlyCommand("chapter2_end only next command", "いどう：神楽島へ（第3章へ）");
  check("bgm ending", (await bgm()).desired === "ending");
  check("chapter2 end text", s.textFull.includes("神楽島"));
  await shot("23-ch2-end.png");

  // 章終了直後にセーブ→次章へ進んでからロードしても、次章一択で進める
  await finishMessage();
  await openGear(page); await page.click("#save-button");
  await page.waitForTimeout(200);
  check("goto chapter3 from chapter2_end", await clickCmd("神楽島へ（第3章へ）"));
  await waitText();
  check("at kagura_festival", (await game()).sceneId === "kagura_festival");
  await finishMessage();
  await openGear(page); await page.click("#load-button");
  await page.waitForTimeout(350);
  check("load back to chapter2_end", (await game()).sceneId === "chapter2_end");
  await checkOnlyCommand("chapter2_end only next command after load",
    "いどう：神楽島へ（第3章へ）");
  check("goto chapter3 after load", await clickCmd("神楽島へ（第3章へ）"));
  await waitText();
  check("at kagura_festival after load",
    (await game()).sceneId === "kagura_festival");

  check("no JS errors", errors.length === 0, errors.join(" | "));
  check("no HTTP errors", bad.length === 0, bad.join(" | "));

  console.log(`\nPASS ${pass} / FAIL ${fail}`);
  await browser.close();
  server.close();
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
