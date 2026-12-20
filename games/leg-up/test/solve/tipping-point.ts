// The solution to "tipping-point" (level 7): see the level's own comment for the puzzle. In short,
// for N characters (slot 0 is the leftmost at the start):
//
// 1. The ramp: the others hop onto the seesaw's near half (tipping it), slot 0 stands on its low
//    end, and the others walk up and climb onto L1 one at a time, the rightmost first. Then slot
//    0 fetches the crate, sets it down on the low end, and follows.
// 2. The bridge: the first one up (slot N-1, "G") waits on the bridge's near half, the others
//    behind it, until slot 0 ("H") stands on the near end; G crosses and grips the far end, and
//    the others cross one at a time and hop over G, H last.
// 3. Two beat one: in the order they stand on L2 (right to left), the first ("bottom") walks to
//    the top of the last ramp, the next ("top") climbs onto its head and up onto E, and the rest
//    stand on the low end with the crate. Top lends a hand at E's edge; bottom, then each of the
//    rest (the furthest up the low end first) walk up and take it.
import { secs } from "../../src/shared/constants";
import { IN_GRAB, IN_JUMP, IN_LEFT, IN_RIGHT } from "../../src/shared/constants";
import { tippingPoint } from "../../src/shared/levels/07-tipping-point";
import { H_HANG, H_LEDGE } from "../../src/shared/types";
import { when, type Actor, type LevelSolution, type Steps } from "./harness";

// Beat 1: the start ground ends at 300; the seesaw's pivot is at 620; its high end at ~928; L1's
// lip at 944, 580.
/** Where climber `s` waits on the near half: the rightmost furthest up. */
const s1Wait = (g: number, s: number) => 540 - 50 * (g - s);
const S1_LOW = 336; // the holder, on the low end
const S1_TOP = 910; // the top of the ramp
const L1_LIP = 975; // steer for this, catching L1's lip
const C0_PICK = 98; // stand here facing left to lift the crate (it starts at 44..84)
const C0_PUT = 288; // set it down from here, facing right: it lands on the low end
// Beat 2: the bridge's near end is on L1 at 1160..1180, its far end at 2080, L2 from 2092.
/** Where the others wait on the bridge's near half: G furthest. */
const bridgeWait = (g: number, s: number) => 1440 - 40 * (g - s);
const BRIDGE_HOLD = 1172; // H, on the near end
const GRIP_AT = 2106; // G, on L2, facing left, holding the far end up
const HOP_AT = 2034; // crossers jump from here, over G
// Beat 3: the last seesaw is 2380..2860 (pivot 2620), its low end at L2's level; E's lip at 2868, 254.
const L2_SPOT = [2310, 2270, 2230, 2190]; // where they wait on L2, in the order they'll go
const ONTO_S3 = 2330; // jump here to get over the crates onto the ramp
const S3_TOP = 2832; // bottom stands here
const S3_BEHIND = 2798; // top walks up to here, then onto bottom's head
const S3_HOLD = [2470, 2440]; // the holders, on the low end (the first furthest up)
const E_LIP = 2884;
const E_EDGE = 2886; // top lends a hand from here, facing left
const HOME = [2992, 2962, 2932, 2902]; // spots in the exit, by the order they arrive

/**
 * Runs to `x` and stops there (within 4, still, on its feet), holding `bits` too. The harness's
 * runTo can stall a few units short after a climb (it learns too high an acceleration from the
 * climb's sudden speed), so this one steers by a fixed braking distance instead.
 */
function go(a: Actor, x: number, bits = 0, tol = 4): Steps {
  return a.step(
    `go(${Math.round(x)})`,
    (function* () {
      for (;;) {
        const c = a.me;
        const d = x - c.x;
        if (Math.abs(d) <= tol && Math.abs(c.vx) < 15 && c.air === 0) return;
        const brake = (c.vx * c.vx) / 4000 + tol / 2;
        yield (d > brake ? IN_RIGHT : d < -brake ? IN_LEFT : 0) | bits;
      }
    })(),
    secs(20),
  );
}

