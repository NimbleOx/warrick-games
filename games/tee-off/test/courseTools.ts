import { BALL_RADIUS } from "../src/shared/constants";
import { clearance, inBlock, onGreen, ZONE_WATER, zoneAt, type Hole } from "../src/shared/hole";
import {
  copyWorld,
  isMoving,
  newWorld,
  putt,
  ST_HOLED,
  ST_REST,
  ST_TEE,
  stepWorld,
  type Ball,
  type World,
} from "../src/shared/sim";

/**
 * Tools for checking a hole: how far a spot is from the cup by the way a ball can go (round the
 * rails, through tunnels, over jumps), trial putts on a world copy, and a small search for the
 * fewest putts that hole out. Used by `course.test.ts` and the drawing in `measure/`.
 */

/** The distance map's cell size, in units. */
export const CELL = 10;
const COLS = Math.ceil(1200 / CELL);
const ROWS = Math.ceil(720 / CELL);

/** Can a ball's centre lie here (on a green, out of water and blocks, clear of every rail)? */
export function canLie(hole: Hole, x: number, y: number): boolean {
  return (
    onGreen(hole, x, y) && !inBlock(hole, x, y) && zoneAt(hole, ZONE_WATER, x, y) < 0 && clearance(hole, x, y) >= BALL_RADIUS - 1
  );
}

export interface DistMap {
  hole: Hole;
  /** By cell: the way left to the cup, or Infinity where a ball can't lie or can't get there. */
  d: Float64Array;
}

const maps = new Map<Hole, DistMap>();

/**
 * The way left to the cup from every cell, by Dijkstra out from the cup over cells a ball can lie
 * in (8 neighbours). A tunnel links its mouth to its exit at no cost; a ramp links its far edge to
 * every cell a jump could land in straight ahead of it (90 to 650 units on), at the flight's
 * length. Movers are ignored (they move on).
 */
export function distMap(hole: Hole): DistMap {
  const cached = maps.get(hole);
  if (cached) return cached;
  const n = COLS * ROWS;
  const ok = new Uint8Array(n);
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) ok[r * COLS + c] = canLie(hole, (c + 0.5) * CELL, (r + 0.5) * CELL) ? 1 : 0;
  }
  const cellOf = (x: number, y: number): number => {
    const c = Math.floor(x / CELL);
    const r = Math.floor(y / CELL);
    return c < 0 || r < 0 || c >= COLS || r >= ROWS ? -1 : r * COLS + c;
  };
  // Reverse links: reaching `to` means a ball at `from` could get there.
  const links = new Map<number, { from: number; cost: number }[]>();
  const link = (from: number, to: number, cost: number): void => {
    if (from < 0 || to < 0) return;
    if (!links.has(to)) links.set(to, []);
    links.get(to)!.push({ from, cost });
  };
  for (const t of hole.tunnels) {
    // The cells round the mouth all lead in.
    for (let dy = -15; dy <= 15; dy += CELL) {
      for (let dx = -15; dx <= 15; dx += CELL) {
        const m = cellOf(t.ix + dx, t.iy + dy);
        if (m >= 0) ok[m] = 1;
        link(m, cellOf(t.ox, t.oy), 0);
      }
    }
  }
  for (const rp of hole.ramps) {
    // Every cell across the ramp's far edge leads to every landing cell ahead of it.
    for (let across = -rp.hw + 5; across <= rp.hw - 5; across += CELL) {
      const ex = rp.cx + rp.ux * rp.hl - rp.uy * across;
      const ey = rp.cy + rp.uy * rp.hl + rp.ux * across;
      const edge = cellOf(ex - rp.ux * 5, ey - rp.uy * 5);
      for (let fly = 90; fly <= 650; fly += CELL) {
        const lx = ex + rp.ux * fly;
        const ly = ey + rp.uy * fly;
        const land = cellOf(lx, ly);
        if (land >= 0 && ok[land]) link(edge, land, fly);
      }
    }
  }
  const d = new Float64Array(n).fill(Infinity);
  const start = cellOf(hole.cup.x, hole.cup.y);
  d[start] = 0;
  // A plain binary heap of [dist, cell].
  const heap: number[][] = [[0, start]];
  const push = (e: number[]): void => {
    heap.push(e);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p][0] <= heap[i][0]) break;
      [heap[p], heap[i]] = [heap[i], heap[p]];
      i = p;
    }
  };
  const pop = (): number[] => {
    const top = heap[0];
    const last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i], heap[m]];
        i = m;
      }
    }
    return top;
  };
  const relax = (cell: number, nd: number): void => {
    if (nd < d[cell]) {
      d[cell] = nd;
      push([nd, cell]);
    }
  };
  while (heap.length) {
    const [dist, cell] = pop();
    if (dist > d[cell]) continue;
    const r = Math.floor(cell / COLS);
    const c = cell % COLS;
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        if (!dr && !dc) continue;
        const rr = r + dr;
        const cc = c + dc;
        if (rr < 0 || cc < 0 || rr >= ROWS || cc >= COLS) continue;
        const nb = rr * COLS + cc;
        if (!ok[nb]) continue;
        // No cutting a corner between two cells a ball can't lie in.
        if (dr && dc && (!ok[r * COLS + cc] || !ok[rr * COLS + c])) continue;
        relax(nb, dist + (dr && dc ? CELL * Math.SQRT2 : CELL));
      }
    }
    for (const l of links.get(cell) ?? []) relax(l.from, dist + l.cost);
  }
  const map = { hole, d };
  maps.set(hole, map);
  return map;
}

