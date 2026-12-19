import type { BasePlayer, BaseState, CpuLevel, LobbyMsg, LogEntry, RoomMsg } from "@warrick/kit/shared/protocol";
import { ARENAS, type Arena } from "./arenas";
import { MAX_KARTS, TICK_HZ } from "./constants";
import { newKart, type Kart, type Mine, type Pad, type Rocket, type SimEvent, type World } from "./sim";

export type { CpuLevel, LogEntry };

// ---------------------------------------------------------------------------------------------
// The room's state.

export type Phase = "lobby" | "playing" | "results";

export interface Settings {
  /** Play time, after the countdown. */
  roundSeconds: number;
  /** CPUs are added at the start until there are this many karts (0: off). */
  fill: number;
  /** The fillers' level. */
  cpuLevel: CpuLevel;
  /** Which arena (an `Arena` id). Hidden while there's only one. */
  arena: string;
}

export const DEFAULT_SETTINGS: Settings = { roundSeconds: 180, fill: 4, cpuLevel: "normal", arena: ARENAS[0].id };

export const SETTING_CHOICES = {
  roundSeconds: [120, 180, 300],
  fill: [0, 4, 6, 8],
  cpuLevel: ["easy", "normal", "hard"] as CpuLevel[],
  arena: ARENAS.map((a) => a.id),
};

/** Play ticks in a round with these settings. */
export const roundTicks = (s: Settings): number => s.roundSeconds * TICK_HZ;

export interface PlayerState extends BasePlayer {
  /** Kart slot in the current round, or −1 (watching, or no round). */
  slot: number;
  /** Rounds won in this room. */
  wins: number;
  /** A CPU added by `start` to fill the field; it leaves when the round ends. */
  filler: boolean;
}

export interface Score {
  kos: number;
  wrecks: number;
}

/**
 * What the room saves every few seconds of a round, so a round lost to a restart can go on: the
 * play ticks left and everyone's score, by player id.
 */
export interface Checkpoint {
  left: number;
  scores: Record<string, Score>;
}

export interface ResultRow extends Score {
  id: string;
  name: string;
  color: string;
  cpu: CpuLevel | null;
  filler: boolean;
  /** 1 is first; level scores share a place. */
  place: number;
}

export interface RoundResult {
  round: number;
  arena: string;
  /** Best first. */
  rows: ResultRow[];
  /** Null: a draw, or a solo round (nobody to beat). */
  winnerId: string | null;
  /** One player against the fillers. */
  solo: boolean;
}

