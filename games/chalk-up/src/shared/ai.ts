/**
 * The CPU player. It plans by trying: geometry proposes shots (each ball it may hit into each
 * pocket, through the ghost-ball point; a few paces and spins; with the cue ball in hand, places
 * behind the ball on the line to the pocket), the sim plays the promising ones on the true table,
 * and the rules' `judge` (through `applyShot`) says what each would be worth. Then the CPU's
 * execution is off by a random error that depends on its level, and that shot, error and all, is
 * what it returns. Levels differ in that error and in how much care they take: how many shots
 * they try, whether they think about where the cue ball stops, and whether they play safe.
 *
 * Only `rng` decides anything by chance, so a seed replays a CPU exactly. Only the worker and the
 * home screen's demo run this, so it may use any maths; the sim is the truth.
 */
import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { BALL_R, FOOT_SPOT, HEAD_X, PHYS, POCKETS, TABLE_H, TABLE_W } from "./constants";
import { applyShot, canPlaceCue, legalFirstHits, nearestCuePlace } from "./rules";
import { runShot, traceAim } from "./sim";
import { CUE, type Balls, type Point, type Rack, type Shot, type Side } from "./types";

/** What a CPU does with its turn: the shot, and where it puts the cue ball first if it has it in hand. */
export interface CpuShot {
  shot: Shot;
  cue?: Point;
}

interface Level {
  /** The standard deviation of its aim, in radians, on a soft shot (a hard one is up to 60% worse). */
  aim: number;
  /** ... of its power, as a share of the power. */
  power: number;
  /** ... of its spin. */
  spin: number;
  /** Pots it plays through the sim (the most promising by geometry). */
  pots: number;
  /** Object-ball speeds at the pocket it tries for each pot (units a second). */
  paces: number[];
  /** Follow and draw it tries for each pot. */
  spins: number[];
  /** The best few it plays again just off line, to see what a miss leaves. */
  robust: number;
  /** How much it cares about its next shot (0 to 1), and about the opponent's. */
  position: number;
  defence: number;
  /** Safeties it tries when no pot looks worth it (0: it never plays safe), and the softest-first powers. */
  safeties: number;
  safetyPowers: number[];
  /** A pot whose expected value is below this is weighed against a safety. */
  safeBelow: number;
  /** Angles in the sweep it falls back on when it can't see a legal ball. */
  kicks: number;
  /** Breaks it tries. */
  breaks: number;
  /** With the cue ball in hand: how far behind the ghost ball it places it, and at what cut angles. */
  placeDist: number[];
  placeCut: number[];
  /** A hard limit on sims per decision. */
  maxSims: number;
  /** The chance it settles for its second choice. */
  slip: number;
}

// Tuned against the measurements in `test/ai-measure.test.ts` (MEASURE=1).
const LEVELS: Record<CpuLevel, Level> = {
  easy: {
    aim: 0.006,
    power: 0.14,
    spin: 0.15,
    pots: 4,
    paces: [450],
    spins: [0],
    robust: 0,
    position: 0,
    defence: 0,
    safeties: 0,
    safetyPowers: [],
    safeBelow: -Infinity,
    kicks: 24,
    breaks: 3,
    placeDist: [150],
    placeCut: [0],
    maxSims: 40,
    slip: 0.3,
  },
  normal: {
    aim: 0.0036,
    power: 0.07,
    spin: 0.08,
    pots: 6,
    paces: [150, 500],
    spins: [0],
    robust: 3,
    position: 0.4,
    defence: 0.4,
    safeties: 2,
    safetyPowers: [0.25],
    safeBelow: 0,
    kicks: 36,
    breaks: 6,
    placeDist: [100],
    placeCut: [0, 0.3, -0.3],
    maxSims: 80,
    slip: 0.08,
  },
  hard: {
    aim: 0.003,
    power: 0.04,
    spin: 0.04,
    pots: 8,
    paces: [100, 350, 900],
    spins: [0, -0.6, 0.6],
    robust: 5,
    position: 1,
    defence: 1,
    safeties: 4,
    safetyPowers: [0.15, 0.3],
    safeBelow: 80,
    kicks: 48,
    breaks: 10,
    placeDist: [70, 150],
    placeCut: [0, 0.3, -0.3],
    maxSims: 150,
    slip: 0,
  },
};

