import { dcos, dsin, datan2, wrapAngle } from "@warrick/kit/shared/dmath";
import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { rngStep } from "@warrick/kit/shared/rng";
import type { Arena } from "./arenas";
import { DT } from "./constants";
import {
  angleTo,
  dist,
  forwardSpeed,
  IN_USE,
  isAlive,
  ITEM_BOOST,
  ITEM_MINE,
  ITEM_NONE,
  ITEM_ROCKET,
  ITEM_SHIELD,
  MINE,
  packInput,
  pointBlocked,
  ROCKET,
  speedOf,
  TUNE,
  type Kart,
  type World,
} from "./sim";

/**
 * CPU drivers. A pilot thinks every few ticks and holds its input between. Each thought it looks
 * for trouble (a Rocket or a rammer coming), picks a goal (a pickup with an empty hand, a kart to
 * chase with a Rocket or a Nitro or when a ram is on, a pad to mine with a Banger), finds a way
 * there round the obstacles (a visibility graph of points round each one) and the Bangers it sees,
 * picks a speed it can make the turn at, and uses what it holds when that makes sense. It sees
 * only what a player sees: karts, their hearts and flashing, rockets, Bangers and the pads.
 */

/** One CPU's memory: plain data. */
export interface Pilot {
  level: CpuLevel;
  /** Its own random state (`rngStep`), apart from the world's. */
  rng: number;
  /** Ticks until it thinks again, and the input it holds until then. */
  wait: number;
  bits: number;
  /** The kart it's chasing (−1: none), kept between thoughts so it doesn't flit between targets. */
  target: number;
  /** Ticks it has wanted to go and hardly moved; ticks left backing out, and the steering for it. */
  stuck: number;
  back: number;
  backSteer: number;
  /** Its aim's error (radians), drawn afresh now and then. */
  noise: number;
}

/** What sets the levels apart. */
export interface Skill {
  /** Ticks between thoughts. */
  think: number;
  /** The most its aim wanders off (radians). */
  aimNoise: number;
  /** How much of a target's motion it leads by (0: aims where the kart is). */
  lead: number;
  /** Fires a Rocket within this many kart widths of the target, from at most this far. */
  fireSlack: number;
  rocketRange: number;
  /** Lines up a Nitro this closely (radians). */
  nitroCone: number;
  /** Sees a Rocket or a rammer this long (seconds) before it lands. */
  react: number;
  /** Steers across a Rocket's line at the last moment, when sideways speed beats its homing. */
  dodge: boolean;
  /** Turns into a rammer, so it meets it head on (a bounce, not a ram). */
  face: boolean;
  /** Pops its Airbag to free its hand for a pickup just ahead. */
  freeHand: boolean;
  /** Gives Bangers this much room beyond their trigger, and notices one at a thought with this chance. */
  mineRoom: number;
  mineSee: number;
  /** Prefers targets with fewer hearts by this much (units of distance a heart). */
  heartWeight: number;
  /** Leaves flashing karts and Airbags alone. */
  picky: boolean;
  /** Chance at a thought to ease off the gas, and to use what it holds for nothing. */
  ease: number;
  waste: number;
  /** Brakes into a slide for a sharp turn at speed. */
  slide: boolean;
  /** Goes for a ram on a kart this close, with an empty hand. */
  ramReach: number;
}

