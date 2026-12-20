import type { BasePlayer, CpuLevel } from "@warrick/kit/shared/protocol";
import { mulberry32, randomSeed } from "@warrick/kit/shared/rng";
import { GameError, Lobby, baseState, type GameIO } from "@warrick/kit/worker/lobby";
import { type ClockRules, startTurnClock, turnHolderBack, turnHolderLeft, turnTimeUp } from "@warrick/kit/worker/turns";
import { chooseCpuShot } from "../shared/ai";
import { TICK_HZ } from "../shared/constants";
import {
  DEFAULT_SETTINGS,
  SETTING_CHOICES,
  seatsFor,
  type Aim,
  type GameState,
  type LastShot,
  type PlayerState,
  type ServerMsg,
  type Settings,
} from "../shared/protocol";
import { applyShot, applyTimeout, forfeit, nearestCuePlace, newRack, placeCue } from "../shared/rules";
import { rackBalls, runShot } from "../shared/sim";
import {
  otherGroup,
  otherSide,
  type Balls,
  type EndReason,
  type Foul,
  type Point,
  type Shot,
  type Side,
  type Verdict,
} from "../shared/types";

export { GameError, type GameIO } from "@warrick/kit/worker/lobby";

/** After a shot has played out on screens, a moment to take in where the balls stopped. */
export const SETTLE_PAUSE_MS = 900;
/** A shot clock that ran out has nothing to play out, but screens need a moment to say so. */
export const TIMEOUT_SETTLE_MS = 1500;
/** A CPU lines up its shot for this long, plus up to CPU_THINK_SPREAD_MS, so it doesn't look instant. */
export const CPU_THINK_MS = 1200;
export const CPU_THINK_SPREAD_MS = 1000;
/** And a little longer when it has the cue ball to place first. */
export const CPU_IN_HAND_MS = 600;
/** Whoever drops on their turn has this long to come back before it runs out. */
export const AWAY_MS = 10_000;
/** A turn that comes round to someone who is already away runs out sooner. */
export const SKIP_AWAY_MS = 5_000;
/** The level of the CPUs that fill empty seats at a start. */
export const FILL_LEVEL: CpuLevel = "easy";

const CLOCK: ClockRules = { awayMs: AWAY_MS };
const SKIP_CLOCK: ClockRules = { awayMs: SKIP_AWAY_MS };
/** An alarm can fire a moment early. A timer this close counts as due. */
const EARLY_MS = 25;

const FOUL_WORDS: Record<Foul, string> = {
  scratch: "potted the cue ball",
  noHit: "hit no ball",
  wrongBall: "hit the wrong ball first",
  noRail: "sent no ball to a cushion",
  timeout: "ran out of time",
};

export function newGameState(code: string, now: number): GameState {
  return {
    ...baseState(code, now, DEFAULT_SETTINGS),
    rack: null,
    sides: [[], []],
    upNext: [0, 0],
    shooterId: null,
    resolving: false,
    settleAt: null,
    last: null,
    shotCount: 0,
    breaker: 0,
    rackNo: 0,
    fillIns: [],
    clockEnd: null,
    turnDeadline: null,
    timer: null,
  };
}

/**
 * Chalk Up's rules on top of the kit's lobby: seats and sides, racks, shots, the shot clock and
 * the CPUs. Everything lives in `s`, which the room saves after every action, so a restart (every
 * deploy restarts every room) carries on from wherever it was: mid-turn, mid-shot or mid-think.
 */
export class Game extends Lobby<GameState, ServerMsg> {
  protected readonly choices = SETTING_CHOICES;
  protected readonly finishedPhase = "gameover";
  /** The kit's lobby seats this many; anyone past them watches. */
  protected readonly maxPlayers: number = seatsFor(this.s.settings.mode);

  constructor(s: GameState, io: GameIO) {
    super(s, io);
    // A game saved before fill-ins were tracked has none.
    s.fillIns ??= [];
  }

  protected createPlayer(base: BasePlayer): PlayerState {
    return { ...base, side: this.roomierSide(), wins: 0 };
  }

  // ---------------------------------------------------------------- seats and sides

  /** Seats in the current mode (the settings can change within one action, `maxPlayers` can't). */
  private seats(): number {
    return seatsFor(this.s.settings.mode);
  }

  private sideCounts(): [number, number] {
    const n: [number, number] = [0, 0];
    for (const p of this.participants) n[p.side]++;
    return n;
  }

  /** The side with fewer seated players (side 0 on a tie). */
  private roomierSide(): Side {
    const [a, b] = this.sideCounts();
    return b < a ? 1 : 0;
  }

