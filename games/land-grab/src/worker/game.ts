import type { BasePlayer, CpuLevel } from "@warrick/kit/shared/protocol";
import { randomSeed } from "@warrick/kit/shared/rng";
import { GameError, Lobby, baseState } from "@warrick/kit/worker/lobby";
import { newBrain, think, type Brain } from "../shared/ai";
import { MAX_NATIONS, NATION_NAMES, NONE, PLAYER_COLORS, TICKS_PER_SEC } from "../shared/constants";
import { getMap } from "../shared/maps";
import {
  BUILDING_KINDS,
  DEFAULT_SETTINGS,
  SETTING_CHOICES,
  percent,
  type BuildingKind,
  type GameState,
  type MatchResult,
  type PlayerState,
  type Seat,
  type ServerMsg,
  type Settings,
  type Snapshot,
  type Standing,
  type TruceOp,
} from "../shared/protocol";
import { Match } from "../shared/sim";

export { GameError, type GameIO } from "@warrick/kit/worker/lobby";

/** The match being played. It changes every tick, so it lives in memory (the room saves a snapshot now and then). */
export interface Live {
  match: Match;
  /** CPU minds, by slot (null for a player's nation). */
  brains: (Brain | null)[];
  /**
   * The match came back after the room restarted, and nobody has been told yet: "resumed" from
   * the room's save, "restarted" from scratch (nothing was saved: it was still picking spots).
   */
  back?: "resumed" | "restarted";
}

/** What the room keeps in storage under "saved": the battle a few seconds ago. */
export interface SavedMatch {
  /** The match it belongs to (`GameState.round`). */
  round: number;
  snap: Snapshot;
}

const TRUCE_OPS: readonly TruceOp[] = ["offer", "accept", "decline", "break"];

export function newGameState(code: string, now: number): GameState {
  return { ...baseState(code, now, DEFAULT_SETTINGS), round: 0, seats: [], results: null };
}

/** How long a battle with these settings lasts, in ticks. */
export function battleTicks(settings: Settings): number {
  return settings.minutes * 60 * TICKS_PER_SEC;
}

function brainsFor(seats: Seat[]): (Brain | null)[] {
  return seats.map((seat) => (seat.cpu ? newBrain(seat.cpu, randomSeed()) : null));
}

/**
 * The match back in memory after the room restarted (every deploy) or woke without it: from the
 * room's save of this round, with fresh CPU minds, or, with nothing saved (it was still picking
 * spots), a new match for the same seats. Null when no match is being played. Either way it's
 * marked `back`, so the next hello or tick tells everyone (`Game.recover`).
 */
export function restore(s: GameState, saved: SavedMatch | null): Live | null {
  if (s.phase !== "playing" || !s.seats.length) return null;
  const ticks = battleTicks(s.settings);
  if (saved && saved.round === s.round) {
    const match = Match.fromSnapshot(saved.snap, randomSeed(), ticks);
    if (match.nations.length === s.seats.length) return { match, brains: brainsFor(s.seats), back: "resumed" };
  }
  const match = new Match(getMap(s.settings.map), s.seats.length, ticks, randomSeed());
  return { match, brains: brainsFor(s.seats), back: "restarted" };
}

/**
 * Land Grab's rules on top of the kit's lobby: starting a match (players, then CPU nations up to
 * the `nations` setting), players' orders, the tick (CPU minds, then the match), handing a
 * leaver's nation to a CPU, bringing a match back after a restart, and the results.
 *
 * Lobby CPUs (added by the host) take seats like players: their seat has their id and their own
 * level. CPU nations that fill the empty seats, and nations whose player left, have no id. Every
 * seat with a level thinks.
 */
export class Game extends Lobby<GameState, ServerMsg, Live> {
  protected readonly choices = SETTING_CHOICES;
  protected readonly colors = PLAYER_COLORS;

  protected createPlayer(base: BasePlayer): PlayerState {
    return { ...base, slot: -1, wins: 0 };
  }

  // ---------------------------------------------------------------- starting

