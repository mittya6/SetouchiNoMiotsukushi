"use strict";
/*
 * 瀬戸内の澪標 ADVエンジン
 * シーン・会話・コマンドは data/scenario.json に分離されている。
 * エンジンはフラグ・持ち物・シーン遷移・コマンド選択だけを担う汎用部品。
 *
 * scenario.json の形式:
 * {
 *   "startScene": "ferry",
 *   "items": { "ticket": { "name": "フェリーの半券", "desc": "..." } },
 *   "scenes": {
 *     "<sceneId>": {
 *       "chapter": "第1章...",
 *       "place": "潮見島・港",
 *       "theme": { "sky": ["#...", "#..."], "sea": ["#...", "#..."] },
 *       "image": "img/scene/port.png",  // 情景画（省略時はthemeのグラデーション）
 *       "bgm": "explore",              // 場面の曲ID（musicのキー。省略時は前の曲を継続）
 *       "speaker": "okabe",            // シーン入場時に風景の前に立つ人物
 *       "expression": "serious",       // 表情（charactersのexpressionsのキー。省略時は既定表情）
 *       "hideItemsCommand": true,      // 自動追加の「もちもの」を出さない（章終了の一択表示など）
 *       "lines": ["シーン入場時のテキスト", ...],
 *         // 行は文字列、または演出指定付きオブジェクトでもよい:
 *         // { "text": "篠原は窓の外を見た。", "image": "img/scene/sunset.png",
 *         //   "place": "潮見島・夕景", "speaker": null, "bgm": "ending" }
 *         // その行のページが表示されるタイミングで背景・場所・人物・BGMが
 *         // 切り替わる（ページはその行の直前で必ず区切られる）。
 *         // 演出指定のある行を含むテキストでは、移動先シーンの背景・場所・
 *         // BGMは最初に適用せず、演出指定が決める（最初の行にも指定を書く）。
 *       "commands": [
 *         { "label": "はなす：岡部船長", "lines": [...], "speaker": "okabe",
 *           "expression": "smile", "bgm": "tension",
 *           "setFlag": "heard_captain", "giveItem": "ticket",
 *           "goto": "port",
 *           "requiresFlag": "...", "requiresItem": "...", "hideIfFlag": "..." }
 *         // "firstTimeImage": "img/scene/xxx.png" は初回実行時だけ
 *         // その1枚画を情景に差し込み、人物表示は隠す（ADR-0036）。
 *         // 2回目以降は通常表示に戻る。初回判定は既読（visited）で、
 *         // セーブ／ロードでも保たれる
 *         // "firstTimeFurigana": { "澪": "みお" } は初回実行時だけ、
 *         // 本文で最初に出るその語に「澪（みお）」と読みを付ける
 *         // （ADR-0039）。2回目以降は通常の表記に戻る
 *         // "restart": true のコマンドは進行状態を初期化して startScene へ戻る
 *       ]
 *     }
 *   }
 * }
 *
 * システム機能（ADR-0004）:
 * - バックログ: 表示したテキストと選んだコマンドを順に記録し「ログ」で一覧表示
 * - セーブ／ロード: 進行状態を IndexedDB（1スロット）に保存・復元
 *   （ADR-0030。PLiCyのクラウドセーブ対象に合わせIndexedDBのみ）
 * - 設定: BGM音量とテキスト表示速度（タイプライター）。どちらも実際に効く
 * - 既読マーク: 一度選んだコマンドに✓と色変化。シーンごとに保持し、
 *   同じシーンに戻っても残る（調べ直しの防止）
 *
 * 人物表示（ADR-0012）:
 * - 人物は風景の前に立つ透過バストアップ。表情は characters の
 *   expressions（表情名→画像）から speaker＋expression で選ぶ
 *
 * 画像表示（ADR-0005）:
 * - 人物（全表情）・背景画像は起動時（開始オーバーレイ表示中）にプリロードする
 * - 画像が切り替わる場面では、読み込み完了→画像切替→テキスト開始の順を保証する
 * - 読み込み失敗時はテキストを止めずに進める
 *
 * テキスト表示（ADR-0013、コマンド無効化はADR-0015）:
 * - テキスト枠は4行分の固定高さ。長い文章は実測でページ分割し、
 *   本文クリック／Enter／スペースで次のページへ進む（続きは▼で示す）
 * - タイプライター表示中のクリックはそのページの全文表示、
 *   全文表示後のクリックで次ページ。バックログには全文が残る
 * - メッセージが続く間（画像待ち・タイプライター表示中・次ページあり）は
 *   下のコマンド（もちもの含む）を選択できない。最後のページを
 *   表示し終えたら有効になる。システムメニューは途中でも使える
 *
 * 文章途中の演出切替（ADR-0014）:
 * - lines の行オブジェクト {text, image, place, speaker, expression, bgm} で、
 *   その行のページ表示タイミングに背景・場所・人物・BGMを切り替える
 * - 演出指定の行の直前で必ずページを区切り、画像はプリロード対象に含める
 */

const state = {
  data: null,
  sceneId: null,
  flags: new Set(),
  items: [],
  selected: 0,
  visibleCommands: [],
  backlog: [],          // {head, text} の配列
  visited: {},          // sceneId -> Set(コマンドlabel)
  currentLines: [],     // 現在表示中（または表示予定）のテキスト
  currentSpeaker: null, // 現在の話者ID
  currentExpression: null, // 現在の表情名
  displayedPortraitSrc: null, // 実際に画面に出ている人物画像
  displayedSceneSrc: null,    // 実際に画面に出ている背景画像
  sceneImageRestore: null,    // 初回1枚画の後に戻す情景 { image }（ADR-0036）
  visitedScenes: new Set(),   // 訪れたシーン（地図の既訪表示用）
  mood: null,                 // 現在の時間帯・天気（背景演出）
  ambience: null,             // 現在の環境音ID
};

const el = {
  chapter: document.getElementById("chapter-label"),
  sky: document.getElementById("scene-sky"),
  sea: document.getElementById("scene-sea"),
  sceneImage: document.getElementById("scene-image"),
  portraitBox: document.getElementById("portrait-box"),
  portrait: document.getElementById("portrait"),
  portraitName: document.getElementById("portrait-name"),
  place: document.getElementById("place-label"),
  text: document.getElementById("text-window"),
  textBody: document.getElementById("text-body"),
  pageIndicator: document.getElementById("page-indicator"),
  menu: document.getElementById("command-menu"),
  opening: document.getElementById("opening-screen"),
  gameScreen: document.getElementById("game-screen"),
  startButton: document.getElementById("start-button"),
  footerBar: document.getElementById("footer-bar"),
  gearButton: document.getElementById("gear-button"),
  gearPanel: document.getElementById("gear-panel"),
  gearClose: document.getElementById("gear-close"),
  gearBadge: document.getElementById("gear-badge"),
  muteButton: document.getElementById("mute-button"),
  volumeSlider: document.getElementById("volume-slider"),
  systemMessage: document.getElementById("system-message"),
  panelOverlay: document.getElementById("panel-overlay"),
  panelTitle: document.getElementById("panel-title"),
  panelBody: document.getElementById("panel-body"),
  panelClose: document.getElementById("panel-close"),
  sceneFx: document.getElementById("scene-fx"),
  sceneView: document.getElementById("scene-view"),
  mapToast: document.getElementById("map-toast"),
};

/* ---- 保存（IndexedDBのみ、ADR-0030） ----
 * PLiCyのクラウドセーブはIndexedDBをコピーする仕様のため、
 * セーブ・設定・音量はすべてIndexedDBに保存する。
 * 読み込みは非同期なので、設定・音量は起動時（boot）に読み込んでから
 * 最初のシーン表示・BGM再生に反映する。IndexedDBが使えない環境では
 * 保存だけできず、ゲーム自体は既定値・メモリ上の状態で進む。
 * IDB_NAMEは絶対に変えないこと（変えると既存セーブが孤児になる）。 */
const IDB_NAME = "setouchi-miotsukushi";
const IDB_STORE = "kv";
let idbPromise = null;

function openIdb() {
  if (idbPromise) return idbPromise;
  idbPromise = new Promise((resolve) => {
    // 開けないまま固まってもゲームを止めないよう、3秒で諦める
    const timer = setTimeout(() => resolve(null), 3000);
    const done = (db) => { clearTimeout(timer); resolve(db); };
    try {
      if (!window.indexedDB) { done(null); return; }
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(IDB_STORE)) {
          req.result.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => done(req.result);
      req.onerror = () => done(null);
      req.onblocked = () => done(null);
    } catch (err) { done(null); }
  });
  return idbPromise;
}

function idbGet(key) {
  return openIdb().then((db) => {
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const req = db.transaction(IDB_STORE, "readonly")
          .objectStore(IDB_STORE).get(key);
        req.onsuccess = () =>
          resolve(typeof req.result === "string" ? req.result : null);
        req.onerror = () => resolve(null);
      } catch (err) { resolve(null); }
    });
  }).catch(() => null);
}

