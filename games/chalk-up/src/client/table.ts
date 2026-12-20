/**
 * The table, drawn on a canvas: the room around it, the wooden rails with their sights, the
 * cushions, the pockets and the lit cloth (all drawn once into a cached backdrop for each size),
 * then each frame the balls' shadows, the balls, the guide line and the cue.
 *
 * The view fits the table into its box with room left for the HUD, along the width in
 * landscape; in a tall box (a phone held upright) it turns the table on end, the head (where the
 * break is taken from) at the bottom. `toTable` and `toScreen` map between screen and table, so
 * pointers work the same either way.
 */

import { BALL_R, HEAD_SPOT, HEAD_X, FOOT_SPOT, TABLE_H, TABLE_W } from "../shared/constants";
import type { Balls, Point } from "../shared/types";
import { BallPainter, ballColor, type Orientations } from "./balls";
import { CUSHION_DEPTH, CUSHION_POLYS, NOSES, POCKET_LIST, type Pocket } from "./geometry";

/** From the cushions' noses to the rail's outer edge. */
export const CUSHION_W = CUSHION_DEPTH;
export const RAIL_W = 52;
const OUT = CUSHION_W + RAIL_W;
const MIN_X = -OUT;
const MAX_X = TABLE_W + OUT;
const MIN_Y = -OUT;
const MAX_Y = TABLE_H + OUT;
export const OUTER_W = MAX_X - MIN_X;
export const OUTER_H = MAX_Y - MIN_Y;

const FELT_MID: [number, number, number] = [40, 132, 156];
const FELT_EDGE: [number, number, number] = [20, 82, 102];
const CUSHION: [number, number, number] = [30, 108, 130];

export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface Fit {
  /** Quarter turns: 0, the table along the width; 1, on end with its head at the bottom. */
  rot: 0 | 1;
  /** CSS pixels per table unit. */
  s: number;
  /** The table's outer box, top-left, in CSS pixels. */
  ox: number;
  oy: number;
}

/** A ball dropping into a pocket. */
export interface Sink {
  id: number;
  from: Point;
  pocket: Pocket;
  /** performance.now() when it dropped. */
  at: number;
}

export interface Guide {
  /** The cue ball. */
  from: Point;
  /** Where the cue ball's centre is when it first touches something: the ghost ball. */
  to: Point;
  /** The ball it first meets, or null for a cushion (or nothing). */
  ball: number | null;
  /** The way the object ball leaves, as a unit vector, and the cue ball's way after. */
  objDir: Point | null;
  cueDir: Point | null;
  /** The ball it meets may not be hit first. */
  bad: boolean;
}

export interface Scene {
  balls: Balls;
  orient: Orientations;
  sinks: Sink[];
  /** The cue: its angle (the way the shot goes), how far it's drawn back (table units), how solid. */
  cue: { angle: number; pull: number; alpha: number; at?: Point } | null;
  guide: Guide | null;
  /** Ball in hand: a ring round the cue ball, and on the break the area behind the head string lit. */
  inHand: { kitchen: boolean; ok: boolean } | null;
  /** The spin's contact point, shown as a dot on the cue ball while aiming (−1..1 each way). */
  spin: { x: number; y: number } | null;
}

const PULL_MAX = 110;
export const pullFor = (power: number) => 6 + power * PULL_MAX;

export class TableView {
  readonly ctx: CanvasRenderingContext2D;
  fit: Fit = { rot: 0, s: 1, ox: 0, oy: 0 };
  readonly painter = new BallPainter();
  private bg: HTMLCanvasElement = document.createElement("canvas");
  private dpr = 1;
  private bgKey = "";

  constructor(readonly canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext("2d")!;
    this.painter.setFelt(FELT_MID);
  }