/** The way left to the cup from (x, y): the nearest finite cell within a cell or two. */
export function distAt(map: DistMap, x: number, y: number): number {
  const c0 = Math.floor(x / CELL);
  const r0 = Math.floor(y / CELL);
  let best = Infinity;
  for (let ring = 0; ring <= 2 && best === Infinity; ring++) {
    for (let r = r0 - ring; r <= r0 + ring; r++) {
      for (let c = c0 - ring; c <= c0 + ring; c++) {
        if (r < 0 || c < 0 || r >= ROWS || c >= COLS) continue;
        const v = map.d[r * COLS + c];
        if (v < Infinity) {
          const cx = (c + 0.5) * CELL - x;
          const cy = (r + 0.5) * CELL - y;
          best = Math.min(best, v + Math.sqrt(cx * cx + cy * cy));
        }
      }
    }
  }
  return best;
}

export interface Trial {
  angle: number;
  power: number;
  holed: boolean;
  x: number;
  y: number;
  strokes: number;
  /** The way left from where it stopped (0 if holed). */
  dist: number;
  /** The tick it came to rest. */
  tick: number;
}

/** A one-ball world on `hole` past its countdown, the ball resting at (x, y) at `tick`. */
export function oneBall(hole: Hole, x = hole.tee.x, y = hole.tee.y, tick?: number): World {
  const w = newWorld(hole, [0], { record: false });
  w.tick = tick ?? w.go;
  w.end = w.tick + 1_000_000;
  const b = w.balls[0]!;
  b.x = x;
  b.y = y;
  b.sx = x;
  b.sy = y;
  b.state = x === hole.tee.x && y === hole.tee.y ? ST_TEE : ST_REST;
  return w;
}

const scratch = new Map<Hole, World>();

/** Play one putt on a copy of `from` (slot 0) and step until the ball stops. */
export function trial(from: World, angle: number, power: number, maxTicks = 1500): Trial {
  let w = scratch.get(from.hole);
  if (!w) {
    w = newWorld(from.hole, [0], { record: false });
    scratch.set(from.hole, w);
  }
  copyWorld(from, w);
  const b = w.balls[0]!;
  const map = distMap(from.hole);
  putt(w, 0, angle, power);
  let n = 0;
  while (isMoving(b) && n < maxTicks) {
    stepWorld(w);
    n++;
  }
  const holed = b.state === ST_HOLED;
  return {
    angle,
    power,
    holed,
    x: b.x,
    y: b.y,
    strokes: b.strokes,
    dist: holed ? 0 : distAt(map, b.x, b.y),
    tick: w.tick,
  };
}

