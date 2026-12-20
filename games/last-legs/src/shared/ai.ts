/**
 * CPU runners. A `Pilot` is plain data per runner; `drive(pilot, world, slot)` returns its input
 * bits for this tick.
 *
 * They find their way by trying. Every few ticks a pilot copies its own runner and plays it ahead
 * on the real course under each plan in its book (`stepRunner`, `stepSaws`, `settle`), and follows
 * the best: hazards are where the tick says, so what it sees ahead is exact, except the other
 * runners, which it doesn't look at. Nothing here knows any section by name, so a new section
 * needs no change.
 *
 * A plan is a few timed inputs (run, wait, back off, jump with a short, middling or full hold)
 * and then a tail it keeps to: `AUTO` runs, and jumps the moment the ground runs out (in the
 * coyote time) or something stops it; `STOP` stands still. So a plan is sound past its timed
 * part: a pilot can wait at an edge for a ferry, or run on and jump each pit, without a plan for
 * every step. The plan it's on is tried again, moved on, alongside the book and wins ties, so it
 * keeps to a course of action until something better turns up. In the air there's little to
 * change: a pilot only checks that its plan still comes down safely, and thinks again if not.
 *
 * A plan's worth is half where it ends and half how far on it was on average (so sooner beats
 * later), less what goes wrong: a fall costs the way back from the checkpoint and more; being
 * knocked over costs the level's `care`, less the further ahead it is (a later thought may dodge
 * it). A pilot that's made no progress for five seconds grows bold: falls and knocks cost it less
 * and it adds noise to its choice, so nobody waits for good.
 *
 * Now and then a pilot on the ground with an upright rival just ahead dives at it, but only where
 * the deck runs on under the whole slide and the dive played ahead ends with it back on its feet;
 * then it cools off for a few seconds (`shove`, `wild`, `cool`).
 *
 * The levels (`SKILLS`) differ in how often they think, how far they look, how much of the book
 * they try, how much a knock worries them, how late they act on a new plan (and whether they see
 * that late is too late), and how often they doze, hesitate or take the second-best plan. Their
 * randomness is their own seeded state (`rngStep`), never `Math.random`, so a round of CPUs
 * repeats from its seeds. Only the room runs pilots (and the home screen, for show), so any maths
 * will do. Hard's cost is about 40 µs a tick (`npm run measure`).
 */

import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { rngStep } from "@warrick/kit/shared/rng";
import { boxAt, colAt, type Course } from "./course";
import { RESPAWN_TICKS } from "./constants";
import {
  DONE,
  DOWN,
  IN_DIVE,
  IN_JUMP,
  IN_LEFT,
  IN_RIGHT,
  OUT,
  R,
  RISE,
  TUNE,
  UP,
  copyRunner,
  newRunner,
  settle,
  stepRunner,
  stepSaws,
  type Runner,
  type World,
} from "./sim";

/** What sets the levels apart. */
export interface Skill {
  /** Ticks between thoughts, and how far ahead a plan is played. */
  every: number;
  horizon: number;
  /** How many plans of the book it tries (the first ones). */
  plans: number;
  /** The chance a thought is skipped (it carries on as it was). */
  doze: number;
  /** The chance it takes the second-best plan, when that one is safe too. */
  slip: number;
  /** It acts on a new plan up to this many ticks late, unless it sees in time (`catch`) that late is too late. */
  lag: number;
  catch: number;
  /** The chance, at a thought on the ground, that it stands still a moment first (and how long, at most). */
  pause: number;
  pauseTicks: number;
  /** What being knocked over costs it, in units of progress. */
  care: number;
  /**
   * Diving at a rival: the chance, at a thought, that it dives at one standing in reach ahead
   * (when it has played the dive ahead and lands on its feet), the chance it dives at nothing,
   * and the ticks after a dive before it may dive again.
   */
  shove: number;
  wild: number;
  cool: number;
}

