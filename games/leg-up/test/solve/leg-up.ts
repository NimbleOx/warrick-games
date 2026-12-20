// The solution to "leg-up". Roles, for n characters (slots 0..n-1, left to right at the start):
// the last slot is the step, at the wall and again at the shelf, and goes through the door to
// hold f. The one before it (n-2) climbs the wall on the step's head and offers the hand there.
// Everyone else is pulled up by that hand, the step first. On the upper floor they wait in a row
// before the shelf, in the order they'll climb it, and each in turn climbs it from the step's
// head. Nobody ever has to get past anybody.
import { IN_GRAB, IN_JUMP, IN_RIGHT, secs } from "../../src/shared/constants";
import { legUp } from "../../src/shared/levels/03-leg-up";
import { H_HANG, H_LEDGE, H_NONE } from "../../src/shared/types";
import { walkTo } from "./first-steps";
import { when, type Actor, type LevelSolution, type Steps } from "./harness";

const WALL = 600;
const UPPER = 650;
const SHELF = 1000;
const SHELF_END = 1160;
const SHELF_TOP = 500;
const DOOR = 1400;
const PLATE_F = 1700;
const AT_WALL = WALL - 16;
const OFFER_WALL = WALL + 16;
const AT_SHELF = SHELF - 16;
const BEFORE_DOOR = DOOR - 40;

/** Standing on something with its feet at `top`. */
const stoodAt = (a: Actor, slot: number, top: number) => {
  const c = a.char(slot);
  return c.air === 0 && c.dead === 0 && Math.abs(c.y + c.hh - top) < 2;
};

/** Offering a hand: standing, grab held, hands empty, facing left. */
const offering = (slot: number) =>
  when.fn(`p${slot} offering a hand`, (w) => {
    const c = w.chars[slot];
    return c.air === 0 && c.hk === H_NONE && (c.bits & IN_GRAB) !== 0 && c.face < 0;
  });

/** From a little left of it, runs at the step (standing against a wall), jumps onto its head, catches the lip and climbs. */
function headUp(a: Actor, step: number, lipX: number, top: number): Steps {
  return a.step(
    `headUp(on p${step})`,
    (function* () {
      const s = a.char(step);
      yield 0;
      while (a.me.x < s.x - 44) yield IN_RIGHT;
      for (let i = 0; i < 14; i++) yield IN_JUMP | IN_RIGHT;
      while (!(a.me.air === 0 && a.me.on === step)) yield IN_RIGHT;
      for (let i = 0; i < 4; i++) yield IN_RIGHT;
      for (let i = 0; i < 14 && a.me.hk !== H_LEDGE; i++) yield IN_JUMP | IN_RIGHT | IN_GRAB;
      while (a.me.hk !== H_LEDGE) yield IN_RIGHT | IN_GRAB;
      for (let i = 0; i < 6; i++) yield IN_GRAB;
      while (a.me.hk === H_LEDGE) yield IN_GRAB | IN_JUMP;
      while (!stoodAt(a, a.slot, top)) yield IN_RIGHT;
      while (a.me.x < lipX + 40) yield IN_RIGHT;
    })(),
    secs(6),
  );
}

/** From the foot of a wall, waits for the hand, jumps and catches it, climbs over, and walks on. */
function byHand(a: Actor, from: number, top: number): Steps {
  return a.step(
    `byHand(p${from})`,
    (function* () {
      yield* a.waitFor(offering(from), secs(20));
      for (let i = 0; i < 4; i++) yield 0;
      for (let i = 0; i < 14 && a.me.hk !== H_HANG; i++) yield IN_JUMP | IN_RIGHT | IN_GRAB;
      while (a.me.hk !== H_HANG) yield IN_RIGHT | IN_GRAB;
      for (let i = 0; i < 10; i++) yield IN_GRAB;
      while (a.me.hk === H_HANG) yield IN_GRAB | IN_JUMP;
      while (!(a.me.air === 0 && a.me.y + a.me.hh < top + 2 && a.me.on !== from)) yield IN_RIGHT;
    })(),
    secs(25),
  );
}

/** Stands at `x` facing left with grab held (a hand) until `until`. */
function* lendHand(a: Actor, x: number, until: ReturnType<typeof when.fn>): Steps {
  yield* walkTo(a, x, { tol: 3 });
  yield* a.face(-1);
  yield* a.waitFor(until, secs(40), IN_GRAB);
}

