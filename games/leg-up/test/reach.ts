// What the levels are designed around, measured: each a search over tiny gym levels for the most a
// character (or a team) manages. test/sim.test.ts holds them to the table in CLAUDE.md.
import { IN_GRAB, IN_JUMP, IN_LEFT, IN_RIGHT, IN_UP } from "../src/shared/constants";
import type { PartDef, World } from "../src/shared/types";
import { H_BOX, H_CHAR, H_LEDGE } from "../src/shared/types";
import { FLOOR_Y, face, floor, grab, gym, idle, jump, play, runTo, seq, until } from "./gym";

/** The largest n in [lo, hi] (on a grid of `step`) for which `ok(n)`, assuming it holds up to some point and not past it. */
export function most(ok: (n: number) => boolean, lo: number, hi: number, step: number): number {
  if (!ok(lo)) return lo - step;
  let a = lo;
  let b = hi + step;
  while (b - a > step) {
    const m = a + Math.round((b - a) / step / 2) * step;
    if (ok(m)) a = m;
    else b = m;
  }
  return a;
}

const feet = (w: World, slot: number) => w.chars[slot].y + w.chars[slot].hh;
const wall = (x: number, height: number): PartDef => ({ t: "solid", x, y: FLOOR_Y - height, w: 600, h: height });

/** A step this high is cleared by running at it and jumping. */
export function clearsStep(height: number): boolean {
  for (let lead = 0; lead <= 80; lead += 4) {
    const w = gym([floor(), wall(500, height)], [[300, FLOOR_Y]]);
    let jumped = false;
    play(
      w,
      [
        (function* () {
          for (let t = 0; t < 120; t++) {
            if (!jumped && w.chars[0].x + 14 >= 500 - lead) jumped = true;
            yield IN_RIGHT | (jumped ? IN_JUMP : 0);
          }
        })(),
        null,
      ],
      120,
    );
    if (w.chars[0].x > 520 && Math.abs(feet(w, 0) - (FLOOR_Y - height)) < 1) return true;
  }
  return false;
}

/** A gap this wide is cleared by a running jump. */
export function clearsGap(gap: number): boolean {
  for (let at = -24; at <= 30; at += 2) {
    const w = gym([floor(0, 1000), floor(1000 + gap, 1500)], [[600, FLOOR_Y]]);
    let jumped = false;
    play(
      w,
      [
        (function* () {
          for (let t = 0; t < 150; t++) {
            if (!jumped && w.chars[0].x + 14 >= 1000 + at) jumped = true;
            yield IN_RIGHT | (jumped ? IN_JUMP : 0);
          }
        })(),
        null,
      ],
      150,
    );
    if (w.chars[0].x > 1000 + gap + 14 && Math.abs(feet(w, 0) - FLOOR_Y) < 1) return true;
  }
  return false;
}

/** Climbs onto a ledge `height` up from where it stands: jump, catch the lip, climb. */
function* upTheWall(w: World, slot: number): Generator<number, void, unknown> {
  yield* jump(16, IN_RIGHT | IN_GRAB);
  yield* until(w, () => w.chars[slot].hk === H_LEDGE || w.chars[slot].air === 0, IN_RIGHT | IN_GRAB, 60);
  if (w.chars[slot].hk !== H_LEDGE) return;
  yield* idle(4, IN_GRAB);
  yield* idle(1, IN_GRAB | IN_JUMP);
  yield* idle(40, IN_RIGHT);
}

/** A ledge this high is reached by a jump and a catch of its lip, from the ground by the wall. */
export function reachesLedge(height: number): boolean {
  const w = gym([floor(), wall(500, height)], [[486, FLOOR_Y]]);
  play(w, [upTheWall(w, 0), null], 150);
  return Math.abs(feet(w, 0) - (FLOOR_Y - height)) < 1;
}

