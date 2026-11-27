// Drives the real pencil in app.js with a fake hand.
// Run: node test/pencil.test.js

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const CW = 800;
const CH = 600;
const VW = 1280;
const VH = 720;

function makeCtx(log, name) {
  let pathOps = [];
  let cursor = null;
  return {
    lineCap: "",
    lineJoin: "",
    strokeStyle: "#000",
    fillStyle: "#000",
    lineWidth: 1,
    globalAlpha: 1,
    save() {},
    restore() {},
    beginPath() {
      pathOps = [];
    },
    moveTo(x, y) {
      cursor = { x, y };
      pathOps.push({ op: "m", x, y });
    },
    lineTo(x, y) {
      pathOps.push({ op: "l", x, y, from: cursor && { ...cursor } });
      cursor = { x, y };
    },
    quadraticCurveTo(cx, cy, x, y) {
      pathOps.push({ op: "q", cx, cy, x, y, from: cursor && { ...cursor } });
      cursor = { x, y };
    },
    stroke() {
      if (name !== "ink") return;
      for (const seg of pathOps) {
        if (seg.op === "l" || seg.op === "q") log.push(seg);
      }
    },
    fill() {},
    fillText() {},
    arc() {},
    clearRect() {},
    drawImage() {},
    translate() {},
    scale() {},
    rotate() {},
    setTransform() {},
    fillRect() {},
    setLineDash() {},
    createLinearGradient() {
      return { addColorStop() {} };
    },
  };
}

function element() {
  return {
    style: {},
    dataset: {},
    classList: { toggle() {}, add() {}, remove() {} },
    hidden: true,
    disabled: false,
    value: "8",
    textContent: "",
    innerHTML: "",
    width: CW,
    height: CH,
    videoWidth: VW,
    videoHeight: VH,
    children: [],
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    addEventListener() {},
    removeEventListener() {},
    setAttribute() {},
    getAttribute() {
      return null;
    },
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
    getBoundingClientRect() {
      return { x: 0, y: 0, width: 36, height: 36, top: 0, left: 0, right: 36, bottom: 36 };
    },
    closest() {
      return null;
    },
    focus() {},
    click() {},
  };
}

function boot() {
  const inkLog = [];
  const els = {};
  function get(id) {
    if (!els[id]) els[id] = element();
    return els[id];
  }
  const inkCtx = makeCtx(inkLog, "ink");
  const overlayCtx = makeCtx([], "overlay");
  const sandbox = {
    console: { ...console, error() {}, warn() {} },
    Math,
    performance: { now: () => sandbox.__now },
    __now: 0,
    navigator: {
      mediaDevices: {
        getUserMedia() {
          return Promise.reject(new Error("no camera in test"));
        },
      },
    },
    requestAnimationFrame() {},
    localStorage: { getItem() { return null; }, setItem() {} },
    document: {
      getElementById: get,
      createElement() {
        const node = element();
        node.getContext = () => makeCtx([], "off");
        return node;
      },
      addEventListener() {},
    },
    window: null,
  };
  sandbox.window = sandbox;
  sandbox.window.innerWidth = CW;
  sandbox.window.innerHeight = CH;
  sandbox.window.addEventListener = () => {};
  sandbox.window.removeEventListener = () => {};
  get("ink").getContext = () => inkCtx;
  get("overlay").getContext = () => overlayCtx;
  get("ink").width = CW;
  get("ink").height = CH;
  get("overlay").width = CW;
  get("overlay").height = CH;
  get("video").videoWidth = VW;
  get("video").videoHeight = VH;

  const src = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
  vm.runInNewContext(src, sandbox, { filename: "app.js" });
  if (typeof sandbox.onResults !== "function") {
    throw new Error("onResults was not exposed");
  }
  return { sandbox, inkLog, gesture: get("gesture") };
}

function canvasToNorm(x, y) {
  const scale = Math.max(CW / VW, CH / VH);
  const sw = VW * scale;
  const sh = VH * scale;
  const ox = (CW - sw) / 2;
  const oy = (CH - sh) / 2;
  return { x: (x - ox) / sw, y: (y - oy) / sh };
}

