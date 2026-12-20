/**
 * Courses: the obstacles along the road, the pickups and their drop slots, and the finish.
 *
 * `makeCourse(seed, opts)` builds one from a seed, the same on every device. It lays obstacles out
 * left to right, harder and closer together as the course goes on, with a breather now and then.
 * Each obstacle (a "piece": some kinds are several boxes, a bellows and a stack say) gets clear
 * road before and after it, and the solver checks it can be run from a run on flat road before
 * it to a run on flat road after it; one that can't is rolled again. Pieces only meet on flat
 * road, so the whole course can be run. A pickup's drop slot is reserved road with nothing else
 * near it, checked the same way, so any set of drops can be run too.
 *
 * Deterministic: only the kit's seeded rng and the arithmetic the sim may use.
 */

import { mulberry32, type Rng } from "@warrick/kit/shared/rng";
import {
  BODY_X0,
  BODY_X1,
  COURSE_TICKS,
  DROP_TICKS,
  PICKUP_SIZE,
  PICKUP_Y,
  REACT_TICKS,
  RUNNER_W,
  RUNUP_TICKS,
} from "./constants";
import { AFTER_TICKS, BEFORE_TICKS, OBSTACLES, obstacleDef, type Box, type ObstacleDef, type Params } from "./obstacles";
import { speedAt, tickAt, xAt } from "./pace";
import { newRunner } from "./runner";
import { solve } from "./solver";

export { speedAt, tickAt, xAt } from "./pace";

export interface CourseOpts {
  /** Pickups hang over the course (the host's setting). */
  pickups: boolean;
}

/** An obstacle placed on a course (or a pickup's drop). */
export interface Obstacle {
  /** Its index in `course.byId`: the course's obstacles first, then each pickup's drop. */
  id: number;
  /** Its def's id in the registry (obstacles.ts), and the client's sprite for it. */
  kind: string;
  /** Its left edge, px along the course. */
  x: number;
  /** Its params (see its def). */
  p: Params;
  /** Its width, px (the right edge of its rightmost box). */
  w: number;
  /** The tick the pack's x reaches `x`. */
  at: number;
  /** Its boxes, x absolute (its def's shape moved to `x`). A moving box's heights are at lift 0. */
  boxes: Box[];
  /** The ticks a runner's step can touch it, a little generously (the sim looks here). */
  t0: number;
  t1: number;
}

export interface Pickup {
  /** Its index in `course.pickups` (and its bit in a runner's `got`). */
  i: number;
  /** Its box: x px along the course, bottom y px up, PICKUP_SIZE square. */
  x: number;
  y: number;
  /** The first and last ticks a runner could touch it. It is settled once every runner still in is past `until`. */
  at: number;
  until: number;
  /** The tick the pack reaches its drop (DROP_TICKS after the pack reaches the pickup). */
  slot: number;
  /** The obstacle it drops on the runners who didn't take it. */
  drop: Obstacle;
}

export interface Course {
  seed: number;
  opts: CourseOpts;
  /** The finish: a runner still in at this tick has finished. */
  ticks: number;
  /** The finish line's x. */
  finishX: number;
  /** Sorted by x. */
  obstacles: Obstacle[];
  pickups: Pickup[];
  /** Every obstacle by id: `obstacles`, then each pickup's drop. */
  byId: Obstacle[];
  /** For each tick, the course obstacles a step from it can touch: nearIds[nearStart[t] .. nearStart[t + 1]). */
  nearStart: Int32Array;
  nearIds: Int32Array;
  /** busy[t]: how many ticks before t have an obstacle near (for "is the road clear from a to b"). */
  busy: Int32Array;
  /** What the generator did: pieces rolled again, and given up on, because the solver said no. */
  rerolls: number;
  skipped: number;
}

/** Places an obstacle of a kind at x. */
export function placeObstacle(id: number, kind: string, x: number, p: Params): Obstacle {
  const shape = obstacleDef(kind).shape(p);
  if (shape.length > 8) throw new Error(`${kind}: at most 8 boxes`);
  const boxes = shape.map((b) => ({ ...b, x0: b.x0 + x, x1: b.x1 + x }));
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  for (const b of shape) {
    lo = Math.min(lo, b.x0);
    hi = Math.max(hi, b.x1);
  }
  return {
    id,
    kind,
    x,
    p,
    w: hi,
    at: tickAt(x),
    boxes,
    t0: Math.max(0, tickAt(x + lo - RUNNER_W) - 2),
    t1: tickAt(x + hi) + 1,
  };
}

function placePickup(i: number, tick: number, drop: Obstacle): Pickup {
  const x = xAt(tick);
  return {
    i,
    x,
    y: PICKUP_Y,
    at: Math.max(0, tickAt(x - BODY_X1) - 1),
    until: tickAt(x + PICKUP_SIZE - BODY_X0) + 1,
    slot: drop.at,
    drop,
  };
}

