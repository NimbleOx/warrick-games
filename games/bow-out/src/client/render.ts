/**
 * Draws a round on a 2D canvas: the 1600 × 900 world scaled to fit and centred, the sky and its
 * scenery carrying on into the letterbox bars, sharp on high-DPI screens. Everything is drawn in
 * code: four arena themes, platforms on posts, blocks, the archers (built from their eleven
 * points alone, so a knocked-down body draws itself), arrows of each kind, crates under their
 * balloons, and the effects. Names, health bars, words and the aim's preview are drawn in screen
 * space, so they stay readable on a small screen.
 */

import { rgba, shade } from "@warrick/kit/client/color";
import { PLAT_H, type Block, type Plat } from "../shared/arenas";
import {
  A_BOUNCE,
  A_HEAVY,
  A_PLAIN,
  A_SPLIT,
  ARROW_LEN,
  BONES,
  BOW_REACH,
  DRAW_FULL_TICKS,
  DRAW_MIN_TICKS,
  ELBOW_B,
  ELBOW_F,
  FOOT_B,
  FOOT_F,
  HAND_B,
  HAND_F,
  HEAD,
  HEAD_R,
  HIP,
  KNEE_B,
  KNEE_F,
  MIN_POWER,
  NECK,
  ST_DOWN,
  ST_DUCK,
  ST_GONE,
  ST_HOP,
  ST_OUT,
  ST_RISE,
  ST_STAND,
  WORLD_H,
  WORLD_W,
  arcAt,
  chargeAt,
  speedOf,
  type ArrowKind,
} from "../shared/constants";
import type { ArcherFrame } from "../shared/protocol";
import type { Flying, Scene } from "./scene";

// ------------------------------------------------------------------ what the screen tells the renderer

export interface SeatLook {
  name: string;
  color: string;
  /** The colour that marks their platform: theirs, or their team's. */
  mark: string;
  /** Their player has dropped out. */
  away: boolean;
}

/** Your own draw, from the pointer: drawn at once, ahead of the room's frames. */
export interface MyAim {
  /** Radians, y down. */
  angle: number;
  /** The power the drag asks for, 0–1. */
  power: number;
  /** Ticks the draw has been held, by this screen's clock (0 before it began). */
  ticks: number;
  /** What's left of the nock wait, 0–1 (0: the bow is ready). */
  nock: number;
  kind: ArrowKind;
  /** The drag on screen, in CSS pixels of the canvas: from where it began to the pointer. */
  drag: { x0: number; y0: number; x1: number; y1: number } | null;
}

export interface Look {
  /** By slot. */
  seats: SeatLook[];
  /** Your slot, or -1. */
  me: number;
  aim: MyAim | null;
  /** Names and health bars over the archers. */
  labels: boolean;
}

// ------------------------------------------------------------------ the themes

interface Theme {
  /** Sky stops over world y from -200 to 900. */
  sky: [number, string][];
  top: string;
  face: string;
  line: string;
  post: string;
  block: string;
  blockTop: string;
  blockLine: string;
  /** Twin stilts under a platform, or one post. */
  stilts: boolean;
  planks: boolean;
  clouds: string | null;
  bar: string;
}

const THEMES: Theme[] = [
  // Stilts: a bright morning over a valley.
  {
    sky: [
      [0, "#6dbdf0"],
      [0.45, "#a5daf8"],
      [0.8, "#fff1d6"],
      [1, "#ffe6bf"],
    ],
    top: "#d9a066",
    face: "#b47640",
    line: "#7d4c24",
    post: "#8d5d33",
    block: "#c5b7a2",
    blockTop: "#ddd2c0",
    blockLine: "#8f8270",
    stilts: true,
    planks: true,
    clouds: "rgba(255, 255, 255, 0.85)",
    bar: "#6dbdf0",
  },
  // Top Shelf: sandstone shelves in a canyon at dusk.
  {
    sky: [
      [0, "#2e2b6e"],
      [0.38, "#86437c"],
      [0.72, "#ff8f5e"],
      [1, "#ffd48c"],
    ],
    top: "#f4c18a",
    face: "#d58f55",
    line: "#9c5a34",
    post: "#b8714a",
    block: "#d99a66",
    blockTop: "#f0bd88",
    blockLine: "#9c5a34",
    stilts: false,
    planks: false,
    clouds: "rgba(255, 196, 186, 0.55)",
    bar: "#2e2b6e",
  },
  // The Lintel: old stone among the trees, at twilight.
  {
    sky: [
      [0, "#14254d"],
      [0.5, "#2f6283"],
      [0.85, "#8ccab9"],
      [1, "#c6e6c7"],
    ],
    top: "#cfd8d2",
    face: "#9caca7",
    line: "#66777a",
    post: "#7d8e8e",
    block: "#a9b6b0",
    blockTop: "#cdd7d1",
    blockLine: "#6b7c7c",
    stilts: false,
    planks: false,
    clouds: null,
    bar: "#14254d",
  },
  // Tightrope: thin perches high over a sea of cloud, at night.
  {
    sky: [
      [0, "#090e2c"],
      [0.5, "#1f235b"],
      [0.85, "#4a3f88"],
      [1, "#7a63aa"],
    ],
    top: "#f07a6a",
    face: "#bd4d4d",
    line: "#7f2c38",
    post: "#5d5288",
    block: "#7a6fb0",
    blockTop: "#9a90cf",
    blockLine: "#4d447c",
    stilts: false,
    planks: true,
    clouds: null,
    bar: "#090e2c",
  },
];

/** The sky at the top of the world, for the stage's own background behind the canvas. */
export function skyColor(theme: number): string {
  return (THEMES[theme] ?? THEMES[0]).bar;
}

const INK = "#1d2033";
const SKIN = "#ffe3c2";
const KIND_COLORS: Record<ArrowKind, string> = {
  [A_PLAIN]: "#f4efe4",
  [A_HEAVY]: "#8a8f9e",
  [A_SPLIT]: "#c49bff",
  [A_BOUNCE]: "#6fe39a",
};

/** A small picture of an arrow kind, for the HUD. */
export function kindIcon(kind: ArrowKind): string {
  const c = KIND_COLORS[kind];
  if (kind === A_HEAVY)
    return `<svg viewBox="0 0 32 32"><path d="M4 16H20" stroke="#2b2e3a" stroke-width="3" stroke-linecap="round"/><rect x="19" y="10" width="10" height="12" rx="2" fill="#3b3f4a" stroke="#1d2033" stroke-width="1.5"/><path d="M4 16l-2-4M4 16l-2 4" stroke="#a33" stroke-width="2.5" stroke-linecap="round"/></svg>`;
  if (kind === A_SPLIT)
    return `<svg viewBox="0 0 32 32"><path d="M3 16H20M20 16L28 9M20 16H29M20 16L28 23" stroke="#3d2a5c" stroke-width="2.6" stroke-linecap="round"/><path d="M3 16l-1-4M3 16l-1 4" stroke="${c}" stroke-width="2.5" stroke-linecap="round"/></svg>`;
  if (kind === A_BOUNCE)
    return `<svg viewBox="0 0 32 32"><path d="M3 16H21" stroke="#1f5c3a" stroke-width="2.6" stroke-linecap="round"/><circle cx="24" cy="16" r="5.5" fill="#6fe39a" stroke="#1f5c3a" stroke-width="2"/><path d="M3 16l-1-4M3 16l-1 4" stroke="#1f5c3a" stroke-width="2.5" stroke-linecap="round"/></svg>`;
  return `<svg viewBox="0 0 32 32"><path d="M3 16H24" stroke="#6b4321" stroke-width="2.6" stroke-linecap="round"/><path d="M29 16l-7-4v8z" fill="#d6dbe2"/></svg>`;
}

