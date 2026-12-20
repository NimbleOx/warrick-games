import type { LevelDef } from "../types";

// Hang Time: the rope as a tool. Everyone is tied in a chain (0–1, 1–2, 2–3), 380 apart at most.
//
// Beat 1, "Swing across". A perch (a branch with open air under it, and a low roof over it: 70
// clear, too low to lift anyone overhead, so nobody is tossed across, and reaching 40 past the
// edge, so nobody jumps off it either) looks over a gap 260 wide (a running jump clears 195) to a
// far ledge 200 lower. One stands back from the perch's edge and holds; the one in front steps
// off and swings under it like a pendulum (steering with the swing pumps it higher; just holding
// towards the far side gets there too), and at the far end it catches the far ledge's lip (grab
// held). The holder then steps up to the edge, which gives it the rope to climb up. Then whoever
// is still on the perch steps off: the rope from the far side swings them into the far wall, and
// the ones across walk on, hauling them up it (about 380: too high for anything but the rope).
//
// Beat 2, "Drop in, get pulled up", past the checkpoint. A shaft 300 deep (a hand reaches 176)
// with a plate at the bottom that, once pressed, opens the door to the exit for good (it
// latches). One (two, for 3 and 4) drops in while the one behind holds at the edge; then the
// holders walk back and haul them out, one at a time. The shaft's mouth is 80 wide: a run carries
// over it, a walk drops in.
//
// For 2: 1 swings across while 0 holds; 0 steps off and 1 hauls it up the far wall. At the
//   shaft, 1 drops in while 0 holds; 0 hauls 1 out.
// For 3: 2 swings while 1 holds. Then 1 steps off: it hangs between 0 on the perch and 2 across
//   (the middle one stuck between), and 2 hauls it up the far wall while 0 holds. Then 0 steps
//   off and 1 and 2 haul it up. At the shaft the plate needs two: 2 drops in (1 holds), then 1
//   (0 holds); 0 hauls 1 out, then 0 and 1 haul 2.
// For 4: 3 swings while 2 holds; 2 steps off between 1 and 3, and 3 hauls it up; 1 steps off
//   between 0 and 2, and 2 and 3 haul it; 0 steps off and is hauled. At the shaft, 3 and 2 drop
//   in (2 and 1 hold), then 1 and 0 haul them out.
// Nobody is left out: the swing needs a holder and a swinger, and every one after has to step off
//   and be hauled (or swing); the plate needs one in the shaft (two for 3 and 4) and a holder.
//
// Nobody gets stuck: water under the gap. A swing that fails leaves the swinger hanging under the
// perch: it can swing again, or the holder steps off and the whole team is back at the start.
// (A holder who walks back instead pulls the swinger in under the perch, against the start's
// face, until they walk forward again.) Anyone in the shaft can walk under its overhang into a hole to the
// water and be back at the checkpoint (the plate stays down once pressed).
//
// One shortcut is left in for 3 and 4: the checkpoint is far enough on that the first across
// can't reach it while tied to someone still on the perch, but once two are across, the last on
// the perch can jump in the water and come back at the checkpoint with the others (ropes share
// checkpoints). By then the swing and the middle one's haul are done.
export const hangTime: LevelDef = {
  id: "hang-time",
  name: "Hang Time",
  idea: "Swing across on the rope, then pull each other up.",
  w: 2600,
  h: 1200,
  spawn: { x: 240, y: 560 },
  parts: [
    { t: "rope", len: 380 },
    // The ends of the world.
    { t: "solid", x: 0, y: 0, w: 40, h: 560, look: "stone" },
    { t: "solid", x: 2560, y: 0, w: 40, h: 760, look: "stone" },
    // The start, the perch (open underneath) and the roof of leaves over it.
    { t: "solid", x: 0, y: 560, w: 400, h: 640 },
    { t: "solid", x: 400, y: 560, w: 460, h: 40, look: "wood" },
    { t: "solid", x: 340, y: 450, w: 560, h: 40, look: "wood" },
    { t: "sign", x: 200, y: 380, text: "Step off and swing" },
    // The gap, over water, and the far ledge.
    { t: "hazard", x: 400, y: 1170, w: 720, h: 30, look: "water" },
    { t: "solid", x: 1120, y: 760, w: 640, h: 440 },
    { t: "checkpoint", x: 1600, y: 760 },
    // The shaft: its plate at the bottom, and a hole under the overhang to the water.
    { t: "sign", x: 1620, y: 640, text: "Drop in, get pulled up" },
    { t: "solid", x: 1760, y: 1060, w: 80, h: 140 },
    { t: "plate", id: "a", x: 1764, y: 1060, w: 72, latch: true, counts: [2] },
    { t: "plate", id: "a", x: 1764, y: 1060, w: 72, need: 2, latch: true, counts: [3, 4] },
    { t: "hazard", x: 1840, y: 1160, w: 40, h: 40, look: "water" },
    { t: "solid", x: 1840, y: 760, w: 760, h: 240 },
    { t: "solid", x: 1880, y: 1000, w: 720, h: 200 },
    // The door to the exit.
    { t: "mover", x: 2140, y: 560, w: 30, h: 200, dx: 0, dy: -200, when: "a", speed: 200, look: "door" },
    { t: "exit", x: 2320, y: 660, w: 160, h: 100 },
  ],
  stars: { 2: [23, 38], 3: [30, 50], 4: [33, 55] },
};