/** Puts a course together from placed obstacles (ids 0…, sorted by x) and pickups (drops' ids after). */
export function buildCourse(
  seed: number,
  opts: CourseOpts,
  obstacles: Obstacle[],
  pickups: Pickup[],
  ticks = COURSE_TICKS,
): Course {
  const all = [...obstacles, ...pickups.map((p) => p.drop)];
  all.forEach((o, id) => {
    if (o.id !== id) throw new Error("obstacle ids must be their index");
  });
  let len = 1;
  for (const o of obstacles) len = Math.max(len, o.t1 + 2);
  const counts = new Int32Array(len + 1);
  for (const o of obstacles) for (let t = o.t0; t <= o.t1; t++) counts[t + 1]++;
  const nearStart = new Int32Array(len + 1);
  for (let t = 0; t < len; t++) nearStart[t + 1] = nearStart[t] + counts[t + 1];
  const nearIds = new Int32Array(nearStart[len]);
  const fill = nearStart.slice();
  for (const o of obstacles) for (let t = o.t0; t <= o.t1; t++) nearIds[fill[t]++] = o.id;
  const busy = new Int32Array(len + 1);
  for (let t = 0; t < len; t++) busy[t + 1] = busy[t] + (nearStart[t + 1] > nearStart[t] ? 1 : 0);
  return {
    seed,
    opts,
    ticks,
    finishX: xAt(ticks),
    obstacles,
    pickups,
    byId: all,
    nearStart,
    nearIds,
    busy,
    rerolls: 0,
    skipped: 0,
  };
}

// ---------------------------------------------------------------------------------------------
// Hand-made courses, for tests (and the client's sandbox, if it wants one).

/** A piece for `courseOf`: a kind at the tick the pack reaches it, with params (any left out are rolled). */
export interface PieceSpec {
  kind: string;
  at: number;
  p?: Params;
}

/** A pickup for `courseOf`: where the pack reaches it, and what it drops (DROP_TICKS on, unless `slot`). */
export interface PickupSpec {
  at: number;
  drop: { kind: string; p?: Params };
  slot?: number;
}

/** The params a kind would roll at a tick (d 0.5, a fixed rng), with `p` over them. */
function paramsAt(kind: string, tick: number, p?: Params): Params {
  return { ...obstacleDef(kind).roll({ rng: mulberry32(1), speed: speedAt(tick), d: 0.5 }), ...p };
}

/** A course of exactly these pieces and pickups (seed 0), finishing at `ticks`. */
export function courseOf(pieces: PieceSpec[], opts: { ticks?: number; pickups?: PickupSpec[] } = {}): Course {
  const sorted = [...pieces].sort((a, b) => a.at - b.at);
  const obstacles = sorted.map((s, id) => placeObstacle(id, s.kind, xAt(s.at), paramsAt(s.kind, s.at, s.p)));
  const pickups = (opts.pickups ?? []).map((s, i) => {
    const slot = s.slot ?? s.at + DROP_TICKS;
    return placePickup(
      i,
      s.at,
      placeObstacle(obstacles.length + i, s.drop.kind, xAt(slot), paramsAt(s.drop.kind, slot, s.drop.p)),
    );
  });
  return buildCourse(0, { pickups: pickups.length > 0 }, obstacles, pickups, opts.ticks ?? COURSE_TICKS);
}

// ---------------------------------------------------------------------------------------------
// The generator.

/** First pickup, and the room between pickups, ticks. */
const PICKUP_FIRST = [420, 600] as const;
const PICKUP_EVERY = [540, 720] as const;
/** Clear road kept around a pickup, each side, ticks. */
const PICKUP_ROOM = 50;
/** Extra clear road around a drop, each side, ticks (on top of its own room). */
const DROP_ROOM = 12;
/** Road this clear between two pieces (end to start) lets a blinking runner come back. */
const CLEAR_GAP = REACT_TICKS + 10;
/** The most road without such a gap: so blinking always ends within a few seconds. */
const BUSY_MAX = 120;
/** Tries for each piece before leaving its road clear. */
const TRIES = 6;
/** No pieces this close to the finish. */
const END_CLEAR = 40;

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

function weightAt(def: ObstacleDef, d: number): number {
  return typeof def.weight === "number" ? def.weight : lerp(def.weight[0], def.weight[1], d);
}

function pickDef(rng: Rng, d: number, pool: readonly ObstacleDef[]): ObstacleDef {
  const ok = pool.filter((def) => def.from <= d);
  let total = 0;
  for (const def of ok) total += weightAt(def, d);
  let r = rng() * total;
  for (const def of ok) {
    r -= weightAt(def, d);
    if (r < 0) return def;
  }
  return ok[ok.length - 1];
}

function roomOf(def: ObstacleDef, p: Params): { before: number; after: number } {
  const r = def.room?.(p) ?? {};
  return { before: r.before ?? BEFORE_TICKS, after: r.after ?? AFTER_TICKS };
}

