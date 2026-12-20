import { describe, expect, it } from "vitest";
import { IN_DOWN, IN_GRAB, IN_JUMP, IN_LEFT, IN_RIGHT } from "../src/shared/constants";
import {
  carriesPlank,
  clearsGap,
  clearsStep,
  holdsDangling,
  moves,
  reachesLedge,
  reachesLedgeByHand,
  reachesLedgeFromCrate,
  reachesLedgeFromTeammate,
  thrown,
} from "./reach";
import { EV_BACK, EV_BOX_BACK, EV_DONE, EV_JUMP, EV_OUT, newWorld, packState, stepWorld, unpackState } from "../src/shared/sim";
import type { PartDef, World } from "../src/shared/types";
import { H_BOX, H_HANG, H_LEDGE, H_NONE } from "../src/shared/types";
import { FLOOR_Y, face, floor, grab, gym, hold, idle, jump, play, put, runTo, seq, until, type Prog } from "./gym";

/** A scene: a world, each character's program, and what must be true at the end. */
interface Scene {
  w: World;
  progs: (Prog | null)[];
  max: number;
  until?: (w: World) => boolean;
}
interface Case {
  name: string;
  make: () => Scene;
  check: (w: World, events: number[][]) => void;
}

const feet = (w: World, slot: number) => w.chars[slot].y + w.chars[slot].hh;
const standing = (w: World, slot: number) => w.chars[slot].air === 0;

const CASES: Case[] = [];
const mechanic = (name: string, make: () => Scene, check: (w: World, events: number[][]) => void) =>
  CASES.push({ name, make, check });
const has = (events: number[][], ev: number[]) => events.some((e) => ev.every((n, i) => e[i] === n));

// ---------------------------------------------------------------------------------------------
// Carrying.

mechanic(
  "a crate is lifted overhead and carried, and set down in front with down held",
  () => {
    const w = gym([floor(), { t: "box", x: 340, y: 560, w: 40, h: 40 }], [[322, FLOOR_Y]]);
    const p = seq(
      grab(30),
      until(w, () => w.chars[0].hk === H_BOX, IN_GRAB, 5, "the crate in hand"),
      runTo(w, 0, 700, IN_GRAB),
      idle(1, IN_DOWN),
      idle(30, IN_DOWN),
    );
    return { w, progs: [p, null], max: 400 };
  },
  (w) => {
    const c = w.chars[0];
    const b = w.boxes[0];
    expect(c.hk).toBe(H_NONE);
    expect(b.x - c.x).toBeGreaterThan(25);
    expect(b.x - c.x).toBeLessThan(50);
    expect(Math.abs(b.y + 20 - FLOOR_Y)).toBeLessThan(1);
  },
);

mechanic(
  "a teammate is lifted, carried and tossed across a gap wider than a running jump",
  () => {
    const w = gym(
      [floor(0, 1000), floor(1240, 1760)],
      [
        [930, FLOOR_Y],
        [972, FLOOR_Y],
      ],
    );
    const a = seq(face(1), grab(40), runTo(w, 0, 984, IN_GRAB), idle(1), idle(120));
    const b = seq(
      until(w, () => w.chars[1].by === 0, 0, 60, "being carried"),
      idle(200, IN_RIGHT),
    );
    return { w, progs: [a, b], max: 400 };
  },
  (w) => {
    expect(w.chars[1].x).toBeGreaterThan(1260);
    expect(standing(w, 1)).toBe(true);
    expect(Math.abs(feet(w, 1) - FLOOR_Y)).toBeLessThan(1);
  },
);

