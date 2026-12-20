// The solver on positions set up by hand, one per layer of deduction, plus a guess it must
// refuse, and a soundness sweep over random layouts it was never built for.

import { describe, expect, it } from "vitest";
import { mulberry32 } from "@warrick/kit/shared/rng";
import { BOARDS, DENSITY, mineCount } from "../src/shared/constants";
import { mineMask, neighbours, numbers } from "../src/shared/grid";
import { solve, Solver } from "../src/shared/solver";

/** A reveal() over a known layout that fails the test if the solver opens a mine. */
function revealer(w: number, h: number, mines: number[]): (c: number) => number {
  const mask = mineMask(w, h, mines);
  const nums = numbers(w, h, mask);
  return (c) => {
    if (mask[c]) throw new Error(`solver opened mine ${c}`);
    return nums[c];
  };
}

const sorted = (a: number[]): number[] => [...a].sort((x, y) => x - y);

describe("single numbers", () => {
  it("a number with all its mines found clears the rest around it", () => {
    // 3×3, the mine in the top right corner, proved; cell 1 shows 1.
    const s = new Solver(3, 3, 1);
    s.mark(2);
    s.see(1, 1);
    const d = s.deduce();
    expect(d.rule).toBe("single");
    expect(sorted(d.safe)).toEqual([0, 3, 4, 5]);
    expect(d.mines).toEqual([]);
  });

  it("a number with as many covered cells as mines left makes them all mines", () => {
    // 2×2 with three mines: the open corner shows 3.
    const s = new Solver(2, 2, 3);
    s.see(0, 3);
    const d = s.deduce();
    expect(d.rule).toBe("single");
    expect(sorted(d.mines)).toEqual([1, 2, 3]);
    expect(d.safe).toEqual([]);
  });
});

describe("pairs of numbers", () => {
  it("the subset rule: a 1 inside a 1 clears the bigger one's other cells", () => {
    // 4×2, top row covered, bottom row: cells 4 and 5 open. The mine is at 0.
    //   ? ? ? ?
    //   1 1 ? ?
    const s = new Solver(4, 2, 1);
    s.see(4, 1); // covers 0, 1
    s.see(5, 1); // covers 0, 1, 2, 6
    expect(s.single()).toEqual({ safe: [], mines: [] });
    const d = s.deduce();
    expect(d.rule).toBe("pair");
    expect(sorted(d.safe)).toEqual([2, 6]);
  });

  it("1-2-1 along a wall: the 2's surplus marks the mines", () => {
    //   ? ? ?
    //   1 2 1     mines at 0 and 2
    const s = new Solver(3, 2, 2);
    s.see(3, 1);
    s.see(4, 2);
    s.see(5, 1);
    const d = s.deduce();
    expect(d.rule).toBe("pair");
    expect(sorted(d.mines)).toEqual([0, 2]);
    for (const m of d.mines) s.mark(m);
    expect(s.deduce()).toMatchObject({ rule: "single", safe: [1] });
  });
});

describe("the mine count", () => {
  it("clears ground nothing touches when the numbers account for every mine", () => {
    // 4×1, one mine, cell 1 shows 1: the mine is at 0 or 2, so 3 is safe, by count alone.
    const s = new Solver(4, 1, 1);
    s.see(1, 1);
    expect(s.single()).toEqual({ safe: [], mines: [] });
    expect(s.pair()).toEqual({ safe: [], mines: [] });
    expect(s.deduce()).toEqual({ rule: "count", safe: [3], mines: [] });
    // With two mines, one is at 0 or 2 and the other must be 3, but which end stays a guess.
    const t = new Solver(4, 1, 2);
    t.see(1, 1);
    expect(t.deduce()).toEqual({ rule: "count", safe: [], mines: [3] });
    t.mark(3);
    expect(t.deduce()).toEqual({ rule: null, safe: [], mines: [] });
  });

  it("settles a frontier that fits the numbers with one mine or with two", () => {
    // 5×1, cells 1 and 3 open, each showing 1:   ? 1 ? 1 ?
    // Either the middle is the one mine both see (one mine), or both ends are (two mines).
    // No pair of numbers can tell; the total can.
    const one = new Solver(5, 1, 1);
    one.see(1, 1);
    one.see(3, 1);
    expect(one.pair()).toEqual({ safe: [], mines: [] });
    expect(one.deduce()).toEqual({ rule: "count", safe: [0, 4], mines: [2] });
    const two = new Solver(5, 1, 2);
    two.see(1, 1);
    two.see(3, 1);
    expect(two.deduce()).toEqual({ rule: "count", safe: [2], mines: [0, 4] });
    // With ground beyond that nothing touches, a total of 1 still settles it all...
    const wide = new Solver(7, 1, 1);
    wide.see(1, 1);
    wide.see(3, 1);
    const d = wide.deduce();
    expect(d.rule).toBe("count");
    expect(sorted(d.safe)).toEqual([0, 4, 5, 6]);
    // ...but a total of 2 could be the middle plus one out there, or both ends: no deduction.
    const open = new Solver(7, 1, 2);
    open.see(1, 1);
    open.see(3, 1);
    expect(open.deduce().rule).toBe(null);
  });

  it("plays a board through that needs the count to finish", () => {
    // 4×1 with the mine at 2, starting from 1: 1 shows 1 (0 or 2), the count clears 3, which
    // shows 1 and pins the mine at 2, which clears 0.
    const r = solve(4, 1, 1, 1, revealer(4, 1, [2]));
    expect(r.cleared).toBe(true);
    expect(r.order).toEqual([1, 3, 0]);
    expect(r.rules.count).toBeGreaterThan(0);
  });
});