function handAt(tipX, tipY) {
  const tip = canvasToNorm(tipX, tipY);
  const wrist = { x: tip.x, y: Math.min(0.98, tip.y + 0.22) };
  const lm = Array.from({ length: 21 }, () => ({ x: wrist.x, y: wrist.y }));
  lm[0] = wrist;
  const along = (t) => ({
    x: wrist.x + (tip.x - wrist.x) * t,
    y: wrist.y + (tip.y - wrist.y) * t,
  });
  lm[5] = along(0.3);
  lm[6] = along(0.55);
  lm[7] = along(0.78);
  lm[8] = { x: tip.x, y: tip.y };
  const curls = [
    [9, 10, 11, 12, -0.05],
    [13, 14, 15, 16, 0],
    [17, 18, 19, 20, 0.05],
  ];
  for (const [mcp, pip, dip, tipId, ox] of curls) {
    lm[mcp] = { x: wrist.x + ox, y: wrist.y - 0.05 };
    lm[pip] = { x: wrist.x + ox, y: wrist.y - 0.12 };
    lm[dip] = { x: wrist.x + ox, y: wrist.y - 0.08 };
    lm[tipId] = { x: wrist.x + ox, y: wrist.y - 0.06 };
  }
  return lm;
}

function feed(env, tipX, tipY, dt = 33) {
  env.sandbox.__now += dt;
  env.sandbox.onResults({
    multiHandLandmarks: [handAt(tipX, tipY)],
    multiHandedness: [{ label: "Right" }],
  });
}

function loseHand(env, frames, dt = 33) {
  for (let i = 0; i < frames; i++) {
    env.sandbox.__now += dt;
    env.sandbox.onResults({ multiHandLandmarks: [], multiHandedness: [] });
  }
}

function segEnd(seg) {
  return { x: seg.x, y: seg.y };
}

function segStart(seg) {
  return seg.from;
}

function pathGaps(log) {
  const gaps = [];
  for (let i = 1; i < log.length; i++) {
    const a = segEnd(log[i - 1]);
    const b = segStart(log[i]);
    if (!a || !b) continue;
    gaps.push(Math.hypot(a.x - b.x, a.y - b.y));
  }
  return gaps;
}

function pathLength(log) {
  let n = 0;
  for (const seg of log) {
    if (!seg.from) continue;
    n += Math.hypot(seg.x - seg.from.x, seg.y - seg.from.y);
  }
  return n;
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

test("un círculo queda continuo y llega hasta el dedo", () => {
  const env = boot();
  const cx = 400;
  const cy = 280;
  const r = 110;
  const steps = 48;
  let last = null;
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    last = { x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r };
    feed(env, last.x, last.y);
  }
  // Soltar el dedo para cerrar la cola.
  for (let i = 0; i < 12; i++) feed(env, last.x, last.y);
  const gaps = pathGaps(env.inkLog);
  const worst = gaps.length ? Math.max(...gaps) : 0;
  if (worst > 2) throw new Error(`hueco de ${worst.toFixed(1)}px en el círculo`);
  const end = segEnd(env.inkLog[env.inkLog.length - 1]);
  const miss = Math.hypot(end.x - last.x, end.y - last.y);
  if (miss > 12) throw new Error(`el trazo termina ${miss.toFixed(1)}px antes del dedo`);
  if (env.inkLog.length < 8) throw new Error("el círculo casi no pintó");
});

test("un corte breve de la mano no se come el final", () => {
  const env = boot();
  const pts = [];
  for (let x = 180; x <= 520; x += 16) pts.push([x, 300]);
  for (const [x, y] of pts) feed(env, x, y);
  const last = pts[pts.length - 1];
  loseHand(env, 6);
  if (!env.inkLog.length) throw new Error("no hubo trazo");
  const end = segEnd(env.inkLog[env.inkLog.length - 1]);
  const miss = Math.hypot(end.x - last[0], end.y - last[1]);
  if (miss > 14) throw new Error(`al perder la mano faltan ${miss.toFixed(1)}px`);
});

test("si el dedo vuelve enseguida el círculo no queda abierto", () => {
  const env = boot();
  const cx = 400;
  const cy = 280;
  const r = 100;
  const steps = 36;
  const at = (i) => {
    const a = (i / steps) * Math.PI * 2;
    return [cx + Math.cos(a) * r, cy + Math.sin(a) * r];
  };
  for (let i = 0; i <= 18; i++) feed(env, ...at(i));
  loseHand(env, 6);
  for (let i = 19; i <= steps; i++) feed(env, ...at(i));
  for (let i = 0; i < 12; i++) feed(env, ...at(steps));
  const gaps = pathGaps(env.inkLog);
  const worst = gaps.length ? Math.max(...gaps) : 0;
  if (worst > 4) throw new Error(`al retomar quedó un hueco de ${worst.toFixed(1)}px`);
});

