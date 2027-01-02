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
 *       // 手帳コマンドはエンジンが必ず最後に自動追加する（ADR-0048）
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
 *         // "hotspot": {"x": 26, "y": 40, "w": 19, "h": 20} は
 *         // 「しらべる」コマンドの情景画上の当たり判定（画に対する
 *         // 相対％、ADR-0081）。画の上では虫眼鏡カーソルになり、
 *         // 当たると光る（ADR-0096）。クリック／タップで
 *         // サブコマンドと同じ実行になる
 *         // "restart": true のコマンドは進行状態を初期化して startScene へ戻る
 *       ]
 *     }
 *   }
 * }
 *
 * システム機能（ADR-0004）:
 * - バックログ: 表示したテキストと選んだコマンドを順に記録し「ログ」で一覧表示
 * - セーブ／ロード: 進行状態を IndexedDB（1スロット）に保存・復元
 *   （ADR-0030。PLiCyのクラウドセーブ対象に合わせIndexedDBのみ）。
 *   セーブには scenario.json 原文のハッシュ（scenarioVersion）を持ち、
 *   シナリオ更新後のロードでは本文・背景・場所を最新定義から取り直す
 *   （表示スナップショットのまま古い背景・文面が残るのを防ぐ）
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
 *   画面クリック／Enter／スペースで次のページへ進む（続きは▼で示す。
 *   「調べる」のズーム／切替画は最終ページでも▼を出し、最後の
 *   クリックで元に戻す＝ADR-0090）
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
  scenarioVersion: null, // scenario.json 原文のハッシュ（セーブ移行判定用）
  sceneId: null,
  flags: new Set(),
  items: [],
  selected: -1, // 未選択は -1（場面入場時は種類も対象も選ばない、ADR-0055）
  visibleCommands: [],
  commandCategory: null, // アイコンUIで展開中のカテゴリID（ADR-0047）
  commandCategorySceneId: null,
  commandGroups: [],     // 現在のコマンドをカテゴリ別に分けたもの
  backlog: [],          // {head, text} の配列
  visited: {},          // sceneId -> Set(コマンドlabel)
  currentLines: [],     // 現在表示中（または表示予定）のテキスト
  currentSpeaker: null, // 現在の話者ID
  currentExpression: null, // 現在の表情名
  displayedPortraitSrc: null, // 実際に画面に出ている人物画像
  displayedSceneSrc: null,    // 実際に画面に出ている背景画像
  sceneImageRestore: null,    // 初回1枚画の後に戻す情景 { image }（ADR-0036）
  visitedScenes: new Set(),   // 訪れたシーン（地図の既訪表示用）
  seenCommands: {},     // sceneId -> Set(一度メニューに出したコマンドlabel)（ADR-0043）
  freshCommands: {},    // sceneId -> Set(後から現れた未選択のコマンドlabel)＝「新」印
  notebookUnread: false, // 手帳に新しい記録があり、まだ開いていない（ADR-0043）
  // 反応から入った推理の問い（ADR-0044）。通常の「すいり」コマンドは
  // 選択肢をサブコマンドに直接並べるので、ここには入らない（ADR-0050）。
  // 旧セーブの asking もここへ復元し、推理アイコンの下に選択肢を出す
  asking: null,         // { id, sceneId, label, outcome }
  initialCommandCategory: null, // ロード直後に展開しておく種類（旧セーブ移行用）
  firstAnswers: {},     // 推理ID -> 最初の答えが正解だったか（ADR-0044）
  mood: null,                 // 現在の時間帯・天気（背景演出）
  ambience: null,             // 現在の環境音ID
};

/* コマンド選択が何で始まったか（ADR-0056）。マウス（ペン含む）の
 * ホバーで展開したときだけ、カーソルがコマンド領域（種類アイコン＋
 * サブコマンド欄）の外へ出たら未選択に戻す。キーボード・タップ・
 * 推理の問いや「見せる」の反応から強制的に展開した選択は、
 * カーソル移動では解除しない */
let commandSelectionSource = null; // "pointer" | "keyboard" | "touch" | "forced"
let lastCommandPointerType = null;
let lastCommandPointerDownAt = 0;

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
  eraCard: document.getElementById("era-card"),
  gameScreen: document.getElementById("game-screen"),
  startButton: document.getElementById("start-button"),
  continueButton: document.getElementById("continue-button"),
  continueNote: document.getElementById("continue-note"),
  extrasButton: document.getElementById("extras-button"),
  footerBar: document.getElementById("footer-bar"),
  gearButton: document.getElementById("gear-button"),
  gearPanel: document.getElementById("gear-panel"),
  gearClose: document.getElementById("gear-close"),
  gearBadge: document.getElementById("gear-badge"),
  muteButton: document.getElementById("mute-button"),
  volumeSlider: document.getElementById("volume-slider"),
  systemMessage: document.getElementById("system-message"),
  panelOverlay: document.getElementById("panel-overlay"),
  panel: document.getElementById("panel"),
  notebookFlip: document.getElementById("notebook-flip"),
  panelTitle: document.getElementById("panel-title"),
  panelBody: document.getElementById("panel-body"),
  panelClose: document.getElementById("panel-close"),
  sceneFx: document.getElementById("scene-fx"),
  sceneView: document.getElementById("scene-view"),
  hotspots: document.getElementById("scene-hotspots"),
  sceneCursor: document.getElementById("scene-cursor"),
  mapToast: document.getElementById("map-toast"),
};

/* フッターは画面下部に固定する（ADR-0060）。サブコマンドが増えて
 * コマンド部がフッターと重なりそうなときは、コマンド部全体を
 * 負マージンで押し上げて重ならないようにする。文章部と重なるのは
 * 構わない（コマンド部が前面、z-index は style.css 側）。
 * 上下の移動は margin-top の transition でアニメーションする。
 * 押し上げ量は「文章部の下端＋間隔8px＋コマンド部の高さ」という
 * レイアウト上の自然な下端から測るので、移動アニメーションの
 * 途中でも目標値がぶれない。
 * ただし高さは「実際に表示されている中身」だけで測る（ADR-0062）。
 * サブコマンド欄は未選択でも2行分の最小高さを確保している
 * （ADR-0055）ため、その空き領域まで含めて測ると、サブコマンドが
 * 出ていないときから押し上がって文章部に重なってしまう。
 * サブコマンドが出て高さが溢れるとき以外は重ならないようにする
 * （2026-12-25 安田指摘）。
 * 一方、展開中は最低でも2行分出た想定で測る（ADR-0071）。
 * 対象が1〜2件で1行分しか出ていないときに押し上げ量が小さいと、
 * 2行出る種類へカーソルを移すたびにコマンド部が上下してしまう。
 * 1行でも2行表示された形でアニメーション移動させる
 * （2026-12-26 安田指示）。未選択のときは従来どおりアイコン列
 * までで測り、文章部に重ならない形を維持する */
let commandShift = 0;
function commandContentHeight() {
  const categoryRow = el.menu.querySelector(".command-categories");
  const subBox = el.menu.querySelector(".command-subcommands");
  if (!categoryRow || !subBox) return el.menu.offsetHeight;
  if (!subBox.children.length) {
    return categoryRow.offsetTop + categoryRow.offsetHeight;
  }
  let bottom = 0;
  for (const child of subBox.children) {
    bottom = Math.max(bottom, child.offsetTop + child.offsetHeight);
  }
  const subStyle = getComputedStyle(subBox);
  const paddingBottom = parseFloat(subStyle.paddingBottom) || 0;
  // 展開中は最低2行分（ADR-0071）。サブコマンド欄の最小高さ
  // （2行分、ADR-0055）と、実際のボタンの高さから計算した
  // 2行分のうち大きい方を使う（文字サイズを大きくしたときは
  // ボタンが伸びるので後者が効く）
  const minHeight = parseFloat(subStyle.minHeight) || 0;
  let twoRowBottom = subBox.offsetTop + minHeight;
  const firstButton = subBox.querySelector(".command-subcommand");
  if (firstButton) {
    const gap = parseFloat(subStyle.rowGap) || 0;
    twoRowBottom = Math.max(twoRowBottom,
      subBox.offsetTop + firstButton.offsetHeight * 2 + gap +
        paddingBottom);
  }
  return Math.max(bottom + paddingBottom, twoRowBottom);
}
function adjustCommandPosition() {
  if (el.gameScreen.hidden) return;
  const footerRect = el.footerBar.getBoundingClientRect();
  if (!footerRect.height || !el.menu.offsetHeight) return;
  const naturalBottom = el.text.getBoundingClientRect().bottom + 8 +
    commandContentHeight();
  const next = Math.max(0, Math.ceil(naturalBottom - (footerRect.top - 8)));
  if (next === commandShift) return;
  commandShift = next;
  el.menu.style.marginTop = next ? `-${next}px` : "";
  el.menu.classList.toggle("is-shifted", next > 0);
}
window.addEventListener("resize", adjustCommandPosition);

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
// 文字の大きさ（ADR-0043）。本文・コマンド・パネルの文字に掛ける倍率
const TEXT_SCALES = [
  { value: 1, label: "標準" },
  { value: 1.15, label: "大" },
  { value: 1.3, label: "特大" },
];
const settings = { textSpeed: 12, textScale: 1 }; // 保存値は起動時に hydrateStorage() で反映

