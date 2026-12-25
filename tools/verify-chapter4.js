#!/usr/bin/env node
/* 第4章「蜜柑島――干潮の砂州」の検証:
 * ローカルサーバー＋ヘッドレスChromiumで第1章→第4章→章終了まで通し操作し、
 * シーン遷移・フラグ・持ち物（境界杭の写真／潮見表）・画像表示・
 * BGM切り替え・藤堂のアリバイ崩し・詰みがないことを確認する。
 * スクリーンショットは verify/39〜42。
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
  check("ch1 show ticket", await clickCmd("半券を見せる"));
  await waitText();
  check("at chapter1_end", (await game()).sceneId === "chapter1_end");
  await checkOnlyCommand("chapter1_end only next command", "いどう：鉄浜島へ（第2章へ）");
  // 第2章を最速で抜ける
  check("goto chapter2", await clickCmd("鉄浜島へ（第2章へ）"));
  await waitText();
  check("goto dock", await clickCmd("鉄浜造船所へ"));
  await waitText();
  check("talk kubota", await clickCmd("はなす：久保田源三"));
  check("goto takuya room", await clickCmd("拓也の下宿へ"));
  await waitText();
  check("desk diary", await clickCmd("机の引き出し"));
  check("diary in drawer back", await clickCmd("引き出しの奥"));
  check("closet signature", await clickCmd("押し入れ"));
  check("signature under futon", await clickCmd("布団の下"));
  check("back to dock", await clickCmd("造船所へ戻る"));
  check("show signature to kubota", await clickCmd("署名簿を見せる"));
  await waitText();
  check("at chapter2_end", (await game()).sceneId === "chapter2_end");
  await checkOnlyCommand("chapter2_end only next command", "いどう：神楽島へ（第3章へ）");
  // 第3章へ
  check("goto chapter3", await clickCmd("神楽島へ（第3章へ）"));
  await waitText();
  let s = await game();
  check("at kagura_festival", s.sceneId === "kagura_festival", s.sceneId);
  check("festival image", (await imgSrc() || "").includes("kagura_festival"));
  check("bgm festival_day", (await bgm()).desired === "festival_day");
  check("no portrait on arrival", !s.speaker, String(s.speaker));
  await shot("35-ch3-festival.png");

  check("festival board", await clickCmd("祭りの掲示板"));
  check("talk stall owner", await clickCmd("屋台の店主"));
  s = await game();
  check("sighting flag", s.flags.includes("heard_sighting"));
  check("no portrait for stall owner", !s.speaker, String(s.speaker));

  check("photo exhibition", await clickCmd("神社の写真展示"));
  s = await game();
  check("got festival_photo", s.items.includes("festival_photo"));
  check("bgm tension on photo", (await bgm()).desired === "tension");

  check("meet aoi", await clickCmd("はなす：白石葵"));
  s = await game();
  check("met aoi flag", s.flags.includes("met_aoi"));
  check("aoi portrait shown", s.speaker === "aoi", String(s.speaker));
  check("bgm back to festival_day", (await bgm()).desired === "festival_day");
  await shot("36-ch3-aoi.png");

  check("read aoi letter", await clickCmd("澪からの手紙"));
  s = await game();
  check("got aoi_letter", s.items.includes("aoi_letter"));

  check("talk aoi about letter", await clickCmd("手紙について"));
  await waitText();
  s = await game();
  check("at kagura_shrine", s.sceneId === "kagura_shrine", s.sceneId);
  check("shrine image", (await imgSrc() || "").includes("kagura_shrine"));
  check("bgm festival_night", (await bgm()).desired === "festival_night");
  await shot("37-ch3-shrine.png");

  // 神社から祭りの通りへ戻って、また神社へ行ける（詰みなし）
  check("back to festival street", await clickCmd("祭りの通りへ戻る"));
  await waitText();
  check("back at kagura_festival", (await game()).sceneId === "kagura_festival");
  check("return to shrine", await clickCmd("手紙について"));
  await waitText();
  check("at kagura_shrine again", (await game()).sceneId === "kagura_shrine");

  check("wait with aoi", await clickCmd("はなす：白石葵"));
  s = await game();
  check("waited flag", s.flags.includes("waited_aoi"));
  check("check behind kagura stage", await clickCmd("神楽殿の裏"));
  s = await game();
  check("trace flag", s.flags.includes("found_trace"));
  check("no portrait at trace", !s.speaker, String(s.speaker));

  check("aoi about mio trace", await clickCmd("澪の足取り"));
  await waitText();
  s = await game();
  check("at chapter3_end", s.sceneId === "chapter3_end", s.sceneId);
  await checkOnlyCommand("chapter3_end only next command", "いどう：蜜柑島へ（第4章へ）");
  check("bgm ending", (await bgm()).desired === "ending");
  check("chapter3 end text", s.textFull.includes("蜜柑島"));
  check("mio alive text", s.textFull.includes("澪は生きている"));
  await shot("38-ch3-end.png");

  // 第4章へ
  check("goto chapter4", await clickCmd("蜜柑島へ（第4章へ）"));
  await waitText();
  s = await game();
  check("at mikan_orchard", s.sceneId === "mikan_orchard", s.sceneId);
  check("orchard image", (await imgSrc() || "").includes("mikan_orchard"));
  check("bgm explore", (await bgm()).desired === "explore");
  check("no portrait on arrival", !s.speaker, String(s.speaker));
  await shot("39-ch4-orchard.png");

  check("talk aoi land deal", await clickCmd("はなす：白石葵"));
  s = await game();
  check("land deal flag", s.flags.includes("heard_land_deal"));
  check("aoi portrait shown", s.speaker === "aoi", String(s.speaker));

  check("examine boundary stake", await clickCmd("境界杭"));
  s = await game();
  check("stake flag", s.flags.includes("found_stake"));
  check("got stake_photo", s.items.includes("stake_photo"));
  check("bgm tension on stake", (await bgm()).desired === "tension");
  check("no portrait at stake", !s.speaker, String(s.speaker));

  check("talk todo alibi", await clickCmd("はなす：藤堂誠一"));
  s = await game();
  check("alibi flag", s.flags.includes("heard_alibi"));
  check("todo portrait shown", s.speaker === "todo", String(s.speaker));
  check("alibi text final ferry", s.textFull.includes("最終フェリー"));
  await shot("40-ch4-todo.png");

  check("goto shore", await clickCmd("海岸へ"));
  await waitText();
  s = await game();
  check("at mikan_shore", s.sceneId === "mikan_shore", s.sceneId);
  check("sandbar image", (await imgSrc() || "").includes("mikan_sandbar"));
  await shot("41-ch4-sandbar.png");

  // 海岸から畑へ戻って、また海岸へ行ける（詰みなし）
  check("back to orchard", await clickCmd("柑橘畑へ戻る"));
  await waitText();
  check("back at mikan_orchard", (await game()).sceneId === "mikan_orchard");
  check("return to shore", await clickCmd("海岸へ"));
  await waitText();
  check("at mikan_shore again", (await game()).sceneId === "mikan_shore");

  check("examine sandbar", await clickCmd("しらべる：砂州"));
  check("read tide table", await clickCmd("潮見表"));
  s = await game();
  check("got tide_table", s.items.includes("tide_table"));
  check("tide text low tide", s.textFull.includes("干潮は"));
  check("no portrait at tide table", !s.speaker, String(s.speaker));

  check("talk kajiwara sandbar", await clickCmd("梶原船長"));
  s = await game();
  check("sandbar proof flag", s.flags.includes("sandbar_proof"));
  check("kajiwara portrait shown", s.speaker === "kajiwara", String(s.speaker));
  check("bgm tension on proof", (await bgm()).desired === "tension");

  check("back to orchard for confront", await clickCmd("柑橘畑へ戻る"));
  await waitText();
  check("confront todo", await clickCmd("アリバイについて"));
  await waitText();
  s = await game();
  check("at chapter4_end", s.sceneId === "chapter4_end", s.sceneId);
  await checkOnlyCommand("chapter4_end only next command", "いどう：潮見島へ（第5章へ）");
  check("bgm ending", (await bgm()).desired === "ending");
  check("chapter4 end text", s.textFull.includes("アリバイは崩れた"));
  check("bridge to chapter5", s.textFull.includes("潮見島――祭りの夜に"));
  await shot("42-ch4-end.png");

  // 章終了後は次章一択で、そのまま進める（詰みなし）
  check("goto chapter5 from chapter4_end", await clickCmd("潮見島へ（第5章へ）"));
  await waitText();
  check("at shiomi_festival", (await game()).sceneId === "shiomi_festival");

  check("no JS errors", errors.length === 0, errors.join(" | "));
  check("no HTTP errors", bad.length === 0, bad.join(" | "));

  console.log(`\nPASS ${pass} / FAIL ${fail}`);
  await browser.close();
  server.close();
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
