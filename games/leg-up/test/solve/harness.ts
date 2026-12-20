/// <reference types="node" />
// The tools for writing a level's solution as a script, running it, recording what came out and
// replaying a recording. See CLAUDE.md, "Writing a level", for how they're used.
//
// A solution is a script: one little program per character (or, for solo, one for the player)
// that looks at the world every tick and decides that character's input bits. A program is a
// generator that yields its bits once a tick, built from the helpers here with `yield*`:
//
//   team: function* (a) {
//     if (a.slot === 0) {
//       yield* a.runTo(420); // onto the plate
//       yield* a.waitSignal("through");
//     } else {
//       yield* a.waitFor(when.open(0), secs(5));
//       yield* a.runTo(900);
//       a.signal("through");
//     }
//     yield* a.goHome();
//   }
//
// Scripts play closed loop (they steer by where things are, not by counting ticks), so they
// survive the physics being retuned; a recording is what one run of a script did, tick by tick,
// so it replays exactly. Nothing here uses randomness or the clock: the same script on the same
// sim gives the same recording.
//
// Everything a script reads is the sim's fixed API (`newWorld`, `stepWorld`, `world.chars` and
// the `Char` fields, `world.plates`, `world.movers`, `world.boxes`, `world.done`, `playTicks`), so
// the tools work unchanged whatever physics is inside the sim.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CHAR_W,
  DT,
  IN_DOWN,
  IN_GRAB,
  IN_JUMP,
  IN_LEFT,
  IN_MASK,
  IN_RIGHT,
  IN_UP,
  INTRO_TICKS,
  TICK_HZ,
} from "../../src/shared/constants";
import { buildLevel } from "../../src/shared/level";
import {
  EV_BACK,
  EV_CHECKPOINT,
  EV_DONE,
  EV_GRAB,
  EV_HOME,
  EV_JUMP,
  EV_LET_GO,
  EV_MOVER,
  EV_OUT,
  EV_PLATE,
  newWorld,
  playTicks,
  stepWorld,
} from "../../src/shared/sim";
import { SOLO_START, plays, soloBits, swap, toggleBoth, type SoloLast, type SoloMode } from "../../src/shared/solo";
import type { Char, Count, LevelDef, World } from "../../src/shared/types";
import { H_BOX, H_CHAR, H_HANG, H_LEDGE, H_NONE } from "../../src/shared/types";

// ---------------------------------------------------------------------------------------------
// What a solution is.

/** A program, or a step of one: yields the input bits for each tick, and may return a value. */
export type Steps<T = void> = Generator<number, T, void>;

/** Who plays a level: 2, 3 or 4 characters, or one player on their own on the layout for 2. */
export type Who = Count | "solo";
export const WHOS: readonly Who[] = [2, 3, 4, "solo"];

/** A level's solution: its scripts. One file per level in test/solve/, listed in test/solve/index.ts. */
export interface LevelSolution {
  level: LevelDef;
  /**
   * Each character's program, for 2, 3 and 4: called once per character, with its `Actor`
   * (`a.slot`, `a.count`). Never optional.
   */
  team: (a: Actor) => Steps<unknown>;
  /**
   * The one player's program on the layout for 2, run through `soloBits`. Or `{ none: why }`
   * while a level has no solo solution yet: the tests then list it as skipped, by name.
   */
  solo: ((p: Player) => Steps<unknown>) | { none: string };
}

/** Ticks a step waits by default before it fails. Pass your own: a timeout is a statement of what's expected. */
export const WAIT = 30 * TICK_HZ;
const RUN_WAIT = 20 * TICK_HZ;

// ---------------------------------------------------------------------------------------------
// Conditions on the world, for `waitFor` and `expect`. Each says what it is, for the messages.

/** What a condition sees: the world, and the signals raised so far (name to the tick). */
export interface Scene {
  world: World;
  signals: ReadonlyMap<string, number>;
}

export interface When {
  what: string;
  holds(s: Scene): boolean;
}

function plateIndex(world: World, id: string): number {
  const i = world.level.plates.findIndex((p) => p.id === id);
  if (i < 0)
    throw new ScriptFail(
      `there is no plate called "${id}" (there are: ${world.level.plates.map((p) => p.id).join(", ") || "none"})`,
    );
  return i;
}

function moverOf(world: World, i: number) {
  const m = world.movers[i];
  if (!m) throw new ScriptFail(`there is no mover ${i} (there are ${world.movers.length}, from 0)`);
  return m;
}

const p = (slot: number) => `p${slot}`;

