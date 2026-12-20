import { mulberry32 } from "@warrick/kit/shared/rng";
import { describe, expect, it } from "vitest";
import { fixture, ISLAND, POND } from "./fixtures";
import { BALL_FIELDS, ballFromNumbers, ballToNumbers, checkpointOf, frameOf, readFrame, restore } from "../src/shared/frame";
import { EV_PUTT, canPutt, newWorld, putt, stepWorld, type World } from "../src/shared/sim";

/** A world mid-hole on the test island: four balls, seeded putts, some still rolling. */
function busy(): World {
  const w = newWorld(fixture(ISLAND), [0, 1, 3, 6]);
  const rng = mulberry32(42);
  for (let i = 0; i < 700; i++) {
    for (const s of [0, 1, 3, 6]) if (canPutt(w, s) && rng() < 0.04) putt(w, s, rng() * 6.283, 0.3 + rng() * 0.7);
    stepWorld(w);
    if (i < 699) w.events.length = 0;
  }
  return w;
}

describe("frames", () => {
  it("carry every ball, rounded to 0.01", () => {
    const w = busy();
    const f = frameOf(w);
    expect(f.t).toBe("f");
    expect(f.b.length).toBe(4 * BALL_FIELDS);
    for (const b of w.balls) {
      if (!b) continue;
      const back = ballFromNumbers(ballToNumbers(b));
      expect(back.slot).toBe(b.slot);
      expect(back.state).toBe(b.state);
      expect(Math.abs(back.x - b.x)).toBeLessThanOrEqual(0.005 + 1e-9);
      expect(Math.abs(back.vy - b.vy)).toBeLessThanOrEqual(0.005 + 1e-9);
    }
    // It survives JSON, and doesn't clear the world's events.
    const json = JSON.parse(JSON.stringify(f));
    expect(json).toEqual(f);
    expect(f.e).toEqual(w.events);
    expect(f.e).not.toBe(w.events);
  });

  it("read into a fresh world, step on with the original to within a unit for a second", () => {
    const w = busy();
    const copy = readFrame(frameOf(w), newWorld(fixture(ISLAND), []));
    expect(copy.tick).toBe(w.tick);
    expect([copy.go, copy.end]).toEqual([w.go, w.end]);
    let moving = 0;
    for (let i = 0; i < 60; i++) {
      stepWorld(w);
      stepWorld(copy);
      for (const b of w.balls) {
        if (!b) continue;
        const c = copy.balls[b.slot]!;
        expect(Math.hypot(b.x - c.x, b.y - c.y)).toBeLessThan(1);
        expect(c.state).toBe(b.state);
        if (b.vx || b.vy) moving++;
      }
    }
    expect(moving).toBeGreaterThan(0);
  });

  it("add and remove balls to match, reusing the ones there", () => {
    const w = newWorld(fixture(POND), [0, 2]);
    const into = newWorld(fixture(POND), [0, 1]);
    const kept = into.balls[0];
    w.tick = w.go;
    putt(w, 0, 1, 0.5);
    readFrame(frameOf(w), into);
    expect(into.balls[0]).toBe(kept);
    expect(into.balls[1]).toBeNull();
    expect(into.balls[2]).not.toBeNull();
    expect(into.balls[0]!.vx).toBeCloseTo(w.balls[0]!.vx, 1);
    expect(into.events).toEqual([[EV_PUTT, 0, 0.5]]);
  });

  it("a checkpoint restores a world without events", () => {
    const w = busy();
    const cp = checkpointOf(w);
    expect("e" in cp).toBe(false);
    const back = restore(JSON.parse(JSON.stringify(cp)), newWorld(fixture(ISLAND), []));
    expect(back.events).toEqual([]);
    expect(checkpointOf(back)).toEqual(cp);
  });
});
