import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { mulberry32, randInt, randomSeed, shuffle, type Rng } from "@warrick/kit/shared/rng";
import { steer } from "../shared/ai";
import { PLAYER_COLORS, tickMsFor } from "../shared/constants";
import { LAYOUTS, layoutWalls, startSpots } from "../shared/layouts";
import { Sim } from "../shared/sim";
import { Renderer } from "./render";

const TICK_MS = tickMsFor("classic");
const LEVELS: CpuLevel[] = ["hard", "normal", "hard", "easy", "normal", "hard", "normal", "easy"];
/** A round of the demo lasts this long, then the next starts after a beat. */
const ROUND_SECONDS = 75;
const BETWEEN_MS = 1800;
/** Ticks played before the demo is first shown, so it never opens on bare soil. */
const WARMUP_TICKS = 60;

/**
 * The home screen's backdrop: CPU snakes playing a real round on an arena that covers the
 * window, with the same Sim and `steer` the room runs. One Sim is stepped (the room's part)
 * and its frames are applied to a second one through the Renderer (a client's part), just as in
 * a real game. A timer steps it and requestAnimationFrame draws it, only between start and stop.
 */
export class Attract {
  private readonly canvas: HTMLCanvasElement;
  private renderer: Renderer;
  private rng: Rng = mulberry32(randomSeed());
  private master: Sim | null = null;
  private levels: CpuLevel[] = [];
  private restartAt = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private raf = 0;
  private running = false;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    // At most one canvas pixel per CSS pixel: it's scaled up pixelated, and it sits under the home card's blur.
    this.renderer = new Renderer(canvas, { cover: true, maxDpr: 1 });
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    window.addEventListener("resize", this.onResize);
    this.renderer.resize();
    const [w, h] = this.grid();
    const cfg = this.master?.cfg;
    if (!cfg || cfg.w !== w || cfg.h !== h || this.master!.over) this.newRound();
    this.timer = setInterval(() => this.tick(), TICK_MS);
    const loop = (now: number): void => {
      if (!this.running) return;
      this.renderer.draw(now);
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    window.removeEventListener("resize", this.onResize);
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    cancelAnimationFrame(this.raf);
  }

  private onResize = (): void => {
    this.renderer.resize();
    const [w, h] = this.grid();
    const cfg = this.master?.cfg;
    if (!cfg || cfg.w !== w || cfg.h !== h) this.newRound();
  };

  /** The arena's size in cells: cells of about 1/20 of the window's short side, the wall included, covering it (the hedge carries on past it). */
  private grid(): [number, number] {
    const cssW = this.canvas.clientWidth || window.innerWidth;
    const cssH = this.canvas.clientHeight || window.innerHeight;
    const cell = Math.max(18, Math.min(28, Math.round(Math.min(cssW, cssH) / 20)));
    // Even sizes: the layouts are laid out about the middle, and the game's own arenas are all even.
    const even = (n: number, min: number): number => Math.max(min, 2 * Math.floor(n / 2));
    return [even(Math.floor(cssW / cell) - 2, 16), even(Math.floor(cssH / cell) - 2, 12)];
  }

  private tick(): void {
    if (!this.master) return;
    if (this.restartAt) {
      if (performance.now() >= this.restartAt) this.newRound();
      return;
    }
    const f = this.stepMaster();
    this.renderer.applyFrame(f, TICK_MS);
    if (this.master.over) this.restartAt = performance.now() + BETWEEN_MS;
  }

  private stepMaster() {
    const sim = this.master!;
    sim.snakes.forEach((s, i) => {
      if (!s.alive) return;
      const move = steer(sim, i, this.levels[i], this.rng);
      if (move.dir !== null) sim.queueTurn(i, move.dir);
      sim.setSprint(i, move.sprint);
    });
    return sim.step();
  }

  private newRound(): void {
    const rng = this.rng;
    const [w, h] = this.grid();
    const n = Math.max(4, Math.min(8, Math.round((w * h) / 180)));
    const layout = randInt(rng, 0, LAYOUTS.length - 1);
    const tps = 1000 / TICK_MS;
    const cfg = {
      w,
      h,
      walls: layoutWalls(layout, w, h),
      layout,
      tps,
      roundTicks: WARMUP_TICKS + ROUND_SECONDS * tps,
      pickups: true,
    };
    const starts = startSpots(n, w, h, rng).map((s, i) => ({ id: `cpu${i}`, ...s }));
    this.master = Sim.create(cfg, starts, randInt(rng, 1, 0x7fffffff));
    this.levels = shuffle(rng, LEVELS.slice(0, n));
    for (let k = 0; k < WARMUP_TICKS; k++) this.stepMaster();
    const colors = shuffle(rng, [...PLAYER_COLORS]).slice(0, n);
    this.renderer.setView({ sim: new Sim(this.master.snapshot()), colors, names: colors.map(() => ""), me: -1 });
    this.restartAt = 0;
  }
}
