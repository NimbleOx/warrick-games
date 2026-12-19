import type { BasePlayer } from "@warrick/kit/shared/protocol";
import { mulberry32, randomSeed, type Rng } from "@warrick/kit/shared/rng";
import { Lobby, baseState, cleanName, type GameIO } from "@warrick/kit/worker/lobby";
import {
  AHEAD_SLACK,
  COUNTDOWN_MS,
  FINISH_GRACE,
  HASH_EVERY,
  MAX_BEHIND,
  PLAYER_COLORS,
  POINTS,
  STAGE_RESULTS_MS,
  TICK_HZ,
} from "../shared/constants";
import {
  DEFAULT_SETTINGS,
  F_AWAY,
  SETTING_CHOICES,
  encodeCar,
  formatTime,
  type DriveMsg,
  type GameState,
  type InputEvent,
  type MatchRow,
  type PlayerState,
  type ServerMsg,
  type StageRow,
} from "../shared/protocol";
import { EV_FINISH, carHash32, carNumbers, stepCar } from "../shared/sim";
import { STAGES, type Stage } from "../shared/stages";
import { Race, type Seat } from "./race";

export { GameError, type GameIO } from "@warrick/kit/worker/lobby";

const CPU_NAMES = ["Axle", "Clutch", "Piston", "Sprocket", "Gasket", "Tappet", "Camber", "Chassis", "Lugnut", "Muffler"];
/** The most input changes one drive message may carry. */
const MAX_EVENTS = 300;
/** A player is sent their car at most this often, in ms. */
const SYNC_MS = 500;

export function newGameState(code: string, now: number): GameState {
  return {
    ...baseState(code, now, DEFAULT_SETTINGS),
    run: 0,
    match: 0,
    stages: [],
    stageNo: 0,
    startAt: null,
    seats: [],
    stageEnd: null,
    leader: null,
    tally: {},
    stageResult: null,
    results: null,
    phaseDeadline: null,
    timer: null,
  };
}

/**
 * A match's stages: `count` of them, rising in difficulty. The pool is in order, gentlest first,
 * and cut into `count` bands of (nearly) equal size; the match drives one stage from each band,
 * chosen by the match's seed. So a 3-stage match is one gentle, one middling and one hard stage,
 * a 7-stage match climbs the whole pool, and no stage comes up twice in a match.
 */
export function pickStages(count: number, rng: Rng, pool = STAGES.length): number[] {
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    const lo = Math.floor((i * pool) / count);
    const hi = Math.max(lo + 1, Math.floor(((i + 1) * pool) / count));
    // Past the pool's size (more stages than the pool has), stages come round again.
    out.push((lo + Math.floor(rng() * (hi - lo))) % pool);
  }
  return out;
}

/**
 * Bump Start's rules on top of the kit's lobby: a match of several stages, each with a countdown,
 * every car driven at once, the finish countdown once someone's home, the stage's results and
 * points, and the match's results. The room's tick steps every car (humans from their inputs,
 * CPUs from their pilots) and sends a frame. Between matches (the lobby, and the results) the
 * lobby's rules apply: the host can start another straight away.
 */
export class Game extends Lobby<GameState, ServerMsg, Race> {
  protected readonly choices = SETTING_CHOICES;
  protected readonly colors = PLAYER_COLORS;
  protected readonly cpuNames = CPU_NAMES;
  protected readonly finishedPhase = "results";

  constructor(
    s: GameState,
    io: GameIO,
    race: Race | null = null,
    private rng: Rng = mulberry32(randomSeed()),
  ) {
    super(s, io, race);
  }

  /** The stage being driven: the kit's `live`, in memory only. See `recover()`. */
  get race(): Race | null {
    return this.live;
  }

  set race(race: Race | null) {
    this.live = race;
  }

  get stage(): Stage | null {
    return this.s.stages.length ? STAGES[this.s.stages[this.s.stageNo]] : null;
  }

  protected betweenRounds(): boolean {
    return this.s.phase === "lobby" || this.s.phase === "results";
  }

  protected createPlayer(base: BasePlayer): PlayerState {
    return { ...base, wins: 0 };
  }

