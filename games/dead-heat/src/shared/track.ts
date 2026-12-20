/**
 * A runner's input record and its replay. A runner's input is one button, so a run is the ticks
 * the button changed on: a toggle at tick t means the button at t differs from the button at t − 1.
 * `Track` holds a runner, that schedule, and how far the schedule is known, and steps the runner
 * through it. Stepping live and replaying the record give the same state on every tick.
 *
 * Three users:
 * - Your own runner, on your screen: `live(held)` once a tick (it records and steps), `segment`
 *   to build each `run` message, `stateAt` to compare with the room's state for you at a tick, and
 *   `rewind(roomState)` to take the room's and replay your own inputs since. Make it with `keep`.
 * - The room's replay of a human: `feed` each `run` message, `runTo(clock)` to step as far as the
 *   inputs reach, `letGo(tick)` to run a lagging runner on with the button up, and `segment` for
 *   the frame's toggles.
 * - Your screen's replay of the other runners: `feed` each frame's toggles, `runTo` as far as they
 *   reach, `peek(tick)` to draw a little further with the button as it was, and `reset` to a
 *   frame's state when it's out of step.
 *
 * No DOM, no timers: the tests drive all three.
 */

import type { Course } from "./course";
import { copyRunner, step, type RunnerState } from "./runner";

/** A stretch of the record: the button at `from`, then the ticks in (from, to) it changed on. */
export interface Segment {
  held: 0 | 1;
  ev: number[];
}

export class Track {
  /** The runner as stepped so far (at `runner.tick`, the next tick to step). Don't replace it. */
  readonly runner: RunnerState;
  /**
   * The pickups whose drops are on this runner's course. The owner adds to it as pickups are
   * settled; the steps from then on see them.
   */
  drops: number[];
  /** The button is known for every tick before this one (never less than `runner.tick`). */
  known: number;
  /** The tick the record starts at, and the button just before it (or as given: see the constructor). */
  private t0: number;
  private base: 0 | 1;
  /** Ticks (from t0, ascending) the button changed on. */
  private toggles: number[] = [];
  /** Recent states by tick (the state at the start of each tick), if kept. */
  private readonly hist: (RunnerState | undefined)[];

  constructor(
    readonly course: Course,
    start: Readonly<RunnerState>,
    drops: number[] = [],
    opts: {
      /** Keep the states of the last `keep` ticks (for `stateAt`). */
      keep?: number;
      /** The button from the start on until the record says otherwise (a snapshot's `held`); default: the start's `held`. */
      held?: number;
    } = {},
  ) {
    this.runner = copyRunner(start);
    this.drops = drops;
    this.t0 = start.tick;
    this.base = (opts.held ?? start.held) ? 1 : 0;
    this.known = start.tick;
    this.hist = new Array<RunnerState | undefined>(Math.max(0, opts.keep ?? 0));
    this.save();
  }

