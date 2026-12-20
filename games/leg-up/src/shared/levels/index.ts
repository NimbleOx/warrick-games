import type { LevelDef } from "../types";
import { firstSteps } from "./01-first-steps";
import { holdTheDoor } from "./02-hold-the-door";
import { legUp } from "./03-leg-up";
import { crateExpectations } from "./04-crate-expectations";
import { heaveHo } from "./05-heave-ho";
import { walkThePlank } from "./06-walk-the-plank";
import { tippingPoint } from "./07-tipping-point";
import { goingUp } from "./08-going-up";
import { ropedIn } from "./09-roped-in";
import { hangTime } from "./10-hang-time";
import { movingDay } from "./11-moving-day";
import { theLongWayUp } from "./12-the-long-way-up";

/**
 * Every level, in the order they're played: one idea at a time, each building on the last. To add
 * one, write its file here (see CLAUDE.md, "Writing a level"), add it to this list, and record a
 * solution for each player count (`npm run record`). Never change a level's id: the rooms' best
 * times are kept by it.
 */
export const LEVELS: readonly LevelDef[] = [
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

export const levelIndex = (id: string): number => LEVELS.findIndex((l) => l.id === id);