describe("guesses", () => {
  it("reports stuck rather than guess a 50/50", () => {
    // 3×1, one mine at an end, opened in the middle: no way to tell which end.
    const r = solve(3, 1, 1, 1, revealer(3, 1, [0]));
    expect(r.cleared).toBe(false);
    expect(r.order).toEqual([1]);
    expect(r.unknown).toEqual([0, 2]);
  });

  it("reports stuck on a pocket walled off by mines", () => {
    //   a b M . .     Mines at b, M. Cells a and b touch no open cell once the wall is proved,
    //   M M M . .     and one mine is left for the two of them: a true 50/50.
    //   . . . . .
    const r = solve(5, 5, 5, 24, revealer(5, 5, [1, 2, 5, 6, 7]));
    expect(r.cleared).toBe(false);
    expect(r.unknown).toEqual([0, 1]);
  });
});

describe("soundness", () => {
  it("never opens a mine on random layouts, and clears or reports stuck", () => {
    const rng = mulberry32(2024);
    let cleared = 0;
    let stuck = 0;
    let counted = 0;
    for (let i = 0; i < 300; i++) {
      const round = 1 + (i % 3);
      const level = (Object.keys(DENSITY) as (keyof typeof DENSITY)[])[i % 3];
      const { w, h } = BOARDS[round - 1];
      const m = mineCount(round, level);
      // Random mines, none on or beside a random start.
      const start = Math.floor(rng() * w * h);
      const near = neighbours(w, h);
      const banned = new Set([start, ...near[start]]);
      const mines = new Set<number>();
      while (mines.size < m) {
        const c = Math.floor(rng() * w * h);
        if (!banned.has(c)) mines.add(c);
      }
      const list = [...mines];
      const r = solve(w, h, m, start, revealer(w, h, list));
      if (r.cleared) cleared++;
      else stuck++;
      if (r.rules.count) counted++;
      // Everything it opened is safe, each once; what's left unknown is covered and unproved.
      expect(new Set(r.order).size).toBe(r.order.length);
      if (r.cleared) expect(r.order.length).toBe(w * h - m);
      else expect(r.unknown.length).toBeGreaterThan(0);
    }
    // Both outcomes happen, and the count layer is reached, so all of it was exercised.
    expect(cleared).toBeGreaterThan(0);
    expect(stuck).toBeGreaterThan(0);
    expect(counted).toBeGreaterThan(0);
  });

  it("stays sound with no enumeration budget at all", () => {
    const rng = mulberry32(77);
    for (let i = 0; i < 100; i++) {
      const { w, h } = BOARDS[2];
      const m = mineCount(3, "heavy");
      const start = (w * h) >> 1;
      const banned = new Set([start, ...neighbours(w, h)[start]]);
      const mines = new Set<number>();
      while (mines.size < m) {
        const c = Math.floor(rng() * w * h);
        if (!banned.has(c)) mines.add(c);
      }
      expect(() => solve(w, h, m, start, revealer(w, h, [...mines]), 1)).not.toThrow();
    }
  });
});
