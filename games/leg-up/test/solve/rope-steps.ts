// Steps the rope levels' scripts share (roped-in, hang-time): catching a lip and climbing it,
// and waiting to be hauled.
import { IN_GRAB, IN_JUMP, IN_LEFT, IN_RIGHT, TICK_HZ } from "../../src/shared/constants";
import { H_LEDGE } from "../../src/shared/types";
import type { Actor, Steps } from "./harness";

export const dirBits = (dir: number): number => (dir > 0 ? IN_RIGHT : dir < 0 ? IN_LEFT : 0);

/** Whether `slot` stands (in play) with its feet at or above `y`, right of `x`. */
export function standsOn(a: Actor, slot: number, y: number, x = -1e9, x1 = 1e9): boolean {
  const c = a.char(slot);
  return c.air === 0 && c.dead === 0 && c.by < 0 && c.y + c.hh <= y + 1 && c.x > x && c.x < x1;
}

/**
 * From standing (on the ground or a head), jumps `dir` with grab held once off the ground,
 * catches the lip of the ledge in front, hangs a moment and climbs onto it (or lands on it
 * outright). Fails if it lands below without catching.
 */
export function leapAndClimb(a: Actor, dir: -1 | 1, top: number): Steps {
  return a.step(
    `leapAndClimb(${dir > 0 ? "right" : "left"})`,
    (function* () {
      while (a.me.air !== 0) yield 0;
      yield dirBits(dir);
      yield IN_JUMP | dirBits(dir);
      let t = 0;
      while (a.me.hk !== H_LEDGE) {
        // Clearing it outright (stepping up onto the lip) does as well.
        if (t > 4 && a.me.air === 0 && a.me.y + a.me.hh <= top + 1) return;
        if (t > 4 && a.me.air === 0 && a.me.y + a.me.hh > top + 20) a.fail("landed without catching the lip");
        if (t > 90) a.fail("neither caught the lip nor got up");
        yield (t < 30 ? IN_JUMP : 0) | dirBits(dir) | (a.me.air > 1 ? IN_GRAB : 0);
        t++;
      }
      yield* climbFromHang(a, dir, top);
    })(),
    4 * TICK_HZ,
  );
}

/** Hanging from a lip: hangs a few ticks, then climbs (jump) and lands on top. */
export function climbFromHang(a: Actor, dir: -1 | 1, top: number): Steps {
  return a.step(
    "climb",
    (function* () {
      for (let i = 0; i < 6; i++) yield IN_GRAB | dirBits(dir);
      yield IN_GRAB | IN_JUMP | dirBits(dir);
      while (!(a.me.air === 0 && a.me.y + a.me.hh <= top + 1)) {
        if (a.me.hk !== H_LEDGE && a.me.air === 0) a.fail("fell off the lip as it climbed");
        yield dirBits(dir);
      }
    })(),
    3 * TICK_HZ,
  );
}

/**
 * Walks to `x` and stops on it, like `runTo`, but with fixed braking rather than what the
 * harness learns: a rope's tug (a hauled teammate coming free) teaches `runTo` a huge
 * acceleration, and then it never presses for the last few units.
 */
export function walkTo(a: Actor, x: number, o: { tol?: number; timeout?: number; bits?: number } = {}): Steps {
  const tol = o.tol ?? 4;
  return a.step(
    `walkTo(${Math.round(x)})`,
    (function* () {
      for (;;) {
        const c = a.me;
        const dx = x - c.x;
        if (Math.abs(dx) <= tol && Math.abs(c.vx) < 12 && c.air === 0) return;
        const s = dx > 0 ? 1 : -1;
        const v = c.vx * s;
        const want = Math.abs(dx) <= tol ? 0 : Math.min(300, Math.sqrt(2 * 700 * Math.abs(dx)), 10 * Math.abs(dx) + 20);
        yield (v < want - 10 ? dirBits(s) : v > want + 40 ? dirBits(-s) : 0) | (o.bits ?? 0);
      }
    })(),
    o.timeout ?? 20 * TICK_HZ,
  );
}

/**
 * Runs `dir` and jumps as it passes `at` (the jump held `hold` ticks), on until it lands. From
 * too near `at` it first steps back for a run-up.
 */
export function hopAt(a: Actor, at: number, dir: -1 | 1, hold = 16): Steps {
  return a.step(
    `hopAt(${Math.round(at)})`,
    (function* () {
      if ((a.me.x - at) * dir > -40) yield* walkTo(a, at - 80 * dir, { tol: 8 });
      while (a.me.air !== 0 || (a.me.x - at) * dir < 0) yield dirBits(dir);
      let left = false;
      for (let i = 0; i < hold; i++) {
        yield IN_JUMP | dirBits(dir);
        if (a.me.air > 0) left = true;
      }
      if (!left) a.fail("pressed jump, but didn't leave the ground");
      while (a.me.air !== 0) yield dirBits(dir);
    })(),
    10 * TICK_HZ,
  );
}

/**
 * Steps off an edge to the right (past `offAt`) and swings on the rope: steering with the swing
 * (the way it's moving; the far way when it's still) pumps it higher. Grab is held only near
 * the far ledge (past `grabFrom`), so it catches that ledge's lip and nothing on the way; then
 * it climbs. Done once it stands on the far ledge (`top`, past `lipX`).
 */
export function swingAcross(
  a: Actor,
  o: { offAt: number; grabFrom: number; lipX: number; top: number; timeout?: number },
): Steps {
  return a.step(
    "swingAcross",
    (function* () {
      while (a.me.x < o.offAt) yield IN_RIGHT;
      for (;;) {
        const c = a.me;
        if (c.dead > 0) a.fail("went out while swinging");
        if (c.hk === H_LEDGE) {
          // Hang a moment, then climb; if the rope pulls it back off, it swings on.
          for (let i = 0; i < 6; i++) yield IN_GRAB | IN_RIGHT;
          yield IN_GRAB | IN_JUMP | IN_RIGHT;
          continue;
        }
        if (c.air === 0 && c.x > o.lipX && c.y + c.hh <= o.top + 1) return;
        const dir = c.vx > 20 ? 1 : c.vx < -20 ? -1 : 1;
        yield dirBits(dir) | (c.x > o.grabFrom ? IN_GRAB : 0);
      }
    })(),
    o.timeout ?? 20 * TICK_HZ,
  );
}
