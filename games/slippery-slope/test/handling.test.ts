import { describe, expect, it } from "vitest";
import { inPowder, type Course } from "../src/shared/courses";
import {
  EV_BANK,
  IN_BRAKE,
  IN_HOP,
  IN_TUCK,
  PADDLE,
  TUNE,
  facingCourse,
  forwardSpeed,
  overLog,
  packInput,
  speedOf,
  steerOf,
  stepSled,
  type Sled,
} from "../src/shared/sim";
import { BLOCKED, FEATURED, STRAIGHT, WEDGED, WIDE, place, slope, started } from "./helpers";

const TUCK = packInput(0, true, false, false);
const FLAT = slope(0, 1500);
const STEEP = slope(0.4, 1500);
const STEEPEST = slope(0.45, 1500);

/** A sled on a course, standing at `along` and `d`, moving down the run at `speed`. */
function sledOn(course: Course, along = 1000, d = 0, speed = 0, a = 0): Sled {
  const w = started([0], course);
  return place(w, 0, along, d, speed, a);
}

function ride(s: Sled, bits: number, ticks: number, course: Course, events?: number[][]): void {
  for (let i = 0; i < ticks; i++) stepSled(s, bits, course, 0, events);
}

/** The angle between where the sled points and where it's going, in degrees. */
function slipDeg(s: Sled): number {
  const d = Math.atan2(s.vy, s.vx) - s.a;
  return Math.abs((Math.atan2(Math.sin(d), Math.cos(d)) * 180) / Math.PI);
}

describe("input bits", () => {
  it("packs and reads the steering in eighths, and nothing pressed is 0", () => {
    expect(packInput(0, false, false, false)).toBe(0);
    for (const s of [-1, -0.5, -0.125, 0, 0.25, 0.875, 1]) expect(steerOf(packInput(s, true, true, true))).toBe(s);
    expect(steerOf(packInput(3, false, false, false))).toBe(1);
    const b = packInput(-1, true, false, true);
    expect(b & IN_TUCK).toBeTruthy();
    expect(b & IN_BRAKE).toBe(0);
    expect(b & IN_HOP).toBeTruthy();
  });
});

describe("speed down the slope", () => {
  it("runs to about 620 untucked and 730 tucked on a 0.25 grade, and 785 untucked on 0.40", () => {
    const untucked = sledOn(WIDE, 500, 0, 300);
    const tucked = sledOn(WIDE, 500, 0, 300);
    const steep = sledOn(STEEP, 500, 0, 700);
    ride(untucked, 0, 1500, WIDE);
    ride(tucked, TUCK, 1500, WIDE);
    ride(steep, 0, 900, STEEP);
    expect(forwardSpeed(untucked)).toBeGreaterThan(605);
    expect(forwardSpeed(untucked)).toBeLessThan(625);
    expect(forwardSpeed(tucked)).toBeGreaterThan(710);
    expect(forwardSpeed(tucked)).toBeLessThan(735);
    expect(forwardSpeed(steep)).toBeGreaterThan(765);
    expect(forwardSpeed(steep)).toBeLessThan(790);
  });

  it("picks up speed with the grade: a sled set off at a walk is past 400 in 4 s on 0.25", () => {
    const s = sledOn(WIDE, 500, 0, 50);
    ride(s, TUCK, 240, WIDE);
    expect(forwardSpeed(s)).toBeGreaterThan(400);
  });

  it("brakes to a stop on the steepest pitch from flat out, and holds there", () => {
    const s = sledOn(STEEPEST, 500, 0, 900);
    let ticks = 0;
    while (speedOf(s) > 2 && ticks < 600) {
      stepSled(s, IN_BRAKE, STEEPEST, 0);
      ticks++;
    }
    expect(ticks / 60).toBeLessThan(4);
    ride(s, IN_BRAKE, 120, STEEPEST);
    expect(speedOf(s)).toBeLessThan(2);
  });

  it("costs speed to carve: steering takes a little off", () => {
    const straight = sledOn(FLAT, 1000, 0, 500);
    const carving = sledOn(FLAT, 1000, 0, 500);
    ride(straight, 0, 30, FLAT);
    ride(carving, packInput(0.5, false, false, false), 30, FLAT);
    const lost = speedOf(straight) - speedOf(carving);
    expect(lost).toBeGreaterThan(8);
    expect(lost).toBeLessThan(40);
  });
});

