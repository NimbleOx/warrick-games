// The solution to "the-long-way-up" (see the level's own comment for the beats). With n
// characters, slots 0 to n − 1:
//
// 1. The wall (F1 to F2): n − 1 is the stool. n − 2 down to 0 climb from its head, one at a time;
//    0, the last of them, offers a hand from the edge and the stool climbs it. On F2 they wait in
//    a line from the edge: the first climbers nearest it, then the stool, then 0.
// 2. The pit: the one nearest the edge throws everyone else across, one at a time, each walking
//    up behind it. Each thrown one steers over and stands on T; once they're all on it the bridge
//    slides out and carries the thrower over.
// 3. The lift: the first thrown leads onto plate a (the lift comes down), the thrower last; then
//    they step onto the lift in that order, and the thrower, leaving a, sends it up.
// 4. The ledge: the thrower (off the lift first) sets the crate at the ledge and climbs; the rest
//    follow, nearest first, and go into the exit in the order they got up, left to right.
import { CHAR_W, IN_GRAB, IN_JUMP, IN_LEFT, IN_RIGHT, secs } from "../../src/shared/constants";
import { theLongWayUp } from "../../src/shared/levels/12-the-long-way-up";
import { H_HANG, H_LEDGE } from "../../src/shared/types";
import { when, type Actor, type LevelSolution, type Steps } from "./harness";
import { go, grabAgain, home } from "./moving-day";

/** Mover 0 is the bridge, mover 1 the lift (written up at F4: at its far end, it's down). */
const BRIDGE = 0;
const LIFT = 1;
/** F2's top and the wall's face; F3's near edge; F4's top; the ledge's face (F5's top is 430). */
const F2 = 890;
const WALL = 520;
const F3_EDGE = 1080;
const F4 = 570;
const LEDGE = 880;
const F5 = 430;

/** The stool's spot against the wall; where a climber starts its run at the stool, and jumps. */
const STOOL_AT = WALL - 16;
const CLIMB_FROM = WALL - 100;
const CLIMB_JUMP = WALL - 60;
/** Where the last climber stands to offer the stool a hand: facing back over the edge. */
const OFFER_AT = WALL + 16;
/** On F2: the thrower's spot at the pit's edge, and the line behind it (the next to go at 1). */
const lineAt = (i: number) => (i === 0 ? 800 : 758 - 40 * (i - 1));
/** On F3: the k-th thrown one's spot on T, on plate a, and on the lift (k from 1; the thrower is k = n). */
const onT = (k: number) => 1320 - 36 * (k - 1);
const onA = (k: number) => 1600 - 32 * (k - 1);
const onLift = (k: number) => 1766 - 32 * (k - 1);
/** On F4: where the crate is picked up and set down (against the ledge), and the line for the climb. */
const CRATE_PICK = 1160;
const CRATE_PUT = LEDGE + 60;
const queueAt = (rank: number) => 1000 + 40 * (rank - 1);
const queueFar = (rank: number) => 1240 + 40 * (rank - 1);

/** Who's who, for n characters. */
function roles(n: number) {
  const stool = n - 1;
  /** The order they climb from the stool's head: n − 2 first, 0 (who then offers the hand) last. */
  const climbers = Array.from({ length: n - 1 }, (_, i) => n - 2 - i);
  /** On F2, from the edge back: the first climbers, then the stool, then 0. */
  const line = [...climbers.slice(0, -1), stool, 0];
  const thrower = line[0];
  /** The k-th thrown (from 1) is line[k]. */
  const thrown = line.slice(1);
  /** The order they climb the ledge, and go into the exit (left to right): the thrower, then the thrown, last first. */
  const top = [thrower, ...[...thrown].reverse()];
  return { stool, climbers, line, thrower, thrown, top };
}

