// Plays CPU-only games of Short Suit with the pure rules, for the CPU tests and for measuring
// CPU strength. Throws if a CPU ever makes an illegal pass or play.
import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { mulberry32, type Rng } from "@warrick/kit/shared/rng";
import { cpuPass, cpuPlay, type CpuView } from "../src/shared/ai";
import {
  TWO_OF_CLUBS,
  cardPoints,
  deal,
  exchange,
  gameOver,
  passDirection,
  passError,
  passTarget,
  playError,
  scoreHand,
  trickWinner,
} from "../src/shared/rules";

export interface HandResult {
  /** Points taken, by seat, before the moon. */
  taken: number[];
  /** Points scored, by seat. */
  points: number[];
  moon: number | null;
  /** The thirteen tricks, in order. */
  tricks: { leadSeat: number; cards: number[]; winnerSeat: number }[];
}

/** Counts every CPU decision, for timing. */
export const counters = { passes: 0, plays: 0 };

/**
 * One hand: deal, pass (`hand` picks the direction), play thirteen tricks, score. The deal comes
 * from `dealRng` (by default `rng`), so a comparison can give two lineups the same cards.
 */
export function playHand(
  levels: readonly CpuLevel[],
  scores: readonly number[],
  hand: number,
  target: number,
  rng: Rng,
  dealRng: Rng = rng,
): HandResult {
  const dir = passDirection(hand);
  let hands = deal(dealRng);
  let passed: number[][] | null = null;
  let received: number[][] | null = null;
  const view = (seat: number, extra: Partial<CpuView>): CpuView => ({
    seat,
    hand: hands[seat],
    passDir: dir,
    passed: passed ? passed[seat] : null,
    received: received ? received[seat] : null,
    trick: [],
    leadSeat: seat,
    tricks: [],
    heartsBroken: false,
    handPoints: [0, 0, 0, 0],
    scores,
    target,
    ...extra,
  });
  if (dir !== "hold") {
    const passes = levels.map((level, seat) => {
      const p = cpuPass(view(seat, {}), level, rng);
      counters.passes++;
      const err = passError(hands[seat], p);
      if (err) throw new Error(`illegal CPU pass by ${level}: ${err} (${p})`);
      return p;
    });
    const ex = exchange(hands, passes, dir);
    hands = ex.hands;
    passed = passes;
    received = ex.received;
    // Sanity: the pass went where the rules say.
    for (let s = 0; s < 4; s++)
      for (const c of passes[s]) if (!hands[passTarget(s, dir)].includes(c)) throw new Error("pass lost");
  }
  const tricks: { leadSeat: number; cards: number[]; winnerSeat: number }[] = [];
  const taken = [0, 0, 0, 0];
  let lead = hands.findIndex((h) => h.includes(TWO_OF_CLUBS));
  let heartsBroken = false;
  for (let t = 0; t < 13; t++) {
    const trick: number[] = [];
    for (let i = 0; i < 4; i++) {
      const seat = (lead + i) % 4;
      const v = view(seat, { trick: [...trick], leadSeat: lead, tricks, heartsBroken, handPoints: [...taken] });
      const c = cpuPlay(v, levels[seat], rng);
      counters.plays++;
      const err = playError({ hand: hands[seat], trick, firstTrick: t === 0, heartsBroken }, c);
      if (err) throw new Error(`illegal CPU play by ${levels[seat]}: ${err} (${c})`);
      trick.push(c);
      hands[seat] = hands[seat].filter((x) => x !== c);
      if (c >= 39) heartsBroken = true;
    }
    const winnerSeat = (lead + trickWinner(trick)) % 4;
    taken[winnerSeat] += trick.reduce((n, c) => n + cardPoints(c), 0);
    tricks.push({ leadSeat: lead, cards: trick, winnerSeat });
    lead = winnerSeat;
  }
  const { points, moon } = scoreHand(taken);
  return { taken, points, moon, tricks };
}

export interface GameResult {
  scores: number[];
  hands: number;
  /** Seats that shot the moon, one entry per moon. */
  moons: number[];
}

/**
 * One game to the target, four CPUs seated in this order. With `dealSeed`, hand n is dealt from
 * its own seed, so the cards don't depend on the CPUs' choices (fairer comparisons).
 */