export default {
  level: legUp,
  team: function* (a: Actor) {
    const n = a.count;
    const step = n - 1;
    const first = n - 2;
    /** Everyone but the step, in the order they climb the shelf (right to left as they wait for it). */
    const shelfOrder = [...Array.from({ length: n - 2 }, (_, i) => n - 3 - i), first];
    /** And the order they're pulled up the wall, after the step. */
    const wallOrder = shelfOrder.filter((s) => s !== first);
    const waitSpot = (s: number) => 900 - 40 * shelfOrder.indexOf(s);
    /** Where each stands on the shelf: from its far end in, in the order they climb it. */
    const shelfSpot = (s: number) => SHELF_END - 24 - 40 * shelfOrder.indexOf(s);
    /** Exit spots, by the order they come: the step rightmost, then off the shelf from its far end. */
    const exitIndex = (s: number) => (s === step ? n - 1 : n - 2 - shelfOrder.indexOf(s));
    const upWall = (s: number) => when.fn(`p${s} up the wall`, () => stoodAt(a, s, UPPER) && a.char(s).x > WALL + 60);
    const onShelf = (s: number) => when.fn(`p${s} on the shelf`, () => stoodAt(a, s, SHELF_TOP));

    // Beat 1: the wall.
    if (a.slot === step) {
      yield* walkTo(a, AT_WALL);
      yield* byHand(a, first, UPPER);
      yield* walkTo(a, AT_SHELF);
    } else if (a.slot === first) {
      yield* walkTo(a, AT_WALL - 90);
      yield* a.waitFor(when.at(step, AT_WALL, 4), secs(20));
      yield* headUp(a, step, WALL, UPPER);
      yield* lendHand(a, OFFER_WALL, when.all(...wallOrder.map(upWall), upWall(step)));
      yield* walkTo(a, waitSpot(a.slot));
    } else {
      const k = wallOrder.indexOf(a.slot);
      yield* walkTo(a, AT_WALL - 130 - 40 * k);
      yield* a.waitFor(upWall(k === 0 ? step : wallOrder[k - 1]), secs(40));
      yield* walkTo(a, AT_WALL);
      yield* byHand(a, first, UPPER);
      yield* walkTo(a, waitSpot(a.slot));
    }

    // Beat 2: the shelf.
    const i = shelfOrder.indexOf(a.slot);
    if (a.slot === step) {
      yield* a.waitFor(when.all(...shelfOrder.map(onShelf)), secs(60));
      yield* walkTo(a, BEFORE_DOOR);
      yield* a.waitFor(when.open(0), secs(40));
      yield* walkTo(a, PLATE_F);
      // Off f once everyone is through the door, then home first, to the rightmost spot.
      yield* a.waitFor(when.all(...shelfOrder.map((s) => when.past(s, DOOR + 40))), secs(30));
      yield* walkTo(a, a.exitSpot(exitIndex(a.slot)));
      yield* a.stay();
    } else {
      // Up onto the shelf from the step's head, one at a time, each once the one before is clear.
      if (i === 0) yield* a.waitFor(when.all(when.at(step, AT_SHELF, 4), ...wallOrder.map(upWall)), secs(30));
      else
        yield* a.waitFor(
          when.all(onShelf(shelfOrder[i - 1]), when.past(shelfOrder[i - 1], shelfSpot(shelfOrder[i - 1]) - 6)),
          secs(30),
        );
      yield* headUp(a, step, SHELF, SHELF_TOP);
      yield* walkTo(a, shelfSpot(a.slot));
      yield* a.waitFor(when.plateDown("f"), secs(30));
      // Off the shelf's far end, the one nearest it first, and through the door to wait for the step to leave f.
      if (i > 0) yield* a.waitFor(when.past(shelfOrder[i - 1], SHELF_END + 60), secs(20));
      yield* walkTo(a, DOOR + 50 + 40 * exitIndex(a.slot));
      yield* a.waitFor(when.past(step, 1820), secs(30));
      yield* walkTo(a, a.exitSpot(exitIndex(a.slot)));
      yield* a.stay();
    }
  },
  solo: function* (p) {
    // The second is the step; the first climbs on its head and lends it a hand.
    p.playAs("second");
    yield* walkTo(p, AT_WALL);
    p.playAs("first");
    yield* walkTo(p, AT_WALL - 90);
    yield* headUp(p, 1, WALL, UPPER);
    yield* walkTo(p, OFFER_WALL, { tol: 3 });
    yield* p.face(-1);
    yield* p.idle(2, IN_GRAB);
    p.playAs("second");
    yield* byHand(p, 0, UPPER);
    yield* walkTo(p, AT_SHELF);
    // The first onto the shelf from the second's head; the door opens.
    p.playAs("first");
    // Its grab is still latched from the hand it lent: press and release it, so it doesn't catch
    // the second in the air on the way up.
    yield IN_GRAB;
    yield 0;
    yield* walkTo(p, 900);
    yield* headUp(p, 1, SHELF, SHELF_TOP);
    yield* walkTo(p, SHELF + 60);
    p.playAs("second");
    yield* p.waitFor(when.open(0), secs(5));
    yield* walkTo(p, PLATE_F);
    // The first off the shelf and through; then each home.
    p.playAs("first");
    yield* walkTo(p, DOOR + 60);
    p.playAs("second");
    yield* walkTo(p, p.exitSpot(1));
    p.playAs("first");
    yield* walkTo(p, p.exitSpot(0));
    yield* p.stay();
  },
} satisfies LevelSolution;
