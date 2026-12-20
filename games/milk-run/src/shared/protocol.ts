import type { BasePlayer, BaseState, CpuLevel, LobbyMsg, LogEntry, RoomMsg } from "@warrick/kit/shared/protocol";
import { MAX_KARTS } from "./constants";
import { newKart, type Churn, type Kart, type Pad, type SimEvent, type Spill, type World } from "./sim";
import { TRACKS, type Track } from "./tracks";

export type { CpuLevel, LogEntry };

// ---------------------------------------------------------------------------------------------
// The room's state.

export type Phase = "lobby" | "playing" | "results";

export interface Settings {
  /** Laps to race. */
  laps: number;
  /** CPUs are added at the start until there are this many floats (0: off). */
  fill: number;
  /** The fillers' level. */
  cpuLevel: CpuLevel;
  /** Which track (a `Track` id). */
  track: string;
}

export const DEFAULT_SETTINGS: Settings = { laps: 3, fill: 6, cpuLevel: "normal", track: TRACKS[0].id };

export const SETTING_CHOICES = {
  laps: [2, 3, 5],
  fill: [0, 4, 6, 8],
  cpuLevel: ["easy", "normal", "hard"] as CpuLevel[],
  track: TRACKS.map((t) => t.id),
};

export interface PlayerState extends BasePlayer {
  /** Float slot in the current race, or −1 (watching, or no race). */
  slot: number;
  /** Races won in this room. */
  wins: number;
  /** A CPU added by `start` to fill the field; it leaves when the race ends. */
  filler: boolean;
}

/** One float's place in the race, as a checkpoint keeps it. */
export interface SavedFloat {
  lap: number;
  /** Distance along the lap. */
  along: number;
  /** Race time it finished at (0: still racing), its best lap (0: none), and the race time its lap began. */
  fin: number;
  best: number;
  lapAt: number;
  /** The most `lap` has been (so a line made good again after backing over it isn't timed). Missing from older builds' checkpoints: `lap`. */
  top?: number;
}

/**
 * What the room saves every few seconds of a race, so a race lost to a restart can go on: the race
 * time, each float by player id, and the ticks left of the finish window once it has started.
 */
export interface Checkpoint {
  time: number;
  /** Null until the first float finishes. */
  left: number | null;
  floats: Record<string, SavedFloat>;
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
  /** Best lap in ticks (null: none). */
  best: number | null;
  /** Laps completed. */
  laps: number;
  finished: boolean;
}

