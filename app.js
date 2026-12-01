// Air Draw — draw in the air with your index finger.
//
// MediaPipe Hands gives us 21 landmarks per hand (normalized 0..1).
// Landmarks we care about:
//   0  wrist      5,9,13,17 MCP knuckles (index,middle,ring,pinky)
//   4  thumb tip  (3 = IP joint)
//   8  index tip  (6 = PIP joint)
//   12 middle tip (10 = PIP joint)
//   16 ring tip   (14 = PIP joint)
//   20 pinky tip  (18 = PIP joint)

const video = document.getElementById("video");
const ink = document.getElementById("ink");
const overlay = document.getElementById("overlay");
const statusEl = document.getElementById("status");
const gestureEl = document.getElementById("gesture");
const sizeInput = document.getElementById("size");
const clearBtn = document.getElementById("clear");
const undoBtn = document.getElementById("undo");
const saveBtn = document.getElementById("save");
const swatches = document.getElementById("swatches");
const brushes = document.getElementById("brushes");
const strokeToggle = document.getElementById("stroke-toggle");
const strokeMenu = document.getElementById("stroke-menu");
const strokeSlot = document.getElementById("stroke-slot");
const emojiToggle = document.getElementById("emoji-toggle");
const emojiSlot = document.getElementById("emoji-slot");
const emojiPanel = document.getElementById("emoji-panel");
const emojiGrid = document.getElementById("emoji-grid");
const emojiSearch = document.getElementById("emoji-search");
const emojiCats = document.getElementById("emoji-cats");
const emojiTones = document.getElementById("emoji-tones");
const colorToggle = document.getElementById("color-toggle");
const colorSlot = document.getElementById("color-slot");
const colorPanel = document.getElementById("color-panel");
const colorField = document.getElementById("color-field");
const colorCursor = document.getElementById("color-cursor");
const colorHue = document.getElementById("color-hue");
const colorHex = document.getElementById("color-hex");
const colorPreview = document.getElementById("color-preview");
const pickerOverlay = document.getElementById("picker-overlay");
const photoEl = document.getElementById("photo");
const photoToggle = document.getElementById("photo-toggle");
const photoFile = document.getElementById("photo-file");
const photoExit = document.getElementById("photo-exit");
const photoTools = document.getElementById("photo-tools");
const shatterLayer = document.getElementById("shatter-layer");

const inkCtx = ink.getContext("2d");
const overlayCtx = overlay.getContext("2d");

let color = "#ff2d55";
const pointerPink = "#ff4d8d";
let brushSize = parseInt(sizeInput.value, 10);
let rainbow = false;

// Brush model.
// mode = 'line'      → classic canvas stroke (with optional rainbow hue cycling)
// mode = 'stamp'     → stamp a cached emoji/DOM-snapshot canvas along the path
// mode = 'live-cam'  → every stamp is a freshly-captured video frame
// mode = 'live-dom'  → every stamp is a throttled html2canvas snapshot of the stage
let brush = { mode: "line", stamp: null, stampId: "pencil" };
let strokeKind = "pencil";
let currentEmoji = "🌸";

// Reusable offscreen canvas we draw the current video frame into, which then
// becomes the active stamp for the `live-cam` brush.
const liveCamCanvas = document.createElement("canvas");
liveCamCanvas.width = 160;
liveCamCanvas.height = 160;
const liveCamCtx = liveCamCanvas.getContext("2d");

// Live DOM snapshot is throttled — html2canvas takes ~100-300ms, so we can't
// call it per stamp. Instead we re-snapshot every LIVE_DOM_TTL ms and reuse
// the cached canvas as the stamp in between.
let liveDomCanvas = null;
let liveDomCapturing = false;
let liveDomLastAt = 0;
const LIVE_DOM_TTL = 450; // ms

// Smoothing / gesture state.
let smoothed = null;
let tipFilter = null;
let curveFrom = null;
let wasDrawing = false;
let mouseDrawing = false;
let mousePoint = null;
let photoMode = false;
let photoUrl = null;
let lastStrokePt = null;     // last point a segment was drawn to (pixels)
let strokeDistance = 0;      // cumulative distance within current stroke
let strokeHue = 0;           // starting hue for rainbow mode per stroke
let lastTimestamp = 0;       // for velocity calc
let lastInkPt = null;        // where the previous stroke actually ended
let lastInkAt = 0;

let currentGesture = "idle";
let pendingGesture = "idle";
let pendingFrames = 0;
const EXIT_DRAW_FRAMES = 4;
const ENTER_DRAW_FRAMES = 1;

let missingFrames = 0;
const MAX_MISSING = 4;

let palmHeldFrames = 0;
const PALM_HOLD_REQUIRED = 12;

// The hand that draws stays the pencil. The other hand, when both are
// in frame, closes into a fist to drag the drawing.
let penLabel = null;
let penWrist = null;
let awayFrames = 0;
let controlGesture = "idle";
let controlPending = "idle";
let controlPendingFrames = 0;
let grabAnchor = null;
let grabRemainder = { x: 0, y: 0 };
let grabUndoPushed = false;
let sizeAnchor = null;
let sizeY = null;
let sizeWarm = 0;

// ---- Canvas sizing ---------------------------------------------------------

function resizeCanvases() {
  const { innerWidth: w, innerHeight: h } = window;
  const snapshot = document.createElement("canvas");
  snapshot.width = ink.width || w;
  snapshot.height = ink.height || h;
  snapshot.getContext("2d").drawImage(ink, 0, 0);

  for (const c of [ink, overlay]) {
    c.width = w;
    c.height = h;
  }
  inkCtx.drawImage(snapshot, 0, 0, w, h);

  inkCtx.lineCap = "round";
  inkCtx.lineJoin = "round";
}
window.addEventListener("resize", resizeCanvases);
resizeCanvases();

// ---- Toolbar wiring --------------------------------------------------------

swatches.addEventListener("click", (e) => {
  if (brush.mode !== "line") return;
  if (e.target.closest("#color-toggle")) {
    toggleColorPanel();
    return;
  }
  const el = e.target.closest(".swatch");
  if (!el || !el.dataset.color) return;
  applySwatch(el);
  closeColorPanel();
});

sizeInput.addEventListener("input", () => {
  brushSize = parseInt(sizeInput.value, 10);
});

function setBrushSize(next) {
  const size = Math.max(2, Math.min(60, Math.round(next)));
  brushSize = size;
  sizeInput.value = String(size);
}

let hue = 348;
let sat = 0.82;
let val = 1;

function clamp01(n) {
  return Math.min(1, Math.max(0, n));
}

function hsvToHex(h, s, v) {
  const c = v * s;
  const hp = ((h % 360) + 360) % 360 / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let r = 0;
  let g = 0;
  let b = 0;
  if (hp < 1) [r, g, b] = [c, x, 0];
  else if (hp < 2) [r, g, b] = [x, c, 0];
  else if (hp < 3) [r, g, b] = [0, c, x];
  else if (hp < 4) [r, g, b] = [0, x, c];
  else if (hp < 5) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const m = v - c;
  const hex = [r, g, b]
    .map((channel) => Math.round((channel + m) * 255).toString(16).padStart(2, "0"))
    .join("");
  return `#${hex}`;
}

function hexToHsv(input) {
  const match = /^#?([0-9a-f]{6})$/i.exec(String(input).trim());
  if (!match) return null;
  const n = parseInt(match[1], 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: max === 0 ? 0 : d / max, v: max };
}

function paintColorUi() {
  const hex = hsvToHex(hue, sat, val);
  colorField.style.background = `hsl(${hue} 100% 50%)`;
  colorCursor.style.left = `${sat * 100}%`;
  colorCursor.style.top = `${(1 - val) * 100}%`;
  colorHue.value = String(Math.round(hue));
  colorPreview.style.background = hex;
  if (document.activeElement !== colorHex) colorHex.value = hex.slice(1).toUpperCase();
  return hex;
}

function useCustomColor(hex) {
  color = hex;
  swatches.querySelectorAll(".swatch").forEach((s) => s.classList.toggle("active", s === colorToggle));
}

function applySwatch(el) {
  color = el.dataset.color;
  swatches.querySelectorAll(".swatch").forEach((s) => s.classList.toggle("active", s === el));
  const parsed = hexToHsv(color);
  if (parsed) {
    hue = parsed.h;
    sat = parsed.s;
    val = parsed.v;
    paintColorUi();
  }
}

function applyPickerColor() {
  useCustomColor(paintColorUi());
}

function placeColorPanel() {
  const anchor = colorToggle.getBoundingClientRect();
  const width = 220;
  const height = colorPanel.offsetHeight || 230;
  let top = anchor.top + anchor.height / 2 - height / 2;
  top = Math.max(12, Math.min(top, window.innerHeight - height - 12));
  let left = anchor.left - 14 - width;
  if (left < 12) left = anchor.right + 14;
  colorPanel.style.top = `${top}px`;
  colorPanel.style.left = `${left}px`;
}

function closeColorPanel() {
  colorPanel.hidden = true;
  colorToggle.setAttribute("aria-expanded", "false");
}

function toggleColorPanel() {
  const willOpen = colorPanel.hidden;
  if (!willOpen) {
    closeColorPanel();
    return;
  }
  closeStrokeMenu();
  closeEmojiPanel();
  const parsed = hexToHsv(color);
  if (parsed) {
    hue = parsed.h;
    sat = parsed.s;
    val = parsed.v;
  }
  paintColorUi();
  colorPanel.hidden = false;
  colorToggle.setAttribute("aria-expanded", "true");
  placeColorPanel();
}

function readFieldPoint(event) {
  const rect = colorField.getBoundingClientRect();
  sat = clamp01((event.clientX - rect.left) / rect.width);
  val = clamp01(1 - (event.clientY - rect.top) / rect.height);
  applyPickerColor();
}

colorField.addEventListener("pointerdown", (event) => {
  colorField.setPointerCapture(event.pointerId);
  readFieldPoint(event);
});
colorField.addEventListener("pointermove", (event) => {
  if (!colorField.hasPointerCapture(event.pointerId)) return;
  readFieldPoint(event);
});
colorHue.addEventListener("input", () => {
  hue = Number(colorHue.value);
  applyPickerColor();
});
colorHex.addEventListener("input", () => {
  const parsed = hexToHsv(colorHex.value);
  if (!parsed) return;
  hue = parsed.h;
  sat = parsed.s;
  val = parsed.v;
  applyPickerColor();
});
window.addEventListener("resize", () => {
  if (!colorPanel.hidden) placeColorPanel();
});

