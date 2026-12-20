import type { LevelDef } from "../types";

// Crate Expectations: crates are steps, weights, and things to toss over a ditch.
//
// Three beats, left to right, a checkpoint before the last two:
//
// 1. The step. A crate lies by the start, and a wall 150 high (a jump and a catch reach 128,
//    from a 40 crate 166) stands between the team and the rest. Lift the crate, carry it to the
//    wall, set it down (down held as you let go), stand on it and climb. Everyone climbs from it.
// 2. The weight. Plate a works a bridge over a 240 gap (a running jump clears 195). Whoever
//    stands on the plate can't cross, so a crate goes on it: the plate is at the foot of a hole
//    one crate deep, so the crate sits flush and nobody walking over knocks it off. The crate
//    stays behind, holding the bridge out.
// 3. Two places at once. Past the bridge, a row of crates (one a player) by a 160 ditch: easy
//    to jump, but not with a crate overhead (a load makes jumps lower). So the crates are tossed
//    over (let go: they fly about 320) into the pits past the ditch, while the crate behind
//    still holds the bridge. Plate b's pit (two crates deep, need 2) works the door; for 3 and 4
//    a second pit, plate c (one deep for 3, two for 4), has to be filled too. A crate that lands
//    beside a pit is lifted and set down in it. The door is the last thing before the exit.
//
// Solutions, by count (the rightmost goes first everywhere):
//   2: one carries the step crate to the wall, sets it down, climbs; the other climbs after. The
//      first up puts the weight in plate a's hole; both cross. Each tosses a crate over the ditch
//      and jumps after it; whatever missed pit b goes in it; the door opens; both home.
//   3: the same, three crates for pits b (2) and c (1).
//   4: the same, four crates for pits b (2) and c (2).
// Why nobody is left out: the pits need a crate a player, and one player carries one crate at a
// time: tossing your own is quick; one player ferrying them all is slow (the stars say so).
//
// Nobody gets stuck:
// - The step crate can't leave the lower floor, where whoever is below is. A team can also give
//   a leg up there (level 3).
// - Plate a: the weight can't leave the top (if it falls in the gap it comes back by the plate).
//   Falling in the gap puts a player back at the first checkpoint, by the plate.
// - Crates that fall in the ditch come back in their row. A player who falls is back at the
//   second checkpoint, by the row.
// - A crate over the ditch that lands short of a pit is lifted and set in, or pushed in. Pits are
//   jumped (60 wide). Taking a crate out closes the door again; putting it back opens it.
// - A player who crosses the ditch without tossing first can toss a crate back from the far side
//   (a toss flies 320, the ditch is 160), or jump back (the ditch is jumpable both ways).
export const crateExpectations: LevelDef = {
  id: "crate-expectations",
  name: "Crate Expectations",
  idea: "Crates make steps, hold plates down, and fly when tossed.",
  w: 2600,
  h: 900,
  spawn: { x: 160, y: 780 },
  parts: [
    // Walls at both ends.
    { t: "solid", x: 0, y: 0, w: 40, h: 780, look: "stone" },
    { t: "solid", x: 2560, y: 0, w: 40, h: 630, look: "stone" },

    // 1. The step: the lower floor, a crate, and a wall 150 high.
    { t: "solid", x: 0, y: 780, w: 600, h: 120 },
    { t: "box", id: "step", x: 360, y: 740, w: 40, h: 40 },
    { t: "sign", x: 260, y: 640, text: "Hold GRAB to lift a crate" },
    { t: "sign", x: 400, y: 700, text: "Hold DOWN and let go to set it down" },

    // 2. The weight: up top, a crate, plate a, and a bridge over a gap 240 wide.
    { t: "solid", x: 580, y: 630, w: 280, h: 270 },
    { t: "solid", x: 860, y: 670, w: 60, h: 230 },
    { t: "solid", x: 920, y: 630, w: 60, h: 270 },
    { t: "checkpoint", x: 660, y: 630 },
    { t: "box", id: "weight", x: 740, y: 590, w: 40, h: 40 },
    // Plate a is at the foot of a hole a crate fills, so walking over it doesn't knock the crate off.
    { t: "plate", id: "a", x: 860, y: 670, w: 60 },
    { t: "sign", x: 800, y: 500, text: "A crate keeps a plate down" },
    // The bridge lies in a slot in the floor, and slides out over the gap while a is down.
    { t: "solid", x: 980, y: 646, w: 240, h: 254 },
    { t: "mover", x: 980, y: 630, w: 240, h: 16, dx: 240, dy: 0, when: "a", speed: 200, look: "bridge" },

    // 3. Two places at once: crates by a ditch, a pit to fill on the far side, and a door.
    { t: "solid", x: 1460, y: 630, w: 360, h: 270 },
    { t: "checkpoint", x: 1480, y: 630 },
    // A row of crates, one a player, and room before the ditch to toss them from.
    { t: "box", id: "c3", x: 1700, y: 590, w: 40, h: 40 },
    { t: "box", id: "c4", x: 1660, y: 590, w: 40, h: 40 },
    { t: "box", id: "c5", x: 1620, y: 590, w: 40, h: 40, counts: [3, 4] },
    { t: "box", id: "c6", x: 1580, y: 590, w: 40, h: 40, counts: [4] },
    { t: "sign", x: 1760, y: 470, text: "Let go to toss it over" },
    // Plate b is at the foot of a pit two crates deep; for 3 and 4 there's a second pit past it,
    // plate c, one crate deep for 3 and two for 4. The door needs both.
    { t: "solid", x: 1980, y: 630, w: 60, h: 270 },
    { t: "solid", x: 2040, y: 710, w: 60, h: 190 },
    { t: "plate", id: "b", x: 2040, y: 710, w: 60, need: 2 },
    { t: "solid", x: 2100, y: 630, w: 500, h: 270, counts: [2] },
    { t: "solid", x: 2100, y: 630, w: 80, h: 270, counts: [3, 4] },
    { t: "solid", x: 2180, y: 670, w: 60, h: 230, counts: [3] },
    { t: "solid", x: 2180, y: 710, w: 60, h: 190, counts: [4] },
    { t: "plate", id: "c", x: 2180, y: 670, w: 60, need: 1, counts: [3] },
    { t: "plate", id: "c", x: 2180, y: 710, w: 60, need: 2, counts: [4] },
    { t: "solid", x: 2240, y: 630, w: 360, h: 270, counts: [3, 4] },
    { t: "sign", x: 2110, y: 470, text: "Fill the pit to hold the plate" },
    { t: "mover", x: 2400, y: 300, w: 24, h: 330, dx: 0, dy: -300, when: "b", speed: 240, look: "door", counts: [2] },
    {
      t: "mover",
      x: 2400,
      y: 300,
      w: 24,
      h: 330,
      dx: 0,
      dy: -300,
      when: { all: ["b", "c"] },
      speed: 240,
      look: "door",
      counts: [3, 4],
    },
    { t: "exit", x: 2440, y: 530, w: 120, h: 100 },
  ],
  stars: { 2: [29, 49], 3: [34, 56], 4: [40, 68] },
};
