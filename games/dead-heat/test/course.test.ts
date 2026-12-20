/**
 * The course generator and the solver over pinned seeds. `MEASURE=1 npm test -w games/dead-heat
 * -- course` (or MEASURE=<n> for n courses, default 300) measures hundreds of courses instead and
 * prints a table: see the README.
 */

import { mulberry32 } from "@warrick/kit/shared/rng";
import { describe, expect, test } from "vitest";
import { COURSE_TICKS, SPEED_END, SPEED_START, TICK_HZ } from "../src/shared/constants";
import { makeCourse, speedAt, xAt, type Course } from "../src/shared/course";
import { OBSTACLES } from "../src/shared/obstacles";
import { newRunner, step, type RunnerState } from "../src/shared/runner";
import { centerPlan, pressWindows, solve } from "../src/shared/solver";

declare const process: { env: Record<string, string | undefined> };

const SEEDS = Array.from({ length: 40 }, (_, i) => (i + 1) * 7919);
const MEASURE = process.env.MEASURE ? Number(process.env.MEASURE) || 300 : 0;

/** The obstacles and pickups as data (no closures, no index). */
const shapeOf = (c: Course) => ({
  obstacles: c.obstacles.map((o) => [o.kind, o.x, o.p]),
  pickups: c.pickups.map((p) => [p.x, p.y, p.at, p.until, p.slot, p.drop.kind, p.drop.x, p.drop.p]),
});

/** Two seeded subsets of a course's drops. */
function subsets(c: Course, seed: number): number[][] {
  const rng = mulberry32(seed);
  return [0, 1].map(() => c.pickups.map((p) => p.i).filter(() => rng() < 0.5));
}

describe("the pace", () => {
  test("starts gentle, ends fast, and only ever speeds up", () => {
    expect(xAt(0)).toBe(0);
    expect(speedAt(0)).toBeCloseTo(SPEED_START, 2);
    expect(speedAt(COURSE_TICKS - 1)).toBeCloseTo(SPEED_END, 2);
    for (let t = 1; t < COURSE_TICKS + 100; t++) expect(speedAt(t)).toBeGreaterThanOrEqual(speedAt(t - 1) - 1e-9);
  });
});

describe("courses", () => {
  test("the same seed gives the same course; pickups on or off, the same obstacles", () => {
    for (const seed of SEEDS.slice(0, 5)) {
      const a = makeCourse(seed, { pickups: true });
      expect(shapeOf(makeCourse(seed, { pickups: true }))).toEqual(shapeOf(a));
      expect(shapeOf(makeCourse(seed, { pickups: false })).obstacles).toEqual(shapeOf(a).obstacles);
      expect(shapeOf(makeCourse(seed + 1, { pickups: true }))).not.toEqual(shapeOf(a));
    }
  });

  test("obstacles are in order and apart, and each drop slot is clear road", () => {
    for (const seed of SEEDS) {
      const c = makeCourse(seed, { pickups: true });
      for (let i = 1; i < c.obstacles.length; i++)
        expect(c.obstacles[i].at).toBeGreaterThan(c.obstacles[i - 1].at + c.obstacles[i - 1].w / SPEED_END);
      for (const o of c.obstacles) expect(o.t1).toBeLessThan(c.ticks);
      for (const p of c.pickups) {
        const d = p.drop;
        for (const o of c.obstacles)
          expect(o.t1 < d.t0 - 10 || o.t0 > d.t1 + 10, `seed ${seed}: ${o.kind} at ${o.at} by drop ${p.i}`).toBe(true);
        for (const o of c.obstacles)
          expect(o.t1 < p.at - 20 || o.t0 > p.until + 20, `seed ${seed}: ${o.kind} under pickup ${p.i}`).toBe(true);
      }
    }
  });

  test("every kind turns up", () => {
    const seen = new Set<string>();
    for (const seed of SEEDS) for (const o of makeCourse(seed, { pickups: true }).byId) seen.add(o.kind);
    expect([...seen].sort()).toEqual(OBSTACLES.map((d) => d.id).sort());
  });

  test("the solver finds a run with no crash on 40 pinned seeds: no drops, all drops, and random sets of them", () => {
    for (const seed of SEEDS) {
      const c = makeCourse(seed, { pickups: true });
      for (const drops of [[], c.pickups.map((p) => p.i), ...subsets(c, seed)]) {
        const s = solve(c, drops);
        expect(s.ok, `seed ${seed}, drops ${drops}`).toBe(true);
        expect(s.gaveUp).toBe(false);
      }
    }
  });

  test("jump windows: 8 ticks or more in the first 15 s, and never under 4", () => {
    for (const seed of SEEDS.slice(0, 6)) {
      const c = makeCourse(seed, { pickups: true });
      const drops = c.pickups.map((p) => p.i);
      const w = pressWindows(c, drops, centerPlan(c, drops, solve(c, drops).plan!));
      expect(w.length).toBeGreaterThan(15);
      for (const j of w) {
        expect(j.window, `seed ${seed}, jump at ${j.tick}`).toBeGreaterThanOrEqual(j.tick < 15 * TICK_HZ ? 8 : 4);
      }
    }
  });
});