function idbSet(key, value) {
  // 書き込み完了（トランザクション完了）で true、失敗で false。
  // 失敗してもゲームは止めない（セーブ時は成否をメッセージに出す）
  return openIdb().then((db) => {
    if (!db) return false;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, "readwrite");
        tx.objectStore(IDB_STORE).put(value, key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch (err) { resolve(false); }
    });
  }).catch(() => false);
}

// 起動時の読み込み完了前にユーザーが設定・音量を変えたら、
// 読み込んだ古い値で上書きしないための印
const storageTouched = { settings: false, audio: false };

/* ---- 設定（テキスト表示速度） ---- */
const SETTINGS_KEY = "setouchi-miotsukushi-settings";
// 値 = 1文字あたりの表示間隔(ms)。0は一瞬（全文即時表示）
const TEXT_SPEEDS = [
  { value: 60, label: "ゆっくり" },
  { value: 30, label: "ふつう" },
  { value: 12, label: "はやい" },
  { value: 0, label: "一瞬" },
];
const settings = { textSpeed: 12 }; // 保存値は起動時に hydrateStorage() で反映

function saveSettings() {
  storageTouched.settings = true;
  idbSet(SETTINGS_KEY, JSON.stringify(
    { ...settings, savedAt: new Date().toISOString() }));
}

/* ---- 音楽（BGM） ----
 * 曲の対応は data/scenario.json の music（ID→{name, src}）。
 * シーン／コマンドの bgm で切り替え、同じ曲なら再生し直さない。
 * ブラウザ制約のため、開始オーバーレイのクリック後に再生を始める。
 * 音量・ミュートは IndexedDB に保存する（ADR-0030）。 */
const AUDIO_KEY = "setouchi-miotsukushi-audio";
const bgm = {
  player: new Audio(),
  current: null,   // 再生中（または再生予定）の曲ID
  desired: null,   // 場面が要求している曲ID
  started: false,  // ユーザー操作で再生解禁済みか
  volume: 0.8,
  muted: false,
  fadeTimer: null,
};
bgm.player.loop = true;
bgm.player.preload = "auto";
// 保存値（音量・ミュート）は起動時に hydrateStorage() で反映する

function saveAudioSettings() {
  storageTouched.audio = true;
  idbSet(AUDIO_KEY, JSON.stringify({
    volume: bgm.volume, muted: bgm.muted,
    savedAt: new Date().toISOString(),
  }));
}

function paintVolumeSlider(slider) {
  if (!slider) return;
  // ミュート中はつまみも一番左（0）に置く。bgm.volume 自体は保持するので、
  // ミュートを解除すれば元の音量・つまみ位置に戻る
  const shown = bgm.muted ? 0 : Math.round(bgm.volume * 100);
  slider.value = String(shown);
  slider.style.setProperty("--vol", `${shown}%`);
}

/* 環境音（波・祭り・室内など）と効果音。音量・ミュートはBGMと連動し、
 * 環境音はBGMの下に薄く敷く（BGM音量の35%）。 */
const ambience = { player: new Audio(), current: null, desired: null };
ambience.player.loop = true;
ambience.player.preload = "auto";

function ambienceVolume() {
  return bgm.muted ? 0 : bgm.volume * 0.35;
}

function playAmbience(id) {
  if (!id || id === ambience.current) return;
  const def = state.data && state.data.ambience && state.data.ambience[id];
  if (!def || !def.src) return;
  ambience.current = id;
  state.ambience = id;
  ambience.player.src = def.src;
  ambience.player.volume = ambienceVolume();
  const p = ambience.player.play();
  if (p && p.catch) p.catch(() => { /* 次の操作で再試行 */ });
}

function requestAmbience(id) {
  if (!id) return;
  ambience.desired = id;
  if (bgm.started) playAmbience(id);
}

function playSe(id) {
  if (!id || !bgm.started || bgm.muted) return;
  const def = state.data && state.data.se && state.data.se[id];
  if (!def || !def.src) return;
  const player = new Audio(def.src);
  player.volume = Math.min(1, bgm.volume * 0.9);
  const p = player.play();
  if (p && p.catch) p.catch(() => { /* 鳴らなくても進める */ });
}

function applyVolume() {
  clearInterval(bgm.fadeTimer); // 進行中のフェードに上書きされないように
  bgm.player.volume = bgm.muted ? 0 : bgm.volume;
  ambience.player.volume = ambienceVolume();
  // アイコンは音符SVG。ミュート時はCSSで斜線（／）が付く
  el.muteButton.classList.toggle("muted", bgm.muted);
  el.muteButton.setAttribute("aria-pressed", String(bgm.muted));
  paintVolumeSlider(el.volumeSlider);
  paintVolumeSlider(document.getElementById("settings-volume"));
}

function fadeTo(target, done) {
  clearInterval(bgm.fadeTimer);
  const from = bgm.player.volume;
  const steps = 12;
  let i = 0;
  bgm.fadeTimer = setInterval(() => {
    i += 1;
    bgm.player.volume = from + (target - from) * (i / steps);
    if (i >= steps) {
      clearInterval(bgm.fadeTimer);
      if (done) done();
    }
  }, 50);
}

function playBgm(id) {
  if (!id || id === bgm.current) return;
  const def = state.data && state.data.music && state.data.music[id];
  if (!def || !def.src) return;
  bgm.current = id;
  const start = () => {
    bgm.player.src = def.src;
    bgm.player.volume = 0;
    const p = bgm.player.play();
    if (p && p.catch) p.catch(() => { /* 再生拒否時は次の操作で再試行 */ });
    fadeTo(bgm.muted ? 0 : bgm.volume);
  };
  if (bgm.player.src && !bgm.player.paused) {
    fadeTo(0, start);
  } else {
    start();
  }
}

function requestBgm(id) {
  if (!id) return;
  bgm.desired = id;
  if (bgm.started) playBgm(id);
}

function setVolumeFromSlider(slider) {
  bgm.volume = Number(slider.value) / 100;
  if (bgm.volume > 0) bgm.muted = false;
  saveAudioSettings();
  applyVolume();
}

el.muteButton.addEventListener("click", () => {
  bgm.muted = !bgm.muted;
  saveAudioSettings();
  applyVolume();
});
el.volumeSlider.addEventListener("input", () => setVolumeFromSlider(el.volumeSlider));
applyVolume();
// 検証・デバッグ用に現在の再生状態を公開する
window.__bgmState = () => ({
  current: bgm.current,
  desired: bgm.desired,
  src: bgm.player.currentSrc || bgm.player.src,
  paused: bgm.player.paused,
  muted: bgm.muted,
  volume: bgm.volume,
  playerVolume: bgm.player.volume,
  ambience: ambience.current,
  ambienceDesired: ambience.desired,
  ambienceSrc: ambience.player.currentSrc || ambience.player.src,
  ambiencePaused: ambience.player.paused,
  ambienceVolume: ambience.player.volume,
});

/* ---- 画像プリロード（ADR-0005） ----
 * 人物画像が切り替わる前にテキストが流れ始めないよう、
 * 画像は事前に読み込んでキャッシュし、表示時は完了を待つ。
 * 読み込み失敗は「待たない」扱いにして、テキストを止めない。 */
const imageCache = new Map(); // src -> { img, promise, loaded, failed }

function preloadImage(src) {
  if (!src) return Promise.resolve(false);
  const cached = imageCache.get(src);
  if (cached) return cached.promise;
  const entry = { img: new Image(), loaded: false, failed: false, promise: null };
  entry.promise = new Promise((resolve) => {
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      if (ok) entry.loaded = true; else entry.failed = true;
      resolve(ok);
    };
    // onload は読み込み完了であって描画可能（デコード完了）ではない。
    // 大きなPNGは表示の瞬間にデコードが走り、その間ブラウザが
    // 前の人物画像を表示し続けて「一瞬前のキャラクターが見える」
    // ことがあるため、decode() の完了まで待ってから完了扱いにする。
    const decodeThenFinish = () => {
      if (entry.img.decode) {
        entry.img.decode().then(() => finish(true), () => finish(true));
      } else {
        finish(true);
      }
    };
    entry.img.onload = decodeThenFinish;
    entry.img.onerror = () => finish(false);
    entry.img.src = src;
    // キャッシュ済みで onload より先に完了している場合の保険
    if (entry.img.complete && entry.img.naturalWidth > 0) {
      decodeThenFinish();
    }
  });
  imageCache.set(src, entry);
  return entry.promise;
}

function imageSettled(src) {
  const entry = imageCache.get(src);
  return !!(entry && (entry.loaded || entry.failed));
}

/* シナリオで使う全画像を先読みする。開始シーンの画像を最優先にし、
 * 残りは同時読み込み数を絞って開始オーバーレイ表示中に進める。
 * 初期表示そのものはブロックしない。 */
