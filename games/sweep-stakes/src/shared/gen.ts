// Minefields that can be cleared by logic alone. A field is laid at random around a start near
// the middle, then played by the solver (solver.ts), which sees only what a player would. Where
// it gets stuck, the generator moves a mine off the stuck edge to covered ground out of sight,
// and plays it again from the start; after too many repairs it starts over on a fresh layout.
// A field is only returned once the solver has cleared it, and the order it opened the cells in
// becomes the field's `order`. There is no fallback to an unproved field: past `LAYOUTS` fresh
// layouts it throws rather than loop for ever.
//
// Measured on Node over 300 pinned seeds for each board and density: 0.4 to 2.5 ms a field on
// average, under 51 ms at worst, at most 15 layouts, and no failures.

import { mulberry32, type Rng } from "@warrick/kit/shared/rng";
import { type Field, neighbours, numbers, spread } from "./grid";
import { solve } from "./solver";

/** Repairs on one layout before starting over on a fresh one. */
const REPAIRS = 60;
/** Fresh layouts before giving up and throwing. The most measured was 15. */
const LAYOUTS = 500;
/** Layouts tried for each fresh start, keeping the one whose opening is nearest the aim. */
const OPENING_TRIES = 6;
/** The share of the safe cells the opening should uncover: enough to start from, not the round. */
const OPEN_AIM = 0.15;
/** A finished field whose opening grew past this share (repairs can grow it) is laid again. */
const OPEN_MAX = 0.3;

/** What making a field took, for measuring. */
export interface GenStats {
  /** Fresh layouts laid. */
  layouts: number;
  /** Mines moved to get the solver unstuck. */
  repairs: number;
  /** Solved fields thrown away for too big an opening. */
  roomy: number;
}

/**
 * Lay a field of `mines` mines on a w × h board that the solver can clear. Deterministic.
 *
 * The room passes a second seed. One seed is 32 bits, and this code ships in the browser (for the
 * home screen's demo), so with one seed a table of every seed's opening, built ahead of time,
 * would give away a field the moment its opening showed. Two seeds are too many to list.
 */
export function generate(w: number, h: number, mines: number, seed: number, seed2?: number): Field {
  return generateWith(w, h, mines, seed, { layouts: 0, repairs: 0, roomy: 0 }, seed2);
}

/** Two seeded streams added together: as many states as both have between them. */
function twoSeeds(seed: number, seed2: number): Rng {
  const a = mulberry32(seed);
  const b = mulberry32(seed2);
  return () => {
    const v = a() + b();
    return v >= 1 ? v - 1 : v;
  };
}

/** As `generate`, adding what it took to `stats`. */
export function generateWith(w: number, h: number, mines: number, seed: number, stats: GenStats, seed2?: number): Field {
  const size = w * h;
  if (mines < 0 || mines > size - 9) throw new Error(`can't lay ${mines} mines on ${w}×${h}`);
  const rng = seed2 === undefined ? mulberry32(seed) : twoSeeds(seed, seed2);
  const near = neighbours(w, h);
  const safe = size - mines;
  const aim = Math.max(9, Math.round(safe * OPEN_AIM));
  const most = Math.max(aim, Math.round(safe * OPEN_MAX));

  for (let layout = 0; layout < LAYOUTS; layout++) {
    stats.layouts++;
    // A start near the middle, on the layout whose opening is nearest the aim.
    let start = 0;
    let mask: Uint8Array = new Uint8Array(size);
    let bestMiss = Infinity;
    for (let t = 0; t < OPENING_TRIES; t++) {
      const s = middleCell(w, h, rng);
      const m = lay(w, h, mines, s, rng);
      const miss = Math.abs(spread(w, h, numbers(w, h, m), s, (c) => m[c] === 1).length - aim);
      if (miss < bestMiss) {
        bestMiss = miss;
        start = s;
        mask = m;
      }
    }
    const keepClear = new Uint8Array(size);
    keepClear[start] = 1;
    for (const o of near[start]) keepClear[o] = 1;

    for (let repair = 0; repair <= REPAIRS; repair++) {
      const nums = numbers(w, h, mask);
      const result = solve(w, h, mines, start, (c) => {
        if (mask[c]) throw new Error(`solver opened mine ${c}`);
        return nums[c];
      });
      const opened = spread(w, h, nums, start, (c) => mask[c] === 1);
      if (result.cleared) {
        if (opened.length > most) {
          stats.roomy++;
          break;
        }
        const list: number[] = [];
        for (let c = 0; c < size; c++) if (mask[c]) list.push(c);
        const inOpening = new Set(opened);
        return { w, h, mines: list, start, order: result.order.filter((c) => !inOpening.has(c)) };
      }
      if (repair === REPAIRS) break;
      stats.repairs++;
      if (!moveMine(w, h, mask, result.unknown, keepClear, opened, rng)) break;
    }
  }
  throw new Error(`no logic-only field found for ${w}×${h} with ${mines} mines, seed ${seed}`);
}

