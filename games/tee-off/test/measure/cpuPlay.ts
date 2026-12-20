import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { mulberry32 } from "@warrick/kit/shared/rng";
import { newBudget, newGolfer, ROOM_BUDGET, think, type Golfer } from "../../src/shared/ai";
import { MAX_BALLS, STEPS_PER_ROOM_TICK, TICK_HZ } from "../../src/shared/constants";
import { COURSE, holeAt } from "../../src/shared/course";
import type { Hole } from "../../src/shared/hole";
import { canPutt, holeScore, isDone, isOver, newWorld, putt, stepWorld, timeUsed } from "../../src/shared/sim";

/**
 * What Tee Off's CPU measurements share (`cpu.measure.ts` and the `cpu-matches-*` files, which
 * vitest runs side by side): headless holes of CPU golfers, driven as the room drives them (a think
 * each per room tick on one shared budget, the first thinker turning, then 3 world ticks).
 */

// The worker tsconfig has no Node types; this is all of `process` the measurement uses.
declare const process: { env: Record<string, string | undefined> };

export const RUNS = Math.max(1, Number(process.env.RUNS ?? 300));
export const LEVELS: CpuLevel[] = ["easy", "normal", "hard"];

export const holes: Hole[] = COURSE.holes
  .map((_, i) => holeAt(i))
  .filter((h) => !process.env.HOLE || h.id === process.env.HOLE || String(h.index) === process.env.HOLE);

export interface Play {
  score: number[];
  why: number[];
  /** Seconds to finish (the whole limit if not holed). */
  secs: number[];
  /** Trial putts and putts, per golfer. */
  trials: number[];
  putts: number[];
  /** ms spent in `think` per golfer. */
  ms: number[];
  /** ms per room tick in all the thinks, and ticks from a ball stopping (or the hole opening) to its putt. */
  tickMs: number[];
  waits: number[];
}

/** One hole played by CPU golfers in slots 0.., as the room plays it. */
export function play(hole: Hole, levels: CpuLevel[], seed: number, bump = true): Play {
  const slots = levels.map((_, i) => i);
  const w = newWorld(hole, slots, { bump, record: false });
  const golfers: Golfer[] = levels.map((l, i) => newGolfer(l, (seed * 7919 + i * 104729) >>> 0));
  const budget = newBudget();
  const ready = levels.map(() => -1);
  const ms = levels.map(() => 0);
  const tickMs: number[] = [];
  const waits: number[] = [];
  let turn = seed % MAX_BALLS;
  while (!isOver(w) && w.tick < w.end + 60 * TICK_HZ) {
    budget.left = ROOM_BUDGET;
    // As the room does: the first thinker turns among the golfers still playing.
    const playing: number[] = [];
    for (let i = 0; i < levels.length; i++) {
      const b = w.balls[i];
      if (b && !isDone(b)) playing.push(i);
    }
    turn = (turn + 1) % Math.max(1, playing.length);
    const t0 = performance.now();
    for (let k = 0; k < playing.length; k++) {
      const i = playing[(turn + k) % playing.length];
      if (canPutt(w, i) && ready[i] < 0) ready[i] = w.tick;
      const t1 = performance.now();
      const p = think(golfers[i], w, i, budget);
      ms[i] += performance.now() - t1;
      if (p) {
        waits.push(w.tick - ready[i]);
        ready[i] = -1;
        putt(w, i, p.angle, p.power);
      }
    }
    tickMs.push(performance.now() - t0);
    for (let s = 0; s < STEPS_PER_ROOM_TICK; s++) stepWorld(w);
  }
  const balls = slots.map((s) => w.balls[s]!);
  return {
    score: balls.map((b) => holeScore(w, b)),
    why: balls.map((b) => b.why),
    secs: balls.map((b) => timeUsed(w, b) / TICK_HZ),
    trials: golfers.map((g) => g.trials),
    putts: golfers.map((g) => g.putts),
    ms,
    tickMs,
    waits,
  };
}

export const f1 = (x: number): string => x.toFixed(1);
export const f2 = (x: number): string => x.toFixed(2);
export const pct = (a: number, b: number): string => (b ? Math.round((100 * a) / b) + "%" : "-");
export const mean = (xs: number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
export function quantile(xs: number[], q: number): number {
  if (!xs.length) return NaN;
  const s = xs.slice().sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
}

/** A heading and a markdown table, printed in one write (measurement files run side by side). */
export function table(title: string, head: string[], rows: (string | number)[][]): void {
  const lines = [`\n### ${title}\n`, "| " + head.join(" | ") + " |"];
  lines.push("|" + head.map((_, i) => (i ? " ---: |" : " --- |")).join(""));
  for (const r of rows) lines.push("| " + r.join(" | ") + " |");
  console.log(lines.join("\n"));
}

/** A match's holes: all of them, or one from each third (seeded). */
function matchHoles(n: 9 | 3, seed: number): Hole[] {
  const all = COURSE.holes.map((_, i) => holeAt(i));
  if (n === 9 || all.length < 3) return all;
  const rng = mulberry32(seed);
  const out: Hole[] = [];
  for (let t = 0; t < 3; t++) {
    const a = Math.floor((t * all.length) / 3);
    const b = Math.floor(((t + 1) * all.length) / 3);
    out.push(all[a + Math.floor(rng() * (b - a))]);
  }
  return out;
}

/** Matches of four: total strokes per seat and win shares (ties on strokes split by time, then shared). */
function matches(levels: CpuLevel[], n: 9 | 3, count: number): { strokes: number[]; wins: number[] } {
  const strokes = levels.map(() => 0);
  const wins = levels.map(() => 0);
  for (let m = 0; m < count; m++) {
    const tot = levels.map(() => 0);
    const time = levels.map(() => 0);
    for (const [k, h] of matchHoles(n, 5000 + m).entries()) {
      const p = play(h, levels, 20000 + m * 17 + k);
      levels.forEach((_, i) => {
        tot[i] += p.score[i];
        time[i] += p.secs[i];
      });
    }
    levels.forEach((_, i) => (strokes[i] += tot[i]));
    const best = Math.min(...tot);
    const tiedS = levels.map((_, i) => i).filter((i) => tot[i] === best);
    const bt = Math.min(...tiedS.map((i) => time[i]));
    const won = tiedS.filter((i) => time[i] === bt);
    for (const i of won) wins[i] += 1 / won.length;
  }
  return { strokes: strokes.map((s) => s / count), wins: wins.map((w) => w / count) };
}

/** Matches per line-up: enough for seat balance to mean something. */
export const MATCHES = { 9: Math.max(4, Math.round((RUNS * 2) / 3)), 3: Math.max(4, RUNS) } as const;

/** Matches of four of `levels`, 9 holes and 3, as tables (by seat, so four of a level is seat balance). */
export function matchTables(levels: CpuLevel[]): void {
  const same = levels.every((l) => l === levels[0]);
  for (const n of [9, 3] as const) {
    const count = MATCHES[n];
    const t0 = performance.now();
    const r = matches(levels, n, count);
    const what = same ? `four ${levels[0]}: seat balance` : levels.join(", ");
    table(
      `Matches of ${n} holes, ${what} (${count} matches, ${f1((performance.now() - t0) / 1000)} s)`,
      ["seat", "level", "mean strokes", "win share"],
      levels.map((lv, i) => [i, lv, f1(r.strokes[i]), pct(r.wins[i], 1)]),
    );
  }
}
