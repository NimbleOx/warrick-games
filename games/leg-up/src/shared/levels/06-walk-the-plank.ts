import type { LevelDef } from "../types";

// Walk the Plank: a long plank makes a bridge: push it over the gap.
//
// Two gaps of 230 (a running jump clears 195, so nobody jumps them; a friend tossed over, 330).
//
// 1. A 360 plank lies on the near side. Grip its end and walk: it slides out over the gap and its
//    far end comes down on the far side (a little lower), in a shallow dip (14, walked over) whose
//    step stops it sliding off. Everyone walks over it (a hop up onto its raised near end).
//    For 3 and 4, a tall gate (200: nothing hops it, and a plank stood up against it just leans
//    there) stands in the plank's way until plate g is pressed by everyone but the pusher at once
//    (need 2 of 3, 3 of 4; it latches, so they can leave it).
// 2. The twist: the second plank is on the far side. Toss a friend over; they push the plank back
//    over the gap from its far end (a dip on the near side stops it), and everyone walks over.
//
// Solutions (the scripts in test/solve/walk-the-plank.ts):
// - 2: one pushes plank 1 over and both walk over. One tosses the other over gap 2; they push
//   plank 2 back; both walk over and home. Gap 2 needs both: one to toss, one to be tossed.
// - 3: two stand on plate g; the third pushes the plank through the open gate and over; all walk
//   over; the same toss and push at gap 2 (the third waits).
// - 4: three stand on plate g, the fourth pushes; then as for 3.
// So for 3 and 4 everyone is needed at gap 1 (the plate needs all but the pusher), and for 2 both
//  at gap 2.
//
// Nobody gets stuck: a plank pushed into a gap falls out and comes back where it started; anyone
// who falls is back at the start or at the checkpoint past gap 1; the plate latches, so the gate
// never shuts on anyone; a plank leaning on the shut gate is pulled back; anyone tossed over gap 2
// can push the plank back from there, and anyone left behind can wait for it. A friend tossed over
// gap 1 instead is fine too: plank 1 still comes over for the rest.
//
// (A lone grip holds a light plank far further out than CLAUDE.md says: see
// test/repro/walk-the-plank-one-grip-bridges.test.ts. The level is built on what it does now.)
export const walkThePlank: LevelDef = {
  id: "walk-the-plank",
  name: "Walk the Plank",
  idea: "A long plank makes a bridge: push it over the gap.",
  w: 2600,
  h: 900,
  spawn: { x: 200, y: 640 },
  parts: [
    // Walls at both ends.
    { t: "solid", x: 0, y: 0, w: 40, h: 640, look: "stone" },
    { t: "solid", x: 2560, y: 0, w: 40, h: 640, look: "stone" },

    // 1. A plank, and a gap 230 wide (a running jump clears 195; a friend tossed over, 330).
    // The far side is a little lower, so the plank's end dips to the hands of whoever is there.
    { t: "solid", x: 0, y: 640, w: 900, h: 260 },
    { t: "box", id: "plank1", x: 320, y: 624, w: 360, h: 16, mass: 2, look: "plank" },
    { t: "sign", x: 540, y: 500, text: "Grab the end and push the plank over" },
    // For 3 and 4, a tall gate stands in the plank's way until plate g is pressed (it latches).
    { t: "plate", id: "g", x: 60, y: 640, w: 80, need: 2, latch: true, counts: [3] },
    { t: "plate", id: "g", x: 40, y: 640, w: 120, need: 3, latch: true, counts: [4] },
    { t: "sign", x: 100, y: 500, text: "Stand here together to open the gate", counts: [3, 4] },
    { t: "mover", x: 760, y: 440, w: 20, h: 200, dx: 0, dy: -220, when: "g", look: "door", counts: [3, 4] },
    // The middle ground: a shallow dip (14, walked over) by each gap, so a plank laid over a gap
    // comes to rest against the step up, and doesn't slide off.
    { t: "solid", x: 1130, y: 660, w: 90, h: 240 },
    { t: "solid", x: 1220, y: 646, w: 390, h: 254 },
    { t: "solid", x: 1610, y: 660, w: 90, h: 240 },
    { t: "checkpoint", x: 1260, y: 646 },

    // 2. The same gap again, but the plank is on the far side: push it out to the near side.
    { t: "sign", x: 1560, y: 520, text: "Toss a friend over to push it back" },
    { t: "solid", x: 1930, y: 640, w: 670, h: 260 },
    { t: "box", id: "plank2", x: 2000, y: 624, w: 360, h: 16, mass: 2, look: "plank" },
    { t: "exit", x: 2420, y: 540, w: 120, h: 100 },
  ],
  stars: { 2: [28, 48], 3: [37, 62], 4: [44, 74] },
};
