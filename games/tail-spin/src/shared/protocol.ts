import type { BasePlayer, BaseState, CpuLevel, LobbyMsg, LogEntry, RoomMsg } from "@warrick/kit/shared/protocol";
import { SPEEDS, type Speed } from "./constants";
import { arenaSize, layoutWalls } from "./layouts";
import type { Dir, Frame, SimConfig, Snapshot } from "./sim";

export type { CpuLevel, LogEntry } from "@warrick/kit/shared/protocol";

export type Phase = "lobby" | "countdown" | "playing" | "roundover" | "gameover";

export interface Settings {
  rounds: number;
  /** How long a round lasts. */
  minutes: number;
  speed: Speed;
  pickups: boolean;
  /** CPU snakes join at the start until there are this many snakes; 0 = off. */
  fill: number;
  /** How good those CPUs are. */
  cpuLevel: CpuLevel;
}

export const DEFAULT_SETTINGS: Settings = {
  rounds: 3,
  minutes: 2,
  speed: "classic",
  pickups: true,
  fill: 4,
  cpuLevel: "normal",
};

export const SETTING_CHOICES = {
  rounds: [1, 3, 5],
  minutes: [1, 2, 3],
  speed: ["chill", "classic", "quick"] as Speed[],
  pickups: [true, false],
  fill: [0, 2, 4, 6, 8],
  cpuLevel: ["easy", "normal", "hard"] as CpuLevel[],
};

/** One player on their own always gets rivals: this many snakes, if the fill setting is lower. */
export const SOLO_SNAKES = 4;

/** The arena for a round: its size goes by how many snakes there are, and `layout` picks its hedges. */
export function simConfig(s: Settings, snakes: number, layout: number): SimConfig {
  const { w, h } = arenaSize(snakes);
  const tps = SPEEDS[s.speed];
  return { w, h, walls: layoutWalls(layout, w, h), layout, tps, roundTicks: s.minutes * 60 * tps, pickups: s.pickups };
}

export interface PlayerState extends BasePlayer {
  /** Points over the match. */
  score: number;
  /** Rounds won outright. */
  wins: number;
  /** The longest this player's snake has been in the match. */
  best: number;
  /** A CPU that `start` added to fill the field. It leaves when the match goes back to the lobby. */
  filler: boolean;
}

/** How one snake did in a round. */
export interface RoundRow {
  id: string;
  /** Its length when time ran out (0 if it was down). */
  length: number;
  /** The longest it was in the round. */
  best: number;
  /** 1 for the longest. Snakes level on length and best share a place. */
  place: number;
  points: number;
}

export interface RoundResult {
  round: number;
  /** In placing order. */
  rows: RoundRow[];
}

export interface Timer {
  at: number;
  kind: "countdown" | "roundover";
}

export interface GameState extends BaseState<PlayerState, Settings> {
  phase: Phase;
  round: number;
  /** The arena layout of round 1; each round after takes the next one. */
  firstLayout: number;
  /** One player against the CPUs that filled the field. */
  solo: boolean;
  /** The round just played, while its results are up (and under the game over). */
  result: RoundResult | null;
  phaseDeadline: number | null;
  timer: Timer | null;
}

export type ClientMsg = LobbyMsg | { t: "turn"; dir: Dir } | { t: "sprint"; on: boolean };

export type ServerMsg =
  | Exclude<RoomMsg<GameState>, { t: "welcome" }>
  | { t: "welcome"; you: string; state: GameState; snap: Snapshot | null; log: LogEntry[]; now: number }
  /** The whole arena: a round's start, or where it picks back up. It replaces whatever the client had. */
  | { t: "snap"; snap: Snapshot }
  /** One tick of the round. */
  | { t: "frame"; f: Frame };

/**
 * A round's placings. Longest snake first; level on length, the one that was longer during the
 * round; level on both, they share the place. Among n snakes a place is worth n minus it, and a
 * snake alone in first gets one more: 4, 2, 1, 0 for four.
 */
export function placeRound(round: number, snakes: { id: string; length: number; best: number }[]): RoundResult {
  const sorted = [...snakes].sort((a, b) => b.length - a.length || b.best - a.best);
  const n = sorted.length;
  const rows: RoundRow[] = [];
  sorted.forEach((s, k) => {
    const prev = rows[k - 1];
    const place = prev && prev.length === s.length && prev.best === s.best ? prev.place : k + 1;
    rows.push({ id: s.id, length: s.length, best: s.best, place, points: n - place });
  });
  if (n > 1 && rows[1].place !== 1) rows[0].points++;
  return { round, rows };
}

/** Final standings order: points, then rounds won, then the longest snake. */
export function rankPlayers(a: PlayerState, b: PlayerState): number {
  return b.score - a.score || b.wins - a.wins || b.best - a.best;
}
