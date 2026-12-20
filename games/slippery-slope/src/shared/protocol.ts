import type { BasePlayer, BaseState, CpuLevel, LobbyMsg, LogEntry, RoomMsg } from "@warrick/kit/shared/protocol";
import { MAX_SLEDS } from "./constants";
import { COURSES, type Course } from "./courses";
import { newSled, type Sled, type SimEvent, type World } from "./sim";

export type { CpuLevel, LogEntry };

// ---------------------------------------------------------------------------------------------
// The room's state.

export type Phase = "lobby" | "playing" | "results";

export interface Settings {
  /** Which course (a `Course` id). */
  course: string;
  /** CPUs are added at the start until there are this many sleds (0: off). */
  fill: number;
  /** The fillers' level. */
  cpuLevel: CpuLevel;
}

export const DEFAULT_SETTINGS: Settings = { course: COURSES[0].id, fill: 6, cpuLevel: "normal" };

export const SETTING_CHOICES = {
  course: COURSES.map((c) => c.id),
  fill: [0, 4, 6, 8],
  cpuLevel: ["easy", "normal", "hard"] as CpuLevel[],
};

export interface PlayerState extends BasePlayer {
  /** Sled slot in the current race, or −1 (watching, or no race). */
  slot: number;
  /** Races won in this room. */
  wins: number;
  /** A CPU added by `start` to fill the field; it leaves when the race ends. */
  filler: boolean;
}

/** One sled's place in the race, as a checkpoint keeps it. */
export interface SavedSled {
  /** Distance along the run. */
  along: number;
  /** Race time it finished at (0: still racing). */
  fin: number;
  /** The fastest it had gone (units a second), and its wipeouts. */
  top: number;
  falls: number;
}

/**
 * What the room saves every few seconds of a race, so a race lost to a restart can go on: the race
 * time, each sled by player id, and the ticks left of the finish window once it has started.
 */
export interface Checkpoint {
  time: number;
  /** Null until the first sled finishes. */
  left: number | null;
  sleds: Record<string, SavedSled>;
}

export interface ResultRow {
  id: string;
  name: string;
  color: string;
  cpu: CpuLevel | null;
  filler: boolean;
  /** 1 is first; finishers on the same tick share a place. */
  place: number;
  /** Race time in ticks (null: didn't finish). */
  time: number | null;
  /** How far down the run it got: 0 at the start gate, 1 at the finish line (1 for a finisher). */
  down: number;
  /** The fastest it went (units a second), and its wipeouts. */
  top: number;
  falls: number;
  finished: boolean;
}

export interface RaceResult {
  round: number;
  course: string;
  /** Best first. */
  rows: ResultRow[];
  /** Null: nobody finished alone in first, or a solo race. */
  winnerId: string | null;
  /** One human against fillers (or alone). */
  solo: boolean;
}

export interface GameState extends BaseState<PlayerState, Settings> {
  phase: Phase;
  /** Races started in this room. */
  round: number;
  /** This race's course id. */
  course: string;
  /** The room's time at the race's tick 0 (null: no race on). */
  startAt: number | null;
  saved: Checkpoint | null;
  results: RaceResult | null;
}

// ---------------------------------------------------------------------------------------------
// Messages.

export type ClientMsg =
  | LobbyMsg
  /** From tick `k` on, my input is `b` (the sim's input bits). */
  | { t: "in"; k: number; b: number };

export type ServerMsg =
  | Exclude<RoomMsg<GameState>, { t: "welcome" }>
  | { t: "welcome"; you: string; state: GameState; log: LogEntry[]; now: number; snap: Frame | null }
  | Frame;

// ---------------------------------------------------------------------------------------------
// The frame: the whole race as numbers, every room tick. Nothing on the course moves, so the
// clock and the sleds are all there is.

/**
 * The whole race. Positions, heights and speeds are rounded to 0.01 and angles to 0.0001, which a
 * sled survives well enough to be stepped on from.
 */
