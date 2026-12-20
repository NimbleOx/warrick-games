// The solution to "walk-the-plank": see the comment at the top of the level for what the team does.
import { IN_GRAB, IN_LEFT, IN_RIGHT, secs } from "../../src/shared/constants";
import { walkThePlank } from "../../src/shared/levels/06-walk-the-plank";
import { H_BOX, H_NONE } from "../../src/shared/types";
import { boxNo, leap, walkTo } from "./crate-expectations";
import { when, type Actor, type LevelSolution, type Steps } from "./harness";
import { flyTo, liftFriend } from "./heave-ho";

// ---------------------------------------------------------------------------------------------
// The level's places.

/** The first gap's far edge. */
const FAR1 = 1130;
/** For 3 and 4: plate g's spots, and the gate it opens. */
const PLATE_G3 = [80, 120];
const PLATE_G4 = [62, 100, 138];
const GATE = 760;
/** The second gap's edges. */
const EDGE2 = 1700;
const FAR2 = 1930;
/** The steps up out of the dips that stop the planks: the first's, the second's. */
const KERB1 = 1220;
const KERB2 = 1610;
/** Where everyone waits over the first gap (the rightmost furthest on), and over the second. */
const WAIT1 = [1260, 1300, 1340];
const WAIT2 = [2380, 2416, 2452];

// ---------------------------------------------------------------------------------------------
// Moves.

/** Grips the plank's end: its left end facing right (`end` -1), or its right end facing left (1). */
export function gripEnd(a: Actor, i: number, end: -1 | 1): Steps {
  return a.step(
    `gripEnd(${end < 0 ? "left" : "right"})`,
    (function* () {
      const b = a.world.boxes[i];
      yield* walkTo(a, b.x + end * (b.hw + a.me.hw + 4));
      yield* a.face(end < 0 ? 1 : -1);
      const got = yield* a.grab();
      if (got !== H_BOX || a.me.hi !== i) a.fail(`gripped the wrong thing (${got}, ${a.me.hi})`);
    })(),
  );
}

/** Holding on (grab held), walks towards `dir` until `done`, then lets go. */
export function heave(a: Actor, dir: 1 | -1, done: () => boolean, what: string): Steps {
  return a.step(
    `heave(${what})`,
    (function* () {
      while (!done()) {
        if (a.me.hk === H_NONE) a.fail("lost its grip");
        yield IN_GRAB | (dir > 0 ? IN_RIGHT : IN_LEFT);
      }
      yield 0;
    })(),
    secs(10),
  );
}

/** Lifts the teammate standing in front (facing left), and tosses them right. */
function tossOver(a: Actor, f: number, tag: string): Steps {
  return a.step(
    `tossOver(p${f})`,
    (function* () {
      yield* a.waitSignal(`ready${tag}${f}`, secs(30));
      yield* liftFriend(a, f, -1);
      yield* a.holding(a.face(1));
      yield* a.letGo("toss");
      yield* a.waitFor(
        when.fn(`p${f} landed`, (w) => w.chars[f].air === 0 && w.chars[f].by < 0),
        secs(5),
      );
    })(),
    secs(40),
  );
}

/** Waits to be tossed: in front of the tosser at `x`, then in the air steers for `to`. */
function beTossed(a: Actor, x: number, to: number, tag: string): Steps {
  return a.step(
    "beTossed",
    (function* () {
      yield* walkTo(a, x);
      a.signal(`ready${tag}${a.slot}`);
      yield* a.waitUntil("lifted", () => a.me.by >= 0, secs(10));
      yield* a.waitUntil("let go", () => a.me.by < 0, secs(5));
      yield* flyTo(a, to);
    })(),
    secs(60),
  );
}

// ---------------------------------------------------------------------------------------------
// The script.

