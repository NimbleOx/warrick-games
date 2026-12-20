// What the table shows of a turn, as pure functions. The one rule they keep: while a throw is
// tumbling, a bust must look exactly like a scoring throw (the server has already counted it).
import { ROLL_MS } from "../shared/constants";
import type { Stage, Turn } from "../shared/protocol";

/** The turn's stage as the screen shows it: a throw still tumbling is "tumbling", whatever it turned out to be. */
export type Shown = Stage | "tumbling";

type ThrowOf = Pick<Turn, "stage" | "roll" | "rollN" | "rollAt">;

/** The latest throw is still tumbling at server time `now`. */
export function isTumbling(t: ThrowOf | null | undefined, now: number): boolean {
  return !!t && t.roll.length > 0 && t.rollN > 0 && now < t.rollAt + ROLL_MS;
}

export function shownStage(t: ThrowOf, now: number): Shown {
  return isTumbling(t, now) ? "tumbling" : t.stage;
}

/**
 * The turn clock to show, in ms, or null for none. Hidden while dice tumble: a scoring throw
 * restarts the clock and a bust stops it, so showing either would give the throw away.
 */
export function clockLeft(turnDeadline: number | null, shown: Shown | null, now: number): number | null {
  if (turnDeadline === null || shown === null || shown === "tumbling") return null;
  return Math.max(0, turnDeadline - now);
}

/** The line under a seat on the scoreboard. */
export type SeatNote =
  | { kind: "rolling" | "up" | "choosing" | "board" | "none" }
  | { kind: "risk" | "bust" | "gain" | "last-bank" | "last-bust"; points: number };

export interface SeatFacts {
  /** It's this seat's turn (in a game still playing). */
  turn: boolean;
  /** The turn as shown, if it's theirs. */
  shown: Shown | null;
  /** Points at risk this turn, the selection's worth included. */
  risk: number;
  /** The turn's points (what was banked, or lost). */
  points: number;
  opening: number;
  score: number;
  out: boolean;
  last: { kind: "bank" | "bust"; points: number } | null;
}

/**
 * During a seat's own turn, the note is about this turn only (never last turn's "+150", which
 * would read as this turn's points). Other seats show how their last turn ended.
 */
export function seatNote(f: SeatFacts): SeatNote {
  if (f.turn && f.shown) {
    if (f.shown === "bust") return { kind: "bust", points: f.points };
    if (f.shown === "banked") return { kind: "gain", points: f.points };
    if (f.risk > 0) return { kind: "risk", points: f.risk };
    if (f.shown === "tumbling") return { kind: "rolling" };
    return { kind: f.shown === "ready" ? "up" : "choosing" };
  }
  if (f.opening && f.score === 0 && !f.out) return { kind: "board" };
  if (f.last)
    return f.last.kind === "bust" ? { kind: "last-bust", points: f.last.points } : { kind: "last-bank", points: f.last.points };
  return { kind: "none" };
}
