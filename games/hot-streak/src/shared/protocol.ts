import type { BasePlayer, BaseState, LobbyMsg, LogEntry, RoomMsg } from "@warrick/kit/shared/protocol";

export type Phase = "lobby" | "playing" | "gameover";
export type { CpuLevel } from "@warrick/kit/shared/protocol";
export type { LogEntry };

export interface Settings {
  /** The score that starts the final round. */
  target: number;
  /** A player with no points yet can't bank less than this in a turn (0: off). */
  opening: number;
  /** Seconds for each decision of a turn. 0 = no limit. */
  turnSeconds: number;
}

export const DEFAULT_SETTINGS: Settings = {
  target: 5000,
  opening: 0,
  turnSeconds: 30,
};

export const SETTING_CHOICES = {
  target: [5000, 10000],
  opening: [0, 500],
  turnSeconds: [0, 15, 30, 45],
};

export interface PlayerState extends BasePlayer {
  /** Points banked. */
  score: number;
  /** Left mid-game: the score stands and the seat is skipped. */
  out: boolean;
  /** Final place, 1 for the winner. Set when the game ends. */
  place: number | null;
  /** The turn (`Turn.n`) in which this score was reached. Between equal scores the earlier one ranks higher. */
  scoredAt: number;
  /** How this player's last turn ended, for their seat. Null until they've had one. */
  last: { kind: "bank" | "bust"; points: number } | null;
  // Stats for the results table.
  turns: number;
  busts: number;
  /** Most points banked in one turn. */
  best: number;
  /** Times all six dice scored and came back. */
  streaks: number;
}

/** Dice set aside together from one roll, and what they scored. */
export interface Kept {
  dice: number[];
  points: number;
}

/**
 * - `ready`: the player holds every die that isn't set aside and hasn't thrown yet (the start of a turn).
 * - `rolled`: a roll is on the table: choose what to set aside, then bank or roll the rest.
 * - `bust`: the roll scored nothing. Shown for a moment, then the next turn starts.
 * - `banked`: the turn's points went on the score. Shown for a moment, then the next turn starts.
 */
export type Stage = "ready" | "rolled" | "bust" | "banked";

/**
 * The turn in progress. All of it is public: everyone watches the roll, the dice being chosen
 * and the points at risk as they happen.
 */
export interface Turn {
  /** Whose turn it is. */
  id: string;
  /** This turn's number in the game, from 1. */
  n: number;
  stage: Stage;
  /** The latest roll, in the order thrown (never sorted: `pick` holds indices into it). Empty when `ready`. */
  roll: number[];
  /** Rolls made this turn. Goes up by one with each throw, so a client knows a new roll from a resend. */
  rollN: number;
  /** Server time of the latest roll: the tumble animation runs ROLL_MS from here. */
  rollAt: number;
  /** Indices into `roll` the player has selected and not yet set aside, shown live to everyone. */
  pick: number[];
  /** What's set aside since all six dice were last in hand, oldest first. */
  kept: Kept[];
  /**
   * Points at risk: everything set aside this turn. After a bust it's what was lost; after a
   * bank it's what was banked.
   */
  points: number;
  /** Times this turn that all six dice scored and came back. */
  streaks: number;
  /** The game is playing this turn out for a player who ran out of time or is away. */
  auto: boolean;
}

export interface Timer {
  at: number;
  /**
   * `turn`: the human's clock. `cpu`: a CPU's (or the game's, for an `auto` turn) next step.
   * `pause`: a bust or a bank is on show before the next turn.
   */
  kind: "turn" | "cpu" | "pause";
}

export interface GameState extends BaseState<PlayerState, Settings> {
  phase: Phase;
  /** Seats, clockwise. Fixed when the game starts. */
  order: string[];
  turn: Turn | null;
  /** Who reached the target and started the final round (null: not yet). Everyone else gets one more turn. */
  finalBy: string | null;
  /** In the final round, the seats still to take their last turn, in order. */
  finalLeft: string[];
  /** The turn's clock (null: no limit). */
  clockEnd?: number | null;
  /** When the turn ends by itself, as players see it: the clock, or sooner while its player is away. */
  turnDeadline: number | null;
  /** This turn's top-up is used (see the kit's turn clock). */
  clockTopUp?: boolean;
  timer: Timer | null;
  winnerId: string | null;
}

/**
 * The room's `live` slot: what must never reach a client. The dice generator's state is here
 * (whoever knows it knows the next roll), and so is what a CPU has decided but not yet done.
 * It isn't saved: after a restart the game seeds a new generator and the CPU decides again.
 */
export interface Live {
  /** mulberry32 state, stepped with the kit's `rngStep` for every die. */
  rng: number;
  /** A CPU's (or an auto turn's) pick is on show; this is what it does next. */
  plan: { turn: number; rollN: number; then: "roll" | "bank" } | null;
}

/**
 * Which throw a move is about: the `Turn.n` and `Turn.rollN` its sender was looking at. `pick`
 * is indices into that throw, so a move that arrives after the dice have changed (a retry after
 * a stall, a second tab that hasn't heard yet) must not be applied to the new ones: the room
 * drops it without a word, and the state the sender gets next puts them right.
 */
export interface Stamp {
  n: number;
  rollN: number;
}

export type ClientMsg =
  | LobbyMsg
  /** Show a selection to the table without setting it aside. Any indices into the roll. */
  | ({ t: "pick"; pick: number[] } & Stamp)
  /** Set `pick` aside and roll the rest. With the stage `ready`, `pick` is empty: the turn's first throw. */
  | ({ t: "roll"; pick: number[] } & Stamp)
  /** Set `pick` aside and bank the turn's points. */
  | ({ t: "bank"; pick: number[] } & Stamp);

export type ServerMsg = RoomMsg<GameState>;

/**
 * Standings order: players who stayed before players who left, then the higher score; between
 * equal scores, whoever got there first (to win you have to beat the leader, not match them).
 */
export function rankPlayers(a: PlayerState, b: PlayerState): number {
  return Number(a.out) - Number(b.out) || b.score - a.score || a.scoredAt - b.scoredAt;
}
