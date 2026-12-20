// Hot Streak's rules as pure functions: what a set of dice scores, which selections are legal,
// when a roll is a bust and when a turn may be banked. The worker, the client and the CPUs all
// use these, so the server's check and the number on the button can't disagree.
import { DICE } from "./constants";

export const STRAIGHT_POINTS = 1500;
export const THREE_PAIRS_POINTS = 1500;

/** One scoring combination inside a selection. */
export interface Combo {
  /** "Three 4s", "Two 1s", "Straight"… */
  name: string;
  dice: number[];
  points: number;
}

/** A legal selection from a roll. */
export interface Pick {
  /** Indices into the roll, ascending. */
  pick: number[];
  /** Those dice. */
  dice: number[];
  points: number;
}

const COUNT_WORDS = ["", "One", "Two", "Three", "Four", "Five", "Six"];

/** How many of each face: `counts(dice)[face]`, faces 1 to 6. */
export function counts(dice: readonly number[]): number[] {
  const c = [0, 0, 0, 0, 0, 0, 0];
  for (const d of dice) c[d]++;
  return c;
}

/** Three of a kind is 100 times the face (1,000 for 1s), and each die past three doubles it. */
export function kindPoints(face: number, n: number): number {
  if (n < 3) return 0;
  return (face === 1 ? 1000 : face * 100) * 2 ** (n - 3);
}

/** All six dice, one of each face. */
export function isStraight(dice: readonly number[]): boolean {
  return dice.length === DICE && counts(dice).every((n, face) => face === 0 || n === 1);
}

/**
 * All six dice in pairs. Four of a kind with a pair counts (two of its pairs match), and so does
 * six of a kind, though six of a kind always scores more as itself.
 */
export function isThreePairs(dice: readonly number[]): boolean {
  return dice.length === DICE && counts(dice).every((n) => n % 2 === 0);
}

/** The face-by-face reading of a selection: sets of three or more, and single 1s and 5s. Null if a die is left over. */
function plainCombos(dice: readonly number[]): Combo[] | null {
  const c = counts(dice);
  const out: Combo[] = [];
  for (let face = 1; face <= 6; face++) {
    const n = c[face];
    if (n === 0) continue;
    const plural = n === 1 ? "" : "s";
    const these = Array.from({ length: n }, () => face);
    if (n >= 3) out.push({ name: `${COUNT_WORDS[n]} ${face}s`, dice: these, points: kindPoints(face, n) });
    else if (face === 1) out.push({ name: `${COUNT_WORDS[n]} 1${plural}`, dice: these, points: 100 * n });
    else if (face === 5) out.push({ name: `${COUNT_WORDS[n]} 5${plural}`, dice: these, points: 50 * n });
    else return null;
  }
  return out;
}

const total = (combos: Combo[]): number => combos.reduce((n, c) => n + c.points, 0);

/**
 * The best way to read a selection in which every die scores, or null if there isn't one (a
 * die is left over, or nothing is selected). A selection can only be set aside if this isn't null.
 */
export function combosOf(dice: readonly number[]): Combo[] | null {
  if (dice.length === 0 || dice.length > DICE) return null;
  if (dice.some((d) => !Number.isInteger(d) || d < 1 || d > 6)) return null;
  const sorted = [...dice].sort((a, b) => a - b);
  let best = plainCombos(sorted);
  const whole: Combo | null = isStraight(sorted)
    ? { name: "Straight", dice: sorted, points: STRAIGHT_POINTS }
    : isThreePairs(sorted)
      ? { name: "Three pairs", dice: sorted, points: THREE_PAIRS_POINTS }
      : null;
  if (whole && (!best || total(best) < whole.points)) best = [whole];
  return best;
}

/** What a selection scores: 0 if it can't be set aside. */
export function scoreOf(dice: readonly number[]): number {
  const combos = combosOf(dice);
  return combos ? total(combos) : 0;
}