function preloadAllImages(data) {
  const start = data.scenes[data.startScene] || {};
  const priority = [];
  if (start.image) priority.push(start.image);
  const startSpeaker = start.speaker && data.characters
    ? data.characters[start.speaker] : null;
  const startSrc = characterImage(startSpeaker, start.expression);
  if (startSrc) priority.push(startSrc);

  const rest = [];
  Object.values(data.characters || {}).forEach((def) => {
    Object.values(def.expressions || {}).forEach((src) => rest.push(src));
    if (def.image) rest.push(def.image);
  });
  Object.values(data.scenes || {}).forEach((scene) => {
    if (scene.image) rest.push(scene.image);
    // 文章途中の演出切替（ADR-0014）で使う背景も先読みする
    const collectStageImages = (lines) => {
      (lines || []).forEach((entry) => {
        if (entry && typeof entry === "object" && entry.image) {
          rest.push(entry.image);
        }
      });
    };
    collectStageImages(scene.lines);
    (scene.commands || []).forEach((cmd) => {
      collectStageImages(cmd.lines);
      // 初回実行時だけの1枚画（ADR-0036）も先読みする
      if (cmd.firstTimeImage) rest.push(cmd.firstTimeImage);
    });
  });

  priority.forEach((src) => preloadImage(src));
  const queue = [...new Set(rest)].filter((src) => !imageCache.has(src));
  let active = 0;
  const pump = () => {
    while (active < 4 && queue.length > 0) {
      active += 1;
      preloadImage(queue.shift()).then(() => { active -= 1; pump(); });
    }
  };
  // 開始画面の描画を邪魔しないよう、残りは少し遅らせて始める
  if (window.requestIdleCallback) {
    window.requestIdleCallback(pump, { timeout: 1000 });
  } else {
    setTimeout(pump, 50);
  }
}

// 検証・デバッグ用にプリロード状態を公開する
window.__imageState = () => ({
  cached: [...imageCache.keys()],
  loaded: [...imageCache.entries()]
    .filter(([, e]) => e.loaded).map(([src]) => src),
  failed: [...imageCache.entries()]
    .filter(([, e]) => e.failed).map(([src]) => src),
  displayedPortraitSrc: state.displayedPortraitSrc,
  displayedSceneSrc: state.displayedSceneSrc,
});

/* ---- テキスト表示（固定高さ＋ページ送り＋タイプライター、ADR-0013） ----
 * テキスト枠は4行分の固定高さ。文章量で枠が伸びると下のコマンドUIが
 * ずれてストレスになるため、長い文章は枠に収まる分量ごとに分割し、
 * クリック／Enter／スペースで次のページへ進む。
 * 分割は文字数ではなく実測（同じ幅・書体で描画して高さを測る）で行うので、
 * 表示幅が変わるスマホでも枠からはみ出さない。 */
const typewriter = { timer: null, full: "", shown: 0 }; // full は現在ページの全文
const paging = {
  full: "",        // 分割前の全文
  pages: [],       // { text, start, end }（start/end は全文中の位置）
  index: 0,        // 現在ページ
  width: 0,        // 分割時の本文幅（リサイズ検知用）
  stages: [],      // 文章途中の演出切替 { offset, entry }（ADR-0014）
};

/* lines の1行分を取り出す。行は文字列、または演出指定付き
 * オブジェクト {text, image, place, speaker, expression, bgm}。 */
function lineText(entry) {
  if (entry && typeof entry === "object") return entry.text || "";
  return entry || "";
}

function linesToText(lines) {
  return (lines || []).map(lineText).join("\n");
}

/* 演出指定のある行を、全文中の開始位置つきで集める */
function collectStages(lines) {
  const stages = [];
  let offset = 0;
  (lines || []).forEach((entry) => {
    const text = lineText(entry);
    if (entry && typeof entry === "object" &&
        ["image", "place", "speaker", "expression", "bgm", "mood", "ambience", "se"]
          .some((key) => entry[key] !== undefined)) {
      stages.push({ offset, entry });
    }
    offset += text.length + 1; // 行間の改行ぶん
  });
  return stages;
}

/* 現在ページまでに到達した最新の演出指定を適用する。
 * 背景・場所・人物・BGMを、テキストが流れ始める前に切り替える（ADR-0005）。
 * 画像はプリロード済み（showLines が読み込み完了を待つ）なので即時切替でよい。 */
/* 背景演出: 時間帯の色味＋霧／雨のエフェクトを #scene-fx に重ねる。
 * 背景画像自体のゆっくりズームはCSS（Ken Burns）。人物表示には触れない。 */
function applyMood(mood) {
  if (!mood) return;
  state.mood = mood;
  el.sceneFx.className = "";
  el.sceneFx.classList.add(`fx-time-${mood.time || "day"}`);
  if (mood.weather && mood.weather !== "clear") {
    el.sceneFx.classList.add(`fx-weather-${mood.weather}`);
  }
  el.sceneView.dataset.time = mood.time || "day";
  el.sceneView.dataset.weather = mood.weather || "clear";
}

function applyStagesForPage(pageStart) {
  let latest = null;
  paging.stages.forEach((stage) => {
    if (stage.offset <= pageStart) latest = stage;
  });
  if (!latest) return;
  const entry = latest.entry;
  if (entry.image !== undefined) {
    if (entry.image) {
      el.sceneImage.src = entry.image;
      el.sceneImage.hidden = false;
      state.displayedSceneSrc = entry.image;
    } else {
      el.sceneImage.hidden = true;
      el.sceneImage.removeAttribute("src");
      state.displayedSceneSrc = null;
    }
  }
  if (entry.place !== undefined) el.place.textContent = entry.place || "";
  if (entry.speaker !== undefined) {
    portraitPlan(entry.speaker, entry.expression).apply();
  }
  if (entry.bgm !== undefined) requestBgm(entry.bgm);
  if (entry.mood !== undefined) applyMood(entry.mood);
  if (entry.ambience !== undefined) requestAmbience(entry.ambience);
}
// 画像読み込み待ちで保留中の表示 { seq, applyImages, full, pageIndex }
let pendingDisplay = null;
let displaySeq = 0;

function hasNextPage() {
  return paging.index < paging.pages.length - 1;
}

/* メッセージがまだ続いているか（ADR-0015）。
 * 画像読み込み待ち・タイプライター表示中・次ページが残っている間は
 * 下のコマンドを選択できない。最後のページを表示し終えたら選べる。 */
function messageInProgress() {
  return !!pendingDisplay || !!typewriter.timer || hasNextPage();
}

/* コマンドボタンの有効／無効を現在のメッセージ状態に合わせる。
 * 「もちもの」もコマンドメニューの一員として同じ扱いにする
 * （途中で開くと表示中のメッセージが置き換わってしまうため）。
 * ヘッダーのシステムメニュー（ログ／セーブ／ロード／設定）は
 * メッセージ途中でも使える（読み返し・中断・速度変更のため）。 */
function updateCommandAvailability() {
  const disabled = messageInProgress();
  el.menu.classList.toggle("commands-disabled", disabled);
  [...el.menu.children].forEach((btn) => {
    btn.disabled = disabled;
    if (disabled) {
      btn.setAttribute("aria-disabled", "true");
    } else {
      btn.removeAttribute("aria-disabled");
    }
  });
}

function updatePageIndicator() {
  // 続きがあり、現在ページが全文表示済みのときだけ▼を出す
  const show = hasNextPage() && !typewriter.timer && !pendingDisplay;
  el.pageIndicator.hidden = !show;
  el.text.title = show ? "クリックで次の文章へ" : "クリックで次へ";
  updateCommandAvailability();
}

/* 実測用要素: 本文と同じ幅・書体・行高で不可視描画し、高さを測る */
let measurer = null;
function measureFits(text, availHeight) {
  if (!measurer) {
    measurer = document.createElement("div");
    measurer.setAttribute("aria-hidden", "true");
    measurer.style.cssText =
      "position:fixed;left:-9999px;top:0;visibility:hidden;" +
      "pointer-events:none;white-space:pre-wrap;";
    document.body.appendChild(measurer);
  }
  const cs = getComputedStyle(el.text);
  measurer.style.width = `${el.textBody.clientWidth}px`;
  measurer.style.font = cs.font;
  measurer.style.lineHeight = cs.lineHeight;
  measurer.style.letterSpacing = cs.letterSpacing;
  measurer.textContent = text;
  return measurer.scrollHeight <= availHeight + 1;
}

/* 全文を枠に収まるページへ分割する。各ページは全文中の位置も持つ
 * （リサイズ時の再分割で、読んでいた位置のページへ戻るため）。 */
