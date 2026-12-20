import type { BasePlayer, CpuLevel } from "@warrick/kit/shared/protocol";
import { mulberry32, randomSeed, shuffle } from "@warrick/kit/shared/rng";
import { GameError, Lobby, baseState } from "@warrick/kit/worker/lobby";
import { drive, newPilot, type Pilot } from "../shared/ai";
import {
  CPU_NAMES,
  INTERVAL_MS,
  MAX_CATCHUP_TICKS,
  MAX_RUNNERS,
  PLAYER_COLORS,
  STEPS_PER_ROOM_TICK,
  TICK_HZ,
  roundPlan,
  secs,
} from "../shared/constants";
import { buildCourse, planCourse } from "../shared/course";
import {
  DEFAULT_SETTINGS,
  SETTING_CHOICES,
  frameOf,
  ordinal,
  roundRows,
  type Frame,
  type GameState,
  type MatchResult,
  type MatchRow,
  type PlayerState,
  type ServerMsg,
} from "../shared/protocol";
import { IN_DIVE, IN_JUMP, IN_MAX, isDone, newWorld, removeRunner, stepWorld, type World } from "../shared/sim";

export { GameError, type GameIO } from "@warrick/kit/worker/lobby";

/** The round being run: it changes 60 times a second, so it lives in memory only. */
export interface Live {
  world: World;
  /** CPU runners, by slot: every CPU's, and a stand-in for each human who has dropped out. */
  pilots: (Pilot | null)[];
  /** Each runner's queued inputs, by slot: [tick, bits] in tick order. */
  queues: [number, number][][];
  /** Each runner's input as of the last step, by slot (what it holds until its next queued change). */
  held: number[];
  /** The newest frame (for a welcome), without its events. */
  last: Frame | null;
}

/** An input more than this far from the world's tick (either way) is nonsense, and dropped. */
export const INPUT_WINDOW_TICKS = secs(2);
/** Most inputs a runner may have waiting. Past it, the oldest applies at once. */
export const MAX_QUEUE = 64;
/** The level of the CPU that runs for a human who has dropped out. */
const AWAY_LEVEL: CpuLevel = "normal";
/** Buttons that act on a press: one that came and went between two steps still counts, once. */
const PRESS_BITS = IN_JUMP | IN_DIVE;

/**
 * Where the room's random numbers come from: every course, grid and pilot seed. Tests replace
 * `next` to make a match repeat; nothing else should touch it.
 */
export const seeds = { next: (): number => randomSeed() };