/** Values of an outcome, before position: winning, losing, keeping the table, handing it over, a foul. */
const WIN = 1000;
const KEEP = 200;
const PER_POT = 10;
const GIVE = -40;
const FOUL = -200;
/** The opponent's aim, as the CPU reckons their chances. */
const THEIR_AIM = 0.0035;

const R = BALL_R;
const DIAM = 2 * R;
/** How far a moving ball's centre must pass from another's: touching, and a little to spare for its aim. */
const CLEAR = DIAM + 1.5;
/** No cut thinner than this is tried (its cosine). */
const MAX_CUT_COS = Math.cos((80 * Math.PI) / 180);

/** Counts sims, for measurement. */
export const cpuStats = { sims: 0 };

// ---------------------------------------------------------------------------------------------
// Pace: how hard to hit for a ball to arrive somewhere at a given speed, from the sim's friction.

/**
 * How far a ball covers from speed v0 (with roll velocity k·v0 along it) until it's down to va.
 * It slides first, losing PHYS.slide a second while its slip dies 3.5 times as fast, then rolls,
 * losing roll + rollDrag·v a second: the same model as the sim, without its ticks.
 */
function distToSpeed(v0: number, k: number, va: number): number {
  const slip = v0 * (1 - k);
  let vEnd = v0;
  if (slip > 0) vEnd = v0 - slip / 3.5;
  if (va >= vEnd) return (v0 * v0 - va * va) / (2 * PHYS.slide);
  const slideD = (v0 * v0 - vEnd * vEnd) / (2 * PHYS.slide);
  const c = PHYS.rollDrag;
  const r = PHYS.roll;
  return slideD + (vEnd - va - (r / c) * Math.log((r + c * vEnd) / (r + c * va))) / c;
}

/** The starting speed for a ball to cover `dist` and still be going at `va`. */
function speedFor(dist: number, va: number, k: number): number {
  if (dist <= 0) return va;
  let lo = va;
  let hi = 12000;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (distToSpeed(mid, k, va) >= dist) hi = mid;
    else lo = mid;
  }
  return hi;
}

/** The power that gives a cue-ball speed: `shotSpeed` turned round. */
function powerFor(speed: number): number {
  const q = Math.max(0, Math.min(1, (speed - PHYS.minShot) / (PHYS.maxShot - PHYS.minShot)));
  return Math.min(1, (-0.4 + Math.sqrt(0.16 + 2.4 * q)) / 1.2);
}

// ---------------------------------------------------------------------------------------------
// Geometry.

/** The square of the distance from (px, py) to the segment from a to b. */
function segDist2(ax: number, ay: number, bx: number, by: number, px: number, py: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const qx = ax + dx * t - px;
  const qy = ay + dy * t - py;
  return qx * qx + qy * qy;
}

/** A ball can roll from a to b without touching any ball but those skipped. */
function clearPath(balls: Balls, ax: number, ay: number, bx: number, by: number, skipA: number, skipB: number): boolean {
  for (let id = 0; id < balls.length; id++) {
    if (id === skipA || id === skipB || !balls[id].on) continue;
    if (segDist2(ax, ay, bx, by, balls[id].x, balls[id].y) < CLEAR * CLEAR) return false;
  }
  return true;
}

/** erf, to within 1.5e-7 (Abramowitz and Stegun 7.1.26). */
function erf(x: number): number {
  const s = x < 0 ? -1 : 1;
  const a = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * a);
  const y =
    1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a);
  return s * y;
}