  /**
   * Sizes the canvas to its box (CSS pixels) and fits the table inside, leaving the insets free.
   * `cover`: fill the box instead (the home screen's backdrop).
   */
  layout(w: number, h: number, insets: Insets, opts: { turn: boolean; cover?: boolean; zoom?: number }): void {
    const dpr = Math.min(2.5, window.devicePixelRatio || 1);
    const bw = Math.max(1, Math.round(w * dpr));
    const bh = Math.max(1, Math.round(h * dpr));
    if (this.canvas.width !== bw || this.canvas.height !== bh) {
      this.canvas.width = bw;
      this.canvas.height = bh;
    }
    this.dpr = dpr;
    const aw = Math.max(10, w - insets.left - insets.right);
    const ah = Math.max(10, h - insets.top - insets.bottom);
    const rot: 0 | 1 = opts.turn && ah > aw * 1.05 ? 1 : 0;
    const fw = rot ? OUTER_H : OUTER_W;
    const fh = rot ? OUTER_W : OUTER_H;
    const s = (opts.cover ? Math.max(aw / fw, ah / fh) : Math.min(aw / fw, ah / fh)) * (opts.zoom ?? 1);
    this.fit = {
      rot,
      s,
      ox: insets.left + (aw - fw * s) / 2,
      oy: insets.top + (ah - fh * s) / 2,
    };
    const key = `${bw}x${bh}:${rot}:${s.toFixed(4)}:${this.fit.ox.toFixed(1)}:${this.fit.oy.toFixed(1)}`;
    if (key !== this.bgKey) {
      this.bgKey = key;
      this.paintBackdrop();
    }
  }

  /** The screen box of the table's outer edge, in CSS pixels. */
  outerBox(): { x: number; y: number; w: number; h: number } {
    const f = this.fit;
    return {
      x: f.ox,
      y: f.oy,
      w: (f.rot ? OUTER_H : OUTER_W) * f.s,
      h: (f.rot ? OUTER_W : OUTER_H) * f.s,
    };
  }

  toScreen(p: Point): Point {
    const f = this.fit;
    return f.rot
      ? { x: f.ox + (p.y - MIN_Y) * f.s, y: f.oy + (MAX_X - p.x) * f.s }
      : { x: f.ox + (p.x - MIN_X) * f.s, y: f.oy + (p.y - MIN_Y) * f.s };
  }

  toTable(x: number, y: number): Point {
    const f = this.fit;
    return f.rot
      ? { x: MAX_X - (y - f.oy) / f.s, y: (x - f.ox) / f.s + MIN_Y }
      : { x: (x - f.ox) / f.s + MIN_X, y: (y - f.oy) / f.s + MIN_Y };
  }

  /** Sets the context to draw in table units. */
  private tableSpace(g: CanvasRenderingContext2D): void {
    const f = this.fit;
    const k = f.s * this.dpr;
    if (f.rot) g.setTransform(0, -k, k, 0, (f.ox - MIN_Y * f.s) * this.dpr, (f.oy + MAX_X * f.s) * this.dpr);
    else g.setTransform(k, 0, 0, k, (f.ox - MIN_X * f.s) * this.dpr, (f.oy - MIN_Y * f.s) * this.dpr);
  }

  // ------------------------------------------------------------------ the backdrop

  private paintBackdrop(): void {
    const c = this.bg;
    c.width = this.canvas.width;
    c.height = this.canvas.height;
    const g = c.getContext("2d")!;
    const W = c.width;
    const Hh = c.height;

    // The room: dark slate, a warm pool of lamp light round the table.
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = "#0d1219";
    g.fillRect(0, 0, W, Hh);
    const box = this.outerBox();
    const cx = (box.x + box.w / 2) * this.dpr;
    const cy = (box.y + box.h / 2) * this.dpr;
    const glow = g.createRadialGradient(cx, cy, 0, cx, cy, Math.max(box.w, box.h) * 0.85 * this.dpr);
    glow.addColorStop(0, "rgba(255, 214, 150, 0.16)");
    glow.addColorStop(0.6, "rgba(255, 200, 130, 0.05)");
    glow.addColorStop(1, "rgba(0, 0, 0, 0)");
    g.fillStyle = glow;
    g.fillRect(0, 0, W, Hh);

    this.tableSpace(g);
    const s = this.fit.s * this.dpr;
    const px = 1 / s;

    // The table's shadow on the floor.
    g.save();
    g.shadowColor = "rgba(0, 0, 0, 0.6)";
    g.shadowBlur = 40 * this.fit.s * this.dpr;
    g.shadowOffsetX = 0;
    g.shadowOffsetY = 14 * this.fit.s * this.dpr;
    roundRect(g, MIN_X, MIN_Y, OUTER_W, OUTER_H, 34);
    g.fillStyle = "#3b2416";
    g.fill();
    g.restore();

    this.paintRails(g, px);
    this.paintCloth(g);
    this.paintLiners(g);
    this.paintCushions(g, px);
    this.paintHoles(g, px);
    this.paintMarks(g, px);
  }