function applyTextScale() {
  document.documentElement.style.setProperty(
    "--text-scale", String(settings.textScale));
  // 文字が大きくなるとコマンド部も伸びるので押し上げ量を測り直す
  adjustCommandPosition();
}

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
    // ただし decode が返らない環境でテキストが止まらないよう、
    // 読み込み完了から3秒で諦めて完了扱いにする（進行不能防止）。
    const decodeThenFinish = () => {
      if (entry.img.decode) {
        const timer = setTimeout(() => finish(true), 3000);
        entry.img.decode().then(
          () => { clearTimeout(timer); finish(true); },
          () => { clearTimeout(timer); finish(true); });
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
  height: 0,       // 分割時の本文枠の高さ（リサイズ検知用、ADR-0043）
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
    if ((entry.image || null) !== state.displayedSceneSrc) {
      clearHotspotZoomImmediate();
    }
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

/* 「調べる」の対象ズームと、最後のクリックでの復帰（ADR-0083、
 * 復帰タイミングはADR-0090）。虫眼鏡ホットスポットでもコマンド
 * メニューの「調べる」でも、同じ対象を調べる結果としてそろえる。
 * 情景画が切り替わらない場合は対象部分をスケールアップして
 * 文章を読ませる。初回1枚画・演出切替で画が切り替わる場合は
 * ズームせず、切り替わった画をそのまま見せる。
 * どちらも自動では戻さない。文章が最後まで到達したら文章送り
 * アイコン（▼）を表示し続け、最後にもう一度クリック／タップ
 * （Enter／スペースでも可）したら、ズーム／切り替え画を
 * 元に戻す。途中で別のコマンドを選んだら、その操作を優先して
 * 復帰する（executeCommand）。ズーム中は Ken Burns を止める。
 * pendingExamineReturn はセーブしない（ズーム状態と同じ扱い）。 */
let hotspotZoom = null; // { label, scale, cx, cy }
let hotspotZoomReturnTimer = null;
let pendingExamineReturn = null;
// { label, kind: "zoom" | "image",
//   restoreImage, restorePlace, restoreSpeaker, restoreExpression }
const HOTSPOT_ZOOM_TRANSITION_MS = 650;

function reducedMotion() {
  return window.matchMedia &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function clearHotspotZoomImmediate() {
  clearTimeout(hotspotZoomReturnTimer);
  hotspotZoomReturnTimer = null;
  hotspotZoom = null;
  el.sceneImage.classList.remove("hotspot-zoomed");
  el.sceneImage.style.removeProperty("transform");
  el.sceneImage.style.removeProperty("transform-origin");
  el.sceneImage.style.removeProperty("transition");
}

/* 原点 fromOrigin（％）で効いている変換 matrix(a,b,c,d,e,f) を、
 * 見た目を変えずに原点 toOrigin（％）で効く変換へ書き換える
 * （ADR-0092）。原点の変更で画が跳ねたり、遷移中に原点が
 * 動いて軌道がカーブしたりしないよう、原点は遷移の前に
 * 対象位置へ固定し、遷移させるのは transform だけにする */
function matrixWithOrigin(matrix, fromOrigin, toOrigin) {
  const [a, b, c, d, e, f] = matrix;
  const w = el.sceneImage.offsetWidth;
  const h = el.sceneImage.offsetHeight;
  const dx = (fromOrigin.x - toOrigin.x) / 100 * w;
  const dy = (fromOrigin.y - toOrigin.y) / 100 * h;
  const e2 = e + dx - (a * dx + c * dy);
  const f2 = f + dy - (b * dx + d * dy);
  return `matrix(${a}, ${b}, ${c}, ${d}, ${e2}, ${f2})`;
}

function beginHotspotZoomReturn() {
  if (!hotspotZoom) return;
  const { cx, cy } = hotspotZoom;
  hotspotZoom = null;
  if (reducedMotion()) {
    clearHotspotZoomImmediate();
    return;
  }
  // Ken Burns の開始位置へ戻してからアニメーションを再開し、
  // 復帰で画が跳ねないようにする。原点は対象位置のまま変えず、
  // Ken Burns 開始位置（原点中央）と見た目が同じ変換を
  // 対象原点で表して、直線的に戻す（ADR-0092）
  const w = el.sceneImage.offsetWidth;
  const h = el.sceneImage.offsetHeight;
  el.sceneImage.style.transform = matrixWithOrigin(
    [1.04, 0, 0, 1.04, 1.04 * 0.006 * w, 1.04 * 0.004 * h],
    { x: 50, y: 50 }, { x: cx, y: cy });
  clearTimeout(hotspotZoomReturnTimer);
  hotspotZoomReturnTimer = setTimeout(() => {
    hotspotZoomReturnTimer = null;
    if (!hotspotZoom) {
      clearHotspotZoomImmediate();
      updateCommandAvailability();
    }
  }, HOTSPOT_ZOOM_TRANSITION_MS + 40);
}

/* 「調べる」のズーム／切り替え画を元に戻す（ADR-0090）。
 * 最後のクリック、または別のコマンド選択（操作優先）で呼ぶ。
 * 戻したら true。ズームの復帰遷移は beginHotspotZoomReturn が
 * 引き継ぎ、切り替え画は元の画・場所・人物へ即時に戻す。 */
function returnExamine() {
  if (!pendingExamineReturn && !hotspotZoom) return false;
  const pending = pendingExamineReturn;
  pendingExamineReturn = null;
  if (!pending || pending.kind === "zoom") {
    beginHotspotZoomReturn();
  } else {
    clearHotspotZoomImmediate();
    state.sceneImageRestore = null;
    if (pending.restoreImage) {
      el.sceneImage.src = pending.restoreImage;
      el.sceneImage.hidden = false;
      state.displayedSceneSrc = pending.restoreImage;
    } else {
      el.sceneImage.hidden = true;
      el.sceneImage.removeAttribute("src");
      state.displayedSceneSrc = null;
    }
    el.place.textContent = pending.restorePlace || "";
    portraitPlan(pending.restoreSpeaker,
      pending.restoreExpression).apply();
  }
  updatePageIndicator();
  return true;
}

/* この「調べる」で、文章を読み終えた後の最後のクリックで
 * 戻すべき状態を、実行前の画面から作る（ADR-0090）。
 * ズームする場合は kind:"zoom"。初回1枚画・演出切替で画が
 * 切り替わる場合は kind:"image" で、戻し先は実行前の画・
 * 場所・人物（前回の初回1枚画が残っていた場合は、その
 * 戻し先である通常の情景画とシーン既定の場所・人物）。
 * 移動（goto）や、切り替わりが通常画への復帰だけの場合は
 * 戻す対象にしない。 */
function examineReturnFor(cmd, lines, showFirstTimeImage, zoomTarget) {
  if (!cmd.hotspot || commandCategoryId(cmd) !== "search" ||
      cmd.ask || cmd.show || cmd.goto) return null;
  if (zoomTarget) return { label: cmd.label, kind: "zoom" };
  const scene = state.data && state.sceneId
    ? state.data.scenes[state.sceneId] : null;
  const baseImage = state.sceneImageRestore
    ? state.sceneImageRestore.image : state.displayedSceneSrc;
  let finalImage = showFirstTimeImage ? cmd.firstTimeImage : baseImage;
  (lines || []).forEach((entry) => {
    if (entry && typeof entry === "object" && "image" in entry) {
      finalImage = entry.image || null;
    }
  });
  if (!showFirstTimeImage && finalImage === baseImage) return null;
  if (state.sceneImageRestore) {
    return {
      label: cmd.label, kind: "image",
      restoreImage: baseImage,
      restorePlace: scene ? (scene.place || "") : "",
      restoreSpeaker: scene ? (scene.speaker || null) : null,
      restoreExpression: scene ? (scene.expression || null) : null,
    };
  }
  return {
    label: cmd.label, kind: "image",
    restoreImage: baseImage,
    restorePlace: el.place.textContent,
    restoreSpeaker: state.currentSpeaker,
    restoreExpression: state.currentExpression,
  };
}

function applyHotspotZoom(cmd) {
  const hs = cmd.hotspot;
  if (!hs || !state.displayedSceneSrc || el.sceneImage.hidden) return;
  clearTimeout(hotspotZoomReturnTimer);
  hotspotZoomReturnTimer = null;
  const cx = hs.x + hs.w / 2;
  const cy = hs.y + hs.h / 2;
  // 小さい対象ほど寄るが、画が荒れすぎないよう1.45〜2.0倍に収める
  const scale = Math.min(2.0,
    Math.max(1.45, 60 / Math.max(hs.w, hs.h)));
  // 対象中心を画面中央へ65%寄せる。ただし拡大した画の外側
  // （何もない部分）が見えない範囲に収める
  const clampShift = (center) => {
    const desired = center + (50 - center) * 0.65;
    const shift = desired - center;
    const min = 100 - scale * 100 - (center - scale * center);
    const max = -(center - scale * center);
    return Math.min(max, Math.max(min, shift));
  };
  const dx = clampShift(cx);
  const dy = clampShift(cy);
  if (!reducedMotion()) {
    // 最初から対象位置を原点にして直線的に寄る（ADR-0092）。
    // 現在の見た目（Ken Burns の途中、または前回ズームの途中）を
    // 対象原点で表した変換を遷移なしで固定してから、原点を
    // 変えずに transform だけを目標へ遷移させる。
    // 現在位置は Ken Burns を止める（クラス付与）前に読む
    const computed = getComputedStyle(el.sceneImage);
    const nums = /matrix\(([^)]+)\)/.exec(computed.transform);
    const origin = computed.transformOrigin.split(/\s+/).map(parseFloat);
    const w = el.sceneImage.offsetWidth;
    const h = el.sceneImage.offsetHeight;
    el.sceneImage.classList.add("hotspot-zoomed");
    el.sceneImage.style.transition = "none";
    el.sceneImage.style.transformOrigin = `${cx}% ${cy}%`;
    el.sceneImage.style.transform = nums
      ? matrixWithOrigin(nums[1].split(",").map(Number),
          { x: origin[0] / w * 100, y: origin[1] / h * 100 },
          { x: cx, y: cy })
      : "scale(1)";
    void el.sceneImage.offsetWidth; // 遷移の開始位置を確定させる
    el.sceneImage.style.removeProperty("transition");
  } else {
    el.sceneImage.classList.add("hotspot-zoomed");
    el.sceneImage.style.transformOrigin = `${cx}% ${cy}%`;
  }
  el.sceneImage.style.transform =
    `translate(${dx}%, ${dy}%) scale(${scale})`;
  hotspotZoom = { label: cmd.label, scale, cx, cy };
}

/* このコマンドで情景画が切り替わるか。切り替わる場合は
 * 対象ズームをせず、切り替わった画をそのまま見せる（ADR-0083） */
function commandChangesSceneImage(cmd, lines, showFirstTimeImage) {
  if (cmd.goto || showFirstTimeImage) return true;
  // 前の初回1枚画から通常の情景画へ戻す場合も画が変わる
  if (state.sceneImageRestore) return true;
  const scene = state.data && state.sceneId
    ? state.data.scenes[state.sceneId] : null;
  if (!scene || !scene.image ||
      state.displayedSceneSrc !== scene.image) return true;
  return (lines || []).some((entry) =>
    entry && typeof entry === "object" && "image" in entry &&
    entry.image !== state.displayedSceneSrc);
}

/* 情景画の上の虫眼鏡カーソル（ADR-0096）。
 * デスクトップ（マウス／ペン）では、情景画の上にカーソルがある間
 * ずっと虫眼鏡にして「画は調べられるものだ」と気づかせる。
 * 調べられる場所（ホットスポット）に当たったら虫眼鏡自体が光る。
 * ネイティブカーソルは光らせられないため、自前要素
 * （#scene-cursor）をカーソル位置に追従させ、画の上では
 * ネイティブカーソルを消す（html.scene-cursor-enabled）。
 * コマンド・文章・ボタン・モーダル等の上では要素を隠して
 * ネイティブカーソルに戻す。スマホ（タッチ）はカーソルがない
 * ので出さず、薄いマーカー（ADR-0081）を維持する */
const sceneCursorEnabled = !!el.sceneCursor &&
  window.matchMedia("(hover: hover) and (pointer: fine)").matches;
if (sceneCursorEnabled) {
  document.documentElement.classList.add("scene-cursor-enabled");
}
let lastScenePointer = null; // { clientX, clientY } 画の上にいるときだけ

function hideSceneCursor() {
  lastScenePointer = null;
  if (el.sceneCursor) {
    el.sceneCursor.hidden = true;
    el.sceneCursor.classList.remove("is-glowing");
  }
}

/* 最後に記録したカーソル位置で発光状態を判定し直す。
 * ホットスポットの再描画（メッセージ開始・ズーム等）で
 * カーソルが止まったまま有効／無効が変わっても、光りが
 * 古い状態のまま残らないようにする */
function refreshSceneCursorGlow() {
  if (!sceneCursorEnabled || !lastScenePointer || el.sceneCursor.hidden) {
    return;
  }
  const under = document.elementFromPoint(
    lastScenePointer.clientX, lastScenePointer.clientY);
  const btn = under && under.closest
    ? under.closest(".scene-hotspot") : null;
  el.sceneCursor.classList.toggle("is-glowing",
    !!btn && !btn.disabled &&
    !el.hotspots.classList.contains("hotspots-disabled"));
}

if (sceneCursorEnabled) {
  document.addEventListener("pointermove", (ev) => {
    if (ev.pointerType === "touch" ||
        !el.sceneView.contains(ev.target)) {
      hideSceneCursor();
      return;
    }
    lastScenePointer = { clientX: ev.clientX, clientY: ev.clientY };
    const rect = el.sceneView.getBoundingClientRect();
    // レンズ中心（SVG内 14,14）をカーソル位置に合わせる
    el.sceneCursor.style.transform =
      `translate(${ev.clientX - rect.left - 14}px, ` +
      `${ev.clientY - rect.top - 14}px)`;
    el.sceneCursor.hidden = false;
    refreshSceneCursorGlow();
  }, { passive: true });
  document.addEventListener("pointerdown", (ev) => {
    if (ev.pointerType === "touch") hideSceneCursor();
  }, { passive: true });
  el.sceneView.addEventListener("pointerleave", hideSceneCursor);
  window.addEventListener("blur", hideSceneCursor);
}

/* 情景画の上の「調べる」ホットスポット（ADR-0081、カーソルはADR-0096）。
 * シナリオの「しらべる」コマンドに hotspot 座標（画に対する相対％）
 * があるものだけ、画の上に透明なボタンを置く。画の上に虫眼鏡
 * アイコン／マーカーは置かず、調べられる場所では虫眼鏡カーソルが
 * 光って対象名が出る。クリック／タップでサブコマンドと
 * 同じ executeCommand を呼ぶ（本文・フラグ・証拠品・既読✓・「新」印
 * はコマンド経由とまったく同じ）。
 * メッセージが続く間は無効化して素通しし、画面クリックの本文送り
 * （ADR-0076）を優先する。初回1枚画や演出切替で情景画が差し替わって
 * いる間は座標が合わないので出さない。スマホ（ホバーなし）では
 * 薄い虫眼鏡マーカーを常時出して、タップできる場所が分かるように
 * する（style.css）。 */
function renderHotspots() {
  if (!el.hotspots) return;
  const scene = state.data && state.sceneId
    ? state.data.scenes[state.sceneId] : null;
  // ズーム中・復帰中は画と座標が合わないので無効にする（ADR-0083）
  const disabled = messageInProgress() ||
    el.sceneImage.classList.contains("hotspot-zoomed");
  el.hotspots.innerHTML = "";
  el.hotspots.classList.toggle("hotspots-disabled", disabled);
  if (!scene) return;
  if (scene.image && state.displayedSceneSrc !== scene.image) return;
  if (!scene.image && state.displayedSceneSrc) return;
  state.visibleCommands.forEach((cmd, index) => {
    const hs = cmd.hotspot;
    if (!hs || commandCategoryId(cmd) !== "search") return;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "scene-hotspot";
    btn.dataset.label = cmd.label;
    btn.dataset.commandIndex = String(index);
    btn.style.left = `${hs.x}%`;
    btn.style.top = `${hs.y}%`;
    btn.style.width = `${hs.w}%`;
    btn.style.height = `${hs.h}%`;
    btn.disabled = disabled;
    const visited = isVisited(cmd);
    const fresh = isFresh(cmd);
    if (visited) btn.classList.add("visited");
    if (fresh) btn.classList.add("fresh");
    btn.setAttribute("aria-label", cmd.label +
      (visited ? "（選択済み）" : fresh ? "（新しい）" : ""));
    const marker = document.createElement("span");
    marker.className = "scene-hotspot-marker";
    marker.setAttribute("aria-hidden", "true");
    marker.innerHTML =
      '<svg viewBox="0 0 24 24" focusable="false">' +
      '<circle cx="10.6" cy="10.6" r="6.1"/>' +
      '<path d="M8.2 8.4a3.4 3.4 0 0 1 2-1.6"/>' +
      '<path d="M15.2 15.2 20 20"/></svg>';
    if (fresh) {
      const badge = document.createElement("span");
      badge.className = "scene-hotspot-badge";
      badge.textContent = "新";
      marker.appendChild(badge);
    }
    btn.appendChild(marker);
    const name = document.createElement("span");
    name.className = "scene-hotspot-name";
    name.setAttribute("aria-hidden", "true");
    name.textContent = commandTargetLabel(cmd);
    btn.appendChild(name);
    btn.addEventListener("click", () => executeCommand(index));
    el.hotspots.appendChild(btn);
  });
  // 有効／無効が変わっても虫眼鏡の光りが古いまま残らないように
  refreshSceneCursorGlow();
}

/* コマンドボタンの有効／無効を現在のメッセージ状態に合わせる。
 * 「もちもの」もコマンドメニューの一員として同じ扱いにする
 * （途中で開くと表示中のメッセージが置き換わってしまうため）。
 * ヘッダーのシステムメニュー（ログ／セーブ／ロード／設定）は
 * メッセージ途中でも使える（読み返し・中断・速度変更のため）。 */
function updateCommandAvailability() {
  const disabled = messageInProgress();
  el.menu.classList.toggle("commands-disabled", disabled);
  renderHotspots();
  [...el.menu.querySelectorAll("button")].forEach((btn) => {
    btn.disabled = disabled;
    if (disabled) {
      btn.setAttribute("aria-disabled", "true");
    } else {
      btn.removeAttribute("aria-disabled");
    }
  });
}

function updatePageIndicator() {
  // 続きがあり、現在ページが全文表示済みのとき▼を出す。
  // 「調べる」のズーム／切り替え画が残っている最終ページでも、
  // 最後のクリックで元に戻ることを知らせるため▼を出し続ける
  // （ADR-0090）
  const show = (hasNextPage() || !!pendingExamineReturn) &&
    !typewriter.timer && !pendingDisplay;
  el.pageIndicator.hidden = !show;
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
  paging.height = el.text.clientHeight;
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

/* 画面のどこをクリック／タップしても本文送り（全文表示→次ページ、
 * ADR-0076）。「調べる」の最終ページでは最後のクリックで
 * ズーム／切り替え画を元に戻す（ADR-0090）。ただし操作要素（有効なボタン・リンク・入力欄など）と、
 * オープニング／パネル（手帳含む）／ギアパネル表示中は送らない。
 * ギアパネル表示中の外側クリックはパネルを閉じるだけにする。
 * 無効化されたコマンドアイコン上は送る（メッセージ中は押せないため）。
 * 捕捉段階で判定するのは、コマンド実行で新しいメッセージが始まった
 * 同じクリックで、その文章まで送ってしまわないため。
 * テキストをドラッグで選択した直後のクリックでも送らない。 */
document.addEventListener("click", (ev) => {
  if (!el.opening.hidden || !el.panelOverlay.hidden) return;
  if (gearPanelOpen()) return;
  // 文章が最後まで到達し、「調べる」のズーム／切り替え画が
  // 残っていたら、最後のクリックで元に戻す（ADR-0090）。
  // 操作要素のクリックはその操作を優先する（下の判定と同じ）
  if (!messageInProgress() && !pendingExamineReturn) return;
  const target = ev.target;
  if (target && target.closest &&
      target.closest("button:not(:disabled), a, input, select, textarea, " +
        "summary, [contenteditable]")) return;
  const selection = window.getSelection && window.getSelection();
  if (selection && !selection.isCollapsed && selection.toString()) return;
  if (!messageInProgress()) {
    returnExamine();
    return;
  }
  advanceText();
}, true);

/* 幅が変わったら再分割し、読んでいた位置のページへ戻る */
/* 読んでいた位置を保ったまま再分割する（幅の変化・文字の大きさ変更） */
function repaginateKeepingPosition() {
  if (!paging.full || pendingDisplay) return;
  const offset = paging.pages[paging.index]
    ? paging.pages[paging.index].start : 0;
  const wasTyping = !!typewriter.timer;
  paginateText(paging.full);
  let index = paging.pages.findIndex((p) => offset < p.end);
  if (index < 0) index = paging.pages.length - 1;
  renderPage(index, !wasTyping);
}

let resizeTimer = null;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (!paging.full) return;
    // 幅が変わるか、スマホの縦幅で本文の行数が変わったら分け直す（ADR-0043）
    if (el.textBody.clientWidth === paging.width &&
        el.text.clientHeight === paging.height) return;
    repaginateKeepingPosition();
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
      // decode が返らない環境でも人物が消えたままにならないよう上限を設ける
      setTimeout(show, 3000);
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
  // baseLabel は旧形式（「みせる：和子」等）で既読だったセーブとの互換用。
  // 新形式では人物×証拠品ごとの label だけを記録する（ADR-0050）
  return !!(set && (set.has(cmd.label) ||
    (cmd.baseLabel && set.has(cmd.baseLabel))));
}

function markVisited(cmd) {
  if (!state.visited[state.sceneId]) state.visited[state.sceneId] = new Set();
  state.visited[state.sceneId].add(cmd.label);
  const fresh = state.freshCommands[state.sceneId];
  if (fresh) {
    fresh.delete(cmd.label);
    if (cmd.baseLabel) fresh.delete(cmd.baseLabel);
  }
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
    // 長いラベルは中身が分かりにくいので短くする（ADR-0043）
    label: "てちょう",
    system: true, // 既読マーク・ログ対象外のシステムコマンド
    notebook: true, // 新しい記録の印はこのコマンドだけに付ける
    action() { openNotebook("evidence"); },
  };
}

/* 「新」印（ADR-0043）: そのシーンで一度メニューを出した後に、
 * フラグや持ち物で新しく現れたコマンドに付ける。選ぶまで残る。
 * シーンに初めて入ったときのコマンドは全部新しいので付けない。 */
function updateFreshCommands(sceneId, commands) {
  const seen = state.seenCommands[sceneId];
  if (!state.freshCommands[sceneId]) state.freshCommands[sceneId] = new Set();
  const fresh = state.freshCommands[sceneId];
  if (seen) {
    commands.forEach((cmd) => {
      if (cmd.baseLabel) {
        // 展開したサブコマンド（人物×証拠品／推理の選択肢、ADR-0050）。
        // 相手・問い自体が新しく現れたときは baseLabel に印を付け、
        // 種類アイコンにだけ「新」を出す。サブコマンドの代表1つに
        // 出すと、推理では1つ目の選択肢に必ず付いて見えるため
        // （2026-12-25 安田指摘、ADR-0066）。相手が既知で
        // 証拠品だけ増えたときは、その組み合わせに印を付ける
        if (!seen.has(cmd.baseLabel)) fresh.add(cmd.baseLabel);
        else if (!cmd.system && !seen.has(cmd.label)) fresh.add(cmd.label);
      } else if (!cmd.system && !seen.has(cmd.label)) {
        fresh.add(cmd.label);
      }
    });
  }
  const next = seen || new Set();
  commands.forEach((cmd) => {
    if (cmd.baseLabel) next.add(cmd.baseLabel);
    if (!cmd.system) next.add(cmd.label);
  });
  state.seenCommands[sceneId] = next;
}

/* サブコマンド自体に「新」印を出すか。その組み合わせ・コマンド自体が
 * 新しく現れたときと、再実行を促すときだけ。相手・問い自体が新しい
 * こと（baseLabel の印）は種類アイコン側でだけ知らせる（ADR-0066） */
function isFresh(cmd) {
  // 条件がそろって初めて効く見せる／突きつけるを、効かないうちに
  // 試して既読✓が付いている場合は、もう一度試せるよう「新」にする
  // （expandSceneCommands の retryFresh、ADR-0053）
  if (cmd.retryFresh) return true;
  const fresh = state.freshCommands[state.sceneId];
  return !!fresh && (!cmd.system || !!cmd.baseLabel) &&
    fresh.has(cmd.label) && !isVisited(cmd);
}

/* 種類アイコンに「新」バッジを出すか。サブコマンド自体の新しさに加え、
 * 相手・問い自体が新しく現れたこと（baseLabel の印）もここで知らせる */
function categoryHasFresh(group) {
  const fresh = state.freshCommands[state.sceneId];
  return group.entries.some(({ cmd }) => isFresh(cmd) ||
    (!!fresh && !!cmd.baseLabel && fresh.has(cmd.baseLabel)));
}

/* ---- アイコンベースのコマンドUI（ADR-0047） ----
 * コマンドの label（例「はなす：和子」）は従来どおりシナリオ側の
 * 識別子として残し、表示だけを「種類のアイコン＋対象のサブコマンド」
 * に分ける。セーブの既読・新印・みせる／推理途中の label 参照は
 * 変えないので、旧セーブもそのまま読める。
 * アイコンは外部素材を使わず、丸みのある線画SVGで描く
 * （2026-12-24 安田指示で丸っこくし、余白も広く取った。ADR-0048）。
 * 種類名も円形アイコンの中に収める（同日夜の追加指示。ADR-0049）。 */
const COMMAND_CATEGORIES = [
  {
    id: "move", prefix: "いどう", label: "移動",
    icon: '<path d="M12 20.6c-3.9-3.4-6.2-6.6-6.2-9.8a6.2 6.2 0 1 1 12.4 0c0 3.2-2.3 6.4-6.2 9.8z"/><circle cx="12" cy="10.8" r="2.5"/>',
  },
  {
    id: "talk", prefix: "はなす", label: "話す",
    icon: '<rect x="3.8" y="4.8" width="16.4" height="11.4" rx="5.7"/><path d="M9.2 16.2 8 20l4.6-3.8"/><circle cx="8.6" cy="10.5" r="0.9" fill="currentColor" stroke="none"/><circle cx="12" cy="10.5" r="0.9" fill="currentColor" stroke="none"/><circle cx="15.4" cy="10.5" r="0.9" fill="currentColor" stroke="none"/>',
  },
  {
    id: "search", prefix: "しらべる", label: "調べる",
    icon: '<circle cx="10.6" cy="10.6" r="6.1"/><path d="M8.2 8.4a3.4 3.4 0 0 1 2-1.6"/><path d="M15.2 15.2 20 20"/>',
  },
  {
    id: "show", prefix: "みせる", label: "見せる",
    icon: '<path d="M3.4 12c2.5-3.9 5.4-5.9 8.6-5.9s6.1 2 8.6 5.9c-2.5 3.9-5.4 5.9-8.6 5.9s-6.1-2-8.6-5.9z"/><circle cx="12" cy="12" r="2.8"/>',
  },
  {
    id: "deduce", prefix: "すいり", label: "推理",
    icon: '<path d="M9.6 18.2h4.8M10.6 20.8h2.8"/><path d="M12 3.6a6 6 0 0 1 3.4 10.9c-.7.6-1 1.2-1.1 2.1h-4.6c-.1-.9-.4-1.5-1.1-2.1A6 6 0 0 1 12 3.6z"/><path d="M4.6 6.2 6 7.4M19.4 6.2 18 7.4"/>',
  },
  {
    id: "confront", prefix: "つきつける", label: "突きつける",
    icon: '<path d="M7 3.8h6.6L18 8.2v9.6a2.8 2.8 0 0 1-2.8 2.8H7a2.8 2.8 0 0 1-2.8-2.8V6.6A2.8 2.8 0 0 1 7 3.8z"/><path d="M13.4 3.9v3.7a1.4 1.4 0 0 0 1.4 1.4h3.1"/><path d="M12 10.4v3.9"/><circle cx="12" cy="17.2" r="0.9" fill="currentColor" stroke="none"/>',
  },
  {
    id: "eat", prefix: "たべる", label: "食べる",
    icon: '<path d="M3.8 12.2h16.4a8.2 8.2 0 0 1-16.4 0z"/><path d="M8.6 20.4h6.8"/><path d="M9 8.8c0-1.7 1.9-1.7 1.9-3.4M14.2 8.8c0-1.7 1.9-1.7 1.9-3.4"/>',
  },
  {
    id: "other", prefix: null, label: "その他",
    icon: '<circle cx="5" cy="12" r="1.9" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.9" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.9" fill="currentColor" stroke="none"/>',
  },
  {
    // 手帳は必ず表示し、コマンド列の一番最後に置く（2026-12-24 安田指示）
    id: "notebook", prefix: null, label: "手帳",
    icon: '<path d="M12 6.2C10.2 4.6 7.8 4 5 4.2v13c2.8-.2 5.2.4 7 2 1.8-1.6 4.2-2.2 7-2v-13c-2.8-.2-5.2.4-7 2z"/><path d="M12 6.2v13"/>',
  },
];

function commandCategoryId(cmd) {
  if (cmd.notebook) return "notebook";
  if (cmd.category) return cmd.category;
  const prefix = String(cmd.label || "").split("：")[0];
  const def = COMMAND_CATEGORIES.find((c) => c.prefix === prefix);
  return def ? def.id : "other";
}

function commandTargetLabel(cmd) {
  if (cmd.notebook) return "手帳を開く";
  if (cmd.displayLabel) return cmd.displayLabel;
  const label = String(cmd.label || "");
  const at = label.indexOf("：");
  return at >= 0 ? label.slice(at + 1) : label;
}

/* コマンド階層は2階層まで（2026-12-24 安田指示、ADR-0050）。
 * 「見せる」→人物→証拠品、「推理」→問い→選択肢のような3階層にせず、
 * アイコンを展開したサブコマンド自体が実行対象になるよう展開する。
 * - みせる／つきつける: 持っている証拠品ごとに「和子に半券」を並べる
 * - すいり: 問いを見出しにして、選択肢を直接並べる
 * シナリオ側のコマンド定義（label・show・ask）は変えない。 */
function deductionOutcome(cmd) {
  return {
    label: cmd.label, setFlag: cmd.setFlag, giveItem: cmd.giveItem,
    goto: cmd.goto, successLines: cmd.successLines,
    speaker: cmd.goto ? cmd.speaker : undefined,
    expression: cmd.goto ? cmd.expression : undefined,
  };
}

function deductionChoiceCommands(ded, baseLabel, outcome, pendingAsk) {
  return ded.choices.map((choice) => ({
    label: choice.label, choice, category: "deduce", system: true,
    deductionId: ded.id, question: ded.question,
    baseLabel, outcome, pendingAsk: !!pendingAsk,
  }));
}

function expandSceneCommands(commands) {
  const out = [];
  commands.forEach((cmd) => {
    if (cmd.show) {
      const person = commandTargetLabel(cmd);
      const prefix = String(cmd.label || "").split("：")[0];
      state.items.forEach((itemId) => {
        const name = (state.data.items[itemId] || {}).name || itemId;
        const entry = {
          ...cmd,
          label: `${prefix}：${person}に${name}`,
          baseLabel: cmd.label,
          showItemId: itemId,
          displayLabel: `${person}に${name}`,
          lines: undefined, // 選択画面用の促し文は直接実行では出さない
        };
        // 条件不足のうちに見せて既読✓が付き、条件がそろっても
        // ✓のままだと再実行に気づけない（第4章で潮見表を先に
        // 藤堂へ見せた場合など、2026-12-24 安田報告「推理が出て
        // こない」）。進行する反応（推理へ入る／フラグが立つ）が
        // まだ効いていない組み合わせだけ、✓でなく「新」にする。
        // 未実行の組み合わせには付けない（答えが漏れるため）
        const reaction = (cmd.show.reactions || [])
          .find((r) => reactionMatches(r, itemId));
        const progressPending = reaction &&
          !(state.asking && reaction.ask === state.asking.id) &&
          ((reaction.ask && !state.flags.has(reaction.ask)) ||
            (reaction.setFlag && !state.flags.has(reaction.setFlag)));
        entry.retryFresh = !!(progressPending && isVisited(entry));
        out.push(entry);
      });
      return;
    }
    if (cmd.ask) {
      const ded = findDeduction(cmd.ask);
      if (ded) {
        out.push(...deductionChoiceCommands(
          ded, cmd.label, deductionOutcome(cmd), false));
        return;
      }
    }
    out.push(cmd);
  });
  // 反応から入った推理（藤堂に潮見表を見せた後など）と、旧セーブの
  // 推理途中は、シーンのコマンドに無い問いでも選択肢を推理の下に出す
  if (state.asking && state.asking.sceneId === state.sceneId &&
      !out.some((cmd) => cmd.deductionId === state.asking.id)) {
    const ded = findDeduction(state.asking.id);
    if (ded) {
      out.push(...deductionChoiceCommands(
        ded, state.asking.label, state.asking.outcome, true));
    }
  }
  return out;
}

/* サブコマンドを選んだら、サブコマンドを消して未選択に戻す
 * （2026-12-26 安田指示、ADR-0069）。展開したままだと、押し上がった
 * コマンド部が文章部に重なって、表示された文章が隠れることがある。
 * 例外は作らない。推理の誤答・「見せる」の無反応・推理への突入でも
 * 一旦閉じ、文章を読み終えてから種類アイコンに触れて選び直す
 * （推理の問い自体は state.asking に残り、推理アイコンから開ける）。
 * 次の renderMenu でこの未選択をそのまま描くため、場面IDも合わせて
 * おく（renderMenu の「消えた種類は先頭へ」の補完を働かせない）。 */
function clearCommandSelectionNext() {
  state.commandCategory = null;
  state.commandCategorySceneId = state.sceneId;
  state.selected = -1;
  commandSelectionSource = null;
}

function groupCommands(commands) {
  return COMMAND_CATEGORIES
    .map((def) => ({
      def,
      entries: commands
        .map((cmd, index) => ({ cmd, index }))
        .filter(({ cmd }) => commandCategoryId(cmd) === def.id),
    }))
    .filter((group) => group.entries.length > 0);
}

function commandCategoryIcon(def, withLabel = false) {
  const span = document.createElement("span");
  span.setAttribute("aria-hidden", "true");
  if (def.id === "notebook") {
    // 手帳だけは丸アイコンにせず、アニメ調の手帳と万年筆の絵に
    // する（2026-12-26 安田が候補5案から3番を選択、ADR-0070。
    // 同日に「縦に細長い」と指摘され、正方形に近い形に作り直し、
    // ADR-0072。さらに実際の手帳と開き方が左右逆だと指摘され、
    // 絵を左右反転して右から左に開く向きにした、ADR-0073）。
    // 実際の手帳の縮小（ADR-0067）は細かすぎて
    // ごちゃごちゃしたため置き換え。ペンがあることで書き込んで
    // いるイメージが伝わる、というのが選択理由。
    // 押すとそのまま手帳が開き、サブコマンドは出さない
    span.className = "command-notebook-icon";
    span.innerHTML =
      '<span class="notebook-float">' +
      '<span class="notebook-float-lift">' +
      '<img class="notebook-float-book" alt="" draggable="false" ' +
      'src="img/ui/notebook-icon.png?v=20261226f">' +
      "</span>" +
      '<span class="notebook-float-shadow"></span>' +
      "</span>";
  } else {
    span.className = "command-category-icon";
    span.innerHTML =
      `<svg viewBox="0 0 24 24" focusable="false">${def.icon}</svg>`;
  }
  // 手帳は絵で分かるので、下の「手帳」の文字は出さない
  // （2026-12-25 安田指示、ADR-0067・ADR-0070）
  if (withLabel && def.id !== "notebook") {
    const label = document.createElement("span");
    label.className = "command-category-label" +
      (def.label.length >= 5 ? " command-category-label-long" : "");
    label.textContent = def.label;
    // ホバー時の文字入れ替え演出（ADR-0059）で重ねる複製用
    label.dataset.label = def.label;
    span.appendChild(label);
  }
  return span;
}

/* ---- 手帳（証拠品・人物メモ・章末の推理・地図） ----
 * 証拠品は items（chapter/foundIn付き）、人物メモは people
 * （フラグ・証拠で増える）、推理は deductions（章末シーン到達で解禁）。
 * 誤答は篠原の独白で突っ込み、正答はフラグに記録する（結末は変えない）。 */
function deductionUnlocked(ded) {
  // 答えたことのある推理（正解・途中とも）を手帳に出す（ADR-0044）
  return state.flags.has(ded.id) ||
    Object.prototype.hasOwnProperty.call(state.firstAnswers, ded.id) ||
    !!(state.asking && state.asking.id === ded.id);
}

let notebookPeoplePage = 0;

function notebookTabs(active) {
  const tabs = document.createElement("div");
  // 本の右小口から出る付箋（インデックスタブ）として表示する（ADR-0052）
  tabs.className = "notebook-tabs notebook-index-tabs";
  [["evidence", "証拠品"], ["people", "人物メモ"], ["deduction", "推理"],
   ["map", "地図"]]
    .forEach(([key, label]) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.dataset.tab = key;
      btn.textContent = label;
      if (key === active) btn.classList.add("active");
      btn.addEventListener("click", () => openNotebook(key));
      tabs.appendChild(btn);
    });
  return tabs;
}