/** The levels' skills (exported for the measurement, which may try changes to them). */
export const SKILLS: Record<CpuLevel, Skill> = {
  easy: {
    think: 9,
    aimNoise: 0.3,
    lead: 0,
    fireSlack: 4,
    rocketRange: 900,
    nitroCone: 0.45,
    react: 0.3,
    dodge: false,
    face: false,
    freeHand: false,
    mineRoom: 6,
    mineSee: 0.35,
    heartWeight: 0,
    picky: false,
    ease: 0.3,
    waste: 0.015,
    slide: false,
    ramReach: 0,
  },
  normal: {
    think: 5,
    aimNoise: 0.15,
    lead: 0.5,
    fireSlack: 1.6,
    rocketRange: 650,
    nitroCone: 0.2,
    react: 0.6,
    dodge: false,
    face: false,
    freeHand: false,
    mineRoom: 16,
    mineSee: 0.9,
    heartWeight: 40,
    picky: true,
    ease: 0.05,
    waste: 0,
    slide: true,
    ramReach: 220,
  },
  hard: {
    think: 3,
    aimNoise: 0,
    lead: 1,
    fireSlack: 1.2,
    rocketRange: 620,
    nitroCone: 0.14,
    react: 0.85,
    dodge: true,
    face: true,
    freeHand: true,
    mineRoom: 28,
    mineSee: 1,
    heartWeight: 160,
    picky: true,
    ease: 0,
    waste: 0,
    slide: true,
    ramReach: 380,
  },
};

const KR = TUNE.radius;

export function newPilot(level: CpuLevel, seed: number): Pilot {
  return { level, rng: seed >>> 0, wait: 0, bits: 0, target: -1, stuck: 0, back: 0, backSteer: 1, noise: 0 };
}

function roll(p: Pilot): number {
  const r = rngStep(p.rng);
  p.rng = r.state;
  return r.value;
}

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

// ---------------------------------------------------------------------------------------------
// Finding a way round the obstacles: points round each one, joined where a kart fits between.

interface Graph {
  n: number;
  xs: number[];
  ys: number[];
  /** The shortest way between every two points (n × n, by `i * n + j`), and the next point on it. */
  far: Float64Array;
  next: Int32Array;
  /** How far each point is from goals asked for before (the pads, mostly), if in sight. */
  seen: Map<string, Float64Array>;
}

/** Clearance a kart keeps from obstacles on its way: its radius and a little. */
const EDGE_PAD = KR + 4;
const graphs = new WeakMap<Arena, Graph>();

/** The points round an arena's obstacles and the shortest ways between them, worked out once. */
function graphOf(arena: Arena): Graph {
  let g = graphs.get(arena);
  if (g) return g;
  const xs: number[] = [];
  const ys: number[] = [];
  const room = KR + 16;
  for (const o of arena.obstacles) {
    if (o.kind === "circle") {
      // An octagon whose sides stand `room` off the circle.
      const r = (o.r + room) / dcos(Math.PI / 8);
      for (let i = 0; i < 8; i++) {
        const a = (i * Math.PI) / 4 + Math.PI / 8;
        xs.push(o.x + dcos(a) * r);
        ys.push(o.y + dsin(a) * r);
      }
    } else {
      for (const sx of [-1, 1])
        for (const sy of [-1, 1]) {
          xs.push(o.x + sx * (o.hx + room));
          ys.push(o.y + sy * (o.hy + room));
        }
    }
  }
  // Keep the points a kart can stand on.
  const kx: number[] = [];
  const ky: number[] = [];
  xs.forEach((x, i) => {
    if (!pointBlocked(arena, x, ys[i], KR + 8)) {
      kx.push(x);
      ky.push(ys[i]);
    }
  });
  const n = kx.length;
  const far = new Float64Array(n * n).fill(Infinity);
  const next = new Int32Array(n * n).fill(-1);
  for (let i = 0; i < n; i++) {
    far[i * n + i] = 0;
    next[i * n + i] = i;
    for (let j = i + 1; j < n; j++) {
      if (!clearLine(arena, kx[i], ky[i], kx[j], ky[j], EDGE_PAD)) continue;
      far[i * n + j] = far[j * n + i] = dist(kx[i], ky[i], kx[j], ky[j]);
      next[i * n + j] = j;
      next[j * n + i] = i;
    }
  }
  // Floyd–Warshall: a few thousand points' worth, once per arena.
  for (let k = 0; k < n; k++)
    for (let i = 0; i < n; i++) {
      const ik = far[i * n + k];
      if (ik === Infinity) continue;
      for (let j = 0; j < n; j++) {
        const d = ik + far[k * n + j];
        if (d < far[i * n + j]) {
          far[i * n + j] = d;
          next[i * n + j] = next[i * n + k];
        }
      }
    }
  g = { n, xs: kx, ys: ky, far, next, seen: new Map() };
  graphs.set(arena, g);
  return g;
}

