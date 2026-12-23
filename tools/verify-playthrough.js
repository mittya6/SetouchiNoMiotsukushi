#!/usr/bin/env node
/* 全5章通しプレイの検証:
 * 正規ルートのコマンド（はなす／しらべる／みせる／すいり／つきつける／
 * いどう）を順に実行し、第5章終了シーンまで到達できることを確認する。
 * シナリオとエンジンの形式がずれる（例: scenario.json が新形式なのに
 * engine.js が旧版で show/ask を無視する）と、途中で進行不能になるため、
 * その回帰を検出するのが目的（2026-12-21「みせる：和子」進行不能）。
 * 実行: NODE_PATH=~/workspace/.setouchi-verify/node_modules \
 *         node tools/verify-playthrough.js */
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
  ".ogg": "audio/ogg", ".mid": "audio/midi", ".webp": "image/webp" };

let pass = 0, fail = 0;
function check(name, ok, extra) {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? " " + extra : ""}`);
  if (ok) pass += 1; else fail += 1;
}

// 正規ルート（コマンドlabelの部分一致で順に選ぶ。
// 「みせる／つきつける」の後は証拠品名、「すいり」の後は正答の選択肢）
const ROUTE = [
  // 第1章
  "潮見島に到着", "民宿「みやけ」へ", "はなす：和子", "澪の部屋",
  "机の引き出し", "引き出しの奥", "居間へ戻る",
  "みせる：和子", "半券",
  "すいり：澪は本当に", "出ていない",
  // 第2章
  "鉄浜島へ", "鉄浜造船所へ", "はなす：久保田", "拓也の下宿へ",
  "机の引き出し", "押し入れ", "造船所へ戻る",
  "みせる：久保田", "閉鎖反対署名簿の写し",
  "すいり：拓也の死", "補助金の帳簿の写し",
  // 第3章
  "神楽島へ", "屋台の店主", "神社の写真展示", "はなす：白石葵",
  "澪からの手紙", "みせる：白石葵", "澪から白石への手紙",
  "はなす：白石葵", "神楽殿の裏",
  "すいり：澪はなぜ", "見張られていて",
  // 第4章
  "蜜柑島へ", "はなす：白石葵", "境界杭", "はなす：藤堂", "海岸へ",
  "しらべる：潮見表", "すいり：砂州", "23時12分", "はなす：梶原",
  "柑橘畑へ戻る", "みせる：藤堂", "潮見表", "崩れる",
  // 第5章
  "潮見島へ", "はなす：白石葵", "祭りの人混み", "はなす：三宅澪",
  "帳簿を渡す", "はなす：藤堂",
  "つきつける：藤堂", "境界杭の写真",
  "つきつける：藤堂", "潮見表",
  "つきつける：藤堂", "帳簿の写し",
  "はなす：和子", "はなす：三宅澪",
  "すいり：この事件", "島の人の縁",
];

async function main() {
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent(req.url.split("?")[0]);
    const file = path.join(ROOT, url === "/" ? "index.html" : url);
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, {
        "Content-Type": MIME[path.extname(file)] || "application/octet-stream",
        "Cache-Control": "no-store",
      });
      res.end(data);
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch({
    executablePath: EXE,
    args: ["--autoplay-policy=no-user-gesture-required"],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  let pageErrors = 0;
  page.on("pageerror", (e) => { pageErrors += 1; console.log("PAGEERROR", e.message); });
  await page.goto(url);
  await page.waitForTimeout(500);
  await page.click("#start-button");
  await page.waitForTimeout(300);

  const state = () => page.evaluate(() => window.__gameState());
  async function drain(label) {
    const t0 = Date.now();
    while (Date.now() - t0 < 20000) {
      const s = await state();
      if (!s.messageInProgress) return true;
      await page.click("#text-window").catch(() => {});
      await page.waitForTimeout(120);
    }
    const s = await state();
    check(`メッセージが終わる（${label}）`, false,
      `scene=${s.sceneId} pendingImage=${s.pendingImage}`);
    return false;
  }
  async function clickCmd(part) {
    // アイコンUI（ADR-0047）: 展開中の対象になければ、種類の
    // アイコンを順に開いて対象を探す。手帳アイコンは押すと開いて
    // しまうので、手帳自体を探すとき以外は開かない。
    const findAndClick = async () => {
      const cmds = await page.evaluate(() =>
        [...document.querySelectorAll("#command-menu [data-command-index]")]
          .map((b) => ({
            label: b.dataset.label || b.textContent,
            disabled: b.disabled,
          })));
      const idx = cmds.findIndex((c) => c.label.includes(part) && !c.disabled);
      if (idx < 0) return false;
      await page.locator("#command-menu [data-command-index]").nth(idx).click();
      await page.waitForTimeout(200);
      return true;
    };
    if (await findAndClick()) return drain(part);
    const categories = await page.evaluate(() =>
      [...document.querySelectorAll("#command-menu .command-category")]
        .map((b) => b.dataset.category));
    for (const category of categories) {
      if (category === "notebook" &&
          !part.includes("てちょう") && !part.includes("手帳")) continue;
      await page.locator(
        `#command-menu .command-category[data-category="${category}"]`)
        .click();
      await page.waitForTimeout(50);
      if (await findAndClick()) return drain(part);
    }
    const labels = await page.evaluate(() =>
      window.__gameState().commandLabels);
    check(`コマンドが選べる（${part}）`, false, JSON.stringify(labels));
    return false;
  }

  let ok = await drain("開始");
  for (const part of ROUTE) {
    if (!ok) break;
    ok = await clickCmd(part);
  }
  const s = await state();
  check("第5章終了シーンに到達", s.sceneId === "chapter5_end", s.sceneId);
  check("推理6問すべて解決",
    ["deduce_ch1", "deduce_ch2", "deduce_ch3", "deduce_tide",
     "deduce_ch4", "deduce_ch5"].every((id) => s.flags.includes(id)),
    s.flags.filter((f) => f.startsWith("deduce")).join(","));
  check("JSエラーなし", pageErrors === 0);

  await browser.close();
  server.close();
  console.log(`\n${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
