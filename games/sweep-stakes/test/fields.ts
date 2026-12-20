import { mulberry32 } from "@warrick/kit/shared/rng";
import { mineMask, neighbours, numbers, spread, type Field } from "../src/shared/grid";

// Fields for the board and round tests, made here rather than by gen.ts, so those tests stand on
// their own and every cell is known: ASCII art for hand-drawn boards, and a small seeded maker
// (with a simple solver for the `order`) for whole rounds of CPUs.

/**
 * A field from ASCII art: one line per row, "*" a mine, "S" the start, anything else safe.
 * Without an "S", the start is the first cell with no mine beside it. The order is a logical
 * one if the simple solver finds one, otherwise the remaining safe cells in ascending order.
 */
export function art(drawing: string): Field {
  const rows = drawing
    .trim()
    .split("\n")
    .map((r) => r.trim());
  const w = rows[0].length;
  const h = rows.length;
  const mines: number[] = [];
  let start = -1;
  rows.forEach((row, y) => {
    if (row.length !== w) throw new Error(`row ${y} is ${row.length} wide, not ${w}`);
    for (let x = 0; x < w; x++) {
      if (row[x] === "*") mines.push(y * w + x);
      if (row[x] === "S") start = y * w + x;
    }
  });
  const nums = numbers(w, h, mineMask(w, h, mines));
  const mask = mineMask(w, h, mines);
  if (start < 0) start = nums.findIndex((n, c) => n === 0 && !mask[c]);
  if (start < 0 || mask[start] || nums[start]) throw new Error("no cell to start from");
  const order = solveOrder(w, h, mines, start) ?? plainOrder(w, h, mines, start);
  return { w, h, mines, start, order };
}

/** The safe cells outside the opening, in ascending order: for boards where the order doesn't matter. */
function plainOrder(w: number, h: number, mines: number[], start: number): number[] {
  const mask = mineMask(w, h, mines);
  const open = new Set(spread(w, h, numbers(w, h, mask), start, (c) => mask[c] === 1));
  const out: number[] = [];
  for (let c = 0; c < w * h; c++) if (!mask[c] && !open.has(c)) out.push(c);
  return out;
}

/**
 * A logical order for a field, by the two simple rules (a number's mines all found means the rest
 * are safe; its covered cells all needed means they're mines) and the subset rule between two
 * numbers. Null if they get stuck before the board is clear.
 */
export function solveOrder(w: number, h: number, mines: readonly number[], start: number): number[] | null {
  const mask = mineMask(w, h, mines);
  const nums = numbers(w, h, mask);
  const near = neighbours(w, h);
  const open = new Uint8Array(w * h);
  const mine = new Uint8Array(w * h);
  const order: number[] = [];
  const dig = (c: number, record: boolean) => {
    for (const o of spread(w, h, nums, c, (x) => open[x] === 1 || mask[x] === 1)) {
      open[o] = 1;
      if (record) order.push(o);
    }
  };
  dig(start, false);
  const safe = w * h - mines.length;
  const unknown = (c: number) => near[c].filter((o) => !open[o] && !mine[o]);
  const need = (c: number) => nums[c] - near[c].filter((o) => mine[o]).length;
  for (let progress = true; progress;) {
    progress = false;
    const frontier: number[] = [];
    for (let c = 0; c < w * h; c++) if (open[c] && nums[c] && unknown(c).length) frontier.push(c);
    for (const c of frontier) {
      const u = unknown(c);
      if (!u.length) continue;
      if (need(c) === 0) {
        for (const o of u) if (!open[o]) dig(o, true);
        progress = true;
      } else if (need(c) === u.length) {
        for (const o of u) mine[o] = 1;
        progress = true;
      }
    }
    if (progress) continue;
    for (const a of frontier) {
      const ua = unknown(a);
      for (const b of frontier) {
        if (a === b) continue;
        const ub = unknown(b);
        if (!ua.every((o) => ub.includes(o))) continue;
        const rest = ub.filter((o) => !ua.includes(o));
        if (!rest.length) continue;
        const left = need(b) - need(a);
        if (left === 0) {
          for (const o of rest) if (!open[o]) dig(o, true);
        } else if (left === rest.length) {
          for (const o of rest) mine[o] = 1;
        } else {
          continue;
        }
        progress = true;
        break;
      }
      if (progress) break;
    }
  }
  return countOpen(open) === safe ? order : null;
}

function countOpen(open: Uint8Array): number {
  let n = 0;
  for (const v of open) n += v;
  return n;
}

/** A random field the simple solver can clear, from a seed: the same seed gives the same field. */
export function randomField(w: number, h: number, count: number, seed: number): Field {
  const rng = mulberry32(seed);
  for (let tries = 0; tries < 5000; tries++) {
    const sx = 1 + Math.floor(rng() * (w - 2));
    const sy = 1 + Math.floor(rng() * (h - 2));
    const start = sy * w + sx;
    const keep = new Set([start, ...neighbours(w, h)[start]]);
    const cells: number[] = [];
    for (let c = 0; c < w * h; c++) if (!keep.has(c)) cells.push(c);
    for (let i = cells.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [cells[i], cells[j]] = [cells[j], cells[i]];
    }
    const mines = cells.slice(0, count).sort((a, b) => a - b);
    const order = solveOrder(w, h, mines, start);
    if (order) return { w, h, mines, start, order };
  }
  throw new Error("no solvable field found");
}

/** An rng that gives these values in turn, then `rest` for ever: to steer a round's choices in a test. */
export function scripted(values: readonly number[], rest = 0): () => number {
  let i = 0;
  return () => (i < values.length ? values[i++] : rest);
}