/* 手帳を開く／閉じるときの表紙フリップ（ADR-0051、ADR-0052で
 * ゆっくりにし、モーダルの中の本の表紙をめくる形にした）。
 * 表紙（篠原の手帳と書かれた革表紙風の面）を背表紙（左端）を軸に
 * めくって、下のページ（手帳の中身）を見せる。参照は
 * web-motion-lab の HTML-in-Canvas ブックフリップ。
 * HTML-in-Canvas（content="drawable" + drawElementImage）が使える
 * 環境では、表紙のDOMをcanvasへ描き、折り目の影を重ねながら
 * 回す。使えない環境（Safari/Firefox/iPhone Chrome等）では
 * 同じ表紙DOMをCSS 3D transform（rotateY）でめくる。
 * どちらも操作は素通し（pointer-events: none）で、開いた直後から
 * タブや閉じるボタンを押せる。prefers-reduced-motion では出さない。 */
const NOTEBOOK_TAB_ORDER = ["evidence", "people", "deduction", "map"];
// アニメーション時間（2026-12-24 安田「ちょっとアニメーションが早い」。
// 開く640→1150ms、閉じる420→800ms、ページめくり360→650ms）
const NOTEBOOK_COVER_OPEN_MS = 1150;
const NOTEBOOK_COVER_CLOSE_MS = 800;
const NOTEBOOK_PAGE_FLIP_MS = 650;
// 開くときは閉じた手帳を透明からフェードイン＆スケールアップで
// 出してから表紙をめくる。閉じるときは表紙を閉じてから
// フェードアウト＆スケールダウンする（2026-12-25 安田指示、
// ADR-0061）。時間は style.css の notebook-stage-intro/outro と
// 同じ値にすること
const NOTEBOOK_INTRO_MS = 500;
const NOTEBOOK_OUTRO_MS = 350;
let notebookFlipAnim = null; // { finish } 実行中のフリップ
let notebookClosing = false; // 表紙を閉じている途中
let notebookCoverProgress = 0; // 表紙の開き具合（0=閉、1=開）
let notebookStageTimer = null; // イントロ後始末／アウトロ完了のタイマー
let lastNotebookTab = null;

function reducedMotion() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function htmlInCanvasSupported() {
  return typeof CanvasRenderingContext2D !== "undefined" &&
    "drawElementImage" in CanvasRenderingContext2D.prototype;
}

function cancelNotebookFlip() {
  if (notebookFlipAnim) notebookFlipAnim.finish();
}

/* 手帳の出し入れ（フェード＋スケール、ADR-0061）。
 * パネル（本と見出し）と表紙フリップ層は別要素なので、同じ
 * アニメーションを両方に付け、フリップ層の拡大中心をパネル
 * 中央に合わせて一緒に動かす。背景の暗幕も同じ時間で
 * フェードさせる。 */
function clearNotebookStageTimer() {
  if (notebookStageTimer) {
    clearTimeout(notebookStageTimer);
    notebookStageTimer = null;
  }
}

function clearNotebookStageAnim() {
  clearNotebookStageTimer();
  el.panel.classList.remove(
    "notebook-intro", "notebook-outro", "notebook-stage-closed");
  el.notebookFlip.classList.remove("notebook-intro", "notebook-outro");
  el.notebookFlip.style.transformOrigin = "";
  el.panelOverlay.classList.remove(
    "notebook-overlay-intro", "notebook-overlay-outro");
}

function startNotebookStageAnim(kind) {
  clearNotebookStageAnim();
  const panelRect = el.panel.getBoundingClientRect();
  const overlayRect = el.panelOverlay.getBoundingClientRect();
  el.notebookFlip.style.transformOrigin =
    `${panelRect.left - overlayRect.left + panelRect.width / 2}px ` +
    `${panelRect.top - overlayRect.top + panelRect.height / 2}px`;
  el.panel.classList.add(`notebook-${kind}`);
  // 出し入れの間は閉じた表紙だけを見せ、半透明の表紙の下から
  // 見開きが透けないようページを隠す（付箋タブは残す）
  el.panel.classList.add("notebook-stage-closed");
  el.notebookFlip.classList.add(`notebook-${kind}`);
  el.panelOverlay.classList.add(`notebook-overlay-${kind}`);
}

function buildNotebookCover() {
  const cover = document.createElement("div");
  cover.className = "notebook-cover";
  cover.innerHTML =
    "<div class=\"notebook-cover-frame\">" +
    "<p class=\"notebook-cover-kicker\">瀬戸内の島々を巡る記録</p>" +
    "<p class=\"notebook-cover-title\">篠原の手帳</p>" +
    "<p class=\"notebook-cover-sub\">証拠品　人物メモ　推理　地図</p>" +
    "</div>";
  return cover;
}

/* 表紙をめくる（opening=true で開く、false で閉じる）。
 * 終わったら解決するPromiseを返す。途中で cancelNotebookFlip()
 * されても解決する（呼び出し側が状態を見て後始末する）。
 * opts.delayMs の間は表紙を今の開き具合のまま保持する
 * （イントロで閉じた手帳を出してからめくるため、ADR-0061）。
 * opts.holdAtEnd では、めくり終わっても表紙層を消さずに残す
 * （閉じた表紙のままアウトロで消すため）。残した層は
 * cancelNotebookFlip() で消える。 */
