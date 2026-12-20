/**
 * One runner on one course, a tick at a time. The runner's x is not in its state: it is the
 * pack's, `xAt(tick)`. Deterministic bit for bit: the same course, drops and button give the same
 * states on every device (see the forbidden-Math test).
 *
 * A tick: the button is read (a press starts the jump buffer), the runner keeps or loses its
 * footing, jumps if it can, moves up or down, lands, and then anything it touches is checked.
 */

import {
  BLINK_MIN_TICKS,
  BODY_H,
  BODY_X0,
  BODY_X1,
  BUFFER_TICKS,
  COYOTE_TICKS,
  DOWN_TICKS,
  GRAVITY,
  GRAVITY_HOLD,
  JUMP_V,
  LIVES,
  MAX_FALL,
  PICKUP_SIZE,
  PIT_DEPTH,
  REACT_TICKS,
} from "./constants";
import type { Course, Obstacle } from "./course";
import { OBSTACLE_BY_ID, type Box } from "./obstacles";
import { xAt } from "./pace";

/**
 * run: on the course. down: crashed, off the course for DOWN_TICKS. blink: back, can't be hurt,
 * pits count as ground, obstacles pass through; becomes run once the road ahead is clear (see
 * `step`). out: no lives left, for the rest of the round. done: crossed the finish line.
 */
export type RunnerPhase = "run" | "down" | "blink" | "out" | "done";

/** In the air. */
export const AIR = -1;
/** On the running line. */
export const FLOOR = 0;
/** For a jump: ticks the button can't cut it short (a tap is this high). */
export const MIN_RISE = 5;

/**
 * A runner's whole state: small, plain and JSON-safe. Heights and speeds are multiples of 1/16 px.
 */
export interface RunnerState {
  /** Ticks stepped: the state is at the start of this tick, at x = xAt(tick). */
  tick: number;
  /** Height of the feet above the running line, px (below 0 only falling into a pit). */
  y: number;
  /** Vertical speed, px per tick, up positive. */
  vy: number;
  /** What it stands on: AIR, FLOOR, or 1 + obstacle id × 8 + the box's index in its obstacle. */
  on: number;
  /** Ticks this jump has been rising with lift (1 on the jump's tick); 0 once it can't rise more. */
  rise: number;
  /** The button on the last tick stepped (1 down), to tell a press from a hold. */
  held: number;
  /** Jump buffer: ticks a press may still jump (when it lands, say). */
  buf: number;
  /** Coyote time: ticks after running off an edge that a press still jumps. */
  coy: number;
  lives: number;
  phase: RunnerPhase;
  /** Ticks in the phase so far (down and blink). */
  pt: number;
  /** The tick it went out on (its last crash), or -1. */
  outAt: number;
  /** Pickups touched, bit i for pickup i. */
  got: number;
}

export function newRunner(tick = 0): RunnerState {
  return { tick, y: 0, vy: 0, on: FLOOR, rise: 0, held: 0, buf: 0, coy: 0, lives: LIVES, phase: "run", pt: 0, outAt: -1, got: 0 };
}

export function copyRunner(from: Readonly<RunnerState>, into: RunnerState = newRunner()): RunnerState {
  into.tick = from.tick;
  into.y = from.y;
  into.vy = from.vy;
  into.on = from.on;
  into.rise = from.rise;
  into.held = from.held;
  into.buf = from.buf;
  into.coy = from.coy;
  into.lives = from.lives;
  into.phase = from.phase;
  into.pt = from.pt;
  into.outAt = from.outAt;
  into.got = from.got;
  return into;
}

/** Still in the round: not out, not finished. */
export function isRunning(r: Readonly<RunnerState>): boolean {
  return r.phase !== "out" && r.phase !== "done";
}

/** How long it lasted, in ticks: to its last crash if out, else to the finish (or its tick so far). */
export function lastedTicks(r: Readonly<RunnerState>, course: Pick<Course, "ticks">): number {
  return r.phase === "out" ? r.outAt : Math.min(r.tick, course.ticks);
}

// ---------------------------------------------------------------------------------------------
// What a step did: bits, plus the touched pickup's index (see `pickupOf`).

