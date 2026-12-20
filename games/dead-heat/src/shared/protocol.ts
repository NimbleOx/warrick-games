/**
 * What the room and the screens say to each other, and the state they share. Ticks are the
 * round's clock: tick 0 is `startAt` on the server's clock, TICK_HZ a second.
 *
 * The loop, in short (see CLAUDE.md, "Over the network"):
 * - At each countdown the room sends `race` (a `RaceSnapshot`); a welcome mid-round carries one too.
 * - Each screen steps its own runner from the clock with its own button (a `Track` with `live`),
 *   and every SEND_MS sends a `run` message with the button since the last one.
 * - The room replays each human's runner from those inputs, runs the CPUs, and every FRAME_MS sends
 *   a frame (`f`): every runner's state at the tick the room has run it to, the button since the
 *   last frame, and any pickup just settled.
 */

import type { BasePlayer, BaseState, LobbyMsg, LogEntry, RoomMsg } from "@warrick/kit/shared/protocol";
import { POINTS_PER_SECOND, TICK_HZ, WIN_POINTS } from "./constants";
import type { CourseOpts } from "./course";
import type { RunnerWire } from "./runner";

export type { CpuLevel, LogEntry } from "@warrick/kit/shared/protocol";

/**
 * lobby → countdown → running → roundover → (countdown → running → roundover)… → gameover. A round
 * the room lost (a restart) goes back to a countdown and is run again from the start.
 */
export type Phase = "lobby" | "countdown" | "running" | "roundover" | "gameover";

export interface Settings {
  /** Rounds in a match. */
  rounds: 3 | 5 | 7;
  /** Pickups hang over the course (and drop obstacles on the others). */
  pickups: boolean;
}

export const DEFAULT_SETTINGS: Settings = { rounds: 5, pickups: true };

export const SETTING_CHOICES = {
  rounds: [3, 5, 7] as Settings["rounds"][],
  pickups: [true, false],
};

/** The course options a match's settings give. */
export function courseOpts(s: Settings): CourseOpts {
  return { pickups: s.pickups };
}

/** The seed of a round's course: the match's seed mixed with the round number. */
export function roundSeed(matchSeed: number, round: number): number {
  return (matchSeed + Math.imul(round, 0x9e3779b1)) >>> 0;
}

/** Points for a round: one for each full second lasted, and WIN_POINTS for winning (or sharing) it. */
export function pointsFor(lastedTicks: number, won: boolean): number {
  return Math.floor(lastedTicks / TICK_HZ) * POINTS_PER_SECOND + (won ? WIN_POINTS : 0);
}

export interface PlayerState extends BasePlayer {
  /** Points this match. */
  score: number;
  /** Rounds won (or shared) this match. */
  wins: number;
  /**
   * The last round run (the one on now, once it's over), for the results: ticks lasted (to the
   * last crash if out, to the finish if not), or null if they didn't run it (joined mid-match,
   * watching).
   */
  lasted: number | null;
  /** Points that round gave (0 if they didn't run it). */
  gained: number;
  /** They won it, or shared the win. */
  won: boolean;
  /** Lives left at its end (0: out). */
  livesLeft: number;
}

export interface Timer {
  /** When it fires, server clock (ms). */
  at: number;
  /** countdown: the round starts (at `startAt`); roundover: the next countdown, or the match ends. */
  kind: "countdown" | "roundover";
}

export interface GameState extends BaseState<PlayerState, Settings> {
  phase: Phase;
  /** The round being run (or just run), from 1; 0 before the first. */
  round: number;
  /** Counts every start of a round (a round run again after a restart too), so stale inputs and frames can be told apart. */
  run: number;
  /** The match's seed; each round's course is `makeCourse(roundSeed(seed, round), courseOpts(settings))`. */
  seed: number;
  /** Tick 0 of the round on the server's clock (ms), set at the countdown; null in the lobby. */
  startAt: number | null;
  /** Who runs this round, in the order frames and snapshots list them. */
  runners: string[];
  /** Each runner's [score, wins] when the round began, so a round run again doesn't pay twice. */
  roundBase: Record<string, [score: number, wins: number]> | null;
  /** The last round's winners (one, or several for a dead heat; empty before the first ends). */
  winners: string[];
  /** The tick the last round ended on, or null while one is on (and before the first). */
  endTick: number | null;
  timer: Timer | null;
}

