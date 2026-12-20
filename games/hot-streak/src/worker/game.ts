import type { BasePlayer, CpuLevel } from "@warrick/kit/shared/protocol";
import { mulberry32, randomSeed, shuffle } from "@warrick/kit/shared/rng";
import { GameError, Lobby, baseState, type GameIO } from "@warrick/kit/worker/lobby";
import { type ClockRules, startTurnClock, turnHolderBack, turnHolderLeft, turnTimeUp } from "@warrick/kit/worker/turns";
import { cpuMove } from "../shared/ai";
import {
  AWAY_MS,
  BANK_PAUSE_MS,
  BUST_PAUSE_MS,
  CPU_READY_MS,
  CPU_SHOW_MS,
  CPU_THINK_MAX_MS,
  CPU_THINK_MIN_MS,
  DICE,
  ROLL_MS,
} from "../shared/constants";
import {
  DEFAULT_SETTINGS,
  SETTING_CHOICES,
  rankPlayers,
  type GameState,
  type Live,
  type PlayerState,
  type ServerMsg,
  type Stamp,
  type Turn,
} from "../shared/protocol";
import { bankError, bankingMove, isBust, pickError, pickedDice, scoreOf, type Move, type TurnView } from "../shared/rules";
import { step, throwDice } from "./dice";

export { GameError, type GameIO } from "@warrick/kit/worker/lobby";

const CPU_NAMES = ["Ember", "Blaze", "Cinder", "Flint", "Scorch", "Tinder", "Wick", "Ash", "Sparky", "Lucky"];
/** The turn clock: whoever isn't here on their turn has AWAY_MS before the game banks for them. */
const CLOCK: ClockRules = { awayMs: AWAY_MS };

/** 1,250 rather than 1250, in the log. */
export const fmt = (n: number): string => n.toLocaleString("en-US");

export function newGameState(code: string, now: number): GameState {
  return {
    ...baseState(code, now, DEFAULT_SETTINGS),
    order: [],
    turn: null,
    finalBy: null,
    finalLeft: [],
    clockEnd: null,
    turnDeadline: null,
    clockTopUp: false,
    timer: null,
    winnerId: null,
  };
}

/** The game fields of a player, as a game starts (and as they are in the lobby). */
function freshFields() {
  return { score: 0, out: false, place: null, scoredAt: 0, last: null, turns: 0, busts: 0, best: 0, streaks: 0 };
}

/**
 * Hot Streak on top of the kit's lobby: turns of throwing, setting aside and banking, the final
 * round, the turn clock and the CPUs.
 *
 * Nothing about a turn is hidden, so all of it is in `s.turn` and everyone watches it live. The
 * only secrets are in `live`: the dice generator (whoever knows it knows the next roll) and what a
 * CPU has decided but not yet done. The kit doesn't save `live`; after a restart the game seeds a
 * new generator and a CPU decides again.
 */
export class Game extends Lobby<GameState, ServerMsg, Live> {
  protected readonly choices = SETTING_CHOICES;
  protected readonly cpuNames = CPU_NAMES;
  protected readonly finishedPhase = "gameover";

  constructor(s: GameState, io: GameIO, live: Live | null = null) {
    super(s, io, live);
  }

  /** Arrivals at the results watch until the next game, as they would mid-game. */
  protected betweenRounds(): boolean {
    return this.s.phase === "lobby";
  }

  protected createPlayer(base: BasePlayer): PlayerState {
    // CPUs are always there; a human's flag follows their sockets.
    return { ...base, connected: base.cpu ? true : base.connected, ...freshFields() };
  }

  /** Seats still in the game: not watching, and not gone. */
  get playing(): PlayerState[] {
    return this.s.order.map((id) => this.player(id)).filter((p): p is PlayerState => !!p && !p.spectator && !p.out);
  }

  private inGame = (id: string): boolean => {
    const p = this.player(id);
    return !!p && !p.spectator && !p.out;
  };

  /** The generator, seeded afresh if it was lost (first use, or a restart). */
  private gen(): Live {
    if (!this.live) this.live = { rng: randomSeed(), plan: null };
    return this.live;
  }

