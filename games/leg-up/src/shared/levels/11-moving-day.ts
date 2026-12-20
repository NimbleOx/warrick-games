import type { LevelDef } from "../types";

// Moving Day: a crate, a lift and a plank, in one small machine.
//
// The ground floor has a plate (L) on the left, a crate, and a lift that rises 320 to a loft
// while L is held. On the loft a plate (W) opens a door that's too tall to climb; past it the
// loft drops (one way) to the far ground and the exit. Under the loft a low tunnel crosses a pit
// (160 wide, roof 80 over the floor, so nobody can jump or be thrown over it): the way across
// for whoever stayed below is the plank, pushed out over the pit from this side and caught by
// someone on the far side.
//
// The solution (the rider is the highest slot, the holders the rest):
// - The rider carries the crate onto the lift; the holders stand on L, and the lift takes the
//   rider and the crate up to the loft.
// - The rider throws the crate up onto W's shelf (160 up, with a lip at its back to stop it), and
//   the door opens. The rider goes through, drops to the far ground and into the tunnel, to the
//   far side of the pit.
// - The holders step off L (the lift comes down), and the last holder pushes the plank into the
//   tunnel until its end is over the pit; the rider grips that end and lifts it, the pusher lets
//   go, and the rider drags it until it lies across. Everyone below walks over, and all go home.
// By count: for 2, 0 holds L alone, then pushes the plank; for 3, 0 and 1 hold L (need 2) and 1
//   pushes; for 4, 0, 1 and 2 hold L (need 3) and 2 pushes.
// Why nobody can be left out: L needs every holder; the crate can't stand in for one, since it's
//   needed on W, the only crate there is. (It can, with a person on W instead: crate on L, two
//   ride up, one climbs the other's head onto the shelf and stands on W while the other goes
//   through, then comes back down off the loft's left end and goes the plank way. That still
//   takes everyone.) Nobody gets up the loft (320) without the lift, over the door (260) at all,
//   or over the pit (160, under a roof 80 over the floor) without the plank; and the plank needs
//   someone on each side.
//
// Nobody gets stuck: the loft's left end drops back to the ground (over the lift), so a rider
// who went up without the crate comes back down; the crate or plank fallen in the pit comes back
// where it started (and the crate thrown short falls to the loft or the ground, where it's picked
// up again); a rider who falls in the pit is back on the far side (checkpoint 2), a holder at the
// tunnel's mouth (checkpoint 1). The lift sits in the ground, so there's no hole when it's up.
// Once the rider is past the door, nothing needs the crate any more, and the far side can always
// walk back over the plank, or down the tunnel to fetch it again.
export const movingDay: LevelDef = {
  id: "moving-day",
  name: "Moving Day",
  idea: "Crates, planks and lifts, all at once.",
  w: 2400,
  h: 1000,
  spawn: { x: 320, y: 900 },
  parts: [
    // The ground: one floor to the pit, the far floor after it, and walls at both ends.
    { t: "solid", x: 0, y: 900, w: 1300, h: 100 },
    { t: "solid", x: 1460, y: 900, w: 940, h: 100 },
    { t: "solid", x: 0, y: 0, w: 20, h: 900, look: "stone" },
    { t: "solid", x: 2380, y: 0, w: 20, h: 900, look: "stone" },
    // The loft (320 up) and the tunnel's roof under its far half (80 over the floor).
    { t: "solid", x: 720, y: 580, w: 980, h: 40, look: "wood" },
    { t: "solid", x: 1100, y: 620, w: 600, h: 200, look: "stone" },

    // L holds the lift up: everyone but the rider stands on it.
    { t: "plate", id: "L", x: 80, y: 900, w: 160, need: 1, counts: [2] },
    { t: "plate", id: "L", x: 80, y: 900, w: 160, need: 2, counts: [3] },
    { t: "plate", id: "L", x: 80, y: 900, w: 160, need: 3, counts: [4] },
    { t: "box", id: "crate", x: 440, y: 860, w: 40, h: 40 },
    { t: "mover", x: 560, y: 900, w: 160, h: 40, dx: 0, dy: -320, when: "L", speed: 160, look: "lift" },

    // On the loft: W is on a shelf 160 up, with a lip at its back; the crate thrown up onto it
    // opens the door.
    { t: "solid", x: 1400, y: 420, w: 100, h: 40, look: "wood" },
    { t: "solid", x: 1480, y: 360, w: 20, h: 60, look: "wood" },
    { t: "plate", id: "W", x: 1400, y: 420, w: 80 },
    { t: "mover", x: 1540, y: 320, w: 24, h: 260, dx: 0, dy: -240, when: "W", speed: 200, look: "door" },

    // The plank, under the loft, and the pit in the tunnel.
    { t: "box", id: "plank", x: 800, y: 884, w: 240, h: 16 },
    { t: "checkpoint", x: 1180, y: 900 },
    { t: "checkpoint", x: 1780, y: 900 },

    { t: "exit", x: 2100, y: 760, w: 200, h: 140 },

    { t: "sign", x: 160, y: 780, text: "Hold the lift" },
    { t: "sign", x: 620, y: 470, text: "The crate goes up" },
    { t: "sign", x: 960, y: 760, text: "Too low to jump" },
  ],
  stars: { 2: [29, 48], 3: [33, 55], 4: [38, 63] },
};
