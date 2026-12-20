/**
 * The rules of one round, with no sockets and no timers: the course, every runner's `Track`, the
 * CPUs' pilots, the pickups as they're settled, who's out, when the round ends, who won and how
 * long everyone lasted. The room runs one per round; the tests and CPU measuring runs run it headless
 * (`runCpuRound`).
 *
 * `advance(clock)` runs the round on to the clock:
 * - CPUs run to the clock, each tick's button from its pilot.
 * - Each human is replayed as far as their inputs reach (`submit`), never past the clock. One more
 *   than MAX_LAG_TICKS behind the clock is run on with the button let go, to MAX_LAG_TICKS behind.
 * - **The frontier** is the earliest tick any runner still in (not out, not done) has been run to.
 *   A pickup is settled once the frontier reaches its `until`: the earliest touch takes it; among
 *   touches on the same tick, whoever left the ground first for that flight; still level, they share it, and its drop goes onto everyone else's course
 *   (`dropsFor`). No runner is run near a drop's slot before its pickup is settled (see `barrier`),
 *   so every runner steps the whole slot with the same drops, here and on every screen.
 * - The round's end is decided at the frontier too (see `decideEnd`).
 * - When only CPUs are left in a round that had people in it, the rest is played out at once.
 *
 * Runners are stepped in stages of at most STAGE_TICKS, settling and checking for the end after
 * each, so a big step of the clock (a slow pass, playing out) costs no more than it needs.
 */

import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { createPilot, pilotHeld, type Pilot } from "./ai";
import { LIVES, MAX_LAG_TICKS, REACT_TICKS } from "./constants";
import { makeCourse, type Course, type CourseOpts } from "./course";
import { dropsFor, type Frame, type RaceSnapshot, type RunMsg, type Settled } from "./protocol";
import { AIR, E_CRASHED, E_PICKUP, isRunning, newRunner, packRunner, pickupOf, type RunnerState } from "./runner";
import { Track } from "./track";

/** Someone in the round: a player id, and a CPU's level (null for a person). */
export interface Entrant {
  id: string;
  cpu: CpuLevel | null;
}

/** One runner in the race. */
export interface RaceRunner {
  id: string;
  cpu: CpuLevel | null;
  /** The runner and its button record (humans: from their `run` messages; CPUs: from the pilot). */
  track: Track;
  pilot: Pilot | null;
  /** The tick each pickup was touched on (the state's tick after the touching step), or -1. */
  touched: number[];
  /**
   * For each touched pickup, the tick the runner left what it stood on for the flight that touched
   * it (a jump, a spring, running off an edge or off a moving skip): the tie-break between touches
   * on the same tick. A touch while standing (not airborne) counts the touch's own tick.
   */
  touchLeft: number[];
  /** The runner was standing on something (not in the air) after its last step... */
  grounded: boolean;
  /** ...and the tick it last left it (the state's tick after the step that put it in the air). */
  leftAt: number;
  /** The ticks it crashed on (the state's tick after the crash), in order. */
  crashes: number[];
  /** The tick of its state in the last frame (or snapshot): the next frame's `from`. */
  sentAt: number;
  /** A person the room last ran on with the button let go (their inputs were late); false once their inputs move it again. */
  lagging: boolean;
}

/** How a round ended. */
export interface RaceResult {
  /** The tick it was decided on: the last runner left was alone from here, or the runners left finished. */
  endTick: number;
  /** One, or several for a dead heat; empty when nobody won (a lone runner went out). In entrant order. */
  winners: string[];
  /** Ticks each runner still in the race lasted: to its last crash if it went out by the end, else to the end. */
  lasted: Record<string, number>;
  /** Lives each had at the end (0: out). */
  lives: Record<string, number>;
}

export interface RaceInit {
  /** The course's seed and options (`makeCourse(seed, opts)`). */
  seed: number;
  opts: CourseOpts;
  entrants: readonly Entrant[];
  /** The course, if it's already made (it must be `makeCourse(seed, opts)`; tests pass `courseOf` ones). */
  course?: Course;
  /**
   * Play the rest out at once when only CPUs are left (default true). Only a round that had people
   * in it is played out: an all-CPU race always goes by the clock it's given.
   */
  playOut?: boolean;
}

