// The CPU players. A CPU sees the roll on the table, the points it has at risk, and everyone's
// banked score. The worker calls this for CPUs. The three levels differ in how much risk they
// take: easy banks as soon as it has a little, normal won't bank until it has a lot, and hard
// plays the odds worked out exactly, and reads the scores near the end. None of them needs
// randomness (the dice have plenty), so the rng is only part of the signature.
import type { CpuLevel } from "@warrick/kit/shared/protocol";
import type { Rng } from "@warrick/kit/shared/rng";
import { DICE } from "./constants";
import { bankError, diceAfter, legalPicks, type Move, type Pick, type TurnView } from "./rules";

/** Every score in the game is a multiple of this, so the tables below count in steps of it. */
const STEP = 50;
/**
 * Turn points past this are always banked. The tables stop here: rolling even six dice on this
 * much risks more than it can win (and no game needs it).
 */
const CAP = 20000 / STEP;

/**
 * Easy is timid: it sets aside every scoring die and banks as soon as the turn is worth
 * `bankAt`, whatever dice it has left. It rarely busts, and rarely scores much.
 */
export const EASY = { bankAt: 150 };

/**
 * Normal is bold: it sets aside every scoring die and won't bank under `bankAt`, however few
 * dice it has left to throw, then banks as soon as it gets there (but always throws a hot
 * streak's six dice). It busts far more often than the others.
 */
export const NORMAL = { bankAt: 400 };

/**
 * Hard plays for the most points a turn can make on average (it knows the exact odds of every
 * roll, which dice to keep and when to bank), until the end is in sight. On a turn that can
 * reach the target, or once someone else is within `readFrom` of it, it plays for its chance of
 * winning instead: how likely each other seat is to beat the total it would bank, against what a
 * bust would cost it.
 */
export const HARD = { readFrom: 500 };

export function cpuMove(view: TurnView, level: CpuLevel, _rng: Rng): Move {
  const picks = legalPicks(view.roll);
  if (picks.length === 0) throw new Error("cpuMove on a bust");
  if (view.final) return finalTurn(view, level, picks);
  if (level === "hard") return hard(view, picks);
  const grab = picks[0];
  const points = view.points + grab.points;
  const left = diceAfter(view.roll.length, grab.pick.length);
  const bankAt = level === "easy" ? EASY.bankAt : NORMAL.bankAt;
  const bank = points >= bankAt && (level === "easy" || left < DICE);
  return settle(view, grab, bank ? "bank" : "roll");
}

/** A move with `then` turned into a roll when banking isn't allowed (under the opening minimum). */
function settle(view: TurnView, pick: Pick, then: Move["then"]): Move {
  const canBank = bankError(view.score, view.points + pick.points, view.opening) === null;
  return { pick: pick.pick, then: then === "bank" && canBank ? "bank" : "roll" };
}

/** Points on average, or the best chance of winning near the end. */
function hard(view: TurnView, picks: Pick[]): Move {
  const leader = Math.max(0, ...view.others);
  const reach = view.score + view.points + picks[0].points >= view.target;
  if (reach || leader >= view.target - HARD.readFrom) return bestMove(view, picks, winTable(view));
  // Under the opening minimum it can't bank yet, so it plays for the most points from there.
  return bestMove(view, picks, evTable(view.score === 0 ? view.opening / STEP : 0));
}

/**
 * A rough chance of winning the race from banked score `me` against these scores, with the
 * others to throw next. Only used to weigh a bust against a bank that reaches the target.
 */
function raceChance(me: number, others: number[], target: number): number {
  let p = 1;
  for (const o of others) {
    const lead = Math.max(0, target - o) - Math.max(0, target - me);
    p *= 1 / (1 + Math.exp(-(lead - 300) / 1200));
  }
  return p;
}

/**
 * Win chances for a turn near the end. Banking a total over the target starts the final round,
 * and each other seat then needs one turn to beat it; banking less, or a bust, leaves a race.
 */
function winTable(view: TurnView): Table {
  const from = view.points / STEP;
  const top = Math.min(CAP, from + 120);
  const wins = new Map<number, number>();
  const win = (k: number): number => {
    const known = wins.get(k);
    if (known !== undefined) return known;
    const p = winAt(k);
    wins.set(k, p);
    return p;
  };
  const winAt = (k: number): number => {
    const total = view.score + k * STEP;
    if (total < view.target) return raceChance(total, view.others, view.target);
    let p = 1;
    for (const o of view.others) p *= 1 - reachFrom((total - o) / STEP + 1, DICE);
    return p;
  };
  const bust = raceChance(view.score, view.others, view.target);
  const bank = (k: number): number | null => (k * STEP >= view.opening || view.score > 0 ? win(k) : null);
  return fill(top, bank, (k) => win(k), from, bust);
}

