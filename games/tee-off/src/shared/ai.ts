import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { rngStep } from "@warrick/kit/shared/rng";
import { BALL_RADIUS, CUP_RADIUS, MAX_BALLS, STEPS_PER_ROOM_TICK } from "./constants";
import { clearance, inBlock, MOVER_SLIDER, onGreen, zoneAt, ZONE_SAND, ZONE_WATER, type Hole } from "./hole";
import { canPutt, copyWorld, isMoving, newWorld, putt, stepWorld, ST_HOLED, ST_OUT, TUNE, type Ball, type World } from "./sim";

/**
 * Tee Off's CPU golfers. A golfer plans by trying: from where its ball lies it plays candidate
 * putts on a copy of the world, at the tick it will really putt, and scores where each ends (holed
 * beats everything; otherwise the way left to the cup round the rails, with a stroke lost to water
 * or out of bounds counted against). The way is a distance field over the hole, flooded from the
 * cup, that follows tunnels and jumps backwards. Thinking is spread over room ticks on a shared
 * budget of trial putts; levels differ in how many they try, whether they look a putt ahead, and
 * how much the hand shakes. See CLAUDE.md, "CPU golfers".
 */

// ---------------------------------------------------------------------------------------------
// The agreed API.

/** A putt a golfer has decided on. The caller plays it with `putt(world, slot, angle, power)`. */
export interface Putt {
  angle: number;
  power: number;
}

/** Trial putts the room's CPU golfers may still play this room tick, between them. */
export interface Budget {
  left: number;
}

/** What the room gives its golfers each room tick, between them (a trial putt is about 0.15 ms). */
export const ROOM_BUDGET = 32;

export function newBudget(left = ROOM_BUDGET): Budget {
  return { left };
}

/** One candidate putt a golfer tried this decision, and what came of it. */
export interface Tried {
  a: number;
  p: number;
  /** Raw score: strokes this putt costs from here on (1 + penalties + the estimate `e`). Lower is better. */
  s: number;
  /** The part of `s` that's an estimate of strokes still to come from where it stopped (0: holed). */
  e: number;
  /** 1: holed. */
  h: number;
  /** The mean over itself and its shaken copies (−1: not checked), and how many copies are in it so far. */
  r: number;
  n: number;
  /** Strokes from the putt after, found by looking ahead (−1: not looked). */
  v: number;
}

/** One CPU golfer: its level and whatever it remembers between thinks. Plain data. */
export interface Golfer {
  level: CpuLevel;
  seed: number;
  /** The tick it will putt at (−1: not waiting). */
  at: number;
  /** Its random state (the kit's `rngStep`). */
  rs: number;
  /** Where it is in a decision (PH_*). */
  phase: number;
  /** The decision's count, and what it's about: the hole, its ball's spot and strokes. */
  dec: number;
  holeId: string;
  bx: number;
  by: number;
  strokes: number;
  /** World ticks between its thinks (the room: 3), and the tick of the last one. */
  step: number;
  lastTick: number;
  /** Trial putts still to play this phase, flat: angle, power, tag (−1, or what it's a shaken copy of). */
  queue: number[];
  tried: Tried[];
  /** Refining round; restarts after a missed moment; trial putts this decision. */
  round: number;
  restarts: number;
  spent: number;
  /** Looking ahead: which of `tried` (−1: none yet), its follow-up putts still to try, the best so far. */
  look: number;
  lookList: number[];
  lookQ: number[];
  lookBest: number;
  /** The putt decided on (shake included). */
  pa: number;
  pp: number;
  /**
   * Putts in a row that got nowhere (back where it was, or no nearer the cup by the way), and the
   * last putt: from where, the way left there, and how.
   */
  stuck: number;
  fromX: number;
  fromY: number;
  fromWay: number;
  lastA: number;
  lastP: number;
  /** Totals for measuring: trial putts over all its decisions, and decisions made. */
  trials: number;
  putts: number;
}

export function newGolfer(level: CpuLevel, seed: number): Golfer {
  return {
    level,
    seed,
    at: -1,
    rs: seed >>> 0,
    phase: PH_IDLE,
    dec: 0,
    holeId: "",
    bx: 0,
    by: 0,
    strokes: -1,
    step: STEPS_PER_ROOM_TICK,
    lastTick: -1,
    queue: [],
    tried: [],
    round: 0,
    restarts: 0,
    spent: 0,
    look: -1,
    lookList: [],
    lookQ: [],
    lookBest: Infinity,
    pa: 0,
    pp: 0,
    stuck: 0,
    fromX: NaN,
    fromY: NaN,
    fromWay: NaN,
    lastA: NaN,
    lastP: NaN,
    trials: 0,
    putts: 0,
  };
}

// ---------------------------------------------------------------------------------------------
// Levels.

export interface LevelSpec {
  /** The sweep: angles round the ball, and powers as multiples of the power that rolls the way left. */
  angles: number;
  powers: number[];
  /** Refining: the best `refineK`, `refineRounds` times, each round half as wide. */
  refineK: number;
  refineRounds: number;
  /**
   * Checking candidates against the hand: the best `robust` by score, then (while an unchecked one
   * could still beat the best checked) the next `robust`, up to four batches; twelve shaken copies each.
   */
  robust: number;
  /** Looking a putt ahead from the best `look`, with up to `lookTries` follow-up putts each. */
  look: number;
  lookTries: number;
  /**
   * What a jump costs in units of way. A jump is a gamble (fall short and it's a stroke and back),
   * so its foot counts as well short of where it lands, more so for a shaky hand: otherwise lying
   * at the foot looks as good as being over, and a golfer dithers there rather than jump or go round.
   */
  jump: number;
  /** What a tunnel's ride costs in units of way (a mouth guarded by bumpers is a gamble too). */
  tunnel: number;
  /**
   * What a stroke lost to water or out of bounds counts in planning (it's back where it was, and
   * the limit nearer): a shaky hand fears it more. Near the limit it counts more again.
   */
  lose: number;
  /**
   * How far it reckons a putt gets it, in units of way: strokes still to come from `way` out are
   * 1 + way / reach up to `reach`, then a stroke per 2 × reach. A shaky hand gets less far a putt,
   * so to it ground gained counts for more, and a long gamble for less.
   */
  reach: number;
  /**
   * The longest way the sweep's powers are sized for: from farther, it sweeps putts that roll about
   * this far (a shaky hand plays to the next bend rather than bang it round the course).
   */
  far: number;
  /** The most trial putts a decision may play. */
  cap: number;
  /** The moment it takes over a putt, in ticks from its ball stopping: [least, most]. */
  delay: [number, number];
  /**
   * The hand, one sigma: a sideways miss at the putt's length of `shakeL` units plus `shakeA` per
   * unit of length, and a power error of `shakeP` × (0.5 + power) as a share of the power.
   */
  shakeL: number;
  shakeA: number;
  shakeP: number;
}

