import type { BasePlayer, CpuLevel } from "@warrick/kit/shared/protocol";
import { mulberry32, randomSeed, shuffle, type Rng } from "@warrick/kit/shared/rng";
import { GameError, Lobby, baseState } from "@warrick/kit/worker/lobby";
import { newBrain, think, type Brain } from "../shared/ai";
import { ARENAS, layoutFor } from "../shared/arenas";
import {
  COUNTDOWN_TICKS,
  MAX_ARCHERS,
  PART_HEAD,
  PLAYER_COLORS,
  ROUND_END_TICKS,
  roundTicks,
  ST_GONE,
  ST_OUT,
  STEPS_PER_FRAME,
  type Dodge,
} from "../shared/constants";
import {
  DEFAULT_SETTINGS,
  SETTING_CHOICES,
  TEAMS,
  type Frame,
  type GameState,
  type PlayerState,
  type RoundResult,
  type Seat,
  type ServerMsg,
  type Snapshot,
  type Tally,
} from "../shared/protocol";
import { Round } from "../shared/sim";

export { GameError, type GameIO } from "@warrick/kit/worker/lobby";

/** The round being played. It changes 60 times a second, so it lives in memory only. */
export interface Live {
  round: Round;
  /** Each CPU archer's memory, by slot (null for a human). */
  brains: (Brain | null)[];
  rng: Rng;
  /**
   * This round's tally, by slot. It joins the state's when the round ends (`bankTally`), so a
   * round lost to a restart and played again isn't counted twice.
   */
  tally: Tally[];
}

/** The CPU archers' names ("CPU Fletch"). */
const CPU_NAMES = ["Fletch", "Quiver", "Yew", "Nock", "Bodkin", "Hazel", "Sparrow", "Thistle", "Wren", "Flint"];

/** Phases in which a round is on (the tick loop runs). */
const ROUND_PHASES = new Set(["countdown", "playing", "roundEnd"]);

export function newGameState(code: string, now: number): GameState {
  return {
    ...baseState(code, now, DEFAULT_SETTINGS),
    round: 0,
    run: 0,
    arena: 0,
    arenaQueue: [],
    seats: [],
    sides: [],
    tally: [],
    goTick: 0,
    capTick: 0,
    nextTick: null,
    last: null,
    results: null,
  };
}

const zeroTally = (): Tally => ({ shots: 0, hits: 0, heads: 0, outs: 0, damage: 0, crates: 0 });
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/**
 * Bow Out's rules on top of the kit's lobby: seating a match (solo rivals, teams), the rounds
 * (countdown, play, the pause after), the tick that runs the CPU archers and steps the round, the
 * players' inputs, and the results. The round itself is `Round` (src/shared/sim.ts), in `live`.
 */
export class Game extends Lobby<GameState, ServerMsg, Live> {
  protected readonly choices = SETTING_CHOICES;
  protected readonly colors = PLAYER_COLORS;
  protected readonly cpuNames = CPU_NAMES;
  protected readonly maxPlayers = MAX_ARCHERS;
  protected readonly finishedPhase = "results";

  protected betweenRounds(): boolean {
    return this.s.phase === "lobby" || this.s.phase === "results";
  }

  protected createPlayer(base: BasePlayer): PlayerState {
    // The smaller team (Sun on a tie), so the teams come out even as people arrive.
    const on = [0, 0];
    for (const p of this.participants) on[p.team]++;
    return { ...base, team: on[1] < on[0] ? 1 : 0, wins: 0, auto: false };
  }

  /** A newcomer mid-match watches until the next one. */
  protected joinMidGame(_p: PlayerState): boolean {
    return false;
  }

  protected resetForLobby(): void {
    const s = this.s;
    s.players = s.players.filter((p) => !p.auto);
    s.seats = [];
    s.sides = [];
    s.tally = [];
    s.round = 0;
    s.goTick = s.capTick = 0;
    s.nextTick = null;
    s.last = null;
    s.results = null;
    this.live = null;
  }

  // ---------------------------------------------------------------- players

  /** Mid-match, the archer leaves the round and the match (the seat stays, for the scoreboard). */
  leave(id: string): void {
    const seat = this.seatOf(id);
    if (seat && this.s.phase !== "lobby") {
      seat.left = true;
      if (ROUND_PHASES.has(this.s.phase)) this.live?.round.remove(seat.slot);
    }
    super.leave(id);
  }

  /** In the lobby, with teams: anyone may move to the other team, and the host may move anyone. */
  team(byId: string, id: unknown): void {
    if (this.s.phase !== "lobby" || this.s.settings.mode !== "teams") throw new GameError("Not right now");
    const target = typeof id === "string" ? this.player(id) : undefined;
    if (!target) return;
    if (target.id !== byId) this.requireHost(byId);
    target.team = 1 - target.team;
    this.touch();
  }

