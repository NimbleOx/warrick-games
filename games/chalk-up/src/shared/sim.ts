/**
 * The balls' physics: a shot, run from the moment the cue strikes until every ball is at rest.
 *
 * The room runs a shot to rest to judge it, and every screen replays the same shot with this
 * same code to animate it, so the sim must give the same bits in every JavaScript engine: only
 * + − × ÷, Math.sqrt, abs, min, max, floor, round and imul here, with sin and cos from the kit's
 * `dmath` (a test reads this file and checks). No randomness but `rackBalls`' (a seeded rng).
 *
 * Motion is found exactly: within each tick the balls move in straight lines, and the sim finds
 * the earliest moment in the tick that any ball meets another ball, a cushion, a pocket's point
 * or a pocket's capture circle, moves every ball to that moment, resolves it and looks again. So
 * nothing passes through anything at any speed, and a cut is resolved at the true point of
 * contact. Friction is applied once a tick, at its start. See `PHYS` in `constants.ts` for the
 * model and its numbers.
 */
import { dcos, dsin, wrapAngle } from "@warrick/kit/shared/dmath";
import { shuffle, type Rng } from "@warrick/kit/shared/rng";
import { BALL_R, CUSHIONS, FOOT_SPOT, HEAD_SPOT, PHYS, POCKETS, TABLE_H, TABLE_W, TICK_HZ } from "./constants";
import { BALL_COUNT, CUE, EIGHT, type Balls, type Point, type Shot, type ShotOutcome } from "./types";

const DT = 1 / TICK_HZ;
const DIAM = 2 * BALL_R;
const DIAM2 = DIAM * DIAM;
/** A pair closing slower than this (as distance × speed) isn't a hit: it keeps rounding error from making contacts out of balls lying against each other. */
const CLOSING = 1e-4;
/** The same for a ball and a cushion, as a speed. */
const CLOSING_SPEED = 1e-6;
/** Overlaps smaller than this are left alone (balls racked touching, say). */
const OVERLAP_TOL = 1e-7;
/** Collisions resolved in one tick before the sim gives up looking and moves on (only a pile of frozen balls ever gets near it). */
const MAX_HITS = 256;

// ---------------------------------------------------------------------------------------------
// The table's geometry, flattened for the collision search. Built once from the constants.

