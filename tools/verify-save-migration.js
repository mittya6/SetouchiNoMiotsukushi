#!/usr/bin/env node
/* セーブのシナリオ版数移行の検証:
 * 版数なし（旧形式）のセーブを IndexedDB に仕込み、ロード時に
 * 本文・背景・場所が現在のシナリオ定義から取り直されること、
 * 推理／みせる途中のセーブでも壊れないこと、移行後に新しい版数で
 * 書き戻されることを確認する。
 * 実行: NODE_PATH=~/workspace/.setouchi-verify/node_modules \
 *         node tools/verify-save-migration.js */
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
const scenario = JSON.parse(
  fs.readFileSync(path.join(ROOT, "data/scenario.json"), "utf8"));

let pass = 0, fail = 0;
function check(name, ok, extra) {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? " " + extra : ""}`);
  if (ok) pass += 1; else fail += 1;
}
const clone = (v) => JSON.parse(JSON.stringify(v));
const lineText = (l) => (l && typeof l === "object" ? l.text || "" : l || "");
const linesText = (lines) => (lines || []).map(lineText).join("\n");

function baseSave(overrides) {
  return {
    version: 1,
    // scenarioVersion なし＝旧形式セーブ
    savedAt: "2026-12-22T00:00:00.000Z",
    sceneId: "dock",
    place: "旧い場所",
    chapter: "旧い章",
    flags: [],
    items: [],
    backlog: [{ head: "", text: "旧いログ" }],
    visited: {},
    currentLines: [],
    sceneImageRestore: null,
    currentSpeaker: null,
    currentExpression: null,
    pageIndex: 0,
    bgm: "explore",
    visitedScenes: ["dock"],
    ambience: null,
    seenCommands: {},
    freshCommands: {},
    notebookUnread: false,
    displayedScene: "img/scene/sunset.png?v=old",
    placeText: "旧い場所表示",
    asking: null,
    showing: null,
    firstAnswers: {},
    ...overrides,
  };
}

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
  const context = await browser.newContext(
    { viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  let pageErrors = 0;
  page.on("pageerror", (e) => {
    pageErrors += 1;
    console.log("PAGEERROR", e.message);
  });
  await page.goto(url);
  await page.waitForTimeout(500);
  await page.click("#start-button");
  await page.waitForTimeout(300);

  const state = (p) => (p || page).evaluate(() => window.__gameState());
  const dump = (p) => (p || page).evaluate(() => window.__idbDump());
  async function inject(p, key, value) {
    await p.evaluate(async ([k, v]) => {
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open("setouchi-miotsukushi", 1);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      await new Promise((resolve, reject) => {
        const tx = db.transaction("kv", "readwrite");
        tx.objectStore("kv").put(v, k);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    }, [key, typeof value === "string" ? value : JSON.stringify(value)]);
  }
  async function waitSettled(p) {
    const t0 = Date.now();
    while (Date.now() - t0 < 10000) {
      const s = await state(p);
      if (!s.pendingImage) return s;
      await p.waitForTimeout(100);
    }
    return state(p);
  }
  async function drain(p, label) {
    const t0 = Date.now();
    while (Date.now() - t0 < 20000) {
      const s = await state(p);
      if (!s.messageInProgress) return true;
      await p.click("#text-window").catch(() => {});
      await p.waitForTimeout(120);
    }
    check(`メッセージが終わる（${label}）`, false);
    return false;
  }
  async function loadManual(p) {
    await p.evaluate(() =>
      document.getElementById("load-button").click());
    await p.waitForTimeout(300);
    return waitSettled(p);
  }
  async function clickCmd(p, part) {
    // アイコンUI（ADR-0047）: 展開中の対象になければ、種類の
    // アイコンを順に開いて対象を探す。手帳アイコンは押すと開いて
    // しまうので、手帳自体を探すとき以外は開かない。
    const findAndClick = async () => {
      const cmds = await p.evaluate(() =>
        [...document.querySelectorAll("#command-menu [data-command-index]")]
          .map((b) => ({
            label: b.dataset.label || b.textContent,
            disabled: b.disabled,
          })));
      const idx = cmds.findIndex((c) => c.label.includes(part) && !c.disabled);
      if (idx < 0) return false;
      await p.locator("#command-menu [data-command-index]").nth(idx).click();
      await p.waitForTimeout(200);
      return true;
    };
    if (await findAndClick()) return drain(p, part);
    const categories = await p.evaluate(() =>
      [...document.querySelectorAll("#command-menu .command-category")]
        .map((b) => b.dataset.category));
    for (const category of categories) {
      if (category === "notebook" &&
          !part.includes("てちょう") && !part.includes("手帳")) continue;
      await p.locator(
        `#command-menu .command-category[data-category="${category}"]`)
        .click();
      await p.waitForTimeout(50);
      if (await findAndClick()) return drain(p, part);
    }
    const labels = await p.evaluate(() =>
      window.__gameState().commandLabels);
    check(`コマンドが選べる（${part}）`, false, JSON.stringify(labels));
    return false;
  }

  const version = (await state()).scenarioVersion;
  check("シナリオ版数が計算される", /^sha256:[0-9a-f]{32}$/.test(version || ""),
    version);

  // 1. 第2章冒頭（背景の演出指定あり）の旧セーブ
  const port = scenario.scenes.tetsuhama_port;
  const oldPortLines = clone(port.lines);
  oldPortLines[0] = {
    ...oldPortLines[0],
    image: "img/scene/sunset.png?v=old",
    place: "旧い港",
    text: oldPortLines[0].text.replace("造船所の島だ", "造船所の島である"),
  };
  await inject(page, "setouchi-miotsukushi-save", baseSave({
    sceneId: "tetsuhama_port",
    currentLines: oldPortLines,
    sceneImageRestore: { image: "img/scene/sunset.png?v=old" },
    pageIndex: 999,
    items: ["ticket"],
    visitedScenes: ["tetsuhama_port"],
  }));
  let s = await loadManual(page);
  check("旧セーブの本文が最新定義になる",
    s.textFull === linesText(port.lines), s.textFull.split("\n")[0]);
  check("旧セーブの背景が最新定義になる",
    s.displayedSceneSrc === port.lines[0].image, s.displayedSceneSrc);
  check("旧セーブの場所表示が最新定義になる",
    s.placeText === port.lines[0].place, s.placeText);
  check("ページ位置が最終ページに丸められる",
    s.pageIndex === s.pageCount - 1, `${s.pageIndex}/${s.pageCount}`);
  check("1枚画の戻し先が最新定義になる",
    s.sceneImageRestore === port.image, s.sceneImageRestore);
  check("進行状態（証拠品）が引き継がれる",
    s.items.includes("ticket"), s.items.join(","));
  let saved = JSON.parse((await dump()).save);
  check("移行後に新しい版数で書き戻される",
    saved.scenarioVersion === version, saved.scenarioVersion);
  check("書き戻しで savedAt が変わらない",
    saved.savedAt === "2026-12-22T00:00:00.000Z", saved.savedAt);
  check("書き戻された本文に旧い背景が残らない",
    !JSON.stringify(saved.currentLines).includes("?v=old"));
  await page.screenshot(
    { path: path.join(ROOT, "verify/67-save-migration-ch2.png") });
  s = await loadManual(page);
  check("移行済みセーブの再ロードも正常",
    s.sceneId === "tetsuhama_port" &&
    s.displayedSceneSrc === port.lines[0].image);

  // 2. コマンド本文の旧セーブ（シーン導入文に戻らない）
  const dock = scenario.scenes.dock;
  const talk = dock.commands.find((c) => c.label === "はなす：久保田源三");
  const oldTalkLines = clone(talk.lines);
  oldTalkLines[0] = oldTalkLines[0].replace("刑事か", "刑事さんか");
  await inject(page, "setouchi-miotsukushi-save", baseSave({
    sceneId: "dock",
    currentLines: oldTalkLines,
    currentSpeaker: "kubota",
    currentExpression: "normal",
    flags: ["talked_kubota_ch2"],
  }));
  s = await loadManual(page);
  check("コマンド本文が最新定義で再構成される",
    s.textFull === linesText(talk.lines), s.textFull.split("\n")[0]);
  check("コマンド本文の背景・場所が最新定義になる",
    s.displayedSceneSrc === dock.image && s.placeText === dock.place,
    `${s.displayedSceneSrc} ${s.placeText}`);

  // 2b. 長い本文のページ位置（引き継ぎと丸め）
  const festival = scenario.scenes.shiomi_festival;
  const mioTalk = festival.commands.find((c) => c.label === "はなす：三宅澪");
  const oldMioLines = clone(mioTalk.lines);
  oldMioLines[0] = {
    ...oldMioLines[0],
    image: "img/scene/sunset.png?v=old",
    text: oldMioLines[0].text.replace("来てくださった方", "来てくれた方"),
  };
  const mioSave = (pageIndex) => baseSave({
    sceneId: "shiomi_festival",
    currentLines: oldMioLines,
    currentSpeaker: "mio",
    currentExpression: "sad",
    flags: ["spotted_mio", "met_mio"],
    items: ["ledger_copy"],
    visitedScenes: ["shiomi_festival"],
    pageIndex,
  });
  await inject(page, "setouchi-miotsukushi-save", mioSave(1));
  s = await loadManual(page);
  check("ページ位置が引き継がれる",
    s.pageCount > 1 && s.pageIndex === 1 &&
    s.textFull === linesText(mioTalk.lines),
    `${s.pageIndex}/${s.pageCount}`);
  await inject(page, "setouchi-miotsukushi-save", mioSave(999));
  s = await loadManual(page);
  check("行き過ぎたページ位置は最終ページに丸められる",
    s.pageCount > 1 && s.pageIndex === s.pageCount - 1,
    `${s.pageIndex}/${s.pageCount}`);

  // 3. 推理途中の旧セーブ
  const ded = scenario.deductions.find((d) => d.id === "deduce_ch1");
  await inject(page, "setouchi-miotsukushi-save", baseSave({
    sceneId: "minshuku",
    currentLines: ["【推理】澪は本当にフェリーに乗ったのか？（旧文）"],
    flags: ["talked_kazuko", "found_ticket", "showed_ticket"],
    items: ["letter", "ticket"],
    visitedScenes: ["minshuku"],
    asking: {
      id: "deduce_ch1",
      sceneId: "minshuku",
      label: "すいり：澪は本当に島を出たのか",
      outcome: {
        label: "すいり：澪は本当に島を出たのか",
        goto: "chapter1_end",
        successLines: ["旧い成功文"],
      },
    },
  }));
  s = await loadManual(page);
  check("推理途中の問いが最新定義になる",
    s.asking === "deduce_ch1" &&
    s.textFull.includes(`【推理】${ded.question}`) &&
    !s.textFull.includes("旧文"), s.textFull);
  await drain(page, "推理の問い");
  await clickCmd(page, "出ていない");
  s = await state();
  check("推理の正解後の本文も最新定義になる",
    s.sceneId === "chapter1_end" &&
    s.textFull.includes("篠原は窓の外を見た") &&
    !s.textFull.includes("旧い成功文"), s.sceneId);
  check("推理の解決フラグが立つ", s.flags.includes("deduce_ch1"));

  // 4. みせる途中の旧セーブ
  await inject(page, "setouchi-miotsukushi-save", baseSave({
    sceneId: "dock",
    currentLines: ["（何を見せようか）旧"],
    currentSpeaker: "kubota",
    currentExpression: "normal",
    flags: ["talked_kubota_ch2"],
    items: ["signature_copy", "diary_page", "ticket"],
    showing: { sceneId: "dock", label: "みせる：久保田源三" },
  }));
  s = await loadManual(page);
  const showCmds = await page.evaluate(() =>
    [...document.querySelectorAll("#command-menu button")]
      .map((b) => b.textContent));
  // 旧形式の「みせる途中」は、見せるを展開した2階層メニューで再開する
  // （人物×証拠品が直接並び、「やめる」の一覧にはならない。ADR-0050）
  check("みせる途中の旧セーブが2階層メニューで復元される",
    s.showing === null && s.commandCategory === "show" &&
    s.textFull === "（何を見せようか）" &&
    showCmds.some((l) => l.includes("久保田源三に閉鎖反対署名簿の写し")) &&
    !showCmds.some((l) => l.includes("やめる")),
    showCmds.join("/"));
  check("みせる選択画面は通常の表情", s.expression === "normal",
    s.expression);
  await drain(page, "みせる選択");
  await clickCmd(page, "久保田源三に閉鎖反対署名簿の写し");
  s = await state();
  check("みせるの反応が最新定義で出る",
    s.expression === "angry" &&
    s.textFull.includes("署名簿の写しが拓也の部屋に隠されていました") &&
    s.flags.includes("showed_signature"), s.expression);

  // 5. 版数が一致するセーブは移行しない（本文そのまま）
  await inject(page, "setouchi-miotsukushi-save", baseSave({
    scenarioVersion: version,
    sceneId: "dock",
    currentLines: ["カスタム本文（移行しない）"],
  }));
  s = await loadManual(page);
  check("版数一致のセーブは本文そのまま",
    s.textFull === "カスタム本文（移行しない）", s.textFull);

  // 6. つづきから（自動セーブ）と章チェックポイントの移行
  const context2 = await browser.newContext(
    { viewport: { width: 1280, height: 800 } });
  const page2 = await context2.newPage();
  page2.on("pageerror", (e) => {
    pageErrors += 1;
    console.log("PAGEERROR", e.message);
  });
  await page2.goto(url);
  await page2.waitForTimeout(500);
  await inject(page2, "setouchi-miotsukushi-save", baseSave({
    sceneId: "dock",
    currentLines: ["手動セーブ側（古い）"],
    savedAt: "2026-12-21T00:00:00.000Z",
  }));
  await inject(page2, "setouchi-miotsukushi-autosave", baseSave({
    sceneId: "tetsuhama_port",
    currentLines: oldPortLines,
    items: ["ticket"],
    visitedScenes: ["tetsuhama_port"],
    savedAt: "2026-12-22T00:00:00.000Z",
  }));
  const oldDockLines = clone(dock.lines);
  oldDockLines[0] = {
    ...oldDockLines[0],
    image: "img/scene/sunset.png?v=old",
    text: oldDockLines[0].text.replace("巨大なドック", "大きなドック"),
  };
  await inject(page2, "setouchi-miotsukushi-extras", {
    cleared: true,
    gallery: [],
    checkpoints: {
      "旧い第2章": baseSave({
        sceneId: "dock",
        chapter: "旧い第2章",
        currentLines: oldDockLines,
        backlog: [],
      }),
    },
  });
  await page2.reload();
  await page2.waitForTimeout(700);
  await page2.click("#continue-button");
  await page2.waitForTimeout(300);
  s = await waitSettled(page2);
  check("つづきからでも旧セーブが移行される",
    s.sceneId === "tetsuhama_port" &&
    s.textFull === linesText(port.lines) &&
    s.displayedSceneSrc === port.lines[0].image, s.sceneId);
  saved = JSON.parse((await dump(page2)).autosave);
  check("自動セーブ側も新しい版数で書き戻される",
    saved.scenarioVersion === version, saved.scenarioVersion);

  await drain(page2, "つづきから");
  await page2.evaluate(() =>
    document.getElementById("extras-button").click());
  await page2.waitForTimeout(300);
  // 章えらびはパネル内のボタン
  const clicked = await page2.evaluate(() => {
    const btn = [...document.querySelectorAll("#panel-body button")]
      .find((b) => b.textContent.includes("旧い第2章"));
    if (!btn) return false;
    btn.click();
    return true;
  });
  check("章えらびのボタンがある", clicked);
  await page2.waitForTimeout(300);
  s = await waitSettled(page2);
  check("章チェックポイントの旧セーブが移行される",
    s.sceneId === "dock" &&
    s.textFull === linesText(dock.lines) &&
    s.displayedSceneSrc === dock.lines[0].image,
    `${s.sceneId} ${s.displayedSceneSrc}`);
  const extras = JSON.parse((await dump(page2)).extras);
  const checkpoint = extras.checkpoints[dock.chapter] ||
    extras.checkpoints["旧い第2章"];
  check("チェックポイントも新しい版数で書き戻される",
    !!checkpoint && checkpoint.scenarioVersion === version,
    checkpoint && checkpoint.scenarioVersion);

  check("JSエラーなし", pageErrors === 0);
  await browser.close();
  server.close();
  console.log(`\n${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
