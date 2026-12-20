// CPU-only rounds by the hundred: how long rounds run, how the levels rank, and whether any corner is
// luckier than another. Not part of `npm test` (it prints a report); run it with `npm run sim`.
import { mulberry32 } from "@warrick/kit/shared/rng";
import { describe, expect, it } from "vitest";
import { CpuBrain, type CpuLevel } from "../src/shared/ai";
import { ROUND_MAX, TICK_HZ } from "../src/shared/constants";
import { World, addDueBalls, countBricks, startWorld } from "../src/shared/sim";

interface Result {
  /** The winning seat, or −1 for a draw. */
  winner: number;
  ticks: number;
}

function playRound(levels: (CpuLevel | null)[], seed: number, maxBalls = 3): Result {
  const rng = mulberry32(seed);
  const world = new World(startWorld(levels.map((l) => !!l)));
  const brains = levels.map((l, i) => (l ? new CpuBrain(l, mulberry32(seed * 31 + i)) : null));
  while (world.aliveCount > 1 && world.tick < ROUND_MAX) {
    brains.forEach((b, seat) => {
      if (!b) return;
      const m = b.think(world, seat);
      world.setInput(seat, m.tgt, m.catch);
    });
    addDueBalls(world, rng, maxBalls);
    world.step();
  }
  const alive = world.seats.map((s, i) => (s.alive ? i : -1)).filter((i) => i >= 0);
  if (alive.length === 1) return { winner: alive[0], ticks: world.tick };
  const most = Math.max(...alive.map((i) => countBricks(world.seats[i].bricks)));
  const top = alive.filter((i) => countBricks(world.seats[i].bricks) === most);
  return { winner: top.length === 1 ? top[0] : -1, ticks: world.tick };
}

function report(name: string, levels: (CpuLevel | null)[], games = 100) {
  const wins = [0, 0, 0, 0];
  let draws = 0;
  const secs: number[] = [];
  for (let g = 0; g < games; g++) {
    const r = playRound(levels, 1000 + g);
    if (r.winner < 0) draws++;
    else wins[r.winner]++;
    secs.push(r.ticks / TICK_HZ);
  }
  secs.sort((a, b) => a - b);
  const pct = (n: number) => `${Math.round((n / games) * 100)}%`;
  const q = (f: number) => Math.round(secs[Math.floor(f * (secs.length - 1))]);
  console.log(
    `${name.padEnd(34)} wins ${levels.map((l, i) => (l ? `${l[0]}${i}:${pct(wins[i])}` : "")).join(" ")}  draws ${pct(draws)}  ` +
      `secs p10 ${q(0.1)} p50 ${q(0.5)} p90 ${q(0.9)} max ${q(1)}`,
  );
  return { wins, draws, secs };
}

describe("CPU rounds", () => {
  it("reports", () => {
    report("4 normal", ["normal", "normal", "normal", "normal"], 150);
    report("4 hard", ["hard", "hard", "hard", "hard"], 150);
    report("4 easy", ["easy", "easy", "easy", "easy"], 150);
    report("2 normal (diagonal)", ["normal", null, "normal", null], 150);
    report("2 hard (diagonal)", ["hard", null, "hard", null], 150);
    report("3 normal", ["normal", "normal", "normal", null], 150);
    report("hard, normal, easy, easy", ["hard", "normal", "easy", "easy"], 150);
    report("easy, hard, normal, normal", ["easy", "hard", "normal", "normal"], 150);
    report("hard v easy", ["hard", null, "easy", null], 150);
    report("normal v easy", ["normal", null, "easy", null], 150);
    report("hard v normal", ["hard", null, "normal", null], 150);
    expect(true).toBe(true);
  });
});
