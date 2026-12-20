/**
 * Smooth outlines for sets of cells, so the map never shows its grid.
 *
 * Marching squares between cell centres: each square has four cells at its corners, cell (x, y)'s
 * centre being (x + 0.5, y + 0.5). Where two corner cells differ (one in the set, one out), the
 * outline crosses the side between them at its midpoint, which lies on the boundary between the
 * two cells. Segments are directed (the set on their left, going anticlockwise round it on a y-down
 * screen), so each crossing point is where exactly one segment starts and one ends, and they link
 * into closed loops without searching.
 *
 * A square with its set cells on one diagonal (a saddle) could go either way. Each diagonal is
 * settled one fixed way: top-left with bottom-right joins through the middle; top-right with
 * bottom-left stays apart. The other diagonal's cells, traced as their own set, then get the very
 * same two lines, so two nations that share a square agree on where their border runs.
 *
 * A loop is drawn as a closed quadratic B-spline through the midpoints of its points: the same
 * points in the opposite order give the same curve, so a shared border is one curve for both.
 */

/** A closed loop of points, flat: [x0, y0, x1, y1, …], in cells (the map's own units). */
export type Loop = number[];

/** What `smoothLoop` draws with: a Path2D or a canvas context. */
export interface PathSink {
  moveTo(x: number, y: number): void;
  quadraticCurveTo(cx: number, cy: number, x: number, y: number): void;
  closePath(): void;
}

// The four sides of a square, clockwise from the top: T (top-left to top-right), R, B, L.
const T = 0;
const R = 1;
const B = 2;
const L = 3;

/**
 * Trace the cells for which `inside(cell)` is true (a cell is y * w + x) into closed loops.
 * Cells off the grid count as outside. Holes come out as loops of their own, the other way round,
 * so fill the result with the even-odd rule.
 */
export function traceCells(w: number, h: number, inside: (cell: number) => boolean): Loop[] {
  // Every crossing point is the midpoint of the side between two neighbouring cells. Its key:
  // for the side between (x, y) and (x + 1, y), ((y + 1) * (w + 1) + (x + 1)) * 2; for the one
  // between (x, y) and (x, y + 1), the same of (x, y) plus 1. x and y run from −1, so the map's
  // edge is covered.
  const stride = w + 1;
  const keys = (h + 2) * stride * 2;
  const next = new Int32Array(keys).fill(-1);
  const starts: number[] = [];
  const hKey = (x: number, y: number) => ((y + 1) * stride + (x + 1)) * 2;
  const vKey = (x: number, y: number) => ((y + 1) * stride + (x + 1)) * 2 + 1;
  const at = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && inside(y * w + x);

  // One row of "inside" flags for the row above and the row below, padded by a cell each side.
  let above = new Uint8Array(w + 2);
  let below = new Uint8Array(w + 2);
  const side = [0, 0, 0, 0];
  const link = (a: number, b: number) => {
    next[side[a]] = side[b];
    starts.push(side[a]);
  };

  for (let sy = -1; sy < h; sy++) {
    // Square row sy has cell rows sy (above) and sy + 1 (below).
    if (sy === -1) for (let x = -1; x <= w; x++) above[x + 1] = at(x, sy) ? 1 : 0;
    for (let x = -1; x <= w; x++) below[x + 1] = at(x, sy + 1) ? 1 : 0;
    for (let sx = -1; sx < w; sx++) {
      const tl = above[sx + 1];
      const tr = above[sx + 2];
      const br = below[sx + 2];
      const bl = below[sx + 1];
      const n = tl + tr + br + bl;
      if (n === 0 || n === 4) continue;
      side[T] = hKey(sx, sy);
      side[R] = vKey(sx + 1, sy);
      side[B] = hKey(sx, sy + 1);
      side[L] = vKey(sx, sy);
      // Going clockwise along each side: in → out is where the outline leaves the square, out → in
      // where it comes in.
      if (n === 2 && tl === br) {
        if (tl) {
          // Top-left and bottom-right: joined, cutting off the other two corners.
          link(R, T);
          link(L, B);
        } else {
          // Top-right and bottom-left: kept apart, each cut off on its own.
          link(T, R);
          link(B, L);
        }
        continue;
      }
      let entry = -1;
      let exit = -1;
      const c = [tl, tr, br, bl];
      for (let s = 0; s < 4; s++) {
        const a = c[s];
        const b = c[(s + 1) & 3];
        if (a && !b) exit = s;
        else if (!a && b) entry = s;
      }
      link(entry, exit);
    }
    const t = above;
    above = below;
    below = t;
  }

  const loops: Loop[] = [];
  const used = new Uint8Array(keys);
  for (const start of starts) {
    if (used[start]) continue;
    const loop: Loop = [];
    let k = start;
    while (k >= 0 && !used[k]) {
      used[k] = 1;
      pointOf(k, stride, loop);
      k = next[k];
    }
    loops.push(loop);
  }
  return loops;
}

