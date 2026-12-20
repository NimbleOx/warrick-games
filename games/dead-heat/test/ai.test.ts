// The CPU runners. The quick tests check what holds whatever the tuning, on pinned seeds: the same
// seed runs the same, the levels come out in order over a batch, a pilot copes with a drop added
// mid-run and with coming back from a crash, and it stays cheap. The measurements
// (MEASURE=1, or MEASURE=<n>, npx vitest run test/ai.test.ts --silent=false) run each level alone
// over n courses (default 300), with no drops and with every drop on it, then n whole CPU-only
// matches through the race's own rules: mixed levels, and every seat at one level for seat
// balance. One course, or one match, says little about a CPU's strength.
import { describe, expect, test } from "vitest";
import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { mulberry32, shuffle } from "@warrick/kit/shared/rng";
import { createPilot, pilotHeld } from "../src/shared/ai";
import { DEFAULT_SETTINGS, pointsFor, roundSeed } from "../src/shared/protocol";
import { runCpuRound, type RaceResult } from "../src/shared/race";
import { solve } from "../src/shared/solver";
import { LIVES, TICK_HZ } from "../src/shared/constants";
import { courseOf, makeCourse, type Course } from "../src/shared/course";
import { E_BACK, E_CRASHED, E_PICKUP, E_SOLID, hash, isRunning, lastedTicks, newRunner, step } from "../src/shared/runner";

const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const LEVELS: CpuLevel[] = ["easy", "normal", "hard"];

interface Run {
  level: CpuLevel;
  seed: number;
  /** Ticks lasted (to the last crash if out, else the finish). */
  lasted: number;
  finished: boolean;
  /** Ticks it crashed on. */
  crashes: number[];
  pickups: number;
  /** Hashes of its state every 60 ticks, to compare two runs. */
  trail: number[];
  /** Time in `pilotHeld`: total and worst call, ms; and how many calls. */
  ms: number;
  worst: number;
  calls: number;
}

/**
 * One CPU alone on a course with 3 lives. With `allDrops`, every pickup's drop lands on it, added
 * as the room would settle it (just after the pickup can no longer be touched).
 */
function runAlone(level: CpuLevel, course: Course, seed: number, allDrops: boolean): Run {
  const pilot = createPilot(level, seed);
  const r = newRunner();
  const drops: number[] = [];
  const out: Run = { level, seed, lasted: 0, finished: false, crashes: [], pickups: 0, trail: [], ms: 0, worst: 0, calls: 0 };
  while (isRunning(r)) {
    if (allDrops) for (const p of course.pickups) if (p.until + 1 === r.tick) drops.push(p.i);
    const t0 = performance.now();
    const held = pilotHeld(pilot, course, r, drops);
    const dt = performance.now() - t0;
    out.ms += dt;
    out.worst = Math.max(out.worst, dt);
    out.calls++;
    const ev = step(course, r, held, drops);
    if (ev & E_CRASHED) out.crashes.push(r.tick);
    if (ev & E_PICKUP) out.pickups++;
    if (r.tick % 60 === 0) out.trail.push(hash(r));
  }
  out.lasted = lastedTicks(r, course);
  out.finished = r.phase === "done";
  return out;
}

const courses = new Map<number, Course>();
function courseFor(seed: number): Course {
  let c = courses.get(seed);
  if (!c) courses.set(seed, (c = makeCourse(seed, { pickups: true })));
  return c;
}

const mean = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
const quantile = (xs: readonly number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))] ?? 0;
};

