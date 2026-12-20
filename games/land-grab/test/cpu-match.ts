// A whole match of CPU nations, played as the room plays it (every CPU thinks, then the match
// steps), with what the CPU tests and measurements look at along the way.

import { NONE, TICKS_PER_SEC } from "../src/shared/constants";
import { getMap, MAP_DEFS } from "../src/shared/maps";
import { newBrain, think, type Brain } from "../src/shared/ai";
import type { CpuLevel, EndReason } from "../src/shared/protocol";
import { Match } from "../src/shared/sim";

export interface Played {
  match: Match;
  brains: Brain[];
  reason: EndReason;
  winner: number;
  /** Ticks of battle when it ended. */
  ticks: number;
  /** Each nation's share of the land at the end. */
  shares: number[];
  /** Nations still in at each whole minute of battle (index 0: the start). */
  alive: number[];
  /** Ticks of battle until under 5% of the land was unclaimed (-1: never). */
  rush: number;
  /** Where each nation started. */
  spawns: number[];
  /** Time spent thinking: in all, and the most in one tick (ms). */
  thinkMs: number;
  thinkMax: number;
  /** Time the match's own steps took (ms). */
  stepMs: number;
  /** How many of each kind of event the match had ("built:city", "truce:on", "landed:true", …). */
  events: Record<string, number>;
}

export interface PlayOptions {
  minutes?: number;
  /** Called after every tick (for checks along the way). */
  each?: (m: Match) => void;
  /** Stop after this many ticks of battle. */
  stopAt?: number;
  timed?: boolean;
}

export function play(levels: CpuLevel[], seed: number, opts: PlayOptions = {}): Played {
  const minutes = opts.minutes ?? 8;
  const map = getMap(MAP_DEFS[0].id);
  const m = new Match(map, levels.length, minutes * 60 * TICKS_PER_SEC, seed);
  const brains = levels.map((l, i) => newBrain(l, (seed * 31 + i * 7919) >>> 0));
  const alive: number[] = [];
  let rush = -1;
  let start = -1;
  let thinkMs = 0;
  let thinkMax = 0;
  let stepMs = 0;
  const timed = opts.timed ?? false;
  const events: Record<string, number> = {};
  while (m.stage !== "over") {
    const t0 = timed ? performance.now() : 0;
    for (let i = 0; i < levels.length; i++) think(m, i, brains[i]);
    const t1 = timed ? performance.now() : 0;
    const f = m.step();
    for (const e of f.e ?? []) {
      const k =
        e.k === "built" ? `built:${e.kind}` : e.k === "truce" ? `truce:${e.op}` : e.k === "landed" ? `landed:${e.ok}` : e.k;
      events[k] = (events[k] ?? 0) + 1;
    }
    if (timed) {
      const t2 = performance.now();
      thinkMs += t1 - t0;
      thinkMax = Math.max(thinkMax, t1 - t0);
      stepMs += t2 - t1;
    }
    if (m.stage !== "pick" && start < 0) start = m.n - 1;
    if (start >= 0) {
      const t = m.n - start;
      if (t % (60 * TICKS_PER_SEC) === 0) alive[t / (60 * TICKS_PER_SEC)] = m.nations.filter((x) => x.alive).length;
      if (rush < 0 && t % 5 === 0) {
        let free = 0;
        for (let c = 0; c < map.size; c++) if (map.terrain[c] && m.owner[c] === NONE) free++;
        if (free < 0.05 * map.landCells) rush = t;
      }
      if (opts.stopAt !== undefined && t >= opts.stopAt) break;
    }
    opts.each?.(m);
  }
  const ticks = start >= 0 ? m.n - start : 0;
  alive[0] = levels.length;
  // After an early end, nobody else is knocked out.
  const last = m.nations.filter((x) => x.alive).length;
  for (let k = 1; k <= minutes; k++) if (alive[k] === undefined) alive[k] = last;
  return {
    match: m,
    brains,
    reason: m.reason ?? "clock",
    winner: m.winner,
    ticks,
    shares: m.nations.map((x) => x.cells / map.landCells),
    alive,
    rush,
    spawns: m.nations.map((x) => x.spawn),
    thinkMs,
    thinkMax,
    stepMs,
    events,
  };
}