/**
 * `segmentClear`'s answer, without its allocations: whether a circle of radius `pad` can travel the
 * straight line from (x1, y1) to (x2, y2) inside the walls without touching an obstacle. The pilots
 * ask this hundreds of times a thought, so it's kept lean.
 */
export function clearLine(arena: Arena, x1: number, y1: number, x2: number, y2: number, pad: number): boolean {
  if ((x1 < x2 ? x1 : x2) < pad || (y1 < y2 ? y1 : y2) < pad) return false;
  if ((x1 > x2 ? x1 : x2) > arena.w - pad || (y1 > y2 ? y1 : y2) > arena.h - pad) return false;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  for (const o of arena.obstacles) {
    if (o.kind === "circle") {
      let t = len2 === 0 ? 0 : ((o.x - x1) * dx + (o.y - y1) * dy) / len2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const cx = x1 + dx * t - o.x;
      const cy = y1 + dy * t - o.y;
      const r = o.r + pad;
      if (cx * cx + cy * cy < r * r) return false;
    } else {
      // Slab test against the box grown by pad.
      let t0 = 0;
      let t1 = 1;
      const minX = o.x - o.hx - pad;
      const maxX = o.x + o.hx + pad;
      const minY = o.y - o.hy - pad;
      const maxY = o.y + o.hy + pad;
      if (dx === 0) {
        if (x1 < minX || x1 > maxX) continue;
      } else {
        let ta = (minX - x1) / dx;
        let tb = (maxX - x1) / dx;
        if (ta > tb) [ta, tb] = [tb, ta];
        if (ta > t0) t0 = ta;
        if (tb < t1) t1 = tb;
      }
      if (dy === 0) {
        if (y1 < minY || y1 > maxY) continue;
      } else {
        let ta = (minY - y1) / dy;
        let tb = (maxY - y1) / dy;
        if (ta > tb) [ta, tb] = [tb, ta];
        if (ta > t0) t0 = ta;
        if (tb < t1) t1 = tb;
      }
      if (t0 <= t1) return false;
    }
  }
  return true;
}

/** A point inside the walls by a kart and a little, so `clearLine` can judge a line from it. */
function inside(arena: Arena, x: number, y: number): [number, number] {
  const m = EDGE_PAD + 1;
  return [clamp(x, m, arena.w - m), clamp(y, m, arena.h - m)];
}

/** Scratch space for `wayTo`: how far each point is from the start, if in sight. */
let fromStart = new Float64Array(0);

/** How far each of the graph's points is from (gx, gy), if in sight; remembered for points asked often. */
function sightOf(arena: Arena, g: Graph, gx: number, gy: number, pad: number, keep: boolean): Float64Array {
  const key = `${gx},${gy},${pad}`;
  let out = keep ? g.seen.get(key) : undefined;
  if (out) return out;
  out = new Float64Array(g.n);
  for (let i = 0; i < g.n; i++)
    out[i] = clearLine(arena, g.xs[i], g.ys[i], gx, gy, pad) ? dist(g.xs[i], g.ys[i], gx, gy) : Infinity;
  if (keep) {
    if (g.seen.size > 256) g.seen.clear();
    g.seen.set(key, out);
  }
  return out;
}

/**
 * Where to steer to get from (x, y) to (tx, ty): the target itself if the way is clear, else the
 * first point of the shortest way round the obstacles. Also says how long the way is. `fixed`: the
 * target is a place that doesn't move (a pad), so what sees it is worth remembering.
 */
