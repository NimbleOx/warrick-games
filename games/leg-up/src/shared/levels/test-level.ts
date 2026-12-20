import type { LevelDef } from "../types";

/**
 * A level for tests of the room and the prediction, not in `LEVELS`: flat ground, the exit a
 * short run to the right. Everyone holding right from the start finishes it, whatever the
 * physics are tuned to. It has one of each simple part, so packing a world is exercised too.
 */
export const TEST_LEVEL: LevelDef = {
  id: "test",
  name: "Test",
  idea: "Run right.",
  w: 1000,
  h: 600,
  spawn: { x: 170, y: 480 },
  parts: [
    { t: "solid", x: 0, y: 480, w: 1000, h: 120 },
    { t: "solid", x: 0, y: 0, w: 20, h: 480, look: "stone" },
    { t: "plate", id: "a", x: 420, y: 480, w: 60 },
    { t: "mover", x: 900, y: 220, w: 60, h: 20, dx: 0, dy: -80, when: "a", look: "lift" },
    { t: "box", id: "crate", x: 30, y: 440, w: 40, h: 40 },
    { t: "checkpoint", x: 520, y: 480 },
    { t: "solid", x: 880, y: 300, w: 120, h: 180, look: "stone" },
    { t: "exit", x: 640, y: 360, w: 240, h: 120 },
  ],
  stars: { 2: [6, 12], 3: [6, 12], 4: [6, 12] },
};
