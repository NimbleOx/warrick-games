import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { it } from "vitest";
import { SKILLS, type Skill } from "../../src/shared/ai";
import { COURSES, type Course } from "../../src/shared/courses";
import { CAUSE_NAMES } from "../../src/shared/sim";
import { cpuRace, type RaceStats } from "./races";

/**
 * Slippery Slope's CPU measurement: CPU-only races on pinned seeds, headless. Run it with
 * `npm run measure -w games/slippery-slope`; `MEASURE_SCALE=0.25` runs a quarter of the races,
 * `MEASURE_ONLY=times`, `mixed` or `fair` one part. It prints tables and asserts nothing: the CPU
 * riders' section of CLAUDE.md and the README's "Measuring the CPUs" record what it found.
 */

// The worker tsconfig has no Node types; this is all of `process` the measurement uses.
declare const process: { env: Record<string, string | undefined> };

const SCALE = Number(process.env.MEASURE_SCALE ?? 1);
const n = (races: number): number => Math.max(3, Math.round(races * SCALE));
const LEVELS: CpuLevel[] = ["hard", "normal", "easy"];

const sec = (ticks: number): string => (ticks / 60).toFixed(2);
const pct = (a: number, b: number): string => (b ? ((100 * a) / b).toFixed(1) + "%" : "-");
const f1 = (x: number): string => x.toFixed(1);
const f2 = (x: number): string => x.toFixed(2);
const median = (xs: number[]): number => {
  const s = xs.slice().sort((a, b) => a - b);
  return s.length ? s[s.length >> 1] : 0;
};
const sum = <T>(xs: T[], f: (x: T) => number): number => xs.reduce((a, x) => a + f(x), 0);

function table(rows: (string | number)[][]): void {
  const cols = rows[0].length;
  const w = Array.from({ length: cols }, (_, c) => Math.max(...rows.map((r) => String(r[c]).length)));
  for (const r of rows)
    console.log("  " + r.map((v, c) => (c === 0 ? String(v).padEnd(w[c]) : String(v).padStart(w[c]))).join("  "));
}

/** Upper 5% point of chi-square on 7 degrees of freedom. */
const CHI2_5_7 = 14.07;