function animateNotebookCover(opening, opts) {
  const delayMs = (opts && opts.delayMs) || 0;
  const holdAtEnd = !!(opts && opts.holdAtEnd);
  // 開いている途中で閉じる（その逆も）ときは、今の開き具合から
  // 逆向きにめくり直す（表紙が跳ねない）
  const target = opening ? 1 : 0;
  const startProgress = notebookFlipAnim
    ? notebookCoverProgress : (opening ? 0 : 1);
  cancelNotebookFlip();
  if (reducedMotion() || el.panelOverlay.hidden) return Promise.resolve();
  // めくるのはモーダル全体ではなく、中に置いた本の表紙（ADR-0052）
  const bookEl = el.panelBody.querySelector(".notebook-book");
  const panelRect = (bookEl || el.panel).getBoundingClientRect();
  const overlayRect = el.panelOverlay.getBoundingClientRect();
  const layer = el.notebookFlip;
  layer.innerHTML = "";
  layer.hidden = false;
  layer.dataset.mode = htmlInCanvasSupported() ? "html-in-canvas" : "css-3d";
  const duration = Math.max(200,
    (opening ? NOTEBOOK_COVER_OPEN_MS : NOTEBOOK_COVER_CLOSE_MS) *
    Math.abs(target - startProgress));
  return new Promise((resolve) => {
    let raf = 0;
    let done = false;
    // 描画が止まっても手帳を塞ぎ続けないための保険
    const watchdog = setTimeout(() => finish(), delayMs + duration + 400);
    const hideLayer = () => {
      layer.hidden = true;
      layer.innerHTML = "";
      delete layer.dataset.mode;
      notebookFlipAnim = null;
    };
    const finish = (keepLayer) => {
      if (done) return;
      done = true;
      clearTimeout(watchdog);
      cancelAnimationFrame(raf);
      if (keepLayer) {
        // 閉じた表紙を残す。消すのは cancelNotebookFlip() 経由
        notebookFlipAnim = { finish: hideLayer };
      } else {
        hideLayer();
      }
      resolve();
    };
    notebookFlipAnim = { finish };
    const easeInOut = (t) =>
      t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

    if (layer.dataset.mode === "html-in-canvas") {
      try {
        const canvas = document.createElement("canvas");
        canvas.className = "notebook-flip-canvas";
        // Chrome 157+ の綴りと、それ以前の綴りの両方を付ける
        canvas.setAttribute("content", "drawable");
        canvas.setAttribute("layoutsubtree", "");
        const cover = buildNotebookCover();
        cover.setAttribute("drawable", "");
        cover.style.width = `${panelRect.width}px`;
        cover.style.height = `${panelRect.height}px`;
        canvas.appendChild(cover);
        layer.appendChild(canvas);
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.round(overlayRect.width * dpr);
        canvas.height = Math.round(overlayRect.height * dpr);
        const ctx = canvas.getContext("2d");
        let progress = startProgress;
        const draw = () => {
          const theta = easeInOut(progress) * 1.92; // 約110度までめくる
          const spineX = panelRect.left - overlayRect.left;
          const top = panelRect.top - overlayRect.top;
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, overlayRect.width, overlayRect.height);
          ctx.save();
          // 背表紙を越えたあたり（裏返り）で消えていく
          ctx.globalAlpha = theta > 1.45
            ? Math.max(0, 1 - (theta - 1.45) / 0.47) : 1;
          ctx.translate(spineX, top + panelRect.height / 2);
          // rotateYの近似：横方向はcosで潰し、近づく分だけ縦に伸ばす
          ctx.transform(Math.cos(theta), 0, 0,
            1 + 0.045 * Math.sin(theta), 0, 0);
          ctx.translate(0, -panelRect.height / 2);
          ctx.shadowColor = "rgba(0, 0, 0, 0.55)";
          ctx.shadowBlur = 24;
          ctx.shadowOffsetX = 10 * Math.sin(theta);
          try {
            ctx.drawElementImage(cover, 0, 0,
              panelRect.width, panelRect.height);
          } catch (err) {
            // paint記録がまだ無いフレームは飛ばす（次のpaintで描ける）
            ctx.restore();
            return;
          }
          ctx.shadowColor = "transparent";
          // 折り目（背表紙側）の影と、めくれ際の明るさ
          const shade = ctx.createLinearGradient(0, 0, panelRect.width, 0);
          shade.addColorStop(0, `rgba(0, 0, 0, ${0.38 * Math.sin(theta)})`);
          shade.addColorStop(0.25, `rgba(0, 0, 0, ${0.10 * Math.sin(theta)})`);
          shade.addColorStop(1,
            `rgba(255, 240, 210, ${0.08 * Math.sin(theta)})`);
          ctx.fillStyle = shade;
          ctx.fillRect(0, 0, panelRect.width, panelRect.height);
          ctx.restore();
        };
        canvas.onpaint = draw;
        const start = performance.now();
        const step = (now) => {
          // delayMs の間は閉じた表紙のまま保持する（イントロ中）
          const elapsed = now - start - delayMs;
          const t = Math.min(1, Math.max(0, elapsed / duration));
          progress = startProgress + (target - startProgress) * t;
          notebookCoverProgress = progress;
          // drawElementImageはpaintイベントの中でだけ描ける
          if (canvas.requestPaint) canvas.requestPaint();
          else draw();
          if (elapsed < duration) raf = requestAnimationFrame(step);
          else finish(holdAtEnd);
        };
        raf = requestAnimationFrame(step);
        return;
      } catch (err) {
        // 描けなかったらCSS 3Dへ落とす（手帳自体は止めない）
        layer.innerHTML = "";
        layer.dataset.mode = "css-3d";
      }
    }

    // フォールバック：同じ表紙DOMをCSS 3Dでめくる
    const cover = buildNotebookCover();
    cover.classList.add("notebook-cover-fallback");
    cover.style.left = `${panelRect.left - overlayRect.left}px`;
    cover.style.top = `${panelRect.top - overlayRect.top}px`;
    cover.style.width = `${panelRect.width}px`;
    cover.style.height = `${panelRect.height}px`;
    layer.appendChild(cover);
    const from = -110 * startProgress;
    const to = -110 * target;
    const anim = cover.animate([
      { transform: `perspective(2600px) rotateY(${from}deg)`,
        opacity: startProgress > 0.85 ? 0 : 1, filter: "brightness(1)" },
      { offset: 0.72, opacity: 1, filter: "brightness(0.72)" },
      { transform: `perspective(2600px) rotateY(${to}deg)`,
        opacity: opening ? 0 : 1, filter: "brightness(0.9)" },
    ], { duration, delay: delayMs,
      easing: "cubic-bezier(.45,.05,.25,1)", fill: "both" });
    notebookFlipAnim = {
      finish: () => { try { anim.cancel(); } catch (err) { /* 終了済み */ } finish(); },
    };
    anim.onfinish = () => {
      notebookCoverProgress = target;
      finish(holdAtEnd);
    };
  });
}

/* タブ切替・人物メモのページ送りのページめくり。
 * 進む方向（dir > 0）は、新しい内容の上に罫線入りの紙を1枚置き、
 * 右ページを綴じ目＝左端を軸に左へめくって消す。
 * 戻る方向（dir < 0）は、左ページ（扉）の上で右へめくるのではなく、
 * 進むときのめくりを逆再生する形にする（2026-12-25 安田指示）:
 * 綴じ目側に畳まれた紙が右ページへ戻ってきて、着地したら消える。
 * このとき着地前に新しい内容を描くと、紙がまだ畳まれている間
 * 新しいページが見えてしまい、紙の着地・消去で再表示されて
 * ちらつく。そのため戻る方向では古い内容を残したままめくり始め、
 * 紙がほぼ平らになって右ページを覆った時点で onLand を呼んで
 * 内容を差し替える。軸はどちらも綴じ目（左端）。 */
function flipNotebookPage(dir, onLand) {
  if (!dir || reducedMotion() || el.panelOverlay.hidden) return false;
  cancelNotebookFlip();
  // めくる紙は見開きの右ページの上に置く（ADR-0052）
  const pageEl = el.panelBody.querySelector(".notebook-body");
  const bodyRect = (pageEl || el.panelBody).getBoundingClientRect();
  const overlayRect = el.panelOverlay.getBoundingClientRect();
  const layer = el.notebookFlip;
  layer.innerHTML = "";
  layer.hidden = false;
  layer.dataset.mode = "page";
  layer.dataset.direction = dir > 0 ? "forward" : "back";
  const sheet = document.createElement("div");
  sheet.className = "notebook-page-sheet";
  sheet.style.left = `${bodyRect.left - overlayRect.left}px`;
  sheet.style.top = `${bodyRect.top - overlayRect.top}px`;
  sheet.style.width = `${bodyRect.width}px`;
  // めくる紙は右ページと同じ大きさ（本の高さは固定なので跳ねない）
  sheet.style.height = `${bodyRect.height}px`;
  // 軸は進む・戻るどちらも綴じ目（右ページの左端）
  sheet.style.transformOrigin = "left center";
  layer.appendChild(sheet);
  let done = false;
  let landed = false;
  let landTimer = null;
  const land = () => {
    if (landed) return;
    landed = true;
    if (landTimer) clearTimeout(landTimer);
    landTimer = null;
    if (onLand) onLand();
  };
  const finish = () => {
    if (done) return;
    done = true;
    if (landTimer) clearTimeout(landTimer);
    landTimer = null;
    layer.hidden = true;
    layer.innerHTML = "";
    delete layer.dataset.mode;
    delete layer.dataset.direction;
    if (notebookFlipAnim && notebookFlipAnim.finish === finish) {
      notebookFlipAnim = null;
    }
  };
  // 進む: 紙が右ページを覆った状態から綴じ目へめくれて消える。
  // 戻る: その逆再生。綴じ目側に畳まれた紙（rotateY(-80deg)）が
  // 右ページへ戻ってきて平らになり、最後に消えて内容が見える。
  // イージングも進むときの cubic-bezier を反転させたものを使う
  const keyframes = dir > 0 ? [
    { transform: "perspective(4200px) rotateY(0deg)",
      opacity: 0.96, filter: "brightness(1)" },
    { offset: 0.55, opacity: 0.9, filter: "brightness(0.8)" },
    { transform: "perspective(4200px) rotateY(-80deg)",
      opacity: 0, filter: "brightness(0.85)" },
  ] : [
    { transform: "perspective(4200px) rotateY(-80deg)",
      opacity: 0, filter: "brightness(0.85)" },
    { offset: 0.45, opacity: 0.9, filter: "brightness(0.8)" },
    { offset: 0.85, transform: "perspective(4200px) rotateY(0deg)",
      opacity: 0.96, filter: "brightness(1)" },
    { transform: "perspective(4200px) rotateY(0deg)",
      opacity: 0, filter: "brightness(1)" },
  ];
  const anim = sheet.animate(keyframes,
    { duration: NOTEBOOK_PAGE_FLIP_MS,
      easing: dir > 0 ? "cubic-bezier(.3,.6,.3,1)"
        : "cubic-bezier(.7,0,.7,.4)",
      fill: "forwards" });
  notebookFlipAnim = {
    finish: () => { try { anim.cancel(); } catch (err) { /* 終了済み */ } finish(); },
  };
  if (dir < 0 && onLand) {
    // keyframe offset 0.85（紙が平らになる点）は、反転イージングの
    // ため実時間では約92%で訪れる。90%時点でも紙はほぼ平らで
    // 不透明度も高いので、その下で内容を差し替えれば着地前の
    // 新しいページは見えず、残りの消去で自然に現れる。
    landTimer = setTimeout(land, NOTEBOOK_PAGE_FLIP_MS * 0.9);
  }
  anim.onfinish = () => {
    // タイマーが遅れても、自然終了時には必ず内容を差し替える。
    // 打ち切り（cancelNotebookFlip）では land せず、古い内容のまま
    // 次の操作・閉じる処理に任せる。
    land();
    finish();
  };
  return true;
}

/* タブ切替・人物メモのページ送りでは、手帳の高さが一瞬で変わらないよう
 * 切替前後の高さを測って滑らかに遷移させる（2026-12-22 安田指示）。
 * 描画は同期的に行われるため、切替前の高さ→描画→切替後の高さ測定→
 * 明示heightで遷移、の順でも途中の状態は画面に出ない。 */
let notebookAnimTimer = null;

function openNotebook(tab, dirHint) {
  const active = tab || "evidence";
  const switching = !el.panelOverlay.hidden &&
    !!el.panelBody.querySelector(".notebook-body");
  const prevTab = lastNotebookTab;
  const prevHeight = switching ? el.panelBody.offsetHeight : null;
  // タブの並び順（人物メモのページ送りは dirHint）でめくる方向を決める
  const dir = switching ? (dirHint ||
    Math.sign(NOTEBOOK_TAB_ORDER.indexOf(active) -
      NOTEBOOK_TAB_ORDER.indexOf(prevTab))) : 0;

  const renderSwitch = () => {
    // 前回のアニメーションが残っていたら片付けてから描画する
    // （連打時は途中の高さを prevHeight として引き継ぐ）
    if (notebookAnimTimer) {
      clearTimeout(notebookAnimTimer);
      notebookAnimTimer = null;
    }
    el.panelBody.classList.remove("panel-body-animating");
    el.panelBody.style.height = "";
    // 戻る方向は紙の着地時にここへ来る。着地した紙の消去を
    // 続けるため、描画でフリップ層を打ち切らない。
    renderNotebook(active, dir < 0);
    lastNotebookTab = active;
    if (prevHeight === null) return;
    const body = el.panelBody.querySelector(".notebook-body");
    // 戻る方向は着地した紙が消えることで新しい内容が現れるので、
    // 本文自体のフェードインを重ねない（再表示のちらつき防止）。
    if (body && dir >= 0) body.classList.add("notebook-body-enter");
    if (reducedMotion()) return;
    const nextHeight = el.panelBody.offsetHeight;
    if (Math.abs(nextHeight - prevHeight) < 2) return;
    el.panelBody.style.height = `${prevHeight}px`;
    void el.panelBody.offsetHeight; // 遷移の開始高さを確定させる
    el.panelBody.classList.add("panel-body-animating");
    el.panelBody.style.height = `${nextHeight}px`;
    notebookAnimTimer = setTimeout(() => {
      el.panelBody.classList.remove("panel-body-animating");
      el.panelBody.style.height = "";
      notebookAnimTimer = null;
    }, 560);
  };

  if (!switching) {
    renderSwitch();
    if (reducedMotion()) {
      animateNotebookCover(true);
      return;
    }
    // 新しく開いたときは、閉じた手帳を透明からフェードイン＆
    // スケールアップで出してから表紙をめくる（ADR-0061）。
    // 表紙層はイントロの間、閉じたまま保持するので見開きは
    // 先に見えない。表紙の位置測定は拡大前に済ませるため、
    // animateNotebookCover を先に呼んでからクラスを付ける
    animateNotebookCover(true, { delayMs: NOTEBOOK_INTRO_MS });
    startNotebookStageAnim("intro");
    notebookStageTimer = setTimeout(() => {
      notebookStageTimer = null;
      clearNotebookStageAnim();
    }, NOTEBOOK_INTRO_MS + 60);
    return;
  }

  if (dir < 0 && !reducedMotion()) {
    // 戻る方向は、紙が着地するまで古いページを残す。先に新しい
    // 内容を描くと、畳まれた紙の横から新しいページが見えたあと
    // 紙に覆われ、消去で再表示されてちらつくため。
    // 付箋の選択表示だけ先に切り替え、押した手応えは即座に返す。
    // lastNotebookTab も意図したタブにしておき、着地前に別のタブを
    // 押したときの方向判定と、未着地描画の打ち切りを正しくする。
    lastNotebookTab = active;
    el.panelBody.querySelectorAll(".notebook-index-tabs button")
      .forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.tab === active);
      });
    if (flipNotebookPage(dir, renderSwitch)) return;
    // めくれなかった場合だけ、その場で描画する
    renderSwitch();
    return;
  }

  renderSwitch();
  flipNotebookPage(dir);
}

function renderNotebook(active, preserveNotebookFlip) {
  if (state.notebookUnread) {
    state.notebookUnread = false;
    renderMenu();
  }
  openPanel("篠原の手帳", preserveNotebookFlip);
  // モーダルの中に「手帳という本」を置く（ADR-0052）。革表紙と
  // 背表紙・小口の厚みを持つ見開きで、左ページは扉、右ページに
  // 中身、タブは右小口から出る付箋にする
  el.panel.classList.add("panel-notebook");
  const book = document.createElement("div");
  book.className = "notebook-book";
  const spread = document.createElement("div");
  spread.className = "notebook-spread";
  const leftPage = document.createElement("div");
  leftPage.className = "notebook-left-page";
  leftPage.setAttribute("aria-hidden", "true");
  const sectionLabel = { evidence: "証拠品", people: "人物メモ",
    deduction: "推理", map: "地図" }[active] || "";
  const sectionNote = {
    evidence: "集めた品と入手場所。",
    people: "会った人と、聞いたこと。",
    deduction: "章の終わりに考えたこと。",
    map: "島々の位置と、航路。",
  }[active] || "";
  leftPage.innerHTML =
    '<p class="notebook-left-kicker">瀬戸内の島々を巡る記録</p>' +
    '<p class="notebook-left-title">篠原の手帳</p>' +
    '<div class="notebook-left-wave"></div>' +
    `<p class="notebook-left-section">${sectionLabel}</p>` +
    `<p class="notebook-left-note">${sectionNote}</p>`;
  const body = document.createElement("div");
  body.className = "notebook-body";
  spread.append(leftPage, body);
  book.append(notebookTabs(active), spread);
  el.panelBody.appendChild(book);

  if (active === "map") {
    renderNotebookMap(body);
    return;
  }

  if (active === "evidence") {
    const hint = currentHint();
    if (hint) {
      const p = document.createElement("p");
      p.className = "notebook-hint";
      p.textContent = `いま気になっていること：${hint}`;
      body.appendChild(p);
    }
    if (state.items.length === 0) {
      const p = document.createElement("p");
      p.className = "backlog-empty";
      p.textContent = "まだ証拠品はない。聞き込みと調べ物で集まっていく。";
      body.appendChild(p);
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
      const text = document.createElement("div");
      text.className = "evidence-text";
      text.append(head, desc);
      if (def.image) {
        // 証拠品の画像（items の image）。手帳で見返せるよう左に添える
        const img = document.createElement("img");
        img.className = "evidence-image";
        img.src = def.image;
        img.alt = def.name || "";
        img.loading = "lazy";
        div.append(img, text);
      } else {
        div.append(text);
      }
      body.appendChild(div);
    });
    return;
  }

  if (active === "people") {
    const people = state.data.people || {};
    const entries = [];
    Object.entries(people).forEach(([id, def]) => {
      const notes = (def.notes || []).filter((n) =>
        (!n.flag || state.flags.has(n.flag)) &&
        (!n.item || state.items.includes(n.item)));
      if (notes.length) entries.push([id, def, notes]);
    });
    if (!entries.length) {
      body.innerHTML = "<p class=\"backlog-empty\">まだ人物メモはない。</p>";
      return;
    }
    // 人物メモは1ページ3人。画像付きで枠に収める（2026-12-22 安田指示）
    const PAGE_SIZE = 3;
    const pages = Math.ceil(entries.length / PAGE_SIZE);
    notebookPeoplePage = Math.min(Math.max(notebookPeoplePage, 0), pages - 1);
    entries.slice(notebookPeoplePage * PAGE_SIZE,
                  (notebookPeoplePage + 1) * PAGE_SIZE)
      .forEach(([id, def, notes]) => {
        const div = document.createElement("div");
        div.className = "people-entry";
        const exprs = ((state.data.characters || {})[id] || {}).expressions || {};
        const portrait = exprs.normal || exprs.smile || Object.values(exprs)[0];
        if (portrait) {
          const img = document.createElement("img");
          img.className = "people-image";
          img.src = portrait;
          img.alt = speakerName(id);
          img.loading = "lazy";
          div.appendChild(img);
        }
        const text = document.createElement("div");
        text.className = "people-text";
        const head = document.createElement("p");
        head.className = "evidence-head people-name";
        head.textContent = `◆ ${speakerName(id)}`;
        const role = document.createElement("p");
        role.className = "people-role";
        role.textContent = def.role || "";
        text.append(head, role);
        notes.forEach((n) => {
          const p = document.createElement("p");
          p.className = "people-note";
          p.textContent = `・${n.text}`;
          text.appendChild(p);
        });
        div.appendChild(text);
        body.appendChild(div);
      });
    if (pages > 1) {
      const pager = document.createElement("div");
      pager.className = "notebook-pager";
      const prev = document.createElement("button");
      prev.type = "button";
      prev.textContent = "◀ 前へ";
      prev.disabled = notebookPeoplePage === 0;
      prev.addEventListener("click", () => {
        notebookPeoplePage -= 1;
        openNotebook("people", -1);
      });
      const label = document.createElement("span");
      label.textContent = `${notebookPeoplePage + 1} / ${pages} ページ`;
      const next = document.createElement("button");
      next.type = "button";
      next.textContent = "次へ ▶";
      next.disabled = notebookPeoplePage >= pages - 1;
      next.addEventListener("click", () => {
        notebookPeoplePage += 1;
        openNotebook("people", 1);
      });
      pager.append(prev, label, next);
      body.appendChild(pager);
    }
    return;
  }

  // 推理タブ（ADR-0044）: 推理は本筋の「すいり」コマンドで答える。
  // 手帳では、答えた推理とその結果を見返せる（ここでは答え直せない）
  const deds = (state.data.deductions || []).filter(deductionUnlocked);
  if (deds.length === 0) {
    body.innerHTML = "<p class=\"backlog-empty\">推理はまだない。手がかりがそろうと「すいり」のコマンドが現れる。</p>";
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
    if (ded.image) {
      // その章のイメージ画像（deductions の image）
      const img = document.createElement("img");
      img.className = "deduction-image";
      img.src = ded.image;
      img.alt = `${ded.chapter}のイメージ`;
      img.loading = "lazy";
      div.appendChild(img);
    }
    const p = document.createElement("p");
    p.className = "deduction-reply";
    if (solved) {
      const correct = ded.choices.find((c) => c.correct) || {};
      const first = state.firstAnswers[ded.id];
      p.textContent = `答え：${correct.label || ""}` +
        (first === true ? "（最初の答えで正解）"
          : first === false ? "（考え直して正解）" : "");
    } else {
      p.textContent = "まだ答えが出ていない。";
    }
    div.appendChild(p);
    body.appendChild(div);
  });
}

