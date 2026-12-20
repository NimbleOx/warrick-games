/**
 * A shot playing out on this screen: the shared sim, run from where the balls lay when it was
 * struck, stepped to the server's clock (not to animation frames, which a hidden tab doesn't
 * get). It turns each ball's markings by how far its surface has rolled, and drops potted balls
 * into their pockets. When it's done, the screen moves on to the room's own positions.
 */

import { BALL_R, TICK_HZ } from "../shared/constants";
import type { LastShot } from "../shared/protocol";
import { ShotSim, runShot, type BallView, type SimEvent } from "../shared/sim";
import type { Balls } from "../shared/types";
import type { Orientations } from "./balls";
import { POCKET_LIST } from "./geometry";
import type { Sink } from "./table";

/** The cue swings through for this long before the cue ball moves, on every screen. */
export const STRIKE_LEAD_MS = 110;
/** More than this many ticks behind the clock: catch up without sounds or effects. */
const CATCH_UP_TICKS = TICK_HZ / 2;

export class Replay {
  readonly sim: ShotSim;
  /** The balls as they are now. */
  view: BallView[];
  private readonly prevX: Float64Array;
  private readonly prevY: Float64Array;

  constructor(
    readonly last: LastShot,
    private readonly orient: Orientations,
  ) {
    this.sim = new ShotSim(last.from, last.shot!);
    this.view = this.sim.view();
    this.prevX = new Float64Array(this.view.length);
    this.prevY = new Float64Array(this.view.length);
  }

  /** The tick the clock says should be showing (negative while the cue swings through). */
  static tickAt(last: LastShot, serverNow: number): number {
    return ((serverNow - last.at - STRIKE_LEAD_MS) * TICK_HZ) / 1000;
  }

  get done(): boolean {
    return this.sim.done;
  }

  /** The balls as they lie on the tick showing. */
  balls(): Balls {
    return this.view.map((b) => ({ x: b.x, y: b.y, on: b.on }));
  }

  /**
   * Steps up to `target`. Each step's events go to `onEvent`, with whether they're only being
   * caught up on (quietly). Potted balls go into `sinks` as they drop, unless caught up on.
   */
  advance(target: number, sinks: Sink[], onEvent: (e: SimEvent, quiet: boolean) => void): void {
    const sim = this.sim;
    const quiet = target - sim.tick > CATCH_UP_TICKS;
    let steps = 0;
    while (!sim.done && sim.tick < target && steps++ < 30 * TICK_HZ) {
      sim.step();
      const v = sim.view();
      for (let i = 0; i < v.length; i++) {
        const b = v[i];
        const dx = b.rollX - this.prevX[i];
        const dy = b.rollY - this.prevY[i];
        this.prevX[i] = b.rollX;
        this.prevY[i] = b.rollY;
        if (dx || dy) this.orient.roll(i, dx, dy, BALL_R);
      }
      for (const e of sim.events) {
        // Far behind the clock: only the newest few ticks make sounds and effects.
        const late = quiet && target - e.tick > 3;
        if (e.kind === "pot" && !late) {
          const was = v[e.a];
          sinks.push({ id: e.a, from: { x: was.x, y: was.y }, pocket: POCKET_LIST[e.b], at: performance.now() });
        }
        onEvent(e, late);
      }
      this.view = v;
    }
  }
}

/** The first ball a shot's cue ball touched: the room's own sim, run again here (it's the same). */
const firstHits = new Map<string, number | null>();

export function firstHitOf(last: LastShot): number | null {
  if (!last.shot) return null;
  const key = `${last.at}:${last.n}`;
  if (!firstHits.has(key)) {
    if (firstHits.size > 20) firstHits.clear();
    firstHits.set(key, runShot(last.from, last.shot).firstHit);
  }
  return firstHits.get(key) ?? null;
}
