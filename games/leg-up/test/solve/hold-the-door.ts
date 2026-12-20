// The solution to "hold-the-door". The first (slot 0, furthest left) holds the doors for everyone
// else: plate a, then e and g. The second holds b for it; everyone stands on c; and everyone but
// the first stands on h for it at the end. Everyone keeps to slot order left to right, so nobody
// has to get past anybody. Solo is the same for two, one character at a time.
import { secs } from "../../src/shared/constants";
import { holdTheDoor } from "../../src/shared/levels/02-hold-the-door";
import { walkHome, walkTo } from "./first-steps";
import { when, type Actor, type LevelSolution } from "./harness";

const PLATE_A = 100;
const DOOR0 = 560;
const PLATE_B = 680;
/** Where slot k stands on c (left to right in slot order). */
const onC = (k: number) => 940 + 40 * k;
const PLATE_G = 1330;
const PLATE_E = 1450;
/** Where the others wait for door 2, in the room between the doors, and on h (k from 1). */
const beforeD2 = (k: number) => 1500 + 40 * k;
const inRoom = (k: number) => 1660 + 40 * k;
const DOOR3 = 1860;
const onH = (k: number) => 1920 + 40 * k;

const D0 = 0;
const D1 = 1;
const D2 = 2;
const D3 = 3;

export default {
  level: holdTheDoor,
  team: function* (a: Actor) {
    const n = a.count;
    const others = Array.from({ length: n - 1 }, (_, i) => i + 1);
    if (a.slot === 0) {
      // Beat 1: hold a until the second is on b.
      yield* walkTo(a, PLATE_A);
      yield* a.waitFor(when.all(when.plateDown("b"), when.at(1, PLATE_B)), secs(15));
      // Beat 2: through, onto c.
      yield* walkTo(a, onC(0));
      yield* a.waitFor(when.open(D1), secs(15));
      // Beat 3: e until everyone is in the room, then g until they're all on h.
      yield* walkTo(a, PLATE_E);
      yield* a.waitFor(when.all(...others.map((k) => when.past(k, DOOR3 - 200 + 14))), secs(15));
      yield* a.waitFor(when.all(...others.map((k) => when.at(k, inRoom(k), 6))), secs(15));
      yield* walkTo(a, PLATE_G);
      yield* a.waitFor(when.all(when.plateDown("h"), when.open(D2), when.open(D3)), secs(20));
      yield* walkHome(a);
    } else {
      const k = a.slot;
      // Beat 1: through door 0 once a holds it; the second stands on b until the first is through.
      yield* a.waitFor(when.open(D0), secs(15));
      if (k === 1) {
        yield* walkTo(a, PLATE_B);
        yield* a.waitFor(when.past(0, DOOR0 + 60), secs(15));
      }
      // Beat 2: everyone on c.
      yield* walkTo(a, onC(k));
      yield* a.waitFor(when.open(D1), secs(15));
      // Beat 3: wait for door 2, into the room, wait for door 3, onto h.
      yield* walkTo(a, beforeD2(k));
      yield* a.waitFor(when.open(D2), secs(15));
      yield* walkTo(a, inRoom(k));
      yield* a.waitFor(when.open(D3), secs(20));
      yield* walkTo(a, onH(k));
      // Off h once the first is through door 3.
      yield* a.waitFor(when.past(0, DOOR3 + 40), secs(20));
      yield* walkHome(a);
    }
  },
  solo: function* (p) {
    p.playAs("first");
    yield* walkTo(p, PLATE_A);
    p.playAs("second");
    yield* p.waitFor(when.open(D0), secs(5));
    yield* walkTo(p, PLATE_B);
    p.playAs("first");
    yield* walkTo(p, onC(0));
    p.playAs("second");
    yield* walkTo(p, onC(1));
    yield* p.waitFor(when.open(D1), secs(5));
    yield* walkTo(p, beforeD2(1));
    p.playAs("first");
    yield* walkTo(p, PLATE_E);
    p.playAs("second");
    yield* p.waitFor(when.open(D2), secs(5));
    yield* walkTo(p, inRoom(1));
    p.playAs("first");
    yield* walkTo(p, PLATE_G);
    p.playAs("second");
    yield* p.waitFor(when.open(D3), secs(5));
    yield* walkTo(p, onH(1));
    p.playAs("first");
    yield* p.waitFor(when.all(when.open(D2), when.open(D3)), secs(5));
    yield* walkTo(p, p.exitSpot(0));
    p.playAs("second");
    yield* walkHome(p);
  },
} satisfies LevelSolution;
