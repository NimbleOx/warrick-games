import { hexToRgb, mix, type RGB } from "@warrick/kit/client/color";
import { PICKUP_LIFE_SECONDS } from "../shared/constants";
import { DX, DY, type Dir, type Frame, type PickupKind, type Sim } from "../shared/sim";
import { BERRIES, HEDGE_COLORS, HEDGE_TILES, PALETTE, PICKUP_GLOW, PICKUP_ICONS, bakeSprite } from "./sprites";

export { PALETTE } from "./sprites";

export interface View {
  /** The client's copy of the arena. */
  sim: Sim;
  /** By snake index, hex like "#ff5a4e". */
  colors: string[];
  /** By snake index. */
  names: string[];
  /** The local player's snake index, or -1 when watching. */
  me: number;
}

export interface RendererOptions {
  /** Fill the whole canvas, past the arena's wall, with hedge (the home screen's demo). */
  cover?: boolean;
  /** Draw at most this many canvas pixels per CSS pixel (the default 3). */
  maxDpr?: number;
}

/** A snake's head and tail on their way through one tick's moves. */
interface Glide {
  /** The head's path: where it was, then each cell it entered (flat [x, y, …]). */
  head: number[];
  /** The tail's path: where it was, then each cell it left from, ending on the tail now; null: no glide. */
  tail: number[] | null;
  start: number;
  dur: number;
}

/** A bit flying off something, in cell units (centres at x + 0.5) and ms. */
interface Bit {
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Fall per ms². */
  g: number;
  color: string;
  born: number;
  life: number;
  /** In art pixels. */
  size: number;
}

/** A shape that grows or shrinks over a cell: a square ring, a cross (a cut) or a dropped segment. */
interface Flash {
  kind: "ring" | "cross" | "drop";
  x: number;
  y: number;
  color: string;
  born: number;
  life: number;
  /** Half its size at the start and end, in cells. */
  from: number;
  to: number;
}

interface Shades {
  base: string;
  edge: string;
  light: string;
  ghost: string;
  ice: string;
  iceEdge: string;
  band: string;
  iceBand: string;
}

const STALE_MS = 250;
/** The shears' blades, row by row out from the head (see `drawBlades`). */
const BLADES_OPEN = [[-2, -1], [-3, -2], [-3], [-4]];
const BLADES_SHUT = [[-2, -1], [-2, -1], [-1], [-1]];
const MAX_BITS = 500;
const BLACK: RGB = [0, 0, 0];
const WHITE: RGB = [255, 255, 255];

/**
 * Draws a Tail Spin arena on a canvas, in chunky pixels: everything is a fillRect on whole canvas
 * pixels or a baked 8 by 8 sprite. The floor, wall and hedges are drawn once per view or size to
 * an offscreen canvas. Body cells don't move in a snake game, so only each head and tail glide
 * through a tick's moves, from where they were to where the sim has them now.
 */
export class Renderer {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private readonly cover: boolean;
  private readonly maxDpr: number;
  private dpr = 1;
  private view: View | null = null;
  private shades: Shades[] = [];
  /** The colours `shades` was made from. */
  private shadeKey = "";
  private names = false;
  private hint: Dir | null = null;

  // Layout, in canvas pixels.
  /** Pixels per cell. */
  private cs = 0;
  /** Pixels per art pixel (an eighth of a cell, at least 1). */
  private p = 1;
  /** The top-left corner of cell (0, 0). */
  private gx = 0;
  private gy = 0;
  private resized = false;

  private floor = document.createElement("canvas");
  private floorKey = "";
  private sprites = new Map<string, HTMLCanvasElement>();
  private spriteScale = 0;

  private glides = new Map<number, Glide>();
  private bits: Bit[] = [];
  private flashes: Flash[] = [];
  private lastDraw = 0;
  private drewSinceFrame = true;
  private frameAt = 0;
  private tickMs = 125;

  constructor(canvas: HTMLCanvasElement, opts: RendererOptions = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d")!;
    this.cover = !!opts.cover;
    this.maxDpr = opts.maxDpr ?? 3;
  }

  // ---------------------------------------------------------------- the API

  setView(view: View | null): void {
    this.view = view;
    this.glides.clear();
    this.bits = [];
    this.flashes = [];
    this.hint = null;
    this.drewSinceFrame = true;
    this.frameAt = performance.now();
    this.shadeKey = "";
    this.shades = [];
    if (view) this.syncShades(view);
    if (view) this.tickMs = 1000 / view.sim.cfg.tps;
    this.layout();
  }

  /** The view's colours can change under us (the state that names a new player comes after its snap): keep the shades in step. */
  private syncShades(view: View): void {
    const key = view.colors.join();
    if (key === this.shadeKey) return;
    this.shadeKey = key;
    this.shades = view.colors.map(shadesOf);
  }

