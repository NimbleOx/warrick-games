import type { BasePlayer } from "@warrick/kit/shared/protocol";
import { mulberry32, randomSeed } from "@warrick/kit/shared/rng";
import { GameError, type GameIO, Lobby, baseState } from "@warrick/kit/worker/lobby";
import { type ClockRules, startTurnClock, turnHolderBack, turnHolderLeft, turnTimeUp } from "@warrick/kit/worker/turns";
import { chooseShot, cpuFleet } from "../shared/ai";
import {
  AWAY_MS,
  CPU_MS,
  DEFAULT_SETTINGS,
  MAX_SEATS,
  PLACE_AWAY_MS,
  PLACE_MS,
  SETTING_CHOICES,
  SOLO_CPU,
  seated,
  type CpuLevel,
  type Ending,
  type Fleets,
  type GameState,
  type PlayerState,
  type ServerMsg,
} from "../shared/protocol";
import {
  SHIPS,
  UNKNOWN,
  cellName,
  cleanFleet,
  fire,
  fleetError,
  newBoard,
  randomFleet,
  shotError,
  shotsAfter,
  turnShots,
  type Fleet,
  type TurnRules,
} from "../shared/rules";

export { GameError, type GameIO } from "@warrick/kit/worker/lobby";

const CPU_NAMES = ["Fathom", "Sonar", "Barnacle", "Periscope", "Bosun", "Kelp", "Ping", "Anchor", "Riptide", "Plankton"];
/** The kit's turn clock: reloading gives back the clock you had, not a new one. */
const CLOCK: ClockRules = { awayMs: AWAY_MS };
/** An alarm can fire a moment early. A timer this close counts as due. */
const EARLY_MS = 25;

export function newGameState(code: string, now: number): GameState {
  return {
    ...baseState(code, now, DEFAULT_SETTINGS),
    game: 0,
    seats: [],
    boards: [],
    turnPlayerId: null,
    turnShots: 0,
    shotsLeft: 0,
    turnDeadline: null,
    clockEnd: null,
    clockTopUp: false,
    placeDeadline: null,
    timer: null,
    last: null,
    winners: [],
    ending: null,
    reveal: null,
    firstId: null,
  };
}

/**
 * Depth Charge's rules on top of the kit's lobby: two seats, placing the fleets, turns of shots,
 * and the ways a game ends. The lobby is only open in the "lobby" phase; a finished game sits in
 * "gameover" until the host takes everyone back (or straight into the next game).
 *
 * The fleets are the hidden information. They live in `live` (the room's in-memory slot, which
 * the room also saves under its own key), never in `s`, which every socket gets. Each player is
 * sent their own fleet in a direct message; the end of the game copies both into `s.reveal`.
 * `live` is replaced, never changed in place, so the room can tell when to save it.
 */
export class Game extends Lobby<GameState, ServerMsg, Fleets> {
  protected readonly choices = SETTING_CHOICES;
  protected readonly cpuNames = CPU_NAMES;
  protected readonly maxPlayers = MAX_SEATS;
  protected readonly finishedPhase = "gameover";

  constructor(s: GameState, io: GameIO, live: Fleets | null = null) {
    super(s, io, live);
  }

  protected betweenRounds(): boolean {
    return this.s.phase === "lobby";
  }

  protected createPlayer(base: BasePlayer): PlayerState {
    return { ...base, seat: -1, ready: false, out: null, placeAwayAt: null };
  }

  /** Only one person is playing (against a CPU): nobody is kept waiting, so there's no clock of any kind. */
  private get unwatched(): boolean {
    return seated(this.s).filter((p) => !p.cpu).length <= 1;
  }

  private get rules(): TurnRules {
    return { hitAgain: this.s.settings.hitAgain, salvo: this.s.settings.salvo };
  }

  private opponent(p: PlayerState): PlayerState {
    return this.player(this.s.seats[1 - p.seat])!;
  }

