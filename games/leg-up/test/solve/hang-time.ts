// The solution to "hang-time" (see the level's file for the puzzle in words).
//
// Beat 1: the one in front swings across from the perch while the next holds; then, down the
// chain, each steps off the perch's edge and the ones across walk on, hauling them up the far
// wall (each hangs between the one still on the perch and the ones across, until it's up).
// Beat 2: down the chain the droppers walk into the shaft onto its plate while the ones behind
// hold; then the holders walk back, hauling them out, each hauled one helping with the next; then
// everyone runs over the shaft's mouth, through the door the plate opened, home.
import { secs } from "../../src/shared/constants";
import { hangTime } from "../../src/shared/levels/10-hang-time";
import { when, type Actor, type LevelSolution, type Player, type Steps } from "./harness";
import { hopAt, standsOn, swingAcross, walkTo } from "./rope-steps";

/** The perch: its top, its edge, and where each waits on it (the one in front at the edge). */
const PERCH_TOP = 560;
const PERCH_EDGE = 860;
const perchSpot = (slot: number, n: number) => 846 - 40 * (n - 1 - slot);
/** Stepping off: walk to here. */
const OFF = 900;
/** The far ledge: its lip and top; grab is held from here on in a swing; where the swinger waits. */
const FAR = 1120;
const FAR_TOP = 760;
const GRAB_FROM = 1040;
const LANDED = 1160;
/** The holder steps up to the edge once the one in front is this far on (it needs the rope to climb). */
const NEARLY = 1060;
/** Where each walks to, hauling the one below up the far wall. */
const haulOn = (slot: number, n: number) => 1700 - 45 * (n - 1 - slot);
/** The shaft: its mouth, where each queues before it, the plate's two spots, its floor. */
const SHAFT = 1760;
const SHAFT_R = 1840;
const queue = (slot: number, n: number) => 1746 - 40 * (n - 1 - slot);
const FLOOR = 1060;
/** Where each walks back to, hauling the ones in the shaft out. */
const haulBack = (slot: number) => 1240 + 40 * slot;
/** Where to jump the shaft's mouth on the way home. */
const HOP = 1730;

const onFar = (a: Actor, slot: number) => standsOn(a, slot, FAR_TOP, FAR, SHAFT);
const stepped = (a: Actor, slot: number) => a.char(slot).x > PERCH_EDGE + 10 && a.char(slot).y > PERCH_TOP;
const inShaft = (a: Actor, slot: number) =>
  standsOn(a, slot, FLOOR + 8, SHAFT, SHAFT_R) && a.char(slot).y + a.char(slot).hh > FLOOR - 20;

/** Everyone across the gap, standing on the far ledge. */
const allAcross = when.fn("everyone across", (w) =>
  w.chars.every((c) => c.air === 0 && c.dead === 0 && c.y + c.hh <= FAR_TOP + 1 && c.x > FAR && c.x < SHAFT),
);
/** Everyone out of the shaft again. */
const allOut = when.fn("everyone out of the shaft", (w) =>
  w.chars.every((c) => c.air === 0 && c.dead === 0 && c.y + c.hh <= FAR_TOP + 1 && c.x > FAR && c.x < SHAFT),
);

/** The droppers, in the order they drop, and the plate spot each takes. */
const droppers = (n: number): number[] => (n === 2 ? [1] : [n - 1, n - 2]);
const dropSpot = (i: number) => (i === 0 ? 1812 : 1778);

/** Walks off the perch's edge, and lets the rope have it. */
function stepOff(a: Actor): Steps {
  return a.doUntil(
    when.fn(`p${a.slot} off the perch`, () => stepped(a, a.slot)),
    walkTo(a, OFF),
  );
}

function* beat1(a: Actor): Steps {
  const n = a.count;
  const k = a.slot;
  yield* walkTo(a, perchSpot(k, n), { tol: 6 });
  if (k === n - 1) {
    // The swinger: once the holder is in place.
    yield* a.waitUntil("the holder in place", () => standsOn(a, k - 1, PERCH_TOP, perchSpot(k - 1, n) - 8), secs(10));
    yield* swingAcross(a, { offAt: OFF - 20, grabFrom: GRAB_FROM, lipX: FAR, top: FAR_TOP });
    yield* walkTo(a, LANDED, { tol: 8 });
  } else {
    // Hold while the one in front goes; step up to the edge to give it rope once it's nearly
    // across (or, after the swing, once it has stepped off); then my turn.
    yield* a.waitUntil(`p${k + 1} nearly across`, () => a.char(k + 1).x > NEARLY, secs(25));
    yield* walkTo(a, perchSpot(n - 1, n), { tol: 6 });
    yield* a.waitUntil(`p${k + 1} across`, () => onFar(a, k + 1), secs(25));
    yield* stepOff(a);
    yield* a.waitUntil("hauled up the far wall", () => onFar(a, k), secs(20));
  }
  a.signal(`across ${k}`);
  // Haul everyone after me across: walk on whenever one has stepped off, until they're up.
  for (let j = k - 1; j >= 0; j--) {
    yield* a.waitUntil(`p${j} stepped off`, () => stepped(a, j), secs(30));
    yield* a.doUntil(
      when.fn(`p${j} up`, () => onFar(a, j)),
      walkTo(a, haulOn(k, n), { tol: 8, timeout: secs(15) }),
    );
  }
  yield* a.waitFor(allAcross, secs(30));
}

