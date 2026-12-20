import type { BasePlayer } from "@warrick/kit/shared/protocol";
import { mulberry32, randomSeed, shuffle, type Rng } from "@warrick/kit/shared/rng";
import { Lobby, baseState, type GameIO } from "@warrick/kit/worker/lobby";
import { CpuBrain } from "../shared/ai";
import { QUARTER, ROUND_MAX, SEATS } from "../shared/constants";
import {
  DEFAULT_SETTINGS,
  MAX_KEEPS,
  SETTING_CHOICES,
  cornersFor,
  packWorld,
  rankPlayers,
  type GameState,
  type PlayerState,
  type RoundEnd,
  type ServerMsg,
} from "../shared/protocol";
import { World, addDueBalls, countBricks, startWorld } from "../shared/sim";

export { GameError, type GameIO } from "@warrick/kit/worker/lobby";

/** A human's controls as last heard: where their paddle should go, and whether catch is held. */
export interface InputState {
  tgt: number;
  catch: boolean;
}

/** The round in progress. Memory only: it changes every tick, far too often to persist. */
export interface LiveRound {
  world: World;
  /** CPU brains by seat. */
  brains: Map<number, CpuBrain>;
  /** Where new balls head. */
  rng: Rng;
}

/** What the room keeps in memory between messages and ticks. */
export interface Live {
  round: LiveRound | null;
  inputs: Map<string, InputState>;
}

const CPU_NAMES = ["Mortar", "Buttress", "Gable", "Turret", "Rampart", "Parapet", "Bastion", "Moat"];
export const COUNTDOWN_MS = 3000;
const ROUNDOVER_MS = 3500;
/** Humans who dropped this recently still get a keep in the next round (a reload, a deploy). */
const AWAY_GRACE_MS = 20000;

export function newGameState(code: string, now: number): GameState {
  return {
    ...baseState(code, now, DEFAULT_SETTINGS),
    round: 0,
    order: [],
    setup: null,
    roundWinnerId: null,
    roundEnd: null,
    phaseDeadline: null,
    timer: null,
  };
}

export function newLive(): Live {
  return { round: null, inputs: new Map() };
}

/**
 * Keep Away's rules on top of the kit's lobby: input, rounds, the tick, scoring, and the timers between
 * rounds. The lobby is only open in the "lobby" phase, and a finished match sits in "gameover" until the
 * host takes everyone back. The room owns the sockets, storage, alarm and tick loop; this only changes
 * `s` and `live` and queues messages.
 */
export class Game extends Lobby<GameState, ServerMsg, Live> {
  declare live: Live;
  protected readonly choices = SETTING_CHOICES;
  protected readonly cpuNames = CPU_NAMES;
  protected readonly finishedPhase = "gameover";
  protected readonly maxPlayers = MAX_KEEPS;

  constructor(s: GameState, io: GameIO, live: Live | null = null) {
    super(s, io, live ?? newLive());
  }

  protected betweenRounds(): boolean {
    return this.s.phase === "lobby";
  }

  /** Arriving after a match is over gets you a keep for the next one; mid-match, you watch until the next round. */
  protected joinMidGame(): boolean {
    return this.s.phase === "gameover";
  }

  protected createPlayer(base: BasePlayer): PlayerState {
    // CPUs count as connected too.
    return { ...base, connected: true, awaySince: null, score: 0, bricks: 0, razed: 0 };
  }

  // ---------------------------------------------------------------- players

  addHuman(rawName: string): PlayerState {
    const p = super.addHuman(rawName);
    // The lobby logged them as watching; mid-match there may be a corner for them next round.
    const joined = this.logs.at(-1);
    if (p.spectator && this.inMatch() && this.participants.length < this.maxPlayers && joined) {
      joined.text = `${p.name} joined — in from the next round`;
    }
    return p;
  }

  leave(id: string): void {
    const p = this.player(id);
    if (!p) return;
    if (this.inMatch() && !p.spectator) {
      // Their keep goes with them; rounds won so far go too.
      this.dropKeep(id);
      this.removePlayer(id);
      this.event(`${p.name} left the game`);
    } else {
      super.leave(id);
    }
    this.live.inputs.delete(id);
  }

  setConnected(id: string, connected: boolean): void {
    const p = this.player(id);
    if (!p || p.cpu) return;
    p.connected = connected;
    p.awaySince = connected ? null : this.io.now();
    // A dropped player's paddle stays where it was headed, and lets go of any ball.
    const inp = this.live.inputs.get(id);
    if (inp) inp.catch = false;
    this.touch();
  }

  // ---------------------------------------------------------------- input

  /** An input message from a human: where the paddle should go, and whether catch is held. */
  input(id: string, tgt: number, hold: boolean): void {
    if (!Number.isFinite(tgt)) return;
    this.live.inputs.set(id, { tgt: Math.max(0, Math.min(QUARTER, Math.round(tgt))), catch: hold });
  }

  // ---------------------------------------------------------------- match flow

