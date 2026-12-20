import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { mulberry32, shuffle } from "@warrick/kit/shared/rng";
import { drive, newPilot, type Pilot } from "../../src/shared/ai";
import { MAX_RUNNERS, TICK_HZ, roundPlan } from "../../src/shared/constants";
import { buildCourse, planCourse } from "../../src/shared/course";
import {
  EV_DIVE,
  EV_FALL,
  EV_SHOVE,
  EV_KNOCK,
  IN_JUMP,
  IN_RIGHT,
  TUNE,
  UP,
  isDone,
  newWorld,
  standings,
  stepWorld,
  type World,
} from "../../src/shared/sim";

/** Where the time went, summed over whatever was run. */
export interface Timing {
  /** Wall time in the pilots (`drive`) and in the world's steps, ms. */
  pilotMs: number;
  worldMs: number;
  /** World ticks stepped (after `go`), and pilot-ticks (a tick of one pilot). */
  ticks: number;
  pilotTicks: number;
  /** How many ticks took each 0.01 ms of pilot time (all its pilots together), for percentiles. */
  hist: number[];
}

export const newTiming = (): Timing => ({ pilotMs: 0, worldMs: 0, ticks: 0, pilotTicks: 0, hist: [] });

export function addTiming(into: Timing, t: Timing): void {
  into.pilotMs += t.pilotMs;
  into.worldMs += t.worldMs;
  into.ticks += t.ticks;
  into.pilotTicks += t.pilotTicks;
  t.hist.forEach((n, i) => (into.hist[i] = (into.hist[i] ?? 0) + n));
}

/** The pilot time per tick (all pilots together) below which `q` of the ticks fall, in ms. */
export function percentile(t: Timing, q: number): number {
  const total = t.hist.reduce((a, n) => a + (n ?? 0), 0);
  let seen = 0;
  for (let i = 0; i < t.hist.length; i++) {
    seen += t.hist[i] ?? 0;
    if (seen >= q * total) return (i + 1) / 100;
  }
  return t.hist.length / 100;
}

/** Step a world to its end with these pilots (by slot), timing the pilots and the steps. */
function play(w: World, pilots: (Pilot | null)[], timing: Timing, onEvent?: (e: number[]) => void): void {
  const inputs = new Array<number>(MAX_RUNNERS).fill(0);
  let live = 0;
  for (const p of pilots) if (p) live++;
  while (!isDone(w)) {
    const counted = w.tick >= w.go;
    const t0 = performance.now();
    for (let s = 0; s < MAX_RUNNERS; s++) {
      const p = pilots[s];
      inputs[s] = p && w.runners[s] ? drive(p, w, s) : 0;
    }
    const t1 = performance.now();
    stepWorld(w, inputs);
    const t2 = performance.now();
    if (counted) {
      timing.pilotMs += t1 - t0;
      timing.worldMs += t2 - t1;
      timing.ticks++;
      timing.pilotTicks += live;
      const b = Math.floor((t1 - t0) * 100);
      timing.hist[b] = (timing.hist[b] ?? 0) + 1;
    }
    if (onEvent) for (const e of w.events) onEvent(e);
    w.events = [];
  }
}

export interface MatchResult {
  /** By slot. */
  levels: CpuLevel[];
  winner: number;
  /** The round each slot went out in (0 is the first); the winner's is the number of rounds. */
  out: number[];
  /** Round 1's grid, front first, and who went through from it (by slot). */
  grid0: number[];
  through0: boolean[];
  /** Each round's length in ticks, from the start to the end of the round (`world.end`), and to the first finisher. */
  roundTicks: number[];
  firstTicks: number[];
  /** By slot: rounds run, dives, shoves (knocking another over with a dive), times shoved, and falls within 2 s of its own dive. */
  ran: number[];
  dives: number[];
  shoves: number[];
  shoved: number[];
  diveFalls: number[];
  timing: Timing;
}

/**
 * A CPU-only match, as the room plays one: `roundPlan` for the field, `planCourse` for each
 * round, a freshly shuffled grid each round, and the first few through. Pilots are seeded from
 * the match's seed.
 */