/** The chance an aim error with deviation sigma stays within ±tol. */
function chance(tol: number, sigma: number): number {
  return erf(tol / (sigma * Math.SQRT2));
}

/**
 * An object ball's way into a pocket: where to send it (`tx, ty`, which the CPU found by rolling
 * balls into each pocket at every angle: a ball coming in off the axis drops best aimed a little
 * to the far side), the ghost-ball point, and how far either side of that line it may stray.
 */
interface ObjLine {
  o: number;
  k: number;
  dx: number;
  dy: number;
  gx: number;
  gy: number;
  /** How far it rolls before it drops. */
  dist: number;
  /** The lateral miss it gets away with at the pocket. */
  half: number;
}

function objLine(balls: Balls, o: number, k: number): ObjLine | null {
  const b = balls[o];
  const pk = POCKETS[k];
  const corner = k !== 1 && k !== 4;
  let tx = pk.x;
  let ty = pk.y;
  let dx = 0;
  let dy = 0;
  let deg = 0;
  // Twice: the aim point depends on the angle, which depends a little on the aim point.
  for (let pass = 0; pass < 2; pass++) {
    dx = tx - b.x;
    dy = ty - b.y;
    const d = Math.hypot(dx, dy);
    if (d < 1e-6) return null;
    dx /= d;
    dy /= d;
    deg = (Math.atan2(pk.ux * dy - pk.uy * dx, pk.ux * dx + pk.uy * dy) * 180) / Math.PI;
    if (Math.abs(deg) > (corner ? 46 : 60)) return null;
    const shift = corner ? Math.max(-8.5, Math.min(8.5, 0.4 * deg)) : 0.35 * deg;
    tx = pk.x - dy * shift;
    ty = pk.y + dx * shift;
  }
  const half = corner ? 16 : Math.max(3, 20 - 0.0037 * deg * deg);
  const gx = b.x - dx * DIAM;
  const gy = b.y - dy * DIAM;
  if (gx < R || gx > TABLE_W - R || gy < R || gy > TABLE_H - R) return null;
  if (!clearPath(balls, b.x, b.y, tx, ty, o, CUE)) return null;
  const dist = Math.max(0, Math.hypot(tx - b.x, ty - b.y) - pk.r * 0.6);
  return { o, k, dx, dy, gx, gy, dist, half };
}

/** A pot from a cue-ball place: the object line, the cue's aim, the cut and the aim error it gets away with. */
interface Pot {
  line: ObjLine;
  cue: Point;
  angle: number;
  cos: number;
  /** From the cue ball to the ghost ball. */
  cueDist: number;
  /** The aim error that still pots it. */
  tol: number;
}

function potFrom(balls: Balls, line: ObjLine, cx: number, cy: number): Pot | null {
  const ex = line.gx - cx;
  const ey = line.gy - cy;
  const cueDist = Math.hypot(ex, ey);
  if (cueDist < 0.5) return null;
  const cos = (ex * line.dx + ey * line.dy) / cueDist;
  if (cos < MAX_CUT_COS) return null;
  if (!clearPath(balls, cx, cy, line.gx, line.gy, CUE, line.o)) return null;
  const b = balls[line.o];
  // An aim error e moves the contact sideways by about e times the distance to the object ball,
  // which turns the object ball by that over 2R·cos(cut); it may turn by half/dist.
  const toObj = Math.hypot(b.x - cx, b.y - cy);
  const objTol = line.half / Math.max(line.dist, 30);
  const tol = (objTol * DIAM * cos) / Math.max(toObj, 1);
  return { line, cue: { x: cx, y: cy }, angle: Math.atan2(ey, ex), cos, cueDist, tol };
}