export const SKILLS: Record<CpuLevel, Skill> = {
  easy: {
    every: 8,
    horizon: 85,
    plans: 14,
    doze: 0.2,
    slip: 0.12,
    lag: 2,
    catch: 0.75,
    pause: 0.05,
    pauseTicks: 40,
    care: 250,
    shove: 0.06,
    wild: 0.004,
    cool: 420,
  },
  normal: {
    every: 6,
    horizon: 95,
    plans: 20,
    doze: 0.08,
    slip: 0.04,
    lag: 2,
    catch: 0.92,
    pause: 0.012,
    pauseTicks: 20,
    care: 300,
    shove: 0.15,
    wild: 0,
    cool: 360,
  },
  hard: {
    every: 4,
    horizon: 100,
    plans: 99,
    doze: 0,
    slip: 0,
    lag: 0,
    catch: 1,
    pause: 0,
    pauseTicks: 0,
    care: 450,
    shove: 0.3,
    wild: 0,
    cool: 300,
  },
};

// ---------------------------------------------------------------------------------------------
// Plans.

/** What a plan does once its timed inputs are done. */
const STOP = 0;
const AUTO = 1;

/** A plan: inputs held in turn, `[ticks, bits, ticks, bits, …]`, then its tail. Plain data. */
export interface Plan {
  steps: readonly number[];
  tail: number;
  /** The sum of the steps' ticks, and how many jumps they press. */
  len: number;
  jumps: number;
}

const R_ = IN_RIGHT;
const J = IN_JUMP;
/** Holding jump this long gives the full height; a short hold is a hop. */
const FULL = 22;
const MID = 10;
const HOP = 4;

function plan(tail: number, ...steps: number[]): Plan {
  let len = 0;
  let jumps = 0;
  for (let i = 0; i < steps.length; i += 2) {
    len += steps[i];
    if (steps[i + 1] & J) jumps++;
  }
  return { steps, tail, len, jumps };
}

/**
 * The book, most useful first: a level tries the first `skill.plans` of it. Jumps are timed
 * every few ticks; waits and short runs that end standing still let a pilot line up with a
 * hazard or a moving platform.
 */
const BOOK: readonly Plan[] = [
  plan(AUTO),
  plan(STOP),
  plan(AUTO, FULL, R_ | J),
  plan(AUTO, 12, R_, FULL, R_ | J),
  plan(AUTO, 15, 0),
  plan(AUTO, 20, R_, FULL, R_ | J),
  plan(AUTO, 6, R_, FULL, R_ | J),
  plan(AUTO, 5, R_, HOP, R_ | J),
  plan(STOP, 14, IN_LEFT),
  plan(AUTO, 35, 0),
  plan(AUTO, 10, R_, HOP, R_ | J),
  plan(STOP, 18, R_),
  plan(AUTO, 28, R_, FULL, R_ | J),
  plan(AUTO, HOP, R_ | J),
  // Normal tries these too.
  plan(AUTO, 3, R_, FULL, R_ | J),
  plan(AUTO, 9, R_, FULL, R_ | J),
  plan(AUTO, FULL, J),
  plan(AUTO, 16, R_, FULL, R_ | J),
  plan(AUTO, 10, 0, FULL, R_ | J),
  plan(STOP, 8, R_),
  // Hard tries everything.
  plan(AUTO, 16, R_, HOP, R_ | J),
  plan(AUTO, 24, IN_LEFT),
  plan(AUTO, 8, R_, MID, R_ | J),
  plan(STOP, 30, R_),
  plan(AUTO, 40, R_, FULL, R_ | J),
];

/**
 * The `AUTO` tail: run, and jump (holding it to the top) as soon as the ground runs out under a
 * runner that walked off it, or when something stops it (a step up, a wall).
 */
function auto(r: Runner): number {
  if (r.mode !== UP) return R_;
  if (r.coy === TUNE.coyote) {
    // Running and not getting anywhere: jump.
    const rel = r.vx - r.gvx;
    return r.last & R_ && !(r.last & J) && rel < 30 && rel > -30 ? R_ | J : R_;
  }
  if (!(r.last & J)) return r.coy > 0 ? R_ | J : R_;
  return r.vy < 0 ? R_ | J : R_;
}

/** A plan's input `t` ticks into it, for runner `r`. */
function bitsAt(p: Plan, t: number, r: Runner): number {
  if (t < p.len) {
    const s = p.steps;
    for (let i = 0; i < s.length; i += 2) {
      if (t < s[i]) return s[i + 1];
      t -= s[i];
    }
  }
  return p.tail === AUTO ? auto(r) : 0;
}

// ---------------------------------------------------------------------------------------------
// Trying a plan.

const scratch = newRunner(0, 0, 0);
const alone: (Runner | null)[] = [scratch];
let sawScratch: number[] = [];

