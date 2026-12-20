import { CLEAR_POINTS, PLACE_POINTS } from "./constants";

/** How one board ended a round. */
export interface SeatResult {
  slot: number;
  /** Safe cells open at the end. */
  cleared: number;
  hits: number;
  sent: number;
  /** Finishing place if they cleared the board (1 is first), otherwise 0. */
  place: number;
  /** Ms from the go to clearing it, otherwise 0. */
  at: number;
  gone: boolean;
}

export interface SeatScore {
  slot: number;
  /** 1 for the round's best: finishers in the order they finished, then the rest by cells cleared. */
  place: number;
  finished: boolean;
  points: number;
}

/**
 * A round's places and points. Finishers rank in the order they finished; everyone else comes
 * after them, by cells cleared (then fewer mines hit, then slot, so it's always the same order).
 * Points: the share of the board cleared, out of CLEAR_POINTS, plus PLACE_POINTS for finishing.
 */
export function scoreRound(seats: readonly SeatResult[], safe: number): SeatScore[] {
  const ranked = [...seats].sort((a, b) => {
    if (!!a.place !== !!b.place) return a.place ? -1 : 1;
    if (a.place && b.place) return a.place - b.place;
    return b.cleared - a.cleared || a.hits - b.hits || a.slot - b.slot;
  });
  return ranked.map((s, i) => {
    const finished = s.place > 0;
    const share = safe > 0 ? Math.min(1, s.cleared / safe) : 0;
    const bonus = finished ? PLACE_POINTS[Math.min(PLACE_POINTS.length, s.place) - 1] : 0;
    return { slot: s.slot, place: i + 1, finished, points: Math.round(CLEAR_POINTS * share) + bonus };
  });
}
