import type { BasePlayer, BaseState, LobbyMsg, LogEntry, RoomMsg } from "@warrick/kit/shared/protocol";
import type { Count, SimEvent } from "./types";

export type { LogEntry };

// ---------------------------------------------------------------------------------------------
// The room's state: what's saved, and sent to everyone when it changes. The world itself (it
// changes 60 times a second) is in memory only, and goes out in frames.

/**
 * - `lobby`: players gather; the host picks which level to start on (any the room has reached).
 * - `playing`: a level is on. Each start of one is a run (`run` counts them).
 * - `cleared`: everyone is home. Stars and times show until `phaseDeadline`, then the next level
 *   starts (the host can go sooner, or play it again).
 * - `results`: the last level is cleared: the room's stars for every level.
 */
export type Phase = "lobby" | "playing" | "cleared" | "results";

/** Nothing to choose yet; the kit's lobby wants the type. */
export type Settings = Record<string, never>;
export const DEFAULT_SETTINGS: Settings = {};
export const SETTING_CHOICES = {};

export interface PlayerState extends BasePlayer {
  /**
   * Their character in this run, or −1: watching, or sat out because they dropped out for too
   * long (they play again from the next run). On their own, a player has slots 0 and 1, and this
   * is 0.
   */
  slot: number;
  /** When they dropped out mid-level (the room's clock), or null. At `AWAY_MS` past it the level restarts without them. */
  awaySince: number | null;
}

/** The room's best time on one level with one number of characters. */
export interface Best {
  /** Play ticks. */
  ticks: number;
  stars: number;
  /** Who was playing. */
  names: string[];
}

/** A level just cleared. */
export interface Cleared {
  /** Index into `LEVELS`. */
  level: number;
  count: Count;
  solo: boolean;
  /** Play ticks, and the stars they earn. */
  ticks: number;
  stars: number;
  /** The room's best before this, or null if there wasn't one. `ticks < before` (or null) is a new best. */
  before: number | null;
}

/** Why a run started, besides the host starting it or the next level coming up: the screen says so. */
export interface Why {
  /**
   * `joined` and `left`: someone came or went. `away`: someone dropped out too long. `back`: they
   * returned. `deploy`: the room restarted. `restart`: someone started the level again. `picked`:
   * the host picked this level from the level list.
   */
  kind: "joined" | "left" | "away" | "back" | "deploy" | "restart" | "picked";
  /** Who (their name), where it's about someone. */
  name: string;
}

export interface GameState extends BaseState<PlayerState, Settings> {
  phase: Phase;
  /** The level on, just cleared, or picked to start on: an index into `LEVELS`. */
  level: number;
  /** The furthest level the room may play (an index into `LEVELS`): every level up to it is in the level list. */
  reached: number;
  /** Best times, by `bestKey(level id, count, solo)`. They survive deploys, like `reached`. */
  best: Record<string, Best>;
  /** Counts every start of a level in this room. Frames and inputs carry it, so stale ones are told apart. */
  run: number;
  /** Characters in this run. */
  count: Count;
  /** One player with two characters. */
  solo: boolean;
  /** Player ids by slot, for this run (solo: the one player, twice). */
  seats: string[];
  /** The room's clock at this run's tick 0 (null: no level on). */
  startAt: number | null;
  /** Why this run started; null when the host started it from the lobby or the results, or the next level came up. */
  why: Why | null;
  cleared: Cleared | null;
  /** In `cleared`: when the next level starts by itself. */
  phaseDeadline: number | null;
}

/** The key a best time is kept under. A solo run's times are their own. */
export const bestKey = (levelId: string, count: number, solo: boolean): string => `${levelId}:${solo ? "solo" : count}`;

// ---------------------------------------------------------------------------------------------
// Messages.

export type ClientMsg =
  | LobbyMsg
  /**
   * From tick `k` of run `run` on, my input is `b`: the sim's input bits, one number per
   * character I play (one; two when I'm on my own, slots 0 and 1).
   */
  | { t: "in"; run: number; k: number; b: number[] }
  /** "Over here!": a ping on my character (`slot`: which of mine, on my own). */
  | { t: "here"; slot?: number }
  /** Start this level again. Anyone playing can. */
  | { t: "restart" }
  /** Play level `i` (an index into `LEVELS`, at most `reached`). The host, in the lobby, mid-level or after one. */
  | { t: "level"; i: number }
  /** In `cleared`: on to the next level now. The host. */
  | { t: "next" };

/** A run as someone who has just arrived needs it: which level, for how many, and the world now. */
export interface Snapshot {
  run: number;
  /** Index into `LEVELS`. */
  level: number;
  count: Count;
  /** The world's tick, and its packed state (`packState` in sim.ts). */
  k: number;
  s: number[];
  /** The input bits each character holds, by slot. */
  b: number[];
}

/** The world after a room tick. */
export interface Frame {
  t: "f";
  run: number;
  k: number;
  s: number[];
  /** The input bits each character held on the last step, by slot. */
  b: number[];
  /** What happened since the last frame (the sim's events). */
  e: SimEvent[];
}

export type ServerMsg =
  | Exclude<RoomMsg<GameState>, { t: "welcome" }>
  /** `snap`: the run on now, or null when no level is being played. */
  | { t: "welcome"; you: string; state: GameState; log: LogEntry[]; now: number; snap: Snapshot | null }
  /** A run began. It carries the state as it is with that run on (see the kit's `Room.flush`). */
  | { t: "run"; snap: Snapshot; state: GameState; now: number }
  | Frame
  /** Someone pinged: draw it on the character in `slot`. */
  | { t: "here"; slot: number; id: string };
