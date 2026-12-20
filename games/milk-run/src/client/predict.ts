/**
 * The race as this browser sees it: your float predicted, everyone else coasting. No DOM or
 * three.js here, so it runs on a timer (a hidden tab keeps up) and in the tests.
 *
 * - **Your float** runs a little ahead of the room (`lead`: half the round trip and a margin), so
 *   an input stamped with the tick it took effect on reaches the room before the room gets there.
 *   On every frame it starts again from the room's float at the frame's tick and replays your
 *   inputs since, with the other floats (as they were in the frame, coasting) solid, so a bump is
 *   felt at once. What's left over is blended in over about 150 ms; a jump is taken at once. A
 *   finished float takes no input (`stepKart` sees to that) and is a ghost.
 * - **Everyone else** coasts on from the newest frame to the room's present (each float on its own
 *   last input), eased towards each new frame. Churns roll on along the track (their drift across
 *   it waits for the next frame); puddles and crates count their timers down.
 * - Nothing steps before `go` or from `end` on.
 * - A race recovered after a restart starts its ticks again: `restarted` tells, and the caller
 *   makes a new `NetRound`.
 */

import { wrapAngle } from "@warrick/kit/shared/dmath";
import { DT, MAX_KARTS, TICK_HZ } from "../shared/constants";
import { newView, readFrame, type Frame, type RoundView } from "../shared/protocol";
import {
  CHURN,
  EV_BUMP,
  TUNE,
  churnPose,
  collideKartKart,
  isRacing,
  newKart,
  stepKart,
  type Churn,
  type Kart,
  type Pad,
  type SimEvent,
  type Spill,
} from "../shared/sim";
import { locate, wrapAlong, type Located, type Track, type TrackPoint } from "../shared/tracks";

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

export function copyKart(from: Kart, into: Kart = newKart(0, 0, 0, 0)): Kart {
  return Object.assign(into, from);
}

/** Where to draw something: a position and heading. */
export interface Pose {
  x: number;
  y: number;
  a: number;
}

/** Whether a frame belongs to a race that started its ticks again (recovered after a restart). */
export function restarted(round: NetRound, f: Frame): boolean {
  return round.started && f.k < round.view.tick - RESTART_TICKS;
}

/**
 * A float as it's drawn: its state now and a tick before (to draw between them), and what's left
 * of the last correction.
 */
export class Shown {
  readonly cur: Kart;
  readonly prev: Kart;
  offX = 0;
  offY = 0;
  offA = 0;

  constructor(k: Kart) {
    this.cur = copyKart(k);
    this.prev = copyKart(k);
  }

  /** Before a step: remember where it was, and let the correction fade. */
  push(): void {
    copyKart(this.cur, this.prev);
    this.offX *= DECAY;
    this.offY *= DECAY;
    this.offA *= DECAY;
    if (Math.abs(this.offX) < 0.01) this.offX = 0;
    if (Math.abs(this.offY) < 0.01) this.offY = 0;
    if (Math.abs(this.offA) < 1e-4) this.offA = 0;
  }

  /** The float is now `cur` (and was `prev` a tick before): keep drawing it where it was, and let the difference fade. A big difference is taken at once. */
  correct(cur: Kart, prev: Kart): void {
    const dx = this.cur.x + this.offX - cur.x;
    const dy = this.cur.y + this.offY - cur.y;
    const da = wrapAngle(this.cur.a + this.offA - cur.a);
    const jump = dx * dx + dy * dy > SNAP_DIST * SNAP_DIST || Math.abs(da) > SNAP_ANGLE;
    copyKart(cur, this.cur);
    if (jump) {
      copyKart(cur, this.prev);
      this.offX = this.offY = this.offA = 0;
      return;
    }
    copyKart(prev, this.prev);
    this.offX = dx;
    this.offY = dy;
    this.offA = da;
  }

  /** Where to draw it, `f` (0 to 1) of the way from `prev` to `cur`. */
  pose(f: number, out: Pose = { x: 0, y: 0, a: 0 }): Pose {
    const p = this.prev;
    const c = this.cur;
    const t = Math.max(0, Math.min(1, f));
    out.x = p.x + (c.x - p.x) * t + this.offX;
    out.y = p.y + (c.y - p.y) * t + this.offY;
    out.a = p.a + wrapAngle(c.a - p.a) * t + this.offA;
    return out;
  }
}

