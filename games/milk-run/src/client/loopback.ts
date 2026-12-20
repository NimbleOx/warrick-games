/**
 * A room in the page: a `World` stepped here, with CPU drivers for the seats that want them and
 * an input queue for the rest, handing out frames as the real room does. It's the home screen's
 * backdrop, the `?local` dev aid (a race with no server, and a delay to try latency) and the test
 * bench for the prediction. No DOM here.
 */

import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { drive, newPilot, type Pilot } from "../shared/ai";
import { MAX_KARTS } from "../shared/constants";
import { frameOf, type Frame } from "../shared/protocol";
import { IN_USE, newWorld, stepWorld, type World } from "../shared/sim";
import type { Track } from "../shared/tracks";

export interface LocalSeat {
  slot: number;
  /** A CPU level drives the float here; null takes inputs from `input`. */
  cpu: CpuLevel | null;
}

export class LocalRoom {
  readonly world: World;
  private readonly pilots: (Pilot | null)[] = Array<Pilot | null>(MAX_KARTS).fill(null);
  private readonly queues: [number, number][][] = [];
  private readonly held: number[] = Array<number>(MAX_KARTS).fill(0);
  private readonly inputs: number[] = Array<number>(MAX_KARTS).fill(0);

  constructor(track: Track, seats: LocalSeat[], seed: number, laps: number) {
    this.world = newWorld(
      track,
      seats.map((s) => s.slot),
      seed,
      laps,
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

  /** One step of the world. Queued inputs whose tick has come apply; a press of use that came and went still counts. */
  step(): void {
    const w = this.world;
    const inputs = this.inputs;
    for (let s = 0; s < MAX_KARTS; s++) {
      inputs[s] = 0;
      if (!w.karts[s]) continue;
      const pilot = this.pilots[s];
      if (pilot) {
        inputs[s] = drive(pilot, w, s);
        continue;
      }
      const q = this.queues[s] ?? [];
      let use = false;
      while (q.length && q[0][0] <= w.tick) {
        this.held[s] = q.shift()![1];
        if (this.held[s] & IN_USE) use = true;
      }
      inputs[s] = this.held[s] | (use ? IN_USE : 0);
    }
    stepWorld(w, inputs);
  }

  /** The frame for now, clearing the events it carries. */
  frame(): Frame {
    const f = frameOf(this.world);
    this.world.events = [];
    return f;
  }
}