  /** A game is on: the fleets exist and matter. */
  private get inGame(): boolean {
    return this.s.phase === "placing" || this.s.phase === "playing";
  }

  // ---------------------------------------------------------------- players

  /**
   * Every hello lands here, so it (re)sends a seated player their own fleet. Then, only when the
   * connection really changed: while placing, someone gone who isn't ready goes in as they are
   * PLACE_AWAY_MS later; while firing, the player whose turn it is gets the kit's away grace, and
   * back, the clock they had.
   */
  setConnected(id: string, connected: boolean): void {
    const p = this.player(id);
    if (!p || p.cpu) return;
    if (connected) this.sendFleet(id);
    if (p.connected === connected) return;
    super.setConnected(id, connected);
    const s = this.s;
    // A game against a CPU waits for its player, however long they're gone.
    if (p.seat < 0 || this.unwatched) return;
    const now = this.io.now();
    if (s.phase === "placing" && !p.ready) {
      p.placeAwayAt = connected ? null : now + PLACE_AWAY_MS;
      this.armPlacing();
    } else if (s.phase === "playing" && s.turnPlayerId === id) {
      this.armShot(connected ? turnHolderBack(s, CLOCK, now) : turnHolderLeft(s, CLOCK, now));
    }
  }

  /** Leaving mid-game (placing or firing) loses it. */
  leave(id: string): void {
    const p = this.player(id);
    if (!p) return;
    if (this.s.phase === "lobby" || p.spectator || p.seat < 0) {
      this.removePlayer(id);
      this.event(`${p.name} left`);
      return;
    }
    this.setConnected(id, false);
    if (this.inGame) this.forfeit(p);
    else this.event(`${p.name} left`);
  }

  // ---------------------------------------------------------------- game flow

  start(byId: string): void {
    this.beginStart(byId, 1);
    // On your own: you play a CPU.
    if (this.participants.length === 1) this.addCpu(byId, SOLO_CPU);
    const s = this.s;
    const now = this.io.now();
    const ids = this.participants.map((p) => p.id);
    // Whoever didn't fire first last time does now; between new opponents, a coin toss.
    const first = s.firstId && ids.includes(s.firstId) ? ids.find((id) => id !== s.firstId)! : ids[randomSeed() % 2];
    s.seats = [first, ids.find((id) => id !== first)!];
    s.firstId = first;
    s.game++;
    s.phase = "placing";
    s.boards = [newBoard(), newBoard()];
    s.turnPlayerId = null;
    s.turnShots = s.shotsLeft = 0;
    s.turnDeadline = s.clockEnd = null;
    s.clockTopUp = false;
    s.timer = null;
    s.last = null;
    s.winners = [];
    s.ending = null;
    s.reveal = null;
    for (const p of s.players) {
      p.seat = s.seats.indexOf(p.id);
      p.ready = p.seat >= 0 && !!p.cpu;
      p.out = null;
      p.placeAwayAt = null;
    }
    this.uniqueSeatColors();
    this.deal();
    const [a, b] = seated(s);
    this.event(`Game on! ${a.name} against ${b.name}. Place your fleets.`);
    if (s.settings.salvo) this.event("Salvo: one shot a turn for each ship you still have afloat.");
    else if (s.settings.hitAgain) this.event("Hit again: a hit earns another shot.");
    // Placing has a clock when the shots do, and nobody is kept waiting on someone who's gone.
    const watched = !this.unwatched;
    s.placeDeadline = watched && s.settings.turnSeconds > 0 ? now + PLACE_MS : null;
    if (watched) {
      for (const p of seated(s)) if (!p.cpu && !this.io.isConnected(p.id)) p.placeAwayAt = now + PLACE_AWAY_MS;
    }
    this.armPlacing();
    this.touch();
    if (seated(s).every((p) => p.ready)) this.beginBattle();
  }

