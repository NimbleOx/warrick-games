// What the room keeps and what goes over the wire. The hole being played (balls, movers) lives in
// the room's memory and reaches the screen as a frame: on the welcome, then every room tick while
// anything moves.
import type { BasePlayer, BaseState, CpuLevel, LobbyMsg, LogEntry, RoomMsg } from "@warrick/kit/shared/protocol";
import type { Checkpoint, Frame } from "./frame";

export type { CpuLevel, LogEntry };

// ---------------------------------------------------------------- settings

export interface Settings {
  /** Holes in a match: the whole course, or 3 for a quick game. */
  holes: number;
  /** Balls knock each other (off: they pass through). */
  bump: boolean;
}

export const DEFAULT_SETTINGS: Settings = { holes: 9, bump: true };

export const SETTING_CHOICES = {
  holes: [9, 3],
  bump: [true, false],
} as const satisfies Record<keyof Settings, readonly unknown[]>;

// ---------------------------------------------------------------- state

/** lobby → (playing → scorecard) per hole → results. A hole's countdown is part of `playing`. */
export type Phase = "lobby" | "playing" | "scorecard" | "results";

export interface PlayerState extends BasePlayer {
  /** Their ball's slot in this match (0 up), or −1: watching, or no match on. */
  slot: number;
  /** Matches won in this room. */
  wins: number;
  /** A CPU golfer the game added for a solo match. It goes when the match is over and done with. */
  auto: boolean;
}

/** Why a golfer's hole ended. Only `holed` scores the strokes taken; the rest score the penalty. */
export type EndReason = "holed" | "strokes" | "time" | "away";

/** One golfer's finished hole. */
export interface HoleScore {
  /** What goes on the card: the strokes taken if holed, else the stroke limit plus the penalty. */
  score: number;
  /** Strokes actually taken (putts and penalty strokes), whatever the hole scored. */
  strokes: number;
  why: EndReason;
  /** Ticks from the hole opening to holing out; the whole time limit if it ended any other way. */
  ticks: number;
}

/** A golfer's row in the standings, during the match and in its results. */
export interface CardRow {
  id: string;
  name: string;
  color: string;
  cpu: CpuLevel | null;
  auto: boolean;
  /** One per hole finished, in the match's hole order. */
  holes: HoleScore[];
  /** Strokes on the card so far, and that against the pars of the holes played. */
  total: number;
  toPar: number;
  /** Ticks used so far: what splits equal strokes. */
  ticks: number;
  /** 1 is first; equal strokes and equal time share a place. */
  place: number;
}

export interface MatchResult {
  match: number;
  /** The holes played (indexes into the course) and their pars, in order. */
  holes: number[];
  pars: number[];
  /** Best first. */
  rows: CardRow[];
  /** Null: a shared first place. */
  winnerId: string | null;
  /** One player against the golfers the game added. */
  solo: boolean;
}

export interface Timer {
  /** `next`: the scorecard's pause is over (the next hole, or the results). */
  kind: "next";
  at: number;
}

export interface GameState extends BaseState<PlayerState, Settings> {
  phase: Phase;
  /** Matches started in this room. */
  match: number;
  /** The course's id. */
  course: string;
  /** This match's holes: indexes into the course, in the order they're played. */
  holes: number[];
  /** Which of `holes` is on (or was last played). */
  holeNo: number;
  /** Counts every world the room makes: each hole's start, and each recovery. Frames carry it. */
  run: number;
  /** The room's time at the world's tick 0 (null: no hole on). */
  startAt: number | null;
  /** Each golfer's finished holes, by player id, in the match's hole order. */
  card: Record<string, HoleScore[]>;
  /** The world as it was at most 2 s ago, so a hole lost to a restart can go on. Null between holes. */
  saved: Checkpoint | null;
  /** Everyone still playing is away: the room's time when the hole ends for them (else null). */
  awayAt: number | null;
  /** In `scorecard`: the room's time when the next hole starts (or the results show). */
  phaseDeadline: number | null;
  timer: Timer | null;
  results: MatchResult | null;
}

// ---------------------------------------------------------------- messages

export type ClientMsg =
  | LobbyMsg
  /** At tick `k` I putted: angle `a` (radians), power `p` (0–1). `n` counts my putts this hole, from 1. */
  | { t: "putt"; k: number; a: number; p: number; n: number };

/** A frame as the room sends it: the sim's frame, and which world it's of (`GameState.run`). */
export type FrameMsg = Frame & { r: number };

export type ServerMsg =
  | Exclude<RoomMsg<GameState>, { t: "welcome" }>
  | { t: "welcome"; you: string; state: GameState; log: LogEntry[]; now: number; snap: FrameMsg | null }
  | FrameMsg
  /** Putt `n` wasn't played, and why, in words the HUD can show. */
  | { t: "no"; n: number; why: string };
