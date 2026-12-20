import type { BasePlayer, BaseState, LobbyMsg, RoomMsg } from "@warrick/kit/shared/protocol";
import type { Balls, Point, Rack, Shot, Side, Verdict } from "./types";

export type { CpuLevel, LogEntry } from "@warrick/kit/shared/protocol";

/** lobby → playing (one rack) → gameover. "Play again" racks the balls again. */
export type Phase = "lobby" | "playing" | "gameover";

export type Mode = "1v1" | "2v2";

export interface Settings {
  /** One a side, or two a side with teammates taking shots in turn. */
  mode: Mode;
  /** The shot clock: seconds for each turn. */
  shotSeconds: number;
}

export const DEFAULT_SETTINGS: Settings = { mode: "1v1", shotSeconds: 30 };

export const SETTING_CHOICES = {
  mode: ["1v1", "2v2"] as Mode[],
  shotSeconds: [20, 30, 45, 60],
};

/** Seats in each mode. Everyone past them watches. */
export function seatsFor(mode: Mode): number {
  return mode === "2v2" ? 4 : 2;
}

export interface PlayerState extends BasePlayer {
  /** Which side they're on. In the lobby it's the side they'll play; a watcher's means nothing. */
  side: Side;
  /** Racks won in this room. */
  wins: number;
}

export interface Timer {
  at: number;
  /**
   * - `turn`: the shot clock (or the wait for a shooter who's away).
   * - `cpu`: a CPU is lining up its shot.
   * - `settle`: a shot is playing out on everyone's screen; the next turn starts when it fires.
   */
  kind: "turn" | "cpu" | "settle";
}

/**
 * The last shot (or shot clock that ran out), and what the rules made of it. Screens replay the
 * shot from `from` with the shared sim and must end on `state.rack.balls`.
 */
export interface LastShot {
  /** Counts every shot and timeout in the room: a screen replays each `n` once. */
  n: number;
  /** Who shot (the player's id). */
  by: string;
  /** The server's clock when it was struck. */
  at: number;
  /** The shot, or null: the shot clock ran out (nothing to replay). */
  shot: Shot | null;
  /** The balls as they lay when it was struck, the cue ball where the shooter put it. */
  from: Balls;
  /** How long it takes to play out, in sim ticks. */
  ticks: number;
  verdict: Verdict;
}

export interface GameState extends BaseState<PlayerState, Settings> {
  phase: Phase;
  /** The rack being played (or the one just finished, in `gameover`); null in the lobby. */
  rack: Rack | null;
  /** Each side's players, in the order they take its shots. */
  sides: [string[], string[]];
  /** For each side, the index in `sides[side]` of whoever takes its next shot. */
  upNext: [number, number];
  /** Whose shot it is, or null between racks. While `resolving`, whoever shoots once it settles. */
  shooterId: string | null;
  /** A shot is playing out on screens. Nobody may shoot and no clock runs until `settleAt`. */
  resolving: boolean;
  settleAt: number | null;
  last: LastShot | null;
  /** Counts shots and timeouts (it's the next `LastShot.n`). */
  shotCount: number;
  /** Who broke this rack. */
  breaker: Side;
  /** Racks played in this room. */
  rackNo: number;
  /**
   * The CPUs the room seated to fill empty seats at a start (not the ones the host added). They
   * make way for a watcher at the next start, and leave when the game goes back to the lobby.
   */
  fillIns?: string[];

  /** The shot clock, kept by the kit's turn clock (`@warrick/kit/worker/turns`). */
  clockEnd?: number | null;
  turnDeadline: number | null;
  clockTopUp?: boolean;
  timer: Timer | null;
}

/** Where a player is aiming, relayed to everyone else so they can watch the shot being lined up. */
export interface Aim {
  angle: number;
  power: number;
  /** Where they're holding the cue ball, with ball in hand. */
  cue?: Point;
}

export type ClientMsg =
  | LobbyMsg
  /** In the lobby: move me to the other side, if it has room. */
  | { t: "side"; side: Side }
  /** Sent while lining up (a few times a second at most). Not saved. */
  | { t: "aim"; aim: Aim }
  /** Shoot. `cue`: where the cue ball goes first, with ball in hand. */
  | { t: "shoot"; shot: Shot; cue?: Point };

export type ServerMsg =
  | RoomMsg<GameState>
  | { t: "aim"; id: string; aim: Aim }
  /** A shot and the state after it (`state.last` is the shot): it stands in for a state message. */
  | { t: "shot"; state: GameState; now: number };
