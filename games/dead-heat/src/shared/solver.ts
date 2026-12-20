/**
 * Proves a course can be run without a crash, by search over the button: a depth-first search,
 * tick by tick, that remembers every state it has found to be a dead end (by tick and state).
 * Because x is the tick's, two runners in the same state at the same tick have the same future,
 * so dead ends are shared between every way of reaching them.
 *
 * It only tries what can matter: on the ground (or in coyote time) the button up or a press; in
 * a jump that can still rise, hold or let go; otherwise up. (A press in the air only buffers a
 * jump on landing, which a press just after landing does the same as.) So a "no" can miss a run
 * that needs a buffered press, never the other way: a "yes" comes with a plan that works.
 *
 * Deterministic like the sim: the same course, drops and start give the same plan everywhere.
 */

import type { Course } from "./course";
import {
  AIR,
  E_CRASHED,
  E_JUMPED,
  E_LANDED,
  E_SOLID,
  FLOOR,
  MIN_RISE,
  copyRunner,
  newRunner,
  step,
  type RunnerState,
} from "./runner";

/** A button plan: `held[i]` is the button (1 down) at tick `from + i`. */
export interface Plan {
  from: number;
  held: Uint8Array;
}

export interface SolveOpts {
  /** Where to start (default: a new runner at tick 0). It isn't changed. */
  start?: Readonly<RunnerState>;
  /** Search until this tick (default: the finish). A runner that finishes sooner is done too. */
  to?: number;
  /** Also end on the running line, the button up, nothing pending: as a new runner would be. */
  settle?: boolean;
  /** No new jump from the ground before this tick (for measuring one jump's window). */
  waitUntil?: number;
  /** Give up after this many steps of the sim (default 3,000,000). */
  maxSteps?: number;
}

export interface SolveResult {
  /** A crash-free plan was found. */
  ok: boolean;
  /** The plan (from the start's tick to `to`, or to the finish), or null. */
  plan: Plan | null;
  /** Steps of the sim it took. */
  steps: number;
  /** It hit `maxSteps` before an answer (ok is false then, but that proves nothing). */
  gaveUp: boolean;
}

// Choices at a state, as lists of buttons in the order tried.
const UP = [0];
const UP_DOWN = [0, 1];
const DOWN_UP = [1, 0];
const DOWN = [1];

function choices(s: RunnerState, waitUntil: number): readonly number[] {
  if (s.phase !== "run") return UP;
  if (s.on !== AIR || s.coy > 0) return s.held || s.tick < waitUntil ? UP : UP_DOWN;
  if (s.rise > 0 && s.rise < MIN_RISE) return DOWN;
  if (s.rise >= MIN_RISE && s.vy > 0) return DOWN_UP;
  return UP;
}

/** The state as one number, for the dead-end memo (pickups touched left out: they change nothing). */
function key(s: RunnerState): number {
  let k = s.y * 16 + 2048;
  k = k * 1024 + s.vy * 16 + 512;
  k = k * 8192 + s.on + 1;
  k = k * 64 + s.rise;
  k = k * 2 + s.held;
  k = k * 8 + s.buf;
  k = k * 8 + s.coy;
  return k * 4 + s.lives;
}

const settled = (s: RunnerState): boolean =>
  s.phase === "run" && s.on === FLOOR && s.y === 0 && s.held === 0 && s.buf === 0 && s.coy === 0 && s.rise === 0;

/** Searches for a button plan that runs from `start` to `to` with no crash. */
export function solve(course: Course, drops: readonly number[], opts: SolveOpts = {}): SolveResult {
  const start = copyRunner(opts.start ?? newRunner());
  const from = start.tick;
  const to = Math.min(opts.to ?? course.ticks, Math.max(course.ticks, from));
  const maxSteps = opts.maxSteps ?? 3_000_000;
  const waitUntil = opts.waitUntil ?? 0;
  const depth = Math.max(0, to - from);
  const held = new Uint8Array(depth);
  const fail = (gaveUp: boolean, steps: number): SolveResult => ({ ok: false, plan: null, steps, gaveUp });
  const win = (steps: number): SolveResult => ({ ok: true, plan: { from, held }, steps, gaveUp: false });

  if (start.phase === "out") return fail(false, 0);
  const done = (s: RunnerState, d: number) => s.phase === "done" || (d === depth && (!opts.settle || settled(s)));
  if (done(start, 0)) return win(0);

  const states: RunnerState[] = [start];
  const next = new Int32Array(depth + 1);
  const dead: (Set<number> | undefined)[] = [];
  let steps = 0;
  let d = 0;
  while (d >= 0) {
    const s = states[d];
    const opts = choices(s, waitUntil);
    if (next[d] >= opts.length || d === depth) {
      if (s.phase === "run") (dead[d] ??= new Set()).add(key(s));
      d--;
      continue;
    }
    const c = opts[next[d]++];
    const child = (states[d + 1] = copyRunner(s, states[d + 1]));
    if (++steps > maxSteps) return fail(true, steps);
    if (step(course, child, c, drops) & E_CRASHED) continue;
    if (child.phase === "run" && dead[d + 1]?.has(key(child))) continue;
    held[d] = c;
    if (done(child, d + 1)) return win(steps);
    next[++d] = 0;
  }
  return fail(false, steps);
}

