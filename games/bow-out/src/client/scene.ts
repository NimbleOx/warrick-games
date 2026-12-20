/**
 * The round as this screen knows it: built from a snapshot, fed the room's frames. It keeps the
 * last few frames and plays them back about one frame behind the newest, on its own smooth clock
 * (in the round's ticks), so bodies move between frames however unevenly frames arrive. Arrows in
 * flight are carried along their arcs from the newest frame; arrows stuck in the arena and in
 * bodies, and the effects of each event, are applied when playback reaches the frame they came in.
 *
 * Nothing here waits on an animation frame: `frame` applies whatever the previous frame left
 * pending before queueing its own, so a background tab stays at most one frame behind and draws
 * the latest the moment it's visible again.
 */

import { ARENAS, PLAT_H, type Block, type Plat } from "../shared/arenas";
import {
  A_HEAVY,
  ARROW_G,
  ARROWS,
  CRATE_FALL,
  FOOT_B,
  FOOT_F,
  HEAD,
  HIP,
  PART_HEAD,
  POINTS,
  SIM_HZ,
  ST_GONE,
  ST_HOP,
  ST_STAND,
  STEPS_PER_FRAME,
  type ArrowKind,
} from "../shared/constants";
import type { ArcherFrame, Frame, SimEvent, Snapshot } from "../shared/protocol";
import { Fx } from "./fx";

/** The most arrows kept stuck in the arena, and in each body. */
const MAX_STUCK = 40;
const MAX_BODY = 8;
/** A body whose points jump further than this between two frames is snapped, not slid. */
const SNAP_DIST = 90;

export interface Stuck {
  x: number;
  y: number;
  /** Radians. */
  ang: number;
  kind: ArrowKind;
}

export interface BodyArrow {
  bone: number;
  /** 0–1 along the bone. */
  u: number;
  /** Radians from the bone's own angle. */
  ang: number;
  kind: ArrowKind;
}

export interface Flying {
  id: number;
  kind: ArrowKind;
  owner: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
}

/** What the scene tells its listener as playback reaches it: the room's events, and a hop's landing. */
export type SceneEvent = SimEvent | { e: "land"; on: number };

interface Landing {
  a: Flying;
  /** The tick its position is at, and the tick of the frame it was gone from. */
  k: number;
  until: number;
}

export class Scene {
  readonly run: number;
  readonly arena: number;
  readonly theme: number;
  readonly plats: Plat[];
  readonly blocks: Block[];
  /** By slot: the archer's own platform. */
  readonly on: number[];
  readonly fx = new Fx();
  /** Up to four frames, oldest first. */
  frames: Frame[];
  /** When the newest frame arrived (performance.now). */
  latestAt: number;
  /** The playback clock, in ticks. */
  clock: number;
  stuck: Stuck[] = [];
  body: BodyArrow[][];
  /** When each archer was last hit (performance.now), for their face. */
  hurtAt: number[] = [];
  /** Colours by slot, for effects; the screen sets them. */
  colors: string[] = [];
  /** Hears each event as playback reaches it (sounds, the feed). */
  listener: ((ev: SceneEvent) => void) | null = null;

  private pending: { k: number; ev: SceneEvent }[] = [];
  private landing = new Map<number, Landing>();
  /** The tick each flying arrow was first seen at. */
  private born = new Map<number, number>();
  /** The pose bracket for the current clock: frames i and i+1, and how far between them. */
  private bi = 0;
  private bt = 0;

