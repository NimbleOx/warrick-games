// The CPU player, on set-up tables and pinned seeds. Its aim has a random error at every level,
// so where a shot might miss these count over many seeds and check what holds whoever wins; the
// strength tables are in `ai-measure.test.ts` (MEASURE=1).
import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { mulberry32, type Rng } from "@warrick/kit/shared/rng";
import { describe, expect, test } from "vitest";
import { chooseCpuShot, type CpuShot } from "../src/shared/ai";
import { BALL_R, HEAD_X, POCKETS, TABLE_H, TABLE_W } from "../src/shared/constants";
import { applyShot, canPlaceCue, judge, legalFirstHits, newRack, placeCue } from "../src/shared/rules";
import { rackBalls, runShot } from "../src/shared/sim";
import { BALL_COUNT, CUE, EIGHT, type Balls, type Rack, type ShotOutcome, type Side } from "../src/shared/types";
import { SHOT_CAP, playRack } from "./selfplay";

const LEVELS: CpuLevel[] = ["easy", "normal", "hard"];

/** A table with only the balls given on it. */
function table(at: Record<number, [number, number]>): Balls {
  const balls: Balls = [];
  for (let i = 0; i < BALL_COUNT; i++) {
    const p = at[i];
    balls.push(p ? { x: p[0], y: p[1], on: true } : { x: 0, y: 0, on: false });
  }
  return balls;
}

/** A rack mid-game: side 0 to shoot, with the solids unless `solids` says otherwise. */
function midRack(balls: Balls, opts: Partial<Rack> = {}): Rack {
  return { ...newRack(balls, 0), breaking: false, ballInHand: false, solids: 0, ...opts };
}

/** Plays the CPU's shot on a copy of the rack, as the room would. */
function play(rack: Rack, level: CpuLevel, seed: number): { choice: CpuShot; outcome: ShotOutcome; after: Rack } {
  const choice = chooseCpuShot(structuredClone(rack), level, mulberry32(seed));
  const after = structuredClone(rack);
  if (after.ballInHand && choice.cue) expect(placeCue(after, choice.cue)).toBe(true);
  const outcome = runShot(after.balls, choice.shot);
  applyShot(after, outcome);
  return { choice, outcome, after };
}

function expectSane(rack: Rack, c: CpuShot) {
  const s = c.shot;
  for (const n of [s.angle, s.power, s.spinX, s.spinY]) expect(Number.isFinite(n)).toBe(true);
  expect(s.power).toBeGreaterThanOrEqual(0);
  expect(s.power).toBeLessThanOrEqual(1);
  expect(Math.abs(s.spinX)).toBeLessThanOrEqual(1);
  expect(Math.abs(s.spinY)).toBeLessThanOrEqual(1);
  if (rack.ballInHand) {
    expect(c.cue).toBeDefined();
    expect(canPlaceCue(rack, c.cue!)).toBe(true);
    if (rack.breaking) expect(c.cue!.x).toBeLessThanOrEqual(HEAD_X);
  } else expect(c.cue).toBeUndefined();
}

// Ball 1 sits on the diagonal into the top-left corner, the cue ball behind it on the same line.
const straightIn = () =>
  midRack(table({ 0: [330, 330], 1: [150, 150], 8: [700, 380], 9: [850, 100], 10: [600, 420], 13: [800, 300] }));

