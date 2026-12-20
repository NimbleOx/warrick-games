import type { LevelDef } from "../types";

// Roped In: the first level with a rope. Everyone is tied in a chain (0–1, 1–2, 2–3), 280 apart at
// most, so nobody gets far alone; then the rope turns out to be useful: whoever is up top can pull
// the others up, and can lower one into a drop and pull them back out.
//
// Beat 1, "One up, then pull" (the step, 144 high: over a lone jump and catch, 128, but within a
// leg-up, 172). The one in front climbs onto the next one's head and up the step. Then they walk
// on, and the rope hauls the one below up the face after them; the hauled one walks on too, and
// together they haul the next. Nobody can get up alone, and the one at the top can't go on
// without the others: the rope stops them 280 on.
//
// Beat 2, "One holds, one drops" (the drop, past the checkpoint). A chasm 280 wide (no jump, and
// tied, nobody can be across before the others: the rope is 280 centre to centre, and the two
// edges are 308 apart for two characters standing on them) with a bridge tucked into the far
// side. The bridge stops 40 short of the near edge, a hop, so that the near face stays clear for
// hauling the others up it. On a ledge 210 down the near face (out of reach from above: a hand
// reaches 176) is a plate that, once pressed, keeps the bridge out (it latches). One stands near the edge
// and holds; the others drop onto the ledge and press the plate; then the one up top walks back
// and hauls them up one at a time, each helping haul the next. Then everyone crosses the bridge.
//
// For 2: the one in front (1) climbs on 0's head, up, and hauls 0. At the drop, 1 drops to the
//   plate while 0 holds; 0 walks back and hauls 1 up.
// For 3: 2 climbs on 1's head and hauls 1; 1 and 2 haul 0. At the drop the plate needs two: 2
//   drops (1 holds), then 1 drops (0 holds); 0 hauls 1, then 0 and 1 haul 2.
// For 4: the same down the chain: 3 climbs on 2, then hauls 2, then 1, then 0, each hauled one
//   helping. The plate needs three: 3, 2 and 1 drop in turn, each held by the one behind; 0 is
//   the last up top, and hauls 1 up, then 0 and 1 haul 2, then all three haul 3.
// Nobody is left out: at the step everyone but the climber is hauled and then hauls; at the drop
//   every one but the holder must be on the plate, and the holder is the only one who can pull
//   them out.
//
// Nobody gets stuck: a team that all drops onto the ledge walks off it into the water and is back
// at the checkpoint (the plate stays down once pressed). The water under the drop resets anyone
// who misses the ledge, with everyone tied to them.
export const ropedIn: LevelDef = {
  id: "roped-in",
  name: "Roped In",
  idea: "Tied together: pull each other up, lower each other down.",
  w: 2400,
  h: 1000,
  spawn: { x: 240, y: 640 },
  parts: [
    { t: "rope", len: 280 },
    // The ends of the world.
    { t: "solid", x: 0, y: 0, w: 40, h: 640, look: "stone" },
    { t: "solid", x: 2360, y: 0, w: 40, h: 496, look: "stone" },
    // The start, and the step up (144).
    { t: "solid", x: 0, y: 640, w: 900, h: 360 },
    { t: "sign", x: 460, y: 500, text: "Tied together!" },
    { t: "sign", x: 770, y: 440, text: "One up, then pull" },
    { t: "solid", x: 900, y: 496, w: 700, h: 504 },
    { t: "checkpoint", x: 1120, y: 496 },
    // The drop: a chasm over water, with the plate's ledge on the near face.
    { t: "sign", x: 1420, y: 380, text: "One holds, one drops" },
    { t: "solid", x: 1600, y: 706, w: 80, h: 40, look: "wood", counts: [2] },
    { t: "solid", x: 1600, y: 706, w: 120, h: 40, look: "wood", counts: [3] },
    { t: "solid", x: 1600, y: 706, w: 160, h: 40, look: "wood", counts: [4] },
    { t: "plate", id: "a", x: 1608, y: 706, w: 64, latch: true, counts: [2] },
    { t: "plate", id: "a", x: 1608, y: 706, w: 104, need: 2, latch: true, counts: [3] },
    { t: "plate", id: "a", x: 1608, y: 706, w: 144, need: 3, latch: true, counts: [4] },
    { t: "hazard", x: 1600, y: 930, w: 280, h: 70, look: "water" },
    // The far side, and the bridge that slides out of it.
    { t: "solid", x: 1880, y: 496, w: 520, h: 504 },
    { t: "mover", x: 1880, y: 496, w: 240, h: 24, dx: -240, dy: 0, when: "a", speed: 200, look: "bridge" },
    { t: "exit", x: 2160, y: 396, w: 160, h: 100 },
  ],
  stars: { 2: [20, 34], 3: [25, 42], 4: [30, 50] },
};
