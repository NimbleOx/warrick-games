import type { BasePlayer, BaseState, CpuLevel, LobbyMsg, LogEntry, RoomMsg } from "@warrick/kit/shared/protocol";
import { CPU_LEVELS } from "@warrick/kit/shared/constants";
import { MAP_DEFS, type GameMap } from "./maps";

export type { CpuLevel, LogEntry };

// ------------------------------------------------------------------ the match

/** A match picks starting spots, then is fought, then is over. */
export const STAGES = ["pick", "battle", "over"] as const;
export type Stage = (typeof STAGES)[number];

/**
 * Why a match ended: someone held WIN_SHARE of the land, the clock ran out, one nation was left,
 * or no player was left in it.
 */
export const END_REASONS = ["domination", "clock", "last", "abandoned"] as const;
export type EndReason = (typeof END_REASONS)[number];

export const BUILDING_KINDS = ["city", "fort", "port"] as const;
export type BuildingKind = (typeof BUILDING_KINDS)[number];

export interface Building {
  kind: BuildingKind;
  cell: number;
  owner: number;
}

/** People sent at a neighbour, taking its cells along the shared border until they run out. */
export interface Attack {
  from: number;
  /** A nation's slot, or NONE for unclaimed land. */
  to: number;
  troops: number;
}

/** People crossing the sea from a port to land on a coast. */
export interface Boat {
  id: number;
  from: number;
  /** The port's cell. */
  src: number;
  /** The coastal cell it lands on. */
  dest: number;
  troops: number;
  /** The ticks it left and arrives. */
  left: number;
  arrive: number;
}

/**
 * "offer": `by` asked and it stands until `until`. "on": agreed. "ending": `by` broke it, and it's
 * over at `until`. "cool": `by`'s offer was turned down, taken back or ran out, and `by` can't ask
 * again until `until` (the other side can). Only "on" and "ending" are a truce (`atPeace`).
 */
export const TRUCE_STATES = ["offer", "on", "ending", "cool"] as const;
export type TruceState = (typeof TRUCE_STATES)[number];

export interface Truce {
  /** The two nations, a < b. */
  a: number;
  b: number;
  state: TruceState;
  by: number;
  /** A tick; 0 while "on". */
  until: number;
}

export interface NationView {
  /** The starting spot's cell, or -1 before one is picked. */
  spawn: number;
  cells: number;
  pop: number;
  /** In the match: before the battle everyone is; after, whoever holds land. */
  alive: boolean;
  /** The tick it was knocked out, or -1. */
  out: number;
}

/**
 * The match as both sides see it: the simulation (`Match`, in the worker and the home screen's
 * demo) and the client's copy (`MatchView`). The rules' questions (`rules.ts`) are asked of this.
 */
export interface World {
  readonly map: GameMap;
  /** The tick. */
  n: number;
  stage: Stage;
  /** The tick picking ends (it can come sooner once everyone has picked). */
  pickEnd: number;
  /** The tick the clock runs out; 0 until the battle starts. */
  endTick: number;
  /** Who won (a slot), or -1. */
  winner: number;
  reason: EndReason | null;
  /** Each cell's owner: a slot, or NONE. */
  readonly owner: Uint8Array;
  nations: NationView[];
  buildings: Building[];
  attacks: Attack[];
  boats: Boat[];
  truces: Truce[];
}

/** What happened this tick, for the feed, the sounds and the CPUs. */
export type Ev =
  /** `slot` lost its last cell, to `by`. */
  | { k: "out"; slot: number; by: number }
  /** `slot` took a building of `from`'s along with its cell. */
  | { k: "took"; slot: number; from: number; kind: BuildingKind; cell: number }
  | { k: "built"; slot: number; kind: BuildingKind; cell: number }
  /** `from` began attacking the nation `to` (not sent for unclaimed land, or for adding to an attack). */
  | { k: "war"; from: number; to: number }
  /** A boat left, aimed at a cell that `to` held then (NONE: unclaimed). */
  | { k: "sail"; from: number; to: number; dest: number }
  /** A boat arrived: `ok` if it took the cell (or joined its own land), false if it was beaten off or turned back. */
  | { k: "landed"; from: number; to: number; dest: number; ok: boolean }
  /** Truces: `by` offered, agreed, turned down, broke (the warning), and the truce or the offer ran out. */
  | { k: "truce"; op: "offer" | "on" | "declined" | "breaking" | "over" | "expired"; a: number; b: number; by: number };

/**
 * One tick's changes. Lists that rarely change (`bo`, `bu`, `tr`, `sp`) come whole, and only on
 * the ticks they changed.
 */