function paginateText(full) {
  paging.full = full;
  paging.width = el.textBody.clientWidth;
  const cs = getComputedStyle(el.text);
  const availHeight = el.text.clientHeight -
    parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  const pages = [];
  // 演出切替の行（ADR-0014）の直前では必ずページを区切る。
  // 切替タイミングが「その文のページが表示されたとき」になるため。
  const breaks = paging.stages.map((s) => s.offset)
    .filter((offset) => offset > 0 && offset < full.length)
    .sort((a, b) => a - b);
  let pos = 0;
  while (pos < full.length) {
    while (pos < full.length && full[pos] === "\n") pos += 1;
    if (pos >= full.length) break;
    const nextBreak = breaks.find((offset) => offset > pos);
    const limit = nextBreak === undefined ? full.length : nextBreak;
    const rest = full.slice(pos, limit);
    if (measureFits(rest.replace(/\n+$/, ""), availHeight)) {
      pages.push({ text: rest.replace(/\n+$/, ""), start: pos, end: limit });
      pos = limit;
      continue;
    }
    // 枠に収まる最長の接頭辞を二分探索で探す
    let lo = 1;
    let hi = rest.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (measureFits(rest.slice(0, mid).replace(/\n+$/, ""), availHeight)) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    const text = rest.slice(0, lo).replace(/[\n ]+$/, "");
    pages.push({ text, start: pos, end: pos + lo });
    pos += lo;
  }
  if (pages.length === 0) pages.push({ text: "", start: 0, end: 0 });
  paging.pages = pages;
  return pages;
}

/* 現在ページをタイプライター表示する（instant で即時全文表示） */
function renderPage(index, instant) {
  clearInterval(typewriter.timer);
  typewriter.timer = null;
  paging.index = Math.max(0, Math.min(index, paging.pages.length - 1));
  // 演出切替（ADR-0014）はテキストが流れ始める前に適用する
  applyStagesForPage(paging.pages[paging.index].start);
  const pageText = paging.pages[paging.index].text;
  typewriter.full = pageText;
  const speed = settings.textSpeed;
  if (instant || !speed || pageText.length === 0) {
    typewriter.shown = pageText.length;
    el.textBody.textContent = pageText;
    updatePageIndicator();
    return;
  }
  typewriter.shown = 0;
  el.textBody.textContent = "";
  typewriter.timer = setInterval(() => {
    // 改行や空白はまとめて送り、体感速度をそろえる
    do {
      typewriter.shown += 1;
    } while (typewriter.shown < pageText.length &&
             /[\s\n]/.test(pageText[typewriter.shown - 1]));
    el.textBody.textContent = pageText.slice(0, typewriter.shown);
    if (typewriter.shown >= pageText.length) finishTypewriter();
  }, speed);
  updatePageIndicator(); // 表示中は▼を隠す
}

/* 全文を分割して指定ページ（既定は先頭）から表示する */
function renderText(full, pageIndex) {
  clearInterval(typewriter.timer);
  typewriter.timer = null;
  paginateText(full);
  renderPage(pageIndex || 0);
}

/* 表示途中のページを全文表示にする。画像待ち中は切替＋先頭ページ全文表示。
 * 何か進めたら true（Enter処理で「まず全文表示」を判定するため）。 */
function finishTypewriter() {
  if (pendingDisplay) {
    // 画像待ちの間でも、クリック／Enterで即座に表示できるようにする
    const pending = pendingDisplay;
    pendingDisplay = null;
    displaySeq += 1; // 読み込み完了後の遅延表示を無効化
    if (pending.applyImages) pending.applyImages();
    paginateText(pending.full);
    renderPage(pending.pageIndex || 0, true);
    return true;
  }
  if (!typewriter.timer) return false;
  clearInterval(typewriter.timer);
  typewriter.timer = null;
  typewriter.shown = typewriter.full.length;
  el.textBody.textContent = typewriter.full;
  updatePageIndicator();
  return true;
}

/* 本文送り: 表示途中ならそのページの全文表示、全文表示済みなら次ページ。
 * 進めたら true。最後のページでは false（コマンド選択に戻る）。 */
function advanceText() {
  if (finishTypewriter()) return true;
  if (!hasNextPage()) return false;
  renderPage(paging.index + 1);
  return true;
}

// テキスト枠クリックで次へ（全文表示→次ページ）
el.text.addEventListener("click", () => advanceText());

/* 幅が変わったら再分割し、読んでいた位置のページへ戻る */
let resizeTimer = null;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (!paging.full || el.textBody.clientWidth === paging.width) return;
    const offset = paging.pages[paging.index]
      ? paging.pages[paging.index].start : 0;
    const wasTyping = !!typewriter.timer;
    paginateText(paging.full);
    let index = paging.pages.findIndex((p) => offset < p.end);
    if (index < 0) index = paging.pages.length - 1;
    renderPage(index, !wasTyping);
  }, 150);
});

/* ---- バックログ ---- */
function speakerName(speakerId) {
  const def = speakerId && state.data && state.data.characters
    ? state.data.characters[speakerId]
    : null;
  return def ? def.name : "";
}

function pushBacklog(head, text) {
  if (!text) return;
  state.backlog.push({ head: head || "", text });
}

/* showLines(lines, opts)
 * opts.log === false でバックログに積まない（ロード復元時など）。
 * opts.head でログの見出し（場所・話者名）を明示できる。
 * opts.images: このテキストと一緒に切り替わる画像srcの配列。
 * opts.applyImages: 画像切替の実処理。未読み込み画像がある場合は
 *   読み込み完了後に applyImages → テキスト開始の順で実行する（ADR-0005）。
 *   既にキャッシュ済み／画像が変わらない場合は遅延なく即時表示する。
 * opts.pageIndex: 表示開始ページ（ロード復元時）。既定は先頭ページ。
 * バックログにはページ分割前の全文を積む。 */
function showLines(lines, opts) {
  const options = opts || {};
  state.currentLines = (lines || []).slice();
  paging.stages = collectStages(state.currentLines);
  const full = linesToText(state.currentLines);
  if (options.log !== false && full) {
    const head = options.head !== undefined
      ? options.head
      : speakerName(state.currentSpeaker);
    pushBacklog(head, full);
  }
  displaySeq += 1;
  const seq = displaySeq;
  pendingDisplay = null;
  // 演出切替で使う背景・人物画像も、テキスト開始前に揃える（ADR-0005/0014）
  const stageImages = [];
  paging.stages.forEach(({ entry }) => {
    if (entry.image) stageImages.push(entry.image);
    if (entry.speaker) {
      const def = state.data && state.data.characters
        ? state.data.characters[entry.speaker] : null;
      const src = characterImage(def, entry.expression);
      if (src) stageImages.push(src);
    }
  });
  const waiting = [...new Set([...(options.images || []), ...stageImages])]
    .filter((src) => src && !imageSettled(src));
  if (waiting.length === 0) {
    if (options.applyImages) options.applyImages();
    renderText(full, options.pageIndex);
    return;
  }
  // 画像が揃うまでは前の画面のまま待ち、テキストは流し始めない
  pendingDisplay = {
    seq, applyImages: options.applyImages, full,
    pageIndex: options.pageIndex,
  };
  updateCommandAvailability(); // 画像待ちの間もコマンドは選べない
  Promise.all(waiting.map((src) => preloadImage(src))).then(() => {
    if (!pendingDisplay || pendingDisplay.seq !== seq) return; // 新しい表示に置き換わった
    pendingDisplay = null;
    if (options.applyImages) options.applyImages();
    renderText(full, options.pageIndex);
  });
}

/* 人物の表情画像を解決する。指定表情がなければ既定表情→normal→先頭の順。
 * expressions がない旧形式（imageのみ）にも対応する。 */
function characterImage(def, expression) {
  if (!def) return null;
  const exprs = def.expressions || {};
  return exprs[expression] || exprs[def.defaultExpression] ||
    exprs.normal || Object.values(exprs)[0] || def.image || null;
}

/* 話者ポートレートの切替計画を返す。
 * { src: 待つべき画像src（変わらない場合はnull）, apply: 実切替 } */
let portraitSwapSeq = 0;
function portraitPlan(speakerId, expression) {
  state.currentSpeaker = speakerId || null;
  state.currentExpression = expression || null;
  const def = speakerId && state.data.characters
    ? state.data.characters[speakerId]
    : null;
  const src = characterImage(def, expression);
  if (!def || !src) {
    return {
      src: null,
      apply() {
        portraitSwapSeq += 1; // 保留中の表示を無効化
        el.portraitBox.hidden = true;
        state.displayedPortraitSrc = null;
      },
    };
  }
  const unchanged = !el.portraitBox.hidden &&
    state.displayedPortraitSrc === src;
  return {
    src: unchanged ? null : src,
    apply() {
      if (unchanged) return;
      const seq = ++portraitSwapSeq;
      // 新しい画像が描画可能になるまでは人物を隠す。src を差し替えた
      // 直後に表示すると、デコードが終わるまで前の人物が一瞬見える
      // ことがあるため。プリロード（デコード込み）済みなら即表示する。
      const ready = imageSettled(src);
      if (!ready) el.portraitBox.hidden = true;
      el.portrait.src = src;
      el.portrait.alt = def.name || "";
      el.portraitName.textContent = def.name || "";
      state.displayedPortraitSrc = src;
      if (ready) {
        el.portraitBox.hidden = false;
        return;
      }
      const show = () => {
        if (seq === portraitSwapSeq &&
            state.displayedPortraitSrc === src) {
          el.portraitBox.hidden = false;
        }
      };
      if (el.portrait.decode) {
        el.portrait.decode().then(show, show);
      } else if (el.portrait.complete) {
        show();
      } else {
        el.portrait.addEventListener("load", show, { once: true });
        el.portrait.addEventListener("error", show, { once: true });
      }
    },
  };
}

