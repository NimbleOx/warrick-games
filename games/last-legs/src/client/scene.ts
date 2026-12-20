/**
 * The world behind and around the runners: a warm sky with soft clouds and a sun, a far headland
 * with its lighthouse and a hazy funfair on a far pier (each layer moving slower than the course),
 * the sea, and the course itself drawn from its pieces by their `look` (never by section): the pier
 * deck on its pilings, blocks, lifts, belts, pads, walls, sweepers, hammers, seesaws, the ball
 * bowlers and their balls, checkpoint flags, the start, the finish arch and the section signs.
 *
 * Everything is drawn in code, in world units, under a transform the view gives. Only what's on
 * screen is drawn, and nothing is allocated per frame: gradients and text widths are made once.
 */

import { MAX_RUNNERS, TICK_HZ } from "../shared/constants";
import {
  GRID_GAP,
  ballAge,
  ballAt,
  barAngle,
  boxAt,
  newestBall,
  type Bar,
  type Box,
  type Course,
  type Vec,
} from "../shared/course";
import { R } from "../shared/sim";

const TAU = Math.PI * 2;

// The palette: weathered pier wood, fairground paint, a bright day.
export const CORAL = "#ff6b5b";
const CORAL_D = "#d84a3f";
export const SUN = "#ffc93c";
const SUN_D = "#dfa21c";
export const CREAM = "#fff3dc";
export const INK = "#3b2b3a";
const PLANK = "#e8cb9c";
const PLANK_D = "#d6b27c";
const FASCIA = "#b98a5c";
const FASCIA_D = "#8f6642";
const PILE = "#8a6444";
const PILE_D = "#654630";
const BRACE = "#7a5638";
const METAL = "#6d7b8c";
const METAL_D = "#4b5766";
const BELT = "#3d3646";

/** The horizon in the far layers' units, and those layers' speeds against the course's. */
const HORIZON = -170;
const F_SKY = 0.2;
const F_SUN = 0.02;
const F_CLOUD = 0.06;
const F_FAIR = 0.45;
const FAIR_BASE = -60;

/** What the view tells the scene about the camera. */
export interface Cam {
  /** The world point at the anchor, CSS pixels per unit, and the canvas in CSS pixels. */
  x: number;
  y: number;
  s: number;
  W: number;
  H: number;
  /** The anchor's height on screen (CSS pixels): the camera's point is at (W / 2, ay). */
  ay: number;
  dpr: number;
  /** What's on screen, in world units. */
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

const V: Vec = { x: 0, y: 0 };

/** Clouds: x in a 2400-wide band, y, size. */
const CLOUDS = [
  [120, -300, 1],
  [620, -250, 0.7],
  [980, -340, 1.25],
  [1500, -270, 0.85],
  [1900, -320, 0.65],
  [300, -560, 1.1],
  [1200, -700, 0.9],
  [2100, -520, 1.2],
  [800, -880, 1],
];
const CLOUD_BAND = 2400;

/** The headland's outline over the horizon, in a 3200-wide band. */
const HEAD_BAND = 3200;
const HEADLAND = [
  [500, 0],
  [620, -18],
  [760, -40],
  [900, -52],
  [1050, -78],
  [1200, -92],
  [1340, -98],
  [1480, -110],
  [1600, -116],
  [1690, -112],
  [1700, -60],
  [1712, -30],
  [1730, 0],
];
const RIDGE = [
  [300, 0],
  [460, -26],
  [640, -60],
  [820, -70],
  [1000, -66],
  [1180, -50],
  [1300, -30],
  [1420, 0],
];
const FAIR_BAND = 2600;
/** The far funfair's tents: x in its band, width, height. */
const TENTS = [
  [1480, 120, 90],
  [1660, 90, 70],
  [2150, 140, 100],
];
const CARS = ["#eab0a6", "#ecd59e", "#b9d9d2", "#d2c0e4"];

export class Scene {
  private course: Course | null = null;
  private readonly sky: CanvasGradient;
  private readonly farSea: CanvasGradient;
  private readonly glow: CanvasGradient;
  private readonly nearSea: CanvasGradient;
  private readonly underTint: CanvasGradient;
  private signW: number[] = [];
  /** Each pad's squash spring (by index into `pads`), and each checkpoint flag's height (0–1). */
  private pads: Box[] = [];
  private padSq = new Float32Array(0);
  private padV = new Float32Array(0);
  private flags = new Float32Array(0);
  /** The colour a flag goes up in. */
  flagColor = CORAL;
  /** How far along the focus runner's checkpoints are (−1: none raised). */
  flagUpTo = 0;

  constructor(private readonly ctx: CanvasRenderingContext2D) {
    const sky = ctx.createLinearGradient(0, -1300, 0, HORIZON);
    sky.addColorStop(0, "#5fb4e8");
    sky.addColorStop(0.45, "#93cff0");
    sky.addColorStop(0.8, "#d4ecf0");
    sky.addColorStop(0.93, "#ffe9cc");
    sky.addColorStop(1, "#ffdcb0");
    this.sky = sky;
    const sea = ctx.createLinearGradient(0, HORIZON, 0, HORIZON + 700);
    sea.addColorStop(0, "#9fdcd3");
    sea.addColorStop(0.04, "#7fcdc8");
    sea.addColorStop(0.35, "#49b1b5");
    sea.addColorStop(1, "#227f91");
    this.farSea = sea;
    const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, 150);
    glow.addColorStop(0, "rgba(255, 246, 214, 0.95)");
    glow.addColorStop(0.22, "rgba(255, 240, 200, 0.85)");
    glow.addColorStop(0.27, "rgba(255, 228, 170, 0.35)");
    glow.addColorStop(1, "rgba(255, 220, 160, 0)");
    this.glow = glow;
    const near = ctx.createLinearGradient(0, 0, 0, 320);
    near.addColorStop(0, "rgba(86, 200, 196, 0.86)");
    near.addColorStop(0.25, "rgba(48, 160, 170, 0.92)");
    near.addColorStop(1, "rgba(24, 104, 128, 0.97)");
    this.nearSea = near;
    const tint = ctx.createLinearGradient(0, 40, 0, 400);
    tint.addColorStop(0, "rgba(40, 90, 110, 0)");
    tint.addColorStop(1, "rgba(30, 100, 120, 0.4)");
    this.underTint = tint;
  }

  setCourse(course: Course): void {
    this.course = course;
    this.signW = course.sections.map(() => 0);
    this.pads = course.boxes.filter((b) => b.look === "pad");
    this.padSq = new Float32Array(this.pads.length);
    this.padV = new Float32Array(this.pads.length);
    this.flags = new Float32Array(course.checkpoints.length);
    this.flagUpTo = 0;
  }

  clear(): void {
    this.padSq.fill(0);
    this.padV.fill(0);
  }

  /** A runner bounced off a pad at (x, y): squash the pad it's on. */
  bounce(x: number, y: number): void {
    for (let i = 0; i < this.pads.length; i++) {
      const b = this.pads[i];
      if (x >= b.x - R && x <= b.x + b.w + R && Math.abs(y + R - b.y) < 30) {
        this.padV[i] += 260;
        return;
      }
    }
  }

  /** Raises each flag the focus runner has reached; springs the pads back. */
  step(dt: number): void {
    for (let i = 0; i < this.flags.length; i++) {
      const want = i <= this.flagUpTo ? 1 : 0;
      this.flags[i] += (want - this.flags[i]) * Math.min(1, dt * 3.2);
    }
    for (let i = 0; i < this.pads.length; i++) {
      this.padV[i] += (-380 * this.padSq[i] - 9 * this.padV[i]) * dt;
      this.padSq[i] = Math.max(-6, Math.min(11, this.padSq[i] + this.padV[i] * dt));
    }
  }