mechanic(
  "a carried teammate hops off with jump, and can hold a crate of their own",
  () => {
    const w = gym(
      [floor(), { t: "box", x: 520, y: 560, w: 40, h: 40 }],
      [
        [460, FLOOR_Y],
        [502, FLOOR_Y],
      ],
    );
    // B lifts the crate, then A lifts B (crate and all), then B hops off, still holding it.
    const b = seq(face(1), grab(200), idle(20, IN_GRAB | IN_JUMP | IN_RIGHT), idle(100, IN_GRAB));
    const a = seq(idle(40), face(1), grab(60), idle(150, IN_GRAB));
    return { w, progs: [a, b], max: 300 };
  },
  (w) => {
    expect(w.chars[1].by).toBe(-1);
    expect(w.chars[1].hk).toBe(H_BOX);
    expect(standing(w, 1)).toBe(true);
    expect(Math.abs(feet(w, 1) - FLOOR_Y)).toBeLessThan(1);
    expect(w.chars[1].x - w.chars[0].x).toBeGreaterThan(28);
    expect(w.chars[0].hk).toBe(H_NONE);
  },
);

mechanic(
  "two grip a 200 plank by its ends, carry it, set it across a 140 gap, and both walk across it",
  () => {
    const w = gym(
      [floor(0, 1000), floor(1140, 1860), { t: "box", x: 400, y: 584, w: 200, h: 16 }],
      [
        [382, FLOOR_Y],
        [618, FLOOR_Y],
      ],
    );
    const A = w.chars[0];
    const B = w.chars[1];
    const plank = w.boxes[0];
    const G = IN_GRAB;
    const across = () => B.air === 0 && B.x > 1150;
    const a = seq(
      face(1),
      grab(10),
      until(w, () => B.x >= 930, IN_RIGHT | G, 300, "carried to the gap"),
      until(w, across, G, 300, "B across"),
      until(w, () => plank.x + 100 >= 1128, IN_RIGHT | G, 300, "the plank's end out over the gap"),
      until(w, () => B.hk === H_BOX, G, 300, "B's grip on the far end"),
      idle(12, G),
      until(w, () => plank.x >= 1070, IN_RIGHT | G, 300, "the plank across"),
      idle(20),
      until(w, () => B.x > 1320, 0, 200, "B out of the way"),
      runTo(w, 0, 1250),
      runTo(w, 0, 800),
    );
    const b = seq(
      face(-1),
      grab(10),
      until(w, () => B.x >= 930, IN_RIGHT | G, 300, "carried to the gap"),
      idle(20, G),
      idle(1),
      until(w, () => B.x >= 990, IN_RIGHT, 100, "B at the edge"),
      jump(14, IN_RIGHT),
      until(w, across, IN_RIGHT, 100, "B over"),
      runTo(w, 1, 1160),
      face(-1),
      until(w, () => plank.x + 100 >= 1126, 0, 300, "the plank's end in reach"),
      grab(12),
      until(w, () => plank.x >= 1070, IN_RIGHT | G, 300, "the plank across"),
      idle(20),
      runTo(w, 1, 1330),
      until(w, () => A.x > 1240, 0, 300, "A across"),
      runTo(w, 1, 860),
    );
    return { w, progs: [a, b], max: 2000 };
  },
  (w) => {
    const plank = w.boxes[0];
    expect(plank.x - 100).toBeLessThan(1000);
    expect(plank.x + 100).toBeGreaterThan(1140);
    expect(Math.abs(plank.y + 8 - FLOOR_Y)).toBeLessThan(1);
    expect(Math.abs(plank.a)).toBeLessThan(0.02);
    expect(w.chars[0].x).toBeLessThan(810);
    expect(w.chars[1].x).toBeLessThan(870);
    expect(Math.abs(feet(w, 0) - FLOOR_Y)).toBeLessThan(1);
    expect(Math.abs(feet(w, 1) - FLOOR_Y)).toBeLessThan(1);
  },
);

// ---------------------------------------------------------------------------------------------
// Climbing.