describe("grip and steering", () => {
  it("holds a bend of radius 500 at 520 without sliding, and slides at full lock at speed", () => {
    const s = sledOn(FLAT, 2000, 0, 520);
    // About 520 / 500 radians a second: a little over half lock.
    ride(s, packInput(0.5, false, false, false), 30, FLAT);
    expect(slipDeg(s)).toBeLessThan(3);
    const fast = sledOn(FLAT, 2000, 0, 750);
    ride(fast, packInput(1, false, false, false), 30, FLAT);
    expect(slipDeg(fast)).toBeGreaterThan(10);
  });

  it("turns less sharply tucked", () => {
    const up = sledOn(WIDE, 2000, 0, 500);
    const down = sledOn(WIDE, 2000, 0, 500);
    ride(up, packInput(1, false, false, false), 20, WIDE);
    ride(down, packInput(1, true, false, false), 20, WIDE);
    const turned = (s: Sled): number => Math.abs(s.a - Math.PI / 2);
    expect(turned(down)).toBeLessThan(turned(up) * 0.7);
  });

  it("slides the back round braking while steering at speed", () => {
    const plain = sledOn(FLAT, 2000, 0, 500);
    const braked = sledOn(FLAT, 2000, 0, 500);
    ride(plain, packInput(1, false, false, false), 20, FLAT);
    ride(braked, packInput(1, false, true, false), 20, FLAT);
    expect(slipDeg(braked)).toBeGreaterThan(slipDeg(plain) + 10);
  });

  it("turns even stopped, and paddles from a standstill tucked on the flat", () => {
    const s = sledOn(FLAT, 2000, 0, 0);
    const a0 = s.a;
    ride(s, packInput(1, false, false, false), 30, FLAT);
    expect(s.a - a0).toBeGreaterThan(0.3);
    expect(speedOf(s)).toBe(0);
    ride(s, TUCK, 120, FLAT);
    expect(forwardSpeed(s)).toBeGreaterThan(100);
    expect(forwardSpeed(s)).toBeLessThanOrEqual(PADDLE.top + 1e-9);
    // Untucked, nothing pushes it on the flat: it glides to a stop again.
    ride(s, 0, 1800, FLAT);
    expect(speedOf(s)).toBe(0);
  });

  it("is never stranded: stopped, turned uphill, in the powder against the bank, tuck and steering get it going", () => {
    const c = STRAIGHT;
    const s = sledOn(c, 3000, c.wall - TUNE.radius, 0, Math.PI);
    expect(inPowder(c, s.d)).toBe(true);
    for (let i = 0; i < 480; i++) {
      // Steer for straight down the run, tucked.
      const off = Math.atan2(Math.sin(c.heading[s.seg] - s.a), Math.cos(c.heading[s.seg] - s.a));
      stepSled(s, packInput(Math.max(-1, Math.min(1, off * 2)), true, false, false), c, 0);
    }
    expect(facingCourse(s, c)).toBeGreaterThan(0.9);
    expect(forwardSpeed(s)).toBeGreaterThan(100);
  });
});

