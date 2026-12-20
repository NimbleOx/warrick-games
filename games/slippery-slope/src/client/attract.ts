/**
 * Behind the home screen: CPU sleds race down a course picked at random while the camera circles
 * one of them slowly, moving on to another now and then. A new race when one ends. It's only for
 * show: it steps on animation frames, and a hidden tab just pauses it.
 */

import { randomSeed } from "@warrick/kit/shared/rng";
import { COUNTDOWN_TICKS, PLAYER_COLORS, TICK_HZ } from "../shared/constants";
import { COURSES } from "../shared/courses";
import { isOver, standings } from "../shared/sim";
import { LocalRoom } from "./loopback";
import type { DrawSled, View } from "./view";

const SLEDS = 6;
/** The camera moves on to another sled after this long (seconds). */
const DWELL = 14;

interface Was {
  x: number;
  y: number;
  a: number;
  z: number;
}

export class Attract {
  private room: LocalRoom | null = null;
  private start = 0;
  private lastNow = 0;
  private prev: (Was | null)[] = [];
  private readonly drawn: DrawSled[] = [];
  private focus = 0;
  private focusAt = 0;

  constructor(private readonly view: View) {}

  private reset(now: number): void {
    const course = COURSES[Math.floor(Math.random() * COURSES.length)];
    const seats = Array.from({ length: SLEDS }, (_, slot) => ({
      slot,
      cpu: slot % 3 === 0 ? ("hard" as const) : ("normal" as const),
    }));
    this.room = new LocalRoom(course, seats, randomSeed());
    // Skip the countdown: the backdrop is already under way.
    this.room.world.tick = this.room.world.go = COUNTDOWN_TICKS;
    this.start = now - (this.room.world.tick * 1000) / TICK_HZ;
    this.prev = [];
    this.focus = Math.floor(Math.random() * SLEDS);
    this.focusAt = now;
    this.view.setCourse(course);
    this.view.clearEffects();
    this.view.snap();
  }

  frame(now: number): void {
    if (!this.room || this.view.current !== this.room.world.course) this.reset(now);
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
      this.prev = w.sleds.map((s, i) => {
        if (!s) return null;
        const p = this.prev[i] ?? { x: 0, y: 0, a: 0, z: 0 };
        p.x = s.x;
        p.y = s.y;
        p.a = s.a;
        p.z = s.z;
        return p;
      });
      room.step();
      this.view.events(w.events, (s) => PLAYER_COLORS[s % PLAYER_COLORS.length]);
      w.events = [];
    }
    if (w.tick < target) this.start = now - (w.tick * 1000) / TICK_HZ;
    // Now and then, move on to another sled: one near the front, usually, and never one that's finished.
    const followed = w.sleds[this.focus];
    if (now - this.focusAt > DWELL * 1000 || !followed || followed.fin > 0) {
      const order = standings(w).filter((slot) => w.sleds[slot]!.fin === 0);
      const pick = order[Math.floor(Math.random() * Math.min(3, order.length))];
      if (pick !== undefined && pick !== this.focus) {
        this.focus = pick;
        this.view.snap();
      }
      this.focusAt = now;
    }
    const f = Math.max(0, Math.min(1, clock - w.tick));
    this.drawn.length = 0;
    for (const s of w.sleds) {
      if (!s) continue;
      const p = this.prev[s.slot] ?? s;
      let da = s.a - p.a;
      if (da > Math.PI) da -= Math.PI * 2;
      if (da < -Math.PI) da += Math.PI * 2;
      this.drawn.push({
        slot: s.slot,
        s,
        color: PLAYER_COLORS[s.slot % PLAYER_COLORS.length],
        pose: {
          x: p.x + (s.x - p.x) * f,
          y: p.y + (s.y - p.y) * f,
          a: p.a + da * f,
          z: Math.max(0, p.z + (s.z - p.z) * f),
        },
        ghost: s.fin > 0,
      });
    }
    this.view.draw(
      {
        sleds: this.drawn,
        focus: w.sleds[this.focus] ? this.focus : (this.drawn[0]?.slot ?? -1),
        intro: 1,
        cinematic: true,
      },
      now,
    );
  }
}
