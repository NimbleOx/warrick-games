import { mulberry32 } from "@warrick/kit/shared/rng";
import { describe, expect, test } from "vitest";
import { courseOf, speedAt, type Course } from "../src/shared/course";
import { OBSTACLES, OBSTACLE_BY_ID, SPRING_V, TOOTH_W } from "../src/shared/obstacles";
import { E_CRASHED, E_LANDED, E_SPRUNG, newRunner } from "../src/shared/runner";
import { centerPlan, pressWindows, runPlan, solve } from "../src/shared/solver";
import { crashed, firstTick, press, runWith } from "./helpers";

const AT = 200;

/** A course with one piece at tick AT. */
const one = (kind: string, p: Record<string, number>): Course => courseOf([{ kind, at: AT, p }], { ticks: 700 });

const idle = (c: Course) => runWith(c, () => false, 650);

/** The press ticks (each a press held `hold` ticks, then nothing) that get through. */
function goodPresses(c: Course, hold: number): number[] {
  const out: number[] = [];
  for (let t = AT - 60; t < AT + 40; t++) if (!crashed(runWith(c, press(t, hold), 650))) out.push(t);
  return out;
}

describe("the registry", () => {
  test("ids are unique, and every roll gives a sound shape", () => {
    expect(new Set(OBSTACLES.map((d) => d.id)).size).toBe(OBSTACLES.length);
    const rng = mulberry32(7);
    for (const def of OBSTACLES) {
      for (let i = 0; i < 200; i++) {
        const d = i / 199;
        const p = def.roll({ rng, speed: 3 + 2 * d, d });
        const boxes = def.shape(p);
        expect(boxes.length).toBeGreaterThan(0);
        expect(boxes.length).toBeLessThanOrEqual(8);
        for (const b of boxes) {
          expect(b.x1).toBeGreaterThan(b.x0);
          expect(b.x0).toBeGreaterThanOrEqual(0);
          expect(Number.isInteger(b.y0 * 16) && Number.isInteger(b.y1 * 16)).toBe(true);
        }
        if (def.lift) for (let t = 0; t < 300; t += 7) expect(Number.isInteger(def.lift(p, t) * 16)).toBe(true);
        expect(JSON.parse(JSON.stringify(p))).toEqual(p);
      }
    }
  });

  test("a pickup may drop at least two kinds", () => {
    expect(OBSTACLES.filter((d) => d.drop).map((d) => d.id)).toEqual(expect.arrayContaining(["anvil", "teeth"]));
  });
});

describe("pits", () => {
  test("running on falls in; a long jump clears one", () => {
    const c = one("pit", { w: 90 });
    expect(crashed(idle(c))).toBe(true);
    expect(goodPresses(c, 40).length).toBeGreaterThan(8);
  });

  test("the widest pit the generator makes, early and late, still leaves a window", () => {
    // Early (d 0): 30 ticks of road at the speed there; late (d 1): 39.
    for (const [at, ticks, min] of [
      [300, 30, 8],
      [4300, 39, 4],
    ]) {
      const c = courseOf([{ kind: "pit", at, p: { w: Math.round(speedAt(at) * ticks) } }], { ticks: at + 300 });
      const s = solve(c, [], { start: newRunner(at - 80), to: at + 100 });
      expect(s.ok).toBe(true);
      const w = pressWindows(c, [], centerPlan(c, [], s.plan!, newRunner(at - 80)), newRunner(at - 80));
      expect(w).toHaveLength(1);
      expect(w[0].window).toBeGreaterThanOrEqual(min);
    }
  });
});

describe("slag teeth", () => {
  test("running on crashes; a tap clears a single tooth with time to spare", () => {
    const c = one("teeth", { n: 1, h: 8 });
    expect(crashed(idle(c))).toBe(true);
    // 8 ticks or more to tap in, at the start's speed.
    expect(goodPresses(c, 1).length).toBeGreaterThanOrEqual(8);
  });

  test("a long run of tall teeth needs a long jump", () => {
    const c = one("teeth", { n: 5, h: 22 });
    expect(goodPresses(c, 1)).toEqual([]);
    expect(goodPresses(c, 40).length).toBeGreaterThan(5);
  });
});

describe("anvils", () => {
  test("running into one crashes; you can hop onto it and run off", () => {
    const c = one("anvil", { w: 60, h: 14 });
    expect(crashed(idle(c))).toBe(true);
    const onTop = goodPresses(c, 1).filter((t) =>
      runWith(c, press(t, 1), 300).some((s) => s.ev & E_LANDED && s.state.on === 1 + 0 * 8 + 0),
    );
    expect(onTop.length).toBeGreaterThan(0);
  });
});