brushes.addEventListener("click", async (e) => {
  const strokeOpt = e.target.closest(".stroke-opt");
  if (strokeOpt) {
    selectStroke(strokeOpt.dataset.stroke, strokeOpt);
    return;
  }

  const el = e.target.closest(".brush");
  if (!el) return;

  if (el.id === "stroke-toggle") {
    closeEmojiPanel();
    toggleStrokeMenu();
    return;
  }
  if (el.id === "emoji-toggle") {
    closeStrokeMenu();
    toggleEmojiPanel();
    return;
  }

  closeStrokeMenu();
  closeEmojiPanel();

  if (el.dataset.brush === "stamp") {
    setActiveBrush(el);
    const emoji = el.dataset.emoji;
    const stamp = await makeEmojiStamp(emoji);
    setBrush({ mode: "stamp", stamp, stampId: `emoji:${emoji}` });
    return;
  }
  if (el.dataset.brush === "live-cam") {
    setActiveBrush(el);
    setBrush({ mode: "live-cam", stamp: liveCamCanvas, stampId: "live-cam" });
    return;
  }
  if (el.dataset.brush === "live-dom") {
    setActiveBrush(el);
    setBrush({ mode: "live-dom", stamp: null, stampId: "live-dom" });
    // Warm the cache so the first stamps aren't empty while we wait for
    // html2canvas to finish the initial capture.
    refreshLiveDomSnapshot();
    return;
  }
  if (el.dataset.brush === "pick") {
    setActiveBrush(el);
    startDomPicker();
    return;
  }
});

if (photoToggle) {
  photoToggle.addEventListener("click", () => {
    closeStrokeMenu();
    closeEmojiPanel();
    closeColorPanel();
    if (photoFile) photoFile.click();
  });
}

const eraserBtn = document.getElementById("eraser");
if (eraserBtn) {
  eraserBtn.addEventListener("click", () => {
    closeStrokeMenu();
    closeEmojiPanel();
    closeColorPanel();
    setBrush({ mode: "erase", stamp: null, stampId: "erase" });
    setActiveBrush(eraserBtn);
  });
}

function setActiveBrush(el) {
  brushes.querySelectorAll(".brush").forEach((b) => b.classList.toggle("active", b === el));
  const eraser = document.getElementById("eraser");
  if (eraser) eraser.classList.toggle("active", eraser === el);
}
function setBrush(next) {
  brush = next;
  syncToolAffordances();
}

function syncToolAffordances() {
  const colorsOn = brush.mode === "line";
  if (!swatches || !swatches.classList) return;
  swatches.classList.toggle("is-idle", !colorsOn);
  if (!colorsOn && colorPanel && !colorPanel.hidden) closeColorPanel();
}

function selectStroke(kind, el) {
  strokeKind = kind;
  setBrush({ mode: "line", stamp: null, stampId: kind });
  strokeToggle.innerHTML = el.innerHTML;
  if (el.dataset.i18nTip) strokeToggle.dataset.i18nTip = el.dataset.i18nTip;
  if (el.dataset.i18nAria) strokeToggle.dataset.i18nAria = el.dataset.i18nAria;
  strokeToggle.dataset.tip = strokeToggle.dataset.i18nTip ? t(strokeToggle.dataset.i18nTip) : "";
  const label = el.getAttribute && el.getAttribute("aria-label");
  if (label) strokeToggle.setAttribute("aria-label", label);
  strokeMenu.querySelectorAll(".stroke-opt").forEach((b) => b.classList.toggle("active", b === el));
  setActiveBrush(strokeToggle);
  closeStrokeMenu();
  closeEmojiPanel();
}

function toggleStrokeMenu() {
  closeColorPanel();
  if (brush.mode !== "line") {
    setBrush({ mode: "line", stamp: null, stampId: strokeKind });
    setActiveBrush(strokeToggle);
  }
  const willOpen = strokeMenu.hidden;
  strokeMenu.hidden = !willOpen;
  strokeToggle.setAttribute("aria-expanded", willOpen ? "true" : "false");
}

function closeStrokeMenu() {
  strokeMenu.hidden = true;
  strokeToggle.setAttribute("aria-expanded", "false");
}

document.addEventListener("pointerdown", (e) => {
  if (!strokeMenu.hidden && !strokeSlot.contains(e.target)) closeStrokeMenu();
  if (!emojiPanel.hidden && !emojiSlot.contains(e.target) && !emojiPanel.contains(e.target)) {
    closeEmojiPanel();
  }
  if (!colorPanel.hidden && !colorSlot.contains(e.target) && !colorPanel.contains(e.target)) {
    closeColorPanel();
  }
});

window.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (!emojiPanel.hidden) closeEmojiPanel();
  if (!colorPanel.hidden) closeColorPanel();
});

const EMOJI_CATS = [
  { id: "recent", label: "Usados", icon: "🕐" },
  { id: 0, label: "Caritas", icon: "😀" },
  { id: 1, label: "Personas", icon: "👋" },
  { id: 3, label: "Animales", icon: "🐶" },
  { id: 4, label: "Comida", icon: "🍔" },
  { id: 5, label: "Viajes", icon: "✈️" },
  { id: 6, label: "Actividades", icon: "⚽" },
  { id: 7, label: "Objetos", icon: "💡" },
  { id: 8, label: "Símbolos", icon: "🔣" },
  { id: 9, label: "Banderas", icon: "🏳️" },
];
const EMOJI_TONES = [
  { tone: 0, label: "Predeterminado", color: "#ffcc4d" },
  { tone: 1, label: "Piel clara", color: "#f7d7c4" },
  { tone: 2, label: "Piel clara media", color: "#e8b48a" },
  { tone: 3, label: "Piel media", color: "#c68642" },
  { tone: 4, label: "Piel oscura media", color: "#8d5524" },
  { tone: 5, label: "Piel oscura", color: "#4a2912" },
];
const EMOJI_RECENT_KEY = "air-draw-emoji-recent";
const EMOJI_SEED = ["🌸", "🔥", "❤️", "✨", "😀", "🐶", "⭐", "🌈"];

let emojiList = null;
let emojiByGroup = null;
let emojiLoad = null;
let emojiCategory = "recent";
let emojiTone = 0;

function foldText(value) {
  return value.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

function readRecentEmojis() {
  try {
    const saved = JSON.parse(localStorage.getItem(EMOJI_RECENT_KEY) || "null");
    if (Array.isArray(saved) && saved.length) return saved.filter((item) => typeof item === "string");
  } catch {
    /* ignore a bad saved list */
  }
  return EMOJI_SEED.slice();
}

function rememberEmoji(emoji) {
  const next = [emoji, ...readRecentEmojis().filter((item) => item !== emoji)].slice(0, 40);
  localStorage.setItem(EMOJI_RECENT_KEY, JSON.stringify(next));
}

function loadEmojiLibrary() {
  if (!emojiLoad) {
    emojiLoad = fetch("data/emojis-es.json")
      .then((res) => {
        if (!res.ok) throw new Error("emoji library");
        return res.json();
      })
      .then((list) => {
        emojiList = list
          .filter((item) => Number.isInteger(item.group) && item.group !== 2 && item.unicode)
          .sort((a, b) => (a.order || 0) - (b.order || 0));
        emojiList.forEach((item) => {
          item.haystack = foldText(`${item.label} ${(item.tags || []).join(" ")}`);
        });
        emojiByGroup = new Map();
        for (const item of emojiList) {
          if (!emojiByGroup.has(item.group)) emojiByGroup.set(item.group, []);
          emojiByGroup.get(item.group).push(item);
        }
      });
  }
  return emojiLoad;
}

function emojiGlyph(entry) {
  if (emojiTone && entry.skins && entry.skins[emojiTone - 1]) return entry.skins[emojiTone - 1].unicode;
  return entry.unicode;
}

function paintEmojiMessage(text) {
  emojiGrid.replaceChildren();
  const note = document.createElement("p");
  note.className = "emoji-empty";
  note.textContent = text;
  emojiGrid.appendChild(note);
}

function paintEmojiGlyphs(glyphs) {
  if (!glyphs.length) {
    paintEmojiMessage("Nada con eso");
    return;
  }
  const frag = document.createDocumentFragment();
  for (const glyph of glyphs) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "emoji-cell";
    btn.textContent = glyph.char;
    btn.title = glyph.label || glyph.char;
    btn.dataset.emoji = glyph.char;
    frag.appendChild(btn);
  }
  emojiGrid.replaceChildren(frag);
}

function renderEmojiView() {
  if (!emojiList) return;
  const query = foldText(emojiSearch.value.trim());
  if (query) {
    emojiCats.querySelectorAll(".emoji-cat").forEach((btn) => btn.classList.remove("active"));
    const matches = [];
    for (const item of emojiList) {
      if (!item.haystack.includes(query)) continue;
      matches.push({ char: emojiGlyph(item), label: item.label });
      if (matches.length === 240) break;
    }
    paintEmojiGlyphs(matches);
    return;
  }
  emojiCats.querySelectorAll(".emoji-cat").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.cat === String(emojiCategory));
  });
  if (emojiCategory === "recent") {
    paintEmojiGlyphs(readRecentEmojis().map((char) => ({ char, label: "Usado" })));
    return;
  }
  const group = emojiByGroup.get(emojiCategory) || [];
  paintEmojiGlyphs(group.map((item) => ({ char: emojiGlyph(item), label: item.label })));
}

function placeEmojiPanel() {
  const anchor = emojiToggle.getBoundingClientRect();
  const width = 360;
  const height = Math.min(420, window.innerHeight - 24);
  emojiPanel.style.width = `${width}px`;
  emojiPanel.style.height = `${height}px`;
  let top = anchor.top + anchor.height / 2 - height / 2;
  top = Math.max(12, Math.min(top, window.innerHeight - height - 12));
  let left = anchor.left - 14 - width;
  if (left < 12) left = anchor.right + 14;
  emojiPanel.style.top = `${top}px`;
  emojiPanel.style.left = `${left}px`;
}

