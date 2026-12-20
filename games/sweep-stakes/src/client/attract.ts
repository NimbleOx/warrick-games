// The home screen's backdrop: a row of little boards sweeping themselves, on real no-guess fields
// from the same generator the server uses, opened down each field's solving order. It moves by
// the clock it's given, not by frames, and main.ts only calls it from requestAnimationFrame, so a
// hidden tab costs nothing; coming back, it picks up where it was rather than racing to catch up.
import { mulberry32, randomSeed, type Rng } from "@warrick/kit/shared/rng";
import { PLAYER_COLORS } from "../shared/constants";
import { generate } from "../shared/gen";
import { type Field, mineMask, neighbours, numbers, opening, spread } from "../shared/grid";
import { BG, spritesFor } from "./render";

const BW = 9;
const BH = 11;
const MINES = 14;
/** Cell states. */
const COVER = -1;
const STAKE = -2;
/** How long one opened cell's turf takes to lift (ms). */
const POP_MS = 220;

interface Demo {
  field: Field;
  mask: Uint8Array;
  nums: Uint8Array;
  /** -1 covered, -2 flagged, 0 to 8 open. */
  cells: Int8Array;
  /** When each cell opened (performance.now()), for its pop. */
  openedAt: Float64Array;
  next: number;
  nextAt: number;
  /** When the board was cleared, or -1. */
  doneAt: number;
  pace: number;
  color: string;
}

