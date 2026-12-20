// The match's arithmetic, shared by the room (results) and the screen (the scorecard): which
// holes a match plays, the standings from the card, and what a score is called.
import { mulberry32 } from "@warrick/kit/shared/rng";
import type { CardRow, HoleScore, PlayerState } from "./protocol";

/**
 * The holes of a match of `count`, as indexes into a course of `length` holes, in course order.
 * The whole course, or one hole from each of `count` bands of (nearly) equal size, picked by the
 * seed: the course runs gentlest first, so a short match still gets harder as it goes.
 */
export function pickHoles(count: number, length: number, seed: number): number[] {
  if (count >= length) return Array.from({ length }, (_, i) => i);
  const rng = mulberry32(seed >>> 0);
  const out: number[] = [];
  for (let b = 0; b < count; b++) {
    const from = Math.floor((b * length) / count);
    const to = Math.floor(((b + 1) * length) / count);
    out.push(from + Math.floor(rng() * (to - from)));
  }
  return out;
}

/** Strokes on the card, and the ticks that split equal strokes. */
export function cardTotal(holes: readonly HoleScore[]): { total: number; ticks: number } {
  let total = 0;
  let ticks = 0;
  for (const h of holes) {
    total += h.score;
    ticks += h.ticks;
  }
  return { total, ticks };
}

/** Fewest strokes first; equal strokes by the least time. Negative: `a` is ahead. */
export function compareRows(a: { total: number; ticks: number }, b: { total: number; ticks: number }): number {
  return a.total - b.total || a.ticks - b.ticks;
}

/**
 * The standings: every seated golfer's row, best first, with places (equal strokes and equal
 * time share one). `pars[i]` is the par of the match's hole `i`. Golfers level on everything stay
 * in seat order.
 */
export function standings(
  players: readonly PlayerState[],
  card: Readonly<Record<string, HoleScore[]>>,
  pars: readonly number[],
): CardRow[] {
  const rows: CardRow[] = players
    .filter((p) => p.slot >= 0)
    .sort((a, b) => a.slot - b.slot)
    .map((p) => {
      const holes = card[p.id] ?? [];
      const { total, ticks } = cardTotal(holes);
      let par = 0;
      for (let i = 0; i < holes.length; i++) par += pars[i] ?? 0;
      return {
        id: p.id,
        name: p.name,
        color: p.color,
        cpu: p.cpu,
        auto: p.auto,
        holes,
        total,
        toPar: total - par,
        ticks,
        place: 0,
      };
    });
  rows.sort(compareRows);
  rows.forEach((r, i) => {
    r.place = i > 0 && compareRows(rows[i - 1], r) === 0 ? rows[i - 1].place : i + 1;
  });
  return rows;
}

/** A score against par, as a card shows it: "E", "+2", "−1". */
export function formatToPar(n: number): string {
  return n === 0 ? "E" : n > 0 ? `+${n}` : `−${-n}`;
}

/** What golfers call a holed score. Past a double bogey it's just the number over. */
export function scoreName(strokes: number, par: number): string {
  if (strokes === 1) return "Hole in one";
  const d = strokes - par;
  if (d <= -3) return "Albatross";
  if (d === -2) return "Eagle";
  if (d === -1) return "Birdie";
  if (d === 0) return "Par";
  if (d === 1) return "Bogey";
  if (d === 2) return "Double bogey";
  return `${d} over`;
}
