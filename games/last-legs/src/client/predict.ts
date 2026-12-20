/**
 * The round as this browser plays it. No DOM here, so it runs on a timer (a hidden tab keeps up)
 * and in the tests.
 *
 * The browser keeps a whole `World` of its own, a little ahead of the room (`lead`: half the round
 * trip and a margin), so an input stamped with the tick it took effect on reaches the room before
 * the room gets there. Your own runner steps on your inputs; everyone else steps on the input the
 * room last saw them holding; the hazards are where the tick says, and the seesaws go on from the
 * frame. So what you bump into, stand on and get hit by is all there at once.
 *
 * On every frame the world starts again from the room's (at the frame's tick) and your inputs
 * since are replayed. Whatever that moves (a rival who jumped when the browser had them running
 * on, a knock the room saw differently) is blended in over about 150 ms; a jump (being put back
 * at a checkpoint) is taken at once.
 */

import { MAX_RUNNERS, TICK_HZ } from "../shared/constants";
import type { Course } from "../shared/course";
import { readFrame, type Frame } from "../shared/protocol";
import { DONE, OUT, copyRunner, isDone, newWorld, stepWorld, type Runner, type SimEvent, type World } from "../shared/sim";

/** A correction is blended in over about this long (three time constants). */
export const BLEND_MS = 150;
const DECAY = Math.exp(-3 / ((BLEND_MS * TICK_HZ) / 1000));
/** A correction bigger than this is a jump, taken at once. */
export const SNAP_DIST = 120;
const SNAP_ANGLE = 2.5;
/** The most ticks replayed after a frame, and the most one `advance` steps (the next frame puts things right). */
const MAX_REPLAY = 45;
const MAX_STEPS = 90;

/** Where to draw a runner: its centre and its lean. */
export interface Pose {
  x: number;
  y: number;
  a: number;
}

/** The newest frame's facts about the round, as the room has them. */
export interface RoundInfo {
  /** The frame's tick. */
  k: number;
  go: number;
  deadline: number;
  /** The tick the round was decided, or −1. */
  end: number;
  quota: number;
  finished: number;
}

export class NetRound {
  /** This browser's world, at `world.tick` (the room's present plus your lead). */
  readonly world: World;
  /** Every runner as the room had them in the newest frame (their finish and place are the room's word). */
  readonly auth: (Runner | null)[] = Array<Runner | null>(MAX_RUNNERS).fill(null);
  readonly info: RoundInfo = { k: 0, go: 0, deadline: 0, end: -1, quota: 0, finished: 0 };
  /** A frame has arrived. */
  started = false;
  /** Your runner's slot (−1: you're not running this round). */
  mySlot = -1;
  /** What happened in steps taken here (not in replays), every runner's: for your own sounds, at once. */
  ownEvents: SimEvent[] = [];
  /** Each runner a tick before `world`, and what's left of its last correction. */
  private readonly prev: Pose[] = Array.from({ length: MAX_RUNNERS }, () => ({ x: 0, y: 0, a: 0 }));
  private readonly off: Pose[] = Array.from({ length: MAX_RUNNERS }, () => ({ x: 0, y: 0, a: 0 }));
  private readonly shown: (Pose & { mode: number; on: boolean })[] = Array.from({ length: MAX_RUNNERS }, () => ({
    x: 0,
    y: 0,
    a: 0,
    mode: 0,
    on: false,
  }));
  /** Your input changes: from tick `k` on, `b`. */
  private inputs: { k: number; b: number }[] = [];
  private lastBits = 0;
  private readonly held: number[] = Array<number>(MAX_RUNNERS).fill(0);

  /** `run` is the room's `state.run`: frames of another run aren't this round's. */
  constructor(
    readonly course: Course,
    readonly run: number,
  ) {
    this.world = newWorld(course, [], 0);
  }

  /** Your runner in this browser's world, or null. */
  get mine(): Runner | null {
    return this.mySlot >= 0 ? this.world.runners[this.mySlot] : null;
  }

  /** Send the input again at the next step, changed or not (after a reconnect, which may have lost it). */
  resend(): void {
    this.lastBits = -1;
  }

  /** Your input on tick `t`, as you sent it. */
  inputAt(t: number): number {
    for (let i = this.inputs.length - 1; i >= 0; i--) if (this.inputs[i].k <= t) return this.inputs[i].b;
    return 0;
  }