  /** The button at a tick, as the record has it (beyond `known`: as it was at known − 1). */
  buttonAt(tick: number): 0 | 1 {
    let lo = 0;
    let hi = this.toggles.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.toggles[mid] <= Math.min(tick, this.known - 1)) lo = mid + 1;
      else hi = mid;
    }
    return ((this.base + lo) & 1) as 0 | 1;
  }

  /** The record from `from` to `to`: for a `run` message (to = upTo) or a frame. */
  segment(from: number, to: number): Segment {
    return { held: this.buttonAt(from), ev: this.toggles.filter((t) => t > from && t < to) };
  }

  /** Every toggle from the start of the record (from tick `start`, button before it `base`). */
  record(): { start: number; base: 0 | 1; toggles: number[] } {
    return { start: this.t0, base: this.base, toggles: [...this.toggles] };
  }

  /**
   * Your own runner: the button for the next tick, recorded, and one step. Returns the step's
   * events. Only at the live end (known = runner.tick); a no-op returning 0 otherwise.
   */
  live(held: boolean | number): number {
    if (this.known !== this.runner.tick) return 0;
    const t = this.runner.tick;
    const b = held ? 1 : 0;
    if (b !== (t > this.t0 ? this.buttonAt(t - 1) : this.base)) this.toggles.push(t);
    this.known = t + 1;
    return this.stepOnce(b);
  }

  /**
   * New inputs: the button `held` at tick `from`, then the ticks in (from, upTo) it changed on, and
   * known up to `upTo`. They replace whatever the record had from `from` on, but never for ticks
   * already stepped: those stay as they were run (the button at the first unstepped tick is
   * worked out from `held` and `ev`). A gap before `from` keeps the button as it was.
   */
  feed(from: number, held: boolean | number, ev: readonly number[], upTo: number): void {
    const f = Math.max(from, this.runner.tick);
    if (upTo <= f) return;
    let b = held ? 1 : 0;
    for (const t of ev) if (t > from && t <= f) b ^= 1;
    while (this.toggles.length > 0 && this.toggles[this.toggles.length - 1] >= f) this.toggles.pop();
    if (f > this.known) this.known = f;
    const before = f > this.t0 ? this.buttonAt(f - 1) : this.base;
    if (b !== before) this.toggles.push(f);
    let last = f;
    for (const t of ev) {
      if (t > last && t < upTo) {
        this.toggles.push(t);
        last = t;
      }
    }
    this.known = upTo;
  }

  /** Steps as far as the record is known, up to `tick`. `onStep` sees each step's events and the state after it. */
  runTo(tick: number, onStep?: (ev: number, r: RunnerState) => void): void {
    const end = Math.min(tick, this.known);
    while (this.runner.tick < end) {
      const ev = this.stepOnce(this.buttonAt(this.runner.tick));
      onStep?.(ev, this.runner);
    }
  }

  /** The room, for a runner whose inputs are late: the button let go from `known` on, up to `tick`, recorded; then `runTo(tick)`. */
  letGo(tick: number, onStep?: (ev: number, r: RunnerState) => void): void {
    if (this.known < tick) {
      if (this.buttonAt(this.known - 1) === 1) this.toggles.push(this.known);
      this.known = tick;
    }
    this.runTo(tick, onStep);
  }

  /**
   * The runner as it would be at `tick`: stepped on (from a copy) through the record, then with the
   * button as it was at `known − 1`. For drawing a little past what's known. Nothing here changes.
   */
  peek(tick: number, into?: RunnerState): RunnerState {
    const r = copyRunner(this.runner, into);
    const drops = this.drops;
    while (r.tick < tick) step(this.course, r, this.buttonAt(r.tick), drops);
    return r;
  }

  /** The state kept for a tick (the start of it), if it's still kept and was stepped here. */
  stateAt(tick: number): Readonly<RunnerState> | undefined {
    const n = this.hist.length;
    if (n === 0) return undefined;
    const s = this.hist[tick % n];
    return s && s.tick === tick ? s : undefined;
  }

  /**
   * Your own runner: take the room's state (at a tick at or before this runner's), and replay this
   * record from there back to where it was. States kept from that tick on are replaced.
   */
  rewind(state: Readonly<RunnerState>, onStep?: (ev: number, r: RunnerState) => void): void {
    const was = this.runner.tick;
    copyRunner(state, this.runner);
    if (state.tick < this.t0) {
      this.t0 = state.tick;
      this.base = state.held ? 1 : 0;
    }
    if (this.known < state.tick) this.known = state.tick;
    for (let i = 0; i < this.hist.length; i++) {
      const s = this.hist[i];
      if (s && s.tick >= state.tick) this.hist[i] = undefined;
    }
    this.save();
    this.runTo(was, onStep);
  }

  /** Start over from a state: an empty record from its tick (the button before it: its `held`). */
  reset(state: Readonly<RunnerState>): void {
    copyRunner(state, this.runner);
    this.t0 = state.tick;
    this.base = state.held ? 1 : 0;
    this.toggles = [];
    this.known = state.tick;
    this.hist.fill(undefined);
    this.save();
  }

  private stepOnce(b: 0 | 1): number {
    const ev = step(this.course, this.runner, b, this.drops);
    this.save();
    return ev;
  }

  private save(): void {
    const n = this.hist.length;
    if (n === 0) return;
    const i = this.runner.tick % n;
    this.hist[i] = copyRunner(this.runner, this.hist[i]);
  }
}