  private paintRails(g: CanvasRenderingContext2D, px: number): void {
    // Walnut, darker at the outer edge, with grain running along each rail.
    g.save();
    roundRect(g, MIN_X, MIN_Y, OUTER_W, OUTER_H, 34);
    g.clip();
    const wood = g.createLinearGradient(0, MIN_Y, 0, MAX_Y);
    wood.addColorStop(0, "#7a4a2a");
    wood.addColorStop(0.08, "#8f5a33");
    wood.addColorStop(0.5, "#6e4226");
    wood.addColorStop(0.92, "#8a5631");
    wood.addColorStop(1, "#5c361e");
    g.fillStyle = wood;
    g.fillRect(MIN_X, MIN_Y, OUTER_W, OUTER_H);
    // Grain: long faint streaks, seeded so it looks the same every time.
    let seed = 12345;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    g.lineCap = "round";
    for (let i = 0; i < 140; i++) {
      const horiz = i < 90;
      g.strokeStyle = `rgba(${rnd() < 0.5 ? "40, 20, 8" : "190, 130, 80"}, ${0.05 + rnd() * 0.08})`;
      g.lineWidth = (0.6 + rnd() * 2.2) * px * 2;
      g.beginPath();
      if (horiz) {
        const y = rnd() < 0.5 ? MIN_Y + rnd() * RAIL_W : MAX_Y - rnd() * RAIL_W;
        const x0 = MIN_X + rnd() * OUTER_W * 0.6;
        const len = 120 + rnd() * 500;
        g.moveTo(x0, y);
        g.bezierCurveTo(x0 + len * 0.3, y + (rnd() - 0.5) * 6, x0 + len * 0.6, y + (rnd() - 0.5) * 6, x0 + len, y);
      } else {
        const x = rnd() < 0.5 ? MIN_X + rnd() * RAIL_W : MAX_X - rnd() * RAIL_W;
        const y0 = MIN_Y + rnd() * OUTER_H * 0.5;
        const len = 100 + rnd() * 300;
        g.moveTo(x, y0);
        g.bezierCurveTo(x + (rnd() - 0.5) * 5, y0 + len * 0.3, x + (rnd() - 0.5) * 5, y0 + len * 0.6, x, y0 + len);
      }
      g.stroke();
    }
    g.restore();

    // A bevel: light along the outer top edge, dark at the inner one where it meets the cushion.
    g.save();
    g.lineWidth = 3 * px * 2;
    roundRect(g, MIN_X + 2, MIN_Y + 2, OUTER_W - 4, OUTER_H - 4, 32);
    g.strokeStyle = "rgba(255, 220, 170, 0.22)";
    g.stroke();
    g.lineWidth = 2 * px * 2;
    roundRect(g, MIN_X + 0.5, MIN_Y + 0.5, OUTER_W - 1, OUTER_H - 1, 34);
    g.strokeStyle = "rgba(20, 8, 0, 0.7)";
    g.stroke();
    // The inner lip of the rail.
    const inner = CUSHION_W;
    g.lineWidth = 4;
    g.strokeStyle = "rgba(30, 14, 4, 0.55)";
    g.strokeRect(-inner - 2, -inner - 2, TABLE_W + inner * 2 + 4, TABLE_H + inner * 2 + 4);
    g.restore();

    // Sights: mother-of-pearl diamonds, three between each pair of pockets.
    const mid = CUSHION_W + RAIL_W * 0.5;
    const sight = (x: number, y: number) => {
      g.save();
      g.translate(x, y);
      g.rotate(Math.PI / 4);
      const grd = g.createLinearGradient(-4, -4, 4, 4);
      grd.addColorStop(0, "#fffaf0");
      grd.addColorStop(1, "#c9c2b0");
      g.fillStyle = grd;
      g.fillRect(-3.6, -3.6, 7.2, 7.2);
      g.restore();
    };
    for (const f of [0.125, 0.25, 0.375, 0.625, 0.75, 0.875]) {
      sight(TABLE_W * f, -mid);
      sight(TABLE_W * f, TABLE_H + mid);
    }
    for (const f of [0.25, 0.5, 0.75]) {
      sight(-mid, TABLE_H * f);
      sight(TABLE_W + mid, TABLE_H * f);
    }
  }

