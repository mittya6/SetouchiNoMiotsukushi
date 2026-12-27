#!/usr/bin/env node
/* BGM組み込みの検証: ローカルサーバー＋ヘッドレスChromiumで第1章全経路を操作し、
 * 各場面で正しい曲が再生中であること、ミュート・音量が効くことを確認する。
 * 実行: NODE_PATH=/tmp/setouchi-verify/node_modules node tools/verify-music.js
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

  const browser = await chromium.launch({
    executablePath: EXE,
    args: ["--autoplay-policy=no-user-gesture-required"],
  });
  const page = await browser.newPage({ viewport: { width: 900, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  const badResponses = [];
  page.on("response", (r) => { if (r.status() >= 400) badResponses.push(r.url()); });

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
        await page.waitForTimeout(900);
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
  const expectTrack = async (name, id) => {
    const s = await bgm();
    check(name, s.current === id && !s.paused && s.src.endsWith(`audio/${id}.ogg`),
      JSON.stringify(s));
  };

  await page.goto(`http://127.0.0.1:${port}/`);
  await page.waitForTimeout(600);
  check("オープニング画面表示・ゲーム画面は隠れている",
    await page.locator("#opening-screen").isVisible() &&
    !(await page.locator("#game-screen").isVisible()));
  let s = await bgm();
  check("開始前は未再生・title予定", s.paused && s.desired === "title", JSON.stringify(s));
  await page.screenshot({ path: path.join(ROOT, "verify/10-opening.png") });

  await page.click("#start-button");
  await page.waitForTimeout(900);
  await expectTrack("フェリー=title「澪標」再生中", "title");
  await page.screenshot({ path: path.join(ROOT, "verify/11-ferry-music.png") });

  check("手紙コマンド", await clickCmd("和子からの手紙"));
  await expectTrack("同一場面ではtitle継続", "title");

  check("船長コマンド（船の中）", await clickCmd("岡部船長"));
  await expectTrack("船の中の会話でもtitle継続", "title");

  check("到着コマンド", await clickCmd("潮見島に到着する"));
  await expectTrack("港=explore「島の昼下がり」", "explore");

  check("民宿へ移動", await clickCmd("民宿「みやけ」へ"));
  await expectTrack("民宿=explore継続（再生し直さない）", "explore");

  check("和子と話す", await clickCmd("はなす：和子"));
  check("澪の部屋へ", await clickCmd("澪の部屋"));
  check("机の引き出し", await clickCmd("机の引き出し"));
  check("引き出しの奥（半券）", await clickCmd("引き出しの奥"));
  await expectTrack("半券発見=tension「潮の底」", "tension");
  await page.screenshot({ path: path.join(ROOT, "verify/12-tension-music.png") });

  check("居間へ戻る", await clickCmd("居間へ戻る"));
  check("半券を見せる", await clickCmd("半券を見せる"));
  // ADR-0014: 会話中は民宿のexplore継続、「窓の外」のページでendingへ
  await expectTrack("半券の会話中=explore継続", "explore");
  for (let i = 0; i < 10; i += 1) {
    const gs = await page.evaluate(() => window.__gameState());
    if (gs.textPageFull.includes("窓の外") || !gs.hasNextPage) break;
    await page.click("#text-window");
    await page.waitForTimeout(300);
  }
  await page.waitForTimeout(900); // フェード完了待ち
  await expectTrack("窓の外・章終了=ending「夕凪」", "ending");
  await page.screenshot({ path: path.join(ROOT, "verify/13-ending-music.png") });

  // ミュートと音量
  await openGear(page); await page.click("#mute-button");
  await page.waitForTimeout(200);
  s = await bgm();
  check("ミュートで音量0・再生継続", s.muted && s.playerVolume === 0 && !s.paused,
    JSON.stringify(s));
  // ミュート時はつまみが一番左・音符に斜線（✕ではない）、音量自体は保持
  const mutedUi = await page.evaluate(() => {
    const slider = document.getElementById("volume-slider");
    const btn = document.getElementById("mute-button");
    const slash = btn.querySelector(".mute-slash");
    return {
      sliderValue: slider.value,
      volVar: slider.style.getPropertyValue("--vol"),
      slashVisible: !!slash && getComputedStyle(slash).display !== "none",
      hasCross: btn.textContent.includes("✕"),
    };
  });
  check("ミュート時はつまみ左端・音符に斜線・元の音量80%保持",
    mutedUi.sliderValue === "0" && mutedUi.volVar === "0%" &&
    mutedUi.slashVisible && !mutedUi.hasCross &&
    Math.abs(s.volume - 0.8) < 0.01,
    JSON.stringify(mutedUi));
  await openGear(page); await page.click("#mute-button");
  await page.waitForTimeout(200);
  const unmutedUi = await page.evaluate(() => {
    const slider = document.getElementById("volume-slider");
    const btn = document.getElementById("mute-button");
    const slash = btn.querySelector(".mute-slash");
    return {
      sliderValue: slider.value,
      slashVisible: !!slash && getComputedStyle(slash).display !== "none",
    };
  });
  s = await bgm();
  check("ミュート解除でつまみ80%・音量復帰・斜線なし",
    unmutedUi.sliderValue === "80" && !unmutedUi.slashVisible &&
    !s.muted && Math.abs(s.playerVolume - 0.8) < 0.01,
    JSON.stringify(unmutedUi));
  await page.evaluate(() => {
    const slider = document.getElementById("volume-slider");
    slider.value = "30";
    slider.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.waitForTimeout(200);
  s = await bgm();
  check("音量スライダー30%反映", !s.muted && Math.abs(s.playerVolume - 0.3) < 0.01,
    JSON.stringify(s));
  const saved = (await page.evaluate(() => window.__idbDump())).audio;
  check("音量設定がIndexedDB保存", !!saved && JSON.parse(saved).volume === 0.3, saved);

  check("JSエラーなし", errors.length === 0, errors.join(" | "));
  check("HTTPエラーなし", badResponses.length === 0, badResponses.join(" | "));

  await browser.close();
  server.close();
  console.log(`\nPASS ${pass} / FAIL ${fail}`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