/** A churn as it's drawn: rolling on along the track from the frame, eased towards each new one. */
export interface ShownChurn extends Churn {
  offX: number;
  offY: number;
}

const scratchPt: TrackPoint = { x: 0, y: 0, a: 0, seg: 0 };
const scratchLoc: Located = { seg: 0, t: 0, along: 0, d: 0, x: 0, y: 0 };

export class NetRound {
  /** The newest frame, as the room sent it. */
  readonly view: RoundView;
  /** A frame has arrived. */
  started = false;
  /** Your float's slot in the newest frame (−1: you're not in it). */
  mySlot = -1;
  /** Your float, predicted, at `myTick`. Null: you're not in the race. */
  mine: Shown | null = null;
  myTick = 0;
  /** Everyone else, coasting, at `coastTick` (the room's present). Null: an empty slot, or yours. */
  readonly others: (Shown | null)[] = Array<Shown | null>(MAX_KARTS).fill(null);
  coastTick = 0;
  churns: ShownChurn[] = [];
  spills: Spill[] = [];
  pads: Pad[] = [];
  /** What your own float did in steps taken here (not in replays): uses, wall knocks, bumps, laps. For sounds and the banner. */
  ownEvents: SimEvent[] = [];
  /** Everyone else as they are at `myTick`: solid in your float's steps. */
  private readonly solid: (Kart | null)[] = Array<Kart | null>(MAX_KARTS).fill(null);
  /** Your input changes: from tick `k` on, `b`. */
  private inputs: { k: number; b: number }[] = [];
  private lastBits = 0;
  private readonly scratch = newKart(0, 0, 0, 0);
  private readonly scratchPrev = newKart(0, 0, 0, 0);