  // -------------------------------------------------------------------------------------------
  // The far layers.

  private layer(cam: Cam, f: number): void {
    const k = cam.s * cam.dpr;
    this.ctx.setTransform(k, 0, 0, k, (cam.W / 2 - cam.x * f * cam.s) * cam.dpr, (cam.ay - cam.y * f * cam.s) * cam.dpr);
  }

  /** The sky, sun, clouds, the sea to the horizon, the headland and the far funfair. */
  backdrop(cam: Cam, now: number): void {
    const ctx = this.ctx;
    const hw = cam.W / 2 / cam.s;
    const top = -cam.ay / cam.s;
    const bottom = (cam.H - cam.ay) / cam.s;

    // Sky and sea.
    this.layer(cam, F_SKY);
    let lx = cam.x * F_SKY;
    let ly = cam.y * F_SKY;
    ctx.fillStyle = this.sky;
    if (ly + top < HORIZON) ctx.fillRect(lx - hw - 2, ly + top - 2, hw * 2 + 4, HORIZON - (ly + top) + 2);
    ctx.fillStyle = this.farSea;
    if (ly + bottom > HORIZON) ctx.fillRect(lx - hw - 2, HORIZON, hw * 2 + 4, ly + bottom - HORIZON + 2);

    // The sun.
    this.layer(cam, F_SUN);
    ctx.translate(230, -300 + HORIZON + 170);
    ctx.fillStyle = this.glow;
    ctx.fillRect(-150, -150, 300, 300);

    // Clouds drifting by.
    this.layer(cam, F_CLOUD);
    lx = cam.x * F_CLOUD;
    ly = cam.y * F_CLOUD;
    const drift = (now * 0.004) % CLOUD_BAND;
    for (const [cx, cy, sz] of CLOUDS) {
      if (cy + 40 * sz < ly + top || cy - 60 * sz > ly + bottom) continue;
      let x = cx + drift;
      x -= Math.floor((x - (lx - hw - 160)) / CLOUD_BAND) * CLOUD_BAND;
      for (; x < lx + hw + 160; x += CLOUD_BAND) this.cloud(x, cy, sz);
    }

    // The headland, with a lighthouse on its cliff.
    this.layer(cam, F_SKY);
    lx = cam.x * F_SKY;
    let x = lx - hw - 1800;
    x -= ((x % HEAD_BAND) + HEAD_BAND) % HEAD_BAND;
    for (; x < lx + hw + 200; x += HEAD_BAND) this.headland(x);

    // A hazy funfair on a far pier.
    this.layer(cam, F_FAIR);
    lx = cam.x * F_FAIR;
    ly = cam.y * F_FAIR;
    if (FAIR_BASE - 260 < ly + bottom) {
      ctx.fillStyle = "#c7d3df";
      ctx.fillRect(lx - hw - 2, FAIR_BASE - 4, hw * 2 + 4, 7);
      ctx.fillStyle = "#b4c4d2";
      const p0 = Math.floor((lx - hw) / 46) * 46;
      for (let px = p0; px < lx + hw + 46; px += 46) ctx.fillRect(px, FAIR_BASE + 3, 3, 34);
      x = lx - hw - 1400;
      x -= ((x % FAIR_BAND) + FAIR_BAND) % FAIR_BAND;
      for (; x < lx + hw + 300; x += FAIR_BAND) this.fair(x, now);
    }
  }

  private cloud(x: number, y: number, s: number): void {
    const ctx = this.ctx;
    ctx.fillStyle = "rgba(255, 255, 255, 0.92)";
    ctx.beginPath();
    ctx.ellipse(x, y, 70 * s, 22 * s, 0, 0, TAU);
    ctx.moveTo(x + 10 * s + 34 * s, y - 14 * s);
    ctx.arc(x + 10 * s, y - 14 * s, 34 * s, 0, TAU);
    ctx.moveTo(x - 28 * s + 24 * s, y - 8 * s);
    ctx.arc(x - 28 * s, y - 8 * s, 24 * s, 0, TAU);
    ctx.moveTo(x + 44 * s + 20 * s, y - 4 * s);
    ctx.arc(x + 44 * s, y - 4 * s, 20 * s, 0, TAU);
    ctx.fill();
    ctx.fillStyle = "rgba(214, 228, 240, 0.55)";
    ctx.beginPath();
    ctx.ellipse(x + 4 * s, y + 9 * s, 60 * s, 9 * s, 0, 0, TAU);
    ctx.fill();
  }

  private headland(x: number): void {
    const ctx = this.ctx;
    const y = HORIZON;
    ctx.fillStyle = "#a9c9c0";
    ctx.beginPath();
    ctx.moveTo(x + RIDGE[0][0], y);
    for (const [px, py] of RIDGE) ctx.lineTo(x + px, y + py);
    ctx.fill();
    ctx.fillStyle = "#8fb8a3";
    ctx.beginPath();
    ctx.moveTo(x + HEADLAND[0][0], y);
    for (let i = 1; i < HEADLAND.length; i++) {
      const [px, py] = HEADLAND[i];
      const [qx, qy] = HEADLAND[i - 1];
      ctx.quadraticCurveTo(x + qx, y + qy, x + (px + qx) / 2, y + (py + qy) / 2);
    }
    ctx.lineTo(x + 1730, y);
    ctx.fill();
    // The cliff's face.
    ctx.fillStyle = "#c9bfa8";
    ctx.beginPath();
    ctx.moveTo(x + 1688, y - 108);
    ctx.lineTo(x + 1702, y - 58);
    ctx.lineTo(x + 1714, y - 28);
    ctx.lineTo(x + 1732, y);
    ctx.lineTo(x + 1676, y);
    ctx.lineTo(x + 1672, y - 60);
    ctx.fill();
    // The lighthouse.
    const lx = x + 1640;
    const ly = y - 114;
    ctx.fillStyle = "#f7f1e6";
    ctx.beginPath();
    ctx.moveTo(lx - 9, ly);
    ctx.lineTo(lx - 6, ly - 52);
    ctx.lineTo(lx + 6, ly - 52);
    ctx.lineTo(lx + 9, ly);
    ctx.fill();
    ctx.fillStyle = "#e98a80";
    ctx.fillRect(lx - 8.4, ly - 14, 16.8, 7);
    ctx.fillRect(lx - 7.4, ly - 34, 14.8, 7);
    ctx.fillStyle = "#fff4c4";
    ctx.fillRect(lx - 5, ly - 60, 10, 8);
    ctx.fillStyle = "#e98a80";
    ctx.beginPath();
    ctx.moveTo(lx - 7, ly - 60);
    ctx.lineTo(lx, ly - 68);
    ctx.lineTo(lx + 7, ly - 60);
    ctx.fill();
  }

