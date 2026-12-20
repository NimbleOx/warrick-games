import type { BasePlayer, BaseState, CpuLevel, LobbyMsg, LogEntry, RoomMsg } from "@warrick/kit/shared/protocol";
import { MAX_RUNNERS, TICK_HZ } from "./constants";
import type { CourseSpec } from "./course";
import { newRunner, progress, standings, type Runner, type SimEvent, type World } from "./sim";

export type { CpuLevel, LogEntry };

// ---------------------------------------------------------------------------------------------
// The room's state.

/**
 * lobby → (racing → interval) for each round → results. `racing` covers the countdown, the race
 * and the moment after it's decided; `interval` shows who's through before the next round. The
 * final's result is the match's, so it goes straight to `results`.
 */
export type Phase = "lobby" | "racing" | "interval" | "results";

export interface Settings {
  /** CPU runners are added at the start until there are this many runners (0: off). */
  fill: number;
  /** The fillers' level. */
  cpuLevel: CpuLevel;
}

export const DEFAULT_SETTINGS: Settings = { fill: MAX_RUNNERS, cpuLevel: "normal" };

export const SETTING_CHOICES = {
  fill: [MAX_RUNNERS, 0],
  cpuLevel: ["easy", "normal", "hard"] as CpuLevel[],
};

export interface PlayerState extends BasePlayer {
  /** Their slot in this match (their runner's, while they're still in it), or −1: not in it. */
  slot: number;
  /** The round they went out in (0 is the first), or −1: still in, or not in the match. */
  out: number;
  /** Their rank in the round they went out in (1 is first), or −1. It orders the match's results. */
  rank: number;
  /** Matches won in this room. */
  wins: number;
  /** A CPU added by `start` to fill the field; it leaves when the match ends. */
  filler: boolean;
}

/** One runner's line in a round's result. */
export interface RoundRow {
  id: string;
  name: string;
  color: string;
  cpu: CpuLevel | null;
  filler: boolean;
  /** 1 is first. */
  rank: number;
  /** Their time from the start to the line, in ticks, or −1: they didn't cross it. */
  time: number;
  /** How far along the course they got, 0 to 1. */
  far: number;
  /** They go through to the next round (in the final: they won). */
  through: boolean;
}

export interface RoundResult {
  /** Which round of the match (0 is the first), and how many it has. */
  round: number;
  of: number;
  /** Best first. */
  rows: RoundRow[];
}

/** One runner's line in the match's result. */
export interface MatchRow {
  id: string;
  name: string;
  color: string;
  cpu: CpuLevel | null;
  filler: boolean;
  /** 1 is the winner; then by the round they went out in, and how they ranked in it. */
  place: number;
  /** The round they went out in; the winner's is the final. */
  round: number;
}

export interface MatchResult {
  match: number;
  rows: MatchRow[];
  winnerId: string | null;
  /** One person against fillers: no win is counted. */
  solo: boolean;
}

export interface Timer {
  at: number;
  kind: "next";
}

export interface GameState extends BaseState<PlayerState, Settings> {
  phase: Phase;
  /** Matches started in this room. */
  match: number;
  /** Which round is on (0 is the first), and how many go through from each round of this match. */
  round: number;
  plan: number[];
  /** Counts every start of a round, restarts too: frames and inputs carry it, so stale ones are told apart. */
  run: number;
  /** This round's course (null between matches). */
  course: CourseSpec | null;
  /** This round's starting order: slots, front first. */
  grid: number[];
  /** The room's time at the round's tick 0 (null: no round on). */
  startAt: number | null;
  /** The round just run (shown in `interval`, and with the match's results). */
  roundResult: RoundResult | null;
  results: MatchResult | null;
  /** In `interval`: when the next round starts. */
  timer: Timer | null;
}

// ---------------------------------------------------------------------------------------------
// Messages.

export type ClientMsg =
  | LobbyMsg
  /** From tick `k` of round `run` on, my input is `b` (the sim's input bits). */
  | { t: "in"; run: number; k: number; b: number };

export type ServerMsg =
  | Exclude<RoomMsg<GameState>, { t: "welcome" }>
  | { t: "welcome"; you: string; state: GameState; log: LogEntry[]; now: number; snap: Frame | null }
  | Frame;

// ---------------------------------------------------------------------------------------------
// The frame: the whole round as numbers, every room tick.

/**
 * The whole round, except the course (built from `state.course`) and its hazards (where the tick
 * says). Positions and speeds are rounded to 0.01 and angles to 0.001, which a runner survives
 * well enough to be stepped on from.
 */
export interface Frame {
  t: "f";
  /** The round's run number, the world's tick, and its `go`, `deadline` and `end`. */
  run: number;
  k: number;
  go: number;
  dl: number;
  end: number;
  /** How many go through, and how many are across the line. */
  q: number;
  fin: number;
  /** Runners, `RUNNER_FIELDS` numbers each (see `runnerToNumbers`), slot first. */
  r: number[];
  /** Seesaws: angle and spin each. */
  s: number[];
  /** What happened since the last frame (the sim's events). */
  e: SimEvent[];
}