export const LEVELS: Record<CpuLevel, LevelSpec> = {
  easy: {
    angles: 16,
    powers: [0.8, 1.1, 1.5],
    refineK: 2,
    refineRounds: 1,
    robust: 3,
    look: 0,
    lookTries: 0,
    jump: 700,
    tunnel: 400,
    lose: 2.2,
    reach: 450,
    far: 900,
    cap: 210,
    delay: [150, 240],
    shakeL: 6,
    shakeA: 0.11,
    shakeP: 0.12,
  },
  normal: {
    angles: 24,
    powers: [0.75, 1, 1.3, 1.7],
    refineK: 2,
    refineRounds: 2,
    robust: 4,
    look: 0,
    lookTries: 0,
    jump: 450,
    tunnel: 250,
    lose: 1.5,
    reach: 600,
    far: 1600,
    cap: 280,
    delay: [90, 180],
    shakeL: 7,
    shakeA: 0.06,
    shakeP: 0.12,
  },
  hard: {
    angles: 32,
    powers: [0.75, 1, 1.3, 1.7],
    refineK: 3,
    refineRounds: 3,
    robust: 5,
    look: 3,
    lookTries: 10,
    jump: 300,
    tunnel: 60,
    lose: 1.5,
    reach: 700,
    far: 1600,
    cap: 340,
    delay: [60, 120],
    shakeL: 3,
    shakeA: 0.032,
    shakeP: 0.06,
  },
};

/** At most this many trial putts per golfer per think (so one doesn't take the whole budget). */
export const PER_THINK = 16;
/** A trial putt is stepped at most this many ticks (6 s) before it's scored where it is. */
export const TRIAL_TICKS = 360;
/** Below this many trials when its moment comes on a hole with movers, it starts again. */
const MIN_TRIED = 12;
/**
 * A robustness check averages the candidate and twelve shaken copies (angle ±0.4σ to ±1.6σ, power
 * ±0.8σ and ±1.6σ): a little wider than the hand, on purpose, and dense, since a bank shot can fail between
 * copies that hold. A narrow shot reads as the gamble it is.
 */
const ROBUST_N = 13;
/** A putt that brings the ball less than this share of the way nearer got nowhere (counts `stuck`). */
const NO_PROGRESS = 0.1;

const PH_IDLE = 0;
const PH_SWEEP = 1;
const PH_REFINE = 2;
const PH_ROBUST = 3;
const PH_LOOK = 4;
const PH_DONE = 5;

// ---------------------------------------------------------------------------------------------
// The way to the cup: a distance field flooded from the cup, round the rails, through links.

/** Cell size of the way field, in units. */
export const WAY_CELL = 10;

/** A tunnel or a jump, seen backwards: a ball at `from` can get to `to`'s cell. */
interface Link {
  kind: 0 | 1;
  /** Its index in `hole.tunnels` or `hole.ramps`. */
  index: number;
}

export interface WayField {
  hole: Hole;
  x0: number;
  y0: number;
  cols: number;
  rows: number;
  /** Units of way to the cup from each cell's centre (Infinity: no way). */
  dist: Float64Array;
  /** 1: a ball can lie here (on a green, dry, clear of rails, blocks and posts by its radius). */
  pass: Uint8Array;
  /** 1: sand. */
  sand: Uint8Array;
  /** Tunnel mouths: 1 + the tunnel whose mouth swallows a ball here, else 0. */
  mouth: Uint8Array;
  /** The link a cell's way starts with (−1: rolling). */
  via: Int16Array;
  links: Link[];
  /** Where movers sweep: for each, a segment and a radius (flat: ax, ay, bx, by, r). */
  movers: number[];
}

const fields = new WeakMap<Hole, Map<string, WayField>>();

/**
 * The hole's way field for a level (built once per hole and jump and tunnel costs, cached by
 * the compiled hole, so a new hole never reads an old one's).
 */
export function wayField(hole: Hole, level: CpuLevel = "hard"): WayField {
  const { jump, tunnel } = LEVELS[level];
  const key = `${jump}:${tunnel}`;
  let byCost = fields.get(hole);
  if (!byCost) fields.set(hole, (byCost = new Map()));
  let f = byCost.get(key);
  if (!f) {
    f = buildField(hole, jump, tunnel);
    byCost.set(key, f);
  }
  return f;
}

const SQRT2 = Math.SQRT2;
const N8 = [
  [1, 0, 1],
  [-1, 0, 1],
  [0, 1, 1],
  [0, -1, 1],
  [1, 1, SQRT2],
  [1, -1, SQRT2],
  [-1, 1, SQRT2],
  [-1, -1, SQRT2],
];
/** Rolling through sand counts this much longer. */
const SAND_COST = 1.6;
/** Jumps land this far past a ramp's far edge (see "How the ball behaves"). */
const JUMP_MIN = 90;
const JUMP_MAX = 700;

