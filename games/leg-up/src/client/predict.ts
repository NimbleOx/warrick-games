/**
 * The level as this screen plays it: the whole world, predicted. No DOM or canvas here, so it runs
 * on a timer (a hidden tab keeps up) and in the tests.
 *
 * - **One predicted world per run**, a little ahead of the room (`lead`: half the round trip and a
 *   margin), so an input stamped with the tick it took effect on reaches the room before the room
 *   gets there. It's the same world object all run long: frames are unpacked into it, so the sim's
 *   own memory (its solver's warm start) carries on.
 * - **On each frame** the room's world is unpacked at the frame's tick and stepped on again to the
 *   screen's tick, with this screen's inputs as it sent them and everyone else's as the frame has
 *   them. When the frame is what the prediction already had for that tick, nothing is redone.
 * - **What's drawn** (`scene`) is the predicted world with each body's correction fading out on a
 *   critically damped spring (most of it in 150 ms), keeping the speed it was drawn at, so it
 *   never lurches; a very big one (a respawn) is taken at once.
 * - **Watching** (no slots) is the same with no lead: the world is stepped on from the newest frame
 *   to the room's present on everyone's held input (extrapolated), and eased onto each new frame.
 * - **Events:** the feel of this screen's own characters (jump, land, grab, let go) comes from the
 *   prediction, as the key goes down; everything else (and those, for everyone else's characters)
 *   comes from the room's frames. So nothing plays twice, and what matters (a plate, a fall, a
 *   checkpoint, the exit, the end) is only ever the room's word.
 */

import { wrapAngle } from "@warrick/kit/shared/dmath";
import { DT, TICK_HZ } from "../shared/constants";
import { buildLevel } from "../shared/level";
import { LEVELS } from "../shared/levels";
import type { Frame, Snapshot } from "../shared/protocol";
import { EV_GRAB, EV_JUMP, EV_LAND, EV_LET_GO, newWorld, packState, stepWorld, unpackState } from "../shared/sim";
import type { Body, Level, LevelDef, SimEvent, World } from "../shared/types";

/** Added to half the round trip for the lead: the room's loop runs every 50 ms, and pings vary. */
export const MARGIN_MS = 40;
/** The lead never goes past this, however slow the line. */
export const MAX_LEAD_MS = 400;
/** The round trip to assume until a ping is back. */
const DEFAULT_RTT = 100;
/** The lead follows the round trip at most this many ticks a millisecond (5 a second: the world runs 8% fast or slow). */
const LEAD_RATE = 5 / 1000;
/** A lead this close to where it should be is left alone, so it doesn't jitter with every ping. */
const LEAD_SLACK = 0.5;
/** The predicted world never runs more than this many ticks past the newest frame (800 ms). */
export const MAX_AHEAD = 48;
/**
 * The most ticks one `advance` steps on from where the screen was. Further behind (a stall), it
 * starts again from the newest frame instead, and lands on the screen's tick at once.
 */
export const MAX_STEPS = 12;
/** The input is sent again this often (in ticks) even when it hasn't changed, so a lost one can't leave a key stuck. */
export const REPEAT_TICKS = 15;
/**
 * A correction fades as a critically damped spring of this many radians a second: most of it is
 * gone in 150 ms and all of it in about 300. What's drawn keeps its speed when a correction comes
 * (the correction takes up the difference), so it eases into the new course without a lurch, and
 * a teammate who started running a few ticks before this screen knew is seen setting off a little
 * late and catching up, not jumping ahead.
 */
export const OMEGA = 15;
/**
 * A correction bigger than this is taken at once. A teammate's, on a line of 250 ms each way, is
 * often 150 (and rarely 300), and is better slid than jumped; a respawn is always taken at once.
 */
export const SNAP_DIST = 240;
const SNAP_ANGLE = 1;
/** Corrections smaller than this are dropped. */
const TINY = 0.05;
const TINY_A = 1e-4;

