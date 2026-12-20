// The worked example that CLAUDE.md's "Writing a level" points to: a small level of its own (not
// in `LEVELS`, and not recorded) and its solution for 2, 3, 4 and solo. The tests run its script
// fresh, and nudged, like every level's.
//
// The puzzle: a door stands between the start and the exit. Plate a, behind the start, opens it;
// so does plate b, beyond it. The first character holds plate a while the others go through; the
// second stops on plate b, which holds the door open for the first to come through too, past a
// checkpoint; then everyone goes to the exit.
import { secs } from "../../src/shared/constants";
import type { LevelDef } from "../../src/shared/types";
import { when, type LevelSolution } from "./harness";

export const EXAMPLE_LEVEL: LevelDef = {
  id: "example",
  name: "Example",
  idea: "Hold the door, then be let through.",
  w: 1600,
  h: 600,
  spawn: { x: 420, y: 480 },
  parts: [
    { t: "solid", x: 0, y: 480, w: 1600, h: 120 },
    { t: "solid", x: 0, y: 0, w: 20, h: 480, look: "stone" },
    { t: "plate", id: "a", x: 140, y: 480, w: 60 },
    // Too tall to jump; it slides up out of the way while either plate is down.
    { t: "mover", x: 640, y: 280, w: 24, h: 200, dx: 0, dy: -180, when: { any: ["a", "b"] }, look: "door" },
    { t: "checkpoint", x: 760, y: 480 },
    { t: "plate", id: "b", x: 860, y: 480, w: 60 },
    { t: "exit", x: 1300, y: 380, w: 200, h: 100 },
  ],
  stars: { 2: [16, 32], 3: [16, 32], 4: [16, 32] },
};

/** The middle of each plate, the spot just past the door (and over the checkpoint), and where plate b ends. */
const PLATE_A = 170;
const PLATE_B = 890;
const PAST_DOOR = 780;
const B_CLEAR = 950;

export const exampleSolution: LevelSolution = {
  level: EXAMPLE_LEVEL,
  team: function* (a) {
    if (a.slot === 0) {
      // Holds the door open from plate a until the second is on plate b.
      yield* a.runTo(PLATE_A);
      a.expect(when.plateDown("a"));
      yield* a.waitSignal("on b", secs(15));
      // Through the door, which b holds open, and over the checkpoint.
      yield* a.runTo(PAST_DOOR);
      a.expect(when.checkpoint(0, 1));
      // Lets the second get clear of plate b before following it.
      yield* a.waitFor(when.past(1, B_CLEAR), secs(10));
      yield* a.goHome();
    } else if (a.slot === 1) {
      yield* a.waitFor(when.open(0), secs(10));
      yield* a.runTo(PLATE_B);
      a.signal("on b");
      // Stays on b until the first is through the door.
      yield* a.waitFor(when.all(when.checkpoint(0, 1), when.past(0, PAST_DOOR - 10)), secs(15));
      yield* a.goHome();
    } else {
      // Everyone else goes straight through once the door is open.
      yield* a.waitFor(when.open(0), secs(10));
      yield* a.goHome();
    }
  },
  solo: function* (p) {
    // The first onto plate a; the door opens.
    p.playAs("first");
    yield* p.runTo(PLATE_A);
    // The second through the door and onto plate b; the first stands on a meanwhile.
    p.playAs("second");
    yield* p.waitFor(when.open(0), secs(10));
    yield* p.runTo(PLATE_B);
    // The first through, past the checkpoint: b keeps the door open.
    p.playAs("first");
    yield* p.runTo(PAST_DOOR);
    p.expect(when.checkpoint(0, 1));
    // Both together to the exit, led by the first: the second, 110 ahead, ends inside it too.
    p.toggleBoth();
    yield* p.runTo(1340);
    yield* p.stay();
  },
};