function buildField(hole: Hole, jumpCost: number, tunnelCost: number): WayField {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const g of hole.greens) {
    minX = Math.min(minX, g.minX);
    minY = Math.min(minY, g.minY);
    maxX = Math.max(maxX, g.maxX);
    maxY = Math.max(maxY, g.maxY);
  }
  const x0 = Math.floor(minX);
  const y0 = Math.floor(minY);
  const cols = Math.max(1, Math.ceil((maxX - x0) / WAY_CELL));
  const rows = Math.max(1, Math.ceil((maxY - y0) / WAY_CELL));
  const n = cols * rows;
  const f: WayField = {
    hole,
    x0,
    y0,
    cols,
    rows,
    dist: new Float64Array(n).fill(Infinity),
    pass: new Uint8Array(n),
    sand: new Uint8Array(n),
    mouth: new Uint8Array(n),
    via: new Int16Array(n).fill(-1),
    links: [],
    movers: [],
  };
  const cx = (c: number): number => x0 + ((c % cols) + 0.5) * WAY_CELL;
  const cy = (c: number): number => y0 + (Math.floor(c / cols) + 0.5) * WAY_CELL;

  for (let c = 0; c < n; c++) {
    const x = cx(c);
    const y = cy(c);
    if (!onGreen(hole, x, y) || zoneAt(hole, ZONE_WATER, x, y) >= 0 || inBlock(hole, x, y)) continue;
    if (clearance(hole, x, y) < BALL_RADIUS - 1) continue;
    f.pass[c] = 1;
    if (zoneAt(hole, ZONE_SAND, x, y) >= 0) f.sand[c] = 1;
  }
  hole.tunnels.forEach((t, i) => {
    const r = TUNE.tunnelMouth + WAY_CELL * 0.5;
    for (let c = 0; c < n; c++) {
      const dx = cx(c) - t.ix;
      const dy = cy(c) - t.iy;
      if (dx * dx + dy * dy <= r * r && f.pass[c]) f.mouth[c] = i + 1;
    }
  });

  // Links backwards: to[cell] lists the cells a ball can get to it from, at what cost, by which link.
  const to = new Map<number, number[]>();
  const link = (from: number, target: number, cost: number, id: number): void => {
    if (from < 0 || target < 0) return;
    let l = to.get(target);
    if (!l) to.set(target, (l = []));
    l.push(from, cost, id);
  };
  hole.tunnels.forEach((t, i) => {
    const id = f.links.push({ kind: 0, index: i }) - 1;
    // It comes out at 260 at least, so it ends up a little way along the exit.
    const target = nearestPass(f, t.ox + t.ux * 40, t.oy + t.uy * 40, 6);
    for (let c = 0; c < n; c++) if (f.mouth[c] === i + 1) link(c, target, tunnelCost, id);
  });
  hole.ramps.forEach((r, i) => {
    const id = f.links.push({ kind: 1, index: i }) - 1;
    const foot = nearestPass(f, r.cx - r.ux * (r.hl + 16), r.cy - r.uy * (r.hl + 16), 3);
    for (let d = JUMP_MIN; d <= JUMP_MAX; d += WAY_CELL / 2) {
      const c = cellOf(f, r.cx + r.ux * (r.hl + d), r.cy + r.uy * (r.hl + d));
      if (c >= 0 && f.pass[c]) link(foot, c, jumpCost + d * 0.25, id);
    }
  });

  // Dijkstra from the cup.
  const heap = new Heap();
  const cup = hole.cup;
  for (let c = 0; c < n; c++) {
    const d = Math.hypot(cx(c) - cup.x, cy(c) - cup.y);
    if (d <= CUP_RADIUS + WAY_CELL * 0.75 && (f.pass[c] || d <= CUP_RADIUS)) {
      f.pass[c] = 1;
      f.dist[c] = d;
      heap.push(c, d);
    }
  }
  while (heap.size) {
    const d = heap.topKey();
    const c = heap.pop();
    if (d > f.dist[c]) continue;
    const i = c % cols;
    const j = Math.floor(c / cols);
    for (const [di, dj, step] of N8) {
      const ni = i + di;
      const nj = j + dj;
      if (ni < 0 || nj < 0 || ni >= cols || nj >= rows) continue;
      const m = nj * cols + ni;
      if (!f.pass[m] || f.mouth[m]) continue;
      // No cutting corners past a rail.
      if (di && dj && (!f.pass[j * cols + ni] || !f.pass[nj * cols + i])) continue;
      const nd = d + step * WAY_CELL * (f.sand[m] || f.sand[c] ? SAND_COST : 1);
      if (nd < f.dist[m]) {
        f.dist[m] = nd;
        f.via[m] = -1;
        heap.push(m, nd);
      }
    }
    const ls = to.get(c);
    if (ls) {
      for (let k = 0; k < ls.length; k += 3) {
        const m = ls[k];
        const nd = d + ls[k + 1];
        if (nd < f.dist[m]) {
          f.dist[m] = nd;
          f.via[m] = ls[k + 2];
          heap.push(m, nd);
        }
      }
    }
  }

  for (const m of hole.movers) {
    const r = m.reach + m.hw + BALL_RADIUS + 6;
    if (m.kind === MOVER_SLIDER) f.movers.push(m.fx, m.fy, m.tx, m.ty, r);
    else f.movers.push(m.fx, m.fy, m.fx, m.fy, r);
  }
  return f;
}

function cellOf(f: WayField, x: number, y: number): number {
  const i = Math.floor((x - f.x0) / WAY_CELL);
  const j = Math.floor((y - f.y0) / WAY_CELL);
  if (i < 0 || j < 0 || i >= f.cols || j >= f.rows) return -1;
  return j * f.cols + i;
}