/** Rank r's spot in the exit: left to right in the order they got up. */
function exitAt(a: Actor, rank: number): number {
  const e = a.world.level.exit;
  const margin = CHAR_W / 2 + 4;
  return e.x + margin + ((e.w - 2 * margin) * rank) / (a.count - 1);
}

// ---------------------------------------------------------------------------------------------
// Beat 1: the wall.

/** From behind the stool: onto its head, then up the wall. */
function* climbFromHead(a: Actor, stool: number): Steps {
  yield* a.step(
    "climb from the stool's head",
    (function* () {
      yield* go(a, CLIMB_FROM);
      while (a.me.x < CLIMB_JUMP) yield IN_RIGHT;
      for (let i = 0; i < 14; i++) yield IN_JUMP | IN_RIGHT;
      yield* a.waitFor(
        when.fn(`on p${stool}'s head`, (w) => w.chars[a.slot].air === 0 && w.chars[a.slot].on === stool),
        secs(2),
        IN_RIGHT,
      );
      yield* a.idle(4, IN_RIGHT);
      yield* upTheWall(a, 1);
    })(),
  );
}

/** Jumps facing `dir` with grab held, catches the lip, and climbs over it. */
function* upTheWall(a: Actor, dir: 1 | -1): Steps {
  const run = dir > 0 ? IN_RIGHT : IN_LEFT;
  yield* a.step(
    "jump, catch the lip, climb",
    (function* () {
      // Grab is held only once off the ground: pressed on it, it would take the crate underfoot.
      const air = () => (a.me.air > 0 ? IN_GRAB : 0);
      const feet = a.me.y + a.me.hh;
      yield run;
      for (let i = 0; i < 14; i++) yield IN_JUMP | run | air();
      // Caught the lip; or (from a crate, which is high enough) landed on top without needing to.
      const over = when.fn(
        "landed on top",
        (w) => w.chars[a.slot].air === 0 && w.chars[a.slot].y + w.chars[a.slot].hh < feet - 60,
      );
      yield* a.waitFor(when.any(when.holding(a.slot, H_LEDGE), over), secs(1), run | IN_GRAB);
      if (a.me.hk === H_LEDGE) {
        yield* a.idle(6, IN_GRAB);
        yield* a.idle(1, IN_GRAB | IN_JUMP);
        yield* a.idle(30, run);
      }
      yield* a.land();
    })(),
  );
}

/** The stool, from the ground: jumps for the offered hand, hangs, and climbs over. */
function* climbTheHand(a: Actor): Steps {
  yield* a.step(
    "climb the hand",
    (function* () {
      yield* a.idle(4);
      yield IN_RIGHT | IN_GRAB;
      for (let i = 0; i < 14; i++) yield IN_JUMP | IN_RIGHT | IN_GRAB;
      yield* a.waitFor(when.holding(a.slot, H_HANG), secs(1), IN_RIGHT | IN_GRAB);
      yield* a.idle(10, IN_GRAB);
      yield* a.idle(1, IN_GRAB | IN_JUMP);
      yield* a.idle(40, IN_RIGHT);
      yield* a.land();
    })(),
  );
}

/** The offerer: back to the edge, facing over it, ready to hold grab. */
function* toTheEdge(a: Actor): Steps {
  yield* go(a, OFFER_AT);
  yield* a.face(-1);
}

const upOnF2 = (slot: number) =>
  when.fn(
    `p${slot} up on F2`,
    (w) => w.chars[slot].air === 0 && w.chars[slot].y + w.chars[slot].hh <= F2 + 1 && w.chars[slot].x > WALL,
  );

// ---------------------------------------------------------------------------------------------
// Beat 2: the pit.

/** Thrown: (waits to be picked up and thrown, unless it has been,) steers on over the pit and lands on F3. */
function* flyOver(a: Actor, pickedUp = false): Steps {
  if (!pickedUp) yield* a.waitFor(when.carried(a.slot), secs(15));
  yield* a.step(
    "fly over the pit",
    (function* () {
      yield* a.waitFor(when.not(when.carried(a.slot)), secs(5));
      while (a.me.air > 0 || a.me.x < F3_EDGE) yield IN_RIGHT;
    })(),
    secs(3),
  );
}

