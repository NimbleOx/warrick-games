/**
 * A room in the page: a `World` stepped here, with CPU runners for the seats that want them and
 * an input queue for the rest, handing out frames as the real room does. It's the home screen's
 * backdrop, the `?local` dev aid (a round with no server) and the test bench for the prediction.
 * No DOM here.
 */

import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { drive, newPilot, type Pilot } from "../shared/ai";
import { MAX_RUNNERS } from "../shared/constants";
import type { Course } from "../shared/course";
import { frameOf, type Frame } from "../shared/protocol";
import { IN_DIVE, IN_JUMP, newWorld, stepWorld, type World } from "../shared/sim";

export interface LocalSeat {
  slot: number;
  /** A CPU level runs the runner here; null takes inputs from `input`. */
  cpu: CpuLevel | null;
}

const PRESSES = IN_JUMP | IN_DIVE;

export class LocalRoom {
  readonly world: World;
  private readonly pilots: (Pilot | null)[] = Array<Pilot | null>(MAX_RUNNERS).fill(null);
  private readonly queues: [number, number][][] = [];
  private readonly held: number[] = Array<number>(MAX_RUNNERS).fill(0);
  private readonly inputs: number[] = Array<number>(MAX_RUNNERS).fill(0);

  /** `seats` are in starting order, front first; `quota` is how many go through; `run` goes in the frames. */
  constructor(
    course: Course,
    seats: LocalSeat[],
    seed: number,
    quota: number,
    readonly run = 1,
  ) {
    this.world = newWorld(
      course,
      seats.map((s) => s.slot),
      quota,
    );
    for (const s of seats) {
      this.pilots[s.slot] = s.cpu ? newPilot(s.cpu, (seed + s.slot * 7919) >>> 0) : null;
      this.queues[s.slot] = [];
    }
  }

  /** From tick `k` on, this slot's input is `b` (as `{ t: "in" }` says). */
  input(slot: number, k: number, b: number): void {
    const q = this.queues[slot];
    if (!q) return;
    let i = q.length;
    while (i > 0 && q[i - 1][0] > k) i--;
    q.splice(i, 0, [k, b]);
  }

  /** One step of the world. Queued inputs whose tick has come apply; a press that came and went still counts. */
  step(): void {
    const w = this.world;
    for (let s = 0; s < MAX_RUNNERS; s++) {
      const r = w.runners[s];
      if (!r) continue;
      const pilot = this.pilots[s];
      if (pilot) {
        this.inputs[s] = drive(pilot, w, s);
        continue;
      }
      const q = this.queues[s] ?? [];
      let bits = this.held[s];
      let pressed = 0;
      while (q.length && q[0][0] <= w.tick) {
        const b = q.shift()![1];
        pressed |= b & ~bits & PRESSES;
        bits = b;
      }
      this.held[s] = bits;
      // A press that came and went between two steps: on for this step, and new to the runner.
      const extra = pressed & ~bits;
      if (pressed) r.last &= ~pressed;
      this.inputs[s] = bits | extra;
    }
    stepWorld(w, this.inputs);
  }

  /** The frame for now, clearing the events it carries. */
  frame(): Frame {
    const f = frameOf(this.world, this.run);
    this.world.events = [];
    return f;
  }
}
