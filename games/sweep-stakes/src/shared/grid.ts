// The minefield as data, and the grid arithmetic every part shares. A `Field` holds where the
// mines are, so it lives on the server only: nothing in src/client may be handed one.

/** One round's minefield. Everyone in the round plays their own copy of it. */
export interface Field {
  w: number;
  h: number;
  /** The cells with a mine, in ascending order. */
  mines: number[];
  /** The cell everyone's board is opened from. It has no mine beside it, so an area opens. */
  start: number;
  /**
   * The safe cells outside the opening, in an order they can be opened by logic alone: each is
   * provably safe from what is showing once the opening and the cells before it are open (with
   * the usual spread from cells with no mine beside them). The CPUs play down this list.
   */
  order: number[];
}

const tables = new Map<string, number[][]>();

/** The up to eight cells around each cell of a w × h board. Cached: don't change it. */
export function neighbours(w: number, h: number): number[][] {
  const key = `${w}x${h}`;
  let t = tables.get(key);
  if (t) return t;
  t = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const around: number[] = [];
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if ((dx || dy) && nx >= 0 && nx < w && ny >= 0 && ny < h) around.push(ny * w + nx);
        }
      }
      t.push(around);
    }
  }
  tables.set(key, t);
  return t;
}

/** 1 for each cell with a mine. */
export function mineMask(w: number, h: number, mines: readonly number[]): Uint8Array {
  const mask = new Uint8Array(w * h);
  for (const c of mines) mask[c] = 1;
  return mask;
}

/** How many mines touch each cell (whatever is on the cell itself). */
export function numbers(w: number, h: number, mask: Uint8Array): Uint8Array {
  const near = neighbours(w, h);
  const nums = new Uint8Array(w * h);
  for (let c = 0; c < nums.length; c++) {
    let n = 0;
    for (const o of near[c]) n += mask[o];
    nums[c] = n;
  }
  return nums;
}

/**
 * Open cell `from` and spread: a cell with no mine beside it opens the cells around it, and so
 * on. `blocked(c)` cells (mines, flags, cells already open) are neither opened nor spread through.
 * Returns the cells opened, `from` first; nothing if `from` is blocked.
 */
export function spread(w: number, h: number, nums: Uint8Array, from: number, blocked: (c: number) => boolean): number[] {
  if (blocked(from)) return [];
  const near = neighbours(w, h);
  const seen = new Uint8Array(w * h);
  const out = [from];
  seen[from] = 1;
  for (let i = 0; i < out.length; i++) {
    const c = out[i];
    if (nums[c] !== 0) continue;
    for (const o of near[c]) {
      if (seen[o] || blocked(o)) continue;
      seen[o] = 1;
      out.push(o);
    }
  }
  return out;
}

/** The opening everyone starts with: the cells that open from the field's `start`. */
export function opening(field: Field): number[] {
  const mask = mineMask(field.w, field.h, field.mines);
  return spread(field.w, field.h, numbers(field.w, field.h, mask), field.start, (c) => mask[c] === 1);
}