/** Whether a piece alone can be run from flat road at `entry` to flat road at `exit`. */
function runnable(kind: string, x: number, p: Params, entry: number, exit: number): boolean {
  const alone = buildCourse(0, { pickups: false }, [placeObstacle(0, kind, x, p)], []);
  return solve(alone, [], { start: newRunner(entry), to: exit, settle: true, maxSteps: 400_000 }).ok;
}

interface Rolled {
  def: ObstacleDef;
  p: Params;
  /** Entry, start, end and exit ticks: flat road from entry to start and from end to exit. */
  entry: number;
  start: number;
  end: number;
  exit: number;
}

/**
 * Rolls a piece whose entry (or, for a drop, whose start) is at `at`, checks it can be run, and
 * tries again (TRIES times) if not.
 */
function rollPiece(
  rng: Rng,
  at: number,
  anchor: "entry" | "start",
  pool: readonly ObstacleDef[],
  stats: { rerolls: number },
): Rolled | null {
  for (let i = 0; i < TRIES; i++) {
    const d = Math.min(1, at / COURSE_TICKS);
    const def = pickDef(rng, d, pool);
    const p = def.roll({ rng, speed: speedAt(at + BEFORE_TICKS), d });
    const room = roomOf(def, p);
    const start = anchor === "entry" ? at + room.before : at;
    const entry = start - room.before;
    const x = xAt(start);
    const end = tickAt(x + placeObstacle(0, def.id, x, p).w);
    const exit = end + room.after;
    if (runnable(def.id, x, p, entry, exit)) return { def, p, entry, start, end, exit };
    stats.rerolls++;
  }
  return null;
}

/** Builds the course for a seed. The same seed and opts give the same course everywhere. */
export function makeCourse(seed: number, opts: CourseOpts): Course {
  const stats = { rerolls: 0, skipped: 0 };
  // Pickups and their slots come from their own stream, so the obstacles don't depend on `opts`.
  const prng = mulberry32((seed ^ 0x5bd1e995) >>> 0);
  const rng = mulberry32(seed >>> 0);

  // Reserve the pickups' road and their drop slots first.
  const drops: Rolled[] = [];
  const pickupTicks: number[] = [];
  const reserved: [number, number, Rolled | null][] = [];
  const dropPool = OBSTACLES.filter((def) => def.drop);
  for (let at = PICKUP_FIRST[0] + Math.floor(prng() * (PICKUP_FIRST[1] - PICKUP_FIRST[0])); ;) {
    const drop = rollPiece(prng, at + DROP_TICKS, "start", dropPool, stats);
    if (!drop || drop.exit + DROP_ROOM > COURSE_TICKS - END_CLEAR || pickupTicks.length >= 30) break;
    pickupTicks.push(at);
    drops.push(drop);
    reserved.push([at - PICKUP_ROOM, at + PICKUP_ROOM, null], [drop.entry - DROP_ROOM, drop.exit + DROP_ROOM, drop]);
    at += PICKUP_EVERY[0] + Math.floor(prng() * (PICKUP_EVERY[1] - PICKUP_EVERY[0]));
  }

  // Then the pieces, left to right, in the road between.
  const placed: Rolled[] = [];
  let entry = RUNUP_TICKS;
  // Where the road last got busy (the first piece after a clear gap), and the last piece's end.
  let busyFrom = 0;
  let lastEnd = 0;
  const note = (r: Rolled) => {
    if (r.start - lastEnd >= CLEAR_GAP) busyFrom = r.start;
    lastEnd = r.end;
  };
  while (entry < COURSE_TICKS) {
    const zone = reserved.find(([a, b]) => entry < b && entry + 60 > a);
    if (zone) {
      if (zone[2]) note(zone[2]);
      entry = zone[1];
      continue;
    }
    const piece = rollPiece(rng, entry, "entry", OBSTACLES, stats);
    if (!piece) {
      stats.skipped++;
      entry += 30;
      continue;
    }
    if (piece.exit > COURSE_TICKS - END_CLEAR) break;
    if (reserved.some(([a, b]) => piece.entry < b && piece.exit > a)) {
      // It runs into reserved road: leave this stretch clear.
      entry += 20;
      continue;
    }
    if (piece.start - lastEnd < CLEAR_GAP && piece.end - busyFrom > BUSY_MAX) {
      // Busy too long: a breather first.
      entry = Math.max(entry + 1, lastEnd + CLEAR_GAP - BEFORE_TICKS);
      continue;
    }
    placed.push(piece);
    note(piece);
    const d = piece.exit / COURSE_TICKS;
    entry = piece.exit + Math.round(lerp(30, 0, d) + rng() * lerp(40, 12, d));
  }

  const obstacles = placed.map((r, id) => placeObstacle(id, r.def.id, xAt(r.start), r.p));
  const pickups = opts.pickups
    ? drops.map((r, i) => placePickup(i, pickupTicks[i], placeObstacle(obstacles.length + i, r.def.id, xAt(r.start), r.p)))
    : [];
  const course = buildCourse(seed >>> 0, opts, obstacles, pickups);
  course.rerolls = stats.rerolls;
  course.skipped = stats.skipped;
  return course;
}