export interface GameState extends BaseState<PlayerState, Settings> {
  phase: Phase;
  /** Rounds started in this room. */
  round: number;
  /** This round's arena id. */
  arena: string;
  /** The room's time at the round's tick 0 (null: no round on). */
  startAt: number | null;
  saved: Checkpoint | null;
  results: RoundResult | null;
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
// The frame: the whole round as numbers, every room tick.

/**
 * The whole round. Positions and speeds are rounded to 0.01 and angles to 0.0001, which a kart
 * survives well enough to be stepped on from.
 */
export interface Frame {
  t: "f";
  /** The world's tick, and its `go` and `end`. */
  k: number;
  go: number;
  end: number;
  /** Karts, `KART_FIELDS` numbers each (see `kartToNumbers`), slot first. */
  ka: number[];
  /** Rockets: id, owner, x, y, a, life. */
  r: number[];
  /** Bangers: id, owner, x, y, arm, life. */
  m: number[];
  /** Pads, in the arena's order: item, refill. */
  p: number[];
  /** What happened since the last frame (the sim's events). */
  e: SimEvent[];
}

export const KART_FIELDS = 19;
const ROCKET_FIELDS = 6;
const MINE_FIELDS = 6;

const r2 = (v: number): number => Math.round(v * 100) / 100;
const r4 = (v: number): number => Math.round(v * 10000) / 10000;

/** A kart as numbers: the order `kartFromNumbers` reads. */
export function kartToNumbers(k: Kart, out: number[] = []): number[] {
  out.push(
    k.slot,
    r2(k.x),
    r2(k.y),
    r2(k.vx),
    r2(k.vy),
    r4(k.a),
    r4(k.w),
    k.hearts,
    k.item,
    k.safe,
    k.slip,
    k.boost,
    k.shield,
    k.down,
    k.last,
    k.kos,
    k.wrecks,
    k.hitBy,
    k.hitAt,
  );
  return out;
}

/** Read a kart from numbers at `at`, into `into` if given. */
export function kartFromNumbers(n: readonly number[], at = 0, into?: Kart): Kart {
  const k = into ?? newKart(0, 0, 0, 0);
  k.slot = n[at];
  k.x = n[at + 1];
  k.y = n[at + 2];
  k.vx = n[at + 3];
  k.vy = n[at + 4];
  k.a = n[at + 5];
  k.w = n[at + 6];
  k.hearts = n[at + 7];
  k.item = n[at + 8];
  k.safe = n[at + 9];
  k.slip = n[at + 10];
  k.boost = n[at + 11];
  k.shield = n[at + 12];
  k.down = n[at + 13];
  k.last = n[at + 14];
  k.kos = n[at + 15];
  k.wrecks = n[at + 16];
  k.hitBy = n[at + 17];
  k.hitAt = n[at + 18];
  return k;
}

/** Pack the world into a frame, with its events. It doesn't clear them: the room does, after sending. */
export function frameOf(world: World): Frame {
  const ka: number[] = [];
  for (const k of world.karts) if (k) kartToNumbers(k, ka);
  const r: number[] = [];
  for (const o of world.rockets) r.push(o.id, o.owner, r2(o.x), r2(o.y), r4(o.a), o.life);
  const m: number[] = [];
  for (const o of world.mines) m.push(o.id, o.owner, r2(o.x), r2(o.y), o.arm, o.life);
  const p: number[] = [];
  for (const o of world.pads) p.push(o.item, o.refill);
  return { t: "f", k: world.tick, go: world.go, end: world.end, ka, r, m, p, e: world.events.slice() };
}

/** The round as a browser knows it, from the newest frame. Its karts can be stepped with `stepKart`. */
export interface RoundView {
  arena: Arena;
  tick: number;
  go: number;
  end: number;
  /** By slot. */
  karts: (Kart | null)[];
  rockets: Rocket[];
  mines: Mine[];
  pads: Pad[];
  /** The newest frame's events. */
  events: SimEvent[];
}

/** An empty view of a round in `arena`, for `readFrame` to fill. */
export function newView(arena: Arena): RoundView {
  return {
    arena,
    tick: 0,
    go: 0,
    end: 0,
    karts: Array<Kart | null>(MAX_KARTS).fill(null),
    rockets: [],
    mines: [],
    pads: arena.pads.map((p) => ({ x: p.x, y: p.y, item: 0, refill: 0 })),
    events: [],
  };
}

/** Unpack a frame into `view` (its karts are reused, so the screen can keep hold of them). */
export function readFrame(frame: Frame, view: RoundView): RoundView {
  view.tick = frame.k;
  view.go = frame.go;
  view.end = frame.end;
  const seen = new Set<number>();
  for (let at = 0; at + KART_FIELDS <= frame.ka.length; at += KART_FIELDS) {
    const slot = frame.ka[at];
    view.karts[slot] = kartFromNumbers(frame.ka, at, view.karts[slot] ?? undefined);
    seen.add(slot);
  }
  for (let s = 0; s < view.karts.length; s++) if (!seen.has(s)) view.karts[s] = null;
  view.rockets = [];
  for (let at = 0; at + ROCKET_FIELDS <= frame.r.length; at += ROCKET_FIELDS) {
    const n = frame.r;
    view.rockets.push({ id: n[at], owner: n[at + 1], x: n[at + 2], y: n[at + 3], a: n[at + 4], life: n[at + 5] });
  }
  view.mines = [];
  for (let at = 0; at + MINE_FIELDS <= frame.m.length; at += MINE_FIELDS) {
    const n = frame.m;
    view.mines.push({ id: n[at], owner: n[at + 1], x: n[at + 2], y: n[at + 3], arm: n[at + 4], life: n[at + 5] });
  }
  view.pads.forEach((p, i) => {
    p.item = frame.p[i * 2] ?? 0;
    p.refill = frame.p[i * 2 + 1] ?? 0;
  });
  view.events = frame.e;
  return view;
}
