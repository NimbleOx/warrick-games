import type { BasePlayer, CpuLevel } from "@warrick/kit/shared/protocol";
import { randomSeed } from "@warrick/kit/shared/rng";
import { Lobby, baseState } from "@warrick/kit/worker/lobby";
import { newBudget, newGolfer, think, type Budget, type Golfer } from "../shared/ai";
import { MAX_BALLS, PLAYER_COLORS, STEPS_PER_ROOM_TICK, TICK_HZ, secs, ticksToMs } from "../shared/constants";
import { COURSE, holeAt } from "../shared/course";
import { checkpointOf, frameOf, restore } from "../shared/frame";
import { pickHoles, standings } from "../shared/match";
import {
  DEFAULT_SETTINGS,
  SETTING_CHOICES,
  type EndReason,
  type FrameMsg,
  type GameState,
  type HoleScore,
  type PlayerState,
  type ServerMsg,
} from "../shared/protocol";
import {
  FIN_AWAY,
  FIN_HOLED,
  FIN_STROKES,
  FIN_TIME,
  addBall,
  anyMoving,
  holeScore,
  isDone,
  isOver,
  newWorld,
  putt,
  puttProblem,
  removeBall,
  retire,
  stepWorld,
  timeUsed,
  type World,
} from "../shared/sim";

export { GameError, type GameIO } from "@warrick/kit/worker/lobby";

/** A putt a player sent, waiting for its tick. */
export interface QueuedPutt {
  pid: string;
  k: number;
  a: number;
  p: number;
  n: number;
}

/** The hole being played: it changes 60 times a second, so it lives in memory only. */
export interface Live {
  world: World;
  /** The CPU golfers, by slot (null for a human). */
  golfers: (Golfer | null)[];
  /** Each human's putts waiting for their tick, by slot, in tick order. */
  queues: QueuedPutt[][];
  /** The CPU golfers' trial putts for this room tick, between them. */
  budget: Budget;
  /** Which golfer thinks first this room tick (it turns, so nobody always gets the budget first). */
  turn: number;
  /** The room's time the last frame went. */
  lastFrameAt: number;
  /** The world's tick at which the next checkpoint is due. */
  nextSave: number;
  /** The world's tick at which the away golfers' holes end (−1: nobody's away). */
  awayTick: number;
}

/** The state keeps a checkpoint this often, in ticks. */
export const CHECKPOINT_TICKS = secs(2);
/** Further than this behind its clock, the world moves the clock on rather than sprint. */
export const MAX_CATCHUP_TICKS = 12;
/** With every ball at rest, a frame goes this often. */
export const IDLE_FRAME_MS = 500;
/** Everyone still playing away: their holes end this long after. */
export const AWAY_MS = 10_000;
export const AWAY_TICKS = secs(AWAY_MS / 1000);
/** The scorecard's pause between holes. */
export const SCORECARD_MS = 8000;
/** A putt stamped further ahead of the world than this is played now. */
export const PUTT_AHEAD_TICKS = secs(2);
/** Most putts a player may have waiting (one ball: a couple is plenty). */
export const MAX_QUEUE = 3;
/** The CPU golfers a solo player gets. */
export const SOLO_LEVELS: readonly CpuLevel[] = ["easy", "normal", "hard"];

const CPU_NAMES = ["Bogey", "Divot", "Chip", "Caddie", "Birdie", "Fairway", "Mulligan", "Wedge", "Dimple", "Gimme"];

const WHY: Record<number, EndReason> = {
  [FIN_HOLED]: "holed",
  [FIN_STROKES]: "strokes",
  [FIN_TIME]: "time",
  [FIN_AWAY]: "away",
};

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

export function newGameState(code: string, now: number): GameState {
  return {
    ...baseState(code, now, DEFAULT_SETTINGS),
    phase: "lobby",
    match: 0,
    course: COURSE.id,
    holes: [],
    holeNo: 0,
    run: 0,
    startAt: null,
    card: {},
    saved: null,
    awayAt: null,
    phaseDeadline: null,
    timer: null,
    results: null,
  };
}

