// Plays CPU-only games with the pure rules, as the server runs them, for the CPU tests and `npm run sim`.
import type { CpuLevel } from "@warrick/kit/shared/protocol";
import type { Rng } from "@warrick/kit/shared/rng";
import { chooseShot, cpuFleet } from "../src/shared/ai";
import {
  CELLS,
  fire,
  newBoard,
  shotError,
  shotsAfter,
  turnShots,
  type Board,
  type Fleet,
  type TurnRules,
} from "../src/shared/rules";

export interface SimResult {
  /** The seat that sank the other fleet. */
  winner: number;
  /** Shots each seat fired. */
  shots: [number, number];
  /** Turns played in all, both seats'. */
  turns: number;
  /** The slowest shot each seat chose, in ms. */
  slowest: [number, number];
}

/**
 * One game, `levels[0]` firing first. `boards[s]` is seat s's grid, so seat s fires at the other
 * one. A turn starts with `turnShots` shots and goes on while `shotsAfter` leaves some. Throws if
 * a CPU fires at a square it may not.
 */
export function playGame(levels: [CpuLevel, CpuLevel], rules: TurnRules, rng: Rng): SimResult {
  const fleets: Fleet[] = [cpuFleet(levels[0], rng), cpuFleet(levels[1], rng)];
  const boards: Board[] = [newBoard(), newBoard()];
  const shots: [number, number] = [0, 0];
  const slowest: [number, number] = [0, 0];
  for (let turns = 0; ; turns++) {
    const seat = turns % 2;
    const target = boards[1 - seat];
    let left = turnShots(rules, boards[seat]);
    while (left > 0) {
      if (shots[seat] >= CELLS) throw new Error("a CPU fired at every square without winning");
      const t0 = performance.now();
      const cell = chooseShot(target, levels[seat], rng);
      slowest[seat] = Math.max(slowest[seat], performance.now() - t0);
      const err = shotError(target, cell);
      if (err) throw new Error(`illegal CPU shot ${cell} by ${levels[seat]}: ${err}`);
      const result = fire(target, fleets[1 - seat], cell);
      shots[seat]++;
      if (result.won) return { winner: seat, shots, turns: turns + 1, slowest };
      left = shotsAfter(rules, left, result);
    }
  }
}

/** Shots one CPU takes to sink a fleet on its own, nobody firing back. */
export function solitaire(level: CpuLevel, fleet: Fleet, rng: Rng): number {
  const board = newBoard();
  for (let n = 1; n <= CELLS; n++) {
    const cell = chooseShot(board, level, rng);
    const err = shotError(board, cell);
    if (err) throw new Error(`illegal CPU shot ${cell} by ${level}: ${err}`);
    if (fire(board, fleet, cell).won) return n;
  }
  throw new Error("a CPU fired at every square without winning");
}
