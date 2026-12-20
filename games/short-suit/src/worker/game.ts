import type { BasePlayer, CpuLevel } from "@warrick/kit/shared/protocol";
import { mulberry32, randomSeed, shuffle } from "@warrick/kit/shared/rng";
import { GameError, Lobby, baseState, type GameIO } from "@warrick/kit/worker/lobby";
import { type ClockRules, startTurnClock, turnHolderBack, turnHolderLeft, turnTimeUp } from "@warrick/kit/worker/turns";
import { cpuPass, cpuPlay, type CpuView } from "../shared/ai";
import {
  AWAY_MS,
  CPU_THINK_MAX_MS,
  CPU_THINK_MIN_MS,
  HAND_END_MS,
  HAND_SIZE,
  PASS_AWAY_MS,
  PASS_CLOCK_FACTOR,
  SEATS,
  TRICK_SHOW_MS,
} from "../shared/constants";
import {
  DEFAULT_SETTINGS,
  SETTING_CHOICES,
  type GameState,
  type Hands,
  type PlayerState,
  type ServerMsg,
  type Timer,
} from "../shared/protocol";
import {
  HEARTS,
  QUEEN_OF_SPADES,
  TWO_OF_CLUBS,
  deal,
  exchange,
  gameOver,
  isCard,
  legalPlays,
  passDirection,
  passError,
  passTarget,
  places,
  playError,
  scoreHand,
  sortHand,
  suitOf,
  trickPoints,
  trickWinner,
  type PlayContext,
} from "../shared/rules";

export { GameError, type GameIO } from "@warrick/kit/worker/lobby";

const CPU_NAMES = ["Fern", "Basil", "Tilly", "Otto", "Wren", "Clove", "Juno", "Pip", "Hazel", "Quill", "Bramble", "Moss"];
/** The play clock: whoever isn't here on their turn has AWAY_MS before a CPU plays for them. */
const CLOCK: ClockRules = { awayMs: AWAY_MS };
/** A pass deadline noticed this long after it passed was missed while the room wasn't running. */
const LATE_MS = 5000;
/** An alarm can fire a moment early. */
const EARLY_MS = 25;

const PASS_WORDS = { left: "to the left", right: "to the right", across: "across" } as const;

export function newGameState(code: string, now: number): GameState {
  return {
    ...baseState(code, now, DEFAULT_SETTINGS),
    hand: 0,
    order: [],
    passDir: "left",
    turnId: null,
    trick: [],
    tricks: [],
    heartsBroken: false,
    clockEnd: null,
    turnDeadline: null,
    clockTopUp: false,
    results: [],
    timer: null,
    winnerIds: [],
  };
}

/**
 * Short Suit on top of the kit's lobby: four seats, passing, tricks, scoring, the clocks and the CPUs.
 *
 * The cards in hand are the hidden information. They live in `live` (the room's in-memory slot,
 * which GameRoom also saves under its own key), never in `s`, which goes to every socket. Each
 * player is sent their own hand in a direct `hand` message. Only played cards ever reach `s`.
 * `live` is replaced with a new object whenever it changes, so the room can tell when to save it.
 */
export class Game extends Lobby<GameState, ServerMsg, Hands> {
  protected readonly choices = SETTING_CHOICES;
  protected readonly cpuNames = CPU_NAMES;
  protected readonly finishedPhase = "gameover";
  protected readonly maxPlayers = SEATS;

  constructor(s: GameState, io: GameIO, live: Hands | null = null) {
    super(s, io, live);
  }

  /** The lobby is open, and a finished game (for Play again) too. Never mid-game. */
  protected betweenRounds(): boolean {
    return this.s.phase === "lobby" || this.s.phase === "gameover";
  }

  protected createPlayer(base: BasePlayer): PlayerState {
    return {
      ...base,
      // CPUs are always there; a human's flag follows their sockets.
      connected: base.cpu ? true : base.connected,
      score: 0,
      handPoints: 0,
      tricks: 0,
      cards: 0,
      passed: false,
      ready: false,
      auto: false,
      place: null,
    };
  }

  /** The four seats, clockwise. */
  get seats(): PlayerState[] {
    return this.s.order.map((id) => this.player(id)).filter((p): p is PlayerState => !!p);
  }

