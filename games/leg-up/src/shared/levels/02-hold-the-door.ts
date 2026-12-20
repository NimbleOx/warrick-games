import type { Cond, LevelDef, PartDef } from "../types";

// Hold the Door: plates and doors. Each plate wears a colour and a glyph, and so does every door it
// works. Every door is a 280 gate with open sky above: nothing in the game gets over that (a
// throw with up reaches a lip at 240), so the only way through is a plate.
//
// The beats (ground at y 700):
//   1. Plate a, behind the start, opens door 0; so does plate b, just past it. One stands on a
//      while the others go through; one of them stands on b, holding it for the one who held a.
//   2. Plate c needs all of you (its pips show how many) and latches: once everyone has stood on
//      it, door 1 stays open.
//   3. Two doors in a row, each with its own plate: e (door 2) and g (door 3), and past both,
//      plate h, which opens both and needs all but one of you. One stands on e while the rest go
//      into the room between the doors, then moves to g while they go on, out of the room, onto
//      h; h holds both doors for the one left.
//
// For 2 (A the first, B the second): A holds a; B goes through and holds b; A comes through.
//   Both on c. A holds e, B goes into the room; A holds g, B goes on and stands on h; A comes.
// For 3: A holds a, B and C go through, B holds b, A comes; all three on c (it needs 3). A holds
//   e and then g for B and C, who stand on h together (it needs 2), and A comes.
// For 4: the same, with c needing 4 and h needing 3: everyone stands on c, and all three who go
//   ahead are needed on h for the last one.
// Nobody is left out: c needs everyone, h needs everyone but the one it lets through, and that
// one is the one who held e and g for the rest.
//
// Nobody can be stuck: behind door 0, b lets you through from the far side and a from the near.
// Door 1 stays open once c has latched. In beat 3, whoever is on the near side can let the room
// out either way (e back, g on), and h, once enough stand on it, opens both doors. A door that
// shuts on someone squashes them back to the last flag, which is always before it. The lazy
// tries fail: one character can't hold e and g at once (they're 60 apart), and with both held,
// nobody is left to go through; h with too few on it does nothing.
//
// Solo: the same as for 2, one character at a time: each stands where it is while the other moves.
/** A door: a 280 gate standing on the ground at `x`, sliding up 240 while `when` holds. */
const door = (x: number, when: Cond): PartDef => ({
  t: "mover",
  x,
  y: 420,
  w: 28,
  h: 280,
  dx: 0,
  dy: -240,
  when,
  speed: 300,
  look: "door",
});

export const holdTheDoor: LevelDef = {
  id: "hold-the-door",
  name: "Hold the Door",
  idea: "Stand on a plate to hold a door for your friends.",
  w: 2400,
  h: 800,
  spawn: { x: 260, y: 700 },
  parts: [
    { t: "solid", x: 0, y: 700, w: 2400, h: 100 },
    { t: "solid", x: 0, y: 0, w: 40, h: 700, look: "stone" },
    { t: "solid", x: 2360, y: 0, w: 40, h: 700, look: "stone" },
    // Beat 1.
    { t: "plate", id: "a", x: 60, y: 700, w: 80 },
    door(560, { any: ["a", "b"] }),
    { t: "plate", id: "b", x: 640, y: 700, w: 80 },
    { t: "checkpoint", x: 820, y: 700 },
    // Beat 2: needs everyone, and stays down once pressed.
    { t: "plate", id: "c", x: 920, y: 700, w: 160, need: 2, latch: true, counts: [2] },
    { t: "plate", id: "c", x: 920, y: 700, w: 160, need: 3, latch: true, counts: [3] },
    { t: "plate", id: "c", x: 920, y: 700, w: 160, need: 4, latch: true, counts: [4] },
    door(1160, "c"),
    { t: "checkpoint", x: 1240, y: 700 },
    // Beat 3.
    { t: "plate", id: "g", x: 1300, y: 700, w: 60 },
    { t: "plate", id: "e", x: 1420, y: 700, w: 60 },
    door(1640, { any: ["e", "h"] }),
    door(1860, { any: ["g", "h"] }),
    { t: "plate", id: "h", x: 1940, y: 700, w: 140, counts: [2] },
    { t: "plate", id: "h", x: 1940, y: 700, w: 140, need: 2, counts: [3] },
    { t: "plate", id: "h", x: 1940, y: 700, w: 140, need: 3, counts: [4] },
    { t: "exit", x: 2140, y: 600, w: 200, h: 100 },
    { t: "sign", x: 160, y: 480, text: "Stand on a plate\nto open its door" },
    { t: "sign", x: 720, y: 480, text: "Now hold it open\nfrom this side" },
    { t: "sign", x: 1000, y: 480, text: "This one needs\nall of you" },
    { t: "sign", x: 1420, y: 470, text: "Each plate opens\nthe door that\nmatches it" },
    { t: "sign", x: 2010, y: 480, text: "Wait here for\nthe last one" },
  ],
  stars: { 2: [26, 44], 3: [26, 44], 4: [27, 45] },
};