  private paintCloth(g: CanvasRenderingContext2D): void {
    // The bed of the table, under the cushions too.
    const pad = CUSHION_W;
    const lamp = g.createRadialGradient(TABLE_W / 2, TABLE_H / 2, 40, TABLE_W / 2, TABLE_H / 2, TABLE_W * 0.62);
    lamp.addColorStop(0, rgb(FELT_MID, 1.06));
    lamp.addColorStop(0.55, rgb(FELT_MID, 0.94));
    lamp.addColorStop(1, rgb(FELT_EDGE));
    g.fillStyle = lamp;
    g.fillRect(-pad, -pad, TABLE_W + pad * 2, TABLE_H + pad * 2);

    // The nap of the cloth: fine noise, drawn in device pixels.
    const tl = this.toScreen({ x: -pad, y: -pad });
    const br = this.toScreen({ x: TABLE_W + pad, y: TABLE_H + pad });
    const x0 = Math.floor(Math.min(tl.x, br.x) * this.dpr);
    const y0 = Math.floor(Math.min(tl.y, br.y) * this.dpr);
    const w = Math.ceil(Math.abs(br.x - tl.x) * this.dpr);
    const h = Math.ceil(Math.abs(br.y - tl.y) * this.dpr);
    if (w > 0 && h > 0 && w * h < 12e6) {
      const img = g.getImageData(x0, y0, w, h);
      const d = img.data;
      let seed = 987654;
      for (let i = 0; i < d.length; i += 4) {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        const n = ((seed >> 8) & 255) / 255 - 0.5;
        const v = n * 9;
        d[i] += v;
        d[i + 1] += v;
        d[i + 2] += v;
      }
      g.putImageData(img, x0, y0);
    }
  }

  private paintCushions(g: CanvasRenderingContext2D, px: number): void {
    // The cushions cast a soft shadow onto the cloth along their noses.
    g.save();
    const sh = 10;
    const edges: [number, number, number, number, number, number, number, number][] = [
      [0, 0, 0, sh, 0, 0, TABLE_W, sh],
      [0, TABLE_H, 0, TABLE_H - sh, 0, TABLE_H - sh, TABLE_W, sh],
      [0, 0, sh, 0, 0, 0, sh, TABLE_H],
      [TABLE_W, 0, TABLE_W - sh, 0, TABLE_W - sh, 0, sh, TABLE_H],
    ];
    for (const [ax, ay, bx, by, rx, ry, rw, rh] of edges) {
      const grd = g.createLinearGradient(ax, ay, bx, by);
      grd.addColorStop(0, "rgba(0, 20, 30, 0.38)");
      grd.addColorStop(1, "rgba(0, 20, 30, 0)");
      g.fillStyle = grd;
      g.fillRect(rx, ry, rw, rh);
    }
    g.restore();

    CUSHION_POLYS.forEach((poly, i) => {
      g.beginPath();
      g.moveTo(poly[0].x, poly[0].y);
      for (let k = 1; k < poly.length; k++) g.lineTo(poly[k].x, poly[k].y);
      g.closePath();
      // Lit from above: the cushion's top face, darker at the back and catching light at the nose.
      const [a, b] = NOSES[i];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      const ox = (b.y - a.y) / len;
      const oy = -(b.x - a.x) / len;
      const grd = g.createLinearGradient(a.x + ox * CUSHION_W, a.y + oy * CUSHION_W, a.x, a.y);
      grd.addColorStop(0, rgb(CUSHION, 0.7));
      grd.addColorStop(0.7, rgb(CUSHION, 0.95));
      grd.addColorStop(1, rgb(CUSHION, 1.18));
      g.fillStyle = grd;
      g.fill();
      g.lineWidth = 1.2 * px * 2;
      g.strokeStyle = "rgba(0, 30, 40, 0.5)";
      g.stroke();
    });
    // The noses catch the light.
    g.save();
    g.lineWidth = 1.6 * px * 2;
    g.strokeStyle = "rgba(190, 240, 250, 0.25)";
    for (const [a, b] of NOSES) {
      g.beginPath();
      g.moveTo(a.x, a.y);
      g.lineTo(b.x, b.y);
      g.stroke();
    }
    g.restore();
  }

  private paintLiners(g: CanvasRenderingContext2D): void {
    // Behind the cushions, where they leave gaps at the pockets: the pockets' dark leather.
    const C = CUSHION_W;
    g.beginPath();
    g.rect(-C, -C, TABLE_W + C * 2, TABLE_H + C * 2);
    g.rect(0, 0, TABLE_W, TABLE_H);
    g.fillStyle = "#160e0a";
    g.fill("evenodd");
    for (const p of POCKET_LIST) {
      // A leather liner round the hole, over the rail and the cushion ends.
      const lr = p.hr + 12;
      const liner = g.createRadialGradient(p.hx, p.hy, p.hr * 0.8, p.hx, p.hy, lr);
      liner.addColorStop(0, "#1b120d");
      liner.addColorStop(0.72, "#2e1d13");
      liner.addColorStop(1, "rgba(46, 29, 19, 0)");
      g.fillStyle = liner;
      g.beginPath();
      g.arc(p.hx, p.hy, lr, 0, Math.PI * 2);
      g.fill();
    }
  }

