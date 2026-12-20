/**
 * The pockets and cushions as the screen draws them, built from the sim's own geometry
 * (`POCKETS` and `CUSHIONS` in constants.ts), so the balls bounce off exactly what's drawn.
 */

import { CUSHIONS, POCKETS, TABLE_H, TABLE_W } from "../shared/constants";
import type { Point } from "../shared/types";

export interface Pocket {
  /** The capture circle's centre (a ball whose centre gets within r of it drops). */
  x: number;
  y: number;
  r: number;
  /** The drawn hole: a little bigger than the capture circle and nearer the mouth. */
  hx: number;
  hy: number;
  hr: number;
  corner: boolean;
}

/** How deep the cushions are, from the nose back to the rail's wood. */
export const CUSHION_DEPTH = 26;

export const POCKET_LIST: Pocket[] = POCKETS.map((p) => {
  const corner = p.ux !== 0 && p.uy !== 0;
  // The hole fills the throat between the jaws: centred between the mouth and the capture circle.
  const hx = p.mx + (p.x - p.mx) * 0.75;
  const hy = p.my + (p.y - p.my) * 0.75;
  return { x: p.x, y: p.y, r: p.r, hx, hy, hr: corner ? 25 : 27, corner };
});

/**
 * Each cushion as a closed polygon: the sim's polyline (jaw end, nose, nose, jaw end), then back
 * from each jaw end, square to the rail, to the cushion's back edge.
 */
export const CUSHION_POLYS: Point[][] = CUSHIONS.map((line) => {
  const a = line[1];
  const b = line[2];
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  // Clockwise round the table the cloth is on the right, so outwards (towards the rail) is left.
  const ox = (b.y - a.y) / len;
  const oy = -(b.x - a.x) / len;
  const back = (p: Point): Point => {
    const out = (p.x - a.x) * ox + (p.y - a.y) * oy;
    const k = CUSHION_DEPTH - out;
    return { x: p.x + ox * k, y: p.y + oy * k };
  };
  const first = line[0];
  const last = line[line.length - 1];
  return [...line.map((p) => ({ x: p.x, y: p.y })), back(last), back(first)];
});

/** The nose of each cushion: the edge the balls bounce off along the rail. */
export const NOSES: [Point, Point][] = CUSHIONS.map((line) => [line[1], line[2]]);

/** The table's middle, for gradients. */
export const MID: Point = { x: TABLE_W / 2, y: TABLE_H / 2 };
