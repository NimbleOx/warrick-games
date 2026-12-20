// The solution to "roped-in" (see the level's file for the puzzle in words).
//
// Beat 1: the one in front (the last slot) climbs on the next one's head and up the step, then
// walks on to its spot, which hauls the next one up; each hauled one walks on to its own spot,
// which hauls the one after. Beat 2: down the chain, each drops onto the plate's ledge while the
// one behind holds at the edge; the first holds the last of them. Then the holder walks back,
// hauling the next up, who walks back too, hauling the next; then everyone goes home over the
// bridge the plate put out.
import { secs } from "../../src/shared/constants";
import { ropedIn } from "../../src/shared/levels/09-roped-in";
import { when, type Actor, type LevelSolution, type Steps } from "./harness";
import { hopAt, leapAndClimb, standsOn, walkTo } from "./rope-steps";

/** The step's face, its top, and the ground below it. */
const WALL = 900;
const TOP = 496;
/** Where the base stands for the leg-up, and where the climber waits beside it. */
const BASE = 800;
const CLIMBER = 850;
/** The spots on top after beat 1 (by slot): far enough on to haul the one below all the way up. */
const spot1 = (slot: number) => 1250 + 60 * slot;
/** The drop's edge; where a dropper waits at it, and where its holder stands behind it. */
const EDGE = 1600;
const AT_EDGE = 1584;
const HOLD = 1550;
/** Where each waits its turn, behind the holder. */
const queue = (slot: number, n: number) => HOLD - 45 * (n - 2 - slot);
/** Each dropper's spot on the plate's ledge (by slot: 1 nearest the face). */
const ledgeSpot = (slot: number) => 1622 + 36 * (slot - 1);
const LEDGE = 706;
/** Where to jump the hop between the near edge and the bridge. */
const HOP = 1566;
/** Where each walks back to, hauling the one below it up. */
const haulSpot = (slot: number) => 1150 + 70 * slot;

const onTop = (a: Actor, slot: number) => standsOn(a, slot, TOP, WALL);
const onLedge = (a: Actor, slot: number) => standsOn(a, slot, LEDGE, EDGE, EDGE + 200);

/** Everyone up top again after the drop, on the near side. */
const allBackUp = when.fn("everyone back up from the ledge", (w) =>
  w.chars.every((c) => c.air === 0 && c.dead === 0 && c.y + c.hh <= TOP + 1 && c.x > WALL && c.x < EDGE),
);

function* beat1(a: Actor): Steps {
  const n = a.count;
  const climber = n - 1;
  const base = n - 2;
  if (a.slot === climber) {
    yield* walkTo(a, CLIMBER);
    yield* a.waitUntil("the base in place", () => standsOn(a, base, 640, BASE - 6, BASE + 6), secs(10));
    yield* a.jumpTo(a.char(base).x, { tol: 6 });
    a.expect(when.fn("on the base's head", (w) => w.chars[climber].y < w.chars[base].y - 30));
    yield* leapAndClimb(a, 1, TOP);
    a.signal("up");
    yield* walkTo(a, spot1(a.slot), { tol: 8, timeout: secs(10) });
  } else {
    // Line up behind the base, and wait to be hauled up.
    yield* walkTo(a, BASE - 50 * (base - a.slot));
    yield* a.waitUntil("hauled up the step", () => onTop(a, a.slot), secs(20));
    yield* walkTo(a, spot1(a.slot), { tol: 8, timeout: secs(10) });
  }
}

function* beat2(a: Actor): Steps {
  const n = a.count;
  // Everyone is on top: down the chain from the last, each drops onto the ledge.
  if (a.slot === 0) a.signal("all up");
  yield* a.waitSignal("all up", secs(25));
  if (a.slot === n - 1) {
    yield* walkTo(a, AT_EDGE);
  } else {
    // Queue up; my turn comes after the one in front of me has dropped, and I hold it meanwhile.
    yield* walkTo(a, queue(a.slot, n), { tol: 8 });
    if (a.slot < n - 2) {
      yield* a.waitUntil("the one in front dropped", () => a.char(a.slot + 2).x > EDGE, secs(20));
      yield* walkTo(a, HOLD, { tol: 8 });
    }
    yield* a.waitUntil(
      "the one in front on the ledge",
      () => onLedge(a, a.slot + 1) && Math.abs(a.char(a.slot + 1).x - ledgeSpot(a.slot + 1)) < 6,
      secs(15),
    );
    if (a.slot === 0) {
      // The holder: once the plate is down, walk back and haul.
      yield* a.waitFor(when.plateDown("a"), secs(5));
      yield* a.doUntil(allBackUp, walkTo(a, haulSpot(0), { tol: 8, timeout: secs(10) }));
      return;
    }
    yield* walkTo(a, AT_EDGE);
  }
  // Drop onto the ledge and stand on my spot.
  yield* walkTo(a, ledgeSpot(a.slot), { timeout: secs(6) });
  a.expect(onLedge(a, a.slot), "on the ledge");
  // Hauled up once the plate is down; then walk back, hauling the next.
  yield* a.waitUntil("hauled up from the ledge", () => standsOn(a, a.slot, TOP, WALL, EDGE), secs(25));
  if (a.slot < n - 1) yield* a.doUntil(allBackUp, walkTo(a, haulSpot(a.slot), { tol: 8, timeout: secs(10) }));
}

export default {
  level: ropedIn,
  team: function* (a) {
    yield* beat1(a);
    yield* beat2(a);
    yield* a.waitFor(when.open(0), secs(5));
    // Home over the bridge, once the one behind is up (it's on its way after us).
    yield* a.waitFor(allBackUp, secs(25));
    yield* hopAt(a, HOP, 1);
    yield* walkTo(a, a.exitSpot(), { timeout: secs(15) });
    yield* a.stay();
  },
  solo: function* (p) {
    // Beat 1: the first is the base, the second climbs it and hauls it up.
    p.playAs("first");
    yield* walkTo(p, BASE);
    p.playAs("second");
    yield* walkTo(p, CLIMBER);
    yield* p.jumpTo(p.char(0).x, { tol: 6 });
    yield* leapAndClimb(p, 1, TOP);
    yield* walkTo(p, spot1(1), { tol: 8, timeout: secs(10) });
    yield* p.waitUntil("the first hauled up", () => onTop(p, 0), secs(10));
    // Beat 2: the first holds at the edge, the second drops onto the plate's ledge.
    yield* walkTo(p, AT_EDGE);
    p.playAs("first");
    yield* walkTo(p, HOLD);
    p.playAs("second");
    yield* walkTo(p, ledgeSpot(1), { timeout: secs(6) });
    yield* p.waitFor(when.plateDown("a"), secs(3));
    // The first walks back and hauls the second up.
    p.playAs("first");
    yield* walkTo(p, haulSpot(0), { tol: 8, timeout: secs(10) });
    yield* p.waitUntil("the second hauled up", () => standsOn(p, 1, TOP, WALL, EDGE), secs(10));
    // Both home together, the second (in front) leading: the first comes up behind it, then
    // both run, hop onto the bridge as the second reaches the edge, and on into the exit.
    yield* walkTo(p, p.char(1).x - 50);
    yield* p.waitFor(when.open(0), secs(5));
    p.playAs("second");
    p.toggleBoth();
    yield* hopAt(p, HOP, 1);
    yield* walkTo(p, 2280, { timeout: secs(15) });
    yield* p.stay();
  },
} satisfies LevelSolution;