  private fair(x: number, now: number): void {
    const ctx = this.ctx;
    const b = FAIR_BASE - 4;
    const haze = "#b9c8d8";
    const hazeD = "#a7b8cb";
    // A big wheel, turning slowly.
    const wx = x + 420;
    const wy = b - 150;
    ctx.strokeStyle = hazeD;
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(wx - 60, b);
    ctx.lineTo(wx, wy);
    ctx.lineTo(wx + 60, b);
    ctx.stroke();
    ctx.lineWidth = 4;
    ctx.strokeStyle = haze;
    ctx.beginPath();
    ctx.arc(wx, wy, 122, 0, TAU);
    ctx.stroke();
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(wx, wy, 104, 0, TAU);
    const turn = now * 0.00008;
    for (let i = 0; i < 12; i++) {
      const t = turn + (i * TAU) / 12;
      ctx.moveTo(wx, wy);
      ctx.lineTo(wx + Math.cos(t) * 122, wy + Math.sin(t) * 122);
    }
    ctx.stroke();
    for (let i = 0; i < 12; i++) {
      const t = turn + (i * TAU) / 12;
      ctx.fillStyle = CARS[i % 4];
      ctx.beginPath();
      ctx.arc(wx + Math.cos(t) * 122, wy + Math.sin(t) * 122 + 9, 8, 0, TAU);
      ctx.fill();
    }
    ctx.fillStyle = hazeD;
    ctx.beginPath();
    ctx.arc(wx, wy, 9, 0, TAU);
    ctx.fill();

    // A helter-skelter.
    const hx = x + 1080;
    ctx.fillStyle = "#d6dde6";
    ctx.fillRect(hx - 22, b - 200, 44, 200);
    ctx.fillStyle = "#eab0a6";
    for (let i = 0; i < 6; i++) {
      const y0 = b - 24 - i * 32;
      ctx.beginPath();
      ctx.moveTo(hx - 34, y0 + 10);
      ctx.lineTo(hx + 34, y0 - 8);
      ctx.lineTo(hx + 34, y0);
      ctx.lineTo(hx - 34, y0 + 18);
      ctx.fill();
    }
    ctx.fillStyle = "#e9a296";
    ctx.beginPath();
    ctx.moveTo(hx - 30, b - 200);
    ctx.lineTo(hx, b - 250);
    ctx.lineTo(hx + 30, b - 200);
    ctx.fill();

    // Striped tents.
    for (const [tx, tw, th] of TENTS) {
      const cx = x + tx;
      ctx.fillStyle = "#e3e6ec";
      ctx.fillRect(cx - tw / 2, b - th * 0.45, tw, th * 0.45);
      const n = 6;
      for (let i = 0; i < n; i++) {
        ctx.fillStyle = i % 2 ? "#f1ead9" : "#eab0a6";
        ctx.beginPath();
        ctx.moveTo(cx, b - th);
        ctx.lineTo(cx - tw / 2 - 6 + ((tw + 12) * i) / n, b - th * 0.45);
        ctx.lineTo(cx - tw / 2 - 6 + ((tw + 12) * (i + 1)) / n, b - th * 0.45);
        ctx.fill();
      }
      ctx.fillStyle = "#e9a296";
      ctx.fillRect(cx - 1, b - th - 18, 2, 18);
      ctx.beginPath();
      ctx.moveTo(cx + 1, b - th - 18);
      ctx.lineTo(cx + 14, b - th - 13);
      ctx.lineTo(cx + 1, b - th - 8);
      ctx.fill();
    }
    // Bunting from the wheel to the tower.
    ctx.strokeStyle = hazeD;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(wx + 40, b - 120);
    ctx.quadraticCurveTo((wx + hx) / 2, b - 60, hx - 22, b - 150);
    ctx.stroke();
    for (let i = 1; i < 14; i++) {
      const t = i / 14;
      const px = (1 - t) * (1 - t) * (wx + 40) + 2 * t * (1 - t) * ((wx + hx) / 2) + t * t * (hx - 22);
      const py = (1 - t) * (1 - t) * (b - 120) + 2 * t * (1 - t) * (b - 60) + t * t * (b - 150);
      ctx.fillStyle = CARS[i % 4];
      ctx.beginPath();
      ctx.moveTo(px - 5, py);
      ctx.lineTo(px + 5, py);
      ctx.lineTo(px, py + 9);
      ctx.fill();
    }
  }

  // -------------------------------------------------------------------------------------------
  // The course. All of it is drawn under the world transform, which the view has set.

  /** The deck's top under `x` (for things that stand on it), or 0. */
  private deckTop(x: number): number {
    const c = this.course!;
    let top = Infinity;
    for (const b of c.boxes) {
      if ((b.look === "deck" || b.look === "belt") && x >= b.x && x <= b.x + b.w && b.y < top) top = b.y;
    }
    return top === Infinity ? 0 : top;
  }

  /** Under the deck: pilings into the sea, braces, lift tracks, posts, the hammers' frames. */
  back(cam: Cam, tick: number): void {
    const ctx = this.ctx;
    const c = this.course!;
    const seaY = c.killY - 18;
    const x0 = cam.x0;
    const x1 = cam.x1;

    // The far sea under the pier is a little darker, deeper down.
    ctx.fillStyle = this.underTint;
    ctx.fillRect(x0, 40, x1 - x0, seaY + 10 - 40);

    for (const b of c.boxes) {
      const lo = Math.min(b.x, b.x + b.mx);
      const hi = Math.max(b.x, b.x + b.mx) + b.w;
      if (hi < x0 - 40 || lo > x1 + 40) continue;
      if (b.look === "lift") this.liftTrack(b, seaY);
      else if (b.look !== "block") this.pilings(b, seaY, x0, x1);
    }
    // Seesaws stand on posts down into the sea.
    for (const s of c.saws) {
      if (s.px + s.half < x0 || s.px - s.half > x1) continue;
      ctx.fillStyle = PILE;
      ctx.fillRect(s.px - 7, s.py + 40, 14, seaY + 30 - s.py - 40);
      ctx.fillStyle = PILE_D;
      ctx.fillRect(s.px + 2, s.py + 40, 5, seaY + 30 - s.py - 40);
    }
    // The hammers' frames, behind everything that swings.
    for (const bar of c.bars) {
      if (bar.look !== "hammer") continue;
      if (bar.px + 200 < x0 || bar.px - 200 > x1) continue;
      this.hammerFrame(bar);
    }
    // Section signs, checkpoint flags, the start and the finish.
    this.signs(x0, x1);
    this.checkpoints(x0, x1, tick);
    this.start(x0, x1, tick);
    this.finishArch(x0, x1);
  }

  private pilings(b: Box, seaY: number, x0: number, x1: number): void {
    const ctx = this.ctx;
    const top = b.look === "pad" ? b.y + 30 : b.look === "wall" ? -4 : b.y + 22;
    const bottom = seaY + 40;
    if (top >= bottom) return;
    const lo = Math.max(b.x, x0 - 20);
    const hi = Math.min(b.x + b.w, x1 + 20);
    if (hi <= lo) return;
    // Braces: a stringer, and crossed struts between the posts.
    const by0 = top + 6;
    const by1 = top + 150;
    ctx.fillStyle = BRACE;
    ctx.fillRect(lo, by1 - 4, hi - lo, 8);
    const step = 96;
    ctx.strokeStyle = BRACE;
    ctx.lineWidth = 5;
    ctx.beginPath();
    let px = Math.max(b.x + 6, Math.floor((lo - b.x) / step) * step + b.x + 6);
    const end = b.x + b.w - 6;
    let prev = px;
    for (; px <= Math.min(end, hi + step); px += step) {
      if (px > prev) {
        ctx.moveTo(prev, by0);
        ctx.lineTo(px, by1);
        ctx.moveTo(px, by0);
        ctx.lineTo(prev, by1);
      }
      prev = px;
    }
    if (end - prev > 30 && end <= hi + step) {
      ctx.moveTo(prev, by0);
      ctx.lineTo(end, by1);
      ctx.moveTo(end, by0);
      ctx.lineTo(prev, by1);
    }
    ctx.stroke();
    // The posts.
    px = Math.max(b.x + 6, Math.floor((lo - b.x) / step) * step + b.x + 6);
    for (; px <= Math.min(end, hi + step); px += step) this.pile(px, top, bottom);
    if (end - (px - step) > 30) this.pile(end, top, bottom);
  }