/** The thrower: picks up the teammate behind it, turns to the pit and tosses them. */
function* throwOne(a: Actor, who: number): Steps {
  yield* a.step(
    `throw p${who} over`,
    (function* () {
      yield* a.waitFor(when.all(when.signal(`ready ${who}`), when.onGround(who)), secs(10));
      // Steps up to them (they stop where they stop), picks them up, and steps back to the edge.
      yield* go(a, a.char(who).x + CHAR_W + 6);
      yield* a.face(-1);
      yield* grabAgain(a);
      a.expect(when.carried(who));
      yield* a.holding(a.idle(20));
      yield* a.holding(go(a, lineAt(0), { tol: 5 }));
      yield* a.holding(a.face(1));
      yield* a.letGo("toss");
      yield* a.waitFor(when.not(when.carried(who)), secs(1));
    })(),
  );
}

// ---------------------------------------------------------------------------------------------
// Beat 4: the ledge.

/** The first up: takes the crate to the ledge and sets it against it. */
function* setTheCrate(a: Actor): Steps {
  yield* a.step(
    "set the crate at the ledge",
    (function* () {
      yield* go(a, CRATE_PICK);
      yield* a.face(-1);
      yield* a.grab();
      yield* a.holding(a.idle(15));
      yield* a.holding(go(a, CRATE_PUT, { tol: 4 }));
      yield* a.holding(a.face(-1));
      yield* a.letGo("put");
    })(),
  );
}

/** A short hop onto something low (the crate), steering to `x`, and a stop on it. */
function* hopTo(a: Actor, x: number): Steps {
  yield* a.step(
    `hop to ${Math.round(x)}`,
    (function* () {
      const side = () => (Math.abs(x - a.me.x) < 3 ? 0 : x < a.me.x ? IN_LEFT : IN_RIGHT);
      for (let i = 0; i < 10; i++) yield IN_JUMP | side();
      while (a.me.air > 0) yield side();
      yield* go(a, x, { tol: 4 });
    })(),
    secs(3),
  );
}

/** Onto the crate against the ledge, and up. */
function* climbFromCrate(a: Actor): Steps {
  yield* a.step(
    "onto the crate and up the ledge",
    (function* () {
      yield* go(a, CRATE_PUT, { tol: 4 });
      yield* hopTo(a, a.world.boxes[0].x + 2);
      a.expect(a.me.y + a.me.hh < F4 - 30, "standing on the crate");
      yield* a.face(-1);
      yield* upTheWall(a, -1);
      yield* a.waitUntil(
        "up on the ledge",
        (w) => w.chars[a.slot].air === 0 && w.chars[a.slot].y + w.chars[a.slot].hh <= F5 + 1,
        secs(1),
        IN_LEFT,
      );
    })(),
  );
}

