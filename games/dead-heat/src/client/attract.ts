import { DEFAULT_COLORS } from "@warrick/kit/shared/constants";
import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { mulberry32, randInt, randomSeed, shuffle } from "@warrick/kit/shared/rng";
import { createPilot, pilotHeld, type Pilot } from "../shared/ai";
import { TICK_HZ } from "../shared/constants";
import { makeCourse, type Course } from "../shared/course";
import { isRunning, newRunner } from "../shared/runner";
import { Track } from "../shared/track";
import { Renderer, poseAt } from "./render";
import type { DrawRunner } from "./sprites";

const LEVELS: CpuLevel[] = ["hard", "hard", "normal", "normal", "easy", "easy"];

interface Demo {
  pilot: Pilot;
  track: Track;
  color: string;
}

/**
 * The home screen's demo: CPU runners on a course of their own, run with `Track` and the pilots
 * straight (no room), the camera at the clock. It starts over a few seconds after one is left.
 */
export class Attract {
  private readonly renderer: Renderer;
  private readonly rng = mulberry32(randomSeed());
  private course!: Course;
  private runners: Demo[] = [];
  private start = 0;
  private lastNow = 0;
  private resetAt = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new Renderer(canvas);
    this.reset(performance.now());
  }

  frame(now: number): void {
    // The tab was hidden: don't fast-forward the race.
    if (now - this.lastNow > 500) this.start += now - this.lastNow;
    this.lastNow = now;
    if (this.resetAt && now > this.resetAt) this.reset(now);
    const clock = Math.max(0, ((now - this.start) * TICK_HZ) / 1000);
    const target = Math.floor(clock) + 1;
    for (const d of this.runners) {
      let steps = 0;
      while (d.track.runner.tick < target && steps++ < 20) {
        d.track.live(pilotHeld(d.pilot, this.course, d.track.runner, d.track.drops));
      }
    }
    const tick = Math.min(clock, this.course.ticks + 60);
    const camX = Renderer.camX(tick);
    const drawn: DrawRunner[] = [];
    for (const d of this.runners) {
      const pose = poseAt((t) => d.track.stateAt(t), Math.min(tick, d.track.runner.tick), camX, { color: d.color, ghost: false });
      if (pose) drawn.push(pose);
    }
    this.renderer.draw({ course: this.course, tick, runners: drawn, drops: [], pickups: [], now });
    const left = this.runners.filter((d) => isRunning(d.track.runner)).length;
    if (!this.resetAt && (left <= 1 || clock > this.course.ticks)) this.resetAt = now + 3000;
  }

  private reset(now: number): void {
    const rng = this.rng;
    this.course = makeCourse(randomSeed(), { pickups: false });
    const n = randInt(rng, 3, 5);
    const colors = shuffle(rng, [...DEFAULT_COLORS]);
    const levels = shuffle(rng, [...LEVELS]);
    this.runners = [];
    for (let i = 0; i < n; i++) {
      this.runners.push({
        pilot: createPilot(levels[i], randomSeed()),
        track: new Track(this.course, newRunner(), [], { keep: 16 }),
        color: colors[i],
      });
    }
    this.start = now + 600;
    this.lastNow = now;
    this.resetAt = 0;
  }
}
