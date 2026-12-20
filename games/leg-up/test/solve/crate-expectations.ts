// The solution to "crate-expectations" (see the level's file for the puzzle in words), and a few
// moves the other levels' scripts share (climb, pick up, put down, toss).
import { secs } from "../../src/shared/constants";
import { IN_GRAB, IN_JUMP, IN_LEFT, IN_RIGHT } from "../../src/shared/constants";
import { crateExpectations } from "../../src/shared/levels/04-crate-expectations";
import { H_BOX, H_LEDGE, H_NONE } from "../../src/shared/types";
import { when, type Actor, type LevelSolution, type Steps } from "./harness";

// ---------------------------------------------------------------------------------------------
// Moves.

export const dirBits = (d: number) => (d > 0 ? IN_RIGHT : IN_LEFT);

/** The index of the box called `id`. */
export function boxNo(a: Actor, id: string): number {
  const i = a.world.level.boxes.findIndex((b) => b.id === id);
  if (i < 0) a.fail(`no box called ${id}`);
  return i;
}

/** Jumps from where it stands towards `dir` with grab held, catches the lip in front, and climbs over it. */
export function climb(a: Actor, dir: 1 | -1 = 1): Steps {
  return a.step(
    "climb",
    (function* () {
      const d = dirBits(dir);
      while (a.me.air !== 0) yield d;
      if (a.me.bits & IN_JUMP) yield d;
      const feet = a.me.y + a.me.hh;
      for (let i = 0; i < 14; i++) {
        if (a.me.hk === H_LEDGE) break;
        // Grab only once off the ground: on it, grab would take whatever is underfoot.
        yield IN_JUMP | d | (a.me.air > 1 ? IN_GRAB : 0);
      }
      let t = 0;
      while (a.me.hk !== H_LEDGE) {
        // (A jump that lands on top without catching the lip is as good.)
        if (a.me.air === 0 && a.me.y + a.me.hh < feet - 60) return;
        if (++t > 60 || (t > 4 && a.me.air === 0)) a.fail("didn't catch the lip");
        yield IN_GRAB | d;
      }
      for (let i = 0; i < 4; i++) yield IN_GRAB;
      yield IN_GRAB | IN_JUMP;
      // (Read afresh: the climb lets go of the lip.)
      while ((a.me.hk as number) === H_NONE && a.me.air > 0) yield d;
      for (let i = 0; i < 6; i++) yield d;
    })(),
    secs(4),
  );
}

/** Stands by box `i` (on the side `side` of it: −1 left, 1 right), faces it and lifts it. */
export function pickUp(a: Actor, i: number, side: -1 | 1 = -1): Steps {
  return a.step(
    `pickUp(${a.world.level.boxes[i].id})`,
    (function* () {
      const b = a.world.boxes[i];
      yield* walkTo(a, b.x + side * (b.hw + a.me.hw + 4));
      yield* a.face(side > 0 ? -1 : 1);
      const got = yield* a.grab();
      if (got !== H_BOX || a.me.hi !== i) a.fail(`grabbed the wrong thing (hk ${got}, ${a.me.hi})`);
    })(),
  );
}

/** Carries what it holds to `x`, faces `dir`, and sets it down in front (or tosses it). */
export function carryTo(a: Actor, x: number, dir: 1 | -1, how: "put" | "toss" | "throw" = "put"): Steps {
  return a.step(
    `carryTo(${Math.round(x)}, ${how})`,
    (function* () {
      yield* a.holding(
        (function* () {
          yield* walkTo(a, x);
          yield* a.face(dir);
        })(),
      );
      yield* a.letGo(how);
    })(),
  );
}

/**
 * Walks to `x` and stops there, within `tol`: plain bang-bang steering that brakes by how fast it
 * goes. (The harness's `runTo` learns how hard the character speeds up from what it sees, and the
 * jolt of lifting a crate can teach it a number so big that it never presses again for the last
 * few units; this doesn't learn anything.)
 */
