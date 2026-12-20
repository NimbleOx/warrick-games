import { DEFAULT_COLORS } from "@warrick/kit/shared/constants";
import { mulberry32, randomSeed, type Rng } from "@warrick/kit/shared/rng";
import { turnTo } from "../shared/angles";
import { CpuBrain, type CpuLevel } from "../shared/ai";
import { QUARTER, ROUND_MAX, SEATS, TICK_MS } from "../shared/constants";
import { cornersFor } from "../shared/protocol";
import { World, addDueBalls, paddleHalf, startWorld, type SimEvent, type WorldSnapshot } from "../shared/sim";
import { turnsFor, type DrawState } from "./predict";
import type { Renderer, SeatLook } from "./render";

export interface LocalOpts {
  /** Does someone at the keyboard play (in the bottom left corner)? */
  human: boolean;
  cpus: CpuLevel[];
  /** The most balls the clock puts in play. */
  balls: number;
  /** Sounds and sparks for what happens (the sandbox); the home screen's demo is silent. */
  event?(ev: SimEvent, world: World): void;
}

/** The corner the keyboard plays from: bottom left, so the arena is drawn as it is. */
const HUMAN_SEAT = 3;
const BETWEEN_MS = 2500;

/**
 * A whole match run in the browser with no server: the home-screen demo (CPUs only) and the dev
 * sandbox (you against CPUs). It steps the same simulation the room does.
 */
export class LocalMatch {
  world!: World;
  round = 0;
  wins: number[] = new Array(SEATS).fill(0);
  /** The keyboard player's controls. */
  input = { tgt: QUARTER / 2, catch: false };
  readonly me: number;
  private brains: (CpuBrain | null)[] = [];
  private looks: (SeatLook | null)[] = [];
  private prev!: WorldSnapshot;
  private rng: Rng = mulberry32(randomSeed());
  private clock = 0;
  private nextRoundAt = 0;

  constructor(
    private renderer: Renderer,
    private opts: LocalOpts,
  ) {
    this.me = opts.human ? HUMAN_SEAT : -1;
    this.newRound(performance.now());
  }

  /** Where the keyboard player's paddle is. */
  get myAngle(): number | null {
    return this.me >= 0 && this.world.seats[this.me].alive ? this.world.seats[this.me].a : null;
  }

  newRound(now: number): void {
    const n = Math.min(SEATS, (this.opts.human ? 1 : 0) + this.opts.cpus.length);
    // Round by round the seats move on one corner, as they do online.
    const corners = cornersFor(n).map((c) => (c + (this.opts.human ? HUMAN_SEAT : this.round)) % SEATS);
    this.brains = new Array(SEATS).fill(null);
    this.looks = new Array(SEATS).fill(null);
    corners.forEach((seat, i) => {
      const cpu = this.opts.human ? this.opts.cpus[i - 1] : this.opts.cpus[i];
      if (cpu) this.brains[seat] = new CpuBrain(cpu, mulberry32(randomSeed()));
      this.looks[seat] = { color: DEFAULT_COLORS[i % DEFAULT_COLORS.length], name: cpu ? `CPU ${i}` : "You" };
    });
    this.world = new World(startWorld(this.looks.map((l) => !!l)));
    this.prev = this.world.snapshot();
    this.input = { tgt: QUARTER / 2, catch: false };
    this.round++;
    this.clock = now;
    this.nextRoundAt = 0;
    this.renderer.reset();
  }

  private step(now: number): void {
    const w = this.world;
    this.prev = w.snapshot();
    if (w.aliveCount <= 1 || w.tick >= ROUND_MAX) {
      if (!this.nextRoundAt) {
        this.nextRoundAt = now + BETWEEN_MS;
        const last = w.aliveCount === 1 ? w.seats.findIndex((s) => s.alive) : -1;
        if (last >= 0) this.wins[last]++;
      }
      return;
    }
    this.brains.forEach((brain, seat) => {
      if (!brain) return;
      const m = brain.think(w, seat);
      w.setInput(seat, m.tgt, m.catch);
    });
    if (this.me >= 0) w.setInput(this.me, this.input.tgt, this.input.catch);
    addDueBalls(w, this.rng, this.opts.balls);
    for (const ev of w.step()) this.opts.event?.(ev, w);
  }

  frame(now: number): void {
    if (this.nextRoundAt && now >= this.nextRoundAt) this.newRound(now);
    if (now - this.clock > 1000) this.clock = now; // the tab was hidden: don't fast-forward
    let steps = 0;
    while (now - this.clock >= TICK_MS && steps++ < 4) {
      this.clock += TICK_MS;
      this.step(now);
    }
    // Draw between the last two ticks.
    const f = Math.max(0, Math.min(1, (now - this.clock) / TICK_MS));
    const w = this.world;
    const state: DrawState = {
      tick: w.tick,
      half: paddleHalf(w.tick),
      seats: w.seats.map((s, i) => {
        const was = this.prev.seats[i];
        return s.alive && was.alive ? { ...s, a: was.a + turnTo(was.a, s.a) * f } : s;
      }),
      balls: w.balls.map((b) => {
        const was = this.prev.balls.find((o) => o.id === b.id) ?? b;
        return { ...b, x: was.x + (b.x - was.x) * f, y: was.y + (b.y - was.y) * f };
      }),
    };
    this.renderer.draw({ state, looks: this.looks, turns: turnsFor(this.me), me: this.me, names: false, findMe: false }, now);
  }
}