export default {
  level: theLongWayUp,
  team: function* (a) {
    const n = a.count;
    const r = roles(n);
    const me = a.slot;
    const lineIndex = r.line.indexOf(me);

    // 1. The wall.
    if (me === r.stool) {
      yield* go(a, STOOL_AT);
      a.signal("stool");
      yield* a.waitSignal("hand", secs(60));
      yield* climbTheHand(a);
    } else {
      const turn = r.climbers.indexOf(me);
      yield* a.waitFor(turn === 0 ? when.signal("stool") : upOnF2(r.climbers[turn - 1]), secs(60));
      yield* climbFromHead(a, r.stool);
      if (me === 0) {
        yield* toTheEdge(a);
        a.signal("hand");
        yield* a.waitFor(upOnF2(r.stool), secs(10), IN_GRAB);
      }
    }
    yield* go(a, lineAt(lineIndex));

    // 2. The pit.
    if (me === r.thrower) {
      for (const who of r.thrown) {
        yield* throwOne(a, who);
        yield* a.face(-1);
      }
      yield* a.waitFor(when.open(BRIDGE), secs(10));
      yield* go(a, F3_EDGE + 24, { tol: 6 });
      a.signal("over");
    } else {
      const k = lineIndex;
      if (k > 1) {
        yield* a.waitFor(when.past(r.thrown[k - 2], F3_EDGE), secs(30));
        yield* go(a, lineAt(1));
      }
      a.signal(`ready ${me}`);
      yield* flyOver(a);
      yield* go(a, onT(k));
      yield* a.waitSignal("over", secs(30));
    }

    // 3. The lift.
    const k = me === r.thrower ? n : lineIndex;
    const ahead = k === 1 ? -1 : k === n ? r.thrown[n - 2] : r.thrown[k - 2];
    if (ahead >= 0) yield* a.waitFor(when.past(ahead, onA(k - 1) - 10), secs(10));
    yield* go(a, onA(k));
    if (me === r.thrower) a.signal("all on a");
    yield* a.waitFor(when.all(when.signal("all on a"), when.moverAt(LIFT, 1)), secs(10));
    if (ahead >= 0) yield* a.waitFor(when.at(ahead, onLift(k - 1), 6), secs(10));
    yield* go(a, onLift(k));
    yield* a.waitFor(when.moverAt(LIFT, 0), secs(10));

    // 4. The ledge.
    const rank = r.top.indexOf(me);
    if (rank === 0) {
      yield* setTheCrate(a);
      a.signal("crate set");
    } else {
      yield* go(a, queueFar(rank));
      yield* a.waitSignal("crate set", secs(20));
      yield* go(a, queueAt(rank));
      yield* a.waitSignal(`up ${rank - 1}`, secs(20));
    }
    yield* climbFromCrate(a);
    a.signal(`up ${rank}`);
    yield* home(a, exitAt(a, rank));
  },
  solo: function* (p) {
    // For 2: the second is the stool and the thrower, the first climbs, offers the hand, and is thrown.
    p.playAs("second");
    yield* go(p, STOOL_AT);
    p.playAs("first");
    yield* climbFromHead(p, 1);
    yield* toTheEdge(p);
    yield* p.idle(3, IN_GRAB);
    p.playAs("second");
    yield* climbTheHand(p);
    yield* go(p, lineAt(0));
    yield* p.face(-1);
    // The first lets its grab go (it's still held from the offer), walks up behind, and is thrown.
    p.playAs("first");
    yield* p.idle(1, IN_GRAB);
    yield* p.idle(1);
    yield* go(p, lineAt(1));
    p.signal("ready 0");
    p.playAs("second");
    yield* throwOne(p, 0);
    p.playAs("first");
    yield* flyOver(p, true);
    yield* go(p, onT(1));
    // The bridge carries the second over.
    p.playAs("second");
    yield* p.waitFor(when.open(BRIDGE), secs(10));
    yield* go(p, F3_EDGE + 24, { tol: 6 });
    // Both onto a (the lift comes down), then the first onto the lift, then the second.
    p.playAs("first");
    yield* go(p, onA(1));
    p.playAs("second");
    yield* go(p, onA(2));
    yield* p.waitFor(when.moverAt(LIFT, 1), secs(10));
    p.playAs("first");
    yield* go(p, onLift(1));
    p.playAs("second");
    yield* go(p, onLift(2));
    yield* p.waitFor(when.moverAt(LIFT, 0), secs(10));
    // The second sets the crate and climbs; the first follows.
    yield* setTheCrate(p);
    yield* climbFromCrate(p);
    yield* go(p, exitAt(p, 0));
    p.playAs("first");
    yield* go(p, queueAt(1));
    yield* climbFromCrate(p);
    yield* home(p, exitAt(p, 1));
  },
} satisfies LevelSolution;