test("temblor quieto no alarga el trazo", () => {
  const env = boot();
  for (let i = 0; i < 40; i++) {
    const jx = (i % 2 === 0 ? 4 : -4);
    const jy = (i % 3 === 0 ? 3 : -3);
    feed(env, 400 + jx, 300 + jy);
  }
  for (let i = 0; i < 12; i++) feed(env, 400, 300);
  const len = pathLength(env.inkLog);
  if (len > 45) throw new Error(`el temblor pintó ${len.toFixed(1)}px`);
});

test("un trazo lento igual llega a pintarse", () => {
  const env = boot();
  for (let i = 0; i <= 10; i++) feed(env, 300 + i * 1.2, 300);
  for (let i = 0; i < 12; i++) feed(env, 312, 300);
  const len = pathLength(env.inkLog);
  if (len < 8) throw new Error(`el trazo lento midió ${len.toFixed(1)}px`);
});

test("dedo de costado sigue dibujando", () => {
  const env = boot();
  feed(env, 260, 300);
  feed(env, 420, 300);
  const label = env.gesture.textContent;
  if (!String(label).includes("dibujando")) {
    throw new Error(`gesto inesperado: ${label}`);
  }
});

function poseHand(tipX, tipY, pose) {
  const lm = handAt(tipX, tipY);
  const tip = canvasToNorm(tipX, tipY);
  const wrist = lm[0];
  if (pose === "pinch-open") {
    lm[2] = { x: wrist.x + 0.08, y: wrist.y - 0.1 };
    lm[3] = { x: wrist.x + 0.11, y: wrist.y - 0.16 };
    lm[4] = { x: tip.x + 0.14, y: tip.y };
  } else if (pose === "pinch-closed") {
    lm[2] = { x: (wrist.x + tip.x) / 2, y: (wrist.y + tip.y) / 2 };
    lm[3] = { x: tip.x, y: tip.y };
    lm[4] = { x: tip.x + 0.008, y: tip.y };
  } else if (pose === "fist") {
    lm[5] = { x: wrist.x + 0.02, y: wrist.y - 0.04 };
    lm[6] = { x: wrist.x + 0.02, y: wrist.y - 0.02 };
    lm[7] = { x: wrist.x + 0.01, y: wrist.y - 0.01 };
    lm[8] = { x: wrist.x + 0.012, y: wrist.y - 0.008 };
    lm[4] = { x: wrist.x + 0.02, y: wrist.y - 0.01 };
  }
  return lm;
}

function feedTwo(env, penLm, controlLm, dt = 33) {
  env.sandbox.__now += dt;
  env.sandbox.onResults({
    multiHandLandmarks: [penLm, controlLm],
    multiHandedness: [{ label: "Right" }, { label: "Left" }],
  });
}

test("la otra mano no le roba el trazo", () => {
  const env = boot();
  for (let x = 200; x <= 360; x += 20) {
    feedTwo(env, handAt(x, 300), poseHand(620, 160, "pinch-open"));
  }
  if (!env.inkLog.length) throw new Error("el lápiz no pintó");
  for (const seg of env.inkLog) {
    const pts = [seg.from, { x: seg.x, y: seg.y }];
    for (const p of pts) {
      if (!p) continue;
      if (p.y < 240 || p.y > 360 || p.x > 460) {
        throw new Error(`el trazo se fue a ${p.x.toFixed(0)},${p.y.toFixed(0)}`);
      }
    }
  }
});

function openPalm(wristX, wristY) {
  const wrist = canvasToNorm(wristX, wristY);
  const lm = Array.from({ length: 21 }, () => ({ x: wrist.x, y: wrist.y }));
  const put = (i, ox, oy) => {
    lm[i] = { x: wrist.x + ox, y: wrist.y + oy };
  };
  put(5, 0, -0.035);
  put(6, 0, -0.07);
  put(8, 0, -0.15);
  put(9, 0.03, -0.035);
  put(10, 0.03, -0.075);
  put(12, 0.035, -0.16);
  put(13, 0.055, -0.03);
  put(14, 0.055, -0.065);
  put(16, 0.06, -0.14);
  put(17, -0.035, -0.028);
  put(18, -0.035, -0.055);
  put(20, -0.04, -0.12);
  return lm;
}