mechanic(
  "B stands on A's head to reach a ledge neither reaches alone; then B offers a hand from its edge and A climbs up",
  () => {
    const top = FLOOR_Y - 166;
    const w = gym(
      [floor(), { t: "solid", x: 500, y: top, w: 500, h: FLOOR_Y - top }],
      [
        [484, FLOOR_Y],
        [400, FLOOR_Y],
      ],
    );
    const A = w.chars[0];
    const B = w.chars[1];
    const offering = () =>
      B.hk === H_NONE && B.air === 0 && Math.abs(feet(w, 1) - top) < 1 && B.x < 522 && (B.bits & IN_GRAB) !== 0;
    const b = seq(
      until(w, () => B.x >= 440, IN_RIGHT),
      jump(14, IN_RIGHT),
      until(w, () => B.air === 0 && B.on === 0, IN_RIGHT, 90, "B on A's head"),
      idle(4, IN_RIGHT),
      jump(14, IN_RIGHT | IN_GRAB),
      until(w, () => B.hk === H_LEDGE, IN_RIGHT | IN_GRAB, 60, "B on the lip"),
      idle(6, IN_GRAB),
      idle(1, IN_GRAB | IN_JUMP),
      idle(30, IN_RIGHT),
      runTo(w, 1, 516),
      until(w, () => A.hk === H_NONE && A.air === 0 && feet(w, 0) < top + 1, IN_GRAB, 400, "A up"),
    );
    const a = seq(
      until(w, offering, 0, 600, "B offering a hand"),
      idle(4),
      jump(14, IN_RIGHT | IN_GRAB),
      until(w, () => A.hk === H_HANG, IN_RIGHT | IN_GRAB, 60, "A hanging from B"),
      idle(10, IN_GRAB),
      idle(1, IN_GRAB | IN_JUMP),
      idle(40, IN_RIGHT),
      runTo(w, 0, 640),
    );
    return { w, progs: [a, b], max: 900 };
  },
  (w) => {
    const top = FLOOR_Y - 166;
    expect(Math.abs(feet(w, 0) - top)).toBeLessThan(1);
    expect(Math.abs(feet(w, 1) - top)).toBeLessThan(1);
    expect(w.chars[0].x).toBeGreaterThan(600);
  },
);

// ---------------------------------------------------------------------------------------------
// Plates, movers, seesaws.

const door = (when: string): PartDef => ({ t: "mover", x: 900, y: 400, w: 20, h: 200, dx: 0, dy: -200, when, speed: 240 });

mechanic(
  "a crate carried to a plate and set down holds a door open",
  () => {
    const w = gym(
      [floor(), { t: "box", x: 340, y: 560, w: 40, h: 40 }, { t: "plate", id: "p", x: 600, y: FLOOR_Y, w: 60 }, door("p")],
      [[322, FLOOR_Y]],
    );
    const a = seq(
      grab(20),
      runTo(w, 0, 594, IN_GRAB),
      idle(1, IN_DOWN),
      idle(20, IN_DOWN),
      runTo(w, 0, 520),
      until(w, () => w.chars[0].x > 560, IN_RIGHT),
      jump(16, IN_RIGHT),
      runTo(w, 0, 1000),
    );
    return { w, progs: [a, null], max: 600 };
  },
  (w) => {
    expect(w.plates[0].on).toBe(true);
    expect(w.plates[0].load).toBe(1);
    expect(w.movers[0].p).toBe(1);
    expect(w.chars[0].x).toBeGreaterThan(990);
  },
);

mechanic(
  "a need-2 plate is held by one character carrying a crate",
  () => {
    const w = gym(
      [
        floor(),
        { t: "box", x: 340, y: 560, w: 40, h: 40 },
        { t: "plate", id: "p", x: 600, y: FLOOR_Y, w: 60, need: 2 },
        door("p"),
      ],
      [[322, FLOOR_Y]],
    );
    return { w, progs: [seq(grab(20), runTo(w, 0, 630, IN_GRAB), idle(200, IN_GRAB)), null], max: 300 };
  },
  (w) => {
    expect(w.chars[0].hk).toBe(H_BOX);
    expect(w.plates[0].load).toBe(2);
    expect(w.plates[0].on).toBe(true);
    expect(w.movers[0].p).toBe(1);
  },
);

