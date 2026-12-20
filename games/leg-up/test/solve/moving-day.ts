// The solution to "moving-day" (see the level's own comment for the puzzle). For every count the
// highest slot is the rider: it takes the crate up the lift, throws it up onto W, goes through the door
// and drops to the far side of the tunnel's pit. Everyone else holds L; then the highest of them
// pushes the plank out over the pit, the rider grips its far end, the pusher lets go, and the
// rider drags it across. They cross in order, nearest first, so nobody passes anybody on the way
// to the exit.
//
// It also holds the helpers the finale's script shares (`go`, `grabAgain`, `pressUntil`).
import { IN_GRAB, IN_LEFT, IN_RIGHT, IN_UP, secs } from "../../src/shared/constants";
import { movingDay } from "../../src/shared/levels/11-moving-day";
import { H_NONE } from "../../src/shared/types";
import { when, type Actor, type LevelSolution, type Steps, type When } from "./harness";

// ---------------------------------------------------------------------------------------------
// Helpers.

/** A character stops from a run in about this deceleration; `go` plans its stops on a little less. */
const BRAKE = 2000;

/**
 * Runs to `x` and stops on it, like `runTo`, steering on a fixed braking model with taps for the
 * last few units. (`runTo` learns how hard the character speeds up from what it sees; in an
 * earlier draft of this script, after a crate pickup and a lift ride, it learned a figure so high
 * that it wouldn't press for the last 3 or 4 units and waited there for ever. `go` can't.)
 */
export function go(a: Actor, x: number, o: { tol?: number; bits?: number; timeout?: number } = {}): Steps {
  const tol = o.tol ?? 3;
  return a.step(
    `go(${Math.round(x)})`,
    (function* () {
      for (;;) {
        const c = a.me;
        const dx = x - c.x;
        if (Math.abs(dx) <= tol && Math.abs(c.vx) < 12 && c.air === 0) return;
        const s = dx > 0 ? 1 : -1;
        const v = c.vx * s;
        const stop = v > 0 ? (v * v) / (2 * BRAKE) : 0;
        const left = Math.abs(dx) - tol;
        let b = 0;
        if (left > stop + 2 || (v < 15 && left > 0)) b = s > 0 ? IN_RIGHT : IN_LEFT;
        else if (v > 30 && stop > Math.abs(dx) + 2) b = s > 0 ? IN_LEFT : IN_RIGHT;
        yield b | (o.bits ?? 0);
      }
    })(),
    o.timeout ?? secs(20),
  );
}

/** `go` to its own spot in the exit (or `spot`), and stay there. */
export function* home(a: Actor, spot = a.exitSpot()): Steps {
  yield* go(a, spot, { timeout: secs(30) });
  yield* a.stay();
}

/** Presses grab again and again (a press only takes what's in reach as it goes down) until the hands hold something. */
export function grabAgain(a: Actor, timeout = secs(3)): Steps {
  return a.step(
    "grab (pressing until it holds)",
    (function* () {
      for (let t = 0; a.me.hk === H_NONE; t++) yield t % 4 < 2 ? IN_GRAB : 0;
    })(),
    timeout,
  );
}

/** Holds `bits` until `cond`: pushing or dragging, say. */
export function pressUntil(a: Actor, label: string, cond: When, bits: number, timeout: number): Steps {
  return a.step(label, a.doUntil(cond, a.stay(bits)), timeout);
}

// ---------------------------------------------------------------------------------------------
// The level.

/** Mover 0 is the lift, mover 1 the door; box 0 the crate, box 1 the plank. */
const LIFT = 0;
const DOOR = 1;
const PLANK = 1;
const PLANK_HALF = 120;
/** Where the rider stops to pick up the crate (facing it), stands on the lift, and throws the crate up onto W's shelf (from 55 to 110 short of it works). */
const CRATE_PICK = 422;
const ON_LIFT = 690;
const THROW_AT = 1320;
/** The pit's near and far edges, in the tunnel. */
const NEAR = 1300;
const FAR = 1460;
/** Where the rider waits for the plank (facing it, across the pit), and where the pusher grips it. */
const CATCH_AT = FAR + 16;
const PUSH_FROM = 784;
/** A holder's spot on L: slot by slot from its left end. */
const onL = (slot: number) => 110 + 40 * slot;
/** Off L, short of the lift: where the holders wait for the lift to come down. */
const OFF_L = 420;

/** The plank's far end is out over the pit, in reach of the rider. */
const endOut = when.fn("the plank's end out over the pit", (w) => w.boxes[PLANK].x + PLANK_HALF >= FAR - 4);
/** The plank lies across the pit, its middle over the middle. */
const across = when.fn("the plank across the pit", (w) => w.boxes[PLANK].x >= (NEAR + FAR) / 2);

/** The rider: picks up the crate and carries it onto the lift. */
function* crateAboard(a: Actor): Steps {
  yield* a.step(
    "take the crate onto the lift",
    (function* () {
      yield* go(a, CRATE_PICK);
      yield* a.face(1);
      yield* a.grab();
      yield* a.holding(go(a, ON_LIFT, { tol: 8 }));
    })(),
  );
}