/** Left the ground with a jump. */
export const E_JUMPED = 1;
/** Came down onto something. */
export const E_LANDED = 2;
/** Thrown up by a spring. */
export const E_SPRUNG = 4;
/** Crashed: lost a life (and went down, or out). */
export const E_CRASHED = 8;
/** Back on the course after being down: blinking. */
export const E_BACK = 16;
/** Done blinking: can be hurt again. */
export const E_SOLID = 32;
/** Out of lives (with E_CRASHED). */
export const E_OUT = 64;
/** Crossed the finish line. */
export const E_FINISHED = 128;
/** Touched a pickup for the first time (which one: `pickupOf`). */
export const E_PICKUP = 256;

/** The pickup a step touched, or -1. */
export function pickupOf(ev: number): number {
  return (ev >> 10) - 1;
}

// ---------------------------------------------------------------------------------------------

const near: Obstacle[] = [];
const NONE: readonly Obstacle[] = [];

/** The obstacles a step from `tick` can touch: the course's and this runner's drops'. */
function gather(course: Course, drops: readonly number[], tick: number): Obstacle[] {
  near.length = 0;
  if (tick >= 0 && tick < course.nearStart.length - 1) {
    for (let k = course.nearStart[tick]; k < course.nearStart[tick + 1]; k++) near.push(course.byId[course.nearIds[k]]);
  }
  for (const i of drops) {
    const o = course.pickups[i]?.drop;
    if (o && o.t0 <= tick && tick <= o.t1) near.push(o);
  }
  return near;
}

/** A box's lift at a tick (0 unless it moves). */
function liftOf(o: Obstacle, b: Box, tick: number): number {
  if (!b.moves) return 0;
  const lift = OBSTACLE_BY_ID[o.kind].lift;
  return lift ? lift(o.p, tick) : 0;
}

/** The top of a box at a tick. */
export function boxTop(o: Obstacle, b: Box, tick: number): number {
  return b.y1 + liftOf(o, b, tick);
}

/** The bottom of a box at a tick. */
export function boxBottom(o: Obstacle, b: Box, tick: number): number {
  return b.y0 + liftOf(o, b, tick);
}

/** Feet from f0 to f1 are all over a gap. */
function overGap(obs: readonly Obstacle[], f0: number, f1: number): boolean {
  for (const o of obs) {
    for (const b of o.boxes) if (b.kind === "gap" && b.x0 <= f0 && f1 <= b.x1) return true;
  }
  return false;
}

const standable = (b: Box): boolean => b.kind === "solid" || b.kind === "spring";

/**
 * Whether nothing (an obstacle, a pit, a drop on this runner) is within reach from `tick` to
 * REACT_TICKS on: the test that ends blinking.
 */
export function clearAhead(course: Course, drops: readonly number[], tick: number): boolean {
  const n = course.busy.length - 1;
  const a = Math.max(0, Math.min(n, tick));
  const b = Math.max(0, Math.min(n, tick + REACT_TICKS + 1));
  if (course.busy[b] - course.busy[a] > 0) return false;
  for (const i of drops) {
    const o = course.pickups[i]?.drop;
    if (o && o.t0 <= tick + REACT_TICKS && tick <= o.t1) return false;
  }
  return true;
}

/**
 * Steps a runner one tick, in place. `held`: the button on this tick. `drops`: the pickups whose
 * drops are on this runner's course, in ascending order (as `dropsFor` gives them). Returns what happened (E_ bits; `pickupOf` for which pickup).
 * A runner that is out or done only counts the tick.
 */
