import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { describe, expect, it } from "vitest";
import {
  LEVELS,
  newBudget,
  newGolfer,
  ROOM_BUDGET,
  think,
  WAY_CELL,
  wayAt,
  wayField,
  type Golfer,
  type Putt,
} from "../src/shared/ai";
import { CUP_RADIUS, STEPS_PER_ROOM_TICK } from "../src/shared/constants";
import { COURSE, holeAt } from "../src/shared/course";
import type { Hole } from "../src/shared/hole";
import {
  canPutt,
  cloneWorld,
  FIN_HOLED,
  holeScore,
  isMoving,
  isOver,
  newWorld,
  putt,
  ST_HOLED,
  stepWorld,
  type World,
} from "../src/shared/sim";
import { started } from "./helpers";

// The CPU golfers. Everything here runs on pinned seeds; the course is looped over generically, so
// a new hole is tested without a change here.

const holes = (): Hole[] => COURSE.holes.map((_, i) => holeAt(i));

/** Play a hole as the room does: each room tick every golfer thinks on one fresh budget, then 3 steps. */
function play(
  hole: Hole,
  levels: CpuLevel[],
  seed: number,
  opts: { budget?: number; bump?: boolean; onPutt?: (slot: number, p: Putt, w: World) => void } = {},
): { world: World; golfers: Golfer[] } {
  const w = newWorld(
    hole,
    levels.map((_, i) => i),
    { bump: opts.bump ?? true, record: false },
  );
  const golfers = levels.map((l, i) => newGolfer(l, seed * 1000 + i));
  const budget = newBudget();
  let turn = 0;
  while (!isOver(w) && w.tick < w.end + 600) {
    budget.left = opts.budget ?? ROOM_BUDGET;
    turn = (turn + 1) % levels.length;
    for (let k = 0; k < levels.length; k++) {
      const i = (turn + k) % levels.length;
      const p = think(golfers[i], w, i, budget);
      if (p) {
        opts.onPutt?.(i, p, w);
        expect(putt(w, i, p.angle, p.power)).toBe(true);
      }
    }
    for (let s = 0; s < STEPS_PER_ROOM_TICK; s++) stepWorld(w);
  }
  return { world: w, golfers };
}

/** A world's state as plain numbers, to compare. */
const snap = (w: World): string =>
  JSON.stringify({ tick: w.tick, go: w.go, end: w.end, bump: w.bump, balls: w.balls, events: w.events });

describe("think", () => {
  it("never changes the world it's given", () => {
    for (const hole of holes()) {
      const w = started(hole, [0, 1, 2]);
      const g = newGolfer("hard", 7);
      const budget = newBudget();
      for (let t = 0; t < 400; t++) {
        budget.left = ROOM_BUDGET;
        const before = snap(w);
        const copy = cloneWorld(w);
        const p = think(g, w, 1, budget);
        expect(snap(w)).toBe(before);
        expect(snap(copy)).toBe(before);
        if (p) break;
        for (let s = 0; s < STEPS_PER_ROOM_TICK; s++) stepWorld(w);
      }
    }
  });

  it("returns null before the hole opens, while its ball moves, and once it's holed", () => {
    const hole = holeAt(0);
    const w = newWorld(hole, [0]);
    const g = newGolfer("hard", 1);
    const budget = newBudget();
    // Before `go`: nothing, and nothing spent.
    expect(think(g, w, 0, budget)).toBeNull();
    expect(budget.left).toBe(ROOM_BUDGET);
    // Rolling.
    w.tick = w.go;
    putt(w, 0, 0, 0.5);
    expect(isMoving(w.balls[0]!)).toBe(true);
    expect(think(g, w, 0, budget)).toBeNull();
    expect(budget.left).toBe(ROOM_BUDGET);
    // Holed.
    const b = w.balls[0]!;
    b.state = ST_HOLED;
    b.vx = b.vy = 0;
    expect(think(g, w, 0, budget)).toBeNull();
    // No ball at all.
    expect(think(g, w, 3, budget)).toBeNull();
  });

  it("never spends more than its budget, and gets its putt away within its cap on 1 a tick", () => {
    for (const hole of holes()) {
      for (const level of ["easy", "hard"] as CpuLevel[]) {
        const w = started(hole, [0]);
        const g = newGolfer(level, 3);
        let calls = 0;
        let putted = false;
        while (!putted && calls < 1000) {
          const budget = newBudget(1);
          putted = think(g, w, 0, budget) !== null;
          expect(budget.left).toBeGreaterThanOrEqual(0);
          calls++;
          for (let s = 0; s < STEPS_PER_ROOM_TICK; s++) stepWorld(w);
        }
        expect(putted).toBe(true);
        // Every trial costs a tick's budget; building the moment's world costs one more.
        expect(calls).toBeLessThanOrEqual(LEVELS[level].cap + 4);
        // A golfer thinking with nothing to spend doesn't spend.
        const empty = newBudget(0);
        think(newGolfer(level, 4), w, 0, empty);
        expect(empty.left).toBe(0);
      }
    }
  });

  it("plays the same putts from the same seed and the same worlds", () => {
    const hole = holeAt(Math.min(3, COURSE.holes.length - 1));
    const runs = [0, 1].map(() => {
      const putts: number[] = [];
      play(hole, ["normal", "hard"], 11, { onPutt: (s, p, w) => putts.push(s, w.tick, p.angle, p.power) });
      return putts;
    });
    expect(runs[0].length).toBeGreaterThan(0);
    expect(runs[1]).toEqual(runs[0]);
  });
});

