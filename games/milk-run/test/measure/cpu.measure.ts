import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { it } from "vitest";
import { SKILLS, type Skill } from "../../src/shared/ai";
import { ITEM_NAMES } from "../../src/shared/sim";
import { TRACKS, type Track } from "../../src/shared/tracks";
import { cpuRace, type RaceStats } from "./races";

/**
 * Milk Run's CPU measurement: CPU-only races on pinned seeds, headless. Run it with
 * `npm run measure -w games/milk-run`; `MEASURE_SCALE=0.25` runs a quarter of the races. It prints
 * tables and asserts nothing (`MEASURE_ONLY=laps`, `mixed` or `fair` runs one part): the CPU drivers' section of CLAUDE.md records what it found.
 */

// The worker tsconfig has no Node types; this is all of `process` the measurement uses.
declare const process: { env: Record<string, string | undefined> };

const SCALE = Number(process.env.MEASURE_SCALE ?? 1);
const n = (races: number): number => Math.max(3, Math.round(races * SCALE));
const LAPS = 3;

const sec = (ticks: number): string => (ticks / 60).toFixed(2);
const pct = (a: number, b: number): string => (b ? ((100 * a) / b).toFixed(1) + "%" : "-");
const f1 = (x: number): string => x.toFixed(1);
const f2 = (x: number): string => x.toFixed(2);
const median = (xs: number[]): number => {
  const s = xs.slice().sort((a, b) => a - b);
  return s.length ? s[s.length >> 1] : 0;
};

function table(rows: (string | number)[][]): void {
  const cols = rows[0].length;
  const w = Array.from({ length: cols }, (_, c) => Math.max(...rows.map((r) => String(r[c]).length)));
  for (const r of rows)
    console.log("  " + r.map((v, c) => (c === 0 ? String(v).padEnd(w[c]) : String(v).padStart(w[c]))).join("  "));
}

/** Upper 5% points of chi-square, by degrees of freedom. */
const CHI2_5 = [0, 3.84, 5.99, 7.81, 9.49, 11.07, 12.59, 14.07];

/** Chi-square's upper tail, for small whole degrees of freedom (series for the incomplete gamma). */
function chi2p(x: number, k: number): number {
  const a = k / 2;
  const z = x / 2;
  if (z <= 0) return 1;
  let sum = 1 / a;
  let term = 1 / a;
  for (let i = 1; i < 300; i++) {
    term *= z / (a + i);
    sum += term;
    if (term < sum * 1e-12) break;
  }
  const lgamma = (v: number): number => {
    // Lanczos, for the small values used here.
    const g = [
      676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012,
      9.9843695780195716e-6, 1.5056327351493116e-7,
    ];
    let s = 0.99999999999980993;
    const vv = v - 1;
    for (let i = 0; i < 8; i++) s += g[i] / (vv + i + 1);
    const t = vv + 7.5;
    return 0.5 * Math.log(2 * Math.PI) + (vv + 0.5) * Math.log(t) - t + Math.log(s);
  };
  const lower = Math.exp(a * Math.log(z) - z - lgamma(a)) * sum;
  return Math.max(0, Math.min(1, 1 - lower));
}

function runAll(count: number, levelsOf: (r: number) => CpuLevel[], track: (r: number) => Track, seed0: number): RaceStats[] {
  const out: RaceStats[] = [];
  for (let r = 0; r < count; r++) out.push(cpuRace(levelsOf(r), seed0 + r * 31, track(r), LAPS));
  return out;
}

function cost(name: string, races: RaceStats[]): void {
  const ms = races.reduce((a, s) => a + s.ms, 0);
  const pilot = races.reduce((a, s) => a + s.pilotMs, 0);
  const floatTicks = races.reduce((a, s) => a + s.levels.length * (s.ended + 180), 0);
  console.log(
    `\n${name}: ${races.length} races of ${LAPS} laps, ${f1(ms / 1000)} s to simulate (${f1(ms / races.length)} ms a race, ` +
      `${pct(pilot, ms)} of it the pilots: ${f2((pilot * 1000) / floatTicks)} µs a float a tick)`,
  );
}

