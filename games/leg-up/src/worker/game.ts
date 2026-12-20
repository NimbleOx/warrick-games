import type { BasePlayer, CpuLevel } from "@warrick/kit/shared/protocol";
import { GameError, Lobby, baseState } from "@warrick/kit/worker/lobby";
import {
  AWAY_MS,
  CLEARED_MS,
  IN_JUMP,
  IN_MASK,
  MAX_CATCHUP_TICKS,
  PING_MS,
  PLAYER_COLORS,
  TICK_HZ,
  secs,
} from "../shared/constants";
import { buildLevel, starsFor } from "../shared/level";
import { LEVELS } from "../shared/levels";
import {
  DEFAULT_SETTINGS,
  SETTING_CHOICES,
  bestKey,
  type GameState,
  type PlayerState,
  type ServerMsg,
  type Snapshot,
  type Why,
} from "../shared/protocol";
import { newWorld, packState, playTicks, stepWorld } from "../shared/sim";
import type { Count, LevelDef, World } from "../shared/types";

export { GameError, type GameIO } from "@warrick/kit/worker/lobby";

/** The run being played: it changes 60 times a second, so it lives in memory only. */
export interface Live {
  world: World;
  /** Each character's queued inputs, by slot: [tick, bits] in tick order. */
  queues: [number, number][][];
  /** Each character's input as of the last step, by slot (what it holds until its next queued change): frames and snapshots carry it. */
  held: number[];
  /** The room's clock when this run began. */
  begunAt: number;
  /** When someone last restarted the level (carried from run to run). */
  restartAt: number;
  /** When each player last pinged (carried from run to run). */
  pings: Record<string, number>;
}

/** An input more than this far from the world's tick (either way) is nonsense, and dropped. */
export const INPUT_WINDOW_TICKS = secs(2);
/** Most inputs a character may have waiting. Past it, the oldest applies at once. */
export const MAX_QUEUE = 64;
/** At most one restart this often, in each room. */
export const RESTART_MS = 3000;
/** An alarm can fire a moment early (the kit counts 25 ms as due): a deadline this close has come. */
const EARLY_MS = 50;

/** The levels the room plays: `LEVELS`, unless a test swaps them. */
let levelList: readonly LevelDef[] = LEVELS;

/** Play these levels in place of `LEVELS` (null: back to `LEVELS`). For tests only. */
export function setLevelsForTest(list: readonly LevelDef[] | null): void {
  levelList = list ?? LEVELS;
}