export function walkTo(a: Actor, x: number, tol = 4, bits = 0): Steps {
  return a.step(
    `walkTo(${Math.round(x)})`,
    (function* () {
      for (;;) {
        const c = a.me;
        const dx = x - c.x;
        if (Math.abs(dx) <= tol && Math.abs(c.vx) < 12 && c.air === 0) return;
        const s = dx > 0 ? 1 : -1;
        const v = c.vx * s;
        const stop = v > 0 ? (v * v) / (2 * 1800) : 0;
        if (Math.abs(dx) - stop > tol / 2) yield dirBits(s) | bits;
        else if (v > 40 && Math.abs(dx) < stop) yield dirBits(-s) | bits;
        else yield bits;
      }
    })(),
    secs(15),
  );
}

/** Bang-bang air steering towards `x`. */
export function airSteer(a: Actor, x: number): number {
  const dx = x - a.me.x;
  if (Math.abs(dx) < 3) return a.me.vx > 30 ? IN_LEFT : a.me.vx < -30 ? IN_RIGHT : 0;
  const s = dx > 0 ? 1 : -1;
  const v = a.me.vx * s;
  // In the air it slows at about `airAccel` (1600) when steered against.
  const stop = v > 0 ? (v * v) / (2 * 1600) : 0;
  return Math.abs(dx) > stop + 2 ? dirBits(s) : v > 20 ? dirBits(-s) : 0;
}

/** Jumps (held `hold` ticks, or full) towards `x`, steering in the air, lands and stops on it. */
export function hopTo(a: Actor, x: number, hold: number | "full" = "full", tol = 4): Steps {
  return a.step(
    `hopTo(${Math.round(x)})`,
    (function* () {
      while (a.me.air !== 0 || a.me.dead > 0) yield airSteer(a, x);
      if (a.me.bits & IN_JUMP) yield airSteer(a, x);
      for (let i = 0; ; i++) {
        if (hold === "full" ? i > 2 && a.me.vy >= 0 : i >= hold) break;
        if (i > 60) break;
        yield IN_JUMP | airSteer(a, x);
      }
      while (a.me.air > 0) yield airSteer(a, x);
      yield* walkTo(a, x, tol);
    })(),
    secs(6),
  );
}

/** Runs at full speed towards `to`, jumps as it crosses `at`, steers to `to` and stops there. */
export function leap(a: Actor, at: number, to: number): Steps {
  return a.step(
    `leap(${at} → ${to})`,
    (function* () {
      const s = to > a.me.x ? 1 : -1;
      while (s * (a.me.x - at) < 0) yield dirBits(s);
      yield* hopTo(a, to);
    })(),
    secs(10),
  );
}

/** Where a crate set down in front of a character standing at `x` facing `dir` ends up (its centre). */
export const putAt = (x: number, dir: number): number => x + dir * 36;

// ---------------------------------------------------------------------------------------------
// The level's places.

const WALL = 580;
/** Standing here and setting the step crate down puts it against the wall. */
const STEP_FROM = WALL - 20 - 36;
const ON_STEP = WALL - 20;
/** Standing here and setting the weight down drops it in plate a's hole. */
const HOLE_FROM = 890 - 36;
const DITCH = 1820;
const FAR = 1980;
const PIT = 2040;
/** The row of crates by the ditch ends here; they're taken from its right end. */
const ROW_END = 1740;
/** Where crates are tossed from. */
const TOSS = 1770;

const DOOR = 2400;
/** Plate b's and c's pits (c only for 3 and 4): left edge, and how many crates fill it. */
const pits = (n: number) => [{ x: PIT, need: 2, plate: 1 }, ...(n > 2 ? [{ x: PIT + 140, need: n - 2, plate: 2 }] : [])];
/** The ground tops a character can stand on over there (pits between them). */
const grounds = (n: number): [number, number][] =>
  n === 2
    ? [
        [FAR, PIT],
        [PIT + 60, DOOR],
      ]
    : [
        [FAR, PIT],
        [PIT + 60, PIT + 140],
        [PIT + 200, DOOR],
      ];
const onGround = (n: number, x: number) => grounds(n).some(([l, r]) => x - 14 >= l - 8 && x + 14 <= r + 8);

/** Crates in a pit. */
const inPit = (a: Actor, px: number) => a.world.boxes.filter((b) => !b.dead && b.x > px && b.x < px + 60 && b.y > 640).length;