  protected resetForLobby(): void {
    const s = this.s;
    s.seats = [];
    s.boards = [];
    s.turnPlayerId = null;
    s.turnShots = s.shotsLeft = 0;
    s.turnDeadline = s.clockEnd = null;
    s.clockTopUp = false;
    s.placeDeadline = null;
    s.timer = null;
    s.last = null;
    s.winners = [];
    s.ending = null;
    s.reveal = null;
    this.live = null;
    for (const p of s.players) {
      p.seat = -1;
      p.ready = false;
      p.out = null;
      p.placeAwayAt = null;
    }
  }

  // ---------------------------------------------------------------- placing

  /** Move your ships: the whole fleet, which must be legal. Only while placing and not ready. */
  place(id: string, raw: unknown): void {
    const p = this.placer(id);
    if (p.ready) throw new GameError("Your fleet is locked in: take Ready back to move it");
    const fleet = cleanFleet(raw);
    if (!fleet) throw new GameError("That isn't a fleet");
    const err = fleetError(fleet);
    if (err) throw new GameError(err);
    const live = this.fleets();
    if (!live) return;
    this.live = { game: live.game, fleets: { ...live.fleets, [id]: fleet } };
    // Nothing public changed, so nobody else hears of it. The player gets it back as the server has it.
    this.sendFleet(id);
  }

  /** Lock your fleet in, or take that back while the other player isn't ready yet. */
  setReady(id: string, ready: unknown): void {
    if (typeof ready !== "boolean") throw new GameError("Ready or not?");
    const p = this.placer(id);
    if (p.ready === ready) return;
    p.ready = ready;
    p.placeAwayAt = null;
    this.event(ready ? `${p.name}'s fleet is ready` : `${p.name} is moving their ships again`);
    this.touch();
    if (seated(this.s).every((q) => q.ready)) return this.beginBattle();
    this.armPlacing();
  }

  /** The player, if they may change their fleet now. */
  private placer(id: string): PlayerState {
    const p = this.player(id);
    if (!p || p.seat < 0) throw new GameError("You're watching this game");
    if (this.s.phase === "playing") throw new GameError("The fleets are in: the battle has started");
    if (this.s.phase !== "placing") throw new GameError("Fleets are placed when a game starts");
    return p;
  }

  /** Deal every seat a fleet, and send each human theirs. */
  private deal(): void {
    const s = this.s;
    const rng = mulberry32(randomSeed());
    const fleets: Record<string, Fleet> = {};
    for (const p of seated(s)) fleets[p.id] = p.cpu ? cpuFleet(p.cpu, rng) : randomFleet(rng);
    this.live = { game: s.game, fleets };
    for (const p of seated(s)) this.sendFleet(p.id);
  }

  /**
   * This game's fleets. They're saved with the state, so they can't really be missing; if they
   * are (or are another game's), nothing is guessed: while placing everyone is dealt again, and a
   * battle can't go on, so it's called off. Null then.
   */
  private fleets(): Fleets | null {
    const s = this.s;
    if (this.live?.game === s.game && seated(s).every((p) => this.live!.fleets[p.id])) return this.live;
    if (s.phase === "placing") {
      this.event("The server lost the fleets, so everyone has been dealt a new one");
      for (const p of seated(s)) {
        p.ready = !!p.cpu;
        p.placeAwayAt = null;
      }
      this.deal();
      this.armPlacing();
      this.touch();
      return this.live;
    }
    if (s.phase === "playing") {
      this.event("The server lost the fleets, so this game is off. Back to the lobby.");
      s.phase = "lobby";
      this.resetForLobby();
      this.promoteSpectators();
      this.touch();
    }
    return null;
  }

  private sendFleet(id: string): void {
    const p = this.player(id);
    if (!p || p.cpu || p.seat < 0 || !this.inGame) return;
    const live = this.fleets();
    const fleet = live?.fleets[id];
    if (!live || !fleet) return;
    // Only the latest goes out: dealing again, or placing, may already have queued one this action.
    this.direct = this.direct.filter((d) => !(d.pid === id && d.msg.t === "fleet"));
    this.direct.push({ pid: id, msg: { t: "fleet", game: live.game, fleet: fleet.map((q) => ({ ...q })) } });
  }