  /** Start a match, from the lobby or from the last one's results. One player on their own plays solo. */
  start(byId: string): void {
    this.beginStart(byId, 1);
    const s = this.s;
    s.round++;
    for (const p of s.players) p.slot = -1;
    const players = this.participants.slice(0, MAX_NATIONS);
    const seats: Seat[] = players.map((p, slot) => {
      p.slot = slot;
      return { slot, pid: p.id, name: p.name, color: p.color, cpu: p.cpu };
    });
    const count = Math.min(MAX_NATIONS, Math.max(2, players.length, s.settings.nations));
    const names = NATION_NAMES.filter((n) => !seats.some((x) => x.name === n));
    for (let slot = seats.length; slot < count; slot++) {
      const color = PLAYER_COLORS.find((c) => !seats.some((x) => x.color === c)) ?? PLAYER_COLORS[slot];
      seats.push({ slot, pid: null, name: names.shift() ?? `Nation ${slot + 1}`, color, cpu: s.settings.cpu });
    }
    s.seats = seats;
    this.newMatch();
    const map = getMap(s.settings.map);
    const humans = players.filter((p) => !p.cpu).length;
    const cpus = count - humans;
    const who =
      humans === 1
        ? `solo against ${cpus} CPU nation${cpus === 1 ? "" : "s"}`
        : `${humans} players${cpus ? ` and ${cpus} CPU nation${cpus === 1 ? "" : "s"}` : ""}`;
    this.event(`Match ${s.round} on ${map.name}: ${who}, ${s.settings.minutes} minutes. Pick your starting spot!`);
  }

  protected resetForLobby(): void {
    // The seats stay: the lobby doesn't show them, and the next start replaces them.
    this.s.results = null;
  }

  /** A new match for the seats as they are. */
  private newMatch(): void {
    const s = this.s;
    const match = new Match(getMap(s.settings.map), s.seats.length, battleTicks(s.settings), randomSeed());
    this.live = { match, brains: brainsFor(s.seats) };
    s.phase = "playing";
    s.results = null;
    this.outbox.push({ t: "snap", snap: match.snapshot() });
    this.touch();
  }

  /**
   * The room restarted mid-match: say so, once, and send everyone the match as it came back. A
   * seat whose player has gone since is a CPU's now.
   */
  recover(): void {
    const live = this.live;
    if (this.s.phase !== "playing" || !live?.back) return;
    for (const seat of this.s.seats) {
      if (!seat.pid || this.player(seat.pid)) continue;
      this.toCpu(seat);
      this.touch();
    }
    const round = this.s.round;
    this.event(
      live.back === "resumed"
        ? `The server restarted: match ${round} picks up from a few seconds before`
        : `The server restarted while spots were being picked, so match ${round} starts over`,
    );
    live.back = undefined;
    this.outbox.push({ t: "snap", snap: live.match.snapshot() });
  }

  /** The match as it is now, for a welcome or a resync. */
  snapshot(): Snapshot | null {
    return this.s.phase === "playing" ? (this.live?.match.snapshot() ?? null) : null;
  }

  // ---------------------------------------------------------------- leaving

  /** A player who leaves mid-match hands their nation to a CPU. */
  leave(id: string): void {
    const p = this.player(id);
    const seat = p && p.slot >= 0 && this.s.phase === "playing" ? this.s.seats[p.slot] : undefined;
    if (p && seat?.pid === id) {
      const level = this.toCpu(seat);
      this.event(`A CPU (${level}) plays ${seat.name}'s nation now`);
    }
    super.leave(id);
  }

  /** Hand a seat to a CPU at the `cpu` setting's level (a lobby CPU keeps its own). */
  private toCpu(seat: Seat): CpuLevel {
    const level = seat.cpu ?? this.s.settings.cpu;
    seat.pid = null;
    seat.cpu = level;
    if (this.live) this.live.brains[seat.slot] = newBrain(level, randomSeed());
    return level;
  }

  // ---------------------------------------------------------------- orders

  spawn(pid: string, cell: unknown): void {
    const { match, slot } = this.orderer(pid);
    this.obey(match.pickSpawn(slot, this.cell(match, cell)));
  }

  attack(pid: string, to: unknown, pct: unknown): void {
    const { match, slot } = this.orderer(pid);
    const target =
      Number.isInteger(to) && ((to as number) === NONE || ((to as number) >= 0 && (to as number) < match.nations.length));
    if (!target) throw new GameError("Pick a neighbour to attack");
    this.obey(match.attack(slot, to as number, this.pct(pct)));
  }

  boat(pid: string, cell: unknown, pct: unknown): void {
    const { match, slot } = this.orderer(pid);
    this.obey(match.boat(slot, this.cell(match, cell), this.pct(pct)));
  }

  build(pid: string, kind: unknown, cell: unknown): void {
    const { match, slot } = this.orderer(pid);
    if (!BUILDING_KINDS.includes(kind as BuildingKind)) throw new GameError("Pick something to build");
    this.obey(match.build(slot, kind as BuildingKind, this.cell(match, cell)));
  }