  /**
   * A frame from the room. Returns false for one of another run, or older than the newest (it
   * came late), which changes nothing.
   */
  frame(f: Frame, mySlot: number): boolean {
    if (f.run !== this.run) return false;
    if (this.started && f.k < this.info.k) return false;
    const w = this.world;
    // Where everyone is drawn now, to blend from.
    for (let s = 0; s < MAX_RUNNERS; s++) {
      const r = this.started ? w.runners[s] : null;
      const sh = this.shown[s];
      sh.on = !!r;
      if (r) {
        sh.x = r.x + this.off[s].x;
        sh.y = r.y + this.off[s].y;
        sh.a = r.a + this.off[s].a;
        sh.mode = r.mode;
      }
    }
    const F = f.k;
    let T = this.started ? Math.max(w.tick, F) : F;
    if (T - F > MAX_REPLAY) T = F + MAX_REPLAY;

    readFrame(f, w);
    w.events.length = 0;
    this.started = true;
    this.mySlot = mySlot >= 0 && w.runners[mySlot] ? mySlot : -1;
    const i = this.info;
    i.k = F;
    i.go = f.go;
    i.deadline = f.dl;
    i.end = f.end;
    i.quota = f.q;
    i.finished = f.fin;
    for (let s = 0; s < MAX_RUNNERS; s++) {
      const r = w.runners[s];
      this.auth[s] = r ? copyRunner(r, this.auth[s] ?? undefined) : null;
      this.held[s] = r ? r.last : 0;
    }

    // From the frame to where this browser was, on your inputs.
    this.keepPrev();
    for (let t = F; t < T && !isDone(w); t++) {
      if (this.mySlot >= 0) this.held[this.mySlot] = this.inputAt(t);
      this.keepPrev();
      stepWorld(w, this.held);
    }
    w.events.length = 0;

    for (let s = 0; s < MAX_RUNNERS; s++) {
      const r = w.runners[s];
      const sh = this.shown[s];
      const o = this.off[s];
      o.x = o.y = o.a = 0;
      if (!r || !sh.on) continue;
      const dx = sh.x - r.x;
      const dy = sh.y - r.y;
      const da = sh.a - r.a;
      const jump =
        dx * dx + dy * dy > SNAP_DIST * SNAP_DIST || Math.abs(da) > SNAP_ANGLE || (sh.mode === OUT) !== (r.mode === OUT);
      if (jump) {
        const p = this.prev[s];
        p.x = r.x;
        p.y = r.y;
        p.a = r.a;
        continue;
      }
      o.x = dx;
      o.y = dy;
      o.a = da;
    }

    // Inputs the room has used are done with, but the one in force at the frame.
    let keep = 0;
    while (keep + 1 < this.inputs.length && this.inputs[keep + 1].k <= F) keep++;
    if (keep) this.inputs.splice(0, keep);
    return true;
  }

  /**
   * Bring the world up to now. `present` is the room's tick now (fractions allowed); this browser
   * runs `lead` ticks ahead of it. `sample` reads the controls (once, if anything steps; it gets
   * your runner, or null when you have none to steer) and `send` gets each change of your input
   * with the tick it took effect on.
   */
  advance(present: number, lead: number, sample: (me: Runner | null) => number, send: (k: number, b: number) => void): void {
    if (!this.started) return;
    const w = this.world;
    const target = Math.floor(present + lead);
    if (w.tick >= target || isDone(w)) return;
    if (target - w.tick > MAX_STEPS) w.tick = target - MAX_STEPS;
    const me = this.mine;
    const steering = !!me && me.mode !== DONE;
    const bits = steering ? sample(me) : (sample(null), 0);
    while (w.tick < target && !isDone(w)) {
      if (steering) {
        if (bits !== this.lastBits) {
          this.inputs.push({ k: w.tick, b: bits });
          this.lastBits = bits;
          send(w.tick, bits);
        }
        this.held[this.mySlot] = bits;
      }
      this.keepPrev();
      for (const o of this.off) {
        o.x *= DECAY;
        o.y *= DECAY;
        o.a *= DECAY;
      }
      stepWorld(w, this.held);
      if (w.events.length) {
        this.ownEvents.push(...w.events);
        w.events.length = 0;
      }
    }
  }

  /**
   * Where to draw the runner in `slot` at tick `at` (the room's present plus your lead, with its
   * fraction): between its last two ticks, with what's left of its correction. Null: nobody's there.
   */
  pose(slot: number, at: number, out: Pose = { x: 0, y: 0, a: 0 }): Pose | null {
    const r = this.world.runners[slot];
    if (!r) return null;
    const p = this.prev[slot];
    const o = this.off[slot];
    let f = Math.max(0, Math.min(1, at - this.world.tick));
    // Put back at a checkpoint this tick: it doesn't slide there from where it fell.
    if ((r.x - p.x) * (r.x - p.x) + (r.y - p.y) * (r.y - p.y) > SNAP_DIST * SNAP_DIST) f = 1;
    out.x = p.x + (r.x - p.x) * f + o.x;
    out.y = p.y + (r.y - p.y) * f + o.y;
    out.a = p.a + (r.a - p.a) * f + o.a;
    return out;
  }

  private keepPrev(): void {
    for (let s = 0; s < MAX_RUNNERS; s++) {
      const r = this.world.runners[s];
      if (!r) continue;
      const p = this.prev[s];
      p.x = r.x;
      p.y = r.y;
      p.a = r.a;
    }
  }
}
