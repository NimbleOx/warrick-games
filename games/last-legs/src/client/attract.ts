/**
 * Behind the home screen: eight CPU runners race a random course while the camera keeps to the
 * front of the field, and another race starts when one is over. It's only for show: it steps on
 * animation frames, and a hidden tab just pauses it.
 */

import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { randomSeed } from "@warrick/kit/shared/rng";
import { COUNTDOWN_TICKS, MAX_RUNNERS, PLAYER_COLORS, TICK_HZ, placesFor } from "../shared/constants";
import { buildCourse, planCourse } from "../shared/course";
import { isDone, newRunner } from "../shared/sim";
import { LocalRoom } from "./loopback";
import type { DrawFrame, DrawRunner, ViewApi } from "./view-api";

const LEVELS: CpuLevel[] = ["hard", "normal", "normal", "easy", "hard", "normal", "easy", "normal"];
/** A runner that moves further than this in a tick was put back: it's drawn there at once. */
const SNAP = 120;

export class Attract {
  private room: LocalRoom | null = null;
  private start = 0;
  private lastNow = 0;
  private readonly prev = Array.from({ length: MAX_RUNNERS }, () => ({ x: 0, y: 0, a: 0 }));
  private readonly drawn: DrawRunner[] = [];
  private readonly frameData: DrawFrame;

  constructor(private readonly view: ViewApi) {
    for (let slot = 0; slot < MAX_RUNNERS; slot++) {
      // Names are left empty: the backdrop has no tags.
      this.drawn.push({
        slot,
        name: "",
        color: PLAYER_COLORS[slot],
        me: false,
        away: false,
        r: newRunner(slot, 0, 0),
        x: 0,
        y: 0,
        a: 0,
      });
    }
    this.frameData = { course: null!, tick: 0, saws: [], runners: [], focus: -1, go: 0 };
  }

  private reset(now: number): void {
    const seed = randomSeed();
    const course = buildCourse(planCourse(seed, Math.floor(Math.random() * 3), 3));
    const order = Array.from({ length: MAX_RUNNERS }, (_, i) => i).sort(() => Math.random() - 0.5);
    const seats = order.map((slot) => ({ slot, cpu: LEVELS[slot] }));
    const room = new LocalRoom(course, seats, seed, placesFor(MAX_RUNNERS));
    // Skip the countdown: the backdrop is already under way.
    room.world.tick = room.world.go = COUNTDOWN_TICKS;
    this.room = room;
    this.start = now - (room.world.tick * 1000) / TICK_HZ;
    for (const r of room.world.runners) {
      if (!r) continue;
      const p = this.prev[r.slot];
      p.x = r.x;
      p.y = r.y;
      p.a = r.a;
    }
    const f = this.frameData;
    f.course = course;
    f.saws = room.world.saws;
    f.go = room.world.go;
    f.runners.length = 0;
    for (const d of this.drawn) if (room.world.runners[d.slot]) f.runners.push(d);
    this.view.setCourse(course);
    this.view.clearEffects();
    this.view.snap();
  }

  frame(now: number): void {
    if (!this.room || isDone(this.room.world)) this.reset(now);
    const room = this.room!;
    const w = room.world;
    // Back from a pause (a hidden tab): carry on from where it was.
    if (this.lastNow && now - this.lastNow > 500) this.start += now - this.lastNow;
    this.lastNow = now;
    const clock = ((now - this.start) * TICK_HZ) / 1000;
    const target = Math.floor(clock);
    let steps = 0;
    while (w.tick < target && steps++ < 8 && !isDone(w)) {
      for (const r of w.runners) {
        if (!r) continue;
        const p = this.prev[r.slot];
        p.x = r.x;
        p.y = r.y;
        p.a = r.a;
      }
      room.step();
      if (w.events.length) {
        this.view.events(w.events);
        w.events.length = 0;
      }
    }
    if (w.tick < target) this.start = now - (w.tick * 1000) / TICK_HZ;
    // Drawn a tick behind, between the last two ticks.
    const f = Math.max(0, Math.min(1, clock - w.tick));
    for (const d of this.frameData.runners) {
      const r = w.runners[d.slot];
      if (!r) continue;
      const p = this.prev[d.slot];
      const far = (r.x - p.x) * (r.x - p.x) + (r.y - p.y) * (r.y - p.y) > SNAP * SNAP;
      const t = far ? 1 : f;
      d.r = r;
      d.x = p.x + (r.x - p.x) * t;
      d.y = p.y + (r.y - p.y) * t;
      d.a = p.a + (r.a - p.a) * t;
    }
    const fd = this.frameData;
    fd.tick = w.tick - 1 + f;
    fd.saws = w.saws;
    this.view.draw(fd, now);
  }
}