  applyFrame(frame: Frame, tickMs: number): void {
    const view = this.view;
    if (!view) return;
    const sim = view.sim;
    if (frame.n <= sim.tick) return;
    this.syncShades(view);
    const now = performance.now();
    const snap = !this.drewSinceFrame || now - this.lastDraw > STALE_MS;
    const before = sim.snakes.map((s) => ({ cells: s.cells.slice(), grow: s.grow }));

    sim.apply(frame);
    this.frameAt = now;
    this.tickMs = tickMs;
    this.drewSinceFrame = false;

    const n = sim.snakes.length;
    const moves: number[][] = Array.from({ length: n }, () => []);
    const grow = before.map((b) => b.grow);
    const drops = new Array<number>(n).fill(0);
    const sheds = new Array<number>(n).fill(0);
    const broken = new Array<boolean>(n).fill(false);
    const headOf = (i: number): [number, number] | null => {
      const m = moves[i];
      if (m.length) return [m[m.length - 2], m[m.length - 1]];
      const c = before[i]?.cells;
      return c?.length ? [c[0], c[1]] : null;
    };

    for (const op of frame.e) {
      switch (op.k) {
        case "move":
          moves[op.i].push(op.x, op.y);
          if (grow[op.i] > 0) grow[op.i]--;
          else drops[op.i]++;
          break;
        case "eat":
          grow[op.i]++;
          this.eaten(op.i, op.x, op.y, now);
          break;
        case "shed": {
          const i = op.i;
          if (grow[i] > 0) {
            grow[i]--;
            break;
          }
          const old = before[i].cells;
          const at = old.length / 2 - 1 - drops[i] - sheds[i];
          sheds[i]++;
          if (at >= 0) this.shed(i, old[at * 2], old[at * 2 + 1], op.food, now);
          break;
        }
        case "crash": {
          const head = headOf(op.i);
          if (head && op.why !== "away") this.crashed(op.i, head, [...moves[op.i], ...before[op.i].cells], now);
          broken[op.i] = true;
          break;
        }
        case "cut":
          this.cut(op.j, op.x, op.y, now);
          broken[op.j] = true;
          break;
        case "spawn":
          this.spawned(op.i, op.x, op.y, now);
          broken[op.i] = true;
          break;
        case "take": {
          const head = headOf(op.i);
          if (head) this.taken(op.kind, head, now);
          break;
        }
        case "pickup":
          this.flashes.push({
            kind: "ring",
            x: op.x,
            y: op.y,
            color: PICKUP_GLOW[op.kind],
            born: now,
            life: 450,
            from: 0.4,
            to: 1.6,
          });
          break;
        case "food":
          this.flashes.push({ kind: "ring", x: op.x, y: op.y, color: PALETTE.leaf, born: now, life: 220, from: 0.15, to: 0.6 });
          break;
        case "away":
          broken[op.i] = true;
          break;
        default:
          break;
      }
    }

    if (snap) this.glides.clear();
    sim.snakes.forEach((s, i) => {
      if (broken[i] || !s.alive) {
        this.glides.delete(i);
        return;
      }
      if (!moves[i].length) return; // it didn't move: a glide still under way goes on
      if (snap) return;
      const old = before[i].cells;
      const nMoves = moves[i].length / 2;
      if (!old.length || s.cells.length / 2 <= nMoves) {
        this.glides.delete(i);
        return;
      }
      let tail: number[] | null = null;
      const oldLen = old.length / 2;
      const newTail = oldLen - 1 - drops[i];
      if (drops[i] > 0 && sheds[i] === 0 && newTail >= 0) {
        const L = s.cells.length;
        if (old[newTail * 2] === s.cells[L - 2] && old[newTail * 2 + 1] === s.cells[L - 1]) {
          tail = [];
          for (let k = oldLen - 1; k >= newTail; k--) tail.push(old[k * 2], old[k * 2 + 1]);
        }
      }
      const frozen = sim.on(s.slow) && !s.sprint;
      this.glides.set(i, { head: [old[0], old[1], ...moves[i]], tail, start: now, dur: frozen ? 2 * tickMs : tickMs });
    });

    const me = view.me;
    if (this.hint !== null && me >= 0) {
      const s = sim.snakes[me];
      if (!s?.alive || s.dir === this.hint) this.hint = null;
    }
    this.prune(now);
  }

  hintTurn(dir: Dir | null): void {
    this.hint = dir;
  }

  showNames(on: boolean): void {
    this.names = on;
  }

  resize(): void {
    this.resized = true;
    const dpr = Math.min(this.maxDpr, window.devicePixelRatio || 1);
    const cssW = this.canvas.clientWidth;
    const cssH = this.canvas.clientHeight;
    if (!cssW || !cssH) return;
    const w = Math.max(1, Math.round(cssW * dpr));
    const h = Math.max(1, Math.round(cssH * dpr));
    this.dpr = dpr;
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.layout();
  }

  draw(now: number): void {
    if (!this.resized) this.resize();
    if (now - this.lastDraw > STALE_MS) this.glides.clear();
    this.lastDraw = now;
    this.drewSinceFrame = true;
    const ctx = this.ctx;
    const view = this.view;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.imageSmoothingEnabled = false;
    if (!view || !this.cs) {
      ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
      return;
    }
    this.syncShades(view);
    const sim = view.sim;
    const key = `${this.canvas.width}x${this.canvas.height}:${this.cs}:${sim.cfg.w}x${sim.cfg.h}:${sim.cfg.walls.join(",")}`;
    if (key !== this.floorKey) this.buildFloor(sim, key);
    if (!this.cover) ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.drawImage(this.floor, 0, 0);

    this.drawFood(sim);
    this.drawPickup(sim, now);

    // The plain snakes first, then the ones others pass through, then yours on top.
    const order = sim.snakes.map((_, i) => i).filter((i) => sim.snakes[i].alive && sim.snakes[i].cells.length);
    const rank = (i: number): number => {
      const s = sim.snakes[i];
      if (i === view.me) return 2;
      return sim.on(s.ghost) || sim.on(s.shield) ? 1 : 0;
    };
    order.sort((a, b) => rank(a) - rank(b));
    const heads = new Map<number, [number, number]>();
    for (const i of order) heads.set(i, this.drawSnake(sim, i, now));

    this.prune(now);
    this.drawFlashes(now);
    this.drawBits(now);

    if (this.names) for (const i of order) this.drawLabel(view, i, heads.get(i)!, now);
    ctx.globalAlpha = 1;
  }

