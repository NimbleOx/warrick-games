import { randomSeed, rngStep } from "@warrick/kit/shared/rng";
import { DICE } from "../shared/constants";

/**
 * Fresh secure randomness mixed into the generator before every throw. Mulberry32 has only 32
 * bits of state, so someone who watched a dozen dice could search every state for the one that
 * threw them and then know the next roll. Mixed with fresh bits each time, a throw tells nothing
 * about the next. Tests set `draw` to return 0, which leaves the generator as it was: a `Live`
 * with a known `rng` then pins the dice.
 */
export const entropy = { draw: (): number => randomSeed() };

/** One value in [0, 1) from the generator, and its next state. */
export function step(rng: number): { rng: number; value: number } {
  const { state, value } = rngStep(rng);
  return { rng: state, value };
}

/** Throw `n` dice, in the order thrown: one generator step per die. */
export function throwDice(rng: number, n: number): { rng: number; dice: number[] } {
  let state = (rng ^ entropy.draw()) >>> 0;
  const dice: number[] = [];
  for (let i = 0; i < Math.min(n, DICE); i++) {
    const r = rngStep(state);
    state = r.state;
    dice.push(1 + Math.floor(r.value * 6));
  }
  return { rng: state, dice };
}