/** The rider, on the lift with the crate: up, and the crate onto W. */
function* rideUp(a: Actor): Steps {
  yield* a.step(
    "ride up, throw the crate up onto W",
    (function* () {
      yield* a.holding(a.waitFor(when.open(LIFT), secs(10)));
      yield* a.holding(go(a, THROW_AT, { tol: 5 }));
      yield* a.holding(a.face(1));
      yield* a.letGo("throw");
      yield* a.waitFor(when.plateDown("W"), secs(2));
    })(),
  );
}

/** The rider again: through the open door, off the loft, into the tunnel to wait across the pit. */
function* toFarSide(a: Actor): Steps {
  yield* a.step(
    "through the door and down to the far side",
    (function* () {
      yield* a.waitFor(when.open(DOOR), secs(5));
      yield* a.runPast(1720);
      yield* a.land();
      yield* go(a, CATCH_AT, { tol: 4 });
      yield* a.face(-1);
    })(),
  );
}

/** A holder off L, then (once the lift is down) the pusher grips the plank's near end and pushes it out over the pit. */
function* pushOut(a: Actor): Steps {
  yield* a.step(
    "push the plank out over the pit",
    (function* () {
      yield* go(a, OFF_L, { tol: 8 });
      yield* a.waitFor(when.shut(LIFT), secs(10));
      yield* go(a, PUSH_FROM, { tol: 4 });
      yield* a.face(1);
      yield* a.grab();
      yield* a.holding(pressUntil(a, "push", endOut, IN_RIGHT, secs(15)));
    })(),
  );
}

/** The rider grips the plank's far end and lifts it clear of the far edge. */
function* catchEnd(a: Actor): Steps {
  yield* a.step(
    "grip the plank's far end",
    (function* () {
      yield* a.waitFor(endOut, secs(20));
      yield* grabAgain(a);
      yield* a.holding(a.idle(10, IN_UP));
    })(),
  );
}

/** The rider drags the plank across (hands up, walking backwards), then lets go. */
function* dragAcross(a: Actor): Steps {
  yield* a.step(
    "drag the plank across",
    (function* () {
      // Walks only while its hands are close to the plank's end, so it never pulls hard enough
      // for the grip to slip (the plank drags on the floor and is slower than a walk).
      yield* a.holding(
        a.step(
          "drag",
          (function* () {
            while (!across.holds({ world: a.world, signals: new Map() })) {
              const lead = a.me.x - (a.world.boxes[PLANK].x + PLANK_HALF + 16);
              yield IN_UP | (lead < 6 ? IN_RIGHT : 0);
            }
          })(),
          secs(8),
        ),
      );
      yield* a.idle(20);
    })(),
  );
}

export default {
  level: movingDay,
  team: function* (a) {
    const n = a.count;
    const rider = n - 1;
    const pusher = n - 2;
    if (a.slot === rider) {
      yield* crateAboard(a);
      a.signal("aboard");
      yield* rideUp(a);
      a.signal("up");
      yield* toFarSide(a);
      yield* catchEnd(a);
      a.signal("gripped");
      yield* a.holding(a.waitSignal("let go", secs(3), IN_UP));
      yield* dragAcross(a);
      a.signal("laid");
      yield* home(a);
    } else {
      yield* a.step(
        "hold L",
        (function* () {
          yield* a.waitSignal("aboard", secs(10));
          yield* go(a, onL(a.slot));
          yield* a.waitSignal("up", secs(20));
        })(),
      );
      if (a.slot === pusher) {
        yield* pushOut(a);
        yield* a.holding(a.waitSignal("gripped", secs(10)));
        yield* a.letGo();
        a.signal("let go");
        yield* go(a, PUSH_FROM + 380, { tol: 8 });
        yield* a.waitSignal("laid", secs(10));
        yield* a.waitFor(when.past(rider, 1700), secs(10));
      } else {
        // Behind the pusher, then over the plank after the one in front.
        yield* go(a, OFF_L - 40 * (pusher - a.slot), { tol: 8 });
        yield* a.waitFor(when.shut(LIFT), secs(10));
        yield* go(a, PUSH_FROM - 40 * (pusher - a.slot) - 40, { tol: 8 });
        yield* a.waitSignal("laid", secs(30));
        yield* a.waitFor(when.past(a.slot + 1, FAR + 40), secs(15));
      }
      yield* home(a);
    }
  },
  solo: function* (p) {
    // The second is the rider, the first holds L.
    p.playAs("second");
    yield* crateAboard(p);
    p.playAs("first");
    yield* go(p, onL(0));
    p.playAs("second");
    yield* rideUp(p);
    yield* toFarSide(p);
    // The first off L, to the plank, and pushes it out; the second grips its far end.
    p.playAs("first");
    yield* pushOut(p);
    p.playAs("second");
    yield* catchEnd(p);
    // The first lets go; the second drags it across and makes room.
    p.playAs("first");
    yield* p.letGo();
    p.playAs("second");
    yield* dragAcross(p);
    yield* go(p, p.exitSpot(1));
    p.playAs("first");
    yield* home(p, p.exitSpot(0));
  },
} satisfies LevelSolution;
