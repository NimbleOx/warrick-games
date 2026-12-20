// How strong the CPU levels are, how they play, and what they cost. Skipped in the ordinary run:
// `MEASURE=1 npx vitest run test/ai-measure.test.ts --silent=false` (in this folder) plays 300
// racks per cell on pinned seeds and prints the tables (`MEASURE=600` for 600 racks a cell). The
// numbers reproduce exactly, but for the timings.
import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { describe, expect, test } from "vitest";
import type { Side } from "../src/shared/types";
import { SHOT_CAP, playRack } from "./selfplay";

const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const LEVELS: CpuLevel[] = ["easy", "normal", "hard"];

function pct(n: number, d: number): string {
  return d ? `${((100 * n) / d).toFixed(1)}%` : "-";
}

function quantile(xs: number[], q: number): number {
  const s = xs.slice().sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))] ?? 0;
}

const measure = Number(env.MEASURE ?? 0);
const RACKS = measure > 1 ? measure : 300;

describe.skipIf(!measure)("CPU measurement", () => {
  test(
    "levels against each other, the break, how racks go, and time per decision",
    () => {
      const lines: string[] = [];
      const ms: Record<CpuLevel, number[]> = { easy: [], normal: [], hard: [] };
      let capped = 0;

      lines.push(`Pairings (${RACKS} racks each, breaks alternating; seeds 1000+i):`);
      for (const [a, b] of [
        ["easy", "normal"],
        ["easy", "hard"],
        ["normal", "hard"],
      ] as [CpuLevel, CpuLevel][]) {
        let winsB = 0;
        for (let i = 0; i < RACKS; i++) {
          const r = playRack([a, b], (i % 2) as Side, 1000 + i);
          if (r.winner === 1) winsB++;
          if (r.capped) capped++;
          ms[a].push(...r.ms[0]);
          ms[b].push(...r.ms[1]);
        }
        lines.push(`  ${b} beats ${a}: ${pct(winsB, RACKS)}`);
      }

      lines.push("");
      lines.push(`Each level against itself (${RACKS} racks, side 0 breaks; seeds 5000+i):`);
      const header = [
        "level",
        "breaker wins",
        "pot/shot",
        "fouls/rack",
        "scratch",
        "noHit",
        "wrongBall",
        "noRail",
        "shots/rack",
        "turns/rack",
        "eight",
        "eightEarly",
        "eightFoul",
        "break pots",
        "run-outs",
        "avg run",
        "max run",
      ];
      lines.push("  " + header.join(" | "));
      for (const lv of LEVELS) {
        let breakerWins = 0;
        let shots = 0;
        let potShots = 0;
        let turns = 0;
        let breakPots = 0;
        let runOuts = 0;
        const fouls: Record<string, number> = {};
        const reasons: Record<string, number> = {};
        const runs: number[] = [];
        let maxRun = 0;
        for (let i = 0; i < RACKS; i++) {
          const r = playRack([lv, lv], 0, 5000 + i);
          if (r.capped) capped++;
          if (r.winner === 0) breakerWins++;
          shots += r.shots;
          turns += r.turns;
          if (r.breakPot) breakPots++;
          if (r.runOut) runOuts++;
          reasons[r.reason ?? "none"] = (reasons[r.reason ?? "none"] ?? 0) + 1;
          for (const s of r.side) {
            potShots += s.potShots;
            for (const [k, n] of Object.entries(s.fouls)) fouls[k] = (fouls[k] ?? 0) + n;
            runs.push(...s.runs);
            maxRun = Math.max(maxRun, s.run);
          }
          ms[lv].push(...r.ms[0], ...r.ms[1]);
        }
        const totalFouls = Object.values(fouls).reduce((a, b) => a + b, 0);
        const per = (n: number) => (n / RACKS).toFixed(2);
        lines.push(
          "  " +
            [
              lv,
              pct(breakerWins, RACKS),
              pct(potShots, shots),
              per(totalFouls),
              per(fouls.scratch ?? 0),
              per(fouls.noHit ?? 0),
              per(fouls.wrongBall ?? 0),
              per(fouls.noRail ?? 0),
              per(shots),
              per(turns),
              pct(reasons.eight ?? 0, RACKS),
              pct(reasons.eightEarly ?? 0, RACKS),
              pct(reasons.eightFoul ?? 0, RACKS),
              pct(breakPots, RACKS),
              pct(runOuts, RACKS),
              (runs.reduce((a, b) => a + b, 0) / Math.max(1, runs.length)).toFixed(2),
              String(maxRun),
            ].join(" | "),
        );
      }

      lines.push("");
      lines.push("Time per decision (ms, this machine):");
      for (const lv of LEVELS) {
        const xs = ms[lv];
        const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
        lines.push(
          `  ${lv}: mean ${mean.toFixed(2)}, p95 ${quantile(xs, 0.95).toFixed(2)}, worst ${Math.max(...xs).toFixed(2)} (${xs.length} decisions)`,
        );
      }
      lines.push(`Racks that reached the ${SHOT_CAP}-shot cap: ${capped}`);
      console.log(lines.join("\n"));
      expect(capped).toBe(0);
    },
    60 * 60_000,
  );
});