  private paintHoles(g: CanvasRenderingContext2D, px: number): void {
    for (const p of POCKET_LIST) {
      // The hole: deep, with the far lip catching a little light.
      const hole = g.createRadialGradient(p.hx - p.hr * 0.15, p.hy - p.hr * 0.2, p.hr * 0.1, p.hx, p.hy, p.hr);
      hole.addColorStop(0, "#000000");
      hole.addColorStop(0.72, "#05070a");
      hole.addColorStop(1, "#1d1813");
      g.fillStyle = hole;
      g.beginPath();
      g.arc(p.hx, p.hy, p.hr, 0, Math.PI * 2);
      g.fill();
      g.lineWidth = 1.4 * px * 2;
      g.strokeStyle = "rgba(255, 220, 180, 0.14)";
      g.beginPath();
      g.arc(p.hx, p.hy, p.hr - 0.5, Math.PI * 0.15, Math.PI * 0.85);
      g.stroke();
    }
  }

  private paintMarks(g: CanvasRenderingContext2D, px: number): void {
    // The head string and the spots, in faint chalk.
    g.save();
    g.strokeStyle = "rgba(235, 248, 255, 0.13)";
    g.lineWidth = 1.2 * px * 2;
    g.setLineDash([6, 7]);
    g.beginPath();
    g.moveTo(HEAD_X, 0);
    g.lineTo(HEAD_X, TABLE_H);
    g.stroke();
    g.setLineDash([]);
    g.fillStyle = "rgba(235, 248, 255, 0.28)";
    for (const p of [HEAD_SPOT, FOOT_SPOT]) {
      g.beginPath();
      g.arc(p.x, p.y, 2.6, 0, Math.PI * 2);
      g.fill();
    }
    g.restore();

    // A block of chalk left on the foot rail, the game's own little signature.
    g.save();
    g.translate(TABLE_W + CUSHION_W + RAIL_W * 0.52, TABLE_H * 0.12);
    g.rotate(0.35);
    g.shadowColor = "rgba(0, 0, 0, 0.45)";
    g.shadowBlur = 6 * this.fit.s * this.dpr;
    g.shadowOffsetY = 3 * this.fit.s * this.dpr;
    const cube = g.createLinearGradient(-11, -11, 11, 11);
    cube.addColorStop(0, "#5da2e0");
    cube.addColorStop(1, "#2a5f9e");
    g.fillStyle = cube;
    roundRect(g, -11, -11, 22, 22, 3);
    g.fill();
    g.shadowColor = "transparent";
    const dip = g.createRadialGradient(-1, -1, 1, 0, 0, 8);
    dip.addColorStop(0, "#9cc8ef");
    dip.addColorStop(1, "#3f7cc0");
    g.fillStyle = dip;
    g.beginPath();
    g.ellipse(0, 0, 7.5, 7, 0, 0, Math.PI * 2);
    g.fill();
    g.restore();
  }

  // ------------------------------------------------------------------ each frame