/**
 * Tee Off's rules on top of the kit's lobby: starting a match (CPU golfers for a solo player),
 * each hole (stepping the world on the room's tick, the putts, the CPU golfers, players away),
 * the scorecard between holes, the results, checkpoints and recovering a hole lost to a restart.
 */
export class Game extends Lobby<GameState, ServerMsg, Live> {
  protected readonly choices = SETTING_CHOICES;
  protected readonly colors = PLAYER_COLORS;
  protected readonly cpuNames = CPU_NAMES;
  protected readonly maxPlayers = MAX_BALLS;

  protected createPlayer(base: BasePlayer): PlayerState {
    return { ...base, slot: -1, wins: 0, auto: false };
  }

  protected betweenRounds(): boolean {
    return this.s.phase === "lobby" || this.s.phase === "results";
  }

  protected resetForLobby(): void {
    const s = this.s;
    for (const p of [...s.players]) if (p.auto) this.removePlayer(p.id);
    for (const p of s.players) p.slot = -1;
    s.holes = [];
    s.holeNo = 0;
    s.card = {};
    s.results = null;
    this.clearHole();
  }

  /** Golfers with a ball in this match, in slot order. */
  get seated(): PlayerState[] {
    return this.s.players.filter((p) => !p.spectator && p.slot >= 0).sort((a, b) => a.slot - b.slot);
  }

  // ---------------------------------------------------------------- starting

  /** Start a match, from the lobby or from the last one's results. */
  start(byId: string): void {
    this.beginStart(byId, 1, "golfers");
    const s = this.s;
    for (const p of [...s.players]) if (p.auto) this.removePlayer(p.id);
    this.promoteSpectators();
    const solo = this.participants.length === 1;
    if (solo) for (const level of SOLO_LEVELS) this.addAuto(level);

    s.match++;
    this.participants.forEach((p, i) => (p.slot = i));
    for (const p of s.players) if (p.spectator) p.slot = -1;
    s.course = COURSE.id;
    s.holes = pickHoles(s.settings.holes, COURSE.holes.length, randomSeed());
    s.holeNo = 0;
    s.card = {};
    s.results = null;
    const holes = plural(s.holes.length, "hole");
    this.event(
      solo
        ? `Match ${s.match}: ${this.participants.find((p) => !p.auto)!.name} against three CPU golfers, ${holes}`
        : `Match ${s.match}: ${plural(this.participants.length, "golfer")}, ${holes}`,
    );
    this.startHole();
  }

  private addAuto(level: CpuLevel): void {
    if (this.participants.length >= this.maxPlayers) return;
    const used = new Set(this.s.players.map((p) => p.name));
    const name = `CPU ${this.cpuNames.find((n) => !used.has(`CPU ${n}`)) ?? this.s.nextPlayerNum}`;
    const p = this.newPlayer(`p${this.s.nextPlayerNum++}`, name, level);
    p.auto = true;
    this.s.players.push(p);
  }

  /** The match's hole `holeNo` opens: a new world, its countdown, the state and then a first frame. */
  private startHole(): void {
    const s = this.s;
    const now = this.io.now();
    const world = newWorld(
      holeAt(s.holes[s.holeNo]),
      this.seated.map((p) => p.slot),
      { bump: s.settings.bump },
    );
    s.phase = "playing";
    s.run++;
    s.startAt = now;
    s.phaseDeadline = null;
    s.timer = null;
    s.awayAt = null;
    s.saved = checkpointOf(world);
    this.live = this.newLive(world, now);
    this.updateAway();
    this.touch();
    this.outbox.push({ t: "state", state: s, now });
    this.sendFrame();
  }

