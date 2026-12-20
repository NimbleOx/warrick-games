// The generator's promise: every field can be cleared by logic alone, following its `order`.
// This checks that without trusting the solver that made the order: it replays the order with
// grid.ts alone, and proves each cell safe with its own brute-force search.

import { describe, expect, it } from "vitest";
import { BOARDS, DENSITY, mineCount } from "../src/shared/constants";
import { generate, generateWith, type GenStats } from "../src/shared/gen";
import { type Field, mineMask, neighbours, numbers, opening, spread } from "../src/shared/grid";

const LEVELS = Object.keys(DENSITY) as (keyof typeof DENSITY)[];
/** Every board and density: [round, density, w, h, mines]. */
const COMBOS = BOARDS.flatMap((b, i) => LEVELS.map((d) => [i + 1, d, b.w, b.h, mineCount(i + 1, d)] as const));

/**
 * Whether `target` is provably safe from what's showing: no placement of the board's mines fits
 * every open number and the total with a mine on `target`. A plain exhaustive search, written
 * apart from solver.ts so it doesn't share its mistakes. It searches the covered cells touching
 * an open number (and `target`); the rest of the covered cells only matter through how many
 * mines they could hold. Throws if the search runs past `limit` nodes, so a slow case can't pass
 * by giving up.
 */
function provablySafe(
  w: number,
  h: number,
  total: number,
  shown: Int8Array, // -1 covered, else the number showing
  target: number,
  limit = 5_000_000,
): boolean {
  const near = neighbours(w, h);
  const isVar = new Uint8Array(w * h);
  // Search order: outward from the target through shared numbers, so its own part comes first.
  const vars: number[] = [target];
  isVar[target] = 1;
  for (let i = 0; i < vars.length; i++) {
    for (const o of near[vars[i]]) {
      if (shown[o] < 0) continue;
      for (const v of near[o]) {
        if (shown[v] < 0 && !isVar[v]) {
          isVar[v] = 1;
          vars.push(v);
        }
      }
    }
  }
  for (let c = 0; c < w * h; c++) {
    if (shown[c] < 0 && !isVar[c] && near[c].some((o) => shown[o] >= 0)) {
      isVar[c] = 1;
      vars.push(c);
    }
  }
  let inland = 0;
  for (let c = 0; c < w * h; c++) if (shown[c] < 0 && !isVar[c]) inland++;

  const mine = new Int8Array(w * h).fill(-1); // -1 unassigned
  // A number is broken once its assigned mines pass it, or its unassigned cells can't reach it.
  const broken = (o: number): boolean => {
    let got = 0;
    let open = 0;
    for (const v of near[o]) {
      if (shown[v] >= 0) continue;
      if (isVar[v] && mine[v] === -1) open++;
      else if (mine[v] === 1) got++;
    }
    return got > shown[o] || got + open < shown[o];
  };
  let nodes = 0;
  const search = (i: number, used: number): boolean => {
    if (++nodes > limit) throw new Error("brute-force check ran past its limit");
    if (used > total) return false;
    if (total - used - inland > vars.length - i) return false;
    if (i === vars.length) return total - used <= inland;
    const v = vars[i];
    for (const val of i === 0 ? [1] : [0, 1]) {
      mine[v] = val;
      let fits = true;
      for (const o of near[v]) if (shown[o] >= 0 && broken(o)) fits = false;
      if (fits && search(i + 1, used + val)) {
        mine[v] = -1;
        return true;
      }
    }
    mine[v] = -1;
    return false;
  };
  return !search(0, 0);
}

/** Replay a field from its opening down its order, using grid.ts only. */
function replay(f: Field, check: (shown: Int8Array, c: number) => void): Int8Array {
  const { w, h } = f;
  const mask = mineMask(w, h, f.mines);
  const nums = numbers(w, h, mask);
  const shown = new Int8Array(w * h).fill(-1);
  const show = (cells: number[]): void => {
    for (const c of cells) shown[c] = nums[c];
  };
  show(opening(f));
  for (const c of f.order) {
    expect(mask[c], `order cell ${c} is a mine`).toBe(0);
    if (shown[c] >= 0) continue; // already opened by an earlier spread
    check(shown, c);
    show(spread(w, h, nums, c, (o) => shown[o] >= 0 || mask[o] === 1));
  }
  return shown;
}