/** Every pot on from where the cue ball lies. */
function potsFrom(balls: Balls, legal: number[]): Pot[] {
  const out: Pot[] = [];
  const c = balls[CUE];
  for (const o of legal) {
    for (let k = 0; k < POCKETS.length; k++) {
      const line = objLine(balls, o, k);
      if (!line) continue;
      const pot = potFrom(balls, line, c.x, c.y);
      if (pot) out.push(pot);
    }
  }
  return out;
}

/** The best chance of a pot for whoever shoots next on this rack, with an aim this good. */
function ease(rack: Rack, sigma: number): number {
  if (!rack.balls[CUE].on) return 0;
  let best = 0;
  for (const pot of potsFrom(rack.balls, legalFirstHits(rack))) {
    const p = chance(pot.tol, sigma);
    if (p > best) best = p;
  }
  return best;
}

// ---------------------------------------------------------------------------------------------
// Trying shots.

interface Ctx {
  rack: Rack;
  me: Side;
  level: Level;
  rng: () => number;
  sims: number;
}

/** A shot the CPU has tried, and what it reckons it's worth. */
interface Option {
  shot: Shot;
  cue: Point | null;
  /** The value of the shot as aimed. */
  value: number;
  /** Its expected value, allowing for a miss. */
  ev: number;
  /** For a pot: its chance with this CPU's aim, and the aim error that still pots it. */
  p: number;
  tol: number;
  pot: boolean;
}

function withCue(balls: Balls, cue: Point | null): Balls {
  if (!cue) return balls;
  const out = balls.slice();
  out[CUE] = { x: cue.x, y: cue.y, on: true };
  return out;
}

/** Plays a shot through the sim and scores what it leaves. */
function tryShot(ctx: Ctx, balls: Balls, shot: Shot): number {
  ctx.sims++;
  cpuStats.sims++;
  const outcome = runShot(balls, shot);
  const after: Rack = { ...ctx.rack, balls };
  const verdict = applyShot(after, outcome);
  const L = ctx.level;
  if (verdict.winner !== null) return verdict.winner === ctx.me ? WIN : -WIN;
  if (verdict.foul) return FOUL;
  if (after.turn === ctx.me) {
    return KEEP + PER_POT * verdict.potted.length + (L.position > 0 ? 100 * L.position * ease(after, L.aim) : 0);
  }
  return GIVE - (L.defence > 0 ? 100 * L.defence * ease(after, THEIR_AIM) : 0);
}

function budgetLeft(ctx: Ctx): boolean {
  return ctx.sims < ctx.level.maxSims;
}