  private newLive(world: World, now: number): Live {
    const golfers = Array<Golfer | null>(MAX_BALLS).fill(null);
    for (const p of this.seated) if (p.cpu && world.balls[p.slot]) golfers[p.slot] = newGolfer(p.cpu, randomSeed());
    return {
      world,
      golfers,
      queues: Array.from({ length: MAX_BALLS }, () => []),
      budget: newBudget(),
      turn: 0,
      lastFrameAt: now,
      nextSave: world.tick + CHECKPOINT_TICKS,
      awayTick: -1,
    };
  }

  /**
   * The room restarted (or hibernated) mid-hole and the world was lost: build it again from the
   * checkpoint and carry the clock on from there. With no checkpoint, the hole starts again.
   */
  recover(): void {
    const s = this.s;
    if (s.phase !== "playing" || this.live) return;
    const n = s.holeNo + 1;
    const saved = s.saved;
    if (!saved) {
      this.event(`The server restarted, so hole ${n} starts again`);
      this.startHole();
      return;
    }
    const now = this.io.now();
    const world = newWorld(holeAt(s.holes[s.holeNo]), [], { bump: s.settings.bump });
    restore(saved, world);
    // Only the golfers still seated (a leaver's ball may be in the checkpoint), and every one of them.
    const slots = new Set(this.seated.map((p) => p.slot));
    for (let slot = 0; slot < MAX_BALLS; slot++) {
      if (world.balls[slot] && !slots.has(slot)) removeBall(world, slot);
      else if (!world.balls[slot] && slots.has(slot)) addBall(world, slot);
    }
    s.startAt = now - ticksToMs(world.tick);
    s.run++;
    const live = this.newLive(world, now);
    if (s.awayAt !== null) {
      live.awayTick = Math.max(world.tick, Math.ceil(((s.awayAt - s.startAt) * TICK_HZ) / 1000));
    }
    this.live = live;
    this.updateAway();
    this.event(`The server restarted: hole ${n} goes on from a moment ago`);
    this.touch();
    this.outbox.push({ t: "state", state: s, now });
    this.sendFrame();
  }

  // ---------------------------------------------------------------- putts

  /** Player `pid` putted at tick `k`: angle `a`, power `p`, their putt `n`. */
  putt(pid: string, k: unknown, a: unknown, p: unknown, n: unknown): void {
    if (!finite(k) || !finite(a) || !finite(p) || !finite(n)) return;
    const player = this.player(pid);
    if (!player || player.cpu) return;
    const no = (why: string): void => {
      this.direct.push({ pid, msg: { t: "no", n, why } });
    };
    const live = this.live;
    if (player.spectator || player.slot < 0) return no("You're watching: you'll play from the next match");
    if (this.s.phase !== "playing" || !live) return no("This hole is over");
    const world = live.world;
    if (!world.balls[player.slot]) return no(puttProblem(world, player.slot) ?? "You have no ball on this hole");
    const q = live.queues[player.slot];
    if (q.length >= MAX_QUEUE) return no("Too many putts at once");
    // Too far ahead is nonsense: play it now. One for a tick already gone is played on the next step.
    const tick = k > world.tick + PUTT_AHEAD_TICKS ? world.tick : Math.floor(k);
    let at = q.length;
    while (at > 0 && q[at - 1].k > tick) at--;
    q.splice(at, 0, { pid, k: tick, a, p, n });
  }

  /** Play the queued putts whose tick has come; refused ones are answered to their sender. */
  private playQueued(live: Live): void {
    const world = live.world;
    for (let slot = 0; slot < MAX_BALLS; slot++) {
      const q = live.queues[slot];
      while (q.length && q[0].k <= world.tick) {
        const e = q.shift()!;
        if (!putt(world, slot, e.a, e.p)) {
          const why = puttProblem(world, slot) ?? "That putt couldn't be played";
          this.direct.push({ pid: e.pid, msg: { t: "no", n: e.n, why } });
        }
      }
    }
  }

  // ---------------------------------------------------------------- the hole

