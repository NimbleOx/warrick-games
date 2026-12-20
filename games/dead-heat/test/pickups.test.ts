import { describe, expect, test } from "vitest";
import { DROP_TICKS } from "../src/shared/constants";
import { courseOf, makeCourse } from "../src/shared/course";
import { dropsFor } from "../src/shared/protocol";
import { E_CRASHED, E_PICKUP, newRunner, pickupOf } from "../src/shared/runner";
import { solve } from "../src/shared/solver";
import { crashed, press, runWith } from "./helpers";

const c = courseOf([], { ticks: 1200, pickups: [{ at: 300, drop: { kind: "teeth", p: { n: 2, h: 10 } } }] });
const pk = c.pickups[0];

describe("pickups", () => {
  test("its drop slot is DROP_TICKS on, and its drop is an obstacle of the course", () => {
    expect(pk.slot).toBe(300 + DROP_TICKS);
    expect(c.byId[pk.drop.id]).toBe(pk.drop);
    expect(pk.at).toBeLessThanOrEqual(300);
    expect(pk.until).toBeGreaterThan(300);
  });

  test("a long jump into it reports it once, with its tick; running under it doesn't", () => {
    let touched: number[] = [];
    for (let t = 270; t < 300 && touched.length === 0; t++) {
      touched = runWith(c, press(t, 40), 500)
        .filter((s) => s.ev & E_PICKUP)
        .map((s) => s.tick);
      if (touched.length > 0) {
        expect(touched).toHaveLength(1);
        expect(touched[0]).toBeGreaterThanOrEqual(pk.at);
        expect(touched[0]).toBeLessThanOrEqual(pk.until);
        const steps = runWith(c, press(t, 40), 500);
        const s = steps.find((x) => x.ev & E_PICKUP)!;
        expect(pickupOf(s.ev)).toBe(0);
        expect(s.state.got).toBe(1);
      }
    }
    expect(touched).toHaveLength(1);
    expect(runWith(c, () => false, 500).some((s) => s.ev & E_PICKUP)).toBe(false);
    // A hop doesn't reach it.
    for (let t = 270; t < 300; t++) expect(runWith(c, press(t, 1), 400).some((s) => s.ev & E_PICKUP)).toBe(false);
  });

  test("a blinking runner can't take it", () => {
    for (let t = 270; t < 300; t++) {
      const r = newRunner(200);
      r.phase = "blink";
      r.pt = -1000; // blinks the whole way
      expect(runWith(c, press(t, 40), 200, [], r).some((s) => s.ev & E_PICKUP)).toBe(false);
    }
  });

  test("its drop crashes a runner it's on that ignores it, and isn't there for one it isn't on", () => {
    const onIt = runWith(c, () => false, 1100, [0]);
    const hit = onIt.find((s) => s.ev & E_CRASHED);
    expect(hit).toBeDefined();
    expect(Math.abs(hit!.tick - pk.slot)).toBeLessThan(10);
    expect(crashed(runWith(c, () => false, 1100, []))).toBe(false);
    // And it can be run with it.
    expect(solve(c, [0]).ok).toBe(true);
  });

  test("a drop falls on everyone but its takers", () => {
    expect(
      dropsFor("a", [
        [0, ["b"]],
        [2, ["a", "c"]],
        [1, []],
        [3, ["c"]],
      ]),
    ).toEqual([0, 3]);
  });

  test("courses put pickups only where the opts say", () => {
    expect(makeCourse(5, { pickups: false }).pickups).toEqual([]);
    expect(makeCourse(5, { pickups: true }).pickups.length).toBeGreaterThan(3);
  });
});