describe("pots", () => {
  test("a straight-in pot is taken by every level, and made by hard nearly every time", () => {
    for (const level of LEVELS) {
      let made = 0;
      for (let seed = 1; seed <= 40; seed++) {
        const { outcome } = play(straightIn(), level, seed);
        expect(outcome.firstHit).toBe(1);
        if (outcome.potted.includes(1)) made++;
      }
      if (level === "hard") expect(made).toBeGreaterThanOrEqual(36);
      if (level === "easy") expect(made).toBeGreaterThanOrEqual(10);
    }
  });

  test("it hits its own ball first when the opponent's offers an easier pot", () => {
    // Stripe 9 hangs over the top-left corner; solid 3 has a fair cut into the bottom-right one.
    const rack = midRack(table({ 0: [300, 250], 9: [60, 60], 3: [800, 380], 8: [500, 120], 12: [600, 200] }));
    for (const level of LEVELS) {
      for (let seed = 1; seed <= 20; seed++) {
        const { outcome } = play(rack, level, seed);
        expect(legalFirstHits(rack)).toContain(outcome.firstHit);
      }
    }
  });

  test("it doesn't pot the eight early when another shot is there", () => {
    // The eight is straight in to the top-left corner; solid 4 is a simple pot into the bottom-left.
    const rack = midRack(table({ 0: [330, 330], 8: [150, 150], 4: [150, 430], 11: [800, 100], 12: [700, 400] }));
    for (const level of ["normal", "hard"] as CpuLevel[]) {
      for (let seed = 1; seed <= 20; seed++) {
        const { outcome, after } = play(rack, level, seed);
        expect(outcome.firstHit).toBe(4);
        expect(after.reason).not.toBe("eightEarly");
      }
    }
  });

  test("on the eight it goes for it, and hard wins with a simple one nearly every time", () => {
    const rack = midRack(table({ 0: [330, 330], 8: [150, 150], 11: [800, 100], 12: [700, 400] }));
    for (const level of LEVELS) {
      let won = 0;
      for (let seed = 1; seed <= 30; seed++) {
        const { outcome, after } = play(rack, level, seed);
        expect(outcome.firstHit).toBe(EIGHT);
        if (after.winner === 0) won++;
      }
      if (level === "hard") expect(won).toBeGreaterThanOrEqual(27);
    }
  });
});

describe("the cue ball in hand", () => {
  test("after a foul it is put somewhere legal, and the shot that follows hits a legal ball", () => {
    const balls = rackBalls(mulberry32(7));
    // A spread table: the rack's balls scattered on a grid.
    let k = 0;
    for (let id = 1; id < BALL_COUNT; id++) {
      balls[id] = { x: 150 + (k % 5) * 170, y: 90 + Math.floor(k / 5) * 160, on: true };
      k++;
    }
    const rack = midRack(balls, { ballInHand: true });
    for (const level of LEVELS) {
      let legal = 0;
      for (let seed = 1; seed <= 15; seed++) {
        const { choice, outcome } = play(rack, level, seed);
        expectSane(rack, choice);
        if (outcome.firstHit !== null && legalFirstHits(rack).includes(outcome.firstHit)) legal++;
      }
      expect(legal).toBeGreaterThanOrEqual(13);
    }
  });

  test("on the break it is behind the head string and the break hits the rack hard", () => {
    for (const level of LEVELS) {
      for (let seed = 1; seed <= 10; seed++) {
        const rack = newRack(rackBalls(mulberry32(seed)), 0);
        const { choice, outcome } = play(rack, level, seed);
        expectSane(rack, choice);
        expect(outcome.firstHit).not.toBeNull();
        expect(outcome.railAfterHit).toBe(true);
        expect(choice.shot.power).toBeGreaterThan(0.5);
        let moved = 0;
        for (let id = 1; id < BALL_COUNT; id++) {
          const a = rack.balls[id];
          const b = outcome.balls[id];
          if (!b.on || Math.hypot(a.x - b.x, a.y - b.y) > 50) moved++;
        }
        expect(moved).toBeGreaterThan(3);
      }
    }
  });
});

describe("hard places", () => {
  test("snookered behind the eight, it still finds a legal hit most of the time", () => {
    // The cue ball tucked against the eight on the top cushion, its only solids far off behind it.
    const rack = midRack(
      table({
        0: [300, BALL_R + 0.1],
        8: [300 + 2 * BALL_R + 0.2, BALL_R + 0.1],
        9: [330, 60],
        10: [270, 60],
        3: [850, 400],
        5: [120, 420],
      }),
    );
    for (const level of LEVELS) {
      let legal = 0;
      for (let seed = 1; seed <= 12; seed++) {
        const { choice, outcome } = play(rack, level, seed);
        expectSane(rack, choice);
        const v = judge(rack, outcome);
        if (v.foul === null) legal++;
      }
      if (level !== "easy") expect(legal).toBeGreaterThanOrEqual(6);
    }
  });

  test("odd tables all get a sane answer at every level", () => {
    const odd: Rack[] = [
      // Every solid on a cushion.
      midRack(
        table({
          0: [500, 250],
          1: [BALL_R, 120],
          2: [TABLE_W - BALL_R, 300],
          3: [300, BALL_R],
          4: [700, TABLE_H - BALL_R],
          5: [BALL_R, 380],
          6: [200, TABLE_H - BALL_R],
          7: [850, BALL_R],
          8: [500, 400],
          12: [400, 200],
        }),
      ),
      // On the eight, the eight hanging in a corner mouth.
      midRack(table({ 0: [500, 250], 8: [POCKETS[5].mx - 12, POCKETS[5].my - 12], 10: [800, 200] })),
      // On the eight hanging in a side pocket, cue ball in hand.
      midRack(table({ 0: [200, 250], 8: [500, BALL_R + 1], 10: [800, 200] }), { ballInHand: true }),
      // A nearly empty table: one solid, the eight.
      midRack(table({ 0: [900, 450], 6: [100, 60], 8: [500, 250] })),
      // An open table with only the eight and the stripes.
      midRack(table({ 0: [250, 250], 8: [600, 250], 9: [700, 100], 11: [750, 380], 15: [300, 420] }), { solids: null }),
      // An open table with only the eight: hitting it is legal, and potting it wins.
      midRack(table({ 0: [250, 250], 8: [600, 250] }), { solids: null, ballInHand: true }),
    ];
    for (const rack of odd) {
      for (const level of LEVELS) {
        for (let seed = 1; seed <= 5; seed++) expectSane(rack, chooseCpuShot(structuredClone(rack), level, mulberry32(seed)));
      }
    }
  });
});