/** A table row for a batch of runs of one level. */
function summarize(label: string, runs: readonly Run[]) {
  const secs = runs.map((r) => r.lasted / TICK_HZ);
  const crashTicks = runs.flatMap((r) => r.crashes);
  // Crashes a minute in each third of the course, over the time runners were still in there.
  const perMin = (a: number, b: number) => {
    const ticks = runs.reduce((sum, r) => sum + Math.max(0, Math.min(b, r.lasted) - a), 0);
    return (crashTicks.filter((t) => t >= a && t < b).length * 60 * TICK_HZ) / Math.max(1, ticks);
  };
  const ms = runs.reduce((a, r) => a + r.ms, 0);
  const calls = runs.reduce((a, r) => a + r.calls, 0);
  return {
    "": label,
    courses: runs.length,
    "mean s": +mean(secs).toFixed(1),
    "median s": +quantile(secs, 0.5).toFixed(1),
    "p10 s": +quantile(secs, 0.1).toFixed(1),
    "p90 s": +quantile(secs, 0.9).toFixed(1),
    "finished %": +((100 * runs.filter((r) => r.finished).length) / Math.max(1, runs.length)).toFixed(1),
    "crashes/course": +(crashTicks.length / Math.max(1, runs.length)).toFixed(2),
    "crashes/min 0-25|25-50|50-75 s": [perMin(0, 1500), perMin(1500, 3000), perMin(3000, 4500)]
      .map((x) => x.toFixed(1))
      .join(" | "),
    "pickups/course": +mean(runs.map((r) => r.pickups)).toFixed(2),
    "µs/tick": +((1000 * ms) / Math.max(1, calls)).toFixed(1),
    "worst call ms": +Math.max(...runs.map((r) => r.worst)).toFixed(1),
  };
}

// ---------------------------------------------------------------------------------------------

describe("CPU runners", () => {
  test("the same seed runs the same", () => {
    for (const level of LEVELS) {
      const a = runAlone(level, courseFor(44), 7, true);
      const b = runAlone(level, makeCourse(44, { pickups: true }), 7, true);
      expect(b.trail, level).toEqual(a.trail);
      expect(b.crashes, level).toEqual(a.crashes);
    }
  });

  test("the levels come out in order over a batch of courses", { timeout: 120_000 }, () => {
    const lasted = LEVELS.map((level) => {
      let sum = 0;
      for (let seed = 500; seed < 530; seed++) sum += runAlone(level, courseFor(seed), seed, false).lasted;
      return sum / 30;
    });
    expect(lasted[0]).toBeLessThan(lasted[1]);
    expect(lasted[1]).toBeLessThan(lasted[2]);
  });

  test("a drop added mid-run is planned for", () => {
    // A flat road, and a drop (teeth) put on it 3.5 s ahead of the runner. Told of it, a pilot
    // plans again on that tick and jumps it nearly every time (a slip may still catch it); a
    // pilot never told runs into it every time.
    const course = courseOf([], { ticks: 900, pickups: [{ at: 300, drop: { kind: "teeth", p: { n: 2, h: 10 } } }] });
    const added = course.pickups[0].until + 1;
    for (const level of LEVELS) {
      let clear = 0;
      for (let seed = 1; seed <= 20; seed++) {
        const told = createPilot(level, seed);
        const blind = createPilot(level, seed);
        const a = newRunner();
        const b = newRunner();
        const drops: number[] = [];
        while (isRunning(a) || isRunning(b)) {
          if (a.tick === added) drops.push(0);
          const plans = told.plans;
          const ev = step(course, a, pilotHeld(told, course, a, drops), drops);
          if (a.tick - 1 === added && a.phase === "run") expect(told.plans, `${level} ${seed}`).toBe(plans + 1);
          step(course, b, pilotHeld(blind, course, b, []), drops);
          if (a.tick === 900 && a.lives === LIVES && !(ev & E_CRASHED)) clear++;
        }
        expect(b.lives, `${level} ${seed}`).toBe(LIVES - 1);
      }
      expect(clear, level).toBeGreaterThan(10);
    }
  });

  test("a pilot picks up from any state: after a crash, and when it's handed one from elsewhere", () => {
    const course = courseFor(61);
    for (const level of LEVELS) {
      // Crash it on purpose (the button up through the first obstacles), then hand it to a pilot.
      const r = newRunner();
      while (r.lives === LIVES) step(course, r, 0, []);
      const pilot = createPilot(level, 3);
      let back = false;
      let solid = false;
      while (isRunning(r) && r.tick < 3000) {
        // Skip a tick now and then (stepped with the button up, the pilot not asked).
        const held = r.tick % 97 === 0 ? false : pilotHeld(pilot, course, r, []);
        const ev = step(course, r, held, []);
        if (ev & E_BACK) back = true;
        if (ev & E_SOLID) solid = true;
      }
      expect(back && solid, level).toBe(true);
      // It ran on: still in at 3000, or out well after its crash.
      expect(r.phase === "run" || r.phase === "blink" || r.outAt > 1000, level).toBe(true);
    }
  });

  test("it stays cheap", () => {
    let ms = 0;
    let calls = 0;
    for (const level of LEVELS) {
      for (const seed of [71, 72]) {
        const run = runAlone(level, courseFor(seed), seed, true);
        ms += run.ms;
        calls += run.calls;
      }
    }
    // Tens of µs a tick when measured; a loose bound for a busy machine.
    expect((1000 * ms) / calls).toBeLessThan(300);
  });
});