/** The same, standing on a teammate's head (the teammate stands by the wall). */
export function reachesLedgeFromTeammate(height: number): boolean {
  const w = gym(
    [floor(), wall(500, height)],
    [
      [486, FLOOR_Y],
      [486, FLOOR_Y - 44],
    ],
  );
  play(w, [null, seq(idle(10), upTheWall(w, 1))], 160);
  return Math.abs(feet(w, 1) - (FLOOR_Y - height)) < 1;
}

/** The same, standing on a 40 crate by the wall. */
export function reachesLedgeFromCrate(height: number): boolean {
  const w = gym([floor(), wall(500, height), { t: "box", x: 460, y: FLOOR_Y - 40, w: 40, h: 40 }], [[486, FLOOR_Y - 40]]);
  play(w, [seq(idle(10), upTheWall(w, 0)), null], 160);
  return Math.abs(feet(w, 0) - (FLOOR_Y - height)) < 1;
}

/** A ledge this high: one is up and offers a hand at its edge; the other jumps, catches it and climbs over. */
export function reachesLedgeByHand(height: number): boolean {
  const top = FLOOR_Y - height;
  const w = gym(
    [floor(), wall(500, height)],
    [
      [486, FLOOR_Y],
      [520, top],
    ],
  );
  const B = w.chars[1];
  const A = w.chars[0];
  const b = seq(face(-1), idle(1), idle(200, IN_GRAB));
  const a = seq(
    idle(10),
    jump(16, IN_RIGHT | IN_GRAB),
    until(w, () => A.hk !== 0 || A.air === 0, IN_RIGHT | IN_GRAB, 60),
    idle(8, IN_GRAB),
    idle(1, IN_GRAB | IN_JUMP),
    idle(60, IN_RIGHT),
  );
  play(w, [a, b], 200);
  void B;
  return Math.abs(feet(w, 0) - top) < 1 || Math.abs(feet(w, 0) - (top - 44)) < 1;
}

/** Thrown from overhead by a carrier standing at an edge (`run`: running at it), across a gap; and how high it flew over the carrier's feet. */
export function thrown(gap: number, opts: { up: boolean; crate: boolean; run: boolean }): { across: boolean; high: number } {
  const { up, crate, run } = opts;
  const edge = 1000;
  const parts: PartDef[] = [floor(0, edge), floor(edge + gap, 1500)];
  // The carrier picks the load up from behind it (to the left), turns, and throws it right: from
  // the edge, or running at it.
  const start = run ? edge - 200 : edge - 20;
  if (crate) parts.push({ t: "box", x: start - 56, y: FLOOR_Y - 40, w: 40, h: 40 });
  const w = gym(parts, [[start, FLOOR_Y], crate ? [2600, FLOOR_Y] : [start - 42, FLOOR_Y]]);
  const A = w.chars[0];
  const thing = () => (crate ? w.boxes[0] : w.chars[1]);
  let high = 0;
  let flying = false;
  const a = seq(
    face(-1),
    grab(30),
    until(w, () => A.hk === (crate ? H_BOX : H_CHAR), IN_GRAB, 5),
    face(1, IN_GRAB),
    run ? until(w, () => A.x + 14 >= edge - 2, IN_RIGHT | IN_GRAB, 200) : idle(0),
    (function* () {
      flying = true;
      yield (up ? IN_UP : 0) | (run ? IN_RIGHT : 0);
    })(),
    run ? idle(10, IN_LEFT) : idle(0),
  );
  const watch = (function* () {
    for (;;) {
      if (flying) high = Math.max(high, FLOOR_Y - (thing().y + thing().hh));
      // A thrown teammate steers on the way (as a player would).
      yield crate || !flying || w.chars[1].air === 0 ? 0 : IN_RIGHT;
    }
  })();
  play(w, [a, watch], 400);
  const t = thing();
  return { across: t.x - t.hw > edge + gap - 2 && Math.abs(t.y + t.hh - FLOOR_Y) < 2, high };
}