const cellX = (f: WayField, c: number): number => f.x0 + ((c % f.cols) + 0.5) * WAY_CELL;
const cellY = (f: WayField, c: number): number => f.y0 + (Math.floor(c / f.cols) + 0.5) * WAY_CELL;

/** The passable cell (not a tunnel mouth) nearest (x, y), within `reach` cells; −1 if none. */
function nearestPass(f: WayField, x: number, y: number, reach: number): number {
  const i0 = Math.floor((x - f.x0) / WAY_CELL);
  const j0 = Math.floor((y - f.y0) / WAY_CELL);
  let best = -1;
  let bd = Infinity;
  for (let dj = -reach; dj <= reach; dj++)
    for (let di = -reach; di <= reach; di++) {
      const i = i0 + di;
      const j = j0 + dj;
      if (i < 0 || j < 0 || i >= f.cols || j >= f.rows) continue;
      const c = j * f.cols + i;
      if (!f.pass[c] || f.mouth[c]) continue;
      const d = (cellX(f, c) - x) ** 2 + (cellY(f, c) - y) ** 2;
      if (d < bd) {
        bd = d;
        best = c;
      }
    }
  return best;
}

/**
 * The way from (x, y) to the cup, in units (Infinity: none): the best of the nearby cells' way
 * plus the straight distance to them.
 */
export function wayAt(f: WayField, x: number, y: number): number {
  const i0 = Math.floor((x - f.x0) / WAY_CELL);
  const j0 = Math.floor((y - f.y0) / WAY_CELL);
  let best = Infinity;
  for (let reach = 1; reach <= 3 && best === Infinity; reach++) {
    for (let dj = -reach; dj <= reach; dj++)
      for (let di = -reach; di <= reach; di++) {
        const i = i0 + di;
        const j = j0 + dj;
        if (i < 0 || j < 0 || i >= f.cols || j >= f.rows) continue;
        const c = j * f.cols + i;
        const d = f.dist[c];
        if (d === Infinity) continue;
        const v = d + Math.hypot(cellX(f, c) - x, cellY(f, c) - y);
        if (v < best) best = v;
      }
  }
  return best;
}

/** The cell `wayAt` reads (x, y)'s way from (−1: none). */
function bestCell(f: WayField, x: number, y: number): number {
  const i0 = Math.floor((x - f.x0) / WAY_CELL);
  const j0 = Math.floor((y - f.y0) / WAY_CELL);
  let best = -1;
  let bv = Infinity;
  for (let dj = -2; dj <= 2; dj++)
    for (let di = -2; di <= 2; di++) {
      const i = i0 + di;
      const j = j0 + dj;
      if (i < 0 || j < 0 || i >= f.cols || j >= f.rows) continue;
      const c = j * f.cols + i;
      if (f.dist[c] === Infinity) continue;
      const v = f.dist[c] + Math.hypot(cellX(f, c) - x, cellY(f, c) - y);
      if (v < bv) {
        bv = v;
        best = c;
      }
    }
  return best;
}

/** Can a ball roll straight from (ax, ay) to (bx, by)? (Through passable cells, past no tunnel mouth.) */
function clearLine(f: WayField, ax: number, ay: number, bx: number, by: number, mouthOk: boolean): boolean {
  const len = Math.hypot(bx - ax, by - ay);
  const n = Math.ceil(len / 4);
  for (let k = 1; k < n; k++) {
    const u = k / n;
    const c = cellOf(f, ax + (bx - ax) * u, ay + (by - ay) * u);
    if (c < 0 || !f.pass[c]) return false;
    if (f.mouth[c] && !(mouthOk && (1 - u) * len < TUNE.tunnelMouth + WAY_CELL)) return false;
  }
  return true;
}

/** Where to aim from (x, y): the farthest point of the way in sight, and whether the way then takes a link. */
interface Aim {
  x: number;
  y: number;
  /** Straight distance to the aim point, and the way from the ball. */
  los: number;
  way: number;
  /** The aim is the cup itself. */
  cup: boolean;
  /** The link the way takes at the aim point (−1: none). */
  link: number;
}

function aimFrom(f: WayField, x: number, y: number): Aim {
  const way = wayAt(f, x, y);
  const cup = f.hole.cup;
  const toCup = Math.hypot(cup.x - x, cup.y - y);
  if (clearLine(f, x, y, cup.x, cup.y, false) && way < toCup * 1.15 + WAY_CELL * 2)
    return { x: cup.x, y: cup.y, los: toCup, way, cup: true, link: -1 };
  // Walk down the field, then aim at the farthest point of the walk in a straight line from the ball.
  const path: number[] = [];
  let cur = bestCell(f, x, y);
  let link = -1;
  for (let k = 0; cur >= 0 && k < 800; k++) {
    path.push(cur);
    if (f.via[cur] >= 0) {
      link = f.via[cur];
      break;
    }
    if (f.dist[cur] <= CUP_RADIUS) break;
    const i = cur % f.cols;
    const j = Math.floor(cur / f.cols);
    let next = -1;
    let nd = f.dist[cur];
    for (const [di, dj] of N8) {
      const ni = i + di;
      const nj = j + dj;
      if (ni < 0 || nj < 0 || ni >= f.cols || nj >= f.rows) continue;
      const m = nj * f.cols + ni;
      if (f.dist[m] < nd) {
        nd = f.dist[m];
        next = m;
      }
    }
    cur = next;
  }
  for (let k = path.length - 1; k >= 0; k--) {
    const c = path[k];
    const px = cellX(f, c);
    const py = cellY(f, c);
    if (k === 0 || clearLine(f, x, y, px, py, true)) {
      const atLink = k === path.length - 1 ? link : -1;
      if (atLink >= 0 && f.links[atLink].kind === 0) {
        const t = f.hole.tunnels[f.links[atLink].index];
        return { x: t.ix, y: t.iy, los: Math.hypot(t.ix - x, t.iy - y), way, cup: false, link: atLink };
      }
      if (atLink >= 0) {
        const r = f.hole.ramps[f.links[atLink].index];
        return { x: r.cx, y: r.cy, los: Math.hypot(r.cx - x, r.cy - y), way, cup: false, link: atLink };
      }
      return { x: px, y: py, los: Math.hypot(px - x, py - y), way, cup: false, link: -1 };
    }
  }
  return { x: cup.x, y: cup.y, los: toCup, way, cup: false, link: -1 };
}

