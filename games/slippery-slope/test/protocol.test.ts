import { describe, expect, it } from "vitest";
import { LocalRoom } from "../src/client/loopback";
import { COURSES } from "../src/shared/courses";
import {
  DEFAULT_SETTINGS,
  SETTING_CHOICES,
  SLED_FIELDS,
  frameOf,
  newView,
  readFrame,
  sledFromNumbers,
  sledToNumbers,
} from "../src/shared/protocol";
import { EV_TAKEOFF, IN_HOP, newSled, newWorld, type Sled } from "../src/shared/sim";
import { place, run, started } from "./helpers";

describe("settings", () => {
  it("default to the first course, 6 sleds, Normal, each among its choices", () => {
    expect(DEFAULT_SETTINGS).toEqual({ course: COURSES[0].id, fill: 6, cpuLevel: "normal" });
    expect(SETTING_CHOICES.course).toEqual(COURSES.map((c) => c.id));
    expect(SETTING_CHOICES.fill).toEqual([0, 4, 6, 8]);
    expect(SETTING_CHOICES.cpuLevel).toEqual(["easy", "normal", "hard"]);
    for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof typeof DEFAULT_SETTINGS)[])
      expect(SETTING_CHOICES[key] as unknown[]).toContain(DEFAULT_SETTINGS[key]);
  });
});

describe("a sled as numbers", () => {
  it("round-trips every field, positions to 0.01 and angles to 0.0001", () => {
    const s: Sled = newSled(5, 123.456789, -98.7654321, 1.23456789);
    Object.assign(s, {
      vx: 401.239,
      vy: -3.14159,
      w: -2.71828,
      z: 12.3456,
      vz: -101.987,
      safe: 12,
      slip: 3,
      spun: 7,
      boost: 40,
      air: 22,
      last: 13,
      seg: 211,
      along: 6345.6789,
      d: -45.678,
      fin: 4567,
      tow: 0.123456,
      top: 912.345,
      falls: 2,
    });
    const n = sledToNumbers(s);
    expect(n).toHaveLength(SLED_FIELDS);
    expect(Object.keys(s)).toHaveLength(SLED_FIELDS);
    const back = sledFromNumbers(n);
    for (const key of Object.keys(s) as (keyof Sled)[]) {
      const tol = key === "a" || key === "w" || key === "tow" ? 0.00005 : 0.005;
      expect(Math.abs(back[key] - s[key]), key).toBeLessThanOrEqual(tol);
    }
    // At an offset, into an existing sled.
    const into = newSled(0, 0, 0, 0);
    expect(sledFromNumbers([9, 9, ...n], 2, into)).toBe(into);
    expect(into.slot).toBe(5);
    expect(into.falls).toBe(2);
  });
});

describe("the frame", () => {
  it("carries the whole race, and reads back into a view that reuses its sleds", () => {
    const w = started([0, 2, 5]);
    w.base = 120;
    place(w, 0, 3000, 0, 300).z = 14;
    run(w, 1);
    w.finished = 1;
    w.events.push([1], [9, 0, 1, 1800]);
    const f = frameOf(w);
    expect(f.t).toBe("f");
    expect(f.k).toBe(w.tick);
    expect(f.base).toBe(120);
    expect(f.fin).toBe(1);
    expect(f.sl).toHaveLength(3 * SLED_FIELDS);
    expect(f.e).toEqual(w.events);
    expect(f.e).not.toBe(w.events);
    // Through JSON, as it goes over the wire.
    const view = newView(w.course);
    const before = (view.sleds[0] = newSled(0, 0, 0, 0));
    readFrame(JSON.parse(JSON.stringify(f)), view);
    expect(view.sleds[0]).toBe(before);
    expect(view.sleds.map((s) => (s ? s.slot : -1))).toEqual([0, -1, 2, -1, -1, 5, -1, -1]);
    for (const slot of [0, 2, 5]) {
      const s = w.sleds[slot]!;
      const v = view.sleds[slot]!;
      expect(v.x).toBeCloseTo(s.x, 2);
      expect(v.along).toBeCloseTo(s.along, 2);
      expect(v.z).toBeCloseTo(s.z, 2);
    }
    expect(view.base).toBe(120);
    expect(view.finished).toBe(1);
    expect(view.events).toEqual(f.e);

    // A sled gone from the next frame goes from the view.
    w.sleds[5] = null;
    readFrame(frameOf(w), view);
    expect(view.sleds[5]).toBeNull();
  });

  it("is the same for the same world", () => {
    const a = newWorld(COURSES[1], [0, 1, 2, 3], 99);
    const b = newWorld(COURSES[1], [0, 1, 2, 3], 99);
    expect(frameOf(a)).toEqual(frameOf(b));
  });
});

describe("the local room", () => {
  it("runs a race in the page: CPUs ride, a player's queued inputs apply from their tick, a brief hop still counts", () => {
    const room = new LocalRoom(
      COURSES[0],
      [
        { slot: 0, cpu: null },
        { slot: 1, cpu: "hard" },
      ],
      5,
    );
    const go = room.world.go;
    room.input(0, go + 30, IN_HOP);
    room.input(0, go + 30, 0);
    const events: number[][] = [];
    for (let i = 0; i < go + 120; i++) {
      room.step();
      events.push(...room.frame().e);
    }
    expect(events.filter((e) => e[0] === EV_TAKEOFF && e[1] === 0)).toHaveLength(1);
    expect(room.world.sleds[1]!.along).toBeGreaterThan(room.world.sleds[0]!.along - 2000);
    expect(room.world.sleds[1]!.along).toBeGreaterThan(COURSES[0].start);
    expect(room.frame().e).toEqual([]);
  });
});