/* ---- 地図（島々と現在地。移動コマンドと連動） ---- */
function currentIsland() {
  const map = state.data && state.data.map;
  return map && map.sceneIsland ? map.sceneIsland[state.sceneId] : null;
}

/* 地図（ADR-0046）: routes は [島A, 島B, 所要の説明]。withLabels で
 * 航路の中ほどに所要時間を出す（隅に一瞬出す小さな地図では出さない） */
function routeShort(label) {
  const m = String(label || "").match(/(\d+分)/);
  return m ? m[1] : String(label || "").replace(/（.*）/, "");
}

function mapSvg(withLabels) {
  const map = state.data.map;
  const byId = Object.fromEntries(map.islands.map((i) => [i.id, i]));
  const here = currentIsland();
  // 航路は少し弓なりに曲げ、手描きの海図らしくする
  const routes = (map.routes || []).map(([a, b, label]) => {
    const A = byId[a]; const B = byId[b];
    if (!A || !B) return "";
    const mx = (A.x + B.x) / 2; const my = (A.y + B.y) / 2;
    const dx = B.x - A.x; const dy = B.y - A.y;
    const len = Math.hypot(dx, dy) || 1;
    const bow = Math.min(6, len * 0.14);
    const cx = mx - (dy / len) * bow; const cy = my + (dx / len) * bow;
    const line = `<path d="M${A.x} ${A.y} Q${cx.toFixed(1)} ${cy.toFixed(1)} ${B.x} ${B.y}" class="map-route"/>`;
    if (!withLabels || !label) return line;
    // ラベルは曲線の中ほど（二次ベジェの t=0.5）に置く
    const lx = 0.25 * A.x + 0.5 * cx + 0.25 * B.x;
    const ly = 0.25 * A.y + 0.5 * cy + 0.25 * B.y;
    return `${line}<text x="${lx.toFixed(1)}" y="${(ly - 1.4).toFixed(1)}" class="map-route-label">${routeShort(label)}</text>`;
  }).join("");
  // 島は楕円ではなく、島ごとに少し形の違う丸っこい輪郭で描く
  const blob = (isle) => {
    const seed = [...isle.id].reduce((n, ch) => n + ch.charCodeAt(0), 0);
    const pts = [];
    for (let k = 0; k < 8; k += 1) {
      const ang = (k / 8) * Math.PI * 2;
      const wobble = 1 + (((seed >> (k % 5)) % 5) - 2) * 0.07;
      pts.push([isle.x + Math.cos(ang) * 13.5 * wobble,
                isle.y + Math.sin(ang) * 8.6 * wobble]);
    }
    const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    let d = `M${mid(pts[7], pts[0]).map((v) => v.toFixed(1)).join(" ")}`;
    for (let k = 0; k < 8; k += 1) {
      const m = mid(pts[k], pts[(k + 1) % 8]);
      d += ` Q${pts[k][0].toFixed(1)} ${pts[k][1].toFixed(1)} ${m[0].toFixed(1)} ${m[1].toFixed(1)}`;
    }
    return `${d} Z`;
  };
  const islands = map.islands.map((isle) => {
    const visited = [...state.visitedScenes].some(
      (sid) => map.sceneIsland[sid] === isle.id);
    const cls = ["map-island",
      isle.id === here ? "current" : "",
      visited ? "visited" : "unvisited"].join(" ");
    return `<g class="${cls}" data-island="${isle.id}">
      <path d="${blob(isle)}"/>
      <text x="${isle.x}" y="${isle.y + 1.5}">${isle.name}</text>
      ${isle.id === here ? `<circle cx="${isle.x}" cy="${isle.y - 10}" r="2.4" class="map-pin"/><circle cx="${isle.x}" cy="${isle.y - 10}" r="4.6" class="map-pin-ring"/>` : ""}
    </g>`;
  }).join("");
  return `<svg viewBox="3 15 94 78" class="map-svg" role="img"
    aria-label="瀬戸内の島々の地図">${routes}${islands}</svg>`;
}

/* 手帳の「地図」タブ（2026-12-24 安田指示で手帳内へ移した）。
 * 島々の位置関係・現在地・訪問済みと、島の案内（名物・航路・
 * 時刻表・味わったもの）を表示するだけ。地図からの移動は
 * 2026-12-25 安田指示で削除した（移動は「移動」コマンドから）。 */
function renderNotebookMap(body) {
  const wrap = document.createElement("div");
  wrap.innerHTML = mapSvg(true);
  body.appendChild(wrap);
  const map = state.data.map;
  const here = (map.islands || []).find((i) => i.id === currentIsland());
  const scene = state.data.scenes[state.sceneId];
  const note = document.createElement("p");
  note.className = "map-note";
  note.textContent = here
    ? `現在地：${here.name}（${(scene && scene.place) || ""}）。${here.note || ""}`
    : `現在地：${(scene && scene.place) || ""}`;
  body.appendChild(note);
  const legend = document.createElement("p");
  legend.className = "map-legend";
  legend.innerHTML =
    '<span class="map-legend-item"><span class="map-legend-swatch current"></span>現在地</span>' +
    '<span class="map-legend-item"><span class="map-legend-swatch visited"></span>訪れた島</span>' +
    '<span class="map-legend-item"><span class="map-legend-swatch"></span>まだ訪れていない島</span>';
  body.appendChild(legend);
  // 島の案内（ADR-0046）: 名物・航路と所要時間・時刻表・味わったもの。
  // 地図の島か下のボタンで切り替える。最初は現在地の島
  const detail = document.createElement("div");
  detail.className = "map-detail";
  const tabs = document.createElement("div");
  tabs.className = "notebook-tabs map-island-tabs";
  const showIsland = (id) => {
    [...tabs.children].forEach((b) => b.classList.toggle("active", b.dataset.island === id));
    renderIslandDetail(detail, id);
  };
  (map.islands || []).forEach((isle) => {
    const b = document.createElement("button");
    b.type = "button";
    b.dataset.island = isle.id;
    b.textContent = isle.name;
    b.addEventListener("click", () => showIsland(isle.id));
    tabs.appendChild(b);
  });
  wrap.querySelectorAll(".map-island").forEach((g) => {
    g.addEventListener("click", () => showIsland(g.dataset.island));
  });
  body.append(tabs, detail);
  showIsland(here ? here.id : (map.islands[0] || {}).id);
}

function renderIslandDetail(box, id) {
  const map = state.data.map;
  const isle = (map.islands || []).find((i) => i.id === id);
  box.innerHTML = "";
  if (!isle) return;
  const byId = Object.fromEntries(map.islands.map((i) => [i.id, i]));
  const add = (cls, text) => {
    const p = document.createElement("p");
    p.className = cls;
    p.textContent = text;
    box.appendChild(p);
  };
  add("evidence-head", `◆ ${isle.name}`);
  if (isle.specialty) add("map-line", `名物：${isle.specialty}`);
  const routes = (map.routes || []).filter(([a, b]) => a === id || b === id);
  if (routes.length) {
    add("map-sub", "航路");
    routes.forEach(([a, b, label]) => {
      const other = byId[a === id ? b : a];
      add("map-line", `・${other ? other.name : ""}　${label || ""}`);
    });
  }
  if ((isle.ferry || []).length) {
    add("map-sub", "フェリー時刻表");
    isle.ferry.forEach((line) => add("map-line", `・${line}`));
  }
  const foods = (isle.foods || []);
  if (foods.length) {
    add("map-sub", "味わったもの");
    const eaten = foods.filter((f) => state.flags.has(f.flag));
    if (eaten.length) {
      eaten.forEach((f) => add("map-line", `・${f.text}`));
    } else {
      add("map-line backlog-empty", "まだない");
    }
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

/* ホバーで種類・対象に触れたときの選択の出所を記録する。
 * 強制展開中の種類そのものに触れても「forced」のままにし、
 * カーソルが外へ出ただけで推理・見せるの選択を閉じない。
 * タップ直後の合成マウスイベントでは "touch" として扱う */
function noteCommandPointerHover(categoryId) {
  if (commandSelectionSource === "forced" &&
      categoryId === state.commandCategory) return;
  const justTapped = lastCommandPointerType === "touch" &&
    Date.now() - lastCommandPointerDownAt < 500;
  commandSelectionSource = justTapped ? "touch" : "pointer";
}

/* フォーカスでの選択。クリック／タップに伴うフォーカスは
 * pointerdown の直後に来るので、キーボード（Tab）とは分ける */
function noteCommandFocus() {
  if (Date.now() - lastCommandPointerDownAt < 500) return;
  commandSelectionSource = "keyboard";
}

/* クリックでの選択。Enter／スペースで押した場合は detail が0 */
function noteCommandClick(ev) {
  if (ev && ev.detail === 0) {
    commandSelectionSource = "keyboard";
  } else if (lastCommandPointerType === "touch" &&
      Date.now() - lastCommandPointerDownAt < 1000) {
    commandSelectionSource = "touch";
  } else {
    commandSelectionSource = "pointer";
  }
}

/* カーソルがコマンド領域（種類アイコン＋サブコマンド欄）の外へ
 * 出たら未選択に戻し、サブコマンドも隠す（2026-12-25 安田指示、
 * ADR-0056）。文章コンポーネントや画像コンポーネントの上へ
 * 移ったときがこれに当たる。キーボード・タップ・強制展開の
 * 選択と、手帳などのパネル表示中は解除しない */
function clearCommandSelectionOnPointerLeave(ev) {
  if (ev.pointerType && ev.pointerType !== "mouse" &&
      ev.pointerType !== "pen") return;
  if (commandSelectionSource !== "pointer") return;
  if (state.asking || !el.panelOverlay.hidden || gearPanelOpen()) return;
  if (!state.commandCategory && state.selected < 0) return;
  state.commandCategory = null;
  state.selected = -1;
  commandSelectionSource = null;
  renderMenuSelection();
  renderSubcommands();
  const box = el.menu.querySelector(".command-subcommands");
  if (box) box.removeAttribute("aria-label");
  // クリックでフォーカスが残っていると、見た目は未選択でも
  // Enterでそのボタンが押されてしまうので外す
  if (el.menu.contains(document.activeElement)) {
    document.activeElement.blur();
  }
}

el.menu.addEventListener("pointerdown", (ev) => {
  lastCommandPointerType = ev.pointerType || null;
  lastCommandPointerDownAt = Date.now();
});
el.menu.addEventListener("pointerleave",
  clearCommandSelectionOnPointerLeave);

function createCommandButton(cmd, index, displayLabel) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.dataset.label = cmd.label;
  btn.dataset.commandIndex = String(index);
  if (cmd.choice) btn.classList.add("choice");
  const visited = !cmd.system && isVisited(cmd) && !cmd.retryFresh;
  if (visited) {
    btn.classList.add("visited");
    const mark = document.createElement("span");
    mark.className = "visited-mark";
    mark.textContent = "✓";
    mark.setAttribute("aria-hidden", "true");
    btn.appendChild(mark);
    btn.setAttribute("aria-label", `${cmd.label}（選択済み）`);
  } else if (isFresh(cmd)) {
    btn.classList.add("fresh");
    const mark = document.createElement("span");
    mark.className = "fresh-mark";
    mark.textContent = "新";
    mark.setAttribute("aria-hidden", "true");
    btn.appendChild(mark);
    btn.setAttribute("aria-label", `${cmd.label}（新しい）`);
  } else {
    btn.setAttribute("aria-label", cmd.label);
  }
  if (cmd.notebook && state.notebookUnread) {
    btn.classList.add("notebook-unread");
    btn.setAttribute("aria-label", `${cmd.label}（新しい記録あり）`);
  }
  btn.appendChild(document.createTextNode(displayLabel));
  if (index === state.selected) btn.classList.add("selected");
  btn.addEventListener("mouseenter", () => {
    // マウス操作に戻ったらキーボード選択の明るい枠は消す。
    // 明るくなるのはホバー中のコマンドだけ（2026-12-22 安田指摘）
    el.menu.classList.remove("keyboard-nav");
    if (messageInProgress()) return; // メッセージ中は選択も動かさない
    noteCommandPointerHover(commandCategoryId(cmd));
    state.selected = index;
    renderMenuSelection();
  });
  btn.addEventListener("focus", () => {
    if (messageInProgress()) return;
    noteCommandFocus();
    state.selected = index;
    renderMenuSelection();
  });
  btn.addEventListener("click", (ev) => {
    noteCommandClick(ev);
    executeCommand(index);
  });
  return btn;
}

function renderSubcommands() {
  const box = el.menu.querySelector(".command-subcommands");
  if (!box) return;
  const group = state.commandGroups
    .find((g) => g.def.id === state.commandCategory);
  box.innerHTML = "";
  if (!group || group.def.id === "notebook") {
    // 手帳は押すと直接開くのでサブコマンドを出さない
    // （2026-12-25 安田指示、ADR-0063）。ホバー・矢印キーで
    // 手帳に触れたときは、前に開いていた対象も閉じる
    box.removeAttribute("aria-label");
    adjustCommandPosition();
    return;
  }
  box.setAttribute("aria-label", `${group.def.label}の対象`);
  // 推理は問いを見出しにして選択肢を直接並べる（ADR-0050）
  const question = (group.entries.find(({ cmd }) => cmd.question) || {})
    .cmd?.question;
  if (question) {
    const head = document.createElement("div");
    head.className = "command-question";
    head.textContent = `【推理】${question}`;
    box.appendChild(head);
  }
  group.entries.forEach(({ cmd, index }) => {
    const btn = createCommandButton(cmd, index, commandTargetLabel(cmd));
    btn.classList.add("command-subcommand");
    box.appendChild(btn);
  });
  // 対象が増えてフッターと重なりそうなら押し上げる（ADR-0060）
  adjustCommandPosition();
}

function activateCommandCategory(categoryId) {
  if (messageInProgress()) return;
  const group = state.commandGroups
    .find((g) => g.def.id === categoryId);
  if (!group) return;
  const changed = state.commandCategory !== categoryId;
  state.commandCategory = categoryId;
  state.commandCategorySceneId = state.sceneId;
  if (!group.entries.some(({ index }) => index === state.selected)) {
    state.selected = group.entries[0].index;
  }
  if (!changed && el.menu.querySelector(".command-subcommands button")) {
    renderMenuSelection();
    return;
  }
  el.menu.querySelectorAll(".command-category").forEach((btn) => {
    const active = btn.dataset.category === categoryId;
    btn.classList.toggle("active", active);
    // 手帳は展開しないので aria-expanded 自体を付けない
    if (btn.dataset.category === "notebook") {
      btn.removeAttribute("aria-expanded");
    } else {
      btn.setAttribute("aria-expanded", active ? "true" : "false");
    }
  });
  renderSubcommands();
  updateCommandAvailability();
}

function renderMenu() {
  const scene = state.data.scenes[state.sceneId];
  // みせる／推理もサブコマンドが直接実行対象になる形へ展開する
  // （2階層まで、ADR-0050）。「やめる」「もう少し調べる」は不要で、
  // 別のアイコンへ移ればそのまま離れられる
  state.visibleCommands = expandSceneCommands(
    (scene.commands || []).filter(commandVisible));
  // 手帳は必ず表示し、一番最後のコマンドにする（2026-12-24 安田指示。
  // 章終了シーンでも出す。hideItemsCommand は使わなくなった）
  state.visibleCommands.push(itemsCommand());
  if (state.selected >= state.visibleCommands.length) state.selected = -1;
  updateFreshCommands(state.sceneId, state.visibleCommands);

  el.menu.innerHTML = "";
  el.menu.classList.toggle("asking", !!state.asking);
  el.menu.classList.remove("showing");
  el.menu.classList.add("icon-ui");

  const groups = groupCommands(state.visibleCommands);
  state.commandGroups = groups;
  const enteredScene = state.commandCategorySceneId !== state.sceneId;
  const previousCategory = state.commandCategory;
  let active = enteredScene ? null : groups
    .find((g) => g.def.id === previousCategory);
  const initialCategory = state.initialCommandCategory;
  if (!active && initialCategory) {
    // 旧セーブの推理／みせる途中から戻ったときは、その種類を展開する。
    // 選択が前提の再開なのでカーソル移動では解除しない（ADR-0056）
    active = groups.find((g) => g.def.id === initialCategory);
    if (active) commandSelectionSource = "forced";
  }
  state.initialCommandCategory = null;
  if (!active && !enteredScene && (previousCategory || initialCategory)) {
    // 同じ場面で展開していた種類が消えた場合だけ、先頭の種類へ移す。
    // 場面に入った直後と、未選択のまま再描画した場合は展開しない
    // （2026-12-25 安田指示「初期は何も選択されていない状態」、ADR-0055）。
    active = groups[0];
  }
  state.commandCategory = active ? active.def.id : null;
  state.commandCategorySceneId = state.sceneId;
  if (active &&
      !active.entries.some(({ index }) => index === state.selected)) {
    state.selected = active.entries[0].index;
  }
  if (!active) state.selected = -1;

  const categoryRow = document.createElement("div");
  categoryRow.className = "command-categories";
  categoryRow.setAttribute("role", "group");
  categoryRow.setAttribute("aria-label", "コマンドの種類");
  groups.forEach((group) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "command-category";
    btn.dataset.category = group.def.id;
    const isNotebook = group.def.id === "notebook";
    if (isNotebook) {
      // 手帳は他の丸アイコンと分け、少し余白を空けて右側に置く
      // 浮いた手帳の絵にする。押すと直接開き、展開はしない
      // （2026-12-25 安田指示、ADR-0063）
      btn.classList.add("command-category-notebook");
    } else {
      btn.setAttribute("aria-controls", "command-subcommands");
      btn.setAttribute("aria-expanded",
        group.def.id === state.commandCategory ? "true" : "false");
    }
    if (group.def.id === state.commandCategory) btn.classList.add("active");
    const fresh = categoryHasFresh(group);
    const unread = isNotebook && state.notebookUnread;
    if (fresh) btn.classList.add("has-fresh");
    if (unread) btn.classList.add("notebook-unread");
    btn.setAttribute("aria-label", isNotebook
      ? "手帳を開く" + (unread ? "（新しい記録あり）" : "")
      : `${group.def.label}（${group.entries.length}件）` +
        (fresh ? "（新しいコマンドあり）" : "") +
        (unread ? "（新しい記録あり）" : ""));
    btn.appendChild(commandCategoryIcon(group.def, true));
    if (fresh) {
      const badge = document.createElement("span");
      badge.className = "command-category-badge";
      badge.textContent = "新";
      badge.setAttribute("aria-hidden", "true");
      btn.appendChild(badge);
    }
    if (unread) {
      const dot = document.createElement("span");
      dot.className = "command-category-dot";
      dot.setAttribute("aria-hidden", "true");
      btn.appendChild(dot);
    }
    btn.addEventListener("mouseenter", () => {
      el.menu.classList.remove("keyboard-nav");
      noteCommandPointerHover(group.def.id);
      activateCommandCategory(group.def.id);
    });
    btn.addEventListener("focus", () => {
      noteCommandFocus();
      activateCommandCategory(group.def.id);
    });
    btn.addEventListener("click", (ev) => {
      noteCommandClick(ev);
      if (group.def.id === "notebook") {
        executeCommand(group.entries[0].index);
      } else {
        activateCommandCategory(group.def.id);
      }
    });
    categoryRow.appendChild(btn);
  });
  el.menu.appendChild(categoryRow);

  const subBox = document.createElement("div");
  subBox.id = "command-subcommands";
  subBox.className = "command-subcommands";
  subBox.setAttribute("role", "group");
  el.menu.appendChild(subBox);
  renderSubcommands();
  updateCommandAvailability();
}

