// Every level's solution script, by level id. Each level in `LEVELS` must have one here (the
// tests check); write it in test/solve/<level-id>.ts and add it to this list.
import crateExpectations from "./crate-expectations";
import firstSteps from "./first-steps";
import goingUp from "./going-up";
import hangTime from "./hang-time";
import type { LevelSolution } from "./harness";
import heaveHo from "./heave-ho";
import holdTheDoor from "./hold-the-door";
import legUp from "./leg-up";
import movingDay from "./moving-day";
import ropedIn from "./roped-in";
import theLongWayUp from "./the-long-way-up";
import tippingPoint from "./tipping-point";
import walkThePlank from "./walk-the-plank";

export const SOLUTIONS: readonly LevelSolution[] = [
  firstSteps,
  holdTheDoor,
  legUp,
  crateExpectations,
  heaveHo,
  walkThePlank,
  tippingPoint,
  goingUp,
  ropedIn,
  hangTime,
  movingDay,
  theLongWayUp,
];

export const solutionFor = (id: string): LevelSolution | undefined => SOLUTIONS.find((s) => s.level.id === id);
