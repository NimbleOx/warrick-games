// The solution to "going-up" (level 8): see the level's own comment for the puzzle. For N
// characters (slot 0 is the leftmost at the start):
//
// - "Holders" H (slot 0; for 4, slots 0 and 1) hold plate a while the "riders" R (the rest) ride
//   lift A up. The leftmost rider ("Rb") steps off the lift and waits past plate b while the
//   holders leave a and get on the lift (it comes down as a comes up), then stands on b to bring
//   them up. They hop over Rb and go on.
// - Lift P's riders are the riders but Rb, and the front holder (the one standing furthest right
//   on lift A); the ones on plate p are Rb and, for 4, the other holder. The riders go up and wait
//   on MID, away from m; the ones on p step off (P comes down for them) and get on P; the riders
//   stand on m (P goes up, Q comes down beside m); the ones from P hop over them onto Q; the ones
//   on m step onto Q last, and it goes up as they leave m.
import { secs } from "../../src/shared/constants";
import { IN_JUMP, IN_LEFT, IN_RIGHT } from "../../src/shared/constants";
import { goingUp } from "../../src/shared/levels/08-going-up";
import { when, type Actor, type LevelSolution, type Steps } from "./harness";

const LIFT_A = 0;
const LIFT_P = 1;
const LIFT_Q = 2;

// Beat 1: plate a 60..120 (for 4, 50..130); lift A 650..790; plate b 830..890.
const ON_A_RIDERS = [770, 735, 700]; // the riders on lift A, the rightmost first
const ON_A_HOLDERS = [770, 730]; // the holders on lift A, the one in front first
const PAST_B = 950; // Rb waits here while lift A goes down for the holders
const ON_B = 862;
const HOP_B_AT = 800; // the holders jump over Rb from here
// Beat 2: plate p 1040..1100 (for 4, 1030..1110); lift P 1500..1640; MID from 1640; plate m
// 2080..2140 (for 3 and 4, 2060..2140); lift Q 2140..2280; the top (T) from 2280.
const BEFORE_P = 1300; // P's riders wait here until P is down
const ON_P = [1612, 1572]; // on lift P, the one in front first
const ON_MID = [1950, 1910]; // P's riders wait here on MID, clear of m
const HOP_M_AT = 2010; // the ones from P jump over the ones on m from here
const ON_Q = [2262, 2230, 2196, 2164]; // on lift Q: those from P, then those from m
const HOME = [2510, 2478, 2446, 2414]; // in the exit, in the same order

/** Who does what, for `n` characters. */
function roles(n: number) {
  const holders = n === 4 ? [0, 1] : [0];
  const riders = [...Array(n).keys()].filter((s) => !holders.includes(s)).reverse(); // rightmost first
  const rb = riders[riders.length - 1];
  const front = holders[holders.length - 1]; // furthest right on lift A
  const pRiders = [...riders.filter((s) => s !== rb), front]; // in the order they get on P
  const pHolders = [...holders.filter((s) => s !== front), rb]; // the one in front first
  return { holders, riders, rb, front, pRiders, pHolders };
}

/** Where on plate p, plate a and plate m each stands, by count and place in line. */
const ON_PLATE_A = (n: number, k: number) => (n === 4 ? [72, 108][k] : 90);
const ON_PLATE_P = (n: number, k: number) => (n === 4 ? [1092, 1048][k] : 1070);
const ON_PLATE_M = (n: number, k: number) => (n === 2 ? 2110 : [2120, 2080][k]);

/** Runs to `x` and stops there (within 4, still, on its feet), holding `bits` too. */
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

/** Runs from where it stands, jumps as it crosses `at` and steers to `to`, lands and stops there. */
function hop(a: Actor, at: number, to: number): Steps {
  return a.step(
    `hop(at ${at}, to ${to})`,
    (function* () {
      const dir = to >= a.me.x ? 1 : -1;
      const toward = dir > 0 ? IN_RIGHT : IN_LEFT;
      while (dir * (a.me.x - at) < 0) yield toward;
      yield IN_JUMP | toward;
      for (let i = 0; i < 18 && a.me.vy < 0; i++) yield IN_JUMP | a.steer(to, 2);
      while (a.me.air > 0) yield a.steer(to, 2);
      yield* go(a, to);
    })(),
    secs(10),
  );
}

