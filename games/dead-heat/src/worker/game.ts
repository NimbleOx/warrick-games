import type { BasePlayer, CpuLevel } from "@warrick/kit/shared/protocol";
import { mulberry32, randomSeed, type Rng } from "@warrick/kit/shared/rng";
import { Lobby, baseState, cleanName, type GameIO } from "@warrick/kit/worker/lobby";
import { COUNTDOWN_MS, LIVES, ROUNDOVER_MS, TICK_HZ } from "../shared/constants";
import {
  DEFAULT_SETTINGS,
  SETTING_CHOICES,
  courseOpts,
  pointsFor,
  rankPlayers,
  roundSeed,
  type GameState,
  type PlayerState,
  type RunMsg,
  type ServerMsg,
  type Settled,
} from "../shared/protocol";
import { Race } from "../shared/race";

export { GameError, type GameIO } from "@warrick/kit/worker/lobby";

const CPU_NAMES = ["Cinder", "Clinker", "Sooty", "Flux", "Ember", "Rivet", "Bellows", "Tongs", "Slag", "Kindle"];
/** Starting alone adds one CPU of each level. */
const SOLO_LEVELS: readonly CpuLevel[] = ["easy", "normal", "hard"];
/**
 * Playing a CPU-only remainder out runs at most this many ticks a pass (a whole round of 7 CPUs
 * is ~150 ms in Node; this keeps a pass near 30 ms and the rest done in half a second).
 */
const PLAYOUT_TICKS = 900;
/** What each drop is called in the log. */
const DROP_NAMES: Record<string, string> = { teeth: "slag teeth", anvil: "an anvil" };

export function newGameState(code: string, now: number): GameState {
  return {
    ...baseState(code, now, DEFAULT_SETTINGS),
    phase: "lobby",
    round: 0,
    run: 0,
    seed: 0,
    startAt: null,
    runners: [],
    roundBase: null,
    winners: [],
    endTick: null,
    timer: null,
  };
}

/**
 * Dead Heat's rules on top of the kit's lobby: a match of rounds, each a countdown, the race and
 * the results. The room's loop advances the race (the kit's `live`, in memory only) to the clock
 * and sends a frame. The lobby is only open in the "lobby" phase; a finished match sits in
 * "gameover" until the host takes everyone back.
 */
export class Game extends Lobby<GameState, ServerMsg, Race> {
  protected readonly choices = SETTING_CHOICES;
  protected readonly cpuNames = CPU_NAMES;
  protected readonly finishedPhase = "gameover";

  constructor(
    s: GameState,
    io: GameIO,
    race: Race | null = null,
    private rng: Rng = mulberry32(randomSeed()),
  ) {
    super(s, io, race);
  }

  /** The round being run: the kit's `live`. See `recover()`. */
  get race(): Race | null {
    return this.live;
  }

  set race(race: Race | null) {
    this.live = race;
  }

  protected betweenRounds(): boolean {
    return this.s.phase === "lobby";
  }

  protected createPlayer(base: BasePlayer): PlayerState {
    return { ...base, score: 0, wins: 0, lasted: null, gained: 0, won: false, livesLeft: 0 };
  }

  /** Someone arriving mid-match gets a seat, and runs from the next round. */
  protected joinMidGame(): boolean {
    return true;
  }

  /** Someone who leaves their name blank is "Runner 3", not "Player 3". */
  addHuman(rawName: string): PlayerState {
    return super.addHuman(cleanName(rawName, `Runner ${this.s.nextPlayerNum}`));
  }

  /** Leaving mid-round takes the runner out of the round, and the player out of the standings. */
  leave(id: string): void {
    if (!this.player(id)) return;
    this.race?.remove(id);
    this.s.runners = this.s.runners.filter((r) => r !== id);
    super.leave(id);
  }

  // ---------------------------------------------------------------- running

  /** A runner's inputs. Stale ones (another run), and any outside a round, are ignored. */
  run(id: string, msg: RunMsg): void {
    const s = this.s;
    if (msg.run !== s.run || (s.phase !== "countdown" && s.phase !== "running")) return;
    this.race?.submit(id, msg);
  }

  /** One pass of the loop, every FRAME_MS while a round is on: the race to the clock, and a frame. */
  tick(): void {
    const s = this.s;
    const race = this.race;
    if (s.phase !== "running" || !race || s.startAt === null) return;
    race.advance(this.clockTick(), { maxTicks: PLAYOUT_TICKS });
    const frame = race.frame(s.run);
    this.outbox.push(frame);
    if (frame.p) this.logDrops(frame.p);
    if (race.result) this.roundOver();
  }

  /** The round's clock now, in ticks from `startAt`. */
  private clockTick(): number {
    return Math.floor(((this.io.now() - this.s.startAt!) * TICK_HZ) / 1000);
  }

  private logDrops(settled: Settled[]): void {
    const race = this.race!;
    for (const [i, takers] of settled) {
      if (takers.length === 0) continue;
      const names = takers.map((id) => this.player(id)?.name ?? "Someone");
      const who = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
      const kind = race.course.pickups[i]?.drop.kind ?? "";
      const what = DROP_NAMES[kind] ?? `a ${kind}`;
      const rest = race.runners.filter((r) => !takers.includes(r.id));
      const on = rest.length === 1 ? (this.player(rest[0].id)?.name ?? "someone") : "everyone else";
      this.event(`🔩 ${who} dropped ${what} on ${on}`);
    }
  }

  // ---------------------------------------------------------------- the match