export function wayTo(
  arena: Arena,
  x: number,
  y: number,
  tx: number,
  ty: number,
  fixed = false,
): { x: number; y: number; len: number } {
  const [sx, sy] = inside(arena, x, y);
  const [gx, gy] = inside(arena, tx, ty);
  // Pressed against something, a kart judges its own lines more loosely.
  const sPad = pointBlocked(arena, sx, sy, EDGE_PAD) ? 2 : EDGE_PAD;
  const gPad = pointBlocked(arena, gx, gy, EDGE_PAD) ? 2 : EDGE_PAD;
  const direct = dist(sx, sy, gx, gy);
  if (clearLine(arena, sx, sy, gx, gy, Math.min(sPad, gPad))) return { x: tx, y: ty, len: direct };

  const g = graphOf(arena);
  const n = g.n;
  if (fromStart.length < n) fromStart = new Float64Array(n);
  for (let i = 0; i < n; i++)
    fromStart[i] = clearLine(arena, sx, sy, g.xs[i], g.ys[i], sPad) ? dist(sx, sy, g.xs[i], g.ys[i]) : Infinity;
  const toGoal = sightOf(arena, g, gx, gy, gPad, fixed);
  let len = Infinity;
  let first = -1;
  let last = -1;
  for (let i = 0; i < n; i++) {
    const a = fromStart[i];
    if (a === Infinity) continue;
    for (let j = 0; j < n; j++) {
      const d = a + g.far[i * n + j] + toGoal[j];
      if (d < len) [len, first, last] = [d, i, j];
    }
  }
  if (first < 0) return { x: tx, y: ty, len: direct * 1.5 };
  // Nearly on the first point already: steer past it, for the next one or the target.
  if (dist(sx, sy, g.xs[first], g.ys[first]) < 40) {
    if (first === last) return { x: tx, y: ty, len };
    const after = g.next[first * n + last];
    return { x: g.xs[after], y: g.ys[after], len };
  }
  return { x: g.xs[first], y: g.ys[first], len };
}

// ---------------------------------------------------------------------------------------------
// What it sees.

/** Trouble coming: a rocket's or a rammer's way of travel, where it is, and how soon it lands. */
interface Threat {
  /** The rammer's slot (−1: a rocket). */
  from: number;
  ux: number;
  uy: number;
  x: number;
  y: number;
  t: number;
  rocket: boolean;
}

function threatTo(world: World, me: Kart, within: number): Threat | null {
  let worst: Threat | null = null;
  for (const r of world.rockets) {
    if (r.owner === me.slot) continue;
    const fx = dcos(r.a);
    const fy = dsin(r.a);
    const rx = me.x - r.x;
    const ry = me.y - r.y;
    const d = Math.sqrt(rx * rx + ry * ry) || 1;
    const along = rx * fx + ry * fy;
    if (along < -KR) continue;
    // A rocket that has it in its cone bends towards it.
    const homes = d < ROCKET.homingRange && along / d >= ROCKET.homingCone;
    const off = homes ? 0 : Math.abs(rx * fy - ry * fx);
    if (off > ROCKET.blast + KR + 10) continue;
    const t = Math.max(0, along - KR) / ROCKET.speed;
    if (t <= within && (!worst || t < worst.t)) worst = { from: -1, ux: fx, uy: fy, x: r.x, y: r.y, t, rocket: true };
  }
  for (const k of world.karts) {
    if (!isAlive(k) || k.slot === me.slot) continue;
    const dx = me.x - k.x;
    const dy = me.y - k.y;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d > 360 || d < 1) continue;
    const nx = dx / d;
    const ny = dy / d;
    const into = k.vx * nx + k.vy * ny;
    const mine = -(me.vx * nx + me.vy * ny);
    const nose = dcos(k.a) * nx + dsin(k.a) * ny;
    if (into < TUNE.ramSpeed - 30 || nose < TUNE.ramCone || into - mine < TUNE.ramMargin - 20) continue;
    const t = Math.max(0, d - 2 * KR) / Math.max(1, into + mine);
    if (t <= within && (!worst || t < worst.t)) {
      const s = speedOf(k) || 1;
      worst = { from: k.slot, ux: k.vx / s, uy: k.vy / s, x: k.x, y: k.y, t, rocket: false };
    }
  }
  return worst;
}

