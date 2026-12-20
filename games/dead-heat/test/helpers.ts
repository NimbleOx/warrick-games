import type { Course } from "../src/shared/course";
import { E_CRASHED, newRunner, step, type RunnerState } from "../src/shared/runner";

/** One step's record. */
export interface Stepped {
  tick: number;
  ev: number;
  y: number;
  state: RunnerState;
}

/** Runs a runner with a button chosen per tick, returning each step (the state after it). */
export function runWith(
  course: Course,
  held: (tick: number, r: RunnerState) => boolean | number,
  ticks: number,
  drops: readonly number[] = [],
  start: RunnerState = newRunner(),
): Stepped[] {
  const r = start;
  const out: Stepped[] = [];
  for (let i = 0; i < ticks; i++) {
    const ev = step(course, r, held(r.tick, r), drops);
    out.push({ tick: r.tick, ev, y: r.y, state: { ...r } });
  }
  return out;
}

/** The first tick an event happened on (the tick after the step), or -1. */
export function firstTick(steps: readonly Stepped[], bit: number): number {
  return steps.find((s) => s.ev & bit)?.tick ?? -1;
}

export const crashed = (steps: readonly Stepped[]): boolean => steps.some((s) => s.ev & E_CRASHED);

/** A button held from `from` for `ticks` ticks. */
export const press =
  (from: number, ticks = 1) =>
  (t: number): boolean =>
    t >= from && t < from + ticks;

/** A scripted button as a `run` message's fields: the button at `from`, the ticks in (from, upTo) it changed on, and `upTo`. */
export function scriptMsg(button: (tick: number) => boolean | number, from: number, upTo: number) {
  const ev: number[] = [];
  for (let t = from + 1; t < upTo; t++) if (!!button(t) !== !!button(t - 1)) ev.push(t);
  return { from, held: (button(from) ? 1 : 0) as 0 | 1, ev, upTo };
}

/** A button plan (a solver's `held`) as a scripted button: up past its end. */
export const planButton =
  (held: ArrayLike<number>, from = 0) =>
  (t: number): boolean =>
    held[t - from] === 1;
