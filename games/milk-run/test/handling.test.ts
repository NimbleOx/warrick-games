import { describe, expect, it } from "vitest";
import {
  EV_WALL,
  IN_BRAKE,
  IN_GAS,
  IN_USE,
  TUNE,
  forwardSpeed,
  packInput,
  speedOf,
  steerOf,
  stepKart,
  type Kart,
} from "../src/shared/sim";
import { FIELD, OVAL, place, started } from "./helpers";

const GAS = packInput(0, true, false, false);

/** A float in the middle of open ground. */
function onField(speed = 0): Kart {
  const w = started([0], FIELD);
  return place(w, 0, 1000, 0, speed);
}

function drive(k: Kart, bits: number, ticks: number, track = FIELD): void {
  for (let i = 0; i < ticks; i++) stepKart(k, bits, track, 3, 0);
}

/** The angle between where the float points and where it's going, in degrees. */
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

describe("the float's handling", () => {
  it("reaches top speed in about 2 s on the gas, and no more", () => {
    const k = onField();
    let t95 = -1;
    for (let i = 1; i <= 400; i++) {
      stepKart(k, GAS, FIELD, 3, 0);
      if (t95 < 0 && forwardSpeed(k) >= 0.95 * TUNE.topSpeed) t95 = i;
    }
    expect(t95 / 60).toBeGreaterThan(1.5);
    expect(t95 / 60).toBeLessThan(2.5);
    expect(forwardSpeed(k)).toBeCloseTo(TUNE.topSpeed, 0);
  });

  it("coasts to a stop with no pedal, and brakes harder", () => {
    const a = onField(TUNE.topSpeed);
    const b = onField(TUNE.topSpeed);
    let coast = 0;
    let stop = 0;
    while (speedOf(a) > 1 && coast < 1000) {
      stepKart(a, 0, FIELD, 3, 0);
      coast++;
    }
    while (forwardSpeed(b) > 1 && stop < 1000) {
      stepKart(b, IN_BRAKE, FIELD, 3, 0);
      stop++;
    }
    expect(coast).toBeLessThan(400);
    expect(stop).toBeLessThan(coast / 2);
    // Brake held once stopped: it reverses, no faster than its reverse top speed.
    drive(b, IN_BRAKE, 200);
    expect(forwardSpeed(b)).toBeLessThan(-TUNE.reverseTop * 0.9);
    expect(forwardSpeed(b)).toBeGreaterThanOrEqual(-TUNE.reverseTop - 1e-6);
  });

  it("holds a slow turn without sliding, and slides past the grip at top speed", () => {
    const slow = onField(200);
    const full = packInput(1, true, false, false);
    const slowTurn = packInput(1, false, false, false);
    drive(slow, slowTurn, 30);
    expect(slipDeg(slow)).toBeLessThan(3);

    const fast = onField(TUNE.topSpeed);
    // The path's radius over the first half second: much wider than full lock would turn it, as
    // the grip gives way.
    const v0 = Math.atan2(fast.vy, fast.vx);
    let travelled = 0;
    for (let i = 0; i < 30; i++) {
      stepKart(fast, full, FIELD, 3, 0);
      travelled += speedOf(fast) / 60;
    }
    const turned = Math.abs(Math.atan2(fast.vy, fast.vx) - v0);
    expect(slipDeg(fast)).toBeGreaterThan(10);
    expect(travelled / turned).toBeGreaterThan((TUNE.topSpeed / TUNE.turnRate) * 1.5);
  });

  it("can't turn on the spot, and turns the other way reversing", () => {
    const k = onField();
    const a0 = k.a;
    drive(k, packInput(1, false, false, false), 30);
    expect(k.a).toBe(a0);
    const r = onField(-150);
    drive(r, packInput(1, false, true, false), 10);
    expect(r.a).toBeLessThan(a0);
  });

  it("slows to about half speed on the verge", () => {
    const w = started([0], OVAL);
    const k = place(w, 0, 3000, OVAL.half + 25, TUNE.topSpeed);
    // Holding to the verge: no steering on a straight.
    for (let i = 0; i < 180; i++) stepKart(k, GAS, OVAL, 3, 0);
    expect(Math.abs(k.d)).toBeGreaterThan(OVAL.half);
    expect(forwardSpeed(k)).toBeGreaterThan(TUNE.topSpeed * 0.45);
    expect(forwardSpeed(k)).toBeLessThan(TUNE.topSpeed * 0.55);
    // Back on the road, it picks up again.
    k.y -= 60;
    for (let i = 0; i < 240; i++) stepKart(k, GAS, OVAL, 3, 0);
    expect(Math.abs(k.d)).toBeLessThan(OVAL.half);
    expect(forwardSpeed(k)).toBeGreaterThan(TUNE.topSpeed * 0.9);
  });

  it("bounces off the wall, losing speed, and says so", () => {
    const w = started([0], OVAL);
    // Heading 45° right of the track, into the right-hand wall.
    const k = place(w, 0, 3000, 60, 500, Math.PI / 4);
    const events: number[][] = [];
    let hit = false;
    for (let i = 0; i < 60; i++) {
      stepKart(k, 0, OVAL, 3, 0, events);
      expect(k.d).toBeLessThanOrEqual(OVAL.wall - TUNE.radius + 1e-9);
      if (events.length) hit = true;
      if (hit) break;
    }
    expect(hit).toBe(true);
    const wall = events.find((e) => e[0] === EV_WALL)!;
    expect(wall[1]).toBe(0);
    expect(wall[2]).toBeGreaterThan(200);
    // Now moving away from the wall (towards the left), and slower.
    const side = -k.vx * Math.sin(OVAL.heading[k.seg]) + k.vy * Math.cos(OVAL.heading[k.seg]);
    expect(side).toBeLessThan(0);
    expect(speedOf(k)).toBeLessThan(500);
  });
});