/** The nearest other kart on the track, and how far. */
function nearestKart(world: World, me: Kart): number {
  let best = Infinity;
  for (const k of world.karts) if (isAlive(k) && k.slot !== me.slot) best = Math.min(best, dist(me.x, me.y, k.x, k.y));
  return best;
}

/** Whether a kart can be hurt now, as far as anyone can see (not flashing, no Airbag). */
const open = (k: Kart): boolean => k.safe <= 0 && k.shield <= 0;

/** The kart worth chasing most, or −1. Sticks with the last one unless another is clearly better. */
function pickTarget(world: World, me: Kart, p: Pilot, s: Skill): number {
  let best = -1;
  let bestScore = Infinity;
  for (const k of world.karts) {
    if (!isAlive(k) || k.slot === me.slot) continue;
    const d = dist(me.x, me.y, k.x, k.y);
    let score = d + Math.abs(angleTo(me, k.x, k.y)) * 90 + k.hearts * s.heartWeight;
    if (s.picky && k.safe > 0) score += 4 * k.safe + 200;
    if (s.picky && k.shield > 0) score += 350;
    if (!clearLine(world.arena, me.x, me.y, k.x, k.y, 0)) score += 250;
    if (k.slot === p.target) score *= 0.75;
    if (score < bestScore) [best, bestScore] = [k.slot, score];
  }
  return best;
}

/** A kart close ahead that a ram would hurt, or −1. */
function ramOn(world: World, me: Kart, s: Skill, fwd: number): number {
  if (s.ramReach <= 0 || fwd < 200) return -1;
  let best = -1;
  let bestD = s.ramReach;
  for (const k of world.karts) {
    if (!isAlive(k) || k.slot === me.slot || !open(k)) continue;
    const d = dist(me.x, me.y, k.x, k.y);
    if (d >= bestD || Math.abs(angleTo(me, k.x, k.y)) > 0.7) continue;
    // Not one coming head on: that's a bounce, not a ram.
    const toward = -((k.vx * (k.x - me.x) + k.vy * (k.y - me.y)) / (d || 1));
    if (toward > 250) continue;
    if (!clearLine(world.arena, me.x, me.y, k.x, k.y, KR)) continue;
    best = k.slot;
    bestD = d;
  }
  return best;
}

/** The nearest pad with a pickup that's worth the trip, and how far the way is; or null. */
function bestPad(world: World, me: Kart, s: Skill): { x: number; y: number; len: number } | null {
  // Nearest first by a straight line, so the way round is worked out for few of them.
  const near: { x: number; y: number; d: number }[] = [];
  for (const pad of world.pads) {
    if (pad.item === ITEM_NONE) continue;
    // A Banger on it: a careful driver leaves it.
    if (s.picky && world.mines.some((m) => dist(m.x, m.y, pad.x, pad.y) < MINE.trigger + 40)) continue;
    near.push({ x: pad.x, y: pad.y, d: dist(me.x, me.y, pad.x, pad.y) });
  }
  near.sort((a, b) => a.d - b.d);
  let best: { x: number; y: number; len: number } | null = null;
  for (const pad of near) {
    if (best && pad.d >= best.len) break;
    const way = wayTo(world.arena, me.x, me.y, pad.x, pad.y, true);
    if (!best || way.len < best.len) best = { x: pad.x, y: pad.y, len: way.len };
  }
  return best;
}

/** A pad to drop a Banger on: the nearest without one near it already. */
function padToMine(world: World, me: Kart): { x: number; y: number } | null {
  let best: { x: number; y: number } | null = null;
  let bestD = Infinity;
  for (const pad of world.pads) {
    if (world.mines.some((m) => dist(m.x, m.y, pad.x, pad.y) < 90)) continue;
    const d = dist(me.x, me.y, pad.x, pad.y);
    if (d < bestD) [best, bestD] = [pad, d];
  }
  return best;
}

