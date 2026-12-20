// The solution to "heave-ho": see the comment at the top of the level for what the team does.
import { IN_GRAB, IN_JUMP, IN_RIGHT, secs } from "../../src/shared/constants";
import { heaveHo } from "../../src/shared/levels/05-heave-ho";
import { H_CHAR, H_LEDGE, H_NONE } from "../../src/shared/types";
import { airSteer, walkTo } from "./crate-expectations";
import { when, type Actor, type LevelSolution, type Steps } from "./harness";

// ---------------------------------------------------------------------------------------------
// The level's places.

/** Where the one who tosses everyone over the first gap stands, and where it lifts them from. */
const TOSS_AT = 660;
/** The far side of the first gap, and where plate b's holders stand (the first over furthest in). */
const FAR = 960;
const spotsB = (n: number) => (n === 2 ? [1050] : [1100, 1064, 1028]);
/** Where the last one over waits off the bridge. */
const OFF_BRIDGE = 980;
/** The cliff's face, and where the throw up it is made from. */
const CLIFF = 1620;
const THROW_AT = 1480;
/** Over the lift, and on the cliff by its edge (for those who come up on the lift). */
const LIFT_SPOTS = [1594, 1556];
const OFF_LIFT = [1668, 1636];
const spotsC = (n: number) => (n === 4 ? [1860, 1824] : [1830]);

// ---------------------------------------------------------------------------------------------
// Moves.

/** Lifts the teammate in front (facing `dir`); fails if it lifts anything else. */
export function liftFriend(a: Actor, slot: number, dir: 1 | -1): Steps {
  return a.step(
    `liftFriend(p${slot})`,
    (function* () {
      yield* a.face(dir);
      const got = yield* a.grab();
      if (got !== H_CHAR || a.me.hi !== slot) a.fail(`lifted the wrong thing (${got}, ${a.me.hi})`);
      // Up over the head before anything else.
      const f = a.world.chars[slot];
      yield* a.holding(
        a.waitUntil("overhead", () => f.y < a.me.y - 40 && Math.abs(f.x - a.me.x) < 6 && Math.abs(f.vy) < 30, secs(1)),
      );
    })(),
  );
}

/**
 * Waits to be lifted, then let go; in the air steers for `to` (with grab held if `lip`, to catch
 * the lip it's thrown at, and climb it), and stops on `to`.
 */
export function beThrown(a: Actor, to: number, lip = false): Steps {
  return a.step(
    "beThrown",
    (function* () {
      yield* a.waitUntil("lifted", () => a.me.by >= 0, secs(30));
      yield* a.waitUntil("let go", () => a.me.by < 0, secs(10));
      yield* flyTo(a, to, lip);
    })(),
    secs(60),
  );
}

/** In the air after being let go: steers for `to` (catching the lip and climbing it if `lip`), and stops on `to`. */
export function flyTo(a: Actor, to: number, lip = false): Steps {
  return a.step(
    "flyTo",
    (function* () {
      while (a.me.air > 0 || a.me.by >= 0) {
        if (lip && a.me.hk === H_LEDGE) break;
        yield airSteer(a, to) | (lip ? IN_GRAB : 0);
      }
      if (lip) {
        if (a.me.hk !== H_LEDGE) a.fail("didn't catch the lip");
        yield* climbUp(a);
      }
      yield* walkTo(a, to);
    })(),
    secs(10),
  );
}

/** From hanging on a lip: up over it, and on a little (to the right). */
export function climbUp(a: Actor): Steps {
  return a.step(
    "climbUp",
    (function* () {
      for (let i = 0; i < 4; i++) yield IN_GRAB;
      yield IN_GRAB | IN_JUMP;
      while (a.me.hk === H_NONE && a.me.air > 0) yield IN_RIGHT;
      for (let i = 0; i < 6; i++) yield IN_RIGHT;
    })(),
    secs(3),
  );
}

// ---------------------------------------------------------------------------------------------
// The script.

