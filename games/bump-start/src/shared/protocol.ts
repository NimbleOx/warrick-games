import type { BasePlayer, BaseState, LobbyMsg, LogEntry, RoomMsg } from "@warrick/kit/shared/protocol";
import { TUNE, type Car } from "./sim";
import { dcos, dsin } from "@warrick/kit/shared/dmath";

export type { CpuLevel, LogEntry } from "@warrick/kit/shared/protocol";

/**
 * lobby → (countdown → racing → stageResults) for each stage → results. The last stage's
 * results are the match's. A stage that stopped (everyone went) or was lost (the room restarted)
 * goes back to a countdown.
 */
export type Phase = "lobby" | "countdown" | "racing" | "stageResults" | "results";

export interface Settings {
  /** How many stages a match is. */
  stages: number;
}

export const DEFAULT_SETTINGS: Settings = { stages: 3 };

export const SETTING_CHOICES = {
  stages: [3, 5, 7],
};

export interface PlayerState extends BasePlayer {
  /** Matches won in this room. */
  wins: number;
}

/** One player's line in a stage's results. */
export interface StageRow {
  id: string;
  /** Their finishing tick (the stage time), or -1: didn't finish. */
  time: number;
  /** 1 is first; equal times share a place; 0 didn't finish. */
  place: number;
  points: number;
  wrecks: number;
}

export interface StageResult {
  /** Index into STAGES. */
  stage: number;
  /** Which stage of the match (0 is the first). */
  stageNo: number;
  /** Finishers first, fastest first. */
  rows: StageRow[];
}

/** One player's line in a match's results. */
export interface MatchRow {
  id: string;
  points: number;
  /** 1 is first; equal points and time share a place. */
  place: number;
  /** Stages finished, and the time they took between them (ticks): the tie-break. */
  finished: number;
  time: number;
}

export interface MatchResult {
  /** Best first. */
  rows: MatchRow[];
  /** One player on their own: nobody wins, it's the times that count. */
  solo: boolean;
}

/** Totals so far this match, per player. */
export interface Tally {
  points: number;
  finished: number;
  time: number;
}

export interface Timer {
  at: number;
  kind: "countdown" | "next";
}

export interface GameState extends BaseState<PlayerState, Settings> {
  phase: Phase;
  /** Counts every start of a stage (restarts too), so stale inputs can be told apart. */
  run: number;
  /** Matches started in this room. */
  match: number;
  /** This match's stages (indexes into STAGES), in order, and which one is on (0 is the first). */
  stages: number[];
  stageNo: number;
  /** When the stage clock's tick 0 is (the cars go), on the server's clock. */
  startAt: number | null;
  /** Who's driving this match, in the order frames list them. */
  seats: string[];
  /**
   * The tick the stage ends: the first finisher's tick plus FINISH_GRACE, or the stage's cap,
   * whichever is sooner. Null until someone finishes (the cap applies).
   */
  stageEnd: number | null;
  /** The first finisher and their tick, once there is one. */
  leader: { id: string; tick: number } | null;
  /** Totals this match, by player id. */
  tally: Record<string, Tally>;
  /** The stage just driven (shown in stageResults, and with the match's results). */
  stageResult: StageResult | null;
  results: MatchResult | null;
  phaseDeadline: number | null;
  timer: Timer | null;
}

// ---------------------------------------------------------------------------------------------
// Messages.

/** An input change: the tick it starts at, and the bits held from then (IN_GAS, IN_BRAKE). */
export type InputEvent = [tick: number, bits: number];

/**
 * A player's inputs, every SEND_MS. `ev` restates the input in effect at its first tick, then
 * every change after it; the room replaces whatever it had queued from that tick on. `upTo` is
 * the tick the player's own screen has driven up to.
 */
export interface DriveMsg {
  t: "drive";
  run: number;
  ev: InputEvent[];
  upTo: number;
}

export type ClientMsg =
  | LobbyMsg
  | DriveMsg
  /** My car doesn't match the room's (a hash in a frame): send me where it is. */
  | { t: "resync"; run: number };

/**
 * The stage being driven and every car as the room has it: a car snapshot (`carNumbers`) and the
 * input in effect, in `seats` order. It carries its own stage and seats: it can arrive just
 * before the state that goes with it.
 */
export interface RaceSnapshot {
  run: number;
  /** Index into STAGES. */
  stage: number;
  seats: string[];
  cars: number[][];
  inputs: number[];
}

export type ServerMsg =
  | Exclude<RoomMsg<GameState>, { t: "welcome" }>
  | { t: "welcome"; you: string; state: GameState; race: RaceSnapshot | null; log: LogEntry[]; now: number }
  /** A stage is starting (or going on after a pause): every car as it is. */
  | { t: "race"; race: RaceSnapshot }
  /** Every car, every FRAME_MS. `k` is the stage clock's tick. */
  | { t: "frame"; run: number; k: number; r: CarFrame[] }
  /** Your car as the room has it: take it, and drive on from there. */
  | { t: "sync"; run: number; car: number[]; bits: number };

// ---------------------------------------------------------------------------------------------
// Frames: a car as other players' screens draw it (a ghost), small enough for twenty a second.

