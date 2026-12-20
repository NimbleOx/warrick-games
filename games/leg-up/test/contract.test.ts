import { describe, expect, it } from "vitest";
import { IN_RIGHT, INTRO_TICKS } from "../src/shared/constants";
import { buildLevel, checkLevel, starsFor } from "../src/shared/level";
import { LEVELS } from "../src/shared/levels";
import { TEST_LEVEL } from "../src/shared/levels/test-level";
import { newWorld, packState, playTicks, stepWorld, unpackState } from "../src/shared/sim";
import { COUNTS } from "../src/shared/types";

// What the room, the screen and the prediction all rely on, whatever the physics inside the sim.
describe("the sim's contract", () => {
  it("every level is well formed, with ids that differ", () => {
    for (const def of [...LEVELS, TEST_LEVEL]) expect(checkLevel(def)).toEqual([]);
    expect(new Set(LEVELS.map((l) => l.id)).size).toBe(LEVELS.length);
  });

  for (const count of COUNTS) {
    it(`the test level is finished by ${count} holding right`, () => {
      const world = newWorld(buildLevel(TEST_LEVEL, count));
      const inputs = Array<number>(count).fill(IN_RIGHT);
      for (let i = 0; i < 60 * 20 && world.done === null; i++) stepWorld(world, inputs);
      expect(world.done).not.toBeNull();
      expect(playTicks(world)).toBe(world.done! - INTRO_TICKS);
      expect(starsFor(world.level, playTicks(world))).toBe(3);
      const tick = world.tick;
      stepWorld(world, inputs);
      expect(world.tick).toBe(tick);
    });
  }

  it("nobody moves during the intro", () => {
    const world = newWorld(buildLevel(TEST_LEVEL, 2));
    for (let i = 0; i < 30; i++) stepWorld(world, [0, 0]);
    const x = world.chars.map((c) => c.x);
    for (let i = 30; i < INTRO_TICKS; i++) stepWorld(world, [IN_RIGHT, IN_RIGHT]);
    world.chars.forEach((c, i) => expect(Math.abs(c.x - x[i])).toBeLessThan(1));
  });

  it("a packed world, unpacked into a fresh one, steps on the same way", () => {
    const level = buildLevel(TEST_LEVEL, 3);
    const a = newWorld(level);
    for (let i = 0; i < 150; i++) stepWorld(a, [IN_RIGHT, 0, IN_RIGHT]);
    const b = newWorld(level);
    unpackState(b, packState(a));
    expect(b.tick).toBe(a.tick);
    for (let i = 0; i < 30; i++) {
      stepWorld(a, [IN_RIGHT, IN_RIGHT, 0]);
      stepWorld(b, [IN_RIGHT, IN_RIGHT, 0]);
    }
    b.chars.forEach((c, i) => {
      expect(Math.abs(c.x - a.chars[i].x)).toBeLessThan(2);
      expect(Math.abs(c.y - a.chars[i].y)).toBeLessThan(2);
    });
  });
});
