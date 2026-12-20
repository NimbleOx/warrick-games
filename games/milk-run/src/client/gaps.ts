/**
 * Time gaps for the order in the HUD: how long ago the float ahead was where this one is now.
 * Each frame adds every racing float's progress (laps × lap length + distance along) at the
 * frame's tick; a float's record only grows (backing up adds nothing), so it can be searched.
 * No DOM here.
 */

import { MAX_KARTS, TICK_HZ } from "../shared/constants";
import { progress, type Kart } from "../shared/sim";
import type { Track } from "../shared/tracks";

export class Gaps {
  private readonly ticks: number[][] = Array.from({ length: MAX_KARTS }, () => []);
  private readonly progs: number[][] = Array.from({ length: MAX_KARTS }, () => []);

  constructor(private readonly track: Track) {}

  /** Note where each racing float is at `tick` (the room's floats, by slot). */
  record(tick: number, karts: readonly (Kart | null)[]): void {
    for (let s = 0; s < MAX_KARTS; s++) {
      const k = karts[s];
      if (!k || k.fin > 0) continue;
      const p = progress(k, this.track);
      const ps = this.progs[s];
      if (ps.length && p <= ps[ps.length - 1]) continue;
      ps.push(p);
      this.ticks[s].push(tick);
    }
  }

  /** When float `slot` first got as far as `prog`, in ticks (null: it hasn't, or before the record began). */
  when(slot: number, prog: number): number | null {
    const ps = this.progs[slot];
    const ts = this.ticks[slot];
    if (!ps.length || prog < ps[0] || prog > ps[ps.length - 1]) return null;
    let lo = 0;
    let hi = ps.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ps[mid] < prog) lo = mid + 1;
      else hi = mid;
    }
    if (lo === 0) return ts[0];
    const f = (prog - ps[lo - 1]) / (ps[lo] - ps[lo - 1]);
    return ts[lo - 1] + (ts[lo] - ts[lo - 1]) * f;
  }

  /**
   * Seconds a float at `prog` at `tick` trails float `ahead`, or null when the record can't tell
   * (just after a recovery, say).
   */
  gap(ahead: number, prog: number, tick: number): number | null {
    const t = this.when(ahead, prog);
    return t === null ? null : Math.max(0, tick - t) / TICK_HZ;
  }
}