  /** A value in [0, 1) from the secret generator. */
  private random(): number {
    const live = this.gen();
    const r = step(live.rng);
    live.rng = r.rng;
    return r.value;
  }

  // ---------------------------------------------------------------- players

  setConnected(id: string, connected: boolean): void {
    const p = this.player(id);
    // A second tab, or a hello from someone already here, changes nothing. A reload needs nothing
    // sent: the state has the whole turn.
    if (!p || p.cpu || p.connected === connected) return;
    p.connected = connected;
    const t = this.s.turn;
    if (this.s.phase === "playing" && t?.id === id && !t.auto && (t.stage === "ready" || t.stage === "rolled")) {
      // A missing player gets a short grace before the game banks for them; back, they get the clock they had.
      const now = this.io.now();
      this.armTurn(connected ? turnHolderBack(this.s, CLOCK, now) : turnHolderLeft(this.s, CLOCK, now));
    }
    this.touch();
  }

  /** Mid-game, leaving takes your seat out: your score stands and your turns are skipped. */
  leave(id: string): void {
    const p = this.player(id);
    if (!p) return;
    const s = this.s;
    if (s.phase === "lobby" || p.spectator) {
      this.removePlayer(id);
      this.event(`${p.name} left`);
      return;
    }
    p.connected = false;
    this.event(`${p.name} left the game`);
    if (s.phase === "playing" && !p.out) {
      p.out = true;
      s.finalLeft = s.finalLeft.filter((x) => x !== id);
      if (this.playing.length < 2) this.finish();
      // Their turn ends at once, and what was at risk is lost (it isn't a bust).
      else if (s.turn?.id === id) this.endTurn();
    }
    this.touch();
  }

  // ---------------------------------------------------------------- game flow

  start(byId: string): void {
    this.beginStart(byId);
    const s = this.s;
    s.order = shuffle(
      mulberry32(randomSeed()),
      this.participants.map((p) => p.id),
    );
    for (const p of s.players) Object.assign(p, freshFields());
    s.finalBy = null;
    s.finalLeft = [];
    s.winnerId = null;
    s.phase = "playing";
    this.live = { rng: randomSeed(), plan: null };
    const opening = s.settings.opening ? `${fmt(s.settings.opening)} in one turn to get on the board` : "no opening minimum";
    this.event(`Game on! ${s.order.length} players, first to ${fmt(s.settings.target)} starts the final round, ${opening}.`);
    this.beginTurn(s.order[0], 1);
  }

  protected resetForLobby(): void {
    const s = this.s;
    s.order = [];
    s.turn = null;
    s.finalBy = null;
    s.finalLeft = [];
    s.clockEnd = s.turnDeadline = null;
    s.clockTopUp = false;
    s.timer = null;
    s.winnerId = null;
    this.live = null;
    for (const p of s.players) Object.assign(p, freshFields());
  }

  private beginTurn(id: string, n: number): void {
    const s = this.s;
    const p = this.player(id)!;
    const now = this.io.now();
    s.turn = { id, n, stage: "ready", roll: [], rollN: 0, rollAt: now, pick: [], kept: [], points: 0, streaks: 0, auto: false };
    this.gen().plan = null;
    if (p.cpu) {
      this.clearClock();
      s.timer = { kind: "cpu", at: now + CPU_READY_MS };
    } else {
      this.armTurn(startTurnClock(s, CLOCK, now, s.settings.turnSeconds * 1000, this.io.isConnected(id)));
    }
    this.touch();
  }

  /** The timer for a human's decision: it ends at `at`, or never. */
  private armTurn(at: number | null): void {
    this.s.timer = at === null ? null : { kind: "turn", at };
  }

  private clearClock(): void {
    const s = this.s;
    s.clockEnd = s.turnDeadline = null;
    s.clockTopUp = false;
  }