/** The world after a trial: `from` with the ball where the trial left it. */
export function after(from: World, t: Trial): World {
  const w = newWorld(from.hole, [0], { record: false });
  copyWorld(from, w);
  w.tick = t.tick;
  const b: Ball = w.balls[0]!;
  b.x = t.x;
  b.y = t.y;
  b.sx = t.x;
  b.sy = t.y;
  b.vx = 0;
  b.vy = 0;
  b.strokes = t.strokes;
  b.state = Math.hypot(t.x - from.hole.tee.x, t.y - from.hole.tee.y) <= 24 ? ST_TEE : ST_REST;
  return w;
}

const DEG = Math.PI / 180;

/** Coarse trials from a world: `angles` directions round the circle at every power in `powers`. */
export function sweep(w: World, angles = 120, powers = POWERS): Trial[] {
  const out: Trial[] = [];
  for (let i = 0; i < angles; i++) for (const p of powers) out.push(trial(w, (i * 2 * Math.PI) / angles, p));
  return out;
}

export const POWERS = [0.08, 0.12, 0.16, 0.2, 0.25, 0.3, 0.35, 0.4, 0.46, 0.52, 0.58, 0.64, 0.7, 0.77, 0.84, 0.92, 1];

/** Finer trials round the best coarse ones. */
export function refine(w: World, best: Trial[], count = 6): Trial[] {
  const out: Trial[] = [];
  for (const t of best.slice(0, count)) {
    for (let da = -1.5; da <= 1.5; da += 0.5) {
      for (let dp = -0.03; dp <= 0.031; dp += 0.01) {
        out.push(trial(w, t.angle + da * DEG, Math.max(0.04, Math.min(1, t.power + dp))));
      }
    }
  }
  return out;
}

const byGoal = (a: Trial, b: Trial): number =>
  a.holed !== b.holed ? (a.holed ? -1 : 1) : a.strokes - b.strokes || a.dist - b.dist;

/** The fewest putts the search finds that hole out from `w` within `depth`, or null. */
export function holeOut(w: World, depth: number, beam = 3): Trial[] | null {
  const all = sweep(w).sort(byGoal);
  const refined = refine(w, all).sort(byGoal);
  const ranked = [...refined, ...all].sort(byGoal);
  const done = ranked.find((t) => t.holed && t.strokes - (w.balls[0]!.strokes ?? 0) === 1);
  if (done) return [done];
  if (depth <= 1) return null;
  // The best few distinct spots (no penalty strokes), each tried a level deeper.
  const picks: Trial[] = [];
  for (const t of ranked) {
    if (t.holed || t.strokes - w.balls[0]!.strokes !== 1 || !Number.isFinite(t.dist)) continue;
    if (picks.some((p) => Math.hypot(p.x - t.x, p.y - t.y) < 40)) continue;
    picks.push(t);
    if (picks.length >= beam) break;
  }
  let best: Trial[] | null = null;
  for (const p of picks) {
    const rest = holeOut(after(w, p), depth - 1, beam);
    if (rest && (!best || rest.length + 1 < best.length)) best = [p, ...rest];
    if (best && best.length === 2) break;
  }
  return best;
}

/** Is the ball at rest (or holed)? */
export const resting = (b: Ball): boolean => b.state === ST_REST || b.state === ST_TEE || b.state === ST_HOLED;

/** The path a putt takes from `from` (slot 0), as points every tick, for drawing. */
export function trace(from: World, angle: number, power: number, maxTicks = 1500): number[][] {
  const w = newWorld(from.hole, [0], { record: false });
  copyWorld(from, w);
  const b = w.balls[0]!;
  putt(w, 0, angle, power);
  const pts: number[][] = [[b.x, b.y]];
  for (let n = 0; n < maxTicks && isMoving(b); n++) {
    stepWorld(w);
    pts.push([b.x, b.y, b.state]);
  }
  return pts;
}
