// Plays CPU-only games with the pure rules, for the CPU tests and for measuring the levels.
import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { mulberry32, randInt, type Rng } from "@warrick/kit/shared/rng";
import { cpuMove } from "../src/shared/ai";
import { DICE } from "../src/shared/constants";
import { bankError, diceAfter, isBust, pickError, pickedDice, scoreOf, type TurnView } from "../src/shared/rules";

export interface SimOptions {
  target: number;
  opening: number;
}

export interface GameResult {
  /** The winner's seat. */
  winner: number;
  scores: number[];
  /** Turns played in all, final round included. */
  turns: number;
  /** Per seat: turns taken and busts. */
  seatTurns: number[];
  seatBusts: number[];
}

/** Rolls n dice. */
const throwDice = (rng: Rng, n: number): number[] => Array.from({ length: n }, () => randInt(rng, 1, 6));

/**
 * One turn for `seat`: throws until it banks or busts, checking every move is legal. Returns the
 * points banked (0 on a bust).
 */
export function playTurn(
  seat: number,
  level: CpuLevel,
  scores: number[],
  opts: SimOptions,
  final: boolean,
  rng: Rng,
): { banked: number; bust: boolean } {
  let points = 0;
  let inHand = DICE;
  for (let step = 0; step < 1000; step++) {
    const roll = throwDice(rng, inHand);
    if (isBust(roll)) return { banked: 0, bust: true };
    const view: TurnView = {
      roll,
      points,
      score: scores[seat],
      others: scores.filter((_, i) => i !== seat),
      target: opts.target,
      opening: opts.opening,
      final,
    };
    const move = cpuMove(view, level, rng);
    const err = pickError(roll, move.pick);
    if (err) throw new Error(`illegal CPU pick ${JSON.stringify(move.pick)} from ${roll}: ${err}`);
    points += scoreOf(pickedDice(roll, move.pick)!);
    inHand = diceAfter(inHand, move.pick.length);
    if (move.then === "bank") {
      const bankErr = bankError(scores[seat], points, opts.opening);
      if (bankErr) throw new Error(`illegal CPU bank of ${points} on ${scores[seat]}: ${bankErr}`);
      return { banked: points, bust: false };
    }
  }
  throw new Error("turn didn't end");
}

/**
 * One game between these levels, seated in this order; seat 0 goes first. The first to bank a
 * score at or over the target starts the final round: everyone else gets one more turn. Highest
 * score wins, and between equal scores whoever reached theirs first.
 */
export function playGame(levels: CpuLevel[], opts: SimOptions, rng: Rng): GameResult {
  const n = levels.length;
  const scores = levels.map(() => 0);
  const scoredAt = levels.map(() => 0);
  const seatTurns = levels.map(() => 0);
  const seatBusts = levels.map(() => 0);
  let turns = 0;
  let finalBy = -1;
  for (let seat = 0; turns < 5000; seat = (seat + 1) % n) {
    if (seat === finalBy) break;
    const final = finalBy >= 0;
    const r = playTurn(seat, levels[seat], scores, opts, final, rng);
    turns++;
    seatTurns[seat]++;
    if (r.bust) seatBusts[seat]++;
    if (r.banked > 0) {
      scores[seat] += r.banked;
      scoredAt[seat] = turns;
      if (!final && scores[seat] >= opts.target) finalBy = seat;
    }
  }
  if (finalBy < 0) throw new Error("game didn't end");
  let winner = 0;
  for (let i = 1; i < n; i++) {
    if (scores[i] > scores[winner] || (scores[i] === scores[winner] && scoredAt[i] < scoredAt[winner])) winner = i;
  }
  return { winner, scores, turns, seatTurns, seatBusts };
}

/** How often `a` beats `b` heads-up over `games` games, alternating who goes first. */
export function winRate(a: CpuLevel, b: CpuLevel, games: number, opts: SimOptions, seed = 1): number {
  const rng = mulberry32(seed);
  let wins = 0;
  for (let g = 0; g < games; g++) {
    const flip = g % 2 === 1;
    const { winner } = playGame(flip ? [b, a] : [a, b], opts, rng);
    if ((winner === 0) !== flip) wins++;
  }
  return wins / games;
}

/** Wins per level over `games` games at a table seated like `levels` (rotated each game). */
export function tableWins(levels: CpuLevel[], games: number, opts: SimOptions, seed = 1): Record<string, number> {
  const rng = mulberry32(seed);
  const wins: Record<string, number> = {};
  for (let g = 0; g < games; g++) {
    const seats = levels.map((_, i) => levels[(i + g) % levels.length]);
    const w = seats[playGame(seats, opts, rng).winner];
    wins[w] = (wins[w] ?? 0) + 1;
  }
  return wins;
}

/** Wins per seat over `games` games at a table of equal levels: how much going first is worth. */
export function seatWins(level: CpuLevel, seats: number, games: number, opts: SimOptions, seed = 1): number[] {
  const rng = mulberry32(seed);
  const wins = Array.from({ length: seats }, () => 0);
  const levels = Array.from({ length: seats }, () => level);
  for (let g = 0; g < games; g++) wins[playGame(levels, opts, rng).winner]++;
  return wins;
}
