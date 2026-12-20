import { describe, expect, it } from "vitest";
import { Gaps } from "../src/client/gaps";
import { TICK_HZ } from "../src/shared/constants";
import { newSled, type Sled } from "../src/shared/sim";

function at(slot: number, along: number, fin = 0): Sled {
  const s = newSled(slot, 0, 0, 0);
  s.along = along;
  s.fin = fin;
  return s;
}

describe("gaps", () => {
  it("times the gap to the sled ahead by when it was where you are", () => {
    const g = new Gaps();
    // Sled 0 goes 10 a tick from 1000; sled 1 trails it by 300.
    for (let t = 0; t <= 120; t += 3) g.record(t, [at(0, 1000 + 10 * t), at(1, 700 + 10 * t)]);
    // Sled 1 is at 1900 at tick 120; sled 0 was there at tick 90: half a second.
    expect(g.gap(0, 1900, 120)).toBeCloseTo(30 / TICK_HZ, 5);
    // Between two records, it interpolates.
    expect(g.when(0, 1015)).toBeCloseTo(1.5, 5);
  });

  it("can't tell before its record began, and ignores sliding back up and finished sleds", () => {
    const g = new Gaps();
    g.record(0, [at(0, 500)]);
    g.record(3, [at(0, 400)]);
    g.record(6, [at(0, 600)]);
    g.record(9, [at(0, 900, 100)]);
    expect(g.when(0, 300)).toBeNull();
    expect(g.when(0, 700)).toBeNull();
    expect(g.when(0, 550)).toBeCloseTo(3, 5);
  });
});