export class Attract {
  private ctx: CanvasRenderingContext2D;
  private demos: Demo[] = [];
  private rng: Rng = mulberry32(randomSeed());
  /** Cell size in device pixels, and the device pixel ratio. */
  private S = 16;
  private dpr = 1;
  private still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext("2d")!;
  }

  resize(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(w * this.dpr);
    this.canvas.height = Math.round(h * this.dpr);
    const cell = Math.max(10, Math.min(22, Math.floor(h / 22)));
    this.S = Math.round(cell * this.dpr);
    const count = Math.max(2, Math.min(6, Math.floor(w / (cell * (BW + 3)))));
    if (count !== this.demos.length) {
      const now = performance.now();
      this.demos = Array.from({ length: count }, (_, i) => this.fresh(i, now));
      // Open on boards that are part way through already.
      for (const d of this.demos) {
        const steps = Math.floor(d.field.order.length * (0.15 + this.rng() * 0.5));
        for (let k = 0; k < steps; k++) this.step(d, -1e9);
      }
    }
  }

  frame(now: number): void {
    if (!this.demos.length) this.resize();
    const { ctx, S } = this;
    const W = this.canvas.width;
    const H = this.canvas.height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, W, H);
    const sp = spritesFor(S);
    const n = this.demos.length;
    const gap = (W - n * BW * S) / (n + 1);
    this.demos.forEach((d, i) => {
      if (!this.still) this.advance(d, i, now);
      const x0 = Math.round(gap + i * (BW * S + gap));
      // Staggered up and down, so it reads as a field of plots rather than a table.
      const y0 = Math.round((H - BH * S) / 2 + (i % 2 ? 1 : -1) * S * 0.8);
      ctx.globalAlpha = 0.55;
      ctx.fillStyle = BG;
      ctx.fillRect(x0 - S / 4, y0 - S / 4, BW * S + S / 2, BH * S + S / 2);
      for (let c = 0; c < BW * BH; c++) {
        const x = x0 + (c % BW) * S;
        const y = y0 + Math.floor(c / BW) * S;
        const v = (c * 7 + (c >> 2) * 3) & 3;
        const s = d.cells[c];
        if (s >= 0) {
          ctx.drawImage(sp.earth[v], x, y);
          if (s) ctx.drawImage(sp.digits[s], x, y);
          const k = (now - d.openedAt[c]) / POP_MS;
          if (k < 0) ctx.drawImage(sp.turf[v], x, y);
          else if (k < 1 && !this.still) {
            const sz = Math.round(S * (1 - k));
            const off = Math.round((S - sz) / 2);
            ctx.drawImage(sp.turf[v], x + off, y + off - Math.round(k * S * 0.3), sz, sz);
          }
        } else {
          ctx.drawImage(sp.turf[v], x, y);
          if (s === STAKE) ctx.drawImage(sp.flag(d.color), x, y);
        }
      }
      if (d.doneAt >= 0) {
        // A sheen across a cleared board.
        const k = Math.min(1, (now - d.doneAt) / 900);
        ctx.fillStyle = `rgb(255 220 150 / ${0.25 * (1 - Math.abs(k * 2 - 1))})`;
        ctx.fillRect(x0, y0, BW * S, BH * S);
      }
    });
    ctx.globalAlpha = 1;
  }

  private fresh(i: number, now: number): Demo {
    const seed = Math.floor(this.rng() * 0x7fffffff);
    let field: Field;
    try {
      field = generate(BW, BH, MINES, seed);
    } catch {
      field = this.loose(seed);
    }
    const mask = mineMask(BW, BH, field.mines);
    const nums = numbers(BW, BH, mask);
    const cells = new Int8Array(BW * BH).fill(COVER);
    const openedAt = new Float64Array(BW * BH).fill(-1e9);
    for (const c of opening(field)) cells[c] = nums[c];
    return {
      field,
      mask,
      nums,
      cells,
      openedAt,
      next: 0,
      nextAt: now + 400 + this.rng() * 600,
      doneAt: -1,
      pace: 260 + this.rng() * 280,
      color: PLAYER_COLORS[(i * 3 + Math.floor(this.rng() * 8)) % PLAYER_COLORS.length],
    };
  }

  /** A field laid at random, should the generator ever fail: it only has to look right. */
  private loose(seed: number): Field {
    const rng = mulberry32(seed);
    const start = Math.floor(BH / 2) * BW + Math.floor(BW / 2);
    const near = neighbours(BW, BH)[start];
    const free = [...Array(BW * BH).keys()].filter((c) => c !== start && !near.includes(c));
    const mines: number[] = [];
    while (mines.length < MINES && free.length) mines.push(free.splice(Math.floor(rng() * free.length), 1)[0]);
    mines.sort((a, b) => a - b);
    const set = new Set(mines);
    return { w: BW, h: BH, mines, start, order: [...Array(BW * BH).keys()].filter((c) => !set.has(c)) };
  }

  private advance(d: Demo, i: number, now: number): void {
    if (d.doneAt >= 0) {
      if (now - d.doneAt > 2200) Object.assign(d, this.fresh(i, now));
      return;
    }
    // Back from a hidden tab: carry on from here, don't replay what was missed.
    if (now - d.nextAt > 1500) d.nextAt = now;
    if (now < d.nextAt) return;
    d.nextAt = now + d.pace * (0.6 + this.rng() * 0.8);
    this.step(d, now);
  }

  /** One move: now and then stake a mine beside the open ground; otherwise dig the next cell in order. */
  private step(d: Demo, now: number): void {
    const { cells, field } = d;
    if (this.rng() < 0.3) {
      const near = neighbours(BW, BH);
      for (const c of field.mines) {
        if (cells[c] === COVER && near[c].some((o) => cells[o] > 0)) {
          cells[c] = STAKE;
          return;
        }
      }
    }
    while (d.next < field.order.length && cells[field.order[d.next]] >= 0) d.next++;
    if (d.next >= field.order.length) {
      d.doneAt = now;
      return;
    }
    const opened = spread(BW, BH, d.nums, field.order[d.next], (c) => d.mask[c] === 1 || cells[c] >= 0 || cells[c] === STAKE);
    const from = opened[0];
    for (const c of opened) {
      cells[c] = d.nums[c];
      const dist = Math.max(Math.abs((c % BW) - (from % BW)), Math.abs(Math.floor(c / BW) - Math.floor(from / BW)));
      d.openedAt[c] = now + dist * 30;
    }
  }
}