function renderMenuSelection() {
  el.menu.querySelectorAll(".command-category").forEach((btn) => {
    const active = btn.dataset.category === state.commandCategory;
    btn.classList.toggle("active", active);
    if (btn.dataset.category === "notebook") {
      btn.removeAttribute("aria-expanded");
    } else {
      btn.setAttribute("aria-expanded", active ? "true" : "false");
    }
  });
  el.menu.querySelectorAll("[data-command-index]").forEach((btn) => {
    btn.classList.toggle("selected",
      Number(btn.dataset.commandIndex) === state.selected);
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
  pendingExamineReturn = null;
  clearHotspotZoomImmediate();
  // シーン遷移で情景は遷移先のものになるので、初回1枚画の戻し先は消す
  // （ロード時は loadGame がセーブの戻し先を後から入れ直す）
  state.sceneImageRestore = null;
  state.sceneId = sceneId;
  state.selected = -1; // 場面入場時は未選択（ADR-0055）
  state.commandCategory = null;
  state.commandCategorySceneId = null;
  commandSelectionSource = null;
  state.commandGroups = [];
  state.visitedScenes.add(sceneId);
  if (scene.mood) applyMood(scene.mood);
  if (scene.ambience) requestAmbience(scene.ambience);
  if (scene.se) playSe(scene.se);
  if (prevIsland && currentIsland() && prevIsland !== currentIsland()) {
    showMapToast();
  }
  let lines = options.lines !== undefined ? options.lines : scene.lines;
  // エンディングでは推理の記録を本文の後ろに付け、おまけを開く（ADR-0044）
  if (scene.showRecord && options.log !== false) {
    lines = [...(lines || []), ...recordLines()];
    markCleared();
  }
  // 文章途中に演出切替（ADR-0014）がある項目は、移動先シーンの値を
  // 最初に適用せず、演出指定の行が決める（例: 民宿で話してから夕景へ）。
  // 背景・場所・人物・BGMを項目ごとに判定する。人物の演出指定があるのに
  // 移動先の人物を先に適用すると、到着前の移動文の時点でその人物が
  // 出てしまう（2026-12-29 安田指摘: 港から拓也の下宿へ向かう文で
  // 大家が出ていた）。人物指定が呼び出し側から明示された場合
  // （推理・みせるの相手、ロード復元）はその人物を最初に出し、
  // 演出指定の行で切り替える。
  const stages = collectStages(lines);
  const stagedImage = stages.some(({ entry }) => entry.image !== undefined);
  const stagedPlace = stages.some(({ entry }) => entry.place !== undefined);
  const stagedSpeaker = stages.some(
    ({ entry }) => entry.speaker !== undefined);
  const stagedBgm = stages.some(({ entry }) => entry.bgm !== undefined);
  const portraitDeferred = stagedSpeaker && options.speaker === undefined;
  const portrait = portraitDeferred
    ? portraitPlan(null)
    : portraitPlan(
      options.speaker !== undefined ? options.speaker : scene.speaker,
      options.expression !== undefined
        ? options.expression : scene.expression);
  const sceneUnchanged = !!scene.image && !el.sceneImage.hidden &&
    state.displayedSceneSrc === scene.image;
  // 章・場所・背景・人物はまとめて切り替え、その後にテキストを流す
  const applyImages = () => {
    el.chapter.textContent = scene.chapter || "";
    if (!stagedPlace) el.place.textContent = scene.place || "";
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
    if (!stagedImage) {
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
    images: [stagedImage || sceneUnchanged ? null : scene.image, portrait.src],
    applyImages,
    pageIndex: options.pageIndex,
  });
  if (!stagedBgm) {
    requestBgm(options.bgm !== undefined ? options.bgm : scene.bgm);
  }
  renderMenu();
  autosave();
  // 章の最初の場面に入ったら、章えらび用にその時点を残す（ADR-0044）
  if (gameStarted && options.log !== false) recordCheckpoint(buildSaveData());
}

function executeCommand(index) {
  const cmd = state.visibleCommands[index];
  if (!cmd) return;
  // メッセージが続く間は実行しない（ボタン無効化の二重の守り、ADR-0015）
  if (messageInProgress()) return;
  // 前の「調べる」のズーム／切り替え画が残っていたら戻す
  // （ADR-0090）。最後のクリックを待たず、次の操作を優先する。
  // 今回もズームする場合は applyHotspotZoom が遷移を引き継ぐ
  returnExamine();
  if (cmd.action) {
    cmd.action();
    return;
  }
  if (cmd.choice) {
    answerQuestion(cmd);
    return;
  }
  // 反応から入った推理の途中で別のコマンドを選んだら、問いはいったん
  // 閉じる（旧「もう少し調べる」と同じ。手帳は上の action で処理済み）
  if (state.asking) state.asking = null;
  if (cmd.extras) {
    openExtras();
    return;
  }
  if (cmd.restart) {
    // 最初から遊ぶ：進行状態を初期化して開始シーンへ戻る（セーブスロットは残す）
    state.flags = new Set();
    state.items = [];
    state.visited = {};
    state.visitedScenes = new Set();
    state.seenCommands = {};
    state.freshCommands = {};
    state.notebookUnread = false;
    state.asking = null;
    state.initialCommandCategory = null;
    state.firstAnswers = {};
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
  if (showFirstTimeImage) recordGalleryImage(cmd.firstTimeImage);
  // 情景画が切り替わらない「調べる」は対象部分をズームする
  // （ADR-0083）。虫眼鏡ホットスポット経由でもコマンドメニュー
  // 経由でも同じ結果にする
  const zoomTarget = !cmd.ask && !cmd.show && cmd.hotspot &&
    commandCategoryId(cmd) === "search" &&
    !commandChangesSceneImage(cmd, cmdLines, showFirstTimeImage)
    ? cmd : null;
  if (cmd.ask) {
    // 通常は選択肢へ展開済み（ADR-0050）。定義が引けない場合の保険
    startQuestion(cmd, cmdLines);
    return;
  }
  if (cmd.show) {
    // サブコマンド「和子に半券」から直接反応へ（ADR-0050）
    showItemDirect(cmd);
    return;
  }
  // 最後のクリックで戻す対象（ズーム／切り替え画）は、実行前の
  // 画面から決めておく（ADR-0090）
  const examineReturn = examineReturnFor(
    cmd, cmdLines, showFirstTimeImage, zoomTarget);
  applyCommandOutcome(cmd, cmdLines, showFirstTimeImage);
  if (zoomTarget) applyHotspotZoom(zoomTarget);
  pendingExamineReturn =
    examineReturn && (examineReturn.kind !== "zoom" || hotspotZoom)
      ? examineReturn : null;
  // 即時表示・短い文章で既に最終ページまで表示しきっていたら、
  // 文章送りアイコン（▼）を出して最後のクリックを促す。
  // ズーム中・切り替え画表示中はホットスポットを無効にするため
  // 表示も更新する
  if (pendingExamineReturn) updatePageIndicator();
}

/* コマンドの結果（フラグ・証拠・移動・本文表示）を実行する。
 * 推理の正解時（answerQuestion）からも使う */
function applyCommandOutcome(cmd, linesIn, showFirstTimeImage) {
  let cmdLines = linesIn;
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
    state.notebookUnread = true; // 「てちょう」に印（renderMenu で描く）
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
  // 選んだサブコマンドは消して未選択に戻す（ADR-0069）。
  // 移動（goto）は enterScene が同じく未選択で入る
  clearCommandSelectionNext();
  renderMenu();
  autosave();
}

/* ---- 推理の問い（ADR-0044、2階層化はADR-0050） ----
 * 「すいり」アイコンを展開すると、問いを見出しに選択肢が直接並ぶ。
 * 誤答は篠原の独白（choice.reply）で突っ込む。選んだ後は他の
 * サブコマンドと同じく一旦未選択に戻し（ADR-0069）、文章を読み終えて
 * 推理アイコンを開き直せばもう一度選べる。
 * 正答でそのコマンドの結果（setFlag／giveItem／goto）を
 * 実行し、reply と successLines を本文に流す。最初の答えが正解だったかは
 * firstAnswers に記録し、エンディングの記録に使う。
 * 別のアイコンへ移ればそのまま離れて調べ直せる（詰まない）。
 * 「みせる」の反応から入る問いだけは state.asking に残し、推理アイコンの
 * 下に選択肢を出す。 */
function findDeduction(id) {
  return (state.data.deductions || []).find((d) => d.id === id) || null;
}

function startQuestion(cmd, cmdLines) {
  const ded = findDeduction(cmd.ask);
  if (!ded) {
    applyCommandOutcome(cmd, cmdLines, false);
    return;
  }
  restoreSceneImage();
  state.asking = {
    id: ded.id, sceneId: state.sceneId, label: cmd.label,
    // 正解したときに実行する結果。「みせる」の反応から問いに入る場合も
    // あるので、コマンドを探し直さずにここへ写しておく
    outcome: deductionOutcome(cmd),
  };
  const portrait = portraitPlan(cmd.speaker || null, cmd.expression);
  showLines([...cmdLines, `【推理】${ded.question}`], {
    images: [portrait.src],
    applyImages: portrait.apply,
  });
  requestBgm(cmd.bgm);
  // 推理に入った直後も一旦未選択に戻す（ADR-0069）。問いと選択肢は
  // state.asking に残るので、推理アイコンを開けば答えられる
  clearCommandSelectionNext();
  renderMenu();
  autosave();
}

function answerQuestion(entry) {
  const ded = findDeduction(entry.deductionId);
  const choice = entry.choice;
  if (!ded || !choice) {
    state.asking = null;
    clearCommandSelectionNext();
    renderMenu();
    return;
  }
  pushBacklog("", `▶ ${choice.label}`);
  if (!Object.prototype.hasOwnProperty.call(state.firstAnswers, ded.id)) {
    state.firstAnswers[ded.id] = !!choice.correct;
  }
  const fresh = state.freshCommands[state.sceneId];
  if (fresh && entry.baseLabel) fresh.delete(entry.baseLabel);
  if (!choice.correct) {
    const portrait = portraitPlan(null);
    // 問いをもう一度出しておく（選択肢だけ残ると何を問われているか見失う）
    showLines([choice.reply || "（いや、違う）", "（もう一度、考え直そう）",
      `【推理】${ded.question}`], {
      images: [portrait.src],
      applyImages: portrait.apply,
    });
    // 誤答でも一旦未選択に戻す（ADR-0069）。独白が選択肢に
    // 隠れないようにし、推理アイコンを開き直して選び直す
    clearCommandSelectionNext();
    renderMenu();
    autosave();
    return;
  }
  state.flags.add(ded.id);
  playSe("page");
  const cmd = entry.outcome;
  state.asking = null;
  const lines = [...(choice.reply ? [choice.reply] : []),
    ...((cmd && cmd.successLines) || [])];
  if (!cmd) {
    showLines(lines);
    clearCommandSelectionNext();
    renderMenu();
    autosave();
    return;
  }
  applyCommandOutcome(cmd, lines, false);
}

/* ---- みせる（ADR-0045、2階層化はADR-0050） ----
 * コマンドの show: { reactions: [...], default: [...] } で、アイコンを
 * 展開した「和子に半券」のようなサブコマンドから直接見せる。反応は
 * reactions の上から、item が一致し requiresFlag／hideIfFlag を満たす
 * 最初のもの。反応には lines と setFlag／giveItem／goto／speaker／
 * expression／bgm、または ask（そのまま推理の問いへ）を書ける。
 * 合う反応がなければ default の台詞（相手の speaker で）を出す。
 * 選んだ後は一旦未選択に戻るので（ADR-0069）、別の証拠品を試すときは
 * 見せる／突きつけるアイコンを開き直す。 */
function reactionMatches(r, itemId) {
  if (r.item !== itemId) return false;
  if (r.requiresFlag && !state.flags.has(r.requiresFlag)) return false;
  if (r.hideIfFlag && state.flags.has(r.hideIfFlag)) return false;
  return true;
}

function showItemDirect(cmd) {
  restoreSceneImage();
  const reaction = (cmd.show.reactions || [])
    .find((r) => reactionMatches(r, cmd.showItemId));
  if (!reaction) {
    const portrait = portraitPlan(cmd.speaker || null, cmd.show.defaultExpression);
    showLines(cmd.show.default || ["（反応はない。別のものを見せよう）"], {
      images: [portrait.src], applyImages: portrait.apply,
    });
    requestBgm(cmd.bgm);
    // 無反応でも一旦未選択に戻す（ADR-0069）。台詞がサブコマンドに
    // 隠れないようにし、別の証拠品はアイコンを開き直して試す
    clearCommandSelectionNext();
    renderMenu();
    autosave();
    return;
  }
  if (reaction.se) playSe(reaction.se);
  const outcome = {
    label: cmd.baseLabel || cmd.label,
    speaker: reaction.speaker !== undefined ? reaction.speaker : cmd.speaker,
    expression: reaction.expression !== undefined
      ? reaction.expression : cmd.expression,
    setFlag: reaction.setFlag, giveItem: reaction.giveItem,
    goto: reaction.goto,
    bgm: reaction.bgm !== undefined ? reaction.bgm : cmd.bgm,
    ask: reaction.ask, successLines: reaction.successLines,
  };
  if (reaction.ask) {
    startQuestion(outcome, reaction.lines || []);
    return;
  }
  applyCommandOutcome(outcome, reaction.lines || [], false);
}

/* いま気になっていること（ADR-0045）: data の hints を上から見て、
 * when（フラグか証拠品ID）がそろい unless が立っていない最後の1つ */
function currentHint() {
  const has = (key) => state.flags.has(key) || state.items.includes(key);
  let hint = null;
  (state.data.hints || []).forEach((h) => {
    if (h.when && !has(h.when)) return;
    if (h.unless && has(h.unless)) return;
    hint = h;
  });
  return hint ? hint.text : "";
}

/* エンディングの推理の記録（ADR-0044）。showRecord の付いたシーンの
 * 本文の後ろに付ける。評価は data の records.ratings（min 以上で一番上） */
function recordLines() {
  const deds = state.data.deductions || [];
  const n = deds.filter((d) => state.firstAnswers[d.id] === true).length;
  const ratings = ((state.data.records || {}).ratings || [])
    .filter((r) => n >= r.min)
    .sort((a, b) => b.min - a.min);
  const lines = ["", `推理の記録：最初の答えで正解 ${n}／${deds.length}`];
  if (ratings[0]) {
    lines.push(`評価：${ratings[0].title}`);
    if (ratings[0].text) lines.push(ratings[0].text);
  }
  return lines;
}

/* ---- おまけ（ADR-0044）: 章えらび・1枚画・音楽 ----
 * クリア後に開ける。章の始まりの状態（checkpoints）、見た1枚画
 * （gallery）、クリア済みか（cleared）を、セーブとは別のキーに残す。
 * 「最初から遊ぶ」でも消えない。 */
const EXTRAS_KEY = "setouchi-miotsukushi-extras";
const extras = { cleared: false, gallery: [], checkpoints: {} };
let extrasPrevBgm = null;

function saveExtras() {
  idbSet(EXTRAS_KEY, JSON.stringify(extras));
}

function updateExtrasButton() {
  if (el.extrasButton) el.extrasButton.hidden = !extras.cleared;
}

function recordGalleryImage(src) {
  if (!src || extras.gallery.includes(src)) return;
  extras.gallery.push(src);
  saveExtras();
}

function markCleared() {
  if (extras.cleared) return;
  extras.cleared = true;
  saveExtras();
  updateExtrasButton();
}

/* 章の始まり：その章で最初の自動セーブを、章えらび用に残す */
function recordCheckpoint(data) {
  if (!data.chapter || extras.checkpoints[data.chapter] || state.asking) return;
  extras.checkpoints[data.chapter] = { ...data, backlog: [] };
  saveExtras();
}

function chapterNumber(title) {
  const m = /第(\d+)章/.exec(title || "");
  return m ? Number(m[1]) : 99;
}

function openExtras(view) {
  if (extrasPrevBgm === null) extrasPrevBgm = bgm.desired;
  openPanel("おまけ");
  if (view && view.image) {
    const img = document.createElement("img");
    img.className = "extras-large";
    img.src = view.image;
    img.alt = "";
    const back = document.createElement("button");
    back.type = "button";
    back.className = "deduction-choice";
    back.textContent = "一覧に戻る";
    back.addEventListener("click", () => openExtras());
    el.panelBody.append(img, back);
    return;
  }
  const section = (title) => {
    const h = document.createElement("p");
    h.className = "evidence-head";
    h.textContent = title;
    el.panelBody.appendChild(h);
  };
  section("章をえらんで遊ぶ");
  const chapters = Object.keys(extras.checkpoints)
    .sort((a, b) => chapterNumber(a) - chapterNumber(b));
  if (!chapters.length) {
    const p = document.createElement("p");
    p.className = "backlog-empty";
    p.textContent = "まだない。";
    el.panelBody.appendChild(p);
  }
  chapters.forEach((title) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "deduction-choice";
    btn.textContent = title;
    btn.addEventListener("click", () => {
      extrasPrevBgm = null;
      closePanel();
      restoreSave(extras.checkpoints[title], { checkpoint: title });
      showSystemMessage(`${title}の始まりから`);
    });
    el.panelBody.appendChild(btn);
  });
  section("1枚画");
  const grid = document.createElement("div");
  grid.className = "extras-gallery";
  extras.gallery.forEach((src) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.setAttribute("aria-label", "1枚画を大きく見る");
    const img = document.createElement("img");
    img.src = src;
    img.alt = "";
    btn.appendChild(img);
    btn.addEventListener("click", () => openExtras({ image: src }));
    grid.appendChild(btn);
  });
  if (!extras.gallery.length) grid.textContent = "まだない。";
  el.panelBody.appendChild(grid);
  section("音楽");
  Object.entries(state.data.music || {}).forEach(([id, def]) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "deduction-choice";
    btn.textContent = `♪ ${def.name || id}`;
    btn.addEventListener("click", () => requestBgm(id));
    el.panelBody.appendChild(btn);
  });
}