  start(byId: string): void {
    // Drops players who closed their tab in the lobby, and seats watchers in any free seats.
    this.beginStart(byId, 1, "runners");
    if (this.participants.length === 1) for (const level of SOLO_LEVELS) this.addRival(level);
    for (const p of this.s.players) Object.assign(p, { score: 0, wins: 0, lasted: null, gained: 0, won: false, livesLeft: 0 });
    this.s.round = 0;
    this.s.seed = Math.floor(this.rng() * 4294967296) >>> 0;
    const n = this.s.settings.rounds;
    this.event(`Shift starts! ${n} rounds${this.s.settings.pickups ? "" : ", no pickups"}.`);
    this.startRound();
  }

  /** A CPU for a solo match. It stays in the lobby afterwards, like any CPU. */
  private addRival(level: CpuLevel): void {
    const used = new Set(this.s.players.map((p) => p.name));
    const name = `CPU ${this.cpuNames.find((n) => !used.has(`CPU ${n}`)) ?? this.s.nextPlayerNum}`;
    this.s.players.push(this.newPlayer(`p${this.s.nextPlayerNum++}`, name, level));
  }

  protected resetForLobby(): void {
    const s = this.s;
    s.round = 0;
    s.startAt = null;
    s.runners = [];
    s.roundBase = null;
    s.winners = [];
    s.endTick = null;
    s.timer = null;
    this.race = null;
    for (const p of s.players) Object.assign(p, { lasted: null, gained: 0, won: false, livesLeft: 0 });
  }

  /**
   * Called when someone says hello to a round that isn't being run. A round paused with nobody
   * here goes on after a countdown, every runner where it was and the clock from where it stopped.
   * The race only lives in memory, so after a restart the round starts again from the countdown,
   * with scores back to what they were when it began.
   */
  recover(): void {
    const s = this.s;
    if (s.phase !== "countdown" && s.phase !== "running") return;
    if (!this.race) {
      for (const p of s.players) {
        const base = s.roundBase?.[p.id];
        if (base) [p.score, p.wins] = base;
      }
      s.round--;
      this.event(`Round ${s.round + 1} was interrupted — starting it again`);
      this.startRound();
    } else if (s.phase === "running" || (s.timer?.at ?? 0) < this.io.now()) {
      this.event(`Going on with round ${s.round}`);
      this.countdown(this.race.clock);
    }
  }

  private startRound(): void {
    const s = this.s;
    s.round++;
    s.run++;
    s.winners = [];
    s.endTick = null;
    s.roundBase = {};
    for (const p of s.players) s.roundBase[p.id] = [p.score, p.wins];
    // People who have gone away sit this one out, unless nobody's left.
    let runners = this.participants.filter((p) => p.cpu || this.io.isConnected(p.id));
    if (!runners.length) runners = this.participants;
    s.runners = runners.map((p) => p.id);
    for (const p of s.players) {
      const runs = s.runners.includes(p.id);
      Object.assign(p, { lasted: null, gained: 0, won: false, livesLeft: runs ? LIVES : 0 });
    }
    this.race = new Race({
      seed: roundSeed(s.seed, s.round),
      opts: courseOpts(s.settings),
      entrants: runners.map((p) => ({ id: p.id, cpu: p.cpu })),
    });
    this.event(`Round ${s.round} of ${s.settings.rounds}`);
    this.countdown(0);
  }

  /** The round starts (or goes on, at tick `from`) in COUNTDOWN_MS. Everyone gets the race as it is. */
  private countdown(from: number): void {
    const s = this.s;
    const at = this.io.now() + COUNTDOWN_MS;
    s.phase = "countdown";
    s.startAt = at - Math.round((from * 1000) / TICK_HZ);
    s.timer = { kind: "countdown", at };
    this.outbox.push({ t: "race", race: this.race!.snapshot(s.run, s.startAt) });
    this.touch();
  }

  private roundOver(): void {
    const s = this.s;
    const result = this.race!.result!;
    for (const id of s.runners) {
      const p = this.player(id);
      const lasted = result.lasted[id];
      if (!p || lasted === undefined) continue;
      const won = result.winners.includes(id);
      p.lasted = lasted;
      p.won = won;
      p.gained = pointsFor(lasted, won);
      p.livesLeft = result.lives[id] ?? 0;
      p.score += p.gained;
      if (won) p.wins++;
    }
    s.winners = result.winners.filter((id) => this.player(id));
    s.endTick = result.endTick;
    const names = s.winners.map((id) => this.player(id)!.name);
    if (names.length === 1) this.event(`🏆 ${names[0]} wins round ${s.round}`);
    else if (names.length > 1) this.event(`🏆 Dead heat! ${names.join(" and ")} share round ${s.round}`);
    else this.event(`Round ${s.round}: nobody made it`);
    s.phase = "roundover";
    s.timer = { kind: "roundover", at: this.io.now() + ROUNDOVER_MS };
    this.race = null;
    this.touch();
  }

  private afterRoundOver(): void {
    const s = this.s;
    if (s.round >= s.settings.rounds) {
      s.phase = "gameover";
      s.timer = null;
      s.startAt = null;
      const best = [...this.participants].sort(rankPlayers)[0];
      if (best) this.event(`🎉 ${best.name} wins the match!`);
      this.touch();
      return;
    }
    this.startRound();
  }

  // ---------------------------------------------------------------- timers

  onTimer(): void {
    // The race was lost (the room restarted, or slept through the countdown): run the round again.
    if (!this.race) this.recover();
    const s = this.s;
    const t = s.timer;
    if (!t || this.io.now() < t.at - 25) return;
    s.timer = null;
    if (t.kind === "countdown" && s.phase === "countdown") s.phase = "running";
    else if (t.kind === "roundover" && s.phase === "roundover") this.afterRoundOver();
    this.touch();
  }
}
