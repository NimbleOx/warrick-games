/**
 * The race as this browser sees it: your sled predicted, everyone else coasting. No DOM or
 * three.js here, so it runs on a timer (a hidden tab keeps up) and in the tests.
 *
 * - **Your sled** runs a little ahead of the room (`lead`: half the round trip and a margin), so
 *   an input stamped with the tick it took effect on reaches the room before the room gets there.
 *   On every frame it starts again from the room's sled at the frame's tick and replays your
 *   inputs since, with the other sleds (as they were in the frame, coasting) solid, so a bump is
 *   felt at once. What's left over is blended in over about 150 ms; a jump is taken at once. The
 *   replay starts from the room's `last`, so a hop fires on a press exactly where the room's does
 *   (`stepSled` keeps `last`). A finished sled takes no input (`stepSled` sees to that).
 * - **Everyone else** coasts on from the newest frame to the room's present (each sled on its own
 *   last input, in the air too: `stepSled` flies it), eased towards each new frame. Coasting on a
 *   held hop never hops again: the bit is in `last` already.
 * - Nothing steps before `go` or from `end` on; at `go` every sled gets the room's push-off.
 * - Each sled's `tow` is the frame's: only the room works it out.
 * - A race recovered after a restart starts its ticks again: `restarted` tells, and the caller
 *   makes a new `NetRound`.
 */

import { dcos, dsin, wrapAngle } from "@warrick/kit/shared/dmath";
import { MAX_SLEDS, TICK_HZ } from "../shared/constants";
import { locate, type Course, type Located } from "../shared/courses";
import { newView, readFrame, type Frame, type RoundView } from "../shared/protocol";
import {
  EV_BUMP,
  PUSH,
  TUNE,
  collideSleds,
  forwardSpeed,
  isRacing,
  newSled,
  stepSled,
  type SimEvent,
  type Sled,
} from "../shared/sim";

/** A correction is blended in over about this long (three time constants). */
export const BLEND_MS = 150;
const DECAY = Math.exp(-3 / ((BLEND_MS * TICK_HZ) / 1000));
/** A correction bigger than this is a jump, taken at once. */
export const SNAP_DIST = 80;
const SNAP_ANGLE = 1.2;
/** The most ticks one `advance` steps (past it, the next frame puts things right). */
const MAX_STEPS = 90;
/** A frame this many ticks older than the newest is a race that started its ticks again (a recovery), not a late one. */
export const RESTART_TICKS = 30;

export function copySled(from: Sled, into: Sled = newSled(0, 0, 0, 0)): Sled {
  return Object.assign(into, from);
}

/** Where to draw a sled: a position, heading and height above the snow. */
export interface Pose {
  x: number;
  y: number;
  a: number;
  z: number;
}

/** Whether a frame belongs to a race that started its ticks again (recovered after a restart). */
export function restarted(round: NetRound, f: Frame): boolean {
  return round.started && f.k < round.view.tick - RESTART_TICKS;
}

/**
 * A sled as it's drawn: its state now and a tick before (to draw between them), and what's left
 * of the last correction.
 */
export class Shown {
  readonly cur: Sled;
  readonly prev: Sled;
  offX = 0;
  offY = 0;
  offA = 0;
  offZ = 0;

  constructor(s: Sled) {
    this.cur = copySled(s);
    this.prev = copySled(s);
  }

  /** Before a step: remember where it was, and let the correction fade. */
  push(): void {
    copySled(this.cur, this.prev);
    this.offX *= DECAY;
    this.offY *= DECAY;
    this.offA *= DECAY;
    this.offZ *= DECAY;
    if (Math.abs(this.offX) < 0.01) this.offX = 0;
    if (Math.abs(this.offY) < 0.01) this.offY = 0;
    if (Math.abs(this.offA) < 1e-4) this.offA = 0;
    if (Math.abs(this.offZ) < 0.01) this.offZ = 0;
  }

  /** The sled is now `cur` (and was `prev` a tick before): keep drawing it where it was, and let the difference fade. A big difference is taken at once. */
  correct(cur: Sled, prev: Sled): void {
    const dx = this.cur.x + this.offX - cur.x;
    const dy = this.cur.y + this.offY - cur.y;
    const da = wrapAngle(this.cur.a + this.offA - cur.a);
    const dz = this.cur.z + this.offZ - cur.z;
    const jump = dx * dx + dy * dy > SNAP_DIST * SNAP_DIST || Math.abs(da) > SNAP_ANGLE;
    copySled(cur, this.cur);
    if (jump) {
      copySled(cur, this.prev);
      this.offX = this.offY = this.offA = this.offZ = 0;
      return;
    }
    copySled(prev, this.prev);
    this.offX = dx;
    this.offY = dy;
    this.offA = da;
    // Never drawn under the snow.
    this.offZ = Math.max(-cur.z, dz);
  }