const waitAll = (a: Actor, names: string[]) => a.waitFor(when.all(...names.map((s) => when.signal(s))), secs(60));

export default {
  level: goingUp,
  team: function* (a) {
    const n = a.count;
    const s = a.slot;
    const { holders, riders, rb, front, pRiders, pHolders } = roles(n);
    const riderSignals = riders.map((r) => `on A ${r}`);
    const holderSignals = holders.map((h) => `on A ${h}`);

    // --- Beat 1: lift A.
    if (riders.includes(s)) {
      // On the lift, the rightmost furthest in.
      const k = riders.indexOf(s);
      if (k > 0) yield* a.waitFor(when.past(riders[k - 1], 600), secs(10));
      yield* go(a, ON_A_RIDERS[k]);
      a.signal(`on A ${s}`);
      yield* a.waitFor(when.moverAt(LIFT_A, 1), secs(20));
      if (s === rb) {
        // Off, past b, so the lift goes down for the holders; then on b to bring them up.
        yield* a.waitFor(when.all(...pRiders.filter((r) => r !== front).map((r) => when.past(r, 1000))), secs(10));
        yield* go(a, PAST_B);
        a.signal("past b");
        yield* waitAll(a, holderSignals);
        yield* go(a, ON_B);
        // Stay on b until the holders are over.
        yield* a.waitFor(when.all(...holders.map((h) => when.past(h, 960))), secs(20));
        yield* a.waitFor(when.all(...holders.map((h) => when.onGround(h))), secs(5));
      } else {
        // On to P (it's down until p is held).
        yield* go(a, BEFORE_P);
        yield* a.waitFor(when.moverAt(LIFT_P, 0), secs(10));
        yield* go(a, ON_P[pRiders.indexOf(s)]);
        a.signal(`on P ${s}`);
      }
    } else {
      // A holder: onto a once the riders are on the lift, then onto the lift once Rb is off b.
      const k = holders.indexOf(s);
      yield* waitAll(a, riderSignals);
      yield* go(a, ON_PLATE_A(n, k));
      yield* a.waitSignal("past b", secs(30));
      yield* go(a, 360 + 40 * k);
      yield* a.waitFor(when.moverAt(LIFT_A, 0), secs(10));
      yield* go(a, ON_A_HOLDERS[holders.length - 1 - k]);
      a.signal(`on A ${s}`);
      yield* a.waitFor(when.moverAt(LIFT_A, 1), secs(20));
      // Over Rb (on b), the one in front first.
      if (s !== front) yield* a.waitFor(when.all(when.past(front, 1200), when.onGround(front)), secs(10));
      if (s === front) {
        yield* hop(a, HOP_B_AT, 1000);
        yield* go(a, BEFORE_P);
        yield* a.waitFor(when.moverAt(LIFT_P, 0), secs(10));
        yield* go(a, ON_P[pRiders.indexOf(s)]);
        a.signal(`on P ${s}`);
      } else {
        yield* hop(a, HOP_B_AT, 1000);
      }
    }

    // --- Beat 2: lifts P and Q.
    const pRiderSignals = pRiders.map((r) => `on P ${r}`);
    if (pHolders.includes(s)) {
      const k = pHolders.indexOf(s);
      yield* waitAll(a, pRiderSignals);
      if (k > 0) yield* a.waitFor(when.past(pHolders[0], ON_PLATE_P(n, 0) - 8), secs(10));
      yield* go(a, ON_PLATE_P(n, k));
      // Off p once the riders are up on MID; on P once it's down.
      yield* waitAll(
        a,
        pRiders.map((r) => `on MID ${r}`),
      );
      if (k > 0) yield* a.waitFor(when.past(pHolders[0], 1300), secs(10));
      yield* go(a, BEFORE_P);
      yield* a.waitFor(when.moverAt(LIFT_P, 0), secs(10));
      yield* go(a, ON_P[k]);
      a.signal(`on P ${s}`);
      // Up (the riders are on m), then over them onto Q, which is down.
      yield* a.waitFor(when.all(when.moverAt(LIFT_P, 1), when.moverAt(LIFT_Q, 0)), secs(20));
      if (k > 0) yield* a.waitSignal(`on Q ${pHolders[0]}`, secs(20));
      yield* hop(a, HOP_M_AT, ON_Q[k]);
      a.signal(`on Q ${s}`);
      yield* a.waitFor(when.moverAt(LIFT_Q, 1), secs(30));
      yield* go(a, HOME[k]);
    } else {
      const k = pRiders.indexOf(s);
      yield* a.waitFor(when.moverAt(LIFT_P, 1), secs(30));
      yield* go(a, ON_MID[k]);
      a.signal(`on MID ${s}`);
      // Onto m once the others are on P: P brings them up, and Q comes down.
      yield* waitAll(
        a,
        pHolders.map((h) => `on P ${h}`),
      );
      yield* go(a, ON_PLATE_M(n, k));
      // Onto Q once they're on it: it goes up as the last steps off m.
      yield* waitAll(
        a,
        pHolders.map((h) => `on Q ${h}`),
      );
      if (k === 0) yield* go(a, ON_Q[2]);
      else yield* hop(a, ON_PLATE_M(n, k) + 8, ON_Q[3]);
      yield* a.waitFor(when.moverAt(LIFT_Q, 1), secs(30));
      if (k > 0) yield* a.waitFor(when.past(pRiders[0], 2300), secs(10));
      yield* go(a, HOME[2 + k]);
    }
    yield* a.stay();
  },
  // Solo: the layout for 2, as the team for 2 does it, one at a time: the first holds a and p and
  // rides lift A and P second; the second rides first and works b and m. A character left
  // standing on a plate keeps it down.
  solo: function* (p) {
    // Lift A: the second rides it up while the first stands on a.
    p.playAs("second");
    yield* go(p, ON_A_RIDERS[0]);
    p.playAs("first");
    yield* go(p, ON_PLATE_A(2, 0));
    p.playAs("second");
    yield* p.waitFor(when.moverAt(LIFT_A, 1), secs(20));
    yield* go(p, PAST_B);
    // The first off a and onto the lift as it comes down; the second on b brings it up.
    p.playAs("first");
    yield* go(p, 360);
    yield* p.waitFor(when.moverAt(LIFT_A, 0), secs(10));
    yield* go(p, ON_A_HOLDERS[0]);
    p.playAs("second");
    yield* go(p, ON_B);
    p.playAs("first");
    yield* p.waitFor(when.moverAt(LIFT_A, 1), secs(20));
    yield* hop(p, HOP_B_AT, 1000);
    // Lift P: the first rides it up while the second stands on p.
    yield* go(p, BEFORE_P);
    yield* go(p, ON_P[0]);
    p.playAs("second");
    yield* go(p, ON_PLATE_P(2, 0));
    p.playAs("first");
    yield* p.waitFor(when.moverAt(LIFT_P, 1), secs(20));
    yield* go(p, ON_MID[0]);
    // The second off p and onto P as it comes down; the first on m brings it up, and Q down.
    p.playAs("second");
    yield* go(p, BEFORE_P);
    yield* p.waitFor(when.moverAt(LIFT_P, 0), secs(10));
    yield* go(p, ON_P[0]);
    p.playAs("first");
    yield* go(p, ON_PLATE_M(2, 0));
    p.playAs("second");
    yield* p.waitFor(when.all(when.moverAt(LIFT_P, 1), when.moverAt(LIFT_Q, 0)), secs(20));
    yield* hop(p, HOP_M_AT, ON_Q[0]);
    // The first off m onto Q, and up it goes.
    p.playAs("first");
    yield* go(p, ON_Q[2]);
    yield* p.waitFor(when.moverAt(LIFT_Q, 1), secs(20));
    yield* go(p, HOME[2]);
    p.playAs("second");
    yield* go(p, HOME[0]);
    yield* p.stay();
  },
} satisfies LevelSolution;
