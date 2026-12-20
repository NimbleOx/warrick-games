import { mulberry32 } from "@warrick/kit/shared/rng";
import { describe, expect, it } from "vitest";
import { boundsOf, relax, smoothLoop, traceCells, type Loop } from "../src/client/contours";

/** A grid from rows of text: "#" is in the set. */
function grid(rows: string[]): { w: number; h: number; inside: (c: number) => boolean } {
  const w = rows[0].length;
  const h = rows.length;
  return { w, h, inside: (c) => rows[Math.floor(c / w)][c % w] === "#" };
}

/** Twice the signed area of a loop (positive: clockwise on a y-down screen). */
function area2(l: Loop): number {
  let a = 0;
  const n = l.length / 2;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    a += l[i * 2] * l[j * 2 + 1] - l[j * 2] * l[i * 2 + 1];
  }
  return a;
}

/** Every step round a loop, the last back to the first included, is one marching-squares segment. */
function expectClosed(l: Loop): void {
  const n = l.length / 2;
  expect(n).toBeGreaterThanOrEqual(4);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const d = Math.hypot(l[j * 2] - l[i * 2], l[j * 2 + 1] - l[i * 2 + 1]);
    expect([Math.SQRT1_2, 1].some((x) => Math.abs(d - x) < 1e-9)).toBe(true);
  }
}

describe("traceCells", () => {
  it("traces a filled rectangle as one closed loop with the rectangle's bounds", () => {
    const g = grid(["..........", "..........", "...#####..", "...#####..", "...#####..", "...#####..", ".........."]);
    const loops = traceCells(g.w, g.h, g.inside);
    expect(loops).toHaveLength(1);
    expectClosed(loops[0]);
    // Cells x 3–7, y 2–5: the outline runs along their outer sides.
    expect(boundsOf(loops)).toEqual([3, 2, 8, 6]);
    // Anticlockwise on screen, the set on its left.
    expect(area2(loops[0])).toBeLessThan(0);
  });

  it("traces a ring as two loops, the hole the other way round", () => {
    const g = grid([".......", ".#####.", ".#####.", ".##.##.", ".#####.", ".#####.", "......."]);
    const loops = traceCells(g.w, g.h, g.inside);
    expect(loops).toHaveLength(2);
    loops.forEach(expectClosed);
    const signs = loops.map((l) => Math.sign(area2(l))).sort();
    expect(signs).toEqual([-1, 1]);
  });

  it("joins a top-left to bottom-right pair and keeps a top-right to bottom-left pair apart", () => {
    const joined = grid(["....", ".#..", "..#.", "...."]);
    const apart = grid(["....", "..#.", ".#..", "...."]);
    const a = traceCells(joined.w, joined.h, joined.inside);
    const b = traceCells(apart.w, apart.h, apart.inside);
    expect(a).toHaveLength(1);
    expect(b).toHaveLength(2);
    [...a, ...b].forEach(expectClosed);
  });

  it("gives the two sides of a saddle the same lines", () => {
    // A checkerboard square traced as each colour: the crossing points pair up the same way.
    const rows = ["AB", "BA"];
    const pairs = (ch: string) => {
      const loops = traceCells(2, 2, (c) => rows[Math.floor(c / 2)][c % 2] === ch);
      const out = new Set<string>();
      for (const l of loops) {
        const n = l.length / 2;
        for (let i = 0; i < n; i++) {
          const j = (i + 1) % n;
          const p = `${l[i * 2]},${l[i * 2 + 1]}`;
          const q = `${l[j * 2]},${l[j * 2 + 1]}`;
          out.add([p, q].sort().join(" "));
        }
      }
      return out;
    };
    const a = pairs("A");
    const b = pairs("B");
    // The middle square's two lines are in both.
    const middle = ["1,0.5 1.5,1", "0.5,1 1,1.5"];
    const middleB = ["1,0.5 0.5,1", "1,1.5 1.5,1"];
    const inA = middle.every((s) => a.has(s)) || middleB.every((s) => a.has(s));
    expect(inA).toBe(true);
    for (const s of [...middle, ...middleB]) expect(a.has(s)).toBe(b.has(s));
  });

  it("uses every boundary edge exactly once per side when every nation of a random grid is traced", () => {
    const rng = mulberry32(1234);
    const w = 37;
    const h = 23;
    const owner = new Uint8Array(w * h);
    const values = [0, 1, 2, 3, 255];
    for (let c = 0; c < owner.length; c++) owner[c] = values[Math.floor(rng() * values.length)];
    // Some solid patches too, so there are long borders and not only specks.
    for (let y = 4; y < 12; y++) for (let x = 5; x < 15; x++) owner[y * w + x] = 1;

    for (const v of values) {
      const loops = traceCells(w, h, (c) => owner[c] === v);
      loops.forEach(expectClosed);
      const seen = new Map<string, number>();
      for (const l of loops) {
        for (let i = 0; i < l.length; i += 2) {
          const k = `${l[i]},${l[i + 1]}`;
          seen.set(k, (seen.get(k) ?? 0) + 1);
        }
      }
      // What it should be: the midpoint of every cell side with v on one side and not on the other
      // (off the grid counts as not v).
      const want = new Set<string>();
      const val = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h ? -1 : owner[y * w + x]);
      for (let y = -1; y < h; y++) {
        for (let x = -1; x < w; x++) {
          const here = val(x, y) === v;
          if (here !== (val(x + 1, y) === v) && y >= 0) want.add(`${x + 1},${y + 0.5}`);
          if (here !== (val(x, y + 1) === v) && x >= 0) want.add(`${x + 0.5},${y + 1}`);
        }
      }
      expect(seen.size).toBe(want.size);
      for (const [k, n] of seen) {
        expect(want.has(k)).toBe(true);
        expect(n).toBe(1);
      }
    }
  });
});

describe("relax", () => {
  /** A loop's points in the opposite order. */
  const reversed = (l: Loop) => {
    const out: Loop = [];
    for (let i = l.length - 2; i >= 0; i -= 2) out.push(l[i], l[i + 1]);
    return out;
  };

  it("eases a loop the same whichever way round it goes, so two sides of a border agree", () => {
    const g = grid(["..........", ".######...", ".#######..", ".#####....", ".###......", ".........."]);
    const [loop] = traceCells(g.w, g.h, g.inside);
    const a = relax(loop, 4);
    const b = reversed(relax(reversed(loop), 4));
    expect(b).toHaveLength(a.length);
    for (let i = 0; i < a.length; i++) expect(b[i]).toBeCloseTo(a[i], 12);
  });

  it("leaves small loops nearly alone", () => {
    const g = grid(["...", ".#.", "..."]);
    const [loop] = traceCells(g.w, g.h, g.inside);
    expect(relax(loop, 4)).toEqual(loop);
  });
});

describe("smoothLoop", () => {
  it("draws a closed curve from midpoint to midpoint", () => {
    const calls: string[] = [];
    const sink = {
      moveTo: (x: number, y: number) => calls.push(`M ${x} ${y}`),
      quadraticCurveTo: (cx: number, cy: number, x: number, y: number) => calls.push(`Q ${cx} ${cy} ${x} ${y}`),
      closePath: () => calls.push("Z"),
    };
    smoothLoop([0, 0, 2, 0, 2, 2, 0, 2], sink);
    expect(calls).toEqual(["M 0 1", "Q 0 0 1 0", "Q 2 0 2 1", "Q 2 2 1 2", "Q 0 2 0 1", "Z"]);
  });
});
