import type { LevelDef } from "../types";

// The Long Way Up: the finale, a climb in four short beats, each a little easier than the level
// that taught it, with a checkpoint after each and the exit on the top floor.
//
//   1. A wall of 150 (a stack teaches up to 172): everyone but one climbs from that one's head;
//      the last one up offers a hand from the edge, and the one below climbs it.
//   2. A spike pit of 260 (a toss from standing crosses 330): one throws the others across. Over
//      there, a plate (T) slides a bridge out from under the thrower, who rides it across.
//   3. A lift that waits up top (on F4): standing on the wide plate (a) by its foot calls it down.
//      Everyone stands on a, then steps onto the lift one by one; the last one off a sends it up.
//   4. A ledge of 140 (a crate step teaches 166): one sets the crate against it, and everyone
//      climbs from the crate.
//
// The solution, by count: n is the count, slots 0 to n − 1.
// - For 2: 1 stands at the wall; 0 climbs from its head and offers a hand; 1 climbs the hand.
//   1 throws 0 across; 0 stands on T, and 1 rides the bridge. Both stand on a; 0 then 1 step onto
//   the lift. Up top, 1 sets the crate at the ledge and climbs; 0 follows.
// - For 3: 2 is the stool; 1 then 0 climb its head; 0 offers the hand; 2 climbs it. 1 throws 2,
//   then 0; T needs 2, so the bridge comes out only once both are on it. Then the lift and the
//   crate as for 2.
// - For 4: 3 is the stool; 2, 1 and 0 climb; 0 offers the hand; 3 climbs it. 2 throws 1, 3 and 0
//   (T needs 3). Then the lift and the crate.
// Why everyone's needed: the wall needs a stool and someone up top to give the stool a hand; T
//   needs everyone but the thrower (n − 1), so the thrower throws each of them, and nobody's left
//   behind to throw the thrower: the bridge is the way. The lift and the crate step are the
//   victory lap: anyone can do them.
//
// Nobody gets stuck: falling into the pit sends a character back to checkpoint 1, before the
// throw. Someone back on the ground (walked off F2) climbs a hand offered from F2 (150 is in
// reach of a hand), or, once the rest have gone on, touches the thorns in the corner and is back
// at checkpoint 1 a second later (before anyone reaches F2 that's the start, which is where they
// are anyway); someone left on F3 calls the lift down from plate a, and rides it up alone;
// the bridge goes back under F2 whenever T is let go, carrying anyone on it back to F2, never into
// the pit. The crate on F4 can only fall into the lift's shaft, onto F3, from where the lift
// brings it back; and the ledge it's for is in reach of a teammate's head (172) anyway.
//
// Lazy ways that fail: the wall of 150 isn't climbed alone (128); the pit is too wide to jump
// (195); F4 is 320 over F3 and over F2, out of reach of any stack or throw (194), so the lift is
// the only way up; the thrown ones can't leave the thrower behind, since T needs all of them.
export const theLongWayUp: LevelDef = {
  id: "the-long-way-up",
  name: "The Long Way Up",
  idea: "Everything you've learned, one last climb.",
  w: 1800,
  h: 1100,
  spawn: { x: 200, y: 1040 },
  parts: [
    // Walls at both ends.
    { t: "solid", x: 0, y: 0, w: 20, h: 1040, look: "stone" },
    { t: "solid", x: 1780, y: 0, w: 20, h: 890, look: "stone" },
    // F1: the ground where everyone starts.
    { t: "solid", x: 0, y: 1040, w: 520, h: 60 },
    // Thorns in the corner: the way back up for anyone who walks off F2 once the rest have gone on.
    { t: "hazard", x: 20, y: 1020, w: 60, h: 20 },
    // Beat 1: F2, a block 150 up.
    { t: "solid", x: 520, y: 890, w: 300, h: 210, look: "stone" },
    { t: "checkpoint", x: 660, y: 890 },
    // Beat 2: the spike pit, 260 across, and F3 beyond it.
    { t: "solid", x: 820, y: 1040, w: 260, h: 60, look: "stone" },
    { t: "hazard", x: 820, y: 1020, w: 260, h: 20 },
    { t: "solid", x: 1080, y: 890, w: 700, h: 210, look: "stone" },
    { t: "plate", id: "T", x: 1220, y: 890, w: 120, need: 1, counts: [2] },
    { t: "plate", id: "T", x: 1220, y: 890, w: 120, need: 2, counts: [3] },
    { t: "plate", id: "T", x: 1220, y: 890, w: 120, need: 3, counts: [4] },
    // The bridge lies in F2's top and slides out across the pit while T is down.
    { t: "mover", x: 560, y: 890, w: 260, h: 20, dx: 260, dy: 0, when: "T", speed: 200, look: "bridge" },
    { t: "checkpoint", x: 1380, y: 890 },
    // Beat 3: the lift waits up at F4, 320 over F3, and comes down while a is held.
    { t: "plate", id: "a", x: 1420, y: 890, w: 200 },
    { t: "mover", x: 1620, y: 570, w: 160, h: 40, dx: 0, dy: 320, when: "a", speed: 160, look: "lift" },
    // F4.
    { t: "solid", x: 600, y: 570, w: 1020, h: 40, look: "wood" },
    { t: "checkpoint", x: 1300, y: 570 },
    // Beat 4: the crate, and F5, a ledge 140 up.
    { t: "box", id: "crate", x: 1100, y: 530, w: 40, h: 40 },
    { t: "solid", x: 20, y: 430, w: 860, h: 140, look: "wood" },
    { t: "checkpoint", x: 700, y: 430 },
    // The top, and the way out.
    { t: "exit", x: 60, y: 270, w: 340, h: 160 },

    { t: "sign", x: 340, y: 900, text: "Up you go" },
    { t: "sign", x: 110, y: 980, text: "Back up" },
    { t: "sign", x: 950, y: 800, text: "Throw them over" },
    { t: "sign", x: 1500, y: 760, text: "Call the lift" },
    { t: "sign", x: 1060, y: 460, text: "One more step" },
  ],
  stars: { 2: [38, 63], 3: [47, 78], 4: [59, 99] },
};