  draw(scene: Scene, now: number): void {
    const g = this.ctx;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.drawImage(this.bg, 0, 0);
    this.tableSpace(g);
    const px = 1 / (this.fit.s * this.dpr);

    if (scene.inHand?.kitchen) {
      g.save();
      // Light the kitchen's cloth, not the corner pockets' holes that reach into it.
      g.beginPath();
      g.rect(0, 0, HEAD_X, TABLE_H);
      g.clip();
      g.beginPath();
      g.rect(0, 0, HEAD_X, TABLE_H);
      for (const p of POCKET_LIST) {
        g.moveTo(p.hx + p.hr + 8, p.hy);
        g.arc(p.hx, p.hy, p.hr + 8, 0, Math.PI * 2);
      }
      g.fillStyle = "rgba(220, 245, 255, 0.07)";
      g.fill("evenodd");
      g.strokeStyle = "rgba(235, 250, 255, 0.55)";
      g.lineWidth = 2 * px * 2;
      g.setLineDash([8, 6]);
      g.beginPath();
      g.moveTo(HEAD_X, 0);
      g.lineTo(HEAD_X, TABLE_H);
      g.stroke();
      g.restore();
    }

    // Balls going down: drawn under the rails' liner, shrinking into the dark.
    for (const sk of scene.sinks) this.drawSink(g, scene, sk, now);

    // Shadows, then the balls.
    const dpr = this.dpr;
    const rPx = BALL_R * this.fit.s * dpr;
    g.setTransform(1, 0, 0, 1, 0, 0);
    for (let id = 0; id < scene.balls.length; id++) {
      const b = scene.balls[id];
      if (!b.on) continue;
      const p = this.toScreen(b);
      const x = p.x * dpr + rPx * 0.28;
      const y = p.y * dpr + rPx * 0.42;
      const sg = g.createRadialGradient(x, y, rPx * 0.2, x, y, rPx * 1.25);
      sg.addColorStop(0, "rgba(0, 18, 26, 0.55)");
      sg.addColorStop(0.6, "rgba(0, 18, 26, 0.22)");
      sg.addColorStop(1, "rgba(0, 18, 26, 0)");
      g.fillStyle = sg;
      g.beginPath();
      g.arc(x, y, rPx * 1.25, 0, Math.PI * 2);
      g.fill();
    }

    if (scene.guide) {
      this.tableSpace(g);
      this.drawGuide(g, scene.guide, px);
      g.setTransform(1, 0, 0, 1, 0, 0);
    }

    const rRound = Math.max(2, Math.round(rPx * 2) / 2);
    for (let id = 0; id < scene.balls.length; id++) {
      const b = scene.balls[id];
      if (!b.on) continue;
      const sprite = this.painter.sprite(id, scene.orient, rRound, this.fit.rot);
      const p = this.toScreen(b);
      const half = sprite.width / 2;
      g.globalAlpha = id === 0 && scene.inHand && !scene.inHand.ok ? 0.5 : 1;
      g.drawImage(sprite, p.x * dpr - half, p.y * dpr - half);
      g.globalAlpha = 1;
    }

    const cueBall = scene.balls[0];
    if (scene.inHand && cueBall?.on) {
      this.tableSpace(g);
      g.save();
      g.strokeStyle = scene.inHand.ok ? "rgba(240, 252, 255, 0.85)" : "rgba(255, 120, 110, 0.9)";
      g.lineWidth = 2 * px * 2;
      g.setLineDash([5, 4]);
      g.lineDashOffset = -now / 60;
      g.beginPath();
      g.arc(cueBall.x, cueBall.y, BALL_R + 6, 0, Math.PI * 2);
      g.stroke();
      g.restore();
    }

    if (scene.spin && cueBall?.on && (scene.spin.x || scene.spin.y)) {
      // Where the tip meets the ball, seen from above along the cue: a small chalk-blue dot.
      this.tableSpace(g);
      const a = scene.cue?.angle ?? 0;
      const ux = Math.cos(a);
      const uy = Math.sin(a);
      // Side spin moves the dot across the shot line; follow and draw along it (nearer or farther).
      const sx = cueBall.x - ux * BALL_R * 0.55 * (1 - scene.spin.y * 0.4) + -uy * scene.spin.x * BALL_R * 0.6;
      const sy = cueBall.y - uy * BALL_R * 0.55 * (1 - scene.spin.y * 0.4) + ux * scene.spin.x * BALL_R * 0.6;
      g.fillStyle = "#3d7fd0";
      g.beginPath();
      g.arc(sx, sy, 2.6, 0, Math.PI * 2);
      g.fill();
    }

    const cueAt = scene.cue?.at ?? (cueBall?.on ? cueBall : null);
    if (scene.cue && cueAt && scene.cue.alpha > 0) {
      this.tableSpace(g);
      this.drawCue(g, cueAt, scene.cue.angle, scene.cue.pull, scene.cue.alpha);
    }
    g.setTransform(1, 0, 0, 1, 0, 0);
  }

  private drawSink(g: CanvasRenderingContext2D, scene: Scene, sk: Sink, now: number): void {
    const t = Math.min(1, (now - sk.at) / 220);
    if (t >= 1) return;
    const e = t * t;
    const x = sk.from.x + (sk.pocket.hx - sk.from.x) * Math.min(1, t * 1.6);
    const y = sk.from.y + (sk.pocket.hy - sk.from.y) * Math.min(1, t * 1.6);
    const dpr = this.dpr;
    const rPx = Math.max(2, Math.round(BALL_R * this.fit.s * dpr * 2) / 2);
    const sprite = this.painter.sprite(sk.id, scene.orient, rPx, this.fit.rot);
    const p = this.toScreen({ x, y });
    const pk = this.toScreen({ x: sk.pocket.hx, y: sk.pocket.hy });
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.beginPath();
    g.arc(pk.x * dpr, pk.y * dpr, sk.pocket.hr * this.fit.s * dpr, 0, Math.PI * 2);
    g.clip();
    const k = 1 - e * 0.45;
    const sz = sprite.width * k;
    g.globalAlpha = 1 - e * 0.6;
    g.drawImage(sprite, p.x * dpr - sz / 2, p.y * dpr - sz / 2, sz, sz);
    g.globalAlpha = e * 0.85;
    g.fillStyle = "#000";
    g.beginPath();
    g.arc(p.x * dpr, p.y * dpr, sz / 2, 0, Math.PI * 2);
    g.fill();
    g.restore();
  }

