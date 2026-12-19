/**
 * Behind the home screen: six CPU karts battle on Top Deck while the camera drifts over the
 * whole arena. A new round when one ends. It's only for show: it steps on animation frames, and
 * a hidden tab just pauses it.
 */

import { randomSeed } from "@warrick/kit/shared/rng";
import { ARENAS } from "../shared/arenas";
import { COUNTDOWN_TICKS, PLAYER_COLORS, TICK_HZ } from "../shared/constants";
import { isOver, type Kart } from "../shared/sim";
import { LocalRoom } from "./loopback";
import { copyKart } from "./predict";
import type { DrawKart, View } from "./view";

const KARTS = 6;

export class Attract {
  private room: LocalRoom | null = null;
  private start = 0;
  private lastNow = 0;
  private prev: (Kart | null)[] = [];
  private readonly drawn: DrawKart[] = [];

  constructor(private readonly view: View) {}

  private reset(now: number): void {
    const arena = ARENAS[Math.floor(Math.random() * ARENAS.length)];
    const seats = Array.from({ length: KARTS }, (_, slot) => ({
      slot,
      cpu: slot % 3 === 0 ? ("hard" as const) : ("normal" as const),
    }));
    this.room = new LocalRoom(arena, seats, randomSeed(), 75 * TICK_HZ);
    // Skip the countdown: the backdrop is already under way.
    this.room.world.tick = this.room.world.go = COUNTDOWN_TICKS;
    this.start = now - (this.room.world.tick * 1000) / TICK_HZ;
    this.prev = [];
    this.view.setArena(arena);
    this.view.clearEffects();
    this.view.snap();
  }

  frame(now: number): void {
    if (!this.room || this.view.current !== this.room.world.arena) this.reset(now);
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
      this.prev = w.karts.map((k) => (k ? copyKart(k, this.prev[k.slot] ?? undefined) : null));
      room.step();
      this.view.events(w.events, (s) => PLAYER_COLORS[s % PLAYER_COLORS.length]);
      w.events = [];
    }
    if (w.tick < target) this.start = now - (w.tick * 1000) / TICK_HZ;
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
      });
    }
    this.view.draw(
      {
        karts: this.drawn,
        rockets: w.rockets.map((r) => ({ id: r.id, owner: r.owner, pose: r })),
        mines: w.mines,
        pads: w.pads,
        focus: null,
        cinematic: true,
      },
      now,
    );
  }
}