const SEG_AX: number[] = [];
const SEG_AY: number[] = [];
const SEG_TX: number[] = [];
const SEG_TY: number[] = [];
const SEG_NX: number[] = [];
const SEG_NY: number[] = [];
const SEG_LEN: number[] = [];
const SEG_BOUNCE: number[] = [];
const PT_X: number[] = [];
const PT_Y: number[] = [];
for (const line of CUSHIONS) {
  for (let k = 0; k < line.length - 1; k++) {
    const a = line[k];
    const b = line[k + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.sqrt(dx * dx + dy * dy);
    SEG_AX.push(a.x);
    SEG_AY.push(a.y);
    SEG_TX.push(dx / len);
    SEG_TY.push(dy / len);
    // Clockwise round the table on screen (y down), the playing surface is on the right: (−dy, dx).
    SEG_NX.push(-dy / len);
    SEG_NY.push(dx / len);
    SEG_LEN.push(len);
    // The middle segment is the nose; the first and last are jaws.
    SEG_BOUNCE.push(k === 1 ? PHYS.cushionBounce : PHYS.jawBounce);
  }
  for (const p of line) {
    PT_X.push(p.x);
    PT_Y.push(p.y);
  }
}
const SEGS = SEG_AX.length;
const PTS = PT_X.length;
/** A ball whose centre is further than this from every edge of the table can't reach a cushion, a point or a pocket this tick (plus however far it moves). */
const EDGE_BAND = (() => {
  let band = BALL_R;
  for (const p of POCKETS) {
    const toX = p.x < TABLE_W / 2 ? p.x : TABLE_W - p.x;
    const toY = p.y < TABLE_H / 2 ? p.y : TABLE_H - p.y;
    band = Math.max(band, Math.min(toX, toY) + p.r);
  }
  for (let i = 0; i < PTS; i++) {
    const toX = Math.min(PT_X[i], TABLE_W - PT_X[i]);
    const toY = Math.min(PT_Y[i], TABLE_H - PT_Y[i]);
    band = Math.max(band, Math.min(toX, toY) + BALL_R);
  }
  return band + 1;
})();

// ---------------------------------------------------------------------------------------------
// Shots and racks.

/** The cue ball's starting speed for a power from 0 to 1: gentle at the bottom, a hard break at the top, finer control low down. */
export function shotSpeed(power: number): number {
  const p = power > 0 ? (power < 1 ? power : 1) : 0;
  return PHYS.minShot + (PHYS.maxShot - PHYS.minShot) * p * (0.4 + 0.6 * p);
}

/** x clamped to [lo, 1]; NaN (or not a number at all) is 0. */
function unit(x: number, lo: number): number {
  return typeof x === "number" && x === x ? Math.max(lo, Math.min(1, x)) : 0;
}

/** A shot with every field in range: a finite angle in (−π, π], power 0–1, spin inside the unit circle. */
export function clampShot(shot: Shot): Shot {
  const angle = Number.isFinite(shot.angle) ? wrapAngle(shot.angle) : 0;
  const power = unit(shot.power, 0);
  let spinX = unit(shot.spinX, -1);
  let spinY = unit(shot.spinY, -1);
  const s2 = spinX * spinX + spinY * spinY;
  if (s2 > 1) {
    const k = 1 / Math.sqrt(s2);
    spinX *= k;
    spinY *= k;
  }
  return { angle, power, spinX, spinY };
}

/**
 * A fresh rack. The cue ball on the head spot; fifteen balls in a tight triangle with its front
 * ball on the foot spot, pointing at the cue ball: the eight in the middle of the third row, a
 * solid and a stripe on the two back corners (which way round, and which ones, `rng` picks), the
 * rest shuffled. Neighbours touch.
 */
export function rackBalls(rng: Rng): Balls {
  const balls: Balls = [];
  for (let i = 0; i < BALL_COUNT; i++) balls.push({ x: 0, y: 0, on: true });
  balls[CUE].x = HEAD_SPOT.x;
  balls[CUE].y = HEAD_SPOT.y;
  const solids = shuffle(rng, [1, 2, 3, 4, 5, 6, 7]);
  const stripes = shuffle(rng, [9, 10, 11, 12, 13, 14, 15]);
  const solidLeft = rng() < 0.5;
  const rest = shuffle(rng, [...solids.slice(1), ...stripes.slice(1)]);
  const row = (DIAM * Math.sqrt(3)) / 2;
  let next = 0;
  for (let k = 0; k < 5; k++) {
    for (let j = 0; j <= k; j++) {
      let id: number;
      if (k === 2 && j === 1) id = EIGHT;
      else if (k === 4 && j === 0) id = solidLeft ? solids[0] : stripes[0];
      else if (k === 4 && j === 4) id = solidLeft ? stripes[0] : solids[0];
      else id = rest[next++];
      balls[id].x = FOOT_SPOT.x + k * row;
      balls[id].y = FOOT_SPOT.y + (j - k / 2) * DIAM;
    }
  }
  return balls;
}

// ---------------------------------------------------------------------------------------------
// The collision search, shared by the sim and the aiming guide.

const HIT_NONE = 0;
const HIT_BALL = 1;
const HIT_SEG = 2;
const HIT_POINT = 3;
const HIT_POCKET = 4;

/** The earliest thing that happens, as the search finds it. Module scratch, rebuilt on every search. */
const found = { t: 0, kind: HIT_NONE, i: 0, j: 0 };

/**
 * The earliest moment within `rem` that a moving ball meets another ball, a cushion's nose or
 * jaw, a pocket's point or a capture circle, into `found`. Balls at rest are only looked at as
 * something a moving ball might meet.
 */
function search(
  n: number,
  px: Float64Array,
  py: Float64Array,
  vx: Float64Array,
  vy: Float64Array,
  on: Uint8Array,
  rem: number,
): void {
  let best = rem;
  let kind = HIT_NONE;
  let bi = 0;
  let bj = 0;
  for (let i = 0; i < n; i++) {
    const ivx = vx[i];
    const ivy = vy[i];
    if (!on[i] || (ivx === 0 && ivy === 0)) continue;
    const ix = px[i];
    const iy = py[i];
    // Other balls: a pair of moving balls is looked at once, from the lower index.
    for (let j = 0; j < n; j++) {
      if (j === i || !on[j]) continue;
      if (j < i && (vx[j] !== 0 || vy[j] !== 0)) continue;
      const dx = px[j] - ix;
      const dy = py[j] - iy;
      const dvx = vx[j] - ivx;
      const dvy = vy[j] - ivy;
      const reach = DIAM + (Math.abs(dvx) + Math.abs(dvy)) * best;
      if (Math.abs(dx) > reach || Math.abs(dy) > reach) continue;
      const b = dx * dvx + dy * dvy;
      if (b > -CLOSING) continue;
      const c = dx * dx + dy * dy - DIAM2;
      let t: number;
      if (c <= 0) t = 0;
      else {
        const a = dvx * dvx + dvy * dvy;
        const disc = b * b - a * c;
        if (disc < 0) continue;
        t = (-b - Math.sqrt(disc)) / a;
      }
      if (t < best || (t === best && kind === HIT_NONE)) {
        best = t;
        kind = HIT_BALL;
        bi = i;
        bj = j;
      }
    }
    // The edges: only near one.
    const move = (Math.abs(ivx) + Math.abs(ivy)) * best + EDGE_BAND;
    if (ix > move && ix < TABLE_W - move && iy > move && iy < TABLE_H - move) continue;
    for (let s = 0; s < SEGS; s++) {
      const nx = SEG_NX[s];
      const ny = SEG_NY[s];
      const vn = ivx * nx + ivy * ny;
      if (vn > -CLOSING_SPEED) continue;
      const s0 = (ix - SEG_AX[s]) * nx + (iy - SEG_AY[s]) * ny;
      if (s0 < 0) continue;
      const t = s0 > BALL_R ? (s0 - BALL_R) / -vn : 0;
      if (t > best || (t === best && kind !== HIT_NONE)) continue;
      const q = (ix + ivx * t - SEG_AX[s]) * SEG_TX[s] + (iy + ivy * t - SEG_AY[s]) * SEG_TY[s];
      if (q < 0 || q > SEG_LEN[s]) continue;
      best = t;
      kind = HIT_SEG;
      bi = i;
      bj = s;
    }
    for (let p = 0; p < PTS; p++) {
      const dx = ix - PT_X[p];
      const dy = iy - PT_Y[p];
      const b = dx * ivx + dy * ivy;
      if (b > -CLOSING) continue;
      const c = dx * dx + dy * dy - BALL_R * BALL_R;
      let t: number;
      if (c <= 0) t = 0;
      else {
        const a = ivx * ivx + ivy * ivy;
        const disc = b * b - a * c;
        if (disc < 0) continue;
        t = (-b - Math.sqrt(disc)) / a;
      }
      if (t > best || (t === best && kind !== HIT_NONE)) continue;
      best = t;
      kind = HIT_POINT;
      bi = i;
      bj = p;
    }
    for (let k = 0; k < POCKETS.length; k++) {
      const pk = POCKETS[k];
      const dx = ix - pk.x;
      const dy = iy - pk.y;
      const c = dx * dx + dy * dy - pk.r * pk.r;
      let t: number;
      if (c <= 0) t = 0;
      else {
        const b = dx * ivx + dy * ivy;
        if (b >= 0) continue;
        const a = ivx * ivx + ivy * ivy;
        const disc = b * b - a * c;
        if (disc < 0) continue;
        t = (-b - Math.sqrt(disc)) / a;
      }
      if (t > best || (t === best && kind !== HIT_NONE)) continue;
      best = t;
      kind = HIT_POCKET;
      bi = i;
      bj = k;
    }
  }
  found.t = best;
  found.kind = kind;
  found.i = bi;
  found.j = bj;
}

// ---------------------------------------------------------------------------------------------
// The sim.

export type SimEventKind = "strike" | "ball" | "cushion" | "pot";

/**
 * Something that happened on a step, for sounds and effects.
 * - `strike`: the cue struck the cue ball (a: 0, b: −1), on the first step.
 * - `ball`: two balls met (a < b, so a is 0 when the cue ball is one of them).
 * - `cushion`: ball a met a cushion, a jaw or a pocket's point (b: −1).
 * - `pot`: ball a dropped into pocket b.
 * `speed`: how hard, in units a second (the closing speed, or the ball's speed as it dropped).
 */
export interface SimEvent {
  tick: number;
  kind: SimEventKind;
  a: number;
  b: number;
  speed: number;
}

/** A ball as the screen draws it on a tick. */
export interface BallView {
  x: number;
  y: number;
  /** Still on the table. */
  on: boolean;
  vx: number;
  vy: number;
  /**
   * How far the ball's surface has rolled since the shot began (the integral of its roll
   * velocity): turn the ball's markings by this over BALL_R radians.
   */
  rollX: number;
  rollY: number;
  /** The pocket it dropped into, or −1; and the tick it dropped on (its x and y are where it entered the capture circle). */
  pocket: number;
  potTick: number;
}

/**
 * One shot, stepped a tick at a time. `new ShotSim(balls, shot)` copies the balls (and nudges
 * apart any that overlap by a hair); each `step()` runs one tick and says whether anything is
 * still moving. Once `done`, `outcome()` has the result.
 */
export class ShotSim {
  /** Ticks stepped so far. */
  tick = 0;
  /** Every ball is at rest (or the tick cap was reached). */
  done = false;
  /** What happened on the last step. */
  readonly events: SimEvent[] = [];
  readonly shot: Shot;
  readonly n: number;

  private readonly px: Float64Array;
  private readonly py: Float64Array;
  private readonly vx: Float64Array;
  private readonly vy: Float64Array;
  private readonly wx: Float64Array;
  private readonly wy: Float64Array;
  private readonly rollX: Float64Array;
  private readonly rollY: Float64Array;
  private readonly on: Uint8Array;
  private readonly pocket: Int8Array;
  private readonly potTick: Int32Array;
  /** The cue ball's side spin: its surface speed about the vertical axis (negative is right-hand side). */
  private side = 0;
  private firstHit: number | null = null;
  private railAfterHit = false;
  private readonly potted: number[] = [];
  private readonly pockets: number[] = [];
  private readonly speed: number;

  constructor(balls: Balls, shot: Shot) {
    const n = balls.length;
    this.n = n;
    this.px = new Float64Array(n);
    this.py = new Float64Array(n);
    this.vx = new Float64Array(n);
    this.vy = new Float64Array(n);
    this.wx = new Float64Array(n);
    this.wy = new Float64Array(n);
    this.rollX = new Float64Array(n);
    this.rollY = new Float64Array(n);
    this.on = new Uint8Array(n);
    this.pocket = new Int8Array(n).fill(-1);
    this.potTick = new Int32Array(n).fill(-1);
    for (let i = 0; i < n; i++) {
      const b = balls[i];
      const ok = b.on && Number.isFinite(b.x) && Number.isFinite(b.y);
      this.px[i] = ok ? b.x : 0;
      this.py[i] = ok ? b.y : 0;
      this.on[i] = ok ? 1 : 0;
    }
    this.separate();
    this.shot = clampShot(shot);
    this.speed = shotSpeed(this.shot.power);
    if (!this.on[CUE]) {
      this.done = true;
      return;
    }
    const dx = dcos(this.shot.angle);
    const dy = dsin(this.shot.angle);
    const v = this.speed;
    this.vx[CUE] = dx * v;
    this.vy[CUE] = dy * v;
    const w = this.shot.spinY * PHYS.spinRoll * v;
    this.wx[CUE] = dx * w;
    this.wy[CUE] = dy * w;
    this.side = -this.shot.spinX * PHYS.sideSpin * v;
  }

  /** One tick. False once every ball is at rest (and from then on, without stepping). */
  step(): boolean {
    this.events.length = 0;
    if (this.done) return false;
    if (this.tick === 0) this.events.push({ tick: 0, kind: "strike", a: CUE, b: -1, speed: this.speed });
    this.tick++;
    this.friction();
    this.move();
    if (this.tick >= PHYS.maxTicks) {
      this.vx.fill(0);
      this.vy.fill(0);
      this.wx.fill(0);
      this.wy.fill(0);
      this.side = 0;
    }
    this.done = true;
    for (let i = 0; i < this.n; i++) {
      if (this.on[i] && (this.vx[i] !== 0 || this.vy[i] !== 0 || this.wx[i] !== 0 || this.wy[i] !== 0)) {
        this.done = false;
        break;
      }
    }
    return !this.done;
  }

  /** Every ball as it is now, for drawing. */
  view(): BallView[] {
    const out: BallView[] = [];
    for (let i = 0; i < this.n; i++) {
      out.push({
        x: this.px[i],
        y: this.py[i],
        on: this.on[i] === 1,
        vx: this.vx[i],
        vy: this.vy[i],
        rollX: this.rollX[i],
        rollY: this.rollY[i],
        pocket: this.pocket[i],
        potTick: this.potTick[i],
      });
    }
    return out;
  }

  /** The balls as they lie now (potted ones `on: false`). */
  balls(): Balls {
    const out: Balls = [];
    for (let i = 0; i < this.n; i++) out.push({ x: this.px[i], y: this.py[i], on: this.on[i] === 1 });
    return out;
  }

  /** What the shot did. Meant for once it's `done` (before then, it's what it has done so far). */
  outcome(): ShotOutcome {
    return {
      balls: this.balls(),
      ticks: this.tick,
      firstHit: this.firstHit,
      potted: this.potted.slice(),
      pockets: this.pockets.slice(),
      railAfterHit: this.railAfterHit,
    };
  }

  /** Cloth friction for one tick: sliding balls are pulled towards rolling, rolling ones slow down. */
  private friction(): void {
    const { vx, vy, wx, wy } = this;
    const slide = PHYS.slide * DT;
    const stop2 = PHYS.stopSpeed * PHYS.stopSpeed;
    for (let i = 0; i < this.n; i++) {
      if (!this.on[i]) continue;
      const ux = vx[i] - wx[i];
      const uy = vy[i] - wy[i];
      if (ux === 0 && uy === 0) {
        const s2 = vx[i] * vx[i] + vy[i] * vy[i];
        if (s2 === 0) continue;
        const s = Math.sqrt(s2);
        const ns = s - (PHYS.roll + PHYS.rollDrag * s) * DT;
        if (ns <= PHYS.stopSpeed) {
          vx[i] = vy[i] = wx[i] = wy[i] = 0;
        } else {
          const k = ns / s;
          vx[i] *= k;
          vy[i] *= k;
          wx[i] = vx[i];
          wy[i] = vy[i];
        }
      } else {
        const u = Math.sqrt(ux * ux + uy * uy);
        if (u <= 3.5 * slide) {
          // The slip runs out within the tick: it rolls at (5v + 2w) / 7, as a sphere does.
          const rx = (5 * vx[i] + 2 * wx[i]) / 7;
          const ry = (5 * vy[i] + 2 * wy[i]) / 7;
          vx[i] = wx[i] = rx;
          vy[i] = wy[i] = ry;
        } else {
          const kx = (slide * ux) / u;
          const ky = (slide * uy) / u;
          vx[i] -= kx;
          vy[i] -= ky;
          wx[i] += 2.5 * kx;
          wy[i] += 2.5 * ky;
        }
        if (vx[i] * vx[i] + vy[i] * vy[i] < stop2 && wx[i] * wx[i] + wy[i] * wy[i] < stop2) {
          vx[i] = vy[i] = wx[i] = wy[i] = 0;
        }
      }
    }
    if (this.side !== 0) {
      this.side -= this.side * PHYS.sideDecay * DT;
      if (vx[CUE] === 0 && vy[CUE] === 0 && wx[CUE] === 0 && wy[CUE] === 0) this.side = 0;
    }
  }

  /** Moves every ball through one tick, resolving each collision at the moment it happens. */
  private move(): void {
    let rem = DT;
    for (let hits = 0; ; hits++) {
      if (hits >= MAX_HITS) {
        this.advance(rem);
        this.separate();
        return;
      }
      search(this.n, this.px, this.py, this.vx, this.vy, this.on, rem);
      if (found.kind === HIT_NONE) {
        this.advance(rem);
        return;
      }
      const t = found.t;
      const kind = found.kind;
      const i = found.i;
      const j = found.j;
      this.advance(t);
      rem -= t;
      if (kind === HIT_BALL) this.hitBall(i, j);
      else if (kind === HIT_SEG) this.hitCushion(i, SEG_NX[j], SEG_NY[j], SEG_BOUNCE[j]);
      else if (kind === HIT_POINT) {
        const dx = this.px[i] - PT_X[j];
        const dy = this.py[i] - PT_Y[j];
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d > 0) this.hitCushion(i, dx / d, dy / d, PHYS.jawBounce);
        else this.pot(i, nearestPocket(this.px[i], this.py[i]));
      } else this.pot(i, j);
    }
  }

  private advance(t: number): void {
    if (t <= 0) return;
    for (let i = 0; i < this.n; i++) {
      if (!this.on[i]) continue;
      this.px[i] += this.vx[i] * t;
      this.py[i] += this.vy[i] * t;
      this.rollX[i] += this.wx[i] * t;
      this.rollY[i] += this.wy[i] * t;
    }
  }

  private hitBall(i: number, j: number): void {
    const { px, py, vx, vy } = this;
    const dx = px[j] - px[i];
    const dy = py[j] - py[i];
    const d = Math.sqrt(dx * dx + dy * dy);
    const nx = d > 0 ? dx / d : 1;
    const ny = d > 0 ? dy / d : 0;
    const closing = (vx[i] - vx[j]) * nx + (vy[i] - vy[j]) * ny;
    if (closing <= 0) return;
    const k = ((1 + PHYS.ballBounce) / 2) * closing;
    vx[i] -= k * nx;
    vy[i] -= k * ny;
    vx[j] += k * nx;
    vy[j] += k * ny;
    const a = i < j ? i : j;
    const b = i < j ? j : i;
    if (a === CUE && this.firstHit === null) this.firstHit = b;
    this.events.push({ tick: this.tick, kind: "ball", a, b, speed: closing });
  }

  /** Ball i meets a cushion whose surface faces (nx, ny) (towards the ball). */
  private hitCushion(i: number, nx: number, ny: number, bounce: number): void {
    const { vx, vy, wx, wy } = this;
    const vn = vx[i] * nx + vy[i] * ny;
    if (vn >= 0) return;
    // Along the cushion: t = n turned a quarter turn.
    const tx = -ny;
    const ty = nx;
    let vt = (vx[i] * tx + vy[i] * ty) * PHYS.cushionSlip;
    let wt = (wx[i] * tx + wy[i] * ty) * PHYS.cushionSlip;
    const wn = wx[i] * nx + wy[i] * ny;
    if (i === CUE && this.side !== 0) {
      // Side spin: the ball's surface slides along the cushion at −side; the cushion grips it
      // and kicks the ball the other way, using up some of the spin.
      const limit = PHYS.sideGripMax * (1 + bounce) * -vn;
      const kick = Math.max(-limit, Math.min(limit, PHYS.sideGrip * this.side));
      vt += kick;
      wt += kick;
      this.side -= 2.5 * kick;
    }
    const vn2 = -bounce * vn;
    const wn2 = -bounce * wn;
    vx[i] = vn2 * nx + vt * tx;
    vy[i] = vn2 * ny + vt * ty;
    wx[i] = wn2 * nx + wt * tx;
    wy[i] = wn2 * ny + wt * ty;
    if (this.firstHit !== null) this.railAfterHit = true;
    this.events.push({ tick: this.tick, kind: "cushion", a: i, b: -1, speed: -vn });
  }

  private pot(i: number, k: number): void {
    const s = Math.sqrt(this.vx[i] * this.vx[i] + this.vy[i] * this.vy[i]);
    this.on[i] = 0;
    this.vx[i] = this.vy[i] = this.wx[i] = this.wy[i] = 0;
    if (i === CUE) this.side = 0;
    this.pocket[i] = k;
    this.potTick[i] = this.tick;
    this.potted.push(i);
    this.pockets.push(k);
    this.events.push({ tick: this.tick, kind: "pot", a: i, b: k, speed: s });
  }

  /**
   * Pushes apart balls that overlap, and out of cushions they've sunk into: at the start (balls
   * placed a hair too close), and if a tick ever runs out of collisions to resolve.
   */
  private separate(): void {
    const { px, py, on, n } = this;
    for (let pass = 0; pass < 4; pass++) {
      let moved = false;
      for (let i = 0; i < n; i++) {
        if (!on[i]) continue;
        for (let j = i + 1; j < n; j++) {
          if (!on[j]) continue;
          const dx = px[j] - px[i];
          const dy = py[j] - py[i];
          const d2 = dx * dx + dy * dy;
          if (d2 >= DIAM2 - OVERLAP_TOL) continue;
          const d = Math.sqrt(d2);
          const nx = d > 0 ? dx / d : 1;
          const ny = d > 0 ? dy / d : 0;
          const push = (DIAM - d) / 2;
          px[i] -= nx * push;
          py[i] -= ny * push;
          px[j] += nx * push;
          py[j] += ny * push;
          moved = true;
        }
        for (let s = 0; s < SEGS; s++) {
          const s0 = (px[i] - SEG_AX[s]) * SEG_NX[s] + (py[i] - SEG_AY[s]) * SEG_NY[s];
          if (s0 < 0 || s0 >= BALL_R - OVERLAP_TOL) continue;
          const q = (px[i] - SEG_AX[s]) * SEG_TX[s] + (py[i] - SEG_AY[s]) * SEG_TY[s];
          if (q < 0 || q > SEG_LEN[s]) continue;
          px[i] += SEG_NX[s] * (BALL_R - s0);
          py[i] += SEG_NY[s] * (BALL_R - s0);
          moved = true;
        }
        for (let p = 0; p < PTS; p++) {
          const dx = px[i] - PT_X[p];
          const dy = py[i] - PT_Y[p];
          const d2 = dx * dx + dy * dy;
          if (d2 >= BALL_R * BALL_R - OVERLAP_TOL || d2 === 0) continue;
          const d = Math.sqrt(d2);
          px[i] = PT_X[p] + (dx / d) * BALL_R;
          py[i] = PT_Y[p] + (dy / d) * BALL_R;
          moved = true;
        }
      }
      if (!moved) return;
    }
  }
}