/** Append the crossing point for a key to a loop. */
function pointOf(k: number, stride: number, out: number[]): void {
  const v = k & 1;
  const i = k >> 1;
  const x = (i % stride) - 1;
  const y = Math.floor(i / stride) - 1;
  if (v) out.push(x + 0.5, y + 1);
  else out.push(x + 1, y + 0.5);
}

/**
 * Draw a loop as a closed quadratic B-spline: from the midpoint of its last and first points,
 * a curve to each next midpoint with the point between them as the control.
 */
export function smoothLoop(loop: Loop, out: PathSink): void {
  const n = loop.length >> 1;
  if (n < 2) return;
  out.moveTo((loop[(n - 1) * 2] + loop[0]) / 2, (loop[(n - 1) * 2 + 1] + loop[1]) / 2);
  for (let i = 0; i < n; i++) {
    const x = loop[i * 2];
    const y = loop[i * 2 + 1];
    const j = ((i + 1) % n) * 2;
    out.quadraticCurveTo(x, y, (x + loop[j]) / 2, (y + loop[j + 1]) / 2);
  }
  out.closePath();
}

/**
 * Ease a loop's corners: each pass moves every point to a quarter of each neighbour and half of
 * itself. Marching squares leave long runs of 45° and square steps; a few passes round them into
 * curves. The weights are the same both ways round, so a border traced from either side (in
 * opposite orders) eases the same and the two curves still agree, but for a few points next to
 * where three meet. Small loops get fewer passes, so a lone cell doesn't shrink away.
 */
export function relax(loop: Loop, passes: number): Loop {
  const n = loop.length >> 1;
  passes = Math.min(passes, Math.floor(n / 6));
  let a = loop;
  for (let k = 0; k < passes; k++) {
    const b: Loop = new Array<number>(a.length);
    for (let i = 0; i < n; i++) {
      const p = ((i + n - 1) % n) * 2;
      const q = ((i + 1) % n) * 2;
      b[i * 2] = (a[p] + 2 * a[i * 2] + a[q]) / 4;
      b[i * 2 + 1] = (a[p + 1] + 2 * a[i * 2 + 1] + a[q + 1]) / 4;
    }
    a = b;
  }
  return a;
}

/** How many easing passes `smoothLoops` gives a loop by default. */
export const RELAX_PASSES = 4;

/** Draw smooth loops (each eased by `relax`) into a Path2D or a context, to fill with the even-odd rule. */
export function smoothLoops(loops: Loop[], out: PathSink, passes = RELAX_PASSES): void {
  for (const l of loops) smoothLoop(passes ? relax(l, passes) : l, out);
}

/** The bounds of some loops: [minX, minY, maxX, maxY], or null for none. */
export function boundsOf(loops: Loop[]): [number, number, number, number] | null {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const l of loops) {
    for (let i = 0; i < l.length; i += 2) {
      if (l[i] < x0) x0 = l[i];
      if (l[i] > x1) x1 = l[i];
      if (l[i + 1] < y0) y0 = l[i + 1];
      if (l[i + 1] > y1) y1 = l[i + 1];
    }
  }
  return x0 === Infinity ? null : [x0, y0, x1, y1];
}
