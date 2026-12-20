import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { describe, expect, it, vi } from "vitest";
import { drive, newPilot, SKILLS, type Pilot } from "../src/shared/ai";
import { COURSES, inPowder, sampleAt } from "../src/shared/courses";
import {
  EV_LAND,
  EV_TAKEOFF,
  EV_WIPEOUT,
  IN_HOP,
  LAND_STRAIGHT,
  TAKEOFF_HOP,
  TAKEOFF_KICKER,
  TUNE,
  facingCourse,
  forwardSpeed,
  stepWorld,
  type SimEvent,
  type World,
} from "../src/shared/sim";
import { cpuRace } from "./measure/races";
import { BLOCKED, KICKED, STRAIGHT, place, started } from "./helpers";

const LEVELS: CpuLevel[] = ["easy", "normal", "hard"];
const median = (xs: number[]): number => xs.slice().sort((a, b) => a - b)[xs.length >> 1];

/** A pilot that keeps to its line (no wandering lane), so a test's sled is where the test put it. */
function steady(level: CpuLevel, seed: number): Pilot {
  const p = newPilot(level, seed);
  p.lane = p.laneTo = 0;
  p.laneFor = 1e9;
  return p;
}

/** Step one sled's world `ticks` times under its pilot, collecting the events. */
function ride(w: World, p: Pilot, ticks: number, slot = 0): SimEvent[] {
  const seen: SimEvent[] = [];
  for (let t = 0; t < ticks; t++) {
    const bits = Array<number>(8).fill(0);
    bits[slot] = drive(p, w, slot);
    stepWorld(w, bits);
    seen.push(...w.events);
    w.events = [];
  }
  return seen;
}

