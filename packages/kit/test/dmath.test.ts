import { describe, expect, test } from "vitest";
import { PI, datan, datan2, dcos, deg, dsin, wrapAngle } from "../src/shared/dmath";
import source from "../src/shared/dmath.ts?raw";

describe("deterministic maths", () => {
  test("dsin and dcos match Math.sin and Math.cos closely", () => {
    for (let a = -20; a <= 20; a += 0.0137) {
      expect(Math.abs(dsin(a) - Math.sin(a))).toBeLessThan(1e-14);
      expect(Math.abs(dcos(a) - Math.cos(a))).toBeLessThan(1e-14);
    }
  });

  test("datan and datan2 match Math.atan and Math.atan2 closely", () => {
    for (let x = -50; x <= 50; x += 0.0173) expect(Math.abs(datan(x) - Math.atan(x))).toBeLessThan(1e-14);
    for (const x of [1e9, -1e9, 1e-9, 0]) expect(Math.abs(datan(x) - Math.atan(x))).toBeLessThan(1e-14);
    for (let a = -PI + 0.001; a < PI; a += 0.0091) {
      for (const r of [0.01, 1, 250]) {
        const y = r * Math.sin(a);
        const x = r * Math.cos(a);
        expect(Math.abs(datan2(y, x) - Math.atan2(y, x))).toBeLessThan(1e-14);
      }
    }
    expect(datan2(0, 1)).toBe(0);
    expect(datan2(1, 0)).toBe(PI / 2);
    expect(datan2(-1, 0)).toBe(-PI / 2);
    expect(datan2(0, -1)).toBe(PI);
    expect(datan2(0, 0)).toBe(0);
  });

  test("wrapAngle wraps into (−π, π]", () => {
    expect(wrapAngle(3 * PI)).toBeCloseTo(PI, 12);
    expect(wrapAngle(-PI)).toBeCloseTo(PI, 12);
    expect(wrapAngle(deg(370))).toBeCloseTo(deg(10), 12);
    expect(wrapAngle(deg(-190))).toBeCloseTo(deg(170), 12);
  });

  test("uses only arithmetic that every engine rounds the same", () => {
    const code = source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    expect(code).not.toMatch(/Math\.(?!sqrt|abs|min|max|floor|round|imul)\w+/);
    expect(code).not.toMatch(/\*\*/);
  });
});