  /** The placing timer: the placing clock, or the first player away who goes in as they are. */
  private armPlacing(): void {
    const s = this.s;
    let at = s.placeDeadline ?? Infinity;
    for (const p of seated(s)) if (!p.ready && p.placeAwayAt !== null) at = Math.min(at, p.placeAwayAt);
    s.timer = at === Infinity ? null : { kind: "place", at };
    this.touch();
  }

  private beginBattle(): void {
    const s = this.s;
    s.phase = "playing";
    s.placeDeadline = null;
    for (const p of s.players) p.placeAwayAt = null;
    const [a] = seated(s);
    this.event(`Both fleets are in. ${a.name} fires first.`);
    this.beginTurn(a);
  }

  // ---------------------------------------------------------------- firing

  fire(id: string, cell: unknown): void {
    const s = this.s;
    const p = this.player(id);
    if (s.phase === "placing") throw new GameError("Both fleets have to be placed first");
    if (s.phase !== "playing") throw new GameError("The game isn't on");
    if (!p || p.seat < 0) throw new GameError("You're watching this game");
    if (s.turnPlayerId !== id) throw new GameError("It's not your turn");
    // Only the public board decides whether a square can be fired at, so the answer gives nothing away.
    const err = shotError(s.boards[1 - p.seat], cell);
    if (err) throw new GameError(err);
    this.shoot(p, cell as number, null);
  }

  private beginTurn(p: PlayerState): void {
    const s = this.s;
    s.turnPlayerId = p.id;
    s.turnShots = s.shotsLeft = turnShots(this.rules, s.boards[p.seat]);
    this.startShot(p);
  }

  /** Each shot has its own clock: at the start of a turn, and after each shot when the turn goes on. */
  private startShot(p: PlayerState): void {
    const s = this.s;
    const now = this.io.now();
    if (p.cpu) {
      startTurnClock(s, CLOCK, now, null, true);
      s.timer = { kind: "cpu", at: now + CPU_MS };
      this.touch();
    } else if (this.unwatched) {
      this.armShot(startTurnClock(s, CLOCK, now, null, true));
    } else {
      this.armShot(startTurnClock(s, CLOCK, now, s.settings.turnSeconds * 1000, this.io.isConnected(p.id)));
    }
  }

  private armShot(at: number | null): void {
    this.s.timer = at === null ? null : { kind: "turn", at };
    this.touch();
  }

  /**
   * Fire at `cell` for `p` (already checked). `why`, when the game fires for them: what to say
   * about it.
   */
  private shoot(p: PlayerState, cell: number, why: string | null): void {
    const s = this.s;
    const live = this.fleets();
    if (!live) return;
    const other = this.opponent(p);
    const result = fire(s.boards[other.seat], live.fleets[other.id], cell);
    s.last = { n: (s.last?.n ?? 0) + 1, seat: p.seat, cell, hit: result.hit, sunk: result.sunk, auto: why !== null };
    const outcome = !result.hit
      ? "a miss"
      : result.sunk === null
        ? "a hit!"
        : `a hit, and the ${SHIPS[result.sunk].name} goes down!`;
    const square = cellName(cell);
    this.event(
      why
        ? `⏱ ${p.name} ${why}, so the game fires at ${square} for them: ${outcome}`
        : `${p.name} fires at ${square}: ${outcome}`,
    );
    this.touch();
    if (result.won) return this.finish(p.seat, "sunk");
    s.shotsLeft = shotsAfter(this.rules, s.shotsLeft, result);
    if (s.shotsLeft > 0) this.startShot(p);
    else this.beginTurn(other);
  }

  // ---------------------------------------------------------------- the end

