import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { describe, expect, test } from "vitest";
import { SKILLS, drive, newPilot, type Pilot } from "../src/shared/ai";
import { MAX_RUNNERS, TICK_HZ, roundPlan } from "../src/shared/constants";
import { buildCourse, planCourse } from "../src/shared/course";
import { SECTIONS } from "../src/shared/sections";
import { EV_DIVE, EV_FALL, EV_SHOVE, IN_MAX, isDone, newWorld, standings, stepWorld, type World } from "../src/shared/sim";
import { layout, pilotSeed, started } from "./helpers";

/**
 * One CPU alone on a course of one section, until it's past the section or `limit` seconds after
 * it got there. Returns the seconds it took to cross the section, or −1.
 */
function crossAlone(id: string, d: number, level: CpuLevel, seed: number, limit: number): number {
  const course = buildCourse({ seed, ids: [id], d });
  const span = course.sections[0];
  const w = newWorld(course, [0], 1);
  w.deadline = w.go + (limit + 30) * TICK_HZ;
  const pilot = newPilot(level, pilotSeed(seed, 0));
  const r = w.runners[0]!;
  let entered = -1;
  const inputs = [0];
  while (!isDone(w)) {
    inputs[0] = drive(pilot, w, 0);
    stepWorld(w, inputs);
    w.events = [];
    if (entered < 0 && r.far >= span.x0) entered = w.tick;
    if (r.far >= span.x1) return (w.tick - entered) / TICK_HZ;
    if (entered >= 0 && w.tick - entered > limit * TICK_HZ) break;
  }
  return -1;
}

/**
 * Step a world to its end with these pilots (by slot), checking every input they give. With
 * `wait`, the round waits this many seconds for everyone (no 20 s after the first finisher).
 */
function play(w: World, pilots: (Pilot | null)[], wait = 0): void {
  const inputs = new Array<number>(MAX_RUNNERS).fill(0);
  while (!isDone(w)) {
    if (wait && w.end < 0) w.deadline = w.go + wait * TICK_HZ;
    for (let s = 0; s < MAX_RUNNERS; s++) {
      const p = pilots[s];
      const bits = p ? drive(p, w, s) : 0;
      if (!Number.isInteger(bits) || bits < 0 || bits > IN_MAX) throw new Error(`slot ${s} gave input ${bits} on tick ${w.tick}`);
      inputs[s] = bits;
    }
    stepWorld(w, inputs);
    w.events = [];
  }
}

const MIXED: CpuLevel[] = ["hard", "normal", "easy", "hard", "normal", "easy", "hard", "normal"];

function pilotsFor(levels: CpuLevel[], seed: number): (Pilot | null)[] {
  const pilots = Array<Pilot | null>(MAX_RUNNERS).fill(null);
  levels.forEach((lv, s) => (pilots[s] = newPilot(lv, pilotSeed(seed, s))));
  return pilots;
}

const LEVELS: CpuLevel[] = ["hard", "normal", "easy"];