test("la palma de la otra mano sube el tamaño con un movimiento corto", () => {
  const env = boot();
  const size = env.sandbox.document.getElementById("size");
  feed(env, 280, 300);
  feed(env, 320, 300);
  for (let i = 0; i < 14; i++) feedTwo(env, handAt(320, 300), openPalm(500, 430));
  if (parseInt(size.value, 10) !== 8) throw new Error(`al abrir la palma saltó a ${size.value}`);
  let last = 8;
  let biggestJump = 0;
  for (let step = 1; step <= 8; step++) {
    feedTwo(env, handAt(320, 300), openPalm(500, 430 - step * 18));
    const now = parseInt(size.value, 10);
    if (now < last) throw new Error(`al subir la mano bajó de ${last} a ${now}`);
    biggestJump = Math.max(biggestJump, now - last);
    last = now;
  }
  if (last < 45) throw new Error(`un levantamiento corto dejó el tamaño en ${last}`);
  if (biggestJump > 14) throw new Error(`el slider saltó ${biggestJump} de una`);
  for (let step = 8; step >= 2; step--) {
    feedTwo(env, handAt(320, 300), openPalm(500, 430 - step * 12));
  }
  const back = parseInt(size.value, 10);
  if (back > last - 8) throw new Error(`al bajar quedó en ${back}, venía de ${last}`);
});

test("la otra mano no cambia el tamaño", () => {
  const env = boot();
  const size = env.sandbox.document.getElementById("size");
  for (let i = 0; i < 8; i++) {
    feedTwo(env, handAt(300, 300), poseHand(640, 180, "pinch-closed"));
  }
  for (let i = 0; i < 10; i++) {
    feedTwo(env, handAt(300, 300), poseHand(640, 180, "pinch-open"));
  }
  if (parseInt(size.value, 10) !== 8) throw new Error(`el tamaño cambió a ${size.value}`);
});

test("la otra mano no dibuja cuando el lápiz está quieto", () => {
  const env = boot();
  const size = env.sandbox.document.getElementById("size");
  feed(env, 300, 300);
  feed(env, 330, 300);
  for (let i = 0; i < 14; i++) {
    feedTwo(env, poseHand(300, 300, "fist"), poseHand(640, 180, "pinch-closed"));
  }
  const inkBefore = env.inkLog.length;
  for (let i = 0; i < 8; i++) {
    feedTwo(env, poseHand(300, 300, "fist"), poseHand(640, 180, "pinch-open"));
  }
  if (env.inkLog.length !== inkBefore) throw new Error("la otra mano se puso a dibujar");
  if (parseInt(size.value, 10) !== 8) throw new Error(`el tamaño quedó en ${size.value}`);
});

test("el dibujo no se sale del canvas", () => {
  const env = boot();
  const clamp = env.sandbox.clampDeltaToBox;
  const box = { x: 40, y: 30, w: 100, h: 80 };
  const inside = clamp(20, 10, box, 800, 600);
  if (inside.dx !== 20 || inside.dy !== 10) throw new Error("un movimiento interno se frenó");
  const up = clamp(0, -80, box, 800, 600);
  if (up.dy !== -30) throw new Error(`hacia arriba dejó pasar ${up.dy}`);
  const left = clamp(-90, 0, box, 800, 600);
  if (left.dx !== -40) throw new Error(`hacia la izquierda dejó pasar ${left.dx}`);
  const down = clamp(0, 900, box, 800, 600);
  if (down.dy !== 600 - 110) throw new Error(`hacia abajo dejó pasar ${down.dy}`);
  const right = clamp(900, 0, box, 800, 600);
  if (right.dx !== 800 - 140) throw new Error(`hacia la derecha dejó pasar ${right.dx}`);
});

test("el puño mueve y no dibuja", () => {
  const env = boot();
  const size = env.sandbox.document.getElementById("size");
  const undo = env.sandbox.document.getElementById("undo");
  undo.disabled = true;
  for (let i = 0; i < 4; i++) {
    feedTwo(env, poseHand(300, 320, "fist"), poseHand(140, 300, "fist"));
  }
  for (let x = 180; x <= 320; x += 28) {
    feedTwo(env, poseHand(300, 320, "fist"), poseHand(x, 300, "fist"));
  }
  if (env.inkLog.length) throw new Error("el puño pintó un trazo");
  if (parseInt(size.value, 10) !== 8) throw new Error(`el puño cambió el tamaño a ${size.value}`);
  if (!String(env.gesture.textContent).includes("moviendo")) {
    throw new Error(`gesto inesperado: ${env.gesture.textContent}`);
  }
  if (undo.disabled) throw new Error("mover el dibujo no dejó deshacer");
});

let failed = 0;
for (const t of tests) {
  try {
    t.fn();
    console.log(`ok  ${t.name}`);
  } catch (err) {
    failed += 1;
    console.log(`FAIL  ${t.name}`);
    console.log(`      ${err.message}`);
  }
}
if (failed) {
  console.log(`\n${failed} de ${tests.length} fallaron`);
  process.exit(1);
}
console.log(`\n${tests.length} pruebas ok`);
