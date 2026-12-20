import type { Rng } from "@warrick/kit/shared/rng";
import type { Dir } from "./sim";

// The arenas. Every one is a walled rectangle (the wall is the edge of the grid) with a few
// blocks of hedge inside. The hedges are the same when the arena is turned half way round, so no
// side of it is the better one, and they keep clear of the ring the snakes start on.

/** The arena grows with the field. */
export function arenaSize(snakes: number): { w: number; h: number } {
  if (snakes <= 3) return { w: 28, h: 20 };
  if (snakes <= 5) return { w: 36, h: 24 };
  return { w: 44, h: 28 };
}

/** How far in from the wall the starting ring is. A snake's body fits behind it. */
export const RING_INSET = 4;
/** A snake starts with at least this many clear cells before the ring's next corner. */
const MIN_RUN = 6;

export interface Layout {
  name: string;
  /** The hedge cells for an arena of this size, as [x, y] pairs. */
  cells(w: number, h: number): [number, number][];
}

function block(x0: number, y0: number, bw: number, bh: number): [number, number][] {
  const out: [number, number][] = [];
  for (let y = y0; y < y0 + bh; y++) for (let x = x0; x < x0 + bw; x++) out.push([x, y]);
  return out;
}

export const LAYOUTS: readonly Layout[] = [
  { name: "Open Plot", cells: () => [] },
  {
    // Four square posts, one in each quarter.
    name: "Four Posts",
    cells(w, h) {
      const dx = Math.round(w * 0.16);
      const dy = Math.round(h * 0.1);
      const cx = w / 2;
      const cy = h / 2;
      return [
        ...block(cx - dx - 2, cy - dy - 2, 2, 2),
        ...block(cx + dx, cy - dy - 2, 2, 2),
        ...block(cx - dx - 2, cy + dy, 2, 2),
        ...block(cx + dx, cy + dy, 2, 2),
      ];
    },
  },
  {
    // A cross in the middle with its centre left open.
    name: "Crossroads",
    cells(w, h) {
      const ax = Math.round(w * 0.13);
      const ay = Math.round(h * 0.1);
      const cx = w / 2;
      const cy = h / 2;
      return [
        ...block(cx - 2 - ax, cy - 1, ax, 2),
        ...block(cx + 2, cy - 1, ax, 2),
        ...block(cx - 1, cy - 2 - ay, 2, ay),
        ...block(cx - 1, cy + 2, 2, ay),
      ];
    },
  },
  {
    // Two long hedges, one above and left of the middle, one below and right.
    name: "Hedgerows",
    cells(w, h) {
      const len = Math.round(w * 0.26);
      const dy = Math.max(2, Math.round(h * 0.12));
      const cx = w / 2;
      const cy = h / 2;
      return [...block(cx - len + 2, cy - dy - 1, len, 1), ...block(cx - 2, cy + dy, len, 1)];
    },
  },
];

/** The hedge cells of a layout, flat ([x0, y0, x1, y1, …]), as the sim's config takes them. */
export function layoutWalls(layout: number, w: number, h: number): number[] {
  return LAYOUTS[layout % LAYOUTS.length].cells(w, h).flat();
}

/**
 * Where `n` snakes start: spread evenly round a ring a few cells in from the wall, all heading
 * clockwise round it (so nobody starts nose to nose). `rng` turns the whole field round the ring.
 * A spot too close to the ring's next corner moves on to the corner, where the run ahead is long.
 */
export function startSpots(n: number, w: number, h: number, rng: Rng): { x: number; y: number; dir: Dir }[] {
  const m = RING_INSET;
  const rw = w - 1 - 2 * m; // steps along the top or bottom edge of the ring
  const rh = h - 1 - 2 * m; // steps along its left or right edge
  const perimeter = 2 * (rw + rh);
  /** The ring cell `t` steps clockwise from its top-left corner, the way a snake there heads, and its run to the next corner. */
  const at = (t: number): { x: number; y: number; dir: Dir; run: number } => {
    t = ((t % perimeter) + perimeter) % perimeter;
    if (t < rw) return { x: m + t, y: m, dir: 1, run: rw - t };
    t -= rw;
    if (t < rh) return { x: w - 1 - m, y: m + t, dir: 2, run: rh - t };
    t -= rh;
    if (t < rw) return { x: w - 1 - m - t, y: h - 1 - m, dir: 3, run: rw - t };
    t -= rw;
    return { x: m, y: h - 1 - m - t, dir: 0, run: rh - t };
  };
  const offset = Math.floor(rng() * perimeter);
  const out: { x: number; y: number; dir: Dir }[] = [];
  for (let i = 0; i < n; i++) {
    const t = offset + Math.round((i * perimeter) / n);
    let spot = at(t);
    if (spot.run < MIN_RUN) spot = at(t + spot.run);
    out.push({ x: spot.x, y: spot.y, dir: spot.dir });
  }
  return out;
}