/** Walks to `x` over there, jumping any pit that isn't filled on the way. */
function cross(a: Actor, x: number): Steps {
  return a.step(
    `cross(${Math.round(x)})`,
    (function* () {
      const n = a.count;
      for (let k = 0; k < 4; k++) {
        const lo = Math.min(a.me.x, x);
        const hi = Math.max(a.me.x, x);
        const hole = pits(n).find((p) => p.x + 30 > lo && p.x + 30 < hi && inPit(a, p.x) < p.need);
        if (!hole) break;
        const s = x > a.me.x ? 1 : -1;
        // Up to the near edge, then a hop to the far side.
        const near = s > 0 ? hole.x - 16 : hole.x + 76;
        yield* walkTo(a, near);
        // (Landing as near the goal as a hop goes, so over a crate lying just past the pit.)
        const far = s > 0 ? Math.max(hole.x + 80, Math.min(x, hole.x + 170)) : Math.min(hole.x - 20, Math.max(x, hole.x - 110));
        yield* hopTo(a, onGround(n, far) ? far : s > 0 ? hole.x + 80 : hole.x - 20);
      }
      yield* walkTo(a, x);
    })(),
    secs(15),
  );
}

/**
 * Every crate lying loose over there goes in a pit that still needs one: lifted from a side with
 * ground to stand on, carried to that pit's edge (on the near side), and set down in it.
 */
function tidy(a: Actor): Steps {
  return a.step(
    "tidy",
    (function* () {
      const n = a.count;
      for (let k = 0; k < 12; k++) {
        const loose = a.world.boxes
          .map((b, i) => ({ b, i }))
          .filter(({ b }) => !b.dead && b.x > FAR && b.y < 640)
          .sort((p, q) => Math.abs(p.b.x - a.me.x) - Math.abs(q.b.x - a.me.x));
        if (!loose.length) return;
        const { b, i } = loose[0];
        const sides = [b.x + b.hw + 18, b.x - b.hw - 18].filter((x) => onGround(n, x));
        if (!sides.length) a.fail(`can't stand by crate ${i} at ${Math.round(b.x)}`);
        const from = sides.sort((p, q) => Math.abs(p - a.me.x) - Math.abs(q - a.me.x))[0];
        // (Off the crate first, if it's standing on it, and then back to it.)
        if (a.me.y < 600) {
          yield* hopTo(a, from + (from > b.x ? 24 : -24));
          continue;
        }
        yield* cross(a, from);
        if (Math.abs(a.me.x - from) > 6 || Math.abs(b.vx) + Math.abs(b.vy) > 5) continue;
        yield* a.face(from > b.x ? -1 : 1);
        const got = yield* a.grab();
        if (got !== H_BOX || a.me.hi !== i) a.fail(`lifted the wrong thing (${got}, ${a.me.hi})`);
        // The pit that needs it, nearest; set down from whichever of its edges is nearer.
        const want = pits(n).filter((p) => inPit(a, p.x) < p.need);
        if (!want.length) a.fail("no pit needs a crate");
        const p = want.sort((u, v) => Math.abs(u.x + 30 - a.me.x) - Math.abs(v.x + 30 - a.me.x))[0];
        const right = a.me.x > p.x + 30;
        yield* a.holding(cross(a, right ? p.x + 66 : p.x - 6));
        yield* carryTo(a, right ? p.x + 66 : p.x - 6, right ? -1 : 1);
        yield* a.waitUntil("the crate in", () => Math.abs(b.vx) + Math.abs(b.vy) < 5, secs(2));
      }
    })(),
    secs(40),
  );
}

/**
 * The `order`th (counting from the right) of the row by the ditch: over what's left of the row to
 * its crate's right, lift it, and toss it over the ditch from its edge, again if it falls in.
 */
function tossOver(a: Actor, order: number): Steps {
  return a.step(
    `tossOver(${order})`,
    (function* () {
      const n = a.count;
      const i = boxNo(a, ["c3", "c4", "c5", "c6"][order]);
      for (let tries = 0; ; tries++) {
        if (tries === 3) a.fail("tossed its crate into the ditch three times");
        const b = a.world.boxes[i];
        if (a.me.x < b.x) yield* leap(a, ROW_END - 40 * n - 30, ROW_END - 40 * order + 24);
        yield* walkTo(a, b.x + b.hw + a.me.hw + 4);
        yield* a.face(-1);
        const got = yield* a.grab();
        if (got !== H_BOX || a.me.hi !== i) a.fail(`lifted the wrong thing (${got}, ${a.me.hi})`);
        yield* carryTo(a, TOSS, 1, "toss");
        // Tossed short, a crate falls in the ditch and comes back where it was: then again.
        yield* a.waitUntil(
          "the crate landed, or out",
          () => !!b.dead || (Math.abs(b.vx) + Math.abs(b.vy) < 5 && b.y < 700),
          secs(3),
        );
        if (!b.dead) break;
        yield* a.waitUntil("the crate back", () => !b.dead, secs(3));
      }
    })(),
    secs(30),
  );
}

