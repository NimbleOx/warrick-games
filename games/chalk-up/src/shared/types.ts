/**
 * The words the whole game shares: balls, a shot, what a shot did (the sim's answer), the rack
 * (the rules' state) and the rules' verdict on a shot. The sim (`sim.ts`) knows nothing of the
 * rules, and the rules (`rules.ts`) nothing of the physics: they meet in `ShotOutcome`.
 */

/** Ball ids: 0 is the cue ball, 1–7 the solids, 8 the eight, 9–15 the stripes. */
export const CUE = 0;
export const EIGHT = 8;
export const BALL_COUNT = 16;

export type Group = "solids" | "stripes";
/** The two sides of a match. A side is one player, or two teammates taking shots in turn. */
export type Side = 0 | 1;

/** A ball's group, or null for the cue ball and the eight. */
export function groupOf(id: number): Group | null {
  if (id >= 1 && id <= 7) return "solids";
  if (id >= 9 && id <= 15) return "stripes";
  return null;
}

export function otherSide(side: Side): Side {
  return side === 0 ? 1 : 0;
}

export function otherGroup(group: Group): Group {
  return group === "solids" ? "stripes" : "solids";
}

/**
 * A ball at rest. `on` is false once it's potted (its x and y then mean nothing). The table's
 * surface runs from (0, 0) to (TABLE_W, TABLE_H), x along its length; see `constants.ts`.
 */
export interface Ball {
  x: number;
  y: number;
  on: boolean;
}

/** A table's balls, indexed by ball id: always BALL_COUNT of them. */
export type Balls = Ball[];

export interface Point {
  x: number;
  y: number;
}

/**
 * A shot, as the player sets it and the room simulates it.
 * - `angle`: the way the cue ball is sent, in radians: 0 is +x, π/2 is +y.
 * - `power`: 0 (the softest shot there is) to 1 (the hardest).
 * - `spinX`: side spin, −1 (left) to 1 (right), as seen looking along the shot.
 * - `spinY`: −1 (draw: the cue ball comes back off the ball it hits) to 1 (follow: it rolls on).
 * The sim clamps every field, and keeps the spin inside the unit circle.
 */
export interface Shot {
  angle: number;
  power: number;
  spinX: number;
  spinY: number;
}

/** What a shot did, once every ball is at rest: all the rules need to judge it. */
export interface ShotOutcome {
  /** Every ball, at rest. A potted cue ball is `on: false` here: the rules decide where it goes. */
  balls: Balls;
  /** How long the shot took, in sim ticks (TICK_HZ a second). */
  ticks: number;
  /** The first ball the cue ball touched, or null: it touched none. */
  firstHit: number | null;
  /** The balls that dropped, in the order they dropped (the cue ball too, if it did). */
  potted: number[];
  /** The pocket each of `potted` dropped into (an index into POCKETS). */
  pockets: number[];
  /** After the cue ball first touched a ball, some ball (the cue ball too) touched a cushion. */
  railAfterHit: boolean;
}

/**
 * Why a shot was a foul. Every foul gives the other side the cue ball in hand.
 * - `scratch`: the cue ball was potted.
 * - `noHit`: the cue ball touched no ball.
 * - `wrongBall`: the first ball it touched wasn't one the shooter may hit first.
 * - `noRail`: after the hit, nothing was potted and no ball reached a cushion.
 * - `timeout`: the shot clock ran out before a shot.
 */
export type Foul = "scratch" | "noHit" | "wrongBall" | "noRail" | "timeout";

/**
 * Why a rack ended.
 * - `eight`: the winner potted the eight, legally, with their group cleared.
 * - `eightEarly`: the loser potted the eight before clearing their group.
 * - `eightFoul`: the loser potted the eight on a foul (a scratch on it, say).
 * - `forfeit`: the loser's side left the game.
 */
export type EndReason = "eight" | "eightEarly" | "eightFoul" | "forfeit";

/** One rack of 8-ball, as the rules see it: plain data, saved with the room. */
export interface Rack {
  balls: Balls;
  /** Whose shot it is. */
  turn: Side;
  /** The next shot is the break. */
  breaking: boolean;
  /** Which side has the solids; null while the table is open. */
  solids: Side | null;
  /**
   * The shooter may put the cue ball where they like before shooting: anywhere on the table, or
   * on the break, anywhere behind the head string.
   */
  ballInHand: boolean;
  /** Who won, once the rack is over. */
  winner: Side | null;
  /** Why it ended. */
  reason: EndReason | null;
  /** Shots taken so far (a timeout isn't a shot). */
  shots: number;
}

/** The rules' judgement of one shot (or of a shot clock running out). */
export interface Verdict {
  /** Who shot (or whose clock ran out). */
  side: Side;
  /** It was the break. */
  wasBreak: boolean;
  foul: Foul | null;
  /** The object balls that dropped and stay down, in the order they dropped (never the cue ball). */
  potted: number[];
  /** The eight dropped on the break and went back on its spot. */
  respotted: boolean;
  /** The group this shot gave the shooter (the first legal pot on an open table), or null. */
  assigned: Group | null;
  /** The shooter shoots again. */
  keepsTurn: boolean;
  /** The rack ended on this shot: who won and why. */
  winner: Side | null;
  reason: EndReason | null;
}
