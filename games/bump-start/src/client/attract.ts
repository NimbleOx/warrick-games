/**
 * Behind the home screen: a CPU driver takes a stage while the camera flies along. A new stage
 * (and a new paint) each run. It's only for show: it steps on animation frames, and a hidden tab
 * just pauses it.
 */

import { randomSeed } from "@warrick/kit/shared/rng";
import { PLAYER_COLORS, TICK_HZ } from "../shared/constants";
import { makePilot, type Pilot } from "../shared/pilot";
import { emptyView, viewOf } from "../shared/protocol";
import { Car, startCar, stepCar } from "../shared/sim";
import { STAGES, type Stage } from "../shared/stages";
import { lerpView } from "./race";
import type { View } from "./view";

export class Attract {
  private stage!: Stage;
  private car!: Car;
  private readonly prev = new Car();
  private pilot!: Pilot;
  private color: string = PLAYER_COLORS[0];
  private start = 0;
  private lastNow = 0;
  private doneAt = 0;
  private last = -1;
  private readonly a = emptyView();
  private readonly b = emptyView();
  private readonly out = emptyView();

  constructor(private readonly view: View) {}

  private reset(now: number): void {
    let i = Math.floor(Math.random() * STAGES.length);
    if (STAGES.length > 1 && i === this.last) i = (i + 1) % STAGES.length;
    this.last = i;
    this.stage = STAGES[i];
    this.car = startCar(this.stage);
    this.prev.copyFrom(this.car);
    this.pilot = makePilot("hard", randomSeed());
    this.color = PLAYER_COLORS[Math.floor(Math.random() * PLAYER_COLORS.length)];
    this.start = now;
    this.doneAt = 0;
    this.view.setStage(this.stage);
    this.view.snap();
  }

  frame(now: number): void {
    if (!this.stage || this.view.stage !== this.stage) this.reset(now);
    // The tab was hidden: don't fast-forward.
    if (this.lastNow && now - this.lastNow > 500) this.start += now - this.lastNow;
    this.lastNow = now;
    const c = this.car;
    if (c.finish >= 0 && !this.doneAt) this.doneAt = now;
    if ((this.doneAt && now - this.doneAt > 3500) || c.tick > this.stage.capTicks) {
      this.reset(now);
      return this.frame(now);
    }
    const clock = ((now - this.start) * TICK_HZ) / 1000;
    const target = Math.floor(clock);
    let steps = 0;
    while (c.tick < target && steps++ < 12) {
      this.prev.copyFrom(c);
      // Past the finish it rolls to a stop.
      stepCar(c, c.finish >= 0 ? 2 : this.pilot.decide(c, this.stage), this.stage);
    }
    if (c.tick < target) this.start = now - (c.tick * 1000) / TICK_HZ;
    const f = Math.max(0, Math.min(1, clock - c.tick));
    const v = lerpView(this.out, viewOf(this.prev, this.a), viewOf(c, this.b), f);
    this.view.draw(
      {
        clock: c.tick + f,
        cars: [{ id: "attract", view: v, color: this.color, ghost: false }],
        focus: v,
        cp: c.finish >= 0 ? -2 : c.cp,
        cinematic: true,
      },
      now,
    );
  }
}