/** What a fall costs on top of the way back, and a finish is worth. */
const FALL = 400;
const FINISHED = 1e6;
/** The share of the horizon in which a knock is still worth dodging now. */
const KNOCK_SEEN = 0.6;
/**
 * Nothing to stand on is this far below the deck (`sections.ts` keeps every top above 60), so a
 * runner falling past it is in the sea already: a short horizon still sees a long jump's fall.
 */
const SUNK = 120;
/** A jump for nothing looks silly: each one in a plan costs this much. */
const HOP_COST = 6;

/** How the last `tryPlan` ended. */
const OK = 0;
const KNOCKED = 1;
const FELL = 2;
let fate = OK;
/** The runner's mode at the end of the last `tryPlan` that ran to its horizon. */
let endMode = UP;

/** For the measurement: steps simulated, thoughts, and how often each plan of the book was taken. */
export const aiStats = { steps: 0, thoughts: 0, picks: [] as number[] };

/**
 * Play `p` from `t0` ticks into it on a copy of the runner for `horizon` ticks, and say how good
 * it was: roughly where the runner ends up, less what went wrong on the way. With `late`, it
 * keeps to plan `was` (from `wasT0` ticks into it) for the first `late` ticks: acting late.
 */
function tryPlan(
  r: Runner,
  p: Plan,
  t0: number,
  world: World,
  horizon: number,
  care: number,
  bold: number,
  late = 0,
  was: Plan = p,
  wasT0 = 0,
): number {
  const course: Course = world.course;
  const saws = world.saws;
  const tick = world.tick;
  const c = copyRunner(r, scratch);
  const hasSaws = saws.length > 0;
  if (hasSaws) {
    if (sawScratch.length !== saws.length) sawScratch = saws.slice();
    else for (let i = 0; i < saws.length; i++) sawScratch[i] = saws[i];
  }
  // The sum of x along the way: a plan that gets on sooner is better than one that dawdles first.
  let sum = 0;
  let i = 0;
  for (; i < horizon; i++) {
    stepRunner(c, i < late ? bitsAt(was, wasT0 + i, c) : bitsAt(p, t0 + i - late, c), course, tick + i, sawScratch);
    if (hasSaws) stepSaws(course, sawScratch, alone);
    settle(c, course, tick + i + 1);
    sum += c.x;
    if (c.mode === DONE) {
      aiStats.steps += i + 1;
      fate = OK;
      return FINISHED - i;
    }
    if (c.mode === OUT || (c.y > SUNK && c.vy > 0 && c.mode !== DOWN)) {
      aiStats.steps += i + 1;
      fate = FELL;
      // Back to the checkpoint, and running again once put back: the later the fall, the better.
      const back = course.checkpoints[c.cp].x + Math.max(0, horizon - i - RESPAWN_TICKS) * 2;
      return worth(back - FALL * (1 - bold) * (1 - (0.5 * i) / horizon) + i, sum, i, horizon);
    }
    if (c.mode === DOWN) {
      aiStats.steps += i + 1;
      fate = KNOCKED;
      // A knock far ahead may be dodged by a later thought: it counts for less, and past the
      // first part of the horizon not at all (it only stops the plan there).
      return worth(c.x - care * (1 - bold) * Math.max(0, 1 - i / (KNOCK_SEEN * horizon)) + i, sum, i, horizon);
    }
  }
  aiStats.steps += horizon;
  fate = OK;
  endMode = c.mode;
  return worth(c.x + c.vx * 0.1, sum, horizon - 1, horizon) - p.jumps * HOP_COST;
}

/** A plan's worth: half where it ends (`end`), half how far on it was on average (`sum` of x to tick `i`). */
function worth(end: number, sum: number, i: number, horizon: number): number {
  return 0.5 * end + (0.5 * (sum + end * (horizon - i - 1))) / horizon;
}

// ---------------------------------------------------------------------------------------------
// The pilot.

export interface Pilot {
  level: CpuLevel;
  /** Its own random state (`rngStep`). */
  rng: number;
  /** The plan it's following, and the tick it started. */
  plan: Plan;
  since: number;
  /** A plan it has chosen but not yet acts on (`skill.lag`), and the tick it will. */
  pending: Plan | null;
  pendingAt: number;
  /** The tick of its next thought. */
  next: number;
  /** The furthest it has got, and the tick it last got further. */
  best: number;
  bestAt: number;
  /** The tick of its last dive. */
  dived: number;
}

