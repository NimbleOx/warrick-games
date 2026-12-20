import type { LevelDef } from "../types";

// Level 7, Tipping Point: seesaws. One end goes up when the other is weighed down.
//
// Three beats, left to right, each behind a checkpoint:
//
// 1. The ramp. A seesaw lies in a trench below the start; the wall past it (L1) is 340 over the
//    trench floor. Weigh the near end down and the far end is a ramp to 107 under L1's lip: a
//    jump and a catch. Walking up it alone tips it back under you before the top (a lone runner
//    gets about 50 lower: 157 to the lip, past a catch's 128). Who weighs it down: a friend,
//    then, for the last one, the crate by the start, set down on the low end.
// 2. The bridge. A long seesaw spans the river from L1 to L2. Its near end rests on the bank, so
//    it only tips one way: the far end down into the water. Alone you're in the water before you
//    reach the far bank (it tips as you pass the middle; the jump to the bank is 270 from where
//    you'd still be dry). One stands on the near end while the first crosses; the first, on the
//    far bank, grips the far end and holds it up ("a seesaw's end can be gripped") while the
//    rest cross and hop over them.
// 3. Two beat one. The exit sits on a ledge (E) 148 over the top of a seesaw ramp: too high for
//    one at the top of it, so two must be up there at once (one on the other's head, or one
//    throwing the other), and two on the ramp need two weights on the low end. Crates of 1.6 sit
//    there: two of them for 2 players, one for 3 and 4, where one of the team has to stay down
//    with it. Once one is on E they lend a hand to each of the rest in turn, who walk up the ramp
//    held down by whoever (or whatever) is still on the low end; the last by the crate.
//
// For 2: beat 1, B walks up while A holds the low end; A puts the crate down and follows. Beat 2,
// A stands on the bridge's near end while B crosses; B grips the far end up while A crosses.
// Beat 3, both crates hold the ramp: A at the top, B on A's head and up onto E; B lends A a hand.
// Nobody can be left out: each beat needs a second weight or a second pair of hands.
// For 3: as for 2, with C crossing too (and holding nothing); at the last ramp there is one crate,
// so C stands on the low end with it while A and B go up, and then follows, held by the crate.
// For 4: as for 3, and two stay on the low end with the crate; the third walks up held by the
// fourth and the crate, the fourth by the crate alone.
//
// Nobody is trapped: falling in the river puts you back at the checkpoint on L1 (or the one on
// L2); the trenches under the seesaws can't be got into while they're tipped, and can be climbed
// out of (80) when they're not; a crate dropped in the river comes back where it started.
//
// Numbers (from the reach table and measured): L1's lip is 107 over the feet of someone at the
// held ramp's top (a catch, 128: 84%), 157 for a lone runner (123%); an up-throw from the trench
// floor (340) or the start (260) is out of reach. E is 148 over the top of the last ramp: a
// teammate's head (172: 86%) or hand (176: 84%), a throw (194), never a catch alone (128: 116%);
// 326 over L2, out of any throw from the ground.
//
// Tried and failed (scratch tests, since deleted): alone up the first ramp with no crate, jumping
// for the lip from anywhere on it, the highest feet got was 79 under L1's top; alone across the
// bridge, jumping from anywhere, always in the river; alone at the top of the last ramp (both
// crates on the low end), jumping from anywhere, never onto E; for 3, two at the top of the last
// ramp with only the crate on the low end tip it all the way (20 degrees) the wrong way.
// It's 3,060 wide, past the usual 2,600: the bridge has to be about 920 long so that one alone is
// in the river before the far bank.
export const tippingPoint: LevelDef = {
  id: "tipping-point",
  name: "Tipping Point",
  idea: "Weigh one end down and the other end goes up.",
  w: 3060,
  h: 1000,
  spawn: { x: 180, y: 840 },
  parts: [
    // --- Beat 1: the ramp.
    { t: "solid", x: 0, y: 0, w: 40, h: 840, look: "stone" },
    { t: "solid", x: 0, y: 840, w: 300, h: 160 },
    { t: "solid", x: 280, y: 920, w: 680, h: 80 },
    { t: "box", id: "c0", x: 44, y: 800, w: 40, h: 40 },
    { t: "seesaw", x: 300, y: 790, w: 640, h: 20, tilt: 20 },
    { t: "solid", x: 942, y: 580, w: 238, h: 420, look: "stone" },
    { t: "sign", x: 170, y: 700, text: "Weigh one end down" },
    { t: "checkpoint", x: 1060, y: 580 },

    // --- Beat 2: the bridge over the river.
    { t: "seesaw", x: 1160, y: 564, w: 920, h: 16, tilt: 24 },
    { t: "hazard", x: 1180, y: 582, w: 912, h: 338, look: "water" },
    { t: "solid", x: 1160, y: 920, w: 960, h: 80 },
    { t: "solid", x: 2092, y: 580, w: 968, h: 420 },
    { t: "sign", x: 1060, y: 470, text: "Stand on the end" },
    { t: "sign", x: 2200, y: 470, text: "Hold it up for them" },
    { t: "checkpoint", x: 2200, y: 580 },

    // --- Beat 3: two beat one.
    { t: "seesaw", x: 2380, y: 478, w: 480, h: 20, tilt: 20 },
    { t: "box", id: "c1", x: 2400, y: 438, w: 40, h: 40, mass: 1.6 },
    { t: "box", id: "c2", x: 2442, y: 438, w: 40, h: 40, mass: 1.6, counts: [2] },
    { t: "solid", x: 2868, y: 254, w: 192, h: 326, look: "wood" },
    { t: "solid", x: 3020, y: 0, w: 40, h: 254, look: "stone" },
    { t: "sign", x: 2620, y: 300, text: "Two beat one" },
    { t: "exit", x: 2880, y: 154, w: 140, h: 100 },
  ],
  stars: { 2: [40, 66], 3: [56, 94], 4: [74, 123] },
};