  // ---------------------------------------------------------------- layout and the floor

  private layout(): void {
    const view = this.view;
    if (!view || !this.canvas.width) {
      this.cs = 0;
      return;
    }
    const { w, h } = view.sim.cfg;
    const W = this.canvas.width;
    const H = this.canvas.height;
    this.cs = Math.max(1, Math.floor(Math.min(W / (w + 2), H / (h + 2))));
    this.p = Math.max(1, Math.floor(this.cs / 8));
    this.gx = Math.floor((W - (w + 2) * this.cs) / 2) + this.cs;
    this.gy = Math.floor((H - (h + 2) * this.cs) / 2) + this.cs;
    this.floorKey = "";
  }

  private buildFloor(sim: Sim, key: string): void {
    const f = this.floor;
    f.width = this.canvas.width;
    f.height = this.canvas.height;
    const g = f.getContext("2d")!;
    const { cs, p, gx, gy } = this;
    const { w, h } = sim.cfg;
    const hedge = (x: number, y: number): boolean => sim.wallAt(x, y);

    let x0 = -1;
    let y0 = -1;
    let x1 = w;
    let y1 = h;
    if (this.cover) {
      x0 = -Math.ceil(gx / cs);
      y0 = -Math.ceil(gy / cs);
      x1 = w + Math.ceil((f.width - gx - w * cs) / cs);
      y1 = h + Math.ceil((f.height - gy - h * cs) / cs);
    }
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const px = gx + x * cs;
        const py = gy + y * cs;
        const r = hash(x, y);
        if (hedge(x, y)) {
          this.hedgeTile(g, px, py, r, !hedge(x, y - 1));
        } else {
          g.fillStyle = (x + y) & 1 ? PALETTE.soilAlt : PALETTE.soil;
          g.fillRect(px, py, cs, cs);
          if (r % 5 === 0) {
            g.fillStyle = PALETTE.speck;
            g.fillRect(px + (1 + ((r >> 4) % 6)) * p, py + (1 + ((r >> 8) % 6)) * p, p, p);
          }
          if (r % 13 === 1) {
            g.fillStyle = PALETTE.pit;
            g.fillRect(px + (1 + ((r >> 12) % 5)) * p, py + (2 + ((r >> 16) % 5)) * p, 2 * p, p);
          }
          // The hedges' shadows fall down and to the right.
          g.fillStyle = PALETTE.shadow;
          if (hedge(x, y - 1)) g.fillRect(px, py, cs, 2 * p);
          if (hedge(x - 1, y)) g.fillRect(px, py, p, cs);
        }
      }
    }
    this.floorKey = key;
  }

  private hedgeTile(g: CanvasRenderingContext2D, px: number, py: number, r: number, lit: boolean): void {
    const { cs } = this;
    g.fillStyle = PALETTE.hedge;
    g.fillRect(px, py, cs, cs);
    const k = Math.max(1, Math.floor(cs / 8));
    const off = Math.floor((cs - 8 * k) / 2);
    const tile = HEDGE_TILES[r % HEDGE_TILES.length];
    const flip = (r >> 3) & 1;
    // Flowers are rare: most tiles show their bud as a leaf.
    const bloom = r % 7 === 0;
    for (let ty = 0; ty < 8; ty++) {
      const row = tile[ty];
      for (let tx = 0; tx < 8; tx++) {
        let ch = row[flip ? 7 - tx : tx];
        if (ch === "f" && !bloom) ch = "l";
        const col = HEDGE_COLORS[ch];
        if (!col) continue;
        const ax = off + tx * k;
        const ay = off + ty * k;
        if (ax < 0 || ay < 0 || ax + k > cs || ay + k > cs) continue;
        g.fillStyle = col;
        g.fillRect(px + ax, py + ay, k, k);
      }
    }
    if (lit) {
      g.fillStyle = PALETTE.hedgeLight;
      g.fillRect(px, py, cs, k);
    }
  }

  private sprite(name: string, make: () => HTMLCanvasElement): HTMLCanvasElement {
    const k = Math.max(1, Math.floor(this.cs / 8));
    if (k !== this.spriteScale) {
      this.sprites.clear();
      this.spriteScale = k;
    }
    let c = this.sprites.get(name);
    if (!c) {
      c = make();
      this.sprites.set(name, c);
    }
    return c;
  }

  /** Draw an 8 by 8 sprite over cell (x, y), `lift` pixels up. */
  private blit(img: HTMLCanvasElement, x: number, y: number, lift = 0, max = this.cs): void {
    const { cs, gx, gy } = this;
    const size = img.width;
    const px = gx + x * cs;
    const py = gy + y * cs - lift;
    if (size <= max) {
      const off = Math.floor((cs - size) / 2);
      this.ctx.drawImage(img, px + off, py + off);
    } else {
      this.ctx.drawImage(img, px, py, cs, cs);
    }
  }

  // ---------------------------------------------------------------- food and the pickup

  private drawFood(sim: Sim): void {
    const { w, h } = sim.cfg;
    const k = Math.max(1, Math.floor(this.cs / 8));
    const imgs = BERRIES.map((b, n) => this.sprite(`berry${n}`, () => bakeSprite(b, k)));
    const food = sim.foodAt;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) if (food[y * w + x]) this.blit(imgs[(x * 7 + y * 3) % imgs.length], x, y);
    }
  }

  private drawPickup(sim: Sim, now: number): void {
    const pk = sim.pickup;
    if (!pk) return;
    const ctx = this.ctx;
    const { cs, p, gx, gy } = this;
    // The icon is a size up from a berry, spilling a little over its cell.
    const k = Math.max(1, Math.round((cs * 1.25) / 8));
    const glow = PICKUP_GLOW[pk.kind];
    const life = Math.max(1, Math.round(PICKUP_LIFE_SECONDS * sim.cfg.tps));
    const sub = clamp((now - this.frameAt) / this.tickMs, 0, 1);
    const left = clamp((pk.until - sim.tick - sub) / life, 0, 1);
    const secondsLeft = (left * life) / sim.cfg.tps;
    const px = gx + pk.x * cs;
    const py = gy + pk.y * cs;

    // A flat glow that pulses, and blinks in the last 3 seconds.
    const pulse = 0.5 + 0.5 * Math.sin(now / 150);
    const blinkOff = secondsLeft < 3 && Math.floor(now / 140) % 2 === 0;
    ctx.globalAlpha = blinkOff ? 0.08 : 0.16 + 0.16 * pulse;
    ctx.fillStyle = glow;
    ctx.fillRect(px - 2 * p, py - 2 * p, cs + 4 * p, cs + 4 * p);
    ctx.globalAlpha = 0.35;
    // The time it has left: a line round the cell that runs out clockwise from the top.
    const o = p;
    ctx.fillStyle = PALETTE.ink;
    perimeter(ctx, px - o, py - o, cs + 2 * o, p, 1);
    ctx.globalAlpha = 1;
    ctx.fillStyle = glow;
    perimeter(ctx, px - o, py - o, cs + 2 * o, p, left);

    const lift = Math.floor(now / 260) % 2 ? p : 0;
    this.blit(
      this.sprite(`pickup-${pk.kind}-${k}`, () => bakeSprite(PICKUP_ICONS[pk.kind], k)),
      pk.x,
      pk.y,
      lift,
      Math.ceil(cs * 1.4),
    );
  }

  // ---------------------------------------------------------------- snakes

  /** Draws snake `i` and returns where its head is drawn (in cells). */
  private drawSnake(sim: Sim, i: number, now: number): [number, number] {
    const view = this.view!;
    const s = sim.snakes[i];
    const sh = this.shades[i] ?? shadesOf("#ffffff");
    const ctx = this.ctx;
    const { p } = this;
    const c = s.cells;
    const L = c.length / 2;

    // The points the body runs through, head first, in cells (a glide puts the ends between cells).
    const pts: number[] = [];
    let firstFixed = 0;
    const g = this.glides.get(i);
    let head: [number, number] = [c[0], c[1]];
    let glideDir: Dir | null = null;
    if (g && L > g.head.length / 2 - 1) {
      const t = clamp((now - g.start) / g.dur, 0, 1);
      const n = g.head.length / 2 - 1;
      const u = t * n;
      const kk = Math.min(n, Math.floor(u));
      const fr = u - kk;
      const hp = g.head;
      if (kk >= n) head = [hp[n * 2], hp[n * 2 + 1]];
      else {
        head = [hp[kk * 2] + (hp[kk * 2 + 2] - hp[kk * 2]) * fr, hp[kk * 2 + 1] + (hp[kk * 2 + 3] - hp[kk * 2 + 1]) * fr];
        glideDir = dirOf(hp[kk * 2 + 2] - hp[kk * 2], hp[kk * 2 + 3] - hp[kk * 2 + 1]);
      }
      pts.push(head[0], head[1]);
      for (let j = kk; j >= 1; j--) pts.push(hp[j * 2], hp[j * 2 + 1]);
      firstFixed = n - kk;
      for (let k = n; k < L; k++) pts.push(c[k * 2], c[k * 2 + 1]);
      if (g.tail) {
        const tp = g.tail;
        const d = tp.length / 2 - 1;
        const v = t * d;
        const fl = Math.floor(v);
        for (let j = d - 1; j > v; j--) pts.push(tp[j * 2], tp[j * 2 + 1]);
        if (fl < d) {
          const fv = v - fl;
          pts.push(tp[fl * 2] + (tp[fl * 2 + 2] - tp[fl * 2]) * fv, tp[fl * 2 + 1] + (tp[fl * 2 + 3] - tp[fl * 2 + 1]) * fv);
        }
      }
    } else {
      for (let k = 0; k < c.length; k++) pts.push(c[k]);
    }

    const ghost = sim.on(s.ghost);
    const shield = sim.on(s.shield);
    const frozen = sim.on(s.slow);
    const shears = sim.on(s.shears);
    const mine = i === view.me;
    const blink = shield && Math.floor(now / 110) % 2 === 0;
    const dir: Dir = mine && this.hint !== null ? this.hint : (glideDir ?? s.dir);

    if (s.sprint) this.drawStreaks(head, glideDir ?? s.dir, sh, now);

    // An outline round the whole snake: yours in white, a shielded one in gold (yours flickers between them).
    if (shield || mine) {
      ctx.fillStyle = shield && (!mine || blink) ? PALETTE.shield : PALETTE.you;
      this.body(pts, -Math.max(1, Math.floor(p / 2)));
      this.box(head, -p);
    }

    const bodyAlpha = ghost ? 0.32 : shield && blink ? 0.4 : 1;
    const half = Math.floor(p / 2);
    const fill = half + p;
    ctx.globalAlpha = bodyAlpha;
    ctx.fillStyle = ghost ? PALETTE.ghost : frozen ? sh.iceEdge : sh.edge;
    this.body(pts, half);
    this.box(head, 0);
    ctx.fillStyle = ghost ? sh.ghost : frozen ? sh.ice : sh.base;
    this.body(pts, fill);
    this.box(head, p);

    // Segments: every other cell (by where it lies, so the bands hold still) a shade darker,
    // with a lit scale on each, and frost on a frozen snake.
    const { cs, gx, gy } = this;
    if (!ghost) {
      ctx.fillStyle = frozen ? sh.iceBand : sh.band;
      for (let k = firstFixed + 1; k < L; k++) {
        const x = c[k * 2];
        const y = c[k * 2 + 1];
        if (!((x + y) & 1)) continue;
        // The band runs right up to the cells either side of it along the body.
        let x0 = gx + x * cs + fill;
        let y0 = gy + y * cs + fill;
        let x1 = gx + (x + 1) * cs - fill;
        let y1 = gy + (y + 1) * cs - fill;
        for (const j of [k - 1, k + 1]) {
          if (j < 0 || j >= L) continue;
          const dx = c[j * 2] - x;
          const dy = c[j * 2 + 1] - y;
          if (dx < 0) x0 = gx + x * cs;
          if (dx > 0) x1 = gx + (x + 1) * cs;
          if (dy < 0) y0 = gy + y * cs;
          if (dy > 0) y1 = gy + (y + 1) * cs;
        }
        ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
      }
    }
    ctx.fillStyle = sh.light;
    for (let k = firstFixed + 1; k < L; k++) {
      ctx.fillRect(gx + c[k * 2] * cs + fill + p, gy + c[k * 2 + 1] * cs + fill + p, p, p);
    }
    if (frozen) {
      ctx.fillStyle = PALETTE.frost;
      for (let k = firstFixed; k < L; k++) {
        const x = gx + c[k * 2] * cs;
        const y = gy + c[k * 2 + 1] * cs;
        ctx.fillRect(x + cs - 3 * p, y + 2 * p, p, p);
        if (k % 2 === 0) ctx.fillRect(x + 3 * p, y + cs - 3 * p, p, p);
      }
    }
    ctx.globalAlpha = 1;

    this.drawEyes(head, dir);
    if (shears) this.drawBlades(head, dir, now);
    return head;
  }

  /** Fill the body through `pts`, `inset` pixels in from the cells' edges. */
  private body(pts: number[], inset: number): void {
    if (pts.length === 2) {
      this.box([pts[0], pts[1]], inset);
      return;
    }
    const { cs, gx, gy } = this;
    const ctx = this.ctx;
    for (let k = 0; k + 3 < pts.length; k += 2) {
      const ax = pts[k];
      const ay = pts[k + 1];
      const bx = pts[k + 2];
      const by = pts[k + 3];
      const x0 = Math.round(gx + Math.min(ax, bx) * cs) + inset;
      const y0 = Math.round(gy + Math.min(ay, by) * cs) + inset;
      const x1 = Math.round(gx + (Math.max(ax, bx) + 1) * cs) - inset;
      const y1 = Math.round(gy + (Math.max(ay, by) + 1) * cs) - inset;
      if (x1 > x0 && y1 > y0) ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
    }
  }

  private box(at: [number, number], inset: number): void {
    const { cs, gx, gy } = this;
    const x = Math.round(gx + at[0] * cs) + inset;
    const y = Math.round(gy + at[1] * cs) + inset;
    const size = cs - 2 * inset;
    if (size > 0) this.ctx.fillRect(x, y, size, size);
  }

  /** An art pixel at (u, v) art pixels from the head's centre: u along `dir`, v to its right. */
  private px(head: [number, number], dir: Dir, u: number, v: number, w = 1, h = 1): void {
    const { cs, p, gx, gy } = this;
    const cx = gx + (head[0] + 0.5) * cs;
    const cy = gy + (head[1] + 0.5) * cs;
    const fx = DX[dir];
    const fy = DY[dir];
    const sx = -fy;
    const sy = fx;
    // A w by h block (along, across) as a screen rect.
    const ax = cx + (u * fx + v * sx) * p;
    const ay = cy + (u * fy + v * sy) * p;
    const bx = cx + ((u + w) * fx + (v + h) * sx) * p;
    const by = cy + ((u + w) * fy + (v + h) * sy) * p;
    const x0 = Math.round(Math.min(ax, bx));
    const y0 = Math.round(Math.min(ay, by));
    this.ctx.fillRect(x0, y0, Math.round(Math.max(ax, bx)) - x0, Math.round(Math.max(ay, by)) - y0);
  }

  private drawEyes(head: [number, number], dir: Dir): void {
    const { cs, gx, gy } = this;
    const ctx = this.ctx;
    const es = Math.max(2, Math.round(cs * 0.28));
    const ps = Math.max(1, Math.round(es / 2));
    const cx = gx + (head[0] + 0.5) * cs;
    const cy = gy + (head[1] + 0.5) * cs;
    const fx = DX[dir];
    const fy = DY[dir];
    for (const side of [-1, 1]) {
      const ex = Math.round(cx + fx * cs * 0.1 - fy * side * cs * 0.22 - es / 2);
      const ey = Math.round(cy + fy * cs * 0.1 + fx * side * cs * 0.22 - es / 2);
      ctx.fillStyle = PALETTE.eye;
      ctx.fillRect(ex, ey, es, es);
      ctx.fillStyle = PALETTE.ink;
      ctx.fillRect(ex + Math.round(((es - ps) * (1 + fx)) / 2), ey + Math.round(((es - ps) * (1 + fy)) / 2), ps, ps);
    }
  }

  /** Shears held at the head: two blades that snip open and shut. */
  private drawBlades(head: [number, number], dir: Dir, now: number): void {
    const ctx = this.ctx;
    const open = Math.floor(now / 220) % 2 === 0;
    const front = 4; // art pixels from the head's centre to its front edge
    // Each row out from the head: the blade pixels on one side (v), mirrored onto the other (-1 - v).
    const rows = open ? BLADES_OPEN : BLADES_SHUT;
    ctx.fillStyle = PALETTE.bladeDark;
    this.px(head, dir, front - 1, -1, 2, 2);
    ctx.fillStyle = PALETTE.blade;
    rows.forEach((vs, t) => {
      for (const v of vs) {
        this.px(head, dir, front + 1 + t, v, 1, 1);
        this.px(head, dir, front + 1 + t, -1 - v, 1, 1);
      }
    });
  }

  /** Speed lines streaming back from a sprinter's head. */
  private drawStreaks(head: [number, number], dir: Dir, sh: Shades, now: number): void {
    const ctx = this.ctx;
    ctx.fillStyle = sh.light;
    const phase = Math.floor(now / 45) % 4;
    for (const side of [-1, 1]) {
      const v = side < 0 ? -6 : 5;
      for (let n = 0; n < 3; n++) {
        const u = -2 - phase - n * 5;
        ctx.globalAlpha = 0.9 - n * 0.25;
        this.px(head, dir, u - 3, v, 3, 1);
      }
    }
    ctx.globalAlpha = 1;
  }

  private drawLabel(view: View, i: number, head: [number, number], now: number): void {
    const ctx = this.ctx;
    const { cs, p, gx, gy } = this;
    const s = view.sim.snakes[i];
    const mine = i === view.me;
    const sh = this.shades[i] ?? shadesOf("#ffffff");
    const dir: Dir = mine && this.hint !== null ? this.hint : s.dir;

    // Chevrons ahead of the head: the way it will set off.
    for (let n = 0; n < 2; n++) {
      ctx.globalAlpha = (Math.floor(now / 200) + n) % 2 ? 0.95 : 0.45;
      ctx.fillStyle = mine ? PALETTE.you : sh.light;
      const u = 10 + n * 6;
      for (let a = -2; a <= 2; a++) this.px(head, dir, u - Math.abs(a), a - 0.5, 1, 1);
    }
    ctx.globalAlpha = 1;

    const u = Math.max(1, Math.round(this.dpr));
    const font = 8 * u;
    const text = (view.names[i] ?? "").slice(0, 14);
    const hx = Math.round(gx + (head[0] + 0.5) * cs);
    const top = Math.round(gy + head[1] * cs);
    // Above the head, clear of the chevrons if it's heading up; below it near the top edge.
    const reach = 18 * p;
    const below = top - (dir === 0 ? reach : 0) < font * 5;
    const gap = 3 * u + (mine ? 3 * p : 0); // clear of your head's brackets
    let y = below ? top + cs + gap + font + (dir === 2 ? reach : 0) : top - gap - (dir === 0 ? reach : 0);
    if (text) {
      ctx.font = `${font}px "Press Start 2P", monospace`;
      ctx.textAlign = "center";
      ctx.textBaseline = "alphabetic";
      const half = ctx.measureText(text).width / 2;
      const x = Math.round(clamp(hx, half + 2 * u, this.canvas.width - half - 2 * u));
      ctx.fillStyle = PALETTE.ink;
      for (const [ox, oy] of [
        [-u, 0],
        [u, 0],
        [0, -u],
        [0, u],
        [u, u],
      ])
        ctx.fillText(text, x + ox, y + oy);
      ctx.fillStyle = mine ? PALETTE.you : sh.light;
      ctx.fillText(text, x, y);
      y = below ? y + 2 * u : y - font - 2 * u;
    }

    if (mine) {
      // "You": a bouncing arrow pointing at your head, and a ring of brackets round it.
      const bob = Math.floor(now / 180) % 2 ? u : 0;
      const a = Math.max(p, u);
      const ay = below ? y + 3 * a + bob : y - 6 * a - bob;
      ctx.fillStyle = PALETTE.ink;
      for (let r = 0; r < 4; r++) {
        const half = below ? r : 3 - r;
        ctx.fillRect(hx - (half + 1) * a, ay + r * a - a / 2, (2 * half + 2) * a, a + a / 2);
      }
      ctx.fillStyle = PALETTE.you;
      for (let r = 0; r < 4; r++) {
        const half = below ? r : 3 - r;
        ctx.fillRect(hx - half * a - a / 2, ay + r * a, (2 * half + 1) * a, a);
      }
      const pulse = Math.floor(now / 250) % 2 ? 1 : 2;
      this.brackets(head, pulse, PALETTE.you);
    }
  }

  /** Corner brackets `out` art pixels outside cell `at`. */
  private brackets(at: [number, number], out: number, color: string): void {
    const { cs, p, gx, gy } = this;
    const ctx = this.ctx;
    const x0 = Math.round(gx + at[0] * cs) - out * p;
    const y0 = Math.round(gy + at[1] * cs) - out * p;
    const size = cs + 2 * out * p;
    const arm = 2 * p;
    ctx.fillStyle = color;
    for (const [cx, cy, sx, sy] of [
      [x0, y0, 1, 1],
      [x0 + size - p, y0, -1, 1],
      [x0, y0 + size - p, 1, -1],
      [x0 + size - p, y0 + size - p, -1, -1],
    ]) {
      ctx.fillRect(sx > 0 ? cx : cx - arm + p, cy, arm, p);
      ctx.fillRect(cx, sy > 0 ? cy : cy - arm + p, p, arm);
    }
  }

  // ---------------------------------------------------------------- effects

  private eaten(i: number, x: number, y: number, now: number): void {
    this.flashes.push({
      kind: "ring",
      x,
      y,
      color: this.shades[i]?.light ?? PALETTE.berryHi,
      born: now,
      life: 260,
      from: 0.3,
      to: 1.1,
    });
    this.burst(x, y, [PALETTE.berry, PALETTE.berryHi, PALETTE.leaf], 7, 0.006, 0, 320, now);
  }

  private shed(i: number, x: number, y: number, food: boolean, now: number): void {
    const sh = this.shades[i];
    if (!sh) return;
    this.flashes.push({ kind: "drop", x, y, color: sh.base, born: now, life: 320, from: 0.45, to: 0.1 });
    if (food) this.burst(x, y, [sh.light, PALETTE.berryHi], 3, 0.003, 0.00002, 300, now);
  }

  private crashed(i: number, head: [number, number], cells: number[], now: number): void {
    const sh = this.shades[i] ?? shadesOf("#ffffff");
    const [x, y] = head;
    const mine = i === this.view?.me;
    this.flashes.push({ kind: "ring", x, y, color: PALETTE.you, born: now, life: 380, from: 0.5, to: mine ? 3.5 : 2.4 });
    this.flashes.push({ kind: "ring", x, y, color: sh.base, born: now + 90, life: 420, from: 0.4, to: mine ? 2.8 : 1.8 });
    this.burst(x, y, [sh.base, sh.light, sh.edge, PALETTE.you], mine ? 30 : 20, 0.012, 0.00003, 700, now);
    // Bits off the body, which has just turned to berries.
    const every = Math.max(1, Math.ceil(cells.length / 2 / 40));
    for (let k = 0; k < cells.length; k += 2 * every)
      this.burst(cells[k], cells[k + 1], [sh.base, sh.light], 1, 0.004, 0.00002, 450, now);
  }

  private cut(j: number, x: number, y: number, now: number): void {
    const sh = this.shades[j] ?? shadesOf("#ffffff");
    this.flashes.push({ kind: "cross", x, y, color: PALETTE.you, born: now, life: 360, from: 0.4, to: 1.4 });
    this.flashes.push({ kind: "ring", x, y, color: PALETTE.blade, born: now, life: 300, from: 0.5, to: 1.6 });
    this.burst(x, y, [sh.base, sh.light, PALETTE.blade], 12, 0.009, 0.00002, 500, now);
  }

  private spawned(i: number, x: number, y: number, now: number): void {
    const sh = this.shades[i] ?? shadesOf("#ffffff");
    // Rings closing in on the spot it came back on.
    for (let n = 0; n < 3; n++) {
      this.flashes.push({
        kind: "ring",
        x,
        y,
        color: n === 1 ? PALETTE.shield : sh.base,
        born: now + n * 160,
        life: 520,
        from: 3.2,
        to: 0.5,
      });
    }
    this.burst(x, y, [sh.light, PALETTE.shield], 10, 0.005, 0, 500, now + 480);
  }

  private taken(kind: PickupKind, at: [number, number], now: number): void {
    const glow = PICKUP_GLOW[kind];
    const [x, y] = at;
    this.flashes.push({ kind: "ring", x, y, color: glow, born: now, life: 500, from: 0.6, to: 3.2 });
    this.flashes.push({ kind: "ring", x, y, color: PALETTE.you, born: now, life: 260, from: 0.5, to: 1.6 });
    this.burst(x, y, [glow, PALETTE.you], 14, 0.01, 0, 550, now);
    if (kind === "freeze") {
      // A puff of frost off everyone it froze.
      const sim = this.view?.sim;
      sim?.snakes.forEach((s) => {
        if (!s.alive || !sim.on(s.slow) || !s.cells.length) return;
        this.burst(s.cells[0], s.cells[1], [PALETTE.frost, PALETTE.ice], 8, 0.006, 0, 600, now);
      });
    }
  }

  private burst(x: number, y: number, colors: string[], n: number, speed: number, g: number, life: number, now: number): void {
    for (let k = 0; k < n; k++) {
      const a = Math.random() * Math.PI * 2;
      const v = speed * (0.35 + Math.random());
      this.bits.push({
        x: x + 0.5,
        y: y + 0.5,
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v - g * 150,
        g,
        color: colors[k % colors.length],
        born: now,
        life: life * (0.6 + Math.random() * 0.5),
        size: 1 + Math.floor(Math.random() * 2),
      });
    }
    if (this.bits.length > MAX_BITS) this.bits.splice(0, this.bits.length - MAX_BITS);
  }

  private prune(now: number): void {
    this.bits = this.bits.filter((b) => now - b.born < b.life);
    this.flashes = this.flashes.filter((f) => now - f.born < f.life);
  }

  private drawBits(now: number): void {
    const ctx = this.ctx;
    const { cs, p, gx, gy } = this;
    for (const b of this.bits) {
      const age = now - b.born;
      if (age < 0) continue;
      const t = age / b.life;
      const size = b.size * p;
      const x = gx + (b.x + b.vx * age) * cs;
      const y = gy + (b.y + b.vy * age + 0.5 * b.g * age * age) * cs;
      ctx.globalAlpha = t < 0.6 ? 1 : (1 - t) / 0.4;
      ctx.fillStyle = b.color;
      ctx.fillRect(Math.round(x - size / 2), Math.round(y - size / 2), size, size);
    }
    ctx.globalAlpha = 1;
  }

  private drawFlashes(now: number): void {
    const ctx = this.ctx;
    const { cs, p, gx, gy } = this;
    for (const f of this.flashes) {
      const age = now - f.born;
      if (age < 0) continue;
      const t = age / f.life;
      const half = (f.from + (f.to - f.from) * t) * cs;
      const cx = gx + (f.x + 0.5) * cs;
      const cy = gy + (f.y + 0.5) * cs;
      ctx.fillStyle = f.color;
      if (f.kind === "ring") {
        ctx.globalAlpha = 1 - t * t;
        const x0 = Math.round(cx - half);
        const y0 = Math.round(cy - half);
        const size = Math.round(2 * half);
        const th = Math.max(p, Math.round(p * (1.5 - t)));
        ctx.fillRect(x0, y0, size, th);
        ctx.fillRect(x0, y0 + size - th, size, th);
        ctx.fillRect(x0, y0, th, size);
        ctx.fillRect(x0 + size - th, y0, th, size);
      } else if (f.kind === "cross") {
        ctx.globalAlpha = 1 - t;
        const n = Math.max(1, Math.round(half / p));
        for (let k = -n; k <= n; k++) {
          ctx.fillRect(Math.round(cx + k * p - p / 2), Math.round(cy + k * p - p / 2), p, p);
          ctx.fillRect(Math.round(cx + k * p - p / 2), Math.round(cy - k * p - p / 2), p, p);
        }
      } else {
        // A shed segment: a chunk of the snake that shrinks into the berry left behind.
        ctx.globalAlpha = 1 - t * 0.5;
        const size = Math.max(p, Math.round(2 * half));
        ctx.fillRect(Math.round(cx - size / 2), Math.round(cy - size / 2 + t * p * 2), size, size);
      }
    }
    ctx.globalAlpha = 1;
  }
}