function closeEmojiPanel() {
  emojiPanel.hidden = true;
  emojiToggle.setAttribute("aria-expanded", "false");
}

async function toggleEmojiPanel() {
  const willOpen = emojiPanel.hidden;
  if (!willOpen) {
    closeEmojiPanel();
    return;
  }
  closeColorPanel();
  if (brush.mode !== "stamp") {
    setActiveBrush(emojiToggle);
    setBrush({ mode: "stamp", stamp: makeEmojiStamp(currentEmoji), stampId: `emoji:${currentEmoji}` });
  }
  emojiPanel.hidden = false;
  emojiToggle.setAttribute("aria-expanded", "true");
  placeEmojiPanel();
  paintEmojiMessage("Cargando emojis…");
  try {
    await loadEmojiLibrary();
    renderEmojiView();
    emojiSearch.focus();
  } catch {
    paintEmojiMessage("No pude cargar los emojis.");
  }
}

function chooseEmoji(emoji) {
  currentEmoji = emoji;
  emojiToggle.textContent = emoji;
  rememberEmoji(emoji);
  setActiveBrush(emojiToggle);
  setBrush({ mode: "stamp", stamp: makeEmojiStamp(emoji), stampId: `emoji:${emoji}` });
  closeEmojiPanel();
}

EMOJI_CATS.forEach((cat) => {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "emoji-cat";
  btn.dataset.cat = String(cat.id);
  btn.title = cat.label;
  btn.textContent = cat.icon;
  if (cat.id === "recent") btn.classList.add("active");
  emojiCats.appendChild(btn);
});

EMOJI_TONES.forEach((tone) => {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "emoji-tone";
  btn.title = tone.label;
  btn.style.background = tone.color;
  btn.dataset.tone = String(tone.tone);
  if (tone.tone === 0) btn.classList.add("active");
  emojiTones.appendChild(btn);
});

emojiCats.addEventListener("click", (e) => {
  const btn = e.target.closest(".emoji-cat");
  if (!btn || !emojiList) return;
  emojiSearch.value = "";
  emojiCategory = btn.dataset.cat === "recent" ? "recent" : Number(btn.dataset.cat);
  renderEmojiView();
});

emojiTones.addEventListener("click", (e) => {
  const btn = e.target.closest(".emoji-tone");
  if (!btn) return;
  emojiTone = Number(btn.dataset.tone);
  emojiTones.querySelectorAll(".emoji-tone").forEach((el) => el.classList.toggle("active", el === btn));
  if (emojiList) renderEmojiView();
});

emojiGrid.addEventListener("click", (e) => {
  const cell = e.target.closest(".emoji-cell");
  if (!cell) return;
  chooseEmoji(cell.dataset.emoji);
});

emojiSearch.addEventListener("input", () => {
  if (emojiList) renderEmojiView();
});

window.addEventListener("resize", () => {
  if (!emojiPanel.hidden) placeEmojiPanel();
});

clearBtn.addEventListener("click", () => runShatterClear());
undoBtn.addEventListener("click", () => undoStroke());

// What the screen shows: the camera, cover-cropped and mirrored, with the
// ink on top. The toolbar, hint and finger cursor stay out of the file.
function visibleCameraCrop() {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const cw = ink.width;
  const ch = ink.height;
  if (!vw || !vh || !cw || !ch) return null;
  const scale = Math.max(cw / vw, ch / vh);
  const ox = (cw - vw * scale) / 2;
  const oy = (ch - vh * scale) / 2;
  return {
    sx: -ox / scale,
    sy: -oy / scale,
    sw: cw / scale,
    sh: ch / scale,
  };
}

function captureFrame() {
  const cw = ink.width;
  const ch = ink.height;
  const usingPhoto = photoMode && photoEl && photoEl.naturalWidth;
  const crop = usingPhoto ? null : visibleCameraCrop();
  let sourceScale = crop ? crop.sw / cw : 0;
  if (usingPhoto) {
    const cover = Math.max(cw / photoEl.naturalWidth, ch / photoEl.naturalHeight);
    sourceScale = (cw / cover) / cw;
  }
  let outScale = Math.max(sourceScale, 1);
  let outW = Math.round(cw * outScale);
  let outH = Math.round(ch * outScale);
  const longest = Math.max(outW, outH);
  if (longest > 8192) {
    const fit = 8192 / longest;
    outW = Math.round(outW * fit);
    outH = Math.round(outH * fit);
  }

  const out = document.createElement("canvas");
  out.width = outW;
  out.height = outH;
  const ctx = out.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.fillStyle = "#0b0d10";
  ctx.fillRect(0, 0, outW, outH);

  if (photoMode) {
    if (usingPhoto) drawCover(ctx, photoEl, photoEl.naturalWidth, photoEl.naturalHeight, outW, outH);
    ctx.drawImage(ink, 0, 0, outW, outH);
    return out;
  }

  ctx.save();
  ctx.translate(outW, 0);
  ctx.scale(-1, 1);
  if (crop) {
    ctx.filter = "brightness(0.55) saturate(0.8)";
    ctx.drawImage(video, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, outW, outH);
    ctx.filter = "none";
  }
  ctx.drawImage(ink, 0, 0, outW, outH);
  ctx.restore();
  return out;
}

function downloadCanvas(canvas) {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const a = document.createElement("a");
  a.download = `captura-${stamp}.png`;
  a.href = canvas.toDataURL("image/png");
  a.click();
}

saveBtn.addEventListener("click", () => {
  downloadCanvas(captureFrame());
});

function clearInkImmediate() {
  inkCtx.clearRect(0, 0, ink.width, ink.height);
}

const undoStack = [];
const MAX_UNDO = 30;

function updateUndoButton() {
  undoBtn.disabled = undoStack.length === 0;
}

function snapshotInk() {
  const snap = document.createElement("canvas");
  snap.width = ink.width;
  snap.height = ink.height;
  const ctx = snap.getContext("2d");
  if (ctx) ctx.drawImage(ink, 0, 0);
  return snap;
}

function pushUndo() {
  undoStack.push(snapshotInk());
  if (undoStack.length > MAX_UNDO) undoStack.shift();
  updateUndoButton();
}

function undoStroke() {
  const snap = undoStack.pop();
  updateUndoButton();
  if (!snap) return;
  wasDrawing = false;
  lastStrokePt = null;
  const inkSnap = snap.ink || snap;
  inkCtx.clearRect(0, 0, ink.width, ink.height);
  inkCtx.drawImage(inkSnap, 0, 0);
  inkCtx.lineCap = "round";
  inkCtx.lineJoin = "round";
}

function drawCover(ctx, source, sw, sh, dw, dh) {
  const scale = Math.max(dw / sw, dh / sh);
  const w = sw * scale;
  const h = sh * scale;
  ctx.drawImage(source, (dw - w) / 2, (dh - h) / 2, w, h);
}

function flipInk() {
  const snap = snapshotInk();
  inkCtx.setTransform(1, 0, 0, 1, 0, 0);
  inkCtx.clearRect(0, 0, ink.width, ink.height);
  inkCtx.save();
  inkCtx.translate(ink.width, 0);
  inkCtx.scale(-1, 1);
  inkCtx.imageSmoothingEnabled = false;
  inkCtx.drawImage(snap, 0, 0);
  inkCtx.restore();
  inkCtx.imageSmoothingEnabled = true;
  inkCtx.lineCap = "round";
  inkCtx.lineJoin = "round";
}

function parkStroke() {
  dropPenStroke();
  releaseControl();
}

function enterPhotoMode(url) {
  if (!photoMode) {
    parkStroke();
    flipInk();
    photoMode = true;
    if (ink.parentElement) ink.parentElement.classList.add("photo-mode");
  }
  if (photoUrl && photoUrl !== url) URL.revokeObjectURL(photoUrl);
  photoUrl = url;
  photoEl.src = url;
  photoEl.hidden = false;
  photoToggle.classList.add("on");
  if (photoTools) photoTools.hidden = false;
}

function leavePhotoMode() {
  if (!photoMode) return;
  parkStroke();
  flipInk();
  photoMode = false;
  if (ink.parentElement) ink.parentElement.classList.remove("photo-mode");
  photoEl.hidden = true;
  photoEl.removeAttribute("src");
  if (photoUrl) URL.revokeObjectURL(photoUrl);
  photoUrl = null;
  photoToggle.classList.remove("on");
  if (photoTools) photoTools.hidden = true;
}

photoFile.addEventListener("change", () => {
  const file = photoFile.files && photoFile.files[0];
  photoFile.value = "";
  if (!file) return;
  const url = URL.createObjectURL(file);
  const image = new Image();
  image.onload = () => enterPhotoMode(url);
  image.onerror = () => URL.revokeObjectURL(url);
  image.src = url;
});

if (photoExit) photoExit.addEventListener("click", () => leavePhotoMode());

// ---- html2canvas-powered stamp builders -----------------------------------

// Draw only the emoji. The previous stamp sat on a white radial circle.
function makeEmojiStamp(emoji) {
  const size = 160;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, size, size);
  ctx.font = "120px 'Apple Color Emoji','Segoe UI Emoji','Noto Color Emoji',sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(emoji, size / 2, size / 2 + 6);
  return canvas;
}

// ---- Live capture helpers -------------------------------------------------

// Grab the current video frame into liveCamCanvas. We crop to a centered
// square and mirror horizontally so the stamps match what the user sees on
// screen (the video element is also CSS-mirrored).
function captureLiveCamFrame() {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) return false;
  const side = Math.min(vw, vh);
  const sx = (vw - side) / 2;
  const sy = (vh - side) / 2;
  liveCamCtx.save();
  liveCamCtx.translate(liveCamCanvas.width, 0);
  liveCamCtx.scale(-1, 1);
  liveCamCtx.drawImage(
    video,
    sx, sy, side, side,
    0, 0, liveCamCanvas.width, liveCamCanvas.height
  );
  liveCamCtx.restore();
  return true;
}

