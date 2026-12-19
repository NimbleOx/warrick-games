/**
 * The stage on this screen: your own car (stepped here, see `LocalCar`) and everyone else's as
 * ghosts from the room's frames. No drawing here: the screen reads `mine` and `ghost(id).at(t)`.
 */

import { LocalCar } from "../shared/local";
import { decodeCar, emptyView, type CarFrame, type CarView, type RaceSnapshot } from "../shared/protocol";
import type { Car } from "../shared/sim";
import { STAGES, type Stage } from "../shared/stages";

/** Rivals are drawn this many ticks behind their newest frame, between the frames either side. */
export const GHOST_DELAY = 12;

export function lerpView(out: CarView, a: CarView, b: CarView, f: number): CarView {
  const l = (x: number, y: number) => x + (y - x) * f;
  // Angles: the short way round.
  const la = (x: number, y: number) => {
    let d = y - x;
    if (d > Math.PI) d -= 2 * Math.PI;
    if (d < -Math.PI) d += 2 * Math.PI;
    return x + d * f;
  };
  // A car put back at a checkpoint jumps: don't slide it there.
  const jump = Math.abs(a.x - b.x) > 400 || Math.abs(a.y - b.y) > 400;
  const src = jump ? b : null;
  out.x = src ? src.x : l(a.x, b.x);
  out.y = src ? src.y : l(a.y, b.y);
  out.a = src ? src.a : la(a.a, b.a);
  for (let i = 0; i < 2; i++) {
    out.wx[i] = src ? src.wx[i] : l(a.wx[i], b.wx[i]);
    out.wy[i] = src ? src.wy[i] : l(a.wy[i], b.wy[i]);
    out.wr[i] = la(a.wr[i], b.wr[i]);
  }
  out.flags = f < 0.5 ? a.flags : b.flags;
  out.cp = b.cp;
  out.finish = b.finish;
  return out;
}

/** A rival's car from the room's frames. */
export class Ghost {
  private frames: { tick: number; view: CarView }[] = [];
  private readonly out = emptyView();
  /** The newest frame's car, and its tick. */
  latest: CarView | null = null;
  tick = -1;

  push(row: CarFrame): void {
    if (row[1] < this.tick) return;
    const view = decodeCar(row);
    this.frames.push({ tick: row[1], view });
    if (this.frames.length > 16) this.frames.shift();
    this.latest = view;
    this.tick = row[1];
  }

  /** The car at stage tick `t` (between frames), or null before any frame. */
  at(t: number): CarView | null {
    const fs = this.frames;
    if (!fs.length) return null;
    if (t >= fs[fs.length - 1].tick) return fs[fs.length - 1].view;
    for (let i = fs.length - 1; i > 0; i--) {
      const a = fs[i - 1];
      const b = fs[i];
      if (t >= a.tick) return lerpView(this.out, a.view, b.view, b.tick > a.tick ? (t - a.tick) / (b.tick - a.tick) : 1);
    }
    return fs[0].view;
  }

  /** Where it is now, as far as the frames say: drawn a little behind, so it moves smoothly. */
  now(): CarView | null {
    return this.at(this.tick - GHOST_DELAY);
  }
}

export class ClientRace {
  readonly run: number;
  readonly stage: Stage;
  readonly seats: string[];
  /** Your car, if you're driving this stage. */
  readonly mine: LocalCar | null;
  readonly ghosts = new Map<string, Ghost>();
  /** The newest frame's stage tick. */
  frameTick = 0;

  constructor(snap: RaceSnapshot, me: string, previous: ClientRace | null) {
    const same = previous?.run === snap.run;
    this.run = snap.run;
    this.stage = STAGES[snap.stage];
    this.seats = snap.seats;
    const i = snap.seats.indexOf(me);
    if (i < 0) this.mine = null;
    else if (same && previous.mine) {
      // The same stage going on (after a pause or a reconnect): take the room's car, keep our log.
      this.mine = previous.mine;
      this.mine.adopt(snap.cars[i], snap.inputs[i]);
    } else {
      this.mine = new LocalCar(this.stage, snap.run, { car: snap.cars[i], bits: snap.inputs[i] });
    }
    snap.seats.forEach((id, k) => {
      if (id === me) return;
      const g = (same && previous.ghosts.get(id)) || new Ghost();
      if (!g.latest) {
        // Until a frame comes, the snapshot's car stands in for one.
        const nums = snap.cars[k];
        g.push(["", nums[0], nums[1], nums[2], nums[3] * 1000, 160, 160, 0, 0, 0, 0, -1, -1, 0] as unknown as CarFrame);
      }
      this.ghosts.set(id, g);
    });
  }

  /** A frame from the room: rivals' cars, and a check on our own (false: it's off). */
  frame(k: number, rows: CarFrame[], me: string): boolean {
    this.frameTick = k;
    let ok = true;
    for (const row of rows) {
      if (row[0] === me) {
        if (this.mine && row[12] >= 0 && !this.mine.check(row[12], row[13])) ok = false;
        continue;
      }
      this.ghosts.get(row[0])?.push(row);
    }
    return ok;
  }

  /** Steps your car to `target`, reading the controls for each tick. */
  advance(target: number, read: () => number, on: (c: Car) => void): void {
    this.mine?.advance(target, read, on);
  }
}
