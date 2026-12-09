// The 3D stage behind the scroll story on the homepage. One WebGL scene, eight beats, all
// driven by one number: the scroll progress p (0 to 1). scroll-scene.tsx owns the scrolling
// and the captions; this file owns everything that is drawn.
//
// Models: public/models/*.glb, built from models-src/ by scripts/build-models.mjs.

import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";

export type AnchorName = "screen" | "swarm" | "beam" | "node" | "rack" | "panel" | "sheets" | "lock";

export type Stage = {
  /** Draw the frame for scroll progress p; `time` is seconds since the stage started. */
  render(p: number, time: number): void;
  /** Where an anchor is on the canvas, in CSS pixels. */
  project(name: AnchorName): { x: number; y: number };
  /** Where the mouse is over the window, -1 to 1 on both axes: the camera leans toward it. */
  pointer(x: number, y: number): void;
  resize(): void;
  dispose(): void;
};

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const range = (p: number, a: number, b: number) => clamp01((p - a) / (b - a));
// Quintic: every move starts and stops without a jolt.
const ease = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const backOut = (t: number) => 1 + 2.7 * Math.pow(t - 1, 3) + 1.7 * Math.pow(t - 1, 2);

const WHITE = new THREE.Color("#f1f4f8");
// The cable scene: the same white with a little more blue in it.
const PALE = new THREE.Color("#e4ebf5");
const SEVERITY = ["#dc2626", "#f97316", "#f59e0b", "#3b82f6"];
// The one finding that is worse than critical red: dark red, with a warning triangle.
const ALERT = "#991b1b";
// What the test finds on the page, in the order it turns up: where on the panel, how large, what
// colour. Mostly red, and the first one is the alert.
const FOUND: [number, number, number, string][] = [
  [0.05, -0.02, 0.21, ALERT],
  [-0.22, 0.1, 0.062, SEVERITY[0]],
  [0.3, 0.06, 0.062, SEVERITY[0]],
  [-0.14, -0.2, 0.062, SEVERITY[0]],
  [0.33, -0.14, 0.062, SEVERITY[1]],
  [-0.27, -0.06, 0.062, SEVERITY[2]],
  [0.17, -0.21, 0.062, SEVERITY[3]],
];

function canvasTexture(w: number, h: number, draw: (ctx: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  draw(canvas.getContext("2d")!);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
}

function radialTexture(stops: [number, string][]) {
  return canvasTexture(128, 128, (ctx) => {
    const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
    stops.forEach(([at, color]) => g.addColorStop(at, color));
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
  });
}

// One packet of our traffic on the cable: the blue dot with the soft ring that the captions use
// in the page, with a thin white edge so it stands out against the blue cable itself.
function dotTexture() {
  return canvasTexture(128, 128, (ctx) => {
    const disc = (radius: number, color: string) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(64, 64, radius, 0, Math.PI * 2);
      ctx.fill();
    };
    disc(62, "rgba(59,130,246,0.25)");
    disc(42, "#ffffff");
    disc(36, "#3b82f6");
  });
}

// The wireframe website on the laptop: grey blocks on white.
function siteTexture() {
  // Same shape as the display it is laid on (see LID and BEZEL), corners a touch rounded.
  return canvasTexture(1024, 656, (ctx) => {
    ctx.fillStyle = "#f6f7f9";
    roundRect(ctx, 0, 0, 1024, 656, 9);
    ctx.fillStyle = "#c4c8d0";
    const blocks = [
      [40, 40, 440, 186], [510, 40, 210, 186], [750, 40, 234, 186],
      [40, 256, 210, 198], [280, 256, 200, 85], [280, 369, 200, 85], [510, 256, 474, 198],
      [40, 484, 440, 132], [510, 484, 210, 132], [750, 484, 234, 132],
    ];
    blocks.forEach(([x, y, w, h]) => roundRect(ctx, x, y, w, h, 14));
  });
}

// The same website, very light: what the swarm is flying toward. A hairline browser frame and
// the page's blocks in pale blue-grey, on almost nothing.
function targetTexture() {
  return canvasTexture(512, 344, (ctx) => {
    ctx.fillStyle = "rgba(255,255,255,0.72)";
    roundRect(ctx, 3, 3, 506, 338, 16);
    ctx.strokeStyle = "#9db2d2";
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.roundRect(3, 3, 506, 338, 16);
    ctx.moveTo(3, 40);
    ctx.lineTo(509, 40);
    ctx.stroke();
    ctx.fillStyle = "#9db2d2";
    for (let i = 0; i < 3; i += 1) {
      ctx.beginPath();
      ctx.arc(24 + i * 17, 22, 4.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = "#c3d0e4";
    const blocks = [
      [22, 58, 218, 92], [254, 58, 104, 92], [372, 58, 118, 92],
      [22, 164, 104, 96], [140, 164, 100, 41], [140, 219, 100, 41], [254, 164, 236, 96],
      [22, 274, 218, 48], [254, 274, 104, 48], [372, 274, 118, 48],
    ];
    blocks.forEach(([x, y, w, h]) => roundRect(ctx, x, y, w, h, 8));
  });
}

// The page under test, floating in front of the open rack.
function browserTexture() {
  return canvasTexture(1024, 620, (ctx) => {
    ctx.fillStyle = "rgba(255,255,255,0.94)";
    roundRect(ctx, 0, 0, 1024, 620, 26);
    ctx.fillStyle = "#e5e9ef";
    roundRect(ctx, 0, 0, 1024, 54, 26);
    ["#f87171", "#fbbf24", "#34d399"].forEach((color, i) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(34 + i * 26, 28, 7, 0, Math.PI * 2);
      ctx.fill();
    });
    ctx.fillStyle = "#2f5fa8";
    ctx.fillRect(0, 54, 1024, 30);
    for (let i = 0; i < 9; i += 1) {
      ctx.fillStyle = i % 3 === 0 ? "#60a5fa" : "#cbd5e1";
      roundRect(ctx, 150, 126 + i * 48, 14, 14, 3);
      ctx.fillStyle = "#d5dae2";
      roundRect(ctx, 176, 128 + i * 48, 70 + ((i * 37) % 60), 10, 5);
    }
    ctx.fillStyle = "#3b82f6";
    roundRect(ctx, 470, 150, 170, 22, 4);
    ctx.fillStyle = "#d5dae2";
    for (let i = 0; i < 9; i += 1) roundRect(ctx, 330, 220 + i * 26, i % 4 === 3 ? 300 : 460, 8, 4);
    ctx.fillStyle = "#94a3b8";
    roundRect(ctx, 480, 490, 110, 8, 4);
  });
}

// The front of one server, in the look of the rack model: pale panel, drive bays, vents, pastel leds.
function unitTexture() {
  return canvasTexture(1024, 200, (ctx) => {
    ctx.fillStyle = "#e9ebef";
    ctx.fillRect(0, 0, 1024, 200);
    ctx.fillStyle = "#f7f8fa";
    roundRect(ctx, 10, 12, 1004, 176, 14);
    ctx.fillStyle = "#b7bcc6";
    for (let row = 0; row < 2; row += 1) for (let col = 0; col < 6; col += 1) roundRect(ctx, 44 + col * 74, 40 + row * 66, 62, 50, 8);
    ctx.fillStyle = "#c9cdd5";
    for (let row = 0; row < 5; row += 1) for (let col = 0; col < 14; col += 1) roundRect(ctx, 520 + col * 24, 42 + row * 24, 16, 14, 4);
    ["#8fd4b5", "#7dbae8", "#f5d173"].forEach((color, i) => {
      ctx.fillStyle = color;
      roundRect(ctx, 890, 52 + i * 36, 86, 14, 7);
    });
  });
}

// The swarm's agents. Each one's traffic carries the same address; the page only shows that
// there is one, never which.
const AGENTS = ["mapper", "access", "injector", "impact", "overseer"];
// An agent's status light: offline, being briefed, cleared.
const STATUS = ["#a3aec0", "#f59e0b", "#10b981"];
// The lines between agents, and the dot that carries the code along them.
const LINK = "#3b82f6";

// One line icon per agent, drawn around (cx, cy) in a square of 2 x half:
// mapper a site map, access a key, injector code brackets, impact a bolt, overseer an eye.
function drawAgentIcon(ctx: CanvasRenderingContext2D, name: string, cx: number, cy: number, half: number, color: string, weight = 0.17) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(half, half);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = weight;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const dot = (x: number, y: number, r: number) => {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  };
  ctx.beginPath();
  if (name === "mapper") {
    ctx.moveTo(0, -0.5);
    ctx.lineTo(0, 0);
    ctx.moveTo(-0.58, 0.5);
    ctx.lineTo(-0.58, 0);
    ctx.lineTo(0.58, 0);
    ctx.lineTo(0.58, 0.5);
    ctx.stroke();
    dot(0, -0.58, 0.22);
    dot(-0.58, 0.58, 0.22);
    dot(0.58, 0.58, 0.22);
  } else if (name === "access") {
    ctx.arc(-0.42, 0, 0.3, 0, Math.PI * 2);
    ctx.moveTo(-0.12, 0);
    ctx.lineTo(0.74, 0);
    ctx.moveTo(0.36, 0);
    ctx.lineTo(0.36, 0.3);
    ctx.moveTo(0.66, 0);
    ctx.lineTo(0.66, 0.3);
    ctx.stroke();
  } else if (name === "injector") {
    ctx.moveTo(-0.34, -0.42);
    ctx.lineTo(-0.76, 0);
    ctx.lineTo(-0.34, 0.42);
    ctx.moveTo(0.34, -0.42);
    ctx.lineTo(0.76, 0);
    ctx.lineTo(0.34, 0.42);
    ctx.moveTo(0.13, -0.58);
    ctx.lineTo(-0.13, 0.58);
    ctx.stroke();
  } else if (name === "impact") {
    ctx.moveTo(0.16, -0.78);
    ctx.lineTo(-0.5, 0.1);
    ctx.lineTo(-0.04, 0.1);
    ctx.lineTo(-0.16, 0.78);
    ctx.lineTo(0.5, -0.1);
    ctx.lineTo(0.04, -0.1);
    ctx.closePath();
    ctx.fill();
  } else {
    ctx.moveTo(-0.8, 0);
    ctx.quadraticCurveTo(0, -0.8, 0.8, 0);
    ctx.quadraticCurveTo(0, 0.8, -0.8, 0);
    ctx.stroke();
    dot(0, 0, 0.22);
  }
  ctx.restore();
}

