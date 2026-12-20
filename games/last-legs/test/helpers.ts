import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { drive, newPilot } from "../src/shared/ai";
import { buildCourse, type Builder, type Course, type CourseSpec } from "../src/shared/course";
import { EV_FALL, EV_KNOCK, isDone, newWorld, stepWorld, type SimEvent, type World } from "../src/shared/sim";

/** A course of just these sections. */
export function courseOf(ids: string[], d = 0.6, seed = 1): Course {
  return buildCourse({ seed, ids, d });
}

/**
 * A course laid out by hand: the start, then a join (280 of flat deck, with checkpoint 1), then
 * whatever `build` lays, then the finish. `build` gets the builder with `b.x` at the join's end.
 */
export function layout(build: (b: Builder) => void, d = 0.5): Course {
  return buildCourse({ seed: 1, ids: ["test"], d }, () => ({ id: "test", name: "Test", build }));
}

/** A world past its countdown, on `course`, with runners in `slots` (grid order). */
export function started(course: Course, slots: number[] = [0], quota = 1): World {
  const w = newWorld(course, slots, quota);
  w.tick = w.go;
  return w;
}

/** Step the world n times with these inputs (by slot), collecting the events. */
export function run(w: World, n: number, inputs: (number | undefined)[] = []): SimEvent[] {
  const events: SimEvent[] = [];
  for (let i = 0; i < n; i++) {
    stepWorld(w, inputs);
    events.push(...w.events);
    w.events = [];
  }
  return events;
}

export const ofKind = (events: SimEvent[], kind: number): SimEvent[] => events.filter((e) => e[0] === kind);

/** A seed for a pilot, from the round's seed and its slot. */
export const pilotSeed = (seed: number, slot: number): number => (Math.imul(seed, 7919) + slot * 104729 + 17) >>> 0;

export interface CpuRound {
  world: World;
  /** By slot. */
  falls: number[];
  knocks: number[];
  /** Wall time to simulate it, in ms. */
  ms: number;
}

/**
 * One round of CPUs to its end: `levels[i]` in slot i, starting in `grid` order (slots, front
 * first; by default slot 0 at the front), each pilot seeded from `seed`.
 */
export function cpuRound(
  spec: CourseSpec | Course,
  levels: CpuLevel[],
  seed: number,
  quota = levels.length,
  grid?: number[],
): CpuRound {
  const t0 = performance.now();
  const course = "cols" in spec ? spec : buildCourse(spec);
  const w = newWorld(course, grid ?? levels.map((_, i) => i), quota);
  const pilots = levels.map((lv, i) => newPilot(lv, pilotSeed(seed, i)));
  const inputs = new Array<number>(8).fill(0);
  const falls = new Array<number>(8).fill(0);
  const knocks = new Array<number>(8).fill(0);
  while (!isDone(w)) {
    for (let i = 0; i < pilots.length; i++) inputs[i] = drive(pilots[i], w, i);
    stepWorld(w, inputs);
    for (const e of w.events) {
      if (e[0] === EV_FALL) falls[e[1]]++;
      else if (e[0] === EV_KNOCK) knocks[e[1]]++;
    }
    w.events = [];
  }
  return { world: w, falls, knocks, ms: performance.now() - t0 };
}