describe("ladles", () => {
  test("a low one: run under it; any jump under it hits it", () => {
    const c = one("ladle", { w: 40, low: 20, n: 0, h: 8 });
    expect(crashed(idle(c))).toBe(false);
    // A hop that comes down just past it is fine; one that's under it at its height isn't.
    const hit = (t: number, hold: number) => crashed(runWith(c, press(t, hold), 400));
    expect(hit(AT - 4, 1)).toBe(true);
    expect(hit(AT - 4, 40)).toBe(true);
  });

  test("over teeth: a hop gets through, a long jump hits it", () => {
    const speed = speedAt(AT);
    const c = one("ladle", { w: 2 * TOOTH_W + Math.round(speed * 8), low: 52, n: 2, h: 8 });
    expect(crashed(idle(c))).toBe(true);
    const taps = goodPresses(c, 1);
    expect(taps.length).toBeGreaterThanOrEqual(6);
    // Taps of up to 8 ticks (a slow tap) still get under it.
    expect(goodPresses(c, 8).length).toBeGreaterThan(0);
    expect(goodPresses(c, 40)).toEqual([]);
  });
});

describe("bellows and stacks", () => {
  test("running onto a bellows throws you about 120 px up", () => {
    const c = one("bellows", { gap: 0, pit: 0 });
    const steps = idle(c);
    expect(crashed(steps)).toBe(false);
    expect(firstTick(steps, E_SPRUNG)).toBeGreaterThan(0);
    expect(Math.max(...steps.map((s) => s.y))).toBeCloseTo((SPRING_V * SPRING_V) / 2 / 0.5 + SPRING_V / 2, -1);
  });

  test("a bellows throws you over a pit too wide to jump", () => {
    const speed = speedAt(AT);
    const c = one("bellows", { gap: Math.round(speed * 3), pit: Math.round(speed * 34) });
    expect(crashed(idle(c))).toBe(false);
  });

  test("a stack: the bellows gets you over it; jumping over the bellows hits it", () => {
    const speed = speedAt(AT);
    const c = one("stack", { gap: Math.round(speed * 16) - 16, h: 80 });
    const steps = idle(c);
    expect(firstTick(steps, E_SPRUNG)).toBeGreaterThan(0);
    expect(crashed(steps)).toBe(false);
    // Long jumps over the pad (pressed just before it) all hit the stack.
    for (let t = AT - 8; t <= AT - 2; t++) {
      const s = runWith(c, press(t, 40), 400);
      if (firstTick(s, E_SPRUNG) < 0) expect(crashed(s)).toBe(true);
    }
  });
});

describe("ore skips", () => {
  test("the skip rides up and down by the tick, the same every period", () => {
    const def = OBSTACLE_BY_ID.skip;
    const p = { a: 60, sw: 45, b: 60, lo: -8, hi: 30, period: 120, phase: 17 };
    const lifts = Array.from({ length: 240 }, (_, t) => def.lift!(p, t));
    expect(Math.min(...lifts)).toBe(-8);
    expect(Math.max(...lifts)).toBe(30);
    for (let t = 0; t < 120; t++) expect(lifts[t]).toBe(lifts[t + 120]);
  });

  test("you can't run or jump across; you can ride it", () => {
    const c = one("skip", { a: 60, sw: 45, b: 60, lo: -8, hi: 24, period: 120, phase: 0 });
    expect(crashed(idle(c))).toBe(true);
    const s = solve(c, []);
    expect(s.ok).toBe(true);
    let rode = false;
    runPlan(c, [], s.plan!, newRunner(), (_, r) => {
      if (r.on === 1 + 0 * 8 + 1) rode = true;
    });
    expect(rode).toBe(true);
  });
});

describe("slag runs", () => {
  test("hop, land, hop", () => {
    const speed = speedAt(AT);
    const c = one("gauntlet", {
      k: 3,
      h: 9,
      e0: 0,
      s0: 2,
      g0: Math.round(speed * 30),
      e1: 1,
      s1: Math.round(speed * 12),
      g1: Math.round(speed * 30),
      e2: 0,
      s2: 1,
      g2: 0,
    });
    expect(crashed(idle(c))).toBe(true);
    const s = solve(c, []);
    expect(s.ok).toBe(true);
    let jumps = 0;
    runPlan(c, [], s.plan!, newRunner(), (ev) => {
      if (ev & E_CRASHED) throw new Error("crashed");
      if (ev & E_LANDED) jumps++;
    });
    expect(jumps).toBeGreaterThanOrEqual(2);
  });
});