/** A body's position (`c` 0), height (1) or angle (2), and the speed of each. */
const pos = (b: Body, c: number): number => (c === 0 ? b.x : c === 1 ? b.y : b.a);
const vel = (b: Body, c: number): number => (c === 0 ? b.vx : c === 1 ? b.vy : b.w);
/**
 * A frame within this of the prediction, number for number, is the prediction: nothing is redone,
 * and the predicted world carries on as it is. Frames round positions and speeds to 0.01, and a
 * world unpacked from one drifts from the room's by a few hundredths in a speed (a carried or
 * dangling character's, under a joint), so 0.02 would redo nearly every frame after the first
 * correction; whole-number fields still have to be equal.
 */
const MATCH_TOL = 0.05;

/** The message to send: from tick `k` of run `run` on, my characters' bits are `b`. */
export interface InMsg {
  t: "in";
  run: number;
  k: number;
  b: number[];
}

const NONE: readonly never[] = [];
/** The events of this screen's own characters that it plays from its prediction. */
const FEEL = new Set([EV_JUMP, EV_LAND, EV_GRAB, EV_LET_GO]);

export interface NetLevelOptions {
  /** The level list `snap.level` indexes (default `LEVELS`). */
  levels?: readonly LevelDef[];
  /** The level itself, built (wins over `levels`). */
  level?: Level;
}

export class NetLevel {
  readonly run: number;
  /** The characters this screen plays: `[slot]`, `[0, 1]` on your own, `[]` watching. */
  readonly slots: readonly number[];
  readonly level: Level;
  /** The predicted world, at `world.tick` (`at`, unless it has predicted the end). */
  readonly world: World;
  /** The screen's tick: where `advance` has brought it. */
  at: number;
  /** The newest frame's tick. */
  newest: number;
  /** The room says the level is done: nothing steps any more. */
  finished = false;
  /** Ticks ahead of the room (eased). */
  lead = 0;
  /** Steps taken in all, for a perf readout and the tests. */
  steps = 0;
  /** Of those, the steps that redid ticks already predicted (after a frame or a stall). */
  resteps = 0;
  /** Frames taken (of this run, newer than the one before), and how many matched the prediction (nothing redone). */
  frames = 0;
  matched = 0;

  /** The newest frame's state and bits, to start again from after a stall. */
  private newestS: readonly number[];
  private readonly held: number[];
  /** This screen's input changes: from tick `k` on, `b` (one number per slot). */
  private log: { k: number; b: number[] }[] = [];
  private pending: InMsg[] = [];
  private sentAt = -Infinity;
  /** The predicted world's packed state after each tick, to tell a frame that changes nothing. */
  private readonly history = new Map<number, number[]>();
  /** Frame ticks already taken, so a repeated frame's events don't play again. */
  private readonly seen = new Set<number>();
  private readonly inputs: number[];
  private readonly mine: boolean[];
  private leadAt: number | null = null;
  /** `advance` has run. */
  private started = false;

  // Per body (characters, then boxes, then movers): where it was a tick before, and what's left of its correction.
  private readonly n: number;
  // Three channels a body (x, y, angle), at `j * 3 + c`.
  private readonly prev: Float64Array;
  private readonly off: Float64Array;
  /** How fast the correction is changing, a second. */
  private readonly offV: Float64Array;
  private readonly shown: Float64Array;
  private readonly shownV: Float64Array;
  private readonly shownDead: Uint8Array;
  private readonly drawn: World;

  constructor(snap: Snapshot, slots: readonly number[], opts: NetLevelOptions = {}) {
    this.run = snap.run;
    this.slots = [...slots];
    this.level = opts.level ?? buildLevel((opts.levels ?? LEVELS)[snap.level], snap.count);
    this.world = newWorld(this.level);
    unpackState(this.world, snap.s);
    this.world.events.length = 0;
    this.at = this.newest = snap.k;
    this.newestS = snap.s;
    this.held = [...snap.b];
    this.inputs = Array<number>(this.level.count).fill(0);
    this.mine = Array.from({ length: this.level.count }, (_, s) => slots.includes(s));
    this.finished = this.world.done !== null;

    const w = this.world;
    this.n = w.chars.length + w.boxes.length + w.movers.length;
    const f64 = () => new Float64Array(this.n * 3);
    this.prev = f64();
    this.off = f64();
    this.offV = f64();
    this.shown = f64();
    this.shownV = f64();
    this.shownDead = new Uint8Array(this.n);
    this.savePrev();
    this.drawn = {
      ...w,
      chars: w.chars.map((c) => ({ ...c })),
      boxes: w.boxes.map((b) => ({ ...b })),
      movers: w.movers.map((m) => ({ ...m })),
      plates: w.plates.map((p) => ({ ...p })),
      events: [],
    };
  }

