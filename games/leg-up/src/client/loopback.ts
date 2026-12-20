/**
 * A room in a box: a world stepped here on the room's clock, taking `in` messages and handing back
 * frames as the real room does, each way after a set delay (with jitter, but in order, as a
 * socket keeps it). It's the test bench for the prediction, and can run an offline gallery. No DOM
 * here.
 *
 * Its input rule is the one the prediction counts on from the room: each character's inputs are
 * queued in tick order; before the step from tick T, every entry with `k` ≤ T applies (one that
 * arrives late applies at the next step), and a jump pressed and let go between two steps still
 * counts, once. A frame's `b` is what each character held on the last step.
 */

import { mulberry32 } from "@warrick/kit/shared/rng";
import { MAX_CATCHUP_TICKS, IN_JUMP, ROOM_TICK_MS, TICK_HZ } from "../shared/constants";
import type { Frame, Snapshot } from "../shared/protocol";
import { newWorld, packState, stepWorld } from "../shared/sim";
import type { Level, SimEvent, World } from "../shared/types";

export interface LinkOptions {
  /** Milliseconds each way. */
  delayMs?: number;
  /** Up to this much more each way, at random. */
  jitterMs?: number;
  seed?: number;
  /** The run's number, and its level's index (for the snapshot). */
  run?: number;
  levelIndex?: number;
  /** The world to start from (a world of `level`, at any tick); left out, a new one. */
  world?: World;
}

export class LoopbackRoom {
  readonly world: World;
  readonly run: number;
  /** The room's clock at tick 0. */
  startAt: number;
  /** Inputs that came after the tick they were for (applied a step or more late). */
  late = 0;
  /** Called after every step, with that step's events still in the world (the tests keep the room's history with it). */
  onStep: ((world: World) => void) | null = null;
  private readonly levelIndex: number;
  private readonly delayMs: number;
  private readonly jitterMs: number;
  private readonly rand: () => number;
  private readonly queues: [number, number][][];
  private readonly held: number[];
  private events: SimEvent[] = [];
  private nextLoop: number;
  private toRoom: { at: number; slots: readonly number[]; k: number; b: number[] }[] = [];
  private toScreen: { at: number; f: Frame }[] = [];
  private lastUp = -Infinity;
  private lastDown = -Infinity;

  constructor(level: Level, now: number, opts: LinkOptions = {}) {
    this.world = opts.world ?? newWorld(level);
    this.run = opts.run ?? 1;
    this.levelIndex = opts.levelIndex ?? 0;
    this.startAt = now - (this.world.tick * 1000) / TICK_HZ;
    this.nextLoop = now;
    this.delayMs = opts.delayMs ?? 0;
    this.jitterMs = opts.jitterMs ?? 0;
    this.rand = mulberry32(opts.seed ?? 1);
    this.queues = level.count ? Array.from({ length: level.count }, () => []) : [];
    this.held = Array<number>(level.count).fill(0);
  }

  /** The run as a screen that has just arrived gets it. */
  snapshot(): Snapshot {
    const w = this.world;
    return { run: this.run, level: this.levelIndex, count: w.level.count, k: w.tick, s: packState(w), b: [...this.held] };
  }

  /** A screen playing `slots` sends `{ t: "in" }` at `now`. */
  send(msg: { run: number; k: number; b: number[] }, slots: readonly number[], now: number): void {
    const at = Math.max(this.lastUp, now + this.delayMs + this.rand() * this.jitterMs);
    this.lastUp = at;
    // The room drops inputs for another run.
    if (msg.run === this.run) this.toRoom.push({ at, slots, k: msg.k, b: msg.b });
  }

  /** Run the room up to `now`: inputs that have arrived are queued, and every 50 ms the world steps and a frame goes out. */
  update(now: number): void {
    while (this.toRoom.length && this.toRoom[0].at <= now) {
      const m = this.toRoom.shift()!;
      if (m.k < this.world.tick) this.late++;
      m.slots.forEach((s, i) => this.queue(s, m.k, m.b[i] ?? 0));
    }
    while (now >= this.nextLoop) {
      const at = this.nextLoop;
      this.nextLoop += ROOM_TICK_MS;
      let target = Math.floor(((at - this.startAt) * TICK_HZ) / 1000);
      if (target - this.world.tick > MAX_CATCHUP_TICKS) {
        // Fallen behind: move the clock on instead of sprinting.
        this.startAt += ((target - this.world.tick - MAX_CATCHUP_TICKS) * 1000) / TICK_HZ;
        target = this.world.tick + MAX_CATCHUP_TICKS;
      }
      while (this.world.tick < target && this.world.done === null) this.step();
      const f: Frame = { t: "f", run: this.run, k: this.world.tick, s: packState(this.world), b: [...this.held], e: this.events };
      this.events = [];
      const arrive = Math.max(this.lastDown, at + this.delayMs + this.rand() * this.jitterMs);
      this.lastDown = arrive;
      this.toScreen.push({ at: arrive, f });
    }
  }

  /** The frames that have reached the screen by `now`. */
  receive(now: number): Frame[] {
    const out: Frame[] = [];
    while (this.toScreen.length && this.toScreen[0].at <= now) out.push(this.toScreen.shift()!.f);
    return out;
  }

  private queue(slot: number, k: number, b: number): void {
    const q = this.queues[slot];
    if (!q) return;
    let i = q.length;
    while (i > 0 && q[i - 1][0] > k) i--;
    q.splice(i, 0, [k, b]);
  }

  private step(): void {
    const w = this.world;
    const inputs = this.held.map((_, s) => {
      const q = this.queues[s];
      let jump = false;
      while (q.length && q[0][0] <= w.tick) {
        const b = q.shift()![1];
        if (b & IN_JUMP && !(this.held[s] & IN_JUMP)) jump = true;
        this.held[s] = b;
      }
      return this.held[s] | (jump ? IN_JUMP : 0);
    });
    stepWorld(w, inputs);
    this.onStep?.(w);
    this.events.push(...w.events);
    w.events.length = 0;
  }
}