  // ---------------------------------------------------------------- inputs

  draw(id: string, a: unknown, p: unknown): void {
    const slot = this.inputSlot(id);
    if (slot < 0 || !finite(a) || !finite(p)) return;
    this.live!.round.draw(slot, a / 1000, Math.min(1, Math.max(0, p / 100)));
  }

  loose(id: string, a: unknown, p: unknown): void {
    const slot = this.inputSlot(id);
    if (slot < 0 || !finite(a) || !finite(p)) return;
    this.live!.round.loose(slot, a / 1000, Math.min(1, Math.max(0, p / 100)));
  }

  cancel(id: string): void {
    const slot = this.inputSlot(id);
    if (slot >= 0) this.live!.round.cancel(slot);
  }

  dodge(id: string, k: unknown): void {
    const slot = this.inputSlot(id);
    if (slot >= 0 && (k === "hop" || k === "duck")) this.live!.round.dodge(slot, k as Dodge);
  }

  /** The slot of a player who can act in the round now, or -1. */
  private inputSlot(id: string): number {
    if (this.s.phase !== "playing" || !this.live) return -1;
    const seat = this.seatOf(id);
    if (!seat) return -1;
    const a = this.live.round.archers[seat.slot];
    if (!a || a.state === ST_OUT || a.state === ST_GONE) return -1;
    return seat.slot;
  }

  /** The seat of a player still in the match. */
  private seatOf(id: string): Seat | undefined {
    return this.s.seats.find((seat) => seat.id === id && !seat.left);
  }

  // ---------------------------------------------------------------- the match

  start(byId: string): void {
    this.beginStart(byId, 1, "archers");
    const s = this.s;
    const { settings } = s;
    if (this.participants.length === 1) {
      for (let i = 0; i < settings.rivals && this.participants.length < this.maxPlayers; i++) {
        this.addRival(settings.rivalLevel);
      }
    }
    if (settings.mode === "teams") {
      // The CPUs the game added fill whichever team is short.
      const autos = this.participants.filter((p) => p.auto);
      const on = [0, 0];
      for (const p of this.participants) if (!p.auto) on[p.team]++;
      for (const p of autos) on[(p.team = on[1] < on[0] ? 1 : 0)]++;
      if (on[0] === 0 || on[1] === 0) {
        const empty = TEAMS[on[0] === 0 ? 0 : 1].name;
        throw new GameError(`${empty} has nobody on it: move someone over, or add a CPU`);
      }
    }

    const teams = settings.mode === "teams";
    s.seats = this.participants.map((p, slot) => ({
      id: p.id,
      name: p.name,
      color: p.color,
      cpu: p.cpu,
      slot,
      side: teams ? p.team : slot,
      left: false,
    }));
    s.sides = teams
      ? TEAMS.map((t) => ({ name: t.name, color: t.color, wins: 0 }))
      : s.seats.map((seat) => ({ name: seat.name, color: seat.color, wins: 0 }));
    s.tally = s.seats.map(zeroTally);
    s.round = 0;
    s.results = null;
    s.last = null;
    const first = `first to ${settings.rounds} round${settings.rounds === 1 ? "" : "s"}`;
    if (teams) {
      const names = (team: number) =>
        s.seats
          .filter((seat) => seat.side === team)
          .map((seat) => seat.name)
          .join(" & ");
      this.event(`${names(0)} vs ${names(1)}: ${first}`);
    } else {
      this.event(`${s.seats.map((seat) => seat.name).join(" vs ")}: ${first}`);
    }
    this.startRound(true);
  }

  /** A CPU rival for a solo match: it stays for "Play again" and goes back in the lobby. */
  private addRival(level: CpuLevel): void {
    const used = new Set(this.s.players.map((p) => p.name));
    const name = `CPU ${this.cpuNames.find((n) => !used.has(`CPU ${n}`)) ?? this.s.nextPlayerNum}`;
    const p = this.newPlayer(`p${this.s.nextPlayerNum++}`, name, level);
    p.auto = true;
    this.s.players.push(p);
  }

  /**
   * The room restarted and the round was lost (the hello that follows calls this). A round in its
   * countdown or play starts again from its countdown, scores kept; after a round, the match goes
   * straight on.
   */
  recover(): void {
    const s = this.s;
    if (this.live || !ROUND_PHASES.has(s.phase)) return;
    if (s.phase === "roundEnd") {
      this.afterRound();
      return;
    }
    this.event(`The server restarted, so round ${s.round} starts again`);
    this.startRound(false);
  }

