import type { BasePlayer, CpuLevel } from "@warrick/kit/shared/protocol";
import { randomSeed } from "@warrick/kit/shared/rng";
import { GameError, Lobby, baseState } from "@warrick/kit/worker/lobby";
import { drive, newPilot, type Pilot } from "../shared/ai";
import { arenaById } from "../shared/arenas";
import {
  CHECKPOINT_TICKS,
  CPU_NAMES,
  MAX_CATCHUP_TICKS,
  MAX_KARTS,
  PLAYER_COLORS,
  STEPS_PER_ROOM_TICK,
  TICK_HZ,
  secs,
} from "../shared/constants";
import {
  DEFAULT_SETTINGS,
  SETTING_CHOICES,
  frameOf,
  roundTicks,
  type Checkpoint,
  type Frame,
  type GameState,
  type PlayerState,
  type ResultRow,
  type RoundResult,
  type ServerMsg,
} from "../shared/protocol";
import { IN_USE, addKart, compareScores, isOver, newWorld, removeKart, stepWorld, ticksLeft, type World } from "../shared/sim";

export { GameError, type GameIO } from "@warrick/kit/worker/lobby";

/** The round being played: it changes 60 times a second, so it lives in memory only. */
export interface Live {
  world: World;
  /** CPU drivers, by slot: every CPU's, and a stand-in for each human who has dropped out. */
  pilots: (Pilot | null)[];
  /** Each kart's queued inputs, by slot: [tick, bits] in tick order. */
  queues: [number, number][][];
  /** Each kart's input as of the last step, by slot (what it holds until its next queued change). */
  held: number[];
  /** The newest frame (for a welcome), without its events. */
  last: Frame | null;
  /** The world's tick at which the next checkpoint is due. */
  nextSave: number;
}

/** An input more than this far from the world's tick (either way) is nonsense, and dropped. */
export const INPUT_WINDOW_TICKS = secs(2);
/** Most inputs a kart may have waiting. Past it, the oldest applies at once. */
export const MAX_QUEUE = 64;
/** The highest input: gas, brake, use and the steering, 8 bits in all. */
const MAX_BITS = 255;
/** The level of the CPU that drives a kart whose player has dropped out. */
const AWAY_LEVEL: CpuLevel = "normal";