describe("the way to the cup", () => {
  it("reaches the tee on every hole, and falls towards the cup from every cell that has one", () => {
    for (const hole of holes())
      for (const level of ["easy", "hard"] as CpuLevel[]) {
        const f = wayField(hole, level);
        const tee = wayAt(f, hole.tee.x, hole.tee.y);
        expect(tee, `${hole.id}: no way from the tee`).toBeLessThan(Infinity);
        expect(tee).toBeGreaterThan(0);
        expect(wayAt(f, hole.cup.x, hole.cup.y)).toBeLessThan(WAY_CELL * 2);
        for (let c = 0; c < f.dist.length; c++) {
          const d = f.dist[c];
          if (d === Infinity || d <= CUP_RADIUS + WAY_CELL || f.via[c] >= 0) continue;
          const i = c % f.cols;
          const j = Math.floor(c / f.cols);
          let lower = false;
          for (let dj = -1; dj <= 1 && !lower; dj++)
            for (let di = -1; di <= 1; di++) {
              const ni = i + di;
              const nj = j + dj;
              if (ni < 0 || nj < 0 || ni >= f.cols || nj >= f.rows) continue;
              if (f.dist[nj * f.cols + ni] < d) lower = true;
            }
          expect(lower, `${hole.id}: cell ${c} is a dead end`).toBe(true);
        }
      }
  });

  it("is cached per hole: a new hole gets its own", () => {
    const [a, b] = [holeAt(0), holeAt(Math.min(1, COURSE.holes.length - 1))];
    expect(wayField(a)).toBe(wayField(a));
    if (a !== b) expect(wayField(b)).not.toBe(wayField(a));
  });
});

describe("playing", () => {
  const RUNS = 4;
  const need: Record<CpuLevel, number> = { easy: 3, normal: 3, hard: 4 };
  const totals: Record<CpuLevel, number> = { easy: 0, normal: 0, hard: 0 };

  for (const level of ["easy", "normal", "hard"] as CpuLevel[]) {
    it(`${level} holes out inside the limits on every hole, in most seeded solo runs`, () => {
      for (const hole of holes()) {
        let holed = 0;
        for (let r = 0; r < RUNS; r++) {
          const { world } = play(hole, [level], 100 + r);
          const b = world.balls[0]!;
          if (b.why === FIN_HOLED) holed++;
          totals[level] += holeScore(world, b);
        }
        expect(holed, `${level} on ${hole.id}: ${holed} of ${RUNS} holed`).toBeGreaterThanOrEqual(need[level]);
      }
    });
  }

  it("hard beats easy over a batch of seeded matches (bumping on)", () => {
    let easy = 0;
    let hard = 0;
    const hs = holes();
    for (let m = 0; m < 4; m++) {
      for (let k = 0; k < 3; k++) {
        const hole = hs[(m * 3 + k * 4) % hs.length];
        const { world } = play(hole, ["easy", "hard", "easy", "hard"], 500 + m * 10 + k);
        easy += holeScore(world, world.balls[0]!) + holeScore(world, world.balls[2]!);
        hard += holeScore(world, world.balls[1]!) + holeScore(world, world.balls[3]!);
      }
    }
    expect(hard).toBeLessThan(easy);
    // And over the solo runs above, on the whole course.
    expect(totals.hard).toBeLessThan(totals.easy);
  });

  it("a golfer can't putt where the room wouldn't let it: every putt it returns is playable", () => {
    // `play` asserts each `putt` succeeds; here a busy hole of seven, bumping on.
    const hole = holeAt(COURSE.holes.length - 1);
    const { world } = play(hole, ["easy", "normal", "hard", "hard", "easy", "normal", "hard"], 77);
    expect(isOver(world)).toBe(true);
    for (let s = 0; s < 7; s++) expect(canPutt(world, s)).toBe(false);
  });
});