function* beat2(a: Actor): Steps {
  const n = a.count;
  const k = a.slot;
  const drops = droppers(n);
  const i = drops.indexOf(k);
  if (i >= 0) {
    yield* walkTo(a, queue(k, n), { tol: 6 });
    // A dropper: after the one before me is on the plate.
    if (i > 0) yield* a.waitUntil(`p${drops[i - 1]} on the plate`, () => inShaft(a, drops[i - 1]), secs(15));
    yield* walkTo(a, queue(n - 1, n), { tol: 6 });
    yield* a.doUntil(
      when.fn("on the shaft's floor", () => inShaft(a, k) && Math.abs(a.me.x - dropSpot(i)) < 8),
      walkTo(a, dropSpot(i), { timeout: secs(6) }),
    );
    a.expect(inShaft(a, k), "on the shaft's floor");
    yield* a.waitUntil("hauled out", () => onFar(a, k), secs(30));
  } else {
    // A holder (or behind one): up to the shaft (unless it's done by then), and once the plate
    // is down, walk back.
    yield* a.doUntil(when.plateDown("a"), walkTo(a, queue(k, n), { tol: 6 }));
    yield* a.waitFor(when.plateDown("a"), secs(25));
  }
  yield* a.doUntil(allOut, walkTo(a, haulBack(k), { tol: 8, timeout: secs(15) }));
  yield* a.waitFor(allOut, secs(30));
}

function* swingSolo(p: Player): Steps {
  // Both onto the perch: the second (in front) at the edge, the first holding behind it.
  p.playAs("second");
  yield* walkTo(p, perchSpot(1, 2));
  p.playAs("first");
  yield* walkTo(p, perchSpot(0, 2));
  // The second swings across.
  p.playAs("second");
  yield* p.doUntil(
    when.fn("nearly across", () => p.char(1).x > NEARLY),
    swingAcross(p, { offAt: OFF - 20, grabFrom: GRAB_FROM, lipX: FAR, top: FAR_TOP }),
  );
  // The first steps up to the edge to give it rope to climb.
  p.playAs("first");
  yield* walkTo(p, perchSpot(1, 2));
  p.playAs("second");
  yield* swingAcross(p, { offAt: OFF - 20, grabFrom: GRAB_FROM, lipX: FAR, top: FAR_TOP });
  yield* walkTo(p, LANDED, { tol: 8 });
  // The first steps off; the second walks on and hauls it up.
  p.playAs("first");
  yield* stepOff(p);
  yield* p.waitUntil("hanging", () => stepped(p, 0) && p.char(0).y > FAR_TOP, secs(5));
  p.playAs("second");
  yield* p.doUntil(
    when.fn("the first up", () => onFar(p, 0)),
    walkTo(p, haulOn(1, 2), { tol: 8, timeout: secs(15) }),
  );
  yield* p.waitUntil("the first up", () => onFar(p, 0), secs(5));
}

function* shaftSolo(p: Player): Steps {
  // The first comes up behind the second; the second to the shaft, the first holding behind.
  p.playAs("first");
  yield* walkTo(p, p.char(1).x - 60, { tol: 8 });
  p.playAs("second");
  yield* walkTo(p, queue(1, 2));
  p.playAs("first");
  yield* walkTo(p, queue(0, 2));
  // The second drops onto the plate; the first walks back and hauls it out.
  p.playAs("second");
  yield* p.doUntil(
    when.fn("on the shaft's floor", () => inShaft(p, 1) && Math.abs(p.char(1).x - dropSpot(0)) < 8),
    walkTo(p, dropSpot(0), { timeout: secs(6) }),
  );
  yield* p.waitFor(when.plateDown("a"), secs(3));
  p.playAs("first");
  yield* walkTo(p, haulBack(0), { tol: 8 });
  yield* p.waitUntil("the second out", () => onFar(p, 1), secs(10));
  // Over the shaft's mouth one at a time, the second first; then both home together.
  p.playAs("second");
  yield* walkTo(p, HOP - 80, { tol: 8 });
  p.playAs("first");
  yield* walkTo(p, HOP - 140, { tol: 8 });
  p.playAs("second");
  yield* hopAt(p, HOP, 1);
  yield* walkTo(p, 1920, { tol: 8 });
  p.playAs("first");
  yield* hopAt(p, HOP, 1);
  yield* walkTo(p, 1870, { tol: 8 });
  p.playAs("second");
  p.toggleBoth();
  yield* walkTo(p, 2440, { timeout: secs(15) });
}

export default {
  level: hangTime,
  team: function* (a) {
    yield* beat1(a);
    yield* beat2(a);
    yield* hopAt(a, HOP, 1);
    yield* walkTo(a, a.exitSpot(), { timeout: secs(15) });
    yield* a.stay();
  },
  solo: function* (p) {
    yield* swingSolo(p);
    yield* shaftSolo(p);
    yield* p.stay();
  },
} satisfies LevelSolution;