export const when = {
  /** Any test of your own; `what` says what it waits for. */
  fn: (what: string, f: (world: World, s: Scene) => boolean): When => ({ what, holds: (s) => f(s.world, s) }),
  /** Plate `id` is down. */
  plateDown: (id: string): When => ({ what: `plate ${id} down`, holds: (s) => s.world.plates[plateIndex(s.world, id)].on }),
  plateUp: (id: string): When => ({ what: `plate ${id} up`, holds: (s) => !s.world.plates[plateIndex(s.world, id)].on }),
  /** Mover `i` (in the order the level lists them) is at an end: 1 its far end (a door open), 0 where it's written. */
  moverAt: (i: number, end: 0 | 1): When => ({
    what: `mover ${i} at its ${end ? "far" : "near"} end`,
    holds: (s) => moverOf(s.world, i).p === end,
  }),
  /** Mover `i` is all the way to its far end (a door open, a lift up). */
  open: (i: number): When => ({ what: `mover ${i} open`, holds: (s) => moverOf(s.world, i).p === 1 }),
  /** Mover `i` is all the way back where it's written. */
  shut: (i: number): When => ({ what: `mover ${i} shut`, holds: (s) => moverOf(s.world, i).p === 0 }),
  /** Character `slot` is within `tol` of `x`. */
  at: (slot: number, x: number, tol = 8): When => ({
    what: `${p(slot)} at x ${x}`,
    holds: (s) => Math.abs(s.world.chars[slot].x - x) <= tol,
  }),
  /** Character `slot` is right of `x`. */
  past: (slot: number, x: number): When => ({ what: `${p(slot)} past x ${x}`, holds: (s) => s.world.chars[slot].x > x }),
  /** Character `slot` is left of `x`. */
  before: (slot: number, x: number): When => ({ what: `${p(slot)} left of x ${x}`, holds: (s) => s.world.chars[slot].x < x }),
  /** Character `slot`'s feet are above `y` (y runs down). */
  above: (slot: number, y: number): When => ({
    what: `${p(slot)}'s feet above y ${y}`,
    holds: (s) => s.world.chars[slot].y + s.world.chars[slot].hh < y,
  }),
  /** Character `slot` stands on something, in play. */
  onGround: (slot: number): When => ({
    what: `${p(slot)} on the ground`,
    holds: (s) => {
      const c = s.world.chars[slot];
      return c.air === 0 && c.dead === 0 && c.by < 0;
    },
  }),
  /** Character `slot` is carried by a teammate. */
  carried: (slot: number): When => ({ what: `${p(slot)} carried`, holds: (s) => s.world.chars[slot].by >= 0 }),
  /** Character `slot`'s hands hold something (of kind `hk`, an `H_*`, if given). */
  holding: (slot: number, hk?: number): When => ({
    what: `${p(slot)} holding ${hk === undefined ? "something" : holdName(hk)}`,
    holds: (s) => (hk === undefined ? s.world.chars[slot].hk !== H_NONE : s.world.chars[slot].hk === hk),
  }),
  /** Character `slot` has touched checkpoint `cp` (or a later one). */
  checkpoint: (slot: number, cp: number): When => ({
    what: `${p(slot)} at checkpoint ${cp}`,
    holds: (s) => s.world.chars[slot].cp >= cp,
  }),
  /** Character `slot` is inside the exit. */
  home: (slot: number): When => ({ what: `${p(slot)} home`, holds: (s) => s.world.chars[slot].home }),
  allHome: (): When => ({ what: "everyone home", holds: (s) => s.world.chars.every((c) => c.home) }),
  /** Somebody raised the signal `name` (see `Actor.signal`). */
  signal: (name: string): When => ({ what: `signal "${name}"`, holds: (s) => s.signals.has(name) }),
  all: (...ws: When[]): When => ({ what: ws.map((w) => w.what).join(" and "), holds: (s) => ws.every((w) => w.holds(s)) }),
  any: (...ws: When[]): When => ({ what: ws.map((w) => w.what).join(" or "), holds: (s) => ws.some((w) => w.holds(s)) }),
  not: (w: When): When => ({ what: `not (${w.what})`, holds: (s) => !w.holds(s) }),
};

// ---------------------------------------------------------------------------------------------
// Failing.

/** A script failing on purpose (a timeout, an `expect`): the runner adds where everyone was. */
export class ScriptFail extends Error {
  /** The steps the failing program was in, outermost first, as it failed. */
  doing = "";
  who = "";
}

// ---------------------------------------------------------------------------------------------
// A character's program sees the world through an Actor, and is built from its helpers.

interface Frame {
  label: string;
  start: number;
}

const dirBits = (dir: number): number => (dir > 0 ? IN_RIGHT : dir < 0 ? IN_LEFT : 0);
/** How hard the run steering eases in: the speed it aims for is at most this many times the distance left, a second. */
const EASE = 12;

export class Actor {
  /** The steps it's in, outermost first: what the messages say it was doing. */
  readonly stack: Frame[] = [];
  finished = false;
  /**
   * How fast a character slows with nothing pressed, and speeds up running, in units a second a
   * second: learned from watching it, so the steering suits whatever the physics is tuned to.
   */
  private brake = 1200;
  private accel = 1500;
  /** Whether `accel` has been seen yet, or is still the guess it starts from. */
  private accelSeen = false;
  private seen: { vx: number; air: number; slot: number } | null = null;
  private prog: Steps<unknown> | null = null;

  constructor(
    protected readonly run: Run,
    private readonly mySlot: number,
  ) {}

  /** For messages: p0, p1… or "the player". */
  get name(): string {
    return p(this.mySlot);
  }
  /** The character this program moves (in solo, the one being played; in both, the lead). */
  get slot(): number {
    return this.mySlot;
  }
  get world(): World {
    return this.run.world;
  }
  get me(): Char {
    return this.world.chars[this.slot];
  }
  /** How many characters there are. */
  get count(): number {
    return this.world.chars.length;
  }
  /** The world's tick, and the level's clock in ticks. */
  get tick(): number {
    return this.world.tick;
  }
  get play(): number {
    return playTicks(this.world);
  }
  char(slot: number): Char {
    return this.world.chars[slot];
  }
  /** The bits this program's character used on the last step (to see whether a key is down already). */
  protected lastKey(): number {
    return this.me.bits;
  }

  start(prog: Steps<unknown>): void {
    this.prog = prog;
  }

