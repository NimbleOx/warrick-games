/**
 * CPU runners. A pilot plans by trying: it searches the sim ahead from its runner as it is
 * (`planAhead`), so a new obstacle needs no new CPU code. Then it plays the plan like a person:
 *
 * - It finds the plan's next jump and that jump's timing window (the press ticks that still get
 *   through, by trying them over the sim), aims inside it (the middle, or later for easy), and presses a few ticks off
 *   its aim: a seeded slip, the same number of ticks whatever the window, so the narrow windows
 *   of the fast late course are the dangerous ones. Now and then it sees the obstacle late and
 *   presses later still.
 * - It holds the jump for the longest hold that still gets through (from where it really pressed),
 *   and now and then lets go a few ticks early: harmless on a hop, a fall into the pit on a long
 *   jump that needed it all.
 * - Levels differ in how far ahead they look (a short look misses what a jump lands it in, and
 *   sees an obstacle late, so its window starts later), how far off they press, how often they
 *   see late and let go early, whether they go for pickups, and how shaken they are just after
 *   coming back from a crash.
 *
 * It writes the button for every tick up to the jump's release (a script), and the state each
 * tick should give, and plans again when the script runs out, the runner isn't where the script
 * said (a skipped tick, a crash, a state from elsewhere), or its drops change. Between obstacles
 * it plans again every `replan` ticks, to see what has come into view. So it plans about once a
 * jump, and costs little between.
 *
 * Deterministic: a slip's numbers come from the pilot's seed and the tick of the jump it's for,
 * so the same seed, course and drops replay the same match, and a pilot rebuilt mid-run plays on
 * the same. Only the room (and the home screen's demo) run pilots.
 */

import { mulberry32, type Rng } from "@warrick/kit/shared/rng";
import type { CpuLevel } from "@warrick/kit/shared/protocol";
import type { Course } from "./course";
import { AIR, E_CRASHED, E_JUMPED, E_PICKUP, copyRunner, pickupOf, step, type RunnerState } from "./runner";
import { planAhead, solve, type Plan, type SolveOpts, type SolveResult } from "./solver";

/** How a level plays. Ticks unless said. */
export interface LevelSpec {
  /** How far ahead it plans (and sees). */
  look: number;
  /** With nothing to jump in view, plans again this often. */
  replan: number;
  /** Where in its window it aims a press: 0 the earliest tick, 1 the latest. */
  aim: number;
  /** How far off its aim it presses, on average, ticks (see `slip`). */
  spread: number;
  /** The chance it sees an obstacle late, and how many ticks later it presses then (1 to this). */
  lateChance: number;
  lateTicks: number;
  /** The chance it lets go of a long jump early, and by how many ticks (1 to this). */
  shortChance: number;
  shortTicks: number;
  /** Goes for a pickup when a plan that touches it is safe. */
  pickups: boolean;
  /** For this long after it comes back from a crash, its spread and chances are times `panicBy`. */
  panicTicks: number;
  panicBy: number;
}

export const LEVELS: Readonly<Record<CpuLevel, LevelSpec>> = {
  easy: {
    look: 30,
    replan: 10,
    aim: 0.75,
    spread: 8.5,
    lateChance: 0.25,
    lateTicks: 10,
    shortChance: 0.35,
    shortTicks: 8,
    pickups: false,
    panicTicks: 180,
    panicBy: 1.5,
  },
  normal: {
    look: 90,
    replan: 15,
    aim: 0.5,
    spread: 8.5,
    lateChance: 0.05,
    lateTicks: 6,
    shortChance: 0.1,
    shortTicks: 6,
    pickups: true,
    panicTicks: 150,
    panicBy: 1.4,
  },
  hard: {
    look: 150,
    replan: 20,
    aim: 0.5,
    spread: 4.7,
    lateChance: 0.02,
    lateTicks: 5,
    shortChance: 0.04,
    shortTicks: 5,
    pickups: true,
    panicTicks: 120,
    panicBy: 1.3,
  },
};

/** Search budgets: a plan, and each try of a press or hold. */
const PLAN_STEPS = 30_000;
const TRY_STEPS = 15_000;
/** All the tries for one script together: past this it settles for what it has (a narrower window, say). */
const TRY_BUDGET = 20_000;
/** How far back from the latest press it looks for the earliest. */
const MAX_WINDOW = 40;
/** When nothing gets through: let go, and look again this many ticks on. */
const HOPELESS_TICKS = 6;