/* ---- ギアパネル（ADR-0032） ----
 * フッター常時表示はタイトル・章タイトル・ギアボタンのみ。
 * ログ・セーブ・ロード・設定・ミュート・音量・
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
function openPanel(title, preserveNotebookFlip) {
  setGearPanel(false); // ログ・設定・手帳を開いたらギアパネルは閉じる
  el.panel.classList.remove("panel-notebook"); // 手帳のときだけ付け直す
  // 表紙を閉じている途中で開き直されたら、フリップを打ち切る。
  // ただし戻るページめくりの着地時に内容を差し替える描画だけは、
  // 着地した紙の消去を続けるためフリップを残す。
  notebookClosing = false;
  if (!preserveNotebookFlip) {
    cancelNotebookFlip();
    clearNotebookStageAnim();
  }
  el.panelTitle.textContent = title;
  el.panelBody.innerHTML = "";
  el.panelOverlay.hidden = false;
  el.panelClose.focus();
}

function finishClosePanel() {
  notebookClosing = false;
  cancelNotebookFlip();
  clearNotebookStageAnim();
  lastNotebookTab = null;
  el.panel.classList.remove("panel-notebook");
  el.panelOverlay.hidden = true;
  // おまけで曲を聴いていたら、場面の曲に戻す（ADR-0044）
  if (extrasPrevBgm !== null) {
    const prev = extrasPrevBgm;
    extrasPrevBgm = null;
    if (prev) requestBgm(prev);
  }
}

/* 手帳のときは表紙を閉じるアニメーションをしてから隠す（ADR-0051）。
 * 表紙が閉じたら、閉じた手帳のままフェードアウト＆
 * スケールダウンして消す（ADR-0061、開くときの逆順）。
 * 閉じている途中で再度閉じたら（✕連打・Esc・外側クリック）即座に
 * 隠す。immediate=true はその場で次へ進む呼び出し用。
 * 手帳以外のパネルは従来どおり即座に閉じる。 */
function closePanel(immediate) {
  if (notebookClosing) {
    finishClosePanel();
    return;
  }
  const isNotebook = !el.panelOverlay.hidden &&
    !!el.panelBody.querySelector(".notebook-body");
  if (!immediate && isNotebook && !reducedMotion()) {
    notebookClosing = true;
    // イントロの後始末タイマーがアウトロを消さないようにする
    // （イントロ自体は表紙を閉じる間そのまま続けてよい）
    clearNotebookStageTimer();
    animateNotebookCover(false, { holdAtEnd: true }).then(() => {
      if (!notebookClosing) return;
      startNotebookStageAnim("outro");
      notebookStageTimer = setTimeout(() => {
        notebookStageTimer = null;
        if (notebookClosing) finishClosePanel();
      }, NOTEBOOK_OUTRO_MS + 30);
    });
    return;
  }
  finishClosePanel();
}

el.panelClose.addEventListener("click", () => closePanel());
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

  // 文字の大きさ（ADR-0043）。変えたら今のページ位置のまま分け直す
  const scaleRow = document.createElement("div");
  scaleRow.className = "settings-row";
  const scaleLabel = document.createElement("label");
  scaleLabel.htmlFor = "settings-text-scale";
  scaleLabel.textContent = "文字の大きさ";
  const scale = document.createElement("select");
  scale.id = "settings-text-scale";
  TEXT_SCALES.forEach((s) => {
    const opt = document.createElement("option");
    opt.value = String(s.value);
    opt.textContent = s.label;
    if (s.value === settings.textScale) opt.selected = true;
    scale.appendChild(opt);
  });
  scale.addEventListener("change", () => {
    settings.textScale = Number(scale.value);
    saveSettings();
    applyTextScale();
    repaginateKeepingPosition();
  });
  scaleRow.append(scaleLabel, scale);

  const note = document.createElement("p");
  note.className = "settings-note";
  note.textContent = "本文をクリックすると、そのページの全文表示→次のページへ進みます。設定はこのブラウザに保存されます。";

  el.panelBody.append(volumeRow, speedRow, scaleRow, note);
  paintVolumeSlider(volume);
}

/* ---- セーブ／ロード（1スロット、IndexedDBのみ） ----
 * 手動セーブ（SAVE_KEY）に加えて、場面に入るたび・コマンドを選ぶたびに
 * 自動セーブ（AUTOSAVE_KEY）する（ADR-0043）。オープニングの
 * 「つづきから」は、両方のうち新しい方から再開する。
 * 保存形式は両方同じ。 */
const SAVE_KEY = "setouchi-miotsukushi-save";
const AUTOSAVE_KEY = "setouchi-miotsukushi-autosave";
let gameStarted = false; // 「はじめる／つづきから」の後だけ自動セーブする

function setsToArrays(obj) {
  const out = {};
  Object.entries(obj || {}).forEach(([k, set]) => { out[k] = [...set]; });
  return out;
}

function arraysToSets(obj) {
  const out = {};
  Object.entries(obj || {}).forEach(([k, arr]) => {
    out[k] = new Set(Array.isArray(arr) ? arr : []);
  });
  return out;
}

/* ---- セーブのシナリオ版数移行 ----
 * セーブの表示系（currentLines＝本文行オブジェクトごと、displayedScene、
 * placeText、sceneImageRestore）はセーブ時点のスナップショットなので、
 * そのまま復元すると、セーブ後に差し替えた背景・文面がロードに反映
 * されない。そこで scenario.json 原文のハッシュを版数としてセーブに
 * 持ち、ロード時に現在の版数と違えば（版数なしの旧セーブ含む）、
 * 表示系を現在のシナリオ定義から取り直す。
 * 版数は原文ハッシュなので、シナリオを直せば自動で変わり、上げ忘れが
 * ない。整形だけの変更でも移行が走るが、再構成結果は同じ本文になる
 * だけなので副作用はない（99KBのハッシュ計算も起動時に1回だけ）。
 * 進行状態（フラグ・証拠品・既読・推理／みせる途中・話者・BGM等）は
 * ID保存なのでそのまま引き継ぐ。ページ位置も引き継ぎ、本文が短く
 * なってページ数が減った場合は renderPage が最終ページに丸める。 */
async function scenarioVersionFromText(text) {
  try {
    if (window.crypto && crypto.subtle && window.TextEncoder) {
      const digest = await crypto.subtle.digest(
        "SHA-256", new TextEncoder().encode(text));
      const hex = [...new Uint8Array(digest)]
        .map((b) => b.toString(16).padStart(2, "0")).join("");
      return `sha256:${hex.slice(0, 32)}`;
    }
  } catch (err) { /* 下の簡易ハッシュへ */ }
  // crypto.subtle が使えない環境向けの簡易ハッシュ（FNV-1a 2系統）
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193);
    h2 = Math.imul(h2 ^ (code + i), 0x85ebca6b);
  }
  return `fnv:${(h1 >>> 0).toString(16)}-${(h2 >>> 0).toString(16)}`;
}

function cloneJson(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

/* コマンド本文の出方（分岐の一言・初回ふりがな）の候補を全部作る。
 * セーブ時点の本文がどの出方だったかは保存していないので、
 * 移行時は候補と照合して一番近いものを現在の定義で使う。 */
function commandLineVariants(cmd) {
  let variants = [cloneJson(cmd.lines || [])];
  if (cmd.extraLinesIfFlag && cmd.extraLinesIfFlag.lines) {
    variants.push([...cloneJson(cmd.lines || []),
      ...cloneJson(cmd.extraLinesIfFlag.lines)]);
  }
  if (cmd.firstTimeFurigana) {
    variants = [...variants, ...variants.map((v) =>
      withFirstTimeFurigana(cloneJson(v), cmd.firstTimeFurigana))];
  }
  return variants;
}

/* 文字2グラムの重なり（Dice係数）で本文の近さを測る。
 * 背景だけ差し替えた場合は本文が完全一致し、文面を直した場合も
 * 一番近い候補が元の本文として選ばれる。 */
function textSimilarity(a, b) {
  if (a === b) return 1;
  if (!a || !b) return 0;
  const grams = (s) => {
    const set = new Map();
    for (let i = 0; i + 1 < s.length; i += 1) {
      const g = s.slice(i, i + 2);
      set.set(g, (set.get(g) || 0) + 1);
    }
    return set;
  };
  const ga = grams(a);
  const gb = grams(b);
  let common = 0;
  ga.forEach((count, g) => {
    common += Math.min(count, gb.get(g) || 0);
  });
  const total = [...ga.values()].reduce((n, c) => n + c, 0) +
    [...gb.values()].reduce((n, c) => n + c, 0);
  return total ? (2 * common) / total : 0;
}

/* 推理途中の outcome（正解時の結果）もスナップショットなので、
 * 現在のシナリオから取り直す。問い・選択肢はIDで引くため最新になる。 */
function migratedAsking(data) {
  if (!data.asking) return null;
  const asking = cloneJson(data.asking);
  const matches = [];
  Object.entries(state.data.scenes).forEach(([sceneId, scene]) => {
    (scene.commands || []).forEach((cmd) => {
      if (cmd.ask === asking.id) {
        matches.push({ sceneId, label: cmd.label, outcome: cmd });
      }
      if (cmd.show) {
        (cmd.show.reactions || []).forEach((reaction) => {
          if (reaction.ask !== asking.id) return;
          matches.push({
            sceneId,
            label: cmd.label,
            outcome: {
              ...reaction,
              label: cmd.label,
              speaker: reaction.speaker !== undefined
                ? reaction.speaker : cmd.speaker,
              expression: reaction.expression !== undefined
                ? reaction.expression : cmd.expression,
            },
          });
        });
      }
    });
  });
  const match = matches.find((m) => m.sceneId === asking.sceneId &&
      m.label === asking.label) ||
    matches.find((m) => m.label === asking.label) ||
    matches.find((m) => m.sceneId === asking.sceneId) ||
    (matches.length === 1 ? matches[0] : null);
  if (match) {
    const cmd = match.outcome;
    asking.outcome = {
      label: match.label,
      setFlag: cmd.setFlag,
      giveItem: cmd.giveItem,
      goto: cmd.goto,
      successLines: cloneJson(cmd.successLines || []),
      speaker: cmd.goto ? cmd.speaker : undefined,
      expression: cmd.goto ? cmd.expression : undefined,
    };
  }
  return asking;
}

/* 版数が違うセーブの表示系を、現在のシナリオ定義で作り直す。
 * 移行不要（版数一致）なら null。呼び出し側（restoreSave）が
 * 進行状態を state に入れた後で呼ぶこと（エンディングの記録文が
 * firstAnswers を使うため）。 */
function migrateSaveData(data) {
  if (!state.scenarioVersion ||
      data.scenarioVersion === state.scenarioVersion) return null;
  const scene = state.data.scenes[data.sceneId];
  if (!scene) return null;
  const sceneLines = () => {
    let lines = cloneJson(scene.lines || []);
    if (scene.showRecord) lines = [...lines, ...recordLines()];
    return lines;
  };

  // 現在のシーンで表示されうる本文の候補を、現在の定義から全部作る
  const candidates = [];
  const seen = new Set();
  const add = (lines, initialSceneId, mode) => {
    if (!Array.isArray(lines)) return;
    const cloned = cloneJson(lines);
    const key = JSON.stringify(
      [initialSceneId || data.sceneId, mode || "normal", cloned]);
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({
      lines: cloned,
      initialSceneId: initialSceneId || data.sceneId,
      mode: mode || "normal",
    });
  };
  // コマンド／反応の結果として表示される本文。
  // 移動ありなら「移動文＋空行＋移動先の導入文」、なしならその場の本文
  const addOutcome = (lines, outcome, sourceId) => {
    if (outcome.goto) {
      if (outcome.goto !== data.sceneId) return;
      add(lines.length ? [...lines, "", ...sceneLines()] : sceneLines(),
        sourceId);
    } else if (sourceId === data.sceneId) {
      add(lines, sourceId);
    }
  };

  add(sceneLines(), data.sceneId);
  add(["（もう少し、手がかりを確かめてからにしよう）"], data.sceneId);
  Object.entries(state.data.scenes).forEach(([sourceId, sourceScene]) => {
    (sourceScene.commands || []).forEach((cmd) => {
      const variants = commandLineVariants(cmd);
      if (cmd.ask) {
        const ded = findDeduction(cmd.ask);
        if (!ded) return;
        if (sourceId === data.sceneId) {
          variants.forEach((v) =>
            add([...v, `【推理】${ded.question}`], sourceId, "asking"));
          ded.choices.forEach((choice) => {
            add([choice.reply || "（いや、違う）",
              "（もう一度、考え直そう）", `【推理】${ded.question}`],
              sourceId, "asking");
          });
        }
        ded.choices.forEach((choice) => {
          addOutcome([...(choice.reply ? [choice.reply] : []),
            ...cloneJson(cmd.successLines || [])], cmd, sourceId);
        });
        return;
      }
      if (cmd.show) {
        if (sourceId === data.sceneId) {
          variants.forEach((v) =>
            add(v.length ? v : ["（何を見せようか）"], sourceId, "showing"));
          add(cloneJson(cmd.show.default ||
            ["（反応はない。別のものを見せよう）"]), sourceId);
        }
        (cmd.show.reactions || []).forEach((reaction) => {
          if (reaction.ask) {
            const ded = findDeduction(reaction.ask);
            if (!ded) return;
            if (sourceId === data.sceneId) {
              add([...cloneJson(reaction.lines || []),
                `【推理】${ded.question}`], sourceId, "asking");
              ded.choices.forEach((choice) => {
                add([choice.reply || "（いや、違う）",
                  "（もう一度、考え直そう）", `【推理】${ded.question}`],
                  sourceId, "asking");
              });
            }
            ded.choices.forEach((choice) => {
              addOutcome([...(choice.reply ? [choice.reply] : []),
                ...cloneJson(reaction.successLines || [])],
                reaction, sourceId);
            });
          } else {
            addOutcome(cloneJson(reaction.lines || []), reaction, sourceId);
          }
        });
        return;
      }
      variants.forEach((v) => {
        addOutcome(v, cmd, sourceId);
        if (cmd.firstTimeImage) {
          const dest = cmd.goto ? state.data.scenes[cmd.goto] : null;
          addOutcome(withFirstTimeImage(cloneJson(v), cmd.firstTimeImage,
            dest ? dest.place : undefined), cmd, sourceId);
        }
      });
    });
  });

  // 推理／みせるの途中なら、その状態で出る本文だけを候補にする
  let pool = candidates.filter((c) => c.mode ===
    (data.asking ? "asking" : data.showing ? "showing" : "normal"));
  if (!pool.length) pool = candidates;

  const savedText = linesToText(data.currentLines || []);
  const savedStages = collectStages(data.currentLines || []);
  let best = null;
  let bestScore = -1;
  pool.forEach((candidate) => {
    let score = textSimilarity(savedText, linesToText(candidate.lines));
    // 本文が同じ候補が複数あるときは、演出指定の数・話者の並びが
    // セーブ時点と合う方を優先する
    const stages = collectStages(candidate.lines);
    if (stages.length === savedStages.length) score += 0.01;
    const speakers = (list) => list.map((s) => s.entry.speaker || "").join(",");
    if (speakers(stages) === speakers(savedStages)) score += 0.01;
    if (score > bestScore) {
      bestScore = score;
      best = candidate;
    }
  });

  let lines;
  let initialSceneId = data.sceneId;
  if (!savedText && !data.asking && !data.showing) {
    lines = []; // 本文なしでコマンド待ちだったセーブはそのまま
  } else if (best && bestScore >= 0.45) {
    lines = best.lines;
    initialSceneId = best.initialSceneId;
  } else if (data.asking) {
    const ded = findDeduction(data.asking.id);
    lines = ded ? [`【推理】${ded.question}`] : sceneLines();
  } else if (data.showing) {
    const cmd = (scene.commands || [])
      .find((c) => c.label === data.showing.label);
    const variants = cmd ? commandLineVariants(cmd) : [];
    lines = variants.length && variants[0].length
      ? variants[0] : ["（何を見せようか）"];
  } else {
    lines = sceneLines();
  }

  // 演出指定の行に到達する前に見えている背景・場所は、
  // 本文の出所シーン（移動元など）の現在の定義で出す。
  // 到達後のページでは renderPage が演出指定を適用する
  const initialScene = state.data.scenes[initialSceneId] || scene;
  return {
    ...data,
    scenarioVersion: state.scenarioVersion,
    chapter: scene.chapter || data.chapter || "",
    place: scene.place || data.place || "",
    currentLines: lines,
    displayedScene: initialScene.image || null,
    placeText: initialScene.place || "",
    // 初回1枚画の戻し先も現在のシーン定義で解決する
    sceneImageRestore: data.sceneImageRestore
      ? { image: scene.image || null } : null,
    asking: migratedAsking(data),
    // pageIndex・savedAt・進行状態はそのまま引き継ぐ
  };
}

function buildSaveData() {
  const scene = state.data.scenes[state.sceneId];
  return {
    version: 1,
    // シナリオ版数（scenario.json 原文のハッシュ）。ロード時に現在の
    // 版数と違えば、表示系を最新定義から取り直して移行する。
    // 手で上げる必要はなく、シナリオを直せば自動で変わる
    scenarioVersion: state.scenarioVersion,
    savedAt: new Date().toISOString(),
    sceneId: state.sceneId,
    place: (scene && scene.place) || "",
    chapter: (scene && scene.chapter) || "",
    flags: [...state.flags],
    items: state.items.slice(),
    backlog: state.backlog,
    visited: setsToArrays(state.visited),
    currentLines: state.currentLines,
    sceneImageRestore: state.sceneImageRestore,
    currentSpeaker: state.currentSpeaker,
    currentExpression: state.currentExpression,
    pageIndex: paging.index,
    bgm: bgm.desired,
    visitedScenes: [...state.visitedScenes],
    ambience: ambience.desired,
    seenCommands: setsToArrays(state.seenCommands),
    freshCommands: setsToArrays(state.freshCommands),
    notebookUnread: state.notebookUnread,
    // 文章途中で背景が切り替わる場面（ADR-0014）の途中から再開しても、
    // そのとき見えていた背景と場所を出せるように残す
    displayedScene: state.displayedSceneSrc,
    placeText: el.place.textContent,
    asking: state.asking,
    showing: null, // 旧形式との互換用。みせる途中は保存しない（ADR-0050）
    firstAnswers: state.firstAnswers,
  };
}

async function saveGame() {
  if (!state.sceneId) return;
  if (await idbSet(SAVE_KEY, JSON.stringify(buildSaveData()))) {
    const scene = state.data.scenes[state.sceneId];
    showSystemMessage(`セーブした（${(scene && scene.place) || state.sceneId}）`);
  } else {
    showSystemMessage("セーブできなかった");
  }
}

/* 自動セーブ。続けて呼ばれても書き込みは最後の1回にまとめる。
 * 失敗しても何も表示しない（手動セーブがあるため、遊びを止めない） */
let autosaveTimer = null;
function autosave() {
  if (!gameStarted || !state.sceneId) return;
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => {
    idbSet(AUTOSAVE_KEY, JSON.stringify(buildSaveData()));
  }, 300);
}
// ページを閉じる・アプリを切り替える直前にも、待たずに書いておく
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "hidden" || !gameStarted) return;
  clearTimeout(autosaveTimer);
  if (state.sceneId) idbSet(AUTOSAVE_KEY, JSON.stringify(buildSaveData()));
});