/** Final standings: most points, then most round wins. */
export function rankPlayers(a: PlayerState, b: PlayerState): number {
  return b.score - a.score || b.wins - a.wins;
}

// ---------------------------------------------------------------------------------------------
// The race on the wire.

/** A settled pickup: its index on the course, and who took it (empty: nobody did, nothing drops). */
export type Settled = [i: number, takers: string[]];

/**
 * The drops on a runner's course: every settled pickup with takers that this runner didn't take.
 * (A drop falls on everyone but its takers, whether they're running, out or done.)
 */
export function dropsFor(id: string, settled: readonly Settled[]): number[] {
  const out: number[] = [];
  for (const [i, takers] of settled) if (takers.length > 0 && !takers.includes(id)) out.push(i);
  return out.sort((a, b) => a - b);
}

/**
 * The round as the room has it: everything a screen needs to run it from here. Sent at every
 * countdown (`race`) and in a welcome mid-round. It carries its own course and runners: it can
 * arrive just before the state that goes with it.
 */
export interface RaceSnapshot {
  /** The run it belongs to (GameState.run). */
  run: number;
  /** The course: `makeCourse(seed, opts)`. */
  seed: number;
  opts: CourseOpts;
  /** Tick 0 on the server's clock, ms. */
  startAt: number;
  /** Who runs it, in order (as GameState.runners). */
  runners: string[];
  /** Each runner's state (`packRunner`) at the tick the room has run it to, in `runners` order. */
  states: RunnerWire[];
  /**
   * Each runner's button at its state's tick, as far as the room knows (1 down): what it runs on
   * with until it hears otherwise. In `runners` order.
   */
  held: (0 | 1)[];
  /** The pickups settled so far, in the order they were. */
  settled: Settled[];
}

/**
 * One runner in a frame, in `runners` order: its state at the tick the room has run it to (`s`,
 * `packRunner`; its tick is s[0]), and the button that took it there from the last frame's state:
 * the tick that state was at (`from`), the button at `from` (`b`, 1 down), and the ticks in
 * (from, s[0]) the button changed on (`tg`). Stepping the last frame's state with these gives `s`.
 * The first frame of a run starts from the snapshot's states.
 */
export interface FrameRunner {
  s: RunnerWire;
  from: number;
  b: 0 | 1;
  tg: number[];
}

/** Every FRAME_MS while a round is on. */
export interface Frame {
  t: "f";
  run: number;
  /** The round's clock as the room ran it this pass (CPUs are at it; humans as far as their inputs reach). */
  k: number;
  r: FrameRunner[];
  /** Pickups settled this pass (see `Settled`). Everyone it drops on adds it to their course now. */
  p?: Settled[];
  /** Set on the frame that ends the round (the state message with the results follows). */
  end?: 1;
}

/**
 * Your runner's inputs, every SEND_MS: the button at `from` (where the last message left off;
 * the round's tick 0, or your snapshot state's tick, for the first), the ticks in (from, upTo) it
 * changed on, and how far your screen has run (`upTo`: inputs are known for ticks before it). The
 * room takes them only for ticks it hasn't run yet. A message that can't go is covered by the
 * next one, which starts where the last one that went left off.
 */
export interface RunMsg {
  t: "run";
  run: number;
  from: number;
  held: 0 | 1;
  ev: number[];
  upTo: number;
}

export type ClientMsg = LobbyMsg | RunMsg;

export type ServerMsg =
  | Exclude<RoomMsg<GameState>, { t: "welcome" }>
  | { t: "welcome"; you: string; state: GameState; race: RaceSnapshot | null; log: LogEntry[]; now: number }
  /** A round is about to start (at the countdown), or the round as it is now. */
  | { t: "race"; race: RaceSnapshot }
  | Frame;
