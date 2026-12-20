import { describe, expect, it } from "vitest";
import type { Course } from "../src/shared/courses";
import {
  AIR,
  CAUSE_LANDING,
  CAUSE_LOG,
  CAUSE_ROCK,
  CAUSE_TREE,
  EV_LAND,
  EV_TAKEOFF,
  EV_WIPEOUT,
  IN_HOP,
  LAND,
  LAND_PLAIN,
  LAND_SIDEWAYS,
  LAND_STRAIGHT,
  TAKEOFF_HOP,
  TAKEOFF_KICKER,
  forwardSpeed,
  isFlying,
  packInput,
  speedOf,
  stepSled,
  type Sled,
} from "../src/shared/sim";
import { BLOCKED, KICKED, STRAIGHT, ofKind, place, started } from "./helpers";

function sledOn(course: Course, along: number, d = 0, speed = 0): Sled {
  return place(started([0], course), 0, along, d, speed);
}

/** Ride until it lands (or `max` ticks), recording its highest point and the events. */
function flight(s: Sled, course: Course, bits = 0, max = 300): { peak: number; ticks: number; events: number[][] } {
  const events: number[][] = [];
  let peak = 0;
  let ticks = 0;
  do {
    stepSled(s, bits, course, 0, events);
    peak = Math.max(peak, s.z);
    ticks++;
  } while (isFlying(s) && ticks < max);
  return { peak, ticks, events };
}

/** Ride straight down the run untucked to `along`, then press hop (or not), and on to `to`: the events. */
function hopAt(course: Course, at: number | null, to: number, speed = 620, from = at === null ? 2000 : at - 600): number[][] {
  const s = sledOn(course, from, 0, speed);
  const events: number[][] = [];
  let pressed = false;
  for (let i = 0; i < 2000 && s.along < to; i++) {
    const hop = at !== null && !pressed && s.along >= at;
    if (hop) pressed = true;
    stepSled(s, hop ? IN_HOP : 0, course, 0, events);
  }
  return events;
}

describe("a hop", () => {
  it("is about half a second of air and 27 high, on any grade", () => {
    for (const speed of [0, 300, 650]) {
      const s = sledOn(STRAIGHT, 3000, 0, speed);
      stepSled(s, IN_HOP, STRAIGHT, 0);
      const f = flight(s, STRAIGHT);
      expect(f.peak).toBeGreaterThan(25);
      expect(f.peak).toBeLessThan(28);
      expect((f.ticks + 1) / 60).toBeGreaterThan(0.45);
      expect((f.ticks + 1) / 60).toBeLessThan(0.55);
      const land = ofKind(f.events, EV_LAND)[0];
      // Too short a flight for a kick.
      expect(land[3]).toBe(LAND_PLAIN);
      expect(land[4]).toBe(0);
    }
  });

  it("goes from the ground only, on a press, and says so", () => {
    const s = sledOn(STRAIGHT, 3000, 0, 500);
    const events: number[][] = [];
    stepSled(s, IN_HOP, STRAIGHT, 0, events);
    expect(ofKind(events, EV_TAKEOFF)).toEqual([[EV_TAKEOFF, 0, TAKEOFF_HOP, -1]]);
    const vz = s.vz;
    // Held, or pressed again in the air: nothing more.
    stepSled(s, IN_HOP, STRAIGHT, 0, events);
    stepSled(s, 0, STRAIGHT, 0, events);
    stepSled(s, IN_HOP, STRAIGHT, 0, events);
    expect(s.vz).toBeLessThan(vz);
    expect(ofKind(events, EV_TAKEOFF)).toHaveLength(1);
  });

  it("keeps its speed in the air: tucking does nothing, and it turns only a little", () => {
    const a = sledOn(STRAIGHT, 3000, 0, 600);
    const b = sledOn(STRAIGHT, 3000, 0, 600);
    stepSled(a, IN_HOP, STRAIGHT, 0);
    stepSled(b, IN_HOP | packInput(0, true, false, false), STRAIGHT, 0);
    for (let i = 0; i < 20; i++) {
      stepSled(a, 0, STRAIGHT, 0);
      stepSled(b, packInput(0, true, false, false), STRAIGHT, 0);
    }
    expect(isFlying(a)).toBe(true);
    expect(speedOf(b)).toBeCloseTo(speedOf(a), 6);
    const c = sledOn(STRAIGHT, 3000, 0, 600);
    stepSled(c, IN_HOP, STRAIGHT, 0);
    const a0 = c.a;
    for (let i = 0; i < 20; i++) stepSled(c, packInput(1, false, false, false), STRAIGHT, 0);
    expect(c.a - a0).toBeCloseTo((AIR.turn * 20) / 60, 6);
  });
});

