import { describe, expect, test } from "vitest";
import { BLINK_MIN_TICKS, DOWN_TICKS, LIVES, REACT_TICKS, TICK_HZ } from "../src/shared/constants";
import { courseOf, makeCourse } from "../src/shared/course";
import {
  E_BACK,
  E_CRASHED,
  E_OUT,
  E_SOLID,
  clearAhead,
  lastedTicks,
  newRunner,
  step,
  type RunnerState,
} from "../src/shared/runner";
import { firstTick, runWith } from "./helpers";

describe("crashes and lives", () => {
  test("a crash: down for a beat, then blinking, then back", () => {
    const c = courseOf([{ kind: "teeth", at: 200, p: { n: 1, h: 8 } }], { ticks: 1500 });
    const steps = runWith(c, () => false, 600);
    const crash = firstTick(steps, E_CRASHED);
    expect(crash).toBeGreaterThan(190);
    expect(steps.find((s) => s.tick === crash)!.state).toMatchObject({ phase: "down", lives: LIVES - 1 });
    const back = firstTick(steps, E_BACK);
    expect(back - crash).toBe(DOWN_TICKS);
    expect(steps.find((s) => s.tick === back)!.state).toMatchObject({ phase: "blink", y: 0 });
    // Nothing near: blinking lasts its minimum.
    expect(firstTick(steps, E_SOLID) - back).toBe(BLINK_MIN_TICKS);
    expect(steps[steps.length - 1].state.phase).toBe("run");
  });

  test("blinking: pits are ground and hazards pass through", () => {
    const c = courseOf(
      [
        { kind: "teeth", at: 100, p: { n: 1, h: 8 } },
        { kind: "pit", at: 160, p: { w: 120 } },
        { kind: "teeth", at: 210, p: { n: 3, h: 12 } },
        { kind: "anvil", at: 250, p: { w: 20, h: 18 } },
      ],
      { ticks: 1500 },
    );
    const steps = runWith(c, () => false, 600);
    expect(steps.filter((s) => s.ev & E_CRASHED)).toHaveLength(1);
    expect(steps.every((s) => s.state.phase !== "blink" || s.y === 0)).toBe(true);
  });

  test("blinking ends only once the road ahead is clear for REACT_TICKS", () => {
    // Teeth every 40 ticks (closer than REACT_TICKS) from 100 to 500, then clear road.
    const pieces = [];
    for (let at = 100; at <= 500; at += 40) pieces.push({ kind: "teeth", at, p: { n: 1, h: 8 } });
    const c = courseOf(pieces, { ticks: 1500 });
    const steps = runWith(c, () => false, 900);
    const back = firstTick(steps, E_BACK);
    const solid = firstTick(steps, E_SOLID);
    expect(back).toBeLessThan(250);
    expect(solid - back).toBeGreaterThan(BLINK_MIN_TICKS);
    // It ends on the first tick the road is clear, and the last obstacle is behind it.
    expect(clearAhead(c, [], solid)).toBe(true);
    expect(clearAhead(c, [], solid - 1)).toBe(false);
    expect(c.obstacles[c.obstacles.length - 1].t1).toBeLessThan(solid);
    expect(steps.filter((s) => s.ev & E_CRASHED)).toHaveLength(1);
  });

  test("the third crash is out, with its tick; out stays out", () => {
    const pieces = [];
    for (let at = 100; at <= 1200; at += 200) pieces.push({ kind: "teeth", at, p: { n: 1, h: 8 } });
    const c = courseOf(pieces, { ticks: 1500 });
    const steps = runWith(c, () => false, 1400);
    const crashes = steps.filter((s) => s.ev & E_CRASHED).map((s) => s.tick);
    expect(crashes).toHaveLength(LIVES);
    const out = firstTick(steps, E_OUT);
    expect(out).toBe(crashes[LIVES - 1]);
    const last = steps[steps.length - 1].state;
    expect(last).toMatchObject({ phase: "out", lives: 0, outAt: out });
    expect(lastedTicks(last, c)).toBe(out);
  });

  test("still in at the finish: done, lasted the whole course", () => {
    const c = courseOf([], { ticks: 300 });
    const steps = runWith(c, () => false, 310);
    const last = steps[steps.length - 1].state;
    expect(last.phase).toBe("done");
    expect(lastedTicks(last, c)).toBe(300);
  });
});

describe("blinking on real courses", () => {
  test("always ends within 5 s, wherever the crash, with every drop on the course", () => {
    let worst = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const c = makeCourse(seed * 7919, { pickups: true });
      const drops = c.pickups.map((p) => p.i);
      for (let t = 100; t < c.ticks - 400; t += 5) {
        const r: RunnerState = { ...newRunner(t), phase: "down" };
        let blink = 0;
        for (let i = 0; i < 1000 && r.phase !== "run"; i++) {
          step(c, r, 0, drops);
          if (r.phase === "blink") blink++;
        }
        expect(r.phase).toBe("run");
        worst = Math.max(worst, blink);
      }
    }
    expect(worst).toBeLessThanOrEqual(5 * TICK_HZ);
    expect(worst).toBeGreaterThan(REACT_TICKS);
  });
});
