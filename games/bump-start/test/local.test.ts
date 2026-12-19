import { mulberry32, randInt } from "@warrick/kit/shared/rng";
import { describe, expect, test } from "vitest";
import { LocalCar } from "../src/shared/local";
import { IN_BRAKE, IN_GAS, carHash, carNumbers } from "../src/shared/sim";
import { stageById } from "../src/shared/stages";

const STAGE = stageById("gap-year")!;

/** Input bits for each tick, from a seeded driver. */
function player(seed: number): (tick: number) => number {
  const rng = mulberry32(seed);
  const plan: number[] = [];
  let bits = IN_GAS;
  for (let t = 0; t < 6000; t++) {
    if (t % randInt(rng, 5, 40) === 0) bits = rng() < 0.75 ? IN_GAS : rng() < 0.5 ? IN_BRAKE : 0;
    plan.push(bits);
  }
  return (tick) => plan[tick];
}

describe("your own car", () => {
  test("going back to a tick and driving forwards again gets the same car", () => {
    const input = player(3);
    const a = new LocalCar(STAGE, 1);
    a.advance(900, () => input(a.car.tick));
    const want = carHash(a.car);
    expect(a.rewind(700)).toBe(true);
    expect(a.car.tick).toBe(900);
    expect(carHash(a.car)).toBe(want);
    // Too far back: there's no snapshot that old.
    expect(a.rewind(100)).toBe(false);
  });

  test("taking the room's car drives it on with our own inputs", () => {
    const input = player(8);
    const ours = new LocalCar(STAGE, 1);
    ours.advance(600, () => input(ours.car.tick));
    const room = carNumbers(ours.car);
    ours.advance(1200, () => input(ours.car.tick));
    const want = carHash(ours.car);
    // Something went wrong here; the room sends where it had us at 600.
    ours.car.x += 50;
    ours.adopt(room, input(599));
    expect(ours.car.tick).toBe(1200);
    expect(carHash(ours.car)).toBe(want);
  });

  test("a message restates the input where the last one left off, and every change since", () => {
    const t = new LocalCar(STAGE, 1);
    t.advance(10, () => 0);
    t.advance(20, () => IN_GAS);
    const first = t.message();
    expect(first.ev).toEqual([
      [0, 0],
      [10, IN_GAS],
    ]);
    expect(first.upTo).toBe(20);
    t.sent(first);
    t.advance(30, () => IN_GAS);
    expect(t.message().ev).toEqual([[20, IN_GAS]]);
  });

  test("checks the room's hash against its own", () => {
    const t = new LocalCar(STAGE, 1);
    t.advance(130, () => IN_GAS);
    expect(t.check(120, 12345)).toBe(false);
    expect(t.check(121, 12345)).toBe(true);
  });
});
