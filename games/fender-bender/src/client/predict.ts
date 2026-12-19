/**
 * The round as this browser plays it: your kart predicted, everyone else coasting. No DOM or
 * three.js here, so it runs on a timer (a hidden tab keeps up) and in the tests.
 *
 * - **Your kart** runs a little ahead of the room (`lead`: half the round trip and a margin), so an
 *   input stamped with the tick it took effect on reaches the room before the room gets there.
 *   On every frame it starts again from the room's kart at the frame's tick and replays your
 *   inputs since, with the other karts (as they were in the frame, coasting) solid, so a bump is
 *   felt at once. What's left over is blended in over about 150 ms; a jump is taken at once.
 * - **Everyone else** is drawn coasting on from the newest frame to the room's present (each kart
 *   on its own last input), eased towards each new frame. So are rockets; Bangers and pads count
 *   their timers down.
 * - Nothing steps before `go` or from `end` on, and a wrecked kart doesn't step.
 */

import { dcos, dsin, wrapAngle } from "@warrick/kit/shared/dmath";
import type { Arena } from "../shared/arenas";
import { DT, MAX_KARTS, TICK_HZ } from "../shared/constants";
import { newView, readFrame, type Frame, type RoundView } from "../shared/protocol";
import {
  EV_BUMP,
  ROCKET,
  collideKartKart,
  isAlive,
  keepIn,
  newKart,
  stepKart,
  type Kart,
  type Mine,
  type Pad,
  type SimEvent,
} from "../shared/sim";

/** A correction is blended in over about this long (three time constants). */
export const BLEND_MS = 150;
const DECAY = Math.exp(-3 / ((BLEND_MS * TICK_HZ) / 1000));
/** A correction bigger than this is a jump, taken at once. */
export const SNAP_DIST = 80;
const SNAP_ANGLE = 1.2;
/** The most ticks one `advance` steps (past it, the next frame puts things right). */
const MAX_STEPS = 90;

export function copyKart(from: Kart, into: Kart = newKart(0, 0, 0, 0)): Kart {
  return Object.assign(into, from);
}

/** Where to draw something: a position and heading. */
export interface Pose {
  x: number;
  y: number;
  a: number;
}

/**
 * A kart as it's drawn: its state now and a tick before (to draw between them), and what's left
 * of the last correction.
 */
export class Track {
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

