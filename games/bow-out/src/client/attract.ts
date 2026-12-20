/**
 * Behind the home screen: a real round between two CPU archers, run here with the room's own
 * simulation and brains, drawn with the game's renderer. It's stepped on a timer (not only on
 * animation frames) while the home screen shows, and pauses while it's hidden. A new arena and
 * new colours each round.
 */

import { randomSeed } from "@warrick/kit/shared/rng";
import { ARENAS } from "../shared/arenas";
import { newBrain, think, type Brain } from "../shared/ai";
import { FRAME_MS, PLAYER_COLORS, STEPS_PER_FRAME } from "../shared/constants";
import { Round } from "../shared/sim";
import { Renderer, type Look } from "./render";
import { Scene } from "./scene";

/** The countdown before the CPUs may shoot, and how long a finished round stays up (frames). */
const OPEN_AFTER = 30;
const LINGER = 60;
/** A round that drags on is cut short (frames). */
const MAX_FRAMES = 1200;

export class Attract {
  readonly renderer: Renderer;
  private round: Round | null = null;
  private scene: Scene | null = null;
  private brains: Brain[] = [];
  private look: Look = { seats: [], me: -1, aim: null, labels: false };
  private frames = 0;
  private doneAt = -1;
  private arena = -1;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new Renderer(canvas);
  }

  /** Run (the home screen shows) or pause (it doesn't). */
  run(on: boolean): void {
    if (on && !this.timer) {
      if (!this.round) this.reset();
      this.timer = setInterval(() => this.step(), FRAME_MS);
    } else if (!on && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private reset(): void {
    let arena = Math.floor(Math.random() * ARENAS.length);
    if (arena === this.arena) arena = (arena + 1) % ARENAS.length;
    this.arena = arena;
    const round = new Round({
      seed: randomSeed(),
      arena,
      seats: [
        { slot: 0, plat: 0, side: 0 },
        { slot: 1, plat: 1, side: 1 },
      ],
    });
    this.round = round;
    this.brains = [newBrain("hard", randomSeed()), newBrain("normal", randomSeed())];
    const a = Math.floor(Math.random() * PLAYER_COLORS.length);
    const b = (a + 1 + Math.floor(Math.random() * (PLAYER_COLORS.length - 1))) % PLAYER_COLORS.length;
    this.look = {
      seats: [PLAYER_COLORS[a], PLAYER_COLORS[b]].map((color) => ({ name: "", color, mark: color, away: false })),
      me: -1,
      aim: null,
      labels: false,
    };
    this.scene = new Scene(round.snapshot(0), performance.now());
    this.frames = 0;
    this.doneAt = -1;
  }

  private step(): void {
    const round = this.round;
    if (!round || !this.scene) return this.reset();
    this.frames++;
    if (this.frames === OPEN_AFTER) round.open = true;
    if (round.open && this.doneAt < 0) this.brains.forEach((brain, slot) => think(round, slot, brain));
    for (let i = 0; i < STEPS_PER_FRAME; i++) round.step();
    this.scene.frame(round.frame(), performance.now());
    if (this.doneAt < 0 && round.open && (round.sidesStanding().length <= 1 || this.frames > MAX_FRAMES))
      this.doneAt = this.frames;
    if (this.doneAt >= 0 && this.frames - this.doneAt > LINGER) this.reset();
  }

  /** Draws it (on animation frames). */
  frame(now: number, dt: number): void {
    if (this.scene) this.renderer.draw(this.scene, this.look, now, dt);
  }
}