/**
 * The last turn of the final round. Banking a total that doesn't beat the best other score is
 * pointless, so every level rolls on until it would be ahead, and banks as soon as it is. Hard
 * also picks its dice for the best chance of getting there; the others grab every scoring die.
 */
function finalTurn(view: TurnView, level: CpuLevel, picks: Pick[]): Move {
  const need = Math.max(0, ...view.others) - view.score + STEP;
  if (level !== "hard") {
    const grab = picks[0];
    return settle(view, grab, view.points + grab.points >= need ? "bank" : "roll");
  }
  return bestMove(view, picks, reachTable(Math.max(1, Math.ceil(need / STEP))));
}

/** The pick and the bank-or-roll with the highest value in this table. */
function bestMove(view: TurnView, picks: Pick[], table: Table): Move {
  let move: Move = { pick: picks[0].pick, then: "roll" };
  let top = -Infinity;
  for (const p of picks) {
    const k = (view.points + p.points) / STEP;
    const left = diceAfter(view.roll.length, p.pick.length);
    const bank = bankError(view.score, view.points + p.points, view.opening) === null ? table.bank(k) : null;
    const roll = table.roll(k, left);
    // Between equals, bank: it's the same value without the wait.
    if (bank !== null && bank >= roll && bank > top) {
      top = bank;
      move = { pick: p.pick, then: "bank" };
    } else if (roll > top) {
      top = roll;
      move = { pick: p.pick, then: "roll" };
    }
  }
  return move;
}

// The tables. A state is (k, n): k steps of points at risk, n dice in hand about to be thrown.
// `roll(k, n)` is what throwing them is worth, playing on as well as possible afterwards, and
// `bank(k)` is what banking k is worth (null if it isn't allowed). Each roll only adds points,
// so a table fills from the top down.

interface Table {
  bank(k: number): number | null;
  roll(k: number, n: number): number;
}

/**
 * Every throw of n dice, boiled down for the tables: the chance of each different throw (as a
 * multiset) that scores, and for each one its useful selections as (steps scored, dice in hand
 * after). Only the best selection for each number of dice set aside is kept.
 */
interface Throws {
  /** The chance of each scoring throw. */
  p: Float64Array;
  /** Throw i's selections are `start[i]` to `start[i + 1]` in `pts` and `after`. */
  start: Int32Array;
  pts: Int32Array;
  after: Int32Array;
  /** The chance of a bust. */
  bust: number;
}

/** Six 1s, the most one throw can score, in steps. */
const MAX_THROW = 8000 / STEP;

let throwsByDice: Throws[] | null = null;

function throwsOf(n: number): Throws {
  if (!throwsByDice) {
    throwsByDice = [];
    for (let m = 0; m <= DICE; m++) throwsByDice.push(tabulate(m));
  }
  return throwsByDice[n];
}

function tabulate(n: number): Throws {
  const p: number[] = [];
  const start: number[] = [0];
  const pts: number[] = [];
  const after: number[] = [];
  let bust = 0;
  const fact = (x: number): number => (x <= 1 ? 1 : x * fact(x - 1));
  const walk = (dice: number[], from: number): void => {
    if (dice.length === n) {
      const c = [0, 0, 0, 0, 0, 0, 0];
      for (const d of dice) c[d]++;
      // Orderings of this multiset, over every ordering of n dice.
      const chance = c.reduce((acc, x) => acc / fact(x), fact(n)) / 6 ** n;
      const best = Array.from({ length: n + 1 }, () => 0);
      for (const pick of legalPicks(dice)) {
        best[pick.pick.length] = Math.max(best[pick.pick.length], pick.points / STEP);
      }
      if (best.every((x) => x === 0)) {
        bust += chance;
        return;
      }
      p.push(chance);
      for (let used = 1; used <= n; used++) {
        if (best[used] === 0) continue;
        pts.push(best[used]);
        after.push(diceAfter(n, used));
      }
      start.push(pts.length);
      return;
    }
    for (let f = from; f <= 6; f++) walk([...dice, f], f);
  };
  if (n > 0) walk([], 1);
  return {
    p: Float64Array.from(p),
    start: Int32Array.from(start),
    pts: Int32Array.from(pts),
    after: Int32Array.from(after),
    bust,
  };
}