describe("chance", () => {
  test("a seed replays a CPU exactly, and the rack it's given is left alone", () => {
    for (const level of LEVELS) {
      const rack = newRack(rackBalls(mulberry32(3)), 1);
      const copy = structuredClone(rack);
      const a = chooseCpuShot(rack, level, mulberry32(99));
      const b = chooseCpuShot(rack, level, mulberry32(99));
      expect(a).toEqual(b);
      expect(rack).toEqual(copy);
      const mid = straightIn();
      expect(chooseCpuShot(mid, level, mulberry32(5))).toEqual(chooseCpuShot(mid, level, mulberry32(5)));
    }
  });

  test("answers are finite and legal over thousands of positions from self-play and at random", () => {
    const positions: Rack[] = [];
    // Real positions: every one met in a few racks of self-play.
    for (let i = 0; i < 40; i++) {
      const rng = mulberry32(700 + i);
      const rack = newRack(rackBalls(rng), (i % 2) as Side);
      const lv: CpuLevel = i % 2 ? "easy" : "normal";
      while (rack.winner === null && rack.shots < SHOT_CAP) {
        positions.push(structuredClone(rack));
        const { shot, cue } = chooseCpuShot(structuredClone(rack), lv, rng);
        if (rack.ballInHand && cue) placeCue(rack, cue);
        applyShot(rack, runShot(rack.balls, shot));
      }
    }
    // Random ones: balls scattered anywhere, some potted, any state of the groups.
    const rng = mulberry32(42);
    for (let i = 0; i < 1000; i++) positions.push(randomRack(rng));
    expect(positions.length).toBeGreaterThan(1600);
    // Hard costs the most, so it gets every fifth position (the measurement checks every decision of its racks too).
    const mix: CpuLevel[] = ["easy", "normal", "easy", "normal", "hard"];
    positions.forEach((rack, i) => {
      const level = mix[i % 5];
      expectSane(rack, chooseCpuShot(structuredClone(rack), level, mulberry32(i)));
    });
  });
});

function randomRack(rng: Rng): Rack {
  const balls: Balls = [];
  for (let id = 0; id < BALL_COUNT; id++) {
    let x = 0;
    let y = 0;
    for (let tries = 0; tries < 50; tries++) {
      x = BALL_R + rng() * (TABLE_W - 2 * BALL_R);
      y = BALL_R + rng() * (TABLE_H - 2 * BALL_R);
      if (balls.every((b) => !b.on || Math.hypot(b.x - x, b.y - y) >= 2 * BALL_R)) break;
    }
    const on = id === CUE || id === EIGHT || rng() < 0.6;
    balls.push({ x, y, on });
  }
  const solids = rng() < 0.25 ? null : rng() < 0.5 ? 0 : 1;
  return midRack(balls, { solids, turn: rng() < 0.5 ? 0 : 1, ballInHand: rng() < 0.3 });
}

describe("whole racks", () => {
  test("self-play at each level ends with a winner under the shot cap", () => {
    for (const level of LEVELS) {
      for (let i = 0; i < 2; i++) {
        const r = playRack([level, level], (i % 2) as Side, 300 + i);
        expect(r.capped).toBe(false);
        expect(r.winner).not.toBeNull();
        expect(r.reason).not.toBeNull();
      }
    }
  });
});