  constructor(snap: Snapshot, now: number) {
    this.run = snap.run;
    this.arena = snap.arena;
    this.theme = ARENAS[snap.arena % ARENAS.length]?.theme ?? 0;
    this.plats = snap.plats;
    this.blocks = snap.blocks;
    this.on = snap.on;
    this.frames = [snap.f];
    this.latestAt = now;
    this.clock = snap.f.k;
    for (let i = 0; i + 3 < snap.stuck.length; i += 4)
      this.stuck.push({
        x: snap.stuck[i],
        y: snap.stuck[i + 1],
        ang: snap.stuck[i + 2] / 1000,
        kind: snap.stuck[i + 3] as ArrowKind,
      });
    this.stuck = this.stuck.slice(-MAX_STUCK);
    this.body = snap.f.a.map((_, slot) => {
      const raw = snap.body[slot] ?? [];
      const out: BodyArrow[] = [];
      for (let i = 0; i + 3 < raw.length; i += 4)
        out.push({ bone: raw[i], u: raw[i + 1] / 100, ang: raw[i + 2] / 1000, kind: raw[i + 3] as ArrowKind });
      return out.slice(-MAX_BODY);
    });
    for (let i = 0; i + 6 < snap.f.fl.length; i += 7) this.born.set(snap.f.fl[i], snap.f.k - 6);
  }

  get latest(): Frame {
    return this.frames[this.frames.length - 1];
  }

  /** The round's tick now, as near as this screen can tell (for clocks and countdowns). */
  kNow(now: number): number {
    return this.latest.k + (Math.min(Math.max(0, now - this.latestAt), 300) * SIM_HZ) / 1000;
  }

  archer(slot: number): ArcherFrame | undefined {
    return this.latest.a[slot];
  }

  // ---------------------------------------------------------------- frames in

  frame(f: Frame, now: number): void {
    const last = this.latest;
    if (f.k <= last.k) return;
    // Whatever the last frame left pending is due now.
    this.flush(Infinity);
    const ids = new Set<number>();
    for (let i = 0; i + 6 < f.fl.length; i += 7) {
      ids.add(f.fl[i]);
      if (!this.born.has(f.fl[i])) this.born.set(f.fl[i], f.k);
    }
    for (let i = 0; i + 6 < last.fl.length; i += 7) {
      const id = last.fl[i];
      if (ids.has(id)) continue;
      this.landing.set(id, { a: flyingAt(last.fl, i), k: last.k, until: f.k });
      this.born.delete(id);
    }
    // A hop that came down: dust.
    f.a.forEach((a, slot) => {
      const was = last.a[slot];
      if (was && was.s === ST_HOP && a.s === ST_STAND) this.pending.push({ k: f.k, ev: { e: "land", on: slot } });
    });
    for (const ev of f.ev ?? []) this.pending.push({ k: f.k, ev });
    this.frames.push(f);
    if (this.frames.length > 4) this.frames.shift();
    this.latestAt = now;
  }

  /** Moves the playback clock on by `dt` seconds and applies the events it has reached. */
  advance(now: number, dt: number): void {
    const latest = this.latest;
    const since = Math.min(Math.max(0, now - this.latestAt), 250);
    const target = Math.min(latest.k, latest.k - STEPS_PER_FRAME + (since * SIM_HZ) / 1000);
    if (Math.abs(target - this.clock) > 12) this.clock = target;
    else {
      let c = this.clock + dt * SIM_HZ;
      c += (target - c) * Math.min(1, dt * 5);
      this.clock = Math.min(latest.k, Math.max(this.clock, c));
    }
    this.clock = Math.max(this.clock, this.frames[0].k);
    this.flush(this.clock + 1.5);
    this.fx.update(dt);
    // The pose bracket for this clock.
    const fr = this.frames;
    let i = 0;
    while (i < fr.length - 2 && fr[i + 1].k < this.clock) i++;
    this.bi = i;
    const a = fr[i];
    const b = fr[i + 1];
    this.bt = b ? Math.min(1, Math.max(0, (this.clock - a.k) / Math.max(1, b.k - a.k))) : 0;
  }

