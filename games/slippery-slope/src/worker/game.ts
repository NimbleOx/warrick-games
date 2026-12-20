import type { BasePlayer, CpuLevel } from "@warrick/kit/shared/protocol";
import { randomSeed } from "@warrick/kit/shared/rng";
import { Lobby, baseState } from "@warrick/kit/worker/lobby";
import { drive, newPilot, type Pilot } from "../shared/ai";
import {
  CHECKPOINT_TICKS,
  CPU_NAMES,
  MAX_CATCHUP_TICKS,
  MAX_SLEDS,
  PLAYER_COLORS,
  STEPS_PER_ROOM_TICK,
  TICK_HZ,
  secs,
} from "../shared/constants";
import { courseById, runShare, type Course } from "../shared/courses";
import {
  DEFAULT_SETTINGS,
  SETTING_CHOICES,
  frameOf,
  type Checkpoint,
  type Frame,
  type GameState,
  type PlayerState,
  type RaceResult,
  type ResultRow,
  type ServerMsg,
} from "../shared/protocol";
import {
  EV_FINISH,
  IN_HOP,
  TUNE,
  isOver,
  newWorld,
  placeSled,
  progress,
  raceTick,
  removeSled,
  stepWorld,
  type World,
} from "../shared/sim";

export { GameError, type GameIO } from "@warrick/kit/worker/lobby";

/** The race being run: it changes 60 times a second, so it lives in memory only. */
export interface Live {
  world: World;
  /** CPU riders, by slot: every CPU's, and a stand-in for each human who has dropped out. */
  pilots: (Pilot | null)[];
  /** Each sled's queued inputs, by slot: [tick, bits] in tick order. */
  queues: [number, number][][];
  /** Each sled's input as of the last step, by slot (what it holds until its next queued change). */
  held: number[];
  /** The newest frame (for a welcome), without its events. */
  last: Frame | null;
  /** The world's tick at which the next checkpoint is due. */
  nextSave: number;
}

/** An input more than this far from the world's tick (either way) is nonsense, and dropped. */
export const INPUT_WINDOW_TICKS = secs(2);
/** Most inputs a sled may have waiting. Past it, the oldest applies at once. */
export const MAX_QUEUE = 64;
/** The highest input: tuck, brake, hop and the steering, 8 bits in all. */
const MAX_BITS = 255;
/** The level of the CPU that rides a sled whose player has dropped out. */
const AWAY_LEVEL: CpuLevel = "normal";
/**
 * In a recovery, sleds closer than this along the run stand in different lanes; with every lane
 * taken, a sled stands this much further back (or, near the top, further down).
 */
export const RECOVER_GAP = 70;
/** The lanes a recovered sled may take, in the order they're tried (`LANE_GAP` apart: ±2 is on every piste). */
const LANES = [0, -1, 1, -2, 2];
/** No sled is stood closer than this to the top of the course (the bank behind the grid). */
const RECOVER_FLOOR = 3 * TUNE.radius;