export function kindColor(kind: ArrowKind): string {
  return KIND_COLORS[kind];
}

// ------------------------------------------------------------------ small helpers

/** A cheap repeatable hash of an integer to 0–1, for scenery that's the same every frame. */
function hash(n: number): number {
  let x = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}

const posed = (s: number) => s === ST_STAND || s === ST_HOP || s === ST_DUCK || s === ST_RISE;
const canAim = (s: number) => s === ST_STAND || s === ST_HOP || s === ST_DUCK;

interface Eye {
  ox: number;
  oy: number;
  vx: number;
  vy: number;
  hx: number;
  hy: number;
  hvx: number;
  hvy: number;
  init: boolean;
}

/** `bend` from the sim: the joint between two ends, on the side `dir` asks for. */
function bend(p: number[], from: number, to: number, joint: number, len: number, dir: number): void {
  let dx = p[to * 2] - p[from * 2];
  let dy = p[to * 2 + 1] - p[from * 2 + 1];
  let d = Math.hypot(dx, dy);
  if (d > len * 2 - 0.01) {
    const k = (len * 2 - 0.01) / d;
    p[to * 2] = p[from * 2] + dx * k;
    p[to * 2 + 1] = p[from * 2 + 1] + dy * k;
    dx *= k;
    dy *= k;
    d = len * 2 - 0.01;
  }
  if (d < 1e-6) {
    p[joint * 2] = p[from * 2] + dir * len;
    p[joint * 2 + 1] = p[from * 2 + 1];
    return;
  }
  const off = Math.sqrt(Math.max(0, len * len - (d / 2) * (d / 2)));
  let nx = dy / d;
  let ny = -dx / d;
  if (nx * dir < 0 || (nx === 0 && ny > 0)) {
    nx = -nx;
    ny = -ny;
  }
  p[joint * 2] = p[from * 2] + dx / 2 + nx * off;
  p[joint * 2 + 1] = p[from * 2 + 1] + dy / 2 + ny * off;
}

// ------------------------------------------------------------------ the renderer

export class Renderer {
  readonly ctx: CanvasRenderingContext2D;
  /** The canvas in CSS pixels, the device pixel ratio, and the world's scale and offset on it. */
  cw = 0;
  ch = 0;
  dpr = 1;
  s = 1;
  ox = 0;
  oy = 0;
  private bg = document.createElement("canvas");
  private bgKey = "";
  private eyes = new Map<number, Eye>();
  private scene: Scene | null = null;
  private pts: number[] = new Array(22).fill(0);
  private fly: Flying[] = [];
  private shakeX = 0;
  private shakeY = 0;

  constructor(readonly canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext("2d")!;
  }

  /** Fits the canvas to its box. Cheap when nothing changed. */
  resize(): void {
    const cw = Math.max(1, this.canvas.clientWidth);
    const ch = Math.max(1, this.canvas.clientHeight);
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const w = Math.round(cw * dpr);
    const h = Math.round(ch * dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.cw = cw;
    this.ch = ch;
    this.dpr = dpr;
    this.s = Math.min(cw / WORLD_W, ch / WORLD_H);
    this.ox = (cw - WORLD_W * this.s) / 2;
    this.oy = (ch - WORLD_H * this.s) / 2;
  }

  /** A world point on the canvas, in CSS pixels (without the shake). */
  toScreen(x: number, y: number): { x: number; y: number } {
    return { x: this.ox + x * this.s, y: this.oy + y * this.s };
  }

  /** Only the sky and scenery: before a round has arrived. */
  drawEmpty(theme: number, now: number): void {
    this.resize();
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.paintBg(theme);
    ctx.drawImage(this.bg, 0, 0);
    this.world(0, 0);
    this.clouds(theme, now);
  }

  /** Draws the scene at `now` (performance.now), `dt` seconds after the last draw. */
  draw(scene: Scene, look: Look, now: number, dt: number): void {
    this.resize();
    if (scene !== this.scene) {
      this.eyes.clear();
      this.scene = scene;
    }
    scene.colors = look.seats.map((x) => x.color);
    scene.advance(now, dt);
    const ctx = this.ctx;
    const theme = THEMES[scene.theme] ?? THEMES[0];
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.paintBg(scene.theme);
    ctx.drawImage(this.bg, 0, 0);

    const shake = scene.fx.shake;
    this.shakeX = shake ? (Math.sin(now * 0.083) + Math.sin(now * 0.191) * 0.6) * shake * 0.6 : 0;
    this.shakeY = shake ? (Math.cos(now * 0.071) + Math.sin(now * 0.157) * 0.6) * shake * 0.6 : 0;
    this.world(this.shakeX, this.shakeY);
    this.clouds(scene.theme, now);

    for (const b of scene.blocks) this.block(b, theme);
    scene.plats.forEach((p, i) => this.platform(p, i, scene, look, theme));
    for (const a of scene.stuck) this.arrow(a.x, a.y, a.ang, a.kind, null, 9);
    for (const c of scene.crates()) this.crate(c.x, c.y, c.id, now);

    // The archers: yours last, on top.
    const order = scene.latest.a.map((_, i) => i).sort((a, b) => (a === look.me ? 1 : 0) - (b === look.me ? 1 : 0));
    const poses: (number[] | null)[] = [];
    for (const slot of order) {
      const a = scene.archer(slot);
      const p = a ? scene.pose(slot, this.pts) : null;
      if (!a || !p) {
        poses[slot] = null;
        continue;
      }
      const aim = slot === look.me && look.aim && canAim(a.s) ? look.aim : null;
      if (aim) this.aimPose(p, aim);
      this.archer(scene, slot, a, p, look.seats[slot], aim, now, dt);
      poses[slot] = p.slice();
    }

    for (const w of scene.flying(this.fly))
      this.arrow(w.x, w.y, Math.atan2(w.vy, w.vx), w.kind, look.seats[w.owner]?.color ?? null, 0);
    this.effects(scene);

    // Screen space.
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    if (look.labels) for (const slot of order) this.label(scene, slot, poses[slot], look);
    this.pops(scene);
    const mine = look.me >= 0 ? scene.archer(look.me) : undefined;
    const myPose = look.me >= 0 ? poses[look.me] : null;
    if (look.aim && mine && myPose && canAim(mine.s)) this.aimUi(look.aim, myPose);
  }

  private world(dx: number, dy: number): void {
    const { dpr, s } = this;
    this.ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * (this.ox + dx * s), dpr * (this.oy + dy * s));
  }

  /** The world's visible edges (it carries on into the letterbox bars). */
  private edges(): { left: number; right: number; top: number; bottom: number } {
    const { s, ox, oy, cw, ch } = this;
    return { left: -ox / s - 30, right: (cw - ox) / s + 30, top: -oy / s - 30, bottom: (ch - oy) / s + 30 };
  }

  // ---------------------------------------------------------------- the background (cached)

  private paintBg(themeIx: number): void {
    const key = `${themeIx}:${this.canvas.width}x${this.canvas.height}`;
    if (key === this.bgKey) return;
    this.bgKey = key;
    const bg = this.bg;
    bg.width = this.canvas.width;
    bg.height = this.canvas.height;
    const g = bg.getContext("2d")!;
    const { dpr, s } = this;
    g.setTransform(dpr * s, 0, 0, dpr * s, dpr * this.ox, dpr * this.oy);
    const e = this.edges();
    const theme = THEMES[themeIx] ?? THEMES[0];
    const sky = g.createLinearGradient(0, -200, 0, WORLD_H);
    for (const [at, c] of theme.sky) sky.addColorStop(at, c);
    g.fillStyle = sky;
    g.fillRect(e.left, e.top, e.right - e.left, e.bottom - e.top);
    if (themeIx === 0) this.meadow(g, e);
    else if (themeIx === 1) this.canyon(g, e);
    else if (themeIx === 2) this.ruins(g, e, sky);
    else this.cloudSea(g, e, sky);
  }

