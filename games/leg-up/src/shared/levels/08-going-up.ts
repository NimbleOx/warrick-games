import type { LevelDef } from "../types";

// Level 8, Going Up: lifts worked by plates. Somebody always stays on the plate, so whoever goes
// up first has to work out how to bring the lift back for them.
//
// 1. Lift A takes you from the ground up onto U1 (260 up). It's up while plate a (on the ground,
//    530 from the lift) or plate b (on U1, beside the lift's top) is down: { any: [a, b] }. Some
//    hold a while the rest ride up; then one up top steps off b to let the lift down for those
//    left below, and back on b to bring them up.
// 2. The twist: two lifts that can't both be up. Lift P (U1 up to MID, 224) is up while plate p
//    (on U1, 400 from P) or plate m (on MID) is down: { any: [p, m] }. Lift Q (MID up to the top,
//    224, where the exit is) is up unless m is down: { not: m }. Some hold p while the rest ride P
//    up. On MID they must keep off m while the ones on p get onto P (P is up while p is held, so
//    the holders step off p and P comes down for them), then stand on m: P brings the holders up
//    and Q comes down, right beside m. Everyone gets on Q, the ones on m last, and Q goes up as
//    they step off m.
//
// For 2: A holds a; B rides A up, then works b for A. A holds p; B rides P up, steps on m once A
//   is on P, and both get on Q.
// For 3: as for 2, with one more rider. m needs 2 (two pips), so both riders stand on it.
// For 4: a and p each need 2, so two hold them while two ride; m needs 2, so both riders stand
//   on it.
// Nobody is left out: on each lift the ones holding the plate are left below until the ones up
// top bring the lift back, and the plates need as many as the counts say: a and p (2 for 4), m (2
// for 3 and 4).
//
// Nobody can go it alone: plate a is 530 from lift A, and plate p 400 from lift P, so one who
// leaves the plate gets there when the lift is back down (a lift must be 132 up, and P 96, for its
// rider to catch the ledge above, and they come down at 120 a second: about 1.1 s and 0.8 s).
// Every ledge is 224 or more above where anyone stands: past a jump, a head, a hand and a throw.
// Q works for one alone, which is fine: by then everyone has been needed. Tried (a scratch test,
// since deleted): alone, standing on a or p for anything from 0 to 5 s, then running for the lift
// and jumping for the ledge again and again: the best got 189 under U1's top, and 137 under MID's.
//
// Nobody gets stuck: each lift comes back down when its plates come up, and each plate is on
// the floor below or beside it, so whoever is left below can always be brought up again. The only
// way to be squashed is to stand under a lift that's up while someone brings it down (A's pocket
// by U1's wall, P's spot on U1, Q's on MID); you see it overhead, and you come back at the
// checkpoint just before it (the start, U1's flag, MID's flag).
export const goingUp: LevelDef = {
  id: "going-up",
  name: "Going Up",
  idea: "Plates work lifts. Somebody has to bring it back down.",
  w: 2600,
  h: 1000,
  spawn: { x: 220, y: 920 },
  parts: [
    // --- Beat 1: one lift.
    { t: "solid", x: 0, y: 0, w: 40, h: 920, look: "stone" },
    { t: "solid", x: 0, y: 920, w: 800, h: 80 },
    { t: "plate", id: "a", x: 60, y: 920, w: 60, counts: [2, 3] },
    { t: "plate", id: "a", x: 50, y: 920, w: 80, need: 2, counts: [4] },
    { t: "sign", x: 100, y: 830, text: "Stand here" },
    { t: "mover", x: 650, y: 904, w: 140, h: 16, dx: 0, dy: -260, when: { any: ["a", "b"] }, look: "lift" },
    { t: "solid", x: 790, y: 644, w: 1810, h: 356 },
    { t: "plate", id: "b", x: 830, y: 644, w: 60 },
    { t: "sign", x: 980, y: 560, text: "Send it back down" },
    { t: "checkpoint", x: 1200, y: 644 },

    // --- Beat 2: two lifts that can't both be up.
    { t: "plate", id: "p", x: 1040, y: 644, w: 60, counts: [2, 3] },
    { t: "plate", id: "p", x: 1030, y: 644, w: 80, need: 2, counts: [4] },
    { t: "mover", x: 1500, y: 628, w: 140, h: 16, dx: 0, dy: -224, when: { any: ["p", "m"] }, look: "lift" },
    { t: "solid", x: 1640, y: 404, w: 960, h: 240, look: "wood" },
    { t: "checkpoint", x: 1760, y: 404 },
    { t: "sign", x: 1900, y: 320, text: "One up, one down" },
    { t: "plate", id: "m", x: 2080, y: 404, w: 60, counts: [2] },
    { t: "plate", id: "m", x: 2060, y: 404, w: 80, need: 2, counts: [3, 4] },
    { t: "mover", x: 2140, y: 388, w: 140, h: 16, dx: 0, dy: -224, when: { not: "m" }, look: "lift" },
    { t: "solid", x: 2280, y: 164, w: 320, h: 240, look: "stone" },
    { t: "solid", x: 2560, y: 0, w: 40, h: 164, look: "stone" },
    { t: "exit", x: 2330, y: 64, w: 200, h: 100 },
  ],
  stars: { 2: [47, 78], 3: [51, 85], 4: [56, 94] },
};