/**
 * One car in a frame: id, its tick, position (whole units), angle (milliradians), both struts'
 * length (tenths), both wheels' turn (milliradians), flags, the last checkpoint, the finish tick
 * (or -1), and the latest hash of the car and its tick.
 */
export type CarFrame = [
  id: string,
  tick: number,
  x: number,
  y: number,
  a: number,
  s0: number,
  s1: number,
  r0: number,
  r1: number,
  flags: number,
  cp: number,
  finish: number,
  hashTick: number,
  hash: number,
];

/** The room is driving their car with nothing pressed (they've gone, or their page stalled). */
export const F_AWAY = 1;
/** Wrecked, waiting to be put back. */
export const F_WRECK = 2;
export const F_FINISHED = 4;
/** No wheel on the ground. */
export const F_AIR = 8;
export const F_GAS = 16;
export const F_BRAKE = 32;

/** What the screen draws of a car: from your own car, or from a rival's frame. */
export interface CarView {
  x: number;
  y: number;
  a: number;
  /** Wheel centres and turn, rear then front. */
  wx: [number, number];
  wy: [number, number];
  wr: [number, number];
  flags: number;
  cp: number;
  finish: number;
}

export function emptyView(): CarView {
  return { x: 0, y: 0, a: 0, wx: [0, 0], wy: [0, 0], wr: [0, 0], flags: 0, cp: 0, finish: -1 };
}

/** A car's flags, as frames carry them. */
export function carFlags(c: Car): number {
  let f = 0;
  if (c.wreck > 0) f |= F_WRECK;
  if (c.finish >= 0) f |= F_FINISHED;
  if ((c.touch & 3) === 0) f |= F_AIR;
  if (c.bits & 1) f |= F_GAS;
  if (c.bits & 2) f |= F_BRAKE;
  return f;
}

/** How far down its strut a wheel sits (along the chassis' down). */
function strut(c: Car, i: number): number {
  const cos = dcos(c.a);
  const sin = dsin(c.a);
  const mx = c.x + TUNE.mountX[i] * cos - TUNE.mountY * sin;
  const my = c.y + TUNE.mountX[i] * sin + TUNE.mountY * cos;
  return (c.wx[i] - mx) * sin - (c.wy[i] - my) * cos;
}

export function encodeCar(id: string, c: Car, flags: number, hashTick: number, hash: number): CarFrame {
  return [
    id,
    c.tick,
    Math.round(c.x),
    Math.round(c.y),
    Math.round(c.a * 1000),
    Math.round(strut(c, 0) * 10),
    Math.round(strut(c, 1) * 10),
    Math.round(c.wr[0] * 1000),
    Math.round(c.wr[1] * 1000),
    flags | carFlags(c),
    c.cp,
    c.finish,
    hashTick,
    hash,
  ];
}

/** Wheels from the chassis and the struts' lengths. */
function hangWheels(v: CarView, s0: number, s1: number): void {
  const cos = Math.cos(v.a);
  const sin = Math.sin(v.a);
  const s = [s0, s1];
  for (let i = 0; i < 2; i++) {
    const mx = v.x + TUNE.mountX[i] * cos - TUNE.mountY * sin;
    const my = v.y + TUNE.mountX[i] * sin + TUNE.mountY * cos;
    v.wx[i] = mx + sin * s[i];
    v.wy[i] = my - cos * s[i];
  }
}

/** A frame's car as a view. (Screen only: it may use Math.cos and Math.sin.) */
export function decodeCar(f: CarFrame, into = emptyView()): CarView {
  into.x = f[2];
  into.y = f[3];
  into.a = f[4] / 1000;
  hangWheels(into, f[5] / 10, f[6] / 10);
  into.wr[0] = f[7] / 1000;
  into.wr[1] = f[8] / 1000;
  into.flags = f[9];
  into.cp = f[10];
  into.finish = f[11];
  return into;
}

/** Your own car as a view. */
export function viewOf(c: Car, into = emptyView()): CarView {
  into.x = c.x;
  into.y = c.y;
  into.a = c.a;
  into.wx[0] = c.wx[0];
  into.wx[1] = c.wx[1];
  into.wy[0] = c.wy[0];
  into.wy[1] = c.wy[1];
  into.wr[0] = c.wr[0];
  into.wr[1] = c.wr[1];
  into.flags = carFlags(c);
  into.cp = c.cp;
  into.finish = c.finish;
  return into;
}

// ---------------------------------------------------------------------------------------------
// Small helpers for the screen and the room.

/** 12.34 (seconds, from ticks). */
export function formatTime(ticks: number, hz = 60): string {
  if (ticks < 0) return "—";
  const ms = Math.round((ticks * 1000) / hz);
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const cs = Math.floor((ms % 1000) / 10);
  const ss = m > 0 ? String(s % 60).padStart(2, "0") : String(s);
  return `${m > 0 ? `${m}:` : ""}${ss}.${String(cs).padStart(2, "0")}`;
}

/** 1st, 2nd, 3rd, 4th… */
export function ordinal(n: number): string {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

/** Final standings across matches: most wins. */
export function rankPlayers(a: PlayerState, b: PlayerState): number {
  return b.wins - a.wins;
}