export function playGame(levels: readonly CpuLevel[], target: number, rng: Rng, dealSeed?: number): GameResult {
  const scores = [0, 0, 0, 0];
  const moons: number[] = [];
  let hand = 0;
  while (!gameOver(scores, target)) {
    hand++;
    if (hand > 200) throw new Error("game didn't end");
    const dealRng = dealSeed === undefined ? rng : mulberry32((dealSeed * 7919 + hand * 104729) >>> 0);
    const r = playHand(levels, [...scores], hand, target, rng, dealRng);
    r.points.forEach((p, s) => (scores[s] += p));
    if (r.moon !== null) moons.push(r.moon);
  }
  return { scores, hands: hand, moons };
}

export interface LevelStats {
  /** Seats of this level at the table, summed over games. */
  seats: number;
  /** Wins, ties split (two sharing the lowest score get half each). */
  wins: number;
  /** wins / games played by seats of this level: 0.25 is a fair share. */
  winShare: number;
  /** Average points scored per hand by a seat of this level. */
  pointsPerHand: number;
  /** Moons this level shot, per seat-hand. */
  moonsShot: number;
  /** Moons someone else shot while this level sat at the table, per seat-hand. */
  moonsAgainst: number;
}

export interface TableStats {
  games: number;
  hands: number;
  handsPerGame: number;
  moonsPerHand: number;
  byLevel: Partial<Record<CpuLevel, LevelStats>>;
  /** Win share by seat position (seat 0 leads nothing special; this shows balance). */
  bySeat: number[];
}

/** Statistics over `games` games at a table seated like `levels`, rotated one seat each game. */
export function tableStats(levels: readonly CpuLevel[], games: number, target: number, seed: number, paired = true): TableStats {
  const rng = mulberry32(seed);
  const acc: Partial<
    Record<CpuLevel, { seats: number; wins: number; points: number; hands: number; shot: number; against: number }>
  > = {};
  const bySeat = [0, 0, 0, 0];
  let hands = 0;
  let moons = 0;
  for (let g = 0; g < games; g++) {
    const seats = levels.map((_, i) => levels[(i + g) % 4]);
    const r = playGame(seats, target, rng, paired ? (seed * 65537 + Math.floor(g / 4)) >>> 0 : undefined);
    hands += r.hands;
    moons += r.moons.length;
    const low = Math.min(...r.scores);
    const winners = r.scores.map((s, i) => (s === low ? i : -1)).filter((i) => i >= 0);
    seats.forEach((level, i) => {
      const a = (acc[level] ??= { seats: 0, wins: 0, points: 0, hands: 0, shot: 0, against: 0 });
      a.seats++;
      a.points += r.scores[i];
      a.hands += r.hands;
      a.shot += r.moons.filter((m) => m === i).length;
      a.against += r.moons.filter((m) => m !== i).length;
      if (winners.includes(i)) {
        a.wins += 1 / winners.length;
        bySeat[i] += 1 / winners.length;
      }
    });
  }
  const byLevel: TableStats["byLevel"] = {};
  for (const [level, a] of Object.entries(acc) as [CpuLevel, NonNullable<(typeof acc)[CpuLevel]>][]) {
    byLevel[level] = {
      seats: a.seats,
      wins: a.wins,
      winShare: a.wins / a.seats,
      pointsPerHand: a.points / a.hands,
      moonsShot: a.shot / a.hands,
      moonsAgainst: a.against / a.hands,
    };
  }
  return {
    games,
    hands,
    handsPerGame: hands / games,
    moonsPerHand: moons / hands,
    byLevel,
    bySeat: bySeat.map((w) => w / games),
  };
}

/** Seat balance needs the seats unrotated: four of one level, win share by seat. */
export function seatBalance(level: CpuLevel, games: number, target: number, seed: number): number[] {
  const rng = mulberry32(seed);
  const wins = [0, 0, 0, 0];
  for (let g = 0; g < games; g++) {
    const r = playGame([level, level, level, level], target, rng);
    const low = Math.min(...r.scores);
    const winners = r.scores.map((s, i) => (s === low ? i : -1)).filter((i) => i >= 0);
    for (const w of winners) wins[w] += 1 / winners.length;
  }
  return wins.map((w) => w / games);
}