  private drawGuide(g: CanvasRenderingContext2D, gd: Guide, px: number): void {
    g.save();
    g.lineCap = "round";
    const dx = gd.to.x - gd.from.x;
    const dy = gd.to.y - gd.from.y;
    const len = Math.hypot(dx, dy);
    if (len > BALL_R) {
      // From the cue ball's edge to the ghost ball's.
      const ux = dx / len;
      const uy = dy / len;
      g.strokeStyle = "rgba(240, 252, 255, 0.55)";
      g.lineWidth = 1.6 * px * 2;
      g.beginPath();
      g.moveTo(gd.from.x + ux * BALL_R, gd.from.y + uy * BALL_R);
      g.lineTo(gd.to.x - ux * BALL_R, gd.to.y - uy * BALL_R);
      g.stroke();
    }
    if (gd.ball !== null) {
      // The ghost ball: where the cue ball will be when it touches.
      g.strokeStyle = gd.bad ? "rgba(255, 110, 100, 0.95)" : "rgba(240, 252, 255, 0.8)";
      g.lineWidth = 1.6 * px * 2;
      g.setLineDash([4, 3.4]);
      g.beginPath();
      g.arc(gd.to.x, gd.to.y, BALL_R, 0, Math.PI * 2);
      g.stroke();
      g.setLineDash([]);
      if (gd.bad) {
        const r = BALL_R * 0.45;
        g.beginPath();
        g.moveTo(gd.to.x - r, gd.to.y - r);
        g.lineTo(gd.to.x + r, gd.to.y + r);
        g.moveTo(gd.to.x + r, gd.to.y - r);
        g.lineTo(gd.to.x - r, gd.to.y + r);
        g.stroke();
      }
      if (gd.objDir && !gd.bad) {
        // Where the object ball goes, in its own colour.
        const c = ballColor(gd.ball);
        const ob = { x: gd.to.x + gd.objDir.x * BALL_R * 2, y: gd.to.y + gd.objDir.y * BALL_R * 2 };
        const grd = g.createLinearGradient(ob.x, ob.y, ob.x + gd.objDir.x * 150, ob.y + gd.objDir.y * 150);
        const cc = gd.ball === 8 ? [230, 230, 236] : c.map((v) => Math.min(255, v * 0.6 + 110));
        grd.addColorStop(0, `rgba(${cc[0]}, ${cc[1]}, ${cc[2]}, 0.95)`);
        grd.addColorStop(1, `rgba(${cc[0]}, ${cc[1]}, ${cc[2]}, 0)`);
        g.strokeStyle = grd;
        g.lineWidth = 3 * px * 2;
        g.beginPath();
        g.moveTo(ob.x + gd.objDir.x * BALL_R, ob.y + gd.objDir.y * BALL_R);
        g.lineTo(ob.x + gd.objDir.x * 150, ob.y + gd.objDir.y * 150);
        g.stroke();
      }
      if (gd.cueDir && !gd.bad) {
        const grd = g.createLinearGradient(gd.to.x, gd.to.y, gd.to.x + gd.cueDir.x * 80, gd.to.y + gd.cueDir.y * 80);
        grd.addColorStop(0, "rgba(240, 252, 255, 0.6)");
        grd.addColorStop(1, "rgba(240, 252, 255, 0)");
        g.strokeStyle = grd;
        g.lineWidth = 1.6 * px * 2;
        g.setLineDash([3, 4]);
        g.beginPath();
        g.moveTo(gd.to.x + gd.cueDir.x * BALL_R, gd.to.y + gd.cueDir.y * BALL_R);
        g.lineTo(gd.to.x + gd.cueDir.x * 80, gd.to.y + gd.cueDir.y * 80);
        g.stroke();
      }
    } else {
      // A cushion (or a pocket) first: the ghost ball there, and which way it comes off.
      g.strokeStyle = "rgba(240, 252, 255, 0.6)";
      g.lineWidth = 1.4 * px * 2;
      g.setLineDash([4, 3.4]);
      g.beginPath();
      g.arc(gd.to.x, gd.to.y, BALL_R, 0, Math.PI * 2);
      g.stroke();
      g.setLineDash([]);
      if (gd.cueDir) {
        const grd = g.createLinearGradient(gd.to.x, gd.to.y, gd.to.x + gd.cueDir.x * 90, gd.to.y + gd.cueDir.y * 90);
        grd.addColorStop(0, "rgba(240, 252, 255, 0.5)");
        grd.addColorStop(1, "rgba(240, 252, 255, 0)");
        g.strokeStyle = grd;
        g.setLineDash([3, 4]);
        g.beginPath();
        g.moveTo(gd.to.x + gd.cueDir.x * BALL_R, gd.to.y + gd.cueDir.y * BALL_R);
        g.lineTo(gd.to.x + gd.cueDir.x * 90, gd.to.y + gd.cueDir.y * 90);
        g.stroke();
      }
    }
    g.restore();
  }