  /** Where to draw it, `f` (0 to 1) of the way from `prev` to `cur`. */
  pose(f: number, out: Pose = { x: 0, y: 0, a: 0, z: 0 }): Pose {
    const p = this.prev;
    const c = this.cur;
    const t = Math.max(0, Math.min(1, f));
    out.x = p.x + (c.x - p.x) * t + this.offX;
    out.y = p.y + (c.y - p.y) * t + this.offY;
    out.a = p.a + wrapAngle(c.a - p.a) * t + this.offA;
    out.z = Math.max(0, p.z + (c.z - p.z) * t + this.offZ);
    return out;
  }
}

const scratchLoc: Located = { seg: 0, t: 0, along: 0, d: 0, x: 0, y: 0 };

export class NetRound {
  /** The newest frame, as the room sent it. */
  readonly view: RoundView;
  /** A frame has arrived. */
  started = false;
  /** Your sled's slot in the newest frame (−1: you're not in it). */
  mySlot = -1;
  /** Your sled, predicted, at `myTick`. Null: you're not in the race. */
  mine: Shown | null = null;
  myTick = 0;
  /** Everyone else, coasting, at `coastTick` (the room's present). Null: an empty slot, or yours. */
  readonly others: (Shown | null)[] = Array<Shown | null>(MAX_SLEDS).fill(null);
  coastTick = 0;
  /** What your own sled did in steps taken here (not in replays): takeoffs, landings, wipeouts, gates, banks, bumps. For sounds and the banner. */
  ownEvents: SimEvent[] = [];
  /** Everyone else as they are at `myTick`: solid in your sled's steps. */
  private readonly solid: (Sled | null)[] = Array<Sled | null>(MAX_SLEDS).fill(null);
  /** Your input changes: from tick `k` on, `b`. */
  private inputs: { k: number; b: number }[] = [];
  private lastBits = 0;
  private readonly scratch = newSled(0, 0, 0, 0);
  private readonly scratchPrev = newSled(0, 0, 0, 0);