  /** Here to act: a CPU always is, a human while they're connected. */
  private here(p: PlayerState): boolean {
    return !!p.cpu || this.io.isConnected(p.id);
  }

  // ---------------------------------------------------------------- players

  setConnected(id: string, connected: boolean): void {
    const p = this.player(id);
    if (!p || p.cpu) return;
    // Every hello lands here: (re)send the player their own hand.
    if (connected) this.sendHand(id);
    // A second tab, or a hello from someone already here, changes nothing else.
    if (p.connected === connected) return;
    p.connected = connected;
    const s = this.s;
    const now = this.io.now();
    if (!p.spectator) {
      if (s.phase === "passing" && !p.passed) {
        if (connected) this.passAwayCleared();
        else {
          // Gone without passing: a CPU passes for them soon, so a dropped phone doesn't stall the table.
          s.turnDeadline = Math.min(s.turnDeadline ?? s.clockEnd ?? Infinity, now + PASS_AWAY_MS);
          this.armTimer("pass");
        }
      } else if (s.phase === "playing" && s.turnId === id) {
        // A short grace before a CPU plays for them; back, they get the clock they had.
        s.turnDeadline = connected ? turnHolderBack(s, CLOCK, now) : turnHolderLeft(s, CLOCK, now);
        this.armTimer("turn");
      } else if (s.phase === "handEnd" && !connected) {
        this.maybeNextHand();
      }
    }
    this.touch();
  }

  /**
   * Mid-game, leaving hands your seat to a CPU for the rest of the game: same seat, colour, cards
   * and score, under a CPU's name. In the lobby, at game over, or watching, you're just gone.
   */
  leave(id: string): void {
    const p = this.player(id);
    if (!p) return;
    const s = this.s;
    if (this.betweenRounds() || p.spectator || p.cpu) {
      this.removePlayer(id);
      this.event(`${p.name} left`);
      return;
    }
    const was = p.name;
    Object.assign(p, { name: this.freeCpuName(), cpu: s.settings.cpuLevel, auto: true, connected: true, ready: false });
    this.event(`${was} left, and ${p.name} (${p.cpu}) takes their seat`);
    if (s.hostId === id) {
      const humans = s.players.filter((o) => !o.cpu);
      const next =
        humans.find((o) => !o.spectator && this.io.isConnected(o.id)) ??
        humans.find((o) => this.io.isConnected(o.id)) ??
        humans[0];
      s.hostId = next?.id ?? "";
    }
    if (s.phase === "passing" && !p.passed) {
      this.passFor(p, p.cpu!);
      if (this.seats.every((o) => o.passed)) this.exchangeCards();
      else this.passAwayCleared();
    } else if (s.phase === "playing" && s.turnId === id) {
      this.beginTurn(id);
    } else if (s.phase === "handEnd") {
      this.maybeNextHand();
    }
    this.touch();
  }

  private freeCpuName(): string {
    const used = new Set(this.s.players.map((p) => p.name));
    const name = this.cpuNames.find((n) => !used.has(`CPU ${n}`));
    return `CPU ${name ?? this.s.nextPlayerNum++}`;
  }

  /** A CPU the game seats by itself, at the host's level. */
  private addAutoCpu(): void {
    const level = this.s.settings.cpuLevel;
    const p = this.newPlayer(`p${this.s.nextPlayerNum++}`, this.freeCpuName(), level) as PlayerState;
    p.auto = true;
    this.s.players.push(p);
  }

  private dropAutoCpus(): void {
    for (const p of [...this.s.players]) if (p.cpu && p.auto) this.removePlayer(p.id);
  }

  // ---------------------------------------------------------------- game flow

  /** From the lobby, a new game; at game over, Play again. Empty seats get CPUs. */
  start(byId: string): void {
    const s = this.s;
    // Checked before anything changes, so a start that fails leaves everything as it was.
    this.requireHost(byId);
    this.requireBetweenRounds();
    if (s.phase === "gameover") this.dropAutoCpus();
    // One human is enough: Solo, against three CPUs.
    this.beginStart(byId, 1);
    while (this.participants.length < SEATS) this.addAutoCpu();
    s.order = shuffle(
      mulberry32(randomSeed()),
      this.participants.map((p) => p.id),
    );
    for (const p of s.players) {
      Object.assign(p, { score: 0, handPoints: 0, tricks: 0, cards: 0, passed: false, ready: false, place: null });
    }
    s.hand = 0;
    s.results = [];
    s.winnerIds = [];
    this.event(`Game on! It ends after the hand in which someone reaches ${s.settings.target}, and the lowest score wins.`);
    this.dealHand();
  }