// ---------------------------------------------------------------------------------------------
// Power and scoring.

/** How far a putt rolls on open felt, by power (measured: see CLAUDE.md). */
const ROLL: [number, number][] = [
  [0, 0],
  [0.05, 11],
  [0.1, 42],
  [0.2, 145],
  [0.3, 290],
  [0.4, 450],
  [0.5, 640],
  [0.6, 840],
  [0.7, 1060],
  [0.8, 1280],
  [0.9, 1510],
  [1, 1750],
];

/** The power that rolls a ball `d` units on open felt (1 for more than full power rolls). */
export function powerFor(d: number): number {
  if (d <= 0) return TUNE.minPower;
  for (let k = 1; k < ROLL.length; k++) {
    const [p1, d1] = ROLL[k];
    if (d <= d1) {
      const [p0, d0] = ROLL[k - 1];
      return Math.max(TUNE.minPower, p0 + ((p1 - p0) * (d - d0)) / (d1 - d0));
    }
  }
  return 1;
}

/** Strokes still to come from `way` units out (holing from right by the cup is about 1). */
function strokesFrom(way: number): number {
  if (way === Infinity) return 4;
  return way <= tReach ? 1 + way / tReach : 2 + (way - tReach) / (2 * tReach);
}

/** The score of the last trial (see `Tried`), written by `scoreBall`. */
let tS = 0;
/** The level's weight of a lost stroke, for `scoreBall` (set by `think`). */
let tLose = 1.5;
/** The level's `reach`, for `strokesFrom` (set by `think`). */
let tReach = 700;
let tE = 0;
let tH = 0;

function scoreBall(f: WayField, w: World, b: Ball, strokes0: number, ticks: number, capped: boolean): void {
  if (b.state === ST_HOLED) {
    tH = 1;
    tE = 0;
    tS = 1 + b.strokes - strokes0 - 1 + ticks / 100000;
    return;
  }
  tH = 0;
  // A stroke lost to water or out of bounds counts a little more than a stroke (it's back where it
  // was, and the stroke limit comes nearer), and much more when the limit is close.
  const lost = b.strokes - strokes0 - 1;
  const pen = lost * (w.hole.strokeLimit - b.strokes <= 2 ? tLose + 0.7 : tLose);
  if (b.state === ST_OUT || b.strokes >= w.hole.strokeLimit) {
    // Out of strokes: the penalty, whatever else happens.
    tE = 2 + wayAt(f, b.x, b.y) / 100000;
    tS = 1 + pen + tE;
    return;
  }
  let e = strokesFrom(wayAt(f, b.x, b.y));
  if (capped) e += 0.5;
  else {
    if (zoneAt(w.hole, ZONE_SAND, b.x, b.y) >= 0) e += 0.15;
    const ms = f.movers;
    for (let k = 0; k < ms.length; k += 5) {
      const ax = ms[k];
      const ay = ms[k + 1];
      const dx = ms[k + 2] - ax;
      const dy = ms[k + 3] - ay;
      const l2 = dx * dx + dy * dy;
      let u = l2 > 0 ? ((b.x - ax) * dx + (b.y - ay) * dy) / l2 : 0;
      u = u < 0 ? 0 : u > 1 ? 1 : u;
      if (Math.hypot(b.x - ax - u * dx, b.y - ay - u * dy) < ms[k + 4]) {
        e += 0.2;
        break;
      }
    }
  }
  tE = e;
  // Strokes left after this one that probably won't finish the hole: the limit is near, play safer.
  const left = w.hole.strokeLimit - b.strokes;
  if (e + 0.5 > left) e += 1.5 * (e + 0.5 - left);
  tS = 1 + pen + e;
}

/** Play one trial putt from `base` in `tw`, and score it (into tS, tE, tH). */
function trial(f: WayField, base: World, tw: World, slot: number, a: number, p: number): void {
  copyWorld(base, tw);
  const b = tw.balls[slot]!;
  const s0 = b.strokes;
  if (!putt(tw, slot, a, p)) {
    tS = 9;
    tE = 8;
    tH = 0;
    return;
  }
  let n = 0;
  while (isMoving(b) && n < TRIAL_TICKS) {
    stepWorld(tw);
    n++;
  }
  scoreBall(f, tw, b, s0, n, isMoving(b));
}

// ---------------------------------------------------------------------------------------------
// Candidates.

/** The obvious putts from (x, y), flat (angle, power): at the cup, the next corner, a link. */
function obvious(f: WayField, x: number, y: number, many: boolean, out: number[]): Aim {
  const aim = aimFrom(f, x, y);
  const a = Math.atan2(aim.y - y, aim.x - x);
  const add = (ang: number, p: number): void => {
    out.push(ang, Math.max(TUNE.minPower, Math.min(1, p)));
  };
  if (aim.cup) {
    for (const extra of many ? [4, 12, 25, 45] : [10, 30]) add(a, powerFor(aim.los + extra));
  } else if (aim.link >= 0 && f.links[aim.link].kind === 0) {
    for (const extra of many ? [25, 100, 300] : [40, 200]) add(a, powerFor(aim.los + extra));
  } else if (aim.link >= 0) {
    // A jump: a spread of speeds at the foot.
    const base = powerFor(aim.los);
    for (let p = 0.45; p <= 1.0001; p += many ? 0.05 : 0.1) add(a, Math.max(p, base));
  } else {
    const rest = Math.max(0, aim.way - aim.los);
    const rolls = many ? [aim.los + 40, aim.los + rest * 0.5 + 40, aim.los + rest + 40] : [aim.los + 40, aim.los + rest + 40];
    for (const d of rolls) add(a, powerFor(d));
  }
  return aim;
}