/** The buttons a pilot will press, and the state each tick should start from. */
interface Script {
  from: number;
  held: Uint8Array;
  states: RunnerState[];
}

export interface Pilot {
  level: CpuLevel;
  spec: LevelSpec;
  /** Seeds its slips. */
  seed: number;
  script: Script | null;
  /** The drops its script was made with (a hash of them). */
  dropsKey: number;
  /** The last tick it saw its runner down or blinking (panic after a crash), or -1e9. */
  backAt: number;
  /** Plans made (for measuring). */
  plans: number;
}

/** A pilot for a CPU runner. `seed` makes its play repeatable (give each CPU its own). */
export function createPilot(level: CpuLevel, seed: number): Pilot {
  return { level, spec: LEVELS[level], seed: seed >>> 0, script: null, dropsKey: -1, backAt: -1e9, plans: 0 };
}

/**
 * The button for this tick: call once a tick, before `step`, with the runner as it is and the
 * drops on its course (the same array `step` gets).
 */
export function pilotHeld(pilot: Pilot, course: Course, runner: Readonly<RunnerState>, drops: readonly number[]): boolean {
  if (runner.phase !== "run") {
    if (runner.phase === "down" || runner.phase === "blink") pilot.backAt = runner.tick;
    pilot.script = null;
    return false;
  }
  const key = dropsKey(drops);
  let s = pilot.script;
  if (
    !s ||
    key !== pilot.dropsKey ||
    runner.tick < s.from ||
    runner.tick >= s.from + s.held.length ||
    !same(runner, s.states[runner.tick - s.from])
  ) {
    s = pilot.script = makeScript(pilot, course, runner, drops);
    pilot.dropsKey = key;
  }
  return s.held[runner.tick - s.from] === 1;
}

// ---------------------------------------------------------------------------------------------

function dropsKey(drops: readonly number[]): number {
  let h = 0x811c9dc5 ^ drops.length;
  for (const d of drops) h = Math.imul(h ^ (d + 1), 0x01000193);
  return h >>> 0;
}

function same(a: Readonly<RunnerState>, b: Readonly<RunnerState>): boolean {
  return (
    a.tick === b.tick &&
    a.y === b.y &&
    a.vy === b.vy &&
    a.on === b.on &&
    a.rise === b.rise &&
    a.held === b.held &&
    a.buf === b.buf &&
    a.coy === b.coy &&
    a.lives === b.lives &&
    a.phase === b.phase
  );
}

/** A slip's dice: from the pilot's seed and the tick of the jump it's for. */
function dice(seed: number, tick: number): Rng {
  return mulberry32((Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(tick + 1, 0xc2b2ae35)) >>> 0);
}

/**
 * How many ticks off: 0, 1, 2… with each more ticks `mean / (1 + mean)` as likely as the last
 * (a geometric count, mean `mean`), early or late at even odds. Mostly close, now and then far.
 */
function slip(rng: Rng, mean: number): number {
  const q = mean / (1 + mean);
  let n = 0;
  while (n < 60 && rng() < q) n++;
  return rng() < 0.5 ? -n : n;
}

/** Can press a jump from this state: running, on something (or in coyote time), button up. */
const canPress = (s: Readonly<RunnerState>): boolean => s.phase === "run" && (s.on !== AIR || s.coy > 0) && s.held === 0;

/** Runs on from `s` with the button up for `n` ticks (or until it crashes), returning the states. */
function idleStates(course: Course, drops: readonly number[], s0: Readonly<RunnerState>, n: number): RunnerState[] {
  const out = [copyRunner(s0)];
  for (let i = 0; i < n; i++) {
    const s = copyRunner(out[i]);
    if (step(course, s, 0, drops) & E_CRASHED || s.phase !== "run") break;
    out.push(s);
  }
  return out;
}

/** A jump to make: press in [first, last] (the latest that works is `last`), aim within it. */
interface Target {
  first: number;
  last: number;
  /** No new jump from the ground before this tick, when trying presses (where running on crashes). */
  waitUntil: number;
  /** A pickup it's for, or -1. */
  pickup: number;
}