mechanic(
  "a lift carries a character up and back down",
  () => {
    const w = gym(
      [
        floor(),
        { t: "plate", id: "p", x: 300, y: FLOOR_Y, w: 60 },
        { t: "mover", x: 600, y: 580, w: 100, h: 20, dx: 0, dy: -200, when: "p", look: "lift" },
      ],
      [
        [650, 580],
        [200, FLOOR_Y],
      ],
    );
    let worstAir = 0;
    const a = (function* () {
      for (let t = 0; t < 400; t++) {
        if (t > 5) worstAir = Math.max(worstAir, w.chars[0].air);
        yield 0;
      }
    })();
    const b = seq(
      runTo(w, 1, 330),
      until(w, () => w.movers[0].p === 1, 0, 300, "the lift up"),
      idle(20),
      runTo(w, 1, 200),
    );
    lift = () => worstAir;
    return { w, progs: [a, b], max: 400, until: (w) => w.movers[0].p === 0 && w.chars[1].x < 210 && w.tick > 300 };
  },
  (w) => {
    expect(lift()).toBe(0);
    expect(Math.abs(feet(w, 0) - 580)).toBeLessThan(1);
    expect(Math.abs(w.chars[0].x - 650)).toBeLessThan(1);
  },
);
let lift = () => 0;

const seesaw: PartDef = { t: "seesaw", x: 500, y: 556, w: 240, h: 16, tilt: 10 };

mechanic(
  "a seesaw tips under one character, and raises them when another lands on the far end",
  () => {
    const w = gym(
      [floor(), seesaw],
      [
        [560, 556],
        [820, FLOOR_Y],
      ],
    );
    const b = seq(
      idle(60),
      until(w, () => w.chars[1].x < 790, IN_LEFT),
      jump(16, IN_LEFT),
      runTo(w, 1, 722),
      idle(60),
    );
    return { w, progs: [null, b], max: 400 };
  },
  (w) => {
    const plank = w.boxes[0];
    expect(Math.abs(plank.a - (10 * Math.PI) / 180)).toBeLessThan(0.01);
    // A, 60 left of the middle, is now about 60 × sin 10° over the middle's height.
    expect(feet(w, 0)).toBeLessThan(556 - 8);
    expect(standing(w, 0)).toBe(true);
  },
);

mechanic(
  "a seesaw raises a character when a heavy crate falls on the far end",
  () => {
    const w = gym([floor(), seesaw, { t: "box", x: 690, y: 300, w: 40, h: 40, mass: 2 }], [[560, 556]]);
    return { w, progs: [null, null], max: 240 };
  },
  (w) => {
    expect(Math.abs(w.boxes[0].a - (10 * Math.PI) / 180)).toBeLessThan(0.01);
    expect(feet(w, 0)).toBeLessThan(556 - 8);
  },
);

// ---------------------------------------------------------------------------------------------
// Ropes, checkpoints, going back.

mechanic(
  "a roped character dangles below a ledge from one who stands firm, swings, and is hauled up",
  () => {
    const w = gym(
      [
        { t: "solid", x: 0, y: 400, w: 800, h: 600 },
        { t: "rope", len: 160 },
      ],
      [
        [770, 400],
        [830, 556],
      ],
    );
    const A = w.chars[0];
    const B = w.chars[1];
    let swing = [1e9, -1e9];
    const b = seq(
      idle(60),
      (function* () {
        for (let t = 0; t < 120; t++) {
          if (t === 0) {
            expect(B.air).toBeGreaterThan(0);
            expect(B.y).toBeGreaterThan(430);
            expect(Math.abs(A.x - 770)).toBeLessThan(12);
          }
          swing = [Math.min(swing[0], B.x), Math.max(swing[1], B.x)];
          yield t < 40 ? IN_RIGHT : t < 80 ? IN_LEFT : 0;
        }
        expect(swing[1] - swing[0]).toBeGreaterThan(30);
      })(),
    );
    const a = seq(idle(220), runTo(w, 0, 420));
    return { w, progs: [a, b], max: 700, until: (w) => w.chars[1].air === 0 && w.tick > 400 };
  },
  (w) => {
    expect(Math.abs(feet(w, 1) - 400)).toBeLessThan(1);
    expect(w.chars[1].x).toBeLessThan(800);
    expect(w.chars[1].dead).toBe(0);
  },
);

