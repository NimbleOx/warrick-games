import { mulberry32 } from "@warrick/kit/shared/rng";
import { describe, expect, it } from "vitest";
import { CpuBrain, arrival, type CpuLevel } from "../src/shared/ai";
import { angleOf } from "../src/shared/angles";
import { BALL_R, PADDLE_HALF, PADDLE_R, QUARTER, ROUND_MAX, SPEED_UNIT } from "../src/shared/constants";
import { World, addDueBalls, countBricks, startWorld } from "../src/shared/sim";

/** A whole round between CPUs, from one seed. Returns the winning seat (−1: no single winner) and how long it ran. */
function playRound(levels: (CpuLevel | null)[], seed: number): { winner: number; ticks: number } {
  const rng = mulberry32(seed);
  const world = new World(startWorld(levels.map((l) => !!l)));
  const brains = levels.map((l, i) => (l ? new CpuBrain(l, mulberry32(seed * 31 + i)) : null));
  while (world.aliveCount > 1 && world.tick < ROUND_MAX) {
    brains.forEach((b, seat) => {
      if (!b) return;
      const m = b.think(world, seat);
      world.setInput(seat, m.tgt, m.catch);
    });
    addDueBalls(world, rng, 3);
    world.step();
  }
  const alive = world.seats.flatMap((s, i) => (s.alive ? [i] : []));
  if (alive.length === 1) return { winner: alive[0], ticks: world.tick };
  const most = Math.max(...alive.map((i) => countBricks(world.seats[i].bricks)));
  const top = alive.filter((i) => countBricks(world.seats[i].bricks) === most);
  return { winner: top.length === 1 ? top[0] : -1, ticks: world.tick };
}

describe("reading a ball", () => {
  it("says when and where it will reach the arc, off the walls", () => {
    const world = new World(startWorld([true, false, false, false]));
    // From the far side of the arena, off the right-hand wall, back towards the top left corner.
    const ball = world.spawnBall(0, 0);
    ball.x = 800;
    ball.y = 620;
    ball.h = 3200;
    ball.s = 96;
    const read = arrival(world, ball, 0, 300);
    expect(read).not.toBeNull();
    // It bounced on the way: its heading as it arrives isn't the one it set off with.
    expect(read!.h).not.toBe(ball.h);
    // Park the paddle at the far end, so nothing touches the ball before the arc, and watch it arrive.
    world.seats[0].a = world.seats[0].tgt = read!.phi > QUARTER / 2 ? PADDLE_HALF : QUARTER - PADDLE_HALF;
    for (let t = 0; t < read!.t; t++) world.step();
    // It's on the arc, at the angle the read gave, to within a hop.
    const hop = ball.s / SPEED_UNIT;
    expect(Math.abs(Math.hypot(ball.x, ball.y) - (PADDLE_R + BALL_R))).toBeLessThanOrEqual(hop);
    expect(Math.abs(angleOf(ball.y, ball.x) - read!.phi)).toBeLessThan(40);
  });

  it("gives up on a ball that runs into someone else's keep first", () => {
    const world = new World(startWorld([true, false, true, false]));
    const ball = world.spawnBall(0, 0);
    // Heading straight for the bottom right corner.
    ball.x = 600;
    ball.y = 600;
    ball.h = 450;
    expect(arrival(world, ball, 0, 300)).toBeNull();
    expect(arrival(world, ball, 2, 300)).not.toBeNull();
  });

  it("ignores a ball someone is holding", () => {
    const world = new World(startWorld([true, false, true, false]));
    const ball = world.spawnBall(2250, 0);
    ball.held = 2;
    expect(arrival(world, ball, 0, 300)).toBeNull();
  });
});

describe("a CPU", () => {
  it("gets its paddle in front of a ball, more often the harder it is", () => {
    /** Of the balls heading for a lone keep's arc, the share its CPU turns back. */
    const saves = (level: CpuLevel) => {
      let saved = 0;
      let shots = 0;
      for (let seed = 1; shots < 200; seed++) {
        const world = new World(startWorld([true, false, false, false]));
        const brain = new CpuBrain(level, mulberry32(seed));
        const rng = mulberry32(seed + 500);
        const ball = world.spawnBall(Math.floor(rng() * 3600), 0);
        ball.x = 400 + rng() * 500;
        ball.y = 400 + rng() * 500;
        ball.s = 88;
        const read = arrival(world, ball, 0, 150);
        if (!read) continue;
        shots++;
        for (let t = 0; t <= read.t + 2; t++) {
          const m = brain.think(world, 0);
          world.setInput(0, m.tgt, false);
          if (world.step().some((e) => e.k === "paddle")) {
            saved++;
            break;
          }
        }
      }
      return saved / shots;
    };
    // Each reads where a ball will land with an error of its own, so each misses some.
    const easy = saves("easy");
    const normal = saves("normal");
    const hard = saves("hard");
    expect(easy).toBeGreaterThan(0.25);
    expect(normal).toBeGreaterThan(easy);
    expect(hard).toBeGreaterThan(normal);
    expect(hard).toBeGreaterThan(0.6);
  });

  it("always finishes a round by the bell", () => {
    for (let seed = 1; seed <= 40; seed++) {
      const levels: (CpuLevel | null)[] =
        seed % 3 === 0
          ? ["hard", "hard", "hard", "hard"]
          : seed % 3 === 1
            ? ["easy", null, "normal", null]
            : ["normal", "easy", "hard", null];
      const r = playRound(levels, seed);
      expect(r.ticks).toBeLessThanOrEqual(ROUND_MAX);
      if (r.winner >= 0) expect(levels[r.winner]).not.toBeNull();
    }
  });
});

// Measured over hundreds of seeded rounds, never one: who wins a single round is luck.
describe("over many rounds", () => {
  it("harder CPUs beat easier ones", { timeout: 60_000 }, () => {
    const wins = (a: CpuLevel, b: CpuLevel) => {
      let n = 0;
      for (let seed = 1; seed <= 120; seed++) if (playRound([a, null, b, null], 2000 + seed).winner === 0) n++;
      return n / 120;
    };
    expect(wins("hard", "easy")).toBeGreaterThan(0.85);
    expect(wins("hard", "normal")).toBeGreaterThan(0.7);
    expect(wins("normal", "easy")).toBeGreaterThan(0.65);
  });

  it("no corner is luckier than another with four keeps, and rounds last about a minute", { timeout: 60_000 }, () => {
    const wins = [0, 0, 0, 0];
    const secs: number[] = [];
    const games = 200;
    for (let seed = 1; seed <= games; seed++) {
      const r = playRound(["normal", "normal", "normal", "normal"], 5000 + seed);
      if (r.winner >= 0) wins[r.winner]++;
      secs.push(r.ticks / 30);
    }
    // A quarter each, give or take what 200 rounds leave to chance (about 3 points a standard
    // deviation). The balance report (npm run sim) measures this more finely.
    for (const w of wins) {
      expect(w / games).toBeGreaterThan(0.13);
      expect(w / games).toBeLessThan(0.37);
    }
    secs.sort((a, b) => a - b);
    const median = secs[games / 2];
    expect(median).toBeGreaterThan(35);
    expect(median).toBeLessThan(90);
  });
});