export function newGameState(code: string, now: number): GameState {
  return {
    ...baseState(code, now, DEFAULT_SETTINGS),
    match: 0,
    round: 0,
    plan: [],
    run: 0,
    course: null,
    grid: [],
    startAt: null,
    roundResult: null,
    results: null,
    timer: null,
  };
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** "Ann", "Ann and Bo", "Ann, Bo and Cy". */
function listOf(names: string[]): string {
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/**
 * Last Legs' rules on top of the kit's lobby: starting a match (with CPUs filling the field), its
 * rounds (each a new course, the first few across the line going through), stepping the world on
 * the room's tick, the players' inputs, recovering a round lost to a restart, and the results.
 */
export class Game extends Lobby<GameState, ServerMsg, Live> {
  protected readonly choices = SETTING_CHOICES;
  protected readonly colors = PLAYER_COLORS;
  protected readonly cpuNames = CPU_NAMES;
  protected readonly maxPlayers = MAX_RUNNERS;

  protected createPlayer(base: BasePlayer): PlayerState {
    return { ...base, slot: -1, out: -1, rank: -1, wins: 0, filler: false };
  }

  protected betweenRounds(): boolean {
    return this.s.phase === "lobby" || this.s.phase === "results";
  }

  /** Everyone in this match who hasn't gone out. */
  private get running(): PlayerState[] {
    return this.participants.filter((p) => p.slot >= 0 && p.out < 0);
  }

  // ---------------------------------------------------------------- starting

  /** Start a match, from the lobby or from the last match's results. */
  start(byId: string): void {
    const s = this.s;
    const fill = Math.min(MAX_RUNNERS, s.settings.fill);
    if (fill === 0 && this.seatsAtStart() < 2) {
      // One player with fill Off can press the button: say why nothing happens, and what would.
      this.requireHost(byId);
      this.requireBetweenRounds();
      throw new GameError("Fill with CPUs is Off: turn it on, add a CPU, or wait for someone to join");
    }
    this.beginStart(byId, fill > 0 ? 1 : 2);
    this.removeFillers();
    while (this.participants.length < fill) this.addFiller(s.settings.cpuLevel);

    for (const p of s.players) {
      p.slot = -1;
      p.out = -1;
      p.rank = -1;
    }
    this.participants.forEach((p, i) => (p.slot = i));
    const runners = this.participants.length;
    s.plan = roundPlan(runners);
    s.match++;
    s.round = 0;
    s.results = null;
    s.roundResult = null;

    const fillers = this.participants.filter((p) => p.filler).length;
    const humans = this.participants.filter((p) => !p.cpu).length;
    const rounds = plural(s.plan.length, "round");
    this.event(
      humans === 1 && fillers === runners - 1
        ? `Match ${s.match}: solo against ${plural(fillers, "CPU")}, ${rounds}`
        : `Match ${s.match}: ${plural(runners, "runner")}, ${rounds}`,
    );
    this.startRound();
  }

  /** The next round of the match: a new course, and a shuffled grid of everyone still in. */
  private startRound(): void {
    const s = this.s;
    const left = this.running;
    if (left.length === 0) return this.abandon();
    // Everyone else left between rounds: the last one standing has won.
    if (left.length === 1 && s.round > 0) {
      s.round--;
      return this.finishMatch(left[0]);
    }
    s.course = planCourse(seeds.next(), s.round, s.plan.length);
    s.grid = shuffle(
      mulberry32(seeds.next()),
      left.map((p) => p.slot),
    );
    this.newLive();
    const course = this.live!.world.course;
    const quota = this.live!.world.quota;
    const what = s.round === s.plan.length - 1 ? "The final" : `Round ${s.round + 1} of ${s.plan.length}`;
    this.event(
      `${what}: ${listOf(course.sections.map((x) => x.name))}. ${
        quota === 1 ? "First across the line wins" : `The first ${quota} go through`
      }`,
    );
  }

  /** How many go through this round, from `n` runners: the plan's number, but never everyone. */
  private quota(n: number): number {
    return Math.max(1, Math.min(this.s.plan[this.s.round] ?? 1, n - 1));
  }

  /** A new world on `s.course` for the grid's runners who are still in, from a fresh countdown. */
  private newLive(): void {
    const s = this.s;
    const bySlot = new Map(this.running.map((p) => [p.slot, p]));
    const grid = s.grid.filter((slot) => bySlot.has(slot));
    const world = newWorld(buildCourse(s.course!), grid, this.quota(grid.length));
    const live: Live = {
      world,
      pilots: Array<Pilot | null>(MAX_RUNNERS).fill(null),
      queues: Array.from({ length: MAX_RUNNERS }, () => []),
      held: Array<number>(MAX_RUNNERS).fill(0),
      last: null,
    };
    for (const slot of grid) {
      const p = bySlot.get(slot)!;
      if (p.cpu) live.pilots[slot] = newPilot(p.cpu, seeds.next());
    }
    s.run++;
    live.last = { ...frameOf(world, s.run), e: [] };
    this.live = live;
    s.startAt = this.io.now();
    s.timer = null;
    s.phase = "racing";
    this.touch();
  }

  private addFiller(level: CpuLevel): void {
    const used = new Set(this.s.players.map((p) => p.name));
    const name = `CPU ${this.cpuNames.find((n) => !used.has(`CPU ${n}`)) ?? this.s.nextPlayerNum}`;
    const p = this.newPlayer(`p${this.s.nextPlayerNum++}`, name, level);
    p.filler = true;
    this.s.players.push(p);
  }

  private removeFillers(): void {
    for (const p of [...this.s.players]) if (p.filler) this.removePlayer(p.id);
  }

  // ---------------------------------------------------------------- the round

  /**
   * The room restarted mid-round and the world was lost: the same round again, on the same course
   * and grid, from a fresh countdown.
   */
  recover(): void {
    const s = this.s;
    if (s.phase !== "racing" || this.live) return;
    if (!s.course) {
      // Nothing to rebuild from (it can't happen, but a stuck round would be worse): a new course.
      this.startRound();
      return;
    }
    if (this.running.length === 0) return this.abandon();
    this.newLive();
    this.event(`The server restarted, so ${s.round === s.plan.length - 1 ? "the final" : `round ${s.round + 1}`} starts over`);
  }

  /** From tick `k` of round `run` on, this player's input is `b`. */
  input(pid: string, run: unknown, k: unknown, b: unknown): void {
    const live = this.live;
    const p = this.player(pid);
    if (!live || this.s.phase !== "racing" || !p || p.spectator || p.slot < 0 || p.out >= 0) return;
    if (run !== this.s.run || !Number.isInteger(k) || !Number.isInteger(b)) return;
    const tick = k as number;
    const bits = b as number;
    if (bits < 0 || bits > IN_MAX || Math.abs(tick - live.world.tick) > INPUT_WINDOW_TICKS) return;
    if (!live.world.runners[p.slot]) return;
    const q = live.queues[p.slot];
    if (q.length >= MAX_QUEUE) live.held[p.slot] = q.shift()![1];
    // In tick order; an equal tick goes after (the later message is the newer input).
    let at = q.length;
    while (at > 0 && q[at - 1][0] > tick) at--;
    q.splice(at, 0, [tick, bits]);
  }

  /** The newest frame, for a welcome (null: no round on). */
  snapshot(): Frame | null {
    return this.live?.last ?? null;
  }

  /** One room tick: step the world up to the clock, send everyone the frame, and end the round once it's done. */
  tick(): void {
    const live = this.live;
    const s = this.s;
    if (!live || s.phase !== "racing" || s.startAt === null) return;
    const world = live.world;
    const now = this.io.now();
    let target = Math.floor(((now - s.startAt) * TICK_HZ) / 1000);
    if (target - world.tick > MAX_CATCHUP_TICKS) {
      // Far behind (the loop stopped, or a slow moment): move the clock on rather than sprint.
      s.startAt = now - Math.ceil(((world.tick + STEPS_PER_ROOM_TICK) * 1000) / TICK_HZ);
      target = world.tick + STEPS_PER_ROOM_TICK;
      this.touch();
    }
    while (world.tick < target && !isDone(world)) this.step(live);

    const frame = frameOf(world, s.run);
    this.outbox.push(frame);
    live.last = { ...frame, e: [] };
    world.events = [];
    if (isDone(world)) this.roundOver();
  }

  /** One step of the world, with each runner's input: queued, or from its pilot. */
  private step(live: Live): void {
    const world = live.world;
    const inputs = Array<number>(MAX_RUNNERS).fill(0);
    for (const p of this.participants) {
      const slot = p.slot;
      if (slot < 0 || !world.runners[slot]) continue;
      if (!p.cpu) {
        const here = this.io.isConnected(p.id);
        if (here && live.pilots[slot]) live.pilots[slot] = null;
        if (!here && !live.pilots[slot]) {
          // Dropped out: a CPU runs until they're back, from a clean slate.
          live.pilots[slot] = newPilot(AWAY_LEVEL, seeds.next());
          live.queues[slot] = [];
          live.held[slot] = 0;
        }
      }
      const pilot = live.pilots[slot];
      inputs[slot] = pilot ? drive(pilot, world, slot) : this.queued(live, slot);
    }
    stepWorld(world, inputs);
  }

  /**
   * The input for the runner in `slot` this step: the newest queued entry whose tick has come (or
   * a late one), else what it held. A press of jump or dive that came and went within the entries
   * counts once: the button is on for this step, and the runner's last input loses it, so the
   * step sees a fresh press.
   */
  private queued(live: Live, slot: number): number {
    const q = live.queues[slot];
    const tick = live.world.tick;
    let bits = live.held[slot];
    let pressed = 0;
    while (q.length && q[0][0] <= tick) {
      const b = q.shift()![1];
      pressed |= b & ~bits & PRESS_BITS;
      bits = b;
    }
    live.held[slot] = bits;
    if (!pressed) return bits;
    const runner = live.world.runners[slot];
    if (runner) runner.last &= ~pressed;
    return bits | pressed;
  }

  // ---------------------------------------------------------------- the end of a round

  private roundOver(): void {
    const s = this.s;
    const world = this.live!.world;
    const bySlot = Array<PlayerState | null>(MAX_RUNNERS).fill(null);
    for (const p of this.running) bySlot[p.slot] = p;
    const rows = roundRows(world, bySlot);
    s.roundResult = { round: s.round, of: s.plan.length, rows };

    for (const row of rows) {
      if (row.through) continue;
      const p = this.player(row.id)!;
      p.out = s.round;
      p.rank = row.rank;
    }
    // Anyone still in without a runner (it can't happen, but nobody may be left hanging) is out last.
    for (const p of this.running) {
      if (rows.some((row) => row.id === p.id)) continue;
      p.out = s.round;
      p.rank = rows.length + 1;
    }

    const through = rows.filter((row) => row.through);
    const last = s.round >= s.plan.length - 1 || through.length <= 1;
    if (!last) {
      const out = rows.filter((row) => !row.through);
      this.event(
        `${listOf(through.map((row) => row.name))} go through${out.length ? `; ${listOf(out.map((row) => row.name))} ${out.length === 1 ? "is" : "are"} out` : ""}`,
      );
    }
    if (last && through.length) {
      this.finishMatch(this.player(through[0].id)!);
      return;
    }
    if (last) return this.abandon();
    s.phase = "interval";
    s.startAt = null;
    s.timer = { kind: "next", at: this.io.now() + INTERVAL_MS };
    this.live = null;
    this.touch();
  }

  /** The interval is over: the next round. */
  onTimer(): void {
    const s = this.s;
    if (s.phase !== "interval") return;
    s.round++;
    this.startRound();
  }

  /** The match is won: its results, and the fillers go. */
  private finishMatch(winner: PlayerState): void {
    const s = this.s;
    const others = this.participants.filter((p) => p.slot >= 0 && p.id !== winner.id);
    others.sort((a, b) => b.out - a.out || a.rank - b.rank || a.slot - b.slot);
    const row = (p: PlayerState, place: number, round: number): MatchRow => ({
      id: p.id,
      name: p.name,
      color: p.color,
      cpu: p.cpu,
      filler: p.filler,
      place,
      round,
    });
    const rows = [row(winner, 1, s.round), ...others.map((p, i) => row(p, i + 2, p.out))];

    // One player against the fillers: nobody to beat, so no win is counted.
    const humans = rows.filter((r) => !r.cpu);
    const solo = humans.length === 1 && rows.every((r) => !r.cpu || r.filler);
    const result: MatchResult = { match: s.match, rows, winnerId: winner.id, solo };
    if (solo) {
      const me = humans[0];
      this.event(
        me.place === 1
          ? `${me.name} won the match against ${plural(rows.length - 1, "CPU")}!`
          : `${me.name} finished ${ordinal(me.place)} of ${rows.length}`,
      );
    } else {
      winner.wins++;
      this.event(`${winner.name} wins match ${s.match}!`);
    }

    this.removeFillers();
    this.clearMatch();
    s.results = result;
    s.phase = "results";
    this.touch();
  }

  /** Nobody is left running: back to the lobby. */
  private abandon(): void {
    this.s.phase = "lobby";
    this.resetForLobby();
    this.promoteSpectators();
    this.event("Nobody is left in the match, so it's back to the lobby");
    this.touch();
  }

  /** Everything of a match but its results. */
  private clearMatch(): void {
    const s = this.s;
    for (const p of s.players) {
      p.slot = -1;
      p.out = -1;
      p.rank = -1;
    }
    s.startAt = null;
    s.course = null;
    s.grid = [];
    s.timer = null;
    this.live = null;
  }

  // ---------------------------------------------------------------- players

  /** Someone who arrives mid-match takes a seat in the lobby and watches until the next match. */
  protected joinMidGame(p: PlayerState): boolean {
    p.slot = -1;
    p.out = -1;
    p.rank = -1;
    return true;
  }

  /** Leaving takes the runner out, and the player out of the match. */
  leave(id: string): void {
    const p = this.player(id);
    const inMatch = !this.betweenRounds() && !!p && p.slot >= 0 && p.out < 0;
    if (inMatch) this.dropRunner(p.slot);
    super.leave(id);
    if (inMatch && this.running.length === 0) this.abandon();
  }

  protected resetForLobby(): void {
    this.removeFillers();
    this.clearMatch();
    const s = this.s;
    s.results = null;
    s.roundResult = null;
    s.plan = [];
    s.round = 0;
  }

  private dropRunner(slot: number): void {
    const live = this.live;
    if (!live) return;
    const world = live.world;
    removeRunner(world, slot);
    live.pilots[slot] = null;
    live.queues[slot] = [];
    live.held[slot] = 0;
    // Never everyone through: with fewer runners, fewer places.
    if (world.end < 0) {
      const left = world.runners.filter(Boolean).length;
      world.quota = Math.max(1, Math.min(world.quota, left - 1));
    }
  }
}