export interface Frame {
  t: "f";
  /** The tick this frame brings the match to. Frames come in order with no gaps. */
  n: number;
  /** Cells that changed owner: [owner, count, cell × count] repeated. */
  c?: number[];
  /** Each nation's people, rounded down. */
  p: number[];
  /** Attacks under way: [from, to, troops] repeated. */
  a: number[];
  /** Boats at sea: [id, from, src, dest, troops, left, arrive] repeated. */
  bo?: number[];
  /** Buildings: [kind (index into BUILDING_KINDS), cell, owner] repeated. */
  bu?: number[];
  /** Truces and offers: [a, b, state (index into TRUCE_STATES), by, until] repeated. */
  tr?: number[];
  /** Each nation's starting spot (-1: not picked). */
  sp?: number[];
  /** The stage changed, or its times did: [stage (index into STAGES), pickEnd, endTick, winner, reason (index into END_REASONS, or -1)]. */
  st?: [number, number, number, number, number];
  e?: Ev[];
  /** A checksum of the owner grid after this tick (`fnv1a`), every CHECKSUM_EVERY ticks. */
  h?: number;
}

/** The whole match, for a client that just arrived (or drifted), and for the room to save. */
export interface Snapshot {
  map: string;
  n: number;
  stage: Stage;
  pickEnd: number;
  endTick: number;
  winner: number;
  reason: EndReason | null;
  /** The owner grid, run-length encoded (`rleEncode`). */
  owner: number[];
  /** Per nation: starting spot, people (rounded down), the tick it was knocked out (-1), the most cells it has held. */
  spawns: number[];
  pops: number[];
  outs: number[];
  peaks: number[];
  /** As in a Frame. */
  a: number[];
  bo: number[];
  bu: number[];
  tr: number[];
}

// ------------------------------------------------------------------ the room

export type Phase = "lobby" | "playing" | "results";

export interface Settings {
  /** How long the battle lasts. */
  minutes: number;
  /** Nations on the map: the players, and CPU nations for the rest. */
  nations: number;
  /** How good the CPU nations that fill the empty seats are. */
  cpu: CpuLevel;
  map: string;
}

export const DEFAULT_SETTINGS: Settings = {
  minutes: 8,
  nations: 8,
  cpu: "normal",
  map: MAP_DEFS[0].id,
};

export const SETTING_CHOICES = {
  minutes: [5, 8, 12],
  nations: [2, 3, 4, 5, 6, 7, 8],
  cpu: [...CPU_LEVELS] as CpuLevel[],
  map: MAP_DEFS.map((d) => d.id),
};

export interface PlayerState extends BasePlayer {
  /** Their nation's slot in the current match, or -1 (watching, or between matches). */
  slot: number;
  /** Matches won in this room. */
  wins: number;
}

/** A nation in the current match: a player's, or a CPU's. */
export interface Seat {
  slot: number;
  /** The player whose nation it is, or null for a CPU nation (one that filled a seat, or took over from a player who left). */
  pid: string | null;
  name: string;
  color: string;
  cpu: CpuLevel | null;
}

export interface Standing {
  slot: number;
  pid: string | null;
  name: string;
  color: string;
  cpu: boolean;
  /** Cells held at the end, people at the end, and the most cells ever held. */
  cells: number;
  pop: number;
  peak: number;
  /** The tick it was knocked out, or -1. */
  out: number;
}

export interface MatchResult {
  round: number;
  /** Land cells on the map, for shares. */
  land: number;
  /** How long the battle ran, in ticks. */
  ticks: number;
  /** The winning nation's slot (-1: nobody), and its player if it has one. */
  winner: number;
  winnerId: string | null;
  reason: EndReason;
  /** Best first. */
  standings: Standing[];
}

export interface GameState extends BaseState<PlayerState, Settings> {
  phase: Phase;
  /** Counts the matches played in this room. */
  round: number;
  /** The nations of the current (or last) match, by slot. */
  seats: Seat[];
  results: MatchResult | null;
}

export type TruceOp = "offer" | "accept" | "decline" | "break";

export type ClientMsg =
  | LobbyMsg
  /** Pick (or move) your starting spot. */
  | { t: "spawn"; cell: number }
  /** Send `pct` (0.05–1) of your people at a neighbour: a slot, or NONE for unclaimed land. */
  | { t: "attack"; to: number; pct: number }
  /** Send `pct` of your people by boat to land at (or near) a cell. */
  | { t: "boat"; cell: number; pct: number }
  | { t: "build"; kind: BuildingKind; cell: number }
  /** Offer a truce, answer one, take your own offer back ("decline"), or break one. */
  | { t: "truce"; to: number; op: TruceOp }
  /** The map drifted or a frame went missing: send a fresh snapshot. */
  | { t: "resync" };

export type ServerMsg =
  | Exclude<RoomMsg<GameState>, { t: "welcome" }>
  | { t: "welcome"; you: string; state: GameState; log: LogEntry[]; snap: Snapshot | null; now: number }
  | { t: "snap"; snap: Snapshot }
  | Frame;

/** A share of the land as text: "0%", "4.2%", "37%". */
export function percent(cells: number, total: number): string {
  if (!total) return "0%";
  const p = (cells / total) * 100;
  return `${p >= 10 || p === 0 ? p.toFixed(0) : p.toFixed(1)}%`;
}