  /** After the bust or the bank has been on show, or when the turn's player leaves: the next turn, or the end. */
  private endTurn(): void {
    const s = this.s;
    const t = s.turn;
    if (!t) return this.finish(false);
    this.closeTurn(t);
    if (s.finalBy !== null && s.finalLeft.length === 0) return this.finish(false);
    const next = s.finalBy !== null ? s.finalLeft[0] : this.nextSeat(t.id);
    if (!next) return this.finish(false);
    this.beginTurn(next, t.n + 1);
  }

  /**
   * The bookkeeping of a turn that's over: it counts in its player's turns, a bust is announced
   * (only now, so the log can't give it away while the dice tumble), and the seat has had its
   * turn in the final round. Called once a turn, by `endTurn` or by `finish`.
   */
  private closeTurn(t: Turn): void {
    const s = this.s;
    const p = this.player(t.id);
    if (p) p.turns++;
    if (p && t.stage === "bust")
      this.event(t.points > 0 ? `💥 ${p.name} busted and lost ${fmt(t.points)}` : `💥 ${p.name} busted`);
    s.finalLeft = s.finalLeft.filter((id) => id !== t.id);
  }

  private nextSeat(from: string): string | null {
    const order = this.s.order;
    const i = order.indexOf(from);
    for (let k = 1; k <= order.length; k++) {
      const id = order[(i + k) % order.length];
      if (this.inGame(id)) return id;
    }
    return null;
  }

  /**
   * The end of the game. `closeTurn`: the turn in progress hasn't been closed yet (the game ended
   * by someone leaving, not by `endTurn`). A turn that had reached its bust or bank, or whose
   * player has left, is closed as `endTurn` would; one cut short with its player still at the
   * table (everyone else left mid-throw) doesn't count, and its points at risk are lost.
   */
  private finish(closeTurn = true): void {
    const s = this.s;
    const t = s.turn;
    if (closeTurn && t && (t.stage === "bust" || t.stage === "banked" || this.player(t.id)?.out)) this.closeTurn(t);
    s.phase = "gameover";
    this.clearClock();
    s.timer = null;
    if (this.live) this.live.plan = null;
    // The turn stays as it ended, so everyone still sees the last bank or bust.
    const ranked = [...this.participants].sort(rankPlayers);
    ranked.forEach((p, i) => (p.place = i + 1));
    const winner = ranked[0] ?? null;
    s.winnerId = winner?.id ?? null;
    if (winner) this.event(`🏆 ${winner.name} wins with ${fmt(winner.score)}!`);
    this.touch();
  }

  // ---------------------------------------------------------------- moves

  /** The turn, if `id` may act on it now. */
  private requireTurn(id: string): Turn {
    const s = this.s;
    if (s.phase === "lobby") throw new GameError("The game hasn't started");
    if (s.phase !== "playing" || !s.turn) throw new GameError("The game is over");
    if (s.turn.id !== id) throw new GameError("It's not your turn");
    if (s.turn.auto) throw new GameError("The game is finishing this turn for you");
    return s.turn;
  }

  /**
   * Whether a move was made looking at this turn's latest throw. A move without a stamp is a
   * test's direct call; the room always passes one, so a message without a valid stamp fails here.
   */
  private current(t: Turn, stamp: unknown): boolean {
    if (stamp === undefined) return true;
    const st = stamp as Partial<Stamp> | null;
    return !!st && Number.isInteger(st.n) && Number.isInteger(st.rollN) && st.n === t.n && st.rollN === t.rollN;
  }

  /**
   * Show a selection to the table, without setting it aside. `stamp` is the turn and throw the
   * sender was looking at: a move for an older one (a retry, a second tab) is dropped without a
   * word, and the next state puts the sender right. It must never land on dice they didn't see.
   */
  pick(id: string, raw: unknown, stamp?: unknown): void {
    const t = this.requireTurn(id);
    if (!this.current(t, stamp)) return;
    if (t.stage !== "rolled") throw new GameError(t.stage === "ready" ? "Roll the dice first" : "This turn is over");
    if (!pickedDice(t.roll, raw)) throw new GameError("Those aren't dice from this roll");
    const pick = [...(raw as number[])].sort((a, b) => a - b);
    if (pick.join() === t.pick.join()) return;
    t.pick = pick;
    this.touch();
  }