function commandVisible(cmd) {
  if (cmd.requiresFlag && !state.flags.has(cmd.requiresFlag)) return false;
  if (cmd.requiresItem && !state.items.includes(cmd.requiresItem)) return false;
  if (cmd.hideIfFlag && state.flags.has(cmd.hideIfFlag)) return false;
  return true;
}

function isVisited(cmd) {
  const set = state.visited[state.sceneId];
  return !!(set && set.has(cmd.label));
}

function markVisited(cmd) {
  if (!state.visited[state.sceneId]) state.visited[state.sceneId] = new Set();
  state.visited[state.sceneId].add(cmd.label);
}

/* 初回実行時だけの1枚画（ADR-0036）:
 * コマンドの firstTimeImage を、最初の行の演出指定（ADR-0014）として
 * 差し込む。人物は1枚画の中に描かれている前提で隠す。
 * 次のコマンド実行時に通常の情景画へ戻すため、戻し先を覚えておく。
 * 戻し先はセーブにも含めるので、初回表示中にセーブ→ロードしても
 * 1枚画の表示と「次で戻る」状態が保たれる。 */
function withFirstTimeImage(lines, image, place) {
  const stage = { image, speaker: null };
  if (place !== undefined) stage.place = place;
  if (!lines.length) return [{ text: "", ...stage }];
  const first = lines[0];
  const entry = first && typeof first === "object"
    ? { ...first, ...stage }
    : { text: first || "", ...stage };
  return [entry, ...lines.slice(1)];
}

/* 初回実行時だけのふりがな（ADR-0039）:
 * コマンドの firstTimeFurigana（語→読み）について、本文で最初に
 * 出る箇所だけ「語（読み）」に置き換える。初回判定は
 * firstTimeImage と同じ既読管理（visited）を使うので、
 * セーブ／ロード後も2回目以降は通常の表記になる。
 * バックログにも初回表示そのまま（ふりがな付き）が残る。 */
function withFirstTimeFurigana(lines, furigana) {
  const pending = new Map(Object.entries(furigana || {}));
  if (!pending.size) return lines;
  return lines.map((line) => {
    if (!pending.size) return line;
    const isObj = line && typeof line === "object";
    let text = isObj ? (line.text || "") : String(line || "");
    for (const [word, reading] of [...pending]) {
      if (text.includes(word)) {
        text = text.replace(word, `${word}（${reading}）`);
        pending.delete(word);
      }
    }
    return isObj ? { ...line, text } : text;
  });
}

function restoreSceneImage() {
  if (!state.sceneImageRestore) return;
  const src = state.sceneImageRestore.image;
  state.sceneImageRestore = null;
  if (src) {
    el.sceneImage.src = src;
    el.sceneImage.hidden = false;
    state.displayedSceneSrc = src;
  } else {
    el.sceneImage.hidden = true;
    el.sceneImage.removeAttribute("src");
    state.displayedSceneSrc = null;
  }
}

function itemsCommand() {
  return {
    label: "もちもの・てちょう（証拠・人物・推理）",
    system: true, // 既読マーク・ログ対象外のシステムコマンド
    action() { openNotebook("evidence"); },
  };
}

/* ---- 手帳（証拠品・人物メモ・章末の推理） ----
 * 証拠品は items（chapter/foundIn付き）、人物メモは people
 * （フラグ・証拠で増える）、推理は deductions（章末シーン到達で解禁）。
 * 誤答は篠原の独白で突っ込み、正答はフラグに記録する（結末は変えない）。 */
function deductionUnlocked(ded) {
  return state.visitedScenes.has(ded.unlockScene) ||
    state.sceneId === ded.unlockScene;
}

function notebookTabs(active) {
  const tabs = document.createElement("div");
  tabs.className = "notebook-tabs";
  [["evidence", "証拠品"], ["people", "人物メモ"], ["deduction", "推理"]]
    .forEach(([key, label]) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = label;
      if (key === active) btn.classList.add("active");
      btn.addEventListener("click", () => openNotebook(key));
      tabs.appendChild(btn);
    });
  return tabs;
}

function openNotebook(tab) {
  const active = tab || "evidence";
  openPanel("篠原の手帳");
  el.panelBody.appendChild(notebookTabs(active));
  const body = document.createElement("div");
  body.className = "notebook-body";
  el.panelBody.appendChild(body);

  if (active === "evidence") {
    if (state.items.length === 0) {
      body.innerHTML = "<p class=\"backlog-empty\">まだ証拠品はない。聞き込みと調べ物で集まっていく。</p>";
      return;
    }
    state.items.forEach((id) => {
      const def = state.data.items[id] || { name: id, desc: "" };
      const div = document.createElement("div");
      div.className = "evidence-entry";
      const head = document.createElement("p");
      head.className = "evidence-head";
      head.textContent = `◆ ${def.name}` +
        (def.chapter ? `　（${def.chapter}${def.foundIn ? "・" + def.foundIn : ""}）` : "");
      const desc = document.createElement("p");
      desc.textContent = def.desc || "";
      div.append(head, desc);
      body.appendChild(div);
    });
    return;
  }

  if (active === "people") {
    const people = state.data.people || {};
    Object.entries(people).forEach(([id, def]) => {
      const notes = (def.notes || []).filter((n) =>
        (!n.flag || state.flags.has(n.flag)) &&
        (!n.item || state.items.includes(n.item)));
      if (notes.length === 0) return;
      const div = document.createElement("div");
      div.className = "evidence-entry";
      const head = document.createElement("p");
      head.className = "evidence-head";
      head.textContent = `◆ ${speakerName(id)}`;
      const role = document.createElement("p");
      role.className = "people-role";
      role.textContent = def.role || "";
      div.append(head, role);
      notes.forEach((n) => {
        const p = document.createElement("p");
        p.className = "people-note";
        p.textContent = `・${n.text}`;
        div.appendChild(p);
      });
      body.appendChild(div);
    });
    if (!body.children.length) {
      body.innerHTML = "<p class=\"backlog-empty\">まだ人物メモはない。</p>";
    }
    return;
  }

  // 推理タブ
  const deds = (state.data.deductions || []).filter(deductionUnlocked);
  if (deds.length === 0) {
    body.innerHTML = "<p class=\"backlog-empty\">章の終わりに、ここで推理を整理できる。</p>";
    return;
  }
  deds.forEach((ded) => {
    const div = document.createElement("div");
    div.className = "deduction-entry";
    const head = document.createElement("p");
    head.className = "evidence-head";
    const solved = state.flags.has(ded.id);
    head.textContent = `【${ded.chapter}の推理】${ded.question}` +
      (solved ? "　✓" : "");
    div.appendChild(head);
    const reply = document.createElement("p");
    reply.className = "deduction-reply";
    ded.choices.forEach((choice) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "deduction-choice";
      btn.textContent = choice.label;
      btn.addEventListener("click", () => {
        reply.textContent = choice.reply || "";
        if (choice.correct) {
          state.flags.add(ded.id);
          head.textContent = `【${ded.chapter}の推理】${ded.question}　✓`;
          playSe("page");
        }
      });
      div.appendChild(btn);
    });
    div.appendChild(reply);
    body.appendChild(div);
  });
}

/* ---- 地図（島々と現在地。移動コマンドと連動） ---- */
function currentIsland() {
  const map = state.data && state.data.map;
  return map && map.sceneIsland ? map.sceneIsland[state.sceneId] : null;
}

function mapSvg() {
  const map = state.data.map;
  const byId = Object.fromEntries(map.islands.map((i) => [i.id, i]));
  const here = currentIsland();
  const routes = (map.routes || []).map(([a, b]) => {
    const A = byId[a]; const B = byId[b];
    if (!A || !B) return "";
    return `<line x1="${A.x}" y1="${A.y}" x2="${B.x}" y2="${B.y}" class="map-route"/>`;
  }).join("");
  const islands = map.islands.map((isle) => {
    const visited = [...state.visitedScenes].some(
      (sid) => map.sceneIsland[sid] === isle.id);
    const cls = ["map-island",
      isle.id === here ? "current" : "",
      visited ? "visited" : ""].join(" ");
    return `<g class="${cls}">
      <ellipse cx="${isle.x}" cy="${isle.y}" rx="13" ry="8"/>
      <text x="${isle.x}" y="${isle.y + 1.5}">${isle.name}</text>
      ${isle.id === here ? `<circle cx="${isle.x}" cy="${isle.y - 9}" r="2.2" class="map-pin"/>` : ""}
    </g>`;
  }).join("");
  return `<svg viewBox="0 0 100 100" class="map-svg" role="img"
    aria-label="瀬戸内の島々の地図">${routes}${islands}</svg>`;
}