/** Jumps (toward `x`, grab held) and catches a lip or a teammate's hand, then climbs up and lands. */
function climbUp(a: Actor, x: number): Steps {
  return a.step(
    `climbUp(toward ${x})`,
    (function* () {
      while (a.me.air > 0 || a.me.dead > 0) yield 0;
      let caught = false;
      let left = false;
      // Rise with jump held, steering, grab held; catch on the way up or down.
      for (let i = 0; i < 120 && !caught; i++) {
        const c = a.me;
        if (c.air > 2) left = true;
        if (c.hk === H_LEDGE || c.hk === H_HANG) caught = true;
        else {
          if (left && c.air === 0) a.fail("landed without catching anything");
          if (!left && i > 20) a.fail("didn't leave the ground");
          // Grab only once off the ground: pressed on it, it would take the seesaw.
          yield (c.air > 0 ? IN_GRAB : 0) | (i < 40 && (i < 2 || c.vy < 0) ? IN_JUMP : 0) | a.steer(x, 1);
        }
      }
      if (!caught) a.fail("caught nothing");
      for (let i = 0; i < 6; i++) yield IN_GRAB;
      yield IN_GRAB | IN_JUMP;
      // Up and over, still moving the way it faces, until it stands on something.
      const dir = a.me.face > 0 ? IN_RIGHT : IN_LEFT;
      yield dir;
      while (a.me.air > 0 || a.me.hk === H_LEDGE || a.me.hk === H_HANG) yield dir;
    })(),
    secs(5),
  );
}

/**
 * Runs from where it stands, jumps as it crosses `at` and steers to `to`, lands and stops there.
 * With `run` false, it walks to `at` first and jumps from a standstill.
 */
function hop(a: Actor, at: number, to: number, run = true): Steps {
  return a.step(
    `hop(at ${at}, to ${to})`,
    (function* () {
      const dir = to >= a.me.x ? 1 : -1;
      const toward = dir > 0 ? IN_RIGHT : IN_LEFT;
      if (run) while (dir * (a.me.x - at) < 0) yield toward;
      else yield* go(a, at);
      yield IN_JUMP | toward;
      for (let i = 0; i < 18 && a.me.vy < 0; i++) yield IN_JUMP | a.steer(to, 2);
      while (a.me.air > 0) yield a.steer(to, 2);
      yield* go(a, to);
    })(),
    secs(10),
  );
}

