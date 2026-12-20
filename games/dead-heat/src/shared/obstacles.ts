/**
 * The obstacle registry: every kind of obstacle the course can have, one definition each.
 *
 * How to add an obstacle
 * ----------------------
 * 1. Add one `ObstacleDef` to `OBSTACLES` below: its id, when the generator may place it (`from`,
 *    `weight`), whether a pickup may drop it (`drop`), how it rolls its params at a given speed
 *    and difficulty (`roll`), its shape as boxes (`shape`), and if it moves, how (`lift`). If it
 *    needs more clear road around it than BEFORE_TICKS / AFTER_TICKS (a long flight, say), give
 *    `room`.
 * 2. Add a drawing function with the same id to the client's table (`src/client/sprites.ts`).
 *
 * That's all. The generator places it, checks every placement can be run with the solver (and
 * rolls again if not), and the runner, the solver, the CPUs and the room only ever see boxes.
 *
 * Boxes
 * -----
 * A shape is a list of boxes, x relative to the obstacle's x, heights above the running line:
 * - "solid": you can stand on its top (y1); touching it any other way is a crash.
 * - "hurt": touching it is a crash.
 * - "spring": a solid whose top throws you up at `launch` px per tick when you land on it or
 *   run onto it.
 * - "gap": a hole in the running line from x0 to x1 (its heights are ignored). Fall in and it's a
 *   crash: hitting its far wall below the line, or dropping PIT_DEPTH below it.
 * A box with `moves` is raised by `lift(p, tick)` px at each tick (vertical motion only, by the
 * tick, never by anything a runner did). Keep every height a multiple of 1/16 px (`q16`).
 *
 * Everything here must be deterministic (see the forbidden-Math test): + − × ÷, floor, round,
 * min, max, abs and the seeded rng only.
 */

import type { Rng } from "@warrick/kit/shared/rng";

export type BoxKind = "solid" | "hurt" | "spring" | "gap";

export interface Box {
  kind: BoxKind;
  /** Left and right, px (relative to the obstacle's x in a shape; absolute once placed). */
  x0: number;
  x1: number;
  /** Bottom and top, px above the running line (a moving box's at lift 0). */
  y0: number;
  y1: number;
  /** A spring's launch speed, px per tick up. */
  launch?: number;
  /** Raised by the obstacle's `lift` at each tick. */
  moves?: boolean;
}

/** An obstacle's params: named numbers, chosen by `roll`, JSON-safe. Their meaning is the def's. */
export type Params = Record<string, number>;

export interface RollCtx {
  rng: Rng;
  /** The pack's speed where it goes, px per tick. */
  speed: number;
  /** How far along the course, 0 at the start to 1 at the finish: harder as it grows. */
  d: number;
}

export interface ObstacleDef {
  id: string;
  /** The generator places it from this difficulty on (0–1). Above 1: never on its own (a drop only). */
  from: number;
  /**
   * How often the generator picks it, against the others allowed at that difficulty: one number,
   * or [at the start, at the finish] for a weight that changes along the course.
   */
  weight: number | readonly [number, number];
  /** A pickup may drop it. It must be passable from a run on flat road, with only flat road around. */
  drop: boolean;
  roll(ctx: RollCtx): Params;
  shape(p: Params): Box[];
  /** How far its `moves` boxes are raised at a tick, px (a multiple of 1/16). */
  lift?(p: Params, tick: number): number;
  /** Clear road it needs before and after it, in ticks (defaults BEFORE_TICKS, AFTER_TICKS). */
  room?(p: Params): { before?: number; after?: number };
}

/** Default clear road before and after an obstacle, ticks. */
export const BEFORE_TICKS = 14;
export const AFTER_TICKS = 14;

/** Rounds to a multiple of 1/16 px. */
export const q16 = (v: number): number => Math.round(v * 16) / 16;

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
/** A whole number from lo to hi. */
const pick = (rng: Rng, lo: number, hi: number): number => lo + Math.floor(rng() * (hi - lo + 1));

/** A spring's launch: SPRING_V px per tick, about 120 px high. */
export const SPRING_V = 11;

export const TOOTH_W = 8;
const PAD_W = 16;
const STACK_W = 16;
const SKIP_T = 6;