mechanic(
  "a tied pair shares checkpoints and goes back together",
  () => {
    const w = gym(
      [floor(), { t: "rope", len: 100 }, { t: "checkpoint", x: 500, y: FLOOR_Y }, { t: "hazard", x: 900, y: 590, w: 60, h: 10 }],
      [
        [200, FLOOR_Y],
        [150, FLOOR_Y],
      ],
    );
    const a = seq(
      runTo(w, 0, 520),
      until(w, () => w.chars[1].cp === 1, 0, 100, "B's checkpoint"),
      runTo(w, 0, 930),
    );
    const b = seq(
      runTo(w, 1, 470),
      until(w, () => w.chars[0].x > 600, 0, 200, "A on"),
      runTo(w, 1, 850),
    );
    return { w, progs: [a, b], max: 600, until: (w) => w.chars[0].dead > 0 };
  },
  (w, events) => {
    expect(has(events, [EV_OUT, 0, 1])).toBe(true);
    expect(has(events, [EV_OUT, 1, 3])).toBe(true);
    expect(w.chars[1].dead).toBeGreaterThan(0);
    hold(w, 60, [0, 0]);
    expect(w.chars[0].dead + w.chars[1].dead).toBe(0);
    expect(w.chars[0].cp).toBe(1);
    expect(w.chars[1].cp).toBe(1);
    expect(Math.abs(w.chars[0].x - 480)).toBeLessThan(2);
    expect(Math.abs(w.chars[1].x - 520)).toBeLessThan(2);
  },
);

mechanic(
  "a character squashed by a door goes back to their checkpoint",
  () => {
    const w = gym(
      [
        floor(),
        { t: "plate", id: "p", x: 300, y: FLOOR_Y, w: 60 },
        { t: "mover", x: 600, y: 300, w: 80, h: 100, dx: 0, dy: 200, when: "p" },
      ],
      [
        [640, FLOOR_Y],
        [100, FLOOR_Y],
      ],
    );
    return { w, progs: [null, runTo(w, 1, 330)], max: 400, until: (w) => w.chars[0].x < 200 && w.chars[0].dead === 0 };
  },
  (w, events) => {
    expect(has(events, [EV_OUT, 0, 2])).toBe(true);
    expect(has(events, [EV_BACK, 0])).toBe(true);
    expect(Math.abs(w.chars[0].x - 180)).toBeLessThan(1);
    expect(w.movers[0].p).toBe(1);
  },
);

mechanic(
  "a box that falls out comes back where the level has it",
  () => {
    const w = gym([floor(0, 400), { t: "box", x: 600, y: 500, w: 40, h: 40 }], []);
    return { w, progs: [null, null], max: 110 };
  },
  (w, events) => {
    expect(has(events, [EV_BOX_BACK, 0])).toBe(true);
    expect(w.boxes[0].dead ?? 0).toBe(0);
  },
);

mechanic(
  "everyone inside the exit finishes the level",
  () => {
    const w = gym(
      [floor()],
      [
        [300, FLOOR_Y],
        [260, FLOOR_Y],
        [220, FLOOR_Y],
      ],
      { exit: { x: 600, y: 480, w: 120, h: 120 } },
    );
    return { w, progs: [runTo(w, 0, 690), runTo(w, 1, 660), runTo(w, 2, 630)], max: 300, until: (w) => w.done !== null };
  },
  (w, events) => {
    expect(w.done).not.toBeNull();
    expect(has(events, [EV_DONE, w.done!])).toBe(true);
    expect(w.chars.every((c) => c.home)).toBe(true);
  },
);

// ---------------------------------------------------------------------------------------------
// Ledges.