  /** Someone arriving mid-match gets a seat in the lobby, and watches until the next match. */
  protected joinMidGame(): boolean {
    return true;
  }

  // ---------------------------------------------------------------- players

  addHuman(rawName: string): PlayerState {
    return super.addHuman(cleanName(rawName, `Driver ${this.s.nextPlayerNum}`));
  }

  leave(id: string): void {
    if (!this.player(id)) return;
    // Leaving mid-match takes the car out of it too.
    this.race?.remove(id);
    this.s.seats = this.s.seats.filter((x) => x !== id);
    super.leave(id);
    if (this.inMatch() && !this.s.seats.length) {
      this.event("Nobody's left driving");
      this.s.phase = "lobby";
      this.resetForLobby();
      this.touch();
    }
  }

  private inMatch(): boolean {
    const p = this.s.phase;
    return p === "countdown" || p === "racing" || p === "stageResults";
  }

  // ---------------------------------------------------------------- driving

  /** A player's inputs (see `DriveMsg`). */
  drive(id: string, msg: DriveMsg): void {
    const seat = this.race?.seat(id);
    const p = this.s.phase;
    if (!seat || seat.pilot || msg.run !== this.s.run || (p !== "countdown" && p !== "racing")) return;
    const ev = cleanEvents(msg.ev);
    if (ev === null) return;
    if (ev.length) {
      // The message restates the input from its first tick: it replaces what was queued from there.
      const from = ev[0][0];
      seat.pending = seat.pending.filter((e) => e[0] < from);
      seat.pending.push(...ev);
    }
    if (Number.isInteger(msg.upTo) && msg.upTo > seat.upTo) seat.upTo = msg.upTo;
    // Back from a stall: the room drove on for them, so send them where their car is now.
    if (seat.away) this.sync(seat);
  }

  /** A player's car didn't match the room's: send them the room's. */
  resync(id: string, run: number): void {
    const seat = this.race?.seat(id);
    if (!seat || seat.pilot || run !== this.s.run) return;
    this.sync(seat, true);
  }

  private sync(seat: Seat, now = false): void {
    const t = this.io.now();
    if (!now && t - seat.syncedAt < SYNC_MS) return;
    seat.syncedAt = t;
    this.direct.push({ pid: seat.id, msg: { t: "sync", run: this.s.run, car: carNumbers(seat.car), bits: seat.bits } });
  }

  /** The tick the stage ends: the finish countdown, or the cap. */
  private endTick(): number {
    return this.s.stageEnd ?? this.race!.stage.capTicks;
  }

  /** One step of the stage, every FRAME_MS while it's driven: every car up to the clock. */
  tick(): void {
    const s = this.s;
    const race = this.race;
    if (s.phase !== "racing" || !race || s.startAt === null) return;
    const clock = Math.floor(((this.io.now() - s.startAt) * TICK_HZ) / 1000);
    race.clock = clock;
    for (const seat of race.seats) {
      let target = seat.pilot ? clock : Math.min(seat.upTo, clock + AHEAD_SLACK);
      const away = !seat.pilot && target < clock - MAX_BEHIND;
      if (away) {
        // They've gone, or their page stalled: the car rolls on with nothing pressed.
        target = clock - MAX_BEHIND;
        seat.pending = seat.pending.filter((e) => e[0] >= target);
        seat.bits = 0;
      }
      seat.away = away;
      const before = seat.car.tick;
      this.step(seat, Math.min(target, this.endTick()));
      if (away && seat.car.tick > before && this.io.isConnected(seat.id)) this.sync(seat);
    }
    this.outbox.push({
      t: "frame",
      run: race.run,
      k: clock,
      r: race.seats.map((seat) => encodeCar(seat.id, seat.car, seat.away ? F_AWAY : 0, seat.hashTick, seat.hash)),
    });
    // Everyone's home, or the stage is over and every car has been stepped to its end.
    if (race.seats.every((seat) => seat.car.finish >= 0) || clock >= this.endTick() + MAX_BEHIND) this.finishStage();
  }