describe.skipIf(!MEASURE)("measuring", () => {
  test(`${MEASURE} courses`, () => {
    const kinds = Object.fromEntries(OBSTACLES.map((d) => [d.id, 0]));
    const bands = [0, 1, 2, 3, 4].map(() => ({ min: Number.POSITIVE_INFINITY, all: [] as number[] }));
    let runnable = 0;
    let obstacles = 0;
    let pickups = 0;
    let rerolls = 0;
    let skipped = 0;
    let genMs = 0;
    let solveMs = 0;
    let solveMax = 0;
    let worstBlink = 0;
    for (let n = 0; n < MEASURE; n++) {
      const seed = 1_000_003 * (n + 1);
      let t = performance.now();
      const c = makeCourse(seed, { pickups: true });
      genMs += performance.now() - t;
      obstacles += c.obstacles.length;
      pickups += c.pickups.length;
      rerolls += c.rerolls;
      skipped += c.skipped;
      for (const o of c.byId) kinds[o.kind]++;
      const all = c.pickups.map((p) => p.i);
      let ok = true;
      let full = null;
      for (const drops of [[], all, ...subsets(c, seed)]) {
        t = performance.now();
        const s = solve(c, drops);
        const ms = performance.now() - t;
        solveMs += ms;
        solveMax = Math.max(solveMax, ms);
        ok &&= s.ok;
        if (drops === all) full = s.plan;
      }
      if (ok) runnable++;
      if (full) {
        for (const j of pressWindows(c, all, centerPlan(c, all, full))) {
          const b = bands[Math.min(4, Math.floor(j.tick / (15 * TICK_HZ)))];
          b.min = Math.min(b.min, j.window);
          b.all.push(j.window);
        }
      }
      for (let at = 100; at < c.ticks - 400; at += 9) {
        const r: RunnerState = { ...newRunner(at), phase: "down" };
        let blink = 0;
        for (let i = 0; i < 2000 && r.phase !== "run"; i++) {
          step(c, r, 0, all);
          if (r.phase === "blink") blink++;
        }
        worstBlink = Math.max(worstBlink, blink);
      }
    }
    const pct = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.floor((xs.length - 1) * p)];
    const rows = [
      ["courses", MEASURE],
      ["runnable with no drops, all drops and 2 random sets", `${runnable} / ${MEASURE}`],
      ["obstacles per course (pieces)", (obstacles / MEASURE).toFixed(1)],
      ["pickups (drops) per course", (pickups / MEASURE).toFixed(1)],
      ...Object.entries(kinds).map(([k, v]) => [`  ${k} per course (drops too)`, (v / MEASURE).toFixed(2)]),
      ["pieces rolled again / given up (whole run)", `${rerolls} / ${skipped}`],
      ["generator ms per course", (genMs / MEASURE).toFixed(1)],
      ["solver ms per run (mean / max)", `${(solveMs / (4 * MEASURE)).toFixed(1)} / ${solveMax.toFixed(0)}`],
      ...bands.map((b, i) => [
        `jump window, ${i * 15}-${i * 15 + 15} s: min / 5th pct / median`,
        `${b.min} / ${pct(b.all, 0.05)} / ${pct(b.all, 0.5)}`,
      ]),
      ["longest blink, ticks (all drops, crash anywhere)", worstBlink],
    ];
    console.log(`\n${rows.map(([k, v]) => `| ${k} | ${v} |`).join("\n")}\n`);
    expect(runnable).toBe(MEASURE);
  }, 3_600_000);
});