  constructor(readonly course: Course) {
    this.view = newView(course);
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

  /** The race time (ticks) at the end of the step from tick `t`, as `stepWorld` counts it. */
  private raceTickAfter(t: number): number {
    return this.view.base + Math.max(0, t - this.view.go) + 1;
  }

  /** A frame from the room. Returns false for one older than the newest (it came late), which changes nothing. */
  frame(f: Frame, mySlot: number): boolean {
    if (this.started && f.k < this.view.tick) return false;
    const v = readFrame(f, this.view);
    this.started = true;
    this.mySlot = mySlot;
    const F = f.k;

    // Everyone else: from the frame on to the present.
    const P = Math.max(this.coastTick, F);
    for (let s = 0; s < MAX_SLEDS; s++) {
      const k = v.sleds[s];
      if (!k || s === mySlot) {
        this.others[s] = null;
        continue;
      }
      const cur = copySled(k, this.scratch);
      const prev = copySled(k, this.scratchPrev);
      for (let t = F; t < P; t++) {
        copySled(cur, prev);
        this.coast(cur, t);
      }
      const tr = this.others[s];
      if (tr) tr.correct(cur, prev);
      else this.others[s] = new Shown(cur);
    }
    this.coastTick = P;

    // Your sled: the room's, with your inputs since replayed.
    const room = mySlot >= 0 ? v.sleds[mySlot] : null;
    if (!room) {
      this.mine = null;
      this.myTick = Math.max(this.myTick, F);
      return true;
    }
    const T = this.mine && this.myTick > F ? this.myTick : F;
    for (let s = 0; s < MAX_SLEDS; s++) {
      const k = v.sleds[s];
      this.solid[s] = k && s !== mySlot ? copySled(k, this.solid[s] ?? undefined) : null;
    }
    const me = copySled(room, this.scratch);
    const prev = copySled(room, this.scratchPrev);
    for (let t = F; t < T; t++) {
      copySled(me, prev);
      this.stepMine(me, t, this.inputAt(t), null);
    }
    if (this.mine) this.mine.correct(me, prev);
    else this.mine = new Shown(me);
    this.myTick = T;
    // Inputs the room has used are done with, but the one in force at the frame.
    let keep = 0;
    while (keep + 1 < this.inputs.length && this.inputs[keep + 1].k <= F) keep++;
    if (keep) this.inputs.splice(0, keep);
    return true;
  }

  /**
   * Bring the race up to now. `present` is the room's tick now (fractions allowed); your sled
   * runs `lead` ticks ahead of it. `sample` reads the controls (once, if your sled steps at all)
   * and `send` gets each input change with the tick it took effect on.
   */
  advance(present: number, lead: number, sample: (me: Sled) => number, send: (k: number, b: number) => void): void {
    if (!this.started) return;
    const v = this.view;
    const P = Math.min(Math.floor(present), v.end);
    if (P - this.coastTick > MAX_STEPS) this.coastTick = P - MAX_STEPS;
    while (this.coastTick < P) {
      const t = this.coastTick;
      for (const tr of this.others) {
        if (!tr) continue;
        tr.push();
        this.coast(tr.cur, t);
      }
      this.coastTick++;
    }

    const mine = this.mine;
    if (!mine) return;
    const target = Math.min(Math.floor(present + lead), v.end);
    if (this.myTick >= target) return;
    if (target - this.myTick > MAX_STEPS) this.myTick = target - MAX_STEPS;
    const bits = sample(mine.cur);
    while (this.myTick < target) {
      const t = this.myTick;
      if (bits !== this.lastBits) {
        this.inputs.push({ k: t, b: bits });
        this.lastBits = bits;
        send(t, bits);
      }
      mine.push();
      this.stepMine(mine.cur, t, bits, this.ownEvents);
      this.myTick++;
    }
  }

  /** Where to draw your sled now (between its last two ticks). */
  myPose(present: number, lead: number, out?: Pose): Pose | null {
    return this.mine ? this.mine.pose(present + lead - this.myTick, out) : null;
  }

  /** Where to draw another sled now. */
  otherPose(slot: number, present: number, out?: Pose): Pose | null {
    const tr = this.others[slot];
    return tr ? tr.pose(present - this.coastTick, out) : null;
  }

  /** A sled that isn't yours, on its own last input. */
  private coast(s: Sled, t: number): void {
    if (t < this.view.go || t >= this.view.end) return;
    if (t === this.view.go) pushOff(s);
    stepSled(s, s.last, this.course, this.raceTickAfter(t));
  }

  /** One step of your sled (and the solid copies of everyone else with it). */
  private stepMine(me: Sled, t: number, bits: number, events: SimEvent[] | null): void {
    for (const o of this.solid) if (o) this.coast(o, t);
    if (t < this.view.go) {
      // As the room does: held buttons are remembered, so a hop held through the countdown isn't a press at GO.
      me.last = bits;
      return;
    }
    if (t >= this.view.end) return;
    if (t === this.view.go) pushOff(me);
    const now = this.raceTickAfter(t);
    stepSled(me, bits, this.course, now, events ?? undefined);
    if (!isRacing(me)) return;
    for (let s = 0; s < MAX_SLEDS; s++) {
      const o = this.solid[s];
      if (!isRacing(o)) continue;
      const bump = s < me.slot ? collideSleds(o, me) : collideSleds(me, o);
      if (!bump) continue;
      settle(me, this.course, now);
      settle(o, this.course, now);
      if (events && bump.power > 0)
        events.push([EV_BUMP, me.slot, s, Math.round(bump.power), Math.round(bump.x), Math.round(bump.y)]);
    }
  }
}

/** The push-off at GO, as `stepWorld` gives it. */
function pushOff(s: Sled): void {
  if (s.fin > 0 || forwardSpeed(s) >= PUSH.speed) return;
  s.vx = dcos(s.a) * PUSH.speed;
  s.vy = dsin(s.a) * PUSH.speed;
}

/**
 * After a bump: find the sled on the course again, keep it inside the banks and see whether the
 * push took it over the line, as the room does.
 */
function settle(s: Sled, c: Course, raceTick: number): void {
  const before = s.along;
  const at = locate(c, s.x, s.y, s.seg, scratchLoc);
  s.seg = at.seg;
  s.along = at.along;
  s.d = at.d;
  const R = TUNE.radius;
  const lim = c.wall - R;
  if (s.d > lim || s.d < -lim) {
    const side = s.d > 0 ? 1 : -1;
    bounce(s, -c.ty[s.seg] * side, c.tx[s.seg] * side, side * s.d - lim);
    s.d = side * lim;
  }
  if (s.along < R) {
    bounce(s, -c.tx[0], -c.ty[0], R - s.along);
    s.along = R;
  } else if (s.along > c.total - R) {
    const i = c.n - 2;
    bounce(s, c.tx[i], c.ty[i], s.along - (c.total - R));
    s.along = c.total - R;
  }
  if (s.fin === 0 && before < c.finish && s.along >= c.finish) s.fin = Math.max(1, raceTick);
}

/** The bank's bounce, as the sim's. */
function bounce(s: Sled, nx: number, ny: number, depth: number): void {
  s.x -= nx * depth;
  s.y -= ny * depth;
  const vn = s.vx * nx + s.vy * ny;
  if (vn <= 0) return;
  let tx = s.vx - vn * nx;
  let ty = s.vy - vn * ny;
  const along = Math.sqrt(tx * tx + ty * ty);
  if (along > 0) {
    const keep = Math.max(0, along - vn * TUNE.bankScrape) / along;
    tx *= keep;
    ty *= keep;
  }
  s.vx = tx - vn * TUNE.bankBounce * nx;
  s.vy = ty - vn * TUNE.bankBounce * ny;
}
