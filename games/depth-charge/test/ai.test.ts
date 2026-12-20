import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { mulberry32 } from "@warrick/kit/shared/rng";
import { describe, expect, it } from "vitest";
import { chooseShot, cpuFleet } from "../src/shared/ai";
import {
  CELLS,
  HIT,
  MISS,
  UNKNOWN,
  cellX,
  cellY,
  fire,
  fleetError,
  newBoard,
  openHits,
  randomFleet,
  type TurnRules,
} from "../src/shared/rules";
import { playGame, solitaire } from "./sim";

const LEVELS: CpuLevel[] = ["easy", "normal", "hard"];
const MODES: TurnRules[] = [
  { hitAgain: false, salvo: false },
  { hitAgain: true, salvo: false },
  { hitAgain: false, salvo: true },
];

/** Wins for `a` over `games` games against `b`, seats taking turns to fire first. */
function wins(a: CpuLevel, b: CpuLevel, rules: TurnRules, games: number, seed: number): number {
  const rng = mulberry32(seed);
  let n = 0;
  for (let g = 0; g < games; g++) {
    const levels: [CpuLevel, CpuLevel] = g % 2 ? [b, a] : [a, b];
    if (playGame(levels, rules, rng).winner === g % 2) n++;
  }
  return n;
}

describe("CPU players", () => {
  it("lay legal fleets", () => {
    for (const level of LEVELS)
      for (let seed = 0; seed < 50; seed++) expect(fleetError(cpuFleet(level, mulberry32(seed)))).toBeNull();
  });

  it("only ever fire at squares not fired at yet, at every level and in every mode", () => {
    const rng = mulberry32(2026);
    for (const rules of MODES) {
      for (const a of LEVELS) {
        for (const b of LEVELS) {
          // playGame throws on an illegal shot, or on a CPU that fires at every square without winning.
          for (let g = 0; g < 10; g++) expect([0, 1]).toContain(playGame([a, b], rules, rng).winner);
        }
      }
    }
    for (const level of LEVELS)
      for (let g = 0; g < 30; g++) expect(solitaire(level, randomFleet(rng), rng)).toBeLessThanOrEqual(CELLS);
  });

  it("find the last square left, and aim somewhere legal when a hit's neighbours are all fired at", () => {
    for (const level of LEVELS) {
      const b = newBoard();
      b.shots.fill(MISS);
      b.shots[57] = UNKNOWN;
      expect(chooseShot(b, level, mulberry32(1))).toBe(57);
      b.shots[57] = MISS;
      expect(chooseShot(b, level, mulberry32(1))).toBe(-1);

      // An open hit boxed in by misses: a board no real game makes, but the server's auto-fire must still cope.
      const c = newBoard();
      c.shots[44] = HIT;
      for (const n of [34, 43, 45, 54]) c.shots[n] = MISS;
      for (let seed = 0; seed < 20; seed++) expect(c.shots[chooseShot(c, level, mulberry32(seed))]).toBe(UNKNOWN);
    }
  });

  it("follow up a first hit next to it (hard and normal)", () => {
    for (const level of ["normal", "hard"] as const) {
      for (let seed = 0; seed < 100; seed++) {
        const rng = mulberry32(seed);
        const fleet = randomFleet(rng);
        const b = newBoard();
        let hit = -1;
        while (hit < 0) {
          const r = fire(b, fleet, chooseShot(b, level, rng));
          if (r.hit) hit = r.cell;
        }
        expect(openHits(b)).toEqual([hit]);
        const next = chooseShot(b, level, rng);
        expect(Math.abs(cellX(next) - cellX(hit)) + Math.abs(cellY(next) - cellY(hit))).toBe(1);
      }
    }
  });

  it("are in order, easy < normal < hard, with room to spare", () => {
    // On these seeds (200 classic games each, seats alternating) normal beat easy 189 times, hard
    // beat normal 130 and hard beat easy 194: the bars below leave room for retuning.
    const GAMES = 200;
    expect(wins("normal", "easy", MODES[0], GAMES, 11)).toBeGreaterThan(GAMES * 0.8);
    expect(wins("hard", "normal", MODES[0], GAMES, 12)).toBeGreaterThan(GAMES * 0.55);
    expect(wins("hard", "easy", MODES[0], GAMES, 13)).toBeGreaterThan(GAMES * 0.85);
    // On their own, each level sinks a fleet in fewer shots than the one below (on this seed easy
    // took 71.2 shots on average, normal 48.9, hard 45.8).
    const avg = (level: CpuLevel) => {
      const rng = mulberry32(14);
      let total = 0;
      for (let g = 0; g < 200; g++) total += solitaire(level, randomFleet(rng), rng);
      return total / 200;
    };
    const [easy, normal, hard] = LEVELS.map(avg);
    expect(normal).toBeLessThan(easy - 10);
    expect(hard).toBeLessThan(normal);
  });
});
