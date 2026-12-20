/**
 * The round on this screen, with no DOM in it (the tests drive it in Node):
 *
 * - **Your runner** is a `Track` stepped with `live(held)` up to the round's clock (`advance`),
 *   keeping its last KEEP_TICKS states. `message()` builds each `run` message from its record,
 *   starting where the last one that went left off.
 * - **Frames**: the room's state for you is checked against yours at that tick; if they differ,
 *   yours is rewound to the room's and your inputs since are replayed. Settled pickups are added
 *   to the drops of every runner they fall on.
 * - **Other runners** are a `Ghost` each: a `Track` fed from the frames' states and button
 *   changes, drawn a little behind the clock (each its own delay, from how late its data comes).
 * - **Snapshots** build all of it; one for the run already on screen keeps what still agrees.
 */

import { COURSE_TICKS, GHOST_DELAY_TICKS, KEEP_TICKS, TICK_HZ } from "../shared/constants";
import { makeCourse, type Course } from "../shared/course";
import { dropsFor, type Frame, type FrameRunner, type RaceSnapshot, type RunMsg, type Settled } from "../shared/protocol";
import { copyRunner, hash, newRunner, packRunner, unpackRunner, type RunnerState } from "../shared/runner";
import { Track } from "../shared/track";

/** At most this many ticks stepped in one go (a tab coming back steps the rest on the next calls). */
export const MAX_CATCHUP = 900;
/**
 * Ghosts keep this many states, for drawing behind the clock: the whole round, since a round
 * played out by CPUs alone sends their states far ahead of the clock.
 */
const GHOST_KEEP = COURSE_TICKS + 240;
/** A ghost's delay stays within these, ticks (beyond the most, it runs on with `peek`). */
export const GHOST_DELAY_MIN = GHOST_DELAY_TICKS;
export const GHOST_DELAY_MAX = 30;
/** How many frames' worth of lateness a ghost's delay looks back over (2 s). */
const LATE_KEPT = 20;

/** The round's clock at a server time, ticks (and fractions). */
export function clockAt(serverNow: number, startAt: number): number {
  return ((serverNow - startAt) * TICK_HZ) / 1000;
}

/** Something that happened on this screen's race, for sounds and banners. */
export type RaceEvent =
  /** Your runner's step (every one): its E_ bits, and the state after it. */
  | { k: "step"; ev: number; r: Readonly<RunnerState> }
  /** A pickup settled that drops on you. */
  | { k: "drop"; i: number; takers: string[] }
  /** A pickup settled that you took (alone or shared). */
  | { k: "took"; i: number; takers: string[] }
  /** A pickup settled that nobody took, or that drops on others only (you're watching). */
  | { k: "settled"; i: number; takers: string[] }
  /** The room's state for you differed from yours: yours was replaced (`before`: as it was). */
  | { k: "corrected"; before: Readonly<RunnerState>; after: Readonly<RunnerState> };

/** Another runner, replayed from the frames. */
export class Ghost {
  readonly track: Track;
  /** How far behind the clock it is drawn, ticks (eases towards `target`). */
  delay = GHOST_DELAY_MIN + 2;
  /** How late its data was just before each recent frame, ticks. */
  private late: number[] = [];
  /** Times its replay disagreed with a frame and was reset (for the dev aid). */
  resets = 0;

  constructor(
    readonly id: string,
    course: Course,
    start: Readonly<RunnerState>,
    held: number,
    drops: number[],
  ) {
    this.track = new Track(course, start, drops, { keep: GHOST_KEEP, held });
  }

  /** The delay it should be drawn at: as late as its data has been lately, and a little more. */
  get target(): number {
    const worst = this.late.length ? Math.max(...this.late) : GHOST_DELAY_MIN;
    return Math.max(GHOST_DELAY_MIN, Math.min(GHOST_DELAY_MAX, worst + 1.5));
  }

