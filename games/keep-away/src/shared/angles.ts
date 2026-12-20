// Angles as whole steps of 0.1°, with sine and cosine from a table built by the kit's deterministic
// maths: the server and every browser get the same bits, so a ball flies the same everywhere.
import { PI, datan2, dcos, dsin } from "@warrick/kit/shared/dmath";
import { AXIS_MARGIN, HALF_TURN, QUARTER, TURN } from "./constants";

export const COS = new Float64Array(TURN);
export const SIN = new Float64Array(TURN);
for (let i = 0; i < TURN; i++) {
  const a = (i * PI) / HALF_TURN;
  COS[i] = dcos(a);
  SIN[i] = dsin(a);
}

/** Any number of steps as a heading in 0..TURN−1. */
export function wrap(h: number): number {
  return ((h % TURN) + TURN) % TURN;
}

/** The difference `h − from` as the short way round: −HALF_TURN..HALF_TURN. */
export function turnTo(from: number, h: number): number {
  return wrap(h - from + HALF_TURN) - HALF_TURN;
}

/** The heading of the vector (x, y), to the nearest step. */
export function angleOf(y: number, x: number): number {
  return wrap(Math.round((datan2(y, x) * HALF_TURN) / PI));
}

/** Nudge a heading that runs almost straight along a wall to AXIS_MARGIN off it. */
export function awayFromAxes(h: number): number {
  const m = h % QUARTER;
  if (m < AXIS_MARGIN) return wrap(h + AXIS_MARGIN - m);
  if (m > QUARTER - AXIS_MARGIN) return wrap(h - (m - (QUARTER - AXIS_MARGIN)));
  return h;
}

/** Steps as radians, for drawing. */
export const rad = (steps: number): number => (steps * Math.PI) / HALF_TURN;
