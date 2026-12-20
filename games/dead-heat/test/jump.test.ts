import { describe, expect, test } from "vitest";
import { BUFFER_TICKS, COYOTE_TICKS, JUMP_V } from "../src/shared/constants";
import { courseOf } from "../src/shared/course";
import { E_CRASHED, E_JUMPED, E_LANDED, FLOOR, MIN_RISE, newRunner, step } from "../src/shared/runner";
import { firstTick, press, runWith } from "./helpers";

const flat = courseOf([], { ticks: 2000 });

/** A jump pressed at tick 10 and held for `hold` ticks: its highest point and its ticks in the air. */
function arc(hold: number): { apex: number; air: number } {
  const steps = runWith(flat, press(10, hold), 120);
  const up = firstTick(steps, E_JUMPED);
  const down = steps.find((s) => s.tick > up && s.ev & E_LANDED)!.tick;
  return { apex: Math.max(...steps.map((s) => s.y)), air: down - up };
}

describe("jumps", () => {
  test("a tap is a short hop, the same however short the tap", () => {
    const tap = arc(1);
    expect(tap).toEqual({ apex: 32.875, air: 23 });
    for (let hold = 2; hold <= MIN_RISE; hold++) expect(arc(hold)).toEqual(tap);
  });

  test("a hold is a long jump; between, it rises while held", () => {
    expect(arc(60)).toEqual({ apex: 56.25, air: 39 });
    expect(arc(30)).toEqual(arc(60));
    let last = arc(MIN_RISE).apex;
    for (let hold = MIN_RISE + 1; hold <= 20; hold++) {
      const { apex } = arc(hold);
      expect(apex).toBeGreaterThan(last);
      last = apex;
    }
  });

  test("the jump starts on the tick of the press", () => {
    const steps = runWith(flat, press(10, 1), 20);
    expect(firstTick(steps, E_JUMPED)).toBe(11);
    expect(steps.find((s) => s.tick === 11)!.y).toBe(JUMP_V);
  });

  test("holding the button down doesn't jump again on landing", () => {
    const steps = runWith(flat, (t) => t >= 10, 200);
    expect(steps.filter((s) => s.ev & E_JUMPED)).toHaveLength(1);
  });

  test("a press just before landing jumps on landing (the buffer)", () => {
    const land = firstTick(runWith(flat, press(10, 1), 60), E_LANDED);
    for (let early = 1; early <= BUFFER_TICKS + 2; early++) {
      const steps = runWith(flat, (t) => t === 10 || t === land - early, 120);
      const jumps = steps.filter((s) => s.ev & E_JUMPED).map((s) => s.tick);
      // The press's own tick counts as one of BUFFER_TICKS; the jump comes on the tick after landing.
      if (early < BUFFER_TICKS) expect(jumps).toEqual([11, land + 1]);
      else expect(jumps).toEqual([11]);
    }
  });

  test("a press just after running off an edge still jumps (coyote time)", () => {
    const pit = courseOf([{ kind: "pit", at: 100, p: { w: 150 } }], { ticks: 600 });
    // Find the tick the runner leaves the ground with the button up.
    const r = newRunner();
    while (r.on === FLOOR) step(pit, r, 0, []);
    const off = r.tick - 1;
    for (let late = 0; late <= COYOTE_TICKS + 1; late++) {
      const steps = runWith(pit, press(off + late, 1), off + late + 10);
      const jumped = firstTick(steps, E_JUMPED) >= 0;
      expect(jumped, `pressed ${late} ticks after leaving`).toBe(late <= COYOTE_TICKS);
    }
    // And with no press it falls in.
    expect(
      firstTick(
        runWith(pit, () => false, 200),
        E_CRASHED,
      ),
    ).toBeGreaterThan(off);
  });

  test("airborne, a press that's too early for the buffer does nothing", () => {
    const steps = runWith(flat, (t) => t === 10 || t === 14, 120);
    expect(steps.filter((s) => s.ev & E_JUMPED)).toHaveLength(1);
  });
});
