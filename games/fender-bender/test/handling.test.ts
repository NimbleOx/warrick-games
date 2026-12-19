import { describe, expect, it } from "vitest";
import { ARENAS } from "../src/shared/arenas";
import {
  IN_BRAKE,
  IN_GAS,
  IN_USE,
  TUNE,
  forwardSpeed,
  newKart,
  packInput,
  speedOf,
  steerOf,
  stepKart,
  type Kart,
} from "../src/shared/sim";

/** Far bigger than a kart ever goes in these tests: nothing in the way. */
const FIELD = { ...ARENAS[0], w: 100_000, h: 100_000, obstacles: [], pads: [] };
const fresh = (): Kart => newKart(0, 50_000, 50_000, 0);
const GAS = packInput(0, true, false, false);

function drive(k: Kart, bits: number, ticks: number): void {
  for (let i = 0; i < ticks; i++) stepKart(k, bits, FIELD);
}

/** The angle between where the kart points and where it's going, in degrees. */
function slipDeg(k: Kart): number {
  const d = Math.atan2(k.vy, k.vx) - k.a;
  return Math.abs((Math.atan2(Math.sin(d), Math.cos(d)) * 180) / Math.PI);
}

describe("input bits", () => {
  it("packs and reads the steering in eighths, and nothing pressed is 0", () => {
    expect(packInput(0, false, false, false)).toBe(0);
    for (const s of [-1, -0.5, -0.125, 0, 0.25, 0.875, 1]) expect(steerOf(packInput(s, true, true, true))).toBe(s);
    expect(steerOf(packInput(3, false, false, false))).toBe(1);
    const b = packInput(-1, true, false, true);
    expect(b & IN_GAS).toBeTruthy();
    expect(b & IN_BRAKE).toBe(0);
    expect(b & IN_USE).toBeTruthy();
  });
});

describe("the kart's handling", () => {
  it("reaches top speed in about 1.5 s on the gas, and no more", () => {
    const k = fresh();
    let t95 = -1;
    for (let i = 1; i <= 300; i++) {
      stepKart(k, GAS, FIELD);
      if (t95 < 0 && forwardSpeed(k) >= 0.95 * TUNE.topSpeed) t95 = i;
    }
    expect(t95 / 60).toBeGreaterThan(1.2);
    expect(t95 / 60).toBeLessThan(1.8);
    expect(forwardSpeed(k)).toBeCloseTo(TUNE.topSpeed, 0);
  });

  it("turns in a radius of about 230 at top speed without sliding", () => {
    const k = fresh();
    drive(k, GAS, 300);
    const turn = packInput(1, true, false, false);
    drive(k, turn, 30);
    const pts: [number, number][] = [];
    let slip = 0;
    for (let i = 0; i < 240; i++) {
      stepKart(k, turn, FIELD);
      pts.push([k.x, k.y]);
      slip = Math.max(slip, slipDeg(k));
    }
    const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
    const cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
    const radius = pts.reduce((s, p) => s + Math.hypot(p[0] - cx, p[1] - cy), 0) / pts.length;
    expect(radius).toBeGreaterThan(205);
    expect(radius).toBeLessThan(255);
    expect(slip).toBeLessThan(5);
    expect(speedOf(k)).toBeGreaterThan(0.95 * TUNE.topSpeed);
  });

  it("turns right with positive steering, and the other way in reverse", () => {
    const k = fresh();
    drive(k, GAS, 60);
    drive(k, packInput(1, true, false, false), 20);
    expect(k.a).toBeGreaterThan(0.1);

    const r = fresh();
    drive(r, packInput(0, false, true, false), 120);
    expect(forwardSpeed(r)).toBeLessThan(-100);
    drive(r, packInput(1, false, true, false), 20);
    expect(r.a).toBeLessThan(-0.1);
  });

  it("can't turn on the spot", () => {
    const k = fresh();
    drive(k, packInput(1, false, false, false), 120);
    expect(k.a).toBe(0);
    expect(k.x).toBe(50_000);
  });

  it("slides clearly with the brake held while steering at speed", () => {
    const braked = fresh();
    drive(braked, GAS, 300);
    let slide = 0;
    for (let i = 0; i < 30; i++) {
      stepKart(braked, packInput(1, false, true, false), FIELD);
      if (forwardSpeed(braked) > 50) slide = Math.max(slide, slipDeg(braked));
    }
    expect(slide).toBeGreaterThan(30);

    // Steering as hard on the gas, it holds its line.
    const held = fresh();
    drive(held, GAS, 300);
    let grip = 0;
    for (let i = 0; i < 30; i++) {
      stepKart(held, packInput(1, true, false, false), FIELD);
      grip = Math.max(grip, slipDeg(held));
    }
    expect(grip).toBeLessThan(5);
  });

  it("brakes to a stop, then reverses up to its reverse top speed", () => {
    const k = fresh();
    drive(k, GAS, 300);
    const brake = packInput(0, false, true, false);
    let t = 0;
    while (forwardSpeed(k) > 0 && t < 200) {
      stepKart(k, brake, FIELD);
      t++;
    }
    expect(t / 60).toBeLessThan(1);
    drive(k, brake, 240);
    expect(forwardSpeed(k)).toBeCloseTo(-TUNE.reverseTop, 0);
  });

  it("coasts to a stop with no pedal", () => {
    const k = fresh();
    drive(k, GAS, 300);
    let t = 0;
    while (speedOf(k) > 0 && t < 600) {
      stepKart(k, 0, FIELD);
      t++;
    }
    expect(t / 60).toBeGreaterThan(1);
    expect(t / 60).toBeLessThan(2.5);
  });
});
