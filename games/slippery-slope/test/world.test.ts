import { describe, expect, it } from "vitest";
import { drive, newPilot } from "../src/shared/ai";
import { COUNTDOWN_TICKS, FINISH_WINDOW_TICKS, RACE_CAP_TICKS, SETTLE_TICKS, secs } from "../src/shared/constants";
import { COURSES } from "../src/shared/courses";
import { frameOf } from "../src/shared/protocol";
import {
  BOOST,
  CAUSE_TREE,
  EV_BUMP,
  EV_END,
  EV_FINISH,
  EV_GATE,
  EV_GO,
  EV_WIPEOUT,
  IN_BRAKE,
  PUSH,
  TOW,
  TUNE,
  WIPE,
  collideSleds,
  forwardSpeed,
  newWorld,
  packInput,
  placeOf,
  placeSled,
  progress,
  raceTick,
  speedOf,
  standings,
  stepSled,
  stepWorld,
} from "../src/shared/sim";
import { BLOCKED, FEATURED, STRAIGHT, follow, ofKind, place, run, started } from "./helpers";

const TUCK = packInput(0, true, false, false);

describe("the start", () => {
  it("holds every sled still through the countdown, then pushes them all off the same at GO", () => {
    const w = newWorld(STRAIGHT, [0, 3, 5], 7);
    const at = w.sleds.map((s) => (s ? [s.x, s.y] : null));
    const ev = run(w, COUNTDOWN_TICKS, [TUCK, 0, 0, TUCK, 0, TUCK]);
    expect(w.sleds.map((s) => (s ? [s.x, s.y] : null))).toEqual(at);
    expect(ofKind(ev, EV_GO)).toHaveLength(1);
    expect(raceTick(w)).toBe(0);
    run(w, 1);
    for (const s of [0, 3, 5]) expect(forwardSpeed(w.sleds[s]!)).toBeGreaterThan(PUSH.speed - 5);
    expect(raceTick(w)).toBe(1);
  });

  it("deals the grid at random by the seed, onto different places", () => {
    const orders = [1, 2, 3, 4, 5, 6].map((seed) => {
      const w = newWorld(STRAIGHT, [0, 1, 2, 3, 4, 5, 6, 7], seed);
      return w.sleds.map((s) => STRAIGHT.grid.findIndex((g) => g.x === s!.x && g.y === s!.y));
    });
    for (const o of orders) expect(new Set(o).size).toBe(8);
    expect(new Set(orders.map((o) => o.join())).size).toBeGreaterThan(1);
  });

  it("ends at the 4-minute cap whatever happens", () => {
    const w = newWorld(STRAIGHT, [0], 1);
    expect(w.end).toBe(COUNTDOWN_TICKS + RACE_CAP_TICKS);
    const carried = newWorld(STRAIGHT, [0], 1, secs(100));
    expect(carried.end - carried.go).toBe(RACE_CAP_TICKS - secs(100));
  });
});

describe("wipeouts", () => {
  const tree = BLOCKED.obstacles.find((o) => o.kind === "tree")!;

  it("cost most of the speed, a second out of control, then a second and a half flashing", () => {
    const w = started([0], BLOCKED);
    const s = place(w, 0, tree.along - 300, 0, 620);
    const events: number[][] = [];
    let before = 0;
    while (!events.length) {
      before = speedOf(s);
      stepSled(s, 0, BLOCKED, 0, events);
    }
    expect(events[0]).toEqual([EV_WIPEOUT, 0, CAUSE_TREE, expect.any(Number), expect.any(Number)]);
    expect(speedOf(s)).toBeLessThan(before * WIPE.keep * 1.2);
    expect(s.spun).toBe(WIPE.spun);
    expect(s.safe).toBe(WIPE.spun + WIPE.safe);
    expect(s.falls).toBe(1);
    // Out of control: steering and tucking do nothing while it tumbles.
    const twin = structuredClone(s);
    for (let i = 0; i < WIPE.spun - 1; i++) {
      stepSled(s, packInput(1, true, false, true), BLOCKED, 0);
      stepSled(twin, 0, BLOCKED, 0);
    }
    expect(s.x).toBeCloseTo(twin.x, 9);
    expect(s.a).toBeCloseTo(twin.a, 9);
    expect(s.z).toBe(0);
  });

  it("can't happen again while flashing: an obstacle only blocks", () => {
    const w = started([0], BLOCKED);
    const s = place(w, 0, tree.along - 100, 0, 620);
    s.safe = 30;
    const events: number[][] = [];
    for (let i = 0; i < 20; i++) stepSled(s, 0, BLOCKED, 0, events);
    expect(ofKind(events, EV_WIPEOUT)).toHaveLength(0);
    expect(Math.hypot(s.x - tree.x, s.y - tree.y)).toBeGreaterThanOrEqual(tree.r + TUNE.radius - 1e-9);
  });

  it("cost about 2 to 3 seconds over a clean run", () => {
    // Tucked down a line, and once wiped out (a rider would) round the tree to the way.
    const time = (d: number): number => {
      const w = started([0], BLOCKED);
      const s = place(w, 0, tree.along - 2000, d, 700);
      let t = 0;
      while (s.along < tree.along + 2000 && t < 6000) {
        run(w, 1, (w) => [follow(w, 0, s.falls ? 110 : d)]);
        t++;
      }
      return t / 60;
    };
    const lost = time(0) - time(110);
    expect(lost).toBeGreaterThan(2);
    expect(lost).toBeLessThan(3);
  });
});