  start(byId: string): void {
    // Drops players who closed their tab in the lobby, and seats watchers in any free corners.
    this.beginStart(byId, 2, "keeps");
    for (const p of this.s.players) p.score = p.bricks = p.razed = 0;
    this.s.round = 0;
    this.s.order = shuffle(
      mulberry32(randomSeed()),
      this.participants.map((p) => p.id),
    );
    const n = this.s.settings.target;
    this.event(`Game on! First to ${n} round${n === 1 ? "" : "s"} wins.`);
    this.startRound();
  }

  /** Back to the lobby: forget the match, and drop players who closed their tab. */
  protected resetForLobby(): void {
    const s = this.s;
    s.round = 0;
    s.order = [];
    s.setup = null;
    s.roundWinnerId = null;
    s.roundEnd = null;
    s.phaseDeadline = null;
    s.timer = null;
    this.live.round = null;
    for (const p of [...s.players]) {
      if (!p.cpu && !p.connected) this.removePlayer(p.id);
    }
  }

  /** Who gets a keep this round, in dealing order. Spectators waiting for a round come in if there's room. */
  private roundPlayers(): PlayerState[] {
    const s = this.s;
    const now = this.io.now();
    for (const p of s.players) {
      if (p.spectator && !p.cpu && p.connected && this.participants.length < this.maxPlayers) {
        p.spectator = false;
        this.event(`${p.name} is in`);
      }
    }
    const playing = this.participants.filter((p) => p.cpu || p.connected || now - (p.awaySince ?? 0) < AWAY_GRACE_MS);
    // Newcomers go to the end of the order; anyone gone drops out of it.
    s.order = s.order.filter((id) => playing.some((p) => p.id === id));
    for (const p of playing) if (!s.order.includes(p.id)) s.order.push(p.id);
    return s.order.map((id) => this.player(id)!);
  }

  private startRound(): void {
    const s = this.s;
    const players = this.roundPlayers();
    if (players.length < 2) {
      this.event("Not enough keeps left to play on");
      this.gameOver();
      return;
    }
    s.round++;
    // Everyone moves round one place each round. With three players one corner sits between the
    // other two, which is the safest place to be, so it's shared out.
    const corners = cornersFor(players.length);
    const seats: (string | null)[] = new Array(SEATS).fill(null);
    players.forEach((p, i) => {
      seats[corners[(i + s.round) % players.length]] = p.id;
    });
    s.setup = { seats };
    s.roundWinnerId = null;
    s.roundEnd = null;
    this.beginRound(`Round ${s.round}`);
  }

  /** Build the live round from the stored setup (or carry on with `keep`) and count down to it. */
  private beginRound(announce: string | null, keep?: LiveRound): void {
    const s = this.s;
    const setup = s.setup!;
    if (keep) {
      this.live.round = keep;
    } else {
      // A player who left while the round was being rebuilt has no keep.
      const world = new World(startWorld(setup.seats.map((id) => !!id && !!this.player(id))));
      const brains = new Map<number, CpuBrain>();
      setup.seats.forEach((id, seat) => {
        const cpu = id ? this.player(id)?.cpu : null;
        if (cpu) brains.set(seat, new CpuBrain(cpu, mulberry32(randomSeed())));
      });
      this.live.round = { world, brains, rng: mulberry32(randomSeed()) };
      // Paddles start in the middle of their arcs, whatever was held last round.
      this.live.inputs.clear();
    }
    s.phase = "countdown";
    s.phaseDeadline = this.io.now() + COUNTDOWN_MS;
    s.timer = { kind: "countdown", at: s.phaseDeadline };
    if (announce) this.event(announce);
    // The state goes first: clients need the round's setup (who has which corner) to make sense of its
    // world. Sent here, it also stands in for the room's own state message, which would come after.
    this.outbox.push(
      { t: "state", state: s, now: this.io.now() },
      { t: "round", world: packWorld(this.live.round.world.snapshot()) },
    );
    this.touch();
  }

  /**
   * The room lost its memory mid-round (a deploy restarts every Durable Object): start the current
   * round again, with a fresh countdown.
   */
  recover(): void {
    const s = this.s;
    if ((s.phase !== "countdown" && s.phase !== "playing") || !s.setup || this.live.round) return;
    this.beginRound(`Round ${s.round} restarted`);
  }

  /** The round paused because nobody was connected; someone's back, so count down and carry on. */
  resume(): void {
    const live = this.live.round;
    if (this.s.phase !== "playing" || !live) return;
    this.beginRound(`Round ${this.s.round} resumes`, live);
  }