  roll(id: string, raw: unknown, stamp?: unknown): void {
    const t = this.requireTurn(id);
    if (!this.current(t, stamp)) return;
    if (t.stage === "ready") {
      if (raw !== undefined && !(Array.isArray(raw) && raw.length === 0))
        throw new GameError("Roll first, then choose dice to set aside");
      return this.throwDice();
    }
    if (t.stage !== "rolled") throw new GameError("This turn is over");
    this.rollOn(raw);
  }

  bank(id: string, raw: unknown, stamp?: unknown): void {
    const t = this.requireTurn(id);
    if (!this.current(t, stamp)) return;
    if (t.stage !== "rolled") throw new GameError(t.stage === "ready" ? "Roll the dice first" : "This turn is over");
    this.bankWith(raw);
  }

  /** Set `raw` aside and throw the dice left in hand (all six, if every die has scored). */
  private rollOn(raw: unknown): void {
    const s = this.s;
    const t = s.turn!;
    const err = pickError(t.roll, raw);
    if (err) throw new GameError(err);
    const dice = pickedDice(t.roll, raw)!.sort((a, b) => a - b);
    const points = scoreOf(dice);
    t.kept.push({ dice, points });
    t.points += points;
    if (t.kept.reduce((n, k) => n + k.dice.length, 0) >= DICE) {
      const p = this.player(t.id)!;
      t.streaks++;
      p.streaks++;
      t.kept = [];
      this.event(`🔥 Hot streak! All six of ${p.name}'s dice scored and come back, with ${fmt(t.points)} at risk`);
    }
    this.throwDice();
  }

  /** Set `raw` aside and put the turn's points on the score. */
  private bankWith(raw: unknown): void {
    const s = this.s;
    const t = s.turn!;
    const p = this.player(t.id)!;
    const err = pickError(t.roll, raw);
    if (err) throw new GameError(err);
    const picked = new Set(raw as number[]);
    const dice = pickedDice(t.roll, raw)!.sort((a, b) => a - b);
    const points = scoreOf(dice);
    const total = t.points + points;
    const bankErr = bankError(p.score, total, s.settings.opening);
    if (bankErr) throw new GameError(bankErr);

    const now = this.io.now();
    t.kept.push({ dice, points });
    t.roll = t.roll.filter((_, i) => !picked.has(i));
    t.pick = [];
    t.points = total;
    t.stage = "banked";
    p.score += total;
    p.scoredAt = t.n;
    p.best = Math.max(p.best, total);
    p.last = { kind: "bank", points: total };
    this.clearClock();
    s.timer = { kind: "pause", at: now + BANK_PAUSE_MS };
    this.event(`💰 ${p.name} banked ${fmt(total)} and has ${fmt(p.score)}`);
    if (p.score >= s.settings.target && s.finalBy === null) {
      s.finalBy = p.id;
      const i = s.order.indexOf(p.id);
      s.finalLeft = [...s.order.slice(i + 1), ...s.order.slice(0, i)].filter(this.inGame);
      this.event(`🏁 ${p.name} reached ${fmt(s.settings.target)}: final round! Everyone else gets one more turn.`);
    }
    this.touch();
  }

  /** Throw the dice in hand. Only the server throws, from the secret generator. */
  private throwDice(): void {
    const s = this.s;
    const t = s.turn!;
    const p = this.player(t.id)!;
    const now = this.io.now();
    const live = this.gen();
    const inHand = DICE - t.kept.reduce((n, k) => n + k.dice.length, 0);
    const thrown = throwDice(live.rng, inHand);
    live.rng = thrown.rng;
    live.plan = null;
    t.roll = thrown.dice;
    t.rollN++;
    t.rollAt = now;
    t.pick = [];
    if (isBust(t.roll)) {
      t.stage = "bust";
      p.busts++;
      p.last = { kind: "bust", points: t.points };
      // The log hears of it when the turn ends: said now, it would give the bust away while the dice still tumble.
      this.clearClock();
      s.timer = { kind: "pause", at: now + BUST_PAUSE_MS };
    } else {
      t.stage = "rolled";
      if (p.cpu || t.auto) {
        const think = CPU_THINK_MIN_MS + this.random() * (CPU_THINK_MAX_MS - CPU_THINK_MIN_MS);
        s.timer = { kind: "cpu", at: now + ROLL_MS + think };
      } else {
        // The clock is per decision: each throw starts it again.
        this.armTurn(startTurnClock(s, CLOCK, now, s.settings.turnSeconds * 1000, this.io.isConnected(p.id)));
      }
    }
    this.touch();
  }