function openMap() {
  openPanel("島々の地図");
  const wrap = document.createElement("div");
  wrap.innerHTML = mapSvg();
  el.panelBody.appendChild(wrap);
  const map = state.data.map;
  const here = (map.islands || []).find((i) => i.id === currentIsland());
  const scene = state.data.scenes[state.sceneId];
  const note = document.createElement("p");
  note.className = "map-note";
  note.textContent = here
    ? `現在地：${here.name}（${(scene && scene.place) || ""}）。${here.note || ""}`
    : `現在地：${(scene && scene.place) || ""}`;
  el.panelBody.appendChild(note);
  // 地図から移動：今選べる「いどう」コマンドをそのまま実行できる
  const moves = state.visibleCommands
    .map((cmd, i) => ({ cmd, i }))
    .filter(({ cmd }) => cmd.goto);
  if (moves.length && !messageInProgress()) {
    const head = document.createElement("p");
    head.className = "evidence-head";
    head.textContent = "地図から移動する";
    el.panelBody.appendChild(head);
    moves.forEach(({ cmd, i }) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "deduction-choice map-move";
      btn.textContent = cmd.label;
      btn.addEventListener("click", () => { closePanel(); executeCommand(i); });
      el.panelBody.appendChild(btn);
    });
  } else if (moves.length) {
    const p = document.createElement("p");
    p.className = "map-note";
    p.textContent = "文章を読み終えたら、地図から移動できる。";
    el.panelBody.appendChild(p);
  }
}

/* 島を移ったとき、情景の隅に小さな地図を一瞬出す（操作は邪魔しない） */
let mapToastTimer = null;
function showMapToast() {
  if (!state.data || !state.data.map) return;
  el.mapToast.innerHTML = mapSvg();
  el.mapToast.hidden = false;
  el.mapToast.classList.add("show");
  clearTimeout(mapToastTimer);
  mapToastTimer = setTimeout(() => {
    el.mapToast.classList.remove("show");
    el.mapToast.hidden = true;
  }, 2600);
}

function renderMenu() {
  const scene = state.data.scenes[state.sceneId];
  state.visibleCommands = (scene.commands || []).filter(commandVisible);
  // 章終了シーンなど、次へ進む一択にしたい場面では「もちもの」も出さない
  if (!scene.hideItemsCommand) state.visibleCommands.push(itemsCommand());
  if (state.selected >= state.visibleCommands.length) state.selected = 0;

  el.menu.innerHTML = "";
  state.visibleCommands.forEach((cmd, i) => {
    const btn = document.createElement("button");
    btn.type = "button";
    const visited = !cmd.system && isVisited(cmd);
    if (visited) {
      btn.classList.add("visited");
      const mark = document.createElement("span");
      mark.className = "visited-mark";
      mark.textContent = "✓";
      mark.setAttribute("aria-hidden", "true");
      btn.appendChild(mark);
      btn.setAttribute("aria-label", `${cmd.label}（選択済み）`);
    }
    btn.appendChild(document.createTextNode(cmd.label));
    if (i === state.selected) btn.classList.add("selected");
    btn.addEventListener("mouseenter", () => {
      if (messageInProgress()) return; // メッセージ中は選択も動かさない
      state.selected = i;
      renderMenuSelection();
    });
    btn.addEventListener("click", () => executeCommand(i));
    el.menu.appendChild(btn);
  });
  updateCommandAvailability();
}

function renderMenuSelection() {
  [...el.menu.children].forEach((btn, i) => {
    btn.classList.toggle("selected", i === state.selected);
  });
}

/* enterScene(sceneId, opts)
 * opts.lines: 表示テキストの上書き（移動コマンドの文＋導入文、ロード復元）
 * opts.speaker: 話者の上書き
 * opts.expression: 表情の上書き
 * opts.log === false: バックログに積まない（ロード復元時）
 * opts.bgm: 曲IDの上書き（ロード復元時）
 * opts.pageIndex: 表示開始ページ（ロード復元時） */
function enterScene(sceneId, opts) {
  const options = opts || {};
  const scene = state.data.scenes[sceneId];
  if (!scene) {
    showLines([`（シーン「${sceneId}」が見つからない）`], { log: false });
    return;
  }
  const prevIsland = currentIsland();
  // シーン遷移で情景は遷移先のものになるので、初回1枚画の戻し先は消す
  // （ロード時は loadGame がセーブの戻し先を後から入れ直す）
  state.sceneImageRestore = null;
  state.sceneId = sceneId;
  state.selected = 0;
  state.visitedScenes.add(sceneId);
  if (scene.mood) applyMood(scene.mood);
  if (scene.ambience) requestAmbience(scene.ambience);
  if (scene.se) playSe(scene.se);
  if (prevIsland && currentIsland() && prevIsland !== currentIsland()) {
    showMapToast();
  }
  const portrait = portraitPlan(
    options.speaker !== undefined ? options.speaker : scene.speaker,
    options.expression !== undefined ? options.expression : scene.expression);
  const lines = options.lines !== undefined ? options.lines : scene.lines;
  // 文章途中に演出切替（ADR-0014）がある場合は、移動先シーンの背景・場所・
  // BGMを最初に適用せず、演出指定の行が決める（例: 民宿で話してから夕景へ）。
  const stages = collectStages(lines);
  const stagedVisuals = stages.length > 0;
  const stagedBgm = stages.some(({ entry }) => entry.bgm !== undefined);
  const sceneUnchanged = !!scene.image && !el.sceneImage.hidden &&
    state.displayedSceneSrc === scene.image;
  // 章・場所・背景・人物はまとめて切り替え、その後にテキストを流す
  const applyImages = () => {
    el.chapter.textContent = scene.chapter || "";
    if (!stagedVisuals) el.place.textContent = scene.place || "";
    if (scene.theme) {
      if (scene.theme.sky) {
        el.sky.style.background =
          `linear-gradient(${scene.theme.sky[0]}, ${scene.theme.sky[1]})`;
      }
      if (scene.theme.sea) {
        el.sea.style.background =
          `linear-gradient(${scene.theme.sea[0]}, ${scene.theme.sea[1]})`;
      }
    }
    if (!stagedVisuals) {
      if (scene.image) {
        el.sceneImage.src = scene.image;
        el.sceneImage.hidden = false;
        state.displayedSceneSrc = scene.image;
      } else {
        el.sceneImage.hidden = true;
        el.sceneImage.removeAttribute("src");
        state.displayedSceneSrc = null;
      }
    }
    portrait.apply();
  };
  showLines(lines, {
    log: options.log,
    head: scene.place || speakerName(state.currentSpeaker),
    images: [stagedVisuals || sceneUnchanged ? null : scene.image, portrait.src],
    applyImages,
    pageIndex: options.pageIndex,
  });
  if (!stagedBgm) {
    requestBgm(options.bgm !== undefined ? options.bgm : scene.bgm);
  }
  renderMenu();
}

function executeCommand(index) {
  const cmd = state.visibleCommands[index];
  if (!cmd) return;
  // メッセージが続く間は実行しない（ボタン無効化の二重の守り、ADR-0015）
  if (messageInProgress()) return;
  if (cmd.action) {
    cmd.action();
    return;
  }
  if (cmd.restart) {
    // 最初から遊ぶ：進行状態を初期化して開始シーンへ戻る（セーブスロットは残す）
    state.flags = new Set();
    state.items = [];
    state.visited = {};
    state.visitedScenes = new Set();
    state.backlog = [];
    state.selected = 0;
    enterScene(state.data.startScene);
    return;
  }
  // 初回判定は既読マークを付ける前に取る（ADR-0036）
  const firstTime = !isVisited(cmd);
  markVisited(cmd);
  pushBacklog("", `▶ ${cmd.label}`);
  if (cmd.se) playSe(cmd.se);
  // 聞き込み順で変わる一言（分岐）: 先に得た情報があると反応が増える
  const extra = cmd.extraLinesIfFlag &&
    state.flags.has(cmd.extraLinesIfFlag.flag)
    ? cmd.extraLinesIfFlag.lines : [];
  let cmdLines = [...(cmd.lines || []), ...extra];
  if (firstTime && cmd.firstTimeFurigana) {
    cmdLines = withFirstTimeFurigana(cmdLines, cmd.firstTimeFurigana);
  }
  const showFirstTimeImage = firstTime && !!cmd.firstTimeImage;
  if (showFirstTimeImage) {
    const dest = cmd.goto ? state.data.scenes[cmd.goto] : null;
    cmdLines = withFirstTimeImage(
      cmdLines, cmd.firstTimeImage, dest ? dest.place : undefined);
  } else if (!cmd.goto) {
    // 前のコマンドの初回1枚画が残っていたら通常の情景画へ戻す
    restoreSceneImage();
  }
  if (cmd.setFlag) state.flags.add(cmd.setFlag);
  if (cmd.giveItem && !state.items.includes(cmd.giveItem)) {
    state.items.push(cmd.giveItem);
    playSe("page"); // 証拠品入手
    showSystemMessage(
      `手帳に記録した：${(state.data.items[cmd.giveItem] || {}).name || cmd.giveItem}`);
  }
  if (cmd.goto) {
    const next = state.data.scenes[cmd.goto];
    // 移動コマンド自体のテキストがある場合は、移動先の導入文の前に差し込む
    const lines = cmdLines.length && next
      ? [...cmdLines, "", ...(next.lines || [])]
      : undefined;
    enterScene(cmd.goto, {
      lines,
      speaker: cmd.speaker !== undefined ? cmd.speaker : undefined,
      expression: cmd.expression !== undefined ? cmd.expression : undefined,
    });
    if (showFirstTimeImage) {
      state.sceneImageRestore = { image: (next && next.image) || null };
    }
    return;
  }
  if (showFirstTimeImage) {
    const scene = state.data.scenes[state.sceneId];
    state.sceneImageRestore = { image: (scene && scene.image) || null };
  }
  const portrait = portraitPlan(
    showFirstTimeImage ? null : cmd.speaker, cmd.expression);
  showLines(cmdLines, {
    images: [portrait.src],
    applyImages: portrait.apply,
  });
  requestBgm(cmd.bgm);
  renderMenu();
}