/** The fastest lap found on a track: one float, no pickups, thinking every tick, at paces from 1 to 1.5. */
function fastest(track: Track): { lap: number; pace: number } {
  let best = { lap: Infinity, pace: 0 };
  for (let pace = 1; pace <= 1.5001; pace += 0.05) {
    const skill: Skill = { ...SKILLS.hard, think: 1, pace, wander: 0 };
    const st = cpuRace(["hard"], 1, track, LAPS, { skills: [skill], noItems: true });
    if (st.best[0] && st.best[0] < best.lap) best = { lap: st.best[0], pace };
  }
  return best;
}

/** Lap times by level and track: alone with no pickups, and in a field of six of the level. */
function lapTimes(): void {
  console.log("\nLap times (s) by track and level. Alone: one float, no pickups, 3 laps, its best lap.");
  console.log("Field: 6 of the level with pickups, every lap of every float (median, best), and against Hard's median.");
  const rows: (string | number)[][] = [
    ["track", "fastest found", "level", "alone", "vs fastest", "field median", "field best", "vs Hard", "walls/race", "verge"],
  ];
  const races = n(30);
  for (const track of TRACKS) {
    const ref = fastest(track);
    const med: Record<string, number> = {};
    const cells: (string | number)[][] = [];
    for (const level of ["hard", "normal", "easy"] as CpuLevel[]) {
      const alone = cpuRace([level], 7, track, LAPS, { noItems: true });
      const field = runAll(
        races,
        () => Array<CpuLevel>(6).fill(level),
        () => track,
        5000,
      );
      const laps = field.flatMap((s) => s.laps.flat());
      med[level] = median(laps);
      const walls = field.reduce((a, s) => a + s.walls, 0) / races;
      const verge = field.reduce((a, s) => a + s.verge, 0);
      const live = field.reduce((a, s) => a + s.live, 0);
      cells.push([
        level,
        sec(alone.best[0]),
        "+" + pct(alone.best[0] - ref.lap, ref.lap),
        sec(med[level]),
        sec(Math.min(...laps)),
        level === "hard" ? "" : "+" + pct(med[level] - med.hard, med.hard),
        f1(walls),
        pct(verge, live),
      ]);
    }
    cells.forEach((c, i) => rows.push([i ? "" : track.name, i ? "" : `${sec(ref.lap)} (pace ${f2(ref.pace)})`, ...c]));
    const e = med.easy;
    const nn = med.normal;
    console.log(`  ${track.name}: Easy is ${pct(e - nn, nn)} slower a lap than Normal`);
  }
  table(rows);
}

/** Mixed races: 2 Easy, 2 Normal, 2 Hard, the grid dealt at random, on every track in turn. */
function mixed(): void {
  const levels: CpuLevel[] = ["easy", "easy", "normal", "normal", "hard", "hard"];
  const races = runAll(
    n(300),
    () => levels,
    (r) => TRACKS[r % 3],
    20000,
  );
  cost("Mixed races (2 Easy, 2 Normal, 2 Hard, grid dealt at random, the three tracks in turn)", races);
  const rows: (string | number)[][] = [["level", "floats", "wins", "wins/float", "mean place", "podiums", "median lap"]];
  for (const lv of ["hard", "normal", "easy"] as CpuLevel[]) {
    let floats = 0;
    let wins = 0;
    let place = 0;
    let podium = 0;
    const laps: number[] = [];
    for (const r of races)
      r.levels.forEach((l, s) => {
        if (l !== lv) return;
        floats++;
        const p = r.order.indexOf(s) + 1;
        place += p;
        if (p === 1) wins++;
        if (p <= 3) podium++;
        laps.push(...r.laps[s]);
      });
    rows.push([lv, floats, wins, pct(wins, floats), f2(place / floats), pct(podium, floats), sec(median(laps))]);
  }
  table(rows);
  lively(races);
}