/** One standard normal number from two of rng's. */
function gauss(rng: () => number): number {
  const u = 1 - rng();
  const v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

function shotOf(angle: number, power: number, spinY: number): Shot {
  return { angle, power, spinX: 0, spinY };
}

/** The pots worth simulating: the likeliest first, at most two per ball and pocket. */
function pickPots(pots: Pot[], sigma: number, count: number): Pot[] {
  const scored = pots.map((pot) => ({ pot, p: chance(pot.tol, sigma) }));
  scored.sort((a, b) => b.p - a.p);
  const out: Pot[] = [];
  const per = new Map<number, number>();
  for (const s of scored) {
    if (out.length >= count) break;
    const key = s.pot.line.o * 8 + s.pot.line.k;
    const n = per.get(key) ?? 0;
    if (n >= 2) continue;
    per.set(key, n + 1);
    out.push(s.pot);
  }
  return out;
}

/** With the cue ball in hand: pots from places behind each ball, on or near its line to a pocket. */
function inHandPots(ctx: Ctx, legal: number[]): Pot[] {
  const { rack, level } = ctx;
  const out: Pot[] = [];
  for (const o of legal) {
    for (let k = 0; k < POCKETS.length; k++) {
      const line = objLine(rack.balls, o, k);
      if (!line) continue;
      for (const dist of level.placeDist) {
        for (const cut of level.placeCut) {
          const c = Math.cos(cut);
          const s = Math.sin(cut);
          const ux = line.dx * c - line.dy * s;
          const uy = line.dx * s + line.dy * c;
          const p = { x: line.gx - ux * dist, y: line.gy - uy * dist };
          if (!canPlaceCue(rack, p)) continue;
          const pot = potFrom(rack.balls, line, p.x, p.y);
          if (pot) out.push(pot);
        }
      }
    }
  }
  return out;
}

/** Simulates the chosen pots at each pace and spin. */
function tryPots(ctx: Ctx, pots: Pot[], inHand: boolean): Option[] {
  const L = ctx.level;
  const out: Option[] = [];
  for (const pot of pots) {
    const balls = withCue(ctx.rack.balls, inHand ? pot.cue : null);
    for (const pace of L.paces) {
      for (const spinY of L.spins) {
        if (!budgetLeft(ctx)) return out;
        const objSpeed = speedFor(pot.line.dist, pace, 0);
        const hit = objSpeed / (((1 + PHYS.ballBounce) / 2) * pot.cos);
        // A little over the pace, so a shot struck a bit soft (its power error) still gets there.
        const power = Math.min(1, powerFor(speedFor(pot.cueDist, hit, spinY * PHYS.spinRoll)) * (1 + 1.5 * L.power));
        const shot = shotOf(pot.angle, power, spinY);
        const value = tryShot(ctx, balls, shot);
        const p = chance(pot.tol, aimAt(L, power));
        out.push({ shot, cue: inHand ? pot.cue : null, value, ev: value, p, tol: pot.tol, pot: true });
      }
    }
  }
  return out;
}

/** The aim error's deviation for a shot of this power. */
function aimAt(L: Level, power: number): number {
  return L.aim * (1 + 0.6 * power);
}

/**
 * Plays the best pots again a little off line: just inside the window, to see whether a pot that
 * isn't dead centre still leaves the cue ball safe (no scratch, a next shot), and just outside it,
 * to see what a miss leaves. They're weighed by the CPU's chance of making the pot.
 */
function weighMisses(ctx: Ctx, options: Option[]): void {
  const L = ctx.level;
  const MISS_GUESS = -100;
  for (const o of options) o.ev = o.pot && o.value > 0 ? o.p * o.value + (1 - o.p) * MISS_GUESS : o.value;
  if (L.robust === 0) return;
  const ranked = options.filter((o) => o.pot && o.value > 0).sort((a, b) => b.ev - a.ev);
  for (const o of ranked.slice(0, L.robust)) {
    const balls = withCue(ctx.rack.balls, o.cue);
    const at = (d: number) => tryShot(ctx, balls, { ...o.shot, angle: o.shot.angle + d });
    const near = Math.min(o.tol * 0.5, aimAt(L, o.shot.power));
    const made = (o.value + at(near) + at(-near)) / 3;
    const off = o.tol * 1.5 + aimAt(L, o.shot.power);
    const missed = (at(off) + at(-off)) / 2;
    o.ev = o.p * made + (1 - o.p) * missed;
  }
}

/** Aims that hit ball o first from c: full, and thin on either side. Each is checked with the aiming guide. */
function hitsOn(balls: Balls, c: Point, o: number, offsets: number[]): number[] {
  const b = balls[o];
  const dx = b.x - c.x;
  const dy = b.y - c.y;
  const d = Math.hypot(dx, dy);
  if (d < 1e-6) return [];
  const px = -dy / d;
  const py = dx / d;
  const out: number[] = [];
  for (const f of offsets) {
    const angle = Math.atan2(b.y + py * f * DIAM - c.y, b.x + px * f * DIAM - c.x);
    const t = traceAim(balls, angle, c);
    if (t.hit === "ball" && t.ball === o) out.push(angle);
  }
  return out;
}

/** Safeties: soft hits on the nearest legal balls, full and thin, scored on what they leave the opponent. */
function trySafeties(ctx: Ctx, balls: Balls, cue: Point | null, legal: number[]): Option[] {
  const L = ctx.level;
  const c = balls[CUE];
  const near = legal.slice().sort((a, b) => dist2(balls[a], c) - dist2(balls[b], c));
  const out: Option[] = [];
  const offsets = L.safeties >= 4 ? [0, 0.45, -0.45, 0.8, -0.8] : [0, 0.5, -0.5];
  for (const o of near.slice(0, L.safeties)) {
    for (const angle of hitsOn(balls, c, o, offsets)) {
      for (const power of L.safetyPowers) {
        if (!budgetLeft(ctx)) return out;
        const shot = shotOf(angle, power, 0);
        const value = tryShot(ctx, balls, shot);
        out.push({ shot, cue, value, ev: value, p: 1, tol: 0, pot: false });
      }
    }
  }
  return out;
}

function dist2(a: Point, b: Point): number {
  return (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
}

/** Can't see a legal ball: sweep round the compass, off the cushions, and keep the best. */
function tryKicks(ctx: Ctx, balls: Balls, cue: Point | null): Option[] {
  const L = ctx.level;
  const out: Option[] = [];
  const start = ctx.rng() * ((2 * Math.PI) / L.kicks);
  const powers = L.defence > 0.5 ? [0.35, 0.55] : [0.45];
  for (const power of powers) {
    for (let i = 0; i < L.kicks; i++) {
      // Kicks get their own budget: they're only tried when nothing else is, and are cheap.
      if (ctx.sims >= L.maxSims + L.kicks * powers.length) return out;
      const shot = shotOf(start + (i * 2 * Math.PI) / L.kicks, power, 0);
      const value = tryShot(ctx, balls, shot);
      out.push({ shot, cue, value, ev: value, p: 1, tol: 0, pot: false });
    }
  }
  return out;
}

/** The last word: the nearest legal ball, full and firm. */
function nearestHit(rack: Rack, cue: Point): Shot {
  const legal = legalFirstHits(rack);
  let best: number | null = null;
  let bestD = Infinity;
  for (const o of legal) {
    const d = dist2(rack.balls[o], cue);
    if (d < bestD) {
      bestD = d;
      best = o;
    }
  }
  if (best === null) return shotOf(0, 0.5, 0);
  const b = rack.balls[best];
  return shotOf(Math.atan2(b.y - cue.y, b.x - cue.x), 0.6, 0);
}

/** With the cue ball in hand and no pot on: places beside each legal ball from which a soft hit is clean. */
function inHandSafetyPlaces(ctx: Ctx, legal: number[]): Point[] {
  const { rack } = ctx;
  const out: Point[] = [];
  for (const o of legal) {
    const b = rack.balls[o];
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4 + ctx.rng() * 0.3;
      const p = { x: b.x + Math.cos(a) * 90, y: b.y + Math.sin(a) * 90 };
      if (canPlaceCue(rack, p) && clearPath(rack.balls, p.x, p.y, b.x, b.y, CUE, o)) {
        out.push(p);
        break;
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// The break.

/** How well a break spread the pack: the object balls' mean distance from their middle, 0 to about 1. */
function spread(balls: Balls): number {
  let n = 0;
  let sx = 0;
  let sy = 0;
  for (let id = 1; id < balls.length; id++) {
    if (!balls[id].on) continue;
    n++;
    sx += balls[id].x;
    sy += balls[id].y;
  }
  if (n === 0) return 1;
  sx /= n;
  sy /= n;
  let d = 0;
  for (let id = 1; id < balls.length; id++) if (balls[id].on) d += Math.hypot(balls[id].x - sx, balls[id].y - sy);
  return Math.min(1, d / n / 250);
}

/**
 * The break: it tries a few places behind the head string, aimed at the head ball (a little to
 * one side or the other) at near full power, keeps what pots something without scratching and
 * spreads the pack, and plays one of the best.
 */
function chooseBreak(ctx: Ctx): { shot: Shot; cue: Point } {
  const { rack, level: L, rng } = ctx;
  // The rack's front ball: the one nearest the foot spot.
  let head = 1;
  let headD = Infinity;
  for (let id = 1; id < rack.balls.length; id++) {
    if (!rack.balls[id].on) continue;
    const d = dist2(rack.balls[id], FOOT_SPOT);
    if (d < headD) {
      headD = d;
      head = id;
    }
  }
  const hb = rack.balls[head];
  // Each break is played twice, a hair either side, and scored on the average: a break's result
  // turns on tiny differences, so one run says little about how good it is.
  const tries = L.robust > 0 ? [-0.0015, 0.0015] : [0];
  let best: { shot: Shot; cue: Point; score: number } | null = null;
  for (let i = 0; i < L.breaks; i++) {
    // Near full on the head ball, from anywhere near the middle of the kitchen: thin hits and
    // draw were weaker and scratched more when measured.
    let cue: Point = { x: HEAD_X - 1 - rng() * 30, y: 250 + (rng() * 2 - 1) * 100 };
    if (!canPlaceCue(rack, cue)) cue = nearestCuePlace(rack, cue);
    const dx = hb.x - cue.x;
    const dy = hb.y - cue.y;
    const d = Math.hypot(dx, dy);
    const off = (rng() * 2 - 1) * 0.1 * DIAM;
    const angle = Math.atan2(dy + (dx / d) * off, dx - (dy / d) * off);
    const shot = shotOf(angle, 0.95 + rng() * 0.05, -0.2 * rng());
    const balls = withCue(rack.balls, cue);
    let score = 0;
    for (const t of tries) {
      ctx.sims++;
      cpuStats.sims++;
      const outcome = runShot(balls, { ...shot, angle: angle + t });
      const after: Rack = { ...rack, balls };
      const verdict = applyShot(after, outcome);
      let s = verdict.foul ? FOUL : after.turn === ctx.me ? KEEP + PER_POT * verdict.potted.length : GIVE;
      if (!verdict.foul && after.turn === ctx.me && L.position > 0) s += 100 * L.position * ease(after, L.aim);
      score += (s + 60 * spread(outcome.balls)) / tries.length;
    }
    score += rng() * 20;
    if (!best || score > best.score) best = { shot, cue, score };
  }
  return best!;
}

// ---------------------------------------------------------------------------------------------
// The turn.

function err(ctx: Ctx, shot: Shot): Shot {
  const { level: L, rng } = ctx;
  const angle = shot.angle + aimAt(L, shot.power) * gauss(rng);
  const power = Math.max(0.01, Math.min(1, shot.power * (1 + L.power * gauss(rng))));
  const spinY = Math.max(-1, Math.min(1, shot.spinY + L.spin * gauss(rng)));
  const spinX = Math.max(-1, Math.min(1, shot.spinX + L.spin * gauss(rng)));
  return { angle, power, spinX, spinY };
}

function decide(rack: Rack, level: CpuLevel, rng: () => number): CpuShot {
  const L = LEVELS[level] ?? LEVELS.normal;
  const ctx: Ctx = { rack, me: rack.turn, level: L, rng, sims: 0 };
  if (rack.breaking) {
    const b = chooseBreak(ctx);
    return { shot: err(ctx, b.shot), cue: b.cue };
  }
  const legal = legalFirstHits(rack);
  const inHand = rack.ballInHand;
  const here: Point = { x: rack.balls[CUE].x, y: rack.balls[CUE].y };

  const pots = inHand ? inHandPots(ctx, legal) : potsFrom(rack.balls, legal);
  const options = tryPots(ctx, pickPots(pots, L.aim, L.pots), inHand);
  weighMisses(ctx, options);
  let best = bestOf(options);

  if (L.safeties > 0 && (!best || best.ev < L.safeBelow)) {
    if (inHand) {
      for (const p of inHandSafetyPlaces(ctx, legal).slice(0, L.safeties)) {
        options.push(...trySafeties(ctx, withCue(rack.balls, p), p, legal));
      }
    } else options.push(...trySafeties(ctx, rack.balls, null, legal));
    best = bestOf(options);
  }
  if (!best || best.value <= FOUL) {
    // Nothing legal found among the aimed shots (or nothing to aim at): hit something, anything.
    const cue = inHand ? (canPlaceCue(rack, here) ? here : nearestCuePlace(rack, here)) : null;
    const direct = hitsOn(withCue(rack.balls, cue), cue ?? here, nearestOf(rack, legal, cue ?? here), [0]);
    if (direct.length > 0 && L.safeties === 0) {
      // A beginner just hits the nearest ball firmly.
      return { shot: err(ctx, shotOf(direct[0], 0.45, 0)), cue: cue ?? undefined };
    }
    options.push(...tryKicks(ctx, withCue(rack.balls, cue), cue));
    if (direct.length > 0) options.push({ shot: shotOf(direct[0], 0.45, 0), cue, value: -1, ev: -1, p: 1, tol: 0, pot: false });
    best = bestOf(options);
  }
  if (!best || best.value <= FOUL) {
    const cue = inHand ? (canPlaceCue(rack, here) ? here : nearestCuePlace(rack, here)) : here;
    return { shot: err(ctx, nearestHit(rack, cue)), cue: inHand ? cue : undefined };
  }
  if (L.slip > 0 && rng() < L.slip) {
    const second = options.filter((o) => o !== best && o.value > FOUL).sort((a, b) => b.ev - a.ev)[0];
    if (second) best = second;
  }
  return { shot: err(ctx, best.shot), cue: best.cue ?? undefined };
}

function nearestOf(rack: Rack, legal: number[], c: Point): number {
  let best = legal[0] ?? 1;
  let bestD = Infinity;
  for (const o of legal) {
    const d = dist2(rack.balls[o], c);
    if (d < bestD) {
      bestD = d;
      best = o;
    }
  }
  return best;
}

function bestOf(options: Option[]): Option | null {
  let best: Option | null = null;
  for (const o of options) if (!best || o.ev > best.ev) best = o;
  return best;
}

/** A shot that's always fine to hand the room: every number finite and in range, the cue place legal. */
function safe(rack: Rack, out: CpuShot): CpuShot {
  const s = out.shot;
  const shot: Shot = {
    angle: Number.isFinite(s.angle) ? s.angle : 0,
    power: Number.isFinite(s.power) ? Math.max(0, Math.min(1, s.power)) : 0.5,
    spinX: Number.isFinite(s.spinX) ? Math.max(-1, Math.min(1, s.spinX)) : 0,
    spinY: Number.isFinite(s.spinY) ? Math.max(-1, Math.min(1, s.spinY)) : 0,
  };
  if (!rack.ballInHand) return { shot };
  const want = out.cue ?? rack.balls[CUE];
  const cue = canPlaceCue(rack, want) ? { x: want.x, y: want.y } : nearestCuePlace(rack, want);
  return { shot, cue };
}

/**
 * The shot a CPU of this level takes for `rack.turn`. `rng` gives numbers in [0, 1): the CPU's
 * only source of chance, so a seed replays it. Only the worker and the home screen's demo call
 * this, so it may use any maths.
 */
export function chooseCpuShot(rack: Rack, level: CpuLevel, rng: () => number): CpuShot {
  try {
    return safe(rack, decide(rack, level, rng));
  } catch {
    // Never expected; but a thrown CPU would stall the room, so it hits the nearest ball instead.
    const c = rack.balls[CUE];
    return safe(rack, { shot: nearestHit(rack, c.on ? c : { x: HEAD_X, y: TABLE_H / 2 }) });
  }
}