describe("sleds together", () => {
  it("bump each other apart, softly", () => {
    const w = started([0, 1]);
    const a = place(w, 0, 3000, -15, 600, 0.3);
    const b = place(w, 1, 3000, 15, 600, -0.3);
    const ev = run(w, 5);
    const bump = ofKind(ev, EV_BUMP)[0];
    expect(bump.slice(0, 3)).toEqual([EV_BUMP, 0, 1]);
    expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(2 * TUNE.radius - 1e-6);
    // Nobody wipes out from a bump.
    expect(ofKind(ev, EV_WIPEOUT)).toHaveLength(0);
  });

  it("pass when one is in the air over the other", () => {
    const w = started([0, 1]);
    const a = place(w, 0, 3000, 0, 600);
    const b = place(w, 1, 3000, 0, 600);
    b.z = 40;
    expect(collideSleds(a, b)).toBeNull();
    b.z = 10;
    expect(collideSleds(a, b)).not.toBeNull();
  });

  it("give a tow to a tucked sled close behind in line, on the piste: less drag, enough to close up", () => {
    const w = started([0, 1]);
    const lead = place(w, 0, 6000, 0, 730);
    const back = place(w, 1, 6000 - 200, 0, 730);
    run(w, TOW.rise, [1, 1]);
    expect(back.tow).toBeCloseTo(1, 9);
    expect(lead.tow).toBe(0);
    run(w, 300, [1, 1]);
    // Both tucked: the one in the tow has gained on the one ahead.
    expect(lead.along - back.along).toBeLessThan(150);
    // Sitting up, a tow does nothing: the gap holds.
    const w1 = started([0, 1]);
    const lead1 = place(w1, 0, 6000, 0, 620);
    const back1 = place(w1, 1, 6000 - 200, 0, 620);
    run(w1, 300 + TOW.rise, [0, 0]);
    expect(back1.tow).toBeCloseTo(1, 9);
    expect(lead1.along - back1.along).toBeCloseTo(200, 0);
    // Out of line: none.
    const w2 = started([0, 1]);
    place(w2, 0, 6000, 0, 620);
    const wide = place(w2, 1, 6000 - 200, TOW.across + 30, 620);
    run(w2, TOW.rise, [0, 0]);
    expect(wide.tow).toBe(0);
  });
});

describe("the course's features", () => {
  it("give a burst of speed through a speed gate, and say so", () => {
    const c = FEATURED;
    const g = c.gates[0];
    const w = started([0, 1], c);
    const through = place(w, 0, g.along - 300, g.d, 600);
    const past = place(w, 1, g.along - 300, g.d + g.half + 40, 600);
    const ev = run(w, 60);
    expect(ofKind(ev, EV_GATE)).toEqual([[EV_GATE, 0, 0]]);
    expect(through.boost).toBeGreaterThan(0);
    expect(through.boost).toBeLessThanOrEqual(BOOST.gate);
    expect(speedOf(through)).toBeGreaterThan(speedOf(past) + 100);
    run(w, 120);
    // The burst bleeds off once it's over.
    expect(speedOf(through)).toBeLessThan(BOOST.speed);
  });

  it("end a burst when the brake goes on", () => {
    const w = started([0]);
    const s = place(w, 0, 3000, 0, 600);
    s.boost = 50;
    stepSled(s, IN_BRAKE, STRAIGHT, 0);
    expect(s.boost).toBe(0);
  });
});