  protected resetForLobby(): void {
    const s = this.s;
    this.dropAutoCpus();
    Object.assign(s, {
      hand: 0,
      order: [],
      passDir: "left",
      turnId: null,
      trick: [],
      tricks: [],
      heartsBroken: false,
      clockEnd: null,
      turnDeadline: null,
      clockTopUp: false,
      results: [],
      timer: null,
      winnerIds: [],
    });
    this.live = null;
    for (const p of s.players) {
      Object.assign(p, { score: 0, handPoints: 0, tricks: 0, cards: 0, passed: false, ready: false, place: null });
    }
  }

  /** Deal the next hand (or this one again, if its cards were lost) and start passing, or play in a hold hand. */
  private dealHand(again = false): void {
    const s = this.s;
    if (!again) s.hand++;
    s.passDir = passDirection(s.hand);
    const dealt = deal(mulberry32(randomSeed()));
    const cards: Record<string, number[]> = {};
    s.order.forEach((id, seat) => (cards[id] = dealt[seat]));
    this.live = { hand: s.hand, cards, passes: {}, received: {} };
    Object.assign(s, { trick: [], tricks: [], heartsBroken: false, turnId: null, timer: null });
    s.clockEnd = s.turnDeadline = null;
    s.clockTopUp = false;
    for (const p of this.seats) Object.assign(p, { handPoints: 0, tricks: 0, cards: HAND_SIZE, passed: false, ready: false });
    if (!again) {
      this.event(
        s.passDir === "hold"
          ? `Hand ${s.hand}: a hold hand, no passing`
          : `Hand ${s.hand}: pass three cards ${PASS_WORDS[s.passDir]}`,
      );
    }
    if (s.passDir === "hold") {
      s.phase = "playing";
      this.sendHands();
      this.beginTurn(this.holderOf(TWO_OF_CLUBS));
    } else {
      s.phase = "passing";
      for (const p of this.seats) if (p.cpu) this.passFor(p, p.cpu);
      this.sendHands();
      if (this.seats.every((p) => p.passed)) this.exchangeCards();
      else this.armPass();
    }
    this.touch();
  }

  /**
   * This hand's hidden cards. Dealt again from the hand's start if they were lost (a restart
   * between saving the state and the hands, or hands from another hand).
   */
  private hands(): Hands {
    const s = this.s;
    if (this.live && this.live.hand === s.hand) return this.live;
    if (s.phase === "passing" || s.phase === "playing") {
      this.event(`The server restarted, so hand ${s.hand} was dealt again`);
      this.dealHand(true);
      return this.live!;
    }
    return { hand: s.hand, cards: {}, passes: {}, received: {} };
  }

  private holderOf(c: number): string {
    const hands = this.hands();
    return this.s.order.find((id) => hands.cards[id]?.includes(c)) ?? this.s.order[0];
  }

  /** Queue `id`'s own hand for them (replacing one queued earlier in this action). */
  private sendHand(id: string): void {
    const s = this.s;
    const p = this.player(id);
    if (!p || p.cpu || p.spectator || (s.phase !== "passing" && s.phase !== "playing")) return;
    const hands = this.hands();
    const cards = hands.cards[id];
    if (!cards) return;
    const pass = s.phase === "passing" ? (hands.passes[id] ?? null) : null;
    const received = hands.received[id] ?? null;
    this.direct = this.direct.filter((d) => !(d.pid === id && d.msg.t === "hand"));
    this.direct.push({
      pid: id,
      msg: {
        t: "hand",
        hand: hands.hand,
        cards: [...cards],
        pass: pass && [...pass],
        received: received && [...received],
      },
    });
  }

  private sendHands(): void {
    for (const p of this.seats) this.sendHand(p.id);
  }

  // ---------------------------------------------------------------- passing