/** Runners are stepped at most this far between checks for settled pickups and the end. */
const STAGE_TICKS = 60;
/** The most button changes one `run` message may carry. */
const MAX_EVENTS = 512;

export class Race {
  readonly seed: number;
  readonly opts: CourseOpts;
  readonly course: Course;
  /** In entrant order (minus any removed): the order of frames and snapshots. */
  readonly runners: RaceRunner[];
  /** The pickups settled so far, in the order they were. */
  readonly settled: Settled[] = [];
  /** How many runners it started with. */
  readonly starters: number;
  /** The latest clock it was advanced to. */
  clock = 0;
  /** Set once the round is decided. */
  result: RaceResult | null = null;
  /** Runners removed mid-round (they left), and the tick each was at: they count as out from there. */
  private readonly left = new Map<string, number>();
  private readonly hadHumans: boolean;
  private readonly playOut: boolean;
  /** Pickups settled since the last frame. */
  private fresh: Settled[] = [];
  /** The result hasn't been in a frame yet. */
  private endUnsent = false;

  constructor(init: RaceInit) {
    this.seed = init.seed >>> 0;
    this.opts = { ...init.opts };
    this.course = init.course ?? makeCourse(this.seed, this.opts);
    const n = this.course.pickups.length;
    this.runners = init.entrants.map((e, i) => ({
      id: e.id,
      cpu: e.cpu,
      track: new Track(this.course, newRunner(0), []),
      pilot: e.cpu ? createPilot(e.cpu, (this.seed ^ Math.imul(i + 1, 0x9e3779b1)) >>> 0) : null,
      touched: new Array<number>(n).fill(-1),
      touchLeft: new Array<number>(n).fill(-1),
      grounded: true,
      leftAt: 0,
      crashes: [],
      sentAt: 0,
      lagging: false,
    }));
    this.starters = this.runners.length;
    this.hadHumans = this.runners.some((r) => !r.cpu);
    this.playOut = init.playOut ?? true;
  }

  runner(id: string): RaceRunner | undefined {
    return this.runners.find((r) => r.id === id);
  }

  /** The earliest tick any runner still in has been run to (Infinity when nobody is). */
  get frontier(): number {
    let f = Number.POSITIVE_INFINITY;
    for (const r of this.runners) if (isRunning(r.track.runner)) f = Math.min(f, r.track.runner.tick);
    return f;
  }

  /** A person is still in the round (not out, not done). */
  get humansIn(): boolean {
    return this.runners.some((r) => !r.cpu && isRunning(r.track.runner));
  }

  /**
   * A person's inputs (a `run` message; its `run` is the caller's to check). Taken only for ticks
   * not yet run. Returns false if it isn't a person in this race or the message is no good.
   */
  submit(id: string, msg: Pick<RunMsg, "from" | "held" | "ev" | "upTo">): boolean {
    const r = this.runner(id);
    if (!r || r.cpu) return false;
    const { from, held, ev, upTo } = msg;
    if (!Number.isInteger(from) || !Number.isInteger(upTo) || from < 0 || upTo <= from) return false;
    if (held !== 0 && held !== 1) return false;
    if (!Array.isArray(ev) || ev.length > MAX_EVENTS) return false;
    let last = from;
    for (const t of ev) {
      if (!Number.isInteger(t) || t <= last || t >= upTo) return false;
      last = t;
    }
    r.track.feed(from, held, ev, upTo);
    return true;
  }

  /** Runs the round on to `clock` (see the file's comment). Does nothing once it's decided. */
  advance(clock: number, opts: { maxTicks?: number } = {}): void {
    if (this.result) return;
    if (clock > this.clock) this.clock = clock;
    const playingOut = this.playOut && this.hadHumans && !this.humansIn;
    // The course's end: everyone still in is done by then.
    const end = this.course.ticks;
    let target = playingOut ? end : this.clock;
    if (opts.maxTicks !== undefined && playingOut) target = Math.min(end, this.frontierOrClock() + opts.maxTicks);
    const lagClock = playingOut ? target : this.clock;
    for (;;) {
      const front = this.frontier;
      const base = Number.isFinite(front) ? front : target;
      const stop = Math.min(target, this.barrier(), base + STAGE_TICKS);
      let moved = false;
      for (const r of this.runners) if (this.stepRunner(r, stop, lagClock)) moved = true;
      const settledAny = this.settle();
      this.decideEnd();
      if (this.result) return;
      if (!moved && !settledAny) return;
    }
  }