/** Chi-square's upper tail, for small whole degrees of freedom (series for the incomplete gamma). */
function chi2p(x: number, k: number): number {
  const a = k / 2;
  const z = x / 2;
  if (z <= 0) return 1;
  let total = 1 / a;
  let term = 1 / a;
  for (let i = 1; i < 5000; i++) {
    term *= z / (a + i);
    total += term;
    if (term < total * 1e-12) break;
  }
  const lgamma = (v: number): number => {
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
  const lower = Math.exp(a * Math.log(z) - z - lgamma(a)) * total;
  return Math.max(0, Math.min(1, 1 - lower));
}

function runAll(count: number, levelsOf: (r: number) => CpuLevel[], course: (r: number) => Course, seed0: number): RaceStats[] {
  const out: RaceStats[] = [];
  for (let r = 0; r < count; r++) out.push(cpuRace(levelsOf(r), seed0 + r * 31, course(r)));
  return out;
}

function cost(name: string, races: RaceStats[]): void {
  const ms = sum(races, (s) => s.ms);
  const pilot = sum(races, (s) => s.pilotMs);
  const sledTicks = sum(races, (s) => s.levels.length * (s.ended + 180));
  console.log(
    `\n${name}: ${races.length} races, ${f1(ms / 1000)} s to simulate (${f1(ms / races.length)} ms a race, ` +
      `${pct(pilot, ms)} of it the pilots: ${f2((pilot * 1000) / sledTicks)} µs a sled a tick)`,
  );
}

/** The fastest run found on a course: one sled, thinking every tick, no wander or noise, at paces swept from 0.9 to 1.6. */
function fastest(course: Course): { time: number; pace: number } {
  let best = { time: Infinity, pace: 0 };
  for (let pace = 0.9; pace <= 1.6001; pace += 0.025) {
    const skill: Skill = { ...SKILLS.hard, think: 1, pace, wander: 0, wobble: 0, errors: 0 };
    const st = cpuRace(["hard"], 1, course, { skills: [skill] });
    if (st.fin[0] && st.fin[0] < best.time) best = { time: st.fin[0], pace };
  }
  return best;
}

/** Each slot's numbers for a level, over the races: [runs, finished, wipeouts by cause, kicks, straight landings, gates, hops, live, powder, still]. */
function byLevel(races: RaceStats[], level: CpuLevel) {
  const o = {
    runs: 0,
    fins: [] as number[],
    causes: [0, 0, 0, 0, 0],
    kicks: 0,
    straights: 0,
    gates: 0,
    hops: 0,
    live: 0,
    powder: 0,
    still: 0,
    towed: 0,
  };
  for (const r of races)
    r.levels.forEach((l, s) => {
      if (l !== level) return;
      o.runs++;
      if (r.fin[s]) o.fins.push(r.fin[s]);
      r.causesBy[s].forEach((c, i) => (o.causes[i] += c));
      o.kicks += r.kicks[s];
      o.straights += r.straights[s];
      o.gates += r.gates[s];
      o.hops += r.hops[s];
      o.live += r.liveBy[s];
      o.powder += r.powderBy[s];
      o.still += r.stillBy[s];
      o.towed += r.towed[s];
    });
  return o;
}

/** Run times by course and level: the fastest found, Hard alone, and fields of six of a level. */
function times(): void {
  const races = n(90);
  console.log(`\nRun times (s) by course and level. Fastest found: one sled thinking every tick, the pace swept.`);
  console.log(`Alone: one sled of the level. Field: ${races} races of 6 of the level (${races * 6} runs), every run.`);
  const rows: (string | number)[][] = [
    ["course", "fastest (pace)", "level", "alone", "vs fastest", "median", "best", "worst", "dnf", "vs next up", "vs fastest"],
  ];
  const feats: (string | number)[][] = [
    [
      "course",
      "level",
      "falls/run",
      "tree/rock/log/landing",
      "kicks/run",
      "straight",
      "gates/run",
      "hops/run",
      "towed",
      "powder",
      "still",
    ],
  ];
  for (const course of COURSES) {
    const ref = fastest(course);
    const med: Record<string, number> = {};
    const cells: (string | number)[][] = [];
    for (const level of LEVELS) {
      const alone = cpuRace([level], 7, course);
      const field = runAll(
        races,
        () => Array<CpuLevel>(6).fill(level),
        () => course,
        5000,
      );
      const o = byLevel(field, level);
      med[level] = median(o.fins);
      const up = level === "normal" ? med.hard : level === "easy" ? med.normal : 0;
      cells.push([
        level,
        sec(alone.fin[0]),
        "+" + pct(alone.fin[0] - ref.time, ref.time),
        sec(med[level]),
        sec(Math.min(...o.fins)),
        sec(Math.max(...o.fins)),
        o.runs - o.fins.length,
        up ? "+" + pct(med[level] - up, up) : "",
        "+" + pct(med[level] - ref.time, ref.time),
      ]);
      const falls = sum(o.causes, (x) => x);
      feats.push([
        course.name,
        level,
        f2(falls / o.runs),
        o.causes.slice(1).join("/"),
        f2(o.kicks / o.runs),
        pct(o.straights, o.kicks),
        f2(o.gates / o.runs),
        f2(o.hops / o.runs),
        pct(o.towed, o.live),
        pct(o.powder, o.live),
        pct(o.still, o.live),
      ]);
    }
    cells.forEach((c, i) => rows.push([i ? "" : course.name, i ? "" : `${sec(ref.time)} (${f2(ref.pace)})`, ...c]));
  }
  table(rows);
  console.log(`\nOn the way down, by course and level (the same fields). "straight": straight landings off kickers taken.`);
  table(feats);
}

/** Mixed races: 2 Easy, 2 Normal, 2 Hard, the grid dealt at random, on every course in turn. */
function mixed(): void {
  const levels: CpuLevel[] = ["easy", "easy", "normal", "normal", "hard", "hard"];
  const races = runAll(
    n(300),
    () => levels,
    (r) => COURSES[r % COURSES.length],
    20000,
  );
  cost("Mixed races (2 Easy, 2 Normal, 2 Hard, grid dealt at random, the three courses in turn)", races);
  const rows: (string | number)[][] = [["level", "sleds", "wins", "wins/race", "mean place", "podiums", "falls/run", "dnf"]];
  for (const lv of LEVELS) {
    let sleds = 0;
    let wins = 0;
    let place = 0;
    let podium = 0;
    let falls = 0;
    let dnf = 0;
    for (const r of races)
      r.levels.forEach((l, s) => {
        if (l !== lv) return;
        sleds++;
        const p = r.order.indexOf(s) + 1;
        place += p;
        if (p === 1) wins++;
        if (p <= 3) podium++;
        falls += r.falls[s];
        if (!r.fin[s]) dnf++;
      });
    rows.push([lv, sleds, wins, pct(wins, races.length), f2(place / sleds), pct(podium, sleds), f2(falls / sleds), dnf]);
  }
  table(rows);
  // Head to head: how often a sled of one level finished ahead of one of another.
  const beat = (a: CpuLevel, b: CpuLevel): string => {
    let won = 0;
    let all = 0;
    for (const r of races)
      r.levels.forEach((la, sa) => {
        if (la !== a) return;
        r.levels.forEach((lb, sb) => {
          if (lb !== b) return;
          all++;
          if (r.order.indexOf(sa) < r.order.indexOf(sb)) won++;
        });
      });
    return pct(won, all);
  };
  console.log(
    `  head to head: Normal ahead of a Hard ${beat("normal", "hard")}, Easy ahead of a Normal ${beat("easy", "normal")}, ` +
      `Easy ahead of a Hard ${beat("easy", "hard")}`,
  );
  lively(races);
}

/** Wins by slot (a chi-square: slots must be fair) and by grid place (what the front row is worth), eight Normals. */
function fairness(): void {
  const races = runAll(
    n(400),
    () => Array<CpuLevel>(8).fill("normal"),
    (r) => COURSES[r % COURSES.length],
    40000,
  );
  cost("8 Normals (grid dealt at random, the three courses in turn)", races);
  const bySlot = new Array<number>(8).fill(0);
  const byGrid = new Array<number>(8).fill(0);
  for (const r of races) {
    const w = r.order[0];
    if (!r.fin[w]) continue;
    bySlot[w]++;
    byGrid[r.grid[w]]++;
  }
  const decided = sum(bySlot, (x) => x);
  const chi = (xs: number[]): number => sum(xs, (x) => (x - decided / 8) ** 2 / (decided / 8));
  table([
    ["slot", ...bySlot.map((_, i) => i)],
    ["wins", ...bySlot],
  ]);
  const cs = chi(bySlot);
  console.log(
    `  chi-square ${f2(cs)} on 7 df (5% point ${CHI2_5_7}), p = ${chi2p(cs, 7).toFixed(3)}: ${cs < CHI2_5_7 ? "level within chance" : "NOT level"}`,
  );
  table([
    ["grid place", ...byGrid.map((_, i) => (i ? i + 1 : "pole"))],
    ["wins", ...byGrid],
  ]);
  const cg = chi(byGrid);
  const front = byGrid[0] + byGrid[1] + byGrid[2] + byGrid[3];
  console.log(
    `  by grid place: chi-square ${f2(cg)}, p = ${chi2p(cg, 7).toFixed(3)}; pole wins ${pct(byGrid[0], decided)} (an even share is 12.5%), ` +
      `the front row ${pct(front, decided)}`,
  );
  for (const c of COURSES) {
    const mine = races.filter((_, i) => COURSES[i % COURSES.length] === c);
    const gaps = mine.map((r) => {
      const fins = r.fin.filter((f) => f > 0).sort((a, b) => a - b);
      return fins.length > 1 ? fins[1] - fins[0] : 0;
    });
    console.log(
      `  ${c.name}: lead changes a race ${f1(sum(mine, (r) => r.leadChanges) / mine.length)}, ` +
        `first to second at the line median ${sec(median(gaps))} s`,
    );
  }
  lively(races);
}

/** Close racing or a procession; wipeouts, the powder, banks, time nearly still. */
function lively(races: RaceStats[]): void {
  const count = races.length;
  const spreads = races.map((r) => {
    const fins = r.fin.filter((f) => f > 0).sort((a, b) => a - b);
    return { second: fins.length > 1 ? fins[1] - fins[0] : 0, last: fins.length > 1 ? fins[fins.length - 1] - fins[0] : 0 };
  });
  const finished = sum(races, (r) => r.fin.filter((f) => f > 0).length);
  const sleds = sum(races, (r) => r.levels.length);
  console.log(
    `  finished ${pct(finished, sleds)} of sleds; first to second at the line: median ${sec(median(spreads.map((s) => s.second)))} s ` +
      `(under 0.5 s in ${pct(spreads.filter((s) => s.second < 30).length, count)}); first to last: median ${sec(median(spreads.map((s) => s.last)))} s`,
  );
  console.log(
    `  lead changes a race ${f1(sum(races, (r) => r.leadChanges) / count)} (races with none ${pct(races.filter((r) => r.leadChanges === 0).length, count)}); ` +
      `places changed a race ${f1(sum(races, (r) => r.passes) / count)}`,
  );
  const live = sum(races, (r) => r.live);
  console.log(
    `  wipeouts a race ${f2(sum(races, (r) => sum(r.causes, (x) => x)) / count)} (${CAUSE_NAMES.slice(1).join(" / ")}: ` +
      `${[1, 2, 3, 4].map((i) => f2(sum(races, (r) => r.causes[i]) / count)).join(" / ")}); bank knocks a race ${f2(sum(races, (r) => r.banks) / count)}; ` +
      `in the powder ${pct(
        sum(races, (r) => r.powder),
        live,
      )}, nearly still ${pct(
        sum(races, (r) => r.still),
        live,
      )} of the time`,
  );
}

it("measures the CPUs", () => {
  console.log("Slippery Slope: CPU-only races on pinned seeds.");
  const only = process.env.MEASURE_ONLY;
  if (!only || only === "times") times();
  if (!only || only === "mixed") mixed();
  if (!only || only === "fair") fairness();
});