/* ---- ギアパネル（ADR-0032） ----
 * フッター常時表示はタイトル・章タイトル・ギアボタンのみ。
 * 手帳・地図・ログ・セーブ・ロード・設定・ミュート・音量・
 * システムメッセージ・操作ガイドはギアボタンで開くパネルに収納する。 */
function setGearPanel(open) {
  el.gearPanel.hidden = !open;
  el.gearButton.setAttribute("aria-expanded", String(open));
  el.gearButton.setAttribute("aria-label",
    open ? "メニューを閉じる" : "メニューを開く");
  if (open) el.gearBadge.hidden = true;
}

function gearPanelOpen() {
  return !el.gearPanel.hidden;
}

el.gearButton.addEventListener("click", () => setGearPanel(!gearPanelOpen()));
el.gearClose.addEventListener("click", () => {
  setGearPanel(false);
  el.gearButton.focus();
});
// パネルの外をクリックしたら閉じる
document.addEventListener("click", (ev) => {
  if (gearPanelOpen() && !el.footerBar.contains(ev.target)) {
    setGearPanel(false);
  }
});

/* ---- システムメッセージ ---- */
let messageTimer = null;
function showSystemMessage(text) {
  el.systemMessage.textContent = text;
  // メッセージはギアパネルの中にあるので、閉じている間はギアに印を付ける
  if (text && !gearPanelOpen()) el.gearBadge.hidden = false;
  clearTimeout(messageTimer);
  messageTimer = setTimeout(() => {
    el.systemMessage.textContent = "";
    el.gearBadge.hidden = true;
  }, 4000);
}

/* ---- パネル（ログ／設定） ---- */
function openPanel(title) {
  setGearPanel(false); // 手帳・地図・ログ・設定を開いたらギアパネルは閉じる
  el.panelTitle.textContent = title;
  el.panelBody.innerHTML = "";
  el.panelOverlay.hidden = false;
  el.panelClose.focus();
}

function closePanel() {
  el.panelOverlay.hidden = true;
}

el.panelClose.addEventListener("click", closePanel);
el.panelOverlay.addEventListener("click", (ev) => {
  if (ev.target === el.panelOverlay) closePanel();
});

function openBacklog() {
  openPanel("ログ");
  if (state.backlog.length === 0) {
    const p = document.createElement("p");
    p.className = "backlog-empty";
    p.textContent = "まだ記録がない。";
    el.panelBody.appendChild(p);
    return;
  }
  state.backlog.forEach((entry) => {
    const div = document.createElement("div");
    div.className = "backlog-entry";
    if (entry.head) {
      const head = document.createElement("p");
      head.className = "backlog-head";
      head.textContent = entry.head;
      div.appendChild(head);
    }
    div.appendChild(document.createTextNode(entry.text));
    el.panelBody.appendChild(div);
  });
  // 最新の記録が見えるよう末尾へスクロール
  el.panelBody.scrollTop = el.panelBody.scrollHeight;
}

function openSettings() {
  openPanel("設定");

  const volumeRow = document.createElement("div");
  volumeRow.className = "settings-row";
  const volumeLabel = document.createElement("label");
  volumeLabel.htmlFor = "settings-volume";
  volumeLabel.textContent = "BGM音量";
  const volume = document.createElement("input");
  volume.type = "range";
  volume.id = "settings-volume";
  volume.className = "volume-range";
  volume.min = "0";
  volume.max = "100";
  volume.setAttribute("aria-label", "BGM音量");
  volume.addEventListener("input", () => setVolumeFromSlider(volume));
  volumeRow.append(volumeLabel, volume);

  const speedRow = document.createElement("div");
  speedRow.className = "settings-row";
  const speedLabel = document.createElement("label");
  speedLabel.htmlFor = "settings-text-speed";
  speedLabel.textContent = "テキスト速度";
  const speed = document.createElement("select");
  speed.id = "settings-text-speed";
  TEXT_SPEEDS.forEach((s) => {
    const opt = document.createElement("option");
    opt.value = String(s.value);
    opt.textContent = s.label;
    if (s.value === settings.textSpeed) opt.selected = true;
    speed.appendChild(opt);
  });
  speed.addEventListener("change", () => {
    settings.textSpeed = Number(speed.value);
    saveSettings();
    // 効き目がすぐ分かるよう、現在のページを新しい速度で表示し直す
    // （画像読み込み待ちの間は、順序保証のため表示し直さない）
    if (!pendingDisplay && paging.pages.length > 0) renderPage(paging.index);
  });
  speedRow.append(speedLabel, speed);

  const note = document.createElement("p");
  note.className = "settings-note";
  note.textContent = "本文をクリックすると、そのページの全文表示→次のページへ進みます。設定はこのブラウザに保存されます。";

  el.panelBody.append(volumeRow, speedRow, note);
  paintVolumeSlider(volume);
}

/* ---- セーブ／ロード（1スロット、IndexedDBのみ） ---- */
const SAVE_KEY = "setouchi-miotsukushi-save";

async function saveGame() {
  if (!state.sceneId) return;
  const visited = {};
  Object.entries(state.visited).forEach(([sceneId, set]) => {
    visited[sceneId] = [...set];
  });
  const data = {
    version: 1,
    savedAt: new Date().toISOString(),
    sceneId: state.sceneId,
    flags: [...state.flags],
    items: state.items.slice(),
    backlog: state.backlog,
    visited,
    currentLines: state.currentLines,
    sceneImageRestore: state.sceneImageRestore,
    currentSpeaker: state.currentSpeaker,
    currentExpression: state.currentExpression,
    pageIndex: paging.index,
    bgm: bgm.desired,
    visitedScenes: [...state.visitedScenes],
    ambience: ambience.desired,
  };
  if (await idbSet(SAVE_KEY, JSON.stringify(data))) {
    const scene = state.data.scenes[state.sceneId];
    showSystemMessage(`セーブした（${(scene && scene.place) || state.sceneId}）`);
  } else {
    showSystemMessage("セーブできなかった");
  }
}

async function loadGame() {
  const raw = await idbGet(SAVE_KEY);
  let data = null;
  try {
    data = JSON.parse(raw || "null");
  } catch (err) { data = null; }
  if (!data || !data.sceneId || !state.data.scenes[data.sceneId]) {
    showSystemMessage("セーブデータがない");
    return;
  }
  state.flags = new Set(data.flags || []);
  state.items = (data.items || []).slice();
  state.backlog = Array.isArray(data.backlog) ? data.backlog : [];
  state.visited = {};
  Object.entries(data.visited || {}).forEach(([sceneId, labels]) => {
    state.visited[sceneId] = new Set(labels);
  });
  // 旧セーブには無いので、その場合は現在シーンだけ既訪にする
  state.visitedScenes = new Set(data.visitedScenes || [data.sceneId]);
  enterScene(data.sceneId, {
    lines: data.currentLines || [],
    speaker: data.currentSpeaker || null,
    expression: data.currentExpression || null,
    bgm: data.bgm || undefined,
    pageIndex: data.pageIndex || 0,
    log: false,
  });
  // 初回1枚画の表示中にセーブされていたら、戻し先も復元する（ADR-0036）
  state.sceneImageRestore = data.sceneImageRestore || null;
  showSystemMessage("ロードした");
}

/* 起動時の読み込み（ADR-0030）:
 * 設定・音量をIndexedDBから読み、最初のシーン表示・BGM再生の前に
 * 反映する（boot() が await する）。読み込み完了前にユーザーが
 * 設定・音量を変えていたら、その新しい値を優先して上書きしない。
 * セーブはロード時に読むのでここでは触らない。 */