  /** An archer's points at the playback clock, into `out` (x then y for each). Null if they're gone. */
  pose(slot: number, out: number[]): number[] | null {
    const a = this.frames[this.bi].a[slot];
    const nb = this.frames[this.bi + 1]?.a[slot];
    const last = this.latest.a[slot];
    if (!last || last.s === ST_GONE) return null;
    if (!a || !nb || a.s === ST_GONE || nb.s === ST_GONE) {
      const src = nb ?? a ?? last;
      for (let i = 0; i < POINTS * 2; i++) out[i] = src.p[i];
      return out;
    }
    let far = 0;
    for (let i = 0; i < POINTS * 2; i += 2) far = Math.max(far, Math.abs(nb.p[i] - a.p[i]) + Math.abs(nb.p[i + 1] - a.p[i + 1]));
    const t = far > SNAP_DIST ? 1 : this.bt;
    for (let i = 0; i < POINTS * 2; i++) out[i] = a.p[i] + (nb.p[i] - a.p[i]) * t;
    return out;
  }

  /** Arrows in the air at the playback clock. */
  flying(out: Flying[] = []): Flying[] {
    out.length = 0;
    const f = this.latest;
    for (let i = 0; i + 6 < f.fl.length; i += 7) {
      const a = flyingAt(f.fl, i);
      const born = this.born.get(a.id) ?? f.k;
      // Don't carry a new arrow back to before it was loosed.
      const t = Math.max(this.clock - f.k, born - 1.5 - f.k) / SIM_HZ;
      out.push(carry(a, t));
    }
    for (const [id, l] of this.landing) {
      if (this.clock > l.until + 1) {
        this.landing.delete(id);
        continue;
      }
      out.push(carry(l.a, (Math.min(this.clock, l.until) - l.k) / SIM_HZ));
    }
    return out;
  }

  /** Crates at the playback clock: id, x, y. */
  crates(): { id: number; x: number; y: number }[] {
    const f = this.latest;
    const dy = ((this.clock - f.k) * CRATE_FALL) / SIM_HZ;
    const out: { id: number; x: number; y: number }[] = [];
    for (let i = 0; i + 2 < f.cr.length; i += 3) out.push({ id: f.cr[i], x: f.cr[i + 1], y: f.cr[i + 2] + dy });
    return out;
  }

  // ---------------------------------------------------------------- events

  private flush(upTo: number): void {
    if (!this.pending.length) return;
    let n = 0;
    for (const item of this.pending) {
      if (item.k <= upTo) this.apply(item.ev);
      else this.pending[n++] = item;
    }
    this.pending.length = n;
  }

  private point(slot: number, pt: number): { x: number; y: number } | null {
    const a = this.latest.a[slot];
    return a ? { x: a.p[pt * 2], y: a.p[pt * 2 + 1] } : null;
  }