/** A pad within `reach` of the kart and nearly dead ahead. */
function padAhead(me: Kart, pad: { x: number; y: number }, reach: number): boolean {
  return dist(me.x, me.y, pad.x, pad.y) < reach && Math.abs(angleTo(me, pad.x, pad.y)) < 0.5;
}

/** Someone close on its tail, coming on. */
function onTail(world: World, me: Kart): boolean {
  for (const k of world.karts) {
    if (!isAlive(k) || k.slot === me.slot) continue;
    const d = dist(me.x, me.y, k.x, k.y);
    if (d > 260 || Math.abs(angleTo(me, k.x, k.y)) < 2.4) continue;
    const toward = (k.vx * (me.x - k.x) + k.vy * (me.y - k.y)) / (d || 1);
    if (toward > 120) return true;
  }
  return false;
}

/**
 * Bend the line to (ax, ay) round the Bangers ahead that it sees: aim past the side of each that's
 * nearer the line, `room` beyond its trigger.
 */
function roundMines(world: World, me: Kart, ax: number, ay: number, room: number, p: Pilot, s: Skill): [number, number] {
  const keep = MINE.trigger + room;
  for (let pass = 0; pass < 2; pass++) {
    let hit: { x: number; y: number; d: number } | null = null;
    const lx = ax - me.x;
    const ly = ay - me.y;
    const l2 = lx * lx + ly * ly || 1;
    for (const m of world.mines) {
      const d = dist(me.x, me.y, m.x, m.y);
      if (d > 420) continue;
      const t = ((m.x - me.x) * lx + (m.y - me.y) * ly) / l2;
      if (t <= 0 || t > 1.15) continue;
      const cx = me.x + lx * Math.min(1, t);
      const cy = me.y + ly * Math.min(1, t);
      if (dist(cx, cy, m.x, m.y) >= keep) continue;
      if (s.mineSee < 1 && roll(p) > s.mineSee) continue;
      if (!hit || d < hit.d) hit = { x: m.x, y: m.y, d };
    }
    if (!hit) break;
    const toMine = datan2(hit.y - me.y, hit.x - me.x);
    const half = hit.d <= keep ? Math.PI / 2 : Math.asin(keep / hit.d) + 0.08;
    const aim = datan2(ly, lx);
    const reach = Math.max(hit.d, 90);
    const sides = [toMine + half, toMine - half].sort((a, b) => Math.abs(wrapAngle(a - aim)) - Math.abs(wrapAngle(b - aim)));
    let chosen = sides[0];
    const cx = me.x + dcos(chosen) * reach;
    const cy = me.y + dsin(chosen) * reach;
    if (!clearLine(world.arena, ...inside(world.arena, me.x, me.y), cx, cy, KR)) chosen = sides[1];
    ax = me.x + dcos(chosen) * reach;
    ay = me.y + dsin(chosen) * reach;
  }
  return [ax, ay];
}

// ---------------------------------------------------------------------------------------------
// Driving.