  snapshot(): Snapshot | null {
    return this.live?.round.snapshot(this.s.run) ?? null;
  }

  /** Start the next round (`next`), or the same one again after a restart. */
  private startRound(next: boolean): void {
    const s = this.s;
    const inMatch = s.seats.filter((seat) => !seat.left);
    // Nobody left to play against: the match is over.
    if (new Set(inMatch.map((seat) => seat.side)).size < 2) {
      this.finishMatch(this.leadingSide(inMatch));
      return;
    }
    if (next) s.round++;
    s.run++;
    const rng = mulberry32(randomSeed());
    // A round played again keeps its arena.
    if (next) s.arena = this.pickArena(rng);
    const plats = this.assignPlatforms(inMatch, rng);
    const round = new Round({
      seed: randomSeed(),
      arena: s.arena,
      seats: inMatch.map((seat) => ({ slot: seat.slot, plat: plats.get(seat.slot)!, side: seat.side })),
    });
    const brains: (Brain | null)[] = s.seats.map((seat) =>
      seat.cpu && !seat.left ? newBrain(seat.cpu, Math.floor(rng() * 2 ** 32)) : null,
    );
    this.live = { round, brains, rng, tally: s.seats.map(zeroTally) };
    s.goTick = round.tick + COUNTDOWN_TICKS;
    s.capTick = s.goTick + roundTicks(inMatch.length);
    s.nextTick = null;
    s.last = null;
    s.phase = "countdown";
    if (next) this.event(`Round ${s.round}: ${ARENAS[s.arena].name}`);
    this.outbox.push({ t: "round", snap: round.snapshot(s.run) });
    this.touch();
  }

  /** The setting's arena, or the next of a shuffled run of them all. */
  private pickArena(rng: Rng): number {
    const s = this.s;
    const chosen = ARENAS.findIndex((a) => a.id === s.settings.arena);
    if (chosen >= 0) return chosen;
    if (!s.arenaQueue.length) {
      s.arenaQueue = shuffle(
        rng,
        ARENAS.map((_, i) => i),
      );
      // Not the one just played, straight after it.
      if (s.round > 1 && s.arenaQueue[0] === s.arena) s.arenaQueue.push(s.arenaQueue.shift()!);
    }
    return s.arenaQueue.shift()!;
  }

  /**
   * Who stands where, by slot. Free-for-all: shuffled every round. Teams: one team takes the left
   * platforms and the other the right, swapping round by round, each team shuffled among its own.
   */
  private assignPlatforms(inMatch: Seat[], rng: Rng): Map<number, number> {
    const s = this.s;
    const count = layoutFor(s.arena, inMatch.length).plats.length;
    const order = shuffle(
      rng,
      Array.from({ length: count }, (_, i) => i),
    );
    const at = new Map<number, number>();
    if (s.settings.mode !== "teams") {
      inMatch.forEach((seat, i) => at.set(seat.slot, order[i]));
      return at;
    }
    // The layout's platforms run left to right.
    const left = (s.round + 1) % 2;
    const first = inMatch.filter((seat) => seat.side === left);
    const second = inMatch.filter((seat) => seat.side !== left);
    const lefts = shuffle(
      rng,
      Array.from({ length: first.length }, (_, i) => i),
    );
    const rights = shuffle(
      rng,
      Array.from({ length: second.length }, (_, i) => count - second.length + i),
    );
    first.forEach((seat, i) => at.set(seat.slot, lefts[i]));
    second.forEach((seat, i) => at.set(seat.slot, rights[i]));
    return at;
  }

  // ---------------------------------------------------------------- the tick

  /** One frame: the CPUs think, the round steps three times, and the frame goes out. */
  tick(): void {
    const live = this.live;
    const s = this.s;
    if (!live || !ROUND_PHASES.has(s.phase)) return;
    const { round, brains } = live;
    if (s.phase === "playing") {
      for (const seat of s.seats) {
        const brain = brains[seat.slot];
        const a = round.archers[seat.slot];
        if (!brain || seat.left || !a || a.state === ST_OUT || a.state === ST_GONE) continue;
        think(round, seat.slot, brain);
      }
    }
    for (let i = 0; i < STEPS_PER_FRAME; i++) {
      if (s.phase === "countdown" && round.tick >= s.goTick) {
        round.open = true;
        s.phase = "playing";
        this.touch();
      }
      round.step();
    }
    const f = round.frame();
    this.outbox.push({ t: "frame", run: s.run, f });
    this.count(f);

    if (s.phase === "playing") {
      const standing = round.sidesStanding();
      if (standing.length <= 1) this.endRound(standing.length ? standing[0] : null, standing.length ? "last" : "draw");
      else if (round.tick >= s.capTick) this.endOnTime(standing);
    } else if (s.phase === "roundEnd" && s.nextTick !== null && round.tick >= s.nextTick) {
      this.afterRound();
    }
  }

