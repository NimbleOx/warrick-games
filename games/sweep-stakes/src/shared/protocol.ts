import type { BasePlayer, BaseState, CpuLevel, LobbyMsg, LogEntry, RoomMsg } from "@warrick/kit/shared/protocol";
import type { ATTACKS, DENSITY } from "./constants";

export type { CpuLevel, LogEntry };

export type Phase = "lobby" | "playing" | "results";
/** How thick the mines are. */
export type Mines = keyof typeof DENSITY;
/** Who a full meter's trouble goes to: anyone still digging, or whoever has cleared the most. */
export type Aim = "random" | "leader";
export type AttackKind = (typeof ATTACKS)[number];

export interface Settings {
  mines: Mines;
  aim: Aim;
}

export const DEFAULT_SETTINGS: Settings = { mines: "normal", aim: "random" };

export const SETTING_CHOICES = {
  mines: ["light", "normal", "heavy"] as Mines[],
  aim: ["random", "leader"] as Aim[],
};

export interface PlayerState extends BasePlayer {
  /** Board slot in the current match, or -1. Slots keep for the whole match. */
  slot: number;
  /** Points in the current match, and what each finished round of it was worth. */
  score: number;
  rounds: number[];
  /** Matches won in this room. */
  wins: number;
}

/** One player's line in a round's standings. */
export interface Standing {
  id: string;
  name: string;
  color: string;
  cpu: boolean;
  /** 1 for the round's best: finishers in the order they finished, then the rest by cells cleared. */
  place: number;
  finished: boolean;
  /** Seconds they took to clear the board, if they did. */
  secs: number | null;
  cleared: number;
  safe: number;
  /** Mines hit, and trouble sent. */
  hits: number;
  sent: number;
  /** Points for this round, and their match total after it. */
  points: number;
  total: number;
}

export interface RoundResult {
  round: number;
  standings: Standing[];
}

export interface GameState extends BaseState<PlayerState, Settings> {
  phase: Phase;
  /** The round being played or just finished (1 to ROUNDS); 0 in the lobby. */
  round: number;
  /** Between rounds: when the next one starts. Null while a round is on, and outside a match. */
  nextAt: number | null;
  /** This match's finished rounds, oldest first. */
  results: RoundResult[];
  /** Who won the match, once it's over ("results"). Null for a tie at the top. */
  winnerId: string | null;
  /** The match began with one player on their own, against CPUs the game added. */
  solo: boolean;
}

// ------------------------------------------------------------------ the round

/**
 * One board as its owner sees it, one character per cell:
 * "0" to "8" open, with that many mines around it; "." covered; "f" covered and flagged;
 * "x" a mine they hit, now marked (it counts as a flag); "r" rubble: a cell that was open and
 * caved in, known to be safe, to dig again.
 */
export type Cells = string;

export const COVERED = ".";
export const FLAG = "f";
export const BOOM = "x";
export const RUBBLE = "r";

/** Fog over part of a board: cells x to x+w-1, y to y+h-1, until the server's clock reaches `until`. */
export interface Fog {
  x: number;
  y: number;
  w: number;
  h: number;
  until: number;
  /** The slot that sent it. */
  from: number;
}

/** What everyone may know about a board: how far along it is, never which cells. */
export interface SeatPub {
  /** Safe cells open now (the opening included). */
  cl: number;
  /** Flags down now (marked mines not counted). */
  fl: number;
  /** Mines hit. */
  hits: number;
  /** The meter's charge, in cells: 0 up to the round's `full`. */
  m: number;
  /** Frozen until this time (0: never frozen yet). */
  fz: number;
  /** Trouble sent. */
  sent: number;
  /** Finishing place once they've cleared the board (1 is first), otherwise 0. */
  place: number;
  /** How long they took to clear it, in ms from the go, otherwise 0. */
  at: number;
  /** They left the game mid-round. */
  gone: boolean;
}

export interface RoundSnap {
  round: number;
  w: number;
  h: number;
  /** Mines on the board, and so the safe cells to clear. */
  mines: number;
  safe: number;
  /** Cells cleared to fill the meter. */
  full: number;
  /** When the boards unlock, when the round ends if nobody finishes, and once someone has, when it ends. */
  goAt: number;
  capAt: number;
  endAt: number | null;
  /** The board everyone starts from: all covered but the opening. */
  open: Cells;
  /** Player id by slot. */
  who: (string | null)[];
  seats: (SeatPub | null)[];
  over: boolean;
  /** Once the round is over: where the mines were. Null before. */
  reveal: number[] | null;
}

/** What happened in a round since the last frame, for everyone. No cell positions until the round is over. */
export type Op =
  /** A board's progress: cells cleared, flags down, the meter. */
  | { k: "p"; s: number; cl: number; fl: number; m: number }
  /** A board hit a mine (its `hits`th) and is frozen until `until`. */
  | { k: "fz"; s: number; until: number; hits: number }
  /** A full meter sent trouble. `n` is how much `from` has sent in all. */
  | { k: "atk"; from: number; to: number; kind: AttackKind; n: number }
  /** A player cleared their board, in `at` ms from the go. */
  | { k: "fin"; s: number; place: number; at: number }
  /** The first finisher started the countdown: the round ends at `at`. */
  | { k: "end"; at: number }
  /** A player left mid-round. */
  | { k: "out"; s: number }
  /** The round is over: here are the mines. The state with its standings follows. */
  | { k: "over"; reveal: number[] };

export interface Frame {
  t: "f";
  /** The round it belongs to. */
  r: number;
  o: Op[];
}

/** The player's own board in full: after a hello, and whenever the server puts their browser right. */
export interface BoardMsg {
  t: "board";
  r: number;
  cells: Cells;
  fogs: Fog[];
}

/**
 * The answer to one `open` or `chord`, to the player who sent it: always exactly one, even when
 * nothing came of it (frozen, too early, not a legal move).
 */
export interface DeltaMsg {
  t: "d";
  r: number;
  /** The cell the open or chord was on, so the browser can stop showing it as pending. */
  a: number;
  /** Cells that opened, as pairs: cell, number, cell, number… */
  o: number[];
  /** Mines hit: now marked. The freeze itself comes in the frame's "fz". */
  x: number[];
}

/** Trouble landed on this player's board. Only they are told where. */
export interface HitMsg {
  t: "hit";
  r: number;
  kind: AttackKind;
  /** The slot that sent it. */
  from: number;
  /** "fog": where and until when. */
  fog?: Fog;
  /** "cave": the cells that are rubble now. "magpie": the cells whose flags were taken. */
  cells?: number[];
}

export type ClientMsg =
  | LobbyMsg
  /** Open covered cell (or dig rubble) `c` in round `r`. */
  | { t: "open"; r: number; c: number }
  /** Open the cells around the open number `c`, when its flags and marked mines add up to it. */
  | { t: "chord"; r: number; c: number }
  /** Put a flag on covered cell `c`, or take it off. Not answered unless it's refused (then a "board" follows). */
  | { t: "flag"; r: number; c: number; on: boolean };

export type ServerMsg =
  | Exclude<RoomMsg<GameState>, { t: "welcome" }>
  /** The player's own board, if they have one, follows in a "board". */
  | { t: "welcome"; you: string; state: GameState; log: LogEntry[]; snap: RoundSnap | null; now: number }
  /** A round begins. */
  | { t: "snap"; snap: RoundSnap; now: number }
  | Frame
  | BoardMsg
  | DeltaMsg
  | HitMsg;
