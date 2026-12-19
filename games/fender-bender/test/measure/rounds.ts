import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { drive, newPilot } from "../../src/shared/ai";
import { ARENAS, type Arena } from "../../src/shared/arenas";
import { TICK_HZ } from "../../src/shared/constants";
import {
  EV_BLAST,
  EV_HIT,
  EV_KO,
  EV_PICKUP,
  EV_USE,
  compareScores,
  isAlive,
  newWorld,
  speedOf,
  stepWorld,
} from "../../src/shared/sim";

/** A kart this slow (units a second) is nearly still. */
export const STILL_SPEED = 30;
/** Nearly still this long (ticks) counts as stuck. */
export const STUCK_TICKS = 2 * TICK_HZ;

export interface KartResult {
  slot: number;
  level: CpuLevel;
  kos: number;
  wrecks: number;
}

/** What one CPU-only round did. Hits, pickups and uses are by cause or item (CAUSE_RAM is 0). */
export interface RoundStats {
  karts: KartResult[];
  /** The winning slot, or −1 for a draw. */
  winner: number;
  kos: number;
  hits: number[];
  /** Hits an Airbag took. */
  shielded: number;
  pickups: number[];
  uses: number[];
  blasts: number;
  /** Ticks on the track, and of those nearly still. */
  liveTicks: number;
  stillTicks: number;
  /** Spells nearly still for `STUCK_TICKS` or more, and the longest spell (ticks). */
  stuckSpells: number;
  longestStill: number;
  /** Wall time to simulate it (pilots and world), and of that the pilots'. */
  ms: number;
  pilotMs: number;
}

/** A seed for a pilot, from the round's seed and its slot. */
export const pilotSeed = (seed: number, slot: number): number => (Math.imul(seed, 7919) + slot * 104729 + 17) >>> 0;

/**
 * One round of CPUs, `levels[i]` in slot i, on a pinned seed: the world deals the spawn points
 * and pickups from it, and each pilot gets its own seed from it.
 */
export function cpuRound(levels: CpuLevel[], seed: number, seconds = 180, arena: Arena = ARENAS[0]): RoundStats {
  const t0 = performance.now();
  const slots = levels.map((_, i) => i);
  const w = newWorld(arena, slots, seed, seconds * TICK_HZ);
  const pilots = levels.map((lv, i) => newPilot(lv, pilotSeed(seed, i)));
  const inputs = new Array<number>(8).fill(0);
  const still = new Array<number>(8).fill(0);
  const s: RoundStats = {
    karts: [],
    winner: -1,
    kos: 0,
    hits: [0, 0, 0, 0, 0],
    shielded: 0,
    pickups: [0, 0, 0, 0, 0],
    uses: [0, 0, 0, 0, 0],
    blasts: 0,
    liveTicks: 0,
    stillTicks: 0,
    stuckSpells: 0,
    longestStill: 0,
    ms: 0,
    pilotMs: 0,
  };
  const endSpell = (i: number) => {
    if (still[i] >= STUCK_TICKS) s.stuckSpells++;
    s.longestStill = Math.max(s.longestStill, still[i]);
    still[i] = 0;
  };
  while (w.tick < w.end) {
    const p0 = performance.now();
    for (let i = 0; i < pilots.length; i++) inputs[i] = drive(pilots[i], w, i);
    s.pilotMs += performance.now() - p0;
    stepWorld(w, inputs);
    for (const e of w.events) {
      if (e[0] === EV_HIT) {
        if (e[5]) s.shielded++;
        else s.hits[e[3]]++;
      } else if (e[0] === EV_KO) s.kos++;
      else if (e[0] === EV_PICKUP) s.pickups[e[2]]++;
      else if (e[0] === EV_USE) s.uses[e[2]]++;
      else if (e[0] === EV_BLAST) s.blasts++;
    }
    w.events = [];
    if (w.tick <= w.go) continue;
    for (let i = 0; i < pilots.length; i++) {
      const k = w.karts[i];
      if (!isAlive(k)) {
        endSpell(i);
        continue;
      }
      s.liveTicks++;
      if (speedOf(k) < STILL_SPEED) {
        s.stillTicks++;
        still[i]++;
      } else endSpell(i);
    }
  }
  for (let i = 0; i < pilots.length; i++) endSpell(i);
  s.karts = slots.map((i) => ({ slot: i, level: levels[i], kos: w.karts[i]!.kos, wrecks: w.karts[i]!.wrecks }));
  const order = s.karts.slice().sort(compareScores);
  s.winner = order.length > 1 && compareScores(order[0], order[1]) === 0 ? -1 : order[0].slot;
  s.ms = performance.now() - t0;
  return s;
}