  /** Add a frame's events to the round's tally, and say who's out. */
  private count(f: Frame): void {
    const s = this.s;
    const tally = this.live!.tally;
    const name = (slot: number) => s.seats[slot]?.name ?? "?";
    for (const ev of f.ev ?? []) {
      switch (ev.e) {
        case "shot":
          if (tally[ev.by]) tally[ev.by].shots++;
          break;
        case "hit": {
          const t = tally[ev.by];
          if (!t || ev.by === ev.on) break;
          t.hits++;
          t.damage += ev.dmg;
          if (ev.part === PART_HEAD) t.heads++;
          break;
        }
        case "claim":
          if (tally[ev.by]) tally[ev.by].crates++;
          break;
        case "out": {
          const by = ev.by >= 0 && ev.by !== ev.on ? ev.by : -1;
          if (by >= 0 && tally[by]) tally[by].outs++;
          // A player who left has the kit's "left" line already.
          if (ev.how === "left") break;
          if (ev.how === "hit") {
            this.event(by >= 0 ? `${name(ev.on)} was shot down by ${name(by)}` : `${name(ev.on)} shot themselves out`);
          } else {
            this.event(by >= 0 ? `${name(ev.on)} was knocked off by ${name(by)}` : `${name(ev.on)} fell off`);
          }
          break;
        }
      }
    }
  }

  /** The clock ran out: the side with the most health left wins, if one has more than the rest. */
  private endOnTime(standing: number[]): void {
    const round = this.live!.round;
    let best: number | null = null;
    let top = -1;
    let tie = false;
    for (const side of standing) {
      const hp = round.health(side);
      if (hp > top) {
        top = hp;
        best = side;
        tie = false;
      } else if (hp === top) tie = true;
    }
    this.endRound(tie ? null : best, tie ? "draw" : "time");
  }

  /** Move the round's tally so far into the match's (in the state). */
  private bankTally(): void {
    const live = this.live;
    if (!live) return;
    live.tally.forEach((t, slot) => {
      const into = this.s.tally[slot];
      if (into) for (const k of Object.keys(t) as (keyof Tally)[]) into[k] += t[k];
    });
    live.tally = this.s.seats.map(zeroTally);
  }

  private endRound(side: number | null, how: RoundResult["how"]): void {
    const s = this.s;
    const round = this.live!.round;
    this.bankTally();
    s.last = { round: s.round, side, how };
    s.nextTick = round.tick + ROUND_END_TICKS;
    s.phase = "roundEnd";
    if (side === null) {
      this.event(
        round.sidesStanding().length ? `Round ${s.round} is a draw on health` : `Round ${s.round} is a draw: nobody is left`,
      );
    } else {
      const winner = s.sides[side];
      winner.wins++;
      this.event(`${winner.name} wins round ${s.round}${how === "time" ? " on health" : ""}`);
      if (winner.wins >= s.settings.rounds) this.decide(side);
    }
    this.touch();
  }

  /** The match is won: `results` is set now (the screen shows it after the round's pause). */
  private decide(side: number): void {
    const s = this.s;
    s.results = { side, solo: s.seats.filter((seat) => !seat.cpu).length === 1, rounds: s.round };
    for (const seat of s.seats) {
      if (seat.side !== side || seat.left) continue;
      const p = this.player(seat.id);
      if (p) p.wins++;
    }
    this.event(`${s.sides[side].name} wins the match!`);
  }

  /** After a round's pause: the next round, or the results. */
  private afterRound(): void {
    // What landed in the pause after the round.
    this.bankTally();
    if (this.s.results) this.showResults();
    else this.startRound(true);
  }

  private finishMatch(side: number): void {
    if (!this.s.results) this.decide(side);
    this.showResults();
  }

  private showResults(): void {
    const s = this.s;
    s.phase = "results";
    s.nextTick = null;
    this.live = null;
    this.touch();
  }

  /** The side with the most round wins among those still in the match (any, if none are). */
  private leadingSide(inMatch: Seat[]): number {
    const s = this.s;
    const sides = inMatch.length ? [...new Set(inMatch.map((seat) => seat.side))] : s.sides.map((_, i) => i);
    return sides.reduce((a, b) => (s.sides[b].wins > s.sides[a].wins ? b : a), sides[0] ?? 0);
  }
}
