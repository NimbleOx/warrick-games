import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { it } from "vitest";
import { ITEM_NAMES } from "../../src/shared/sim";
import { cpuRound, STUCK_TICKS, type RoundStats } from "./rounds";

/**
 * Fender Bender's CPU measurement: CPU-only rounds on pinned seeds, headless. Run it with
 * `npm run measure -w games/fender-bender`; `MEASURE_SCALE=0.25` runs a quarter of the rounds.
 * It prints tables and asserts nothing: the README records what it found.
 */

// The worker tsconfig has no Node types; this is all of `process` the measurement uses.
declare const process: { env: Record<string, string | undefined> };

const SCALE = Number(process.env.MEASURE_SCALE ?? 1);
const n = (rounds: number): number => Math.max(3, Math.round(rounds * SCALE));
const LEVELS: CpuLevel[] = ["easy", "normal", "hard"];
const SECONDS = 180;

const pct = (a: number, b: number): string => (b ? ((100 * a) / b).toFixed(1) + "%" : "-");
const f1 = (x: number): string => x.toFixed(1);
const f2 = (x: number): string => x.toFixed(2);

function table(rows: (string | number)[][]): void {
  const cols = rows[0].length;
  const w = Array.from({ length: cols }, (_, c) => Math.max(...rows.map((r) => String(r[c]).length)));
  for (const r of rows)
    console.log("  " + r.map((v, c) => (c === 0 ? String(v).padEnd(w[c]) : String(v).padStart(w[c]))).join("  "));
}

/** Upper 5% points of chi-square, by degrees of freedom. */
const CHI2_5 = [0, 3.84, 5.99, 7.81, 9.49, 11.07, 12.59, 14.07];

function runAll(name: string, count: number, levelsOf: (round: number) => CpuLevel[]): RoundStats[] {
  const out: RoundStats[] = [];
  for (let r = 0; r < count; r++) out.push(cpuRound(levelsOf(r), 1000 + r * 31, SECONDS));
  const ms = out.reduce((a, s) => a + s.ms, 0);
  const pilotMs = out.reduce((a, s) => a + s.pilotMs, 0);
  console.log(
    `\n${name}: ${count} rounds of ${SECONDS} s, ${f1(ms / 1000)} s to simulate (${f1(ms / count)} ms a round, ${pct(pilotMs, ms)} of it the pilots')`,
  );
  return out;
}

/** Knockouts, wrecks and wins by level, per kart in a round. */
function byLevel(rounds: RoundStats[]): void {
  const rows: (string | number)[][] = [["level", "karts", "KOs/kart", "wrecks/kart", "wins", "wins/kart", "draws"]];
  const draws = rounds.filter((r) => r.winner < 0).length;
  for (const lv of LEVELS) {
    let karts = 0;
    let kos = 0;
    let wrecks = 0;
    let wins = 0;
    for (const r of rounds)
      for (const k of r.karts) {
        if (k.level !== lv) continue;
        karts++;
        kos += k.kos;
        wrecks += k.wrecks;
        if (r.winner === k.slot) wins++;
      }
    if (karts) rows.push([lv, karts, f2(kos / karts), f2(wrecks / karts), wins, pct(wins, karts), ""]);
  }
  rows.push(["(draws)", "", "", "", "", "", draws]);
  table(rows);
}

/** Rounds won by seat, with a chi-square against level. */
function bySeat(rounds: RoundStats[], seats: number): void {
  const wins = new Array<number>(seats).fill(0);
  for (const r of rounds) if (r.winner >= 0) wins[r.winner]++;
  const decided = wins.reduce((a, b) => a + b, 0);
  const expect = decided / seats;
  const chi2 = wins.reduce((a, w) => a + ((w - expect) * (w - expect)) / expect, 0);
  table([
    ["seat", ...wins.map((_, i) => i)],
    ["wins", ...wins],
  ]);
  console.log(
    `  ${decided} decided, ${rounds.length - decided} draws; chi-square ${f2(chi2)} on ${seats - 1} df (5% point ${CHI2_5[seats - 1]}): ${chi2 < CHI2_5[seats - 1] ? "level within chance" : "NOT level"}`,
  );
}

/** How lively the rounds are: knockouts, hits by cause, pickups, stuck time. */
function lively(rounds: RoundStats[], karts: number): void {
  const sum = (f: (r: RoundStats) => number) => rounds.reduce((a, r) => a + f(r), 0);
  const count = rounds.length;
  const kos = sum((r) => r.kos);
  const koPer = rounds.map((r) => r.kos).sort((a, b) => a - b);
  console.log(
    `  knockouts a round ${f1(kos / count)} (10th–90th percentile ${koPer[Math.floor(count * 0.1)]}–${koPer[Math.floor(count * 0.9)]}), a kart ${f2(kos / count / karts)}`,
  );
  const hits = [0, 1, 2].map((c) => sum((r) => r.hits[c]));
  const total = hits[0] + hits[1] + hits[2];
  console.log(
    `  hits a round ${f1(total / count)}: ram ${pct(hits[0], total)}, ${ITEM_NAMES[1]} ${pct(hits[1], total)}, ${ITEM_NAMES[2]} ${pct(hits[2], total)}; taken by an ${ITEM_NAMES[3]} ${f1(sum((r) => r.shielded) / count)}`,
  );
  table([
    ["a round", ...ITEM_NAMES.slice(1)],
    ["taken", ...[1, 2, 3, 4].map((i) => f1(sum((r) => r.pickups[i]) / count))],
    ["used", ...[1, 2, 3, 4].map((i) => f1(sum((r) => r.uses[i]) / count))],
  ]);
  const live = sum((r) => r.liveTicks);
  console.log(
    `  nearly still (under 30 units/s) ${pct(
      sum((r) => r.stillTicks),
      live,
    )} of the time on the track; spells of ${STUCK_TICKS / 60} s or more ${f2(sum((r) => r.stuckSpells) / count)} a round; longest ${f1(Math.max(...rounds.map((r) => r.longestStill)) / 60)} s`,
  );
}

it("measures the CPUs", () => {
  console.log("Fender Bender: CPU-only rounds on Top Deck, pinned seeds.");

  const mixed = runAll("Mixed rounds of 8 (levels dealt to seats in turn)", n(300), (r) =>
    Array.from({ length: 8 }, (_, seat) => LEVELS[(seat + r) % 3]),
  );
  byLevel(mixed);
  lively(mixed, 8);

  const oneHard = runAll("1 Hard against 3 Easy", n(200), (r) =>
    Array.from({ length: 4 }, (_, seat): CpuLevel => (seat === r % 4 ? "hard" : "easy")),
  );
  byLevel(oneHard);

  const oneEasy = runAll("1 Easy against 3 Hard", n(200), (r) =>
    Array.from({ length: 4 }, (_, seat): CpuLevel => (seat === r % 4 ? "easy" : "hard")),
  );
  byLevel(oneEasy);

  const eight = runAll("8 Normal", n(400), () => Array<CpuLevel>(8).fill("normal"));
  bySeat(eight, 8);
  lively(eight, 8);

  const four = runAll("4 Normal (the default field)", n(400), () => Array<CpuLevel>(4).fill("normal"));
  bySeat(four, 4);
  lively(four, 4);
});