export function newGameState(code: string, now: number): GameState {
  return {
    ...baseState(code, now, DEFAULT_SETTINGS),
    phase: "lobby",
    level: 0,
    reached: 0,
    best: {},
    run: 0,
    count: 2,
    solo: false,
    seats: [],
    startAt: null,
    why: null,
    cleared: null,
    phaseDeadline: null,
  };
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const names = (list: string[]): string =>
  list.length <= 1 ? (list[0] ?? "") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`;

/**
 * Leg Up's rules on top of the kit's lobby: starting a level (for 2 to 4, or one player with two
 * characters), stepping the world on the room's tick with everyone's queued inputs, starting the
 * level again whenever the number of players changes (someone joins, leaves, drops out too long
 * or comes back, or the world was lost to a restart), clearing a level (times, stars, the room's
 * best and how far it has got), and moving on to the next one or the results.
 */
export class Game extends Lobby<GameState, ServerMsg, Live> {
  protected readonly choices = SETTING_CHOICES;
  protected readonly colors = PLAYER_COLORS;
  protected readonly maxPlayers = 4;

  protected createPlayer(base: BasePlayer): PlayerState {
    return { ...base, slot: -1, awaySince: null };
  }

  /** The level list, and the level on (a saved index past its end, from a longer list, is its last). */
  private get levels(): readonly LevelDef[] {
    return levelList;
  }

  private get def(): LevelDef {
    return this.levels[Math.min(this.s.level, this.levels.length - 1)];
  }

  private get lastLevel(): number {
    return this.levels.length - 1;
  }

  // ---------------------------------------------------------------- the lobby

  /** Start the level picked, from the lobby or the results. */
  start(byId: string): void {
    this.requireHost(byId);
    if (this.s.phase !== "lobby" && this.s.phase !== "results") throw new GameError("A level is on already");
    this.beginStart(byId, 1);
    const by = this.player(byId)!;
    this.startRun(null);
    this.event(`${by.name} started ${this.levelName()}`);
  }

  addCpu(_byId: string, _level: CpuLevel): void {
    throw new GameError("Leg Up has no CPU players: it takes friends. Share the code!");
  }

  /** Play level `i`: in the lobby it's the one to start on; any other time it starts now. */
  pickLevel(byId: string, i: unknown): void {
    this.requireLevelHost(byId, "Only the host picks the level");
    const s = this.s;
    if (!Number.isInteger(i) || (i as number) < 0 || (i as number) > this.lastLevel) throw new GameError("There's no such level");
    if ((i as number) > s.reached) throw new GameError("Clear the levels before it first");
    s.level = i as number;
    if (s.phase === "lobby") return this.touch();
    const by = this.player(byId)!;
    if (s.phase === "results") this.beginStart(byId, 1);
    this.startRun({ kind: "picked", name: by.name });
    this.event(`${by.name} picked ${this.levelName()}`);
  }

  /** In `cleared`: on to the next level now (or the results, after the last). */
  next(byId: string): void {
    this.requireLevelHost(byId, "Only the host can move on: the next level starts by itself in a moment");
    if (this.s.phase !== "cleared") throw new GameError("Not right now");
    this.advance();
  }

  /** Start this level again. Anyone playing can, once every `RESTART_MS` in the room. */
  restart(byId: string): void {
    const p = this.player(byId);
    if (!p || p.spectator || p.slot < 0) throw new GameError("Only the players can restart the level");
    if (this.s.phase !== "playing") throw new GameError("Not right now");
    const now = this.io.now();
    const at = this.live?.restartAt ?? 0;
    if (now - at < RESTART_MS) throw new GameError("It was only just restarted: give it a moment");
    this.startRun({ kind: "restart", name: p.name });
    this.live!.restartAt = now;
    this.event(`${p.name} restarted the level`);
  }

  /** "Over here!" on one of this player's characters, at most once every `PING_MS` each. */
  ping(pid: string, slot: unknown): void {
    const live = this.live;
    const s = this.s;
    const p = this.player(pid);
    if (!live || s.phase !== "playing" || !p || p.spectator || p.slot < 0) return;
    const mine = s.solo ? [0, 1] : [p.slot];
    const at = typeof slot === "number" && mine.includes(slot) ? slot : mine[0];
    const now = this.io.now();
    if (now - (live.pings[pid] ?? -Infinity) < PING_MS) return;
    live.pings[pid] = now;
    this.outbox.push({ t: "here", slot: at, id: pid });
  }

  /** Back to the lobby (the kit's, from the results). */
  protected resetForLobby(): void {
    const s = this.s;
    s.startAt = null;
    s.why = null;
    s.cleared = null;
    s.phaseDeadline = null;
    s.seats = [];
    for (const p of s.players) {
      p.slot = -1;
      p.awaySince = null;
    }
    this.live = null;
  }

  /** `requireHost`, with a message that says what only the host can do. */
  private requireLevelHost(byId: string, why: string): void {
    try {
      this.requireHost(byId);
    } catch (err) {
      if (err instanceof GameError) throw new GameError(why);
      throw err;
    }
  }

  // ---------------------------------------------------------------- runs

  /**
   * A new run of `s.level` for everyone who plays now: the watchers get any free seats, and those
   * who dropped out longer than `AWAY_MS` ago sit it out. Nobody to play: back to the lobby.
   * `arriving` is here, though their socket isn't the room's yet (they're mid-hello).
   */
  private startRun(why: Why | null, arriving?: string): void {
    const s = this.s;
    const now = this.io.now();
    const here = (id: string) => id === arriving || this.io.isConnected(id);
    // Watchers who are here take any free seats.
    for (const p of s.players) {
      if (p.spectator && !p.cpu && here(p.id) && this.participants.length < this.maxPlayers) p.spectator = false;
    }
    const plays = (p: PlayerState) => !p.spectator && (here(p.id) || (p.awaySince !== null && now - p.awaySince < AWAY_MS));
    const playing = s.players.filter(plays);
    for (const p of s.players) {
      p.slot = -1;
      if (!plays(p)) p.awaySince = null;
    }
    if (!playing.length) {
      this.event("Everyone has gone, so it's back to the lobby");
      s.phase = "lobby";
      this.resetForLobby();
      this.touch();
      return;
    }

    const solo = playing.length === 1;
    const count = (solo ? 2 : playing.length) as Count;
    playing.forEach((p, i) => (p.slot = solo ? 0 : i));
    const old = this.live;
    const world = newWorld(buildLevel(this.def, count));
    this.live = {
      world,
      queues: Array.from({ length: count }, () => []),
      held: Array<number>(count).fill(0),
      begunAt: now,
      restartAt: old?.restartAt ?? 0,
      pings: old?.pings ?? {},
    };
    s.phase = "playing";
    s.run++;
    s.count = count;
    s.solo = solo;
    s.seats = solo ? [playing[0].id, playing[0].id] : playing.map((p) => p.id);
    s.startAt = now;
    s.why = why;
    s.cleared = null;
    s.phaseDeadline = null;
    // Only the newest run goes out: the state it carries is the state at the end of this action.
    this.outbox = this.outbox.filter((m) => m.t !== "run" && m.t !== "f");
    this.outbox.push({ t: "run", snap: this.snapshot()!, state: s, now });
    this.touch();
  }

  /**
   * The room restarted mid-level (a deploy) and the world was lost: the level starts again, for
   * everyone who was playing it.
   */
  recover(): void {
    if (this.s.phase !== "playing" || this.live) return;
    this.startRun({ kind: "deploy", name: "" });
    this.event(`The server restarted, so ${this.levelName()} starts again`);
  }

  /** The run on now, as someone just arriving needs it (null: none). */
  snapshot(): Snapshot | null {
    const live = this.live;
    const s = this.s;
    if (!live || (s.phase !== "playing" && s.phase !== "cleared")) return null;
    return { run: s.run, level: s.level, count: s.count, k: live.world.tick, s: packState(live.world), b: [...live.held] };
  }

  private levelName(): string {
    return `level ${Math.min(this.s.level, this.lastLevel) + 1}, ${this.def.name}`;
  }

  // ---------------------------------------------------------------- playing

  /** From tick `k` of run `run` on, this player's characters' inputs are `b` (one number each). */
  input(pid: string, run: unknown, k: unknown, b: unknown): void {
    const live = this.live;
    const s = this.s;
    const p = this.player(pid);
    if (!live || s.phase !== "playing" || !p || p.spectator || p.slot < 0 || run !== s.run) return;
    if (!Number.isInteger(k) || Math.abs((k as number) - live.world.tick) > INPUT_WINDOW_TICKS) return;
    const slots = s.solo ? [0, 1] : [p.slot];
    if (!Array.isArray(b) || b.length !== slots.length) return;
    if (!b.every((n) => Number.isInteger(n) && n >= 0 && n <= IN_MASK)) return;
    const tick = k as number;
    slots.forEach((slot, i) => {
      const q = live.queues[slot];
      if (!q) return;
      if (q.length >= MAX_QUEUE) live.held[slot] = q.shift()![1];
      // In tick order; an equal tick goes after (the later message is the newer input).
      let at = q.length;
      while (at > 0 && q[at - 1][0] > tick) at--;
      q.splice(at, 0, [tick, b[i] as number]);
    });
  }

  /**
   * One room tick: step the world up to the clock, send everyone the frame with the events since
   * the last, and clear the level once everyone is home. While none of the run's players is
   * connected, nothing steps: the level's clock waits for them.
   */
  tick(): void {
    const live = this.live;
    const s = this.s;
    if (!live || s.phase !== "playing" || s.startAt === null) return;
    if (!s.seats.some((id) => this.io.isConnected(id))) return;
    const world = live.world;
    const now = this.io.now();
    let target = Math.floor(((now - s.startAt) * TICK_HZ) / 1000);
    if (target - world.tick > MAX_CATCHUP_TICKS) {
      // Far behind (the loop stopped, everyone was away, or a slow moment): move the clock on
      // rather than sprint, as the screen's prediction (and `LoopbackRoom`) expects.
      s.startAt += ((target - world.tick - MAX_CATCHUP_TICKS) * 1000) / TICK_HZ;
      target = world.tick + MAX_CATCHUP_TICKS;
      this.touch();
    }
    while (world.tick < target && world.done === null) this.step(live);

    // Each event goes out once; the list is emptied in place (the sim may hold on to it).
    this.outbox.push({ t: "f", run: s.run, k: world.tick, s: packState(world), b: [...live.held], e: world.events.slice() });
    world.events.length = 0;
    if (world.done !== null) this.clear();
  }

  /** One step of the world, with each character's queued input. A character whose player is away stands still. */
  private step(live: Live): void {
    const s = this.s;
    const inputs = Array<number>(s.count).fill(0);
    for (let slot = 0; slot < s.count; slot++) {
      const p = this.player(s.seats[slot]);
      if (!p || p.awaySince !== null) {
        live.queues[slot] = [];
        live.held[slot] = 0;
        continue;
      }
      inputs[slot] = this.queued(live, slot);
    }
    stepWorld(live.world, inputs);
  }

  /**
   * The input for the character in `slot` this step: the newest queued entry whose tick has come
   * (or a late one), else what it held. A jump pressed and let go within the entries still counts,
   * once: it's on for this step, and off on the next. This is `LoopbackRoom`'s rule, which the
   * screen's prediction counts on.
   */
  private queued(live: Live, slot: number): number {
    const q = live.queues[slot];
    const tick = live.world.tick;
    let bits = live.held[slot];
    let pressed = 0;
    while (q.length && q[0][0] <= tick) {
      const b = q.shift()![1];
      pressed |= b & ~bits & IN_JUMP;
      bits = b;
    }
    live.held[slot] = bits;
    return bits | pressed;
  }

  /** Everyone is home: the time, the stars, the room's best and how far it has got. */
  private clear(): void {
    const s = this.s;
    const world = this.live!.world;
    const ticks = playTicks(world);
    const stars = starsFor(world.level, ticks);
    const key = bestKey(this.def.id, s.count, s.solo);
    const before = s.best[key]?.ticks ?? null;
    const best = before === null || ticks < before;
    if (best) {
      const who = [...new Set(s.seats)].map((id) => this.player(id)?.name ?? "?");
      s.best[key] = { ticks, stars, names: who };
    }
    s.cleared = { level: s.level, count: s.count, solo: s.solo, ticks, stars, before };
    s.reached = Math.max(s.reached, Math.min(s.level + 1, this.lastLevel));
    s.phase = "cleared";
    s.phaseDeadline = this.io.now() + CLEARED_MS;
    s.startAt = null;
    this.live!.queues = this.live!.queues.map(() => []);
    const time = (ticks / TICK_HZ).toFixed(1);
    this.event(`${this.def.name} cleared in ${time}s: ${plural(stars, "star")}${best && before !== null ? ", a new best!" : ""}`);
    this.touch();
  }

  /** After a cleared level: the next one, or the results after the last. */
  private advance(): void {
    const s = this.s;
    if (s.level >= this.lastLevel) {
      s.phase = "results";
      // The results' "play again" starts from the first level.
      s.level = 0;
      s.startAt = null;
      s.phaseDeadline = null;
      for (const p of s.players) {
        p.slot = -1;
        p.awaySince = null;
      }
      this.live = null;
      this.event("Every level cleared!");
      this.touch();
      return;
    }
    s.level++;
    this.startRun(null);
  }

  /** The alarm: a cleared level's time is up, or someone has been away too long. */
  onTimer(): void {
    const s = this.s;
    const now = this.io.now();
    const gone = s.players.filter((p) => p.awaySince !== null && now - p.awaySince >= AWAY_MS - EARLY_MS);
    if (gone.length) {
      for (const p of gone) {
        p.awaySince = null;
        p.slot = -1;
      }
      this.touch();
      if (s.phase === "playing") {
        const who = names(gone.map((p) => p.name));
        this.startRun({ kind: "away", name: who });
        if (s.phase === "playing") this.event(`${who} dropped out, so the level starts again without them`);
        return;
      }
    }
    if (s.phase === "cleared" && s.phaseDeadline !== null && now >= s.phaseDeadline - EARLY_MS) this.advance();
  }

  // ---------------------------------------------------------------- players coming and going

  /** Seat anyone who arrives mid-level while a seat is free (`addHuman` starts the level again for them). */
  protected joinMidGame(_p: PlayerState): boolean {
    return true;
  }

  /** Someone new mid-level with a seat: the level starts again with them. */
  addHuman(rawName: string): PlayerState {
    const p = super.addHuman(rawName);
    if (this.s.phase === "playing" && !p.spectator) this.startRun({ kind: "joined", name: p.name }, p.id);
    return p;
  }

  /** Leaving mid-level starts the level again without them (or back to the lobby, if nobody's left). */
  leave(id: string): void {
    const p = this.player(id);
    if (!p) return;
    const seated = p.slot >= 0 && this.s.seats.includes(id);
    super.leave(id);
    if (this.s.phase === "playing" && seated) this.startRun({ kind: "left", name: p.name });
  }

  /**
   * Dropping out mid-level (or while a cleared level shows) starts the away clock, and their
   * character stands still. Back in time, nothing restarts; back after being sat out, the level
   * starts again with them. Someone arriving to a room nobody was in starts everyone's away clock
   * afresh (and a cleared level's), so nobody is sat out for the time nobody was here to play.
   */
  setConnected(id: string, connected: boolean): void {
    const p = this.player(id);
    if (!p || p.cpu || p.connected === connected) return;
    const s = this.s;
    const now = this.io.now();
    if (connected && !s.players.some((o) => o.id !== id && this.io.isConnected(o.id))) {
      for (const o of s.players) if (o.awaySince !== null) o.awaySince = now;
      if (s.phase === "cleared" && s.phaseDeadline !== null) s.phaseDeadline = Math.max(s.phaseDeadline, now + CLEARED_MS);
    }
    super.setConnected(id, connected);
    const live = s.phase === "playing" || s.phase === "cleared";
    if (!connected) {
      if (live && p.slot >= 0 && !p.spectator) p.awaySince ??= now;
      return;
    }
    if (p.awaySince !== null) {
      p.awaySince = null;
      return;
    }
    if (s.phase === "playing" && !p.spectator && p.slot < 0) {
      this.startRun({ kind: "back", name: p.name });
      this.event(`${p.name} is back, so the level starts again with them`);
    }
  }
}