  pass(id: string, cards: unknown): void {
    const s = this.s;
    this.hands();
    if (s.phase !== "passing") throw new GameError("There's nothing to pass right now");
    const p = this.requireSeat(id);
    if (p.passed) throw new GameError("You've already passed your cards");
    const err = passError(this.hands().cards[id] ?? [], cards);
    if (err) throw new GameError(err);
    this.setPass(p, cards as number[]);
    if (this.seats.every((o) => o.passed)) this.exchangeCards();
    this.touch();
  }

  private setPass(p: PlayerState, cards: number[]): void {
    const live = this.hands();
    this.live = { ...live, passes: { ...live.passes, [p.id]: sortHand(cards) } };
    p.passed = true;
    this.sendHand(p.id);
  }

  /** A CPU at `level` chooses `p`'s pass. */
  private passFor(p: PlayerState, level: CpuLevel): void {
    const hand = this.hands().cards[p.id] ?? [];
    let cards = cpuPass(this.viewFor(p.id), level, mulberry32(randomSeed()));
    if (passError(hand, cards)) cards = hand.slice(-3);
    this.setPass(p, cards);
  }

  /** The pass clock: `turnSeconds * PASS_CLOCK_FACTOR`, and a short wait for anyone not here. */
  private armPass(): void {
    const s = this.s;
    const now = this.io.now();
    const secs = s.settings.turnSeconds;
    s.clockEnd = secs ? now + secs * PASS_CLOCK_FACTOR * 1000 : null;
    s.clockTopUp = false;
    s.turnDeadline = s.clockEnd;
    if (this.seats.some((p) => !p.passed && !this.here(p))) {
      s.turnDeadline = Math.min(s.clockEnd ?? Infinity, now + PASS_AWAY_MS);
    }
    this.armTimer("pass");
  }

  /** Someone who hadn't passed is back (or a CPU took their seat): with nobody else away, back to the pass clock. */
  private passAwayCleared(): void {
    const s = this.s;
    if (this.seats.some((p) => !p.passed && !this.here(p))) return;
    s.turnDeadline = s.clockEnd ?? null;
    this.armTimer("pass");
  }

  private passTimeUp(): void {
    const s = this.s;
    const now = this.io.now();
    const at = s.turnDeadline;
    if (at === null || now < at - EARLY_MS) return this.armTimer("pass");
    if (now - at > LATE_MS) {
      // Missed while the room was empty or restarting: time to come back, not an instant pass.
      s.turnDeadline = now + PASS_AWAY_MS;
      return this.armTimer("pass");
    }
    const clockUp = s.clockEnd != null && now >= s.clockEnd - EARLY_MS;
    for (const p of this.seats) {
      if (p.passed) continue;
      if (clockUp) this.event(`⏱ ${p.name} ran out of time, so a CPU passed for them`);
      else if (!this.here(p)) this.event(`${p.name} is away, so a CPU passed for them`);
      else continue;
      this.passFor(p, "normal");
    }
    if (this.seats.every((p) => p.passed)) this.exchangeCards();
    else {
      s.turnDeadline = s.clockEnd ?? null;
      this.armTimer("pass");
    }
  }

  private exchangeCards(): void {
    const s = this.s;
    const live = this.hands();
    const result = exchange(
      s.order.map((id) => live.cards[id] ?? []),
      s.order.map((id) => live.passes[id] ?? []),
      s.passDir,
    );
    const cards: Record<string, number[]> = {};
    const received: Record<string, number[]> = {};
    s.order.forEach((id, seat) => {
      cards[id] = result.hands[seat];
      received[id] = result.received[seat];
    });
    this.live = { hand: s.hand, cards, passes: {}, received };
    s.phase = "playing";
    this.sendHands();
    this.beginTurn(this.holderOf(TWO_OF_CLUBS));
  }

  // ---------------------------------------------------------------- playing

  private beginTurn(id: string): void {
    const s = this.s;
    const p = this.player(id)!;
    const now = this.io.now();
    s.turnId = id;
    if (p.cpu) {
      s.clockEnd = s.turnDeadline = null;
      s.timer = { kind: "cpu", at: now + CPU_THINK_MIN_MS + Math.random() * (CPU_THINK_MAX_MS - CPU_THINK_MIN_MS) };
    } else {
      s.turnDeadline = startTurnClock(s, CLOCK, now, s.settings.turnSeconds * 1000, this.here(p));
      this.armTimer("turn");
    }
    this.touch();
  }