/**
 * Fills `roll(k, n)` for k from `top - 1` down to `bottom`, given what a state at or past `top`
 * is worth (`past`: it banks or plays on as it likes), what banking is worth below it, and what
 * a bust is worth.
 */
function fill(
  top: number,
  bank: (k: number) => number | null,
  past: (k: number, n: number) => number,
  bottom = 0,
  bust = 0,
): Table {
  const end = top + MAX_THROW + 1;
  const rolls: Float64Array[] = [];
  // The value of holding k with n dice in hand, free to bank (if allowed) or throw.
  const stay: Float64Array[] = [];
  for (let n = 0; n <= DICE; n++) {
    rolls.push(new Float64Array(top));
    const row = new Float64Array(end);
    if (n > 0) for (let k = top; k < end; k++) row[k] = past(k, n);
    stay.push(row);
  }
  for (let k = top - 1; k >= bottom; k--) {
    const b = bank(k);
    for (let n = 1; n <= DICE; n++) {
      const t = throwsOf(n);
      let v = t.bust * bust;
      for (let i = 0; i < t.p.length; i++) {
        let here = 0;
        for (let j = t.start[i]; j < t.start[i + 1]; j++) {
          const x = stay[t.after[j]][k + t.pts[j]];
          if (x > here) here = x;
        }
        v += t.p[i] * here;
      }
      rolls[n][k] = v;
    }
    for (let n = 1; n <= DICE; n++) stay[n][k] = b === null ? rolls[n][k] : Math.max(b, rolls[n][k]);
  }
  return {
    bank,
    roll: (k, n) => (k >= top ? past(k, n) : rolls[n][k]),
  };
}

const evTables = new Map<number, Table>();

/**
 * Expected points banked, where a turn can't bank under `floor` steps. Past the cap it banks;
 * the floor-free table is shared by every other.
 */
function evTable(floor: number): Table {
  let t = evTables.get(floor);
  if (t) return t;
  const bank = (k: number): number | null => (k >= floor ? k * STEP : null);
  if (floor === 0) {
    t = fill(CAP, bank, (k) => k * STEP);
  } else {
    // Past the floor it's the same as the free table, so only the states under it need filling.
    const free = evTable(0);
    const top = Math.min(floor, CAP);
    t = fill(top, bank, (k, n) => Math.max(k * STEP, free.roll(k, n)));
  }
  evTables.set(floor, t);
  return t;
}

let reach: Float64Array[] | null = null;

/**
 * `reachFrom(r, n)`: the chance of making at least r more steps this turn by throwing n dice,
 * playing for exactly that. It only depends on what's still needed, so one table serves every
 * target, filled from small needs up.
 */
function reachFrom(r: number, n: number): number {
  if (r <= 0) return 1;
  if (!reach) {
    reach = Array.from({ length: DICE + 1 }, () => new Float64Array(CAP + 1));
    for (let need = 1; need <= CAP; need++) {
      for (let m = 1; m <= DICE; m++) {
        const t = throwsOf(m);
        let v = 0;
        for (let i = 0; i < t.p.length; i++) {
          let here = 0;
          for (let j = t.start[i]; j < t.start[i + 1]; j++) {
            const x = t.pts[j] >= need ? 1 : reach[t.after[j]][need - t.pts[j]];
            if (x > here) here = x;
          }
          v += t.p[i] * here;
        }
        reach[m][need] = v;
      }
    }
  }
  return reach[n][Math.min(r, CAP)];
}

/** The chance of getting `need` steps or more this turn: a state at or past `need` banks a sure thing. */
function reachTable(need: number): Table {
  return { bank: (k) => (k >= need ? 1 : null), roll: (k, n) => reachFrom(need - k, n) };
}

/** The chance a turn from scratch (six dice, nothing at risk) makes at least `points`. For the tests. */
export function chanceToMake(points: number): number {
  return reachFrom(Math.ceil(points / STEP), DICE);
}

/** The average points a turn from scratch banks when played for points, with no bank allowed under `floor`. For the tests. */
export function expectedTurn(floor = 0): number {
  return evTable(Math.ceil(floor / STEP)).roll(0, DICE);
}
