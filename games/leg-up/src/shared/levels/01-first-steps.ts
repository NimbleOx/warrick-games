import type { LevelDef } from "../types";

// First Steps: the very first level. Run, jump, catch a ledge's lip and climb it, and get everyone
// into the exit. Nothing here can trap anyone: the one pit sends a faller back to the flag just
// before it, and the gap on the high ground drops into a dip with a ledge back up.
//
// The beats (ground at y 700; every height is from the reach table):
//   1. Run right and hop a 60 step (a jump clears 104).
//   2. A flag, then a 140 pit (a running jump clears 195). Falling in: back at that flag.
//   3. A flag, then two 110 ledges, one above the other: too high to jump (104), so jump and hold
//      GRAB to catch the lip (that reaches 128), then jump to climb.
//   4. A flag on top, then a 120 gap with a ledge 110 higher across it: jump and catch the far lip.
//      Falling short lands in a dip 110 down, whose left side climbs back up: try again.
//   5. The exit, which needs everyone inside at once.
//
// For 2, 3 and 4 the layout is the same: everyone has to make every climb themselves, and the
// level only ends once the last of them is in the exit, so nobody can sit it out; the ones who
// get there first wait for the rest (the exit's lamps and the home chip show who's missing).
// Teamwork proper (a friend's head, a hand up) needs the hand offered at the top of a wall, which
// level 3 teaches: with only running, jumping and ledges, whoever boosts a friend up a wall too
// high for one is left below it, so the taste of it here is the exit that needs everyone.
//
// Solo: one at a time, the second (in front) first, then the first. The second waits in the exit.
//
// Tried to break it: the pit and the gap can't be skipped (the gap's far side is 220 above the
// dip); missing the far lip is never worse than a climb back up the 110 ledge; a faller in the pit
// comes back at the flag 120 before it.
export const firstSteps: LevelDef = {
  id: "first-steps",
  name: "First Steps",
  idea: "Run, jump, and hang on to a ledge to climb it.",
  w: 2600,
  h: 800,
  spawn: { x: 160, y: 700 },
  parts: [
    // The ground, with the pit at 820–960, and the walls at both ends.
    { t: "solid", x: 0, y: 700, w: 820, h: 100 },
    { t: "solid", x: 960, y: 700, w: 1640, h: 100 },
    { t: "solid", x: 0, y: 0, w: 40, h: 700, look: "stone" },
    { t: "solid", x: 2560, y: 0, w: 40, h: 370, look: "stone" },
    // Beat 1: a low step to hop.
    { t: "solid", x: 400, y: 640, w: 160, h: 60, look: "stone" },
    // Beat 3: two ledges, each 110 higher than the last.
    { t: "solid", x: 1200, y: 590, w: 200, h: 110, look: "stone" },
    { t: "solid", x: 1400, y: 480, w: 360, h: 220, look: "stone" },
    // Beat 4: a 120 gap with a dip 110 under its near side, then the high ground, 110 higher.
    { t: "solid", x: 1760, y: 590, w: 120, h: 110, look: "stone" },
    { t: "solid", x: 1880, y: 370, w: 680, h: 330, look: "stone" },
    { t: "checkpoint", x: 700, y: 700 },
    { t: "checkpoint", x: 1060, y: 700 },
    { t: "checkpoint", x: 1600, y: 480 },
    { t: "exit", x: 2300, y: 270, w: 220, h: 100 },
    { t: "sign", x: 280, y: 540, text: "Run, and jump!" },
    { t: "sign", x: 890, y: 560, text: "Jump the gap" },
    { t: "sign", x: 1060, y: 470, text: "Too high?\nJump and hold GRAB\nto catch the edge" },
    { t: "sign", x: 1270, y: 420, text: "Then jump to climb" },
    { t: "sign", x: 1800, y: 300, text: "Catch the far edge" },
    { t: "sign", x: 2140, y: 250, text: "Everyone in\nto finish!" },
  ],
  stars: { 2: [18, 30], 3: [21, 35], 4: [25, 42] },
};