export interface RaceResult {
  round: number;
  track: string;
  laps: number;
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
  /** This race's track id. */
  track: string;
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
// The frame: the whole race as numbers, every room tick.

/**
 * The whole race. Positions and speeds are rounded to 0.01 and angles to 0.0001, which a float
 * survives well enough to be stepped on from.
 */
export interface Frame {
  t: "f";
  /** The world's tick, its `go`, `end` and `base`, and the laps. */
  k: number;
  go: number;
  end: number;
  base: number;
  laps: number;
  /** Floats, `KART_FIELDS` numbers each (see `kartToNumbers`), slot first. */
  ka: number[];
  /** Churns: id, owner, along, d, life. */
  c: number[];
  /** Puddles: id, owner, x, y, life. */
  s: number[];
  /** Each crate's refill timer, in the track's order. */
  p: number[];
  /** What happened since the last frame (the sim's events). */
  e: SimEvent[];
}

export const KART_FIELDS = 23;
const CHURN_FIELDS = 5;
const SPILL_FIELDS = 5;

const r2 = (v: number): number => Math.round(v * 100) / 100;
const r4 = (v: number): number => Math.round(v * 10000) / 10000;

/** A float as numbers: the order `kartFromNumbers` reads. */
export function kartToNumbers(k: Kart, out: number[] = []): number[] {
  out.push(
    k.slot,
    r2(k.x),
    r2(k.y),
    r2(k.vx),
    r2(k.vy),
    r4(k.a),
    r4(k.w),
    k.item,
    k.safe,
    k.slip,
    k.spun,
    k.boost,
    k.shield,
    k.last,
    k.seg,
    r2(k.along),
    r2(k.d),
    k.lap,
    k.top,
    k.fin,
    k.best,
    k.lapAt,
    r4(k.tow),
  );
  return out;
}

/** Read a float from numbers at `at`, into `into` if given. */
export function kartFromNumbers(n: readonly number[], at = 0, into?: Kart): Kart {
  const k = into ?? newKart(0, 0, 0, 0);
  k.slot = n[at];
  k.x = n[at + 1];
  k.y = n[at + 2];
  k.vx = n[at + 3];
  k.vy = n[at + 4];
  k.a = n[at + 5];
  k.w = n[at + 6];
  k.item = n[at + 7];
  k.safe = n[at + 8];
  k.slip = n[at + 9];
  k.spun = n[at + 10];
  k.boost = n[at + 11];
  k.shield = n[at + 12];
  k.last = n[at + 13];
  k.seg = n[at + 14];
  k.along = n[at + 15];
  k.d = n[at + 16];
  k.lap = n[at + 17];
  k.top = n[at + 18];
  k.fin = n[at + 19];
  k.best = n[at + 20];
  k.lapAt = n[at + 21];
  k.tow = n[at + 22] ?? 0;
  return k;
}

/** Pack the world into a frame, with its events. It doesn't clear them: the room does, after sending. */
export function frameOf(world: World): Frame {
  const ka: number[] = [];
  for (const k of world.karts) if (k) kartToNumbers(k, ka);
  const c: number[] = [];
  for (const o of world.churns) c.push(o.id, o.owner, r2(o.along), r2(o.d), o.life);
  const s: number[] = [];
  for (const o of world.spills) s.push(o.id, o.owner, r2(o.x), r2(o.y), o.life);
  const p: number[] = [];
  for (const o of world.pads) p.push(o.refill);
  return {
    t: "f",
    k: world.tick,
    go: world.go,
    end: world.end,
    base: world.base,
    laps: world.laps,
    ka,
    c,
    s,
    p,
    e: world.events.slice(),
  };
}

/** The race as a browser knows it, from the newest frame. Its floats can be stepped with `stepKart`. */
export interface RoundView {
  track: Track;
  tick: number;
  go: number;
  end: number;
  base: number;
  laps: number;
  /** By slot. */
  karts: (Kart | null)[];
  churns: Churn[];
  spills: Spill[];
  pads: Pad[];
  /** The newest frame's events. */
  events: SimEvent[];
}

/** An empty view of a race on `track`, for `readFrame` to fill. */
export function newView(track: Track): RoundView {
  return {
    track,
    tick: 0,
    go: 0,
    end: 0,
    base: 0,
    laps: 0,
    karts: Array<Kart | null>(MAX_KARTS).fill(null),
    churns: [],
    spills: [],
    pads: track.crates.map((c) => ({ x: c.x, y: c.y, refill: 0 })),
    events: [],
  };
}

/** Unpack a frame into `view` (its floats are reused, so the screen can keep hold of them). */
export function readFrame(frame: Frame, view: RoundView): RoundView {
  view.tick = frame.k;
  view.go = frame.go;
  view.end = frame.end;
  view.base = frame.base;
  view.laps = frame.laps;
  const seen = new Set<number>();
  for (let at = 0; at + KART_FIELDS <= frame.ka.length; at += KART_FIELDS) {
    const slot = frame.ka[at];
    view.karts[slot] = kartFromNumbers(frame.ka, at, view.karts[slot] ?? undefined);
    seen.add(slot);
  }
  for (let s = 0; s < view.karts.length; s++) if (!seen.has(s)) view.karts[s] = null;
  view.churns = [];
  for (let at = 0; at + CHURN_FIELDS <= frame.c.length; at += CHURN_FIELDS) {
    const n = frame.c;
    view.churns.push({ id: n[at], owner: n[at + 1], along: n[at + 2], d: n[at + 3], life: n[at + 4] });
  }
  view.spills = [];
  for (let at = 0; at + SPILL_FIELDS <= frame.s.length; at += SPILL_FIELDS) {
    const n = frame.s;
    view.spills.push({ id: n[at], owner: n[at + 1], x: n[at + 2], y: n[at + 3], life: n[at + 4] });
  }
  view.pads.forEach((p, i) => {
    p.refill = frame.p[i] ?? 0;
  });
  view.events = frame.e;
  return view;
}