  /**
   * The tick the screen should be at (fractions allowed, for drawing between ticks): the room's
   * tick now plus the lead. `serverNow` is the room's clock (`shell.serverNow()`), `startAt` the
   * run's tick 0 (`state.startAt`), `rtt` the round trip in ms (`shell.rtt`, null until known).
   * The lead is eased towards half the round trip and `MARGIN_MS`, and none when watching.
   */
  targetTick(serverNow: number, startAt: number, rtt: number | null): number {
    const room = Math.max(0, ((serverNow - startAt) * TICK_HZ) / 1000);
    if (!this.slots.length) return room;
    const want = (Math.min(MAX_LEAD_MS, (rtt ?? DEFAULT_RTT) / 2 + MARGIN_MS) * TICK_HZ) / 1000;
    if (this.leadAt === null) this.lead = want;
    else {
      const dt = Math.max(0, Math.min(100, serverNow - this.leadAt));
      const diff = want - this.lead;
      if (Math.abs(diff) > LEAD_SLACK) this.lead += Math.sign(diff) * Math.min(Math.abs(diff), LEAD_RATE * dt);
    }
    this.leadAt = serverNow;
    return room + this.lead;
  }

  /**
   * Step the predicted world on to `toTick` (rounded up), reading this screen's input once for
   * each of its slots (`bitsFor`). Returns the events the screen should play now: its own
   * characters' jumps, landings, grabs and let-gos. Never steps more than `MAX_AHEAD` past the
   * newest frame; more than `MAX_STEPS` behind, it starts again from the newest frame (a jump,
   * not a sprint).
   */
  advance(toTick: number, bitsFor: (slot: number) => number): readonly SimEvent[] {
    if (this.finished) return NONE;
    const k = Math.min(Math.ceil(toTick - 1e-9), this.newest + MAX_AHEAD);
    if (k <= this.at) return NONE;
    // Far behind (a stall, or the first call of the run): start from the newest frame, so the
    // screen is at once where it should be. The input read now takes effect on the step it's used.
    if (k - this.at > MAX_STEPS || !this.started) this.restart(Math.max(k - 1, this.newest), true);
    this.started = true;
    this.sample(bitsFor);
    let out: SimEvent[] | null = null;
    const w = this.world;
    while (this.at < k) {
      if (w.done === null) {
        this.savePrev();
        this.step();
        this.decay();
        for (const e of w.events) {
          if (FEEL.has(e[0]) && this.mine[e[1]]) {
            (out ??= []).push(e);
          }
        }
        w.events.length = 0;
      } else this.savePrev();
      this.at++;
    }
    return out ?? NONE;
  }

  /**
   * A frame from the room. One from another run is dropped. One older than the newest changes
   * nothing but still hands back its events (sockets keep order, so that's only in theory); a
   * repeat hands back nothing. Otherwise the world is the room's at the frame's tick, stepped on
   * again to the screen's. Returns the room's events this screen should play.
   */
  frame(f: Frame): readonly SimEvent[] {
    if (f.run !== this.run || this.seen.has(f.k)) return NONE;
    this.seen.add(f.k);
    for (const k of this.seen) if (k < f.k - 600) this.seen.delete(k);
    const events = this.roomEvents(f.e);
    if (f.k <= this.newest || this.finished) return events;
    this.newest = f.k;
    this.newestS = f.s;
    this.frames++;

    let same = true;
    for (let s = 0; s < this.held.length; s++) {
      if (!this.mine[s] && this.held[s] !== (f.b[s] ?? 0)) same = false;
      this.held[s] = f.b[s] ?? 0;
    }
    const had = this.history.get(f.k);
    if (same && had && this.matches(had, f.s)) {
      // The prediction was right: it carries on as it is. (Matching, its end is the room's too.)
      if (this.world.done !== null && this.world.done <= f.k) this.finished = true;
      this.matched++;
      this.prune();
      return events;
    }
    this.restart(Math.max(this.at, f.k), false);
    return events;
  }