  // ---------------------------------------------------------------- CPUs and timers

  /** What the seat whose turn it is may know when it decides: all of it public. */
  viewFor(t: Turn): TurnView {
    const s = this.s;
    const p = this.player(t.id)!;
    return {
      roll: [...t.roll],
      points: t.points,
      score: p.score,
      others: this.playing.filter((o) => o.id !== p.id).map((o) => o.score),
      target: s.settings.target,
      opening: s.settings.opening,
      final: s.finalBy !== null,
    };
  }

  /**
   * One step of a turn the game plays: a CPU's, or an `auto` one for a player who ran out of time
   * or is away. First the pick goes on show, then (CPU_SHOW_MS later) it's set aside and the turn
   * banks or rolls on.
   */
  private autoStep(level: CpuLevel | null): void {
    const s = this.s;
    const t = s.turn!;
    if (t.stage === "ready") return this.throwDice();
    if (t.stage !== "rolled") return;
    const live = this.gen();
    const plan = live.plan;
    if (plan && plan.turn === t.n && plan.rollN === t.rollN) {
      live.plan = null;
      return this.carryOut(t.pick, plan.then);
    }
    // No plan, or one a restart lost: decide (again).
    const view = this.viewFor(t);
    const move: Move = level ? cpuMove(view, level, mulberry32(Math.floor(this.random() * 2 ** 32))) : bankingMove(view);
    t.pick = [...move.pick].sort((a, b) => a - b);
    live.plan = { turn: t.n, rollN: t.rollN, then: move.then };
    s.timer = { kind: "cpu", at: this.io.now() + CPU_SHOW_MS };
    this.touch();
  }

  /** Do what was decided. A move that turns out not to be allowed falls back to one that is, so the turn never stalls. */
  private carryOut(pick: number[], then: "roll" | "bank"): void {
    const t = this.s.turn!;
    const p = this.player(t.id)!;
    let chosen = pick;
    if (pickError(t.roll, chosen)) chosen = bankingMove(this.viewFor(t)).pick;
    const total = t.points + scoreOf(pickedDice(t.roll, chosen)!);
    if (then === "bank" && bankError(p.score, total, this.s.settings.opening) === null) this.bankWith(chosen);
    else this.rollOn(chosen);
  }

  onTimer(): void {
    const s = this.s;
    const timer = s.timer;
    const now = this.io.now();
    if (!timer || now < timer.at - 25) return;
    s.timer = null;
    const t = s.turn;
    const p = t ? this.player(t.id) : undefined;
    if (s.phase !== "playing" || !t || !p) return this.touch();
    if (timer.kind === "pause") {
      if (t.stage === "bust" || t.stage === "banked") this.endTurn();
    } else if (p.cpu || t.auto) {
      this.autoStep(t.auto ? null : p.cpu);
    } else if (t.stage === "ready" || t.stage === "rolled") {
      if (!turnTimeUp(s, CLOCK, now)) {
        // Not yet, or noticed long after (the room was empty or restarting): there's time to come back.
        this.armTurn(s.turnDeadline);
      } else {
        t.auto = true;
        this.clearClock();
        this.event(
          this.io.isConnected(p.id)
            ? `⏱ ${p.name} ran out of time, so the game is banking for them`
            : `${p.name} is away, so the game is banking for them`,
        );
        this.autoStep(null);
      }
    }
    this.touch();
  }
}