  private ridge(
    g: CanvasRenderingContext2D,
    e: { left: number; right: number; bottom: number },
    base: number,
    waves: [number, number, number][],
    color: string,
  ): (x: number) => number {
    const y = (x: number) => waves.reduce((sum, [f, ph, a]) => sum + Math.sin(x * f + ph) * a, base);
    g.beginPath();
    g.moveTo(e.left, e.bottom);
    for (let x = e.left; x <= e.right + 8; x += 8) g.lineTo(x, y(x));
    g.lineTo(e.right + 8, e.bottom);
    g.closePath();
    g.fillStyle = color;
    g.fill();
    return y;
  }

  private haze(
    g: CanvasRenderingContext2D,
    e: { left: number; right: number; bottom: number },
    from: number,
    color: string,
    alpha: number,
  ): void {
    const grad = g.createLinearGradient(0, from, 0, WORLD_H + 40);
    grad.addColorStop(0, rgba(color, 0));
    grad.addColorStop(1, rgba(color, alpha));
    g.fillStyle = grad;
    g.fillRect(e.left, from, e.right - e.left, e.bottom - from);
  }

  private glow(
    g: CanvasRenderingContext2D,
    x: number,
    y: number,
    r: number,
    color: string,
    disc: number,
    discColor: string,
  ): void {
    const grad = g.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, rgba(color, 0.85));
    grad.addColorStop(1, rgba(color, 0));
    g.fillStyle = grad;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = discColor;
    g.beginPath();
    g.arc(x, y, disc, 0, Math.PI * 2);
    g.fill();
  }

  private stars(g: CanvasRenderingContext2D, e: { left: number; right: number; top: number }, n: number, maxY: number): void {
    const span = e.right - e.left;
    for (let i = 0; i < n; i++) {
      const x = e.left + hash(i * 3 + 1) * span;
      const y = e.top + hash(i * 3 + 2) * (maxY - e.top);
      const r = 0.8 + hash(i * 3 + 3) * 1.8;
      g.fillStyle = `rgba(255, 255, 240, ${0.25 + hash(i * 7) * 0.7})`;
      g.beginPath();
      g.arc(x, y, r, 0, Math.PI * 2);
      g.fill();
    }
  }

  private meadow(g: CanvasRenderingContext2D, e: ReturnType<Renderer["edges"]>): void {
    this.glow(g, 1270, 150, 190, "#fff6d8", 46, "#fff8e2");
    this.ridge(
      g,
      e,
      600,
      [
        [0.004, 1, 55],
        [0.011, 2, 24],
        [0.027, 0.5, 8],
      ],
      "#b9d5ea",
    );
    const mid = this.ridge(
      g,
      e,
      712,
      [
        [0.006, 0.3, 28],
        [0.015, 1.7, 10],
      ],
      "#a7d8a1",
    );
    // Little round trees along the middle hills.
    for (let i = Math.floor(e.left / 70); i < e.right / 70; i++) {
      if (hash(i + 500) < 0.45) continue;
      const x = i * 70 + hash(i + 900) * 40;
      const y = mid(x) + 4;
      const r = 10 + hash(i + 77) * 9;
      g.fillStyle = "#6c8f5a";
      g.fillRect(x - 1.5, y - r - 6, 3, r + 6);
      g.fillStyle = hash(i + 33) < 0.5 ? "#7fbf7a" : "#6aae6e";
      g.beginPath();
      g.arc(x, y - r - 6, r, 0, Math.PI * 2);
      g.fill();
    }
    this.ridge(
      g,
      e,
      800,
      [
        [0.005, 2.2, 22],
        [0.019, 0.4, 8],
      ],
      "#86c387",
    );
    this.haze(g, e, 740, "#ffffff", 0.8);
  }

  private canyon(g: CanvasRenderingContext2D, e: ReturnType<Renderer["edges"]>): void {
    this.glow(g, 520, 690, 260, "#ffd6a0", 104, "#ffe8b8");
    const mesas = (seed: number, top: number, spread: number, color: string, step: number) => {
      g.fillStyle = color;
      for (let i = Math.floor(e.left / step) - 1; i < e.right / step + 1; i++) {
        const w = step * (0.7 + hash(i + seed) * 0.8);
        const x = i * step + hash(i + seed + 11) * step * 0.4;
        const t = top + hash(i + seed + 23) * spread;
        g.beginPath();
        g.moveTo(x, e.bottom);
        g.lineTo(x + w * 0.1, t + 30);
        g.lineTo(x + w * 0.16, t + 30);
        g.lineTo(x + w * 0.2, t);
        g.lineTo(x + w * 0.82, t);
        g.lineTo(x + w * 0.88, t + 22);
        g.lineTo(x + w, e.bottom);
        g.closePath();
        g.fill();
      }
    };
    mesas(100, 560, 90, "#b05f78", 260);
    mesas(300, 690, 70, "#8a3d62", 300);
    mesas(600, 790, 50, "#64284f", 340);
    this.haze(g, e, 760, "#ffb486", 0.55);
  }

  private ruins(g: CanvasRenderingContext2D, e: ReturnType<Renderer["edges"]>, sky: CanvasGradient): void {
    this.stars(g, e, 90, 330);
    this.glow(g, 330, 210, 60, "#e9fff6", 7, "#f6fff9");
    void sky;
    // A stepped pyramid far off.
    g.fillStyle = "#3a6a79";
    for (let i = 0; i < 6; i++) {
      const w = 460 - i * 66;
      g.fillRect(1180 - w / 2, 820 - (i + 1) * 38, w, 40);
    }
    g.fillRect(1180 - 30, 820 - 6 * 38 - 30, 60, 32);
    // A colonnade: columns with lintels across some pairs, some broken.
    g.fillStyle = "#4d8590";
    for (let i = Math.floor(e.left / 84); i < e.right / 84; i++) {
      const x = i * 84;
      const broken = hash(i + 40) < 0.3;
      const h = broken ? 70 + hash(i + 41) * 70 : 190;
      g.fillRect(x, 850 - h, 22, h);
      g.fillRect(x - 4, 850 - h - 8, 30, 10);
      if (!broken && !(hash(i + 1 + 40) < 0.3) && i % 2 === 0) g.fillRect(x - 6, 850 - 190 - 24, 84 + 34, 18);
    }
    // Treetops.
    const canopy = (y: number, color: string, seed: number) => {
      g.fillStyle = color;
      for (let i = Math.floor(e.left / 60) - 1; i < e.right / 60 + 1; i++) {
        g.beginPath();
        g.arc(i * 60 + hash(i + seed) * 30, y + hash(i + seed + 5) * 24, 46 + hash(i + seed + 9) * 26, 0, Math.PI * 2);
        g.fill();
      }
      g.fillRect(e.left, y + 20, e.right - e.left, e.bottom - y);
    };
    canopy(830, "#2f605e", 1000);
    canopy(890, "#244c4d", 2000);
    this.haze(g, e, 760, "#cdf1e4", 0.5);
  }

  private cloudSea(g: CanvasRenderingContext2D, e: ReturnType<Renderer["edges"]>, sky: CanvasGradient): void {
    this.stars(g, e, 160, 560);
    // A crescent moon: a disc, and the sky over most of it.
    this.glow(g, 1300, 150, 130, "#fff3cf", 0, "#fff6dc");
    const moon = document.createElement("canvas");
    moon.width = moon.height = 300;
    const m = moon.getContext("2d")!;
    m.fillStyle = "#fff6dc";
    m.beginPath();
    m.arc(150, 150, 132, 0, Math.PI * 2);
    m.fill();
    m.globalCompositeOperation = "destination-out";
    m.beginPath();
    m.arc(205, 105, 120, 0, Math.PI * 2);
    m.fill();
    g.drawImage(moon, 1250, 100, 100, 100);
    void sky;
    // Far peaks with snow on top.
    for (let i = Math.floor(e.left / 230) - 1; i < e.right / 230 + 1; i++) {
      const x = i * 230 + hash(i + 70) * 80;
      const h = 150 + hash(i + 71) * 170;
      const w = 220 + hash(i + 72) * 160;
      const base = 860;
      g.fillStyle = "#30336b";
      g.beginPath();
      g.moveTo(x - w / 2, base);
      g.lineTo(x, base - h);
      g.lineTo(x + w / 2, base);
      g.closePath();
      g.fill();
      const k = 0.24;
      g.fillStyle = "#cfd3f2";
      g.beginPath();
      g.moveTo(x - (w / 2) * k, base - h * (1 - k));
      g.lineTo(x, base - h);
      g.lineTo(x + (w / 2) * k, base - h * (1 - k));
      g.lineTo(x + 6, base - h * (1 - k) + 10);
      g.lineTo(x - 8, base - h * (1 - k) + 4);
      g.closePath();
      g.fill();
    }
    // The cloud sea.
    const puffs = (y: number, color: string, seed: number, r: number) => {
      g.fillStyle = color;
      for (let i = Math.floor(e.left / 70) - 1; i < e.right / 70 + 1; i++) {
        g.beginPath();
        g.arc(i * 70 + hash(i + seed) * 40, y + hash(i + seed + 3) * 20, r + hash(i + seed + 6) * r * 0.6, 0, Math.PI * 2);
        g.fill();
      }
      g.fillRect(e.left, y + 16, e.right - e.left, e.bottom - y);
    };
    puffs(810, "#8f86c4", 3000, 48);
    puffs(856, "#b9b1e2", 4000, 44);
    puffs(904, "#dcd6f4", 5000, 40);
  }

  /** Clouds drifting by, in front of the scenery. */
  private clouds(themeIx: number, now: number): void {
    const theme = THEMES[themeIx] ?? THEMES[0];
    if (!theme.clouds) return;
    const ctx = this.ctx;
    const e = this.edges();
    const span = e.right - e.left + 400;
    ctx.fillStyle = theme.clouds;
    for (let i = 0; i < 5; i++) {
      const speed = 6 + hash(i + 200) * 10;
      const x = e.left - 200 + ((hash(i + 210) * span + (now / 1000) * speed) % span);
      const y = 70 + hash(i + 220) * 300;
      const w = 0.7 + hash(i + 230) * 0.7;
      ctx.beginPath();
      ctx.ellipse(x, y, 70 * w, 22 * w, 0, 0, Math.PI * 2);
      ctx.ellipse(x - 34 * w, y + 4, 34 * w, 18 * w, 0, 0, Math.PI * 2);
      ctx.arc(x + 10 * w, y - 14 * w, 30 * w, 0, Math.PI * 2);
      ctx.arc(x + 46 * w, y - 2, 26 * w, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // ---------------------------------------------------------------- the arena

  private platform(p: Plat, i: number, scene: Scene, look: Look, theme: Theme): void {
    const ctx = this.ctx;
    const e = this.edges();
    const x0 = p.x - p.w / 2;
    const bottom = PLAT_H + p.y;
    // The post (or stilts) down out of view.
    if (theme.stilts) {
      for (const dx of [-p.w * 0.3, p.w * 0.3]) {
        ctx.fillStyle = theme.post;
        ctx.fillRect(p.x + dx - 6, bottom - 2, 12, e.bottom - bottom);
        ctx.fillStyle = "rgba(0, 0, 0, 0.18)";
        ctx.fillRect(p.x + dx + 2, bottom - 2, 4, e.bottom - bottom);
      }
      ctx.strokeStyle = theme.post;
      ctx.lineWidth = 6;
      ctx.beginPath();
      for (let y = bottom + 20; y < e.bottom; y += 130) {
        ctx.moveTo(p.x - p.w * 0.3, y);
        ctx.lineTo(p.x + p.w * 0.3, y + 110);
        ctx.moveTo(p.x + p.w * 0.3, y);
        ctx.lineTo(p.x - p.w * 0.3, y + 110);
      }
      ctx.stroke();
    } else {
      const w = theme.planks ? 10 : 26;
      const grad = ctx.createLinearGradient(p.x - w / 2, 0, p.x + w / 2, 0);
      grad.addColorStop(0, shade(theme.post, 0.12));
      grad.addColorStop(1, shade(theme.post, -0.25));
      ctx.fillStyle = grad;
      ctx.fillRect(p.x - w / 2, bottom - 2, w, e.bottom - bottom);
      if (!theme.planks) {
        ctx.fillStyle = shade(theme.post, -0.15);
        ctx.fillRect(p.x - w / 2 - 6, bottom - 2, w + 12, 10);
      }
    }
    // The slab.
    ctx.fillStyle = "rgba(0, 0, 0, 0.18)";
    ctx.beginPath();
    ctx.roundRect(x0 + 3, p.y + 5, p.w, PLAT_H, 8);
    ctx.fill();
    ctx.fillStyle = theme.face;
    ctx.beginPath();
    ctx.roundRect(x0, p.y, p.w, PLAT_H, 8);
    ctx.fill();
    ctx.fillStyle = theme.top;
    ctx.beginPath();
    ctx.roundRect(x0, p.y, p.w, 9, [8, 8, 2, 2]);
    ctx.fill();
    ctx.strokeStyle = rgba(hexOf(theme.line), 0.55);
    ctx.lineWidth = 2;
    ctx.beginPath();
    if (theme.planks)
      for (let x = x0 + 30; x < x0 + p.w - 10; x += 34) (ctx.moveTo(x, p.y + 10), ctx.lineTo(x, p.y + PLAT_H - 3));
    else (ctx.moveTo(x0 + 8, p.y + 16), ctx.lineTo(x0 + p.w - 8, p.y + 16));
    ctx.stroke();
    ctx.strokeStyle = rgba(hexOf(theme.line), 0.8);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(x0, p.y, p.w, PLAT_H, 8);
    ctx.stroke();
    // Whose it is: a mat on top and a band on the front, in their colour.
    const owner = scene.on.findIndex((plat, slot) => plat === i && scene.archer(slot)?.s !== ST_GONE && !!look.seats[slot]);
    const mark = owner >= 0 ? look.seats[owner].mark : null;
    if (mark) {
      ctx.fillStyle = mark;
      ctx.strokeStyle = rgba(hexOf(theme.line), 0.9);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(x0 + 5, p.y + PLAT_H - 11, p.w - 10, 8, 3);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = shade(mark, -0.2);
      ctx.beginPath();
      ctx.roundRect(p.x - p.w / 2 + 14, p.y - 3, p.w - 28, 6, 3);
      ctx.fill();
      ctx.fillStyle = mark;
      ctx.beginPath();
      ctx.roundRect(p.x - p.w / 2 + 14, p.y - 4, p.w - 28, 5, 3);
      ctx.fill();
    }
  }

  private block(b: Block, theme: Theme): void {
    const ctx = this.ctx;
    ctx.fillStyle = "rgba(0, 0, 0, 0.2)";
    ctx.beginPath();
    ctx.roundRect(b.x + 4, b.y + 6, b.w, b.h, 8);
    ctx.fill();
    ctx.fillStyle = theme.block;
    ctx.beginPath();
    ctx.roundRect(b.x, b.y, b.w, b.h, 8);
    ctx.fill();
    ctx.fillStyle = theme.blockTop;
    ctx.beginPath();
    ctx.roundRect(b.x, b.y, b.w, 12, [8, 8, 2, 2]);
    ctx.fill();
    // Stone courses.
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(b.x, b.y, b.w, b.h, 8);
    ctx.clip();
    ctx.strokeStyle = rgba(hexOf(theme.blockLine), 0.55);
    ctx.lineWidth = 2;
    ctx.beginPath();
    let row = 0;
    for (let y = b.y + 34; y < b.y + b.h - 6; y += 34, row++) {
      ctx.moveTo(b.x, y);
      ctx.lineTo(b.x + b.w, y);
      const x = b.x + (row % 2 ? b.w * 0.35 : b.w * 0.68);
      ctx.moveTo(x, y);
      ctx.lineTo(x, y + 34);
    }
    ctx.stroke();
    ctx.restore();
    ctx.strokeStyle = rgba(hexOf(theme.blockLine), 0.9);
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.roundRect(b.x, b.y, b.w, b.h, 8);
    ctx.stroke();
  }

  private crate(x: number, y: number, id: number, now: number): void {
    const ctx = this.ctx;
    const sway = Math.sin(now / 700 + id * 1.7) * 0.07;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(sway);
    // Three balloons on strings.
    const balloons: [number, number, string][] = [
      [-20, -88, "#ff6b7a"],
      [2, -100, "#6bc7ff"],
      [22, -86, "#ffd84d"],
    ];
    ctx.strokeStyle = "rgba(255, 250, 235, 0.9)";
    ctx.lineWidth = 1.4;
    for (const [bx, by] of balloons) {
      ctx.beginPath();
      ctx.moveTo(0, -22);
      ctx.quadraticCurveTo(bx * 0.6 + Math.sin(now / 300 + bx) * 3, (by - 22) / 2, bx, by + 17);
      ctx.stroke();
    }
    for (const [bx, by, c] of balloons) {
      const bob = Math.sin(now / 520 + bx * 0.3 + id) * 2.5;
      ctx.fillStyle = c;
      ctx.beginPath();
      ctx.ellipse(bx, by + bob, 13, 16, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(bx - 3, by + bob + 19);
      ctx.lineTo(bx + 3, by + bob + 19);
      ctx.lineTo(bx, by + bob + 15);
      ctx.fill();
      ctx.fillStyle = "rgba(255, 255, 255, 0.55)";
      ctx.beginPath();
      ctx.ellipse(bx - 4, by + bob - 6, 3.5, 5.5, -0.4, 0, Math.PI * 2);
      ctx.fill();
    }
    // The crate.
    ctx.fillStyle = "#c98d4e";
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.roundRect(-22, -22, 44, 44, 6);
    ctx.fill();
    ctx.stroke();
    ctx.strokeStyle = "#8a5a2c";
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.roundRect(-17, -17, 34, 34, 3);
    ctx.moveTo(-15, 15);
    ctx.lineTo(15, -15);
    ctx.stroke();
    ctx.fillStyle = "#fff3d6";
    ctx.strokeStyle = "#6b3f18";
    ctx.lineWidth = 3;
    ctx.font = "800 24px Nunito, system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.strokeText("?", 0, 1);
    ctx.fillText("?", 0, 1);
    ctx.restore();
  }

  // ---------------------------------------------------------------- arrows

  /**
   * An arrow with its tip at (x, y), pointing along `ang`. `fletch` colours its feathers (the
   * archer's colour), and `hide` leaves that much of the front undrawn (buried in what it hit).
   */
  private arrow(x: number, y: number, ang: number, kind: ArrowKind, fletch: string | null, hide: number): void {
    const ctx = this.ctx;
    const L = ARROW_LEN;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(ang);
    const shaft = kind === A_HEAVY ? "#4b4c57" : kind === A_SPLIT ? "#6d4b98" : kind === A_BOUNCE ? "#2f8a55" : "#a8743f";
    const feather = fletch ?? (kind === A_PLAIN ? "#f4efe4" : KIND_COLORS[kind]);
    // Feathers.
    ctx.fillStyle = feather;
    ctx.strokeStyle = "rgba(29, 32, 51, 0.6)";
    ctx.lineWidth = 1;
    for (const sgn of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(-L + 1, 0);
      ctx.lineTo(-L - 3, sgn * 6.5);
      ctx.lineTo(-L + 9, sgn * 5);
      ctx.lineTo(-L + 13, 0);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    // Shaft.
    ctx.strokeStyle = INK;
    ctx.lineCap = "round";
    ctx.lineWidth = kind === A_HEAVY ? 6 : 4.4;
    ctx.beginPath();
    ctx.moveTo(-L, 0);
    ctx.lineTo(-Math.max(hide, 8), 0);
    ctx.stroke();
    ctx.strokeStyle = shaft;
    ctx.lineWidth = kind === A_HEAVY ? 4 : 2.6;
    ctx.stroke();
    if (kind === A_BOUNCE) {
      ctx.strokeStyle = "#c9ffd9";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(-L + 20, 0);
      ctx.lineTo(-L + 22, 0);
      ctx.moveTo(-L + 27, 0);
      ctx.lineTo(-L + 29, 0);
      ctx.stroke();
    }
    // Head (unless it's buried).
    if (hide <= 0) {
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = INK;
      if (kind === A_HEAVY) {
        ctx.fillStyle = "#3b3f4a";
        ctx.beginPath();
        ctx.roundRect(-14, -7, 14, 14, 3);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = "#8a8f9e";
        ctx.fillRect(-12, -5, 10, 2.5);
      } else if (kind === A_SPLIT) {
        ctx.strokeStyle = "#efe3ff";
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.moveTo(-9, 0);
        ctx.lineTo(-1, -5.5);
        ctx.moveTo(-9, 0);
        ctx.lineTo(1, 0);
        ctx.moveTo(-9, 0);
        ctx.lineTo(-1, 5.5);
        ctx.stroke();
      } else if (kind === A_BOUNCE) {
        ctx.fillStyle = "#6fe39a";
        ctx.beginPath();
        ctx.arc(-5, 0, 5.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = "rgba(255, 255, 255, 0.7)";
        ctx.beginPath();
        ctx.arc(-6.5, -2, 1.8, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillStyle = "#dfe4ea";
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(-11, -4.8);
        ctx.lineTo(-8.5, 0);
        ctx.lineTo(-11, 4.8);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  // ---------------------------------------------------------------- archers

  /** Your arms follow the pointer at once: the pose the room will give them, worked out here. */
  private aimPose(p: number[], aim: MyAim): void {
    const dx = Math.cos(aim.angle);
    const dy = Math.sin(aim.angle);
    const f = dx >= 0 ? 1 : -1;
    const q = Math.min(1, aim.ticks / DRAW_FULL_TICKS);
    const sx = p[NECK * 2];
    const sy = p[NECK * 2 + 1];
    p[HAND_F * 2] = sx + dx * BOW_REACH;
    p[HAND_F * 2 + 1] = sy + dy * BOW_REACH;
    const back = BOW_REACH - 8 - 24 * q;
    p[HAND_B * 2] = sx + dx * back;
    p[HAND_B * 2 + 1] = sy + dy * back;
    bend(p, NECK, HAND_F, ELBOW_F, 19, -f);
    bend(p, NECK, HAND_B, ELBOW_B, 19, -f);
  }

  private archer(
    scene: Scene,
    slot: number,
    a: ArcherFrame,
    p: number[],
    seat: SeatLook | undefined,
    aim: MyAim | null,
    now: number,
    dt: number,
  ): void {
    const ctx = this.ctx;
    const color = seat?.color ?? "#cccccc";
    const out = a.s === ST_OUT;
    const loose = a.s === ST_DOWN || out;
    const P = (i: number) => [p[i * 2], p[i * 2 + 1]] as const;
    const f = aim ? (Math.cos(aim.angle) >= 0 ? 1 : -1) : a.f >= 0 ? 1 : -1;
    const [hx, hy] = P(HEAD);
    const [nx, ny] = P(NECK);
    const [ix, iy] = P(HIP);
    const limb = (pts: number[], w: number, c: string) => {
      ctx.beginPath();
      ctx.moveTo(p[pts[0] * 2], p[pts[0] * 2 + 1]);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(p[pts[i] * 2], p[pts[i] * 2 + 1]);
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.strokeStyle = INK;
      ctx.lineWidth = w + 4;
      ctx.stroke();
      ctx.strokeStyle = c;
      ctx.lineWidth = w;
      ctx.stroke();
    };
    const boot = (knee: number, foot: number, c: string) => {
      const [kx, ky] = P(knee);
      const [fx, fy] = P(foot);
      const len = Math.hypot(fx - kx, fy - ky) || 1;
      // Along the shin's normal, on the facing side.
      let bx = -(fy - ky) / len;
      let by = (fx - kx) / len;
      if (bx * f < 0) ((bx = -bx), (by = -by));
      ctx.lineCap = "round";
      ctx.strokeStyle = INK;
      ctx.lineWidth = 15;
      ctx.beginPath();
      ctx.moveTo(fx, fy);
      ctx.lineTo(fx + bx * 8, fy + by * 8);
      ctx.stroke();
      ctx.strokeStyle = c;
      ctx.lineWidth = 11;
      ctx.stroke();
    };
    const hand = (i: number) => {
      const [x, y] = P(i);
      ctx.fillStyle = SKIN;
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x, y, 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    };

    const back = shade(color, -0.32);
    const legBack = shade(color, -0.55);
    const legFront = shade(color, -0.45);
    const bootC = "#3a2a33";

    // The quiver on the back, behind everything.
    const tx = ix - nx;
    const ty = iy - ny;
    const tl = Math.hypot(tx, ty) || 1;
    let qx = -ty / tl;
    let qy = tx / tl;
    if (qx * f > 0) ((qx = -qx), (qy = -qy));
    ctx.save();
    ctx.translate(nx + tx * 0.45 + qx * 14, ny + ty * 0.45 + qy * 14);
    ctx.rotate(Math.atan2(ty, tx) + Math.PI / 2 + 0.35 * f);
    ctx.fillStyle = "#f4efe4";
    for (const dx of [-4, 1, 6]) {
      ctx.beginPath();
      ctx.ellipse(dx, -24, 2.6, 6, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = "#8a5428";
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(-8, -19, 16, 36, 5);
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    limb([NECK, ELBOW_B, HAND_B], 10, back);
    hand(HAND_B);
    limb([HIP, KNEE_B, FOOT_B], 12, legBack);
    boot(KNEE_B, FOOT_B, bootC);
    // The torso: a chunky capsule, with the quiver's strap across it.
    limb([NECK, HIP], 24, color);
    ctx.strokeStyle = "#7a4a24";
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.moveTo(nx + qx * 10 + tx * 0.05, ny + qy * 10 + ty * 0.05);
    ctx.lineTo(ix - qx * 10 - tx * 0.1, iy - qy * 10 - ty * 0.1);
    ctx.stroke();
    ctx.fillStyle = shade(color, -0.25);
    ctx.beginPath();
    ctx.arc(ix, iy, 9, 0, Math.PI * 2);
    ctx.fill();
    limb([HIP, KNEE_F, FOOT_F], 13, legFront);
    boot(KNEE_F, FOOT_F, bootC);

    // The head.
    this.head(scene, slot, a, hx, hy, nx, ny, f, color, out, loose, aim, now, dt);

    // The bow, its string and a nocked arrow, then the arm that holds it.
    const drawing = aim ? aim.ticks > 0 : a.dr > 0 && canAim(a.s);
    const q = aim ? Math.min(1, aim.ticks / DRAW_FULL_TICKS) : drawing ? a.dr / 100 : 0;
    const [gx, gy] = P(HAND_F);
    const [ex, ey] = P(ELBOW_F);
    const bowAng = aim ? aim.angle : drawing || (posed(a.s) && a.dr > 0) ? a.an / 1000 : Math.atan2(gy - ey, gx - ex);
    const kind = (aim ? aim.kind : (a.h as ArrowKind)) ?? A_PLAIN;
    this.bow(gx, gy, bowAng, drawing ? P(HAND_B) : null, q, kind, color);
    limb([NECK, ELBOW_F, HAND_F], 11, color);
    hand(HAND_F);

    // Arrows stuck in the body.
    for (const s of scene.body[slot] ?? []) {
      const bone = BONES[s.bone];
      if (!bone) continue;
      const [ax, ay] = P(bone.a);
      const [bx, by] = P(bone.b);
      const ang = Math.atan2(by - ay, bx - ax) + s.ang;
      const dx = Math.cos(ang);
      const dy = Math.sin(ang);
      if (s.bone === 0) {
        // In the head: the tip in a little way from where it went in.
        this.arrow(ax - dx * (HEAD_R - 8), ay - dy * (HEAD_R - 8), ang, s.kind, null, 8);
      } else {
        const x = ax + (bx - ax) * s.u + dx * 3;
        const y = ay + (by - ay) * s.u + dy * 3;
        this.arrow(x, y, ang, s.kind, null, bone.r + 4);
      }
    }
  }

  private bow(
    gx: number,
    gy: number,
    ang: number,
    nock: readonly [number, number] | null,
    q: number,
    kind: ArrowKind,
    color: string,
  ): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.translate(gx, gy);
    ctx.rotate(ang);
    const flex = 8 + 10 * q;
    const t1x = -flex;
    const t1y = -34 + 4 * q;
    const t2y = 34 - 4 * q;
    // The string (to the drawing hand while drawing), under the bow.
    let sx = t1x;
    if (nock) {
      const dx = nock[0] - gx;
      const dy = nock[1] - gy;
      sx = Math.min(t1x, dx * Math.cos(ang) + dy * Math.sin(ang));
    }
    ctx.strokeStyle = "#f6f1e4";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(t1x, t1y);
    ctx.lineTo(sx, 0);
    ctx.lineTo(t1x, t2y);
    ctx.stroke();
    // The nocked arrow, its tail on the string.
    if (nock) this.arrow(sx + ARROW_LEN, 0, 0, kind, null, 0);
    // The bow itself.
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(t1x, t1y);
    ctx.quadraticCurveTo(16, 0, t1x, t2y);
    ctx.strokeStyle = INK;
    ctx.lineWidth = 7.5;
    ctx.stroke();
    ctx.strokeStyle = "#8a5428";
    ctx.lineWidth = 4.5;
    ctx.stroke();
    ctx.strokeStyle = "rgba(255, 214, 160, 0.55)";
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(0, -7, 7, 14, 2.5);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  private head(
    scene: Scene,
    slot: number,
    a: ArcherFrame,
    hx: number,
    hy: number,
    nx: number,
    ny: number,
    f: number,
    color: string,
    out: boolean,
    loose: boolean,
    aim: MyAim | null,
    now: number,
    dt: number,
  ): void {
    const ctx = this.ctx;
    let ux = hx - nx;
    let uy = hy - ny;
    const ul = Math.hypot(ux, uy) || 1;
    ux /= ul;
    uy /= ul;
    const rot = Math.atan2(uy, ux) + Math.PI / 2;

    // Googly pupils: a little spring, kicked by how the head moves.
    let eye = this.eyes.get(slot);
    if (!eye) {
      eye = { ox: 0, oy: 0, vx: 0, vy: 0, hx, hy, hvx: 0, hvy: 0, init: false };
      this.eyes.set(slot, eye);
    }
    let tgx = 0;
    let tgy = 2.2;
    if (!loose) {
      const look = aim ? aim.angle : a.dr > 0 ? a.an / 1000 : null;
      if (look !== null) ((tgx = Math.cos(look) * 1.8), (tgy = Math.sin(look) * 1.8));
      else ((tgx = f * 1.3), (tgy = 0.5));
    }
    if (!eye.init || dt <= 0 || dt > 0.2) {
      eye.hx = hx;
      eye.hy = hy;
      eye.hvx = eye.hvy = 0;
      eye.ox = tgx;
      eye.oy = tgy;
      eye.vx = eye.vy = 0;
      eye.init = true;
    } else {
      const hvx = (hx - eye.hx) / dt;
      const hvy = (hy - eye.hy) / dt;
      let ax = (hvx - eye.hvx) / dt;
      let ay = (hvy - eye.hvy) / dt;
      const am = Math.hypot(ax, ay);
      if (am > 30000) ((ax *= 30000 / am), (ay *= 30000 / am));
      eye.hx = hx;
      eye.hy = hy;
      eye.hvx = hvx;
      eye.hvy = hvy;
      eye.vx += (240 * (tgx - eye.ox) - 9 * eye.vx - ax * 0.0035) * dt;
      eye.vy += (240 * (tgy - eye.oy) - 9 * eye.vy - ay * 0.0035) * dt;
      eye.ox += eye.vx * dt;
      eye.oy += eye.vy * dt;
      const m = Math.hypot(eye.ox, eye.oy);
      if (m > 2.8) {
        eye.ox *= 2.8 / m;
        eye.oy *= 2.8 / m;
        eye.vx *= -0.4;
        eye.vy *= -0.4;
      }
    }
    // The pupils' offset in the head's own frame.
    const c = Math.cos(rot);
    const sn = Math.sin(rot);
    const plx = f * (eye.ox * c + eye.oy * sn);
    const ply = -eye.ox * sn + eye.oy * c;

    ctx.save();
    ctx.translate(hx, hy);
    ctx.rotate(rot);
    ctx.scale(f, 1);
    // Face.
    ctx.fillStyle = SKIN;
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(0, 0, HEAD_R + 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    // A woolly cap with a bobble.
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(0, -3, HEAD_R + 3, Math.PI, Math.PI * 2);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = shade(color, -0.22);
    ctx.beginPath();
    ctx.roundRect(-HEAD_R - 4, -7, 2 * HEAD_R + 8, 6, 3);
    ctx.fill();
    ctx.stroke();
    const bob = Math.sin(now / 240 + slot) * (loose ? 3 : 1);
    ctx.fillStyle = shade(color, 0.55);
    ctx.beginPath();
    ctx.arc(-9 + bob * 0.3, -HEAD_R - 7, 5.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    // Eyes.
    const eyes: [number, number, number][] = [
      [3, 3, 5.2],
      [11, 2.5, 4.3],
    ];
    const hurt = now - (scene.hurtAt[slot] ?? -1e9) < 450;
    for (const [ex, ey, r] of eyes) {
      ctx.fillStyle = "#ffffff";
      ctx.strokeStyle = INK;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(ex, ey, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      if (out) {
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(ex - r * 0.55, ey - r * 0.55);
        ctx.lineTo(ex + r * 0.55, ey + r * 0.55);
        ctx.moveTo(ex + r * 0.55, ey - r * 0.55);
        ctx.lineTo(ex - r * 0.55, ey + r * 0.55);
        ctx.stroke();
      } else {
        ctx.fillStyle = INK;
        ctx.beginPath();
        ctx.arc(ex + plx * (r / 5.2), ey + ply * (r / 5.2), hurt ? r * 0.3 : r * 0.48, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    // A brow while drawing.
    const drawing = aim ? aim.ticks > 0 : a.dr > 0;
    if (drawing && !loose) {
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(7, -2.5);
      ctx.lineTo(15, -0.5);
      ctx.stroke();
    }
    // Mouth.
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2;
    ctx.beginPath();
    if (out) {
      ctx.moveTo(4, 10);
      ctx.quadraticCurveTo(7, 7.5, 9, 10);
      ctx.quadraticCurveTo(11, 12.5, 13, 10);
      ctx.stroke();
      ctx.fillStyle = "#ff8fa0";
      ctx.beginPath();
      ctx.ellipse(10.5, 12, 2.4, 3, 0.2, 0, Math.PI * 2);
      ctx.fill();
    } else if (hurt || loose) {
      ctx.fillStyle = "#6b2a35";
      ctx.ellipse(9, 10, 2.8, 3.4, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else if (drawing) {
      ctx.moveTo(5.5, 10);
      ctx.lineTo(12.5, 9.5);
      ctx.stroke();
    } else {
      ctx.arc(9, 7.5, 4, 0.3, Math.PI - 0.6);
      ctx.stroke();
    }
    ctx.restore();
  }

  // ---------------------------------------------------------------- effects

  private effects(scene: Scene): void {
    const ctx = this.ctx;
    const fx = scene.fx;
    for (const p of fx.parts) {
      const k = p.t / p.life;
      if (p.shape === "puff") {
        ctx.globalAlpha = (1 - k) * 0.85;
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * (0.6 + k), 0, Math.PI * 2);
        ctx.fill();
      } else if (p.shape === "chip") {
        ctx.globalAlpha = 1 - k * k;
        ctx.fillStyle = p.color;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.ang);
        ctx.fillRect(-p.size / 2, -p.size * 0.3, p.size, p.size * 0.6);
        ctx.restore();
      } else {
        ctx.globalAlpha = 1 - k;
        ctx.strokeStyle = p.color;
        ctx.lineWidth = p.size * 0.7;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x - p.vx * 0.035, p.y - p.vy * 0.035);
        ctx.stroke();
      }
    }
    for (const r of fx.rings) {
      const k = r.t / r.life;
      ctx.globalAlpha = 1 - k;
      ctx.strokeStyle = r.color;
      ctx.lineWidth = r.width * (1 - k * 0.5);
      ctx.beginPath();
      ctx.arc(r.x, r.y, r.r0 + (r.r1 - r.r0) * (1 - (1 - k) * (1 - k)), 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  /** Words where things happened, in screen space so they read on a phone. */
  private pops(scene: Scene): void {
    const ctx = this.ctx;
    for (const p of scene.fx.pops) {
      const k = p.t / p.life;
      const at = this.toScreen(p.x + this.shakeX, p.y - p.rise * (1 - (1 - k) * (1 - k)) + this.shakeY);
      const grow = Math.min(1, p.t / 0.12);
      const size = Math.max(14, p.size * this.s * 1.25) * (0.6 + 0.4 * grow) * (k < 0.15 ? 1 + (0.15 - k) * 2 : 1);
      ctx.globalAlpha = k > 0.6 ? (1 - k) / 0.4 : 1;
      ctx.font = `800 ${size.toFixed(1)}px Nunito, system-ui, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.lineJoin = "round";
      ctx.strokeStyle = "rgba(20, 22, 40, 0.85)";
      ctx.lineWidth = Math.max(3, size * 0.16);
      ctx.strokeText(p.text, at.x, at.y);
      ctx.fillStyle = p.color;
      ctx.fillText(p.text, at.x, at.y);
    }
    ctx.globalAlpha = 1;
  }

  // ---------------------------------------------------------------- labels and the aim

  private label(scene: Scene, slot: number, p: number[] | null, look: Look): void {
    const a = scene.archer(slot);
    const seat = look.seats[slot];
    if (!p || !a || !seat || a.s === ST_GONE) return;
    const ctx = this.ctx;
    const top = Math.min(p[HEAD * 2 + 1], p[NECK * 2 + 1], p[HIP * 2 + 1]);
    const cx = (p[HEAD * 2] + p[NECK * 2]) / 2;
    const at = this.toScreen(cx + this.shakeX, top - 44 + this.shakeY);
    const x = Math.min(this.cw - 34, Math.max(34, at.x));
    const y = Math.max(30, at.y);
    const out = a.s === ST_OUT;
    const me = slot === look.me;
    const size = Math.max(11, Math.min(14, 15 * this.s * 1.4));
    ctx.font = `800 ${size}px Nunito, system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    const name = me ? "You" : seat.name;
    const tw = ctx.measureText(name).width;
    ctx.globalAlpha = out ? 0.6 : 1;
    // Name, on a soft pill.
    ctx.fillStyle = "rgba(14, 18, 36, 0.55)";
    ctx.beginPath();
    ctx.roundRect(x - tw / 2 - 7, y - size - 3, tw + 14, size + 7, 8);
    ctx.fill();
    ctx.fillStyle = me ? "#ffffff" : shade(seat.color, 0.45);
    ctx.fillText(name, x, y);
    if (me) {
      ctx.fillStyle = seat.color;
      ctx.beginPath();
      ctx.moveTo(x - 6, y - size - 12);
      ctx.lineTo(x + 6, y - size - 12);
      ctx.lineTo(x, y - size - 5);
      ctx.closePath();
      ctx.fill();
    }
    // Held special arrow, beside the name.
    if (a.h && !out) {
      const ix = x - tw / 2 - 18;
      const iy = y - size / 2 + 1;
      ctx.fillStyle = KIND_COLORS[a.h as ArrowKind] ?? "#ffffff";
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(ix, iy, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = INK;
      ctx.font = `800 10px Nunito, system-ui, sans-serif`;
      ctx.textBaseline = "middle";
      ctx.fillText(a.h === A_HEAVY ? "A" : a.h === A_SPLIT ? "F" : "S", ix, iy + 0.5);
      ctx.textBaseline = "alphabetic";
      ctx.font = `800 ${size}px Nunito, system-ui, sans-serif`;
    }
    // Away.
    if (seat.away) {
      const tag = "away";
      ctx.font = `800 ${size - 2}px Nunito, system-ui, sans-serif`;
      const w = ctx.measureText(tag).width + 10;
      const ax = x + tw / 2 + 6;
      ctx.fillStyle = "rgba(255, 255, 255, 0.85)";
      ctx.beginPath();
      ctx.roundRect(ax, y - size + 1, w, size + 1, 6);
      ctx.fill();
      ctx.fillStyle = INK;
      ctx.textAlign = "left";
      ctx.fillText(tag, ax + 5, y - 1);
      ctx.textAlign = "center";
    }
    // Health, or that they're out.
    const bw = 46;
    if (out) {
      ctx.font = `800 ${size - 2}px Nunito, system-ui, sans-serif`;
      ctx.fillStyle = "#ffb0b8";
      ctx.fillText("out", x, y + size + 3);
    } else {
      const hp = Math.max(0, Math.min(100, a.hp)) / 100;
      ctx.fillStyle = "rgba(14, 18, 36, 0.6)";
      ctx.beginPath();
      ctx.roundRect(x - bw / 2 - 2, y + 5, bw + 4, 8, 4);
      ctx.fill();
      ctx.fillStyle = hp > 0.5 ? "#5fdc8a" : hp > 0.25 ? "#ffcf3f" : "#ff5f6b";
      ctx.beginPath();
      ctx.roundRect(x - bw / 2, y + 7, Math.max(2, bw * hp), 4, 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  private aimUi(aim: MyAim, p: number[]): void {
    const ctx = this.ctx;
    const dx = Math.cos(aim.angle);
    const dy = Math.sin(aim.angle);
    const ready = aim.nock <= 0;
    const charge = aim.ticks > 0 ? chargeAt(aim.ticks) : MIN_POWER;
    const power = Math.max(MIN_POWER, Math.min(aim.power, charge));

    // The drag.
    if (aim.drag) {
      const { x0, y0, x1, y1 } = aim.drag;
      ctx.strokeStyle = "rgba(255, 255, 255, 0.55)";
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 6]);
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(x0, y0, 7, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = "rgba(255, 255, 255, 0.8)";
      ctx.beginPath();
      ctx.arc(x1, y1, 4, 0, Math.PI * 2);
      ctx.fill();
    }

    // The arc preview: the first part of the flight at the power the shot would have now.
    const lx = p[NECK * 2] + dx * BOW_REACH;
    const ly = p[NECK * 2 + 1] + dy * BOW_REACH;
    const v = speedOf(power, aim.kind);
    const live = ready && aim.ticks >= DRAW_MIN_TICKS;
    for (let i = 1; i <= 11; i++) {
      const t = i * 0.041;
      const w = arcAt(lx, ly, dx * v, dy * v, t);
      const at = this.toScreen(w.x + this.shakeX, w.y + this.shakeY);
      const r = Math.max(1.6, 4.2 - i * 0.22);
      ctx.globalAlpha = 1 - i / 14;
      ctx.beginPath();
      ctx.arc(at.x, at.y, r, 0, Math.PI * 2);
      if (live) {
        ctx.fillStyle = "#ffffff";
        ctx.fill();
        ctx.strokeStyle = "rgba(20, 22, 40, 0.5)";
        ctx.lineWidth = 1;
        ctx.stroke();
      } else {
        ctx.strokeStyle = "rgba(255, 255, 255, 0.8)";
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;

    // The charge ring by the bow.
    const g = this.toScreen(p[HAND_F * 2] + this.shakeX, p[HAND_F * 2 + 1] + this.shakeY);
    const R = Math.max(22, 40 * this.s);
    const start = -Math.PI / 2;
    ctx.lineCap = "round";
    ctx.strokeStyle = "rgba(14, 18, 36, 0.45)";
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.arc(g.x, g.y, R, 0, Math.PI * 2);
    ctx.stroke();
    let note = "";
    if (!ready) {
      ctx.strokeStyle = "rgba(255, 255, 255, 0.55)";
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(g.x, g.y, R, start, start + Math.PI * 2 * (1 - aim.nock));
      ctx.stroke();
      note = "nocking…";
    } else if (aim.ticks < DRAW_MIN_TICKS) {
      ctx.strokeStyle = "rgba(255, 255, 255, 0.8)";
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(g.x, g.y, R, start, start + Math.PI * 2 * MIN_POWER * (aim.ticks / DRAW_MIN_TICKS));
      ctx.stroke();
    } else {
      const full = charge >= 0.999;
      ctx.strokeStyle = full ? "#5fdc8a" : "#ffc25e";
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(g.x, g.y, R, start, start + Math.PI * 2 * charge);
      ctx.stroke();
      note = `${Math.round(power * 100)}%`;
    }
    // Where the drag asks the power to be.
    const pa = start + Math.PI * 2 * Math.max(MIN_POWER, aim.power);
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(g.x + Math.cos(pa) * (R - 7), g.y + Math.sin(pa) * (R - 7));
    ctx.lineTo(g.x + Math.cos(pa) * (R + 7), g.y + Math.sin(pa) * (R + 7));
    ctx.stroke();
    if (note) {
      ctx.font = `800 12px Nunito, system-ui, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.lineWidth = 3;
      ctx.strokeStyle = "rgba(14, 18, 36, 0.8)";
      const ny = g.y + R + 14;
      ctx.strokeText(note, g.x, ny);
      ctx.fillStyle = "#ffffff";
      ctx.fillText(note, g.x, ny);
    }
    ctx.lineCap = "butt";
  }
}

function hexOf(c: string): string {
  return c.startsWith("#") ? c : "#000000";
}