/** This tick's input for the kart in `slot`. */
export function drive(pilot: Pilot, world: World, slot: number): number {
  if (pilot.wait > 0) {
    pilot.wait--;
    return pilot.bits;
  }
  const s = SKILLS[pilot.level];
  pilot.wait = s.think - 1;
  const me = world.karts[slot];
  if (!isAlive(me)) {
    pilot.target = -1;
    pilot.stuck = 0;
    pilot.back = 0;
    return (pilot.bits = 0);
  }
  if (world.tick < world.go) return (pilot.bits = packInput(0, true, false, false));

  const arena = world.arena;
  const wasUse = (pilot.bits & IN_USE) !== 0;
  const fwd = forwardSpeed(me);
  if (roll(pilot) < s.think / 40) pilot.noise = (roll(pilot) * 2 - 1) * s.aimNoise;

  // Trouble coming.
  const danger = threatTo(world, me, s.react);
  const hurtable = danger && me.safe * DT < danger.t + 0.1;
  let use = false;
  if (me.item === ITEM_SHIELD) {
    if (hurtable) use = true;
    else if (s.picky && me.hearts === 1 && (nearestKart(world, me) < 200 || threatTo(world, me, 0.9))) use = true;
    else if (s.freeHand && world.pads.some((pd) => pd.item !== ITEM_NONE && padAhead(me, pd, 150))) use = true;
  }

  // Backing out of somewhere it got stuck.
  if (pilot.back > 0) {
    // It gives up backing once it's done, or if it isn't moving backwards either.
    pilot.back -= s.think;
    pilot.stuck = speedOf(me) < 15 ? pilot.stuck + s.think : 0;
    if (pilot.back > 0 && pilot.stuck < 18) return (pilot.bits = packInput(pilot.backSteer, false, true, use && !wasUse));
    pilot.back = 0;
    pilot.stuck = 0;
  }

  // The goal: where to go, and which kart (if any) it's after.
  let gx = arena.w / 2;
  let gy = arena.h / 2;
  let chase = -1;
  let dropMine = false;
  if (me.item === ITEM_NONE) {
    const pad = bestPad(world, me, s);
    const ram = ramOn(world, me, s, fwd);
    if (ram >= 0 && (!pad || pad.len > 220)) chase = ram;
    else if (pad) [gx, gy] = [pad.x, pad.y];
    else chase = pickTarget(world, me, pilot, s);
  } else if (me.item === ITEM_ROCKET || me.item === ITEM_BOOST) {
    chase = pickTarget(world, me, pilot, s);
  } else if (me.item === ITEM_SHIELD) {
    // Hunting for a ram; with a pickup near, a driver who frees its hand goes for that.
    const pad = s.freeHand ? bestPad(world, me, s) : null;
    chase = ramOn(world, me, s, fwd);
    if (chase < 0 && pad && pad.len < 320) [gx, gy] = [pad.x, pad.y];
    else if (chase < 0) chase = pickTarget(world, me, pilot, s);
  } else if (me.item === ITEM_MINE) {
    const ram = ramOn(world, me, s, fwd);
    const pad = padToMine(world, me);
    if (ram >= 0) chase = ram;
    else if (pad) [gx, gy] = [pad.x, pad.y];
    else chase = pickTarget(world, me, pilot, s);
    if (fwd > 80 && !world.mines.some((m) => m.owner === slot && dist(m.x, m.y, me.x, me.y) < 120)) {
      if (onTail(world, me)) dropMine = true;
      else if (world.pads.some((pd) => dist(pd.x, pd.y, me.x, me.y) < 34)) dropMine = true;
    }
  }
  // A rammer coming, roughly ahead: turn into it, and it's a bounce.
  let facing = false;
  if (danger && hurtable && !danger.rocket && s.face && !use) {
    const k = world.karts[danger.from];
    if (k && Math.abs(angleTo(me, k.x, k.y)) < 1.7) {
      chase = k.slot;
      facing = true;
    }
  }
  pilot.target = chase;

  // Aim at the target kart, leading it by its motion over the time to get there.
  const tk = chase >= 0 ? world.karts[chase] : null;
  if (tk) {
    const d = dist(me.x, me.y, tk.x, tk.y);
    const speed = me.item === ITEM_ROCKET ? ROCKET.speed : Math.max(320, fwd);
    const t = facing ? 0 : Math.min(0.9, d / speed) * s.lead;
    gx = tk.x + tk.vx * t;
    gy = tk.y + tk.vy * t;
  }

  // The way there, round obstacles and Bangers; or out of the way of trouble.
  let ax: number;
  let ay: number;
  let dodging = false;
  if (danger && hurtable && danger.rocket && s.dodge && danger.t < 0.4 && !use) {
    // Steer across trouble's line, to the side it's on, and keep going.
    const side = (me.x - danger.x) * -danger.uy + (me.y - danger.y) * danger.ux >= 0 ? 1 : -1;
    let px = -danger.uy * side;
    let py = danger.ux * side;
    const [sx, sy] = inside(arena, me.x, me.y);
    if (!clearLine(arena, sx, sy, sx + px * 160, sy + py * 160, KR)) [px, py] = [-px, -py];
    ax = me.x + px * 200 + danger.ux * 60;
    ay = me.y + py * 200 + danger.uy * 60;
    dodging = true;
  } else {
    const way = wayTo(arena, me.x, me.y, gx, gy, chase < 0);
    [ax, ay] = roundMines(world, me, way.x, way.y, s.mineRoom, pilot, s);
  }

  const off = wrapAngle(angleTo(me, ax, ay) + pilot.noise);
  const d = dist(me.x, me.y, ax, ay);
  let steer = clamp(off * 2.4, -1, 1);
  let gas = true;
  let brake = false;

  // A speed it can make the turn at: the turning circle must reach the point.
  const sinOff = Math.abs(dsin(off));
  if (Math.abs(off) > 2.2 && d < 170 && fwd < 140 && !dodging) {
    // Close behind: back round, swinging the nose towards it.
    gas = false;
    brake = true;
    steer = off > 0 ? -1 : 1;
  } else if (Math.abs(off) > 0.2 && !facing) {
    const need = Math.abs(off) > Math.PI / 2 ? d / 2 : d / (2 * Math.max(0.05, sinOff));
    const vMax = Math.max(TUNE.turnFullSpeed, need * TUNE.turnRate);
    if (s.slide && fwd > vMax + 90 && Math.abs(off) > 0.7) brake = true;
    else if (fwd > vMax) gas = false;
  }
  // Easy lifts off for turns and now and then for nothing (never so slow it can't turn).
  if (s.ease > 0 && fwd > 260 && (Math.abs(off) > 0.5 || roll(pilot) < s.ease)) gas = false;

  // Using what it holds.
  if (tk && !use) {
    const ld = dist(me.x, me.y, gx, gy);
    const lineOff = Math.abs(angleTo(me, gx, gy) + pilot.noise);
    const hurts = !s.picky || open(tk);
    if (me.item === ITEM_ROCKET && hurts && ld < s.rocketRange) {
      const cone = Math.max(0.05, Math.atan((KR * s.fireSlack) / Math.max(ld, 1)));
      const nx = me.x + dcos(me.a) * (KR + 8);
      const ny = me.y + dsin(me.a) * (KR + 8);
      if (lineOff < cone && clearLine(arena, nx, ny, tk.x, tk.y, ROCKET.radius)) use = true;
    } else if (me.item === ITEM_BOOST && hurts && ld > 40 && ld < 520 && lineOff < s.nitroCone) {
      if (clearLine(arena, ...inside(arena, me.x, me.y), ...inside(arena, tk.x, tk.y), KR - 4)) use = true;
    }
  }
  if (dropMine) use = true;
  if (me.item !== ITEM_NONE && s.waste > 0 && roll(pilot) < s.waste) use = true;

  // Stuck: wanting to go and not moving, or nose to a wall with the way out behind.
  const going = gas && !brake;
  const slow = speedOf(me) < 45;
  pilot.stuck = going && slow ? pilot.stuck + s.think : 0;
  const nose = pointBlocked(arena, me.x + dcos(me.a) * (KR + 6), me.y + dsin(me.a) * (KR + 6), 3);
  if (pilot.stuck >= 27 || (nose && going && Math.abs(off) > 1 && fwd < 120)) {
    pilot.back = 36;
    pilot.stuck = 0;
    pilot.backSteer = off > 0 ? -1 : 1;
    return (pilot.bits = packInput(pilot.backSteer, false, true, use && !wasUse));
  }

  return (pilot.bits = packInput(steer, gas, brake, use && !wasUse));
}
