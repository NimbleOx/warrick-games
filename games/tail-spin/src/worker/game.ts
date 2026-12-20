import type { BasePlayer, CpuLevel } from "@warrick/kit/shared/protocol";
import { mulberry32, randInt, randomSeed, shuffle, type Rng } from "@warrick/kit/shared/rng";
import { Lobby, baseState, cleanName, type GameIO } from "@warrick/kit/worker/lobby";
import { steer } from "../shared/ai";
import { COUNTDOWN_MS, PLAYER_COLORS, ROUNDOVER_MS } from "../shared/constants";
import { LAYOUTS, startSpots } from "../shared/layouts";
import {
  DEFAULT_SETTINGS,
  SETTING_CHOICES,
  SOLO_SNAKES,
  placeRound,
  rankPlayers,
  simConfig,
  type GameState,
  type PlayerState,
  type ServerMsg,
} from "../shared/protocol";
import { Sim, lengthOf, type Dir } from "../shared/sim";

const CPU_NAMES = ["Basil", "Clover", "Fennel", "Sorrel", "Thistle", "Bramble", "Nettle", "Juniper", "Tansy", "Yarrow"];

export function newGameState(code: string, now: number): GameState {
  return {
    ...baseState(code, now, DEFAULT_SETTINGS),
    round: 0,
    firstLayout: 0,
    solo: false,
    result: null,
    phaseDeadline: null,
    timer: null,
  };
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function ordinal(n: number): string {
  const tens = n % 100;
  const suffix = tens >= 11 && tens <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  return `${n}${suffix}`;
}

/** "A", "A and B", "A, B and C". */
function names(list: string[]): string {
  return list.length <= 1 ? (list[0] ?? "") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`;
}

/**
 * Tail Spin's rules on top of the kit's lobby: the fillers, rounds on a timer, steering, the tick
 * that moves the snakes, the placings, and the countdown and pause between rounds. The lobby is
 * only open in the "lobby" phase, and a finished match sits in "gameover" until the host takes
 * everyone back.
 *
 * The round itself (the kit's `live`, a `Sim`) is in memory only; see `recover()`. Points, wins
 * and bests are only given when a round ends, so a round lost to a restart has nothing to take back.
 */
export class Game extends Lobby<GameState, ServerMsg, Sim> {
  protected readonly choices = SETTING_CHOICES;
  protected readonly colors = PLAYER_COLORS;
  protected readonly cpuNames = CPU_NAMES;
  protected readonly finishedPhase = "gameover";

  constructor(
    s: GameState,
    io: GameIO,
    sim: Sim | null = null,
    private rng: Rng = mulberry32(randomSeed()),
  ) {
    super(s, io, sim);
  }

  /** The round in progress: the kit's `live`. */
  get sim(): Sim | null {
    return this.live;
  }

  set sim(sim: Sim | null) {
    this.live = sim;
  }

  protected betweenRounds(): boolean {
    return this.s.phase === "lobby";
  }

  protected createPlayer(base: BasePlayer): PlayerState {
    // Everyone starts out connected, CPUs included.
    return { ...base, connected: true, score: 0, wins: 0, best: 0, filler: false };
  }

  // ---------------------------------------------------------------- players

  /**
   * Someone who leaves their name blank is "Snake 3". Mid-match, a newcomer takes a filler's seat
   * (see `joinMidGame`), even when every seat is taken: the lobby would seat them as a watcher
   * before asking, so the filler steps out of the count while it does.
   */
  addHuman(rawName: string): PlayerState {
    const name = cleanName(rawName, `Snake ${this.s.nextPlayerNum}`);
    const full = !this.betweenRounds() && this.participants.length >= this.maxPlayers;
    const filler = full ? this.fillerToReplace() : null;
    if (filler) filler.spectator = true;
    const p = super.addHuman(name);
    // Still here: the newcomer didn't take its seat after all.
    if (filler && this.player(filler.id)) filler.spectator = false;
    return p;
  }

  /** A filler's seat is always free for someone new. */
  makeSpace(): boolean {
    return !!this.fillerToReplace() || super.makeSpace();
  }

  /** Mid-match, a newcomer takes over a filler's snake, and its points; with none, they watch. */
  protected joinMidGame(p: PlayerState): boolean {
    const filler = this.fillerToReplace();
    if (!filler) return false;
    const s = this.s;
    p.score = filler.score;
    p.wins = filler.wins;
    p.best = filler.best;
    p.color = filler.color;
    const sim = this.sim;
    const i = sim ? sim.index(filler.id) : -1;
    if (sim && i >= 0) sim.rename(i, p.id);
    for (const row of s.result?.rows ?? []) if (row.id === filler.id) row.id = p.id;
    this.removePlayer(filler.id);
    // `p` isn't in the list yet: count them in.
    s.solo = false;
    this.event(`${p.name} takes over ${filler.name}'s snake`);
    if (sim) this.outbox.push({ t: "snap", snap: sim.snapshot() });
    return true;
  }

  /** The filler a newcomer would replace: the one with the fewest points. None once the match is over. */
  private fillerToReplace(): PlayerState | null {
    const { phase } = this.s;
    if (phase !== "countdown" && phase !== "playing" && phase !== "roundover") return null;
    let pick: PlayerState | null = null;
    for (const p of this.s.players) if (p.filler && (!pick || p.score < pick.score)) pick = p;
    return pick;
  }

  /** Mid-match, a player who leaves stays in the standings, marked gone; their snake leaves the floor. */
  leave(id: string): void {
    const p = this.player(id);
    if (!p) return;
    if (this.s.phase === "lobby" || p.spectator) {
      super.leave(id);
    } else {
      this.event(`${p.name} left the game`);
      this.setConnected(id, false);
    }
  }

  /** A player who goes mid-round takes their snake off the floor; it comes back when they do. */
  setConnected(id: string, connected: boolean): void {
    const p = this.player(id);
    if (!p || p.cpu || p.connected === connected) return;
    super.setConnected(id, connected);
    const i = this.snakeIndex(id);
    if (i >= 0) this.sim!.setAway(i, !connected);
  }

  // ---------------------------------------------------------------- steering

  turn(id: string, dir: Dir): void {
    const i = this.snakeIndex(id);
    if (i >= 0) this.sim!.queueTurn(i, dir);
  }

  sprint(id: string, on: boolean): void {
    const i = this.snakeIndex(id);
    if (i >= 0) this.sim!.setSprint(i, on);
  }

  /** This player's snake in the round being played (or counted down), or -1. */
  private snakeIndex(id: string): number {
    const { phase } = this.s;
    const p = this.player(id);
    if (!this.sim || !p || p.spectator || (phase !== "countdown" && phase !== "playing")) return -1;
    return this.sim.index(id);
  }

  /**
   * One step of the round. The room calls this on every tick while the phase is "playing". It
   * leaves the state and the log alone: clients see crashes and pickups in the frames.
   */
  tick(): void {
    const sim = this.sim;
    if (this.s.phase !== "playing" || !sim) return;
    sim.snakes.forEach((snake, i) => {
      if (!snake.alive) return;
      const level = this.player(snake.id)?.cpu;
      if (!level) return;
      const move = steer(sim, i, level, this.rng);
      if (move.dir !== null) sim.queueTurn(i, move.dir);
      sim.setSprint(i, move.sprint);
    });
    this.outbox.push({ t: "frame", f: sim.step() });
    if (sim.over) this.roundOver();
  }

  // ---------------------------------------------------------------- match flow

  start(byId: string): void {
    const s = this.s;
    // Drops players who closed their tab in the lobby, and seats watchers in any free seats.
    this.beginStart(byId, 1, "snakes");
    this.removeFillers();
    let target = s.settings.fill;
    if (this.participants.length === 1) target = Math.max(target, SOLO_SNAKES);
    target = Math.min(target, this.maxPlayers);
    while (this.participants.length < target) this.addFiller(s.settings.cpuLevel);
    const seated = this.participants;
    const humans = seated.filter((p) => !p.cpu);
    s.solo = humans.length === 1 && seated.every((p) => !p.cpu || p.filler);
    for (const p of s.players) p.score = p.wins = p.best = 0;
    s.round = 0;
    s.result = null;
    s.firstLayout = randInt(this.rng, 0, LAYOUTS.length - 1);
    const rounds = plural(s.settings.rounds, "round");
    const minutes = plural(s.settings.minutes, "minute");
    this.event(
      s.solo
        ? `Game on! ${humans[0].name} against ${plural(seated.length - 1, "CPU")}: ${rounds} of ${minutes}.`
        : `Game on! ${seated.length} snakes, ${rounds} of ${minutes}.`,
    );
    this.startRound();
  }

  protected resetForLobby(): void {
    const s = this.s;
    this.removeFillers();
    s.round = 0;
    s.result = null;
    s.solo = false;
    s.phaseDeadline = null;
    s.timer = null;
    this.sim = null;
  }

  /**
   * A round that stopped ticking picks back up: when someone comes back to a room everyone had
   * left, or after a restart. With the round still in memory, it carries on after a countdown. A
   * restart loses it (it's in memory only), so the round starts over; nothing was given for it
   * yet, so there's nothing to take back.
   */
  recover(): void {
    const s = this.s;
    if (s.phase !== "countdown" && s.phase !== "playing") return;
    if (!this.sim) {
      s.round--;
      this.event(`Round ${s.round + 1} was interrupted: starting it again`);
      this.startRound();
    } else if (s.phase === "playing" || (s.phaseDeadline ?? 0) < this.io.now()) {
      this.event(`Resuming round ${s.round}`);
      this.countdown();
    }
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

  private startRound(): void {
    const s = this.s;
    const rng = this.rng;
    s.round++;
    s.result = null;
    const seated = this.participants;
    const layout = (s.firstLayout + s.round - 1) % LAYOUTS.length;
    const cfg = simConfig(s.settings, seated.length, layout);
    const ids = shuffle(
      rng,
      seated.map((p) => p.id),
    );
    const spots = startSpots(ids.length, cfg.w, cfg.h, rng);
    const sim = Sim.create(
      cfg,
      ids.map((id, i) => ({ id, ...spots[i] })),
      Math.floor(rng() * 0x100000000),
    );
    // Players who have gone sit the round out until they're back.
    ids.forEach((id, i) => {
      const p = this.player(id);
      if (p && !p.cpu && !p.connected) sim.setAway(i, true);
    });
    this.sim = sim;
    this.event(`Round ${s.round} of ${s.settings.rounds}: ${LAYOUTS[layout].name}`);
    this.countdown();
  }

  private countdown(): void {
    const s = this.s;
    s.phase = "countdown";
    s.phaseDeadline = this.io.now() + COUNTDOWN_MS;
    s.timer = { kind: "countdown", at: s.phaseDeadline };
    this.outbox.push({ t: "snap", snap: this.sim!.snapshot() });
    this.touch();
  }

  private roundOver(): void {
    const s = this.s;
    const sim = this.sim!;
    const result = placeRound(
      s.round,
      sim.snakes.map((snake) => ({ id: snake.id, length: lengthOf(snake), best: snake.best })),
    );
    for (const row of result.rows) {
      const p = this.player(row.id);
      if (!p) continue;
      p.score += row.points;
      p.best = Math.max(p.best, row.best);
    }
    const first = result.rows.filter((r) => r.place === 1);
    const nameOf = (id: string) => this.player(id)?.name ?? "?";
    if (first.length === 1) {
      const winner = this.player(first[0].id);
      if (winner) winner.wins++;
      this.event(`${nameOf(first[0].id)} wins round ${s.round} with a snake ${first[0].length} long`);
    } else if (first.length > 1) {
      this.event(`Round ${s.round} is shared by ${names(first.map((r) => nameOf(r.id)))}, ${first[0].length} long`);
    }
    s.result = result;
    s.phase = "roundover";
    s.phaseDeadline = this.io.now() + ROUNDOVER_MS;
    s.timer = { kind: "roundover", at: s.phaseDeadline };
    this.touch();
  }

  private afterRoundOver(): void {
    const s = this.s;
    if (s.round < s.settings.rounds) return this.startRound();
    s.phase = "gameover";
    s.phaseDeadline = null;
    s.timer = null;
    const ranked = [...this.participants].sort(rankPlayers);
    const me = s.solo ? ranked.find((p) => !p.cpu) : undefined;
    if (me) {
      const place = 1 + ranked.filter((p) => rankPlayers(p, me) < 0).length;
      const level = s.settings.cpuLevel;
      this.event(
        place === 1
          ? `${me.name} beats the ${level} CPUs!`
          : `${me.name} finishes ${ordinal(place)} of ${ranked.length} against the ${level} CPUs`,
      );
    } else if (ranked.length) {
      const top = ranked.filter((p) => rankPlayers(p, ranked[0]) === 0);
      this.event(top.length === 1 ? `${top[0].name} wins the game!` : `${names(top.map((p) => p.name))} share the win!`);
    }
    this.touch();
  }

  // ---------------------------------------------------------------- timers

  onTimer(): void {
    // The round was lost (the room restarted, or slept through the countdown): play it again.
    if (!this.sim) this.recover();
    const s = this.s;
    const t = s.timer;
    if (!t || this.io.now() < t.at - 25) return;
    s.timer = null;
    if (t.kind === "countdown" && s.phase === "countdown") {
      s.phase = "playing";
      s.phaseDeadline = null;
    } else if (t.kind === "roundover" && s.phase === "roundover") {
      this.afterRoundOver();
    }
    this.touch();
  }
}
