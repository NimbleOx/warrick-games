import { describe, expect, it } from "vitest";
import { EV_BUMP, EV_HIT, TUNE, collideKartKart, speedOf } from "../src/shared/sim";
import { OVAL, ofKind, place, run, started } from "./helpers";

describe("float against float", () => {
  it("pushes two touching floats apart and bounces them softly, with nothing more", () => {
    const w = started([0, 1], OVAL);
    // Head on, nose to nose, 300 each.
    const a = place(w, 0, 3000, 0, 300);
    const b = place(w, 1, 3030, 0, 300, Math.PI);
    const bump = collideKartKart(a, b)!;
    expect(bump.power).toBeCloseTo(600, 6);
    expect(Math.hypot(b.x - a.x, b.y - a.y)).toBeCloseTo(2 * TUNE.radius, 6);
    // Restitution about 0.3, plus a little push: they part at a fraction of the closing speed.
    const parting = (b.vx - a.vx) * Math.sign(b.x - a.x);
    expect(parting).toBeGreaterThan(0);
    expect(parting).toBeLessThan(600 * TUNE.bumpBounce + 2 * TUNE.bumpPush + 1);
    // No spin, no hit.
    expect(a.w).toBe(0);
    expect(b.w).toBe(0);
    expect(a.spun + b.spun).toBe(0);
  });

  it("makes an event in the world, and keeps both floats inside the walls", () => {
    const w = started([0, 1], OVAL);
    place(w, 0, 3000, 135, 300, 0.3);
    place(w, 1, 3020, 125, 0);
    const ev = run(w, 3);
    expect(ofKind(ev, EV_BUMP).length).toBeGreaterThan(0);
    expect(ofKind(ev, EV_HIT)).toHaveLength(0);
    for (const k of w.karts) if (k) expect(Math.abs(k.d)).toBeLessThanOrEqual(OVAL.wall - TUNE.radius + 1e-9);
  });

  it("leaves floats that aren't touching alone", () => {
    const w = started([0, 1], OVAL);
    const a = place(w, 0, 3000, 0, 300);
    const b = place(w, 1, 3000 + 2 * TUNE.radius + 1, 0, 0);
    expect(collideKartKart(a, b)).toBeNull();
    expect(speedOf(a)).toBe(300);
  });

  it("a float rear-ended at speed is pushed on, the one behind slowed", () => {
    const w = started([0, 1], OVAL);
    const a = place(w, 0, 3000, 0, 600);
    const b = place(w, 1, 3039, 0, 200);
    collideKartKart(a, b);
    expect(speedOf(b)).toBeGreaterThan(200);
    expect(speedOf(a)).toBeLessThan(600);
  });
});