describe("finishing", () => {
  it("times the line, places the finishers, and gives the rest 30 seconds", () => {
    const c = STRAIGHT;
    const w = started([0, 1, 2]);
    place(w, 0, c.finish - 100, -60, 600);
    place(w, 1, c.finish - 400, 0, 600);
    place(w, 2, 2000, 60, 0);
    const now = w.tick;
    const ev = run(w, 60, (w) => [follow(w, 0, -60), follow(w, 1), IN_BRAKE]);
    const fins = ofKind(ev, EV_FINISH);
    expect(fins.map((e) => [e[1], e[2]])).toEqual([
      [0, 1],
      [1, 2],
    ]);
    expect(w.sleds[0]!.fin).toBe(fins[0][3]);
    expect(w.sleds[0]!.fin).toBeLessThan(w.sleds[1]!.fin);
    expect(w.finished).toBe(2);
    // The first finish brought the end to 30 s after it.
    const first = now + Math.round(((c.finish - (c.finish - 100)) / 600) * 60);
    expect(Math.abs(w.end - (first + FINISH_WINDOW_TICKS))).toBeLessThan(5);
    expect(standings(w)).toEqual([0, 1, 2]);
    expect(placeOf(w, 2)).toBe(3);
    expect(progress(w.sleds[0]!)).toBeGreaterThan(progress(w.sleds[1]!));
    // The last one never gets there: the race ends with it on the hill.
    const rest = run(w, FINISH_WINDOW_TICKS + 10, [0, 0, IN_BRAKE]);
    expect(ofKind(rest, EV_END)).toHaveLength(1);
    expect(w.tick).toBe(w.end);
    expect(w.sleds[2]!.fin).toBe(0);
    // Nothing moves from the end on.
    const x = w.sleds[2]!.x;
    run(w, 10);
    expect(w.sleds[2]!.x).toBe(x);
  });

  it("ends a second after the last sled finishes", () => {
    const c = STRAIGHT;
    const w = started([0, 1]);
    place(w, 0, c.finish - 100, -60, 600);
    place(w, 1, c.finish - 200, 60, 600);
    let t = 0;
    while (w.finished < 2) {
      run(w, 1);
      t++;
    }
    expect(w.end).toBe(w.tick + SETTLE_TICKS);
  });

  it("brings a finished sled to a stop in the run-out as a ghost, whatever its input", () => {
    const c = STRAIGHT;
    const w = started([0, 1]);
    const s = place(w, 0, c.finish - 50, 0, 900);
    run(w, 10, [TUCK]);
    expect(s.fin).toBeGreaterThan(0);
    // A racing sled right on top of it isn't bumped.
    const other = place(w, 1, s.along, 0, 0);
    const ev = run(w, 1, [TUCK]);
    expect(ofKind(ev, EV_BUMP)).toHaveLength(0);
    other.x = 1e5;
    run(w, 600, [TUCK, 0]);
    expect(speedOf(s)).toBeLessThan(1);
    expect(s.along).toBeLessThan(c.total);
    expect(s.along).toBeGreaterThan(c.finish);
  });
});

describe("a recovery", () => {
  it("stands a sled anywhere on the course, stopped and facing down, keeping its results", () => {
    const c = COURSES[1];
    const w = newWorld(c, [2], 1, secs(40));
    const s = w.sleds[2]!;
    s.top = 812;
    s.falls = 3;
    s.vx = 400;
    placeSled(w, 2, 20_000, 1);
    expect(s.along).toBe(20_000);
    expect(s.d).toBe(60);
    expect(speedOf(s)).toBe(0);
    expect(s.top).toBe(812);
    expect(s.falls).toBe(3);
    expect(Math.cos(s.a) * c.tx[s.seg] + Math.sin(s.a) * c.ty[s.seg]).toBeGreaterThan(0.999);
    // Lanes are kept on the piste.
    expect(Math.abs(placeSled(w, 5, 9000, 9).d)).toBeLessThanOrEqual(c.half - TUNE.radius);
  });
});

describe("a race", () => {
  it("is the same for the same seed and inputs", () => {
    const race = (): string => {
      const c = COURSES[2];
      const w = newWorld(c, [0, 1, 2, 3, 4, 5], 42);
      const pilots = [0, 1, 2, 3, 4, 5].map((i) => newPilot(i % 2 ? "hard" : "easy", 100 + i));
      const frames: string[] = [];
      for (let t = 0; t < 1800; t++) {
        stepWorld(
          w,
          pilots.map((p, i) => drive(p, w, i)),
        );
        if (t % 60 === 0) frames.push(JSON.stringify(frameOf(w)));
        w.events = [];
      }
      return frames.join("\n");
    };
    expect(race()).toBe(race());
  });
});