export function newGameState(code: string, now: number): GameState {
  return {
    ...baseState(code, now, DEFAULT_SETTINGS),
    round: 0,
    course: DEFAULT_SETTINGS.course,
    startAt: null,
    saved: null,
    results: null,
  };
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

function emptyLive(world: World): Live {
  return {
    world,
    pilots: Array<Pilot | null>(MAX_SLEDS).fill(null),
    queues: Array.from({ length: MAX_SLEDS }, () => []),
    held: Array<number>(MAX_SLEDS).fill(0),
    last: { ...frameOf(world), e: [] },
    nextSave: CHECKPOINT_TICKS,
  };
}

/**
 * Slippery Slope's rules on top of the kit's lobby: starting a race (with CPUs filling the field),
 * stepping the world on the room's tick, the players' inputs, stand-in riders for players who drop
 * out, checkpoints and recovering a race lost to a restart, and the results.
 */
export class Game extends Lobby<GameState, ServerMsg, Live> {
  protected readonly choices = SETTING_CHOICES;
  protected readonly colors = PLAYER_COLORS;
  protected readonly cpuNames = CPU_NAMES;

  protected createPlayer(base: BasePlayer): PlayerState {
    return { ...base, slot: -1, wins: 0, filler: false };
  }

  // ---------------------------------------------------------------- starting

  /** Start a race, from the lobby or from the last race's results. One player may race alone. */
  start(byId: string): void {
    const s = this.s;
    this.beginStart(byId, 1);
    this.removeFillers();
    const fill = Math.min(MAX_SLEDS, s.settings.fill);
    while (this.participants.length < fill) this.addFiller(s.settings.cpuLevel);

    const course = courseById(s.settings.course);
    s.round++;
    s.course = course.id;
    this.participants.forEach((p, i) => (p.slot = i));
    for (const p of s.players) if (p.spectator) p.slot = -1;
    this.newRace(course, null);
    s.phase = "playing";
    s.saved = null;
    s.results = null;
    this.touch();

    const sleds = this.participants.length;
    const fillers = this.participants.filter((p) => p.filler).length;
    const humans = this.participants.filter((p) => !p.cpu);
    let text: string;
    if (sleds === 1) text = `Race ${s.round}: ${humans[0]?.name ?? "one sled"} against the clock on ${course.name}. Go!`;
    else if (humans.length === 1 && fillers === sleds - 1)
      text = `Race ${s.round}: solo against ${plural(fillers, "CPU")} on ${course.name}. Go!`;
    else text = `Race ${s.round} on ${course.name}: ${plural(sleds, "sled")}. Go!`;
    this.event(text);
  }

  /**
   * A new world for the seated players on `course`, from the grid, or (with `saved`) every sled
   * standing where the checkpoint had it, with its time, top speed and wipeouts. A fresh countdown
   * either way.
   */
  private newRace(course: Course, saved: Checkpoint | null): World {
    const seated = this.participants.filter((p) => p.slot >= 0);
    const world = newWorld(
      course,
      seated.map((p) => p.slot),
      randomSeed(),
      saved?.time ?? 0,
    );
    if (saved) this.restore(world, saved, seated);
    const live = emptyLive(world);
    for (const p of seated) if (p.cpu) live.pilots[p.slot] = newPilot(p.cpu, randomSeed());
    this.live = live;
    this.s.startAt = this.io.now();
    return world;
  }

  /** Stand each sled where the checkpoint had it, in lanes so no two overlap, with its finish time, top speed and wipeouts. */
  private restore(world: World, saved: Checkpoint, seated: PlayerState[]): void {
    // Best placed first, so the sled in front keeps its place and those behind make room.
    const sleds = seated
      .map((p) => ({ p, f: saved.sleds[p.id] }))
      .filter((x) => !!x.f)
      .sort((a, b) => (b.f.fin > 0 ? 1e9 - b.f.fin : b.f.along) - (a.f.fin > 0 ? 1e9 - a.f.fin : a.f.along));
    const placed: { at: number; lane: number }[] = [];
    const freeLane = (at: number) => LANES.find((l) => !placed.some((o) => o.lane === l && Math.abs(o.at - at) < RECOVER_GAP));
    let finished = 0;
    for (const { p, f } of sleds) {
      // Where it was, else further back a gap at a time; near the top of the course, further down instead.
      const was = Math.max(RECOVER_FLOOR, f.along);
      let at = was;
      let lane = freeLane(at);
      for (let back = was - RECOVER_GAP; lane === undefined && back >= RECOVER_FLOOR; back -= RECOVER_GAP)
        lane = freeLane((at = back));
      for (let on = was + RECOVER_GAP; lane === undefined; on += RECOVER_GAP) lane = freeLane((at = on));
      placed.push({ at, lane });
      const s = placeSled(world, p.slot, at, lane);
      s.fin = f.fin;
      s.top = f.top;
      s.falls = f.falls;
      if (f.fin > 0) finished++;
    }
    world.finished = finished;
    // The finish window, as it was: it counts from the end of the fresh countdown.
    if (saved.left !== null) world.end = Math.min(world.end, world.go + Math.max(1, saved.left));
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

  // ---------------------------------------------------------------- the race

  /**
   * The room restarted mid-race and the world was lost: a new one from the last checkpoint (every
   * sled where it was, finish times, the finish window), with a fresh countdown; with no
   * checkpoint, the race starts over from the grid. A race in which every sled had already
   * finished ends at once.
   */
  recover(): void {
    const s = this.s;
    if (s.phase !== "playing" || this.live) return;
    const saved = s.saved;
    const world = this.newRace(courseById(s.course), saved);
    this.event(
      saved
        ? `The server restarted: race ${s.round} goes on from a fresh countdown, everyone where they were`
        : `The server restarted, so race ${s.round} starts over`,
    );
    this.touch();
    const sleds = world.sleds.filter((k) => k !== null);
    if (sleds.every((k) => k.fin > 0)) this.finish();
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
    if (!live.world.sleds[p.slot]) return;
    const q = live.queues[p.slot];
    if (q.length >= MAX_QUEUE) live.held[p.slot] = q.shift()![1];
    // In tick order; an equal tick goes after (the later message is the newer input).
    let at = q.length;
    while (at > 0 && q[at - 1][0] > tick) at--;
    q.splice(at, 0, [tick, bits]);
  }

  /** The newest frame, for a welcome (null: no race on). */
  snapshot(): Frame | null {
    return this.live?.last ?? null;
  }

  /**
   * One room tick: step the world up to the clock, send everyone the frame, log finishers, save a
   * checkpoint now and then, and finish the race when it's over.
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

    this.logFinishes(world);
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

  /** A line for each sled that finished, and for the finish window opening. */
  private logFinishes(world: World): void {
    for (const e of world.events) {
      if (e[0] !== EV_FINISH) continue;
      const [, slot, place, time] = e;
      const p = this.participants.find((o) => o.slot === slot);
      if (p) this.event(`${p.name} finishes ${ordinal(place)} in ${raceTime(time)}`);
      const racing = world.sleds.some((k) => k && k.fin === 0);
      if (place === 1 && racing) this.event("30 seconds to finish!");
    }
  }

  /** One step of the world, with each sled's input: queued, or from its pilot. */
  private step(live: Live): void {
    const world = live.world;
    const inputs = Array<number>(MAX_SLEDS).fill(0);
    for (const p of this.participants) {
      const slot = p.slot;
      if (slot < 0 || !world.sleds[slot]) continue;
      if (!p.cpu) {
        const here = this.io.isConnected(p.id);
        if (here && live.pilots[slot]) live.pilots[slot] = null;
        if (!here && !live.pilots[slot]) {
          // Dropped out: a CPU rides until they're back, from a clean slate.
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
   * The input for the sled in `slot` this step: the newest queued entry whose tick has come (or a
   * late one), else what it held. A press of hop that came and went within the entries counts
   * once: hop is on for this step, and the sled's last input loses it, so it's a fresh press.
   */
  private queued(live: Live, slot: number): number {
    const q = live.queues[slot];
    const tick = live.world.tick;
    let bits = live.held[slot];
    let pressed = false;
    while (q.length && q[0][0] <= tick) {
      const b = q.shift()![1];
      if (b & IN_HOP && !(bits & IN_HOP)) pressed = true;
      bits = b;
    }
    live.held[slot] = bits;
    if (!pressed) return bits;
    const sled = live.world.sleds[slot];
    if (sled) sled.last &= ~IN_HOP;
    return bits | IN_HOP;
  }

  private checkpoint(world: World): Checkpoint {
    const sleds: Checkpoint["sleds"] = {};
    for (const p of this.participants) {
      const k = p.slot >= 0 ? world.sleds[p.slot] : null;
      if (k) sleds[p.id] = { along: k.along, fin: k.fin, top: k.top, falls: k.falls };
    }
    const left = world.finished > 0 ? world.end - Math.max(world.tick, world.go) : null;
    return { time: raceTick(world), left, sleds };
  }

  // ---------------------------------------------------------------- finishing

  private finish(): void {
    const s = this.s;
    const world = this.live!.world;
    const c = world.course;
    const entries: { row: ResultRow; at: number }[] = [];
    for (const p of this.participants) {
      const k = p.slot >= 0 ? world.sleds[p.slot] : null;
      if (!k) continue;
      const finished = k.fin > 0;
      entries.push({
        at: progress(k),
        row: {
          id: p.id,
          name: p.name,
          color: p.color,
          cpu: p.cpu,
          filler: p.filler,
          place: 0,
          time: finished ? k.fin : null,
          down: finished ? 1 : runShare(c, k.along),
          top: Math.round(k.top),
          falls: k.falls,
          finished,
        },
      });
    }
    // Finishers by time (progress puts them first, earliest first), then the rest by how far down.
    entries.sort((a, b) => b.at - a.at);
    const rows = entries.map((e) => e.row);
    rows.forEach((r, i) => {
      const prev = rows[i - 1];
      r.place = prev && r.finished && prev.finished && prev.time === r.time ? prev.place : i + 1;
    });

    // One player against the fillers (or alone): nobody to beat, so no win is counted.
    const humans = rows.filter((r) => !r.cpu);
    const solo = humans.length === 1 && rows.every((r) => !r.cpu || r.filler);
    const [first, second] = rows;
    const alone = !!first && first.finished && (!second || second.place !== first.place);
    // A race no human was left in counts for nobody.
    const winner = !solo && alone && humans.length > 0 ? first : null;
    const result: RaceResult = { round: s.round, course: s.course, rows, winnerId: winner?.id ?? null, solo };

    if (solo) {
      const me = humans[0];
      const of = rows.length > 1 ? ` of ${rows.length}` : "";
      if (me.finished) this.event(`${me.name}: ${ordinal(me.place)}${of} in ${raceTime(me.time!)}`);
      else this.event(`${me.name} didn't finish (${ordinal(me.place)}${of}, ${Math.round(me.down * 100)}% down the run)`);
    } else if (winner) {
      this.player(winner.id)!.wins++;
      this.event(`${winner.name} wins race ${s.round} in ${raceTime(winner.time!)}!`);
    } else if (first?.finished) {
      this.event(`Race ${s.round} is a dead heat`);
    } else {
      this.event(`Race ${s.round} is over: nobody finished`);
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

  /** Leaving takes the sled out. If no human is left racing, the race ends now. */
  leave(id: string): void {
    const p = this.player(id);
    const live = this.live;
    if (p && p.slot >= 0 && live) {
      removeSled(live.world, p.slot);
      live.pilots[p.slot] = null;
      live.queues[p.slot] = [];
      live.held[p.slot] = 0;
    }
    super.leave(id);
    if (live && this.s.phase === "playing" && !this.participants.some((o) => !o.cpu && o.slot >= 0)) this.finish();
  }

  protected resetForLobby(): void {
    this.s.results = null;
    this.s.saved = null;
    this.s.startAt = null;
    for (const p of this.s.players) p.slot = -1;
    this.live = null;
  }
}

/** Race ticks as m:ss.cc. */
export function raceTime(ticks: number): string {
  const cs = Math.round((ticks * 100) / TICK_HZ);
  const m = Math.floor(cs / 6000);
  const sec = (cs % 6000) / 100;
  return `${m}:${sec.toFixed(2).padStart(5, "0")}`;
}

function ordinal(n: number): string {
  const tens = n % 100;
  const suffix = tens >= 11 && tens <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  return `${n}${suffix}`;
}
