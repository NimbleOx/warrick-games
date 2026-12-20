import type { LevelDef } from "../types";

// Leg Up: the game's name. A wall too high for one, climbed by standing on a friend's head, and
// the friend below helped up by a hand from the top. Then a plate up on a shelf just as high, that
// opens the door on.
//
// The numbers (ground at y 800, the upper floor at 650): the wall and the shelf are both 150 high.
// Alone a jump and a catch reach a lip at 128, so neither can be climbed alone; standing on a
// friend's head reaches 172 and catching a friend's offered hand 176, so both are well in reach
// with help. The shelf floats: there's 50 under it, so anyone can walk beneath it to the door.
// The door is a 280 gate (nothing gets over it) and opens while the shelf's plate or plate f, past
// the door, is down.
//
// The beats:
//   1. The wall. One stands against it; another stands on their head and catches the lip. At the
//      top they stand at the edge facing down, holding GRAB: that's a hand. Everyone else, from the
//      foot of the wall, jumps and holds GRAB to catch it, and climbs.
//   2. The shelf. Its plate needs all but one of you: one stands beneath its edge as a step, and
//      the rest climb it from their head, one after another. The one left below walks under the
//      shelf, through the door, and stands on f, which holds the door for the rest, who drop off
//      the shelf and walk through.
//
// For 2: A is the step at the wall; B stands on A's head, climbs, and gives A a hand. At the shelf
//   A is the step again, B climbs onto the shelf (its plate needs 1), A goes through and holds f,
//   B drops down and follows.
// For 3: at the wall, the first up on the step's head gives both the others a hand. The shelf's
//   plate needs 2: two climb it from the step's head, and the step goes through and holds f.
// For 4: the same, with two pulled up the wall by the hand and three on the shelf's plate.
// Nobody can be left out: at the wall, the first up needs a head and everyone after needs the
// hand; at the shelf the plate needs everyone but the step, and the step is the only one left to
// go through and hold f for the rest.
//
// The shelf's 50 gap is tight on purpose: someone standing on a head beside it meets its side,
// as at a wall. (Jumping at it from the floor can slip you under it, which only costs a walk back:
// when a character's head is within the physics' up-bias (17) of a low ceiling's corner, it's
// pushed down under it rather than stopped by its side. So nobody needs a hand from the shelf.)
//
// Nobody can be stuck: everyone is on the upper floor before the door can open (the shelf's plate
// needs all but one, and the last one at the foot of the wall can't get up without a hand), so
// nobody can be shut away from the others behind the door; if someone falls back off the wall or
// the shelf, the others can come back to the edge and help again. Once through, f opens the door
// from the far side. A door that shuts on someone squashes them back to the flag before it.
// Tried: one alone can't climb the wall or the shelf (150 against 128); the door can't be passed
// without a plate; with fewer than enough on the shelf the plate stays up (its pips show it).
//
// Solo: the layout for 2, one character at a time; the one left standing keeps its grab, so it
// keeps offering its hand while the player climbs with the other.
export const legUp: LevelDef = {
  id: "leg-up",
  name: "Leg Up",
  idea: "Stand on a friend, then lend them a hand.",
  w: 2200,
  h: 900,
  spawn: { x: 220, y: 800 },
  parts: [
    { t: "solid", x: 0, y: 800, w: 600, h: 100 },
    { t: "solid", x: 0, y: 0, w: 40, h: 800, look: "stone" },
    // Beat 1: the wall, 150 high, and the upper floor.
    { t: "solid", x: 600, y: 650, w: 1600, h: 250 },
    { t: "checkpoint", x: 780, y: 650 },
    // Beat 2: the shelf, 150 over the upper floor, with 50 under it; its plate needs all but one.
    { t: "solid", x: 1000, y: 500, w: 160, h: 100, look: "wood" },
    { t: "plate", id: "a", x: 1000, y: 500, w: 160, counts: [2] },
    { t: "plate", id: "a", x: 1000, y: 500, w: 160, need: 2, counts: [3] },
    { t: "plate", id: "a", x: 1000, y: 500, w: 160, need: 3, counts: [4] },
    { t: "mover", x: 1400, y: 370, w: 28, h: 280, dx: 0, dy: -240, when: { any: ["a", "f"] }, speed: 300, look: "door" },
    { t: "checkpoint", x: 1540, y: 650 },
    { t: "plate", id: "f", x: 1660, y: 650, w: 80 },
    { t: "exit", x: 1900, y: 550, w: 220, h: 100 },
    { t: "solid", x: 2160, y: 0, w: 40, h: 650, look: "stone" },
    { t: "sign", x: 400, y: 620, text: "Too high?\nStand on a friend's head!" },
    { t: "sign", x: 800, y: 500, text: "Stand at the edge\nand hold GRAB\nto lend a hand" },
    { t: "sign", x: 1080, y: 380, text: "Up here opens the door" },
    { t: "sign", x: 1700, y: 520, text: "Hold it for them" },
  ],
  stars: { 2: [20, 34], 3: [25, 42], 4: [30, 50] },
};