  /** Its part of a frame. `clock`: the round's clock (fractional ticks) as the frame arrived. */
  frame(fr: FrameRunner, clock: number, tmp: RunnerState): void {
    const t = this.track;
    this.late.push(clock - t.known);
    if (this.late.length > LATE_KEPT) this.late.shift();
    const s = unpackRunner(fr.s, tmp);
    if (s.tick < t.runner.tick) {
      // Older than what's run already (a snapshot overtook it): only check it.
      const had = t.stateAt(s.tick);
      if (had && hash(had) === hash(s)) return;
    } else {
      t.feed(fr.from, fr.b, fr.tg, s.tick);
      t.runTo(s.tick);
      if (t.runner.tick === s.tick && hash(t.runner) === hash(s)) return;
    }
    t.reset(s);
    this.resets++;
  }

  /** Eases the delay towards its target: up quickly (or it runs out of data), down slowly. */
  ease(dtMs: number): void {
    const target = this.target;
    const k = dtMs / 1000;
    if (target > this.delay) this.delay = Math.min(target, this.delay + 12 * k);
    else this.delay = Math.max(target, this.delay - 1.5 * k);
  }

  /** Its state at the start of a tick: kept, or run on from the newest with the button as it was. */
  stateAt(tick: number, into: RunnerState): RunnerState {
    const t = this.track;
    if (tick >= t.runner.tick) return t.peek(tick, into);
    const kept = t.stateAt(tick);
    return copyRunner(kept ?? t.runner, into);
  }
}

export class ClientRace {
  readonly course: Course;
  readonly run: number;
  readonly seed: number;
  readonly startAt: number;
  readonly runners: string[];
  readonly me: string;
  /** Your runner, if you run this round. */
  readonly mine: Track | null;
  readonly ghosts = new Map<string, Ghost>();
  /** The pickups settled so far, in order. */
  readonly settled: Settled[];
  /** Where the last `run` message that went left off. */
  sentFrom = 0;
  /** The newest frame's clock, and whether it ended the round. */
  frameK = -1;
  ended = false;
  /** The clock (fractional ticks) when each pickup settled, for how long to show what it did. */
  readonly settledAt = new Map<number, number>();
  private readonly tmp = newRunner();

  constructor(snap: RaceSnapshot, me: string, prev: ClientRace | null = null) {
    const same = !!prev && prev.run === snap.run && prev.seed === snap.seed && prev.me === me;
    this.course = same ? prev.course : makeCourse(snap.seed, snap.opts);
    this.run = snap.run;
    this.seed = snap.seed;
    this.startAt = snap.startAt;
    this.runners = [...snap.runners];
    this.me = me;
    this.settled = snap.settled.map(([i, takers]) => [i, [...takers]] as Settled);
    if (same) for (const [i, at] of prev.settledAt) this.settledAt.set(i, at);
    for (const [i] of this.settled) if (!this.settledAt.has(i)) this.settledAt.set(i, -Infinity);

    let mine: Track | null = null;
    snap.runners.forEach((id, k) => {
      const s = unpackRunner(snap.states[k]);
      const drops = dropsFor(id, this.settled);
      if (id === me) {
        // The same run going on (a reconnect): keep your own runner if it agrees with the room's.
        const kept = same ? prev.mine : null;
        const had = kept && kept.runner.tick >= s.tick ? kept.stateAt(s.tick) : undefined;
        if (kept && had && hash(had) === hash(s)) {
          kept.drops = drops;
          mine = kept;
          this.sentFrom = Math.min(prev!.sentFrom, s.tick);
        } else {
          mine = new Track(this.course, s, drops, { keep: KEEP_TICKS, held: snap.held[k] });
          this.sentFrom = s.tick;
        }
        return;
      }
      const old = same ? prev.ghosts.get(id) : undefined;
      const had = old && old.track.runner.tick >= s.tick ? old.track.stateAt(s.tick) : undefined;
      if (old && had && hash(had) === hash(s)) {
        old.track.drops = drops;
        this.ghosts.set(id, old);
      } else {
        const g = new Ghost(id, this.course, s, snap.held[k], drops);
        if (old) g.delay = old.delay;
        this.ghosts.set(id, g);
      }
    });
    this.mine = mine;
  }

  /** The drops on a runner's course. */
  dropsOf(id: string): number[] {
    return dropsFor(id, this.settled);
  }