export function cpuMatch(levels: CpuLevel[], seed: number): MatchResult {
  const rng = mulberry32(seed);
  const plan = roundPlan(levels.length);
  let alive = levels.map((_, i) => i);
  const out = levels.map(() => plan.length);
  const timing = newTiming();
  let grid0: number[] = [];
  const through0 = levels.map(() => false);
  const roundTicks: number[] = [];
  const firstTicks: number[] = [];
  const zero = () => levels.map(() => 0);
  const ran = zero();
  const dives = zero();
  const shoves = zero();
  const shoved = zero();
  const diveFalls = zero();
  for (let round = 0; round < plan.length; round++) {
    const spec = planCourse((seed * 31 + round * 977) >>> 0, round, plan.length);
    const grid = shuffle(rng, alive.slice());
    if (round === 0) grid0 = grid.slice();
    const quota = Math.min(plan[round], alive.length - 1);
    const w = newWorld(buildCourse(spec), grid, quota);
    const pilots: (Pilot | null)[] = Array<Pilot | null>(MAX_RUNNERS).fill(null);
    for (const s of alive) pilots[s] = newPilot(levels[s], Math.floor(rng() * 2 ** 32));
    for (const s of alive) ran[s]++;
    const divedAt = zero().map(() => -1e9);
    play(w, pilots, timing, (e) => {
      if (e[0] === EV_DIVE) {
        dives[e[1]]++;
        divedAt[e[1]] = w.tick;
      } else if (e[0] === EV_SHOVE) {
        shoves[e[1]]++;
        shoved[e[2]]++;
      } else if (e[0] === EV_FALL && w.tick - divedAt[e[1]] < 2 * TICK_HZ) diveFalls[e[1]]++;
    });
    roundTicks.push(w.end - w.go);
    const first = Math.min(...w.runners.map((r) => (r && r.finish >= 0 ? r.finish : Infinity)));
    firstTicks.push(first === Infinity ? -1 : first - w.go);
    const st = standings(w);
    const next: number[] = [];
    for (const row of st) {
      if (row.through) next.push(row.slot);
      else out[row.slot] = round;
      if (round === 0) through0[row.slot] = row.through;
    }
    alive = next;
  }
  return {
    levels,
    winner: alive[0],
    out,
    grid0,
    through0,
    roundTicks,
    firstTicks,
    ran,
    dives,
    shoves,
    shoved,
    diveFalls,
    timing,
  };
}

export interface SectionRun {
  /** Got from the section's start to its end inside the time allowed. */
  through: boolean;
  /** Ticks from first reaching the section's start to first reaching its end. */
  ticks: number;
  falls: number;
  knocks: number;
}

/** The longest a solo run of one section is given, in seconds. */
export const SOLO_LIMIT = 60;

/** One CPU alone on a course of one section, from the start to the section's far end. */
export function soloSection(id: string, d: number, level: CpuLevel, seed: number, timing: Timing): SectionRun {
  const course = buildCourse({ seed, ids: [id], d });
  const span = course.sections[0];
  const w = newWorld(course, [0], 1);
  w.deadline = w.go + SOLO_LIMIT * TICK_HZ + 600;
  const pilot = newPilot(level, (seed * 2654435761) >>> 0);
  const r = w.runners[0]!;
  let entered = -1;
  let left = -1;
  let falls = 0;
  let knocks = 0;
  const inputs = [0];
  while (!isDone(w) && left < 0 && (entered < 0 || w.tick - entered < SOLO_LIMIT * TICK_HZ)) {
    const t0 = performance.now();
    inputs[0] = drive(pilot, w, 0);
    const t1 = performance.now();
    stepWorld(w, inputs);
    timing.worldMs += performance.now() - t1;
    if (w.tick > w.go) {
      timing.pilotMs += t1 - t0;
      timing.ticks++;
      timing.pilotTicks++;
    }
    if (entered < 0 && r.far >= span.x0) entered = w.tick;
    if (r.far >= span.x1) left = w.tick;
    for (const e of w.events) {
      if (e[0] === EV_FALL && e[2] >= span.x0) falls++;
      else if (e[0] === EV_KNOCK && e[3] >= span.x0 && e[3] < span.x1) knocks++;
    }
    w.events = [];
  }
  return { through: left >= 0, ticks: left >= 0 ? left - entered : -1, falls, knocks };
}

/**
 * What a section asks for: a runner who only holds right (`edge` false), or who also jumps the
 * moment the ground runs out (`edge` true), from the start to the section's far end.
 */
export function mindless(id: string, d: number, seed: number, edge: boolean): SectionRun {
  const course = buildCourse({ seed, ids: [id], d });
  const span = course.sections[0];
  const w = newWorld(course, [0], 1);
  const r = w.runners[0]!;
  let entered = -1;
  let left = -1;
  let falls = 0;
  let knocks = 0;
  const limit = 30 * TICK_HZ;
  const inputs = [0];
  while (!isDone(w) && left < 0 && (entered < 0 || w.tick - entered < limit)) {
    let bits = IN_RIGHT;
    if (edge && r.mode === UP && r.coy !== TUNE.coyote) {
      if (!(r.last & IN_JUMP)) {
        if (r.coy > 0) bits |= IN_JUMP;
      } else if (r.vy < 0) bits |= IN_JUMP;
    }
    inputs[0] = bits;
    stepWorld(w, inputs);
    if (entered < 0 && r.far >= span.x0) entered = w.tick;
    if (r.far >= span.x1) left = w.tick;
    for (const e of w.events) {
      if (e[0] === EV_FALL && e[2] >= span.x0) falls++;
      else if (e[0] === EV_KNOCK && e[3] >= span.x0 && e[3] < span.x1) knocks++;
    }
    w.events = [];
  }
  return { through: left >= 0, ticks: left >= 0 ? left - entered : -1, falls, knocks };
}