// Throttled html2canvas of the `.stage` — but we hide the ink + overlay +
// shatter layers during capture so stamps don't recursively include previous
// stamps (otherwise you get turtles-all-the-way-down feedback).
async function refreshLiveDomSnapshot() {
  if (liveDomCapturing) return;
  liveDomCapturing = true;

  const stage = document.querySelector(".stage");
  const hidden = [ink, overlay, shatterLayer];
  const prev = hidden.map((el) => el.style.visibility);
  hidden.forEach((el) => (el.style.visibility = "hidden"));

  try {
    const snap = await html2canvas(stage, {
      backgroundColor: null,
      scale: 0.45,   // downscale aggressively — stamps are tiny anyway
      logging: false,
      useCORS: true,
      ignoreElements: (el) => el.id === "picker-overlay" || el.id === "shatter-layer",
    });
    liveDomCanvas = snap;
    liveDomLastAt = performance.now();
  } catch (err) {
    console.warn("live-dom snapshot failed", err);
  } finally {
    hidden.forEach((el, i) => (el.style.visibility = prev[i]));
    liveDomCapturing = false;
  }
}

// ---- DOM-element picker: turn ANY element on the page into a brush --------

let pickBindings = null;

function startDomPicker() {
  pickerOverlay.hidden = false;
  let highlighted = null;

  // Temporarily let mouse events through for hit-testing, but the overlay's
  // own crosshair cursor still applies because it's the topmost element.
  pickerOverlay.style.pointerEvents = "none";

  const onMove = (e) => {
    const el = document.elementFromPoint(e.clientX, e.clientY);
    // Don't allow picking the shatter layer (empty), the ink/overlay canvases
    // (they're giant and transparent), or the picker itself.
    if (!el || el === pickerOverlay || el === ink || el === overlay || el === video) return;
    if (highlighted && highlighted !== el) highlighted.classList.remove("pick-highlight");
    highlighted = el;
    highlighted.classList.add("pick-highlight");
  };

  const cleanup = () => {
    pickerOverlay.hidden = true;
    pickerOverlay.style.pointerEvents = "";
    if (highlighted) highlighted.classList.remove("pick-highlight");
    window.removeEventListener("mousemove", onMove, true);
    window.removeEventListener("click", onClick, true);
    window.removeEventListener("keydown", onKey, true);
    pickBindings = null;
  };

  const onClick = async (e) => {
    const target = document.elementFromPoint(e.clientX, e.clientY);
    if (!target || target === pickerOverlay) return;
    e.preventDefault();
    e.stopPropagation();
    cleanup();

    statusEl.textContent = "Preparando pincel…";
    try {
      const canvas = await html2canvas(target, {
        backgroundColor: null,
        scale: 1,
        logging: false,
        useCORS: true,
      });
      setBrush({
        mode: "stamp",
        stamp: canvas,
        stampId: `dom:${target.tagName}:${Date.now()}`,
      });
      statusEl.textContent = "Siguiendo la mano";
    } catch (err) {
      console.error(err);
      statusEl.textContent = "No pude capturar ese elemento. Probá con otro.";
    }
  };

  const onKey = (e) => {
    if (e.key === "Escape") cleanup();
  };

  window.addEventListener("mousemove", onMove, true);
  window.addEventListener("click", onClick, true);
  window.addEventListener("keydown", onKey, true);
  pickBindings = { cleanup };
}

// ---- Shatter-clear animation ----------------------------------------------

let shatterRunning = false;

async function runShatterClear() {
  if (shatterRunning) return;
  shatterRunning = true;
  undoStack.length = 0;
  updateUndoButton();

  // Snapshot the current ink into an image that we can tile. Using the canvas
  // itself (vs. html2canvas on a wrapper) is faster and doesn't need any
  // DOM-font-loading detour. html2canvas still gets used for stamp brushes.
  const snapshotUrl = ink.toDataURL("image/png");
  const { innerWidth: W, innerHeight: H } = window;

  // Grid of tiles.
  const cols = 14;
  const rows = Math.round(cols * (H / W));
  const tileW = W / cols;
  const tileH = H / rows;

  // Each shard is a div with the full-frame image set as background-position
  // to reveal its one tile.
  const durationMs = 900;
  const shards = [];
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const div = document.createElement("div");
      div.className = "shard";
      div.style.cssText = `
        width: ${tileW}px;
        height: ${tileH}px;
        left: ${x * tileW}px;
        top: ${y * tileH}px;
        background-image: url(${snapshotUrl});
        background-position: ${-x * tileW}px ${-y * tileH}px;
        background-size: ${W}px ${H}px;
      `;
      const dx = (Math.random() - 0.5) * 600;
      const dy = 400 + Math.random() * 400;
      const rot = (Math.random() - 0.5) * 720;
      const scale = 0.3 + Math.random() * 0.6;
      div.style.setProperty("--dx", `${dx}px`);
      div.style.setProperty("--dy", `${dy}px`);
      div.style.setProperty("--rot", `${rot}deg`);
      div.style.setProperty("--scale", scale);
      div.style.animation = `shard-fall ${durationMs}ms cubic-bezier(0.4, 0, 0.8, 1) forwards`;
      div.style.animationDelay = `${Math.random() * 120}ms`;
      shatterLayer.appendChild(div);
      shards.push(div);
    }
  }

  // Clear the ink under the shards immediately so the shards *are* the
  // visible representation of the drawing.
  clearInkImmediate();

  await new Promise((r) => setTimeout(r, durationMs + 150));
  for (const s of shards) s.remove();
  shatterRunning = false;
}

// ---- Gesture classification ------------------------------------------------

function fingersUp(landmarks) {
  const tipIds = [4, 8, 12, 16, 20];
  const pipIds = [3, 6, 10, 14, 18];
  const wrist = landmarks[0];
  const up = [false];

  // Distance from the wrist, not "is it pointing up". A circle sends the
  // finger sideways and down; that used to look like the finger had folded
  // and the stroke stopped.
  for (let i = 1; i < 5; i++) {
    const tip = landmarks[tipIds[i]];
    const pip = landmarks[pipIds[i]];
    const tipW = Math.hypot(tip.x - wrist.x, tip.y - wrist.y);
    const pipW = Math.hypot(pip.x - wrist.x, pip.y - wrist.y) || 1e-6;
    const margin = i === 1 ? 1.05 : 1.22;
    up.push(tipW > pipW * margin);
  }
  return up;
}

function classify(up) {
  const [, idx, mid, ring, pinky] = up;
  if (idx && mid && !ring && !pinky) return "hover";
  if (idx && !mid && !ring && !pinky) return "draw";
  return "idle";
}

function stableGesture(raw) {
  if (raw === currentGesture) {
    pendingGesture = raw;
    pendingFrames = 0;
    return currentGesture;
  }
  if (raw !== pendingGesture) {
    pendingGesture = raw;
    pendingFrames = 1;
  } else {
    pendingFrames += 1;
  }
  const needed =
    currentGesture === "draw" && raw === "idle"
      ? 8
      : currentGesture === "draw" && raw !== "draw"
        ? EXIT_DRAW_FRAMES
        : ENTER_DRAW_FRAMES;
  if (pendingFrames >= needed) {
    currentGesture = raw;
    pendingFrames = 0;
  }
  return currentGesture;
}

function filterAlpha(cutoff, dtMs) {
  const te = Math.max(dtMs, 1) / 1000;
  const tau = 1 / (2 * Math.PI * cutoff);
  return 1 / (1 + tau / te);
}

// One Euro filter. A still finger keeps almost none of the camera noise.
// A fast move raises the cutoff so the line still follows the hand.
function filterTip(raw, dtMs) {
  if (!tipFilter) {
    tipFilter = { x: raw.x, y: raw.y, dx: 0, dy: 0 };
    return { x: raw.x, y: raw.y };
  }
  const te = Math.max(dtMs, 1) / 1000;
  const dAlpha = filterAlpha(1.5, dtMs);
  const dx = (raw.x - tipFilter.x) / te;
  const dy = (raw.y - tipFilter.y) / te;
  tipFilter.dx += (dx - tipFilter.dx) * dAlpha;
  tipFilter.dy += (dy - tipFilter.dy) * dAlpha;
  const speed = Math.hypot(tipFilter.dx, tipFilter.dy);
  const alpha = filterAlpha(1 + speed * 0.015, dtMs);
  tipFilter.x += (raw.x - tipFilter.x) * alpha;
  tipFilter.y += (raw.y - tipFilter.y) * alpha;
  return { x: tipFilter.x, y: tipFilter.y };
}

function landmarkToCanvas(lm) {
  const vw = video.videoWidth || 1280;
  const vh = video.videoHeight || 720;
  const cw = overlay.width;
  const ch = overlay.height;
  const scale = Math.max(cw / vw, ch / vh);
  const sw = vw * scale;
  const sh = vh * scale;
  const ox = (cw - sw) / 2;
  const oy = (ch - sh) / 2;
  let x = lm.x * sw + ox;
  if (photoMode) x = cw - x;
  return { x, y: lm.y * sh + oy };
}

// ---- Rendering -------------------------------------------------------------

function strokeColor() {
  if (rainbow) {
    strokeHue = (strokeHue + 4) % 360;
    return `hsl(${strokeHue} 95% 60%)`;
  }
  return color;
}

function drawLineSegment(a, b, velocity) {
  if (strokeKind === "crayon") return drawCrayon(a, b);
  if (strokeKind === "marker") return drawMarker(a, b, velocity);
  if (strokeKind === "chalk") return drawChalk(a, b);
  drawPencil(a, b, velocity);
}

function pencilWidth(velocity) {
  // A little thinner on a fast flick. Kept narrow so noisy speed
  // doesn't make the edges pulse.
  const v = Math.min(1, velocity / 80);
  return brushSize * (1.04 - v * 0.08);
}

function strokePencil(from, to, velocity, control) {
  inkCtx.save();
  inkCtx.lineCap = "round";
  inkCtx.lineJoin = "round";
  inkCtx.strokeStyle = strokeColor();
  inkCtx.lineWidth = pencilWidth(velocity);
  inkCtx.beginPath();
  inkCtx.moveTo(from.x, from.y);
  if (control) inkCtx.quadraticCurveTo(control.x, control.y, to.x, to.y);
  else inkCtx.lineTo(to.x, to.y);
  inkCtx.stroke();
  inkCtx.restore();
}