  /** Takes a runner out of the race (its player left). It counts as out from the tick it was at. */
  remove(id: string): void {
    const i = this.runners.findIndex((r) => r.id === id);
    if (i < 0) return;
    const r = this.runners[i];
    if (isRunning(r.track.runner)) this.left.set(id, r.track.runner.tick);
    this.runners.splice(i, 1);
  }

  /**
   * The frame for this pass: every runner's state and its button since the last frame, the pickups
   * settled since, and `end` once the round is decided. `k` is the clock it was advanced to.
   */
  frame(run: number): Frame {
    const f: Frame = {
      t: "f",
      run,
      k: this.clock,
      r: this.runners.map((r) => {
        const s = packRunner(r.track.runner);
        const seg = r.track.segment(r.sentAt, s[0]);
        const out = { s, from: r.sentAt, b: seg.held, tg: seg.ev };
        r.sentAt = s[0];
        return out;
      }),
    };
    if (this.fresh.length > 0) {
      f.p = this.fresh;
      this.fresh = [];
    }
    if (this.result && this.endUnsent) {
      f.end = 1;
      this.endUnsent = false;
    }
    return f;
  }

  /**
   * The race as it is now, for a screen to run on from. Take it between frames (right after one):
   * then the next frame's `from` for each runner is its state's tick here.
   */
  snapshot(run: number, startAt: number): RaceSnapshot {
    return {
      run,
      seed: this.seed,
      opts: { ...this.opts },
      startAt,
      runners: this.runners.map((r) => r.id),
      states: this.runners.map((r) => packRunner(r.track.runner)),
      held: this.runners.map((r) => r.track.buttonAt(r.track.runner.tick)),
      settled: this.settled.map(([i, takers]) => [i, [...takers]] as Settled),
    };
  }

  // ---------------------------------------------------------------- internals

  private frontierOrClock(): number {
    const f = this.frontier;
    return Number.isFinite(f) ? f : this.clock;
  }

  /**
   * How far anyone may be run before the next unsettled pickup is settled: short of where its drop
   * could change a step (blinking looks REACT_TICKS ahead). Never short of the pickup itself.
   */
  private barrier(): number {
    let b = Number.POSITIVE_INFINITY;
    for (const p of this.course.pickups) {
      if (this.isSettled(p.i)) continue;
      b = Math.min(b, Math.max(p.drop.t0 - REACT_TICKS - 2, p.until + 1));
    }
    return b;
  }

  private isSettled(i: number): boolean {
    for (const [j] of this.settled) if (j === i) return true;
    return false;
  }

  /** Steps one runner towards `stop`. Returns whether it moved. */
  private stepRunner(r: RaceRunner, stop: number, clock: number): boolean {
    const track = r.track;
    const s = track.runner;
    const before = s.tick;
    const onStep = (ev: number, st: RunnerState) => this.noteStep(r, ev, st);
    if (r.pilot) {
      const pilot = r.pilot;
      while (s.tick < stop) {
        const held = isRunning(s) ? pilotHeld(pilot, this.course, s, track.drops) : false;
        onStep(track.live(held), s);
      }
    } else {
      track.runTo(stop, onStep);
      if (s.tick > before) r.lagging = false;
      if (clock - s.tick > MAX_LAG_TICKS) {
        track.letGo(Math.min(stop, clock - MAX_LAG_TICKS), onStep);
        r.lagging = true;
      }
    }
    return s.tick > before;
  }

  private noteStep(r: RaceRunner, ev: number, s: RunnerState): void {
    const air = s.on === AIR;
    if (air && r.grounded) r.leftAt = s.tick;
    r.grounded = !air;
    if (ev === 0) return;
    if (ev & E_CRASHED) r.crashes.push(s.tick);
    if (ev & E_PICKUP) {
      const i = pickupOf(ev);
      if (i >= 0 && i < r.touched.length && r.touched[i] < 0) {
        r.touched[i] = s.tick;
        r.touchLeft[i] = air ? r.leftAt : s.tick;
      }
    }
  }