  constructor(readonly track: Track) {
    this.view = newView(track);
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
    for (let s = 0; s < MAX_KARTS; s++) {
      const k = v.karts[s];
      if (!k || s === mySlot) {
        this.others[s] = null;
        continue;
      }
      const cur = copyKart(k, this.scratch);
      const prev = copyKart(k, this.scratchPrev);
      for (let t = F; t < P; t++) {
        copyKart(cur, prev);
        this.coast(cur, t);
      }
      const tr = this.others[s];
      if (tr) tr.correct(cur, prev);
      else this.others[s] = new Shown(cur);
    }
    const shown = new Map(this.churns.map((c) => [c.id, c]));
    this.churns = v.churns.map((c) => {
      const n: ShownChurn = { ...c, offX: 0, offY: 0 };
      for (let t = F; t < P; t++) this.roll(n, t);
      const old = shown.get(c.id);
      if (old) {
        const was = churnPose(this.track, old, scratchPt);
        const wx = was.x + old.offX;
        const wy = was.y + old.offY;
        const now = churnPose(this.track, n, scratchPt);
        n.offX = wx - now.x;
        n.offY = wy - now.y;
        if (n.offX * n.offX + n.offY * n.offY > SNAP_DIST * SNAP_DIST) n.offX = n.offY = 0;
      }
      return n;
    });
    const gone = this.moving(F) ? P - F : 0;
    this.spills = v.spills.map((s) => ({ ...s, life: Math.max(0, s.life - gone) }));
    this.pads = v.pads.map((p) => ({ ...p, refill: Math.max(0, p.refill - gone) }));
    this.coastTick = P;

    // Your float: the room's, with your inputs since replayed.
    const room = mySlot >= 0 ? v.karts[mySlot] : null;
    if (!room) {
      this.mine = null;
      this.myTick = Math.max(this.myTick, F);
      return true;
    }
    const T = this.mine && this.myTick > F ? this.myTick : F;
    for (let s = 0; s < MAX_KARTS; s++) {
      const k = v.karts[s];
      this.solid[s] = k && s !== mySlot ? copyKart(k, this.solid[s] ?? undefined) : null;
    }
    const me = copyKart(room, this.scratch);
    const prev = copyKart(room, this.scratchPrev);
    for (let t = F; t < T; t++) {
      copyKart(me, prev);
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
   * Bring the race up to now. `present` is the room's tick now (fractions allowed); your float
   * runs `lead` ticks ahead of it. `sample` reads the controls (once, if your float steps at all)
   * and `send` gets each input change with the tick it took effect on.
   */
  advance(present: number, lead: number, sample: (me: Kart) => number, send: (k: number, b: number) => void): void {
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
      for (const c of this.churns) {
        this.roll(c, t);
        c.offX *= DECAY;
        c.offY *= DECAY;
      }
      if (this.moving(t)) {
        for (const s of this.spills) if (s.life > 0) s.life--;
        for (const p of this.pads) if (p.refill > 0) p.refill--;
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

  /** Where to draw your float now (between its last two ticks). */
  myPose(present: number, lead: number, out?: Pose): Pose | null {
    return this.mine ? this.mine.pose(present + lead - this.myTick, out) : null;
  }

  /** Where to draw another float now. */
  otherPose(slot: number, present: number, out?: Pose): Pose | null {
    const tr = this.others[slot];
    return tr ? tr.pose(present - this.coastTick, out) : null;
  }

  /** Where to draw a churn now. */
  churnPose(c: ShownChurn, present: number, out: Pose = { x: 0, y: 0, a: 0 }): Pose {
    const f = Math.max(0, Math.min(1, present - this.coastTick));
    const ahead = this.moving(this.coastTick) ? CHURN.speed * DT * f : 0;
    const p = churnPose(this.track, { ...c, along: wrapAlong(this.track, c.along + ahead) }, scratchPt);
    out.x = p.x + c.offX;
    out.y = p.y + c.offY;
    out.a = p.a;
    return out;
  }

  /** The race is running on tick `t`. */
  private moving(t: number): boolean {
    return t >= this.view.go && t < this.view.end;
  }

  /** A churn rolls on along the track, keeping its offset (its drift waits for the next frame). */
  private roll(c: Churn, t: number): void {
    if (!this.moving(t)) return;
    c.along = wrapAlong(this.track, c.along + CHURN.speed * DT);
    if (c.life > 0) c.life--;
  }

  /** A float that isn't yours, on its own last input. */
  private coast(k: Kart, t: number): void {
    if (!this.moving(t)) return;
    stepKart(k, k.last, this.track, this.view.laps, this.raceTickAfter(t));
  }

  /** One step of your float (and the solid copies of everyone else with it). */
  private stepMine(me: Kart, t: number, bits: number, events: SimEvent[] | null): void {
    for (const o of this.solid) if (o) this.coast(o, t);
    if (t < this.view.go) {
      // As the room does: held buttons are remembered, so a hold isn't a press later.
      me.last = bits;
      return;
    }
    if (t >= this.view.end) return;
    // A Churn or Spilt Milk it lets go of is the room's to launch: the next frame shows it.
    stepKart(me, bits, this.track, this.view.laps, this.raceTickAfter(t), events ?? undefined);
    if (!isRacing(me)) return;
    for (let s = 0; s < MAX_KARTS; s++) {
      const o = this.solid[s];
      if (!isRacing(o)) continue;
      const bump = s < me.slot ? collideKartKart(o, me) : collideKartKart(me, o);
      if (!bump) continue;
      settle(me, this.track);
      settle(o, this.track);
      if (events && bump.power > 0)
        events.push([EV_BUMP, me.slot, s, Math.round(bump.power), Math.round(bump.x), Math.round(bump.y)]);
    }
  }
}

/**
 * After a bump: find the float on the track again and keep it inside the walls, as the room does.
 * A push over the start line is left for the next step to count (it locates from where it was).
 */
function settle(k: Kart, track: Track): void {
  const at = locate(track, k.x, k.y, k.seg, scratchLoc);
  if (Math.abs(at.along - k.along) > track.total / 2) return;
  k.seg = at.seg;
  k.along = at.along;
  k.d = at.d;
  const lim = track.wall - TUNE.radius;
  if (k.d <= lim && k.d >= -lim) return;
  const side = k.d > 0 ? 1 : -1;
  const nx = -track.ty[k.seg] * side;
  const ny = track.tx[k.seg] * side;
  const depth = side * k.d - lim;
  k.x -= nx * depth;
  k.y -= ny * depth;
  k.d = side * lim;
  const vn = k.vx * nx + k.vy * ny;
  if (vn <= 0) return;
  const tx = k.vx - vn * nx;
  const ty = k.vy - vn * ny;
  k.vx = tx * TUNE.wallScrape - vn * TUNE.wallBounce * nx;
  k.vy = ty * TUNE.wallScrape - vn * TUNE.wallBounce * ny;
}