export function newPilot(level: CpuLevel, seed: number): Pilot {
  return {
    level,
    rng: seed >>> 0 || 1,
    plan: BOOK[0],
    since: 0,
    pending: null,
    pendingAt: 0,
    next: -1,
    best: -Infinity,
    bestAt: 0,
    dived: -1e9,
  };
}

function rand(p: Pilot): number {
  const s = rngStep(p.rng);
  p.rng = s.state;
  return s.value;
}

/** Ticks without progress before a pilot starts to grow bold, and ticks to grow fully bold. */
const STALL = 300;
const BOLDER = 360;

/** Think: try the plan it's on and the book, and pick one. */
function think(pilot: Pilot, r: Runner, world: World, skill: Skill): void {
  aiStats.thoughts++;
  const stalled = world.tick - pilot.bestAt - STALL;
  const bold = stalled > 0 ? Math.min(0.9, stalled / BOLDER) : 0;
  const noise = bold * 250;
  const care = skill.care;
  let best = -Infinity;
  let second = -Infinity;
  let bestPlan = pilot.plan;
  let bestT0 = world.tick - pilot.since;
  let secondPlan: Plan | null = null;
  // The plan it's on, moved on, if it still has timed inputs left; it wins ties.
  const cur = pilot.plan;
  const t0 = world.tick - pilot.since;
  if (r.coy !== TUNE.coyote && !bold) {
    // In the air there's little to change: keep to the plan while it still comes down safely.
    const s = tryPlan(r, cur, t0, world, skill.horizon, care, bold);
    if (fate === OK) return;
    if (t0 < cur.len) best = s + 4;
  } else if (t0 < cur.len) {
    best = tryPlan(r, cur, t0, world, skill.horizon, care, bold) + 4 + (noise ? rand(pilot) * noise : 0);
  }
  const n = Math.min(skill.plans, BOOK.length);
  for (let k = 0; k < n; k++) {
    const p = BOOK[k];
    let s = tryPlan(r, p, 0, world, skill.horizon, care, bold);
    if (noise) s += rand(pilot) * noise;
    // Following the same tail on is no change at all.
    if (p.len === 0 && p.tail === cur.tail && t0 >= cur.len) s += 4;
    if (s > best) {
      second = best;
      secondPlan = bestPlan;
      best = s;
      bestPlan = p;
      bestT0 = 0;
    } else if (s > second) {
      second = s;
      secondPlan = p;
    }
  }
  let chosen = bestPlan;
  let chosenT0 = bestT0;
  if (secondPlan && skill.slip && best < FINISHED / 2 && second > best - 120 && rand(pilot) < skill.slip) {
    chosen = secondPlan;
    chosenT0 = 0;
  }
  // Which plan it took: a book plan's index, or the book's length for keeping on with its own.
  const pick = chosenT0 ? BOOK.length : BOOK.indexOf(chosen);
  aiStats.picks[pick] = (aiStats.picks[pick] ?? 0) + 1;
  if (chosen === cur && chosenT0 === t0) return;
  let lag = skill.lag ? Math.floor(rand(pilot) * (skill.lag + 1)) : 0;
  if (lag) {
    // Acting late can be the end of it: it mostly catches itself, and sometimes doesn't.
    const late = tryPlan(r, chosen, chosenT0, world, skill.horizon, care, bold, lag, cur, t0);
    if (late < best - 150 && rand(pilot) < skill.catch) lag = 0;
  }
  if (lag) {
    pilot.pending = chosen;
    pilot.pendingAt = world.tick + lag;
  } else {
    pilot.plan = chosen;
    pilot.since = world.tick - chosenT0;
    pilot.pending = null;
  }
}

/** A dive, and running on once it's up again. */
const DIVE_PLAN = plan(AUTO, 1, R_ | IN_DIVE);
/** A dive leaves at 450 and slides; a rival this far ahead is in reach. */
const REACH_MIN = 24;
const REACH_MAX = 150;
/** How far a dive from a run carries, slide and all. */
const DIVE_SLIDE = 280;

/** An upright rival standing in reach ahead of `r`, slow enough that a dive would knock it over. */
function rivalAhead(r: Runner, world: World): boolean {
  for (const o of world.runners) {
    if (!o || o === r || (o.mode !== UP && o.mode !== RISE) || o.safe > 0 || o.hit > 0) continue;
    const dx = o.x - r.x;
    if (dx < REACH_MIN || dx > REACH_MAX || Math.abs(o.y - r.y) > 24) continue;
    // The two must close faster than a shove needs, with a margin.
    if (TUNE.diveVx - o.vx > TUNE.shove + 30) return true;
  }
  return false;
}