mechanic(
  "a ledge's lip is caught in the air, jump climbs up, and down drops",
  () => {
    const top = FLOOR_Y - 120;
    const w = gym([floor(), { t: "solid", x: 500, y: top, w: 300, h: FLOOR_Y - top }], [[486, FLOOR_Y]]);
    const A = w.chars[0];
    const a = seq(
      jump(16, IN_RIGHT | IN_GRAB),
      until(w, () => A.hk === H_LEDGE, IN_GRAB, 40, "the lip"),
      idle(20, IN_GRAB),
      (function* () {
        // Hanging still, hands on the lip.
        expect(Math.abs(A.y - A.hh - top)).toBeLessThan(1);
        expect(Math.abs(A.x + A.hw - 500)).toBeLessThan(1);
        yield IN_GRAB | IN_DOWN;
      })(),
      until(w, () => A.air === 0, 0, 60, "the ground"),
      jump(16, IN_RIGHT | IN_GRAB),
      until(w, () => A.hk === H_LEDGE, IN_GRAB, 40, "the lip again"),
      idle(5, IN_GRAB),
      idle(1, IN_GRAB | IN_JUMP),
      idle(40, IN_RIGHT),
    );
    return { w, progs: [a, null], max: 300 };
  },
  (w) => {
    expect(Math.abs(feet(w, 0) - (FLOOR_Y - 120))).toBeLessThan(1);
    expect(w.chars[0].x).toBeGreaterThan(520);
    expect(w.chars[0].hk).toBe(H_NONE);
  },
);

// ---------------------------------------------------------------------------------------------
// Tests.

describe("the gym", () => {
  for (const c of CASES) {
    it(c.name, () => {
      const s = c.make();
      const events: number[][] = [];
      play(s.w, s.progs, s.max, s.until, events);
      c.check(s.w, events);
    });
  }
});