  /**
   * One room tick: the CPU golfers think, the world steps to the clock (playing the putts as their
   * ticks come), a frame goes if there's news, a checkpoint now and then, and the hole ends when
   * every ball is done.
   */
  tick(): void {
    const live = this.live;
    const s = this.s;
    if (!live || s.phase !== "playing" || s.startAt === null) return;
    const world = live.world;
    const now = this.io.now();
    let target = Math.floor(((now - s.startAt) * TICK_HZ) / 1000);
    if (target - world.tick > MAX_CATCHUP_TICKS) {
      // Far behind (the loop stopped, or a slow moment): move the clock on rather than sprint.
      s.startAt = now - ticksToMs(world.tick + STEPS_PER_ROOM_TICK);
      target = world.tick + STEPS_PER_ROOM_TICK;
      if (live.awayTick >= 0) s.awayAt = s.startAt + ticksToMs(live.awayTick);
      this.touch();
    }

    this.think(live);
    while (world.tick < target && !isOver(world)) {
      this.playQueued(live);
      if (live.awayTick >= 0 && world.tick >= live.awayTick) this.retireAway(live);
      if (isOver(world)) break;
      stepWorld(world);
    }
    this.updateAway();

    if (isOver(world)) return this.endHole();
    if (anyMoving(world) || world.events.length || now - live.lastFrameAt >= IDLE_FRAME_MS) this.sendFrame();
    if (world.tick >= live.nextSave) {
      s.saved = checkpointOf(world);
      live.nextSave = world.tick + CHECKPOINT_TICKS;
      this.touch();
    }
  }

