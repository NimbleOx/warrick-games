import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { drive, newPilot, type Skill } from "../../src/shared/ai";
import {
  EV_HIT,
  EV_LAP,
  EV_PICKUP,
  EV_USE,
  EV_WALL,
  ITEM_NONE,
  ITEM_SPILL,
  newWorld,
  speedOf,
  standings,
  stepWorld,
} from "../../src/shared/sim";
import type { Track } from "../../src/shared/tracks";

/** A float this slow (units a second) is nearly still. */
export const STILL_SPEED = 30;

/** What one CPU-only race did. */
export interface RaceStats {
  levels: CpuLevel[];
  /** Slots best placed first. */
  order: number[];
  /** By slot: the grid place it started from (0 pole). */
  grid: number[];
  /** By slot: race time finished (ticks, 0: didn't), best lap (ticks, 0: none), every lap time (ticks). */
  fin: number[];
  best: number[];
  laps: number[][];
  /** Race time when it ended (ticks). */
  ended: number;
  /** Hits (Bubble Wrap's included), and by cause: [churn, puddle]; hits Bubble Wrap took. */
  hits: number;
  hitsBy: number[];
  shielded: number;
  /** Pickups taken and used, and each by item (`ITEM_*`). */
  pickups: number;
  uses: number;
  pickupsBy: number[];
  usesBy: number[];
  walls: number;
  /** Ticks racing, on the verge, and nearly still. */
  live: number;
  verge: number;
  still: number;
  /** How often the leader changed (looked at every half second from the end of the first lap's first 10 s). */
  leadChanges: number;
  /** Places gained, summed over the floats (looked at every half second, as `leadChanges`). */
  passes: number;
  /** Wall time to simulate it, and the part of it in the pilots. */
  ms: number;
  pilotMs: number;
}

/** A seed for a pilot, from the race's seed and its slot. */
export const pilotSeed = (seed: number, slot: number): number => (Math.imul(seed, 7919) + slot * 104729 + 17) >>> 0;

/** Options for a measurement: skills to drive with instead of the levels' (at their best form), and no pickups at all. */
export interface RaceOptions {
  skills?: Skill[];
  noItems?: boolean;
}

/** One race of CPUs, `levels[i]` in slot i, on a pinned seed (the grid is dealt from it). */
export function cpuRace(levels: CpuLevel[], seed: number, track: Track, laps = 3, opts: RaceOptions = {}): RaceStats {
  const t0 = performance.now();
  const slots = levels.map((_, i) => i);
  const w = newWorld(track, slots, seed, laps);
  const pilots = levels.map((l, i) => {
    const p = newPilot(l, pilotSeed(seed, i));
    if (opts.skills) {
      p.skill = { ...opts.skills[i] };
      p.form = 1;
    }
    return p;
  });
  const stats: RaceStats = {
    levels,
    order: [],
    grid: slots.map((s) => {
      const k = w.karts[s]!;
      return track.grid.findIndex((g) => g.x === k.x && g.y === k.y);
    }),
    fin: [],
    best: [],
    laps: levels.map(() => []),
    ended: 0,
    hits: 0,
    hitsBy: [0, 0],
    shielded: 0,
    pickups: 0,
    uses: 0,
    pickupsBy: [0, 0, 0, 0, 0],
    usesBy: [0, 0, 0, 0, 0],
    walls: 0,
    live: 0,
    verge: 0,
    still: 0,
    leadChanges: 0,
    passes: 0,
    ms: 0,
    pilotMs: 0,
  };
  const inputs: number[] = [];
  let leader = -1;
  let before: number[] = [];
  while (w.tick < w.end) {
    if (opts.noItems) for (const k of w.karts) if (k) k.item = ITEM_NONE;
    const p0 = performance.now();
    for (const s of slots) inputs[s] = drive(pilots[s], w, s);
    stats.pilotMs += performance.now() - p0;
    stepWorld(w, inputs);
    for (const e of w.events) {
      if (e[0] === EV_LAP) stats.laps[e[1]].push(e[3]);
      else if (e[0] === EV_HIT) {
        stats.hits++;
        stats.hitsBy[e[3] === ITEM_SPILL ? 1 : 0]++;
        if (e[4]) stats.shielded++;
      } else if (e[0] === EV_PICKUP) {
        stats.pickups++;
        stats.pickupsBy[e[2]]++;
      } else if (e[0] === EV_USE) {
        stats.uses++;
        stats.usesBy[e[2]]++;
      } else if (e[0] === EV_WALL) stats.walls++;
    }
    w.events = [];
    if (w.tick <= w.go) continue;
    for (const k of w.karts) {
      if (!k || k.fin) continue;
      stats.live++;
      if (Math.abs(k.d) > track.half) stats.verge++;
      if (speedOf(k) < STILL_SPEED) stats.still++;
    }
    if ((w.tick - w.go) % 30 === 0 && w.tick - w.go >= 600 && w.finished === 0) {
      const order = standings(w);
      const now = order[0];
      if (leader >= 0 && now !== leader) stats.leadChanges++;
      leader = now;
      if (before.length) order.forEach((s, i) => (stats.passes += Math.max(0, before.indexOf(s) - i)));
      before = order;
    }
  }
  stats.order = standings(w);
  for (const s of slots) {
    stats.fin[s] = w.karts[s]!.fin;
    stats.best[s] = w.karts[s]!.best;
  }
  stats.ended = w.base + w.tick - w.go;
  stats.ms = performance.now() - t0;
  return stats;
}
