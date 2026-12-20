/**
 * The hole on screen: the room's newest frame taken as the truth and stepped on to this screen's
 * present by the same sim, with the viewer's own putts that the room hasn't shown yet played
 * again at their ticks. No DOM here, so it runs on a timer (a hidden tab keeps up) and in tests.
 *
 * - The world runs a little ahead of the room (half the round trip and a margin: `main.ts` picks
 *   the target tick), so a putt stamped with this world's tick reaches the room before the room
 *   gets there, and the room plays it on the same tick.
 * - Every frame: copy it, replay to the tick this world had reached (pending putts at their
 *   ticks), and take that as the world. Where a ball is now drawn somewhere else, the difference
 *   is blended out over about 150 ms; a big jump, a ball hidden or shown (tunnels, splashes), put
 *   back, holed or gone is taken at once.
 * - Balls other than the viewer's are simply stepped on: the sim is deterministic and movers are
 *   a function of the tick, so they are where the room will have them unless someone putts.
 * - Events, each given once: the viewer's own ball's from the prediction (its putt, knocks and
 *   drop are heard at once) and everyone else's from the frames. An event of the viewer's that
 *   the prediction missed (a correction, a knock from someone else) still comes, from the replay
 *   or the frame, unless one like it was already given near that tick.
 */

import { MAX_BALLS, TICK_HZ } from "../shared/constants";
import { readFrame, type Frame } from "../shared/frame";
import type { Hole } from "../shared/hole";
import {
  EV_BALL,
  EV_PUTT,
  ST_HOLED,
  ST_OUT,
  ST_TUNNEL,
  ST_WAIT,
  copyWorld,
  newWorld,
  putt as simPutt,
  puttProblem,
  stepWorld,
  type Ball,
  type SimEvent,
  type World,
} from "../shared/sim";

/** A correction is blended out over about this long (three time constants). */
export const BLEND_MS = 150;
const DECAY = Math.exp(-3 / ((BLEND_MS * TICK_HZ) / 1000));
/** A correction bigger than this (units) is taken at once. */
export const SNAP_DIST = 160;
/** Running this many ticks ahead of the target (the room moved its clock back): start again from the frame. */
const REWIND_TICKS = 30;
/** Further behind the target than this: start again from the frame rather than step every tick shown. */
const CATCH_UP_TICKS = 120;
/** At most this many ticks replayed from a frame (past it, the next frame puts things right). */
const MAX_REPLAY = 900;
/** A putt the room hasn't shown or refused this long after its tick is dropped. */
const PUTT_TIMEOUT = 4 * TICK_HZ;
/** Event matching: a replayed event within this many ticks of one given is the same one. */
const SAME_TICKS = 12;
/** A frame's event matches one given from this far before the previous frame's tick. */
const FRAME_SLACK = 24;
/** Given events are remembered this long (ticks) for matching. */
const LOG_TICKS = 4 * TICK_HZ;

/** What `putt` returns: the message for the room. */
export interface PuttMsg {
  t: "putt";
  k: number;
  a: number;
  p: number;
  n: number;
}

/** A frame as the room sends it (`FrameMsg` in protocol.ts). */
export type RunFrame = Frame & { r: number };

/** A ball as it's drawn now. */
export interface ShownBall {
  slot: number;
  x: number;
  y: number;
  z: number;
  state: number;
}

interface Pending {
  k: number;
  a: number;
  p: number;
  n: number;
  /** Played in the world as it is now (cleared for each replay). */
  played: boolean;
}

/** A ball's drawing: where it was a tick ago and now, and what's left of the last correction. */
interface Track {
  px: number;
  py: number;
  pz: number;
  x: number;
  y: number;
  z: number;
  state: number;
  offX: number;
  offY: number;
  offZ: number;
}

const hidden = (state: number): boolean => state === ST_TUNNEL || state === ST_WAIT;
/** States between which a ball is drawn somewhere unrelated: no blend, no in-between. */
const look = (state: number): number => (hidden(state) ? 1 : state === ST_HOLED ? 2 : state === ST_OUT ? 3 : 0);

/** Whether an event is about `slot`'s ball. */
export function involves(e: SimEvent, slot: number): boolean {
  if (slot < 0) return false;
  return e[1] === slot || (e[0] === EV_BALL && e[2] === slot);
}

/** Two events of the same kind about the same balls. */
function sameKind(a: SimEvent, b: SimEvent): boolean {
  if (a[0] !== b[0]) return false;
  if (a[0] === EV_BALL) return Math.min(a[1], a[2]) === Math.min(b[1], b[2]) && Math.max(a[1], a[2]) === Math.max(b[1], b[2]);
  return a[1] === b[1];
}

export class NetHole {
  /** The newest frame, as the room sent it. */
  readonly base: World;
  /** The world on screen: the newest frame stepped on to `world.tick`. */
  world: World;
  /** A frame has arrived. */
  started = false;
  /** The newest frame's tick. */
  frameTick = -1;
  private spare: World;
  private pending: Pending[] = [];
  private nextN: number;
  private readonly tracks: (Track | null)[] = Array<Track | null>(MAX_BALLS).fill(null);
  /** Events to show and sound, not yet taken. */
  private out: SimEvent[] = [];
  /** The viewer's events given, with the tick each was at, for matching. */
  private given: { e: SimEvent; k: number }[] = [];