// ---------------------------------------------------------------------------------------------

describe.skipIf(!env.MEASURE)("CPU strength (MEASURE=1)", () => {
  test("each level alone over a few hundred courses, no drops and every drop", { timeout: 3_600_000 }, () => {
    const n = Number(env.MEASURE) > 1 ? Number(env.MEASURE) : 300;
    const rows = [];
    for (const allDrops of [false, true]) {
      for (const level of LEVELS) {
        const runs: Run[] = [];
        for (let seed = 1000; seed < 1000 + n; seed++) runs.push(runAlone(level, courseFor(seed), seed, allDrops));
        rows.push(summarize(`${level}${allDrops ? " (all drops)" : ""}`, runs));
      }
    }
    console.table(rows);
  });
});

// ---------------------------------------------------------------------------------------------
// Whole CPU-only matches, through the race's rules (race.ts): rounds end when one runner is left.

/** One round of a match, as seen from each seat. */
interface RoundRec {
  seed: number;
  levels: CpuLevel[];
  result: RaceResult;
  /** The course's finish tick. */
  ticks: number;
  /** Per seat: pickups taken, crashes on a drop and on the course. */
  pickups: number[];
  dropCrashes: number[];
  courseCrashes: number[];
  /** Settled pickups that someone took, and how many of them were shared. */
  taken: number;
  shared: number;
  /** Wall time for the round, ms, and runner-ticks stepped (runners × end tick). */
  ms: number;
  runnerTicks: number;
}

interface MatchRec {
  levels: CpuLevel[];
  rounds: RoundRec[];
  /** Per seat: points, round wins (a shared win counts), and its share of the match win (ties split). */
  points: number[];
  wins: number[];
  matchWin: number[];
}

const ROUNDS = DEFAULT_SETTINGS.rounds;
const matchCourses = new Map<number, Course>();
function matchCourse(seed: number): Course {
  let c = matchCourses.get(seed);
  if (!c) matchCourses.set(seed, (c = makeCourse(seed, { pickups: true })));
  return c;
}

/** One round: CPU `i` sits in seat `i` (`cpu<i>`). */
function playRound(seed: number, levels: CpuLevel[]): RoundRec {
  const course = matchCourse(seed);
  const t0 = performance.now();
  const { race, result } = runCpuRound(seed, levels, { pickups: true }, course);
  const ms = performance.now() - t0;
  const seat = (id: string) => Number(id.slice(3));
  const pickups = levels.map(() => 0);
  let taken = 0;
  let shared = 0;
  for (const [, takers] of race.settled) {
    if (takers.length > 0) taken++;
    if (takers.length > 1) shared++;
    for (const id of takers) pickups[seat(id)]++;
  }
  const dropCrashes = levels.map(() => 0);
  const courseCrashes = levels.map(() => 0);
  for (const r of race.runners) {
    for (const t of r.crashes) {
      // The step from t - 1 crashed: on a drop if it was within one of this runner's drops.
      const onDrop = r.track.drops.some((i) => {
        const o = course.pickups[i].drop;
        return o.t0 <= t - 1 && t - 1 <= o.t1;
      });
      if (onDrop) dropCrashes[seat(r.id)]++;
      else courseCrashes[seat(r.id)]++;
    }
  }
  return {
    seed,
    levels,
    result,
    ticks: course.ticks,
    pickups,
    dropCrashes,
    courseCrashes,
    taken,
    shared,
    ms,
    runnerTicks: levels.length * result.endTick,
  };
}