export const walkThePlankSolution: LevelSolution = {
  level: walkThePlank,
  team: function* (a) {
    const n = a.count;
    const me = a.slot;
    const p1 = boxNo(a, "plank1");
    const p2 = boxNo(a, "plank2");
    const plank1 = a.world.boxes[p1];
    const plank2 = a.world.boxes[p2];

    // 1. The rightmost (R) pushes the plank over the gap from its near end until it rests on the far
    // side; then everyone walks over, R first, then the rest right to left. (For 3 and 4, the
    // others first stand on plate g together, which opens the gate for good.)
    const R = n - 1;
    if (me === R) {
      if (n > 2) yield* a.waitFor(when.open(0), secs(10));
      yield* gripEnd(a, p1, -1);
      yield* heave(a, 1, () => plank1.x + plank1.hw >= KERB1 - 4, "over the gap");
      // (It slides on a little: let it settle.)
      yield* a.waitUntil("the plank still", () => Math.abs(plank1.vx) + Math.abs(plank1.vy) < 2, secs(2));
      a.signal("bridged1");
    } else if (n > 2) {
      yield* walkTo(a, (n === 3 ? PLATE_G3 : PLATE_G4)[me]);
      yield* a.waitFor(when.open(0), secs(10));
      yield* a.waitSignal("bridged1", secs(30));
    } else {
      yield* a.waitSignal("bridged1", secs(30));
    }
    // Over, the one in front first.
    if (me < R) yield* a.waitFor(when.past(me + 1, me + 1 === R ? FAR1 + 20 : GATE + 60), secs(20));
    // (Its near end is up a little: a hop onto it.)
    yield* leap(a, plank1.x - plank1.hw - 30, plank1.x - plank1.hw + 60);
    yield* walkTo(a, WAIT1[2] + 40 - 40 * (R - me));
    yield* a.waitFor(
      when.fn("all over the first gap", (w) => w.chars.every((c) => c.x > FAR1 + 20)),
      secs(30),
    );

    // 2. The rightmost (T) tosses the next (the pusher) over the second gap, and steps back; the
    // pusher pushes the plank there over the gap from its far end; then everyone walks over it.
    const T = R;
    const pusher = R - 1;
    if (me === T) {
      yield* walkTo(a, EDGE2 - 30);
      yield* tossOver(a, pusher, "B");
      yield* walkTo(a, KERB2 - 40);
    } else if (me === pusher) {
      yield* beTossed(a, EDGE2 - 66, FAR2 + 60, "B");
      yield* walkTo(a, plank2.x + plank2.hw + 30);
      yield* gripEnd(a, p2, 1);
      yield* heave(a, -1, () => plank2.x - plank2.hw <= KERB2 + 4, "over the gap");
      yield* a.waitUntil("the plank still", () => Math.abs(plank2.vx) + Math.abs(plank2.vy) < 2, secs(2));
      a.signal("bridged2");
      yield* walkTo(a, WAIT2[2]);
    } else {
      yield* walkTo(a, EDGE2 - 130 - 40 * (pusher - me));
    }
    yield* a.waitSignal("bridged2", secs(30));
    if (me !== pusher) {
      // Over the plank, the one in front first.
      if (me < pusher) yield* a.waitFor(when.past(me === pusher - 1 ? T : me + 1, FAR2 + 20), secs(10));
      yield* walkTo(a, WAIT2[1] - 40 * (T - me));
    }

    // Home: the rightmost first.
    yield* a.waitFor(
      when.fn("all over", (w) => w.chars.every((c) => c.x > FAR2 + 20)),
      secs(20),
    );
    const order = a.world.chars
      .map((c, s) => ({ x: c.x, s }))
      .sort((u, v) => v.x - u.x)
      .map((u) => u.s);
    const r = order.indexOf(me);
    if (r > 0) yield* a.waitFor(when.home(order[r - 1]), secs(15));
    yield* walkTo(a, a.exitSpot(n - 1 - r));
    yield* a.stay();
  },
  solo: function* (p) {
    const p1 = boxNo(p, "plank1");
    const p2 = boxNo(p, "plank2");
    const plank1 = p.world.boxes[p1];
    const plank2 = p.world.boxes[p2];
    // The second pushes the first plank over; both walk over it, the second first.
    p.playAs("second");
    yield* gripEnd(p, p1, -1);
    yield* heave(p, 1, () => plank1.x + plank1.hw >= KERB1 - 4, "over the gap");
    yield* p.waitUntil("the plank still", () => Math.abs(plank1.vx) + Math.abs(plank1.vy) < 2, secs(2));
    yield* leap(p, plank1.x - plank1.hw - 30, plank1.x - plank1.hw + 60);
    yield* walkTo(p, EDGE2 - 30);
    p.playAs("first");
    yield* leap(p, plank1.x - plank1.hw - 30, plank1.x - plank1.hw + 60);
    yield* walkTo(p, EDGE2 - 66);
    // The second tosses the first over the second gap; the first pushes the plank there over.
    p.playAs("second");
    yield* liftFriend(p, 0, -1);
    yield* p.holding(p.face(1));
    yield* p.letGo("toss");
    p.playAs("first");
    yield* flyTo(p, FAR2 + 60);
    yield* walkTo(p, plank2.x + plank2.hw + 30);
    yield* gripEnd(p, p2, 1);
    p.playAs("second");
    yield* walkTo(p, KERB2 - 40);
    p.playAs("first");
    yield* heave(p, -1, () => plank2.x - plank2.hw <= KERB2 + 4, "over the gap");
    yield* p.waitUntil("the plank still", () => Math.abs(plank2.vx) + Math.abs(plank2.vy) < 2, secs(2));
    yield* walkTo(p, p.exitSpot(1));
    // The second over it, and home.
    p.playAs("second");
    yield* walkTo(p, p.exitSpot(0));
    yield* p.stay();
  },
};

export default walkThePlankSolution;