  /** No side holds more than half the seats: anyone past that moves over, latest first. */
  private fitSides(): void {
    const half = this.seats() / 2;
    for (const side of [0, 1] as const) {
      const on = this.participants.filter((p) => p.side === side);
      while (on.length > half) on.pop()!.side = otherSide(side);
    }
  }

  protected promoteSpectators(): void {
    for (const p of this.s.players) {
      if (!p.spectator || this.participants.length >= this.seats()) continue;
      p.side = this.roomierSide();
      p.spectator = false;
    }
    this.fitSides();
  }

  protected removePlayer(id: string): void {
    super.removePlayer(id);
    this.s.fillIns = (this.s.fillIns ?? []).filter((f) => f !== id);
    // A seat came free in the lobby: whoever is watching takes it.
    if (this.betweenRounds()) this.promoteSpectators();
  }

  /** In the lobby: move to the other side, if it has room. */
  setSide(id: string, side: unknown): void {
    this.requireBetweenRounds();
    const p = this.player(id);
    if (!p || p.spectator) throw new GameError("You're watching: there's no seat for you yet");
    if ((side !== 0 && side !== 1) || p.side === side) return;
    if (this.sideCounts()[side] >= this.seats() / 2) throw new GameError("That side is full");
    p.side = side;
    this.touch();
  }

  updateSettings(byId: string, patch: Partial<Settings>): void {
    const mode = this.s.settings.mode;
    super.updateSettings(byId, patch);
    if (this.s.settings.mode !== mode) this.reseat();
  }

  /**
   * The mode changed. Fewer seats: CPUs give theirs up first (latest added first), then the
   * latest humans watch until there's room. More seats: watchers sit down.
   */
  private reseat(): void {
    while (this.participants.length > this.seats()) {
      const seated = this.participants;
      const cpu = [...seated].reverse().find((p) => p.cpu);
      if (cpu) {
        this.removePlayer(cpu.id);
        this.event(`${cpu.name} left`);
      } else {
        seated[seated.length - 1].spectator = true;
      }
    }
    this.promoteSpectators();
    this.touch();
  }

  /** Every empty seat gets a CPU, so both sides are full. */
  private fillSeats(): void {
    const half = this.seats() / 2;
    for (const side of [0, 1] as const) {
      while (this.sideCounts()[side] < half) {
        const used = new Set(this.s.players.map((p) => p.name));
        const name = `CPU ${this.cpuNames.find((n) => !used.has(`CPU ${n}`)) ?? this.s.nextPlayerNum}`;
        const p = this.newPlayer(`p${this.s.nextPlayerNum++}`, name, FILL_LEVEL);
        p.side = side;
        this.s.players.push(p);
        this.s.fillIns!.push(p.id);
        this.event(`${name} takes the empty seat`);
      }
    }
  }

  // ---------------------------------------------------------------- racks

  start(byId: string): void {
    // One player can start alone: the empty seats get CPUs.
    this.beginStart(byId, 1);
    const s = this.s;
    // Watchers waiting for a seat take the places of the CPUs that only filled in last time.
    while (s.players.some((p) => p.spectator && !p.cpu)) {
      const fill = this.participants.filter((p) => s.fillIns!.includes(p.id)).at(-1);
      if (!fill) break;
      this.removePlayer(fill.id);
    }
    this.fitSides();
    this.fillSeats();
    s.sides = [0, 1].map((side) => this.participants.filter((p) => p.side === side).map((p) => p.id)) as [string[], string[]];
    this.startRack();
  }

  private startRack(): void {
    const s = this.s;
    const rng = mulberry32(randomSeed());
    // The first break goes to a random side; after that they take turns.
    s.breaker = s.rackNo === 0 ? (rng() < 0.5 ? 0 : 1) : otherSide(s.breaker);
    s.rackNo++;
    // Each side's players take turns to break for it, one of its racks to the next.
    const round = Math.floor((s.rackNo - 1) / 2);
    s.upNext = [round % Math.max(1, s.sides[0].length), round % Math.max(1, s.sides[1].length)];
    s.rack = newRack(rackBalls(rng), s.breaker);
    s.phase = "playing";
    s.last = null;
    s.shooterId = this.upFor(s.breaker);
    this.event(`Rack ${s.rackNo}: ${this.nameOf(s.shooterId)} breaks`);
    this.beginTurn();
  }