function teethBoxes(n: number, h: number, at: number): Box[] {
  const out: Box[] = [];
  for (let i = 0; i < n; i++) out.push({ kind: "hurt", x0: at + i * TOOTH_W + 1, x1: at + (i + 1) * TOOTH_W - 1, y0: 0, y1: h });
  return out;
}

/** Up and down between 0 and 1 and back over `period` ticks, easing at both ends. */
function swing(tick: number, period: number, phase: number): number {
  const u = ((((tick + phase) % period) + period) % period) / period;
  const t = u < 0.5 ? 2 * u : 2 - 2 * u;
  return t * t * (3 - 2 * t);
}

export const OBSTACLES: readonly ObstacleDef[] = [
  {
    // Quench pit: a gap in the road. w: its width, px.
    id: "pit",
    from: 0,
    weight: [3, 3],
    drop: false,
    roll: ({ rng, speed, d }) => ({ w: Math.round(speed * lerp(12, lerp(30, 39, d), rng())) }),
    shape: (p) => [{ kind: "gap", x0: 0, x1: p.w, y0: 0, y1: 0 }],
  },
  {
    // Slag teeth: n teeth on the road, h px tall. A hop clears them.
    id: "teeth",
    from: 0,
    weight: [4, 2],
    drop: true,
    roll: ({ rng, d }) => ({
      n: pick(rng, 1, 2 + Math.floor(lerp(0, 4.99, d))),
      h: pick(rng, 8, 8 + Math.floor(lerp(2, 14, d))),
    }),
    shape: (p) => teethBoxes(p.n, p.h, 0),
  },
  {
    // Anvil: a solid block, w wide and h tall. Hop over it or onto it.
    id: "anvil",
    from: 0.15,
    weight: [2, 1.5],
    drop: true,
    roll: ({ rng, d }) => ({ w: pick(rng, 14, 20), h: pick(rng, 12, 14 + Math.floor(lerp(0, 10, d))) }),
    shape: (p) => [{ kind: "solid", x0: 0, x1: p.w, y0: 0, y1: p.h }],
  },
  {
    // Ladle on a chain: a hazard hanging over the road, w wide, its bottom at `low`. Low enough
    // that any jump under it hits it: stay down. With teeth (n > 0) under it, its bottom is high
    // enough for a hop but not a long jump: hop short.
    id: "ladle",
    from: 0.1,
    weight: [2, 2.5],
    drop: false,
    roll: ({ rng, speed, d }) => {
      const n = rng() < lerp(0.3, 0.7, d) ? pick(rng, 1, 1 + Math.floor(lerp(1, 2.99, d))) : 0;
      const w = n > 0 ? n * TOOTH_W + Math.round(speed * pick(rng, 6, 10)) : pick(rng, 18, 48);
      return { w, low: n > 0 ? 52 : pick(rng, 18, 24), n, h: 8 };
    },
    shape: (p) => {
      const out: Box[] = [{ kind: "hurt", x0: 0, x1: p.w, y0: p.low, y1: 400 }];
      if (p.n > 0) out.push(...teethBoxes(p.n, p.h, Math.round((p.w - p.n * TOOTH_W) / 2)));
      return out;
    },
  },
  {
    // Bellows: a pad in the road that throws you high, sometimes over a wide pit (pit: its width,
    // px, 0 for none; gap: the road between pad and pit, px).
    id: "bellows",
    from: 0.05,
    weight: [1.5, 1],
    drop: false,
    roll: ({ rng, speed }) => {
      const wide = rng() < 0.6;
      return { gap: wide ? Math.round(speed * pick(rng, 2, 4)) : 0, pit: wide ? Math.round(speed * pick(rng, 26, 34)) : 0 };
    },
    shape: (p) => {
      const out: Box[] = [{ kind: "spring", x0: 0, x1: PAD_W, y0: -2, y1: 0, launch: SPRING_V }];
      if (p.pit > 0) out.push({ kind: "gap", x0: PAD_W + p.gap, x1: PAD_W + p.gap + p.pit, y0: 0, y1: 0 });
      return out;
    },
    // The flight lands about 45 ticks after the pad.
    room: (p) => ({ after: p.pit > 0 ? 24 : 48 }),
  },
  {
    // Furnace stack: too tall to jump (h px), so only a bellows before it (`gap` px of road
    // between them) gets you over. Jump over the bellows and you hit the stack.
    id: "stack",
    from: 0.2,
    weight: [1.5, 2],
    drop: false,
    roll: ({ rng, speed }) => ({ gap: Math.round(speed * pick(rng, 14, 18)) - PAD_W, h: pick(rng, 72, 92) }),
    shape: (p) => [
      { kind: "spring", x0: 0, x1: PAD_W, y0: -2, y1: 0, launch: SPRING_V },
      { kind: "solid", x0: PAD_W + p.gap, x1: PAD_W + p.gap + STACK_W, y0: 0, y1: p.h },
    ],
    room: () => ({ after: 40 }),
  },
  {
    // Slag run: two or three teeth and pits (k of them) with a little road between, to hop in a
    // rhythm. Element i: e{i} 0 for teeth (s{i} of them), 1 for a pit (s{i} px wide); then g{i} px
    // of road. h: the teeth's height.
    id: "gauntlet",
    from: 0.25,
    weight: [1.5, 3],
    drop: false,
    roll: ({ rng, speed, d }) => {
      const k = rng() < d ? 3 : 2;
      const p: Params = { k, h: pick(rng, 8, 10) };
      for (let i = 0; i < k; i++) {
        p[`e${i}`] = rng() < 0.5 ? 0 : 1;
        p[`s${i}`] = p[`e${i}`] === 0 ? pick(rng, 1, 2) : Math.round(speed * lerp(8, 14, rng()));
        p[`g${i}`] = i === k - 1 ? 0 : Math.round(speed * lerp(lerp(34, 24, d), lerp(44, 31, d), rng()));
      }
      return p;
    },
    shape: (p) => {
      const out: Box[] = [];
      let x = 0;
      for (let i = 0; i < p.k; i++) {
        if (p[`e${i}`] === 0) {
          out.push(...teethBoxes(p[`s${i}`], p.h, x));
          x += p[`s${i}`] * TOOTH_W;
        } else {
          out.push({ kind: "gap", x0: x, x1: x + p[`s${i}`], y0: 0, y1: 0 });
          x += p[`s${i}`];
        }
        x += p[`g${i}`];
      }
      return out;
    },
  },
  {
    // Ore skip: a platform riding up and down on its chains over a pit too wide to jump. Jump on,
    // ride, jump off. a: road-to-skip gap, sw: skip width, b: skip-to-road gap (px); the skip's
    // top swings from lo to hi and back every `period` ticks, `phase` ticks in.
    id: "skip",
    from: 0.3,
    weight: [1.5, 2.5],
    drop: false,
    roll: ({ rng, speed, d }) => {
      const period = pick(rng, 100, 160);
      return {
        a: Math.round(speed * lerp(14, lerp(24, 32, d), rng())),
        sw: Math.round(speed * lerp(lerp(14, 10, d), lerp(18, 14, d), rng())),
        b: Math.round(speed * lerp(14, lerp(24, 32, d), rng())),
        lo: -pick(rng, 4, 12),
        hi: pick(rng, 16, 36),
        period,
        phase: pick(rng, 0, period - 1),
      };
    },
    shape: (p) => [
      { kind: "gap", x0: 0, x1: p.a + p.sw + p.b, y0: 0, y1: 0 },
      { kind: "solid", x0: p.a, x1: p.a + p.sw, y0: -SKIP_T, y1: 0, moves: true },
    ],
    lift: (p, tick) => q16(p.lo + (p.hi - p.lo) * swing(tick, p.period, p.phase)),
    room: () => ({ after: 24 }),
  },
];

/** The definitions by id. */
export const OBSTACLE_BY_ID: Readonly<Record<string, ObstacleDef>> = Object.fromEntries(OBSTACLES.map((d) => [d.id, d]));

/** The def for an id (throws for an unknown one). */
export function obstacleDef(id: string): ObstacleDef {
  const def = OBSTACLE_BY_ID[id];
  if (!def) throw new Error(`unknown obstacle ${id}`);
  return def;
}