export function step(course: Course, r: RunnerState, held: boolean | number, drops: readonly number[]): number {
  const t = r.tick;
  const t1 = t + 1;
  const h = held ? 1 : 0;
  const pressed = h === 1 && r.held === 0;
  r.held = h;
  r.tick = t1;
  if (r.phase === "out" || r.phase === "done") return 0;

  let ev = 0;
  if (r.phase === "down") {
    if (++r.pt >= DOWN_TICKS) {
      r.phase = "blink";
      r.pt = 0;
      r.y = 0;
      r.vy = 0;
      r.on = FLOOR;
      r.rise = 0;
      r.buf = 0;
      r.coy = 0;
      ev |= E_BACK;
    }
    return finish(course, r, ev);
  }

  const ghost = r.phase === "blink";
  const obs = ghost ? NONE : gather(course, drops, t);
  const x = xAt(t1);
  const f0 = x + BODY_X0;
  const f1 = x + BODY_X1;
  if (pressed) r.buf = BUFFER_TICKS;
  let lifted = false;
  let walkedOff = false;

  // Footing.
  if (r.on !== AIR) {
    // A spring underfoot (run onto) throws it up; else it keeps its footing, or steps onto
    // something at the same height, or runs off the edge.
    let spring: Box | null = null;
    let top = Number.NaN;
    if (ghost) top = 0;
    else {
      for (const o of obs) {
        for (const b of o.boxes) if (b.kind === "spring" && f1 > b.x0 && f0 < b.x1 && boxTop(o, b, t1) === r.y) spring ??= b;
      }
      if (!spring && r.on === FLOOR) {
        if (!overGap(obs, f0, f1)) top = 0;
      } else if (!spring) {
        const o = course.byId[(r.on - 1) >> 3];
        const b = o.boxes[(r.on - 1) & 7];
        if (obs.includes(o) && f1 > b.x0 && f0 < b.x1) top = boxTop(o, b, t1);
      }
      if (!spring && Number.isNaN(top)) {
        if (r.y === 0 && !overGap(obs, f0, f1)) {
          top = 0;
          r.on = FLOOR;
        } else {
          for (const o of obs) {
            for (let i = 0; i < o.boxes.length && Number.isNaN(top); i++) {
              const b = o.boxes[i];
              if (standable(b) && f1 > b.x0 && f0 < b.x1 && boxTop(o, b, t1) === r.y) {
                top = r.y;
                r.on = 1 + o.id * 8 + i;
              }
            }
          }
        }
      }
    }
    if (spring) {
      r.vy = spring.launch ?? 0;
      r.on = AIR;
      r.rise = 0;
      r.buf = 0;
      r.coy = 0;
      lifted = true;
      ev |= E_SPRUNG;
    } else if (Number.isNaN(top)) {
      r.on = AIR;
      r.vy = 0;
      r.coy = COYOTE_TICKS;
      walkedOff = true;
    } else r.y = top;
  }

  // Jump.
  if (!lifted && r.buf > 0 && (r.on !== AIR || r.coy > 0)) {
    r.vy = JUMP_V;
    r.on = AIR;
    r.rise = 1;
    r.buf = 0;
    r.coy = 0;
    lifted = true;
    ev |= E_JUMPED;
  } else if (r.buf > 0) r.buf--;

  // Up or down, and landing.
  if (r.on === AIR) {
    if (!lifted) {
      if (r.coy > 0 && !walkedOff) r.coy--;
      if (r.rise > 0 && r.vy > 0 && (h === 1 || r.rise < MIN_RISE)) {
        r.vy -= GRAVITY_HOLD;
        r.rise++;
      } else {
        r.vy -= GRAVITY;
        r.rise = 0;
      }
      if (r.vy < -MAX_FALL) r.vy = -MAX_FALL;
    }
    const prevY = r.y;
    r.y += r.vy;
    if (r.vy <= 0) {
      if (ghost) {
        if (r.y <= 0) {
          r.y = 0;
          r.vy = 0;
          r.on = FLOOR;
          r.coy = 0;
          ev |= E_LANDED;
        }
      } else {
        // The highest top it came down through; a spring wins a tie, then the lower code.
        let best = Number.NEGATIVE_INFINITY;
        let code = AIR;
        let launch = 0;
        if (prevY >= 0 && r.y <= 0 && !overGap(obs, f0, f1)) {
          best = 0;
          code = FLOOR;
        }
        for (const o of obs) {
          for (let i = 0; i < o.boxes.length; i++) {
            const b = o.boxes[i];
            if (!standable(b) || f1 <= b.x0 || f0 >= b.x1) continue;
            const top1 = boxTop(o, b, t1);
            if (prevY < boxTop(o, b, t) || r.y > top1) continue;
            const c = 1 + o.id * 8 + i;
            const l = b.kind === "spring" ? (b.launch ?? 0) : 0;
            if (top1 > best || (top1 === best && (l > launch || (l > 0 === launch > 0 && c < code)))) {
              best = top1;
              code = c;
              launch = l;
            }
          }
        }
        if (code !== AIR) {
          r.y = best;
          r.vy = 0;
          r.on = code;
          r.rise = 0;
          r.coy = 0;
          ev |= E_LANDED;
          if (launch > 0) {
            r.vy = launch;
            r.on = AIR;
            ev |= E_SPRUNG;
          }
        }
      }
    }
  }

  if (ghost) {
    if (++r.pt >= BLINK_MIN_TICKS && clearAhead(course, drops, t1)) {
      r.phase = "run";
      r.pt = 0;
      ev |= E_SOLID;
    }
    return finish(course, r, ev);
  }

  // Touching anything?
  if (hits(obs, r, f0, f1, t1)) {
    ev |= E_CRASHED;
    r.lives--;
    r.vy = 0;
    r.rise = 0;
    r.buf = 0;
    r.coy = 0;
    r.on = AIR;
    r.pt = 0;
    if (r.lives <= 0) {
      r.lives = 0;
      r.phase = "out";
      r.outAt = t1;
      return ev | E_OUT;
    }
    r.phase = "down";
    return finish(course, r, ev);
  }

  for (let i = 0; i < course.pickups.length; i++) {
    const p = course.pickups[i];
    if (t1 < p.at || t1 > p.until || r.got & (1 << i)) continue;
    if (f1 > p.x && f0 < p.x + PICKUP_SIZE && r.y + BODY_H > p.y && r.y < p.y + PICKUP_SIZE) {
      r.got |= 1 << i;
      ev |= E_PICKUP | ((i + 1) << 10);
    }
  }
  return finish(course, r, ev);
}

