import type { BasePlayer, BaseState, LobbyMsg, LogEntry, RoomMsg } from "@warrick/kit/shared/protocol";
import type { Board, Fleet } from "./rules";

export type Phase = "lobby" | "placing" | "playing" | "gameover";
export type { CpuLevel } from "@warrick/kit/shared/protocol";
export type { LogEntry };

export interface Settings {
  /** A hit earns another shot. Doesn't apply in a salvo game. */
  hitAgain: boolean;
  /** Each turn is one shot per ship the shooter still has afloat. */
  salvo: boolean;
  /** Seconds a shot; 0 = no limit. */
  turnSeconds: number;
}

export const DEFAULT_SETTINGS: Settings = { hitAgain: false, salvo: false, turnSeconds: 30 };

export const SETTING_CHOICES = {
  hitAgain: [false, true],
  salvo: [false, true],
  turnSeconds: [0, 15, 30, 60],
};

export const MAX_SEATS = 2;

/** CPU thinking time a shot, so everyone can follow. */
export const CPU_MS = 900;
/** A player who isn't connected has this long before the game fires for them. */
export const AWAY_MS = 8000;
/** Time to place a fleet, when the game has a turn timer. Then whoever isn't ready goes in as they are. */
export const PLACE_MS = 90_000;
/** In placement, a player who isn't connected and isn't ready has this long before they go in as they are. */
export const PLACE_AWAY_MS = 20_000;
/** The CPU a player on their own in the lobby plays. */
export const SOLO_CPU = "normal";

/** Why a player stopped playing before the end. */
export type OutReason = "left";

export interface PlayerState extends BasePlayer {
  /** 0 or 1; −1 when not playing. */
  seat: number;
  /** Their fleet is locked in. */
  ready: boolean;
  out: OutReason | null;
  /** While placing, not ready and not connected: when their fleet goes in as it is (null otherwise). */
  placeAwayAt: number | null;
}

/** The last shot, for the client to animate it and tell a new one from one it has seen. */
export interface LastShot {
  /** Shots fired this game, this one included. */
  n: number;
  /** The seat that fired. It landed on the other seat's grid. */
  seat: number;
  cell: number;
  hit: boolean;
  /** The ship it sank (an index into SHIPS), or null. */
  sunk: number | null;
  /** The game fired it: the clock ran out, or the player was away. */
  auto: boolean;
}

/** How the game ended. */
export type Ending = "sunk" | OutReason;

export interface Timer {
  at: number;
  kind: "place" | "turn" | "cpu";
}

/**
 * The room's state. Every socket gets all of it (players and watchers alike), so it holds only
 * what's public: the shots, the ships sunk, whose turn it is. Nobody's fleet is in here until the
 * game is over (`reveal`).
 */
export interface GameState extends BaseState<PlayerState, Settings> {
  phase: Phase;
  /** Games started in this room, so the client knows a new one from the last. */
  game: number;
  /** Player ids by seat. Empty in the lobby. */
  seats: string[];
  /** By seat: the shots fired at that seat's grid, and the ships sunk on it. */
  boards: Board[];
  turnPlayerId: string | null;
  /** Shots the turn started with (more than 1 only in a salvo game). */
  turnShots: number;
  /** Shots left in this turn, the next one included. */
  shotsLeft: number;
  /** When the next shot is fired by the game (the kit's turn clock): the clock, or sooner while the player is away. */
  turnDeadline: number | null;
  /** When the shot's clock runs out (null: no limit). */
  clockEnd?: number | null;
  /** This shot's top-up, for someone back with almost no time left, has been used. */
  clockTopUp?: boolean;
  /** In placement: when everyone goes in as they are (null: no limit). */
  placeDeadline: number | null;
  timer: Timer | null;
  last: LastShot | null;
  winners: string[];
  ending: Ending | null;
  /** Both fleets, by seat, once the game is over. Null before. */
  reveal: Fleet[] | null;
  /** Who fired first in the last game: the other one does in the next. */
  firstId: string | null;
}

/**
 * The fleets, by player id. This is the game's hidden information: it lives in the room's `live`
 * slot and its own storage key, never in `GameState`, and each player is only ever sent their own.
 */
export interface Fleets {
  game: number;
  fleets: Record<string, Fleet>;
}

export type ClientMsg =
  | LobbyMsg
  /** Move your ships. Only while placing and not ready; the whole fleet, legal. */
  | { t: "place"; fleet: Fleet }
  /** Lock your fleet in, or take that back while the other player isn't ready yet. */
  | { t: "ready"; ready: boolean }
  /** Fire at a cell of the other player's grid. */
  | { t: "fire"; cell: number };

export type ServerMsg =
  | RoomMsg<GameState>
  /** Your own fleet, as the server has it. Sent only to you: when it's dealt, and after every hello. */
  | { t: "fleet"; game: number; fleet: Fleet };

/** Seated players in seat order. */
export function seated(s: GameState): PlayerState[] {
  return s.seats.map((id) => s.players.find((p) => p.id === id)).filter((p): p is PlayerState => !!p);
}