function drawPencil(a, b, velocity) {
  strokePencil(a, b, velocity, null);
}

// The committed ink stops at the last corner. The rest, up to the finger,
// has to be painted too or a circle looks open and a dropout eats the end.
function pencilTail() {
  const from = curveFrom || lastStrokePt;
  if (!from || !smoothed) return null;
  if (Math.hypot(smoothed.x - from.x, smoothed.y - from.y) < 0.4) return null;
  return { from, to: smoothed };
}

function paintPencilTail(ctx, velocity) {
  if (brush.mode !== "line" || strokeKind !== "pencil") return false;
  const tail = pencilTail();
  if (!tail) return false;
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = strokeColor();
  ctx.globalAlpha = 1;
  ctx.lineWidth = pencilWidth(velocity || 0);
  ctx.beginPath();
  ctx.moveTo(tail.from.x, tail.from.y);
  ctx.lineTo(tail.to.x, tail.to.y);
  ctx.stroke();
  ctx.restore();
  return true;
}

function commitPencilTail(nowMs) {
  const drew = paintPencilTail(inkCtx, 0);
  if (smoothed && (drew || lastStrokePt)) {
    lastInkPt = { x: smoothed.x, y: smoothed.y };
    lastInkAt = nowMs;
  }
  return drew;
}

function drawCrayon(a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  const width = Math.max(brushSize * 1.3, 6);
  const tone = strokeColor();
  inkCtx.save();
  inkCtx.lineCap = "round";
  inkCtx.lineJoin = "round";
  inkCtx.strokeStyle = tone;
  inkCtx.globalAlpha = 0.5;
  inkCtx.lineWidth = width * 0.7;
  inkCtx.beginPath();
  inkCtx.moveTo(a.x, a.y);
  inkCtx.lineTo(b.x, b.y);
  inkCtx.stroke();
  for (let i = 0; i < 2; i++) {
    const off = (Math.random() - 0.5) * width * 0.65;
    inkCtx.globalAlpha = 0.22;
    inkCtx.lineWidth = Math.max(1.5, width * 0.22);
    inkCtx.beginPath();
    inkCtx.moveTo(a.x + nx * off, a.y + ny * off);
    inkCtx.lineTo(b.x + nx * off, b.y + ny * off);
    inkCtx.stroke();
  }
  const specks = Math.min(6, Math.max(1, Math.floor(len / 6)));
  inkCtx.fillStyle = tone;
  for (let i = 0; i < specks; i++) {
    const t = Math.random();
    const off = (Math.random() - 0.5) * width * 0.9;
    inkCtx.globalAlpha = 0.25 + Math.random() * 0.35;
    inkCtx.beginPath();
    inkCtx.arc(
      a.x + dx * t + nx * off,
      a.y + dy * t + ny * off,
      0.6 + Math.random() * 0.8,
      0,
      Math.PI * 2
    );
    inkCtx.fill();
  }
  inkCtx.restore();
}

function drawMarker(a, b, velocity) {
  const v = Math.min(1, velocity / 50);
  inkCtx.save();
  inkCtx.lineCap = "round";
  inkCtx.lineJoin = "round";
  inkCtx.globalAlpha = 0.42;
  inkCtx.strokeStyle = strokeColor();
  inkCtx.lineWidth = Math.max(brushSize * (2.4 - v * 0.3), 10);
  inkCtx.beginPath();
  inkCtx.moveTo(a.x, a.y);
  inkCtx.lineTo(b.x, b.y);
  inkCtx.stroke();
  inkCtx.restore();
}

function drawChalk(a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  const width = Math.max(brushSize * 0.95, 4);
  const steps = Math.max(3, Math.floor(len / 1.6));
  inkCtx.save();
  inkCtx.fillStyle = strokeColor();
  for (let i = 0; i < steps; i++) {
    if (Math.random() < 0.12) continue;
    const t = (i + 0.5) / steps;
    const spread = (Math.random() - 0.5) * width;
    const r = Math.max(0.8, brushSize * (0.1 + Math.random() * 0.14));
    inkCtx.globalAlpha = 0.32 + Math.random() * 0.5;
    inkCtx.beginPath();
    inkCtx.arc(
      a.x + dx * t + nx * spread,
      a.y + dy * t + ny * spread,
      r,
      0,
      Math.PI * 2
    );
    inkCtx.fill();
  }
  const t = Math.random();
  const dust = (Math.random() - 0.5) * width * 2.1;
  inkCtx.globalAlpha = 0.22;
  inkCtx.beginPath();
  inkCtx.arc(a.x + dx * t + nx * dust, a.y + dy * t + ny * dust, 0.7, 0, Math.PI * 2);
  inkCtx.fill();
  inkCtx.restore();
}

function stampAt(x, y, velocity) {
  if (!brush.stamp) return;
  const stamp = brush.stamp;
  // Emojis are small glyphs — they need multiplying up against the slider.
  // Live-cam / live-dom already start from a sensible pixel-dimension source
  // so they scale up more aggressively and read as recognizable snapshots.
  const scaleForMode = {
    stamp: 3,
    "live-cam": 5,
    "live-dom": 6,
  }[brush.mode] || 3;
  const base = brushSize * scaleForMode;
  const v = Math.min(1, velocity / 40);
  const jitter = 1 - v * 0.25 + (Math.random() - 0.5) * 0.15;
  const size = Math.max(14, base * jitter);
  // Big rotational jitter makes emojis fun but would make a face-trail look
  // chaotic, so tame the angle when live-capturing.
  const angleRange = brush.mode === "line" || brush.mode === "stamp" ? 0.8 : 0.25;
  const angle = (Math.random() - 0.5) * angleRange;
  const aspect = stamp.height / stamp.width;

  inkCtx.save();
  inkCtx.translate(x, y);
  inkCtx.rotate(angle);
  inkCtx.globalAlpha = 0.92;
  inkCtx.drawImage(stamp, -size / 2, -(size * aspect) / 2, size, size * aspect);
  inkCtx.restore();
}

// ---- Hand tracking ---------------------------------------------------------
// MediaPipe's runtime uploads every frame through WebGL and crashes in Chrome
// with "Cannot read properties of undefined (reading 'activeTexture')".
// TensorFlow's CPU backend reads pixels from a 2D canvas instead.

const sample = document.createElement("canvas");
const sampleCtx = sample.getContext("2d", { willReadFrequently: true });

function eraseStroke(from, to) {
  const same = from.x === to.x && from.y === to.y;
  inkCtx.save();
  inkCtx.globalCompositeOperation = "destination-out";
  inkCtx.lineCap = "round";
  inkCtx.lineJoin = "round";
  inkCtx.strokeStyle = "#000";
  inkCtx.lineWidth = Math.max(brushSize, 12);
  inkCtx.beginPath();
  inkCtx.moveTo(from.x, from.y);
  inkCtx.lineTo(same ? to.x + 0.01 : to.x, to.y);
  inkCtx.stroke();
  inkCtx.restore();
}

function renderDrawPoint(point, vel, now, allowRejoin) {
  if (brush.mode === "erase") {
    if (!wasDrawing) pushUndo();
    eraseStroke(lastStrokePt || point, point);
    lastStrokePt = { x: point.x, y: point.y };
    wasDrawing = true;
    drawCursor(point.x, point.y, "rgba(255,255,255,0.95)", Math.max(brushSize, 14), false);
    return;
  }

  if (brush.mode === "live-cam") {
    captureLiveCamFrame();
    brush.stamp = liveCamCanvas;
  } else if (brush.mode === "live-dom") {
    if (liveDomCanvas) brush.stamp = liveDomCanvas;
    if (now - liveDomLastAt > LIVE_DOM_TTL) refreshLiveDomSnapshot();
  }

  const isStamping = brush.mode !== "line";

  if (!wasDrawing) {
    const gap = lastInkPt
      ? Math.hypot(point.x - lastInkPt.x, point.y - lastInkPt.y)
      : Infinity;
    const rejoin = allowRejoin && lastInkPt && now - lastInkAt < 420 && gap < 140;
    if (rejoin) {
      if (gap > 0.5 && brush.mode === "line" && strokeKind === "pencil") {
        strokePencil(lastInkPt, point, vel, null);
      }
      lastStrokePt = { x: point.x, y: point.y };
      curveFrom = null;
      strokeDistance = 0;
    } else {
      pushUndo();
      lastStrokePt = { x: point.x, y: point.y };
      curveFrom = null;
      strokeDistance = 0;
      strokeHue = Math.random() * 360;
      if (isStamping) stampAt(point.x, point.y, vel);
    }
  } else if (brush.mode === "line" && strokeKind === "pencil") {
    const dx = point.x - lastStrokePt.x;
    const dy = point.y - lastStrokePt.y;
    if (Math.hypot(dx, dy) >= 3.5) {
      const mid = {
        x: (lastStrokePt.x + point.x) / 2,
        y: (lastStrokePt.y + point.y) / 2,
      };
      if (curveFrom) strokePencil(curveFrom, mid, vel, lastStrokePt);
      else strokePencil(lastStrokePt, mid, vel, null);
      curveFrom = mid;
      lastStrokePt = { x: point.x, y: point.y };
    }
  } else {
    if (brush.mode === "line") {
      drawLineSegment(lastStrokePt, point, vel);
    } else if (isStamping) {
      const dx = point.x - lastStrokePt.x;
      const dy = point.y - lastStrokePt.y;
      const dist = Math.hypot(dx, dy);
      const step = Math.max(brushSize * 1.6, 18);
      let walked = step - (strokeDistance % step);
      while (walked < dist) {
        const t = walked / dist;
        if (brush.mode === "live-cam") captureLiveCamFrame();
        stampAt(lastStrokePt.x + dx * t, lastStrokePt.y + dy * t, vel);
        walked += step;
      }
      strokeDistance += dist;
    }
    lastStrokePt = { x: point.x, y: point.y };
  }
  wasDrawing = true;
  paintPencilTail(overlayCtx, vel);
  drawCursor(point.x, point.y, pointerPink, brushSize, true);
}

