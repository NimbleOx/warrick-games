import { describe, expect, it } from "vitest";
import { BALL_RADIUS } from "../src/shared/constants";
import { COURSE, holeAt, holeById } from "../src/shared/course";
import { fixture, ISLAND, POND } from "./fixtures";
import {
  buildHole,
  cellAt,
  compileShape,
  distToSegment,
  moverPose,
  onGreen,
  pointInShape,
  rect,
  validateHole,
  type HoleDef,
} from "../src/shared/hole";

const base = POND;
const broken = (parts: Partial<HoleDef>): string[] => validateHole({ ...base, ...parts });

describe("the course", () => {
  it("the test holes pass validation", () => {
    expect(validateHole(POND)).toEqual([]);
    expect(validateHole(ISLAND)).toEqual([]);
  });

  it("caches compiled holes, by index and id", () => {
    expect(holeAt(1)).toBe(holeAt(1));
    expect(holeById(COURSE.holes[2].id)).toBe(holeAt(2));
    expect(holeById("nope")).toBeUndefined();
    expect(holeAt(2).index).toBe(2);
    expect(holeAt(0).timeTicks).toBe(COURSE.holes[0].seconds * 60);
  });
});

describe("validateHole", () => {
  it("catches broken holes", () => {
    const has = (problems: string[], bit: string) => expect(problems.some((p) => p.includes(bit))).toBe(true);
    has(broken({ tee: [10, 10] }), "the tee is off the green");
    has(broken({ cup: [600, 360] }), "the cup is in water");
    has(broken({ seconds: 0 }), "time limit");
    has(broken({ strokeLimit: 3 }), "stroke limit");
    has(broken({ features: [{ kind: "sand", shape: rect(1100, 600, 200, 200) }] }), "outside the bounds");
    has(broken({ features: [{ kind: "sand", shape: rect(300, 300, 0, 50) }] }), "no width or height");
    has(broken({ features: [{ kind: "tunnel", in: [300, 200], out: [40, 40], dir: 0 }] }), "exit is off the green");
    has(broken({ features: [{ kind: "spinner", at: [220, 360], reach: 60, period: 2 }] }), "reaches the tee pad");
    has(broken({ features: [{ kind: "slider", from: [500, 200], to: [500, 200], length: 50, period: 2 }] }), "doesn't move");
    has(broken({ blocks: [rect(140, 340, 40, 40)] }), "the tee is inside a block");
    has(broken({ features: [{ kind: "slope", shape: rect(100, 300, 200, 120), dir: 0, strength: 400 }] }), "too steep");
    has(
      broken({
        green: [
          [
            [0, 0],
            [10, 0],
            [20, 0],
          ],
        ],
      }),
      "degenerate",
    );
  });
});

describe("geometry", () => {
  it("knows what's inside a turned rect, a circle and a polygon", () => {
    const r = compileShape(rect(0, 0, 100, 20, 90));
    expect(pointInShape(r, 50, 40)).toBe(true);
    expect(pointInShape(r, 5, 10)).toBe(false);
    const c = compileShape({ type: "circle", x: 0, y: 0, r: 10 });
    expect(pointInShape(c, 7, 7)).toBe(true);
    expect(pointInShape(c, 8, 8)).toBe(false);
    const hole = fixture(ISLAND);
    expect(onGreen(hole, 900, 300)).toBe(true);
    expect(onGreen(hole, 700, 300)).toBe(false);
    expect(distToSegment(0, 0, 10, 0, 5, 3)).toBe(3);
    expect(distToSegment(0, 0, 10, 0, 13, 4)).toBe(5);
  });

  it("puts every rail near a point in that point's grid cell", () => {
    for (const hole of [...COURSE.holes.map((_, h) => holeAt(h)), fixture(POND), fixture(ISLAND)]) {
      for (let x = 3; x < 1200; x += 17) {
        for (let y = 5; y < 720; y += 13) {
          const cell = cellAt(hole.grid, x, y);
          hole.segs.forEach((s, i) => {
            if (distToSegment(s.ax, s.ay, s.bx, s.by, x, y) < BALL_RADIUS + s.hw) expect(cell).toContain(i);
          });
        }
      }
    }
  });

  it("poses movers by the tick alone, on a beat", () => {
    const hole = fixture(POND);
    const period = Math.abs(hole.movers[0].period) * 60;
    const a = moverPose(hole, 0, 1234.5);
    expect(moverPose(hole, 0, 1234.5)).toEqual(a);
    const later = moverPose(hole, 0, 1234.5 + period);
    expect(later.x).toBeCloseTo(a.x, 6);
    expect(later.y).toBeCloseTo(a.y, 6);
    // Its velocity is the rate of its position.
    const b = moverPose(hole, 0, 1234.5 + 0.01);
    expect((b.y - a.y) / (0.01 / 60)).toBeCloseTo(a.vy, 0);
    const spin = fixture(ISLAND);
    const s0 = moverPose(spin, 0, 100);
    const s1 = moverPose(spin, 0, 100.01);
    expect((s1.a - s0.a) / (0.01 / 60)).toBeCloseTo(s0.w, 3);
  });

  it("compiles a swinging spinner that rocks within its arc", () => {
    const hole = buildHole({
      ...base,
      features: [{ kind: "spinner", at: [600, 200], reach: 50, period: 2, angle: 90, swing: 60, arms: 1 }],
    });
    for (let t = 0; t < 240; t += 7) {
      const p = moverPose(hole, 0, t);
      expect(p.a).toBeGreaterThanOrEqual(Math.PI / 2 - Math.PI / 6 - 1e-9);
      expect(p.a).toBeLessThanOrEqual(Math.PI / 2 + Math.PI / 6 + 1e-9);
    }
  });
});
