// A gym for the sim's tests: tiny hand-built levels, characters put where a test wants them, and
// little closed-loop programs (generators that yield a character's input bits once a tick).
import { IN_GRAB, IN_JUMP, IN_LEFT, IN_RIGHT, INTRO_TICKS } from "../src/shared/constants";
import { buildLevel } from "../src/shared/level";
import { newWorld, stepWorld } from "../src/shared/sim";
import type { Char, Count, LevelDef, PartDef, World } from "../src/shared/types";

export const FLOOR_Y = 600;
export const floor = (x = 0, w = 3000, y = FLOOR_Y): PartDef => ({ t: "solid", x, y, w, h: 1000 - y });

/** A level of these parts, 3000 × 1000, its exit out of reach unless `exit` says where. */
export function gymDef(parts: PartDef[], exit?: { x: number; y: number; w: number; h: number }): LevelDef {
  return {
    id: "gym",
    name: "Gym",
    idea: "",
    w: 3000,
    h: 1000,
    spawn: { x: 200, y: FLOOR_Y },
    parts: [...parts, { t: "exit", ...(exit ?? { x: 2880, y: 0, w: 120, h: 60 }) }],
    stars: { 2: [10, 20], 3: [10, 20], 4: [10, 20] },
  };
}

/** A world of the gym, past its intro, with each character's feet put at `at[slot]` (the rest out of the way). */
export function gym(
  parts: PartDef[],
  at: [number, number][],
  opts: { count?: Count; exit?: { x: number; y: number; w: number; h: number } } = {},
): World {
  const count = opts.count ?? (Math.max(2, at.length) as Count);
  const w = newWorld(buildLevel(gymDef(parts, opts.exit), count));
  w.tick = INTRO_TICKS;
  for (let slot = 0; slot < count; slot++) {
    const [x, feet] = at[slot] ?? [2700 - slot * 60, FLOOR_Y];
    put(w.chars[slot], x, feet);
  }
  return w;
}

export function put(c: Char, x: number, feet: number): void {
  c.x = x;
  c.y = feet - c.hh;
  c.vx = c.vy = 0;
}

export type Prog = Generator<number, void, unknown>;

/** Steps the world with each character's program (null, or finished: nothing pressed) until `until` or `max` ticks. Returns the inputs used, by tick. */
export function play(
  w: World,
  progs: (Prog | null)[],
  max: number,
  until?: (w: World) => boolean,
  events?: number[][],
): number[][] {
  const used: number[][] = [];
  const done = progs.map((p) => p === null);
  for (let t = 0; t < max; t++) {
    if (until?.(w)) break;
    const bits = w.chars.map((_, i) => {
      if (done[i]) return 0;
      const r = progs[i]!.next();
      if (r.done) {
        done[i] = true;
        return 0;
      }
      return r.value;
    });
    used.push(bits);
    stepWorld(w, bits);
    if (process.env.GYM_TRACE && (t % 5 === 0 || w.events.length)) {
      const cs = w.chars.map(
        (c) =>
          `${c.x.toFixed(1)},${c.y.toFixed(1)} v${c.vx.toFixed(0)},${c.vy.toFixed(0)} a${c.air} h${c.hk}/${c.hi} b${bits[c.slot]}`,
      );
      const bs = w.boxes.map((b) => `${b.x.toFixed(1)},${b.y.toFixed(1)} a${b.a.toFixed(3)}`);
      console.log(t, cs.join(" | "), "#", bs.join(" | "), JSON.stringify(w.events));
    }
    events?.push(...w.events);
    w.events.length = 0;
  }
  return used;
}

/** Steps with fixed inputs. */
export function hold(w: World, ticks: number, bits: number[]): void {
  for (let t = 0; t < ticks; t++) {
    stepWorld(w, bits);
    w.events.length = 0;
  }
}

// Programs.

/** Nothing but `bits` for `ticks`. */
export function* idle(ticks: number, bits = 0): Prog {
  for (let t = 0; t < ticks; t++) yield bits;
}

/** Runs to `x` and stops there, braking in time (`extra` bits held throughout). */
export function* runTo(w: World, slot: number, x: number, extra = 0, tol = 3): Prog {
  for (let t = 0; t < 600; t++) {
    const c = w.chars[slot];
    const d = x - c.x;
    const brake = (c.vx * c.vx) / (2 * 3000) + tol;
    if (Math.abs(d) <= tol && Math.abs(c.vx) < 15 && c.air === 0) return;
    const dir = d > brake ? 1 : d < -brake ? -1 : 0;
    yield (dir > 0 ? IN_RIGHT : dir < 0 ? IN_LEFT : 0) | extra;
  }
  throw new Error(`slot ${slot} didn't reach ${x} (at ${w.chars[slot].x})`);
}

/** Faces a way: a tap of that direction. */
export function* face(dir: number, extra = 0): Prog {
  yield (dir > 0 ? IN_RIGHT : IN_LEFT) | extra;
  yield extra;
}

/** Holds `bits` until `cond` (or throws after `max` ticks). */
export function* until(w: World, cond: (w: World) => boolean, bits = 0, max = 600, what = "a condition"): Prog {
  for (let t = 0; t < max; t++) {
    if (cond(w)) return;
    yield bits;
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Presses grab (fresh) and keeps holding it for `ticks`. */
export function* grab(ticks = 1, extra = 0): Prog {
  yield extra;
  for (let t = 0; t < ticks; t++) yield IN_GRAB | extra;
}

/** A jump: held `ticks` (with `extra`), then `after` ticks with only `extra`. */
export function* jump(ticks: number, extra = 0, after = 0): Prog {
  yield extra;
  for (let t = 0; t < ticks; t++) yield IN_JUMP | extra;
  for (let t = 0; t < after; t++) yield extra;
}

/** Runs one program after another. */
export function* seq(...progs: Prog[]): Prog {
  for (const p of progs) yield* p;
}