  /** Whether a pickup has settled, and who took it. */
  takersOf(i: number): string[] | null {
    return this.settled.find((s) => s[0] === i)?.[1] ?? null;
  }

  /**
   * Steps your runner up to `target` (the state at its start: everything before it stepped), at
   * most MAX_CATCHUP ticks this call. `held` is read once per tick, before its step.
   */
  advance(target: number, held: (r: Readonly<RunnerState>) => boolean, on?: (e: RaceEvent) => void): void {
    const t = this.mine;
    if (!t || this.ended) return;
    const end = Math.min(target, t.runner.tick + MAX_CATCHUP);
    while (t.runner.tick < end && t.known === t.runner.tick) {
      const ev = t.live(held(t.runner));
      on?.({ k: "step", ev, r: t.runner });
    }
  }

  /** The `run` message to send now, or null if nothing's new since the last one that went. */
  message(): RunMsg | null {
    const t = this.mine;
    if (!t) return null;
    const upTo = t.known;
    if (upTo <= this.sentFrom) return null;
    const seg = t.segment(this.sentFrom, upTo);
    return { t: "run", run: this.run, from: this.sentFrom, held: seg.held, ev: seg.ev, upTo };
  }

  /** A `run` message went. */
  sent(msg: RunMsg): void {
    if (msg.run === this.run) this.sentFrom = Math.max(this.sentFrom, msg.upTo);
  }

  /** A frame from the room. `clock`: the round's clock now (fractional ticks). */
  frame(f: Frame, clock: number, on?: (e: RaceEvent) => void): void {
    if (f.run !== this.run) return;
    this.frameK = f.k;
    if (f.end) this.ended = true;

    // Settled pickups first: the states in this frame were run with them.
    for (const [i, takers] of f.p ?? []) {
      if (this.settled.some((s) => s[0] === i)) continue;
      this.settled.push([i, [...takers]]);
      this.settledAt.set(i, clock);
      if (this.mine) this.mine.drops = this.dropsOf(this.me);
      for (const g of this.ghosts.values()) g.track.drops = this.dropsOf(g.id);
      const kind = takers.length === 0 ? "settled" : takers.includes(this.me) ? "took" : this.mine ? "drop" : "settled";
      on?.({ k: kind, i, takers: [...takers] });
    }

    f.r.forEach((fr, k) => {
      const id = this.runners[k];
      if (id === undefined) return;
      if (id === this.me) this.check(fr, on);
      else this.ghosts.get(id)?.frame(fr, clock, this.tmp);
    });
  }

  /** The room's state for your runner: take it if it isn't what you had at that tick. */
  private check(fr: FrameRunner, on?: (e: RaceEvent) => void): void {
    const t = this.mine;
    if (!t) return;
    const s = unpackRunner(fr.s, this.tmp);
    if (s.tick > t.runner.tick) {
      // The room ran you on past where this screen got to (it was frozen, or lost): take its runner.
      const before = copyRunner(t.runner);
      t.reset(s);
      this.sentFrom = Math.max(this.sentFrom, s.tick);
      on?.({ k: "corrected", before, after: t.runner });
      return;
    }
    const had = t.stateAt(s.tick);
    if (!had || hash(had) === hash(s)) return;
    const before = copyRunner(t.runner);
    t.rewind(s);
    on?.({ k: "corrected", before, after: t.runner });
  }

  /** A snapshot of the race as this screen has it (for the dev aid and the tests). */
  describe(): {
    run: number;
    tick: number | null;
    mine: number[] | null;
    sentFrom: number;
    ghosts: { id: string; tick: number; known: number; delay: number; resets: number; lives: number; phase: string }[];
    settled: Settled[];
  } {
    return {
      run: this.run,
      tick: this.mine?.runner.tick ?? null,
      mine: this.mine ? packRunner(this.mine.runner) : null,
      sentFrom: this.sentFrom,
      ghosts: [...this.ghosts.values()].map((g) => ({
        id: g.id,
        tick: g.track.runner.tick,
        known: g.track.known,
        delay: Math.round(g.delay * 10) / 10,
        resets: g.resets,
        lives: g.track.runner.lives,
        phase: g.track.runner.phase,
      })),
      settled: this.settled,
    };
  }
}