export function throwReach(opts: { up: boolean; crate: boolean; run: boolean }): { gap: number; high: number } {
  const gap = most((g) => thrown(g, opts).across, 20, 700, 10);
  return { gap, high: Math.round(thrown(Math.max(gap, 20), opts).high) };
}

/** A box of this mass, 60 × 60, is pushed along (or, gripped, dragged backwards) by one character. */
export function moves(mass: number, drag: boolean): boolean {
  const w = gym([floor(), { t: "box", x: 500, y: FLOOR_Y - 60, w: 60, h: 60, mass, carry: false }], [[484, FLOOR_Y]]);
  const p = drag ? seq(grab(10), idle(120, IN_GRAB | IN_LEFT)) : idle(120, IN_RIGHT);
  play(w, [p, null], 130);
  return Math.abs(w.boxes[0].x - 530) > 60;
}

/** Two gripping the ends of a plank this long (16 thick, its own weight) carry it 300 along without it touching the ground. */
export function carriesPlank(len: number): boolean {
  const w = gym(
    [floor(), { t: "box", x: 400, y: FLOOR_Y - 16, w: len, h: 16 }],
    [
      [382, FLOOR_Y],
      [418 + len, FLOOR_Y],
    ],
  );
  const plank = w.boxes[0];
  let low = 0;
  const a = seq(face(1), grab(20), runTo(w, 0, 682, IN_GRAB), idle(300, IN_GRAB));
  const b = seq(
    face(-1),
    grab(20),
    (function* () {
      for (let t = 0; t < 400; t++) {
        if (t > 10) low = Math.max(low, plank.y + 8 + Math.abs(plank.a) * plank.hw);
        yield IN_GRAB | (w.chars[0].x < 670 ? IN_RIGHT : 0);
      }
    })(),
  );
  play(w, [a, b], 260);
  return w.chars[0].hk === H_BOX && w.chars[1].hk === H_BOX && low < FLOOR_Y - 1 && plank.x > 400 + len / 2 + 280;
}

/** One standing back from a ledge's edge holds this many tied in a chain dangling below it, for 3 s. */
export function holdsDangling(n: number): boolean {
  const parts: PartDef[] = [
    { t: "solid", x: 0, y: 400, w: 800, h: 600 },
    { t: "rope", len: 100 },
  ];
  const at: [number, number][] = [[760, 400]];
  for (let i = 1; i <= n; i++) at.push([815, 400 + 90 * i]);
  const w = gym(parts, at, { count: (n + 1) as 2 | 3 | 4 });
  play(
    w,
    w.chars.map(() => null),
    180,
  );
  return Math.abs(w.chars[0].x - 760) < 20 && w.chars.every((c) => c.dead === 0) && w.chars[0].air === 0;
}

export function measure() {
  return {
    step: most(clearsStep, 40, 160, 2),
    ledge: most(reachesLedge, 60, 220, 2),
    ledgeFromTeammate: most(reachesLedgeFromTeammate, 100, 280, 2),
    ledgeFromCrate: most(reachesLedgeFromCrate, 100, 260, 2),
    ledgeByHand: most(reachesLedgeByHand, 100, 260, 2),
    gap: most(clearsGap, 100, 300, 5),
    tossTeammate: throwReach({ up: false, crate: false, run: false }),
    throwTeammateUp: throwReach({ up: true, crate: false, run: false }),
    tossTeammateRunning: throwReach({ up: false, crate: false, run: true }),
    tossCrate: throwReach({ up: false, crate: true, run: false }),
    throwCrateUp: throwReach({ up: true, crate: true, run: false }),
    push: most((m) => moves(m, false), 0.5, 8, 0.25),
    drag: most((m) => moves(m, true), 0.5, 8, 0.25),
    plank: most(carriesPlank, 120, 600, 20),
    dangling: most(holdsDangling, 1, 3, 1),
  };
}