/** Over the ditch and the pits to a place by the door; the last over first puts any crate that missed into a pit. */
function overTheDitch(a: Actor, order: number, last: boolean): Steps {
  return a.step(
    "overTheDitch",
    (function* () {
      yield* leap(a, DITCH - 22, FAR + 24);
      if (last) {
        yield* a.waitUntil(
          "the crates at rest",
          (w) => w.boxes.every((b) => !!b.dead || Math.abs(b.vx) + Math.abs(b.vy) < 5),
          secs(3),
        );
        yield* tidy(a);
      }
      yield* cross(a, DOOR - 20 - 32 * order);
    })(),
    secs(60),
  );
}

export const crateExpectationsSolution: LevelSolution = {
  level: crateExpectations,
  team: function* (a) {
    const n = a.count;
    // The rightmost (the last slot) goes first everywhere; the others follow right to left.
    const order = n - 1 - a.slot;
    if (order === 0) {
      yield* pickUp(a, boxNo(a, "step"));
      yield* carryTo(a, STEP_FROM, 1);
      a.signal("step");
    } else {
      yield* a.waitSignal("step", secs(15));
      yield* a.waitSignal(order === 1 ? "placed" : `up${order - 1}`, secs(30));
    }
    // Up the wall from the crate.
    yield* walkTo(a, STEP_FROM - 30);
    yield* hopTo(a, ON_STEP);
    yield* climb(a);
    a.signal(`up${order}`);
    if (order === 0) {
      // The weight into plate a's hole: the bridge slides out.
      yield* pickUp(a, boxNo(a, "weight"));
      yield* carryTo(a, HOLE_FROM, 1);
      yield* a.waitFor(when.plateDown("a"), secs(1));
      a.signal("placed");
    }
    yield* a.waitFor(when.open(0), secs(10));
    // Over the bridge, and wait for a turn.
    yield* walkTo(a, 1540 - 40 * order);
    if (order > 0) yield* a.waitSignal(`tossed${order - 1}`, secs(30));
    yield* tossOver(a, order);
    a.signal(`tossed${order}`);
    yield* overTheDitch(a, order, order === n - 1);
    yield* a.waitFor(when.open(1), secs(40));
    if (order > 0) yield* a.waitFor(when.home(a.slot + 1), secs(10));
    yield* cross(a, a.exitSpot());
    yield* a.stay();
  },
  solo: function* (p) {
    // The second (on the right) sets the step crate by the wall and climbs; the first climbs after.
    p.playAs("second");
    yield* pickUp(p, boxNo(p, "step"));
    yield* carryTo(p, STEP_FROM, 1);
    yield* walkTo(p, STEP_FROM - 30);
    yield* hopTo(p, ON_STEP);
    yield* climb(p);
    // The weight into plate a's hole, and over the bridge.
    yield* pickUp(p, boxNo(p, "weight"));
    yield* carryTo(p, HOLE_FROM, 1);
    yield* p.waitFor(when.open(0), secs(3));
    yield* walkTo(p, 1540);
    p.playAs("first");
    yield* walkTo(p, STEP_FROM - 30);
    yield* hopTo(p, ON_STEP);
    yield* climb(p);
    yield* walkTo(p, 1500);
    // One crate each over the ditch, and over after it.
    p.playAs("second");
    yield* tossOver(p, 0);
    yield* overTheDitch(p, 0, false);
    p.playAs("first");
    yield* tossOver(p, 1);
    yield* overTheDitch(p, 1, true);
    // Home, the one ahead first.
    yield* p.waitFor(when.open(1), secs(5));
    p.playAs("second");
    yield* cross(p, p.exitSpot());
    p.playAs("first");
    yield* cross(p, p.exitSpot());
    yield* p.stay();
  },
};

export default crateExpectationsSolution;