  /**
   * `run` is the world's (`GameState.run`); `mySlot` the viewer's ball (−1: watching); `firstN`
   * the number the next putt carries (after a recovery of the same hole, carry it on).
   */
  constructor(
    readonly hole: Hole,
    readonly run: number,
    public mySlot: number,
    bump: boolean,
    firstN = 1,
  ) {
    this.base = newWorld(hole, [], { bump });
    this.world = newWorld(hole, [], { bump });
    this.spare = newWorld(hole, [], { bump });
    this.nextN = firstN;
  }

  /** The number the next putt will carry. */
  get puttCount(): number {
    return this.nextN;
  }

  /** The viewer's putts sent but not yet in a frame. */
  get unconfirmed(): number {
    return this.pending.length;
  }

  /** Watch another ball (or none): putts not yet shown are forgotten. */
  setSlot(slot: number): void {
    if (slot === this.mySlot) return;
    this.mySlot = slot;
    this.pending = [];
    this.given = [];
  }

  /**
   * A frame from the room. One of another run, or older than the newest, changes nothing (false).
   * `fresh`: the welcome's snapshot after a reconnect, whose events are old news; it also
   * forgets putts the room may never have had.
   */
  frame(f: RunFrame, fresh = false): boolean {
    if (f.r !== this.run) return false;
    if (this.started && f.k < this.frameTick) return false;
    const prevTick = this.started ? this.frameTick : f.k - 60;
    readFrame(f, this.base);
    const events = fresh ? [] : this.base.events.slice();
    this.base.events.length = 0;
    this.frameTick = f.k;
    const me = this.mySlot;
    if (fresh) this.pending = [];

    // The room has shown these of the viewer's putts.
    for (const e of events) {
      if (e[0] === EV_PUTT && e[1] === me && this.pending.length) this.pending.shift();
    }
    this.pending = this.pending.filter((p) => p.k > f.k - PUTT_TIMEOUT);

    // Everyone else's events as the frame has them; the viewer's only if not given already.
    for (const e of events) {
      if (!involves(e, me)) this.out.push(e);
      else if (e[0] !== EV_PUTT) this.giveMine(e, f.k, prevTick - FRAME_SLACK, f.k + FRAME_SLACK);
    }

    const first = !this.started;
    this.started = true;
    this.rebuild(Math.max(f.k, first ? f.k : this.world.tick), !first && !fresh);
    this.prune();
    return true;
  }

  /** Step the world on to `target` (the room's present plus the lead; fractions allowed). */
  advance(target: number): void {
    if (!this.started) return;
    const t = Math.max(this.frameTick, Math.ceil(target));
    const w = this.world;
    if (t < w.tick - REWIND_TICKS || t - w.tick > CATCH_UP_TICKS) {
      this.rebuild(t, false);
      return;
    }
    while (w.tick < t) {
      // A putt played again here (after a rewind) was heard when it was made.
      this.playDue(w);
      this.collect(w, false);
      for (const tr of this.tracks) if (tr) this.fade(tr);
      stepWorld(w);
      this.collect(w, true);
      this.follow(false);
    }
  }

  /** Whether the viewer can putt now, and if not, why (the HUD's sentence). */
  problem(): string | null {
    if (!this.started) return "Joining the hole…";
    return puttProblem(this.world, this.mySlot);
  }

  canPutt(): boolean {
    return this.problem() === null;
  }

  /** The viewer's ball in the world on screen. */
  myBall(): Ball | null {
    return this.mySlot >= 0 ? this.world.balls[this.mySlot] : null;
  }

  /**
   * Putt now: played on the world on screen at once. Returns the message for the room, or null if
   * the ball can't be putted (see `problem`).
   */
  putt(angle: number, power: number): PuttMsg | null {
    if (!this.started || this.mySlot < 0) return null;
    const w = this.world;
    if (!simPutt(w, this.mySlot, angle, power)) return null;
    const k = w.tick;
    const p: Pending = { k, a: angle, p: power, n: this.nextN++, played: true };
    this.pending.push(p);
    this.collect(w, true);
    this.follow(false);
    return { t: "putt", k, a: angle, p: power, n: p.n };
  }

  /** The room didn't play putt `n`: take it back. False if it wasn't waiting. */
  refused(n: number): boolean {
    const i = this.pending.findIndex((p) => p.n === n);
    if (i < 0) return false;
    this.pending.splice(i, 1);
    if (this.started) this.rebuild(this.world.tick, false);
    return true;
  }

  /** What happened since the last call, each event once. */
  takeEvents(): SimEvent[] {
    const e = this.out;
    this.out = [];
    return e;
  }