/** A match of `lineup`, its seats shuffled by the match seed. */
function playMatch(matchSeed: number, lineup: readonly CpuLevel[]): MatchRec {
  const levels = shuffle(mulberry32(matchSeed ^ 0x2545f491), [...lineup]);
  const rounds: RoundRec[] = [];
  const points = levels.map(() => 0);
  const wins = levels.map(() => 0);
  for (let round = 1; round <= ROUNDS; round++) {
    const rec = playRound(roundSeed(matchSeed, round), levels);
    rounds.push(rec);
    levels.forEach((_, i) => {
      const won = rec.result.winners.includes(`cpu${i}`);
      points[i] += pointsFor(rec.result.lasted[`cpu${i}`], won);
      if (won) wins[i]++;
    });
  }
  // The match: most points, then most round wins; still level, they share it.
  const best = levels
    .map((_, i) => i)
    .filter((i) => levels.every((_, j) => points[i] > points[j] || (points[i] === points[j] && wins[i] >= wins[j])));
  const matchWin = levels.map((_, i) => (best.includes(i) ? 1 / best.length : 0));
  return { levels, rounds, points, wins, matchWin };
}

/** Per level over a batch of matches. */
function levelRows(label: string, matches: readonly MatchRec[]) {
  const rows = [];
  const rounds = matches.flatMap((m) => m.rounds);
  for (const level of LEVELS) {
    const seats = matches[0].levels.filter((l) => l === level).length;
    if (seats === 0) continue;
    let matchWin = 0;
    let roundWin = 0;
    let points = 0;
    let lasted = 0;
    let pickups = 0;
    for (const m of matches) {
      m.levels.forEach((l, i) => {
        if (l !== level) return;
        matchWin += m.matchWin[i];
        points += m.points[i];
        for (const r of m.rounds) {
          if (r.result.winners.includes(`cpu${i}`)) roundWin += 1 / r.result.winners.length;
          lasted += r.result.lasted[`cpu${i}`];
          pickups += r.pickups[i];
        }
      });
    }
    const n = matches.length;
    const seatRounds = rounds.length * seats;
    rows.push({
      "": `${label}: ${level} ×${seats}`,
      matches: n,
      "match wins %": +((100 * matchWin) / n).toFixed(1),
      "round wins %": +((100 * roundWin) / rounds.length).toFixed(1),
      "points/round": +(points / seatRounds).toFixed(1),
      "lasted s": +(lasted / seatRounds / TICK_HZ).toFixed(1),
      "pickups/round": +(pickups / seatRounds).toFixed(2),
    });
  }
  return rows;
}

/** For the whole batch: how rounds end, pickups, crashes and cost. */
function roundRow(label: string, matches: readonly MatchRec[]) {
  const rounds = matches.flatMap((m) => m.rounds);
  const ends = rounds.map((r) => r.result.endTick / TICK_HZ);
  const sum = (f: (r: RoundRec) => number) => rounds.reduce((a, r) => a + f(r), 0);
  const total = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  const taken = sum((r) => r.taken);
  return {
    "": label,
    rounds: rounds.length,
    "round s": +mean(ends).toFixed(1),
    "p10 s": +quantile(ends, 0.1).toFixed(1),
    "p90 s": +quantile(ends, 0.9).toFixed(1),
    "at the finish %": +((100 * rounds.filter((r) => r.result.endTick >= r.ticks).length) / rounds.length).toFixed(1),
    "dead heat %": +((100 * rounds.filter((r) => r.result.winners.length > 1).length) / rounds.length).toFixed(1),
    "no winner %": +((100 * rounds.filter((r) => r.result.winners.length === 0).length) / rounds.length).toFixed(1),
    "pickups taken/round": +(taken / rounds.length).toFixed(2),
    "shared %": +((100 * sum((r) => r.shared)) / Math.max(1, taken)).toFixed(1),
    "drop crashes/round": +(sum((r) => total(r.dropCrashes)) / rounds.length).toFixed(2),
    "course crashes/round": +(sum((r) => total(r.courseCrashes)) / rounds.length).toFixed(2),
    "µs/runner-tick": +((1000 * sum((r) => r.ms)) / sum((r) => r.runnerTicks)).toFixed(1),
    "worst round ms": +Math.max(...rounds.map((r) => r.ms)).toFixed(0),
  };
}

