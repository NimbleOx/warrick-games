// What the room keeps and what goes over the wire. The round itself (bodies, arrows, crates) lives
// in the room's memory and reaches the screen as a snapshot when a round starts or a player
// connects, then as a frame 20 times a second.
import type { BasePlayer, BaseState, CpuLevel, LobbyMsg, RoomMsg } from "@warrick/kit/shared/protocol";
import type { Block, Plat } from "./arenas";
import { ARENAS } from "./arenas";
import type { ArrowKind, Dodge, Part } from "./constants";

// ---------------------------------------------------------------- settings

export type Mode = "ffa" | "teams";

export interface Settings {
  /** Free-for-all, or two teams. */
  mode: Mode;
  /** Round wins that take the match. */
  rounds: number;
  /** An arena's id, or "shuffle" for a different one every round. */
  arena: string;
  /** Solo (one archer in the lobby at the start): how many CPU rivals join, and how good they are. */
  rivals: number;
  rivalLevel: CpuLevel;
}

export const DEFAULT_SETTINGS: Settings = { mode: "ffa", rounds: 3, arena: "shuffle", rivals: 1, rivalLevel: "normal" };

export const SETTING_CHOICES = {
  mode: ["ffa", "teams"],
  rounds: [2, 3, 5],
  arena: ["shuffle", ...ARENAS.map((a) => a.id)],
  rivals: [1, 2, 3],
  rivalLevel: ["easy", "normal", "hard"],
} as const satisfies Record<keyof Settings, readonly unknown[]>;

/** The two teams. A team's colour marks its archers' platforms and its score. */
export const TEAMS = [
  { name: "Team Sun", short: "Sun", color: "#ffb52e" },
  { name: "Team Moon", short: "Moon", color: "#8f9dff" },
] as const;

// ---------------------------------------------------------------- state

/** lobby → (countdown → playing → roundEnd) per round → results. */
export type Phase = "lobby" | "countdown" | "playing" | "roundEnd" | "results";

export interface PlayerState extends BasePlayer {
  /** Which team they're on when the mode is teams (0 or 1). Kept in free-for-all too, unused. */
  team: number;
  /** Matches won in this room. */
  wins: number;
  /** A CPU rival the game added for a solo match. It goes when the room is back in the lobby. */
  auto: boolean;
}

/** An archer in the match. Kept apart from the players, so one who leaves stays on the scoreboard. */
export interface Seat {
  id: string;
  name: string;
  color: string;
  cpu: CpuLevel | null;
  /** 0-based: the archer's index in every frame. */
  slot: number;
  /** Who they win rounds for: their own slot in free-for-all, their team (0 or 1) in teams. */
  side: number;
  /** They left the match. */
  left: boolean;
}

/** Who rounds are won by: each archer in free-for-all, each team in teams. */
export interface Side {
  name: string;
  color: string;
  /** Rounds won this match. */
  wins: number;
}

/** What each archer has done this match. */
export interface Tally {
  shots: number;
  hits: number;
  heads: number;
  /** Archers they put out (by damage or off a platform). */
  outs: number;
  damage: number;
  crates: number;
}

export interface RoundResult {
  round: number;
  /** The side that won it, or null for a draw. */
  side: number | null;
  /** last: the last one standing. time: the clock ran out and they had the most health. draw: nobody. */
  how: "last" | "time" | "draw";
}

export interface MatchResult {
  /** The winning side. */
  side: number;
  /** A match one person played against CPUs alone. */
  solo: boolean;
  rounds: number;
}

export interface GameState extends BaseState<PlayerState, Settings> {
  phase: Phase;
  /** The round being played (1-based), and a count of every round start (a restarted round too). */
  round: number;
  run: number;
  /** The arena of this round (an index into ARENAS). */
  arena: number;
  /** The arenas still to come before they're shuffled again. */
  arenaQueue: number[];
  seats: Seat[];
  sides: Side[];
  /** By slot. */
  tally: Tally[];
  /**
   * The round's clock, in the round's own physics ticks (every frame carries the tick, `k`): the
   * tick it opens at (the countdown ends), the tick it's called at if nobody has won, and, once
   * it's over, the tick the next round (or the results) comes at.
   */
  goTick: number;
  capTick: number;
  nextTick: number | null;
  /** The round just finished (in roundEnd and results). */
  last: RoundResult | null;
  /** The match, once it's won. */
  results: MatchResult | null;
}

// ---------------------------------------------------------------- the round on the wire

/**
 * An archer in a frame. Numbers are whole: positions in world units, angles in milliradians.
 */
