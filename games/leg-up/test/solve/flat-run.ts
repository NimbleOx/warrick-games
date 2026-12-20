// The script for the placeholder levels: a flat run to the exit, with one low block to hop. Every
// level starts as one of these until it's designed; a designed level gets its own script in its
// own file (see example.ts for one that uses plates, a mover and a checkpoint).
import type { LevelDef } from "../../src/shared/types";
import type { LevelSolution } from "./harness";

/** Where the placeholders' runners jump: far enough before the block (x 560) to clear it. */
const HOP_AT = 520;

export function flatRun(level: LevelDef): LevelSolution {
  return {
    level,
    // Each character runs right, hops the block, and stops on its own spot in the exit. They
    // start in slot order, left to right, and their spots are in the same order, so nobody has
    // to get past anybody.
    team: function* (a) {
      yield* a.runJump(HOP_AT, a.exitSpot());
      yield* a.stay();
    },
    // Solo: one at a time, the one in front first. (Both together would have the second, 40 to
    // the right, meet the block before the jump; nudged, it ends up where luck puts it.)
    solo: function* (p) {
      p.playAs("second");
      yield* p.runJump(HOP_AT, p.exitSpot(1));
      p.swap();
      yield* p.runJump(HOP_AT, p.exitSpot(0));
      yield* p.stay();
    },
  };
}
