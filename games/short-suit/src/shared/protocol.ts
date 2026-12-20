import type { BasePlayer, BaseState, CpuLevel, LobbyMsg, LogEntry, RoomMsg } from "@warrick/kit/shared/protocol";
import type { PassDir } from "./rules";

export type Phase = "lobby" | "passing" | "playing" | "handEnd" | "gameover";
export type { CpuLevel, LogEntry, PassDir };

export interface Settings {
  /** The game ends once someone's score reaches this. */
  target: number;
  /** Seconds for a play (twice that for choosing a pass). 0 = no limit. */
  turnSeconds: number;
  /** The level of the CPUs the game seats by itself, in the seats nobody took. */
  cpuLevel: CpuLevel;
}

export const DEFAULT_SETTINGS: Settings = {
  target: 100,
  turnSeconds: 30,
  cpuLevel: "normal",
};

export const SETTING_CHOICES = {
  target: [50, 100],
  turnSeconds: [0, 15, 30, 45],
  cpuLevel: ["easy", "normal", "hard"],
};

/** A card on the table: who played it. Cards are numbers 0–51 (see rules.ts). */
export interface TrickPlay {
  by: string;
  card: number;
}

/** A finished trick. Everyone saw it, so it's public. */
export interface DoneTrick {
  /** In the order played; `plays[0]` led. */
  plays: TrickPlay[];
  winnerId: string;
  points: number;
}

export interface PlayerState extends BasePlayer {
  /** Game score: points taken over every finished hand. Low is good. */
  score: number;
  /** Points taken so far this hand, before any moon. */
  handPoints: number;
  /** Tricks taken this hand. */
  tricks: number;
  /** Cards left in this player's hand (public; the cards never are). */
  cards: number;
  /** Has handed over their three cards this hand (the passing phase). */
  passed: boolean;
  /** Has asked for the next hand (the handEnd phase). */
  ready: boolean;
  /** A CPU the game seated by itself (an empty seat, or a player who left). It goes when the game returns to the lobby. */
  auto: boolean;
  /** Finishing place, set at game over: 1 for the lowest score; equal scores share a place. */
  place: number | null;
}

/** One finished hand, for the score sheet. */
export interface HandResult {
  hand: number;
  passDir: PassDir;
  /** Points taken, by player id, before the moon. They add up to 26. */
  taken: Record<string, number>;
  /** Points scored, by player id: `taken`, unless someone shot the moon. */
  points: Record<string, number>;
  /** Who took all 26, if anyone. */
  moonId: string | null;
}

export interface Timer {
  at: number;
  kind: "turn" | "cpu" | "pass" | "trick" | "hand";
}

export interface GameState extends BaseState<PlayerState, Settings> {
  phase: Phase;
  /** The hand being played, from 1. 0 in the lobby. */
  hand: number;
  /** The four seats, clockwise. Fixed when the game starts. */
  order: string[];
  /** Which way this hand's three cards go. */
  passDir: PassDir;
  /** Whose play it is. Null while passing, while a full trick is on show, and between hands. */
  turnId: string | null;
  /** The trick on the table, in the order played. All four stay on show until the trick timer collects them. */
  trick: TrickPlay[];
  /** This hand's finished tricks, oldest first. */
  tricks: DoneTrick[];
  /** A heart has been played this hand, so hearts can be led. */
  heartsBroken: boolean;
  /** The play clock (null: no limit). */
  clockEnd?: number | null;
  /**
   * When the turn ends by itself, as players see it: the clock, or sooner while the player whose
   * turn it is isn't here (null: it doesn't). While passing, when the game passes for whoever hasn't.
   */
  turnDeadline: number | null;
  /** This turn's top-up is used (see the kit's turn clock). */
  clockTopUp?: boolean;
  /** Every finished hand of this game, oldest first. */
  results: HandResult[];
  timer: Timer | null;
  /** The lowest score at game over. Equal lowest scores share the win. */
  winnerIds: string[];
}

/**
 * The current hand's hidden information, by player id. It lives in the room's `live` slot and
 * its own storage key, never in `GameState`, and each player is only ever sent their own.
 */
export interface Hands {
  hand: number;
  /** Cards in hand. */
  cards: Record<string, number[]>;
  /** The three cards each player has chosen to pass, until they change hands. */
  passes: Record<string, number[]>;
  /** The three cards each player was passed this hand. */
  received: Record<string, number[]>;
}

export type ClientMsg =
  | LobbyMsg
  /** Hand over three cards. Final once sent. */
  | { t: "pass"; cards: number[] }
  | { t: "play"; card: number }
  /** Ready for the next hand. */
  | { t: "ready" };

export type ServerMsg =
  | RoomMsg<GameState>
  /**
   * Your own hand, sent only to you: after the deal, after the pass changes hands, after each
   * card you play, and after every hello.
   */
  | {
      t: "hand";
      hand: number;
      /** Your cards, sorted. */
      cards: number[];
      /** The three cards you've chosen to pass, while the others are still choosing; null otherwise. */
      pass: number[] | null;
      /** The three cards you were passed this hand, once they've changed hands; null before, and in a hold hand. */
      received: number[] | null;
    };

/** Final standings order: lowest score first. */
export function rankPlayers(a: PlayerState, b: PlayerState): number {
  return (a.place ?? 99) - (b.place ?? 99) || a.score - b.score;
}
