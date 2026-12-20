import type { BasePlayer, BaseState, LobbyMsg, LogEntry, RoomMsg } from "@warrick/kit/shared/protocol";
import type { CpuLevel } from "./ai";
import { QUARTER, SEATS } from "./constants";
import { POS_SCALE, type Ball, type Seat, type WorldSnapshot } from "./sim";

export type { CpuLevel, LogEntry };

export type Phase = "lobby" | "countdown" | "playing" | "roundover" | "gameover";

export interface Settings {
  /** Rounds to win the match. */
  target: number;
  /** The most balls the clock puts in play (a fallen keep adds one more each). */
  balls: number;
}

export const DEFAULT_SETTINGS: Settings = {
  target: 3,
  balls: 3,
};

export const SETTING_CHOICES = {
  target: [1, 2, 3, 5, 7],
  balls: [1, 2, 3, 4],
};

/** A keep in every corner at most. */
export const MAX_KEEPS = SEATS;

export interface PlayerState extends BasePlayer {
  /** When a human's last connection dropped (null while connected). */
  awaySince: number | null;
  /** Rounds won. */
  score: number;
  /** Rivals' bricks broken by balls off this player's paddle. */
  bricks: number;
  /** Rivals' keeps brought down by balls off this player's paddle. */
  razed: number;
}

export interface Timer {
  at: number;
  kind: "countdown" | "roundover";
}

/** What's fixed for a round: who has which corner (null: nobody). */
export interface RoundSetup {
  seats: (string | null)[];
}

/** How a round ended: one keep left, the bell (most bricks left wins), or nobody ahead at the bell. */
export type RoundEnd = "last" | "time" | "draw";

export interface GameState extends BaseState<PlayerState, Settings> {
  phase: Phase;
  round: number;
  /** The match's players in the order they were dealt, which the corners rotate through round by round. */
  order: string[];
  setup: RoundSetup | null;
  roundWinnerId: string | null;
  roundEnd: RoundEnd | null;
  phaseDeadline: number | null;
  timer: Timer | null;
}

/** The corners used by `n` players: opposite corners for two, so neither has a neighbour. */
export function cornersFor(n: number): number[] {
  return n <= 2 ? [0, 2].slice(0, n) : [0, 1, 2, 3].slice(0, n);
}

// ---------------------------------------------------------------- the world on the wire

/** A seat: 0 if its keep isn't standing, or [angle, target, catch held, catch cooldown, bricks]. */
export type PackedSeat = 0 | number[];
/** A ball: [id, x·16, y·16, heading, speed, wait, held by, held for, last touched by, hot]. */
export type PackedBall = number[];

export interface PackedWorld {
  /** Server tick. */
  n: number;
  /** The next ball's id. */
  i: number;
  /** Keeps fallen so far. */
  x: number;
  p: PackedSeat[];
  b: PackedBall[];
}

export function packWorld(w: WorldSnapshot): PackedWorld {
  return {
    n: w.tick,
    i: w.nextId,
    x: w.falls,
    p: w.seats.map((s) => (s.alive ? [s.a, s.tgt, s.catch ? 1 : 0, s.cool, s.bricks] : 0)),
    b: w.balls.map((b) => [
      b.id,
      Math.round(b.x * POS_SCALE),
      Math.round(b.y * POS_SCALE),
      b.h,
      b.s,
      b.wait,
      b.held,
      b.hold,
      b.o,
      b.hot ? 1 : 0,
    ]),
  };
}

export function unpackWorld(p: PackedWorld): WorldSnapshot {
  return {
    tick: p.n,
    nextId: p.i,
    falls: p.x,
    seats: p.p.map((s): Seat =>
      s === 0
        ? { alive: false, a: QUARTER / 2, tgt: QUARTER / 2, catch: false, cool: 0, bricks: 0 }
        : { alive: true, a: s[0], tgt: s[1], catch: s[2] === 1, cool: s[3], bricks: s[4] },
    ),
    balls: p.b.map((b): Ball => ({
      id: b[0],
      x: b[1] / POS_SCALE,
      y: b[2] / POS_SCALE,
      h: b[3],
      s: b[4],
      wait: b[5],
      held: b[6],
      hold: b[7],
      o: b[8],
      hot: b[9] === 1,
    })),
  };
}

/** The whole world, every tick: it's small, and a browser that has the latest one needs nothing older. */
export type Frame = { t: "f" } & PackedWorld;

export type ClientMsg =
  | LobbyMsg
  /** Where the paddle should go (`a`, in steps along its arc), and whether catch is held (`c`). */
  | { t: "in"; a: number; c?: 1 };

export type ServerMsg =
  | Exclude<RoomMsg<GameState>, { t: "welcome" }>
  | { t: "welcome"; you: string; state: GameState; world: PackedWorld | null; log: LogEntry[]; now: number }
  /** A fresh round's starting world (also sent when a round restarts or resumes). */
  | { t: "round"; world: PackedWorld }
  | Frame;

/** Final standings order. */
export function rankPlayers(a: PlayerState, b: PlayerState): number {
  return b.score - a.score || b.razed - a.razed || b.bricks - a.bricks;
}