function finish(course: Course, r: RunnerState, ev: number): number {
  if (r.tick >= course.ticks) {
    r.phase = "done";
    r.pt = 0;
    ev |= E_FINISHED;
  }
  return ev;
}

function hits(obs: readonly Obstacle[], r: RunnerState, f0: number, f1: number, t1: number): boolean {
  if (r.y <= -PIT_DEPTH) return true;
  if (r.y < 0 && !overGap(obs, f0, f1)) return true;
  const b0 = r.y;
  const b1 = r.y + BODY_H;
  for (const o of obs) {
    for (const b of o.boxes) {
      if (b.kind === "gap" || f1 <= b.x0 || f0 >= b.x1) continue;
      const lift = liftOf(o, b, t1);
      if (b1 > b.y0 + lift && b0 < b.y1 + lift) return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------------------------
// Hashing and the wire.

const PHASES: readonly RunnerPhase[] = ["run", "down", "blink", "out", "done"];

/** A runner on the wire: its fields in order, heights and speeds ×16 (whole numbers). */
export type RunnerWire = number[];

export function packRunner(r: Readonly<RunnerState>): RunnerWire {
  return [
    r.tick,
    r.y * 16,
    r.vy * 16,
    r.on,
    r.rise,
    r.held,
    r.buf,
    r.coy,
    r.lives,
    PHASES.indexOf(r.phase),
    r.pt,
    r.outAt,
    r.got,
  ];
}

export function unpackRunner(w: readonly number[], into: RunnerState = newRunner()): RunnerState {
  into.tick = w[0];
  into.y = w[1] / 16;
  into.vy = w[2] / 16;
  into.on = w[3];
  into.rise = w[4];
  into.held = w[5];
  into.buf = w[6];
  into.coy = w[7];
  into.lives = w[8];
  into.phase = PHASES[w[9]] ?? "out";
  into.pt = w[10];
  into.outAt = w[11];
  into.got = w[12];
  return into;
}

/** A 32-bit hash of the whole state (FNV-1a over its packed numbers), to check two sims agree. */
export function hash(r: Readonly<RunnerState>): number {
  let hv = 0x811c9dc5;
  for (const n of packRunner(r)) {
    let v = n | 0;
    for (let k = 0; k < 4; k++) {
      hv = Math.imul(hv ^ (v & 0xff), 0x01000193);
      v >>>= 8;
    }
  }
  return hv >>> 0;
}