function readHands(results) {
  const landmarks = results.multiHandLandmarks || [];
  const hands = [];
  for (let i = 0; i < landmarks.length; i++) {
    const lm = landmarks[i];
    if (!lm || lm.length < 21) continue;
    hands.push({
      landmarks: lm,
      label: results.multiHandedness?.[i]?.label || "Hand",
      wrist: landmarkToCanvas(lm[0]),
    });
  }
  return hands;
}

function closestHand(hands, wrist) {
  let best = hands[0];
  let bestD = Infinity;
  for (const hand of hands) {
    const d = Math.hypot(hand.wrist.x - wrist.x, hand.wrist.y - wrist.y);
    if (d < bestD) {
      best = hand;
      bestD = d;
    }
  }
  return best;
}

function dropPenStroke() {
  if (!wasDrawing) return;
  commitPencilTail(performance.now());
  wasDrawing = false;
  lastStrokePt = null;
  curveFrom = null;
  smoothed = null;
  tipFilter = null;
}

// One hand is always the pencil. While the pencil is briefly gone, the
// remaining hand keeps being the other hand instead of stealing the stroke.
function pickPen(hands) {
  if (!hands.length) return { pen: null, control: null, holding: false };
  if (hands.length === 1) {
    const only = hands[0];
    const penMissing = penLabel && only.label !== penLabel;
    if (penMissing && awayFrames < MAX_MISSING) {
      awayFrames += 1;
      return { pen: null, control: only, holding: true };
    }
    if (penMissing) dropPenStroke();
    awayFrames = 0;
    penLabel = only.label;
    penWrist = only.wrist;
    return { pen: only, control: null, holding: false };
  }

  awayFrames = 0;
  let pen = null;
  if (penLabel) {
    const same = hands.filter((hand) => hand.label === penLabel);
    if (same.length === 1) pen = same[0];
    else if (same.length > 1 && penWrist) pen = closestHand(same, penWrist);
  }
  if (!pen && penWrist) pen = closestHand(hands, penWrist);
  if (!pen) {
    const drawing = hands.filter((hand) => classify(fingersUp(hand.landmarks)) === "draw");
    pen = drawing[0] || hands.find((hand) => hand.label === "Right") || hands[0];
  }
  penLabel = pen.label;
  penWrist = pen.wrist;
  return { pen, control: hands.find((hand) => hand !== pen) || null, holding: false };
}

function controlPose(lm) {
  const up = fingersUp(lm);
  if (up[1] && up[2] && up[3] && up[4]) return "size";
  if (!up[1] && !up[2] && !up[3] && !up[4]) return "fist";
  return "idle";
}

function stableControl(raw) {
  if (raw === controlGesture) {
    controlPending = raw;
    controlPendingFrames = 0;
    return controlGesture;
  }
  if (raw !== controlPending) {
    controlPending = raw;
    controlPendingFrames = 1;
  } else {
    controlPendingFrames += 1;
  }
  const needed = raw === "size" ? 4 : raw === "fist" ? 3 : 2;
  if (controlPendingFrames >= needed) {
    controlGesture = raw;
    controlPendingFrames = 0;
  }
  return controlGesture;
}

function releaseSize() {
  sizeAnchor = null;
  sizeY = null;
  sizeWarm = 0;
}

function releaseControl() {
  grabAnchor = null;
  grabRemainder = { x: 0, y: 0 };
  grabUndoPushed = false;
  releaseSize();
  controlGesture = "idle";
  controlPending = "idle";
  controlPendingFrames = 0;
}

// Open palm is the start. While it stays open, lifting or lowering the
// hand glides the slider. A short lift covers the whole range.
function applyHandHeight(lm) {
  const y = landmarkToCanvas(lm[0]).y;
  sizeY = sizeY == null ? y : sizeY + (y - sizeY) * 0.45;
  sizeWarm += 1;
  if (sizeWarm < 5) return "size-arm";
  if (!sizeAnchor) {
    sizeAnchor = { y: sizeY, size: brushSize };
    return "size";
  }
  const lifted = sizeAnchor.y - sizeY;
  if (Math.abs(lifted) < 10) return "size";
  const next = Math.max(2, Math.min(60, Math.round(sizeAnchor.size + lifted * 0.36)));
  if (next !== brushSize) setBrushSize(next);
  return "size";
}

function clampDeltaToBox(dx, dy, box, width, height) {
  if (!box) return { dx, dy };
  let nx = dx;
  let ny = dy;
  if (box.w >= width) nx = 0;
  else {
    if (box.x + nx < 0) nx = -box.x;
    if (box.x + box.w + nx > width) nx = width - box.x - box.w;
  }
  if (box.h >= height) ny = 0;
  else {
    if (box.y + ny < 0) ny = -box.y;
    if (box.y + box.h + ny > height) ny = height - box.y - box.h;
  }
  return { dx: nx, dy: ny };
}

