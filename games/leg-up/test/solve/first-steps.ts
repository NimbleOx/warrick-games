// The solution to "first-steps": everyone runs the course on their own, one after another, front
// first (the highest slot starts furthest right), each starting a climb once the one ahead is up
// it, so nobody lands on anybody. Solo: the second (in front) runs it, then the first.
import { IN_GRAB, IN_JUMP, IN_LEFT, IN_RIGHT, secs } from "../../src/shared/constants";
import { firstSteps } from "../../src/shared/levels/01-first-steps";
import { H_LEDGE } from "../../src/shared/types";
import { when, type Actor, type LevelSolution, type Steps } from "./harness";

/** Where the beats are (see the level's comment). */
const HOP_AT = 330;
const PAST_STEP = 640;
const PIT_AT = 800;
const PAST_PIT = 1060;
const LEDGE = 1200;
const LEDGE_TOP = 590;
const LEDGE2 = 1400;
const LEDGE2_TOP = 480;
const GAP_AT = 1740;
const HIGH = 1880;
const HIGH_TOP = 370;

/**
 * From standing (or running) near a wall on the right, jumps holding grab and right until the
 * hands catch a lip, lets jump up, then presses it to climb, and lands on top.
 */
export function* catchAndClimb(a: Actor, top: number): Steps {
  yield* a.step(
    "catchAndClimb",
    (function* () {
      while (a.me.air === 0) yield IN_JUMP | IN_RIGHT | IN_GRAB;
      while (a.me.hk !== H_LEDGE) yield (a.me.vy < 0 ? IN_JUMP : 0) | IN_RIGHT | IN_GRAB;
      yield IN_GRAB;
      yield IN_GRAB | IN_JUMP;
      while (a.me.hk === H_LEDGE) yield IN_GRAB | IN_JUMP;
      while (!(a.me.air === 0 && a.me.y + a.me.hh <= top + 1)) yield IN_RIGHT;
    })(),
    secs(3),
  );
}

/**
 * Walks to `x` and stops on it (within `tol`, still, feet down), holding `bits` too. The
 * harness's `runTo` can stall a few units short after a landing (see the report), so the
 * scripts of levels 1 to 3 use this: it brakes by the distance a stop takes, from its speed.
 */
export function walkTo(a: Actor, x: number, o: { tol?: number; bits?: number; timeout?: number } = {}): Steps {
  const tol = o.tol ?? 4;
  return a.step(
    `walkTo(${Math.round(x)})`,
    (function* () {
      for (;;) {
        const c = a.me;
        const d = x - c.x;
        if (Math.abs(d) <= tol && Math.abs(c.vx) < 15 && c.air === 0) return;
        const brake = (c.vx * c.vx) / (2 * 2400) + tol;
        yield (d > brake ? IN_RIGHT : d < -brake ? IN_LEFT : 0) | (o.bits ?? 0);
      }
    })(),
    o.timeout ?? secs(20),
  );
}

/** Walks to its spot in the exit and stays there. */
export function* walkHome(a: Actor): Steps {
  yield* walkTo(a, a.exitSpot());
  yield* a.stay();
}

/** The whole course for one character, from wherever it starts left of the step. */
function* course(a: Actor, ahead: number | null): Steps {
  const after = (x: number) => (ahead === null ? when.fn("nobody ahead", () => true) : when.past(ahead, x));
  yield* a.waitFor(after(PAST_STEP + 40), secs(10));
  yield* a.runJump(HOP_AT, PAST_STEP - 60, { tol: 10 });
  yield* a.waitFor(after(PAST_PIT + 60), secs(10));
  yield* a.runJump(PIT_AT, PAST_PIT, { tol: 10 });
  yield* a.waitFor(after(LEDGE + 40), secs(10));
  yield* walkTo(a, LEDGE - 20);
  yield* catchAndClimb(a, LEDGE_TOP);
  yield* a.waitFor(after(LEDGE2 + 60), secs(10));
  yield* walkTo(a, LEDGE2 - 20);
  yield* catchAndClimb(a, LEDGE2_TOP);
  yield* a.waitFor(after(HIGH + 40), secs(10));
  yield* walkTo(a, GAP_AT - 120);
  yield* a.runPast(GAP_AT);
  yield* catchAndClimb(a, HIGH_TOP);
}

export default {
  level: firstSteps,
  team: function* (a) {
    yield* course(a, a.slot + 1 < a.count ? a.slot + 1 : null);
    yield* walkHome(a);
  },
  solo: function* (p) {
    p.playAs("second");
    yield* course(p, null);
    yield* walkTo(p, p.exitSpot(1));
    p.playAs("first");
    yield* course(p, null);
    yield* walkHome(p);
  },
} satisfies LevelSolution;