  protected resetForLobby(): void {
    const s = this.s;
    for (const id of [...(s.fillIns ?? [])]) this.removePlayer(id);
    s.fillIns = [];
    s.rack = null;
    s.sides = [[], []];
    s.upNext = [0, 0];
    s.shooterId = null;
    s.resolving = false;
    s.settleAt = null;
    s.last = null;
    s.timer = null;
    s.clockEnd = s.turnDeadline = null;
    s.clockTopUp = false;
  }

  /** Whoever takes this side's next shot. */
  private upFor(side: Side): string | null {
    const ids = this.s.sides[side];
    return ids.length ? ids[this.s.upNext[side] % ids.length] : null;
  }

  /** The turn starts for `shooterId`: their shot clock, or a CPU's think. */
  private beginTurn(): void {
    const s = this.s;
    const p = this.player(s.shooterId ?? "");
    const now = this.io.now();
    s.resolving = false;
    s.settleAt = null;
    this.touch();
    if (!p) {
      s.timer = null;
      s.clockEnd = s.turnDeadline = null;
      return;
    }
    const ms = s.settings.shotSeconds * 1000;
    if (p.cpu) {
      // The clock runs for show; the CPU shoots well inside it.
      startTurnClock(s, CLOCK, now, ms, true);
      const think = CPU_THINK_MS + Math.floor(mulberry32(randomSeed())() * CPU_THINK_SPREAD_MS);
      s.timer = { kind: "cpu", at: now + think + (s.rack?.ballInHand ? CPU_IN_HAND_MS : 0) };
    } else {
      const here = this.io.isConnected(p.id);
      this.armTurn(startTurnClock(s, here ? CLOCK : SKIP_CLOCK, now, ms, here));
    }
  }

  private armTurn(at: number | null): void {
    this.s.timer = at === null ? null : { kind: "turn", at };
  }

  /**
   * The rack is over (`rack.winner` is set). `why` overrides the words for the reason (a
   * forfeit names who left, who are no longer on their side).
   */
  private endRack(why?: string): void {
    const s = this.s;
    const rack = s.rack!;
    const w = rack.winner!;
    s.phase = "gameover";
    s.shooterId = null;
    s.resolving = false;
    s.settleAt = null;
    s.timer = null;
    s.clockEnd = s.turnDeadline = null;
    for (const id of s.sides[w]) {
      const p = this.player(id);
      if (p) p.wins++;
    }
    this.event(`${this.sideNames(w)} won rack ${s.rackNo}: ${why ?? this.reasonWords(rack.reason, w)}`);
    this.touch();
  }

  private reasonWords(reason: EndReason | null, winner: Side): string {
    const loser = this.sideNames(otherSide(winner));
    switch (reason) {
      case "eight":
        return `${this.sideNames(winner)} potted the eight`;
      case "eightEarly":
        return `${loser} potted the eight too soon`;
      case "eightFoul":
        return `${loser} fouled on the eight`;
      case "forfeit":
        return `${loser} left`;
      default:
        return "it's over";
    }
  }

  // ---------------------------------------------------------------- shots

  /** Relay where the shooter is aiming. It isn't saved: it's only for watching. */
  aim(id: string, raw: Aim): void {
    const s = this.s;
    if (s.phase !== "playing" || s.resolving || s.shooterId !== id || !s.rack) return;
    if (!raw || !isNum(raw.angle) || !isNum(raw.power)) return;
    const aim: Aim = { angle: raw.angle, power: Math.min(1, Math.max(0, raw.power)) };
    if (raw.cue !== undefined && s.rack.ballInHand) {
      const cue = cleanPoint(raw.cue);
      if (cue) aim.cue = cue;
    }
    this.outbox.push({ t: "aim", id, aim });
  }

  shoot(id: string, raw: Shot, rawCue?: Point): void {
    const s = this.s;
    const rack = s.rack;
    if (s.phase !== "playing" || !rack) throw new GameError("There's no rack on the table");
    if (s.resolving) throw new GameError("Wait for the balls to stop");
    if (s.shooterId !== id) {
      throw new GameError(this.player(id)?.spectator ? "You're watching this rack" : "It's not your shot");
    }
    const shot = cleanShot(raw);
    if (!shot) throw new GameError("That shot doesn't add up");
    if (rawCue !== undefined && rawCue !== null) {
      if (!rack.ballInHand) throw new GameError("You don't have ball in hand");
      const cue = cleanPoint(rawCue);
      if (!cue || !placeCue(rack, cue)) {
        throw new GameError(
          rack.breaking
            ? "On the break the cue ball goes behind the line, clear of the other balls"
            : "The cue ball can't go there: it has to be on the table, clear of the other balls",
        );
      }
    }
    this.strike(id, shot);
  }