  /**
   * Someone connected. Pick the round back up if it stalled: rebuild it after a restart, resume it if the tick
   * loop isn't running, or restart a countdown that ran out while nobody was here to see it.
   */
  wake(loopRunning: boolean): void {
    const s = this.s;
    // After a restart the room marks everyone who hasn't reconnected yet as offline. As far as the grace
    // period goes, they dropped just now.
    for (const p of s.players) {
      if (!p.cpu && !p.connected && p.awaySince === null) p.awaySince = this.io.now();
    }
    if (!this.live.round) this.recover();
    else if (s.phase === "playing" && !loopRunning) this.resume();
    else if (s.phase === "countdown" && (s.phaseDeadline ?? 0) <= this.io.now()) {
      // Only once it's run out: one still going is everyone's, and someone arriving doesn't push it back.
      s.phaseDeadline = this.io.now() + COUNTDOWN_MS;
      s.timer = { kind: "countdown", at: s.phaseDeadline };
      this.touch();
    }
  }

  /** One server tick of the round in progress. */
  tick(): void {
    const s = this.s;
    const live = this.live.round;
    if (s.phase !== "playing" || !live || !s.setup) return;
    const w = live.world;
    const seats = s.setup.seats;
    seats.forEach((id, seat) => {
      if (!id) return;
      const brain = live.brains.get(seat);
      if (brain) {
        const m = brain.think(w, seat);
        w.setInput(seat, m.tgt, m.catch);
      } else {
        const inp = this.live.inputs.get(id);
        if (inp) w.setInput(seat, inp.tgt, inp.catch);
      }
    });
    addDueBalls(w, live.rng, s.settings.balls);
    /** The player in a seat (none for −1, a ball no paddle has touched). */
    const at = (seat: number) => this.player(seats[seat] ?? "");
    for (const ev of w.step()) {
      if (ev.k === "brick") {
        const by = at(ev.by);
        if (by && ev.by !== ev.seat) by.bricks++;
      } else if (ev.k === "fall") {
        const victim = at(ev.seat);
        const by = ev.by === ev.seat ? null : at(ev.by);
        if (by) by.razed++;
        if (victim) this.event(by ? `💥 ${by.name} brought down ${victim.name}'s keep` : `💥 ${victim.name}'s keep fell`);
        // Who's still standing shows in the scores straight away.
        this.touch();
      }
    }
    this.outbox.push({ t: "f", ...packWorld(w) });

    if (w.aliveCount <= 1) {
      const last = w.seats.findIndex((k) => k.alive);
      this.roundOver(last >= 0 ? seats[last] : null, last >= 0 ? "last" : "draw");
    } else if (w.tick >= ROUND_MAX) {
      // The bell: most bricks left takes it.
      const left = w.seats.map((k) => (k.alive ? countBricks(k.bricks) : -1));
      const most = Math.max(...left);
      const top = left.flatMap((n, seat) => (n === most ? [seat] : []));
      if (top.length === 1) this.roundOver(seats[top[0]], "time");
      else this.roundOver(null, "draw");
    }
  }

  private dropKeep(id: string): void {
    const live = this.live.round;
    const seat = this.s.setup?.seats.indexOf(id) ?? -1;
    if (live && seat >= 0) {
      live.world.fell(seat);
      live.brains.delete(seat);
    }
  }

  private roundOver(winnerId: string | null, how: RoundEnd): void {
    const s = this.s;
    s.phase = "roundover";
    const winner = winnerId ? this.player(winnerId) : undefined;
    if (winner) {
      winner.score++;
      const tally = `(${winner.score}/${s.settings.target})`;
      this.event(
        how === "time"
          ? `🏆 Time! ${winner.name} has the most bricks left and takes round ${s.round} ${tally}`
          : `🏆 ${winner.name} holds the last keep and takes round ${s.round} ${tally}`,
      );
    } else {
      this.event(how === "draw" && s.setup ? `Round ${s.round} is a draw` : `Round ${s.round}: nobody left standing`);
    }
    s.roundWinnerId = winner?.id ?? null;
    s.roundEnd = winner ? how : "draw";
    s.phaseDeadline = this.io.now() + ROUNDOVER_MS;
    s.timer = { kind: "roundover", at: s.phaseDeadline };
    this.touch();
  }

  private afterRoundOver(): void {
    if (this.participants.some((p) => p.score >= this.s.settings.target)) this.gameOver();
    else this.startRound();
  }

  private gameOver(): void {
    const s = this.s;
    s.phase = "gameover";
    s.phaseDeadline = null;
    s.timer = null;
    this.live.round = null;
    const best = [...this.participants].sort(rankPlayers)[0];
    if (best) this.event(`🎉 ${best.name} wins the game!`);
    this.touch();
  }

  // ---------------------------------------------------------------- timers

  onTimer(): void {
    const s = this.s;
    const t = s.timer;
    if (!t || this.io.now() < t.at - 25) return;
    s.timer = null;
    switch (t.kind) {
      case "countdown":
        if (s.phase === "countdown" && this.live.round) {
          s.phase = "playing";
          s.phaseDeadline = null;
        } else {
          this.recover();
        }
        break;
      case "roundover":
        if (s.phase === "roundover") this.afterRoundOver();
        break;
    }
    this.touch();
  }

  // ---------------------------------------------------------------- helpers

  /** A match is on: from its first countdown until it's over. */
  private inMatch(): boolean {
    return this.s.phase !== "lobby" && this.s.phase !== "gameover";
  }
}
