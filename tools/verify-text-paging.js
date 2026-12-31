#!/usr/bin/env node
/* テキスト固定高さ＋ページ送り（ADR-0013）の検証:
 * - 文章量によらずテキスト枠の高さとコマンドUIの位置が一定
 * - 長文がページ分割され、▼表示→クリックで次ページへ進む
 * - タイプライター表示中クリックはそのページの全文表示、次クリックで次ページ
 * - 画面のどこをクリックしても進む（ADR-0076）。ギア／パネル表示中と
 *   パネル背景クリックでは進まない
 * - Enter／スペースでもページ送りできる
 * - メッセージが続く間（▼あり・タイプライター中）はコマンドを選択できず、
 *   最後のページを表示し終えると選択できる（ADR-0015）
 * - バックログには全文が残り、セーブ／ロードでページ位置も復元される
 * - スマホ幅でも固定高さで崩れない
 * 実行: NODE_PATH=/tmp/setouchi-verify/node_modules node tools/verify-text-paging.js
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
  const context = await browser.newContext({ viewport: { width: 900, height: 980 } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  const bad = [];
  page.on("response", (r) => { if (r.status() >= 400) bad.push(r.url()); });

  const game = () => page.evaluate(() => window.__gameState());
  const layout = () => page.evaluate(() => {
    const text = document.getElementById("text-window").getBoundingClientRect();
    const menu = document.getElementById("command-menu").getBoundingClientRect();
    const body = document.getElementById("text-body");
    return {
      textHeight: Math.round(text.height),
      textBottom: Math.round(text.bottom),
      menuY: Math.round(menu.y),
      bodyScrollH: body.scrollHeight,
      bodyClientH: body.clientHeight,
    };
  });
  const clickCmd = async (labelPart) => {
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
  // コマンドボタン（もちもの含む）とシステムメニューの有効状態
  const commandsState = () => page.evaluate(() => {
    const btns = [...document.querySelectorAll("#command-menu button")];
    const cs = btns.length ? getComputedStyle(btns[0]) : null;
    return {
      total: btns.length,
      disabled: btns.filter((b) => b.disabled).length,
      hasItems: window.__gameState().commandLabels.includes("てちょう"),
      itemsDisabled: btns.some((b) =>
        b.dataset.category === "notebook" && b.disabled),
      menuClass: document.getElementById("command-menu")
        .classList.contains("commands-disabled"),
      opacity: cs ? Number(cs.opacity) : null,
      cursor: cs ? cs.cursor : null,
      systemEnabled: ["backlog-button", "save-button", "load-button",
        "settings-button"].every((id) =>
        !document.getElementById(id).disabled),
    };
  });

  // テキスト速度「一瞬」で開始し、ページ分割そのものを観測する。
  // 設定はIndexedDB保存（ADR-0030）なので、一度開いてDBを作り、
  // 設定を書き込んでからリロードする
  await page.goto(url);
  await page.waitForTimeout(500);
  await page.evaluate(() => new Promise((resolve, reject) => {
    const req = indexedDB.open("setouchi-miotsukushi", 1);
    req.onsuccess = () => {
      const tx = req.result.transaction("kv", "readwrite");
      tx.objectStore("kv").put(
        JSON.stringify({ textSpeed: 0 }), "setouchi-miotsukushi-settings");
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    };
    req.onerror = () => reject(req.error);
  }));
  await page.reload();
  await page.waitForTimeout(500);
  await page.click("#start-button");
  // 時代表示（ADR-0093）が終わってから測る
  await page.waitForFunction(() => !window.__gameState().eraCardVisible,
    null, { timeout: 10000 });
  await page.waitForTimeout(300);

  // 短文（導入文）での枠の高さ・コマンド位置
  const shortLayout = await layout();
  let s = await game();
  check("導入文は1ページで▼なし",
    s.pageCount === 1 && !s.hasNextPage && !s.pageIndicatorVisible,
    JSON.stringify({ pages: s.pageCount }));
  let cmdState = await commandsState();
  check("メッセージ終了後はコマンドが有効",
    s.commandsEnabled && cmdState.disabled === 0 && !cmdState.menuClass,
    JSON.stringify(cmdState));

  // 長文（和子からの手紙）はページ分割される
  check("手紙コマンド", await clickCmd("和子からの手紙"));
  s = await game();
  const longLayout = await layout();
  check("長文が複数ページに分割される",
    s.pageCount >= 2 && s.pageIndex === 0 && s.hasNextPage,
    JSON.stringify({ pages: s.pageCount, shown: s.textShown.length,
      full: s.textFull.length }));
  check("続きがあるとき▼が表示される", s.pageIndicatorVisible === true);
  // ADR-0015: ページ送りが残っている間はコマンド（もちもの含む）選択不可。
  // システムメニューは途中でも使える
  cmdState = await commandsState();
  check("ページ送り中は全コマンド無効（もちもの含む）・見た目も薄い",
    !s.commandsEnabled && s.messageInProgress &&
    cmdState.total > 0 && cmdState.disabled === cmdState.total &&
    cmdState.hasItems && cmdState.itemsDisabled && cmdState.menuClass &&
    cmdState.opacity < 1 && cmdState.cursor === "not-allowed" &&
    cmdState.systemEnabled,
    JSON.stringify(cmdState));
  // 画面のどこをクリックしても次へ進む（ADR-0076）。
  // ただしギアボタン・パネル表示中・テキスト選択では進まない
  const beforeBlocked = await game();
  const pageTexts = [s.textShown];
  await page.click("#gear-button");
  await page.waitForTimeout(200);
  s = await game();
  check("ページ送り中にギアボタンを押しても進まず、パネルが開く",
    s.pageIndex === beforeBlocked.pageIndex &&
    await page.locator("#gear-panel").isVisible(),
    JSON.stringify({ page: s.pageIndex }));
  await page.click("#backlog-button");
  await page.waitForTimeout(250);
  s = await game();
  check("ページ送り中にログを開いても進まない",
    s.pageIndex === beforeBlocked.pageIndex &&
    await page.locator("#panel-overlay").isVisible(),
    JSON.stringify({ page: s.pageIndex }));
  await page.click("#panel-body");
  await page.waitForTimeout(150);
  s = await game();
  check("パネル表示中はパネル内クリックで進まない",
    s.pageIndex === beforeBlocked.pageIndex &&
    await page.locator("#panel-overlay").isVisible(),
    JSON.stringify({ page: s.pageIndex }));
  await page.mouse.click(10, 10); // パネル外（オーバーレイ）で閉じる
  await page.waitForTimeout(200);
  s = await game();
  check("パネル背景クリックは閉じるだけで進まない",
    s.pageIndex === beforeBlocked.pageIndex &&
    !(await page.locator("#panel-overlay").isVisible()),
    JSON.stringify({ page: s.pageIndex }));
  // 矢印キーでも選択が動かない
  await page.evaluate(() => document.getElementById("text-window").focus());
  await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(150);
  s = await game();
  check("ページ送り中は矢印キーで選択が動かない",
    s.selected === beforeBlocked.selected,
    JSON.stringify({ selected: s.selected }));
  check("枠の高さとコマンド位置が文章量で変わらない",
    longLayout.textHeight === shortLayout.textHeight &&
    longLayout.menuY === shortLayout.menuY,
    JSON.stringify({ shortLayout, longLayout }));
  check("ページ本文が枠からはみ出さない",
    longLayout.bodyScrollH <= longLayout.bodyClientH + 1,
    JSON.stringify(longLayout));
  await page.screenshot({ path: path.join(ROOT, "verify/29-text-paging.png") });
  await page.screenshot({
    path: path.join(ROOT, "verify/168-click-anywhere-advance.png") });
  // 情景（文章部以外）クリックで次ページへ。コマンドは実行されない
  await page.click("#scene-view");
  await page.waitForTimeout(200);
  s = await game();
  pageTexts.push(s.textShown);
  check("情景クリックで次ページへ進み、コマンドは実行されない",
    s.pageIndex === beforeBlocked.pageIndex + 1 &&
    s.sceneId === beforeBlocked.sceneId &&
    s.backlogLength === beforeBlocked.backlogLength &&
    s.textFull === beforeBlocked.textFull &&
    s.commandCategory === null && s.selected === -1,
    JSON.stringify({ scene: s.sceneId, page: s.pageIndex,
      category: s.commandCategory, selected: s.selected }));

  // クリックで次ページへ。ページを連結すると全文になる（改行除く）
  while ((await game()).hasNextPage) {
    await page.click("#text-window");
    await page.waitForTimeout(150);
    pageTexts.push((await game()).textShown);
  }
  s = await game();
  const joined = pageTexts.join("").replace(/\n/g, "");
  // 手紙は初回1枚画へ切り替わる「調べる」なので、最終ページでも
  // 文章送りアイコン（▼）が残り、最後のクリックで元の画へ戻る
  // （ADR-0090）
  check("クリックで最後のページまで進み、切り替え画では▼が残る",
    !s.hasNextPage && s.pageIndicatorVisible &&
    s.pageIndex === s.pageCount - 1 &&
    s.examineReturnPending &&
    s.examineReturnPending.kind === "image",
    JSON.stringify({ index: s.pageIndex, pages: s.pageCount,
      pending: s.examineReturnPending }));
  await page.click("#text-window");
  await page.waitForTimeout(200);
  s = await game();
  check("最後のクリックで元の画へ戻り▼が消える",
    !s.pageIndicatorVisible && s.examineReturnPending === null &&
    s.displayedSceneSrc === "img/scene/ferry.png?v=20261229f",
    JSON.stringify({ displayed: s.displayedSceneSrc,
      pending: s.examineReturnPending }));
  cmdState = await commandsState();
  check("最後のページを表示し終えるとコマンドが有効になる",
    s.commandsEnabled && !s.messageInProgress &&
    cmdState.disabled === 0 && !cmdState.menuClass,
    JSON.stringify(cmdState));
  check("全ページを連結すると全文になる",
    joined === s.textFull.replace(/\n/g, ""),
    `${joined.length}/${s.textFull.replace(/\n/g, "").length}`);
  const endLayout = await layout();
  check("ページ送り後も枠の高さ・コマンド位置が一定",
    endLayout.textHeight === shortLayout.textHeight &&
    endLayout.menuY === shortLayout.menuY,
    JSON.stringify(endLayout));

  // バックログには全文が残る
  await openGear(page); await page.click("#backlog-button");
  await page.waitForTimeout(250);
  const backlogText = await page.locator("#panel-body").textContent();
  check("バックログに手紙の全文が残る",
    backlogText.includes("手紙には、こう書かれていた。") &&
    backlogText.includes("娘の澪（みお）が帰省中に姿を消しました") &&
    backlogText.includes("（家出か、事件か。島に着けば分かる）"),
    backlogText.slice(0, 100));
  await page.click("#panel-close");

  // セーブ／ロードでページ位置も復元される（現在は手紙の最終ページ）
  const savedPage = s.pageIndex;
  await openGear(page); await page.click("#save-button");
  await page.waitForTimeout(200);
  check("別のコマンドへ移動", await clickCmd("海と島々"));
  await openGear(page); await page.click("#load-button");
  await page.waitForTimeout(300);
  s = await game();
  check("ロードでページ位置も復元される",
    s.pageIndex === savedPage && s.textShown === s.textPageFull &&
    s.textFull.includes("手紙には"),
    JSON.stringify({ index: s.pageIndex, savedPage }));

  // タイプライター: 表示中クリック=そのページ全文、次クリック=次ページ
  check("手紙を読み直す", await clickCmd("和子からの手紙"));
  await openGear(page); await page.click("#settings-button");
  await page.waitForTimeout(200);
  await page.selectOption("#settings-text-speed", "60"); // ゆっくり
  await page.click("#panel-close");
  await page.waitForTimeout(300);
  s = await game();
  check("ゆっくり設定で1ページ目が表示途中",
    s.pageIndex === 0 && s.textShown.length > 0 &&
    s.textShown.length < s.textPageFull.length && !s.pageIndicatorVisible,
    `${s.textShown.length}/${s.textPageFull.length}`);
  cmdState = await commandsState();
  check("タイプライター表示中はコマンド無効",
    !s.commandsEnabled && cmdState.disabled === cmdState.total,
    JSON.stringify(cmdState));
  await page.click("#scene-view");
  await page.waitForTimeout(150);
  s = await game();
  check("表示中に情景クリックでそのページの全文表示（まだ1ページ目）",
    s.pageIndex === 0 && s.textShown === s.textPageFull &&
    s.pageIndicatorVisible,
    JSON.stringify({ index: s.pageIndex }));
  cmdState = await commandsState();
  check("全文表示後も次ページがあればコマンド無効",
    !s.commandsEnabled && cmdState.disabled === cmdState.total,
    JSON.stringify(cmdState));
  // 無効化されたコマンドアイコン上でも進む（コマンドは実行されない）
  await page.locator(
    '#command-menu .command-category[data-category="search"]')
    .click({ force: true });
  await page.waitForTimeout(150);
  s = await game();
  check("全文表示後に無効アイコンクリックで次ページへ",
    s.pageIndex === 1 && s.commandCategory === null && s.selected === -1,
    JSON.stringify({ index: s.pageIndex,
      category: s.commandCategory, selected: s.selected }));
  cmdState = await commandsState();
  check("最後のページの表示途中はコマンド無効",
    !s.hasNextPage && s.textShown.length < s.textPageFull.length &&
    !s.commandsEnabled && cmdState.disabled === cmdState.total,
    JSON.stringify({ shown: s.textShown.length, full: s.textPageFull.length }));

  // Enter／スペースでも送れる（表示途中→全文、全文→次ページ or 終了）
  await page.evaluate(() => document.getElementById("text-window").focus());
  await page.keyboard.press(" ");
  await page.waitForTimeout(150);
  s = await game();
  check("スペースで現在ページの全文表示",
    s.textShown === s.textPageFull,
    `${s.textShown.length}/${s.textPageFull.length}`);
  if (s.hasNextPage) {
    await page.keyboard.press("Enter");
    await page.waitForTimeout(150);
    s = await game();
    check("Enterで次ページへ", s.pageIndex === 2,
      JSON.stringify({ index: s.pageIndex }));
  }

  // 最後のページを表示し終えると有効になって実行できる
  s = await game();
  cmdState = await commandsState();
  check("最後のページを表示し終えるとコマンド有効",
    s.commandsEnabled && cmdState.disabled === 0,
    JSON.stringify(cmdState));
  check("有効になったコマンドを実行できる",
    await clickCmd("海と島々"));

  // スマホ幅: 固定高さ・ページ分割・横スクロールなし
  const mobile = await context.newPage();
  await mobile.setViewportSize({ width: 390, height: 844 });
  await mobile.goto(url);
  await mobile.waitForTimeout(500);
  await mobile.click("#start-button");
  await mobile.waitForTimeout(300);
  await mobile.click("#text-window"); // タイプライターを全文表示にして▼を出す
  await mobile.waitForTimeout(200);
  const mLayout1 = await mobile.evaluate(() => {
    const text = document.getElementById("text-window").getBoundingClientRect();
    const menu = document.getElementById("command-menu").getBoundingClientRect();
    return {
      textHeight: Math.round(text.height), menuY: Math.round(menu.y),
      scrollW: document.documentElement.scrollWidth,
      innerW: window.innerWidth,
      state: window.__gameState(),
    };
  });
  // ADR-0093で冒頭の「1984年秋。」を時代表示へ移した分、
  // 導入文はスマホ幅でも1ページに収まる
  check("スマホ幅でも導入文が1ページに収まり▼なし",
    mLayout1.state.pageCount === 1 &&
    !mLayout1.state.pageIndicatorVisible,
    JSON.stringify({ pages: mLayout1.state.pageCount }));
  await mobile.click("#text-window");
  await mobile.waitForTimeout(200);
  const mLayout2 = await mobile.evaluate(() => {
    const text = document.getElementById("text-window").getBoundingClientRect();
    const menu = document.getElementById("command-menu").getBoundingClientRect();
    const body = document.getElementById("text-body");
    return {
      textHeight: Math.round(text.height), menuY: Math.round(menu.y),
      bodyScrollH: body.scrollHeight, bodyClientH: body.clientHeight,
      state: window.__gameState(),
    };
  });
  check("スマホ幅でも枠の高さ・コマンド位置が一定",
    mLayout2.textHeight === mLayout1.textHeight &&
    mLayout2.menuY === mLayout1.menuY &&
    mLayout1.scrollW <= mLayout1.innerW,
    JSON.stringify({ mLayout1: { h: mLayout1.textHeight, y: mLayout1.menuY },
      mLayout2: { h: mLayout2.textHeight, y: mLayout2.menuY } }));
  check("スマホ幅でもページ本文が枠からはみ出さない",
    mLayout2.bodyScrollH <= mLayout2.bodyClientH + 1,
    JSON.stringify(mLayout2));
  await mobile.screenshot({
    path: path.join(ROOT, "verify/30-text-paging-mobile.png") });

  check("JSエラーなし", errors.length === 0, errors.join(" | "));
  check("HTTPエラーなし", bad.length === 0, bad.join(" | "));

  await browser.close();
  server.close();
  console.log(`\nPASS ${pass} / FAIL ${fail}`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