describe("field shape", () => {
  it.each(COMBOS)("round %i %s: %i×%i with %i mines", (_r, _d, w, h, mines) => {
    for (let seed = 1; seed <= 20; seed++) {
      const f = generate(w, h, mines, seed);
      expect(f.w).toBe(w);
      expect(f.h).toBe(h);
      expect(f.mines.length).toBe(mines);
      for (let i = 1; i < f.mines.length; i++) expect(f.mines[i]).toBeGreaterThan(f.mines[i - 1]);
      for (const c of f.mines) expect(c >= 0 && c < w * h).toBe(true);
      const mask = mineMask(w, h, f.mines);
      expect(mask[f.start]).toBe(0);
      for (const o of neighbours(w, h)[f.start]) expect(mask[o]).toBe(0);
      // Not on the edge, and away from the corners.
      const x = f.start % w;
      const y = Math.floor(f.start / w);
      expect(x >= 1 && x <= w - 2 && y >= 1 && y <= h - 2).toBe(true);
      // The order is the safe cells outside the opening, each once.
      const open = new Set(opening(f));
      expect(new Set(f.order).size).toBe(f.order.length);
      for (const c of f.order) expect(open.has(c)).toBe(false);
      expect(open.size + f.order.length).toBe(w * h - mines);
    }
  });

  it("is the same field for the same arguments, and a different one for another seed", () => {
    const [, , w, h, mines] = COMBOS[4];
    expect(generate(w, h, mines, 42)).toEqual(generate(w, h, mines, 42));
    const seen = new Set<string>();
    for (let seed = 0; seed < 30; seed++) seen.add(generate(w, h, mines, seed).mines.join());
    expect(seen.size).toBe(30);
  });

  it("opens a decent area, but not most of the board", () => {
    for (const [, , w, h, mines] of COMBOS) {
      for (let seed = 100; seed < 130; seed++) {
        const size = opening(generate(w, h, mines, seed)).length;
        expect(size).toBeGreaterThanOrEqual(9);
        expect(size).toBeLessThanOrEqual(Math.round((w * h - mines) * 0.3));
      }
    }
  });

  it("refuses a board with no room for the start", () => {
    expect(() => generate(3, 3, 1, 1)).toThrow();
  });
});

describe("no forced guesses", () => {
  it("the brute-force check itself spots a guess and a sure thing", () => {
    // 3×1, one mine, the middle open showing 1: either end could be the mine.
    const shown = new Int8Array([-1, 1, -1]);
    expect(provablySafe(3, 1, 1, shown, 0)).toBe(false);
    expect(provablySafe(3, 1, 1, shown, 2)).toBe(false);
    // 4×1, one mine, cell 1 showing 1: the mine is beside it, so the far end is safe by count.
    const counted = new Int8Array([-1, 1, -1, -1]);
    expect(provablySafe(4, 1, 1, counted, 3)).toBe(true);
    expect(provablySafe(4, 1, 2, counted, 3)).toBe(false);
  });

  it("the brute-force check isn't vacuous: at the opening, some safe cells are still guesses", () => {
    const [, , w, h, mines] = COMBOS[1];
    const f = generate(w, h, mines, 7);
    const mask = mineMask(w, h, f.mines);
    const nums = numbers(w, h, mask);
    const shown = new Int8Array(w * h).fill(-1);
    for (const c of opening(f)) shown[c] = nums[c];
    const guesses = f.order.filter((c) => !provablySafe(w, h, mines, shown, c));
    expect(guesses.length).toBeGreaterThan(0);
    // And the first cell of the order isn't one of them.
    expect(guesses).not.toContain(f.order[0]);
  });

  // Exhaustive search on the frontier is affordable on every board these sizes.
  it.each(COMBOS)("round %i %s: every cell in order is provably safe when opened", (r, _d, w, h, mines) => {
    const seeds = [40, 30, 25][r - 1];
    for (let seed = 500; seed < 500 + seeds; seed++) {
      const f = generate(w, h, mines, seed);
      const shown = replay(f, (s, c) => {
        expect(provablySafe(w, h, mines, s, c), `seed ${seed}: cell ${c} was a guess`).toBe(true);
      });
      const mask = mineMask(w, h, f.mines);
      for (let c = 0; c < w * h; c++) expect(shown[c] >= 0).toBe(mask[c] === 0);
    }
  });

  it.each(COMBOS)("round %i %s: following the order clears the board", (_r, _d, w, h, mines) => {
    for (let seed = 900; seed < 940; seed++) {
      const f = generate(w, h, mines, seed);
      const shown = replay(f, () => {});
      const mask = mineMask(w, h, f.mines);
      for (let c = 0; c < w * h; c++) expect(shown[c] >= 0).toBe(mask[c] === 0);
    }
  });
});

describe("cost", () => {
  it("lays 50 of the biggest, densest fields quickly", () => {
    const [, , w, h, mines] = COMBOS[COMBOS.length - 1];
    const stats: GenStats = { layouts: 0, repairs: 0, roomy: 0 };
    const t0 = performance.now();
    for (let seed = 0; seed < 50; seed++) generateWith(w, h, mines, seed, stats);
    // Measured at about 2.5 ms a field; this only catches something going badly wrong.
    expect(performance.now() - t0).toBeLessThan(3000);
    expect(stats.layouts).toBeLessThan(50 * 5);
  });
});