  /** The timer for `turnDeadline`, or none. */
  private armTimer(kind: Timer["kind"]): void {
    const at = this.s.turnDeadline;
    this.s.timer = at === null ? null : { kind, at };
  }

  private requireSeat(id: string): PlayerState {
    const p = this.player(id);
    if (!p || p.spectator || !this.s.order.includes(id)) throw new GameError("You're watching this game");
    if (p.cpu) throw new GameError("A CPU is playing this seat");
    return p;
  }

  /** What decides which of `id`'s cards may be played now. */
  playContext(id: string): PlayContext {
    const s = this.s;
    return {
      hand: this.hands().cards[id] ?? [],
      trick: s.trick.map((t) => t.card),
      firstTrick: s.tricks.length === 0,
      heartsBroken: s.heartsBroken,
    };
  }

  play(id: string, c: unknown): void {
    const s = this.s;
    this.hands();
    if (s.phase === "lobby" || s.phase === "gameover") throw new GameError("Not right now");
    const p = this.requireSeat(id);
    if (s.phase === "passing") throw new GameError("Pass your three cards first");
    if (s.phase === "handEnd") throw new GameError("Wait for the next hand");
    if (s.trick.length >= SEATS) throw new GameError("Wait for the trick to be taken");
    if (s.turnId !== id) throw new GameError("It's not your turn");
    if (!isCard(c)) throw new GameError("That isn't a card");
    const err = playError(this.playContext(id), c);
    if (err) throw new GameError(err);
    this.placeCard(p, c);
  }

  private placeCard(p: PlayerState, c: number): void {
    const s = this.s;
    const live = this.hands();
    this.live = { ...live, cards: { ...live.cards, [p.id]: (live.cards[p.id] ?? []).filter((x) => x !== c) } };
    s.trick.push({ by: p.id, card: c });
    p.cards--;
    if (suitOf(c) === HEARTS && !s.heartsBroken) {
      s.heartsBroken = true;
      this.event(`♥ ${p.name} broke hearts`);
    }
    this.sendHand(p.id);
    if (s.trick.length < SEATS) {
      const seat = s.order.indexOf(p.id);
      this.beginTurn(s.order[(seat + 1) % SEATS]);
    } else {
      // All four stay on show for a moment before the winner takes them.
      s.turnId = null;
      s.clockEnd = s.turnDeadline = null;
      s.timer = { kind: "trick", at: this.io.now() + TRICK_SHOW_MS };
    }
    this.touch();
  }

  private collectTrick(): void {
    const s = this.s;
    const cards = s.trick.map((t) => t.card);
    const winnerId = s.trick[trickWinner(cards)].by;
    const points = trickPoints(cards);
    const winner = this.player(winnerId)!;
    s.tricks.push({ plays: s.trick, winnerId, points });
    s.trick = [];
    winner.handPoints += points;
    winner.tricks++;
    if (cards.includes(QUEEN_OF_SPADES)) this.event(`♠ ${winner.name} took the queen of spades`);
    if (s.tricks.length === HAND_SIZE) this.endHand();
    else this.beginTurn(winnerId);
  }

  private endHand(): void {
    const s = this.s;
    const seats = this.seats;
    const { points, moon } = scoreHand(seats.map((p) => p.handPoints));
    const taken: Record<string, number> = {};
    const scored: Record<string, number> = {};
    seats.forEach((p, i) => {
      taken[p.id] = p.handPoints;
      scored[p.id] = points[i];
      p.score += points[i];
    });
    const moonId = moon === null ? null : seats[moon].id;
    s.results.push({ hand: s.hand, passDir: s.passDir, taken, points: scored, moonId });
    if (moonId) this.event(`🌙 ${seats[moon!].name} shot the moon! Everyone else takes 26.`);
    this.event(`Hand ${s.hand}: ${seats.map((p, i) => `${p.name} ${points[i]}`).join(", ")}`);
    s.turnId = null;
    s.clockEnd = s.turnDeadline = null;
    if (
      gameOver(
        seats.map((p) => p.score),
        s.settings.target,
      )
    )
      return this.finish();
    s.phase = "handEnd";
    for (const p of seats) p.ready = false;
    s.timer = { kind: "hand", at: this.io.now() + HAND_END_MS };
  }