async function hydrateStorage() {
  const [idbSettings, idbAudio] = await Promise.all([
    idbGet(SETTINGS_KEY), idbGet(AUDIO_KEY),
  ]);

  if (idbSettings && !storageTouched.settings) {
    try {
      const saved = JSON.parse(idbSettings);
      if (TEXT_SPEEDS.some((s) => s.value === saved.textSpeed)) {
        settings.textSpeed = saved.textSpeed;
        const speedSelect = document.getElementById("settings-text-speed");
        if (speedSelect) speedSelect.value = String(settings.textSpeed);
      }
    } catch (err) { /* 壊れていれば既定値で進む */ }
  }

  if (idbAudio && !storageTouched.audio) {
    try {
      const saved = JSON.parse(idbAudio);
      if (typeof saved.volume === "number") bgm.volume = saved.volume;
      if (typeof saved.muted === "boolean") bgm.muted = saved.muted;
      applyVolume();
    } catch (err) { /* 壊れていれば既定値で進む */ }
  }
}

document.getElementById("notebook-button").addEventListener("click", () => openNotebook("evidence"));
document.getElementById("map-button").addEventListener("click", openMap);
document.getElementById("backlog-button").addEventListener("click", openBacklog);
document.getElementById("save-button").addEventListener("click", saveGame);
document.getElementById("load-button").addEventListener("click", loadGame);
document.getElementById("settings-button").addEventListener("click", openSettings);

// 検証・デバッグ用に現在の進行状態を公開する
window.__gameState = () => ({
  sceneId: state.sceneId,
  flags: [...state.flags],
  items: state.items.slice(),
  backlogLength: state.backlog.length,
  visited: Object.fromEntries(
    Object.entries(state.visited).map(([k, v]) => [k, [...v]])),
  textSpeed: settings.textSpeed,
  speaker: state.currentSpeaker,
  expression: state.currentExpression,
  sceneImageRestore: state.sceneImageRestore
    ? state.sceneImageRestore.image : null,
  textShown: el.textBody.textContent,
  textFull: linesToText(state.currentLines),
  textPageFull: typewriter.full,
  pageIndex: paging.index,
  pageCount: paging.pages.length,
  hasNextPage: hasNextPage(),
  pageIndicatorVisible: !el.pageIndicator.hidden,
  pendingImage: !!pendingDisplay,
  messageInProgress: messageInProgress(),
  commandsEnabled: !messageInProgress(),
  selected: state.selected,
  visitedScenes: [...state.visitedScenes],
  island: currentIsland(),
  mood: state.mood,
  ambience: ambience.current,
  deductionsUnlocked: (state.data.deductions || [])
    .filter(deductionUnlocked).map((d) => d.id),
  deductionsSolved: (state.data.deductions || [])
    .filter((d) => state.flags.has(d.id)).map((d) => d.id),
});

// 検証・デバッグ用にIndexedDB側の保存内容を公開する
window.__idbDump = async () => ({
  save: await idbGet(SAVE_KEY),
  settings: await idbGet(SETTINGS_KEY),
  audio: await idbGet(AUDIO_KEY),
});

document.addEventListener("keydown", (ev) => {
  if (!el.opening.hidden) return; // オープニング画面表示中はコマンド操作を受けない
  if (!el.panelOverlay.hidden) {
    if (ev.key === "Escape") closePanel();
    return; // パネル表示中はコマンド操作を受けない
  }
  const target = ev.target;
  if (target && target.closest &&
      target.closest("input, select, textarea")) return;
  if (gearPanelOpen()) {
    if (ev.key === "Escape") {
      setGearPanel(false);
      el.gearButton.focus();
    }
    // ギアパネル表示中はコマンド操作を受けない（Tabでの移動は許可）
    if (ev.key !== "Tab") return;
  }
  if (ev.key === "ArrowDown" || ev.key === "ArrowRight") {
    ev.preventDefault();
    if (messageInProgress()) return; // メッセージ中は選択を動かさない
    state.selected =
      (state.selected + 1) % Math.max(state.visibleCommands.length, 1);
    renderMenuSelection();
  } else if (ev.key === "ArrowUp" || ev.key === "ArrowLeft") {
    ev.preventDefault();
    if (messageInProgress()) return;
    const n = Math.max(state.visibleCommands.length, 1);
    state.selected = (state.selected - 1 + n) % n;
    renderMenuSelection();
  } else if (ev.key === "Enter" || ev.key === " ") {
    // ボタンにフォーカスがあるときはブラウザ標準のクリックに任せる（二重実行防止）
    if (target && target.closest && target.closest("button")) return;
    ev.preventDefault();
    // 表示途中はそのページの全文表示、続きがあれば次ページへ。
    // 最後のページまで読み終わってから、Enterでコマンド実行に戻る
    if (advanceText()) return;
    if (ev.key === "Enter") executeCommand(state.selected);
  }
});

/* オープニング画面の高さを、UI含めたゲーム画面全体の高さに合わせる。
 * ゲーム画面は開始まで hidden だが、最初のシーン（コマンド含む）は
 * boot() で描画済みなので、一瞬だけ表示状態にして実測する
 * （同一タスク内の切り替えなので画面には出ない）。
 * CSS側の概算だけだと、コマンドの折り返しやフォント差でずれるため。
 *
 * 注意（ADR-0037）: 最初のシーンを描画する前に同期してはいけない。
 * document.fonts.ready はシナリオ読み込みより先に解決することがあり、
 * その時点で測るとコマンド未描画の分だけ低い高さ（デスクトップで
 * 約133px、スマホで約182px低い）をオープニングに設定してしまい、
 * boot() の同期で戻るまでの間に背景画像がリサイズしてちらつく。
 * そのため boot() が初回シーン描画後に openingSyncReady を立てるまで
 * 同期を止め、オープニング自体も確定寸法になるまで隠しておく。 */
let openingSyncReady = false;

function syncOpeningHeight() {
  if (el.opening.hidden || !openingSyncReady) return;
  const wasHidden = el.gameScreen.hidden;
  if (wasHidden) {
    el.gameScreen.style.visibility = "hidden";
    el.gameScreen.hidden = false;
  }
  const height = el.gameScreen.getBoundingClientRect().height;
  if (wasHidden) {
    el.gameScreen.hidden = true;
    el.gameScreen.style.visibility = "";
  }
  if (height > 0) el.opening.style.height = `${height}px`;
}

window.addEventListener("resize", syncOpeningHeight);
if (document.fonts && document.fonts.ready) {
  document.fonts.ready.then(syncOpeningHeight);
}

/* オープニング背景（フェリー画）の読み込みを待つ。読み込み前に表示すると
 * グラデーションだけの画面に後から画像が差し込まれてポップインする。
 * 遅い回線でタイトル表示が引っ張られないよう上限を設け、超えたら
 * そのまま表示する（従来どおり後から画像が入るだけ）。 */
function waitOpeningBackground(timeoutMs) {
  const img = new Image();
  img.src = "img/scene/ferry.png";
  const loaded = img.decode
    ? img.decode().catch(() => {})
    : new Promise((resolve) => { img.onload = img.onerror = resolve; });
  return Promise.race([
    loaded,
    new Promise((resolve) => setTimeout(resolve, timeoutMs)),
  ]);
}

async function boot() {
  // 設定・音量のIndexedDB側の値を、最初の表示前に反映する
  await hydrateStorage();
  try {
    const res = await fetch("data/scenario.json");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    state.data = await res.json();
  } catch (err) {
    // エラーはオープニングの裏に隠さず、ゲーム画面を出して見せる
    el.opening.hidden = true;
    el.gameScreen.hidden = false;
    showLines([
      "シナリオデータ（data/scenario.json）を読み込めなかった。",
      "ローカルサーバー経由で開いているか確認してほしい（README参照）。",
      String(err),
    ], { log: false });
    return;
  }
  // オープニング画面表示中に全画像を先読みし、切替時の待ちをなくす
  preloadAllImages(state.data);
  enterScene(state.data.startScene);
  // ここで初めて実測同期を許可し、確定した高さにしてから表示する。
  // 表示前の同期・リサイズは openingSyncReady で止めてある（ADR-0037）
  openingSyncReady = true;
  syncOpeningHeight();
  await waitOpeningBackground(700);
  // 待っている間にリサイズされていた場合に備え、表示直前にもう一度合わせる
  syncOpeningHeight();
  el.opening.classList.add("is-ready");
  el.startButton.focus();
}

el.startButton.addEventListener("click", () => {
  bgm.started = true;
  el.opening.hidden = true;
  el.gameScreen.hidden = false;
  el.text.focus(); // Enter／スペースのページ送りをすぐ使えるように
  playBgm(bgm.desired);
  playAmbience(ambience.desired);
  // オープニングの裏で流れ終わっていた導入文は、開始後に流し直す
  if (!pendingDisplay && !typewriter.timer && state.currentLines.length > 0) {
    renderText(linesToText(state.currentLines));
  }
});

boot();
