import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { mulberry32, shuffle } from "@warrick/kit/shared/rng";
import { it } from "vitest";
import { SKILLS, aiStats } from "../../src/shared/ai";
import { TICK_HZ, roundPlan } from "../../src/shared/constants";
import { SECTIONS } from "../../src/shared/sections";
import {
  SOLO_LIMIT,
  addTiming,
  cpuMatch,
  mindless,
  newTiming,
  percentile,
  soloSection,
  type MatchResult,
  type Timing,
} from "./rounds";

/**
 * Last Legs' CPU measurement: CPU-only matches and runs of single sections on pinned seeds,
 * headless. Run it with `npm run measure -w games/last-legs`; `MEASURE_SCALE=0.25` runs a quarter
 * as many. It prints tables and asserts nothing: the README records what it found.
 */

// The worker tsconfig has no Node types; this is all of `process` the measurement uses.
declare const process: { env: Record<string, string | undefined> };

const SCALE = Number(process.env.MEASURE_SCALE ?? 1);
const n = (count: number): number => Math.max(3, Math.round(count * SCALE));
const LEVELS: CpuLevel[] = ["hard", "normal", "easy"];
const DS = [0.2, 0.6, 1];

const pct = (a: number, b: number): string => (b ? ((100 * a) / b).toFixed(0) + "%" : "-");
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

function chi2Line(chi2: number, df: number): string {
  return `chi-square ${f2(chi2)} on ${df} df (5% point ${CHI2_5[df]}): ${chi2 < CHI2_5[df] ? "within chance" : "NOT within chance"}`;
}