  /** The input messages to send now: each change, and a repeat every `REPEAT_TICKS`. */
  take(): readonly InMsg[] {
    if (this.pending.length) {
      const out = this.pending;
      this.pending = [];
      this.sentAt = this.at;
      return out;
    }
    const last = this.log[this.log.length - 1];
    if (!last || this.finished || this.at - this.sentAt < REPEAT_TICKS) return NONE;
    this.sentAt = this.at;
    return [{ t: "in", run: this.run, k: this.at, b: [...last.b] }];
  }

  /** Send the input again at the next `take` (after a reconnect, which may have lost it). */
  resend(): void {
    this.sentAt = -Infinity;
  }

  /**
   * What to draw: a world like the predicted one, its bodies where they were `at` (a fractional
   * tick from `targetTick`; left out, the newest tick) with what's left of their corrections. The
   * same objects come back every call.
   */
  scene(at?: number): World {
    const w = this.world;
    const d = this.drawn;
    const t = at === undefined ? 1 : Math.max(0, Math.min(1, at - (this.at - 1)));
    d.tick = w.tick;
    d.done = w.done;
    for (let i = 0; i < w.plates.length; i++) Object.assign(d.plates[i], w.plates[i]);
    // The correction is drawn as it was between the ticks too (it moves at `offV`).
    const back = (t - 1) * DT;
    for (let j = 0; j < this.n; j++) {
      const b = this.body(w, j);
      const o = Object.assign(this.body(d, j), b);
      const i = j * 3;
      o.x = this.prev[i] + (b.x - this.prev[i]) * t + this.off[i] + this.offV[i] * back;
      o.y = this.prev[i + 1] + (b.y - this.prev[i + 1]) * t + this.off[i + 1] + this.offV[i + 1] * back;
      o.a = this.prev[i + 2] + wrapAngle(b.a - this.prev[i + 2]) * t + this.off[i + 2] + this.offV[i + 2] * back;
    }
    return d;
  }

  /** What's left of a body's correction (characters, then boxes, then movers), for the tests. */
  offset(j: number): number {
    return Math.hypot(this.off[j * 3], this.off[j * 3 + 1]);
  }

  // -------------------------------------------------------------------------------------------

  private body(w: World, j: number): Body {
    const nc = w.chars.length;
    const nb = w.boxes.length;
    return j < nc ? w.chars[j] : j < nc + nb ? w.boxes[j - nc] : w.movers[j - nc - nb];
  }

  /** 1 if body `j` is out (a character or box between falling out and coming back). */
  private out(w: World, j: number): number {
    const nc = w.chars.length;
    if (j < nc) return w.chars[j].dead > 0 ? 1 : 0;
    const b = w.boxes[j - nc];
    return b && (b.dead ?? 0) > 0 ? 1 : 0;
  }

  /** Read the controls, and note a change from tick `at` on. */
  private sample(bitsFor: (slot: number) => number): void {
    if (!this.slots.length) return;
    const b = this.slots.map(bitsFor);
    const last = this.log[this.log.length - 1];
    if (last && last.b.every((x, i) => x === b[i])) return;
    if (last && last.k === this.at) last.b = b;
    else this.log.push({ k: this.at, b });
    const p = this.pending[this.pending.length - 1];
    if (p && p.k === this.at) p.b = [...b];
    else this.pending.push({ t: "in", run: this.run, k: this.at, b: [...b] });
  }

  /** The inputs for the step from tick `t`: this screen's as it sent them, everyone else's as held. */
  private inputsAt(t: number): number[] {
    let entry: { b: number[] } | null = null;
    for (let i = this.log.length - 1; i >= 0; i--) {
      if (this.log[i].k <= t) {
        entry = this.log[i];
        break;
      }
    }
    for (let s = 0; s < this.inputs.length; s++) this.inputs[s] = this.held[s];
    if (entry) this.slots.forEach((s, i) => (this.inputs[s] = entry.b[i]));
    return this.inputs;
  }