/** A cell in the middle third of the board (at least a cell from every edge). */
function middleCell(w: number, h: number, rng: Rng): number {
  const pick = (n: number): number => {
    const lo = Math.max(1, Math.floor(n / 3));
    const hi = Math.min(n - 2, Math.ceil((2 * n) / 3) - 1);
    return lo + Math.floor(rng() * (hi - lo + 1));
  };
  return pick(h) * w + pick(w);
}

/** `mines` mines at random, none on `start` or beside it. */
function lay(w: number, h: number, mines: number, start: number, rng: Rng): Uint8Array {
  const near = neighbours(w, h);
  const banned = new Set([start, ...near[start]]);
  const free: number[] = [];
  for (let c = 0; c < w * h; c++) if (!banned.has(c)) free.push(c);
  const mask = new Uint8Array(w * h);
  // A partial Fisher-Yates: the first `mines` picks.
  for (let i = 0; i < mines; i++) {
    const j = i + Math.floor(rng() * (free.length - i));
    [free[i], free[j]] = [free[j], free[i]];
    mask[free[i]] = 1;
  }
  return mask;
}

/**
 * Repair a stuck field: take a mine from the stuck edge (a covered cell beside an open one) and
 * put it on covered ground nobody can see yet, or failing that anywhere still covered. The
 * numbers that were stopping the solver change, so it gets further next time. Returns false if
 * there was nothing to move.
 */
function moveMine(
  w: number,
  h: number,
  mask: Uint8Array,
  unknown: number[],
  keepClear: Uint8Array,
  opened: readonly number[],
  rng: Rng,
): boolean {
  const near = neighbours(w, h);
  const covered = new Uint8Array(w * h);
  for (const c of unknown) covered[c] = 1;
  // A covered cell is on the edge when one of its neighbours is open: not covered and no mine.
  // (Proved mines aren't in `unknown` either, but they have mask set.)
  const onEdge = (c: number): boolean => near[c].some((o) => !covered[o] && !mask[o]);
  // Mines bordering the opening are left alone where possible: moving one can turn a number
  // there into a 0 and spread the opening further than it should go.
  const opening = new Uint8Array(w * h);
  for (const c of opened) opening[c] = 1;
  const edgeMines = unknown.filter((c) => mask[c] && onEdge(c));
  const away = edgeMines.filter((c) => !near[c].some((o) => opening[o]));
  const from = away.length ? away : edgeMines.length ? edgeMines : unknown.filter((c) => mask[c]);
  if (!from.length) return false;
  const src = from[Math.floor(rng() * from.length)];
  const spots = unknown.filter((c) => !mask[c] && !keepClear[c] && c !== src);
  const hidden = spots.filter((c) => !onEdge(c) && !near[c].includes(src));
  const to = hidden.length ? hidden : spots;
  if (!to.length) return false;
  mask[src] = 0;
  mask[to[Math.floor(rng() * to.length)]] = 1;
  return true;
}