export function newGameState(code: string, now: number): GameState {
  return {
    ...baseState(code, now, DEFAULT_SETTINGS),
    round: 0,
    arena: DEFAULT_SETTINGS.arena,
    startAt: null,
    saved: null,
    results: null,
  };
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

function emptyLive(world: World): Live {
  return {
    world,
    pilots: Array<Pilot | null>(MAX_KARTS).fill(null),
    queues: Array.from({ length: MAX_KARTS }, () => []),
    held: Array<number>(MAX_KARTS).fill(0),
    last: { ...frameOf(world), e: [] },
    nextSave: CHECKPOINT_TICKS,
  };
}

/**
 * Fender Bender's rules on top of the kit's lobby: starting a round (with CPUs filling the
 * field), stepping the world on the room's tick, the players' inputs, seating players who arrive
 * mid-round, checkpoints and recovering a round lost to a restart, and the results.
 */
export class Game extends Lobby<GameState, ServerMsg, Live> {
  protected readonly choices = SETTING_CHOICES;
  protected readonly colors = PLAYER_COLORS;
  protected readonly cpuNames = CPU_NAMES;

  protected createPlayer(base: BasePlayer): PlayerState {
    return { ...base, slot: -1, wins: 0, filler: false };
  }

  // ---------------------------------------------------------------- starting

  /** Start a round, from the lobby or from the last round's results. */
  start(byId: string): void {
    const s = this.s;
    const fill = Math.min(MAX_KARTS, s.settings.fill);
    if (fill === 0 && this.seatsAtStart() < 2) {
      // One player with fill Off can press the button: say why nothing happens, and what would.
      this.requireHost(byId);
      this.requireBetweenRounds();
      throw new GameError("Fill with CPUs is Off: turn it on, add a CPU, or wait for someone to join");
    }
    this.beginStart(byId, fill > 0 ? 1 : 2);
    this.removeFillers();
    while (this.participants.length < fill) this.addFiller(s.settings.cpuLevel);

    const arena = arenaById(s.settings.arena);
    s.round++;
    s.arena = arena.id;
    this.participants.forEach((p, i) => (p.slot = i));
    for (const p of s.players) if (p.spectator) p.slot = -1;
    this.newRound(roundTicks(s.settings), null);
    s.phase = "playing";
    s.saved = null;
    s.results = null;
    this.touch();

    const karts = this.participants.length;
    const fillers = this.participants.filter((p) => p.filler).length;
    const length = plural(s.settings.roundSeconds / 60, "minute");
    const humans = this.participants.filter((p) => !p.cpu).length;
    this.event(
      humans === 1 && fillers === karts - 1
        ? `Round ${s.round}: solo against ${plural(fillers, "CPU")} on ${arena.name}, ${length}. Go!`
        : `Round ${s.round} on ${arena.name}: ${plural(karts, "kart")}, ${length}. Go!`,
    );
  }

  /** A new world for the seated players, with `ticks` of play after its countdown and the scores in `saved`. */
  private newRound(ticks: number, saved: Checkpoint | null): void {
    const seated = this.participants.filter((p) => p.slot >= 0);
    const world = newWorld(
      arenaById(this.s.arena),
      seated.map((p) => p.slot),
      randomSeed(),
      ticks,
    );
    for (const p of seated) {
      const kart = world.karts[p.slot]!;
      const score = saved?.scores[p.id];
      if (score) {
        kart.kos = score.kos;
        kart.wrecks = score.wrecks;
      }
    }
    const live = emptyLive(world);
    for (const p of seated) if (p.cpu) live.pilots[p.slot] = newPilot(p.cpu, randomSeed());
    this.live = live;
    this.s.startAt = this.io.now();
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
   * The room restarted mid-round and the world was lost: a new one from the last checkpoint (the
   * scores and the play time left), with a fresh countdown and everyone at a spawn point.
   */
  recover(): void {
    const s = this.s;
    if (s.phase !== "playing" || this.live) return;
    const saved = s.saved;
    this.newRound(saved ? saved.left : roundTicks(s.settings), saved);
    this.event(
      saved
        ? `The server restarted: round ${s.round} goes on from a fresh countdown, scores as they were`
        : `The server restarted, so round ${s.round} starts over`,
    );
    this.touch();
  }

  /** From tick `k` on, this player's input is `b`. */
  input(pid: string, k: unknown, b: unknown): void {
    const live = this.live;
    const p = this.player(pid);
    if (!live || this.s.phase !== "playing" || !p || p.spectator || p.slot < 0) return;
    if (!Number.isInteger(k) || !Number.isInteger(b)) return;
    const tick = k as number;
    const bits = b as number;
    if (bits < 0 || bits > MAX_BITS || Math.abs(tick - live.world.tick) > INPUT_WINDOW_TICKS) return;
    if (!live.world.karts[p.slot]) return;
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

  /**
   * One room tick: step the world up to the clock, send everyone the frame, save a checkpoint now
   * and then, and finish the round when time's up.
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
      s.startAt = now - Math.ceil(((world.tick + STEPS_PER_ROOM_TICK) * 1000) / TICK_HZ);
      target = world.tick + STEPS_PER_ROOM_TICK;
      this.touch();
    }
    while (world.tick < target && !isOver(world)) this.step(live);

    const frame = frameOf(world);
    this.outbox.push(frame);
    live.last = { ...frame, e: [] };
    world.events = [];

    if (world.tick >= live.nextSave && !isOver(world)) {
      s.saved = this.checkpoint(world);
      live.nextSave = world.tick + CHECKPOINT_TICKS;
      this.touch();
    }
    if (isOver(world)) this.finish();
  }

  /** One step of the world, with each kart's input: queued, or from its pilot. */
  private step(live: Live): void {
    const world = live.world;
    const inputs = Array<number>(MAX_KARTS).fill(0);
    for (const p of this.participants) {
      const slot = p.slot;
      if (slot < 0 || !world.karts[slot]) continue;
      if (!p.cpu) {
        const here = this.io.isConnected(p.id);
        if (here && live.pilots[slot]) live.pilots[slot] = null;
        if (!here && !live.pilots[slot]) {
          // Dropped out: a CPU drives until they're back, from a clean slate.
          live.pilots[slot] = newPilot(AWAY_LEVEL, randomSeed());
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
   * The input for the kart in `slot` this step: the newest queued entry whose tick has come (or a
   * late one), else what it held. A press of use that came and went within the entries counts
   * once: use is on for this step, and the kart's last input loses it, so it's a fresh press.
   */
  private queued(live: Live, slot: number): number {
    const q = live.queues[slot];
    const tick = live.world.tick;
    let bits = live.held[slot];
    let pressed = false;
    while (q.length && q[0][0] <= tick) {
      const b = q.shift()![1];
      if (b & IN_USE && !(bits & IN_USE)) pressed = true;
      bits = b;
    }
    live.held[slot] = bits;
    if (!pressed) return bits;
    const kart = live.world.karts[slot];
    if (kart) kart.last &= ~IN_USE;
    return bits | IN_USE;
  }

  private checkpoint(world: World): Checkpoint {
    const scores: Checkpoint["scores"] = {};
    for (const p of this.participants) {
      const k = p.slot >= 0 ? world.karts[p.slot] : null;
      if (k) scores[p.id] = { kos: k.kos, wrecks: k.wrecks };
    }
    return { left: ticksLeft(world), scores };
  }

  // ---------------------------------------------------------------- finishing

  private finish(): void {
    const s = this.s;
    const world = this.live!.world;
    const rows: ResultRow[] = [];
    for (const p of this.participants) {
      const k = p.slot >= 0 ? world.karts[p.slot] : null;
      if (!k) continue;
      rows.push({ id: p.id, name: p.name, color: p.color, cpu: p.cpu, filler: p.filler, kos: k.kos, wrecks: k.wrecks, place: 0 });
    }
    rows.sort(compareScores);
    rows.forEach((r, i) => (r.place = i > 0 && compareScores(rows[i - 1], r) === 0 ? rows[i - 1].place : i + 1));

    // One player against the fillers: nobody to beat, so no win is counted.
    const humans = rows.filter((r) => !r.cpu);
    const solo = humans.length === 1 && rows.every((r) => !r.cpu || r.filler);
    const [first, second] = rows;
    const clear = !!first && (!second || compareScores(first, second) < 0);
    const winner = !solo && clear ? first : null;
    const result: RoundResult = { round: s.round, arena: s.arena, rows, winnerId: winner?.id ?? null, solo };

    if (solo) {
      const me = humans[0];
      this.event(`${me.name} finished ${ordinal(me.place)} of ${rows.length} with ${plural(me.kos, "knockout")}`);
    } else if (winner) {
      this.player(winner.id)!.wins++;
      this.event(`${winner.name} wins round ${s.round} with ${plural(winner.kos, "knockout")}!`);
    } else {
      this.event(`Round ${s.round} is a draw`);
    }

    this.removeFillers();
    for (const p of s.players) p.slot = -1;
    s.results = result;
    s.phase = "results";
    s.startAt = null;
    s.saved = null;
    this.live = null;
    this.touch();
  }

  // ---------------------------------------------------------------- players

  /** Someone new may come in mid-round if there's a filler whose place they can take. */
  makeSpace(): boolean {
    if (this.fillerToReplace()) return true;
    return super.makeSpace();
  }

  /** With the field full mid-round, a newcomer takes the place of the filler with the fewest knockouts. */
  addHuman(rawName: string): PlayerState {
    if (!this.betweenRounds() && this.participants.length >= this.maxPlayers) {
      const filler = this.fillerToReplace();
      if (filler) {
        this.dropKart(filler.slot);
        this.removePlayer(filler.id);
        this.event(`${filler.name} makes way`);
      }
    }
    return super.addHuman(rawName);
  }

  /** A free slot mid-round, with a kart in it now (or when `recover` makes the world). */
  protected joinMidGame(p: PlayerState): boolean {
    const taken = new Set(this.s.players.map((o) => o.slot));
    for (let slot = 0; slot < MAX_KARTS; slot++) {
      if (taken.has(slot)) continue;
      p.slot = slot;
      const live = this.live;
      if (live) {
        if (live.world.karts[slot]) removeKart(live.world, slot);
        addKart(live.world, slot);
        live.pilots[slot] = null;
        live.queues[slot] = [];
        live.held[slot] = 0;
      }
      return true;
    }
    return false;
  }

  /** Leaving takes the kart out. */
  leave(id: string): void {
    const p = this.player(id);
    if (p && p.slot >= 0) this.dropKart(p.slot);
    super.leave(id);
  }

  protected resetForLobby(): void {
    this.s.results = null;
    this.s.saved = null;
    this.s.startAt = null;
    for (const p of this.s.players) p.slot = -1;
    this.live = null;
  }

  private fillerToReplace(): PlayerState | null {
    if (this.betweenRounds()) return null;
    const world = this.live?.world;
    const kos = (p: PlayerState) => world?.karts[p.slot]?.kos ?? this.s.saved?.scores[p.id]?.kos ?? 0;
    let best: PlayerState | null = null;
    for (const p of this.participants) if (p.filler && p.slot >= 0 && (!best || kos(p) < kos(best))) best = p;
    return best;
  }

  private dropKart(slot: number): void {
    const live = this.live;
    if (!live) return;
    removeKart(live.world, slot);
    live.pilots[slot] = null;
    live.queues[slot] = [];
    live.held[slot] = 0;
  }
}

function ordinal(n: number): string {
  const tens = n % 100;
  const suffix = tens >= 11 && tens <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  return `${n}${suffix}`;
}