async function readSave(key) {
  const raw = await idbGet(key);
  try {
    const data = JSON.parse(raw || "null");
    if (!data || !data.sceneId || !state.data ||
        !state.data.scenes[data.sceneId]) return null;
    return data;
  } catch (err) { return null; }
}

/* 「つづきから」用：手動セーブと自動セーブのうち新しい方。
 * 移行後の書き戻し先が分かるよう、キーも一緒に返す */
async function newestSave() {
  const [manual, auto] = await Promise.all([
    readSave(SAVE_KEY), readSave(AUTOSAVE_KEY),
  ]);
  if (!manual) return auto ? { data: auto, key: AUTOSAVE_KEY } : null;
  if (!auto) return { data: manual, key: SAVE_KEY };
  return String(auto.savedAt) >= String(manual.savedAt)
    ? { data: auto, key: AUTOSAVE_KEY }
    : { data: manual, key: SAVE_KEY };
}

/* セーブ復元。source は移行後の書き戻し先
 * （{ key: SAVE_KEY } 等、または { checkpoint: 章タイトル }）。
 * シナリオ版数が違うセーブは表示系を最新定義へ移行し、同じスロットへ
 * 新しい版数で書き戻す（savedAt は変えないので「つづきから」の
 * 新旧判定には影響しない。次回ロードでは再移行しない）。 */
function restoreSave(data, source) {
  state.flags = new Set(data.flags || []);
  state.items = (data.items || []).slice();
  state.backlog = Array.isArray(data.backlog) ? data.backlog : [];
  state.visited = arraysToSets(data.visited);
  // 旧セーブには無いので、その場合は現在シーンだけ既訪にする
  state.visitedScenes = new Set(data.visitedScenes || [data.sceneId]);
  // 旧セーブには「新」印の記録がない。その場合は印なしで始める
  state.seenCommands = arraysToSets(data.seenCommands);
  state.freshCommands = arraysToSets(data.freshCommands);
  state.notebookUnread = !!data.notebookUnread;
  state.firstAnswers = { ...(data.firstAnswers || {}) };
  const migrated = migrateSaveData(data);
  const save = migrated || data;
  if (migrated && source && source.key) {
    idbSet(source.key, JSON.stringify(migrated));
  } else if (migrated && source && source.checkpoint) {
    const entry = { ...migrated, backlog: [] };
    if (migrated.chapter && migrated.chapter !== source.checkpoint &&
        !extras.checkpoints[migrated.chapter]) {
      delete extras.checkpoints[source.checkpoint];
      extras.checkpoints[migrated.chapter] = entry;
    } else {
      extras.checkpoints[source.checkpoint] = entry;
    }
    saveExtras();
  }
  if (save.displayedScene) {
    el.sceneImage.src = save.displayedScene;
    el.sceneImage.hidden = false;
    state.displayedSceneSrc = save.displayedScene;
  }
  if (save.placeText !== undefined) el.place.textContent = save.placeText;
  state.asking = save.asking || null;
  // 旧セーブの推理／みせる途中は、該当アイコンを展開した通常メニューで
  // 再開する（選択肢・証拠品がサブコマンドに直接並ぶ。ADR-0050）
  state.initialCommandCategory = state.asking ? "deduce"
    : save.showing ? commandCategoryId({ label: save.showing.label })
    : null;
  enterScene(save.sceneId, {
    lines: save.currentLines || [],
    speaker: save.currentSpeaker || null,
    expression: save.currentExpression || null,
    bgm: save.bgm || undefined,
    pageIndex: save.pageIndex || 0,
    log: false,
  });
  // 初回1枚画の表示中にセーブされていたら、戻し先も復元する（ADR-0036）
  state.sceneImageRestore = save.sceneImageRestore || null;
  if (save.ambience) requestAmbience(save.ambience);
}

async function loadGame() {
  const data = await readSave(SAVE_KEY);
  if (!data) {
    showSystemMessage("セーブデータがない");
    return;
  }
  restoreSave(data, { key: SAVE_KEY });
  showSystemMessage("ロードした");
}

/* 起動時の読み込み（ADR-0030）:
 * 設定・音量をIndexedDBから読み、最初のシーン表示・BGM再生の前に
 * 反映する（boot() が await する）。読み込み完了前にユーザーが
 * 設定・音量を変えていたら、その新しい値を優先して上書きしない。
 * セーブはロード時に読むのでここでは触らない。 */
async function hydrateStorage() {
  const [idbSettings, idbAudio, idbExtras] = await Promise.all([
    idbGet(SETTINGS_KEY), idbGet(AUDIO_KEY), idbGet(EXTRAS_KEY),
  ]);

  if (idbExtras) {
    try {
      const saved = JSON.parse(idbExtras);
      extras.cleared = !!saved.cleared;
      extras.gallery = Array.isArray(saved.gallery) ? saved.gallery : [];
      extras.checkpoints = saved.checkpoints || {};
      updateExtrasButton();
    } catch (err) { /* 壊れていれば空で進む */ }
  }

  if (idbSettings && !storageTouched.settings) {
    try {
      const saved = JSON.parse(idbSettings);
      if (TEXT_SPEEDS.some((s) => s.value === saved.textSpeed)) {
        settings.textSpeed = saved.textSpeed;
        const speedSelect = document.getElementById("settings-text-speed");
        if (speedSelect) speedSelect.value = String(settings.textSpeed);
      }
      if (TEXT_SCALES.some((s) => s.value === saved.textScale)) {
        settings.textScale = saved.textScale;
        applyTextScale();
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

document.getElementById("backlog-button").addEventListener("click", openBacklog);
document.getElementById("save-button").addEventListener("click", saveGame);
document.getElementById("load-button").addEventListener("click", loadGame);
document.getElementById("settings-button").addEventListener("click", openSettings);
el.extrasButton.addEventListener("click", () => openExtras());

// 検証・デバッグ用に現在の進行状態を公開する
window.__gameState = () => ({
  scenarioVersion: state.scenarioVersion,
  sceneId: state.sceneId,
  displayedSceneSrc: state.displayedSceneSrc,
  placeText: el.place.textContent,
  asking: state.asking ? state.asking.id : null,
  showing: null,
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
  commandCategory: state.commandCategory,
  notebookFlip: el.notebookFlip.hidden ? null : el.notebookFlip.dataset.mode,
  notebookTab: lastNotebookTab,
  commandLabels: state.visibleCommands.map((cmd) => cmd.label),
  hotspotLabels: [...el.hotspots.querySelectorAll(".scene-hotspot")]
    .map((btn) => btn.dataset.label),
  hotspotsEnabled: !el.hotspots.classList.contains("hotspots-disabled"),
  sceneCursorVisible: !!el.sceneCursor && !el.sceneCursor.hidden,
  sceneCursorGlowing: !!el.sceneCursor &&
    el.sceneCursor.classList.contains("is-glowing"),
  hotspotZoom: hotspotZoom
    ? { label: hotspotZoom.label, scale: hotspotZoom.scale }
    : null,
  sceneImageZoomed: el.sceneImage.classList.contains("hotspot-zoomed"),
  examineReturnPending: pendingExamineReturn
    ? { label: pendingExamineReturn.label,
        kind: pendingExamineReturn.kind }
    : null,
  eraCardVisible: !el.eraCard.hidden,
  eraCardText: el.eraCard.textContent.trim(),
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
  autosave: await idbGet(AUTOSAVE_KEY),
  extras: await idbGet(EXTRAS_KEY),
  settings: await idbGet(SETTINGS_KEY),
  audio: await idbGet(AUDIO_KEY),
});

// マウスを動かしたらキーボード選択の明るい枠を消す。カーソルがどの
// コマンドにも乗っていないときは全て通常表示（2026-12-22 安田指摘）
document.addEventListener("mousemove", () => {
  el.menu.classList.remove("keyboard-nav");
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
  if (ev.key.startsWith("Arrow")) {
    ev.preventDefault();
    if (messageInProgress()) return; // メッセージ中は選択を動かさない
    commandSelectionSource = "keyboard"; // カーソル移動では解除しない
    el.menu.classList.add("keyboard-nav"); // 矢印キー操作中だけ選択を光らせる
    const delta = ev.key === "ArrowDown" || ev.key === "ArrowRight" ? 1 : -1;
    const groups = state.commandGroups || [];
    if (groups.length && (ev.key === "ArrowLeft" || ev.key === "ArrowRight")) {
      // ←→はコマンドの種類（アイコン）を切り替える。未選択から
      // →なら先頭、←なら末尾の種類を展開する（ADR-0055）
      const at = groups
        .findIndex((g) => g.def.id === state.commandCategory);
      const next = at < 0
        ? (delta > 0 ? groups[0] : groups[groups.length - 1])
        : groups[(at + delta + groups.length) % groups.length];
      state.selected = next.entries[0].index;
      activateCommandCategory(next.def.id);
    } else if (groups.length) {
      // ↑↓は展開中の種類の中で対象を切り替える。未選択から
      // ↓なら先頭の種類の先頭対象、↑なら末尾の種類の末尾対象を
      // 展開して選ぶ（ADR-0055）
      const group = groups.find((g) => g.def.id === state.commandCategory);
      if (!group) {
        const first = delta > 0;
        const next = first ? groups[0] : groups[groups.length - 1];
        state.selected = first
          ? next.entries[0].index
          : next.entries[next.entries.length - 1].index;
        activateCommandCategory(next.def.id);
      } else {
        const at = Math.max(0, group.entries
          .findIndex(({ index }) => index === state.selected));
        state.selected = group.entries[
          (at + delta + group.entries.length) % group.entries.length].index;
        renderMenuSelection();
      }
    } else {
      const n = Math.max(state.visibleCommands.length, 1);
      state.selected = state.selected < 0
        ? (delta > 0 ? 0 : n - 1)
        : (state.selected + delta + n) % n;
      renderMenuSelection();
    }
  } else if (ev.key === "Enter" || ev.key === " ") {
    // ボタンにフォーカスがあるときはブラウザ標準のクリックに任せる（二重実行防止）
    if (target && target.closest && target.closest("button")) return;
    ev.preventDefault();
    // 表示途中はそのページの全文表示、続きがあれば次ページへ。
    // 「調べる」のズーム／切り替え画が残る最終ページでは、
    // 最後のEnter／スペースで元に戻す（ADR-0090）。
    // それ以外は最後のページまで読み終わってから、
    // Enterでコマンド実行に戻る
    if (advanceText()) return;
    if (returnExamine()) return;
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
  // ページはスクロールしない（ADR-0068）ので、低い画面では
  // 上余白8px＋固定フッター49pxを引いた高さを上限にする。
  // その分だけオープニングはゲーム画面より短くなり、タイトル枠が縮む
  const capped = Math.min(height, window.innerHeight - 57);
  if (capped > 0) el.opening.style.height = `${capped}px`;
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
    // 原文のハッシュをシナリオ版数にする（セーブ移行判定用）。
    // シナリオを直せば自動で変わるので、版数の上げ忘れがない
    const scenarioText = await res.text();
    state.data = JSON.parse(scenarioText);
    state.scenarioVersion = await scenarioVersionFromText(scenarioText);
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
  // 前回の続きがあれば「つづきから」を出す（ADR-0043）
  const save = await newestSave();
  if (save && el.opening.hidden === false && !gameStarted) {
    continueSave = save;
    el.continueButton.hidden = false;
    el.continueNote.textContent = `前回：${save.data.place || ""}`;
    el.continueNote.hidden = false;
    el.continueButton.focus();
  } else {
    el.startButton.focus();
  }
}

let continueSave = null;

/* オープニングからゲーム画面へ。音楽の再生解禁を兼ねる */
function leaveOpening() {
  bgm.started = true;
  gameStarted = true;
  el.opening.hidden = true;
  el.gameScreen.hidden = false;
  adjustCommandPosition();
  el.text.focus(); // Enter／スペースのページ送りをすぐ使えるように
}

/* 時代表示（ADR-0093）：「はじめる」の直後、黒い背景に白い文字で
 * 「1984年 秋」をフェードイン／アウトしてから本編を始める。
 * 文章の先頭には書かない。クリック／タップ／キー入力でスキップでき、
 * その場合は短いフェードアウトで本編へ移る。「つづきから」では
 * 出さない（再開のたびに待たせないため）。
 * 本編の用意（画面切替・BGM・導入文の流し直し）は、黒画面が
 * 薄れ始める時点で裏で行い、フェードアウト先に本編が見える形にする */
let eraCardPhase = null; // null | "showing" | "leaving"
let eraCardTimers = [];

function startGame() {
  leaveOpening();
  recordCheckpoint(buildSaveData()); // 第1章の始まり
  playBgm(bgm.desired);
  playAmbience(ambience.desired);
  // 黒画面の裏で導入文が流れ終わっていたら、開始後に流し直す。
  // まだ流れている途中でも、時代表示の間は読めないので最初から流す
  if (!pendingDisplay && state.currentLines.length > 0) {
    renderText(linesToText(state.currentLines));
  }
  autosave();
}

function finishEraCard() {
  eraCardTimers.forEach(clearTimeout);
  eraCardTimers = [];
  eraCardPhase = null;
  el.eraCard.hidden = true;
  el.eraCard.classList.remove("is-showing", "is-leaving", "is-leaving-fast");
  document.removeEventListener("keydown", skipEraCard, true);
}

function leaveEraCard(fadeMs, fast = false) {
  if (eraCardPhase !== "showing") return;
  eraCardPhase = "leaving";
  eraCardTimers.forEach(clearTimeout);
  eraCardTimers = [];
  startGame(); // 黒画面の下で本編を用意する
  el.eraCard.classList.remove("is-showing");
  // 通常は2.85秒かけてゆっくり消す。スキップ時だけ短くする（ADR-0094）
  el.eraCard.classList.add(fast ? "is-leaving-fast" : "is-leaving");
  eraCardTimers.push(setTimeout(finishEraCard, fadeMs));
}

function skipEraCard(ev) {
  if (!eraCardPhase) return;
  // スキップの入力で本文送りやボタン再押下が起きないようにする
  ev.preventDefault();
  ev.stopPropagation();
  if (eraCardPhase === "showing") leaveEraCard(350, true);
  else finishEraCard();
}

el.eraCard.addEventListener("pointerdown", skipEraCard);

el.startButton.addEventListener("click", () => {
  if (eraCardPhase) return;
  const reduced = window.matchMedia &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  eraCardPhase = "showing";
  el.eraCard.hidden = false;
  el.eraCard.focus();
  document.addEventListener("keydown", skipEraCard, true);
  // hidden解除と同じフレームでクラスを付けると遷移しないため、
  // 次フレームでフェードインを始める
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if (eraCardPhase === "showing") {
        el.eraCard.classList.add("is-showing");
      }
    });
  });
  // 黒のフェードイン0.55秒＋文字のフェードイン（0.35秒遅れで1.1秒）
  // のあと少し置いて、2.85秒かけてフェードアウトする（合計約4.9秒。
  // ADR-0094で0.85秒から約2秒延長）。スキップはいつでもできる。
  // 動きを減らす設定では従来どおり短くする
  eraCardTimers.push(
    setTimeout(() => leaveEraCard(reduced ? 200 : 2850),
      reduced ? 700 : 2050));
});

el.continueButton.addEventListener("click", () => {
  if (!continueSave) return;
  leaveOpening();
  restoreSave(continueSave.data, { key: continueSave.key });
  playBgm(bgm.desired);
  playAmbience(ambience.desired);
});

boot();