/** Steps of the sim the tries for the script being made have taken. */
let tried = 0;

/** A try (a press, a hold, a pickup), within what's left of the script's budget. */
function trySolve(course: Course, drops: readonly number[], opts: Omit<SolveOpts, "maxSteps">): SolveResult {
  const maxSteps = Math.min(TRY_STEPS, TRY_BUDGET - tried);
  if (maxSteps <= 0) return { ok: false, plan: null, steps: 0, gaveUp: true };
  const r = solve(course, drops, { ...opts, maxSteps });
  tried += r.steps;
  return r;
}

function makeScript(pilot: Pilot, course: Course, runner: Readonly<RunnerState>, drops: readonly number[]): Script {
  pilot.plans++;
  tried = 0;
  const spec = pilot.spec;
  const now = runner.tick;
  const look = Math.max(1, Math.min(spec.look, course.ticks - now));
  const plan =
    planAhead(course, runner, drops, look, PLAN_STEPS) ??
    (look > 30 ? planAhead(course, runner, drops, look >> 1, PLAN_STEPS) : null) ??
    planAhead(course, runner, drops, Math.min(look, 12), PLAN_STEPS);
  if (!plan) return scripted(course, drops, runner, new Uint8Array(HOPELESS_TICKS));

  // Follow the plan up to its first press from the ground.
  const states = [copyRunner(runner)];
  let k = -1;
  for (let i = 0; i < plan.held.length; i++) {
    const s = states[i];
    if (plan.held[i] === 1 && canPress(s)) {
      k = i;
      break;
    }
    const n = copyRunner(s);
    step(course, n, plan.held[i], drops);
    if (n.phase !== "run") break;
    states.push(n);
  }

  let target: Target | null = null;
  if (spec.pickups) target = pickupTarget(course, drops, runner, look, k < 0 ? Number.POSITIVE_INFINITY : now + k);
  if (!target && k >= 0) target = jumpTarget(course, drops, states, k, now + look);
  if (!target) {
    // Nothing to jump yet: follow the plan a while, then look again.
    const n = Math.max(1, Math.min(spec.replan, plan.held.length, k < 0 ? plan.held.length : k));
    return scripted(course, drops, runner, plan.held.slice(0, n));
  }
  return jumpScript(pilot, course, drops, runner, plan, k, target, look);
}

/** The window of the plan's press at index k: back from it, the presses that still get through. */
function jumpTarget(course: Course, drops: readonly number[], states: RunnerState[], k: number, to: number): Target {
  const now = states[0].tick;
  // Where running on would crash: a press before it must carry past it.
  const idle = idleStates(course, drops, states[k], to - states[k].tick);
  const last = idle[idle.length - 1];
  const crash = last.tick < to && last.phase === "run" ? last.tick + 1 : 0;
  let first = now + k;
  for (let i = k - 1; i >= 0 && k - i <= MAX_WINDOW; i--) {
    if (!canPress(states[i]) || !pressWorks(course, drops, states[i], to, crash)) break;
    first = now + i;
  }
  return { first, last: now + k, waitUntil: crash, pickup: -1 };
}

/** Pressing at `s` jumps, and some plan from there survives to `to`. */
function pressWorks(course: Course, drops: readonly number[], s: Readonly<RunnerState>, to: number, waitUntil: number): boolean {
  const t = copyRunner(s);
  const ev = step(course, t, 1, drops);
  return (ev & E_JUMPED) !== 0 && (ev & E_CRASHED) === 0 && trySolve(course, drops, { start: t, to, waitUntil }).ok;
}

/**
 * A pickup in view that a full jump from the road can touch, with a plan from the jump that
 * touches it and survives: the press ticks that touch it. Null if there's none, or a jump the
 * plan needs comes first.
 */