  /** Steps a car up to `target`, noting when it finishes. */
  private step(seat: Seat, target: number): void {
    const race = this.race!;
    const c = seat.car;
    while (c.tick < target) {
      if (seat.pilot) seat.bits = seat.pilot.decide(c, race.stage);
      else if (!seat.away) {
        while (seat.pending.length && seat.pending[0][0] <= c.tick) seat.bits = seat.pending.shift()![1];
      }
      stepCar(c, seat.bits, race.stage);
      for (const e of c.events) if (e.k === EV_FINISH) this.finished(seat);
      if (!seat.pilot && c.tick % HASH_EVERY === 0) {
        seat.hashTick = c.tick;
        seat.hash = carHash32(c);
      }
    }
  }

  /** A car crossed the line: the first one starts the finish countdown. */
  private finished(seat: Seat): void {
    const s = this.s;
    const tick = seat.car.finish;
    const name = this.player(seat.id)?.name ?? "Someone";
    if (!s.leader || tick < s.leader.tick) {
      const first = !s.leader;
      s.leader = { id: seat.id, tick };
      s.stageEnd = Math.min(this.race!.stage.capTicks, tick + FINISH_GRACE);
      if (first && this.race!.seats.length > 1)
        this.event(`🏁 ${name} is home in ${formatTime(tick)} — ${FINISH_GRACE / TICK_HZ} seconds left`);
      else this.event(`🏁 ${name} finished in ${formatTime(tick)}`);
    } else this.event(`🏁 ${name} finished in ${formatTime(tick)}`);
    this.touch();
  }

  // ---------------------------------------------------------------- the match

  start(byId: string): void {
    // Drops players who closed their tab in the lobby, and seats watchers in any free seats.
    this.beginStart(byId, 1, "drivers");
    const s = this.s;
    s.match++;
    s.stages = pickStages(s.settings.stages, this.rng);
    s.stageNo = 0;
    s.tally = {};
    s.results = null;
    // Drivers who have gone away sit this match out, unless nobody's left.
    let players = this.participants.filter((p) => p.cpu || this.io.isConnected(p.id));
    if (!players.length) players = this.participants;
    s.seats = players.map((p) => p.id);
    for (const id of s.seats) s.tally[id] = { points: 0, finished: 0, time: 0 };
    this.event(`Match ${s.match}: ${s.stages.length} stages`);
    this.startStage(false);
  }

  protected resetForLobby(): void {
    const s = this.s;
    s.stages = [];
    s.stageNo = 0;
    s.startAt = null;
    s.seats = [];
    s.stageEnd = null;
    s.leader = null;
    s.tally = {};
    s.stageResult = null;
    s.results = null;
    s.phaseDeadline = null;
    s.timer = null;
    this.race = null;
  }

  /**
   * Called when players come back to a stage that stopped stepping. A stage paused with nobody
   * connected goes on after a countdown, with every car where it was. The race only lives in
   * memory, so if the room restarted, the stage starts again (the match's points are kept).
   */
  recover(): void {
    const s = this.s;
    if (s.phase !== "countdown" && s.phase !== "racing") return;
    if (!this.race) {
      this.event("The stage was interrupted — starting it again");
      this.startStage(true);
    } else if (s.phase === "racing" || (s.phaseDeadline ?? 0) < this.io.now()) {
      this.event("Going on with the stage");
      this.countdown(this.race.clock);
    }
  }

  private startStage(again: boolean): void {
    const s = this.s;
    const stage = this.stage!;
    s.run++;
    s.stageEnd = null;
    s.leader = null;
    // Everyone seated this match who's still here.
    const players = s.seats.map((id) => this.player(id)).filter((p) => !!p);
    this.race = new Race(stage, s.run, players, Math.floor(this.rng() * 4294967296) >>> 0);
    if (!again) this.event(`Stage ${s.stageNo + 1} of ${s.stages.length}: ${stage.name}`);
    this.countdown(0);
  }

  /** The cars go (or the paused stage goes on) in COUNTDOWN_MS, at stage tick `from`. */
  private countdown(from: number): void {
    const s = this.s;
    const now = this.io.now();
    s.phase = "countdown";
    s.phaseDeadline = now + COUNTDOWN_MS;
    s.startAt = s.phaseDeadline - (from * 1000) / TICK_HZ;
    s.timer = { kind: "countdown", at: s.phaseDeadline };
    this.outbox.push({ t: "race", race: this.race!.snapshot() });
    this.touch();
  }

