// Behind the home card: a little scene played out by three characters with the real sim and drawn
// with the game's own view. One runs to a plate that latches, the door it holds opens, and they all
// go home together; the exit lights up, confetti, and it starts again with new colours. The world
// is stepped on a timer (not on animation frames) while the home screen shows, and pauses while
// it's hidden. The characters steer themselves towards where they should be and hop whatever is
// in the way, so the scene plays out however the physics is tuned.
import { DT, IN_JUMP, IN_LEFT, IN_RIGHT, PLAYER_COLORS } from "../shared/constants";
import { buildLevel } from "../shared/level";
import { newWorld, stepWorld } from "../shared/sim";
import type { LevelDef, World } from "../shared/types";
import { View } from "./view";

/** The scene: a plate that latches, a door it opens, a step to hop, the exit. */
export const ATTRACT_LEVEL: LevelDef = {
  id: "attract",
  name: "Home",
  idea: "Everyone home.",
  w: 1280,
  h: 640,
  spawn: { x: 170, y: 520 },
  parts: [
    { t: "solid", x: 0, y: 520, w: 1280, h: 120 },
    { t: "solid", x: 0, y: 330, w: 46, h: 190, look: "stone" },
    { t: "solid", x: 200, y: 400, w: 150, h: 20, look: "wood" },
    { t: "solid", x: 1180, y: 380, w: 100, h: 140, look: "stone" },
    { t: "solid", x: 600, y: 492, w: 64, h: 28, look: "stone" },
    { t: "box", id: "shelf-crate", x: 250, y: 360, w: 40, h: 40 },
    { t: "plate", id: "a", x: 420, y: 520, w: 70, latch: true },
    { t: "checkpoint", x: 720, y: 520 },
    { t: "mover", x: 850, y: 340, w: 26, h: 180, dx: 0, dy: -170, when: "a", look: "door" },
    { t: "exit", x: 990, y: 420, w: 150, h: 100 },
  ],
  stars: { 2: [10, 20], 3: [10, 20], 4: [10, 20] },
};

/** How long a finished scene stays up, and how long one may run, in seconds. */
const LINGER_S = 3.5;
const MAX_S = 28;

export class Attract {
  readonly view: View;
  private world: World | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private ticks = 0;
  private doneAt = -1;
  private stuck: number[] = [];
  private begun = 0;
  private stepped = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.view = new View(canvas);
    this.view.fitLevel = true;
    this.view.tags = false;
  }

  /** Run (the home screen shows) or pause (it doesn't). */
  run(on: boolean): void {
    if (on && !this.timer) {
      if (!this.world) this.reset();
      this.begun = performance.now();
      this.stepped = 0;
      this.timer = setInterval(() => this.tick(), 1000 / 60);
    } else if (!on && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private reset(): void {
    const level = buildLevel(ATTRACT_LEVEL, 3);
    const world = newWorld(level);
    // Three colours, a different three each time.
    const pool = [...PLAYER_COLORS];
    const colors: string[] = [];
    for (let i = 0; i < 3; i++) colors.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
    this.view.setLevel(
      level,
      colors.map((color, slot) => ({ slot, name: "", color, mine: false })),
    );
    this.world = world;
    this.ticks = 0;
    this.doneAt = -1;
    this.stuck = [0, 0, 0];
  }

  /** Steps the world up to the clock (a few steps at most, so a slow moment doesn't sprint). */
  private tick(): void {
    const due = Math.floor((performance.now() - this.begun) / (DT * 1000));
    if (due - this.stepped > 6) this.stepped = due - 6;
    while (this.stepped < due) {
      this.stepped++;
      this.step();
    }
  }

  private step(): void {
    const w = this.world;
    if (!w) return this.reset();
    this.ticks++;
    stepWorld(
      w,
      w.chars.map((_, slot) => this.think(w, slot)),
    );
    if (w.events.length) {
      this.view.events(w.events, w);
      w.events.length = 0;
    }
    if (w.done !== null && this.doneAt < 0) this.doneAt = this.ticks;
    if ((this.doneAt >= 0 && this.ticks - this.doneAt > LINGER_S / DT) || this.ticks > MAX_S / DT) this.reset();
  }

  /** One character's input: towards where they should be, hopping what's in the way. */
  private think(w: World, slot: number): number {
    const c = w.chars[slot];
    const level = w.level;
    const plate = level.plates[0];
    const door = w.movers[0];
    const open = door && door.p > 0.9;
    const e = level.exit;
    let tx: number;
    if (open) tx = e.x + 24 + slot * 46 + 14;
    else if (slot === 0) tx = plate.x + plate.w / 2;
    else tx = level.movers[0].x - 30 - slot * 36;
    // Wait a beat at the start, each a little later than the last.
    if (this.ticks < 100 + slot * 25) tx = c.x;
    const dx = tx - c.x;
    let bits = 0;
    if (Math.abs(dx) > 6) bits |= dx > 0 ? IN_RIGHT : IN_LEFT;
    const pushing = bits !== 0 && Math.abs(c.vx) < 25 && c.air === 0;
    this.stuck[slot] = pushing ? this.stuck[slot] + 1 : 0;
    if (this.stuck[slot] > 8 && this.stuck[slot] < 30) bits |= IN_JUMP;
    if (this.stuck[slot] >= 30) this.stuck[slot] = 0;
    return bits;
  }

  /** Draws it (on animation frames). */
  frame(now: number): void {
    if (this.world) this.view.draw(this.world, { focus: [], now });
  }
}