  private pile(x: number, top: number, bottom: number): void {
    const ctx = this.ctx;
    ctx.fillStyle = PILE;
    ctx.fillRect(x - 6, top, 12, bottom - top);
    ctx.fillStyle = PILE_D;
    ctx.fillRect(x + 2, top, 4, bottom - top);
    ctx.fillStyle = "rgba(255, 235, 200, 0.25)";
    ctx.fillRect(x - 5, top, 2, bottom - top);
  }

  private liftTrack(b: Box, seaY: number): void {
    const ctx = this.ctx;
    if (b.my) {
      // A lift: two rails up from the sea past its top stop, with a cap.
      const topY = Math.min(b.y, b.y + b.my) - 30;
      for (let side = 0; side < 2; side++) {
        const rx = side ? b.x + b.w - 12 : b.x + 12;
        ctx.fillStyle = METAL_D;
        ctx.fillRect(rx - 3, topY, 6, seaY + 30 - topY);
        ctx.fillStyle = METAL;
        ctx.fillRect(rx - 3, topY, 3, seaY + 30 - topY);
      }
      ctx.fillStyle = CORAL;
      ctx.fillRect(b.x + 4, topY - 8, b.w - 8, 9);
    }
    if (b.mx) {
      // A ferry: a rail under its run, on posts.
      const lo = Math.min(b.x, b.x + b.mx);
      const hi = Math.max(b.x, b.x + b.mx) + b.w;
      const ry = b.y + b.h + 34;
      ctx.fillStyle = METAL_D;
      ctx.fillRect(lo + 10, ry, hi - lo - 20, 6);
      for (let x = lo + 40; x < hi - 20; x += 120) {
        ctx.fillStyle = METAL;
        ctx.fillRect(x - 3, ry + 6, 6, seaY + 30 - ry - 6);
      }
    }
  }

  private hammerFrame(bar: Bar): void {
    const ctx = this.ctx;
    const ground = this.deckTop(bar.px);
    const spread = 140;
    ctx.lineCap = "round";
    ctx.strokeStyle = "#c9b69a";
    ctx.lineWidth = 9;
    ctx.beginPath();
    ctx.moveTo(bar.px - spread, ground);
    ctx.lineTo(bar.px, bar.py - 8);
    ctx.lineTo(bar.px + spread, ground);
    ctx.stroke();
    ctx.strokeStyle = "#b09a7c";
    ctx.lineWidth = 4;
    ctx.beginPath();
    const midY = (ground + bar.py) / 2 + 30;
    const t = (midY - ground) / (bar.py - 8 - ground);
    ctx.moveTo(bar.px - spread * (1 - t), midY);
    ctx.lineTo(bar.px + spread * (1 - t), midY);
    ctx.stroke();
    ctx.lineCap = "butt";
  }

