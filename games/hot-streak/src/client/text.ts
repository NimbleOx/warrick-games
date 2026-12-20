// The words and numbers on the table: pure, so the tests can check them without a page.
import type { Combo } from "../shared/rules";

/** 5250 → "5,250". */
export function num(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}

/** "Three 4s 400 + One 1 100 = 500" (no total for a single combination). */
export function comboLine(combos: readonly Combo[]): string {
  const parts = combos.map((c) => `${c.name} ${num(c.points)}`);
  const total = combos.reduce((n, c) => n + c.points, 0);
  return combos.length > 1 ? `${parts.join(" + ")} = ${num(total)}` : parts.join("");
}

/** "Roll 3 dice", "Roll 1 die", "Roll all 6". */
export function rollLabel(dice: number, all: boolean): string {
  if (all) return `Roll all ${dice}`;
  return `Roll ${dice} ${dice === 1 ? "die" : "dice"}`;
}

/** "4 dice", "1 die". */
export function diceWord(n: number): string {
  return `${n} ${n === 1 ? "die" : "dice"}`;
}

/**
 * How hot the points at risk are, from 0 (nothing yet) to 5 (white hot). A big turn should look
 * dangerous: the colour, the glow and the flame all follow this.
 */
export function heatLevel(points: number): number {
  if (points <= 0) return 0;
  if (points < 400) return 1;
  if (points < 1000) return 2;
  if (points < 2000) return 3;
  if (points < 3500) return 4;
  return 5;
}