  /**
   * Both seats get colours of their own. They can clash: a watcher who takes a seat keeps theirs.
   * Whoever joined first keeps it.
   */
  private uniqueSeatColors(): void {
    const players = this.s.players;
    const [a, b] = seated(this.s).sort((x, y) => players.indexOf(x) - players.indexOf(y));
    if (!a || !b || a.color !== b.color) return;
    const free = this.colors.filter((c) => c !== a.color);
    b.color = free.find((c) => !players.some((o) => o.color === c)) ?? free[0];
  }

  private forfeit(p: PlayerState): void {
    p.out = "left";
    this.finish(1 - p.seat, "left");
  }

  private finish(winner: number, ending: Ending): void {
    const s = this.s;
    const live = this.live?.game === s.game ? this.live : null;
    s.phase = "gameover";
    s.turnPlayerId = null;
    s.turnShots = s.shotsLeft = 0;
    s.turnDeadline = s.clockEnd = null;
    s.placeDeadline = null;
    s.timer = null;
    s.ending = ending;
    s.winners = [s.seats[winner]];
    // The game is over: both fleets are public now.
    s.reveal = live ? s.seats.map((id) => (live.fleets[id] ?? []).map((q) => ({ ...q }))) : null;
    for (const p of s.players) p.placeAwayAt = null;
    const w = this.player(s.seats[winner])!;
    const l = this.player(s.seats[1 - winner])!;
    if (ending === "sunk") this.event(`🏆 ${w.name} sinks ${l.name}'s whole fleet and wins!`);
    else this.event(`${l.name} left the game. ${w.name} wins!`);
    this.touch();
  }

  // ---------------------------------------------------------------- timers

  onTimer(): void {
    const s = this.s;
    const t = s.timer;
    if (!t) return;
    const now = this.io.now();
    if (t.kind === "place") {
      if (s.phase !== "placing") return void (s.timer = null);
      if (now < t.at - EARLY_MS) return;
      return this.placeTimeUp(now);
    }
    if (s.phase !== "playing") return void (s.timer = null);
    if (t.kind === "cpu") {
      if (now < t.at - EARLY_MS) return;
    } else if (!turnTimeUp(s, CLOCK, now)) {
      // Not yet; or it passed long ago while nobody was here to notice, and they get AWAY_MS more.
      if (s.turnDeadline !== t.at) this.armShot(s.turnDeadline);
      return;
    }
    s.timer = null;
    this.touch();
    const p = this.player(s.turnPlayerId ?? "");
    if (!p) return;
    if (t.kind === "cpu" && !p.cpu) return this.startShot(p);
    const why = t.kind === "cpu" ? null : this.io.isConnected(p.id) ? "ran out of time" : "is away";
    this.shoot(p, this.aim(p, p.cpu ?? "normal"), why);
  }

  /**
   * Where a CPU, or the game firing for a player, aims. It's given only the public record of the
   * grid it fires at. A square it can't fire at (never expected) becomes the first open one, so
   * a game can't stall on it.
   */
  private aim(p: PlayerState, level: CpuLevel): number {
    const target = this.s.boards[1 - p.seat];
    const cell = chooseShot(target, level, mulberry32(randomSeed()));
    return shotError(target, cell) === null ? cell : target.shots.indexOf(UNKNOWN);
  }

  /** The placing clock ran out, or someone away has been gone too long: they go in with the fleet they have. */
  private placeTimeUp(now: number): void {
    const s = this.s;
    const all = s.placeDeadline !== null && now >= s.placeDeadline - EARLY_MS;
    for (const p of seated(s)) {
      if (p.ready) continue;
      if (all) {
        p.ready = true;
        this.event(`⏱ Time's up: ${p.name}'s fleet goes in as it is`);
      } else if (p.placeAwayAt !== null && now >= p.placeAwayAt - EARLY_MS) {
        p.ready = true;
        this.event(`${p.name} is away, so their fleet goes in as it is`);
      }
      if (p.ready) p.placeAwayAt = null;
    }
    this.touch();
    if (seated(s).every((p) => p.ready)) return this.beginBattle();
    this.armPlacing();
  }
}