/**
 * For a CPU: from this runner as it is, with these drops on its course, a button plan that
 * survives the next `ticks` ticks (or to the finish), or null if there is none (or the search
 * gave up). `plan.from` is the runner's tick.
 */
export function planAhead(
  course: Course,
  runner: Readonly<RunnerState>,
  drops: readonly number[],
  ticks: number,
  maxSteps = 200_000,
): Plan | null {
  return solve(course, drops, { start: runner, to: runner.tick + ticks, maxSteps }).plan;
}

/** Runs a plan from `start`, calling `onStep` with each step's events and the state after it. */
export function runPlan(
  course: Course,
  drops: readonly number[],
  plan: Plan,
  start: Readonly<RunnerState> = newRunner(plan.from),
  onStep?: (ev: number, s: RunnerState) => void,
): RunnerState {
  const s = copyRunner(start);
  while (s.tick < plan.from + plan.held.length) {
    const ev = step(course, s, plan.held[s.tick - plan.from], drops);
    onStep?.(ev, s);
  }
  return s;
}

/** A jump's timing window: how many press ticks around the plan's would also have got through. */
export interface JumpWindow {
  /** The tick the plan pressed on. */
  tick: number;
  /**
   * Press ticks (from the landing before it on, 40 at most) from which that one jump, with some
   * hold, carries the runner past where running on would have crashed, and some plan survives on
   * to `until`.
   */
  window: number;
  /** The first and last of those ticks. */
  first: number;
  last: number;
  /** How far each try had to survive: the plan's next landing after this jump, plus 30. */
  until: number;
}

interface Replay {
  /** The state at the start of each tick from the start. */
  states: RunnerState[];
  /** Ticks it landed (or came back solid) on, from the start's. */
  landed: number[];
  /** Ticks it pressed a jump from the ground (or coyote time) on. */
  jumps: number[];
}

function replay(course: Course, drops: readonly number[], plan: Plan, s0: Readonly<RunnerState>): Replay {
  const states: RunnerState[] = [copyRunner(s0)];
  const landed: number[] = [s0.tick];
  const jumps: number[] = [];
  const s = copyRunner(s0);
  for (let i = 0; i < plan.held.length && s.phase === "run"; i++) {
    const grounded = s.on !== AIR || s.coy > 0;
    const ev = step(course, s, plan.held[i], drops);
    if (ev & E_JUMPED && grounded) jumps.push(s.tick - 1);
    if (ev & (E_LANDED | E_SOLID)) landed.push(s.tick);
    states.push(copyRunner(s));
  }
  return { states, landed, jumps };
}

/** The window of the jump pressed at `p` in a replay, or null if it wasn't needed. */
function windowAt(
  course: Course,
  drops: readonly number[],
  rp: Replay,
  p: number,
  end: number,
): (JumpWindow & { ticks: number[]; crash: number }) | null {
  const t0 = rp.states[0].tick;
  let l = t0;
  for (const t of rp.landed) if (t <= p) l = t;
  l = Math.max(l, p - 40);
  const nextLand = rp.landed.find((t) => t > p) ?? p + 60;
  const until = Math.min(nextLand + 30, end);
  // Was it needed? Run on from the landing with the button up.
  const idle = copyRunner(rp.states[l - t0]);
  let crash = -1;
  while (idle.tick < until && crash < 0) if (step(course, idle, 0, drops) & E_CRASHED) crash = idle.tick;
  if (crash < 0) return null;
  const ticks: number[] = [];
  const q0 = copyRunner(rp.states[l - t0]);
  for (let q = l; q <= p + 8 && q < until; q++) {
    // q0 is the runner at tick q, having run on with the button up since l.
    const tryIt = copyRunner(q0);
    const ev = step(course, tryIt, 1, drops);
    if (
      ev & E_JUMPED &&
      !(ev & E_CRASHED) &&
      solve(course, drops, { start: tryIt, to: until, waitUntil: crash, maxSteps: 100_000 }).ok
    )
      ticks.push(q);
    if (step(course, q0, 0, drops) & E_CRASHED) break;
  }
  return { tick: p, window: ticks.length, first: ticks[0] ?? p, last: ticks[ticks.length - 1] ?? p, until, ticks, crash };
}