/** Win share by seat, against the binomial 95% band for a fair seat. */
function seatRows(label: string, matches: readonly MatchRec[]) {
  const seats = matches[0].levels.length;
  const rounds = matches.flatMap((m) => m.rounds);
  const p = 1 / seats;
  const band = (n: number) => 1.96 * Math.sqrt((p * (1 - p)) / n);
  const roundWins = new Array<number>(seats).fill(0);
  const matchWins = new Array<number>(seats).fill(0);
  for (const r of rounds) for (const id of r.result.winners) roundWins[Number(id.slice(3))] += 1 / r.result.winners.length;
  for (const m of matches) m.matchWin.forEach((w, i) => (matchWins[i] += w));
  // Fair shares of what was won (rounds with no winner left out).
  const roundTotal = roundWins.reduce((a, b) => a + b, 0);
  const rb = band(roundTotal);
  const mb = band(matches.length);
  return {
    rows: roundWins.map((w, i) => ({
      "": `${label}: seat ${i}`,
      "round wins %": +((100 * w) / roundTotal).toFixed(1),
      "match wins %": +((100 * matchWins[i]) / matches.length).toFixed(1),
    })),
    band: `${label}: fair ${(100 * p).toFixed(1)}%, 95% band ±${(100 * rb).toFixed(1)} (rounds, n ${roundTotal.toFixed(0)}), ±${(100 * mb).toFixed(1)} (matches, n ${matches.length})`,
    roundOutside: roundWins
      .map((w, i) => [i, w / roundTotal] as const)
      .filter(([, s]) => Math.abs(s - p) > rb)
      .map(([i]) => i),
    matchOutside: matchWins
      .map((w, i) => [i, w / matches.length] as const)
      .filter(([, s]) => Math.abs(s - p) > mb)
      .map(([i]) => i),
  };
}

describe.skipIf(!env.MEASURE)("CPU matches (MEASURE=1)", () => {
  test("mixed and single-level matches through the race's rules", { timeout: 3_600_000 }, () => {
    const n = Number(env.MEASURE) > 1 ? Number(env.MEASURE) : 300;
    // MATCH_SEED=<k> runs another set of match seeds (to tell a real lean from noise).
    const salt = Number(env.MATCH_SEED ?? 0) | 0;
    const lineups: [string, CpuLevel[]][] = [
      ["solo three", ["easy", "normal", "hard"]],
      ["eight", ["easy", "easy", "easy", "normal", "normal", "normal", "hard", "hard"]],
      ["four normal", ["normal", "normal", "normal", "normal"]],
      ["eight normal", ["normal", "normal", "normal", "normal", "normal", "normal", "normal", "normal"]],
    ];
    const batches = new Map<string, MatchRec[]>();
    let errors = 0;
    for (const [label, lineup] of lineups) {
      const t0 = performance.now();
      const matches: MatchRec[] = [];
      for (let m = 1; m <= n; m++) {
        try {
          matches.push(playMatch(m * 7919 + salt, lineup));
        } catch (e) {
          errors++;
          console.error(label, m, e);
        }
      }
      batches.set(label, matches);
      console.log(`${label}: ${matches.length} matches in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
    }
    const levelTable = [...batches.entries()].slice(0, 2).flatMap(([label, ms]) => levelRows(label, ms));
    const roundTable = [...batches.entries()].map(([label, ms]) => roundRow(label, ms));
    console.table(levelTable);
    console.table(roundTable);
    for (const label of ["four normal", "eight normal"]) {
      const s = seatRows(label, batches.get(label)!);
      console.table(s.rows);
      console.log(s.band, "| seats outside, rounds:", s.roundOutside, "matches:", s.matchOutside);
    }

    // Every round ran and ended with a result.
    expect(errors).toBe(0);
    let rounds = 0;
    for (const ms of batches.values()) {
      expect(ms.length).toBe(n);
      for (const m of ms) {
        for (const r of m.rounds) {
          rounds++;
          expect(r.result.endTick).toBeGreaterThan(0);
          expect(r.result.endTick).toBeLessThanOrEqual(r.ticks);
        }
      }
    }
    // Every course these matches ran can be run without a crash, with no drops and with all of them.
    const t0 = performance.now();
    let unrunnable = 0;
    for (const c of matchCourses.values()) {
      const all = c.pickups.map((p) => p.i);
      if (!solve(c, []).ok || !solve(c, all).ok) unrunnable++;
    }
    console.log(
      `${rounds} rounds on ${matchCourses.size} courses; the solver ran every course with no drops and all drops in ${((performance.now() - t0) / 1000).toFixed(1)} s, ${unrunnable} not runnable`,
    );
    expect(unrunnable).toBe(0);
  });
});
