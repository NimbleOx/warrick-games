// What a tap on a die does to the selection, and what a selection is worth. Pure, so the tests
// can pin down the "kind" tapping: a die that only scores as part of a set brings the set with it.
import { DICE } from "../shared/constants";
import { combosOf, counts, pickError, scorable, type Combo } from "../shared/rules";

/** Faces that score on their own: a 1 is 100, a 5 is 50. Every other face only scores in a set. */
const SINGLE = new Set([1, 5]);

const sorted = (pick: Iterable<number>): number[] => [...pick].sort((a, b) => a - b);

/** The dice at a selection's indices. */
function diceOf(roll: readonly number[], pick: readonly number[]): number[] {
  return pick.map((i) => roll[i]);
}

/** Every die is selected, and they only score together (a straight or three pairs). */
function isWhole(roll: readonly number[], pick: readonly number[]): boolean {
  if (roll.length !== DICE || pick.length !== DICE) return false;
  const combos = combosOf(diceOf(roll, pick));
  return !!combos && combos.length === 1 && combos[0].dice.length === DICE && /Straight|pairs/.test(combos[0].name);
}

function legal(roll: readonly number[], pick: readonly number[]): boolean {
  return pick.length > 0 && pickError(roll, pick) === null;
}

/**
 * The selection after tapping die `i`. Dice that can't score in any selection don't respond.
 * - Tapping an unselected 2, 3, 4 or 6 selects enough of that face to make three.
 * - Tapping one of a straight or three pairs whose dice only score together selects all six.
 * - Tapping a selected die unselects it, and with it anything that no longer scores: the rest of
 *   a set it leaves short of three, or the whole straight or three pairs.
 */
export function tapDie(roll: readonly number[], pick: readonly number[], i: number): number[] {
  if (i < 0 || i >= roll.length) return sorted(pick);
  const ok = scorable(roll);
  if (!ok[i]) return sorted(pick);
  const face = roll[i];
  const sel = new Set(pick);

  if (sel.has(i)) {
    if (isWhole(roll, [...sel])) return [];
    sel.delete(i);
    let out = sorted(sel);
    if (out.length === 0 || legal(roll, out)) return out;
    // A set left short of three goes with it.
    if (!SINGLE.has(face)) out = out.filter((j) => roll[j] !== face);
    if (out.length === 0 || legal(roll, out)) return out;
    // Anything else that can't score on its own any more goes too.
    const c = counts(diceOf(roll, out));
    return out.filter((j) => SINGLE.has(roll[j]) || c[roll[j]] >= 3);
  }

  sel.add(i);
  let out = sorted(sel);
  if (legal(roll, out)) return out;
  if (!SINGLE.has(face)) {
    // Make three of this face, from the lowest unselected dice that show it.
    const have = out.filter((j) => roll[j] === face).length;
    const more = roll.map((d, j) => j).filter((j) => roll[j] === face && !sel.has(j));
    if (have + more.length >= 3) {
      out = sorted([...out, ...more.slice(0, 3 - have)]);
      if (legal(roll, out)) return out;
    }
  }
  // It only scores as part of the whole roll.
  const all = roll.map((_, j) => j);
  if (legal(roll, all)) return all;
  return out;
}

/** What a selection is worth, for the line under the dice and the buttons. */
export interface Summary {
  /** The dice selected, in index order. */
  dice: number[];
  /** How it scores, or null if it can't be set aside. */
  combos: Combo[] | null;
  points: number;
  /** Why it can't be set aside (null: it can). */
  error: string | null;
}

export function summarize(roll: readonly number[], pick: readonly number[]): Summary {
  const dice = diceOf(roll, pick);
  if (pick.length === 0) return { dice, combos: null, points: 0, error: "Pick at least one scoring die" };
  const error = pickError(roll, [...pick]);
  const combos = error ? null : combosOf(dice);
  const points = combos ? combos.reduce((n, c) => n + c.points, 0) : 0;
  return { dice, combos, points, error };
}

/** A selection the server sent (`turn.pick`), kept only if it's a set of indices into the roll. */
export function cleanPick(roll: readonly number[], pick: readonly number[] | undefined): number[] {
  if (!pick) return [];
  const seen = new Set<number>();
  for (const i of pick) if (Number.isInteger(i) && i >= 0 && i < roll.length) seen.add(i);
  return sorted(seen);
}