/** Every candidate of the first phase: the obvious ones and the sweep. */
function sweep(f: WayField, x: number, y: number, spec: LevelSpec, out: number[]): void {
  const pairs: number[] = [];
  const aim = obvious(f, x, y, spec.look > 0 || spec.robust > 0, pairs);
  for (let k = 0; k < pairs.length; k += 2) out.push(pairs[k], pairs[k + 1], -1);
  const a0 = Math.atan2(aim.y - y, aim.x - x);
  const way = aim.way === Infinity ? 600 : Math.min(aim.way, spec.far);
  const pw = powerFor(way + 20);
  for (let k = 0; k < spec.angles; k++) {
    const a = a0 + ((k + 0.5) * 2 * Math.PI) / spec.angles;
    for (const m of spec.powers) out.push(a, Math.max(0.08, Math.min(1, pw * m)), -1);
  }
}

// ---------------------------------------------------------------------------------------------
// Scratch worlds (module memory, by golfer; a new decision or a new hole rebuilds them).

interface Scratch {
  hole: Hole;
  key: number;
  /** The world at the tick the putt will be played, other moving balls taken out. */
  base: World;
  trial: World;
  /** After a looked-ahead candidate's putt, at the tick of the putt after (`lookKey`: which). */
  look: World;
  lookKey: number;
}

const scratches = new WeakMap<Golfer, Scratch>();

function scratchFor(g: Golfer, world: World, slot: number): Scratch {
  let sc = scratches.get(g);
  if (sc && sc.hole === world.hole && sc.key === g.dec) return sc;
  if (!sc || sc.hole !== world.hole) {
    sc = {
      hole: world.hole,
      key: -1,
      base: newWorld(world.hole, [], { record: false }),
      trial: newWorld(world.hole, [], { record: false }),
      look: newWorld(world.hole, [], { record: false }),
      lookKey: -1,
    };
    scratches.set(g, sc);
  }
  sc.key = g.dec;
  sc.lookKey = -1;
  const base = sc.base;
  copyWorld(world, base);
  for (let s = 0; s < MAX_BALLS; s++) {
    const b = base.balls[s];
    if (s !== slot && b && isMoving(b)) base.balls[s] = null;
  }
  advance(base, g.at);
  return sc;
}

/** Take a world on to `tick`: movers only depend on the tick, so with none it's just the clock. */
function advance(w: World, tick: number): void {
  if (!w.hole.movers.length) {
    if (tick > w.tick) w.tick = tick;
    return;
  }
  // A resting ball in a mover's way gets knocked, so step it.
  while (w.tick < tick) stepWorld(w);
}

// ---------------------------------------------------------------------------------------------
// Thinking.

function rand(g: Golfer): number {
  const r = rngStep(g.rs);
  g.rs = r.state;
  return r.value;
}