  /** The cue, lying back along the shot from the cue ball, `pull` units behind it. */
  private drawCue(g: CanvasRenderingContext2D, ball: Point, angle: number, pull: number, alpha: number): void {
    g.save();
    g.globalAlpha = alpha;
    g.translate(ball.x, ball.y);
    g.rotate(angle + Math.PI);
    // Now +x runs from the ball back along the cue, towards the player.
    const tip = BALL_R + 2 + pull;
    const LEN = 600;
    const half = (d: number) => 3.4 + (d / LEN) * 5.4;
    const outline = (a: number, b: number) => {
      g.beginPath();
      g.moveTo(tip + a, -half(a));
      g.lineTo(tip + b, -half(b));
      g.lineTo(tip + b, half(b));
      g.lineTo(tip + a, half(a));
      g.closePath();
    };
    // The shadow, falling down and right on the screen whichever way the table is turned.
    g.save();
    const k = this.fit.s * this.dpr;
    g.shadowColor = "rgba(0, 0, 0, 0.42)";
    g.shadowBlur = 7 * k;
    g.shadowOffsetX = 9 * k;
    g.shadowOffsetY = 14 * k;
    outline(0, LEN);
    g.fillStyle = "rgba(0, 0, 0, 1)";
    g.fill();
    g.restore();

    const band = (a: number, b: number, light: string, dark: string) => {
      outline(a, b);
      const w = half(b);
      const grd = g.createLinearGradient(0, -w, 0, w);
      grd.addColorStop(0, dark);
      grd.addColorStop(0.35, light);
      grd.addColorStop(0.55, light);
      grd.addColorStop(1, dark);
      g.fillStyle = grd;
      g.fill();
    };
    band(0, 2.6, "#5b93d8", "#284f86"); // the tip, chalked blue
    band(2.6, 10, "#fbf7ec", "#c9c1aa"); // ferrule
    band(10, 330, "#f1dcb3", "#b99862"); // maple shaft
    band(330, 336, "#e8e3d8", "#8c8678"); // joint ring
    band(336, 470, "#5a2c1a", "#2a120a"); // forearm
    // Inlaid points on the forearm.
    g.fillStyle = "#e9d7b0";
    for (const sgn of [-1, 1]) {
      g.beginPath();
      g.moveTo(tip + 340, sgn * half(340) * 0.2);
      g.lineTo(tip + 430, sgn * half(430) * 0.75);
      g.lineTo(tip + 340, sgn * half(340) * 0.75);
      g.closePath();
      g.globalAlpha = alpha * 0.8;
      g.fill();
    }
    g.globalAlpha = alpha;
    band(470, 474, "#d9b464", "#8a6a2a"); // brass ring
    band(474, 556, "#25334a", "#0f1724"); // linen wrap
    band(556, 560, "#d9b464", "#8a6a2a");
    band(560, 594, "#4a2416", "#1e0c06"); // butt
    band(594, LEN, "#1a1a1a", "#050505"); // bumper
    // A thin highlight along the top of the cue.
    g.strokeStyle = "rgba(255, 255, 255, 0.22)";
    g.lineWidth = 0.8;
    g.beginPath();
    g.moveTo(tip + 3, -half(3) * 0.45);
    g.lineTo(tip + LEN - 8, -half(LEN) * 0.45);
    g.stroke();
    g.restore();
  }
}

function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

function rgb(c: [number, number, number], k = 1): string {
  return `rgb(${Math.min(255, Math.round(c[0] * k))}, ${Math.min(255, Math.round(c[1] * k))}, ${Math.min(255, Math.round(c[2] * k))})`;
}
