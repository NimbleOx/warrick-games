import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { ROOM_BUDGET, ThinkBudget, prepareStage } from "../shared/ai";
import { makePilot, type Pilot } from "../shared/pilot";
import type { InputEvent, RaceSnapshot } from "../shared/protocol";
import { Car, carNumbers, startCar } from "../shared/sim";
import type { Stage } from "../shared/stages";

/** One player's car in the room: the car, and the inputs (or the pilot) that drive it. */
export class Seat {
  readonly car: Car;
  /** The input bits in effect. */
  bits = 0;
  /** A human's inputs that haven't been reached yet, by tick. */
  pending: InputEvent[] = [];
  /** How far the player's own screen has driven (humans). */
  upTo = 0;
  /** The latest hash of the car, and its tick (humans: they check it against their own). */
  hashTick = -1;
  hash = 0;
  /** The room is driving the car for them, with nothing pressed (they've gone, or stalled). */
  away = false;
  /** When the room last sent them their car, so it doesn't every tick. */
  syncedAt = -Infinity;

  constructor(
    readonly id: string,
    readonly pilot: Pilot | null,
    stage: Stage,
  ) {
    this.car = startCar(stage);
  }
}

/**
 * The stage being driven: the kit's `live`, in memory only (every car changes 60 times a second,
 * far too often to save). A restart loses it, and the stage starts again.
 */
export class Race {
  readonly seats: Seat[];
  /** The stage clock's tick when the room last stepped it. */
  clock = 0;

  constructor(
    readonly stage: Stage,
    readonly run: number,
    players: { id: string; cpu: CpuLevel | null }[],
    seed: number,
  ) {
    // The CPUs share one budget for thinking, so the room's tick stays cheap however many there are.
    const budget = new ThinkBudget(ROOM_BUDGET);
    // Their speed hints for the stage, now, in the countdown, not mid-frame.
    if (players.some((p) => p.cpu)) prepareStage(stage);
    this.seats = players.map(
      (p, i) => new Seat(p.id, p.cpu ? makePilot(p.cpu, (seed ^ Math.imul(i + 1, 7919)) >>> 0, budget) : null, stage),
    );
  }

  seat(id: string): Seat | undefined {
    return this.seats.find((s) => s.id === id);
  }

  remove(id: string): void {
    const i = this.seats.findIndex((s) => s.id === id);
    if (i >= 0) this.seats.splice(i, 1);
  }

  snapshot(): RaceSnapshot {
    return {
      run: this.run,
      stage: this.stage.index,
      seats: this.seats.map((s) => s.id),
      cars: this.seats.map((s) => carNumbers(s.car)),
      inputs: this.seats.map((s) => s.bits),
    };
  }
}
