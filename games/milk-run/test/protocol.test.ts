import { describe, expect, it } from "vitest";
import {
  DEFAULT_SETTINGS,
  KART_FIELDS,
  SETTING_CHOICES,
  frameOf,
  kartFromNumbers,
  kartToNumbers,
  newView,
  readFrame,
} from "../src/shared/protocol";
import { ITEM_CHURN, ITEM_SPILL, newKart, newWorld, type Kart } from "../src/shared/sim";
import { TRACKS } from "../src/shared/tracks";
import { CRATED, place, run, started } from "./helpers";

describe("settings", () => {
  it("default to 3 laps, 6 floats, Normal, the first track, each among its choices", () => {
    expect(DEFAULT_SETTINGS).toEqual({ laps: 3, fill: 6, cpuLevel: "normal", track: TRACKS[0].id });
    expect(SETTING_CHOICES.laps).toEqual([2, 3, 5]);
    expect(SETTING_CHOICES.fill).toEqual([0, 4, 6, 8]);
    expect(SETTING_CHOICES.cpuLevel).toEqual(["easy", "normal", "hard"]);
    expect(SETTING_CHOICES.track).toEqual(TRACKS.map((t) => t.id));
    for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof typeof DEFAULT_SETTINGS)[])
      expect(SETTING_CHOICES[key] as unknown[]).toContain(DEFAULT_SETTINGS[key]);
  });
});

describe("a float as numbers", () => {
  it("round-trips every field, positions to 0.01 and angles to 0.0001", () => {
    const k: Kart = newKart(5, 123.456789, -98.7654321, 1.23456789);
    Object.assign(k, {
      vx: 401.239,
      vy: -3.14159,
      w: -2.71828,
      item: ITEM_SPILL,
      safe: 12,
      slip: 3,
      spun: 7,
      boost: 40,
      shield: 300,
      last: 13,
      seg: 211,
      along: 6345.6789,
      d: -45.678,
      lap: 2,
      top: 3,
      fin: 4567,
      best: 1789,
      lapAt: 3001,
    });
    const n = kartToNumbers(k);
    expect(n).toHaveLength(KART_FIELDS);
    const back = kartFromNumbers(n);
    for (const key of Object.keys(k) as (keyof Kart)[]) {
      const tol = key === "a" || key === "w" ? 0.00005 : 0.005;
      expect(Math.abs(back[key] - k[key]), key).toBeLessThanOrEqual(tol);
    }
    // At an offset, into an existing float.
    const into = newKart(0, 0, 0, 0);
    expect(kartFromNumbers([9, 9, ...n], 2, into)).toBe(into);
    expect(into.slot).toBe(5);
    expect(into.lapAt).toBe(3001);
  });
});

describe("the frame", () => {
  it("carries the whole race, and reads back into a view that reuses its floats", () => {
    const w = started([0, 2, 5], CRATED, 4, 5);
    w.base = 120;
    place(w, 0, 3000, 0, 300).item = ITEM_CHURN;
    w.churns.push({ id: 3, owner: 0, along: 3333.333, d: -12.345, life: 100 });
    w.spills.push({ id: 4, owner: 2, x: 10.123, y: 20.456, life: 900 });
    w.pads[2].refill = 77;
    run(w, 1);
    w.events.push([1], [9, 0, 2, 1800]);
    const f = frameOf(w);
    expect(f.t).toBe("f");
    expect(f.k).toBe(w.tick);
    expect(f.base).toBe(120);
    expect(f.laps).toBe(5);
    expect(f.ka).toHaveLength(3 * KART_FIELDS);
    expect(f.e).toEqual(w.events);
    expect(f.e).not.toBe(w.events);
    // Through JSON, as it goes over the wire.
    const view = newView(CRATED);
    const before = (view.karts[0] = newKart(0, 0, 0, 0));
    readFrame(JSON.parse(JSON.stringify(f)), view);
    expect(view.karts[0]).toBe(before);
    expect(view.karts.map((k) => (k ? k.slot : -1))).toEqual([0, -1, 2, -1, -1, 5, -1, -1]);
    for (const s of [0, 2, 5]) {
      const k = w.karts[s]!;
      const v = view.karts[s]!;
      expect(v.x).toBeCloseTo(k.x, 2);
      expect(v.along).toBeCloseTo(k.along, 2);
      expect(v.lap).toBe(k.lap);
    }
    expect(view.churns).toHaveLength(1);
    expect(view.churns[0].id).toBe(3);
    expect(view.churns[0].along).toBeCloseTo(w.churns[0].along, 2);
    expect(view.spills).toEqual([{ id: 4, owner: 2, x: 10.12, y: 20.46, life: w.spills[0].life }]);
    expect(view.pads[2].refill).toBe(w.pads[2].refill);
    expect(view.pads).toHaveLength(CRATED.crates.length);
    expect(view.base).toBe(120);
    expect(view.events).toEqual(f.e);

    // A float gone from the next frame goes from the view.
    w.karts[5] = null;
    readFrame(frameOf(w), view);
    expect(view.karts[5]).toBeNull();
  });

  it("is the same for the same world", () => {
    const a = newWorld(TRACKS[1], [0, 1, 2, 3], 99, 3);
    const b = newWorld(TRACKS[1], [0, 1, 2, 3], 99, 3);
    expect(frameOf(a)).toEqual(frameOf(b));
  });
});