  /** Settles every pickup the frontier has reached. Returns whether it settled any. */
  private settle(): boolean {
    const front = this.frontier;
    let any = false;
    const ready = this.course.pickups.filter((p) => !this.isSettled(p.i) && front >= p.until).sort((a, b) => a.until - b.until);
    for (const p of ready) {
      let first = Number.POSITIVE_INFINITY;
      for (const r of this.runners) if (r.touched[p.i] >= 0) first = Math.min(first, r.touched[p.i]);
      // Among the first to touch it, whoever left the ground first; still level, they share it.
      const firsts = this.runners.filter((r) => r.touched[p.i] === first);
      const left = Math.min(...firsts.map((r) => r.touchLeft[p.i]));
      const takers = firsts.filter((r) => r.touchLeft[p.i] === left).map((r) => r.id);
      const s: Settled = [p.i, takers];
      this.settled.push(s);
      this.fresh.push(s);
      any = true;
      if (takers.length > 0) for (const r of this.runners) r.track.drops = dropsFor(r.id, this.settled);
    }
    return any;
  }

  /**
   * Decides the end, at the frontier: the first tick (a runner going out or leaving, or the finish)
   * by which one runner is left (when it began with two or more), or nobody, or everyone left has
   * finished. Everyone's fate up to the frontier is known, so it's the same whoever lags.
   */
  private decideEnd(): void {
    const front = this.frontier;
    const end = this.course.ticks;
    const gone = new Map<string, number>(this.left);
    for (const r of this.runners) if (r.track.runner.phase === "out") gone.set(r.id, r.track.runner.outAt);
    const ticks = [...new Set([...gone.values(), end])].filter((t) => t <= front).sort((a, b) => a - b);
    for (const e of ticks) {
      const alive = this.runners.filter((r) => !((gone.get(r.id) ?? Number.POSITIVE_INFINITY) <= e));
      const leftAlive = [...this.left.values()].filter((t) => t > e).length;
      const count = alive.length + leftAlive;
      if (!(count === 0 || (this.starters >= 2 && count <= 1) || e >= end)) continue;
      const lives = (r: RaceRunner) => (r.track.runner.phase === "out" && r.track.runner.outAt <= e ? 0 : livesAt(r, e));
      let winners: RaceRunner[];
      if (alive.length > 0) {
        const best = Math.max(...alive.map(lives));
        winners = alive.filter((r) => lives(r) === best);
      } else if (count > 0 || this.starters < 2) {
        winners = [];
      } else {
        winners = this.runners.filter((r) => gone.get(r.id) === e && !this.left.has(r.id));
      }
      const lasted: Record<string, number> = {};
      const livesLeft: Record<string, number> = {};
      for (const r of this.runners) {
        const out = gone.get(r.id);
        lasted[r.id] = out !== undefined && out <= e ? out : e;
        livesLeft[r.id] = lives(r);
      }
      this.result = { endTick: e, winners: winners.map((r) => r.id), lasted, lives: livesLeft };
      this.endUnsent = true;
      return;
    }
  }
}

/** A runner's lives at a tick, from its crashes. */
function livesAt(r: RaceRunner, tick: number): number {
  let n = 0;
  for (const t of r.crashes) if (t <= tick) n++;
  return Math.max(0, LIVES - n);
}

/**
 * A whole CPU-only round, run to its result at once: for measuring CPU strength and for the home
 * screen's demo. CPU `i` is `cpu<i>` in the result.
 */
export function runCpuRound(
  seed: number,
  levels: readonly CpuLevel[],
  opts: CourseOpts = { pickups: true },
  course?: Course,
): { race: Race; result: RaceResult } {
  const race = new Race({ seed, opts, course, entrants: levels.map((cpu, i) => ({ id: `cpu${i}`, cpu })) });
  race.advance(race.course.ticks + 1);
  return { race, result: race.result! };
}