  private apply(ev: SceneEvent): void {
    const fx = this.fx;
    const now = performance.now();
    switch (ev.e) {
      case "hit": {
        this.landing.delete(ev.id);
        const list = (this.body[ev.on] ??= []);
        list.push({ bone: ev.bone, u: ev.u / 100, ang: ev.ang / 1000, kind: ev.kind });
        if (list.length > MAX_BODY) list.shift();
        this.hurtAt[ev.on] = now;
        const head = ev.part === PART_HEAD;
        fx.ring(ev.x, ev.y, 6, head ? 46 : 30, "#ffffff", head ? 0.4 : 0.28, head ? 6 : 4);
        fx.burst(ev.x, ev.y, head ? ["#fff6c9", "#ffd04d", "#ffffff"] : ["#ffffff", "#ffe2b0"], head ? 16 : 8, head ? 380 : 260);
        fx.pop(ev.x, ev.y - 26, `−${Math.round(ev.dmg)}`, head ? "#ffd04d" : "#ffffff", head ? 34 : 28, 0.9, 70);
        if (head) {
          fx.pop(ev.x, ev.y - 70, "HEAD SHOT!", "#ffd04d", 40, 1.2, 50);
          fx.kick(11);
        } else fx.kick(ev.kind === A_HEAVY || ev.dmg >= 24 ? 7 : 3);
        break;
      }
      case "stick": {
        this.landing.delete(ev.id);
        const ang = ev.ang / 1000;
        this.stuck.push({ x: ev.x, y: ev.y, ang, kind: ev.kind });
        if (this.stuck.length > MAX_STUCK) this.stuck.shift();
        fx.splinters(ev.x, ev.y, ang, this.chipColor(ev.x, ev.y), ev.kind === A_HEAVY ? 10 : 6);
        if (ev.kind === A_HEAVY) fx.kick(4);
        break;
      }
      case "bounce":
        fx.ring(ev.x, ev.y, 4, 26, "#b8ffcf", 0.3, 3);
        fx.burst(ev.x, ev.y, ["#b8ffcf", "#ffffff"], 6, 200);
        break;
      case "split":
        fx.ring(ev.x, ev.y, 4, 30, "#d9b8ff", 0.3, 3);
        fx.burst(ev.x, ev.y, ["#d9b8ff", "#ffffff"], 8, 220);
        break;
      case "claim": {
        this.landing.delete(ev.id);
        fx.burst(ev.x, ev.y, ["#c98d4e", "#a86d36", "#e8b878"], 14, 320, "chip");
        fx.burst(ev.x, ev.y - 50, ["#ff7a8a", "#7ad7ff", "#ffe066"], 12, 260, "chip");
        fx.ring(ev.x, ev.y, 10, 60, this.colors[ev.by] ?? "#ffffff", 0.45, 5);
        fx.pop(ev.x, ev.y - 30, `${ARROWS[ev.kind].name}!`, this.colors[ev.by] ?? "#ffffff", 34, 1.1, 60);
        break;
      }
      case "dodge": {
        const foot = this.point(ev.on, FOOT_F);
        if (foot && ev.k === "hop") fx.dust(foot.x, foot.y, 8);
        break;
      }
      case "land":
      case "up": {
        const a = this.point(ev.on, FOOT_F);
        const b = this.point(ev.on, FOOT_B);
        if (a && b) fx.dust((a.x + b.x) / 2, Math.max(a.y, b.y), ev.e === "up" ? 12 : 8);
        break;
      }
      case "down": {
        const hip = this.point(ev.on, HIP);
        if (hip) fx.dust(hip.x, hip.y + 30, 10);
        fx.kick(4);
        break;
      }
      case "out": {
        const h = this.point(ev.on, HEAD);
        if (h && ev.how !== "left") {
          const c = this.colors[ev.on] ?? "#ffffff";
          fx.pop(h.x, h.y - 60, ev.how === "fall" ? "FELL!" : "OUT!", c, 46, 1.4, 60);
          if (ev.how === "hit") fx.burst(h.x, h.y, [c, "#ffffff", "#ffd04d"], 26, 340, "chip");
          fx.kick(ev.how === "hit" ? 14 : 6);
        }
        break;
      }
      default:
        break;
    }
    this.listener?.(ev);
  }

  /** What chips off where an arrow sticks: stone in a block, the platform's own stuff in a slab. */
  private chipColor(x: number, y: number): string {
    for (const b of this.blocks) if (x >= b.x - 4 && x <= b.x + b.w + 4 && y >= b.y - 4 && y <= b.y + b.h + 4) return "#c9c1b4";
    for (const p of this.plats)
      if (Math.abs(x - p.x) <= p.w / 2 + 4 && y >= p.y - 4 && y <= p.y + PLAT_H + 4) return PLAT_CHIPS[this.theme] ?? "#b07a45";
    return "#b07a45";
  }
}

const PLAT_CHIPS = ["#c48a52", "#e0a86e", "#b9c3c0", "#c07a5a"];

function flyingAt(fl: number[], i: number): Flying {
  return { id: fl[i], kind: fl[i + 1] as ArrowKind, owner: fl[i + 2], x: fl[i + 3], y: fl[i + 4], vx: fl[i + 5], vy: fl[i + 6] };
}

/** An arrow carried `t` seconds along its arc (backwards for a negative `t`). */
function carry(a: Flying, t: number): Flying {
  // The same fall as `arcAt`, and the speed it has then.
  return { ...a, x: a.x + a.vx * t, y: a.y + a.vy * t + 0.5 * ARROW_G * t * t, vy: a.vy + ARROW_G * t };
}