function nearestPocket(x: number, y: number): number {
  let best = 0;
  let bestD = Infinity;
  for (let k = 0; k < POCKETS.length; k++) {
    const dx = x - POCKETS[k].x;
    const dy = y - POCKETS[k].y;
    const d = dx * dx + dy * dy;
    if (d < bestD) {
      bestD = d;
      best = k;
    }
  }
  return best;
}

/** A shot run to rest. */
export function runShot(balls: Balls, shot: Shot): ShotOutcome {
  const sim = new ShotSim(balls, shot);
  while (sim.step());
  return sim.outcome();
}

// ---------------------------------------------------------------------------------------------
// The aiming guide.

/** Where a cue ball sent along an angle first meets something, by geometry alone (no friction, no spin). */
export interface AimTrace {
  /** The cue ball's centre at that moment. */
  x: number;
  y: number;
  /** What it meets: a ball, a cushion (or jaw, or a pocket's point), or a pocket it runs into. */
  hit: "ball" | "cushion" | "pocket";
  /** The ball it meets, or null. */
  ball: number | null;
  /** The pocket it runs into, or −1. */
  pocket: number;
  /** For a ball: the way the object ball leaves (along the line of centres). Otherwise null. */
  objDir: Point | null;
  /**
   * For a ball: the way the cue ball is deflected, along the tangent line (null on a full hit,
   * when it stops). For a cushion: the way it comes off (the sim's bounce, without spin).
   */
  cueDir: Point | null;
}