describe("CPU runners", () => {
  test("the levels are ordered: hard thinks most often, looks furthest and tries most", () => {
    expect(SKILLS.hard.every).toBeLessThan(SKILLS.normal.every);
    expect(SKILLS.normal.every).toBeLessThan(SKILLS.easy.every);
    expect(SKILLS.hard.horizon).toBeGreaterThanOrEqual(SKILLS.normal.horizon);
    expect(SKILLS.normal.horizon).toBeGreaterThanOrEqual(SKILLS.easy.horizon);
    expect(SKILLS.hard.plans).toBeGreaterThan(SKILLS.normal.plans);
    expect(SKILLS.normal.plans).toBeGreaterThan(SKILLS.easy.plans);
  });

  for (const s of SECTIONS) {
    test(`a hard CPU alone gets through ${s.name} at every difficulty, quickly`, () => {
      for (const d of [0.2, 0.6, 1]) {
        for (const seed of [11, 12]) {
          const t = crossAlone(s.id, d, "hard", seed, 20);
          expect(t, `${s.id} d=${d} seed=${seed}`).toBeGreaterThan(0);
        }
      }
    });

    test(`normal and easy CPUs alone get through ${s.name} at every difficulty`, () => {
      for (const d of [0.2, 0.6, 1]) {
        for (const level of ["normal", "easy"] as CpuLevel[]) {
          const t = crossAlone(s.id, d, level, 21, 60);
          expect(t, `${s.id} d=${d} ${level}`).toBeGreaterThan(0);
        }
      }
    });
  }

  test("pilots are deterministic: the same seeds give the same round", () => {
    const spec = { seed: 77, ids: ["stones", "hammers", "tippers", "lifts"], d: 0.6 };
    const once = () => {
      const w = newWorld(buildCourse(spec), [3, 1, 4, 0, 5, 2, 7, 6], 5);
      play(w, pilotsFor(MIXED, 99));
      return JSON.stringify({ tick: w.tick, runners: w.runners, saws: w.saws, standings: standings(w) });
    };
    expect(once()).toBe(once());
  });

  test("a field of 8 all get to the line, every level, with time to do it", () => {
    for (const [seed, d] of [
      [5, 0.6],
      [6, 1],
    ]) {
      const spec = { seed, ids: SECTIONS.map((s) => s.id).slice(seed - 5, seed + 1), d };
      const w = newWorld(buildCourse(spec), [0, 1, 2, 3, 4, 5, 6, 7], MAX_RUNNERS);
      play(w, pilotsFor(MIXED, seed), 240);
      for (const r of w.runners) expect(r!.finish, `seed ${seed}: slot ${r!.slot} at x=${Math.round(r!.x)}`).toBeGreaterThan(0);
    }
  });

  test("a whole CPU-only match of 8 finishes: every round's places go to runners who crossed the line", () => {
    const plan = roundPlan(8);
    let alive = [0, 1, 2, 3, 4, 5, 6, 7];
    for (let round = 0; round < plan.length; round++) {
      const spec = planCourse(1234 + round, round, plan.length);
      const quota = Math.min(plan[round], alive.length - 1);
      const w = newWorld(buildCourse(spec), alive, quota);
      const pilots = Array<Pilot | null>(MAX_RUNNERS).fill(null);
      for (const s of alive) pilots[s] = newPilot(MIXED[s], pilotSeed(round + 1, s));
      play(w, pilots);
      expect(w.finished, `round ${round + 1}`).toBeGreaterThanOrEqual(quota);
      alive = standings(w)
        .filter((row) => row.through)
        .map((row) => row.slot);
      expect(alive.length).toBe(quota);
    }
    expect(alive.length).toBe(1);
  });

  test("a pilot gives no input before the start, and copes with joining a round already under way", () => {
    const w = newWorld(buildCourse({ seed: 3, ids: ["belts", "pelter"], d: 0.6 }), [0, 1], 2);
    const early = newPilot("hard", 1);
    expect(drive(early, w, 0)).toBe(0);
    // A pilot made mid-round (a player who dropped out) picks up where the runner is.
    const pilots = pilotsFor(["hard", "normal"], 3);
    for (let i = 0; i < 600; i++) {
      stepWorld(w, [pilots[0] ? drive(pilots[0], w, 0) : 0, 0]);
      w.events = [];
    }
    pilots[1] = newPilot("normal", 8);
    play(w, pilots);
    expect(w.runners[1]!.finish).toBeGreaterThan(0);
  });

  test("a hard pilot behind a standing rival on flat deck dives at it and knocks it over within a few seconds", () => {
    for (const level of ["hard"] as CpuLevel[]) {
      for (let seed = 1; seed <= 6; seed++) {
        const w = started(
          layout((b) => b.flat(1600)),
          [0, 1],
          2,
        );
        const me = w.runners[0]!;
        const rival = w.runners[1]!;
        rival.x = me.x + 110;
        const pilot = newPilot(level, seed);
        let shoved = -1;
        for (let i = 0; i < 6 * TICK_HZ && shoved < 0; i++) {
          stepWorld(w, [drive(pilot, w, 0), 0]);
          for (const e of w.events) if (e[0] === EV_SHOVE && e[1] === 0 && e[2] === 1) shoved = i;
          w.events = [];
        }
        expect(shoved, `${level} seed ${seed}`).toBeGreaterThanOrEqual(0);
      }
    }
  });

  test("a pilot never dives off an edge into the sea", () => {
    for (const level of LEVELS) {
      for (let seed = 1; seed <= 8; seed++) {
        // A rival standing across a pit, and another standing at its near edge.
        const w = started(
          layout((b) => (b.flat(60), b.pit(110), b.flat(600))),
          [0, 1, 2],
          3,
        );
        const edge = w.course.sections[0].x0 + 280 + 60;
        w.runners[1]!.x = edge + 110 + 30;
        w.runners[2]!.x = edge - 12;
        w.runners[0]!.x = edge - 200;
        const pilot = newPilot(level, seed);
        let dived = -1;
        for (let i = 0; i < 5 * TICK_HZ; i++) {
          stepWorld(w, [drive(pilot, w, 0), 0, 0]);
          for (const e of w.events) {
            if (e[0] === EV_DIVE && e[1] === 0) dived = i;
            if (e[0] === EV_FALL && e[1] === 0)
              expect(dived < 0 || i - dived > 120, `${level} seed ${seed}: fell ${i - dived} ticks after a dive`).toBe(true);
          }
          w.events = [];
        }
      }
    }
  });
});