describe("moving", () => {
  const flat = () => gym([floor()], [[300, FLOOR_Y]]);

  it("starts and stops crisply", () => {
    const w = flat();
    hold(w, 6, [IN_RIGHT, 0]);
    expect(w.chars[0].vx).toBeGreaterThan(250);
    hold(w, 30, [IN_RIGHT, 0]);
    const x = w.chars[0].x;
    hold(w, 6, [0, 0]);
    expect(w.chars[0].vx).toBe(0);
    expect(w.chars[0].x - x).toBeLessThan(12);
    hold(w, 6, [IN_LEFT, 0]);
    expect(w.chars[0].vx).toBeLessThan(-250);
  });

  it("a held jump goes higher than a tapped one", () => {
    const height = (ticks: number) => {
      const w = flat();
      let top = FLOOR_Y;
      play(w, [jump(ticks, 0, 80), null], 90);
      // Replay, watching the top.
      const v = flat();
      play(
        v,
        [
          (function* () {
            for (const b of jump(ticks, 0, 80)) {
              top = Math.min(top, feet(v, 0));
              yield b;
            }
          })(),
          null,
        ],
        90,
      );
      return FLOOR_Y - top;
    };
    expect(height(1)).toBeLessThan(30);
    expect(height(60)).toBeGreaterThan(height(6) + 20);
  });

  it("a jump just after walking off an edge, and one pressed just before landing, still count", () => {
    // Off an edge: run off, jump 4 ticks after the feet left it.
    let w = gym([floor(0, 500), floor(640, 2360)], [[400, FLOOR_Y]]);
    let jumped = false;
    play(
      w,
      [
        (function* () {
          while (w.chars[0].air < 4) yield IN_RIGHT;
          jumped = true;
          yield* jump(14, IN_RIGHT, 40);
        })(),
        null,
      ],
      120,
    );
    expect(jumped).toBe(true);
    expect(w.chars[0].y).toBeLessThan(FLOOR_Y);
    // Pressed just before landing (the jump key down a few ticks early): it jumps again as the feet touch.
    w = flat();
    const events: number[][] = [];
    play(
      w,
      [
        (function* () {
          yield* jump(14);
          while (!(w.chars[0].vy > 0 && feet(w, 0) > FLOOR_Y - 20)) yield 0;
          expect(w.chars[0].air).toBeGreaterThan(0);
          yield* jump(10, 0, 30);
        })(),
        null,
      ],
      200,
      undefined,
      events,
    );
    expect(events.filter((e) => e[0] === EV_JUMP && e[1] === 0).length).toBe(2);
  });

  it("runs over the seams of solids laid side by side without catching", () => {
    const tiles: PartDef[] = Array.from({ length: 20 }, (_, i) => ({ t: "solid", x: i * 100, y: FLOOR_Y, w: 100, h: 400 }));
    const w = gym(tiles, [[150, FLOOR_Y]]);
    let slowest = 1e9;
    let lowest = 0;
    play(
      w,
      [
        (function* () {
          for (let t = 0; t < 200; t++) {
            if (t > 10) {
              slowest = Math.min(slowest, w.chars[0].vx);
              lowest = Math.max(lowest, Math.abs(feet(w, 0) - FLOOR_Y));
            }
            yield IN_RIGHT;
          }
        })(),
        null,
      ],
      200,
    );
    expect(slowest).toBeGreaterThan(259);
    expect(lowest).toBeLessThan(0.5);
  });

  it("walks up a 35° slope and stands still on it", () => {
    const rad = (35 * Math.PI) / 180;
    const L = 600;
    const H = 40;
    const cx = 600 + (L / 2) * Math.cos(rad) + (H / 2) * Math.sin(rad);
    const cy = FLOOR_Y - (L / 2) * Math.sin(rad) + (H / 2) * Math.cos(rad);
    const w = gym([floor(), { t: "solid", x: cx - L / 2, y: cy - H / 2, w: L, h: H, a: -35 }], [[500, FLOOR_Y]]);
    hold(w, 100, [IN_RIGHT, 0]);
    expect(FLOOR_Y - feet(w, 0)).toBeGreaterThan(150);
    const x = w.chars[0].x;
    const y = w.chars[0].y;
    hold(w, 20, [0, 0]);
    const x2 = w.chars[0].x;
    hold(w, 120, [0, 0]);
    expect(Math.abs(w.chars[0].x - x2)).toBeLessThan(0.5);
    expect(w.chars[0].y).toBeLessThan(y + 10);
    void x;
  });

  it("doesn't stick to a wall it's pushed against in the air", () => {
    const w = gym([floor(), { t: "solid", x: 500, y: 100, w: 100, h: 500 }], [[440, FLOOR_Y]]);
    let rising = 0;
    play(
      w,
      [
        (function* () {
          yield* jump(30, IN_RIGHT);
          for (let t = 0; t < 30; t++) {
            if (w.chars[0].vy < 0) rising++;
            yield IN_RIGHT;
          }
        })(),
        null,
      ],
      70,
    );
    expect(rising).toBe(0);
    expect(standing(w, 0)).toBe(true);
  });

  it("stands still on a teammate's head, and pushes a standing teammate", () => {
    const w = gym(
      [floor()],
      [
        [500, FLOOR_Y],
        [500, FLOOR_Y - 44],
      ],
    );
    hold(w, 20, [0, 0]);
    const y = w.chars[1].y;
    let moved = 0;
    for (let t = 0; t < 300; t++) {
      hold(w, 1, [0, 0]);
      moved = Math.max(moved, Math.abs(w.chars[1].y - y), Math.abs(w.chars[1].x - 500));
    }
    expect(moved).toBeLessThan(0.01);
    expect(w.chars[1].on).toBe(0);
    put(w.chars[1], 560, FLOOR_Y);
    hold(w, 60, [IN_RIGHT, 0]);
    expect(w.chars[1].x).toBeGreaterThan(600);
  });

  it("a load makes a jump lower", () => {
    const top = (crate: boolean) => {
      const w = gym([floor(), ...(crate ? [{ t: "box", x: 340, y: 560, w: 40, h: 40 } as PartDef] : [])], [[322, FLOOR_Y]]);
      let best = FLOOR_Y;
      play(
        w,
        [
          seq(
            grab(30),
            (function* () {
              for (const b of jump(40, IN_GRAB, 40)) {
                best = Math.min(best, feet(w, 0));
                yield b;
              }
            })(),
          ),
          null,
        ],
        200,
      );
      return FLOOR_Y - best;
    };
    expect(top(true)).toBeLessThan(top(false) * 0.75);
    expect(top(true)).toBeGreaterThan(40);
  });
});