describe("the CPU riders", () => {
  it("have the three levels, and a pilot is plain data", () => {
    expect(Object.keys(SKILLS)).toEqual(LEVELS);
    const p = newPilot("hard", 5);
    expect(JSON.parse(JSON.stringify(p))).toEqual(p);
  });

  // Six of a level, three races each: every run finishes and none sits still. Over those eighteen
  // runs (not any one race) the levels are in order and apart.
  it.each(COURSES.map((c) => [c.name, c] as const))("finish %s every time at every level, in order of level", (_, course) => {
    const times: Record<string, number[]> = { easy: [], normal: [], hard: [] };
    for (const level of LEVELS) {
      for (const seed of [11, 12, 13]) {
        const st = cpuRace(Array<CpuLevel>(6).fill(level), seed, course);
        expect(
          st.fin.every((f) => f > 0),
          `${level} seed ${seed}`,
        ).toBe(true);
        expect(st.still / st.live, `${level} seed ${seed}`).toBeLessThan(0.01);
        times[level].push(...st.fin);
      }
    }
    expect(median(times.hard)).toBeLessThan(median(times.normal) * 0.97);
    expect(median(times.normal)).toBeLessThan(median(times.easy) * 0.96);
    expect(median(times.hard) / 60).toBeGreaterThan(50);
    expect(median(times.hard) / 60).toBeLessThan(85);
  });

  it("repeat a race exactly from its seeds", () => {
    const course = COURSES[1];
    const levels: CpuLevel[] = ["easy", "normal", "hard", "hard", "normal", "easy"];
    const a = cpuRace(levels, 77, course);
    const b = cpuRace(levels, 77, course);
    expect(b.fin).toEqual(a.fin);
    expect(b.order).toEqual(a.order);
    expect(b.causes).toEqual(a.causes);
    expect(cpuRace(levels, 78, course).fin).not.toEqual(a.fin);
  });

  it("read only what a player sees: not the world's random state, nor other sleds' keys", () => {
    const course = COURSES[2];
    const w = started([0, 1, 2, 3], course);
    const pilots = [0, 1, 2, 3].map((i) => newPilot("hard", 40 + i));
    for (let t = 0; t < 1200; t++) {
      const bits = pilots.map((p, i) => drive(p, w, i));
      stepWorld(w, [...bits, 0, 0, 0, 0]);
      w.events = [];
    }
    for (const slot of [0, 1, 2, 3]) {
      const seen = structuredClone(w);
      seen.rng = 12345;
      seen.events = [];
      for (const s of seen.sleds) if (s && s.slot !== slot) s.last = 0xff;
      const p = { ...pilots[slot], wait: 0 };
      const q = { ...pilots[slot], wait: 0 };
      expect(drive(q, seen, slot)).toBe(drive(p, w, slot));
    }
    // Nor anything outside the race: no clock, no shared randomness, no platform maths that could differ between machines.
    const banned = [
      vi.spyOn(Math, "random"),
      vi.spyOn(Math, "sin"),
      vi.spyOn(Math, "cos"),
      vi.spyOn(Math, "atan2"),
      vi.spyOn(Date, "now"),
      vi.spyOn(performance, "now"),
    ];
    try {
      for (let t = 0; t < 600; t++) {
        const bits = pilots.map((p, i) => drive(p, w, i));
        for (const b of banned) expect(b).not.toHaveBeenCalled();
        stepWorld(w, [...bits, 0, 0, 0, 0]);
        w.events = [];
        banned.forEach((b) => b.mockClear());
      }
    } finally {
      banned.forEach((b) => b.mockRestore());
    }
  });

  it("give empty slots, finished sleds and the countdown nothing", () => {
    const w = started([0]);
    const p = newPilot("normal", 1);
    expect(drive(p, w, 3)).toBe(0);
    w.sleds[0]!.fin = 100;
    expect(drive(p, w, 0)).toBe(0);
    const early = started([1]);
    early.tick = 0;
    expect(drive(p, early, 1)).toBe(0);
  });

  it("turn round and get going from a sled stopped facing up the hill", () => {
    for (const level of LEVELS) {
      const w = started([0]);
      const s = place(w, 0, 3000, 40, 0, Math.PI);
      ride(w, newPilot(level, 3), 360);
      expect(facingCourse(s, w.course), level).toBeGreaterThan(0.8);
      expect(forwardSpeed(s), level).toBeGreaterThan(200);
    }
  });

  it("get off a bank they're stopped against, nose into it", () => {
    for (const level of LEVELS) {
      const w = started([0]);
      const edge = w.course.half - TUNE.radius;
      const s = place(w, 0, 3000, edge, 0, Math.PI / 2);
      ride(w, newPilot(level, 4), 360);
      expect(facingCourse(s, w.course), level).toBeGreaterThan(0.8);
      expect(forwardSpeed(s), level).toBeGreaterThan(200);
      expect(s.d, level).toBeLessThan(edge - 20);
    }
  });

  it("come back out of the powder onto the piste", () => {
    for (const level of LEVELS) {
      const w = started([0]);
      const s = place(w, 0, 3000, -(w.course.half + 40), 150);
      expect(inPowder(w.course, s.d)).toBe(true);
      ride(w, newPilot(level, 5), 300);
      expect(inPowder(w.course, s.d), level).toBe(false);
      expect(forwardSpeed(s), level).toBeGreaterThan(300);
    }
  });

  it("slide off the end of a log they're pressed against, level with it, with their line through the log", () => {
    const log = BLOCKED.obstacles.filter((o) => o.kind === "log");
    const way = sampleAt(BLOCKED, BLOCKED.way, log[0].along);
    // The end of the log furthest from the way through, the sled touching it on the outside, its nose across the run at the log.
    const left = way > (log[0].d + log[log.length - 1].d) / 2;
    const end = left ? log[0] : log[log.length - 1];
    const side = left ? -1 : 1;
    for (const level of LEVELS) {
      const w = started([0], BLOCKED);
      const s = place(w, 0, end.along + 2, end.d + side * (end.r + TUNE.radius), 0, -side * 1.37);
      ride(w, steady(level, 6), 240);
      expect(s.along, level).toBeGreaterThan(end.along + 300);
      expect(s.falls, level).toBe(0);
    }
  });

  it("get round a tree dead ahead (Normal and Hard)", () => {
    const tree = BLOCKED.obstacles.find((o) => o.kind === "tree")!;
    for (const level of ["normal", "hard"] as const) {
      for (const seed of [1, 2, 3, 4]) {
        const w = started([0], BLOCKED);
        const s = place(w, 0, tree.along - 1200, tree.d, 600);
        const seen = ride(w, steady(level, seed), 150);
        expect(s.along, `${level} seed ${seed}`).toBeGreaterThan(tree.along + 100);
        expect(
          seen.filter((e) => e[0] === EV_WIPEOUT),
          `${level} seed ${seed}`,
        ).toEqual([]);
      }
    }
  });

  it("hop a log in front of them that they can't get round (Normal and Hard; Easy never hops)", () => {
    const log = BLOCKED.obstacles.filter((o) => o.kind === "log").reduce((a, o) => (Math.abs(o.d) < Math.abs(a.d) ? o : a));
    for (const level of LEVELS) {
      const w = started([0], BLOCKED);
      // Already right on top of it, too close to steer round.
      place(w, 0, log.along - 160, 0, 620);
      const seen = ride(w, steady(level, 9), 40);
      const hopped = seen.some((e) => e[0] === EV_TAKEOFF && e[2] === TAKEOFF_HOP);
      expect(hopped, level).toBe(level !== "easy");
      expect(SKILLS[level].hops).toBe(level !== "easy");
    }
    expect(IN_HOP).toBe(4);
  });

  it("take a kicker in their line and land it straight (Normal and Hard)", () => {
    const k = KICKED.kickers[0];
    for (const level of ["normal", "hard"] as const) {
      const w = started([0], KICKED);
      const s = place(w, 0, k.along - 900, k.d + 30, 650);
      const seen = ride(w, steady(level, 6), 300);
      expect(
        seen.some((e) => e[0] === EV_TAKEOFF && e[2] === TAKEOFF_KICKER),
        level,
      ).toBe(true);
      const lands = seen.filter((e) => e[0] === EV_LAND);
      expect(lands.length, level).toBeGreaterThan(0);
      expect(lands[0][3], level).toBe(LAND_STRAIGHT);
      expect(s.falls, level).toBe(0);
    }
  });

  it("keep a straight course alone without falling, at every level", () => {
    for (const level of LEVELS) {
      const w = started([0], STRAIGHT);
      const s = place(w, 0, 1000, 0, 300);
      ride(w, newPilot(level, 8), 600);
      expect(s.falls, level).toBe(0);
      expect(s.along, level).toBeGreaterThan(5000);
    }
  });
});