// One agent in the swarm: a white disc with the icon of what it does, a hairline border and a
// breath of blue around it. The disc fills the middle 112 of the 160 pixels.
function faceTexture(name: string) {
  return canvasTexture(160, 160, (ctx) => {
    const g = ctx.createRadialGradient(80, 80, 50, 80, 80, 80);
    g.addColorStop(0, "rgba(37,99,235,0.22)");
    g.addColorStop(1, "rgba(37,99,235,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 160, 160);
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(80, 80, 56, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#7aa2ee";
    ctx.lineWidth = 2;
    ctx.stroke();
    drawAgentIcon(ctx, name, 80, 80, 30, "#1e3a8a", 0.14);
  });
}

// What one agent passes on to the next: a line of maths and a line of bits, different on every
// texture. A packet shows one after another while it flies, so it ticks.
function codeTexture(_: unknown, index: number) {
  return canvasTexture(256, 96, (ctx) => {
    const hex = (digits: number) => Math.floor(Math.random() * 16 ** digits).toString(16).toUpperCase().padStart(digits, "0");
    const lines = [`∑ 0x${hex(4)}`, `∇f 0x${hex(3)}`, `λ=${hex(2)}·${hex(2)}`, `x²+0x${hex(3)}`, `∫ 0x${hex(4)}`, `π·0x${hex(3)}`];
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = "600 30px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
    ctx.fillStyle = "#3d5fa3";
    ctx.fillText(lines[index % lines.length], 128, 30);
    ctx.font = "500 24px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
    ctx.fillStyle = "#93a9cf";
    ctx.fillText(Array.from({ length: 12 }, () => (Math.random() < 0.5 ? "0" : "1")).join(""), 128, 68);
  });
}

// The status light on an agent: a dot in its colour with a white edge, so it reads as a badge
// on the disc, and a little glow.
function statusTexture(color: string) {
  return canvasTexture(64, 64, (ctx) => {
    const g = ctx.createRadialGradient(32, 32, 8, 32, 32, 32);
    g.addColorStop(0, `${color}99`);
    g.addColorStop(1, `${color}00`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(32, 32, 15, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(32, 32, 11.5, 0, Math.PI * 2);
    ctx.fill();
  });
}

// The lock comes in a dull steel blue. Repaint its colour map: the body in the blue of the dots,
// the cable and the buttons, the shackle a lighter silver, so it belongs with the rest.
function brandLock(map: THREE.Texture) {
  const image = map.image as HTMLImageElement | ImageBitmap;
  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return;
  ctx.drawImage(image, 0, 0);
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = pixels.data;
  for (let i = 0; i < d.length; i += 4) {
    const light = (0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2]) / 255;
    // how blue the pixel is: 1 on the body, 0 on the metal
    const blue = clamp01((d[i + 2] - d[i]) / 60);
    // the body's own shading, around the brand blue
    const shade = Math.min(1.3, Math.max(0.35, light / 0.37));
    const silver = 255 * Math.pow(light, 0.6);
    d[i] = lerp(silver, Math.min(255, 37 * shade), blue);
    d[i + 1] = lerp(silver, Math.min(255, 99 * shade), blue);
    d[i + 2] = lerp(Math.min(255, silver * 1.03), Math.min(255, 235 * shade), blue);
  }
  ctx.putImageData(pixels, 0, 0);
  map.image = canvas;
  map.needsUpdate = true;
}

// The glowing blue outline around the front of the server that slides out of the rack.
function rimTexture() {
  return canvasTexture(720, 216, (ctx) => {
    ctx.strokeStyle = "#38bdf8";
    ctx.shadowColor = "#0ea5e9";
    ctx.shadowBlur = 26;
    ctx.lineWidth = 7;
    for (let pass = 0; pass < 3; pass += 1) {
      ctx.beginPath();
      ctx.roundRect(58, 44, 604, 128, 12);
      ctx.stroke();
    }
  });
}

// The tag that rides along with one packet on the cable: which agent, and the address its
// traffic comes from, the same on every tag (src/lib/scanner-address.ts). Its first number is
// sharp and the rest softly blurred: you see at a glance that every tag carries the same address,
// without the scene spelling one out. Without an address, four grey bars stand in for it.
function agentTexture(name: string, address: string | null) {
  return canvasTexture(640, 112, (ctx) => {
    ctx.fillStyle = "rgba(255,255,255,0.96)";
    roundRect(ctx, 2, 2, 636, 108, 54);
    ctx.strokeStyle = "#93b4e8";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.roundRect(2, 2, 636, 108, 54);
    ctx.stroke();
    drawAgentIcon(ctx, name, 56, 56, 25, "#2563eb");
    ctx.textBaseline = "middle";
    ctx.font = "600 36px ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif";
    ctx.fillStyle = "#0f172a";
    ctx.fillText(name, 96, 58);
    ctx.font = "700 24px ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif";
    ctx.fillStyle = "#64748b";
    ctx.fillText("IP", 356, 58);
    if (address) {
      // Readable, and shrunk only as far as needed to fit a long range in the tag.
      const font = (px: number) => `600 ${px}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
      let size = 30;
      ctx.font = font(size);
      while (size > 16 && ctx.measureText(address).width > 600 - 398) ctx.font = font((size -= 1));
      const cut = address.indexOf(".");
      const head = cut > 0 ? address.slice(0, cut) : address;
      const rest = cut > 0 ? address.slice(cut) : "";
      ctx.fillStyle = "#0f172a";
      ctx.fillText(head, 398, 58);
      if (rest) {
        // The blur comes from the text's shadow: the text itself is drawn off the canvas and only
        // its blurred shadow lands on the tag. ctx.filter is simpler, but not every browser has it.
        ctx.save();
        ctx.shadowColor = "rgba(15,23,42,0.8)";
        ctx.shadowBlur = 10;
        ctx.shadowOffsetX = 2000;
        ctx.fillText(rest, 398 + ctx.measureText(head).width - 2000, 58);
        ctx.restore();
      }
      return;
    }
    ctx.fillStyle = "#9aa9bf";
    let x = 398;
    [44, 44, 44, 30].forEach((width, i) => {
      roundRect(ctx, x, 44, width, 24, 7);
      x += width;
      if (i < 3) {
        ctx.beginPath();
        ctx.arc(x + 7, 64, 3.5, 0, Math.PI * 2);
        ctx.fill();
        x += 14;
      }
    });
  });
}

// A warning triangle with an exclamation mark, dark red, around (cx, cy).
function drawAlert(ctx: CanvasRenderingContext2D, cx: number, cy: number, half: number) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(half, half);
  ctx.fillStyle = ALERT;
  ctx.strokeStyle = ALERT;
  ctx.lineJoin = "round";
  ctx.lineWidth = 0.3;
  ctx.beginPath();
  ctx.moveTo(0, -0.72);
  ctx.lineTo(0.8, 0.62);
  ctx.lineTo(-0.8, 0.62);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.shadowColor = "transparent";
  ctx.strokeStyle = "#ffffff";
  ctx.fillStyle = "#ffffff";
  ctx.lineCap = "round";
  ctx.lineWidth = 0.2;
  ctx.beginPath();
  ctx.moveTo(0, -0.3);
  ctx.lineTo(0, 0.16);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(0, 0.46, 0.12, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

// The worst finding on the page under test: the warning triangle in its own red glow.
function alertTexture() {
  return canvasTexture(192, 192, (ctx) => {
    ctx.shadowColor = "#ef4444";
    ctx.shadowBlur = 22;
    drawAlert(ctx, 96, 100, 62);
  });
}

// One finding on paper: a severity mark and a few lines. The worst one also carries the triangle.
function paperTexture(color: string) {
  return canvasTexture(256, 352, (ctx) => {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, 256, 352);
    if (color === ALERT) drawAlert(ctx, 208, 42, 22);
    ctx.fillStyle = color;
    roundRect(ctx, 26, 30, 64, 20, 10);
    ctx.fillStyle = "#1e293b";
    roundRect(ctx, 26, 70, 150, 12, 6);
    ctx.fillStyle = "#d5dae2";
    for (let i = 0; i < 9; i += 1) roundRect(ctx, 26, 110 + i * 24, i % 3 === 2 ? 130 : 204, 8, 4);
  });
}

export async function createStage(
  canvas: HTMLCanvasElement,
  curtain: HTMLElement,
  mobile: boolean,
  address: string | null = null,
): Promise<Stage> {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, mobile ? 1.5 : 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;

  const scene = new THREE.Scene();
  scene.background = WHITE.clone();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.03).texture;
  pmrem.dispose();
  const hallFog = new THREE.Fog(WHITE.clone(), 12, 34);

  const camera = new THREE.PerspectiveCamera(40, 1, 0.05, 200);
  scene.add(camera);
  const sun = new THREE.DirectionalLight("#ffffff", 1.6);
  sun.position.set(3, 6, 5);
  scene.add(sun, new THREE.HemisphereLight("#ffffff", "#cfd6e0", 0.9));

  const glow = radialTexture([[0, "rgba(255,255,255,1)"], [0.25, "rgba(255,255,255,0.75)"], [1, "rgba(255,255,255,0)"]]);
  const shadow = radialTexture([[0, "rgba(15,23,42,0.5)"], [0.55, "rgba(15,23,42,0.18)"], [1, "rgba(15,23,42,0)"]]);
  const speck = radialTexture([[0, "rgba(255,255,255,1)"], [0.5, "rgba(255,255,255,1)"], [1, "rgba(255,255,255,0)"]]);
  const disc = canvasTexture(64, 64, (ctx) => {
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(32, 32, 28, 0, Math.PI * 2);
    ctx.fill();
  });

  // Light falls off toward the corners, like in a studio: a breath of blue-grey over the white.
  // One plane right in front of the lens, drawn last.
  const vignetteMat = new THREE.MeshBasicMaterial({
    map: radialTexture([[0, "rgba(255,255,255,0)"], [0.5, "rgba(255,255,255,0)"], [1, "rgba(255,255,255,1)"]]),
    transparent: true, opacity: 0, depthTest: false, depthWrite: false, toneMapped: false, fog: false,
  });
  const vignette = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), vignetteMat);
  vignette.position.z = -0.1;
  vignette.renderOrder = 999;
  camera.add(vignette);
  vignetteMat.color.set("#8ea2c0");

  // The whole story plays on white, so nothing adds light: colour is laid over the background.
  const tinted = (color: string, opacity = 1) =>
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, toneMapped: false });
  const sprite = (color: string, size: number, map: THREE.Texture = glow, blending: THREE.Blending = THREE.NormalBlending) => {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map, color, transparent: true, blending, depthWrite: false, toneMapped: false }));
    s.scale.setScalar(size);
    return s;
  };
  const blob = (w: number, d: number, opacity: number) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d), new THREE.MeshBasicMaterial({ map: shadow, transparent: true, opacity, depthWrite: false, toneMapped: false }));
    m.rotation.x = -Math.PI / 2;
    return m;
  };

  const anchors: Record<AnchorName, THREE.Vector3> = {
    screen: new THREE.Vector3(), swarm: new THREE.Vector3(), beam: new THREE.Vector3(), node: new THREE.Vector3(),
    rack: new THREE.Vector3(), panel: new THREE.Vector3(), sheets: new THREE.Vector3(), lock: new THREE.Vector3(),
  };

  const loader = new GLTFLoader();
  const load = (name: string) => loader.loadAsync(`/models/${name}.glb`);
  const [laptopGltf, rackGltf, lockGltf] = await Promise.all([load("laptop"), load("server-rack"), load("padlock")]);

  // ---------------------------------------------------------------- 1. the laptop
  const laptopG = new THREE.Group();
  scene.add(laptopG);
  // The middle of the display is one quad in the model. Its four corners, as measured in the
  // source file (top left, bottom left, bottom right, top right, seen from the keyboard side).
  // Replace these and GLASS when the laptop model changes: everything else follows from them.
  const DISPLAY = [
    new THREE.Vector3(-2.09445, 0.4223, -2.72356),
    new THREE.Vector3(-2.31756, -0.42137, -2.75999),
    new THREE.Vector3(-2.56848, -0.42137, -1.22324),
    new THREE.Vector3(-2.34538, 0.4223, -1.18681),
  ];
  // The front of the lid, measured in the model along the quad's own axes from its bottom left
  // corner: one sheet of black glass with rounded corners. The model leaves the two bottom
  // corners open, so the stage lays its own glass over the whole front and the website on that,
  // with the same thin bezel all round. At the bottom the lid has a silver chin over the hinge
  // that covers the lowest strip of the glass (up to about 0.078 above the lid's edge): the
  // website stops one bezel above that chin, not above the edge of the lid.
  const LID = { left: -0.203, right: 1.766, bottom: -0.233, top: 1.127, radius: 0.034 };
  const BEZEL = { side: 0.03, top: 0.03, bottom: 0.1 };
  const LAPTOP_SCALE = 1.6;
  const across = DISPLAY[3].clone().sub(DISPLAY[0]);
  const upward = DISPLAY[0].clone().sub(DISPLAY[1]);
  const right = across.clone().normalize();
  const up = upward.clone().normalize();
  const normal = right.clone().cross(up).normalize();
  const onLid = (u: number, v: number, lift: number) =>
    DISPLAY[1].clone().addScaledVector(right, u).addScaledVector(up, v).addScaledVector(normal, lift);
  const lidWidth = LID.right - LID.left;
  const lidHeight = LID.top - LID.bottom;
  const plate = new THREE.Shape();
  plate.moveTo(-lidWidth / 2 + LID.radius, -lidHeight / 2);
  plate.absarc(lidWidth / 2 - LID.radius, -lidHeight / 2 + LID.radius, LID.radius, -Math.PI / 2, 0, false);
  plate.absarc(lidWidth / 2 - LID.radius, lidHeight / 2 - LID.radius, LID.radius, 0, Math.PI / 2, false);
  plate.absarc(-lidWidth / 2 + LID.radius, lidHeight / 2 - LID.radius, LID.radius, Math.PI / 2, Math.PI, false);
  plate.absarc(-lidWidth / 2 + LID.radius, -lidHeight / 2 + LID.radius, LID.radius, Math.PI, Math.PI * 1.5, false);
  const glass = new THREE.Mesh(
    new THREE.ShapeGeometry(plate, 16),
    new THREE.MeshStandardMaterial({ color: "#0b0c0f", roughness: 0.85, metalness: 0, envMapIntensity: 0.15 }),
  );
  const screen = new THREE.Mesh(
    new THREE.PlaneGeometry(lidWidth - BEZEL.side * 2, lidHeight - BEZEL.top - BEZEL.bottom),
    new THREE.MeshBasicMaterial({ map: siteTexture(), transparent: true, toneMapped: false }),
  );
  // The glass around the display mirrors the studio, which reads as a smear: make the lid matte.
  // The textures are viewed at a shallow angle, so they get the sharpest filtering there is.
  laptopGltf.scene.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    let material = mesh.material as THREE.MeshStandardMaterial;
    if (mesh.name === "screen") {
      material = material.clone();
      material.roughnessMap = null;
      material.metalnessMap = null;
      material.roughness = 0.6;
      material.metalness = 0.15;
      material.envMapIntensity = 0.5;
      mesh.material = material;
    }
    if (material.map) material.map.anisotropy = renderer.capabilities.getMaxAnisotropy();
  });
  screen.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, up, normal));
  glass.quaternion.copy(screen.quaternion);
  glass.position.copy(onLid((LID.left + LID.right) / 2, (LID.bottom + LID.top) / 2, 0.0045));
  screen.position.copy(onLid((LID.left + LID.right) / 2, (LID.bottom + BEZEL.bottom + LID.top - BEZEL.top) / 2, 0.006));
  laptopGltf.scene.add(glass, screen);

  const laptop = new THREE.Group();
  laptop.add(laptopGltf.scene);
  // Turn the display toward the camera, then centre the model and stand it on the floor.
  laptop.rotation.y = -Math.atan2(normal.x, normal.z);
  laptop.scale.setScalar(LAPTOP_SCALE);
  laptop.updateMatrixWorld(true);
  const laptopBox = new THREE.Box3().setFromObject(laptop);
  laptop.position.set(-(laptopBox.min.x + laptopBox.max.x) / 2, -laptopBox.min.y, -(laptopBox.min.z + laptopBox.max.z) / 2);
  laptopG.add(laptop, blob(5.4, 4.2, 0.55));
  laptop.updateMatrixWorld(true);
  const screenCenter = screen.getWorldPosition(new THREE.Vector3());
  const screenNormal = new THREE.Vector3(0, 0, 1).applyQuaternion(screen.getWorldQuaternion(new THREE.Quaternion()));

  // ---------------------------------------------------------------- 2. the swarm
  const swarmG = new THREE.Group();
  scene.add(swarmG);
  const SWARM = mobile ? 900 : 2200;
  const swarmStart = new Float32Array(SWARM * 3);
  const swarmSeed = new Float32Array(SWARM);
  const swarmPos = new Float32Array(SWARM * 3);
  const swarmColor = new Float32Array(SWARM * 3);
  for (let i = 0; i < SWARM; i += 1) {
    const r = 3 + Math.pow(Math.random(), 0.7) * 13;
    const a = Math.random() * Math.PI * 2;
    swarmStart.set([Math.cos(a) * r, (Math.random() - 0.5) * 2.4 * (0.4 + r / 12), Math.sin(a) * r], i * 3);
    swarmSeed[i] = Math.random();
    const c = new THREE.Color().setHSL(0.58 + Math.random() * 0.05, 0.35 + Math.random() * 0.4, 0.4 + Math.random() * 0.26);
    swarmColor.set([c.r, c.g, c.b], i * 3);
  }
  const swarmGeo = new THREE.BufferGeometry();
  swarmGeo.setAttribute("position", new THREE.BufferAttribute(swarmPos, 3));
  swarmGeo.setAttribute("color", new THREE.BufferAttribute(swarmColor, 3));
  const swarmMat = new THREE.PointsMaterial({ size: 0.24, map: speck, vertexColors: true, transparent: true, depthWrite: false, toneMapped: false });
  const swarm = new THREE.Points(swarmGeo, swarmMat);
  swarm.frustumCulled = false;
  const swarmCore = sprite("#93c5fd", 2);
  // the website itself, faint, in the middle: that is where everything is heading
  const target = sprite("#ffffff", 1, targetTexture());
  swarmG.add(swarm, swarmCore, target);
  // Among the dots, the agents themselves: a white disc with the icon of its job and a status
  // light on its edge. They fly in from the rim to the middle, the point the caption is pinned
  // to, and new ones keep arriving. Out at the rim an agent is offline, its light grey. Halfway it
  // turns amber: a blue line reaches it from an agent that is already green, and what that one
  // learned flies across as code. Then it is green too and goes on to the middle, where it
  // briefs the next. So the swarm is always a web.
  const faces = AGENTS.map(faceTexture);
  const codes = mobile ? [] : Array.from({ length: 8 }, codeTexture);
  const lamps = STATUS.map(statusTexture);
  const CREW = mobile ? 15 : 30;
  const BOT = 0.24;
  // the sprite is wider than the disc drawn on it (see faceTexture)
  const FACE = BOT * 2 * (160 / 112);
  // where in its trip (0 rim, 1 middle) an agent gets its line, its briefing, and turns green
  const LINKED = 0.28;
  const BRIEFED = 0.36;
  const CLEARED = 0.56;
  // how much further an agent turns around the middle during one trip
  const TURN = 1.4;
  const crew = Array.from({ length: CREW }, (_, i) => {
    const r = 2.6 + ((i * 7) % 10) * 0.72 + Math.random() * 0.4;
    // a step that does not run in time with the seeds below, or everyone at the same point of
    // the trip would sit on the same side of the middle
    const a = i * 4.1 + Math.random() * 0.3;
    const face = sprite("#ffffff", FACE, faces[i % faces.length]);
    const lamp = sprite("#ffffff", 1, lamps[0]);
    swarmG.add(face, lamp);
    const code = codes.length ? sprite("#ffffff", 1, codes[i % codes.length]) : null;
    if (code) {
      code.center.set(0.5, 0);
      swarmG.add(code);
    }
    return {
      face,
      lamp,
      code,
      a,
      x: Math.cos(a) * r,
      y: (Math.random() - 0.5) * 1.6,
      z: Math.sin(a) * r,
      // spread evenly, so there is always an agent in every part of the trip
      seed: (i * 0.618034 + Math.random() * 0.02) % 1,
      at: new THREE.Vector3(),
      trip: 0,
      shown: 0,
      size: 0,
      mentors: [] as { to: number; ahead: number }[],
    };
  });
  // Who briefs whom: the two agents that are a stretch further along and closest by. Two agents
  // stay the same distance apart in their trips, so this is settled once.
  crew.forEach((agent, i) => {
    agent.mentors = crew
      .map((other, to) => {
        const ahead = (other.seed - agent.seed + 1) % 1;
        const turn = other.a - agent.a + TURN * ahead + 0.95 * (other.seed - agent.seed);
        return { to, ahead, off: Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn))) };
      })
      .filter((link) => link.to !== i && link.ahead > 0.1 && link.ahead < 0.28)
      .sort((one, two) => one.off - two.off)
      .slice(0, 2);
  });
  const LINKS = CREW * 2;
  const linkPos = new Float32Array(LINKS * 6);
  const linkColor = new Float32Array(LINKS * 8);
  const linkGeo = new THREE.BufferGeometry();
  linkGeo.setAttribute("position", new THREE.BufferAttribute(linkPos, 3));
  linkGeo.setAttribute("color", new THREE.BufferAttribute(linkColor, 4));
  const links = new THREE.LineSegments(linkGeo, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, toneMapped: false }));
  links.frustumCulled = false;
  // under the discs, so a line ends at the edge of an agent
  links.renderOrder = -1;
  // the dot that carries the code along a line
  const packets = new THREE.InstancedMesh(new THREE.SphereGeometry(BOT * 0.1, 10, 8), new THREE.MeshBasicMaterial({ color: "#2563eb", toneMapped: false }), CREW);
  packets.frustumCulled = false;
  swarmG.add(links, packets);
  // the whole swarm is a disc, tipped toward the camera
  swarmG.rotation.x = 0.42;
  const botSide = new THREE.Vector3();
  const botUp = new THREE.Vector3();
  const botNear = new THREE.Vector3();
  const botTilt = new THREE.Quaternion();
  const linkTint = new THREE.Color(LINK);

  // ---------------------------------------------------------------- 3. the tunnel (lives in camera space)
  const tunnelG = new THREE.Group();
  camera.add(tunnelG);
  const STREAKS = mobile ? 140 : 260;
  const TUNNEL = 70;
  // Size of a packet on the cable, in world units: the blue core a little wider than the cable.
  const PACKET = 0.3;
  // Where along the cable the caption's line ends: the spot the old caption dot used to mark.
  const BEAM_ANCHOR = 0.21;
  const streakMat = tinted("#ffffff", 0.9);
  const streaks = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), streakMat, STREAKS);
  streaks.frustumCulled = false;
  const streakData = Array.from({ length: STREAKS }, () => ({
    a: Math.random() * Math.PI * 2,
    r: 2.2 + Math.pow(Math.random(), 1.4) * 8,
    z: Math.random() * TUNNEL,
    len: 3 + Math.random() * 9,
    thick: 0.012 + Math.random() * 0.028,
  }));
  streakData.forEach((_, i) => streaks.setColorAt(i, new THREE.Color().setHSL(0.6, 0.3 + Math.random() * 0.35, 0.58 + Math.random() * 0.22)));
  // The cable starts behind the camera, so it always runs in from the bottom edge.
  const beamFrom = new THREE.Vector3(-0.1, -2.1, 1.5);
  const beamTo = new THREE.Vector3(0, 0, -TUNNEL);
  const beamDir = beamTo.clone().sub(beamFrom);
  const makeBeam = (radius: number, material: THREE.Material) => {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, beamDir.length(), 12, 1, true), material);
    m.position.copy(beamFrom).addScaledVector(beamDir, 0.5);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), beamDir.clone().normalize());
    return m;
  };
  const beamMat = tinted("#2563eb", 1);
  const beamHaloMat = tinted("#93c5fd", 0.45);
  // Packets of traffic flying down the cable, toward the far end. They are drawn after the cable,
  // so the cable never covers one that is further away than its own middle.
  const packetMap = dotTexture();
  const pulses = AGENTS.map(() => {
    const pulse = sprite("#ffffff", PACKET, packetMap);
    pulse.renderOrder = 2;
    return pulse;
  });
  const tags = AGENTS.map((name) => sprite("#ffffff", 1, agentTexture(name, address)));
  const tunnelGlow = sprite("#ffffff", 18);
  tunnelGlow.position.set(0, 0, -62);
  const ringMat = tinted("#60a5fa", 0.9);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(3, 0.07, 12, 96), ringMat);
  const ringInner = new THREE.Mesh(new THREE.TorusGeometry(1.8, 0.035, 12, 96), ringMat);
  ring.add(ringInner);
  const tunnelMats = [streakMat, beamMat, beamHaloMat, ringMat, tunnelGlow.material, ...pulses.map((pulse) => pulse.material)];
  // The cable at about two thirds of its colour, as it always looked through the white wash behind the
  // caption; that wash now stops short of it, so the packets on it can show their full blue.
  const tunnelBase = [0.9, 0.64, 0.29, 0.9, 1, ...pulses.map(() => 1)];
  tunnelG.add(streaks, makeBeam(0.07, beamMat), makeBeam(0.2, beamHaloMat), tunnelGlow, ring, ...pulses, ...tags);

  // ---------------------------------------------------------------- 4. the globe
  const globeG = new THREE.Group();
  scene.add(globeG);
  const R = 2.3;
  const onGlobe = (lat: number, lon: number, r = R) => {
    const la = (lat * Math.PI) / 180;
    const lo = (lon * Math.PI) / 180;
    return new THREE.Vector3(r * Math.cos(la) * Math.sin(lo), r * Math.sin(la), r * Math.cos(la) * Math.cos(lo));
  };
  const grid: number[] = [];
  for (let lon = 0; lon < 360; lon += 10) for (let lat = -90; lat < 90; lat += 5) grid.push(...onGlobe(lat, lon).toArray(), ...onGlobe(lat + 5, lon).toArray());
  for (let lat = -80; lat <= 80; lat += 10) for (let lon = 0; lon < 360; lon += 5) grid.push(...onGlobe(lat, lon).toArray(), ...onGlobe(lat, lon + 5).toArray());
  const gridGeo = new THREE.BufferGeometry();
  gridGeo.setAttribute("position", new THREE.Float32BufferAttribute(grid, 3));
  const globeBall = new THREE.Group();
  globeBall.add(
    new THREE.LineSegments(gridGeo, new THREE.LineBasicMaterial({ color: "#8ea6c8", transparent: true, opacity: 0.6, depthWrite: false, toneMapped: false })),
    // A white ball with its own soft light: white where the light falls, grey-blue in the
    // shade and toward the limb. Its own shader, so the studio lights cannot bleach it flat.
    new THREE.Mesh(
      new THREE.SphereGeometry(R * 0.985, 64, 48),
      new THREE.ShaderMaterial({
        uniforms: { lit: { value: new THREE.Color("#ffffff") }, shade: { value: new THREE.Color("#c3d1e6") }, limb: { value: new THREE.Color("#a9bcd9") } },
        vertexShader: "varying vec3 vNormal; varying vec3 vView; void main() { vec4 mv = modelViewMatrix * vec4(position, 1.0); vNormal = normalize(normalMatrix * normal); vView = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }",
        fragmentShader: "uniform vec3 lit; uniform vec3 shade; uniform vec3 limb; varying vec3 vNormal; varying vec3 vView; void main() { vec3 n = normalize(vNormal); float light = dot(n, normalize(vec3(0.5, 0.62, 0.6))) * 0.5 + 0.5; vec3 c = mix(shade, lit, smoothstep(0.2, 0.9, light)); float edge = pow(1.0 - clamp(dot(n, normalize(vView)), 0.0, 1.0), 2.4); c = mix(c, limb, edge * 0.75); gl_FragColor = vec4(c, 1.0);\n#include <colorspace_fragment>\n}",
      }),
    ),
  );
  const routeFrom = onGlobe(42, -58, R * 1.01);
  const routeTo = onGlobe(6, 14, R * 1.01);
  const routePoints: THREE.Vector3[] = [];
  const routeSide = routeFrom.clone().cross(routeTo).normalize();
  for (let i = 0; i <= 90; i += 1) {
    const t = i / 90;
    const p = routeFrom.clone().lerp(routeTo, t).normalize().multiplyScalar(R * 1.01);
    routePoints.push(p.addScaledVector(routeSide, Math.sin(t * Math.PI * 3) * 0.12 * Math.sin(t * Math.PI)).normalize().multiplyScalar(R * 1.01));
  }
  const routeCurve = new THREE.CatmullRomCurve3(routePoints);
  const ROUTE_SEGMENTS = 180;
  const route = new THREE.Mesh(new THREE.TubeGeometry(routeCurve, ROUTE_SEGMENTS, 0.018, 6), new THREE.MeshBasicMaterial({ color: "#2563eb", toneMapped: false }));
  const routeHead = sprite("#2563eb", 0.34);
  const nodeFrom = sprite("#3b82f6", 0.45);
  nodeFrom.position.copy(routeFrom);
  const nodeTo = sprite("#3b82f6", 0.7);
  nodeTo.position.copy(routeTo);
  globeBall.add(route, routeHead, nodeFrom, nodeTo);
  const globeHalo = sprite("#b9cbe6", R * 3.6);
  globeHalo.material.opacity = 0.6;
  globeHalo.position.z = -1;
  // A thin atmosphere: strongest against the limb, gone at its own outer edge.
  const atmosphere = new THREE.Mesh(
    new THREE.SphereGeometry(R * 1.12, 64, 48),
    new THREE.ShaderMaterial({
      uniforms: { tint: { value: new THREE.Color("#8fb0e0") } },
      vertexShader: "varying vec3 vNormal; varying vec3 vView; void main() { vec4 mv = modelViewMatrix * vec4(position, 1.0); vNormal = normalize(normalMatrix * normal); vView = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }",
      fragmentShader: "uniform vec3 tint; varying vec3 vNormal; varying vec3 vView; void main() { float d = clamp(-dot(normalize(vNormal), normalize(vView)) / 0.44, 0.0, 1.0); gl_FragColor = vec4(tint, d * d * 0.45);\n#include <colorspace_fragment>\n}",
      side: THREE.BackSide, transparent: true, depthWrite: false,
    }),
  );
  // And small far dots behind it, so the camera move has something to slide against.
  const STARS = mobile ? 160 : 420;
  const starPos = new Float32Array(STARS * 3);
  for (let i = 0; i < STARS; i += 1) {
    const dir = new THREE.Vector3().randomDirection().multiplyScalar(34 + Math.random() * 40);
    starPos.set([dir.x, dir.y, -Math.abs(dir.z) - 6], i * 3);
  }
  const starGeo = new THREE.BufferGeometry();
  starGeo.setAttribute("position", new THREE.BufferAttribute(starPos, 3));
  const stars = new THREE.Points(starGeo, new THREE.PointsMaterial({ size: 0.42, map: speck, color: "#8498b8", transparent: true, opacity: 0.8, depthWrite: false, toneMapped: false }));
  globeG.add(stars, globeHalo, atmosphere, globeBall);

  // ---------------------------------------------------------------- 5-7. the hall
  const hallG = new THREE.Group();
  scene.add(hallG);
  // No depth from the floor: the veil that dissolves the hall has to be able to cover it, and
  // what lies under it, also where the floor is closer to the camera than the veil.
  const floorMat = new THREE.MeshStandardMaterial({ color: "#e6eaf0", roughness: 0.32, metalness: 0, transparent: true, depthWrite: false });
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(120, 120), floorMat);
  floor.rotation.x = -Math.PI / 2;
  hallG.add(floor);
  // A showroom floor: the racks once more, upside down, under a floor that lets a little of
  // them through. Drawn before the floor, which is drawn before everything else see-through.
  const FLOOR = mobile ? 1 : 0.74;
  const mirror = new THREE.Group();
  mirror.scale.y = -1;
  mirror.renderOrder = -2;
  floor.renderOrder = -1;
  if (!mobile) hallG.add(mirror);

  // Leds glow; everything else keeps the look it was exported with.
  rackGltf.scene.traverse((o) => {
    const mesh = o as THREE.Mesh;
    const material = mesh.material as THREE.MeshStandardMaterial | undefined;
    if (!mesh.isMesh || !material) return;
    if (/led/i.test(material.name)) {
      material.emissive = material.color.clone();
      material.emissiveIntensity = 2.2;
      material.toneMapped = false;
    }
  });
  rackGltf.scene.updateMatrixWorld(true);

  const rackSpots: [number, number][] = [];
  const columns = mobile ? [2.2] : [2.2, 4.0];
  const rows = mobile ? [-0.6, -3.2, -5.8, -8.4] : [-0.6, -3.2, -5.8, -8.4, -11];
  columns.forEach((x) => rows.forEach((z) => rackSpots.push([x, z], [-x, z])));
  const spotMatrix = new THREE.Matrix4();
  rackGltf.scene.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const instanced = new THREE.InstancedMesh(mesh.geometry, mesh.material, rackSpots.length);
    const below = new THREE.InstancedMesh(mesh.geometry, mesh.material, rackSpots.length);
    rackSpots.forEach(([x, z], i) => {
      instanced.setMatrixAt(i, spotMatrix.makeTranslation(x, 0, z).multiply(mesh.matrixWorld));
      below.setMatrixAt(i, spotMatrix);
    });
    hallG.add(instanced);
    mirror.add(below);
  });
  const shadowMat = new THREE.MeshBasicMaterial({ map: shadow, transparent: true, opacity: 0.5, depthWrite: false, toneMapped: false });
  const rackShadows = new THREE.InstancedMesh(new THREE.PlaneGeometry(1.5, 2), shadowMat, rackSpots.length + 1);
  const flat = new THREE.Matrix4().makeRotationX(-Math.PI / 2);
  [...rackSpots, [0, 0]].forEach(([x, z], i) => rackShadows.setMatrixAt(i, spotMatrix.makeTranslation(x, 0.004, z).multiply(flat)));
  hallG.add(rackShadows);

  const hero = rackGltf.scene.clone(true);
  hallG.add(hero);
  const door = hero.getObjectByName("server-rack_door");
  const heroBelow = rackGltf.scene.clone(true);
  mirror.add(heroBelow);
  const doorBelow = heroBelow.getObjectByName("server-rack_door");

  // The server that slides out, drawn in the rack's own style so the two belong together.
  const unit = new THREE.Group();
  const unitFace = new THREE.Mesh(new THREE.PlaneGeometry(0.44, 0.086), new THREE.MeshStandardMaterial({ map: unitTexture(), roughness: 0.6 }));
  unitFace.position.z = 0.3105;
  const unitBody = new THREE.Mesh(new RoundedBoxGeometry(0.45, 0.092, 0.62, 3, 0.008), new THREE.MeshStandardMaterial({ color: "#f1f2f4", roughness: 0.6 }));
  // This is the one under test: a blue outline around its front, crisp blue edges and a soft
  // halo, so it stands apart from the white racks the moment it moves.
  const unitRimMat = new THREE.MeshBasicMaterial({ map: rimTexture(), transparent: true, opacity: 0, depthWrite: false, toneMapped: false });
  const unitRim = new THREE.Mesh(new THREE.PlaneGeometry(0.54, 0.162), unitRimMat);
  unitRim.position.z = 0.312;
  const unitEdgeMat = new THREE.LineBasicMaterial({ color: "#0ea5e9", transparent: true, opacity: 0, toneMapped: false });
  const unitEdges = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(0.452, 0.094, 0.622)), unitEdgeMat);
  const unitHalo = sprite("#38bdf8", 1, glow, THREE.NormalBlending);
  unitHalo.scale.set(1.5, 0.62, 1);
  unit.add(unitBody, unitFace, unitRim, unitEdges, unitHalo);
  hallG.add(unit);

  const panel = new THREE.Group();
  const panelMat = new THREE.MeshBasicMaterial({ map: browserTexture(), transparent: true, side: THREE.DoubleSide, depthWrite: false, toneMapped: false });
  const panelRim = new THREE.MeshBasicMaterial({ color: "#ffffff", transparent: true, opacity: 0.35, depthWrite: false, toneMapped: false });
  const rim = new THREE.Mesh(new THREE.PlaneGeometry(1.56, 0.96), panelRim);
  rim.position.z = -0.01;
  panel.add(rim, new THREE.Mesh(new THREE.PlaneGeometry(1.5, 0.9), panelMat));
  const alertGlow = sprite("#dc2626", 0.36);
  alertGlow.position.set(FOUND[0][0], FOUND[0][1], 0.015);
  panel.add(alertGlow);
  const marks = FOUND.map(([x, y, size, color]) => {
    const s = color === ALERT ? sprite("#ffffff", size, alertTexture()) : sprite(color, size, disc);
    s.position.set(x, y, 0.02);
    panel.add(s);
    return s;
  });
  hallG.add(panel);

  const layers = Array.from({ length: 4 }, () => {
    const geo = new THREE.PlaneGeometry(1.7, 0.95);
    const fill = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: "#bae6fd", transparent: true, opacity: 0.12, side: THREE.DoubleSide, depthWrite: false, toneMapped: false }));
    const edge = new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color: "#38bdf8", transparent: true, toneMapped: false }));
    fill.add(edge);
    fill.rotation.x = -Math.PI / 2;
    hallG.add(fill);
    return { fill, edge };
  });
  const SCAN = mobile ? 120 : 260;
  const scanBase = new Float32Array(SCAN * 3);
  const scanPos = new Float32Array(SCAN * 3);
  for (let i = 0; i < SCAN; i += 1) scanBase.set([(Math.random() - 0.5) * 1.9, Math.random() * 0.62, (Math.random() - 0.5) * 1.1], i * 3);
  const scanGeo = new THREE.BufferGeometry();
  scanGeo.setAttribute("position", new THREE.BufferAttribute(scanPos, 3));
  const scanMat = new THREE.PointsMaterial({ size: 0.05, map: glow, color: "#22d3ee", transparent: true, depthWrite: false, toneMapped: false });
  const scan = new THREE.Points(scanGeo, scanMat);
  scan.frustumCulled = false;
  hallG.add(scan);

  // A white veil between the hall and the findings: it hides the hall without touching what is in front.
  const veilMat = new THREE.MeshBasicMaterial({ color: WHITE, transparent: true, opacity: 0, depthWrite: false, toneMapped: false, fog: false });
  const veil = new THREE.Mesh(new THREE.PlaneGeometry(80, 50), veilMat);
  veil.position.z = -4.6;
  camera.add(veil);

  // ---------------------------------------------------------------- 7-8. the findings and the box
  const BOX = new THREE.Vector3(0.6, 1.2, 3.2);
  const sheetGeo = new THREE.PlaneGeometry(0.42, 0.58);
  const sheets = [ALERT, SEVERITY[0], SEVERITY[0], SEVERITY[1], SEVERITY[2]].map((color) => {
    const m = new THREE.Mesh(sheetGeo, new THREE.MeshBasicMaterial({ map: paperTexture(color), side: THREE.DoubleSide, toneMapped: false, fog: false }));
    scene.add(m);
    return m;
  });

  const boxG = new THREE.Group();
  scene.add(boxG);
  const paint = (color: string, roughness = 0.6) => new THREE.MeshStandardMaterial({ color, roughness, metalness: 0, fog: false });
  const white = paint("#e6ebf3", 0.5);
  const band = paint("#aab4c3", 0.4);
  const body = new THREE.Mesh(new RoundedBoxGeometry(1, 0.56, 0.72, 4, 0.03), white);
  const opening = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 0.62), new THREE.MeshBasicMaterial({ color: "#1e293b", toneMapped: false, fog: false }));
  opening.rotation.x = -Math.PI / 2;
  opening.position.y = 0.281;
  // The band runs the full height of the body, so under the closed lid the seal is unbroken.
  const bodyBand = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.555, 0.01), band);
  bodyBand.position.set(0, 0, 0.362);
  const lid = new THREE.Group();
  const lidTop = new THREE.Mesh(new RoundedBoxGeometry(1.05, 0.13, 0.77, 4, 0.03), white);
  const lidBand = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.134, 0.775), band);
  lid.add(lidTop, lidBand);
  const lock = new THREE.Group();
  // The export is not centred on its own origin: put the lock in the middle, so it hangs on the band.
  const lockMiddle = new THREE.Box3().setFromObject(lockGltf.scene).getCenter(new THREE.Vector3());
  lockGltf.scene.position.x -= lockMiddle.x;
  lockGltf.scene.position.z -= lockMiddle.z;
  lock.add(lockGltf.scene);
  lock.rotation.y = Math.PI / 2;
  lock.scale.setScalar(0.3);
  const lockPivot = new THREE.Group();
  lockPivot.add(lock);
  const lockGlow = sprite("#60a5fa", 0.9, glow, THREE.AdditiveBlending);
  lockGlow.material.fog = false;
  const boxShadow = blob(2, 1.5, 0.5);
  boxShadow.material.fog = false;
  boxShadow.position.y = -0.52;
  boxG.add(body, opening, bodyBand, lid, lockPivot, lockGlow, boxShadow);
  lockGltf.scene.traverse((o) => {
    const material = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
    if (!material) return;
    material.fog = false;
    if (material.map) brandLock(material.map);
  });

  // ---------------------------------------------------------------- per frame
  const camPos = new THREE.Vector3();
  const camLook = new THREE.Vector3();
  const tmp = new THREE.Vector3();
  const tmp2 = new THREE.Vector3();
  const matrix = new THREE.Matrix4();
  const quat = new THREE.Quaternion();
  const scaleV = new THREE.Vector3();
  const background = scene.background as THREE.Color;
  const forward = new THREE.Vector3();
  const side = new THREE.Vector3();
  const pointerAt = new THREE.Vector2();
  const lean = new THREE.Vector2();
  let lastTime = 0;
  let width = 1;
  let height = 1;

  function pointer(x: number, y: number) {
    pointerAt.set(Math.max(-1, Math.min(1, x)), Math.max(-1, Math.min(1, y)));
  }
  // A cut between two scenes: the curtain closes toward `at` and opens again after it.
  const cut = (p: number, at: number, span: number) => ease(Math.min(range(p, at - span, at), 1 - range(p, at, at + span)));

  function resize() {
    width = canvas.clientWidth || 1;
    height = canvas.clientHeight || 1;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
  }
  resize();

  function setCurtain(color: string, opacity: number) {
    curtain.style.backgroundColor = color;
    curtain.style.opacity = String(clamp01(opacity));
  }

  function render(p: number, time: number) {
    const inLaptop = p < 0.1;
    const inSpace = p >= 0.1 && p < 0.42;
    const inGlobe = p >= 0.42 && p < 0.55;
    const inHall = p >= 0.55;
    let fov = 40;

    laptopG.visible = inLaptop;
    swarmG.visible = inSpace && p < 0.225;
    tunnelG.visible = inSpace && p > 0.185;
    globeG.visible = inGlobe;
    hallG.visible = inHall && p < 0.906;
    boxG.visible = p > 0.86;
    scene.fog = inHall ? hallFog : null;

    // curtains cover the three hard cuts
    if (p < 0.16) setCurtain("#f4f6f9", cut(p, 0.1, 0.024));
    else if (p < 0.48) setCurtain("#f8fafc", cut(p, 0.42, 0.028));
    else if (p < 0.62) setCurtain("#f1f4f8", cut(p, 0.55, 0.028));
    else setCurtain("#f8fafc", range(p, 0.998, 1));

    if (inLaptop) {
      background.copy(WHITE);
      const orbit = ease(range(p, 0, 0.06));
      const dive = ease(range(p, 0.05, 0.1));
      camPos.set(lerp(-1.1, 0, orbit), lerp(2.1, 1.75, orbit), lerp(8.4, 7.2, orbit));
      tmp.copy(screenCenter).addScaledVector(screenNormal, 0.9);
      camPos.lerp(tmp, dive);
      camLook.copy(screenCenter).setY(lerp(1.15, screenCenter.y, Math.max(orbit * 0.5, dive)));
      fov = 36;
      anchors.screen.copy(screenCenter);
    }

    if (inSpace) {
      const k = range(p, 0.1, 0.21);
      const toTunnel = ease(range(p, 0.19, 0.235));
      background.copy(WHITE).lerp(PALE, toTunnel);
      camPos.set(0, 1.2, lerp(17, 9.5, ease(k)));
      camLook.set(0, 0, 0);
      fov = lerp(42, 62, toTunnel);

      const pull = ease(range(p, 0.105, 0.205));
      for (let i = 0; i < SWARM; i += 1) {
        const seed = swarmSeed[i];
        const own = ease(clamp01(pull * 1.5 - seed * 0.5));
        const shrink = 1 - 0.82 * own;
        const spin = (0.15 + pull * 1.6) * (0.4 + seed) + time * 0.04;
        const x = swarmStart[i * 3] * shrink;
        const z = swarmStart[i * 3 + 2] * shrink;
        swarmPos[i * 3] = x * Math.cos(spin) - z * Math.sin(spin);
        swarmPos[i * 3 + 1] = swarmStart[i * 3 + 1] * shrink + Math.sin(time * 0.6 + seed * 40) * 0.06;
        swarmPos[i * 3 + 2] = x * Math.sin(spin) + z * Math.cos(spin);
      }
      swarmGeo.attributes.position.needsUpdate = true;
      const swarmFade = Math.min(range(p, 0.1, 0.115), 1 - range(p, 0.195, 0.225));
      swarmMat.opacity = swarmFade * lerp(0.95, 0.7, pull);
      swarmMat.size = lerp(0.24, 0.12, pull);
      swarmCore.scale.setScalar(1.5 + pull * 3);
      swarmCore.material.opacity = swarmFade * (0.2 + pull * 0.5);
      const targetWide = 2.5 * lerp(1, 0.8, pull);
      target.scale.set(targetWide, targetWide * (344 / 512), 1);
      target.material.opacity = swarmFade * 0.62;
      // the camera's right, up and near side, seen from inside the tilted swarm: the status light
      // sits top right on its agent, whichever way the swarm has turned
      botTilt.copy(swarmG.quaternion).invert();
      botSide.set(1, 0, 0).applyQuaternion(camera.quaternion).applyQuaternion(botTilt);
      botUp.set(0, 1, 0).applyQuaternion(camera.quaternion).applyQuaternion(botTilt);
      botNear.set(0, 0, 1).applyQuaternion(camera.quaternion).applyQuaternion(botTilt);
      const present = ease(swarmFade);
      crew.forEach((agent) => {
        const own = ease(clamp01(pull * 1.5 - agent.seed * 0.5));
        // one trip from the rim to the middle, over and over: it appears at the rim, spirals in
        // and is gone into the dot, whether or not anyone scrolls
        const trip = (time * 0.07 + agent.seed) % 1;
        const shown = ease(range(trip, 0, 0.08)) * (1 - ease(range(trip, 0.84, 1)));
        const shrink = (1 - 0.82 * own) * lerp(1, 0.04, trip * trip * (3 - 2 * trip));
        const spin = (0.15 + pull * 1.6) * (0.4 + agent.seed) + time * 0.04 + trip * TURN;
        const x = agent.x * shrink;
        const z = agent.z * shrink;
        const size = present * shown * lerp(1, 0.42, own) * lerp(1, 0.6, trip);
        agent.at.set(x * Math.cos(spin) - z * Math.sin(spin), agent.y * shrink + Math.sin(time * 0.8 + agent.seed * 40) * 0.1, x * Math.sin(spin) + z * Math.cos(spin));
        agent.trip = trip;
        agent.shown = shown;
        agent.size = size;
        agent.face.position.copy(agent.at);
        agent.face.scale.setScalar(FACE * size);
        agent.face.material.opacity = swarmFade;
        // a still grey at the rim, blinking amber while it is being briefed, then a calm green
        const state = trip < LINKED ? 0 : trip < CLEARED ? 1 : 2;
        const blink = state === 0
          ? 0.9
          : state === 2
            ? 0.88 + Math.sin(time * 2 + agent.seed * 9) * 0.12
            : 0.2 + 0.8 * clamp01(Math.sin(time * 5.5 + agent.seed * 40) * 3 + 0.8);
        agent.lamp.material.map = lamps[state];
        agent.lamp.material.opacity = swarmFade * blink;
        agent.lamp.scale.setScalar(BOT * 1.35 * size);
        agent.lamp.position.copy(agent.at)
          .addScaledVector(botSide, BOT * 0.72 * size)
          .addScaledVector(botUp, BOT * 0.72 * size)
          .addScaledVector(botNear, BOT * 0.2 * size);
      });
      crew.forEach((agent, i) => {
        const grow = ease(range(agent.trip, LINKED, BRIEFED));
        // strong while the briefing runs, fainter once the agent is cleared
        const cleared = ease(range(agent.trip, CLEARED - 0.02, CLEARED + 0.06));
        let live = 0;
        agent.mentors.forEach((link, k) => {
          const mentor = crew[link.to];
          // the mentor is that much further along: once it is into the dot the line lets go
          const there = agent.trip + link.ahead;
          const alive = there < 1 ? 1 - ease(range(there, 0.84, 1)) : 0;
          const alpha = grow > 0 ? swarmFade * agent.shown * alive * lerp(0.85, 0.36, cleared) * (k === 0 ? 1 : 0.5) : 0;
          if (k === 0) live = alive;
          const at = (i * 2 + k) * 6;
          const tint = (i * 2 + k) * 8;
          // the line is drawn from the mentor out to the agent
          tmp.copy(mentor.at).lerp(agent.at, grow);
          linkPos[at] = mentor.at.x;
          linkPos[at + 1] = mentor.at.y;
          linkPos[at + 2] = mentor.at.z;
          linkPos[at + 3] = tmp.x;
          linkPos[at + 4] = tmp.y;
          linkPos[at + 5] = tmp.z;
          for (let end = 0; end < 8; end += 4) {
            linkColor[tint + end] = linkTint.r;
            linkColor[tint + end + 1] = linkTint.g;
            linkColor[tint + end + 2] = linkTint.b;
            linkColor[tint + end + 3] = alpha;
          }
        });
        // the briefing: a dot runs down the line twice, from the mentor to the agent, with the
        // code it carries floating above it
        const flow = range(agent.trip, BRIEFED, CLEARED);
        const lap = (flow * 2) % 1;
        const carried = agent.mentors.length && flow > 0 && flow < 1 ? clamp01(Math.sin(lap * Math.PI) * 2.5) * live : 0;
        if (carried > 0) tmp.copy(crew[agent.mentors[0].to].at).lerp(agent.at, ease(lap));
        else tmp.copy(agent.at);
        matrix.compose(tmp, quat.identity(), scaleV.setScalar(agent.size * carried));
        packets.setMatrixAt(i, matrix);
        if (agent.code) {
          const tall = BOT * 1.05 * agent.size;
          agent.code.position.copy(tmp).addScaledVector(botUp, BOT * 0.45 * agent.size);
          agent.code.scale.set(tall * (256 / 96), tall, 1);
          agent.code.material.opacity = swarmFade * carried;
          agent.code.material.map = codes[(Math.floor(time * 5 + agent.seed * 8) + i) % codes.length];
        }
      });
      linkGeo.attributes.position.needsUpdate = true;
      linkGeo.attributes.color.needsUpdate = true;
      packets.instanceMatrix.needsUpdate = true;
      anchors.swarm.set(0, 0, 0);

      const tunnelFade = range(p, 0.19, 0.24);
      tunnelMats.forEach((m, i) => { m.opacity = tunnelBase[i] * tunnelFade; });
      const travel = range(p, 0.19, 0.42) * 190 + time * 3;
      streakData.forEach((s, i) => {
        // Toward the camera: we are the ones moving, forward.
        const z = -TUNNEL + ((s.z + travel) % TUNNEL);
        tmp.set(Math.cos(s.a) * s.r, Math.sin(s.a) * s.r, z);
        matrix.compose(tmp, quat.identity(), scaleV.set(s.thick, s.thick, s.len));
        streaks.setMatrixAt(i, matrix);
      });
      streaks.instanceMatrix.needsUpdate = true;
      pulses.forEach((pulse, i) => {
        const along = (time * 0.08 + range(p, 0.19, 0.42) * 1.3 + i / pulses.length) % 1;
        pulse.position.copy(beamFrom).addScaledVector(beamDir, 0.03 + along * along * 0.6);
        // A packet keeps to the cable's own perspective, a touch larger far away so it never vanishes.
        pulse.scale.setScalar(PACKET * lerp(1, 1.7, along));
        // The tag sits beside its pulse and grows with distance, so it stays readable for a while.
        const tag = tags[i];
        const height = (mobile ? 0.66 : 0.5) * Math.pow(Math.max(1, -pulse.position.z) / 7.5, 0.7);
        const shown = tunnelFade * ease(range(along, 0.27, 0.36)) * (1 - ease(range(along, 0.6, 0.72))) * (1 - range(p, 0.375, 0.405));
        tag.visible = shown > 0;
        tag.material.opacity = shown;
        tag.scale.set(height * (640 / 112), height, 1);
        tag.position.copy(pulse.position);
        tag.position.x += height * (640 / 112) * 0.5 + height * 0.9;
      });
      const arrive = ease(range(p, 0.35, 0.42));
      ring.position.set(0, 0, lerp(-TUNNEL, -3.2, arrive));
      ring.rotation.z = time * 0.3;
      ring.visible = arrive > 0;
      tunnelGlow.scale.setScalar(18 + arrive * 40);
      tunnelG.rotation.set(lean.y * 0.02, -lean.x * 0.03, Math.sin(time * 0.15) * 0.04);
    }

    if (inGlobe) {
      background.copy(WHITE);
      const turn = range(p, 0.42, 0.55);
      globeBall.rotation.y = lerp(-0.55, -0.05, ease(turn));
      globeBall.rotation.x = 0.12;
      const drawn = ease(range(p, 0.435, 0.5));
      route.geometry.setDrawRange(0, Math.floor(drawn * ROUTE_SEGMENTS) * 6 * 6);
      routeCurve.getPoint(Math.min(0.999, drawn), routeHead.position);
      routeHead.visible = drawn > 0 && drawn < 1;
      const pulse = 1 + Math.sin(time * 3) * 0.12;
      nodeTo.scale.setScalar((0.3 + drawn * 0.3) * pulse);
      nodeFrom.scale.setScalar(0.32 * pulse);
      globeG.updateMatrixWorld(true);
      nodeTo.getWorldPosition(anchors.node);
      const zoom = ease(range(p, 0.505, 0.55));
      camPos.set(0, 0.2, 8.6).lerp(tmp.copy(anchors.node).multiplyScalar(1.12), zoom);
      camLook.set(0, 0, 0).lerp(anchors.node, zoom);
      fov = 40;
    }

    if (inHall) {
      background.copy(WHITE);
      const approach = ease(range(p, 0.55, 0.69));
      const inspect = ease(range(p, 0.69, 0.74));
      const report = ease(range(p, 0.82, 0.9));
      const seal = ease(range(p, 0.9, 1));
      camPos.set(lerp(-0.4, 0.55, approach), lerp(1.6, 1.3, approach), lerp(9.4, 4.9, approach));
      camPos.lerp(tmp.set(1.05, 1.25, 3.9), inspect);
      camPos.lerp(tmp.set(1.3, 1.55, 6.5), report);
      camLook.set(0, 1.05, 0).lerp(tmp.set(0, 1.12, 0.9), inspect).lerp(tmp.copy(BOX).setY(BOX.y + 0.1), report);
      // a slow drift around the sealed box
      const drift = seal * 0.5 + Math.sin(time * 0.25) * 0.03 * seal;
      tmp.copy(camPos).sub(BOX).applyAxisAngle(THREE.Object3D.DEFAULT_UP, -drift).multiplyScalar(lerp(1, 0.86, seal));
      camPos.copy(BOX).add(tmp);
      // on a wide screen the box ends left of the middle, so its caption has the right half to itself
      if (!mobile) {
        forward.subVectors(camLook, camPos).normalize();
        side.crossVectors(forward, THREE.Object3D.DEFAULT_UP).normalize();
        camLook.addScaledVector(side, 0.5 * ease(range(p, 0.885, 0.93)));
      }

      // the hall dissolves into white behind the findings
      const dissolve = ease(range(p, 0.865, 0.905));
      veilMat.opacity = dissolve;
      veil.visible = dissolve > 0;
      floorMat.opacity = FLOOR * (1 - dissolve);
      shadowMat.opacity = 0.5 * (1 - dissolve);

      if (door) door.rotation.y = -1.95 * ease(range(p, 0.585, 0.66));
      if (door && doorBelow) doorBelow.rotation.y = door.rotation.y;


      // one server slides out, the page rises from it
      const slide = ease(range(p, 0.685, 0.72)) * (1 - ease(range(p, 0.81, 0.84)));
      unit.position.set(0, 1.02, lerp(0.08, 0.82, slide));
      unit.visible = p > 0.67;
      // both captions in the hall point at this server: first at its place in the rack, then at
      // its front as it comes out
      anchors.rack.set(0.12, unit.position.y, 0.4);
      anchors.panel.set(0.19, unit.position.y, unit.position.z + 0.315);
      // lit from the moment it starts to move until it is back in the rack
      const lit = ease(range(p, 0.68, 0.705)) * (1 - ease(range(p, 0.805, 0.835)));
      unitRimMat.opacity = lit;
      unitEdgeMat.opacity = lit;
      unitHalo.material.opacity = 0.5 * lit;
      const unitPaint = unitBody.material as THREE.MeshStandardMaterial;
      unitPaint.emissive.set("#38bdf8");
      unitPaint.emissiveIntensity = 0.16 * lit;
      const rise = ease(range(p, 0.705, 0.745));
      const panelOut = ease(range(p, 0.82, 0.845));
      panel.visible = rise > 0 && panelOut < 1;
      panel.position.set(0, lerp(1.08, 1.36, rise) + Math.sin(time * 0.9) * 0.012, lerp(0.9, 1.25, rise));
      panel.scale.setScalar(lerp(0.15, 1, rise) * lerp(1, 0.85, panelOut));
      panel.rotation.y = lerp(0, 0.16, inspect);
      panelMat.opacity = rise * (1 - panelOut);
      panelRim.opacity = 0.35 * rise * (1 - panelOut);
      marks.forEach((mark, i) => {
        const pop = range(p, 0.75 + i * 0.007, 0.768 + i * 0.007);
        mark.scale.setScalar(FOUND[i][2] * backOut(pop) * (pop > 0 ? 1 : 0));
        mark.material.opacity = 1 - panelOut;
      });
      // the alert keeps glowing: a slow red pulse behind the triangle
      const alarm = ease(range(p, 0.75, 0.768)) * (1 - panelOut);
      const throb = Math.sin(time * 3.2);
      alertGlow.scale.setScalar(0.36 * (1 + throb * 0.14));
      alertGlow.material.opacity = alarm * (0.5 + throb * 0.18);

      const scanOut = 1 - range(p, 0.8, 0.825);
      let scanIn = 0;
      layers.forEach(({ fill, edge }, i) => {
        const on = ease(range(p, 0.735 + i * 0.012, 0.757 + i * 0.012)) * scanOut;
        scanIn = Math.max(scanIn, on);
        fill.visible = on > 0;
        fill.position.set(0, 0.86 - i * 0.15 - (1 - on) * 0.08, 1.25);
        (fill.material as THREE.MeshBasicMaterial).opacity = 0.12 * on;
        (edge.material as THREE.LineBasicMaterial).opacity = 0.75 * on;
      });
      scan.visible = scanIn > 0;
      scanMat.opacity = scanIn;
      for (let i = 0; i < SCAN; i += 1) {
        scanPos[i * 3] = scanBase[i * 3] + Math.sin(time * 1.3 + i) * 0.05;
        scanPos[i * 3 + 1] = 0.32 + ((scanBase[i * 3 + 1] + time * 0.05 * (0.5 + (i % 5) / 5)) % 0.62);
        scanPos[i * 3 + 2] = 1.25 + scanBase[i * 3 + 2];
      }
      scanGeo.attributes.position.needsUpdate = true;

      // the findings leave the page, fan out, then stack above the box
      const stack = ease(range(p, 0.875, 0.905));
      const sink = ease(range(p, 0.905, 0.928));
      sheets.forEach((sheet, i) => {
        const own = ease(range(p, 0.825 + i * 0.006, 0.862 + i * 0.006));
        const spread = i - 2;
        sheet.visible = own > 0 && sink < 1;
        tmp.set(0, 1.36, 1.27);
        tmp2.set(BOX.x + spread * 0.5, BOX.y + 0.42 - Math.abs(spread) * 0.07 + Math.sin(time * 1.1 + i) * 0.015, BOX.z + 0.1 - Math.abs(spread) * 0.12);
        sheet.position.copy(tmp).lerp(tmp2, own);
        tmp2.set(BOX.x, BOX.y + 0.62 + i * 0.012, BOX.z);
        sheet.position.lerp(tmp2, stack);
        sheet.position.y -= sink * 0.62;
        sheet.rotation.set(lerp(lerp(0, -0.1, own), -Math.PI / 2, stack), lerp(0.16 - spread * 0.22 * own, 0, stack), lerp((1 - own) * (i - 2) * 0.9 - spread * 0.1 * own, spread * 0.05, stack));
        sheet.scale.setScalar(lerp(0.35, 1, own) * lerp(1, 0.86, sink));
      });
      anchors.sheets.copy(sheets[3].position).add(tmp.set(0.12, 0.1, 0));

      // the box rises, the lid comes down, the lock swings shut
      const arrive = ease(range(p, 0.865, 0.905));
      const close = ease(range(p, 0.922, 0.95));
      const locked = range(p, 0.948, 0.974);
      const float = Math.sin(time * 1.2) * 0.02;
      boxG.position.set(BOX.x, BOX.y - (1 - arrive) * 1.3 + float, BOX.z);
      boxG.scale.setScalar(lerp(0.7, 1, arrive));
      boxG.rotation.y = lerp(-0.5, -0.32, seal);
      lid.position.y = 0.3 + (1 - close) * 1.1;
      lid.rotation.z = (1 - close) * 0.18;
      lid.visible = p > 0.9;
      lockPivot.visible = locked > 0;
      // the shackle ends over the seam between lid and body: that is what it locks
      lockPivot.position.set(0, 0.31, 0.445 + (1 - ease(locked)) * 0.5);
      lockPivot.rotation.x = (1 - backOut(locked)) * -1.2;
      const snap = range(p, 0.968, 0.985);
      lock.scale.setScalar(0.3 * (1 + Math.sin(snap * Math.PI) * 0.12));
      lock.position.y = -0.16;
      lockGlow.position.set(0, 0.17, 0.52);
      lockGlow.material.opacity = Math.sin(snap * Math.PI) * 0.8;
      boxShadow.material.opacity = 0.5 * arrive;
      boxG.updateMatrixWorld(true);
      anchors.lock.set(0.1, 0.1, 0.46).applyMatrix4(boxG.matrixWorld);
    } else {
      veil.visible = false;
      sheets.forEach((sheet) => { sheet.visible = false; });
    }

    // keep the story in frame on a narrow screen
    const aspect = width / height;
    const fit = aspect < 1.5 ? 1.5 / aspect : 1;
    camera.fov = Math.min(100, THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(fov) / 2) * Math.min(fit, 2.2))));

    // The camera leans a little toward the mouse and breathes, so a still frame is never dead.
    const dt = Math.min(0.05, Math.max(0, time - lastTime));
    lastTime = time;
    lean.lerp(pointerAt, 1 - Math.exp(-dt * 3.5));
    const reach = camPos.distanceTo(camLook);
    forward.subVectors(camLook, camPos).normalize();
    side.crossVectors(forward, THREE.Object3D.DEFAULT_UP).normalize();
    camPos.addScaledVector(side, (lean.x * 0.035 + Math.sin(time * 0.31) * 0.004) * reach);
    camPos.y += (-lean.y * 0.022 + Math.sin(time * 0.43) * 0.004) * reach;

    vignetteMat.opacity = 0.2 * range(p, 0, 0.02) * (1 - range(p, 0.97, 1));
    const lens = 0.2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
    vignette.scale.set(lens * aspect, lens, 1);

    camera.position.copy(camPos);
    camera.lookAt(camLook);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
    // A point on the cable itself, swaying with it, so the caption's line runs straight into it.
    if (inSpace) anchors.beam.copy(beamFrom).addScaledVector(beamDir, BEAM_ANCHOR).applyMatrix4(tunnelG.matrixWorld);
    renderer.render(scene, camera);
  }

  function project(name: AnchorName) {
    tmp.copy(anchors[name]).project(camera);
    return { x: (tmp.x * 0.5 + 0.5) * width, y: (-tmp.y * 0.5 + 0.5) * height };
  }

  function dispose() {
    scene.traverse((o) => {
      const mesh = o as THREE.Mesh;
      mesh.geometry?.dispose();
      const materials = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
      materials.forEach((m) => {
        (m as THREE.MeshBasicMaterial).map?.dispose();
        m.dispose();
      });
    });
    scene.environment?.dispose();
    renderer.dispose();
  }

  return { render, project, pointer, resize, dispose };
}