  /**
   * Play the shot out to rest, judge it, and work out who shoots next, so the state that goes out
   * with the shot is already the state after it. Screens replay it from `last.from`; the next turn
   * starts once they've had time to (`settleAt`).
   */
  private strike(by: string, shot: Shot): void {
    const s = this.s;
    const rack = s.rack!;
    const now = this.io.now();
    const from = cloneBalls(rack.balls);
    const outcome = runShot(cloneBalls(rack.balls), shot);
    const verdict = applyShot(rack, outcome);
    s.last = { n: s.shotCount++, by, at: now, shot, from, ticks: outcome.ticks, verdict };
    s.resolving = true;
    s.settleAt = now + Math.ceil((outcome.ticks * 1000) / TICK_HZ) + SETTLE_PAUSE_MS;
    s.timer = { kind: "settle", at: s.settleAt };
    s.clockEnd = s.turnDeadline = null;
    this.passTurn(verdict);
    this.touch();
    this.outbox.push({ t: "shot", state: s, now });
  }

  /** The shooter's clock ran out: the other side gets the cue ball in hand. */
  private timeout(): void {
    const s = this.s;
    const rack = s.rack!;
    const now = this.io.now();
    const by = s.shooterId ?? "";
    const from = cloneBalls(rack.balls);
    const verdict = applyTimeout(rack);
    s.last = { n: s.shotCount++, by, at: now, shot: null, from, ticks: 0, verdict };
    s.resolving = true;
    s.settleAt = now + TIMEOUT_SETTLE_MS;
    s.timer = { kind: "settle", at: s.settleAt };
    s.clockEnd = s.turnDeadline = null;
    this.passTurn(verdict);
    const p = this.player(by);
    const what = p && !p.cpu && !p.connected ? "is away" : "ran out of time";
    this.event(`${this.nameOf(by)} ${what}: ball in hand for ${this.sideNames(rack.turn)}`);
    this.touch();
  }

  /**
   * Who shoots next, now that the rules have set `rack.turn`. When the turn passes, the side that
   * just finished sends its next player to the table next time: teammates take turns at the
   * table, not shots within a run.
   */
  private passTurn(verdict: Verdict): void {
    const s = this.s;
    const rack = s.rack!;
    if (rack.winner !== null) {
      s.shooterId = null;
      return;
    }
    if (rack.turn !== verdict.side) {
      const len = s.sides[verdict.side].length;
      if (len) s.upNext[verdict.side] = (s.upNext[verdict.side] + 1) % len;
    }
    s.shooterId = this.upFor(rack.turn);
  }

  /** The shot has played out on screens: say what it did, then the next turn (or the rack is over). */
  private afterSettle(): void {
    const s = this.s;
    s.resolving = false;
    s.settleAt = null;
    // A timeout was told as it happened; a shot is told once screens have shown it, so the log doesn't give it away.
    if (s.last?.shot) this.tellShot(s.last);
    if (s.rack && s.rack.winner !== null) return this.endRack();
    this.beginTurn();
  }

  private tellShot(last: LastShot): void {
    const v = last.verdict;
    const name = this.nameOf(last.by);
    if (v.wasBreak && !v.foul && v.potted.length) {
      this.event(`${name} potted ${v.potted.length === 1 ? "a ball" : `${v.potted.length} balls`} on the break`);
    }
    if (v.respotted) this.event("The eight dropped on the break: it goes back on its spot");
    if (v.winner !== null) return;
    if (v.foul) this.event(`Foul: ${name} ${FOUL_WORDS[v.foul]}. Ball in hand for ${this.sideNames(otherSide(v.side))}`);
    if (v.assigned) {
      this.event(`${this.sideNames(v.side)} on ${v.assigned}, ${this.sideNames(otherSide(v.side))} on ${otherGroup(v.assigned)}`);
    }
  }

  // ---------------------------------------------------------------- timers

  onTimer(): void {
    const s = this.s;
    const t = s.timer;
    const now = this.io.now();
    if (!t || now < t.at - EARLY_MS) return;
    s.timer = null;
    switch (t.kind) {
      case "settle":
        if (s.resolving) this.afterSettle();
        break;
      case "cpu": {
        if (s.phase !== "playing" || s.resolving || !s.rack) break;
        const p = this.player(s.shooterId ?? "");
        if (p?.cpu) this.cpuShoot(p);
        else this.beginTurn();
        break;
      }
      case "turn": {
        if (s.phase !== "playing" || s.resolving || !s.rack) break;
        // Not yet, or noticed long after: there's time to come back.
        if (!turnTimeUp(s, CLOCK, now)) {
          this.armTurn(s.turnDeadline);
          break;
        }
        this.timeout();
        break;
      }
    }
    this.touch();
  }

