/**
 * Time gaps for the order in the HUD: how long ago the sled ahead was where this one is now. Each
 * frame adds every racing sled's distance down the run at the frame's tick; a sled's record only
 * grows (sliding back up adds nothing), so it can be searched. No DOM here.
 */

import { MAX_SLEDS, TICK_HZ } from "../shared/constants";
import type { Sled } from "../shared/sim";

export class Gaps {
  private readonly ticks: number[][] = Array.from({ length: MAX_SLEDS }, () => []);
  private readonly downs: number[][] = Array.from({ length: MAX_SLEDS }, () => []);

  /** Note where each racing sled is at `tick` (the room's sleds, by slot). */
  record(tick: number, sleds: readonly (Sled | null)[]): void {
    for (let s = 0; s < MAX_SLEDS; s++) {
      const k = sleds[s];
      if (!k || k.fin > 0) continue;
      const ds = this.downs[s];
      if (ds.length && k.along <= ds[ds.length - 1]) continue;
      ds.push(k.along);
      this.ticks[s].push(tick);
    }
  }

  /** When sled `slot` first got as far as `along`, in ticks (null: it hasn't, or before the record began). */
  when(slot: number, along: number): number | null {
    const ds = this.downs[slot];
    const ts = this.ticks[slot];
    if (!ds.length || along < ds[0] || along > ds[ds.length - 1]) return null;
    let lo = 0;
    let hi = ds.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ds[mid] < along) lo = mid + 1;
      else hi = mid;
    }
    if (lo === 0) return ts[0];
    const f = (along - ds[lo - 1]) / (ds[lo] - ds[lo - 1]);
    return ts[lo - 1] + (ts[lo] - ts[lo - 1]) * f;
  }

  /**
   * Seconds a sled at `along` at `tick` trails sled `ahead`, or null when the record can't tell
   * (just after a recovery, say, or the sled ahead has finished and its record stops at the line).
   */
  gap(ahead: number, along: number, tick: number): number | null {
    const t = this.when(ahead, along);
    return t === null ? null : Math.max(0, tick - t) / TICK_HZ;
  }
}