  private finishStage(): void {
    const s = this.s;
    const race = this.race!;
    const rows: StageRow[] = race.seats.map((seat) => ({
      id: seat.id,
      time: seat.car.finish,
      place: 0,
      points: 0,
      wrecks: seat.car.wrecks,
    }));
    rows.sort((a, b) => (a.time < 0 ? 1 : 0) - (b.time < 0 ? 1 : 0) || a.time - b.time);
    rows.forEach((row, i) => {
      if (row.time < 0) return;
      row.place = i > 0 && rows[i - 1].time === row.time ? rows[i - 1].place : i + 1;
      row.points = POINTS[row.place - 1] ?? 0;
      const t = (s.tally[row.id] ??= { points: 0, finished: 0, time: 0 });
      t.points += row.points;
      t.finished++;
      t.time += row.time;
    });
    s.stageResult = { stage: race.stage.index, stageNo: s.stageNo, rows };
    s.stageEnd = null;
    s.leader = null;
    this.race = null;
    if (s.stageNo + 1 < s.stages.length) {
      s.phase = "stageResults";
      s.phaseDeadline = this.io.now() + STAGE_RESULTS_MS;
      s.timer = { kind: "next", at: s.phaseDeadline };
    } else this.finishMatch();
    this.touch();
  }

  private finishMatch(): void {
    const s = this.s;
    const rows: MatchRow[] = s.seats
      .filter((id) => this.player(id))
      .map((id) => {
        const t = s.tally[id] ?? { points: 0, finished: 0, time: 0 };
        return { id, points: t.points, place: 0, finished: t.finished, time: t.time };
      });
    // Most points; then most stages finished; then least time.
    const cmp = (a: MatchRow, b: MatchRow) => b.points - a.points || b.finished - a.finished || a.time - b.time;
    rows.sort(cmp);
    rows.forEach((row, i) => {
      row.place = i > 0 && cmp(rows[i - 1], row) === 0 ? rows[i - 1].place : i + 1;
    });
    const solo = rows.length === 1 && this.participants.length === 1;
    s.results = { rows, solo };
    s.phase = "results";
    s.phaseDeadline = null;
    s.timer = null;
    s.startAt = null;
    const top = rows[0];
    const winner = this.player(top?.id ?? "");
    if (solo) this.event(`Match ${s.match}: ${top.finished} of ${s.stages.length} stages in ${formatTime(top.time)}`);
    else if (winner && top.points > 0) {
      const tied = rows.filter((r) => r.place === 1);
      for (const r of tied) {
        const p = this.player(r.id);
        if (p) p.wins++;
      }
      this.event(tied.length > 1 ? `🏆 A tie on ${top.points} points!` : `🏆 ${winner.name} wins with ${top.points} points`);
    }
  }

  // ---------------------------------------------------------------- timers

  onTimer(): void {
    const s = this.s;
    // The race was lost (the room restarted, or slept through the countdown): start it again.
    if (!this.race && (s.phase === "countdown" || s.phase === "racing")) this.recover();
    const t = s.timer;
    if (!t || this.io.now() < t.at - 25) return;
    s.timer = null;
    if (t.kind === "countdown" && s.phase === "countdown") {
      s.phase = "racing";
      s.phaseDeadline = null;
    } else if (t.kind === "next" && s.phase === "stageResults") {
      s.stageNo++;
      this.startStage(false);
    }
    this.touch();
  }
}

/** A drive message's inputs, checked: whole ticks in order, known bits. Null if they're no good. */
function cleanEvents(raw: unknown): InputEvent[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_EVENTS) return null;
  const out: InputEvent[] = [];
  let last = -1;
  for (const e of raw) {
    if (!Array.isArray(e) || e.length !== 2) return null;
    const [tick, bits] = e as unknown[];
    if (!Number.isInteger(tick) || !Number.isInteger(bits)) return null;
    const t = tick as number;
    const b = bits as number;
    if (t < 0 || t < last || b < 0 || b > 3) return null;
    out.push([t, b]);
    last = t;
  }
  return out;
}