export default {
  level: tippingPoint,
  team: function* (a) {
    const n = a.count;
    const s = a.slot;
    const G = n - 1;
    // ---- Beat 1: the ramp.
    if (s !== 0) {
      // Onto the near half, rightmost first, so nobody passes anybody.
      if (s < G) yield* a.waitSignal(`on s1 ${s + 1}`, secs(10));
      yield* hop(a, 280, s1Wait(G, s));
      a.signal(`on s1 ${s}`);
      yield* a.waitSignal("holding s1", secs(15));
      if (s < G) yield* a.waitSignal(`up l1 ${s + 1}`, secs(20));
      yield* go(a, S1_TOP);
      yield* climbUp(a, L1_LIP);
      a.signal(`up l1 ${s}`);
      // ---- Beat 2: wait on the bridge's near half.
      yield* go(a, bridgeWait(G, s));
    } else {
      yield* a.waitSignal("on s1 1", secs(10));
      yield* go(a, S1_LOW);
      a.signal("holding s1");
      yield* a.waitSignal("up l1 1", secs(40));
      // Fetch the crate and set it down on the low end.
      yield* a.jumpTo(260);
      yield* go(a, C0_PICK);
      yield* a.face(-1);
      yield* a.grab();
      yield* a.holding(go(a, C0_PUT));
      yield* a.face(1);
      yield* a.letGo("put");
      yield* a.runJump(300, 400);
      yield* go(a, S1_TOP);
      yield* climbUp(a, L1_LIP);
      // ---- Beat 2: hold the bridge's near end.
      yield* go(a, BRIDGE_HOLD);
      a.signal("holding s2");
    }
    // ---- Beat 2: the bridge.
    if (s === G) {
      yield* a.waitSignal("holding s2", secs(30));
      yield* go(a, GRIP_AT);
      yield* a.face(-1);
      yield* a.grab();
      a.signal("gripping");
      yield* a.holding(a.waitSignal("over 0", secs(30)));
      yield* a.letGo();
      yield* go(a, spotOf(n, s));
    } else {
      // Cross in turn: the one nearest the far end first, then on down; H last.
      const after = s === 0 ? (n > 2 ? "over 1" : "gripping") : s === G - 1 ? "gripping" : `over ${s + 1}`;
      yield* a.waitSignal(after, secs(30));
      yield* hop(a, HOP_AT, spotOf(n, s));
      a.signal(`over ${s}`);
    }
    // ---- Beat 3: two beat one.
    const order = l2Order(n);
    const bottom = order[0];
    const top = order[1];
    const holders = order.slice(2);
    if (s === bottom) {
      yield* a.waitSignal("over 0", secs(30));
      yield* hop(a, ONTO_S3, 2540);
      yield* go(a, S3_TOP);
      a.signal("bottom up");
      yield* a.waitSignal("hand", secs(30));
      yield* climbUp(a, E_LIP);
      a.signal("on E 0");
      yield* go(a, HOME[0]);
    } else if (s === top) {
      yield* a.waitSignal("bottom up", secs(30));
      if (holders.length) yield* a.waitSignal(`held ${holders.length - 1}`, secs(30));
      yield* hop(a, ONTO_S3, 2540);
      yield* go(a, S3_BEHIND);
      yield* hop(a, S3_BEHIND, S3_TOP, false);
      yield* climbUp(a, E_LIP);
      yield* go(a, E_EDGE);
      yield* a.face(-1);
      yield* a.idle(2);
      a.signal("hand");
      yield* a.waitFor(when.signal(`on E ${n - 2}`), secs(60), IN_GRAB);
      yield* go(a, HOME[n - 1]);
    } else {
      const k = holders.indexOf(s);
      yield* a.waitSignal("bottom up", secs(30));
      if (k > 0) yield* a.waitSignal(`held ${k - 1}`, secs(10));
      yield* hop(a, ONTO_S3, S3_HOLD[k]);
      a.signal(`held ${k}`);
      yield* a.waitSignal(`on E ${k}`, secs(60));
      yield* go(a, S3_TOP);
      yield* climbUp(a, E_LIP);
      a.signal(`on E ${k + 1}`);
      yield* go(a, HOME[k + 1]);
    }
    yield* a.stay();
  },
  // Solo: the same as for 2, one at a time: the second does what B does, the first what A does.
  // A character left standing keeps its grab, so the second can hold the bridge up, and lend
  // the first a hand at the end, while the player moves the first.
  solo: function* (p) {
    // Beat 1: the second onto the seesaw's near half; the first onto its low end.
    p.playAs("second");
    yield* hop(p, 280, s1Wait(1, 1));
    p.playAs("first");
    yield* go(p, S1_LOW);
    // The second up the ramp and onto L1, then out onto the bridge.
    p.playAs("second");
    yield* go(p, S1_TOP);
    yield* climbUp(p, L1_LIP);
    yield* go(p, bridgeWait(1, 1));
    // The first sets the crate down on the low end, follows, and stands on the bridge's near end.
    p.playAs("first");
    yield* p.jumpTo(260);
    yield* go(p, C0_PICK);
    yield* p.face(-1);
    yield* p.grab();
    yield* p.holding(go(p, C0_PUT));
    yield* p.face(1);
    yield* p.letGo("put");
    yield* hop(p, 300, 400);
    yield* go(p, S1_TOP);
    yield* climbUp(p, L1_LIP);
    yield* go(p, BRIDGE_HOLD);
    // Beat 2: the second across; it grips the far end and keeps hold while the first crosses.
    p.playAs("second");
    yield* go(p, GRIP_AT);
    yield* p.face(-1);
    yield* p.grab();
    p.playAs("first");
    yield* hop(p, HOP_AT, L2_SPOT[0]);
    p.playAs("second");
    yield* p.letGo();
    yield* go(p, L2_SPOT[1]);
    // Beat 3: the first to the top of the ramp; the second onto its head and up onto E.
    p.playAs("first");
    yield* hop(p, ONTO_S3, 2540);
    yield* go(p, S3_TOP);
    p.playAs("second");
    yield* hop(p, ONTO_S3, 2540);
    yield* go(p, S3_BEHIND);
    yield* hop(p, S3_BEHIND, S3_TOP, false);
    yield* climbUp(p, E_LIP);
    yield* go(p, E_EDGE);
    yield* p.face(-1);
    yield* p.idle(4, IN_GRAB);
    // The second keeps its hand out; the first jumps for it.
    p.playAs("first");
    yield* climbUp(p, E_LIP);
    yield* go(p, HOME[0]);
    p.playAs("second");
    yield* go(p, HOME[1]);
    yield* p.stay();
  },
} satisfies LevelSolution;

/** Where slot `s` waits on L2: crossers arrive in the order G, N-2, …, 1, 0. */
function spotOf(n: number, s: number): number {
  const order = l2Order(n);
  return L2_SPOT[order.indexOf(s)];
}
function l2Order(n: number): number[] {
  const o: number[] = [];
  for (let s = n - 2; s >= 1; s--) o.push(s);
  o.push(0, n - 1);
  return o;
}