describe("the snow", () => {
  it("slows a sled to about half speed in the powder", () => {
    const c = STRAIGHT;
    const s = sledOn(c, 1000, c.half + 35, 620);
    ride(s, 0, 600, c);
    expect(inPowder(c, s.d)).toBe(true);
    expect(forwardSpeed(s)).toBeGreaterThan(620 * 0.42);
    expect(forwardSpeed(s)).toBeLessThan(620 * 0.55);
  });

  it("bounces a sled off the bank, losing speed, and says so", () => {
    const c = STRAIGHT;
    const s = sledOn(c, 3000, c.half, 500, Math.PI / 4);
    const events: number[][] = [];
    for (let i = 0; i < 60 && !events.length; i++) {
      stepSled(s, 0, c, 0, events);
      expect(s.d).toBeLessThanOrEqual(c.wall - TUNE.radius + 1e-9);
    }
    const bank = events.find((e) => e[0] === EV_BANK)!;
    expect(bank[1]).toBe(0);
    expect(bank[2]).toBeGreaterThan(150);
    const across = -s.vx * c.ty[s.seg] + s.vy * c.tx[s.seg];
    expect(across).toBeLessThan(0);
    expect(speedOf(s)).toBeLessThan(500);
  });

  it("turns a sled run nose-first into the bank along it: tucked, or with no input at all, it slides on", () => {
    const c = STRAIGHT;
    for (const side of [-1, 1]) {
      for (const into of [0.3, 0.8, 1.2, 1.5]) {
        for (const bits of [TUCK, 0]) {
          const s = sledOn(c, 3000, side * (c.wall - TUNE.radius), 0, side * into);
          ride(s, bits, 60, c);
          expect(facingCourse(s, c), `side ${side}, ${into} rad in, input ${bits}: 1 s`).toBeGreaterThan(0.9);
          ride(s, bits, 60, c);
          const tag = `side ${side}, ${into} rad in, input ${bits}: 2 s`;
          expect(forwardSpeed(s), tag).toBeGreaterThan(bits ? 150 : 120);
        }
      }
    }
  });

  it("lets a slow sled slip round an obstacle it's pressed against: on a bank behind a rock, or at rest behind a tree, it slides on", () => {
    for (const bits of [TUCK, 0]) {
      // On each bank just above the rock beside it, which leaves no room to pass on the bank's side.
      for (const rock of WEDGED.obstacles) {
        const side = rock.d > 0 ? 1 : -1;
        const s = sledOn(WEDGED, rock.along - 60, side * (WEDGED.wall - TUNE.radius), 0, 0);
        ride(s, bits, 300, WEDGED);
        const tag = `the rock by the ${side > 0 ? "right" : "left"} bank, input ${bits}`;
        expect(s.along, tag).toBeGreaterThan(rock.along + 100);
        expect(s.falls, tag).toBe(0);
      }
      // At rest right behind a tree on the centre line.
      const tree = BLOCKED.obstacles.find((o) => o.kind === "tree")!;
      const s = sledOn(BLOCKED, tree.along - tree.r - TUNE.radius - 2, tree.d, 0, 0);
      ride(s, bits, 300, BLOCKED);
      expect(s.along, `behind the tree, input ${bits}`).toBeGreaterThan(tree.along + 100);
      expect(s.falls, `behind the tree, input ${bits}`).toBe(0);
    }
  });

  it("lets a slow sled clamber over a log: at rest behind one it's soon past, whatever it holds, and a fast one still wipes out", () => {
    // The log's circle nearest the middle of the piste.
    const log = BLOCKED.obstacles.filter((o) => o.kind === "log").reduce((a, o) => (Math.abs(o.d) < Math.abs(a.d) ? o : a));
    const touching = log.along - log.r - TUNE.radius;
    for (const bits of [0, TUCK, IN_HOP, packInput(1, true, false, false)]) {
      const s = sledOn(BLOCKED, touching, log.d, 0, 0);
      let over = 0;
      let fastest = 0;
      let ticks = 0;
      while (s.along < log.along + 60 && ticks < 600) {
        // A hop is a press: a tap every 0.7 s.
        stepSled(s, bits === IN_HOP && ticks % 42 >= 6 ? 0 : bits, BLOCKED, ticks);
        ticks++;
        if (overLog(s, BLOCKED)) {
          over++;
          fastest = Math.max(fastest, speedOf(s));
        }
      }
      const tag = `input ${bits}`;
      expect(ticks, tag).toBeLessThan(150);
      expect(over, tag).toBeGreaterThan(20);
      expect(fastest, tag).toBeLessThan(TUNE.clamberTop);
      expect(s.falls, tag).toBe(0);
    }
    // Ridden into at speed, a log is still a wipeout.
    const fast = sledOn(BLOCKED, log.along - 200, log.d, 400, 0);
    ride(fast, 0, 60, BLOCKED);
    expect(fast.falls).toBe(1);
    expect(TUNE.clamber).toBeLessThan(TUNE.clamberTop);
  });

  it("still makes hitting the bank hard cost: the turn along it is for a slow sled only", () => {
    const c = STRAIGHT;
    const s = sledOn(c, 3000, c.wall - TUNE.radius - 2, 600, 0.8);
    stepSled(s, 0, c, 0);
    expect(speedOf(s)).toBeLessThan(600 * 0.75);
    expect(TUNE.bankTurnTop).toBeLessThan(600);
  });

  it("is fast on ice, but the runners hardly grip and the sled hardly turns", () => {
    const c = FEATURED;
    const ice = c.ice[0];
    const onIce = sledOn(c, ice.from + 50, 0, 620);
    const off = sledOn(c, ice.from - 1100, 0, 620);
    ride(onIce, 0, 60, c);
    ride(off, 0, 60, c);
    expect(speedOf(onIce)).toBeGreaterThan(speedOf(off) + 15);
    const turnOn = sledOn(c, ice.from + 50, 0, 500);
    const turnOff = sledOn(c, ice.from - 1100, 0, 500);
    ride(turnOn, packInput(1, false, false, false), 20, c);
    ride(turnOff, packInput(1, false, false, false), 20, c);
    const turned = (s: Sled): number => Math.abs(s.a - c.heading[s.seg]);
    expect(turned(turnOn)).toBeLessThan(turned(turnOff) * 0.35);
  });
});
