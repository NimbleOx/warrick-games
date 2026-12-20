import { mulberry32 } from "@warrick/kit/shared/rng";
import { describe, expect, it } from "vitest";
import { CPU_STYLES, cpuBlunder, cpuDelay, cpuForm, cpuPace, obviousSafe } from "../src/shared/ai";
import { Board, layout } from "../src/shared/board";
import { BOARDS, mineCount } from "../src/shared/constants";
import { generate } from "../src/shared/gen";
import type { CpuLevel } from "../src/shared/protocol";
import { median, playRound } from "./sim";

const LEVELS: CpuLevel[] = ["easy", "normal", "hard"];

describe("CPU times", () => {
  it("are positive and within sane bounds, and slower for lower levels on average", () => {
    const means: number[] = [];
    for (const level of LEVELS) {
      const rng = mulberry32(99);
      let sum = 0;
      for (let i = 0; i < 4000; i++) {
        const pace = cpuPace(level, rng);
        expect(pace).toBeGreaterThan(0);
        const form = cpuForm(level, rng);
        expect(form).toBeGreaterThanOrEqual(Math.exp(-CPU_STYLES[level].form));
        expect(form).toBeLessThanOrEqual(Math.exp(CPU_STYLES[level].form));
        const ms = cpuDelay(level, rng, form, { dist: i % 9, size: 234, hard: i % 10 === 0, fogged: i % 25 === 0 });
        expect(ms).toBeGreaterThan(50);
        expect(ms).toBeLessThan(120_000);
        sum += ms;
      }
      means.push(sum / 4000);
    }
    // easy, normal, hard
    expect(means[0]).toBeGreaterThan(means[1]);
    expect(means[1]).toBeGreaterThan(means[2]);
  });

  it("a form of 1 when its two draws agree, so a pinned rng of 0 keeps a CPU's plain pace", () => {
    for (const level of LEVELS) expect(cpuForm(level, () => 0)).toBe(1);
  });
});

describe("CPU slips", () => {
  it("are rarer the higher the level, and likelier on a move that takes thought", () => {
    expect(cpuBlunder("easy")).toBeGreaterThan(cpuBlunder("normal"));
    expect(cpuBlunder("normal")).toBeGreaterThan(cpuBlunder("hard"));
    expect(cpuBlunder("easy", true)).toBeGreaterThan(cpuBlunder("normal", true));
    expect(cpuBlunder("normal", true)).toBeGreaterThan(cpuBlunder("hard", true));
    for (const level of LEVELS) {
      expect(cpuBlunder(level)).toBeGreaterThan(0);
      expect(cpuBlunder(level, true)).toBeGreaterThanOrEqual(cpuBlunder(level));
      expect(cpuBlunder(level, true)).toBeLessThan(0.25);
    }
  });
});

describe("obviousSafe", () => {
  it("only ever names safe cells, all the way down a field's order", () => {
    for (let seed = 1; seed <= 12; seed++) {
      const { w, h } = BOARDS[seed % 3];
      const field = generate(w, h, mineCount((seed % 3) + 1, "normal"), seed);
      const board = new Board(layout(field));
      for (const c of field.order) {
        for (const o of obviousSafe(board.cells, w, h)) expect(board.isMine(o)).toBe(false);
        board.open(c);
      }
      expect(board.done).toBe(true);
    }
  });

  it("sees a mine through a number with just as many covered cells around it", () => {
    // 3 × 3:  1 . .
    //         1 1 1
    //         . . .
    // The top-left 1's only covered neighbour is cell 1, so that's a mine; it is the middle 1's
    // mine too, so the rest around the middle (2, 6, 7, 8) are safe.
    const cells = ["1", ".", ".", "1", "1", "1", ".", ".", "."];
    expect(obviousSafe(cells, 3, 3).sort((a, b) => a - b)).toEqual([2, 6, 7, 8]);
  });
});

describe("CPU levels over pinned rounds", () => {
  it("clear the first board alone fastest on hard, then normal, then easy", () => {
    const at = (level: CpuLevel) =>
      median(
        Array.from({ length: 30 }, (_, g) => {
          const run = playRound({ round: 1, levels: [level], mines: "normal", aim: "random", seed: 4242 + g });
          return run.seats[0].at ?? Infinity;
        }),
      );
    const [easy, normal, hard] = LEVELS.map(at);
    // Measured on these seeds with margin to spare; the sim's medians are 77, 47 and 35 s.
    expect(hard).toBeLessThan(normal * 0.9);
    expect(normal).toBeLessThan(easy * 0.85);
    expect(hard).toBeGreaterThan(15_000);
    expect(easy).toBeLessThan(180_000);
  });
});