describe("a kicker", () => {
  const k = KICKED.kickers[0];

  /** From just before the kicker's foot at a speed down the run: the flight. */
  function launch(speed: number, bits = 0): ReturnType<typeof flight> & { s: Sled } {
    const s = sledOn(KICKED, k.along - 20, 0, speed);
    const events: number[][] = [];
    while (!isFlying(s)) stepSled(s, 0, KICKED, 0, events);
    const f = flight(s, KICKED, bits);
    return { ...f, events: [...events, ...f.events], s };
  }

  it("launches a sled further the faster it's going: most of a second at 600", () => {
    const slow = launch(600);
    const fast = launch(850);
    expect(ofKind(slow.events, EV_TAKEOFF)).toEqual([[EV_TAKEOFF, 0, TAKEOFF_KICKER, 0]]);
    expect(slow.ticks / 60).toBeGreaterThan(0.75);
    expect(slow.ticks / 60).toBeLessThan(0.95);
    expect(fast.ticks).toBeGreaterThan(slow.ticks * 1.2);
    expect(fast.peak).toBeGreaterThan(slow.peak * 1.4);
  });

  it("gives a kick of speed for a straight landing, in proportion to the air", () => {
    const f = launch(700);
    const land = ofKind(f.events, EV_LAND)[0];
    expect(land[3]).toBe(LAND_STRAIGHT);
    expect(land[2]).toBeGreaterThanOrEqual(LAND.minAir);
    expect(land[4]).toBe(Math.min(LAND.max, land[2] * LAND.perAir));
    expect(f.s.boost).toBe(land[4]);
    const v = forwardSpeed(f.s);
    for (let i = 0; i < 40; i++) stepSled(f.s, packInput(0, true, false, false), KICKED, 0);
    expect(forwardSpeed(f.s)).toBeGreaterThan(v + 60);
  });

  it("wipes out a sled that lands sideways", () => {
    // Full lock all through a long flight turns it past the limit.
    const f = launch(850, packInput(1, false, false, false));
    const land = ofKind(f.events, EV_LAND)[0];
    expect(land[3]).toBe(LAND_SIDEWAYS);
    expect(ofKind(f.events, EV_WIPEOUT)).toEqual([[EV_WIPEOUT, 0, CAUSE_LANDING, expect.any(Number), expect.any(Number)]]);
    expect(f.s.spun).toBeGreaterThan(0);
    // A short flight on full lock turns it too little to matter.
    const short = launch(450, packInput(1, false, false, false));
    expect(ofKind(short.events, EV_WIPEOUT)).toHaveLength(0);
  });

  it("leaves a sled that rides beside it on the ground", () => {
    const s = sledOn(KICKED, k.along - 20, k.d + k.half + 30, 600);
    const events: number[][] = [];
    for (let i = 0; i < 60; i++) stepSled(s, 0, KICKED, 0, events);
    expect(ofKind(events, EV_TAKEOFF)).toHaveLength(0);
  });
});

describe("clearing obstacles", () => {
  const [tree, rock] = BLOCKED.obstacles.filter((o) => Math.abs(o.d) < 1);
  // The log's circle nearest the middle of the piste.
  const log = BLOCKED.obstacles.filter((o) => o.kind === "log").reduce((a, o) => (Math.abs(o.d) < Math.abs(a.d) ? o : a));

  it("wipes out a sled that rides into a log, a rock or a tree", () => {
    for (const [o, cause] of [
      [tree, CAUSE_TREE],
      [rock, CAUSE_ROCK],
      [log, CAUSE_LOG],
    ] as const)
      expect(ofKind(hopAt(BLOCKED, null, o.along + 200, 620, o.along - 600), EV_WIPEOUT)[0][2]).toBe(cause);
  });

  it("clears a log with a hop", () => {
    const events = hopAt(BLOCKED, log.along - 32 - 0.12 * 620, log.along + 200);
    expect(ofKind(events, EV_WIPEOUT)).toHaveLength(0);
  });

  it("clears a rock with a well-timed hop, and not with a late one", () => {
    expect(ofKind(hopAt(BLOCKED, rock.along - 0.25 * 620, rock.along + 200), EV_WIPEOUT)).toHaveLength(0);
    expect(ofKind(hopAt(BLOCKED, rock.along - 0.05 * 620, rock.along + 200), EV_WIPEOUT)[0][2]).toBe(CAUSE_ROCK);
  });

  it("never clears a tree", () => {
    expect(ofKind(hopAt(BLOCKED, tree.along - 0.25 * 620, tree.along + 200), EV_WIPEOUT)[0][2]).toBe(CAUSE_TREE);
  });
});
