// How the CPU levels do against each other in each mode, seats taking turns to fire first, and
// how many shots each level takes to sink a fleet on its own:
// `npm run sim -w games/depth-charge` (SIM_GAMES=1000 for more games a pairing).
import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { mulberry32 } from "@warrick/kit/shared/rng";
import { it } from "vitest";
import { randomFleet, type TurnRules } from "../src/shared/rules";
import { playGame, solitaire } from "./sim";

// Node's, which the worker's types leave out.
declare const process: { env: Record<string, string | undefined>; stdout: { write(text: string): void } };

const GAMES = Number(process.env.SIM_GAMES ?? 300);
const LEVELS: CpuLevel[] = ["easy", "normal", "hard"];
const PAIRS: [CpuLevel, CpuLevel][] = [
  ["easy", "normal"],
  ["normal", "hard"],
  ["easy", "hard"],
  // Evenly matched, so how often the first seat wins is the first move's own advantage.
  ["normal", "normal"],
  ["hard", "hard"],
];
const MODES: [string, TurnRules][] = [
  ["classic", { hitAgain: false, salvo: false }],
  ["hit again", { hitAgain: true, salvo: false }],
  ["salvo", { hitAgain: false, salvo: true }],
];

it("each level on its own", () => {
  for (const level of LEVELS) {
    const rng = mulberry32(GAMES * 104729 + level.length);
    let total = 0;
    let most = 0;
    let least = Infinity;
    for (let g = 0; g < GAMES; g++) {
      const n = solitaire(level, randomFleet(rng), rng);
      total += n;
      most = Math.max(most, n);
      least = Math.min(least, n);
    }
    process.stdout.write(
      `${level} alone: ${(total / GAMES).toFixed(1)} shots to sink a fleet (${least} to ${most}) over ${GAMES} fleets\n`,
    );
  }
});

for (const [mode, rules] of MODES) {
  for (const [a, b] of PAIRS) {
    it(`${a} against ${b}, ${mode}`, () => {
      const rng = mulberry32(GAMES * 7919 + a.length * 31 + b.length + mode.length * 101);
      const wins = [0, 0];
      let firstWins = 0;
      let winnerShots = 0;
      let slowest = 0;
      for (let g = 0; g < GAMES; g++) {
        const levels: [CpuLevel, CpuLevel] = g % 2 ? [b, a] : [a, b];
        const r = playGame(levels, rules, rng);
        // Count by the pairing's a and b, not by level, so a mirror match still counts both sides.
        wins[r.winner === g % 2 ? 0 : 1]++;
        if (r.winner === 0) firstWins++;
        winnerShots += r.shots[r.winner];
        slowest = Math.max(slowest, ...r.slowest);
      }
      process.stdout.write(
        `${mode}, ${a} v ${b}: ${a} ${wins[0]}, ${b} ${wins[1]} of ${GAMES}; first seat won ${firstWins}; ` +
          `${(winnerShots / GAMES).toFixed(1)} shots to finish; slowest shot ${slowest.toFixed(2)} ms\n`,
      );
    });
  }
}