  private signs(x0: number, x1: number): void {
    const ctx = this.ctx;
    const c = this.course!;
    ctx.font = "800 20px Nunito, ui-rounded, system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (let i = 0; i < c.sections.length; i++) {
      const s = c.sections[i];
      const sx = s.x0 + 170;
      if (sx + 160 < x0 || sx - 160 > x1) continue;
      if (!this.signW[i]) this.signW[i] = ctx.measureText(s.name).width;
      const w = this.signW[i] + 30;
      const ground = this.deckTop(sx);
      const top = ground - 168;
      ctx.fillStyle = PILE;
      ctx.fillRect(sx - 4, top + 30, 8, ground - top - 30);
      ctx.fillStyle = PILE_D;
      ctx.fillRect(sx + 1, top + 30, 3, ground - top - 30);
      // The board: cream, bordered in coral, with bulbs.
      ctx.fillStyle = CORAL;
      roundRect(ctx, sx - w / 2 - 5, top - 5, w + 10, 44, 12);
      ctx.fill();
      ctx.fillStyle = CREAM;
      roundRect(ctx, sx - w / 2, top, w, 34, 8);
      ctx.fill();
      ctx.fillStyle = SUN;
      for (let bx = sx - w / 2 + 2; bx <= sx + w / 2 - 2; bx += 16) {
        ctx.beginPath();
        ctx.arc(bx, top - 5, 2.6, 0, TAU);
        ctx.arc(bx, top + 39, 2.6, 0, TAU);
        ctx.fill();
      }
      ctx.fillStyle = INK;
      ctx.fillText(s.name, sx, top + 18);
    }
  }

  private checkpoints(x0: number, x1: number, tick: number): void {
    const ctx = this.ctx;
    const c = this.course!;
    for (let i = 1; i < c.checkpoints.length; i++) {
      const cp = c.checkpoints[i];
      const px = cp.x - 40;
      if (px + 60 < x0 || px - 20 > x1) continue;
      const ground = cp.y;
      const h = 100;
      ctx.fillStyle = "#f4ecdf";
      ctx.fillRect(px - 2.5, ground - h, 5, h);
      ctx.fillStyle = "#cdbfa8";
      ctx.fillRect(px + 0.5, ground - h, 2, h);
      ctx.fillStyle = SUN;
      ctx.beginPath();
      ctx.arc(px, ground - h - 3, 5, 0, TAU);
      ctx.fill();
      // The flag: down and furled, or up and flying.
      const up = this.flags[i];
      const fy = ground - 34 - (h - 40) * up;
      const len = 18 + 22 * up;
      const wave = Math.sin(tick * 0.12 + i) * (2 + 3 * up);
      ctx.fillStyle = up > 0.5 ? this.flagColor : "#d9cbb3";
      ctx.beginPath();
      ctx.moveTo(px + 2, fy);
      ctx.quadraticCurveTo(px + len * 0.5, fy - 3 + wave, px + len + 2, fy + 10 + wave * 0.6);
      ctx.quadraticCurveTo(px + len * 0.5, fy + 18 + wave, px + 2, fy + 22);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = "rgba(255, 255, 255, 0.35)";
      ctx.beginPath();
      ctx.moveTo(px + 2, fy + 3);
      ctx.quadraticCurveTo(px + len * 0.45, fy + wave, px + len * 0.8, fy + 8 + wave * 0.6);
      ctx.lineTo(px + 2, fy + 9);
      ctx.fill();
    }
  }

  private start(x0: number, x1: number, tick: number): void {
    const ctx = this.ctx;
    const c = this.course!;
    // Grid marks on the deck.
    const gx0 = c.startX - (MAX_RUNNERS - 1) * GRID_GAP;
    if (c.startX + 160 < x0 || gx0 - 40 > x1) return;
    ctx.fillStyle = "rgba(255, 255, 255, 0.75)";
    for (let i = 0; i < MAX_RUNNERS; i++) ctx.fillRect(c.startX - i * GRID_GAP - 1.5, 1, 3, 4);
    ctx.fillRect(c.startX + 16, 0.5, 4, 5);
    // The start lights: three lamps, lit red one by one through the countdown, then green.
    const lx = c.startX + 90;
    ctx.fillStyle = METAL;
    ctx.fillRect(lx - 4, -150, 8, 150);
    ctx.fillStyle = METAL_D;
    ctx.fillRect(lx, -150, 4, 150);
    ctx.fillStyle = INK;
    roundRect(ctx, lx - 44, -200, 88, 40, 12);
    ctx.fill();
    const go = this.goTick;
    const left = (go - tick) / TICK_HZ;
    for (let i = 0; i < 3; i++) {
      let col = "#5a4a58";
      if (tick >= go) col = "#5ee08a";
      else if (left <= 3 - i) col = "#ff5a4e";
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(lx - 26 + i * 26, -180, 9, 0, TAU);
      ctx.fill();
      ctx.fillStyle = "rgba(255, 255, 255, 0.45)";
      ctx.beginPath();
      ctx.arc(lx - 29 + i * 26, -183, 3, 0, TAU);
      ctx.fill();
    }
  }

  /** The round's go tick, for the start lights. */
  goTick = 0;

  private finishArch(x0: number, x1: number): void {
    const ctx = this.ctx;
    const c = this.course!;
    const fx = c.finishX;
    if (fx + 140 < x0 || fx - 140 > x1) return;
    const ground = this.deckTop(fx);
    const half = 80;
    const top = ground - 250;
    // Two striped posts.
    for (let side = -1; side <= 1; side += 2) {
      const px = fx + side * half;
      ctx.fillStyle = CREAM;
      ctx.fillRect(px - 9, top + 40, 18, ground - top - 40);
      ctx.fillStyle = CORAL;
      for (let y = top + 52; y < ground - 6; y += 34) ctx.fillRect(px - 9, y, 18, 16);
      ctx.fillStyle = "rgba(0, 0, 0, 0.12)";
      ctx.fillRect(px + 3, top + 40, 6, ground - top - 40);
    }
    // The arch, with bulbs along it.
    ctx.strokeStyle = CORAL_D;
    ctx.lineWidth = 26;
    ctx.beginPath();
    ctx.moveTo(fx - half, top + 46);
    ctx.quadraticCurveTo(fx, top - 34, fx + half, top + 46);
    ctx.stroke();
    ctx.strokeStyle = CORAL;
    ctx.lineWidth = 20;
    ctx.stroke();
    ctx.fillStyle = SUN;
    for (let i = 0; i <= 10; i++) {
      const t = i / 10;
      const bx = (1 - t) * (1 - t) * (fx - half) + 2 * t * (1 - t) * fx + t * t * (fx + half);
      const by = (1 - t) * (1 - t) * (top + 46) + 2 * t * (1 - t) * (top - 34) + t * t * (top + 46);
      ctx.beginPath();
      ctx.arc(bx, by, 3.4, 0, TAU);
      ctx.fill();
    }
    // The banner.
    ctx.fillStyle = CREAM;
    roundRect(ctx, fx - 64, top + 18, 128, 36, 10);
    ctx.fill();
    ctx.strokeStyle = CORAL_D;
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.fillStyle = INK;
    ctx.font = "900 22px Nunito, ui-rounded, system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("FINISH", fx, top + 37);
    // A chequered banner hanging behind the line.
    const sq = 9;
    for (let row = 0; row < 3; row++) {
      for (let col = 0; col < 14; col++) {
        ctx.fillStyle = (row + col) % 2 ? "#2d2433" : "#ffffff";
        ctx.fillRect(fx - 63 + col * sq, top + 56 + row * sq, sq, sq);
      }
    }
  }

  /** The sweepers' blades, which turn through slots in the deck (drawn before the deck's face). */
  sweepers(cam: Cam, tick: number): void {
    const c = this.course!;
    for (const bar of c.bars) {
      if (bar.look !== "sweeper") continue;
      const reach = Math.max(Math.abs(bar.from), Math.abs(bar.to)) + bar.r;
      if (bar.px + reach < cam.x0 || bar.px - reach > cam.x1) continue;
      this.sweeper(bar, tick);
    }
  }

  private sweeper(bar: Bar, tick: number): void {
    const ctx = this.ctx;
    const a = barAngle(bar, tick);
    const ground = this.deckTop(bar.px);
    // The stand under the hub.
    ctx.fillStyle = METAL_D;
    ctx.beginPath();
    ctx.moveTo(bar.px - 10, ground + 2);
    ctx.lineTo(bar.px - 5, bar.py);
    ctx.lineTo(bar.px + 5, bar.py);
    ctx.lineTo(bar.px + 10, ground + 2);
    ctx.fill();
    // The blade, striped along its length.
    ctx.save();
    ctx.translate(bar.px, bar.py);
    ctx.rotate(a);
    const from = bar.from;
    const to = bar.to;
    const r = bar.r;
    ctx.fillStyle = CORAL_D;
    roundRect(ctx, from - r, -r - 1.5, to - from + 2 * r, 2 * r + 3, r + 1.5);
    ctx.fill();
    ctx.fillStyle = CREAM;
    roundRect(ctx, from - r + 1.5, -r, to - from + 2 * r - 3, 2 * r, r);
    ctx.fill();
    ctx.fillStyle = CORAL;
    const band = 22;
    for (let x = from + 6; x < to - 4; x += band * 2) {
      ctx.beginPath();
      ctx.moveTo(x, -r);
      ctx.lineTo(x + band, -r);
      ctx.lineTo(x + band - 6, r);
      ctx.lineTo(x - 6, r);
      ctx.fill();
    }
    ctx.fillStyle = "rgba(255, 255, 255, 0.35)";
    ctx.fillRect(from, -r + 2, to - from, 2.5);
    ctx.restore();
    // The hub.
    ctx.fillStyle = SUN_D;
    ctx.beginPath();
    ctx.arc(bar.px, bar.py, 15, 0, TAU);
    ctx.fill();
    ctx.fillStyle = SUN;
    ctx.beginPath();
    ctx.arc(bar.px - 1, bar.py - 1, 12, 0, TAU);
    ctx.fill();
    ctx.fillStyle = INK;
    ctx.beginPath();
    ctx.arc(bar.px, bar.py, 3.5, 0, TAU);
    ctx.fill();
  }

  /** Every box's face: the deck, blocks, lifts, belts, pads and walls. */
  faces(cam: Cam, tick: number): void {
    const c = this.course!;
    for (const b of c.boxes) {
      const lo = Math.min(b.x, b.x + b.mx);
      const hi = Math.max(b.x, b.x + b.mx) + b.w;
      if (hi < cam.x0 - 20 || lo > cam.x1 + 20) continue;
      switch (b.look) {
        case "deck":
          this.deck(b, cam);
          break;
        case "belt":
          this.belt(b, cam, tick);
          break;
        case "pad":
          this.pad(b);
          break;
        case "lift":
          this.lift(b, tick);
          break;
        case "wall":
          this.wall(b);
          break;
        default:
          this.block(b, tick);
      }
    }
    // Slots in the deck where the sweepers pass through.
    const ctx = this.ctx;
    ctx.fillStyle = "#4a3428";
    for (const bar of c.bars) {
      if (bar.look !== "sweeper") continue;
      const reach = Math.max(Math.abs(bar.from), Math.abs(bar.to)) + bar.r;
      if (bar.px + reach < cam.x0 || bar.px - reach > cam.x1) continue;
      const g = this.deckTop(bar.px);
      if (bar.py + reach <= g) continue;
      const half = Math.sqrt(Math.max(0, reach * reach - (g - bar.py) * (g - bar.py))) + 2;
      roundRect(this.ctx, bar.px - half, g + 0.5, half * 2, 4, 2);
      ctx.fill();
    }
    // The finish line, chequered across the deck.
    const fx = c.finishX;
    if (fx > cam.x0 - 20 && fx < cam.x1 + 20) {
      const g = this.deckTop(fx);
      for (let row = 0; row < 4; row++) {
        for (let col = 0; col < 3; col++) {
          ctx.fillStyle = (row + col) % 2 ? "#2d2433" : "#ffffff";
          ctx.fillRect(fx - 9 + col * 6, g + row * 6, 6, 6);
        }
      }
    }
  }

  private deck(b: Box, cam: Cam): void {
    const ctx = this.ctx;
    const lo = Math.max(b.x, cam.x0 - 10);
    const hi = Math.min(b.x + b.w, cam.x1 + 10);
    if (hi <= lo) return;
    const y = b.y;
    // The fascia, its board joints, the plank tops, and a shadow under it all.
    ctx.fillStyle = "rgba(40, 30, 30, 0.18)";
    ctx.fillRect(lo, y + 22, hi - lo, 6);
    ctx.fillStyle = FASCIA;
    ctx.fillRect(lo, y + 4, hi - lo, 18);
    ctx.fillStyle = FASCIA_D;
    ctx.fillRect(lo, y + 18, hi - lo, 4);
    ctx.fillStyle = "rgba(255, 230, 190, 0.28)";
    ctx.fillRect(lo, y + 5, hi - lo, 2);
    ctx.fillStyle = FASCIA_D;
    let jx = Math.floor((lo - b.x) / 58) * 58 + b.x + 29;
    for (; jx < hi; jx += 58) if (jx > lo) ctx.fillRect(jx, y + 6, 2, 14);
    // Bolts along the fascia.
    ctx.fillStyle = "#6f4e35";
    jx = Math.floor((lo - b.x) / 58) * 58 + b.x + 14;
    for (; jx < hi; jx += 29) if (jx > lo) ctx.fillRect(jx - 1, y + 11, 2, 2);
    ctx.fillStyle = PLANK;
    ctx.fillRect(lo, y, hi - lo, 5);
    ctx.fillStyle = PLANK_D;
    ctx.fillRect(lo, y + 3.5, hi - lo, 1.5);
    // The ends, where it meets a pit.
    ctx.fillStyle = FASCIA_D;
    if (b.x >= lo) ctx.fillRect(b.x, y, 4, 22);
    if (b.x + b.w <= hi) ctx.fillRect(b.x + b.w - 4, y, 4, 22);
  }

  private belt(b: Box, cam: Cam, tick: number): void {
    const ctx = this.ctx;
    const y = b.y;
    // Beneath: a frame like the deck's.
    const lo = Math.max(b.x, cam.x0 - 10);
    const hi = Math.min(b.x + b.w, cam.x1 + 10);
    ctx.fillStyle = "rgba(40, 30, 30, 0.18)";
    ctx.fillRect(lo, y + 22, hi - lo, 6);
    ctx.fillStyle = SUN;
    ctx.fillRect(lo, y + 10, hi - lo, 12);
    ctx.fillStyle = SUN_D;
    ctx.fillRect(lo, y + 18, hi - lo, 4);
    // Hazard stripes along the frame.
    ctx.fillStyle = INK;
    let sx = Math.floor((lo - b.x) / 24) * 24 + b.x;
    for (; sx < hi; sx += 24) {
      if (sx + 12 < lo) continue;
      ctx.beginPath();
      ctx.moveTo(Math.max(sx, b.x), y + 10);
      ctx.lineTo(Math.min(sx + 8, b.x + b.w), y + 10);
      ctx.lineTo(Math.min(sx + 2, b.x + b.w), y + 18);
      ctx.lineTo(Math.max(sx - 6, b.x), y + 18);
      ctx.fill();
    }
    // The belt itself, round its two rollers.
    ctx.fillStyle = BELT;
    roundRect(ctx, b.x, y, b.w, 11, 5.5);
    ctx.fill();
    // Chevrons riding along it, pointing the way it goes.
    const dir = b.belt >= 0 ? 1 : -1;
    const sp = 30;
    const off = ((((tick / TICK_HZ) * b.belt) % sp) + sp) % sp;
    ctx.strokeStyle = SUN;
    ctx.lineWidth = 2.4;
    ctx.lineCap = "round";
    ctx.beginPath();
    let cx = Math.floor((lo - b.x) / sp) * sp + b.x + off;
    for (; cx < hi; cx += sp) {
      if (cx < b.x + 10 || cx > b.x + b.w - 10) continue;
      ctx.moveTo(cx - 3 * dir, y + 2.5);
      ctx.lineTo(cx + 2 * dir, y + 5.5);
      ctx.lineTo(cx - 3 * dir, y + 8.5);
    }
    ctx.stroke();
    ctx.lineCap = "butt";
    // Rollers, turning.
    const turn = ((tick / TICK_HZ) * b.belt) / 5.5;
    for (let side = 0; side < 2; side++) {
      const rx = side ? b.x + b.w - 5.5 : b.x + 5.5;
      if (rx < cam.x0 - 10 || rx > cam.x1 + 10) continue;
      ctx.fillStyle = METAL;
      ctx.beginPath();
      ctx.arc(rx, y + 5.5, 4.2, 0, TAU);
      ctx.fill();
      ctx.strokeStyle = METAL_D;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(rx - Math.cos(turn) * 4, y + 5.5 - Math.sin(turn) * 4);
      ctx.lineTo(rx + Math.cos(turn) * 4, y + 5.5 + Math.sin(turn) * 4);
      ctx.stroke();
    }
  }

  private pad(b: Box): void {
    const ctx = this.ctx;
    const i = this.pads.indexOf(b);
    const sq = i >= 0 ? this.padSq[i] : 0;
    const y = b.y;
    // A base plate on the pilings, springs, and a striped cushion on top.
    ctx.fillStyle = METAL_D;
    roundRect(ctx, b.x + 2, y + 24, b.w - 4, 8, 3);
    ctx.fill();
    const top = y + 10 + sq * 0.8;
    ctx.strokeStyle = METAL;
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    const n = Math.max(2, Math.round(b.w / 34));
    for (let k = 0; k < n; k++) {
      const sx = b.x + ((k + 0.5) * b.w) / n;
      const z = 5;
      const h = y + 24 - top;
      ctx.moveTo(sx, y + 24);
      for (let j = 1; j <= 5; j++) ctx.lineTo(sx + (j % 2 ? z : -z), y + 24 - (h * j) / 5);
    }
    ctx.stroke();
    const cy = y - sq;
    const ch = top - cy + 2;
    ctx.fillStyle = CORAL_D;
    roundRect(ctx, b.x - 2, cy, b.w + 4, ch, Math.min(8, ch / 2));
    ctx.fill();
    ctx.fillStyle = CORAL;
    roundRect(ctx, b.x - 1, cy, b.w + 2, ch - 3, Math.min(7, ch / 2));
    ctx.fill();
    ctx.fillStyle = CREAM;
    const stripes = Math.max(3, Math.round(b.w / 22));
    for (let k = 1; k < stripes; k += 2) {
      const sx = b.x - 1 + ((b.w + 2) * k) / stripes;
      ctx.fillRect(sx, cy + 1, (b.w + 2) / stripes, ch - 5);
    }
    ctx.fillStyle = "rgba(255, 255, 255, 0.4)";
    ctx.fillRect(b.x + 4, cy + 1.5, b.w - 8, 2);
  }

  private lift(b: Box, tick: number): void {
    const ctx = this.ctx;
    boxAt(b, tick, V);
    const x = V.x;
    const y = V.y;
    ctx.fillStyle = "rgba(40, 30, 30, 0.18)";
    roundRect(ctx, x + 4, y + b.h, b.w - 8, 6, 3);
    ctx.fill();
    ctx.fillStyle = SUN_D;
    roundRect(ctx, x, y, b.w, b.h, 7);
    ctx.fill();
    ctx.fillStyle = SUN;
    roundRect(ctx, x, y, b.w, b.h - 5, 7);
    ctx.fill();
    // Chevrons on its side, and a plank top.
    ctx.fillStyle = CORAL;
    for (let cx = x + 14; cx < x + b.w - 14; cx += 22) {
      ctx.beginPath();
      ctx.moveTo(cx, y + 8);
      ctx.lineTo(cx + 8, y + 8);
      ctx.lineTo(cx + 14, y + 14);
      ctx.lineTo(cx + 8, y + b.h - 6);
      ctx.lineTo(cx, y + b.h - 6);
      ctx.lineTo(cx + 6, y + 14);
      ctx.fill();
    }
    ctx.fillStyle = PLANK;
    roundRect(ctx, x, y, b.w, 5, 2.5);
    ctx.fill();
    // Little lamps underneath.
    ctx.fillStyle = "#fff0b0";
    ctx.beginPath();
    for (let lx = x + 12; lx < x + b.w - 6; lx += 24) {
      ctx.moveTo(lx + 2.2, y + b.h - 2);
      ctx.arc(lx, y + b.h - 2, 2.2, 0, TAU);
    }
    ctx.fill();
  }

  private wall(b: Box): void {
    const ctx = this.ctx;
    // A tall striped booth front, with a rounded cap and bulbs.
    const top = b.y;
    const bottom = 22;
    const n = 6;
    for (let k = 0; k < n; k++) {
      ctx.fillStyle = k % 2 ? CREAM : CORAL;
      ctx.fillRect(b.x + (b.w * k) / n, top + 30, b.w / n + 0.5, bottom - top - 30);
    }
    ctx.fillStyle = "rgba(0, 0, 0, 0.08)";
    ctx.fillRect(b.x + b.w * 0.6, top + 30, b.w * 0.4, bottom - top - 30);
    ctx.fillStyle = SUN_D;
    roundRect(ctx, b.x - 8, top, b.w + 16, 36, 16);
    ctx.fill();
    ctx.fillStyle = SUN;
    roundRect(ctx, b.x - 8, top, b.w + 16, 30, 15);
    ctx.fill();
    ctx.fillStyle = "#fff6d0";
    for (let bx = b.x + 4; bx < b.x + b.w; bx += 18) {
      ctx.beginPath();
      ctx.arc(bx, top + 15, 3.4, 0, TAU);
      ctx.fill();
    }
    ctx.fillStyle = FASCIA_D;
    ctx.fillRect(b.x - 4, bottom - 22, b.w + 8, 22);
    ctx.fillStyle = FASCIA;
    ctx.fillRect(b.x - 4, bottom - 22, b.w + 8, 16);
  }

  private block(b: Box, tick: number): void {
    const ctx = this.ctx;
    boxAt(b, tick, V);
    const x = V.x;
    const y = V.y;
    if (b.period && b.my) {
      // A stamper: a rod down from above to the top of it.
      const rodTop = Math.min(b.y, b.y + b.my) - 700;
      ctx.fillStyle = METAL_D;
      ctx.fillRect(x + b.w / 2 - 7, rodTop, 14, y - rodTop + 4);
      ctx.fillStyle = METAL;
      ctx.fillRect(x + b.w / 2 - 7, rodTop, 6, y - rodTop + 4);
    } else if (!b.period) {
      // Stilts behind, down to the deck below it.
      const ground = this.deckTop(x + b.w / 2);
      if (ground > y + b.h) {
        ctx.fillStyle = METAL_D;
        ctx.fillRect(x + 6, y + b.h, 5, ground - y - b.h);
        ctx.fillRect(x + b.w - 11, y + b.h, 5, ground - y - b.h);
      }
    }
    ctx.fillStyle = CORAL_D;
    roundRect(ctx, x, y, b.w, b.h, 9);
    ctx.fill();
    ctx.fillStyle = CORAL;
    roundRect(ctx, x, y, b.w, b.h - 4, 9);
    ctx.fill();
    ctx.fillStyle = CREAM;
    if (b.h > 120) {
      // Tall: banded all the way down, with a heavy striped foot.
      for (let by = y + 22; by < y + b.h - 40; by += 44) ctx.fillRect(x + 3, by, b.w - 6, 14);
      ctx.fillStyle = SUN_D;
      roundRect(ctx, x - 4, y + b.h - 22, b.w + 8, 22, 6);
      ctx.fill();
      ctx.fillStyle = SUN;
      roundRect(ctx, x - 4, y + b.h - 22, b.w + 8, 17, 6);
      ctx.fill();
      ctx.fillStyle = INK;
      for (let sx = x + 2; sx < x + b.w - 4; sx += 16) {
        ctx.beginPath();
        ctx.moveTo(sx, y + b.h - 20);
        ctx.lineTo(sx + 7, y + b.h - 20);
        ctx.lineTo(sx + 2, y + b.h - 7);
        ctx.lineTo(sx - 5, y + b.h - 7);
        ctx.fill();
      }
      return;
    }
    ctx.fillRect(x + 3, y + b.h * 0.3, b.w - 6, 7);
    ctx.fillRect(x + 3, y + b.h * 0.65, b.w - 6, 7);
    ctx.fillStyle = SUN;
    ctx.beginPath();
    for (let k = 0; k < 4; k++) {
      const rx = k % 2 ? x + b.w - 7 : x + 7;
      const ry = k < 2 ? y + 7 : y + b.h - 10;
      ctx.moveTo(rx + 2.4, ry);
      ctx.arc(rx, ry, 2.4, 0, TAU);
    }
    ctx.fill();
  }

  /** The seesaw planks, at the angles in the frame. */
  saws(cam: Cam, saws: readonly number[]): void {
    const ctx = this.ctx;
    const c = this.course!;
    for (let i = 0; i < c.saws.length; i++) {
      const s = c.saws[i];
      if (s.px + s.half < cam.x0 - 20 || s.px - s.half > cam.x1 + 20) continue;
      const a = saws[i * 2] ?? 0;
      // The fulcrum.
      ctx.fillStyle = SUN_D;
      ctx.beginPath();
      ctx.moveTo(s.px, s.py + s.thick * 0.5);
      ctx.lineTo(s.px - 22, s.py + 44);
      ctx.lineTo(s.px + 22, s.py + 44);
      ctx.fill();
      ctx.fillStyle = SUN;
      ctx.beginPath();
      ctx.moveTo(s.px, s.py + s.thick * 0.5);
      ctx.lineTo(s.px - 22, s.py + 44);
      ctx.lineTo(s.px + 6, s.py + 44);
      ctx.fill();
      // The plank, painted at the ends.
      ctx.save();
      ctx.translate(s.px, s.py);
      ctx.rotate(a);
      ctx.fillStyle = "rgba(40, 30, 30, 0.2)";
      ctx.fillRect(-s.half + 4, s.thick, s.half * 2 - 8, 4);
      ctx.fillStyle = FASCIA;
      roundRect(ctx, -s.half, 0, s.half * 2, s.thick, 4);
      ctx.fill();
      ctx.fillStyle = PLANK;
      ctx.fillRect(-s.half + 2, 0, s.half * 2 - 4, 5);
      ctx.fillStyle = FASCIA_D;
      ctx.fillRect(-s.half + 2, s.thick - 4, s.half * 2 - 4, 3);
      for (let end = -1; end <= 1; end += 2) {
        for (let k = 0; k < 3; k++) {
          ctx.fillStyle = k % 2 ? CREAM : CORAL;
          const x = end < 0 ? -s.half + k * 10 : s.half - (k + 1) * 10;
          ctx.fillRect(x, 5, 10, s.thick - 9);
        }
      }
      ctx.restore();
      ctx.fillStyle = METAL_D;
      ctx.beginPath();
      ctx.arc(s.px, s.py + s.thick * 0.5, 6, 0, TAU);
      ctx.fill();
      ctx.fillStyle = METAL;
      ctx.beginPath();
      ctx.arc(s.px - 1, s.py + s.thick * 0.5 - 1, 3.5, 0, TAU);
      ctx.fill();
    }
  }

  /** Hammers: a rod from the pivot, a striped handle, a mallet head. */
  hammers(cam: Cam, tick: number): void {
    const ctx = this.ctx;
    const c = this.course!;
    for (const bar of c.bars) {
      if (bar.look === "sweeper") continue;
      const reach = Math.max(Math.abs(bar.from), Math.abs(bar.to)) + Math.max(bar.r, bar.head);
      if (bar.px + reach < cam.x0 || bar.px - reach > cam.x1) continue;
      const a = barAngle(bar, tick);
      ctx.save();
      ctx.translate(bar.px, bar.py);
      ctx.rotate(a);
      // The rod down to the solid part.
      ctx.fillStyle = METAL_D;
      ctx.fillRect(0, -2.2, Math.max(0, bar.from) + 2, 4.4);
      ctx.fillStyle = METAL;
      ctx.fillRect(0, -2.2, Math.max(0, bar.from) + 2, 1.8);
      // The handle.
      const h0 = bar.from;
      const h1 = bar.head ? bar.to - bar.head * 0.6 : bar.to;
      ctx.fillStyle = CORAL_D;
      roundRect(ctx, h0 - bar.r, -bar.r, h1 - h0 + 2 * bar.r, 2 * bar.r, bar.r);
      ctx.fill();
      ctx.fillStyle = CREAM;
      for (let x = h0; x < h1 - 6; x += 24) ctx.fillRect(x, -bar.r + 1.5, 10, 2 * bar.r - 3);
      if (bar.head) {
        // The mallet: a drum across the handle, struck with its round faces.
        const hd = bar.head;
        const len = hd * 1.5;
        ctx.fillStyle = CORAL_D;
        roundRect(ctx, bar.to - len / 2, -hd, len, hd * 2, 12);
        ctx.fill();
        ctx.fillStyle = CORAL;
        roundRect(ctx, bar.to - len / 2 + 3, -hd + 6, len - 6, hd * 2 - 12, 8);
        ctx.fill();
        ctx.fillStyle = CREAM;
        roundRect(ctx, bar.to - len / 2 - 2, -hd - 2, len + 4, 9, 4);
        ctx.fill();
        roundRect(ctx, bar.to - len / 2 - 2, hd - 7, len + 4, 9, 4);
        ctx.fill();
        ctx.fillStyle = SUN;
        ctx.fillRect(bar.to - 4, -hd + 8, 8, hd * 2 - 16);
      }
      ctx.restore();
      // The housing at the pivot.
      ctx.fillStyle = INK;
      roundRect(ctx, bar.px - 26, bar.py - 20, 52, 26, 8);
      ctx.fill();
      ctx.fillStyle = SUN;
      ctx.beginPath();
      ctx.arc(bar.px, bar.py, 8, 0, TAU);
      ctx.fill();
      ctx.fillStyle = INK;
      ctx.beginPath();
      ctx.arc(bar.px, bar.py, 2.5, 0, TAU);
      ctx.fill();
    }
  }

  /** The ball bowlers and their balls. */
  cannons(cam: Cam, tick: number): void {
    const ctx = this.ctx;
    const c = this.course!;
    for (const can of c.cannons) {
      const end = can.x + can.vx * (can.life / TICK_HZ);
      if (Math.max(can.x, end) + 60 < cam.x0 || Math.min(can.x, end) - 60 > cam.x1) continue;
      // The bowler: a round hatch on a backplate, behind the runners' lane.
      if (can.x + 40 > cam.x0 && can.x - 40 < cam.x1) {
        const rr = can.r + 4;
        const ground = this.deckTop(can.x);
        if (ground > can.y + rr + 8) {
          ctx.fillStyle = METAL_D;
          ctx.fillRect(can.x - 3, can.y + rr + 6, 6, ground - can.y - rr - 6);
        }
        ctx.fillStyle = CREAM;
        ctx.beginPath();
        ctx.arc(can.x, can.y, rr + 8, 0, TAU);
        ctx.fill();
        ctx.strokeStyle = CORAL_D;
        ctx.lineWidth = 2.5;
        ctx.stroke();
        ctx.fillStyle = CORAL;
        ctx.beginPath();
        ctx.arc(can.x, can.y, rr + 3, 0, TAU);
        ctx.fill();
        ctx.fillStyle = "#2a2230";
        ctx.beginPath();
        ctx.arc(can.x, can.y, rr - 1, 0, TAU);
        ctx.fill();
        // Bulbs round the rim.
        ctx.fillStyle = SUN;
        ctx.beginPath();
        for (let k = 0; k < 8; k++) {
          const t = (k * TAU) / 8;
          const bx = can.x + Math.cos(t) * (rr + 8);
          const by = can.y + Math.sin(t) * (rr + 8);
          ctx.moveTo(bx + 2.2, by);
          ctx.arc(bx, by, 2.2, 0, TAU);
        }
        ctx.fill();
      }
      // The balls, coming out of it.
      for (let i = newestBall(can, tick); i >= 0; i--) {
        const age = ballAge(can, i, tick);
        if (age >= can.life) break;
        if (age < 0) continue;
        ballAt(can, age, V);
        if (V.x + can.r < cam.x0 || V.x - can.r > cam.x1) continue;
        ctx.globalAlpha = Math.min(1, (can.life - age) / 10);
        this.ball(V.x, V.y, can.r, (V.x - can.x) / can.r);
        ctx.globalAlpha = 1;
      }
    }
  }

  private ball(x: number, y: number, r: number, spin: number): void {
    const ctx = this.ctx;
    ctx.fillStyle = "#3b4a6b";
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fill();
    // A cream band round it, turning as it rolls.
    ctx.strokeStyle = CREAM;
    ctx.lineWidth = r * 0.35;
    ctx.beginPath();
    ctx.arc(x, y, r * 0.62, spin, spin + Math.PI * 0.7);
    ctx.stroke();
    ctx.strokeStyle = CORAL;
    ctx.beginPath();
    ctx.arc(x, y, r * 0.62, spin + Math.PI, spin + Math.PI * 1.7);
    ctx.stroke();
    ctx.fillStyle = "rgba(255, 255, 255, 0.45)";
    ctx.beginPath();
    ctx.ellipse(x - r * 0.38, y - r * 0.42, r * 0.28, r * 0.17, -0.6, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = "#232c42";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.stroke();
  }

  /** The near sea's surface, in front of everything under the pier, with gentle waves. */
  sea(cam: Cam, now: number): void {
    const c = this.course!;
    const seaY = c.killY - 18;
    if (seaY - 12 > cam.y1) return;
    const ctx = this.ctx;
    const x0 = cam.x0 - 20;
    const x1 = cam.x1 + 20;
    const t = now * 0.001;
    ctx.save();
    ctx.translate(0, seaY);
    ctx.beginPath();
    const step = 18;
    let x = Math.floor(x0 / step) * step;
    ctx.moveTo(x, wave(x, t));
    for (x += step; x <= x1 + step; x += step) ctx.lineTo(x, wave(x, t));
    const bottom = Math.max(320, cam.y1 - seaY + 10);
    ctx.lineTo(x, bottom);
    ctx.lineTo(Math.floor(x0 / step) * step, bottom);
    ctx.closePath();
    ctx.fillStyle = this.nearSea;
    ctx.fill();
    // Foam along the top, and a lighter crest under it.
    ctx.beginPath();
    x = Math.floor(x0 / step) * step;
    ctx.moveTo(x, wave(x, t));
    for (x += step; x <= x1 + step; x += step) ctx.lineTo(x, wave(x, t));
    ctx.strokeStyle = "rgba(240, 255, 252, 0.75)";
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.translate(0, 9);
    ctx.strokeStyle = "rgba(170, 236, 228, 0.35)";
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.restore();
  }
}

/** The sea's surface at x (time in seconds): a few slow swells. */
export function wave(x: number, t: number): number {
  return Math.sin(x * 0.018 + t * 1.6) * 3.2 + Math.sin(x * 0.047 - t * 2.3) * 1.6;
}

/** A rounded rectangle's path (begun afresh). */
export function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}