export const RUNNER_FIELDS = 23;

const r2 = (v: number): number => Math.round(v * 100) / 100;
const r3 = (v: number): number => Math.round(v * 1000) / 1000;

/** A runner as numbers: the order `runnerFromNumbers` reads. */
export function runnerToNumbers(r: Runner, out: number[] = []): number[] {
  out.push(
    r.slot,
    r2(r.x),
    r2(r.y),
    r2(r.vx),
    r2(r.vy),
    r3(r.a),
    r3(r.w),
    r.mode,
    r.t,
    r.face,
    r.last,
    r.coy,
    r.jbuf,
    r2(r.gvx),
    r2(r.gvy),
    r.safe,
    r.hit,
    r.still,
    r.flags,
    r.cp,
    r2(r.far),
    r.finish,
    r.place,
  );
  return out;
}

/**
 * Read a runner from numbers at `at`, into `into` if given. What isn't sent (the slope under it,
 * the seesaw it's on) stays as `into` had it; the next step finds it again.
 */
export function runnerFromNumbers(n: readonly number[], at = 0, into?: Runner): Runner {
  const r = into ?? newRunner(0, 0, 0);
  r.slot = n[at];
  r.x = n[at + 1];
  r.y = n[at + 2];
  r.vx = n[at + 3];
  r.vy = n[at + 4];
  r.a = n[at + 5];
  r.w = n[at + 6];
  r.mode = n[at + 7];
  r.t = n[at + 8];
  r.face = n[at + 9];
  r.last = n[at + 10];
  r.coy = n[at + 11];
  r.jbuf = n[at + 12];
  r.gvx = n[at + 13];
  r.gvy = n[at + 14];
  r.safe = n[at + 15];
  r.hit = n[at + 16];
  r.still = n[at + 17];
  r.flags = n[at + 18];
  r.cp = n[at + 19];
  r.far = n[at + 20];
  r.finish = n[at + 21];
  r.place = n[at + 22];
  return r;
}

/** Pack the world into a frame, with its events. It doesn't clear them: the room does, after sending. */
export function frameOf(world: World, run: number): Frame {
  const r: number[] = [];
  for (const o of world.runners) if (o) runnerToNumbers(o, r);
  return {
    t: "f",
    run,
    k: world.tick,
    go: world.go,
    dl: world.deadline,
    end: world.end,
    q: world.quota,
    fin: world.finished,
    r,
    s: world.saws.map(r3),
    e: world.events.slice(),
  };
}

/**
 * Unpack a frame into `world`, which must be on the frame's course (`newWorld(course, [], 0)` to
 * begin with). Its runners are reused, so the screen can keep hold of them. The frame's events
 * aren't put in `world.events`: read them from the frame.
 */
export function readFrame(frame: Frame, world: World): World {
  world.tick = frame.k;
  world.go = frame.go;
  world.deadline = frame.dl;
  world.end = frame.end;
  world.quota = frame.q;
  world.finished = frame.fin;
  const seen = new Set<number>();
  for (let at = 0; at + RUNNER_FIELDS <= frame.r.length; at += RUNNER_FIELDS) {
    const slot = frame.r[at];
    world.runners[slot] = runnerFromNumbers(frame.r, at, world.runners[slot] ?? undefined);
    seen.add(slot);
  }
  for (let s = 0; s < world.runners.length; s++) if (!seen.has(s)) world.runners[s] = null;
  for (let i = 0; i < world.saws.length; i++) world.saws[i] = frame.s[i] ?? 0;
  return world;
}

// ---------------------------------------------------------------------------------------------
// Small helpers for the room and the screen.

/** Who's in a slot, as a result row needs them. */
export type Who = Pick<PlayerState, "id" | "name" | "color" | "cpu" | "filler">;

/** A decided round's rows, best first, from the world and who's in each slot. */
export function roundRows(world: World, bySlot: readonly (Who | null | undefined)[]): RoundRow[] {
  const rows: RoundRow[] = [];
  for (const s of standings(world)) {
    const p = bySlot[s.slot];
    if (!p) continue;
    rows.push({
      id: p.id,
      name: p.name,
      color: p.color,
      cpu: p.cpu,
      filler: p.filler,
      rank: s.rank,
      time: s.finish >= 0 ? s.finish - world.go : -1,
      far: Math.round(progress(world.course, s.far) * 1000) / 1000,
      through: s.through,
    });
  }
  return rows;
}

/** 12.34 (seconds, from ticks), or a dash for no time. */
export function formatTime(ticks: number): string {
  if (ticks < 0) return "—";
  const cs = Math.round((ticks * 100) / TICK_HZ);
  const s = Math.floor(cs / 100);
  const m = Math.floor(s / 60);
  const ss = m > 0 ? String(s % 60).padStart(2, "0") : String(s);
  return `${m > 0 ? `${m}:` : ""}${ss}.${String(cs % 100).padStart(2, "0")}`;
}

/** 1st, 2nd, 3rd, 4th… */
export function ordinal(n: number): string {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}
