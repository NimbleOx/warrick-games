// How far the pack has run: a function of the tick alone, the same for every runner. course.ts
// re-exports these; they live apart so the runner can use them without the course generator.

import { COURSE_TICKS, SPEED_END, SPEED_MID, SPEED_MID_TICK, SPEED_START } from "./constants";

const T1 = SPEED_MID_TICK;
const T2 = COURSE_TICKS;
const A1 = (SPEED_MID - SPEED_START) / (2 * T1);
const A2 = (SPEED_END - SPEED_MID) / (2 * (T2 - T1));
const X1 = SPEED_START * T1 + A1 * T1 * T1;
const X2 = X1 + SPEED_MID * (T2 - T1) + A2 * (T2 - T1) * (T2 - T1);

/**
 * The pack's x at a tick, in px: the speed curve summed. 0 at tick 0; before it (the countdown)
 * it runs back at the starting speed, so it is increasing everywhere.
 */
export function xAt(tick: number): number {
  if (tick <= 0) return SPEED_START * tick;
  if (tick <= T1) return SPEED_START * tick + A1 * tick * tick;
  if (tick <= T2) {
    const u = tick - T1;
    return X1 + SPEED_MID * u + A2 * u * u;
  }
  return X2 + SPEED_END * (tick - T2);
}

/** The speed during a tick: how far the pack moves from `tick` to `tick + 1`, px. */
export function speedAt(tick: number): number {
  return xAt(tick + 1) - xAt(tick);
}

/** The first tick (from 0) at which the pack's x is at least `x`. */
export function tickAt(x: number): number {
  if (x <= 0) return 0;
  let lo = 0;
  let hi = 1;
  while (xAt(hi) < x) hi *= 2;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (xAt(mid) >= x) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}
