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
// みせる／つきつけるは「人物に証拠品」、推理は選択肢を直接選ぶ
// 2階層UI（ADR-0050）
const ROUTE = [
  // 第1章
  "はなす：岡部船長", "潮見島に到着", "民宿「みやけ」へ", "はなす：和子", "澪の部屋",
  "机の引き出し", "引き出しの奥", "居間へ戻る",
  "和子にフェリー", "出ていない",
  // 第2章
  "鉄浜島へ", "鉄浜造船所へ", "はなす：久保田", "拓也の下宿へ",
  "はなす：大家", "拓也の部屋へ",
  "机の引き出し", "引き出しの奥", "押し入れ", "布団の下", "造船所へ戻る",
  "久保田源三に閉鎖反対署名簿の写し", "補助金の帳簿の写し",
  // 第3章
  "神楽島へ", "屋台の店主", "神社の写真展示", "はなす：白石葵",
  "澪からの手紙", "白石葵に澪から白石への手紙",
  "はなす：白石葵", "神楽殿の裏",
  "見張られていて",
  // 第4章（潮見表を証明前に藤堂へ見せる寄り道込み。既読✓が付いても
  // 証明後は「新」に戻り、柑橘畑に推理アイコンも出ること。ADR-0053）
  "蜜柑島へ", "はなす：白石葵", "境界杭", "はなす：藤堂", "海岸へ",
  "しらべる：潮見表", "柑橘畑へ戻る", "藤堂誠一に潮見表", "海岸へ",
  "23時12分", "はなす：梶原",
  "柑橘畑へ戻る", "藤堂誠一に潮見表", "崩れる",
  // 第5章
  "潮見島へ", "はなす：白石葵", "祭りの人混み", "はなす：三宅澪",
  "帳簿を渡す", "はなす：藤堂",
  "藤堂誠一に境界杭の写真",
  "藤堂誠一に潮見表",
  "藤堂誠一に帳簿の写し",
  "はなす：和子", "はなす：三宅澪",
  "島の人の縁",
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
  let showTideCount = 0;
  for (const part of ROUTE) {
    if (!ok) break;
    if (part === "藤堂誠一に潮見表") {
      showTideCount += 1;
      if (showTideCount === 2) {
        // 証明後・柑橘畑：推理アイコンが出ていて、先に見せて既読に
        // なった潮見表が✓でなく「新」で再実行を促すこと（ADR-0053）
        const cats = await page.evaluate(() =>
          [...document.querySelectorAll("#command-menu .command-category")]
            .map((b) => b.dataset.category));
        check("第4章・証明後に柑橘畑で推理アイコンが出る",
          cats.includes("deduce"), cats.join(","));
        await page.locator(
          '#command-menu .command-category[data-category="show"]').click();
        await page.waitForTimeout(100);
        const tide = await page.evaluate(() => {
          const btn = [...document.querySelectorAll(
            "#command-menu [data-command-index]")]
            .find((b) => (b.dataset.label || "").includes("藤堂誠一に潮見表"));
          return btn ? { cls: btn.className, text: btn.textContent } : null;
        });
        check("先に見せた潮見表が証明後は「新」になる",
          !!tide && tide.cls.includes("fresh") &&
            !tide.cls.includes("visited") && tide.text.includes("新"),
          JSON.stringify(tide));
      }
    }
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