function inkBounds() {
  if (!inkCtx.getImageData || !ink.width || !ink.height) return null;
  const w = ink.width;
  const h = ink.height;
  const data = inkCtx.getImageData(0, 0, w, h).data;
  const step = 2;
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < h; y += step) {
    const row = y * w;
    for (let x = 0; x < w; x += step) {
      if (data[(row + x) * 4 + 3] < 16) continue;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < 0) return null;
  const x0 = Math.max(0, minX - step);
  const y0 = Math.max(0, minY - step);
  const x1 = Math.min(w, maxX + step + 1);
  const y1 = Math.min(h, maxY + step + 1);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

function translateInk(dx, dy) {
  const ix = Math.round(dx);
  const iy = Math.round(dy);
  if (!ix && !iy) return;
  const snap = snapshotInk();
  inkCtx.setTransform(1, 0, 0, 1, 0, 0);
  inkCtx.clearRect(0, 0, ink.width, ink.height);
  inkCtx.imageSmoothingEnabled = false;
  inkCtx.drawImage(snap, ix, iy);
  inkCtx.imageSmoothingEnabled = true;
  inkCtx.lineCap = "round";
  inkCtx.lineJoin = "round";
  if (smoothed) {
    lastStrokePt = { x: smoothed.x, y: smoothed.y };
    curveFrom = null;
    lastInkPt = { x: smoothed.x, y: smoothed.y };
  }
}

function updateControl(lm) {
  const pose = stableControl(controlPose(lm));
  if (pose === "size") {
    grabAnchor = null;
    grabRemainder = { x: 0, y: 0 };
    grabUndoPushed = false;
    return applyHandHeight(lm);
  }
  releaseSize();
  if (pose === "fist") {
    const wrist = landmarkToCanvas(lm[0]);
    if (!grabAnchor) {
      grabAnchor = wrist;
      grabRemainder = { x: 0, y: 0 };
      return pose;
    }
    const dx = wrist.x - grabAnchor.x;
    const dy = wrist.y - grabAnchor.y;
    grabAnchor = wrist;
    if (Math.hypot(dx, dy) > 180) return pose;
    grabRemainder.x += dx;
    grabRemainder.y += dy;
    const wantX = Math.trunc(grabRemainder.x);
    const wantY = Math.trunc(grabRemainder.y);
    grabRemainder.x -= wantX;
    grabRemainder.y -= wantY;
    if (!wantX && !wantY) return pose;
    const move = clampDeltaToBox(wantX, wantY, inkBounds(), ink.width, ink.height);
    if (!move.dx && !move.dy) return pose;
    if (!grabUndoPushed) {
      pushUndo();
      grabUndoPushed = true;
    }
    translateInk(move.dx, move.dy);
    return pose;
  }
  grabAnchor = null;
  grabRemainder = { x: 0, y: 0 };
  grabUndoPushed = false;
  return pose;
}

function drawSizeGuide(lm) {
  const wrist = landmarkToCanvas(lm[0]);
  drawCursor(wrist.x, wrist.y, "rgba(255,255,255,0.92)", 14, Boolean(sizeAnchor));
  if (!sizeAnchor || !overlayCtx.fillText) return;
  overlayCtx.save();
  overlayCtx.translate(wrist.x, wrist.y);
  if (!photoMode) overlayCtx.scale(-1, 1);
  overlayCtx.font = '36px "Caveat Brush", cursive';
  overlayCtx.fillStyle = "#fff";
  overlayCtx.textAlign = "left";
  overlayCtx.textBaseline = "middle";
  overlayCtx.fillText(String(brushSize), 22, 0);
  overlayCtx.restore();
}

function drawControlMark(lm, pose) {
  if (pose === "size" || pose === "size-arm") {
    drawSizeGuide(lm);
    return;
  }
  if (pose !== "fist") return;
  const wrist = landmarkToCanvas(lm[0]);
  drawCursor(wrist.x, wrist.y, "rgba(255,255,255,0.92)", 16, true);
}

let lang = "es";
let inputMode = "hands";
try {
  const saved = localStorage.getItem("dibujo-lang");
  if (saved === "en" || saved === "es") lang = saved;
  const savedMode = localStorage.getItem("dibujo-input");
  if (savedMode === "mouse" || savedMode === "hands") inputMode = savedMode;
} catch (err) {}

const copy = {
  es: {
    title: "Brumadraw",
    introTitle: "Dibujá con las manos.",
    introLead: "Con la cámara de la compu, una mano dibuja y la otra cambia el trazo o mueve lo que hiciste.",
    drawTitle: "Dibujar",
    drawBody: "Estirá el índice y movelo. El trazo sigue el dedo.",
    pauseTitle: "Parar",
    pauseBody: "Levantá el índice y el medio. El lápiz se queda quieto.",
    sizeTitle: "El tamaño",
    sizeBody: "Con la otra mano abierta, subí para agrandar y bajá para achicar.",
    moveTitle: "Mover",
    moveBody: "Cerrá el puño y arrastrá. El dibujo va con vos y se frena en el borde.",
    start: "Empezar",
    back: "Volver",
    hint: "☝🏻 dibujá · ✌🏻 pará · otra mano ✋🏻 subí o bajá",
    sizeLabel: "Tamaño",
    clear: "Borrar",
    clearAll: "Limpiar",
    capture: "Capturar foto",
    captureTip: "Guarda el dibujo como foto",
    undo: "Deshacer la última línea",
    undoTip: "Deshace lo último",
    eraser: "Goma",
    eraserTip: "Borra lo que pases",
    clearAllTip: "Borra todo el dibujo",
    pencilTip: "Dibuja una línea",
    crayonTip: "Trazo de crayón",
    markerTip: "Trazo de fibrón",
    chalkTip: "Trazo de tiza",
    emojisTip: "Estampa un emoji",
    photoBrushTip: "Estampa lo que ve la cámara",
    uploadTip: "Subí una foto para dibujar encima",
    sizeTip: "Grosor del trazo",
    colorIdle: "El color va con el lápiz",
    helpTip: "Ver los gestos",
    modeHands: "Manos",
    modeMouse: "Mouse",
    modeHandsTip: "Manos. Tocá para usar solo el mouse.",
    modeMouseTip: "Mouse. Tocá para usar solo las manos.",
    hintMouse: "Clic y arrastrá para dibujar",
    erasing: "🧽  borrando",
    white: "Blanco",
    black: "Negro",
    pickColor: "Elegir color",
    pencil: "Lápiz",
    crayon: "Crayón",
    marker: "Fibrón",
    chalk: "Tiza",
    emojis: "Emojis",
    photoBrush: "Foto",
    image: "Imagen",
    upload: "Subir imagen",
    camera: "Cámara",
    search: "Buscar",
    hue: "Tono",
    hex: "Hex",
    picker: "Hacé clic en un elemento para usarlo de pincel — Esc para cancelar",
    permit: "Permití la cámara",
    help: "Ayuda",
    drawing: "✏️  dibujando",
    crayonDraw: "🖍️  crayón",
    markerDraw: "🖊️  fibrón",
    chalkDraw: "tiza",
    stamping: "estampando",
    photoDraw: "📸  foto",
    screenDraw: "🖼️  pantalla",
    pause: "✌🏻  pará",
    still: "· quieto",
    ready: "prepará",
    moving: "moviendo",
  },
  en: {
    title: "Brumadraw",
    introTitle: "Draw with your hands.",
    introLead: "Use the computer camera. One hand draws. The other changes the stroke or moves what you made.",
    drawTitle: "Draw",
    drawBody: "Point your index finger and move it. The line follows.",
    pauseTitle: "Pause",
    pauseBody: "Raise your index and middle finger. The pencil stays still.",
    sizeTitle: "Size",
    sizeBody: "With your other hand open, lift to grow the stroke and lower to shrink it.",
    moveTitle: "Move",
    moveBody: "Close your fist and drag. The drawing follows and stops at the edge.",
    start: "Start",
    back: "Back",
    hint: "☝🏻 draw · ✌🏻 pause · other hand ✋🏻 up or down",
    sizeLabel: "Size",
    clear: "Clear",
    clearAll: "Clear",
    capture: "Capture photo",
    captureTip: "Save the drawing as a photo",
    undo: "Undo the last line",
    undoTip: "Undo the last thing",
    eraser: "Eraser",
    eraserTip: "Erase where you pass",
    clearAllTip: "Erase the whole drawing",
    pencilTip: "Draw a line",
    crayonTip: "Crayon stroke",
    markerTip: "Marker stroke",
    chalkTip: "Chalk stroke",
    emojisTip: "Stamp an emoji",
    photoBrushTip: "Stamp what the camera sees",
    uploadTip: "Upload a photo to draw on",
    sizeTip: "Stroke thickness",
    colorIdle: "Color follows the pencil",
    helpTip: "See the gestures",
    modeHands: "Hands",
    modeMouse: "Mouse",
    modeHandsTip: "Hands. Tap to use only the mouse.",
    modeMouseTip: "Mouse. Tap to use only your hands.",
    hintMouse: "Click and drag to draw",
    erasing: "🧽  erasing",
    white: "White",
    black: "Black",
    pickColor: "Pick a color",
    pencil: "Pencil",
    crayon: "Crayon",
    marker: "Marker",
    chalk: "Chalk",
    emojis: "Emojis",
    photoBrush: "Photo",
    image: "Image",
    upload: "Upload image",
    camera: "Camera",
    search: "Search",
    hue: "Hue",
    hex: "Hex",
    picker: "Click an element to use it as a brush — Esc to cancel",
    permit: "Allow the camera",
    help: "Help",
    drawing: "✏️  drawing",
    crayonDraw: "🖍️  crayon",
    markerDraw: "🖊️  marker",
    chalkDraw: "chalk",
    stamping: "stamping",
    photoDraw: "📸  photo",
    screenDraw: "🖼️  screen",
    pause: "✌🏻  pause",
    still: "· still",
    ready: "ready",
    moving: "moving",
  },
};

function t(key) {
  const pack = copy[lang] || copy.es;
  return pack[key] || copy.es[key] || key;
}

function applyLanguage() {
  if (!document.querySelectorAll) return;
  if (document.documentElement) document.documentElement.lang = lang === "en" ? "en" : "es";
  document.title = t("title");
  document.querySelectorAll("[data-i18n]").forEach((el) => {
    el.textContent = t(el.dataset.i18n);
  });
  document.querySelectorAll("[data-i18n-title]").forEach((el) => {
    if (el.dataset.i18nTip) return;
    el.title = t(el.dataset.i18nTitle);
  });
  document.querySelectorAll("[data-i18n-tip]").forEach((el) => {
    el.dataset.tip = t(el.dataset.i18nTip);
  });
  document.querySelectorAll("[data-i18n-aria]").forEach((el) => {
    el.setAttribute("aria-label", t(el.dataset.i18nAria));
  });
  document.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
    el.placeholder = t(el.dataset.i18nPlaceholder);
  });
  const langBtn = document.getElementById("lang");
  if (langBtn) {
    langBtn.textContent = lang === "es" ? "EN" : "ES";
    langBtn.dataset.tip = lang === "es" ? "English" : "Español";
    langBtn.setAttribute("aria-label", langBtn.dataset.tip);
    langBtn.removeAttribute("title");
  }
  applyInputMode();
  const permitEl = document.getElementById("permit");
  if (permitEl && !permitEl.hidden) permitEl.textContent = t("permit");
}

function applyInputMode() {
  const btn = document.getElementById("input-mode");
  const hands = inputMode === "hands";
  if (btn) {
    btn.classList.toggle("on", !hands);
    btn.textContent = hands ? "👆" : "🖱️";
    btn.setAttribute("aria-pressed", hands ? "false" : "true");
    btn.setAttribute("aria-label", t(hands ? "modeHands" : "modeMouse"));
    btn.dataset.tip = t(hands ? "modeHandsTip" : "modeMouseTip");
  }
  if (!document.querySelector) return;
  const hint = document.querySelector(".hint [data-i18n]");
  if (hint) {
    hint.dataset.i18n = hands ? "hint" : "hintMouse";
    hint.textContent = t(hands ? "hint" : "hintMouse");
  }
  const stage = document.querySelector(".stage");
  if (stage && stage.classList) stage.classList.toggle("mouse-mode", !hands);
  if (!hands) setGesture("");
}

function setInputMode(next) {
  if (next !== "hands" && next !== "mouse") return;
  if (next === inputMode) return;
  if (mouseDrawing) endMouseDraw();
  if (wasDrawing) {
    commitPencilTail(performance.now());
    wasDrawing = false;
    lastStrokePt = null;
    curveFrom = null;
    tipFilter = null;
  }
  releaseControl();
  inputMode = next;
  try {
    localStorage.setItem("dibujo-input", inputMode);
  } catch (err) {}
  applyInputMode();
}

function setGesture(text) {
  if (!gestureEl) return;
  if (!text) {
    gestureEl.textContent = "";
    gestureEl.hidden = true;
    return;
  }
  gestureEl.hidden = false;
  gestureEl.textContent = text;
}

function describeGesture(gesture, pose) {
  const drawLabel = brush.mode === "erase"
    ? t("erasing")
    : brush.mode === "line"
    ? {
        pencil: t("drawing"),
        crayon: t("crayonDraw"),
        marker: t("markerDraw"),
        chalk: t("chalkDraw"),
      }[strokeKind] || t("drawing")
    : {
        stamp: `${currentEmoji}  ${t("stamping")}`,
        "live-cam": t("photoDraw"),
        "live-dom": t("screenDraw"),
      }[brush.mode] || t("drawing");
  const base = {
    draw: drawLabel,
    hover: t("pause"),
    idle: t("still"),
  }[gesture] || t("still");
  if (pose === "size-arm") return `${base} · ✋🏻 ${t("ready")}`;
  if (pose === "size") return `${base} · ✋🏻 ${brushSize}`;
  if (pose === "fist") return `${base} · ✊🏻 ${t("moving")}`;
  return base;
}

function onResults(results) {
  overlayCtx.clearRect(0, 0, overlay.width, overlay.height);
  if (!studioOpen) return;

  const now = performance.now();
  const dt = Math.max(1, now - (lastTimestamp || now));
  lastTimestamp = now;

  if (inputMode === "mouse") {
    if (mouseDrawing && mousePoint) {
      const erasing = brush.mode === "erase";
      drawCursor(
        mousePoint.x,
        mousePoint.y,
        erasing ? "rgba(255,255,255,0.95)" : pointerPink,
        erasing ? Math.max(brushSize, 14) : brushSize,
        !erasing
      );
      if (!erasing) paintPencilTail(overlayCtx, 0);
    } else {
      setGesture("");
    }
    return;
  }

  const hands = readHands(results);
  if (!hands.length) {
    releaseControl();
    missingFrames += 1;
    if (missingFrames > MAX_MISSING) {
      setGesture("");
      commitPencilTail(performance.now());
      smoothed = null;
      tipFilter = null;
      curveFrom = null;
      wasDrawing = false;
      lastStrokePt = null;
      palmHeldFrames = 0;
      currentGesture = "idle";
      pendingGesture = "idle";
      pendingFrames = 0;
      penLabel = null;
      penWrist = null;
      awayFrames = 0;
    } else if (smoothed) {
      drawCursor(smoothed.x, smoothed.y, "rgba(255,255,255,0.45)", brushSize, false);
    }
    return;
  }
  missingFrames = 0;

  const picked = pickPen(hands);
  if (picked.holding) {
    const pose = picked.control ? updateControl(picked.control.landmarks) : "idle";
    if (picked.control) drawControlMark(picked.control.landmarks, pose);
    if (pose === "fist" || pose === "size" || pose === "size-arm") {
      setGesture(describeGesture(currentGesture, pose));
    }
    return;
  }

  const controlPoseNow = picked.control ? updateControl(picked.control.landmarks) : (releaseControl(), "idle");

  const landmarks = picked.pen.landmarks;
  const up = fingersUp(landmarks);
  const raw = classify(up);
  const gesture = stableGesture(raw);

  const tipCanvas = landmarkToCanvas(landmarks[8]);
  const prev = smoothed;
  smoothed = filterTip(tipCanvas, dt);
  const vel = prev ? Math.hypot(smoothed.x - prev.x, smoothed.y - prev.y) : 0;

  if (gesture === "draw") {
    renderDrawPoint(smoothed, vel, now, true);
  } else {
    if (wasDrawing) commitPencilTail(now);
    wasDrawing = false;
    lastStrokePt = null;
    curveFrom = null;
    drawCursor(smoothed.x, smoothed.y, "rgba(255,255,255,0.9)", brushSize, false);
  }
  if (picked.control) drawControlMark(picked.control.landmarks, controlPoseNow);
  setGesture(describeGesture(gesture, controlPoseNow));
}