const traceX = new Float64Array(BALL_COUNT);
const traceY = new Float64Array(BALL_COUNT);
const traceVX = new Float64Array(BALL_COUNT);
const traceVY = new Float64Array(BALL_COUNT);
const traceOn = new Uint8Array(BALL_COUNT);

/**
 * The aiming guide: where the cue ball, sent at `angle` from where it lies (or from `from`, with
 * ball in hand), first meets a ball, a cushion or a pocket. It uses the sim's own collision
 * search, so for a plain shot it agrees with the sim's `firstHit` (if the shot is hard enough to
 * get there).
 */
export function traceAim(balls: Balls, angle: number, from?: Point): AimTrace {
  const n = Math.min(balls.length, BALL_COUNT);
  for (let i = 0; i < BALL_COUNT; i++) {
    const b = i < n ? balls[i] : null;
    traceOn[i] = b && b.on ? 1 : 0;
    traceX[i] = b ? b.x : 0;
    traceY[i] = b ? b.y : 0;
    traceVX[i] = 0;
    traceVY[i] = 0;
  }
  if (from) {
    traceX[CUE] = from.x;
    traceY[CUE] = from.y;
  }
  traceOn[CUE] = 1;
  const a = Number.isFinite(angle) ? wrapAngle(angle) : 0;
  const dx = dcos(a);
  const dy = dsin(a);
  traceVX[CUE] = dx;
  traceVY[CUE] = dy;
  // Nothing on the table is further than this from anything else.
  search(BALL_COUNT, traceX, traceY, traceVX, traceVY, traceOn, 4 * (TABLE_W + TABLE_H));
  const t = found.kind === HIT_NONE ? 0 : found.t;
  const x = traceX[CUE] + dx * t;
  const y = traceY[CUE] + dy * t;
  if (found.kind === HIT_BALL) {
    const j = found.j;
    let nx = traceX[j] - x;
    let ny = traceY[j] - y;
    const d = Math.sqrt(nx * nx + ny * ny);
    nx /= d;
    ny /= d;
    const along = dx * nx + dy * ny;
    let cx = dx - along * nx;
    let cy = dy - along * ny;
    const c = Math.sqrt(cx * cx + cy * cy);
    let cueDir: Point | null = null;
    if (c > 1e-9) {
      cx /= c;
      cy /= c;
      cueDir = { x: cx, y: cy };
    }
    return { x, y, hit: "ball", ball: j, pocket: -1, objDir: { x: nx, y: ny }, cueDir };
  }
  if (found.kind === HIT_POCKET) return { x, y, hit: "pocket", ball: null, pocket: found.j, objDir: null, cueDir: null };
  let nx = 0;
  let ny = 0;
  let bounce: number = PHYS.cushionBounce;
  if (found.kind === HIT_SEG) {
    nx = SEG_NX[found.j];
    ny = SEG_NY[found.j];
    bounce = SEG_BOUNCE[found.j];
  } else if (found.kind === HIT_POINT) {
    nx = x - PT_X[found.j];
    ny = y - PT_Y[found.j];
    const d = Math.sqrt(nx * nx + ny * ny);
    nx /= d;
    ny /= d;
    bounce = PHYS.jawBounce;
  }
  if (found.kind === HIT_NONE) return { x, y, hit: "cushion", ball: null, pocket: -1, objDir: null, cueDir: null };
  const vn = dx * nx + dy * ny;
  const vt = (dx * -ny + dy * nx) * PHYS.cushionSlip;
  let ox = -bounce * vn * nx + vt * -ny;
  let oy = -bounce * vn * ny + vt * nx;
  const o = Math.sqrt(ox * ox + oy * oy);
  ox /= o;
  oy /= o;
  return { x, y, hit: "cushion", ball: null, pocket: -1, objDir: null, cueDir: { x: ox, y: oy } };
}

// ---------------------------------------------------------------------------------------------
// Hashes, for golden tests and for checking that two runs agree.

function fnv(nums: number[]): string {
  const bytes = new Uint8Array(new Float64Array(nums).buffer);
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 0x01000193);
  return (h >>> 0).toString(16).padStart(8, "0");
}

function ballNumbers(balls: Balls, into: number[]): void {
  for (const b of balls) into.push(b.x, b.y, b.on ? 1 : 0);
}

/** FNV-1a over the balls' bits: any difference at all changes it. */
export function ballsHash(balls: Balls): string {
  const nums: number[] = [];
  ballNumbers(balls, nums);
  return fnv(nums);
}

/** The same over a whole outcome. */
export function outcomeHash(o: ShotOutcome): string {
  const nums: number[] = [o.ticks, o.firstHit ?? -1, o.railAfterHit ? 1 : 0, o.potted.length];
  for (let k = 0; k < o.potted.length; k++) nums.push(o.potted[k], o.pockets[k]);
  ballNumbers(o.balls, nums);
  return fnv(nums);
}