  ready(id: string): void {
    if (this.s.phase !== "handEnd") throw new GameError("Not right now");
    const p = this.requireSeat(id);
    if (p.ready) return;
    p.ready = true;
    this.touch();
    this.maybeNextHand();
  }

  /** Every human here at the table is ready (and there's at least one): no need to wait. */
  private maybeNextHand(): void {
    if (this.s.phase !== "handEnd") return;
    const humans = this.seats.filter((p) => !p.cpu && this.here(p));
    if (humans.length > 0 && humans.every((p) => p.ready)) this.dealHand();
  }

  private finish(): void {
    const s = this.s;
    const seats = this.seats;
    const placed = places(seats.map((p) => p.score));
    seats.forEach((p, i) => (p.place = placed[i]));
    const winners = seats.filter((p) => p.place === 1);
    s.winnerIds = winners.map((p) => p.id);
    s.phase = "gameover";
    s.turnId = null;
    s.clockEnd = s.turnDeadline = null;
    s.timer = null;
    const pts = winners[0].score;
    if (winners.length === 1) this.event(`🏆 ${winners[0].name} wins with ${pts} points!`);
    else this.event(`🏆 ${winners.map((p) => p.name).join(" and ")} share the win with ${pts} points!`);
    this.touch();
  }

  // ---------------------------------------------------------------- CPUs and timers

  /** Everything `id`'s seat may know, for a CPU deciding for it. Seats are indexes into `order`. */
  viewFor(id: string): CpuView {
    const s = this.s;
    const hands = this.hands();
    const seatOf = (pid: string) => s.order.indexOf(pid);
    const seat = seatOf(id);
    const received = hands.received[id] ?? null;
    // Once the cards have changed hands, what this seat passed is what its target received.
    let passed: number[] | null = hands.passes[id] ?? null;
    if (!passed && received && s.passDir !== "hold") passed = hands.received[s.order[passTarget(seat, s.passDir)]] ?? null;
    return {
      seat,
      hand: hands.cards[id] ?? [],
      passDir: s.passDir,
      passed,
      received: received && s.passDir !== "hold" ? received : null,
      trick: s.trick.map((t) => t.card),
      leadSeat: s.trick.length ? seatOf(s.trick[0].by) : seat,
      tricks: s.tricks.map((t) => ({
        leadSeat: seatOf(t.plays[0].by),
        cards: t.plays.map((x) => x.card),
        winnerSeat: seatOf(t.winnerId),
      })),
      heartsBroken: s.heartsBroken,
      handPoints: s.order.map((pid) => this.player(pid)?.handPoints ?? 0),
      scores: s.order.map((pid) => this.player(pid)?.score ?? 0),
      target: s.settings.target,
    };
  }

  /** A CPU at `level` plays for `p`. */
  private autoPlay(p: PlayerState, level: CpuLevel): void {
    const ctx = this.playContext(p.id);
    let c = cpuPlay(this.viewFor(p.id), level, mulberry32(randomSeed()));
    if (playError(ctx, c) !== null) c = legalPlays(ctx)[0];
    this.placeCard(p, c);
  }

  onTimer(): void {
    const s = this.s;
    const t = s.timer;
    if (!t || this.io.now() < t.at - EARLY_MS) return;
    // Hands lost to a restart: the hand starts again (with its own timers).
    if ((s.phase === "passing" || s.phase === "playing") && this.live?.hand !== s.hand) {
      this.hands();
      return;
    }
    s.timer = null;
    if (t.kind === "pass") {
      if (s.phase === "passing") this.passTimeUp();
    } else if (t.kind === "trick") {
      if (s.phase === "playing" && s.trick.length === SEATS) this.collectTrick();
    } else if (t.kind === "hand") {
      if (s.phase === "handEnd") this.dealHand();
    } else {
      const p = this.player(s.turnId ?? "");
      if (s.phase === "playing" && p) {
        if (p.cpu) this.autoPlay(p, p.cpu);
        else if (!turnTimeUp(s, CLOCK, this.io.now())) {
          // Not yet, or noticed long after (the room was empty or restarting): there's time to come back.
          this.armTimer("turn");
        } else {
          this.event(
            this.here(p)
              ? `⏱ ${p.name} ran out of time, so a CPU played for them`
              : `${p.name} is away, so a CPU played for them`,
          );
          this.autoPlay(p, "normal");
        }
      }
    }
    this.touch();
  }
}