  /**
   * The balls to draw at `tick` (the display tick, fractional; between the world's last two
   * ticks), with what's left of any correction.
   */
  balls(tick: number = this.world.tick): ShownBall[] {
    const out: ShownBall[] = [];
    const f = Math.max(0, Math.min(1, 1 - (this.world.tick - tick)));
    for (let s = 0; s < MAX_BALLS; s++) {
      const tr = this.tracks[s];
      if (!tr || !this.world.balls[s]) continue;
      out.push({
        slot: s,
        x: tr.px + (tr.x - tr.px) * f + tr.offX,
        y: tr.py + (tr.y - tr.py) * f + tr.offY,
        z: Math.max(0, tr.pz + (tr.z - tr.pz) * f + tr.offZ),
        state: tr.state,
      });
    }
    return out;
  }

  // ---------------------------------------------------------------- inside

  /** The world again: the newest frame stepped on to `t` with the pending putts. `blend`: ease the change in. */
  private rebuild(t: number, blend: boolean): void {
    const w = copyWorld(this.base, this.spare);
    for (const p of this.pending) p.played = false;
    const to = Math.min(t, w.tick + MAX_REPLAY);
    while (w.tick < to) {
      this.playDue(w);
      this.collect(w, false);
      stepWorld(w);
      this.collect(w, false);
    }
    this.playDue(w);
    this.collect(w, false);
    this.spare = this.world;
    this.world = w;
    this.follow(true, blend);
  }

  /** Play the pending putts that are due at the world's tick and not played in it yet. */
  private playDue(w: World): void {
    for (const p of this.pending) {
      if (p.played || p.k > w.tick) continue;
      // One that can't be played here waits (the room will play it or say no).
      if (simPutt(w, this.mySlot, p.a, p.p)) p.played = true;
    }
  }

  /**
   * Take the world's events. Stepping forward (`fresh`), the viewer's are given; in a replay only
   * those not given already. Everyone else's come from the frames.
   */
  private collect(w: World, fresh: boolean): void {
    const me = this.mySlot;
    for (const e of w.events) {
      if (!involves(e, me) || (e[0] === EV_PUTT && !fresh)) continue;
      if (fresh) this.give(e, w.tick);
      else this.giveMine(e, w.tick, w.tick - SAME_TICKS, w.tick + SAME_TICKS);
    }
    w.events.length = 0;
  }

  private give(e: SimEvent, k: number): void {
    this.out.push(e);
    this.given.push({ e, k });
  }

  /** Give one of the viewer's events unless one like it was given between `from` and `to`. */
  private giveMine(e: SimEvent, k: number, from: number, to: number): void {
    for (const g of this.given) if (g.k >= from && g.k <= to && sameKind(g.e, e)) return;
    this.give(e, k);
  }

  private prune(): void {
    const old = this.world.tick - LOG_TICKS;
    if (this.given.length && this.given[0].k < old) this.given = this.given.filter((g) => g.k >= old);
  }

  /** Let a correction fade by a tick. */
  private fade(tr: Track): void {
    tr.offX *= DECAY;
    tr.offY *= DECAY;
    tr.offZ *= DECAY;
    if (Math.abs(tr.offX) < 0.05) tr.offX = 0;
    if (Math.abs(tr.offY) < 0.05) tr.offY = 0;
    if (Math.abs(tr.offZ) < 0.05) tr.offZ = 0;
  }

  /**
   * Bring the tracks up to the world. A step (`whole` false) moves each on a tick; a new world
   * (`whole`) keeps each ball drawn where it was, with the difference to fade (`blend`), unless
   * it's a jump.
   */
  private follow(whole: boolean, blend = true): void {
    for (let s = 0; s < MAX_BALLS; s++) {
      const b = this.world.balls[s];
      const tr = this.tracks[s];
      if (!b) {
        this.tracks[s] = null;
        continue;
      }
      if (!tr) {
        this.tracks[s] = { px: b.x, py: b.y, pz: b.z, x: b.x, y: b.y, z: b.z, state: b.state, offX: 0, offY: 0, offZ: 0 };
        continue;
      }
      const jump = look(tr.state) !== look(b.state);
      if (whole) {
        const dx = tr.x + tr.offX - b.x;
        const dy = tr.y + tr.offY - b.y;
        const dz = tr.z + tr.offZ - b.z;
        const far = dx * dx + dy * dy > SNAP_DIST * SNAP_DIST;
        if (jump || far || !blend) {
          tr.offX = tr.offY = tr.offZ = 0;
          tr.px = b.x;
          tr.py = b.y;
          tr.pz = b.z;
        } else {
          // Keep the last tick's motion, moved with the correction.
          tr.px += b.x - tr.x;
          tr.py += b.y - tr.y;
          tr.pz += b.z - tr.z;
          tr.offX = dx;
          tr.offY = dy;
          tr.offZ = dz;
        }
      } else if (jump || (b.x - tr.x) ** 2 + (b.y - tr.y) ** 2 > SNAP_DIST * SNAP_DIST) {
        tr.px = b.x;
        tr.py = b.y;
        tr.pz = b.z;
        tr.offX = tr.offY = tr.offZ = 0;
      } else {
        tr.px = tr.x;
        tr.py = tr.y;
        tr.pz = tr.z;
      }
      tr.x = b.x;
      tr.y = b.y;
      tr.z = b.z;
      tr.state = b.state;
    }
  }
}
