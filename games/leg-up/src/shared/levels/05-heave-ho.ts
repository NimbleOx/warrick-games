import type { LevelDef } from "../types";

// Heave Ho: pick a friend up and throw them where you can't go.
//
// Two beats, a checkpoint between them:
//
// 1. Toss. A gap 260 wide (a running jump clears 195; a friend tossed from the edge flies 330).
//    Past it, plate b works a bridge that slides out of the floor on this side, and it needs
//    everyone but one: 1 for 2, 2 for 3, 3 for 4. So friends are lifted (grab them) and tossed
//    over (let go) one by one; the last one left is the bridge's: the ones over stand on the
//    plate, and the last walks over.
// 2. Throw high. A cliff 200 high over a pit 120 wide: nobody climbs it (a jump and a catch
//    reach 128, and the pit keeps a stack of friends 120 short of the lip), and a toss goes
//    only 124 high. Thrown with up held (194 high), a friend catches its lip and climbs. Up
//    there, plate c brings a lift up out of the pit: whoever is left steps down onto it and
//    rides up. For 4, plate c needs 2, so two are thrown up.
//
// Solutions, by count (slots left to right):
//   2: p0 lifts p1 and tosses it over; p1 stands on b; p0 walks over. p1 throws p0 up the
//      cliff; p1 steps down onto the lift; p0 stands on c; up comes p1; both home.
//   3: p2 tosses p1 over, p0 tosses p2; both stand on b; p0 walks over. p1 steps down onto the
//      lift; p2 throws p0 up and steps down too; p0 stands on c; up they come.
//   4: p3 tosses p2 and p1 over, p0 tosses p3; three on b; p0 walks over. p2 steps down onto
//      the lift; p1 throws p3 and p0 up and steps down too; both stand on c; up they come.
// Why nobody is left out: plate b needs everyone but the one who walks, so everyone else has to
// be tossed over; the lift is how the ones below get up, and it needs someone up there.
//
// Nobody gets stuck:
// - Falling in the first gap puts a player back at the start, where the tossing is. The bridge
//   comes back in when the plate is let go of, so whoever is over can get back on to send it out.
// - The pit is 100 deep over the lift (116 with the lift up): a jump and a catch climb out. A
//   throw that misses the lip drops into it. A lift that comes down on someone squashes them back
//   to the checkpoint, before the pit.
// - Stepping off plate c sends the lift down; back on brings it up.
export const heaveHo: LevelDef = {
  id: "heave-ho",
  name: "Heave Ho",
  idea: "Pick a friend up and throw them across.",
  w: 2200,
  h: 900,
  spawn: { x: 200, y: 700 },
  parts: [
    // Walls at both ends.
    { t: "solid", x: 0, y: 0, w: 40, h: 700, look: "stone" },
    { t: "solid", x: 2160, y: 0, w: 40, h: 500, look: "stone" },

    // 1. Toss a friend over a gap too wide to jump; the ones over hold the bridge out.
    { t: "solid", x: 0, y: 700, w: 440, h: 200 },
    // The bridge lies in a slot in the floor, and slides out over the gap while b is down.
    { t: "solid", x: 440, y: 716, w: 260, h: 184 },
    { t: "mover", x: 440, y: 700, w: 260, h: 16, dx: 260, dy: 0, when: "b", speed: 200, look: "bridge" },
    { t: "sign", x: 300, y: 560, text: "Grab a friend to lift them" },
    { t: "sign", x: 560, y: 560, text: "Let go to toss them over" },
    { t: "solid", x: 960, y: 700, w: 540, h: 200 },
    { t: "plate", id: "b", x: 1020, y: 700, w: 60, need: 1, counts: [2] },
    { t: "plate", id: "b", x: 1000, y: 700, w: 120, need: 2, counts: [3] },
    { t: "plate", id: "b", x: 1000, y: 700, w: 120, need: 3, counts: [4] },
    { t: "sign", x: 1060, y: 560, text: "Stand here to hold the bridge out" },
    { t: "checkpoint", x: 1240, y: 700 },

    // 2. Throw a friend up a cliff over a pit; up there, they bring the lift up for the rest.
    { t: "sign", x: 1380, y: 560, text: "Hold UP as you let go to throw high" },
    { t: "solid", x: 1500, y: 816, w: 120, h: 84 },
    { t: "mover", x: 1500, y: 800, w: 120, h: 16, dx: 0, dy: -300, when: "c", speed: 200, look: "lift" },
    { t: "solid", x: 1620, y: 500, w: 580, h: 400 },
    { t: "plate", id: "c", x: 1800, y: 500, w: 60, need: 1, counts: [2, 3] },
    { t: "plate", id: "c", x: 1800, y: 500, w: 80, need: 2, counts: [4] },
    { t: "sign", x: 1840, y: 360, text: "Stand here to bring the lift up" },
    { t: "exit", x: 2020, y: 400, w: 120, h: 100 },
  ],
  stars: { 2: [23, 39], 3: [30, 50], 4: [39, 65] },
};