  /** The bits for this tick (the runner calls it once a tick, from the end of the intro). */
  next(): number {
    if (this.finished || !this.prog) return 0;
    this.observe();
    let r: IteratorResult<number, unknown>;
    try {
      r = this.prog.next();
    } catch (e) {
      // A failure outside any step (an `expect` at the top of a script, say) still says whose.
      const f = e instanceof ScriptFail ? e : new ScriptFail(`threw ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
      if (!f.who) {
        f.who = this.name;
        f.doing = this.doing();
      }
      throw f;
    }
    if (r.done) {
      this.finished = true;
      return 0;
    }
    return r.value & IN_MASK;
  }

  /** Learns how hard the character brakes and speeds up, from its last step on the ground. */
  private observe(): void {
    const c = this.me;
    const s = this.seen;
    if (s && s.slot === this.slot && c.air === 0 && s.air === 0 && c.dead === 0) {
      const dir = (c.bits & IN_RIGHT ? 1 : 0) - (c.bits & IN_LEFT ? 1 : 0);
      if (!dir && Math.abs(s.vx) > 20 && Math.sign(s.vx) === Math.sign(c.vx || s.vx)) {
        const decel = (Math.abs(s.vx) - Math.abs(c.vx)) / DT;
        if (decel > 50) this.brake = decel;
      }
      if (dir && Math.sign(c.vx) === dir && Math.abs(c.vx) > Math.abs(s.vx) + 1) {
        // The legs speed it up by about the same each tick. A gain far past what they've shown
        // (over 1.5 times) is something else: a teammate's shove, a landing's push. Learned from,
        // it would make `steer` think no press is small enough to close the last few units, and
        // `runTo` would stand short of its target for good.
        const gain = (Math.abs(c.vx) - Math.abs(s.vx)) / DT;
        if (!this.accelSeen) this.accel = Math.max(this.accel, gain);
        else if (gain <= 1.5 * this.accel) this.accel = Math.max(this.accel, gain);
        this.accelSeen = true;
      }
    }
    this.seen = { vx: c.vx, air: c.air, slot: this.slot };
  }

  /** What it's doing, outermost step first. */
  doing(): string {
    if (this.finished) return "finished its script";
    return this.stack.map((f) => f.label).join(" › ") || "(its script, between steps)";
  }

  /** Fails the script here, with a message that says which step of which character, and where everyone was. */
  fail(why: string): never {
    throw new ScriptFail(why);
  }

  /**
   * Runs `body` as a named step: the name shows in every message while it runs, and with
   * `timeout` (ticks) it fails if it hasn't finished by then. Wrap your own helpers in it.
   */
  *step<T>(label: string, body: Steps<T>, timeout?: number): Steps<T> {
    const frame: Frame = { label, start: this.tick };
    this.stack.push(frame);
    try {
      let r = body.next();
      while (!r.done) {
        if (timeout !== undefined && this.tick - frame.start >= timeout)
          this.fail(`timed out: "${label}" didn't finish in ${timeout} ticks (${(timeout / TICK_HZ).toFixed(1)} s)`);
        yield r.value;
        r = body.next();
      }
      return r.value;
    } catch (e) {
      if (e instanceof ScriptFail) {
        if (!e.who) {
          e.who = this.name;
          e.doing = this.doing();
        }
        throw e;
      }
      const f = new ScriptFail(`threw ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
      f.who = this.name;
      f.doing = this.doing();
      throw f;
    } finally {
      this.stack.pop();
      body.return(undefined as T);
    }
  }

  // -- Moving ---------------------------------------------------------------------------------

  /**
   * The left/right bits that steer this character to `x` and stop it there: full speed while
   * far, easing in as it closes so it doesn't overshoot (off a ledge, say), braking against the
   * run if it's coming in too fast. Works in the air too. For your own steps.
   */
  steer(x: number, tol = 3): number {
    const c = this.me;
    const dx = x - c.x;
    const ad = Math.abs(dx);
    const s = dx > 0 ? 1 : -1;
    const v = c.vx * s;
    const want = ad <= tol ? 0 : Math.min(EASE * ad, Math.sqrt(2 * this.brake * 0.6 * ad));
    // A press changes the speed by about `accel` a tick, so it presses only when that gets nearer
    // the speed it wants, and pushes against the run only when letting go wouldn't slow it enough.
    const kick = this.accel * DT;
    if (want - v > kick / 2) return dirBits(s);
    if (v - want > Math.max(40, 2 * this.brake * DT)) return dirBits(-s);
    return 0;
  }

  /**
   * Runs to `x` and stops on it: within `tol`, stood still, feet on something. Holds `bits` as
   * well (say `IN_GRAB`, or use `holding`).
   */
  runTo(x: number, o: { tol?: number; timeout?: number; bits?: number } = {}): Steps {
    const tol = o.tol ?? 3;
    const self = this;
    return this.step(
      `runTo(${fmt(x)})`,
      (function* () {
        // Ticks it has stood still outside `tol` with the steering pressing nothing.
        let stuck = 0;
        for (;;) {
          const c = self.me;
          if (Math.abs(x - c.x) <= tol && Math.abs(c.vx) < 12 && c.air === 0) return;
          let bits = self.steer(x, tol);
          // A backstop, so it can never stand short of x for good: after 8 ticks stood still,
          // pressing nothing, outside tol, it taps once towards x and looks again.
          stuck = !bits && Math.abs(c.vx) < 12 && c.air === 0 ? stuck + 1 : 0;
          if (stuck >= 8) {
            bits = dirBits(x > c.x ? 1 : -1);
            stuck = 0;
          }
          yield bits | (o.bits ?? 0);
        }
      })(),
      o.timeout ?? RUN_WAIT,
    );
  }

  /** Runs flat out towards `x` until past it, without stopping (to carry on into the next step at speed). */
  runPast(x: number, o: { timeout?: number; bits?: number } = {}): Steps {
    const self = this;
    return this.step(
      `runPast(${fmt(x)})`,
      (function* () {
        const s = x >= self.me.x ? 1 : -1;
        while (s * (self.me.x - x) < 0) yield dirBits(s) | (o.bits ?? 0);
      })(),
      o.timeout ?? RUN_WAIT,
    );
  }

  /** Turns to face `dir` (−1 left, 1 right) with a one-tick tap, if it doesn't already. */
  face(dir: -1 | 1): Steps {
    const self = this;
    return this.step(
      `face(${dir > 0 ? "right" : "left"})`,
      (function* () {
        if (self.me.face !== dir) yield dirBits(dir);
      })(),
    );
  }

  /** Stands still (or holds `bits`) for `ticks`. */
  idle(ticks: number, bits = 0): Steps {
    return this.step(
      `idle(${ticks})`,
      (function* () {
        for (let i = 0; i < ticks; i++) yield bits;
      })(),
    );
  }

  /** Stands still (or holds `bits`) from now on: the end of a program that should keep doing something. */
  stay(bits = 0): Steps {
    return this.step(
      "stay",
      (function* () {
        for (;;) yield bits;
      })(),
    );
  }

  /**
   * Jumps: waits until it can (feet on something, or carried), presses jump fresh and holds it
   * `hold` ticks (1: a tap; "full", the default: until it stops rising). Meanwhile it runs `dir`,
   * or steers towards `toward` if that's given. Returns as the jump key comes up, in the air.
   */
  jump(o: { hold?: number | "full"; dir?: -1 | 0 | 1; toward?: number; timeout?: number } = {}): Steps {
    const self = this;
    const hold = o.hold ?? "full";
    const side = () => (o.toward !== undefined ? self.steer(o.toward, 2) : dirBits(o.dir ?? 0));
    return this.step(
      `jump(${hold === "full" ? "full" : `${hold} ticks`}${o.toward !== undefined ? ` toward ${fmt(o.toward)}` : ""})`,
      (function* () {
        if (self.lastKey() & IN_JUMP) yield side();
        while (!(self.me.air === 0 || self.me.by >= 0) || self.me.dead > 0) yield side();
        let left = false;
        for (let i = 0; ; i++) {
          if (hold === "full" ? i > 0 && (self.me.vy >= 0 || i >= 60) : i >= hold) break;
          yield IN_JUMP | side();
          if (self.me.air > 0 || self.me.vy < 0) left = true;
        }
        if (!left && self.me.air === 0 && self.me.vy >= 0) self.fail("pressed jump, but didn't leave the ground");
      })(),
      o.timeout ?? 5 * TICK_HZ,
    );
  }

  /** Waits until its feet are on something. */
  land(timeout = 5 * TICK_HZ): Steps {
    return this.waitFor(when.onGround(this.slot), timeout);
  }

  /** Jumps towards `x` from where it stands, steers there in the air, lands, and stops on it. */
  jumpTo(x: number, o: { hold?: number | "full"; tol?: number; timeout?: number } = {}): Steps {
    const self = this;
    return this.step(
      `jumpTo(${fmt(x)})`,
      (function* () {
        yield* self.jump({ hold: o.hold, toward: x });
        while (self.me.air > 0 && self.me.by < 0) yield self.steer(x, o.tol ?? 3);
        yield* self.runTo(x, { tol: o.tol });
      })(),
      o.timeout ?? RUN_WAIT,
    );
  }

  /**
   * Runs towards `to`, jumps as it crosses `at` (running full speed), and lands and stops on
   * `to`: the hop over a block, or across a gap.
   */
  runJump(at: number, to: number, o: { hold?: number | "full"; tol?: number; timeout?: number } = {}): Steps {
    const self = this;
    return this.step(
      `runJump(at ${fmt(at)}, to ${fmt(to)})`,
      (function* () {
        const s = to >= self.me.x ? 1 : -1;
        if (s * (at - self.me.x) < 0) self.fail(`is already past x ${fmt(at)}, where it was to jump`);
        while (s * (self.me.x - at) < 0) yield dirBits(s);
        yield* self.jumpTo(to, o);
      })(),
      o.timeout ?? RUN_WAIT,
    );
  }

  // -- Hands ----------------------------------------------------------------------------------

  /**
   * Presses grab (fresh) and holds it, with `bits` (say a direction, to face what it reaches
   * for), until the hands hold something; returns what (`H_*`). Follow it with `holding`, which
   * keeps the key down, or the hands let go on the next tick.
   */
  grab(o: { bits?: number; timeout?: number } = {}): Steps<number> {
    const self = this;
    return this.step(
      "grab",
      (function* () {
        if (self.lastKey() & IN_GRAB && self.me.hk === H_NONE) yield o.bits ?? 0;
        while (self.me.hk === H_NONE) yield IN_GRAB | (o.bits ?? 0);
        return self.me.hk;
      })(),
      o.timeout ?? 3 * TICK_HZ,
    );
  }

  /**
   * Runs `inner` with the grab key held down all the while: carrying something, or hanging on,
   * while it moves. Fails if the hands lose what they held at the start, unless `mayLose`.
   */
  holding<T>(inner: Steps<T>, o: { mayLose?: boolean } = {}): Steps<T> {
    const self = this;
    return this.step(
      "holding",
      (function* () {
        const had = self.me.hk !== H_NONE;
        let r = inner.next();
        while (!r.done) {
          if (had && !o.mayLose && self.me.hk === H_NONE) self.fail("lost hold of what it was holding");
          yield r.value | IN_GRAB;
          r = inner.next();
        }
        return r.value;
      })(),
    );
  }

  /**
   * Lets go of what the hands hold: "toss" (plainly: it goes forward), "throw" (with up: up and
   * forward), "put" (with down: set down in front). Waits until the hands are empty.
   */
  letGo(how: "toss" | "throw" | "put" = "toss", o: { timeout?: number } = {}): Steps {
    const self = this;
    const mod = how === "throw" ? IN_UP : how === "put" ? IN_DOWN : 0;
    return this.step(
      `letGo(${how})`,
      (function* () {
        yield* self.takeOverGrab();
        yield mod | IN_GRAB;
        yield mod;
        while (self.me.hk !== H_NONE) yield 0;
      })(),
      o.timeout ?? TICK_HZ,
    );
  }

  /** In solo, a character's latched grab only lets go after the player presses grab: see Player. */
  protected *takeOverGrab(): Steps {}

  // -- Waiting, meeting, checking -------------------------------------------------------------

  /** Waits until `cond` holds, holding `bits` meanwhile. Fails after `timeout` ticks. */
  waitFor(cond: When, timeout = WAIT, bits = 0): Steps {
    const self = this;
    return this.step(
      `waitFor(${cond.what})`,
      (function* () {
        while (!cond.holds(self.run.scene)) yield bits;
      })(),
      timeout,
    );
  }

  /** `waitFor` with a test of your own. */
  waitUntil(what: string, f: (world: World) => boolean, timeout = WAIT, bits = 0): Steps {
    return this.waitFor(when.fn(what, f), timeout, bits);
  }

  /** Runs `inner` until `cond` holds (then stops it where it is) or `inner` ends, whichever is first. */
  doUntil<T>(cond: When, inner: Steps<T>): Steps {
    const self = this;
    return this.step(
      `until(${cond.what})`,
      (function* () {
        try {
          while (!cond.holds(self.run.scene)) {
            const r = inner.next();
            if (r.done) return;
            yield r.value;
          }
        } finally {
          inner.return(undefined as T);
        }
      })(),
    );
  }

  /** Raises the signal `name` for the others (`waitSignal`, `when.signal`). Raising it again does nothing. */
  signal(name: string): void {
    if (this.run.signals.has(name)) return;
    this.run.signals.set(name, this.tick);
    this.run.log(`${this.name} signals "${name}"`);
  }

  /** Waits until somebody raises the signal `name`. */
  waitSignal(name: string, timeout = WAIT, bits = 0): Steps {
    return this.waitFor(when.signal(name), timeout, bits);
  }

  /** Fails the script unless `cond` holds now. */
  expect(cond: When | boolean, what?: string): void {
    const ok = typeof cond === "boolean" ? cond : cond.holds(this.run.scene);
    if (!ok) this.fail(`expected ${what ?? (typeof cond === "boolean" ? "something that wasn't so" : cond.what)}`);
  }

  /** Puts where everyone is, and a picture around this character, into the trace (shown on failure, or with TRACE=1). */
  show(note: string): void {
    this.run.show(`${this.name} shows "${note}"`, this.slot);
  }

  // -- Places ---------------------------------------------------------------------------------

  /** The x where character `slot` stands in the exit: everyone side by side in slot order, left to right. */
  exitSpot(slot = this.slot): number {
    const e = this.world.level.exit;
    const n = this.count;
    const margin = CHAR_W / 2 + 4;
    return n < 2 ? e.x + e.w / 2 : e.x + margin + ((e.w - 2 * margin) * slot) / (n - 1);
  }

  /** Runs to its spot in the exit and stays there. */
  goHome(o: { timeout?: number } = {}): Steps {
    const self = this;
    return this.step(
      "goHome",
      (function* () {
        yield* self.runTo(self.exitSpot(), { timeout: o.timeout });
        yield* self.stay();
      })(),
    );
  }
}

/**
 * The one player in solo: a program like a character's, whose helpers move the character being
 * played (in both, the lead: the one played before both), plus the mode. A mode change takes
 * effect on the tick of the next yield. Its bits go through `soloBits`.
 */
export class Player extends Actor {
  /** The mode now. */
  mode: SoloMode = "first";
  /** The last single mode: who leads in both, and where leaving both goes back to. */
  was: "first" | "second" = "first";

  override get name(): string {
    return "the player";
  }
  override get slot(): number {
    const m = this.mode === "both" ? this.was : this.mode;
    return m === "first" ? 0 : 1;
  }
  protected override lastKey(): number {
    return this.run.solo.key;
  }

  /** Plays the first, the second, or both. */
  playAs(mode: SoloMode): void {
    if (mode !== this.mode) this.run.log(`the player plays ${mode}`);
    if (mode !== "both") this.was = mode;
    this.mode = mode;
  }
  /** Swaps to the other character (from both: to the one that wasn't leading). */
  swap(): void {
    this.playAs(swap(this.mode, this.was));
  }
  /** Into both, or out of it back to the one that led. */
  toggleBoth(): void {
    this.playAs(toggleBoth(this.mode, this.was));
  }

  /** A latched grab lets go only after the player presses grab: release the key if it's down, then press it. */
  protected override *takeOverGrab(): Steps {
    const slot = this.slot;
    const s = this.run.solo;
    if (!(s.latch[slot] && s.bits[slot] & IN_GRAB)) return;
    if (s.key & IN_GRAB) yield 0;
    yield IN_GRAB;
  }
}

// ---------------------------------------------------------------------------------------------
// Running a script.

export interface RunOpts {
  /** Give up after this world tick (default: the intro and two minutes). */
  maxTicks?: number;
  /** Nudges, to prove a solution doesn't work by luck: every character starts `dx` units off, and/or the programs start `delay` ticks late. */
  nudge?: { dx?: number; delay?: number };
  /** Ticks between the trace's samples (default 10). */
  traceEvery?: number;
  /** Put the whole trace in a failure's message, not just its end. */
  fullTrace?: boolean;
}

export interface RunResult {
  done: boolean;
  /** Play ticks: the level's clock when it was finished (or when it stopped). */
  ticks: number;
  /** Each character's input bits, by world tick from 0. */
  inputs: number[][];
  /** Solo: the player's own bits and mode, by world tick from 0. */
  player: { key: number[]; mode: SoloMode[] } | null;
  /** Why it didn't finish, with where everyone was, the end of the trace and pictures; null if it did. */
  failure: string | null;
  /** Every few ticks where everyone was, and everything that happened, in order. */
  trace: string;
  world: World;
}

/** A run's shared state: the world, signals, the trace. */
class Run {
  readonly signals = new Map<string, number>();
  readonly lines: string[] = [];
  /** The failing program and what it was doing as it failed (its steps have unwound since). */
  failed: { who: string; doing: string } | null = null;
  solo: SoloLast = SOLO_START;
  actors: Actor[] = [];
  constructor(
    readonly def: LevelDef,
    readonly who: Who,
    readonly world: World,
  ) {}
  get scene(): Scene {
    return { world: this.world, signals: this.signals };
  }
  log(what: string): void {
    this.lines.push(`${stamp(this.world)}  ${what}`);
  }
  show(what: string, slot: number): void {
    this.lines.push(`${stamp(this.world)}  ${what}`, ...indent(describe(this), 4), ...indent(closeUp(this.world, slot), 4));
  }
}

/** Runs a level's script for 2, 3 or 4 characters or solo, until the level is done or the script fails. Deterministic. */
export function runSolution(def: LevelDef, who: Who, sol: LevelSolution, opts: RunOpts = {}): RunResult {
  const count: Count = who === "solo" ? 2 : who;
  const world = newWorld(buildLevel(def, count));
  const run = new Run(def, who, world);
  if (opts.nudge?.dx) for (const c of world.chars) c.x += opts.nudge.dx;
  const start = INTRO_TICKS + (opts.nudge?.delay ?? 0);
  const maxTicks = opts.maxTicks ?? INTRO_TICKS + 120 * TICK_HZ;
  const every = opts.traceEvery ?? 10;
  const inputs: number[][] = world.chars.map(() => []);
  let player: Player | null = null;
  const solo = { key: [] as number[], mode: [] as SoloMode[] };

  if (who === "solo") {
    if (typeof sol.solo !== "function") throw new Error(`${def.id} has no solo script: ${sol.solo.none}`);
    player = new Player(run, 0);
    player.start(sol.solo(player));
    run.actors = [player];
  } else {
    run.actors = world.chars.map((c) => new Actor(run, c.slot));
    for (const a of run.actors) a.start(sol.team(a));
  }

  let failure: string | null = null;
  while (world.done === null && world.tick < maxTicks) {
    let bits: number[];
    try {
      if (player) {
        const key = world.tick < start ? 0 : player.next();
        run.solo = soloBits(player.mode, key, run.solo);
        solo.key.push(key);
        solo.mode.push(player.mode);
        bits = run.solo.bits;
      } else bits = run.actors.map((a) => (world.tick < start ? 0 : a.next()));
    } catch (e) {
      failure = failReport(run, e);
      break;
    }
    bits.forEach((b, i) => inputs[i].push(b));
    stepWorld(world, bits);
    for (const e of world.events) {
      const said = eventText(world, e);
      if (said) run.log(said);
    }
    world.events.length = 0;
    if (world.tick % every === 0) run.lines.push(sample(run));
  }
  if (!failure && world.done === null) {
    failure = report(
      run,
      `${whoText(def, who)}: not finished after ${secsText(playTicks(world))} of play (maxTicks ${maxTicks}).`,
      world.chars.findIndex((c) => !c.home),
    );
  }
  return {
    done: world.done !== null,
    ticks: playTicks(world),
    inputs,
    player: player ? solo : null,
    failure: failure && opts.fullTrace ? `${failure}\n\nThe whole trace:\n${run.lines.join("\n")}` : failure,
    trace: run.lines.join("\n"),
    world,
  };
}

/** Throws the failure if a run didn't finish: for tests. */
export function assertFinished(r: RunResult): void {
  if (!r.done) throw new Error(r.failure ?? "not finished");
}

// ---------------------------------------------------------------------------------------------
// Messages.

const fmt = (n: number): string => (Number.isInteger(n) ? String(n) : n.toFixed(1));
const secsText = (ticks: number): string => `${(ticks / TICK_HZ).toFixed(2)} s`;
const stamp = (w: World): string => `t ${String(w.tick).padStart(5)} (${secsText(playTicks(w)).padStart(8)})`;
const indent = (lines: string[], n: number): string[] => lines.map((l) => " ".repeat(n) + l);
const whoText = (def: LevelDef, who: Who): string => `${def.id} ${who === "solo" ? "solo" : `for ${who}`}`;

function holdName(hk: number): string {
  return hk === H_NONE
    ? "nothing"
    : hk === H_BOX
      ? "a box"
      : hk === H_CHAR
        ? "a teammate"
        : hk === H_LEDGE
          ? "a ledge"
          : hk === H_HANG
            ? "hanging from a teammate"
            : `hk ${hk}`;
}

function holdText(w: World, c: Char): string {
  switch (c.hk) {
    case H_NONE:
      return "-";
    case H_BOX:
      return `box ${w.level.boxes[w.boxes[c.hi]?.def ?? -1]?.id ?? c.hi}`;
    case H_CHAR:
      return `carries p${c.hi}`;
    case H_LEDGE:
      return `ledge ${fmt(c.hx)},${fmt(c.hy)}`;
    case H_HANG:
      return `hangs on p${c.hi}`;
    default:
      return `hk ${c.hk}`;
  }
}

function bitsText(b: number): string {
  const s = [
    b & IN_LEFT ? "L" : "",
    b & IN_RIGHT ? "R" : "",
    b & IN_JUMP ? "J" : "",
    b & IN_GRAB ? "G" : "",
    b & IN_UP ? "U" : "",
    b & IN_DOWN ? "D" : "",
  ].join("");
  return s || "-";
}

function charLine(w: World, c: Char): string {
  const n = (v: number, width = 6) => v.toFixed(0).padStart(width);
  return (
    `p${c.slot}  x${n(c.x)} y${n(c.y)}  vx${n(c.vx, 5)} vy${n(c.vy, 5)}  air ${String(c.air).padStart(3)}  ` +
    `face ${c.face > 0 ? "R" : "L"}  keys ${bitsText(c.bits).padEnd(3)}  hands ${holdText(w, c)}` +
    `${c.by >= 0 ? `  carried by p${c.by}` : ""}  cp ${c.cp}${c.home ? "  HOME" : ""}${c.dead ? `  OUT (back in ${c.dead})` : ""}`
  );
}

/** Where everyone is, what each is doing, the plates and movers and signals. */
function describe(run: Run): string[] {
  const w = run.world;
  const out: string[] = [];
  const player = run.who === "solo" ? (run.actors[0] as Player) : null;
  for (const c of w.chars) {
    let doing: string;
    const of = (a: Actor) => (run.failed?.who === a.name ? `${run.failed.doing} (FAILED here)` : a.doing());
    if (player)
      doing = plays(player.mode, c.slot)
        ? `played: ${of(player)}`
        : `left standing${run.solo.bits[c.slot] & IN_GRAB ? ", grab latched" : ""}`;
    else doing = run.actors[c.slot] ? of(run.actors[c.slot]) : "";
    out.push(`${charLine(w, c)}`, `      doing: ${doing}`);
  }
  if (player) out.push(`the player: mode ${player.mode}, keys ${bitsText(run.solo.key)}`);
  w.level.plates.forEach((pl, i) => {
    const st = w.plates[i];
    out.push(
      `plate ${pl.id} (x ${pl.x}–${pl.x + pl.w}, y ${pl.y}): ${st.on ? "DOWN" : "up"}, load ${st.load}/${pl.need}${pl.latch ? ", latches" : ""}`,
    );
  });
  w.level.movers.forEach((m, i) => {
    const mv = w.movers[i];
    out.push(
      `mover ${i} (${m.look} at ${m.x},${m.y} ${m.w}×${m.h}, moves ${m.dx},${m.dy} when ${JSON.stringify(m.when)}): ${mv.p === 1 ? "OPEN" : mv.p === 0 ? "shut" : `${(mv.p * 100).toFixed(0)}% open`}`,
    );
  });
  if (run.signals.size) out.push(`signals: ${[...run.signals].map(([k, t]) => `"${k}" at t ${t}`).join(", ")}`);
  return out;
}

/** A line of the trace: everyone's place, keys and hands, the plates and the movers. */
function sample(run: Run): string {
  const w = run.world;
  const chars = w.chars.map(
    (c) =>
      `p${c.slot} ${fmt(Math.round(c.x))},${fmt(Math.round(c.y))} ${bitsText(c.bits)}${c.air ? ` air${c.air}` : ""}${c.hk ? ` [${holdText(w, c)}]` : ""}${c.dead ? " OUT" : ""}${c.home ? " home" : ""}`,
  );
  const plates = w.level.plates.map((pl, i) => `${pl.id}:${w.plates[i].on ? "dn" : "up"}`);
  const movers = w.movers.map((m, i) => `m${i}:${m.p.toFixed(2)}`);
  const mode = run.who === "solo" ? [`mode ${(run.actors[0] as Player).mode}`] : [];
  return `${stamp(w)}  ${[...chars, ...plates, ...movers, ...mode].join(" | ")}`;
}

function eventText(w: World, e: number[]): string | null {
  const [k, a, b] = e;
  switch (k) {
    case EV_JUMP:
      return `p${a} jumps`;
    case EV_GRAB:
      return `p${a} grabs ${holdName(b)}`;
    case EV_LET_GO:
      return `p${a} lets go of ${holdName(b)}${e[3] ? " (thrown)" : ""}`;
    case EV_PLATE:
      return `plate ${w.level.plates[a]?.id} ${b ? "goes down" : "comes up"}`;
    case EV_MOVER:
      return `mover ${a} ${b ? "sets off" : `stops ${w.movers[a]?.p === 1 ? "open" : "shut"}`}`;
    case EV_OUT:
      return `p${a} is OUT: ${["fell out of the level", "touched a hazard", "was squashed"][b] ?? `cause ${b}`}`;
    case EV_BACK:
      return `p${a} is back at checkpoint ${w.chars[a]?.cp}`;
    case EV_CHECKPOINT:
      return `p${a} reaches checkpoint ${b}`;
    case EV_HOME:
      return `p${a} ${b ? "is in the exit" : "left the exit"}`;
    case EV_DONE:
      return "everyone is home: done";
    default:
      return null;
  }
}

function failReport(run: Run, e: unknown): string {
  if (e instanceof ScriptFail) {
    const slot = run.who === "solo" ? run.actors[0].slot : Number(e.who.slice(1));
    run.failed = { who: e.who, doing: e.doing };
    return report(
      run,
      `${whoText(run.def, run.who)}: ${e.who} failed: ${e.message}\n  in: ${e.doing}`,
      Number.isNaN(slot) ? 0 : slot,
    );
  }
  return report(
    run,
    `${whoText(run.def, run.who)}: the script threw ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`,
    0,
  );
}

function report(run: Run, head: string, focus: number): string {
  const w = run.world;
  const tail = run.lines.slice(-40);
  return [
    head,
    `  at ${stamp(w).trim()}`,
    "",
    "Where everyone was:",
    ...indent(describe(run), 2),
    "",
    `The trace, its last ${tail.length} lines (TRACE=1 for all of it):`,
    ...indent(tail, 2),
    "",
    ...picture(w),
    "",
    ...closeUp(w, Math.max(0, focus)),
  ].join("\n");
}

// ---------------------------------------------------------------------------------------------
// Pictures: a rough ASCII drawing of the level and who's where, for working without a screen.

/** What the letters in a picture are. */
export const LEGEND =
  "0-3 characters (* out)  # solid  = mover  o crate  X heavy box  / seesaw  P plate (p down)  ^ hazard  ! checkpoint  : exit";

function inRect(px: number, py: number, cx: number, cy: number, hw: number, hh: number, a: number): boolean {
  const dx = px - cx;
  const dy = py - cy;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  return Math.abs(dx * cos + dy * sin) <= hw && Math.abs(-dx * sin + dy * cos) <= hh;
}

/**
 * The world from `x0`, `y0` to `x1`, `y1` (default: the whole level) as text, `cols` columns
 * wide; a row is twice a column's height, so shapes keep their proportions. With x and y rulers.
 */
export function picture(
  world: World,
  o: { x0?: number; y0?: number; x1?: number; y1?: number; cols?: number; title?: string } = {},
): string[] {
  const L = world.level;
  const x0 = o.x0 ?? 0;
  const y0 = o.y0 ?? 0;
  const x1 = o.x1 ?? L.w;
  const y1 = o.y1 ?? L.h;
  // Whole units a column, so the ruler reads in round numbers.
  const unit = [10, 20, 25, 40, 50, 100].find((n) => (x1 - x0) / n <= 130) ?? (x1 - x0) / 130;
  const cols = o.cols ?? Math.ceil((x1 - x0) / unit);
  const u = o.cols ? (x1 - x0) / cols : unit;
  const rows = Math.ceil((y1 - y0) / (2 * u));
  const grid = Array.from({ length: rows }, () => Array<string>(cols).fill(" "));
  const col = (x: number) => Math.floor((x - x0) / u);
  const row = (y: number) => Math.floor((y - y0) / (2 * u));
  const put = (x: number, y: number, ch: string) => {
    const c = col(x);
    const r = row(y);
    if (r >= 0 && r < rows && c >= 0 && c < cols) grid[r][c] = ch;
  };
  /** Fills every cell whose centre is in the shape, and the cell of its centre, so small things still show. */
  const fill = (cx: number, cy: number, hw: number, hh: number, a: number, ch: string) => {
    for (let r = Math.max(0, row(cy - hw - hh)); r <= Math.min(rows - 1, row(cy + hw + hh)); r++)
      for (let c = Math.max(0, col(cx - hw - hh)); c <= Math.min(cols - 1, col(cx + hw + hh)); c++)
        if (inRect(x0 + (c + 0.5) * u, y0 + (r + 0.5) * 2 * u, cx, cy, hw, hh, a)) grid[r][c] = ch;
    put(cx, cy, ch);
  };

  const e = L.exit;
  fill(e.x + e.w / 2, e.y + e.h / 2, e.w / 2, e.h / 2, 0, ":");
  for (const cp of L.checkpoints.slice(1)) for (let y = cp.y - 44; y < cp.y; y += u) put(cp.x, y, "!");
  for (const h of L.hazards) fill(h.x + h.w / 2, h.y + h.h / 2, h.w / 2, h.h / 2, 0, "^");
  for (const s of L.solids) fill(s.x + s.w / 2, s.y + s.h / 2, s.w / 2, s.h / 2, s.a, "#");
  for (const m of world.movers) fill(m.x, m.y, m.hw, m.hh, m.a, "=");
  world.boxes.forEach((b) => {
    const d = L.boxes[b.def];
    fill(b.x, b.y, b.hw, b.hh, b.a, d?.pivot ? "/" : d?.carry ? "o" : "X");
  });
  L.plates.forEach((pl, i) => {
    for (let x = pl.x; x <= pl.x + pl.w; x += u / 2) put(x, pl.y - 1, world.plates[i].on ? "p" : "P");
  });
  // A little inside their box, so feet on the ground don't paint the ground's top row.
  for (const c of world.chars) fill(c.x, c.y, c.hw - u / 4, c.hh - u / 2, c.a, c.dead ? "*" : String(c.slot));

  const left = 6;
  const ruler = Array<string>(cols + 1).fill(" ");
  for (let c = 0; c < cols; c += 10) {
    const label = String(Math.round(x0 + c * u));
    for (let i = 0; i < label.length && c + i < cols; i++) ruler[c + i] = label[i];
  }
  const lines = [
    `${o.title ?? "The level"} (${fmt(u)} units a column, ${fmt(2 * u)} a row; x ${Math.round(x0)}–${Math.round(x1)}, y ${Math.round(y0)}–${Math.round(y1)}):`,
    `${" ".repeat(left + 1)}${ruler.join("").trimEnd()}`,
    `${" ".repeat(left)}+${"-".repeat(cols)}+`,
  ];
  grid.forEach((g, r) => {
    const label = r % 4 === 0 ? String(Math.round(y0 + r * 2 * u)) : "";
    lines.push(`${label.padStart(left - 1)} |${g.join("")}|`);
  });
  lines.push(`${" ".repeat(left)}+${"-".repeat(cols)}+`, `${" ".repeat(left)} ${LEGEND}`);
  return lines;
}

/** A close picture (4 units a column) of the 400 × 240 around a character. */
export function closeUp(world: World, slot: number): string[] {
  const c = world.chars[slot] ?? world.chars[0];
  const x0 = Math.round((c.x - 200) / 40) * 40;
  const y0 = Math.round((c.y - 140) / 40) * 40;
  return picture(world, { x0, x1: x0 + 400, y0, y1: y0 + 240, cols: 100, title: `Close up on p${c.slot}` });
}

// ---------------------------------------------------------------------------------------------
// Recordings: what a run did, as each character's input changes, replayed exactly.

/** A recording, as test/solutions/<level-id>.<2|3|4|solo>.json holds it. */
export interface Recording {
  level: string;
  count: Who;
  /** A hash of the level's layout for this count when it was recorded: if it differs now, the level has changed since. */
  version: string;
  /** Play ticks the run took: the level's clock when it was finished. */
  ticks: number;
  /** 2, 3, 4: each character's input as changes, `[world tick, bits]`; bits are 0 until the first. */
  inputs?: [number, number][][];
  /** Solo: the player's bits and mode as changes, `[world tick, bits, mode]`; before the first, 0 and "first". */
  player?: [number, number, SoloMode][];
}

/** A short hash of what of a level matters to a run for this count (not its name, signs or star times). */
export function levelVersion(def: LevelDef, who: Who): string {
  const l = buildLevel(def, who === "solo" ? 2 : who);
  const text = JSON.stringify({ ...l, name: "", idea: "", signs: [], stars: [] });
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

function changes(list: number[]): [number, number][] {
  const out: [number, number][] = [];
  let last = 0;
  list.forEach((b, t) => {
    if (b !== last) out.push([t, b]);
    last = b;
  });
  return out;
}

/** The recording of a finished run. */
export function toRecording(def: LevelDef, who: Who, r: RunResult): Recording {
  const rec: Recording = { level: def.id, count: who, version: levelVersion(def, who), ticks: r.ticks };
  if (r.player) {
    const out: [number, number, SoloMode][] = [];
    let key = 0;
    let mode: SoloMode = "first";
    r.player.key.forEach((k, t) => {
      const m = r.player!.mode[t];
      if (k !== key || m !== mode) out.push([t, k, m]);
      key = k;
      mode = m;
    });
    rec.player = out;
  } else rec.inputs = r.inputs.map(changes);
  return rec;
}

/**
 * Plays a recording's inputs exactly (not its script) on the level as it is now, until the level
 * is done or a while after the recording ended. For solo, through `soloBits`.
 */
export function replay(def: LevelDef, rec: Recording): { done: boolean; ticks: number; world: World } {
  const count: Count = rec.count === "solo" ? 2 : rec.count;
  const world = newWorld(buildLevel(def, count));
  const until = INTRO_TICKS + rec.ticks + 10 * TICK_HZ;
  const cursor = world.chars.map(() => 0);
  const bits = world.chars.map(() => 0);
  let pc = 0;
  let key = 0;
  let mode: SoloMode = "first";
  let solo = SOLO_START;
  while (world.done === null && world.tick < until) {
    const t = world.tick;
    if (rec.player) {
      while (pc < rec.player.length && rec.player[pc][0] <= t) [, key, mode] = rec.player[pc++];
      solo = soloBits(mode, key, solo);
      stepWorld(world, solo.bits);
    } else {
      rec.inputs!.forEach((list, slot) => {
        while (cursor[slot] < list.length && list[cursor[slot]][0] <= t) bits[slot] = list[cursor[slot]++][1];
      });
      stepWorld(world, bits);
    }
    world.events.length = 0;
  }
  return { done: world.done !== null, ticks: playTicks(world), world };
}

/** Where a recording lives. */
export function recordingPath(id: string, who: Who): string {
  return join(dirname(fileURLToPath(import.meta.url)), "..", "solutions", `${id}.${who}.json`);
}

export function loadRecording(id: string, who: Who): Recording | null {
  const path = recordingPath(id, who);
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Recording) : null;
}

/** Writes a recording: its header on a line, then one line per character (or the player's stream). */
export function saveRecording(rec: Recording): string {
  const path = recordingPath(rec.level, rec.count);
  writeFileSync(path, `${JSON.stringify(rec, null, 2)}\n`);
  return path;
}

/** Where everyone was at the end of a world: for a replay that didn't finish. */
export function whereAll(world: World): string {
  return [...world.chars.map((c) => charLine(world, c)), "", ...picture(world)].join("\n");
}