function pickupTarget(
  course: Course,
  drops: readonly number[],
  runner: Readonly<RunnerState>,
  look: number,
  nextPress: number,
): Target | null {
  const now = runner.tick;
  for (const p of course.pickups) {
    if (runner.got & (1 << p.i) || p.until <= now || p.at > now + look) continue;
    const idle = idleStates(course, drops, runner, Math.min(p.until, now + look) - now);
    const touching: number[] = [];
    for (const s of idle) {
      if (s.tick > nextPress) break;
      if (canPress(s) && touches(course, drops, s, p.i, p.until)) touching.push(s.tick);
      else if (touching.length) break;
    }
    if (touching.length === 0) continue;
    // Is a plan through the middle one safe, and does it touch it?
    const mid = touching[(touching.length - 1) >> 1];
    const t = copyRunner(idle[mid - now]);
    step(course, t, 1, drops);
    const rest = trySolve(course, drops, { start: t, to: now + look + 30 });
    if (!rest.plan) continue;
    let got = false;
    const r = copyRunner(t);
    for (let i = 0; i < rest.plan.held.length && !got && r.tick <= p.until; i++) {
      const ev = step(course, r, rest.plan.held[i], drops);
      got = (ev & E_PICKUP) !== 0 && pickupOf(ev) === p.i;
    }
    if (!got) continue;
    return { first: touching[0], last: touching[touching.length - 1], waitUntil: 0, pickup: p.i };
  }
  return null;
}

/** A jump pressed at `s`, held as long as it rises, touches pickup `i`. */
function touches(course: Course, drops: readonly number[], s0: Readonly<RunnerState>, i: number, until: number): boolean {
  const s = copyRunner(s0);
  for (let held = 1; s.tick <= until;) {
    const ev = step(course, s, held, drops);
    if (ev & E_CRASHED || s.phase !== "run") return false;
    if (ev & E_PICKUP && pickupOf(ev) === i) return true;
    if (s.rise === 0) held = 0;
  }
  return false;
}

/** The script for a jump: run on to the press (aimed, then slipped), hold, let go. */
function jumpScript(
  pilot: Pilot,
  course: Course,
  drops: readonly number[],
  runner: Readonly<RunnerState>,
  plan: Plan,
  k: number,
  target: Target,
  look: number,
): Script {
  const spec = pilot.spec;
  const now = runner.tick;
  const rng = dice(pilot.seed, target.pickup >= 0 ? -1 - target.pickup : target.last);
  const shaken = now - pilot.backAt < spec.panicTicks ? spec.panicBy : 1;
  // The press: aimed in the window, then off by a slip, and maybe late.
  const aim = target.first + (target.last - target.first) * spec.aim;
  let press = Math.round(aim) + slip(rng, spec.spread * shaken);
  if (rng() < spec.lateChance * shaken) press += 1 + Math.floor(rng() * spec.lateTicks);
  const short = rng() < spec.shortChance * shaken ? 1 + Math.floor(rng() * spec.shortTicks) : 0;

  // Run on with the button up to the press (or until that crashes).
  const idle = idleStates(course, drops, runner, Math.max(0, press - now));
  const at = idle[idle.length - 1];
  const held: number[] = new Array(at.tick - now).fill(0);
  if (at.tick < press || !canPress(at)) {
    // It crashed first, or can't press there (a late press past an edge, say): the button up through it.
    held.push(0);
    return scripted(course, drops, runner, Uint8Array.from(held));
  }
  // Hold: the longest that still gets through from here, or the plan's own if nothing does.
  const pressed = copyRunner(at);
  step(course, pressed, 1, drops);
  held.push(1);
  let hold = 0;
  const after = trySolve(course, drops, {
    start: pressed,
    to: now + look + 30,
    waitUntil: target.waitUntil,
  }).plan;
  if (after) while (hold < after.held.length && after.held[hold] === 1) hold++;
  else if (k >= 0) for (let i = k + 1; i < plan.held.length && plan.held[i] === 1; i++) hold++;
  hold = Math.max(0, hold - short);
  for (let i = 0; i < hold; i++) held.push(1);
  held.push(0);
  return scripted(course, drops, runner, Uint8Array.from(held));
}

/** A script of these buttons from the runner, with the state each tick should start from. */
function scripted(course: Course, drops: readonly number[], runner: Readonly<RunnerState>, held: Uint8Array): Script {
  const states: RunnerState[] = [copyRunner(runner)];
  for (let i = 0; i + 1 < held.length; i++) {
    const s = copyRunner(states[i]);
    step(course, s, held[i], drops);
    states.push(s);
  }
  return { from: runner.tick, held, states };
}