  private step(): void {
    const w = this.world;
    stepWorld(w, this.inputsAt(w.tick));
    this.steps++;
    this.history.set(w.tick, packState(w));
  }

  /**
   * The world is the newest frame's, stepped on to tick `to` (the events of those steps are old
   * news). What was on screen is kept as a correction to fade, or dropped with `snap`.
   */
  private restart(to: number, snap: boolean): void {
    const w = this.world;
    for (let j = 0; j < this.n; j++) {
      const b = this.body(w, j);
      for (let c = 0; c < 3; c++) {
        this.shown[j * 3 + c] = pos(b, c) + this.off[j * 3 + c];
        this.shownV[j * 3 + c] = vel(b, c) + this.offV[j * 3 + c];
      }
      this.shownDead[j] = this.out(w, j);
    }
    unpackState(w, this.newestS);
    // The newest frame is the room's word: done there is done.
    if (w.done !== null) this.finished = true;
    this.savePrev();
    this.history.clear();
    while (w.tick < to && w.done === null) {
      if (w.tick === to - 1) this.savePrev();
      this.step();
      this.resteps++;
    }
    w.events.length = 0;
    this.at = Math.max(this.at, to);
    if (w.tick < this.at) this.savePrev();
    for (let j = 0; j < this.n; j++) {
      const b = this.body(w, j);
      const i = j * 3;
      const dx = this.shown[i] - b.x;
      const dy = this.shown[i + 1] - b.y;
      const da = wrapAngle(this.shown[i + 2] - b.a);
      const dead = this.out(w, j);
      const jump = snap || dx * dx + dy * dy > SNAP_DIST * SNAP_DIST || Math.abs(da) > SNAP_ANGLE || dead !== this.shownDead[j];
      for (let c = 0; c < 3; c++) {
        if (jump) {
          this.off[i + c] = this.offV[i + c] = 0;
          this.prev[i + c] = pos(b, c);
          continue;
        }
        this.off[i + c] = c === 0 ? dx : c === 1 ? dy : da;
        // What's drawn keeps the speed it had: the correction takes up the difference.
        this.offV[i + c] = this.shownV[i + c] - vel(b, c);
      }
    }
    this.prune();
  }

  /** Inputs and predictions the room has passed are done with (but the input in force at the newest frame). */
  private prune(): void {
    for (const k of this.history.keys()) if (k < this.newest) this.history.delete(k);
    let keep = 0;
    while (keep + 1 < this.log.length && this.log[keep + 1].k <= this.newest) keep++;
    if (keep) this.log.splice(0, keep);
  }

  private matches(a: readonly number[], b: readonly number[]): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > MATCH_TOL) return false;
    return true;
  }

  /** The room's events, without the ones this screen played from its prediction. */
  private roomEvents(e: readonly SimEvent[]): readonly SimEvent[] {
    if (!e.length) return NONE;
    return e.filter((ev) => !(FEEL.has(ev[0]) && this.mine[ev[1]]));
  }

  private savePrev(): void {
    const w = this.world;
    for (let j = 0; j < this.n; j++) {
      const b = this.body(w, j);
      for (let c = 0; c < 3; c++) this.prev[j * 3 + c] = pos(b, c);
    }
  }

  /** One tick of every correction fading: a critically damped spring, so what's drawn never lurches. */
  private decay(): void {
    const e = Math.exp(-OMEGA * DT);
    for (let i = 0; i < this.off.length; i++) {
      const x = this.off[i];
      const v = this.offV[i];
      if (x === 0 && v === 0) continue;
      // The spring's exact solution over one tick.
      const k = v + OMEGA * x;
      this.off[i] = (x + k * DT) * e;
      this.offV[i] = (v - OMEGA * DT * k) * e;
      const tiny = i % 3 === 2 ? TINY_A : TINY;
      if (Math.abs(this.off[i]) < tiny && Math.abs(this.offV[i]) < tiny * OMEGA) this.off[i] = this.offV[i] = 0;
    }
  }
}