/** Wins by slot (with a chi-square: slots must be fair) and by grid place (what pole is worth). */
function fairness(): void {
  const races = runAll(
    n(400),
    () => Array<CpuLevel>(8).fill("normal"),
    (r) => TRACKS[r % 3],
    40000,
  );
  cost("8 Normal (grid dealt at random, the three tracks in turn)", races);
  const bySlot = new Array<number>(8).fill(0);
  const byGrid = new Array<number>(8).fill(0);
  for (const r of races) {
    const w = r.order[0];
    if (!r.fin[w]) continue;
    bySlot[w]++;
    byGrid[r.grid[w]]++;
  }
  const decided = bySlot.reduce((a, b) => a + b, 0);
  const chi = (xs: number[]): number => xs.reduce((a, x) => a + (x - decided / 8) ** 2 / (decided / 8), 0);
  table([
    ["slot", ...bySlot.map((_, i) => i)],
    ["wins", ...bySlot],
  ]);
  const cs = chi(bySlot);
  console.log(
    `  chi-square ${f2(cs)} on 7 df (5% point ${CHI2_5[7]}), p = ${chi2p(cs, 7).toFixed(3)}: ${cs < CHI2_5[7] ? "level within chance" : "NOT level"}`,
  );
  table([
    ["grid place", ...byGrid.map((_, i) => (i ? i + 1 : "pole"))],
    ["wins", ...byGrid],
  ]);
  const cg = chi(byGrid);
  console.log(
    `  by grid place: chi-square ${f2(cg)}, p = ${chi2p(cg, 7).toFixed(3)}; pole wins ${pct(byGrid[0], decided)} (an even share is 12.5%)`,
  );
  lively(races);
}

/** Close racing or a procession; hits, pickups, the verge and walls, time nearly still. */
function lively(races: RaceStats[]): void {
  const count = races.length;
  const sum = (f: (r: RaceStats) => number): number => races.reduce((a, r) => a + f(r), 0);
  const spreads = races.map((r) => {
    const fins = r.fin.filter((f) => f > 0).sort((a, b) => a - b);
    return { second: fins.length > 1 ? fins[1] - fins[0] : 0, last: fins.length > 1 ? fins[fins.length - 1] - fins[0] : 0 };
  });
  const finished = sum((r) => r.fin.filter((f) => f > 0).length);
  const floats = sum((r) => r.levels.length);
  console.log(
    `  finished ${pct(finished, floats)} of floats; gap to 2nd at the line: median ${sec(median(spreads.map((s) => s.second)))} s; ` +
      `first to last: median ${sec(median(spreads.map((s) => s.last)))} s; lead changes a race ${f1(sum((r) => r.leadChanges) / count)} ` +
      `(races with none ${pct(races.filter((r) => r.leadChanges === 0).length, count)}); places changed a race ${f1(sum((r) => r.passes) / count)}`,
  );
  const hits = sum((r) => r.hits);
  console.log(
    `  hits a race ${f1(hits / count)}: ${ITEM_NAMES[2]} ${f1(sum((r) => r.hitsBy[0]) / count)}, ${ITEM_NAMES[3]} ${f1(sum((r) => r.hitsBy[1]) / count)}; ` +
      `taken by ${ITEM_NAMES[4]} ${f1(sum((r) => r.shielded) / count)}`,
  );
  table([
    ["a race", ...ITEM_NAMES.slice(1)],
    ["taken", ...[1, 2, 3, 4].map((i) => f1(sum((r) => r.pickupsBy[i]) / count))],
    ["used", ...[1, 2, 3, 4].map((i) => f1(sum((r) => r.usesBy[i]) / count))],
  ]);
  const live = sum((r) => r.live);
  console.log(
    `  wall knocks a race ${f1(sum((r) => r.walls) / count)}; on the verge ${pct(
      sum((r) => r.verge),
      live,
    )} of the time; ` +
      `nearly still (under 30 units/s) ${pct(
        sum((r) => r.still),
        live,
      )}`,
  );
}

it("measures the CPUs", () => {
  console.log("Milk Run: CPU-only races on pinned seeds.");
  const only = process.env.MEASURE_ONLY;
  if (!only || only === "laps") lapTimes();
  if (!only || only === "mixed") mixed();
  if (!only || only === "fair") fairness();
});