  /**
   * The kart is now `cur` (and was `prev` a tick before): keep drawing it where it was, and let
   * the difference fade. A big difference, or coming back from a wreck, is taken at once.
   */
  correct(cur: Kart, prev: Kart): void {
    const dx = this.cur.x + this.offX - cur.x;
    const dy = this.cur.y + this.offY - cur.y;
    const da = wrapAngle(this.cur.a + this.offA - cur.a);
    const jump = dx * dx + dy * dy > SNAP_DIST * SNAP_DIST || Math.abs(da) > SNAP_ANGLE || this.cur.down > 0 !== cur.down > 0;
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

/** A rocket as it's drawn: coasting straight on from the frame, eased towards each new one. */
export interface ShownRocket {
  id: number;
  owner: number;
  x: number;
  y: number;
  a: number;
  life: number;
  offX: number;
  offY: number;
}

function coastRocket(r: { x: number; y: number; a: number; life: number }): void {
  r.x += dcos(r.a) * ROCKET.speed * DT;
  r.y += dsin(r.a) * ROCKET.speed * DT;
  if (r.life > 0) r.life--;
}

export class NetRound {
  /** The newest frame, as the room sent it. */
  readonly view: RoundView;
  /** A frame has arrived. */
  started = false;
  /** Your kart's slot in the newest frame (−1: you're not in it). */
  mySlot = -1;
  /** Your kart, predicted, at `myTick`. Null: you're not in the round. */
  mine: Track | null = null;
  myTick = 0;
  /** Everyone else, coasting, at `coastTick` (the room's present). Null: an empty slot, or yours. */
  readonly others: (Track | null)[] = Array<Track | null>(MAX_KARTS).fill(null);
  coastTick = 0;
  rockets: ShownRocket[] = [];
  mines: Mine[] = [];
  pads: Pad[] = [];
  /** What your own kart did in steps taken here (not in replays): uses, wall knocks, bumps. For sounds. */
  ownEvents: SimEvent[] = [];
  /** Everyone else as they are at `myTick`: solid in your kart's steps. */
  private readonly solid: (Kart | null)[] = Array<Kart | null>(MAX_KARTS).fill(null);
  /** Your input changes: from tick `k` on, `b`. */
  private inputs: { k: number; b: number }[] = [];
  private lastBits = 0;
  private readonly scratch = newKart(0, 0, 0, 0);
  private readonly scratchPrev = newKart(0, 0, 0, 0);

  constructor(readonly arena: Arena) {
    this.view = newView(arena);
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
   * A frame from the room. Returns false for one older than the newest (it came late), which
   * changes nothing.
   */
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
      else this.others[s] = new Track(cur);
    }
    const shown = new Map(this.rockets.map((r) => [r.id, r]));
    this.rockets = v.rockets.map((r) => {
      const n: ShownRocket = { ...r, offX: 0, offY: 0 };
      for (let t = F; t < P; t++) coastRocket(n);
      const old = shown.get(r.id);
      if (old) {
        n.offX = old.x + old.offX - n.x;
        n.offY = old.y + old.offY - n.y;
        if (n.offX * n.offX + n.offY * n.offY > SNAP_DIST * SNAP_DIST) n.offX = n.offY = 0;
      }
      return n;
    });
    const gone = P - F;
    this.mines = v.mines.map((m) => ({ ...m, arm: Math.max(0, m.arm - gone), life: Math.max(0, m.life - gone) }));
    this.pads = v.pads.map((p) => ({ ...p, refill: p.item ? 0 : Math.max(0, p.refill - gone) }));
    this.coastTick = P;

    // Your kart: the room's, with your inputs since replayed.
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
    else this.mine = new Track(me);
    this.myTick = T;
    // Inputs the room has used are done with, but the one in force at the frame.
    let keep = 0;
    while (keep + 1 < this.inputs.length && this.inputs[keep + 1].k <= F) keep++;
    if (keep) this.inputs.splice(0, keep);
    return true;
  }

  /**
   * Bring the round up to now. `present` is the room's tick now (fractions allowed); your kart
   * runs `lead` ticks ahead of it. `sample` reads the controls (once, if your kart steps at all)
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
      if (t >= v.go && t < v.end) {
        for (const r of this.rockets) {
          coastRocket(r);
          r.offX *= DECAY;
          r.offY *= DECAY;
        }
        for (const m of this.mines) {
          if (m.arm > 0) m.arm--;
          if (m.life > 0) m.life--;
        }
        for (const p of this.pads) if (!p.item && p.refill > 0) p.refill--;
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

  /** Where to draw your kart now (between its last two ticks). */
  myPose(present: number, lead: number, out?: Pose): Pose | null {
    return this.mine ? this.mine.pose(present + lead - this.myTick, out) : null;
  }

  /** Where to draw another kart now. */
  otherPose(slot: number, present: number, out?: Pose): Pose | null {
    const tr = this.others[slot];
    return tr ? tr.pose(present - this.coastTick, out) : null;
  }

  /** Where to draw a rocket now. */
  rocketPose(r: ShownRocket, present: number, out: Pose = { x: 0, y: 0, a: 0 }): Pose {
    const f = Math.max(0, Math.min(1, present - this.coastTick));
    const moving = this.coastTick >= this.view.go && this.coastTick < this.view.end ? 1 : 0;
    out.x = r.x + dcos(r.a) * ROCKET.speed * DT * f * moving + r.offX;
    out.y = r.y + dsin(r.a) * ROCKET.speed * DT * f * moving + r.offY;
    out.a = r.a;
    return out;
  }

  /** A kart that isn't yours, on its own last input. */
  private coast(k: Kart, t: number): void {
    if (t < this.view.go || t >= this.view.end) return;
    if (k.down > 0) {
      // The room brings it back; until then it counts down (never to 0 here).
      if (k.down > 1) k.down--;
      return;
    }
    stepKart(k, k.last, this.arena);
  }

  /** One step of your kart (and the solid copies of everyone else with it). */
  private stepMine(me: Kart, t: number, bits: number, events: SimEvent[] | null): void {
    const v = this.view;
    for (const o of this.solid) if (o) this.coast(o, t);
    if (t < v.go || me.down > 0) {
      // As the room does: held buttons are remembered, so a hold isn't a press later.
      me.last = bits;
      if (t >= v.go && me.down > 1) me.down--;
      return;
    }
    if (t >= v.end) return;
    stepKart(me, bits, this.arena, events ?? undefined);
    for (let s = 0; s < MAX_KARTS; s++) {
      const o = this.solid[s];
      if (!isAlive(o)) continue;
      const bump = s < me.slot ? collideKartKart(o, me) : collideKartKart(me, o);
      if (!bump) continue;
      keepIn(me, this.arena);
      keepIn(o, this.arena);
      if (events && bump.power > 0)
        events.push([EV_BUMP, me.slot, s, Math.round(bump.power), Math.round(bump.x), Math.round(bump.y)]);
    }
  }
}
