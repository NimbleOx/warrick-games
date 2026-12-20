/**
 * Behind the home card: four CPU golfers play a hole of the course on a local world, drawn with
 * the game's renderer. A timer steps the world to the clock (so it runs whether or not animation
 * frames do) and animation frames draw it, catching the world up first so it moves smoothly. A new
 * hole, and new colours, when everyone's done or after a cap. No sound.
 */
import { CPU_LEVELS } from "@warrick/kit/shared/constants";
import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { randomSeed } from "@warrick/kit/shared/rng";
import { newBudget, newGolfer, think, type Golfer } from "../shared/ai";
import { PLAYER_COLORS, STEPS_PER_ROOM_TICK, TICK_HZ, secs } from "../shared/constants";
import { COURSE, holeAt } from "../shared/course";
import { isOver, newWorld, putt, retire, stepWorld, FIN_TIME, type World } from "../shared/sim";
import { createRenderer } from "./render";
import type { Renderer, Scene } from "./scene";

const GOLFERS = 4;
/** A hole that drags on is cut short after this long, and a finished one stays up this long. */
const CAP_TICKS = secs(50);
const LINGER_TICKS = secs(2.5);
/** At most this many ticks are caught up at once (a tab back from the background). */
const MAX_CATCHUP = 30;

export class Attract {
  readonly renderer: Renderer;
  private world: World | null = null;
  private golfers: Golfer[] = [];
  private colors: string[] = [];
  private hole = -1;
  private t0 = 0;
  private doneAt = -1;
  private timer: ReturnType<typeof setInterval> | null = null;
  private raf = 0;
  private scene: Scene | null = null;

  constructor(readonly canvas: HTMLCanvasElement) {
    this.renderer = createRenderer(canvas);
  }

  /** Run (the home card shows) or stop (it doesn't). */
  run(on: boolean): void {
    if (on && !this.timer) {
      if (!this.world) this.reset();
      this.t0 = performance.now() - (this.world!.tick / TICK_HZ) * 1000;
      this.timer = setInterval(() => this.advance(), 50);
      const frame = (): void => {
        this.raf = requestAnimationFrame(frame);
        this.draw();
      };
      this.raf = requestAnimationFrame(frame);
    } else if (!on && this.timer) {
      clearInterval(this.timer);
      cancelAnimationFrame(this.raf);
      this.timer = null;
      this.raf = 0;
    }
  }

  private reset(): void {
    let h = Math.floor(Math.random() * COURSE.holes.length);
    if (h === this.hole && COURSE.holes.length > 1) h = (h + 1) % COURSE.holes.length;
    this.hole = h;
    const slots = Array.from({ length: GOLFERS }, (_, i) => i);
    const world = newWorld(holeAt(h), slots);
    // Skip most of the countdown: the demo should get going.
    world.tick = Math.max(0, world.go - secs(0.8));
    this.world = world;
    const levels: CpuLevel[] = slots.map((i) => CPU_LEVELS[(i + 1) % CPU_LEVELS.length]);
    this.golfers = levels.map((l) => newGolfer(l, randomSeed()));
    const pool = [...PLAYER_COLORS];
    this.colors = slots.map(() => pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
    this.doneAt = -1;
    this.t0 = performance.now() - (world.tick / TICK_HZ) * 1000;
    this.renderer.setHole(world.hole);
  }

  /** Steps the world up to the clock. Called by the timer and before each draw. */
  private advance(): void {
    let w = this.world;
    if (!w) return;
    const target = Math.floor(((performance.now() - this.t0) / 1000) * TICK_HZ);
    if (target - w.tick > MAX_CATCHUP) this.t0 = performance.now() - ((w.tick + MAX_CATCHUP) / TICK_HZ) * 1000;
    let n = 0;
    while (w.tick < target && n++ < MAX_CATCHUP) {
      if (w.tick % STEPS_PER_ROOM_TICK === 0 && this.doneAt < 0) {
        const budget = newBudget();
        this.golfers.forEach((g, slot) => {
          const p = think(g, w!, slot, budget);
          if (p) putt(w!, slot, p.angle, p.power);
        });
      }
      stepWorld(w);
      if (this.doneAt < 0 && w.tick - w.go > CAP_TICKS) {
        w.balls.forEach((b, slot) => b && retire(w!, slot, FIN_TIME));
      }
      if (this.doneAt < 0 && isOver(w)) this.doneAt = w.tick;
      if (this.doneAt >= 0 && w.tick - this.doneAt > LINGER_TICKS) {
        this.reset();
        w = this.world!;
      }
    }
    // Nobody reads the events while frames don't run: keep them from piling up.
    if (w.events.length > 200) w.events.splice(0, w.events.length - 200);
  }

  private draw(): void {
    this.advance();
    const w = this.world;
    if (!w) return;
    const scene = (this.scene ??= {
      hole: w.hole,
      tick: 0,
      go: 0,
      end: 0,
      balls: [],
      canPutt: false,
      aim: null,
      events: [],
    });
    scene.hole = w.hole;
    scene.tick = w.tick + Math.min(1, ((performance.now() - this.t0) / 1000) * TICK_HZ - w.tick);
    scene.go = w.go;
    scene.end = w.end;
    scene.balls = [];
    w.balls.forEach((b, slot) => {
      if (!b) return;
      scene.balls.push({
        slot,
        x: b.x,
        y: b.y,
        z: b.z,
        state: b.state,
        color: this.colors[slot],
        name: "",
        mine: false,
        away: false,
      });
    });
    scene.events = w.events.slice();
    w.events.length = 0;
    this.renderer.draw(scene);
  }
}