function gauss(g: Golfer): number {
  const u = Math.max(1e-9, rand(g));
  const v = rand(g);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** The level's hand at power `p`: one sigma of angle error, and of power error as a share. */
function shakeOf(spec: LevelSpec, p: number): [number, number] {
  // Sideways, the hand misses by a little at any length and more the longer the putt.
  const d = Math.max(30, rollOf(p));
  const sideways = spec.shakeL + spec.shakeA * d;
  return [Math.min(0.35, sideways / d), spec.shakeP * (0.5 + p)];
}

/** How far power `p` rolls on open felt (the table `powerFor` reads backwards). */
export function rollOf(p: number): number {
  for (let k = 1; k < ROLL.length; k++) {
    const [p1, d1] = ROLL[k];
    if (p <= p1) {
      const [p0, d0] = ROLL[k - 1];
      return d0 + ((d1 - d0) * (p - p0)) / (p1 - p0);
    }
  }
  return ROLL[ROLL.length - 1][1];
}

function startDecision(g: Golfer, world: World, b: Ball): void {
  const spec = LEVELS[g.level];
  const moved = Math.hypot(b.x - g.fromX, b.y - g.fromY);
  const nearer = g.fromWay - wayAt(wayField(world.hole, g.level), b.x, b.y);
  if (b.strokes > g.strokes && g.holeId === world.hole.id && (moved < 4 || !(nearer >= NO_PROGRESS * g.fromWay))) g.stuck++;
  else if (g.holeId !== world.hole.id || b.strokes !== g.strokes) g.stuck = 0;
  g.dec++;
  g.holeId = world.hole.id;
  g.bx = b.x;
  g.by = b.y;
  g.strokes = b.strokes;
  g.phase = PH_SWEEP;
  g.queue = [];
  g.tried = [];
  g.round = 0;
  g.spent = 0;
  g.look = -1;
  g.lookList = [];
  g.lookQ = [];
  g.lookBest = Infinity;
  g.restarts = 0;
  const [lo, hi] = spec.delay;
  let d = lo + rand(g) * (hi - lo);
  const left = world.end - Math.max(world.tick, world.go);
  // Short of time: hurry.
  if (left < d + 120) d = Math.max(g.step, Math.min(d, left / 4));
  setMoment(g, world, d);
  const f = wayField(world.hole, g.level);
  sweep(f, b.x, b.y, spec, g.queue);
}

/** Putt `d` ticks from now (from `go` if it hasn't opened), on a tick it will be asked on. */
function setMoment(g: Golfer, world: World, d: number): void {
  const from = Math.max(world.tick, world.go);
  const steps = Math.max(1, Math.ceil((from + d - world.tick) / g.step));
  g.at = Math.min(world.tick + steps * g.step, world.end - 1);
}

/** Fill the queue for the next phase (or decide). */
function nextPhase(g: Golfer, world: World, slot: number): void {
  const spec = LEVELS[g.level];
  if (g.phase === PH_SWEEP || g.phase === PH_REFINE) {
    if (g.phase === PH_SWEEP) g.phase = PH_REFINE;
    if (g.round < spec.refineRounds) {
      const da = Math.PI / spec.angles / 2 ** g.round;
      const dp = 0.12 / 2 ** g.round;
      for (const t of top(g.tried, spec.refineK, (t) => t.s, da / 2)) {
        g.queue.push(t.a - da, t.p, -1, t.a + da, t.p, -1, t.a, t.p * (1 - dp), -1, t.a, t.p * (1 + dp), -1);
      }
      g.round++;
      return;
    }
    g.phase = PH_ROBUST;
    g.round = 0;
  }
  if (g.phase === PH_ROBUST) {
    // Check the best against the hand; while an unchecked one's own score could still beat the best
    // checked mean (the best were risky), check the next ones too, up to 3 more batches.
    const checked = g.tried.filter(done);
    const bestR = checked.length ? Math.min(...checked.map((t) => t.r)) : Infinity;
    const started = g.tried.filter((t) => t.r >= 0);
    const next =
      g.round > 3 ? [] : top(g.tried, spec.robust, (t) => (t.r >= 0 || t.s >= bestR - 0.02 ? Infinity : t.s), 0.06, started);
    const b = world.balls[slot]!;
    // Wider when stuck, and when strokes run short.
    const wide = 1 + 0.5 * Math.min(g.stuck, 3) + (world.hole.strokeLimit - b.strokes <= 3 ? 0.3 : 0);
    g.round++;
    for (const t of next) {
      if (t.r >= 0 || t.s >= bestR - 0.02) continue;
      const i = g.tried.indexOf(t);
      const [sa0, sp0] = shakeOf(spec, t.p);
      const sa = sa0 * wide;
      const sp = sp0 * wide;
      t.r = t.s / ROBUST_N;
      for (const k of [-1.6, -1.2, -0.8, -0.4, 0.4, 0.8, 1.2, 1.6]) g.queue.push(t.a + k * sa, t.p, i);
      for (const k of [-1.6, -0.8, 0.8, 1.6]) g.queue.push(t.a, t.p * (1 + k * sp), i);
    }
    if (g.queue.length) return;
    g.phase = PH_LOOK;
    if (spec.look > 0 && !g.tried.some((t) => t.h && done(t) && t.r < 0.6)) {
      const pool = g.tried.filter((t) => !t.h && done(t));
      g.lookList = top(pool, spec.look, keyOf, 0.03).map((t) => g.tried.indexOf(t));
    }
    if (g.lookList.length) return;
  }
  decide(g, world, slot);
}

/** The best `k` by `key` (Infinity: never), skipping near-twins of ones taken and of `taken`. */
function top(list: Tried[], k: number, key: (t: Tried) => number, near: number, taken: Tried[] = []): Tried[] {
  const sorted = list.filter((t) => key(t) < Infinity).sort((a, b) => key(a) - key(b));
  const out: Tried[] = [];
  const twin = (o: Tried, t: Tried): boolean => Math.abs(o.a - t.a) < near && Math.abs(o.p - t.p) < 0.15;
  for (const t of sorted) {
    if (out.length >= k) break;
    if (out.some((o) => twin(o, t)) || taken.some((o) => twin(o, t))) continue;
    out.push(t);
  }
  return out;
}

/** Has it been checked against all its shaken copies? */
const done = (t: Tried): boolean => t.n === ROBUST_N - 1;

/** What a candidate is worth, with whatever has been learnt about it. */
function keyOf(t: Tried): number {
  let k = done(t) ? t.r : t.s;
  if (t.v >= 0) k += t.v - t.e;
  return k;
}

function decide(g: Golfer, world: World, slot: number): void {
  const spec = LEVELS[g.level];
  const b = world.balls[slot]!;
  const checked = g.tried.filter(done);
  const pool = checked.length ? checked : g.tried;
  let choice: Tried | null = null;
  if (pool.length) {
    const near = (t: Tried): boolean => Math.abs(t.a - g.lastA) < 0.1 && Math.abs(t.p - g.lastP) < 0.1;
    const key = (t: Tried): number => keyOf(t) + (g.stuck && near(t) ? 0.6 * g.stuck : 0);
    for (const t of pool) if (!choice || key(t) < key(choice)) choice = t;
  }
  let a: number;
  let p: number;
  if (choice) {
    a = choice.a;
    p = choice.p;
  } else {
    // Nothing tried at all: straight at the cup.
    const cup = world.hole.cup;
    a = Math.atan2(cup.y - b.y, cup.x - b.x);
    p = powerFor(Math.hypot(cup.x - b.x, cup.y - b.y) + 30);
  }
  g.lastA = a;
  g.lastP = p;
  const [sa, sp] = shakeOf(spec, p);
  g.pa = a + gauss(g) * sa;
  g.pp = Math.max(TUNE.minPower, Math.min(1, p * (1 + gauss(g) * sp)));
  g.phase = PH_DONE;
}

/** One trial's worth of looking ahead: replaying a candidate, or one putt after it. */
function lookStep(g: Golfer, world: World, slot: number, sc: Scratch, f: WayField): void {
  const idx = g.lookList[0];
  const t = g.tried[idx];
  if (sc.lookKey !== idx) {
    // Play the candidate into `look` and take it on to the next putt's moment.
    trial(f, sc.base, sc.look, slot, t.a, t.p);
    const lw = sc.look;
    lw.tick = Math.min(lw.end - 1, lw.tick);
    advance(lw, Math.min(lw.end - 1, lw.tick + 60));
    sc.lookKey = idx;
    if (g.look !== idx) {
      g.look = idx;
      g.lookBest = Infinity;
      g.lookQ = [];
      const b = lw.balls[slot]!;
      if (canPutt(lw, slot)) {
        const out: number[] = [];
        obvious(f, b.x, b.y, true, out);
        const n = Math.min(out.length, LEVELS[g.level].lookTries * 2);
        g.lookQ = out.slice(0, n);
        if (n >= 2 && g.lookQ.length / 2 < LEVELS[g.level].lookTries) g.lookQ.push(out[0] - 0.03, out[1], out[0] + 0.03, out[1]);
      }
    }
    return;
  }
  if (g.lookQ.length) {
    const a = g.lookQ.shift()!;
    const p = g.lookQ.shift()!;
    trial(f, sc.look, sc.trial, slot, a, p);
    g.lookBest = Math.min(g.lookBest, tS);
  }
  if (!g.lookQ.length) {
    // From there, `lookBest` more strokes (at least one).
    t.v = g.lookBest === Infinity ? t.e : Math.min(t.e, g.lookBest);
    g.lookList.shift();
    g.look = -1;
  }
}

/**
 * Called once per room tick for each CPU golfer, whatever its ball is doing. Returns the putt to
 * play now, or null (its ball is moving or done, or it's still thinking). Never changes `world`.
 * Each trial putt it plays costs 1 from `budget`.
 */
export function think(g: Golfer, world: World, slot: number, budget: Budget): Putt | null {
  if (g.lastTick >= 0 && world.tick > g.lastTick) g.step = Math.min(6, world.tick - g.lastTick);
  g.lastTick = world.tick;
  const b = world.balls[slot];
  if (!b || !canPutt(world, slot)) {
    if (g.phase !== PH_IDLE) {
      g.phase = PH_IDLE;
      g.at = -1;
    }
    return null;
  }
  // A new decision if anything it was about changed (a resting ball eased off another by a hair isn't).
  const shifted = Math.abs(g.bx - b.x) > 2 || Math.abs(g.by - b.y) > 2;
  if (g.phase === PH_IDLE || g.holeId !== world.hole.id || shifted || g.strokes !== b.strokes) startDecision(g, world, b);

  const spec = LEVELS[g.level];
  const f = wayField(world.hole, g.level);
  tLose = spec.lose;
  tReach = spec.reach;
  let used = 0;
  let sc: Scratch | null = null;
  while (g.phase !== PH_DONE && budget.left > 0 && used < PER_THINK) {
    if (g.spent >= spec.cap) {
      decide(g, world, slot);
      break;
    }
    if (!sc) {
      const fresh = scratches.get(g)?.key !== g.dec || scratches.get(g)?.hole !== world.hole;
      sc = scratchFor(g, world, slot);
      if (fresh) {
        // Building the world at the moment (stepping movers there) costs about a trial.
        budget.left--;
        used++;
        continue;
      }
    }
    if (g.phase === PH_LOOK) {
      if (!g.lookList.length) {
        decide(g, world, slot);
        break;
      }
      lookStep(g, world, slot, sc, f);
    } else {
      if (!g.queue.length) {
        nextPhase(g, world, slot);
        continue;
      }
      const a = g.queue.shift()!;
      const p = Math.max(TUNE.minPower, Math.min(1, g.queue.shift()!));
      const tag = g.queue.shift()!;
      trial(f, sc.base, sc.trial, slot, a, p);
      if (tag >= 0) {
        // A shaken copy: into its candidate's mean.
        g.tried[tag].r += tS / ROBUST_N;
        g.tried[tag].n++;
      } else g.tried.push({ a, p, s: tS, e: tE, h: tH, r: -1, n: 0, v: -1 });
    }
    budget.left--;
    used++;
    g.spent++;
    g.trials++;
  }

  if (world.tick < g.at) return null;
  if (g.phase !== PH_DONE) {
    if (!world.hole.movers.length && world.tick < world.end - g.step * 2) return null; // keep thinking
    if (g.spent >= MIN_TRIED || g.restarts >= 2 || world.tick >= world.end - g.step * 2) decide(g, world, slot);
    else {
      // Its moment came too soon to have tried anything: a new moment, the search again.
      g.restarts++;
      g.dec++;
      g.queue = [];
      g.tried = [];
      g.round = 0;
      g.phase = PH_SWEEP;
      setMoment(g, world, 30);
      sweep(f, b.x, b.y, spec, g.queue);
      return null;
    }
  }
  g.phase = PH_IDLE;
  g.at = -1;
  g.fromX = b.x;
  g.fromY = b.y;
  g.fromWay = wayAt(wayField(world.hole, g.level), b.x, b.y);
  g.putts++;
  return { angle: g.pa, power: g.pp };
}

// ---------------------------------------------------------------------------------------------
// A small binary heap of cells by key.

class Heap {
  private keys: number[] = [];
  private vals: number[] = [];
  get size(): number {
    return this.vals.length;
  }
  topKey(): number {
    return this.keys[0];
  }
  push(v: number, k: number): void {
    const ks = this.keys;
    const vs = this.vals;
    let i = vs.length;
    ks.push(k);
    vs.push(v);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (ks[p] <= k) break;
      ks[i] = ks[p];
      vs[i] = vs[p];
      i = p;
    }
    ks[i] = k;
    vs[i] = v;
  }
  pop(): number {
    const ks = this.keys;
    const vs = this.vals;
    const top = vs[0];
    const k = ks.pop()!;
    const v = vs.pop()!;
    const n = vs.length;
    if (n) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && ks[c + 1] < ks[c]) c++;
        if (ks[c] >= k) break;
        ks[i] = ks[c];
        vs[i] = vs[c];
        i = c;
      }
      ks[i] = k;
      vs[i] = v;
    }
    return top;
  }
}
