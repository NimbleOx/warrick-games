/**
 * The seam where CPU drivers plug in. A pilot is asked for input bits (IN_GAS, IN_BRAKE) once a
 * tick, just before the room steps its car, and sees the car and the stage as they are (the stage
 * clock is `car.tick`; movers' poses come from `moverPose`). It may keep state of its own and may
 * try things out on copies of the car (`carFromNumbers(carNumbers(car))`): the sim is exact, so a
 * copy stepped with the same inputs goes exactly where the real one will.
 *
 * Only the worker runs pilots, so a pilot may use any maths it likes (Math.atan2 and friends): it
 * only has to be deterministic if CPU races should replay the same, which they needn't.
 *
 * The drivers themselves are in `ai.ts`.
 */

import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { CpuPilot, type ThinkBudget } from "./ai";
import type { Car } from "./sim";
import type { Stage } from "./stages";

export interface Pilot {
  /** The input bits to hold this tick. */
  decide(car: Car, stage: Stage): number;
}

/**
 * A CPU driver of a level, from a seed (each seat gets its own). The CPUs in one room share a
 * `ThinkBudget`, which caps how much thinking they do between them in a frame.
 */
export function makePilot(level: CpuLevel, seed: number, budget: ThinkBudget | null = null): Pilot {
  return new CpuPilot(level, seed, budget);
}