  private cpuShoot(p: PlayerState): void {
    const rack = this.s.rack!;
    const { shot, cue } = chooseCpuShot(structuredClone(rack), p.cpu!, mulberry32(randomSeed()));
    // A place the rules won't take is moved to the nearest one they will, rather than wasting the turn.
    if (cue && rack.ballInHand && !placeCue(rack, cue)) placeCue(rack, nearestCuePlace(rack, cue));
    this.strike(p.id, cleanShot(shot) ?? { angle: 0, power: 0.5, spinX: 0, spinY: 0 });
  }

  /**
   * Someone is back in a room that was empty. A clock that ran out while nobody was here to see it
   * starts afresh for whoever is up (a CPU thinks again). A shot that was playing out settles at
   * once, so it doesn't need anything here.
   */
  resume(): void {
    const s = this.s;
    if (s.phase !== "playing" || s.resolving || !s.timer) return;
    if (s.timer.at > this.io.now() + EARLY_MS) return;
    this.beginTurn();
  }

  // ---------------------------------------------------------------- players

  setConnected(id: string, connected: boolean): void {
    const p = this.player(id);
    // A second tab, or a hello from someone already here, changes nothing.
    if (!p || p.cpu || p.connected === connected) return;
    super.setConnected(id, connected);
    const s = this.s;
    if (s.phase !== "playing" || s.shooterId !== id || s.resolving) return;
    const now = this.io.now();
    // A clock that ran out while the room was empty is `resume`'s to start again.
    if (connected && s.timer && s.timer.at <= now + EARLY_MS) return;
    // Back, you get the clock you had (never more); away, your turn ends soon.
    this.armTurn(connected ? turnHolderBack(s, CLOCK, now) : turnHolderLeft(s, CLOCK, now));
  }

  /**
   * The leave button (a dropped connection is only "away"). Mid-rack, a seated player leaves
   * their side: a teammate who is still a human plays on alone; otherwise that side forfeits, or,
   * with no human left at the table at all, the rack just ends and the room goes back to the lobby.
   */
  leave(id: string): void {
    const s = this.s;
    const p = this.player(id);
    if (!p) return;
    const side = ([0, 1] as const).find((k) => s.sides[k].includes(id));
    if (s.phase !== "playing" || !s.rack || p.spectator || side === undefined) return super.leave(id);

    const ids = s.sides[side];
    const at = ids.indexOf(id);
    ids.splice(at, 1);
    if (at < s.upNext[side]) s.upNext[side]--;
    s.upNext[side] = ids.length ? s.upNext[side] % ids.length : 0;
    const wasUp = s.shooterId === id;
    super.leave(id);

    const human = (pid: string) => !this.player(pid)?.cpu;
    if (ids.some(human)) {
      if (wasUp) {
        s.shooterId = this.upFor(side);
        if (!s.resolving) this.beginTurn();
      }
      return;
    }
    if (!s.sides.flat().some(human)) {
      this.event("Nobody is left at the table: the rack is off");
      s.phase = "lobby";
      this.resetForLobby();
      this.promoteSpectators();
      this.touch();
      return;
    }
    forfeit(s.rack, side);
    this.endRack(`${p.name} left`);
  }

  // ---------------------------------------------------------------- words

  private nameOf(id: string | null): string {
    return this.player(id ?? "")?.name ?? "Someone";
  }

  /** A side's players, as the log names them: "Ann", or "Ann & Bo". */
  private sideNames(side: Side): string {
    const names = this.s.sides[side].map((id) => this.nameOf(id));
    return names.length ? names.join(" & ") : `Side ${side + 1}`;
  }
}

function isNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function cleanShot(raw: Shot | null | undefined): Shot | null {
  if (!raw || typeof raw !== "object") return null;
  const { angle, power, spinX, spinY } = raw;
  if (!isNum(angle) || !isNum(power) || !isNum(spinX) || !isNum(spinY)) return null;
  return { angle, power, spinX, spinY };
}

function cleanPoint(raw: Point | null | undefined): Point | null {
  if (!raw || typeof raw !== "object" || !isNum(raw.x) || !isNum(raw.y)) return null;
  return { x: raw.x, y: raw.y };
}

function cloneBalls(balls: Balls): Balls {
  return balls.map((b) => ({ x: b.x, y: b.y, on: b.on }));
}
