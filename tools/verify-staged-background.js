#!/usr/bin/env node
/* 文章途中の演出切替（ADR-0014）の検証:
 * 第1章「はなす：和子（半券を見せる）」で、会話中は民宿みやけ＋和子表示、
 * 「篠原は窓の外を見た。」のページで夕日に染まる海＋人物なしへ切り替わること。
 * 第2章「はなす：久保田源三（署名簿を見せる）」でも、会話中はドック＋源三、
 * 章終了の地の文で夕景へ切り替わること。移動の地の文が道中の背景で出ることも確認。
 * セーブ／ロードで切替前後の背景が復元されることも確認する。
 * スクリーンショットは verify/31〜34。
 * 実行: NODE_PATH=/tmp/setouchi-verify/node_modules node tools/verify-staged-background.js */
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
  const page = await (await browser.newContext(
    { viewport: { width: 900, height: 980 } })).newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  const bad = [];
  page.on("response", (r) => { if (r.status() >= 400) bad.push(r.url()); });

  const game = () => page.evaluate(() => window.__gameState());
  const bgm = () => page.evaluate(() => window.__bgmState());
  const view = () => page.evaluate(() => ({
    scene: document.getElementById("scene-image").getAttribute("src"),
    place: document.getElementById("place-label").textContent,
    portraitHidden: document.getElementById("portrait-box").hidden,
    portrait: document.getElementById("portrait").getAttribute("src"),
  }));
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
  // 現在ページの全文表示まで待つ（ページ送りはしない）
  const waitPage = () => page.waitForFunction(() => {
    const s = window.__gameState();
    return !s.pendingImage && s.textShown === s.textPageFull;
  }, null, { timeout: 20000 });
  const shot = (name) => page.screenshot({ path: path.join(ROOT, "verify", name) });

  await page.goto(url);
  await page.waitForTimeout(600);
  await page.click("#start-button");
  await page.waitForTimeout(400);

  // 岡部船長とは到着後ではなく船の中で話す（ADR-0080）
  check("talk captain on ferry", await clickCmd("はなす：岡部船長"));
  await waitPage();
  let v0 = await view();
  let s0 = await game();
  check("captain talk is on ferry deck",
    s0.sceneId === "ferry" && v0.place.includes("しおかぜ") &&
    (v0.portrait || "").includes("okabe") &&
    s0.flags.includes("heard_captain"),
    JSON.stringify({ scene: s0.sceneId, place: v0.place }));
  await shot("173-captain-on-ferry.png");
  check("ferry->port", await clickCmd("潮見島に到着する"));
  s0 = await game();
  check("no captain command at port before ticket",
    !s0.commandLabels.some((label) => label.includes("岡部船長")),
    JSON.stringify(s0.commandLabels));
  check("port->minshuku", await clickCmd("民宿「みやけ」へ"));
  // 到着前の移動文・玄関先の文では和子はまだ出ず、
  // 「出迎えた」の文で出る（2026-12-29 大家先行表示の同型点検）
  await waitPage();
  v0 = await view();
  check("kazuko hidden before greeting", v0.portraitHidden, v0.portrait);
  await page.click("#text-window");
  await page.waitForTimeout(150);
  await waitPage();
  v0 = await view();
  check("kazuko visible at greeting",
    !v0.portraitHidden && (v0.portrait || "").includes("kazuko"),
    v0.portrait);
  check("talk kazuko", await clickCmd("はなす：和子"));
  check("room ticket enter", await clickCmd("澪の部屋"));
  check("room ticket drawer", await clickCmd("机の引き出し"));
  check("room ticket", await clickCmd("引き出しの奥"));
  check("room ticket return", await clickCmd("居間へ戻る"));
  await waitPage();
  // 澪の部屋から居間へ戻ったら、澪の部屋ではなく居間の絵・場所表示になる
  let v = await view();
  check("living room background after return",
    (v.scene || "").includes("minshuku_living.png"), v.scene);
  check("place is living room after return",
    v.place.includes("居間"), v.place);
  await shot("156-minshuku-living-return.png");
  // 半券発見後は港で船長に追加で聞ける（従来の追加会話を維持）
  check("living->port for captain", await clickCmd("港へ戻る"));
  check("talk captain after ticket", await clickCmd("はなす：岡部船長"));
  await waitPage();
  s0 = await game();
  check("captain ticket follow-up at port",
    s0.sceneId === "port" && s0.textFull.includes("見間違えたりせん"),
    s0.textFull.slice(-60));
  check("port->minshuku again", await clickCmd("民宿「みやけ」へ"));
  check("show ticket", await clickCmd("和子にフェリー"));
  await waitPage();

  // 会話の冒頭: 民宿みやけ居間背景＋和子表示、場所ラベルも居間
  v = await view();
  let s = await game();
  check("minshuku background during talk",
    (v.scene || "").includes("minshuku_living.png"), v.scene);
  check("kazuko visible during talk",
    !v.portraitHidden && (v.portrait || "").includes("kazuko"), v.portrait);
  // 「和子の目に、涙が浮かんだ」場面は涙の表情（2026-12-26 安田指摘）
  check("kazuko teary expression on ticket",
    (v.portrait || "").includes("kazuko/teary.png"), v.portrait);
  await shot("163-kazuko-teary.png");
  check("place is minshuku", v.place.includes("居間"), v.place);
  check("speaker kazuko", s.speaker === "kazuko", s.speaker);
  check("bgm still explore", (await bgm()).desired === "explore");
  await shot("31-staged-minshuku.png");

  // セーブして、切替前ページの復元も後で確認する
  await openGear(page); await page.click("#save-button");
  await page.waitForTimeout(200);

  // 推理に正答すると成功文（窓の外→夕景）へ進む（2階層UI、ADR-0050）
  check("answer deduction ch1", await clickCmd("出ていない"));
  await waitPage();

  // ページを送り、「窓の外」のページに着くまでは民宿のままであること
  let sawWindowPage = false;
  for (let i = 0; i < 10 && !sawWindowPage; i += 1) {
    s = await game();
    if (s.textPageFull.includes("窓の外")) { sawWindowPage = true; break; }
    v = await view();
    check(`minshuku kept before window page ${i}`,
      (v.scene || "").includes("minshuku_living.png"), v.scene);
    if (!s.hasNextPage) break;
    await page.click("#text-window");
    await page.waitForTimeout(150);
    await waitPage();
  }
  check("reached window page", sawWindowPage);

  // 「篠原は窓の外を見た。」のページ: 夕日の海＋人物なし＋夕景ラベル＋ending曲
  v = await view();
  s = await game();
  check("sunset background at window page",
    (v.scene || "").includes("sunset.png"), v.scene);
  check("portrait hidden at window page", v.portraitHidden);
  check("place is sunset", v.place.includes("夕景"), v.place);
  check("speaker cleared", s.speaker === null, String(s.speaker));
  check("bgm ending at window page", (await bgm()).desired === "ending");
  await shot("32-staged-sunset.png");

  // 最後まで送ると第1章終了文に到達し、背景は夕景のまま
  for (let i = 0; i < 10; i += 1) {
    s = await game();
    if (!s.hasNextPage) break;
    await page.click("#text-window");
    await page.waitForTimeout(150);
    await waitPage();
  }
  s = await game();
  v = await view();
  check("at chapter1_end", s.sceneId === "chapter1_end", s.sceneId);
  check("sunset kept at chapter end", (v.scene || "").includes("sunset.png"));

  // ロードで切替前の民宿背景＋和子表示に戻る
  await openGear(page); await page.click("#load-button");
  await page.waitForTimeout(400);
  await waitPage();
  v = await view();
  check("load restores minshuku", (v.scene || "").includes("minshuku_living.png"), v.scene);
  check("load restores kazuko", !v.portraitHidden &&
    (v.portrait || "").includes("kazuko"), v.portrait);
  check("load restores place", v.place.includes("民宿"), v.place);
  // ロード後は推理の選択からやり直して第1章終了へ進む
  check("answer deduction ch1 after load", await clickCmd("出ていない"));
  await waitPage();

  // ---- 第2章: 移動の地の文は道中（フェリー）、到着で鉄浜島・港へ ----
  const pageToEnd = async () => {
    for (let i = 0; i < 15; i += 1) {
      s = await game();
      if (!s.hasNextPage) break;
      await page.click("#text-window");
      await page.waitForTimeout(150);
      await waitPage();
    }
  };
  const pageUntil = async (part) => {
    for (let i = 0; i < 15; i += 1) {
      s = await game();
      if (s.textPageFull.includes(part)) return true;
      if (!s.hasNextPage) return false;
      await page.click("#text-window");
      await page.waitForTimeout(150);
      await waitPage();
    }
    return false;
  };

  await pageToEnd();
  check("go tetsuhama", await clickCmd("鉄浜島へ（第2章へ）"));
  await waitPage();
  v = await view();
  // 鉄浜島へ向かう風景は別アングルの ferry_tetsuhama（ADR-0040）
  check("ferry background during crossing",
    (v.scene || "").includes("ferry_tetsuhama.png"), v.scene);
  check("reached tetsuhama intro", await pageUntil("造船所の島だ"));
  v = await view();
  check("tetsuhama port background on arrival",
    (v.scene || "").includes("tetsuhama_port.png"), v.scene);
  check("place is tetsuhama port", v.place.includes("鉄浜島・港"), v.place);

  check("go dock", await clickCmd("鉄浜造船所へ"));
  await waitPage();
  await pageToEnd();
  v = await view();
  check("dock background", (v.scene || "").includes("dock.png"), v.scene);
  check("talk kubota", await clickCmd("はなす：久保田"));

  // ドック→下宿: 出発の地の文はドック、到着で下宿へ
  check("go takuya room", await clickCmd("拓也の下宿へ"));
  await waitPage();
  v = await view();
  check("dock kept while leaving", (v.scene || "").includes("dock.png"), v.scene);
  // 到着前の移動文では大家はまだ出ない（2026-12-29 安田指摘）
  check("landlady hidden while travelling", v.portraitHidden, v.portrait);
  check("reached lodging intro", await pageUntil("大家の老婆が出てきた"));
  v = await view();
  check("landlady visible at lodging entrance",
    !v.portraitHidden && (v.portrait || "").includes("landlady"), v.portrait);
  check("entrance background on arrival",
    (v.scene || "").includes("takuya_entrance.png"), v.scene);
  check("talk landlady at lodging", await clickCmd("はなす：大家"));
  check("go takuya room after talk", await clickCmd("拓也の部屋へ"));
  await waitPage();
  check("reached room intro", await pageUntil("拓也の部屋に入った"));
  v = await view();
  check("room background on arrival",
    (v.scene || "").includes("takuya_room.png"), v.scene);

  check("desk diary", await clickCmd("机の引き出し"));
  await waitPage();
  check("diary in drawer back", await clickCmd("引き出しの奥"));
  check("closet signature", await clickCmd("押し入れ"));
  await waitPage();

  check("signature under futon", await clickCmd("布団の下"));
  // 下宿→ドック: 出発の地の文は下宿、到着でドックへ
  check("back to dock", await clickCmd("造船所へ戻る"));
  await waitPage();
  v = await view();
  check("room kept while leaving",
    (v.scene || "").includes("takuya_room.png"), v.scene);
  await pageToEnd();
  v = await view();
  check("dock background on return", (v.scene || "").includes("dock.png"), v.scene);

  // ---- 第2章終盤: 会話中はドック＋源三、章終了の地の文で夕景へ ----
  check("show signature", await clickCmd("久保田源三に閉鎖反対署名簿の写し"));
  await waitPage();
  v = await view();
  s = await game();
  check("dock background during kubota talk",
    (v.scene || "").includes("dock.png"), v.scene);
  check("kubota visible during talk",
    !v.portraitHidden && (v.portrait || "").includes("kubota"), v.portrait);
  check("place is dock", v.place.includes("ドック"), v.place);
  check("speaker kubota", s.speaker === "kubota", s.speaker);
  check("bgm still explore at dock", (await bgm()).desired === "explore");
  await shot("33-staged-dock.png");

  await openGear(page); await page.click("#save-button");
  await page.waitForTimeout(200);

  check("answer deduction ch2", await clickCmd("補助金の帳簿の写し"));
  await waitPage();
  let sawChapterEnd = false;
  for (let i = 0; i < 15 && !sawChapterEnd; i += 1) {
    s = await game();
    if (s.textPageFull.includes("第2章「鉄浜島")) { sawChapterEnd = true; break; }
    v = await view();
    check(`dock kept before chapter end ${i}`,
      (v.scene || "").includes("dock.png"), v.scene);
    if (!s.hasNextPage) break;
    await page.click("#text-window");
    await page.waitForTimeout(150);
    await waitPage();
  }
  check("reached chapter2 end narration", sawChapterEnd);
  v = await view();
  s = await game();
  check("sunset background at chapter2 end",
    (v.scene || "").includes("sunset.png"), v.scene);
  check("portrait hidden at chapter2 end", v.portraitHidden);
  check("place is tetsuhama sunset", v.place.includes("鉄浜島・夕景"), v.place);
  check("bgm ending at chapter2 end", (await bgm()).desired === "ending");
  await shot("34-staged-ch2-sunset.png");

  await openGear(page); await page.click("#load-button");
  await page.waitForTimeout(400);
  await waitPage();
  v = await view();
  check("load restores dock", (v.scene || "").includes("dock.png"), v.scene);
  check("load restores kubota", !v.portraitHidden &&
    (v.portrait || "").includes("kubota"), v.portrait);
  check("load restores dock place", v.place.includes("ドック"), v.place);

  check("no JS errors", errors.length === 0, errors.join(" | "));
  check("no HTTP errors", bad.length === 0, bad.join(" | "));

  console.log(`\nPASS ${pass} / FAIL ${fail}`);
  await browser.close();
  server.close();
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