/** The dice at `pick`'s indices in `roll`, or null if `pick` isn't a list of different indices into it. */
export function pickedDice(roll: readonly number[], pick: unknown): number[] | null {
  if (!Array.isArray(pick) || pick.length > roll.length) return null;
  const seen = new Set<number>();
  for (const i of pick) {
    if (!Number.isInteger(i) || i < 0 || i >= roll.length || seen.has(i)) return null;
    seen.add(i);
  }
  return (pick as number[]).map((i) => roll[i]);
}

/** Why `pick` can't be set aside from `roll`, or null if it can. */
export function pickError(roll: readonly number[], pick: unknown): string | null {
  const dice = pickedDice(roll, pick);
  if (!dice) return "Those aren't dice from this roll";
  if (dice.length === 0) return "Set aside at least one scoring die";
  if (!combosOf(dice)) return "Every die you set aside has to score";
  return null;
}

/** Every different legal selection from a roll (one per set of faces), most points first. */
export function legalPicks(roll: readonly number[]): Pick[] {
  const byFaces = new Map<string, Pick>();
  for (let mask = 1; mask < 1 << roll.length; mask++) {
    const pick: number[] = [];
    for (let i = 0; i < roll.length; i++) if (mask & (1 << i)) pick.push(i);
    const dice = pick.map((i) => roll[i]);
    const points = scoreOf(dice);
    if (points === 0) continue;
    const key = [...dice].sort((a, b) => a - b).join("");
    if (!byFaces.has(key)) byFaces.set(key, { pick, dice, points });
  }
  return [...byFaces.values()].sort((a, b) => b.points - a.points || a.pick.length - b.pick.length);
}

/** The selection worth the most (the fewest dice, between equals), or null if the roll is a bust. */
export function bestPick(roll: readonly number[]): Pick | null {
  return legalPicks(roll)[0] ?? null;
}

/** Nothing in the roll scores. */
export function isBust(roll: readonly number[]): boolean {
  return bestPick(roll) === null;
}

/** For each die of the roll: is it part of any legal selection? */
export function scorable(roll: readonly number[]): boolean[] {
  const out = roll.map(() => false);
  for (const p of legalPicks(roll)) {
    // legalPicks keeps one selection per set of faces, so mark every die showing a face it uses.
    for (let i = 0; i < roll.length; i++) if (p.dice.includes(roll[i])) out[i] = true;
  }
  return out;
}

/** Dice in hand after setting `picked` aside from a roll of `rolled`: all six come back when every die has scored. */
export function diceAfter(rolled: number, picked: number): number {
  const left = rolled - picked;
  return left === 0 ? DICE : left;
}

/** Why a player on `score` can't bank `points`, or null if they can. */
export function bankError(score: number, points: number, opening: number): string | null {
  if (points <= 0) return "Set aside some scoring dice first";
  if (score === 0 && points < opening) return `You need ${opening} in one turn to get on the board`;
  return null;
}

/** What a seat knows when it decides: a roll is on the table and it must set something aside. */
export interface TurnView {
  /** The roll on the table (not a bust). */
  roll: number[];
  /** Points set aside earlier this turn, not counting this roll. */
  points: number;
  /** This seat's banked score. */
  score: number;
  /** The banked scores of the other seats still playing. */
  others: number[];
  target: number;
  opening: number;
  /** The final round is on and this is the seat's last turn. */
  final: boolean;
}

export interface Move {
  /** Indices into the roll to set aside. Always a legal selection. */
  pick: number[];
  then: "roll" | "bank";
}

/**
 * The move the game makes for a player who ran out of time or is away: take the most points on
 * the table and bank. A player who isn't on the board yet can't bank under the opening minimum,
 * so the game rolls on for them, as the rules would make them.
 */
export function bankingMove(view: TurnView): Move {
  const best = bestPick(view.roll);
  if (!best) throw new Error("bankingMove on a bust");
  const cantBank = bankError(view.score, view.points + best.points, view.opening) !== null;
  return { pick: best.pick, then: cantBank ? "roll" : "bank" };
}
