#!/usr/bin/env node
/* 保存のIndexedDB一本化（ADR-0030）の検証:
 * ローカルサーバー＋ヘッドレスChromiumで、
 * 1) セーブ・設定・音量がIndexedDBに入り、localStorageには入らない
 * 2) リロードしても、設定・音量がIndexedDBから復元され、
 *    ロードで進行が戻る（PLiCyクラウドセーブ復元の想定）
 * 3) 旧バージョンのlocalStorageだけのデータは読まれず移行もされない
 * 4) IndexedDBが使えなくてもゲームは起動し、セーブ失敗が表示される
 * を確認する。
 * 実行: NODE_PATH=~/workspace/.setouchi-verify/node_modules \
 *         node tools/verify-storage.js
 * VERIFY_ROOT=/path/to/extracted-zip で展開済みzipに対しても実行できる。
 * （playwright-core と chromium_headless_shell が必要） */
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
  const errors = [];
  const badResponses = [];
  const newPage = async (context) => {
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    page.on("response", (r) => { if (r.status() >= 400) badResponses.push(r.url()); });
    return page;
  };
  const finishMessage = async (page) => {
    for (let i = 0; i < 30; i += 1) {
      const s = await page.evaluate(() => window.__gameState());
      if (s.commandsEnabled) return;
      await page.click("#text-window");
      await page.waitForTimeout(120);
    }
  };
  const clickCmd = async (page, labelPart) => {
    await closeGear(page); // パネルがコマンドを覆うので先に閉じる
    await finishMessage(page);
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
  const start = async (page) => {
    await page.goto(url);
    await page.waitForTimeout(600);
    await page.click("#start-button");
    await page.waitForTimeout(400);
  };

  /* ---- 1) IndexedDBのみに保存 ---- */
  const context = await browser.newContext({ viewport: { width: 900, height: 980 } });
  const page = await newPage(context);
  await start(page);
  check("手紙コマンド", await clickCmd(page, "和子からの手紙"));
  check("船長コマンド（船の中）", await clickCmd(page, "岡部船長"));
  check("到着コマンド", await clickCmd(page, "潮見島に到着する"));
  check("民宿へ移動", await clickCmd(page, "民宿「みやけ」へ"));
  check("和子と話す", await clickCmd(page, "はなす：和子"));
  await finishMessage(page);

  // 設定: テキスト速度=一瞬、音量25%
  await openGear(page); await page.click("#settings-button");
  await page.waitForTimeout(300);
  await page.selectOption("#settings-text-speed", "0");
  await page.evaluate(() => {
    const sliderEl = document.getElementById("settings-volume");
    sliderEl.value = "25";
    sliderEl.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.click("#panel-close");
  await openGear(page); await page.click("#save-button");
  await page.waitForTimeout(500); // IndexedDB書き込み待ち

  const dump1 = await page.evaluate(() => window.__idbDump());
  const local1 = await page.evaluate(() => ({
    save: localStorage.getItem("setouchi-miotsukushi-save"),
    settings: localStorage.getItem("setouchi-miotsukushi-settings"),
    audio: localStorage.getItem("setouchi-miotsukushi-audio"),
  }));
  check("セーブがIndexedDBにある",
    !!dump1.save && JSON.parse(dump1.save).sceneId === "minshuku");
  check("設定がIndexedDBにある（速度=一瞬）",
    !!dump1.settings && JSON.parse(dump1.settings).textSpeed === 0);
  check("音量がIndexedDBにある（25%）",
    !!dump1.audio &&
    Math.abs(JSON.parse(dump1.audio).volume - 0.25) < 0.01);
  check("localStorageには何も書かれない",
    !local1.save && !local1.settings && !local1.audio,
    JSON.stringify(local1));
  const dbNames = await page.evaluate(async () =>
    (await indexedDB.databases()).map((d) => d.name));
  check("IndexedDB名は setouchi-miotsukushi",
    dbNames.includes("setouchi-miotsukushi"), JSON.stringify(dbNames));

  /* ---- 2) リロード後の復元（クラウド復元想定） ---- */
  await page.reload();
  await page.waitForTimeout(600);
  await page.click("#start-button");
  await page.waitForTimeout(400);
  let s = await page.evaluate(() => window.__gameState());
  const bgmState = await page.evaluate(() => window.__bgmState());
  check("リロード後は最初から・設定はIndexedDBから復元（速度=一瞬）",
    s.sceneId === "ferry" && s.textSpeed === 0, JSON.stringify(s.sceneId));
  check("音量もIndexedDBから復元（25%）",
    Math.abs(bgmState.volume - 0.25) < 0.01, String(bgmState.volume));
  await openGear(page); await page.click("#load-button");
  await page.waitForTimeout(600);
  await finishMessage(page);
  s = await page.evaluate(() => window.__gameState());
  check("IndexedDBだけでロードできる",
    s.sceneId === "minshuku" &&
    s.flags.includes("talked_kazuko") &&
    s.items.includes("letter"),
    JSON.stringify({ sceneId: s.sceneId, flags: s.flags, items: s.items }));

  /* ---- 3) 旧データ（localStorageのみ）は読まれない ---- */
  const context2 = await browser.newContext({ viewport: { width: 900, height: 980 } });
  const page2 = await newPage(context2);
  await start(page2);
  // 旧バージョンが書いた形（savedAtなしの設定・音量、セーブ）を直接置く
  await page2.evaluate(() => {
    localStorage.setItem("setouchi-miotsukushi-settings",
      JSON.stringify({ textSpeed: 30 }));
    localStorage.setItem("setouchi-miotsukushi-audio",
      JSON.stringify({ volume: 0.5, muted: true }));
    localStorage.setItem("setouchi-miotsukushi-save", JSON.stringify({
      version: 1, savedAt: "2026-12-15T00:00:00.000Z", sceneId: "port",
      flags: [], items: [], backlog: [], visited: {},
      currentLines: ["旧セーブ"], currentSpeaker: null,
      currentExpression: null, pageIndex: 0, bgm: null,
    }));
  });
  await page2.reload();
  await page2.waitForTimeout(800);
  const dump2 = await page2.evaluate(() => window.__idbDump());
  check("旧localStorageデータはIndexedDBへ移行されない",
    !dump2.save && !dump2.settings && !dump2.audio,
    JSON.stringify(dump2));
  const s2 = await page2.evaluate(() => window.__gameState());
  const bgm2 = await page2.evaluate(() => window.__bgmState());
  check("旧localStorageの設定・音量は反映されない（既定値）",
    s2.textSpeed === 12 && Math.abs(bgm2.volume - 0.8) < 0.01 &&
    bgm2.muted === false,
    JSON.stringify({ textSpeed: s2.textSpeed, volume: bgm2.volume }));
  await page2.click("#start-button");
  await page2.waitForTimeout(400);
  await openGear(page2); await page2.click("#load-button");
  await page2.waitForTimeout(400);
  const s2b = await page2.evaluate(() => window.__gameState());
  check("旧localStorageのセーブはロードされない",
    s2b.sceneId === "ferry", s2b.sceneId);

  /* ---- 4) IndexedDB不可でも起動する ---- */
  const context3 = await browser.newContext({ viewport: { width: 900, height: 980 } });
  await context3.addInitScript(() => {
    Object.defineProperty(window, "indexedDB", { value: undefined });
  });
  const page3 = await newPage(context3);
  await start(page3);
  const s3 = await page3.evaluate(() => window.__gameState());
  check("IndexedDB不可でもゲームが起動する", s3.sceneId === "ferry", s3.sceneId);
  await openGear(page3); await page3.click("#save-button");
  await page3.waitForTimeout(400);
  const sysMsg = await page3.evaluate(() =>
    document.getElementById("system-message").textContent);
  check("IndexedDB不可ではセーブ失敗が表示される",
    sysMsg.includes("セーブできなかった"), sysMsg);

  check("JSエラーなし", errors.length === 0, errors.join(" | "));
  check("HTTPエラーなし（404なし）", badResponses.length === 0,
    badResponses.join(" | "));

  await browser.close();
  server.close();
  console.log(`\nPASS ${pass} / FAIL ${fail} (ROOT=${ROOT})`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