/**
 * The timing windows of a plan's jumps from the ground: for each jump that was needed (running on
 * with the button up would crash), the ticks it could have been pressed on instead and still got
 * through, with that one jump (any hold) past where it would have crashed, and anything after. A jump's
 * window depends on where the jump before it landed, so measure a `centerPlan`'s. Only for tests
 * and measuring: it runs the search a few dozen times a jump.
 */
export function pressWindows(course: Course, drops: readonly number[], plan: Plan, start?: Readonly<RunnerState>): JumpWindow[] {
  const rp = replay(course, drops, plan, start ?? newRunner(plan.from));
  const out: JumpWindow[] = [];
  for (const p of rp.jumps) {
    const w = windowAt(course, drops, rp, p, plan.from + plan.held.length);
    if (w) out.push({ tick: w.tick, window: w.window, first: w.first, last: w.last, until: w.until });
  }
  return out;
}

/**
 * The same run with every needed jump moved to the middle of its window, and held for the middle
 * of the holds that work (the solver's own plans press as late, and hold as long, as they can).
 * A CPU's plan wants this: it leaves the most room for a press a little early or late, or a hold a
 * little short or long, and lands with room for the next jump. Slow (a few dozen searches a
 * jump): fine for one jump ahead (`maxJumps` 1), or tests. Returns the plan as it was if it can't
 * do better.
 */
export function centerPlan(
  course: Course,
  drops: readonly number[],
  plan: Plan,
  start?: Readonly<RunnerState>,
  maxJumps = Number.POSITIVE_INFINITY,
): Plan {
  const s0 = copyRunner(start ?? newRunner(plan.from));
  const t0 = s0.tick;
  const end = plan.from + plan.held.length;
  let cur = plan;
  let done = Number.NEGATIVE_INFINITY;
  for (let n = 0; n < maxJumps; n++) {
    const rp = replay(course, drops, cur, s0);
    const p = rp.jumps.find((t) => t > done);
    if (p === undefined) break;
    done = p;
    const w = windowAt(course, drops, rp, p, end);
    if (!w || w.ticks.length === 0) continue;
    const q = w.ticks[Math.floor((w.ticks.length - 1) / 2)];
    // Run on from the landing to q and press.
    let l = t0;
    for (const t of rp.landed) if (t <= p) l = t;
    l = Math.max(l, p - 40);
    const s = copyRunner(rp.states[l - t0]);
    const held = cur.held.slice();
    for (let t = l; t < q; t++) {
      held[t - t0] = 0;
      step(course, s, 0, drops);
    }
    held[q - t0] = 1;
    step(course, s, 1, drops);
    // The holds that work: let go at r (the first MIN_RISE ticks of a jump rise anyway).
    const lets: { r: number; after: RunnerState }[] = [];
    const h = copyRunner(s);
    for (let r = q + 1; r < end; r++) {
      const canLift = h.rise > 0 && h.vy > 0;
      if (!canLift || h.rise >= MIN_RISE) {
        const after = copyRunner(h);
        const ev = step(course, after, 0, drops);
        if (!(ev & E_CRASHED) && solve(course, drops, { start: after, to: w.until, waitUntil: w.crash, maxSteps: 100_000 }).ok)
          lets.push({ r, after });
      }
      if (!canLift || step(course, h, 1, drops) & E_CRASHED) break;
    }
    if (lets.length === 0) continue;
    const { r, after } = lets[Math.floor((lets.length - 1) / 2)];
    for (let t = q + 1; t < r; t++) held[t - t0] = 1;
    held[r - t0] = 0;
    const rest = solve(course, drops, { start: after, to: end, waitUntil: w.crash });
    if (!rest.plan) continue;
    held.set(rest.plan.held, r + 1 - t0);
    cur = { from: plan.from, held };
    done = q;
  }
  return cur;
}