describe("a packed world steps on the same", () => {
  for (const c of CASES) {
    it(c.name, () => {
      const s = c.make();
      const used = play(s.w, s.progs, s.max, s.until);
      // Replay the first half on a fresh copy, pack it into a fresh world, and step both on.
      const k = Math.floor(used.length / 2);
      const a = c.make().w;
      for (let t = 0; t < k; t++) stepWorld(a, used[t]);
      const b = newWorld(a.level);
      unpackState(b, packState(a));
      for (let t = k; t < Math.min(used.length, k + 30); t++) {
        stepWorld(a, used[t]);
        stepWorld(b, used[t]);
      }
      a.chars.forEach((ch, i) => {
        expect(Math.abs(ch.x - b.chars[i].x)).toBeLessThan(2);
        expect(Math.abs(ch.y - b.chars[i].y)).toBeLessThan(2);
        expect(ch.hk).toBe(b.chars[i].hk);
      });
      a.boxes.forEach((bx, i) => {
        expect(Math.abs(bx.x - b.boxes[i].x)).toBeLessThan(2);
        expect(Math.abs(bx.y - b.boxes[i].y)).toBeLessThan(2);
      });
    });
  }
});

// The reach table in CLAUDE.md ("What characters can do"): each number is the most that works,
// so it works and a step more doesn't. Change them together.
describe("the reach table", () => {
  const edge = (what: string, ok: (n: number) => boolean, n: number, step: number) =>
    it(`${what}: ${n}`, () => {
      expect(ok(n)).toBe(true);
      expect(ok(n + step)).toBe(false);
    });
  edge("highest step a jump clears", clearsStep, 104, 2);
  edge("highest ledge a jump and a catch of its lip reach", reachesLedge, 128, 2);
  edge("the same, standing on a teammate", reachesLedgeFromTeammate, 172, 2);
  edge("the same, standing on a 40 crate", reachesLedgeFromCrate, 166, 2);
  edge("the same, catching a teammate's hand at the top", reachesLedgeByHand, 176, 2);
  edge("widest gap a running jump clears", clearsGap, 195, 5);
  const throws = (up: boolean, crate: boolean, run: boolean) => (g: number) => thrown(g, { up, crate, run }).across;
  edge("widest gap a teammate is tossed across from the edge", throws(false, false, false), 330, 10);
  edge("the same, thrown with up", throws(true, false, false), 180, 10);
  edge("the same, tossed running", throws(false, false, true), 460, 10);
  edge("widest gap a crate is tossed across from the edge", throws(false, true, false), 320, 10);
  edge("the same, thrown with up", throws(true, true, false), 120, 10);
  it("how high things thrown go over the thrower's feet: tossed 124, thrown with up 194", () => {
    expect(Math.round(thrown(100, { up: false, crate: false, run: false }).high)).toBe(124);
    expect(Math.round(thrown(100, { up: true, crate: false, run: false }).high)).toBe(194);
    expect(Math.round(thrown(100, { up: false, crate: true, run: false }).high)).toBe(124);
    expect(Math.round(thrown(100, { up: true, crate: true, run: false }).high)).toBe(194);
  });
  edge("heaviest box one character pushes", (m) => moves(m, false), 2.75, 0.25);
  edge("heaviest box one character drags", (m) => moves(m, true), 2.75, 0.25);
  edge("longest 16-thick plank two carry by its ends", carriesPlank, 280, 20);
  it("one standing character holds three tied below a ledge", () => {
    expect(holdsDangling(3)).toBe(true);
  });
});