  truce(pid: string, to: unknown, op: unknown): void {
    const { match, slot } = this.orderer(pid);
    if (!TRUCE_OPS.includes(op as TruceOp)) throw new GameError("Not a truce order");
    if (!Number.isInteger(to) || (to as number) < 0 || (to as number) >= match.nations.length || to === slot) {
      throw new GameError("Pick a nation");
    }
    this.obey(match.truce(slot, to as number, op as TruceOp));
  }

  /** The match and the nation of the player giving an order. */
  private orderer(pid: string): { match: Match; slot: number } {
    const match = this.live?.match;
    if (this.s.phase !== "playing" || !match) throw new GameError("There's no match on");
    const seat = this.s.seats[this.player(pid)?.slot ?? -1];
    if (!seat || seat.pid !== pid) throw new GameError("You're watching this match");
    return { match, slot: seat.slot };
  }

  private cell(match: Match, cell: unknown): number {
    if (!Number.isInteger(cell) || (cell as number) < 0 || (cell as number) >= match.map.size) {
      throw new GameError("Pick a cell on the map");
    }
    return cell as number;
  }

  private pct(pct: unknown): number {
    if (typeof pct !== "number" || !Number.isFinite(pct)) throw new GameError("Pick how many to send");
    return pct;
  }

  /** An order the match refused comes back with its reason. */
  private obey(why: string | null): void {
    if (why) throw new GameError(why);
  }

  // ---------------------------------------------------------------- the tick

  /**
   * One tick: the CPU nations think, then the match steps and its frame goes out. Nothing in the
   * state changes (so nothing is saved) until the match ends.
   */
  tick(): void {
    const live = this.live;
    if (!live || this.s.phase !== "playing") return;
    if (live.back) this.recover();
    const { match, brains } = live;
    for (const seat of this.s.seats) {
      const brain = brains[seat.slot];
      if (!brain || !match.nations[seat.slot]?.alive) continue;
      try {
        think(match, seat.slot, brain);
      } catch (err) {
        // A mistake in one CPU's mind mustn't stop the match for everyone.
        console.error("CPU think failed", err);
      }
    }
    if (match.stage === "battle" && !this.playerHoldsLand(match)) match.abandon();
    this.outbox.push(match.step());
    if (match.stage === "over") this.finish();
  }

  /** Whether any player still in the room (not a CPU) has a nation with land. */
  private playerHoldsLand(match: Match): boolean {
    return this.s.seats.some((seat) => {
      const p = seat.pid ? this.player(seat.pid) : undefined;
      return !!p && !p.cpu && match.nations[seat.slot].cells > 0;
    });
  }

  // ---------------------------------------------------------------- the end

  private finish(): void {
    const s = this.s;
    const match = this.live!.match;
    const land = match.map.landCells;
    const standings: Standing[] = s.seats
      .map((seat) => {
        const nation = match.nations[seat.slot];
        return {
          slot: seat.slot,
          pid: seat.pid,
          name: seat.name,
          color: seat.color,
          cpu: !!seat.cpu,
          cells: nation.cells,
          pop: Math.floor(nation.pop),
          peak: match.peaks[seat.slot] ?? nation.cells,
          out: nation.out,
        };
      })
      .sort(
        (a, b) =>
          +(b.slot === match.winner) - +(a.slot === match.winner) ||
          b.cells - a.cells ||
          b.pop - a.pop ||
          // Among those knocked out, whoever lasted longer.
          (b.out < 0 ? Infinity : b.out) - (a.out < 0 ? Infinity : a.out) ||
          a.slot - b.slot,
      );
    const reason = match.reason ?? "clock";
    const winner = s.seats[match.winner];
    const start = match.endTick - battleTicks(s.settings);
    const result: MatchResult = {
      round: s.round,
      land,
      ticks: Math.max(0, match.n - start),
      winner: winner ? winner.slot : -1,
      winnerId: winner?.pid ?? null,
      reason,
      standings,
    };
    s.results = result;
    s.phase = "results";
    if (winner?.pid) {
      const p = this.player(winner.pid);
      if (p) p.wins++;
    }
    const share = winner ? percent(match.nations[winner.slot].cells, land) : "";
    const lines: Record<string, string> = {
      domination: `${winner?.name} wins match ${s.round}, holding ${share} of the land!`,
      clock: `Time's up: ${winner?.name} wins match ${s.round} with ${share} of the land!`,
      last: `${winner?.name} wins match ${s.round}, the last nation standing!`,
      abandoned: `Match ${s.round} is over: no player's nation is left in it`,
    };
    this.event(winner || reason === "abandoned" ? lines[reason] : `Match ${s.round} is over`);
    for (const p of s.players) p.slot = -1;
    this.live = null;
    this.touch();
  }
}