const AT = { x: 0, y: 0 };

/**
 * Deck all the way along a dive's slide, at the runner's height or a little below: a dive that
 * meets a rival stops short, so it mustn't count on carrying over a gap.
 */
function deckAhead(r: Runner, world: World): boolean {
  const feet = r.y + R;
  const tick = world.tick;
  for (let x = r.x; x <= r.x + DIVE_SLIDE; x += 20) {
    let found = false;
    for (const b of colAt(world.course, x).boxes) {
      boxAt(b, tick, AT);
      if (x >= AT.x && x <= AT.x + b.w && AT.y >= feet - 6 && AT.y <= feet + 30 && !b.bounce) {
        found = true;
        break;
      }
    }
    if (!found) return false;
  }
  return true;
}

/**
 * Maybe dive: at a rival in reach (by the level's `shove`), or now and then at nothing (`wild`),
 * but only when the dive, played ahead, ends with the runner back on its feet. Says whether it did.
 */
function maybeDive(pilot: Pilot, r: Runner, world: World, skill: Skill): boolean {
  if (r.safe > 0 || world.tick - pilot.dived < skill.cool) return false;
  const chance = rivalAhead(r, world) ? skill.shove : skill.wild;
  if (!chance || rand(pilot) >= chance) return false;
  if (!deckAhead(r, world)) return false;
  tryPlan(r, DIVE_PLAN, 0, world, Math.max(skill.horizon, 100), skill.care, 0);
  if (fate !== OK || endMode !== UP) return false;
  pilot.plan = DIVE_PLAN;
  pilot.since = world.tick;
  pilot.pending = null;
  pilot.dived = world.tick;
  return true;
}

/** Stand still a moment, where that does no harm. Says whether it did. */
function hesitate(pilot: Pilot, r: Runner, world: World, skill: Skill): boolean {
  const pause = plan(AUTO, 1 + Math.floor(rand(pilot) * skill.pauseTicks), 0);
  tryPlan(r, pause, 0, world, skill.horizon, skill.care, 0);
  if (fate !== OK) return false;
  pilot.plan = pause;
  pilot.since = world.tick;
  pilot.pending = null;
  return true;
}

/** The input for the runner in `slot` this tick. */
export function drive(pilot: Pilot, world: World, slot: number): number {
  const r = world.runners[slot];
  if (!r || world.tick < world.go) return 0;
  const skill = SKILLS[pilot.level];
  if (pilot.next < 0) {
    // The first thought: spread over its first few ticks, so a field's pilots don't all think at once.
    pilot.next = world.tick + Math.floor(rand(pilot) * skill.every);
    pilot.best = r.x;
    pilot.bestAt = world.tick;
  }
  // Progress is the furthest it's got since it was last put back: a pilot running a section
  // again after a fall is getting on, not stuck, and mustn't reach the hard part bold.
  if (r.mode === OUT) {
    pilot.best = -1e9;
    pilot.bestAt = world.tick;
  } else if (r.x > pilot.best + 24) {
    pilot.best = r.x;
    pilot.bestAt = world.tick;
  }
  if (r.mode !== UP) {
    // Nothing to decide while it's down, out or across: think as soon as it's up.
    pilot.next = world.tick;
    pilot.pending = null;
    pilot.plan = BOOK[0];
    pilot.since = world.tick;
    return R_;
  }
  if (pilot.pending && world.tick >= pilot.pendingAt) {
    pilot.plan = pilot.pending;
    pilot.since = pilot.pendingAt;
    pilot.pending = null;
  }
  if (world.tick >= pilot.next) {
    pilot.next = world.tick + skill.every;
    const grounded = r.coy === TUNE.coyote;
    if (grounded && maybeDive(pilot, r, world, skill)) return bitsAt(pilot.plan, 0, r);
    const hesitated = skill.pause > 0 && r.coy === TUNE.coyote && rand(pilot) < skill.pause && hesitate(pilot, r, world, skill);
    if (!hesitated && (!skill.doze || rand(pilot) >= skill.doze)) think(pilot, r, world, skill);
  }
  return bitsAt(pilot.plan, world.tick - pilot.since, r);
}
