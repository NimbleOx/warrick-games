/**
 * Behind the home screen: CPU floats race round a track picked at random while the camera
 * circles one of them slowly, moving on to another now and then. A new race when one ends. It's
 * only for show: it steps on animation frames, and a hidden tab just pauses it.
 */

import { randomSeed } from "@warrick/kit/shared/rng";
import { COUNTDOWN_TICKS, PLAYER_COLORS, TICK_HZ } from "../shared/constants";
import { churnPose, isOver, standings } from "../shared/sim";
import { TRACKS } from "../shared/tracks";
import { LocalRoom } from "./loopback";
import type { DrawChurn, DrawKart, View } from "./view";

const FLOATS = 6;
const LAPS = 3;
/** The camera moves on to another float after this long (seconds). */
const DWELL = 14;

interface Was {
  x: number;
  y: number;
  a: number;
}

export class Attract {
  private room: LocalRoom | null = null;
  private start = 0;
  private lastNow = 0;
  private prev: (Was | null)[] = [];
  private readonly drawn: DrawKart[] = [];
  private readonly churns: DrawChurn[] = [];
  private focus = 0;
  private focusAt = 0;

  constructor(private readonly view: View) {}

  private reset(now: number): void {
    const track = TRACKS[Math.floor(Math.random() * TRACKS.length)];
    const seats = Array.from({ length: FLOATS }, (_, slot) => ({
      slot,
      cpu: slot % 3 === 0 ? ("hard" as const) : ("normal" as const),
    }));
    this.room = new LocalRoom(track, seats, randomSeed(), LAPS);
    // Skip the countdown: the backdrop is already under way.
    this.room.world.tick = this.room.world.go = COUNTDOWN_TICKS;
    this.start = now - (this.room.world.tick * 1000) / TICK_HZ;
    this.prev = [];
    this.focus = Math.floor(Math.random() * FLOATS);
    this.focusAt = now;
    this.view.setTrack(track);
    this.view.clearEffects();
    this.view.snap();
  }

  frame(now: number): void {
    if (!this.room || this.view.current !== this.room.world.track) this.reset(now);
    const room = this.room!;
    const w = room.world;
    if (this.lastNow && now - this.lastNow > 500) this.start += now - this.lastNow;
    this.lastNow = now;
    if (isOver(w)) {
      this.reset(now);
      return this.frame(now);
    }
    const clock = ((now - this.start) * TICK_HZ) / 1000;
    const target = Math.floor(clock);
    let steps = 0;
    while (w.tick < target && steps++ < 8) {
      this.prev = w.karts.map((k, i) => {
        if (!k) return null;
        const p = this.prev[i] ?? { x: 0, y: 0, a: 0 };
        p.x = k.x;
        p.y = k.y;
        p.a = k.a;
        return p;
      });
      room.step();
      this.view.events(w.events, (s) => PLAYER_COLORS[s % PLAYER_COLORS.length]);
      w.events = [];
    }
    if (w.tick < target) this.start = now - (w.tick * 1000) / TICK_HZ;
    // Now and then, move on to another float: one near the front, usually.
    if (now - this.focusAt > DWELL * 1000) {
      const order = standings(w);
      const pick = order[Math.floor(Math.random() * Math.min(3, order.length))];
      if (pick !== undefined && pick !== this.focus) {
        this.focus = pick;
        this.view.snap();
      }
      this.focusAt = now;
    }
    const f = Math.max(0, Math.min(1, clock - w.tick));
    this.drawn.length = 0;
    for (const k of w.karts) {
      if (!k) continue;
      const p = this.prev[k.slot] ?? k;
      let da = k.a - p.a;
      if (da > Math.PI) da -= Math.PI * 2;
      if (da < -Math.PI) da += Math.PI * 2;
      this.drawn.push({
        slot: k.slot,
        k,
        color: PLAYER_COLORS[k.slot % PLAYER_COLORS.length],
        pose: { x: p.x + (k.x - p.x) * f, y: p.y + (k.y - p.y) * f, a: p.a + da * f },
        ghost: k.fin > 0,
      });
    }
    this.churns.length = 0;
    for (const c of w.churns) this.churns.push({ id: c.id, owner: c.owner, pose: churnPose(w.track, c) });
    this.view.draw(
      {
        karts: this.drawn,
        churns: this.churns,
        spills: w.spills,
        crates: w.pads,
        focus: w.karts[this.focus] ? this.focus : (this.drawn[0]?.slot ?? -1),
        intro: 1,
        cinematic: true,
      },
      now,
    );
  }
}
