// Plays CPU-only matches with the real rounds, for the CPU tests and `npm run sim`: the real
// `generate`, the real `Round`, the real `scoreRound`, and a fake clock stepped by TICK_MS. The
// match loop is game.ts's, without the players: three rounds on growing boards, highest total wins.
import { mulberry32 } from "@warrick/kit/shared/rng";
import { BOARDS, COUNTDOWN_MS, DENSITY, ROUNDS, ROUND_CAP_MS, TICK_MS, mineCount } from "../src/shared/constants";
import { generate } from "../src/shared/gen";
import type { Aim, AttackKind, CpuLevel } from "../src/shared/protocol";
import { scoreRound } from "../src/shared/scoring";
import { Round } from "../src/worker/round";

/** How one seat did in one round. */
export interface SeatRound {
  /** Ms from the go to clearing the board, or null if it didn't. */
  at: number | null;
  place: number;
  points: number;
  hits: number;
  sent: number;
  got: Record<AttackKind, number>;
  /** Open cells a cave-in turned to rubble. */
  caved: number;
}

export interface RoundRun {
  seats: SeatRound[];
  /** Ms from the go to the end of the round. */
  length: number;
  /** Whether anyone cleared the board (otherwise the cap ended it). */
  finished: boolean;
}

export interface MatchRun {
  rounds: RoundRun[];
  /** Each seat's total. */
  totals: number[];
  /** The winning seat, or null for a tie at the top. */
  winner: number | null;
}

export interface RoundSetup {
  round: number;
  levels: readonly CpuLevel[];
  mines: keyof typeof DENSITY;
  aim: Aim;
  /** Seeds the field and the round's own rng. */
  seed: number;
}

/** One round, CPUs only, from the countdown to its end. */
export function playRound({ round, levels, mines, aim, seed }: RoundSetup): RoundRun {
  const { w, h } = BOARDS[round - 1];
  const field = generate(w, h, mineCount(round, mines), seed);
  let now = 0;
  const goAt = now + COUNTDOWN_MS;
  const r = new Round({
    round,
    field,
    goAt,
    capAt: goAt + ROUND_CAP_MS[round - 1],
    aim,
    slots: levels.map((cpu, slot) => ({ slot, cpu })),
    rng: mulberry32(seed ^ 0x5bd1e995),
  });
  const got = levels.map(() => ({ fog: 0, cave: 0, magpie: 0 }));
  const caved = levels.map(() => 0);
  while (!r.over) {
    r.tick(now);
    for (const op of r.ops) if (op.k === "atk") got[op.to][op.kind]++;
    for (const d of r.direct) if (d.msg.t === "hit" && d.msg.kind === "cave") caved[d.slot] += d.msg.cells?.length ?? 0;
    r.ops = [];
    r.direct = [];
    if (!r.over) now += TICK_MS;
  }
  const res = r.results();
  const scores = scoreRound(res, r.safe);
  const bySlot = new Map(scores.map((s) => [s.slot, s]));
  return {
    length: now - goAt,
    finished: res.some((s) => s.place > 0),
    seats: res.map((s) => ({
      at: s.place ? s.at : null,
      place: bySlot.get(s.slot)!.place,
      points: bySlot.get(s.slot)!.points,
      hits: s.hits,
      sent: s.sent,
      got: got[s.slot],
      caved: caved[s.slot],
    })),
  };
}

/** A whole match of `ROUNDS` rounds. */
export function playMatch(levels: readonly CpuLevel[], mines: keyof typeof DENSITY, aim: Aim, seed: number): MatchRun {
  const rounds: RoundRun[] = [];
  const totals = levels.map(() => 0);
  for (let round = 1; round <= ROUNDS; round++) {
    const run = playRound({ round, levels, mines, aim, seed: (seed * 31 + round) >>> 0 });
    run.seats.forEach((s, i) => (totals[i] += s.points));
    rounds.push(run);
  }
  const best = Math.max(...totals);
  const top = totals.flatMap((t, i) => (t === best ? [i] : []));
  return { rounds, totals, winner: top.length === 1 ? top[0] : null };
}

export function median(xs: readonly number[]): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