export interface ArcherFrame {
  /** State: ST_STAND, ST_HOP, ST_DUCK, ST_DOWN, ST_RISE, ST_OUT or ST_GONE. */
  s: number;
  /** Health, 0–100. */
  hp: number;
  /** Aim, in milliradians (y down: negative is up). */
  an: number;
  /** The draw: 0 when not drawing, else 1–100, how long it has been held as a share of a full draw (`DRAW_FULL_TICKS`). */
  dr: number;
  /** Ticks until they can dodge again (0: ready), and until they can begin a draw. */
  cd: number;
  nk: number;
  /** The special arrow held (an ArrowKind; 0 for none). */
  h: number;
  /** Which way they face: 1 right, -1 left. */
  f: number;
  /** The body's points, x then y for each, in the order of constants.ts (HEAD … FOOT_B). */
  p: number[];
}

/** What happened in the round since the last frame. Slots for `by` and `on`; -1 for nobody. */
export type SimEvent =
  /** An arrow left a bow. `pw`: its power, 0–100. */
  | { e: "shot"; by: number; id: number; kind: ArrowKind; pw: number }
  /**
   * An arrow hit an archer and stuck: in `bone`, `u` percent of the way along it, at `ang`
   * milliradians from the bone's own angle. `hp` is their health after it; `down`: it knocked them
   * down; `out`: it put them out.
   */
  | {
      e: "hit";
      id: number;
      by: number;
      on: number;
      kind: ArrowKind;
      bone: number;
      part: Part;
      u: number;
      ang: number;
      x: number;
      y: number;
      dmg: number;
      hp: number;
      down: boolean;
      out: boolean;
    }
  /** An arrow stuck in a platform or a block, its tip at (x, y), at `ang` milliradians. */
  | { e: "stick"; id: number; kind: ArrowKind; x: number; y: number; ang: number }
  /** A Skipper bounced. */
  | { e: "bounce"; id: number; x: number; y: number }
  /** A Fork split (the arrows it became are in the frame's `fl`). */
  | { e: "split"; id: number; x: number; y: number }
  /** A crate appeared at the top. */
  | { e: "crate"; id: number; x: number }
  /** An archer shot a crate and now holds `kind`. */
  | { e: "claim"; id: number; by: number; kind: ArrowKind; x: number; y: number }
  /** A crate drifted away unclaimed. */
  | { e: "lost"; id: number }
  | { e: "dodge"; on: number; k: Dodge }
  /** An archer was knocked down (`by` whom, or -1 for slipping off an edge), or got back up. */
  | { e: "down"; on: number; by: number }
  | { e: "up"; on: number }
  /** An archer is out of the round: health gone, fell away, or their player left. */
  | { e: "out"; on: number; by: number; how: "hit" | "fall" | "left" };

export interface Frame {
  /** The round's physics tick. */
  k: number;
  /** The archers, by slot. */
  a: ArcherFrame[];
  /** Arrows in the air, seven numbers each: id, kind, owner, x, y, vx, vy (units a second). */
  fl: number[];
  /** Crates, three numbers each: id, x, y. */
  cr: number[];
  /** What happened since the last frame (missing when nothing did; never in a snapshot). */
  ev?: SimEvent[];
}

/** The whole round, for a screen that's just arrived: at a round's start, and in every welcome. */
export interface Snapshot {
  run: number;
  arena: number;
  plats: Plat[];
  blocks: Block[];
  /** By slot: the index in `plats` of each archer's own platform. */
  on: number[];
  f: Frame;
  /** Arrows stuck in platforms and blocks, four numbers each: x, y, angle (milliradians), kind. */
  stuck: number[];
  /** By slot: arrows stuck in that archer, four numbers each: bone, u (percent), angle from the bone (milliradians), kind. */
  body: number[][];
}

// ---------------------------------------------------------------- messages

export type ClientMsg =
  | LobbyMsg
  /** Begin a draw, or move the aim of the one in progress. `a`: milliradians; `p`: power wanted, 0–100. */
  | { t: "draw"; a: number; p: number }
  /** Loose the arrow (the room waits for the draw's least time, and caps the power at its charge). */
  | { t: "loose"; a: number; p: number }
  /** Let the draw down without shooting. */
  | { t: "cancel" }
  | { t: "dodge"; k: Dodge }
  /** In the lobby, with teams: move a player to the other team (yourself, or anyone if you host). */
  | { t: "team"; id: string };

export type ServerMsg =
  | RoomMsg<GameState>
  /** A round began (or began again after the room restarted). */
  | { t: "round"; snap: Snapshot }
  | { t: "frame"; run: number; f: Frame };

/** The welcome carries the round, if one is on. */
export interface WelcomeExtra {
  snap: Snapshot | null;
}