export interface Frame {
  t: "f";
  /** The world's tick, its `go`, `end` and `base`, and how many have finished. */
  k: number;
  go: number;
  end: number;
  base: number;
  fin: number;
  /** Sleds, `SLED_FIELDS` numbers each (see `sledToNumbers`), slot first. */
  sl: number[];
  /** What happened since the last frame (the sim's events). */
  e: SimEvent[];
}

export const SLED_FIELDS = 22;

const r2 = (v: number): number => Math.round(v * 100) / 100;
const r4 = (v: number): number => Math.round(v * 10000) / 10000;

/** A sled as numbers: the order `sledFromNumbers` reads. */
export function sledToNumbers(s: Sled, out: number[] = []): number[] {
  out.push(
    s.slot,
    r2(s.x),
    r2(s.y),
    r2(s.vx),
    r2(s.vy),
    r4(s.a),
    r4(s.w),
    r2(s.z),
    r2(s.vz),
    s.safe,
    s.slip,
    s.spun,
    s.boost,
    s.air,
    s.last,
    s.seg,
    r2(s.along),
    r2(s.d),
    s.fin,
    r4(s.tow),
    r2(s.top),
    s.falls,
  );
  return out;
}

/** Read a sled from numbers at `at`, into `into` if given. */
export function sledFromNumbers(n: readonly number[], at = 0, into?: Sled): Sled {
  const s = into ?? newSled(0, 0, 0, 0);
  s.slot = n[at];
  s.x = n[at + 1];
  s.y = n[at + 2];
  s.vx = n[at + 3];
  s.vy = n[at + 4];
  s.a = n[at + 5];
  s.w = n[at + 6];
  s.z = n[at + 7];
  s.vz = n[at + 8];
  s.safe = n[at + 9];
  s.slip = n[at + 10];
  s.spun = n[at + 11];
  s.boost = n[at + 12];
  s.air = n[at + 13];
  s.last = n[at + 14];
  s.seg = n[at + 15];
  s.along = n[at + 16];
  s.d = n[at + 17];
  s.fin = n[at + 18];
  s.tow = n[at + 19];
  s.top = n[at + 20];
  s.falls = n[at + 21];
  return s;
}

/** Pack the world into a frame, with its events. It doesn't clear them: the room does, after sending. */
export function frameOf(world: World): Frame {
  const sl: number[] = [];
  for (const s of world.sleds) if (s) sledToNumbers(s, sl);
  return {
    t: "f",
    k: world.tick,
    go: world.go,
    end: world.end,
    base: world.base,
    fin: world.finished,
    sl,
    e: world.events.slice(),
  };
}

/** The race as a browser knows it, from the newest frame. Its sleds can be stepped with `stepSled`. */
export interface RoundView {
  course: Course;
  tick: number;
  go: number;
  end: number;
  base: number;
  /** Sleds finished so far. */
  finished: number;
  /** By slot. */
  sleds: (Sled | null)[];
  /** The newest frame's events. */
  events: SimEvent[];
}

/** An empty view of a race on `course`, for `readFrame` to fill. */
export function newView(course: Course): RoundView {
  return {
    course,
    tick: 0,
    go: 0,
    end: 0,
    base: 0,
    finished: 0,
    sleds: Array<Sled | null>(MAX_SLEDS).fill(null),
    events: [],
  };
}

/** Unpack a frame into `view` (its sleds are reused, so the screen can keep hold of them). */
export function readFrame(frame: Frame, view: RoundView): RoundView {
  view.tick = frame.k;
  view.go = frame.go;
  view.end = frame.end;
  view.base = frame.base;
  view.finished = frame.fin;
  const seen = new Set<number>();
  for (let at = 0; at + SLED_FIELDS <= frame.sl.length; at += SLED_FIELDS) {
    const slot = frame.sl[at];
    view.sleds[slot] = sledFromNumbers(frame.sl, at, view.sleds[slot] ?? undefined);
    seen.add(slot);
  }
  for (let s = 0; s < view.sleds.length; s++) if (!seen.has(s)) view.sleds[s] = null;
  view.events = frame.e;
  return view;
}