export const heaveHoSolution: LevelSolution = {
  level: heaveHo,
  team: function* (a) {
    const n = a.count;
    const me = a.slot;
    // 1. Over the first gap. The rightmost (T) tosses the ones between, nearest first, from the
    // edge; the leftmost (L) tosses T last, and walks over the bridge the others hold out.
    const T = n - 1;
    const tossed = [...Array.from({ length: n - 2 }, (_, k) => n - 2 - k), T];
    const spots = spotsB(n);
    if (me === T) {
      yield* walkTo(a, TOSS_AT);
      for (const f of tossed.slice(0, -1)) {
        yield* a.waitSignal(`ready${f}`, secs(20));
        yield* liftFriend(a, f, -1);
        yield* a.holding(a.face(1));
        yield* a.letGo("toss");
        yield* a.waitFor(
          when.fn(`p${f} landed`, (w) => w.chars[f].air === 0 && w.chars[f].x > FAR),
          secs(5),
        );
      }
      a.signal("tossedAll");
      yield* beThrown(a, spots[tossed.length - 1]);
    } else if (me === 0) {
      yield* a.waitSignal("tossedAll", secs(40));
      yield* walkTo(a, TOSS_AT - 36);
      yield* liftFriend(a, T, 1);
      yield* a.letGo("toss");
      yield* a.waitFor(when.open(0), secs(10));
      yield* walkTo(a, OFF_BRIDGE);
      a.signal("over");
    } else {
      const k = tossed.indexOf(me);
      if (k > 0)
        yield* a.waitFor(
          when.fn("the one before over", (w) => w.chars[tossed[k - 1]].x > FAR),
          secs(30),
        );
      yield* walkTo(a, TOSS_AT - 36);
      a.signal(`ready${me}`);
      yield* beThrown(a, spots[k]);
    }
    if (me !== 0) yield* a.waitSignal("over", secs(30));

    // 2. Up the cliff. The rightmost goes down into the pit, onto the lift; the next (U) throws
    // the rest up, left to right, and follows into the pit; those up there stand on plate c.
    const roles = n === 2 ? { U: 1, F: [0], pit: [] } : n === 3 ? { U: 2, F: [0], pit: [1] } : { U: 1, F: [3, 0], pit: [2] };
    const riders = [...roles.pit, roles.U];
    if (roles.pit.includes(me)) {
      yield* walkTo(a, LIFT_SPOTS[riders.indexOf(me)]);
      a.signal(`inPit${me}`);
    } else if (me === roles.U) {
      for (const p of roles.pit) yield* a.waitSignal(`inPit${p}`, secs(20));
      yield* walkTo(a, THROW_AT);
      for (const f of roles.F) {
        yield* a.waitSignal(`ready${f}`, secs(20));
        yield* liftFriend(a, f, -1);
        yield* a.holding(a.face(1));
        yield* a.letGo("throw");
        yield* a.waitFor(
          when.fn(`p${f} up`, (w) => w.chars[f].y < 500 && w.chars[f].air === 0),
          secs(5),
        );
      }
      yield* walkTo(a, LIFT_SPOTS[riders.indexOf(me)]);
      a.signal(`inPit${me}`);
    } else {
      const k = roles.F.indexOf(me);
      for (const p of roles.pit) yield* a.waitSignal(`inPit${p}`, secs(20));
      if (k > 0)
        yield* a.waitFor(
          when.fn("the one before up", (w) => w.chars[roles.F[k - 1]].y < 500),
          secs(30),
        );
      yield* walkTo(a, THROW_AT - 36);
      a.signal(`ready${me}`);
      yield* beThrown(a, CLIFF + 50, true);
      yield* a.waitSignal(`inPit${roles.U}`, secs(20));
      yield* walkTo(a, spotsC(n)[k]);
    }

    // Home: the lift's riders step off it; those on the plate go first, the rightmost first.
    if (riders.includes(me)) {
      yield* a.waitFor(when.moverAt(1, 1), secs(10));
      yield* walkTo(a, OFF_LIFT[riders.indexOf(me)] ?? CLIFF + 20);
      a.signal(`off${me}`);
    } else {
      for (const r of riders) yield* a.waitSignal(`off${r}`, secs(20));
    }
    // Everyone's rank from the right is their spot in the exit; each waits for the one ahead.
    yield* a.waitFor(
      when.fn("all up", (w) => w.chars.every((c) => c.y < 500)),
      secs(10),
    );
    const order = a.world.chars
      .map((c, i) => ({ x: c.x, i }))
      .sort((p, q) => q.x - p.x)
      .map((p) => p.i);
    const r = order.indexOf(me);
    if (r > 0) yield* a.waitFor(when.home(order[r - 1]), secs(15));
    yield* walkTo(a, a.exitSpot(n - 1 - r));
    yield* a.stay();
  },
  solo: function* (p) {
    // The first tosses the second over the first gap, then plays it in the air.
    p.playAs("second");
    yield* walkTo(p, TOSS_AT);
    p.playAs("first");
    yield* walkTo(p, TOSS_AT - 36);
    yield* liftFriend(p, 1, 1);
    yield* p.letGo("toss");
    p.playAs("second");
    yield* flyTo(p, spotsB(2)[0]);
    // The bridge is out: the first over it.
    p.playAs("first");
    yield* p.waitFor(when.open(0), secs(5));
    yield* walkTo(p, OFF_BRIDGE);
    // The second throws the first up the cliff, and the first catches the lip and climbs.
    p.playAs("second");
    yield* walkTo(p, THROW_AT);
    p.playAs("first");
    yield* walkTo(p, THROW_AT - 36);
    p.playAs("second");
    yield* liftFriend(p, 0, -1);
    yield* p.holding(p.face(1));
    yield* p.letGo("throw");
    p.playAs("first");
    yield* flyTo(p, CLIFF + 50, true);
    // The second down onto the lift, and the first onto plate c: up it comes.
    p.playAs("second");
    yield* walkTo(p, LIFT_SPOTS[0]);
    p.playAs("first");
    yield* walkTo(p, spotsC(2)[0]);
    yield* p.waitFor(when.moverAt(1, 1), secs(10));
    p.playAs("second");
    yield* walkTo(p, OFF_LIFT[0]);
    // Home, the first (ahead) first.
    p.playAs("first");
    yield* walkTo(p, p.exitSpot(1));
    p.playAs("second");
    yield* walkTo(p, p.exitSpot(0));
    yield* p.stay();
  },
};

export default heaveHoSolution;