// ---------------------------------------------------------------- helpers

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function css(c: RGB): string {
  return `rgb(${Math.round(c[0])}, ${Math.round(c[1])}, ${Math.round(c[2])})`;
}

function shadesOf(hex: string): Shades {
  const c = hexToRgb(hex);
  return {
    base: hex,
    edge: css(mix(c, BLACK, 0.55)),
    light: css(mix(c, WHITE, 0.5)),
    ghost: css(mix(c, hexToRgb(PALETTE.ghost), 0.5)),
    ice: css(mix(c, hexToRgb(PALETTE.ice), 0.6)),
    iceEdge: css(mix(hexToRgb(PALETTE.iceDeep), BLACK, 0.35)),
    band: css(mix(c, BLACK, 0.18)),
    iceBand: css(mix(mix(c, hexToRgb(PALETTE.ice), 0.6), BLACK, 0.12)),
  };
}

function dirOf(dx: number, dy: number): Dir | null {
  if (dx > 0) return 1;
  if (dx < 0) return 3;
  if (dy > 0) return 2;
  if (dy < 0) return 0;
  return null;
}

/** A small, steady hash of a cell, for the floor's variety. */
function hash(x: number, y: number): number {
  let h = Math.imul(x + 0x9e37, 0x85ebca6b) ^ Math.imul(y + 0x7f4a, 0xc2b2ae35);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  return h >>> 0;
}

/**
 * The first `frac` of a square's edge, `th` pixels thick, from the middle of its top side
 * clockwise: (x, y) is its top-left corner and `size` its outer width.
 */
function perimeter(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, th: number, frac: number): void {
  if (frac <= 0) return;
  const s = size - th;
  const mid = x + Math.round(s / 2);
  // The corners of the stroke's top-left pixel, in order.
  const path: [number, number][] = [
    [mid, y],
    [x + s, y],
    [x + s, y + s],
    [x, y + s],
    [x, y],
    [mid, y],
  ];
  let rem = Math.round(frac * 4 * s);
  for (let k = 0; k + 1 < path.length && rem > 0; k++) {
    const [ax, ay] = path[k];
    const [bx, by] = path[k + 1];
    const len = Math.abs(bx - ax) + Math.abs(by - ay);
    const l = Math.min(rem, len);
    rem -= l;
    const sx = Math.sign(bx - ax);
    const sy = Math.sign(by - ay);
    const ex = ax + sx * l;
    const ey = ay + sy * l;
    const x0 = Math.min(ax, ex);
    const y0 = Math.min(ay, ey);
    ctx.fillRect(x0, y0, Math.abs(ex - ax) + th, Math.abs(ey - ay) + th);
  }
}