  /**
   * Each CPU golfer still playing thinks once, sharing a fresh budget. Whoever goes first turns
   * each tick, among those golfers only: the first thinkers can spend the whole budget, so a turn
   * that also counted empty seats would favour the lowest seat.
   */
  private think(live: Live): void {
    const world = live.world;
    live.budget.left = newBudget().left;
    const slots: number[] = [];
    for (let slot = 0; slot < MAX_BALLS; slot++) {
      const b = world.balls[slot];
      if (live.golfers[slot] && b && !isDone(b)) slots.push(slot);
    }
    if (!slots.length) return;
    live.turn = (live.turn + 1) % slots.length;
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[(live.turn + i) % slots.length];
      const choice = think(live.golfers[slot]!, world, slot, live.budget);
      if (choice) putt(world, slot, choice.angle, choice.power);
    }
  }

  /** The world as a frame to everyone, then its events cleared. */
  private sendFrame(): void {
    const live = this.live;
    if (!live) return;
    this.outbox.push(this.frameMsg(live.world, true));
    live.world.events = [];
    live.lastFrameAt = this.io.now();
  }

  private frameMsg(world: World, events: boolean): FrameMsg {
    const f = frameOf(world);
    if (!events) f.e = [];
    return { ...f, r: this.s.run };
  }

  /** The world now, without its events, for a welcome (null: no hole on). */
  snapshot(): FrameMsg | null {
    return this.live ? this.frameMsg(this.live.world, false) : null;
  }

  /**
   * Away: if every ball still in play is a human's who has gone, their holes end `AWAY_MS` later
   * (counted in world ticks, so it can't run out while the loop is stopped). One back cancels it.
   */
  private updateAway(): void {
    const live = this.live;
    const s = this.s;
    if (!live || s.phase !== "playing") return;
    const world = live.world;
    let playing = false;
    let away = true;
    for (const p of this.seated) {
      const b = world.balls[p.slot];
      if (!b || isDone(b)) continue;
      playing = true;
      if (p.cpu || p.connected) away = false;
    }
    if (playing && away) {
      if (live.awayTick < 0) {
        live.awayTick = world.tick + AWAY_TICKS;
        s.awayAt = (s.startAt ?? this.io.now()) + ticksToMs(live.awayTick);
        this.touch();
      }
    } else if (live.awayTick >= 0 || s.awayAt !== null) {
      live.awayTick = -1;
      s.awayAt = null;
      this.touch();
    }
  }

  private retireAway(live: Live): void {
    for (const p of this.seated) {
      if (!p.cpu && !p.connected) retire(live.world, p.slot, FIN_AWAY);
    }
    live.awayTick = -1;
    this.s.awayAt = null;
    this.touch();
  }

  /** Every ball is done: the last frame, the card, and the scorecard's pause. */
  private endHole(): void {
    const live = this.live;
    const s = this.s;
    if (!live) return;
    const world = live.world;
    this.sendFrame();
    for (const q of live.queues)
      for (const e of q) this.direct.push({ pid: e.pid, msg: { t: "no", n: e.n, why: "This hole is over" } });
    for (const p of this.seated) {
      const b = world.balls[p.slot];
      if (!b) continue;
      const score: HoleScore = {
        score: holeScore(world, b),
        strokes: b.strokes,
        why: WHY[b.why] ?? "time",
        ticks: timeUsed(world, b),
      };
      (s.card[p.id] ??= []).push(score);
    }
    this.clearHole();
    s.phase = "scorecard";
    s.phaseDeadline = this.io.now() + SCORECARD_MS;
    s.timer = { kind: "next", at: s.phaseDeadline };
    this.touch();
  }

  private clearHole(): void {
    const s = this.s;
    s.startAt = null;
    s.saved = null;
    s.awayAt = null;
    s.phaseDeadline = null;
    s.timer = null;
    this.live = null;
  }

  /** The scorecard's pause is over: the next hole, or the results. */
  onTimer(): void {
    const s = this.s;
    if (s.phase !== "scorecard" || !s.timer) return;
    if (s.holeNo + 1 < s.holes.length) {
      s.holeNo++;
      this.startHole();
    } else {
      this.finish();
    }
  }

  // ---------------------------------------------------------------- results

  private finish(): void {
    const s = this.s;
    const pars = s.holes.map((i) => holeAt(i).par);
    const rows = standings(s.players, s.card, pars);
    const [first, second] = rows;
    const winnerId = first && (!second || second.place > 1) ? first.id : null;
    const humans = rows.filter((r) => !r.cpu);
    const solo = humans.length === 1 && rows.every((r) => !r.cpu || r.auto);
    s.results = { match: s.match, holes: s.holes.slice(), pars, rows, winnerId, solo };
    if (winnerId && !solo) this.player(winnerId)!.wins++;
    if (winnerId) {
      this.event(`${first.name} wins match ${s.match} with ${plural(first.total, "stroke")}`);
    } else {
      const tied = rows.filter((r) => r.place === 1).map((r) => r.name);
      this.event(`Match ${s.match}: ${tied.join(" and ")} share first place`);
    }
    this.clearHole();
    s.phase = "results";
    this.touch();
  }

  // ---------------------------------------------------------------- players

  setConnected(id: string, connected: boolean): void {
    super.setConnected(id, connected);
    this.updateAway();
  }

  /** Leaving mid-match takes the ball, the card row and the slot out. */
  leave(id: string): void {
    const p = this.player(id);
    const s = this.s;
    const midMatch = s.phase === "playing" || s.phase === "scorecard";
    if (p && p.slot >= 0 && midMatch) {
      const live = this.live;
      if (live) {
        removeBall(live.world, p.slot);
        live.golfers[p.slot] = null;
        live.queues[p.slot] = [];
      }
      delete s.card[p.id];
      p.slot = -1;
    }
    super.leave(id);
    if (!midMatch) return;
    if (!this.seated.some((o) => !o.cpu)) {
      this.event(`Nobody is left playing, so match ${s.match} is over`);
      s.phase = "lobby";
      this.resetForLobby();
      this.promoteSpectators();
      this.touch();
      return;
    }
    if (s.phase === "playing" && this.live) {
      if (isOver(this.live.world)) this.endHole();
      else this.updateAway();
    }
  }
}
