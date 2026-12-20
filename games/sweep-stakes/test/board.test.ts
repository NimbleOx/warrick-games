import { describe, expect, it } from "vitest";
import { Board, layout } from "../src/shared/board";
import { art } from "./fields";

/** Board rows as strings, to compare with a drawing. */
const rows = (b: Board) => b.encode().match(new RegExp(`.{${b.w}}`, "g"))!;

// 5 × 4: the opening from the top left is the 2 × 2 of zeros and the numbers around it.
//   0 0 1 . .
//   0 0 1 * .
//   1 1 1 . .
//   * . . . .
const CORNER = `
S....
...*.
.....
*....`;

// Two mines in row 1, the bottom three rows open from the start. (2,1) is a 2 touching both.
const PAIR = `
.....
.*.*.
.....
.....
....S`;

describe("the opening", () => {
  it("starts every board with the same cells open", () => {
    const b = new Board(layout(art(CORNER)));
    expect(rows(b)).toEqual(["001..", "001..", "111..", "....."]);
    expect(b.cl).toBe(9);
    expect(b.safe).toBe(18);
    expect(b.fl).toBe(0);
  });
});

describe("opening spreads", () => {
  it("opens a zero's region and stops at numbers", () => {
    const b = new Board(layout(art(CORNER)));
    const dig = b.open(19)!;
    expect(rows(b)).toEqual(["001..", "001..", "11111", ".1000"]);
    expect(new Set(dig.opened)).toEqual(new Set([19, 18, 17, 16, 13, 14]));
    expect(dig.boom).toEqual([]);
    expect(dig.fresh).toBe(6);
    expect(b.cl).toBe(15);
  });

  it("opens a number on its own", () => {
    const b = new Board(layout(art(CORNER)));
    expect(b.open(3)!.opened).toEqual([3]);
    expect(rows(b)[0]).toBe("0011.");
  });

  it("doesn't spread through a flag", () => {
    const b = new Board(layout(art(CORNER)));
    expect(b.flag(17, true)).toBe(true);
    b.open(19);
    expect(rows(b)).toEqual(["001..", "001..", "11111", "..f00"]);
  });

  it("spreads through rubble, which reopens without counting as new", () => {
    const b = new Board(layout(art(CORNER)));
    b.open(19);
    const caved = b.cave(18, 3);
    expect(new Set(caved)).toEqual(new Set([12, 13, 14, 17, 18, 19]));
    expect(rows(b)).toEqual(["001..", "001..", "11rrr", ".1rrr"]);
    expect(b.cl).toBe(9);
    const dig = b.open(19)!;
    expect(rows(b)).toEqual(["001..", "001..", "11111", ".1000"]);
    expect(dig.fresh).toBe(0);
    expect(b.cl).toBe(15);
  });

  it("marks a mine it digs", () => {
    const b = new Board(layout(art(CORNER)));
    const dig = b.open(8)!;
    expect(dig).toEqual({ opened: [], boom: [8], fresh: 0 });
    expect(b.cells[8]).toBe("x");
    expect(b.cl).toBe(9);
  });

  it("refuses open cells, flags, marked mines and cells off the board", () => {
    const b = new Board(layout(art(CORNER)));
    b.flag(4, true);
    b.open(8);
    for (const c of [0, 2, 4, 8, -1, 20, 1.5, NaN]) expect(b.open(c)).toBeNull();
  });
});

describe("flags", () => {
  it("go on covered cells and come off, and the count follows", () => {
    const b = new Board(layout(art(CORNER)));
    expect(b.flag(4, true)).toBe(true);
    expect(b.flag(4, true)).toBe(true);
    expect(b.fl).toBe(1);
    expect(b.flag(4, false)).toBe(true);
    expect(b.fl).toBe(0);
    expect(b.cells[4]).toBe(".");
  });

  it("can't go on open cells, rubble or marked mines", () => {
    const b = new Board(layout(art(CORNER)));
    b.open(8);
    b.open(19);
    b.cave(18, 3);
    expect(b.flag(0, true)).toBe(false);
    expect(b.flag(8, true)).toBe(false);
    expect(b.flag(19, true)).toBe(false);
    expect(b.flag(99, true)).toBe(false);
    expect(b.fl).toBe(0);
  });

  it("are taken by the magpie", () => {
    const b = new Board(layout(art(CORNER)));
    b.flag(3, true);
    b.flag(4, true);
    expect(b.takeFlags([3, 9, 0])).toEqual([3]);
    expect(b.fl).toBe(1);
    expect(b.flags()).toEqual([4]);
  });
});

describe("satisfied numbers (chords)", () => {
  it("open the rest around a number whose flags add up to it", () => {
    const b = new Board(layout(art(CORNER)));
    b.flag(8, true);
    const dig = b.chord(7)!;
    expect(new Set(dig.opened)).toEqual(new Set([3, 13]));
    expect(dig.boom).toEqual([]);
    expect(dig.fresh).toBe(2);
  });

  it("are refused when the flags don't add up", () => {
    const b = new Board(layout(art(CORNER)));
    expect(b.chord(7)).toBeNull();
    b.flag(8, true);
    b.flag(3, true);
    expect(b.chord(7)).toBeNull();
  });

  it("are refused on a zero, a covered cell, or off the board", () => {
    const b = new Board(layout(art(CORNER)));
    for (const c of [0, 3, -1, 20]) expect(b.chord(c)).toBeNull();
  });

  it("count a marked mine as a flag", () => {
    const b = new Board(layout(art(CORNER)));
    b.open(8);
    expect(new Set(b.chord(7)!.opened)).toEqual(new Set([3, 13]));
  });

  it("dig rubble around them too", () => {
    const b = new Board(layout(art(CORNER)));
    b.open(19);
    b.cave(18, 3);
    b.flag(8, true);
    const dig = b.chord(7)!;
    expect(dig.opened).toContain(13);
    expect(dig.fresh).toBe(1); // only cell 3 is new; 13 was open before the cave-in
  });

  it("on a wrongly flagged number hit every mine and still open the safe cells", () => {
    const b = new Board(layout(art(PAIR)));
    expect(rows(b)).toEqual([".....", ".....", "11211", "00000", "00000"]);
    b.open(7);
    expect(b.cells[7]).toBe("2");
    b.flag(1, true);
    b.flag(3, true);
    const dig = b.chord(7)!;
    expect(dig.boom.sort()).toEqual([6, 8]);
    expect(dig.opened).toEqual([2]);
    expect(rows(b)).toEqual([".f2f.", ".x2x.", "11211", "00000", "00000"]);
  });

  it("with nothing left to dig are legal but dig nothing", () => {
    const b = new Board(layout(art(CORNER)));
    b.flag(8, true);
    b.chord(7);
    expect(b.chord(7)).toEqual({ opened: [], boom: [], fresh: 0 });
  });
});

describe("clearing", () => {
  it("is done when every safe cell is open", () => {
    const f = art(CORNER);
    const b = new Board(layout(f));
    for (const c of f.order) if (!b.done) b.open(c);
    expect(b.done).toBe(true);
    expect(b.cl).toBe(b.safe);
    expect(b.encode().replace(/[0-8]/g, "")).toBe("..");
  });
});