function median(xs: number[]): number {
  if (!xs.length) return NaN;
  const s = xs.slice().sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

function runMatches(name: string, count: number, levelsOf: (m: number) => CpuLevel[]): MatchResult[] {
  const out: MatchResult[] = [];
  const t0 = performance.now();
  for (let m = 0; m < count; m++) out.push(cpuMatch(levelsOf(m), 5000 + m * 7919));
  const t = newTiming();
  for (const r of out) addTiming(t, r.timing);
  console.log(
    `\n${name}: ${count} matches, ${f1(t.ticks / TICK_HZ / count)} game-seconds each (with each round's last moment), ${f1((performance.now() - t0) / 1000)} s to simulate`,
  );
  const rounds = out[0].roundTicks.length;
  const lines: string[] = [];
  for (let r = 0; r < rounds; r++) {
    const len = out.map((m) => m.roundTicks[r] / TICK_HZ);
    const first = out.map((m) => m.firstTicks[r]).filter((x) => x >= 0);
    const none = out.length - first.length;
    const at = f1(median(first.map((x) => x / TICK_HZ)));
    lines.push(
      `${r === rounds - 1 ? "final" : `round ${r + 1}`} ${f1(median(len))} s (first across at ${at} s${none ? `, ${none} with nobody across` : ""})`,
    );
  }
  console.log(`  median lengths, start to decided: ${lines.join("; ")}`);
  return out;
}

/** Match wins and how far each level gets. */
function byLevel(matches: MatchResult[]): void {
  const rounds = roundPlan(8).length;
  const head = ["level", "runners", "wins", "wins/runner"];
  for (let r = 0; r < rounds; r++) head.push(r === rounds - 1 ? "out in final" : `out in round ${r + 1}`);
  head.push("rounds won (avg)", "dives/round", "shoves/round", "shoved/round", "falls after own dive/round");
  const rows: (string | number)[][] = [head];
  for (const lv of LEVELS) {
    let runners = 0;
    let wins = 0;
    let roundsWon = 0;
    const outIn = new Array<number>(rounds).fill(0);
    for (const m of matches)
      m.levels.forEach((l, s) => {
        if (l !== lv) return;
        runners++;
        if (m.winner === s) wins++;
        else outIn[m.out[s]]++;
        roundsWon += m.out[s];
      });
    if (!runners) continue;
    /** Per runner per round it ran. */
    const per = (f: (m: MatchResult) => number[]) => {
      let sum = 0;
      let ran = 0;
      for (const m of matches)
        m.levels.forEach((l, s) => {
          if (l !== lv) return;
          sum += f(m)[s];
          ran += m.ran[s];
        });
      return f2(sum / ran);
    };
    rows.push([
      lv,
      runners,
      wins,
      pct(wins, runners),
      ...outIn.map((o) => pct(o, runners)),
      f2(roundsWon / runners),
      per((m) => m.dives),
      per((m) => m.shoves),
      per((m) => m.shoved),
      per((m) => m.diveFalls),
    ]);
  }
  table(rows);
}

/** Wins and going through in round 1 by starting place in round 1, with chi-squares. */
function byGrid(matches: MatchResult[]): void {
  const places = 8;
  const wins = new Array<number>(places).fill(0);
  const through = new Array<number>(places).fill(0);
  for (const m of matches) {
    m.grid0.forEach((slot, place) => {
      if (m.winner === slot) wins[place]++;
      if (m.through0[slot]) through[place]++;
    });
  }
  const count = matches.length;
  table([
    ["round-1 grid place (1 = front)", ...wins.map((_, i) => i + 1)],
    ["won the match", ...wins],
    ["went through round 1", ...through.map((t) => pct(t, count))],
  ]);
  const ew = count / places;
  const chiWins = wins.reduce((a, w) => a + ((w - ew) * (w - ew)) / ew, 0);
  console.log(`  wins by place: ${chi2Line(chiWins, places - 1)}`);
  // Through or not, by place: a 2 × 8 table.
  const totalThrough = through.reduce((a, b) => a + b, 0);
  const et = totalThrough / places;
  const eo = count - et;
  const chiThrough = through.reduce((a, t) => a + ((t - et) * (t - et)) / et + ((count - t - eo) * (count - t - eo)) / eo, 0);
  console.log(`  through round 1 by place: ${chi2Line(chiThrough, places - 1)}`);
}

function cost(name: string, t: Timing, pilots: number): void {
  const perPilotTick = t.pilotMs / t.pilotTicks;
  console.log(
    `  ${name}: pilots ${f2((perPilotTick * 1000).valueOf())} µs a pilot a tick → ${f2(perPilotTick * 7)} ms a tick, ${f1(perPilotTick * 7 * TICK_HZ)} ms a game-second for 7 pilots; ` +
      `world step ${f2((t.worldMs / t.ticks) * 1000)} µs a tick` +
      (pilots > 1
        ? `; ticks of the whole field (${pilots} pilots): median ${f2(percentile(t, 0.5))} ms, 99th percentile ${f2(percentile(t, 0.99))} ms`
        : ""),
  );
}

it("measures the CPUs", () => {
  console.log("Last Legs: CPU-only matches and sections, pinned seeds.");
  console.log(
    "Levels: " +
      LEVELS.map((lv) => {
        const s = SKILLS[lv];
        return `${lv} (thinks every ${s.every} ticks, looks ${s.horizon} ahead, ${Math.min(s.plans, 99)} plans)`;
      }).join(", "),
  );

  // ---- Each section on its own.
  const SEEDS = n(30);
  console.log(
    `\nEach section alone, ${SEEDS} seeds per level and difficulty: got through (in ${SOLO_LIMIT} s), median seconds through it, falls and knocks per run.`,
  );
  const soloTiming = newTiming();
  const rows: (string | number)[][] = [["section", "d", ...LEVELS.flatMap((lv) => [`${lv} thru`, "med s", "falls", "knocks"])]];
  const worst: string[] = [];
  for (const s of SECTIONS) {
    for (const d of DS) {
      const row: (string | number)[] = [s.id, d];
      for (const lv of LEVELS) {
        let thru = 0;
        let falls = 0;
        let knocks = 0;
        const times: number[] = [];
        for (let k = 0; k < SEEDS; k++) {
          const run = soloSection(s.id, d, lv, 300 + k * 101, soloTiming);
          if (run.through) {
            thru++;
            times.push(run.ticks / TICK_HZ);
          } else worst.push(`${s.id} d=${d} ${lv} seed ${300 + k * 101}`);
          falls += run.falls;
          knocks += run.knocks;
        }
        row.push(pct(thru, SEEDS), f1(median(times)), f2(falls / SEEDS), f2(knocks / SEEDS));
      }
      rows.push(row);
    }
  }
  table(rows);
  if (worst.length) console.log(`  didn't get through: ${worst.join("; ")}`);
  cost("alone", soloTiming, 1);

  // ---- What a section asks for.
  const M = n(12);
  console.log(
    `\nWithout a pilot, ${M} seeds: holding right, and running while jumping at every edge (got through in 30 s, falls and knocks per run).`,
  );
  const mrows: (string | number)[][] = [["section", "d", "hold: thru", "falls", "knocks", "edge: thru", "falls", "knocks"]];
  for (const s of SECTIONS) {
    for (const d of DS) {
      const row: (string | number)[] = [s.id, d];
      for (const edge of [false, true]) {
        let thru = 0;
        let falls = 0;
        let knocks = 0;
        for (let k = 0; k < M; k++) {
          const run = mindless(s.id, d, 300 + k * 101, edge);
          if (run.through) thru++;
          falls += run.falls;
          knocks += run.knocks;
        }
        row.push(pct(thru, M), f1(falls / M), f1(knocks / M));
      }
      mrows.push(row);
    }
  }
  table(mrows);

  // ---- Matches.
  const all = newTiming();
  const mixed = runMatches("Mixed fields of 8: 3 hard, 3 normal, 2 easy, slots shuffled", n(300), (m) => {
    const lv: CpuLevel[] = ["hard", "hard", "hard", "normal", "normal", "normal", "easy", "easy"];
    return shuffle(mulberry32(m * 13 + 1), lv);
  });
  byLevel(mixed);
  for (const m of mixed) addTiming(all, m.timing);

  for (const lv of LEVELS) {
    const one = runMatches(`Fields of 8 ${lv}`, n(lv === "normal" ? 300 : 150), () => Array<CpuLevel>(8).fill(lv));
    byGrid(one);
    byLevel(one);
    for (const m of one) addTiming(all, m.timing);
  }

  console.log("\nCost (wall time on this machine):");
  cost("all the matches", all, 8);
  const picks = aiStats.picks;
  const taken = picks.reduce((a, b) => a + (b ?? 0), 0);
  console.log(
    `  ${aiStats.thoughts} thoughts; a new plan was taken in ${pct(taken, aiStats.thoughts)} of them (the rest kept on in the air). ` +
      `Taken: keep on with its own ${pct(picks[picks.length - 1] ?? 0, taken)}, ` +
      picks
        .slice(0, -1)
        .map((k, i) => `#${i} ${pct(k ?? 0, taken)}`)
        .join(", "),
  );
});