function drawCursor(x, y, stroke, size, filled = false) {
  overlayCtx.save();
  overlayCtx.beginPath();
  overlayCtx.arc(x, y, Math.max(size / 2 + 4, 10), 0, Math.PI * 2);
  overlayCtx.strokeStyle = stroke;
  overlayCtx.lineWidth = 2;
  if (filled) {
    overlayCtx.fillStyle = stroke;
    overlayCtx.globalAlpha = 0.35;
    overlayCtx.fill();
    overlayCtx.globalAlpha = 1;
  }
  overlayCtx.stroke();
  overlayCtx.restore();
}

function pointerToCanvas(event) {
  const rect = ink.getBoundingClientRect();
  const scaleX = ink.width / (rect.width || ink.width);
  const scaleY = ink.height / (rect.height || ink.height);
  const x = (event.clientX - rect.left) * scaleX;
  const y = (event.clientY - rect.top) * scaleY;
  return { x: photoMode ? x : ink.width - x, y };
}

function pointerHitsUi(event) {
  const target = event.target;
  if (!target || !target.closest) return false;
  if (photoMode && target.closest("#video, #photo-exit, .photo-tools")) return true;
  return Boolean(target.closest(
    "button, input, a, label, .toolbar, .corner-actions, .emoji-panel, .color-panel, .stroke-menu, .hud, .hint, .photo-exit"
  ));
}

function endMouseDraw() {
  if (!mouseDrawing) return;
  mouseDrawing = false;
  mousePoint = null;
  if (wasDrawing) commitPencilTail(performance.now());
  wasDrawing = false;
  lastStrokePt = null;
  curveFrom = null;
  tipFilter = null;
}

document.addEventListener("pointerdown", (event) => {
  if (!studioOpen) return;
  if (inputMode !== "mouse") return;
  if (event.button !== 0 || pointerHitsUi(event)) return;
  if (!emojiPanel.hidden || !colorPanel.hidden || !strokeMenu.hidden) return;
  if (wasDrawing) {
    commitPencilTail(performance.now());
    wasDrawing = false;
    lastStrokePt = null;
    curveFrom = null;
  }
  mouseDrawing = true;
  mousePoint = pointerToCanvas(event);
  if (event.target.setPointerCapture) event.target.setPointerCapture(event.pointerId);
  renderDrawPoint(mousePoint, 0, performance.now(), false);
});

document.addEventListener("pointermove", (event) => {
  if (!mouseDrawing) return;
  const next = pointerToCanvas(event);
  const vel = mousePoint ? Math.hypot(next.x - mousePoint.x, next.y - mousePoint.y) : 0;
  mousePoint = next;
  renderDrawPoint(mousePoint, vel, performance.now(), false);
});

document.addEventListener("pointerup", endMouseDraw);
document.addEventListener("pointercancel", endMouseDraw);

function drawPalmProgress(frac) {
  const w = 180, h = 6, x = (overlay.width - w) / 2, y = 54;
  overlayCtx.save();
  overlayCtx.fillStyle = "rgba(255,255,255,0.18)";
  overlayCtx.fillRect(x, y, w, h);
  const grad = overlayCtx.createLinearGradient(x, 0, x + w, 0);
  grad.addColorStop(0, "#ff2d55");
  grad.addColorStop(1, "#ffcc00");
  overlayCtx.fillStyle = grad;
  overlayCtx.fillRect(x, y, w * Math.min(1, frac), h);
  overlayCtx.restore();
}

// ---- Camera loop -----------------------------------------------------------

let sampleWidth = 160;

function paintSample() {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) return false;
  const w = sampleWidth;
  const h = Math.max(1, Math.round((w * vh) / vw));
  if (sample.width !== w || sample.height !== h) {
    sample.width = w;
    sample.height = h;
  }
  sampleCtx.drawImage(video, 0, 0, w, h);
  return true;
}

async function createDetector() {
  return handPoseDetection.createDetector(
    handPoseDetection.SupportedModels.MediaPipeHands,
    { runtime: "tfjs", modelType: "lite", maxHands: 2 }
  );
}

async function useBackend(name) {
  await tf.setBackend(name);
  await tf.ready();
  if (tf.getBackend() !== name) {
    throw new Error(`Backend ${name} did not start`);
  }
  sampleWidth = name === "webgl" ? 192 : 128;
}

async function start() {
  let detector = null;
  let stream = null;
  let running = true;

  statusEl.textContent = "Pidiendo la cámara…";
  setPermit(t("permit"));
  let cameraError = null;
  const cameraPromise = navigator.mediaDevices.getUserMedia({
    video: { facingMode: "user", width: { ideal: 1920 }, height: { ideal: 1080 } },
    audio: false,
  }).then(async (next) => {
    stream = next;
    video.srcObject = next;
    setPermit("");
    if (video.play) await video.play();
  }).catch((err) => {
    cameraError = err;
  });

  try {
    if (!window.tf || !window.handPoseDetection) {
      throw new Error("Hand model failed to load");
    }
    let backend = "cpu";
    try {
      await useBackend("webgl");
      backend = "webgl";
    } catch (err) {
      console.warn("WebGL tracking unavailable, using CPU", err);
      await useBackend("cpu");
    }
    detector = await createDetector();
    // Compile the GPU kernels now, so the first stroke is not the slow one.
    sample.width = sampleWidth;
    sample.height = Math.round(sampleWidth * 0.75);
    sampleCtx.fillRect(0, 0, sample.width, sample.height);
    await detector.estimateHands(sample, { flipHorizontal: false });

    await cameraPromise;
    if (cameraError) throw cameraError;
    statusEl.textContent = "Siguiendo la mano";

    let busy = false;
    const loop = async () => {
      if (!running) return;
      if (!busy && video.readyState >= 2 && paintSample()) {
        busy = true;
        try {
          const hands = await detector.estimateHands(sample, { flipHorizontal: false });
          const packed = (hands || []).slice(0, 2).map((hand) => ({
            landmarks: hand.keypoints.map((point) => ({
              x: point.x / sample.width,
              y: point.y / sample.height,
            })),
            label: typeof hand.handedness === "string"
              ? hand.handedness
              : (hand.handedness && hand.handedness[0] && (hand.handedness[0].categoryName || hand.handedness[0].displayName)) || "Hand",
          }));
          onResults({
            multiHandLandmarks: packed.map((hand) => hand.landmarks),
            multiHandedness: packed.map((hand) => ({ label: hand.label })),
          });
        } catch (err) {
          if (backend === "webgl") {
            console.warn("WebGL frame failed, switching to CPU", err);
            backend = "cpu";
            try {
              detector.dispose();
              await useBackend("cpu");
              detector = await createDetector();
              statusEl.textContent = "Siguiendo la mano";
            } catch (cpuErr) {
              console.error(cpuErr);
              statusEl.textContent = `Error de seguimiento: ${cpuErr.message}`;
              return;
            }
          } else {
            console.error(err);
            statusEl.textContent = `Error de seguimiento: ${err.message}`;
            return;
          }
        } finally {
          busy = false;
        }
      }
      if (running) requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  } catch (err) {
    console.error(err);
    const denied = err && (err.name === "NotAllowedError" || err.name === "NotFoundError");
    statusEl.textContent = denied ? `Error de cámara: ${err.message}` : `Error de seguimiento: ${err.message}`;
  }

  window.addEventListener("pagehide", () => {
    running = false;
    try { detector && detector.dispose(); } catch (err) { console.warn(err); }
    if (stream) stream.getTracks().forEach((track) => track.stop());
  });
}

const introEl = document.getElementById("intro");
const introStart = document.getElementById("intro-start");
let studioOpen = true;

function setPermit(text) {
  const el = document.getElementById("permit");
  if (!el) return;
  if (!introEl || introEl.hidden || !text) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  el.textContent = text;
}

if (introEl && introStart && !introEl.hidden) {
  studioOpen = false;
  introStart.addEventListener("click", () => {
    introEl.hidden = true;
    setPermit("");
    clearInkImmediate();
    undoStack.length = 0;
    updateUndoButton();
    wasDrawing = false;
    lastStrokePt = null;
    curveFrom = null;
    smoothed = null;
    tipFilter = null;
    studioOpen = true;
  });
}

const helpBtn = document.getElementById("help");
const langBtn = document.getElementById("lang");
const inputModeBtn = document.getElementById("input-mode");
if (inputModeBtn) {
  inputModeBtn.addEventListener("click", () => {
    setInputMode(inputMode === "hands" ? "mouse" : "hands");
  });
}
if (document.querySelectorAll) {
  if (helpBtn && introEl) {
    helpBtn.addEventListener("click", () => {
      introEl.hidden = false;
      studioOpen = false;
    });
  }
  if (langBtn) {
    langBtn.addEventListener("click", () => {
      lang = lang === "es" ? "en" : "es";
      try { localStorage.setItem("dibujo-lang", lang); } catch (err) {}
      applyLanguage();
    });
  }
  applyLanguage();
}
start();
