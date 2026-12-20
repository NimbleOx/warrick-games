// The Game class on its own, with a fake clock and connections: seats, passing, tricks,
// scoring, the end of the game, leaving, and the clocks. Deals are random, so the tests that
// depend on the cards set the hands themselves.
import { describe, expect, it } from "vitest";
import { AWAY_MS, HAND_END_MS, PASS_AWAY_MS, PASS_CLOCK_FACTOR, SEATS, TRICK_SHOW_MS } from "../src/shared/constants";
import type { DoneTrick, Hands, ServerMsg } from "../src/shared/protocol";
import { QUEEN_OF_SPADES, TWO_OF_CLUBS, card, legalPlays, passDirection, sortHand } from "../src/shared/rules";
import { Game, newGameState } from "../src/worker/game";

type HandMsg = Extract<ServerMsg, { t: "hand" }>;

/** A game driven like the room drives it: a fresh Game per action, `live` carried between them. */
function setup() {
  let now = 1_000_000;
  const connected = new Set<string>();
  const s = newGameState("ABCDE", now);
  const io = { now: () => now, isConnected: (id: string) => connected.has(id) };
  let live: Hands | null = null;
  const run = <T>(fn: (g: Game) => T): { result: T; game: Game } => {
    const game = new Game(s, io, live);
    // Like the room: what the game did before a rule stopped it is kept.
    try {
      return { result: fn(game), game };
    } finally {
      live = game.live;
    }
  };
  const t = {
    s,
    connected,
    get live() {
      return live;
    },
    set live(h: Hands | null) {
      live = h;
    },
    do: <T>(fn: (g: Game) => T) => run(fn).result,
    game: (fn: (g: Game) => void) => run(fn).game,
    /** The log lines an action wrote. */
    events: (fn: (g: Game) => void) => run(fn).game.logs.map((l) => l.text),
    advance(ms: number) {
      now += ms;
    },
    now: () => now,
    /** Fire the pending timer. */
    fire() {
      now = Math.max(now, s.timer!.at);
      return run((g) => g.onTimer()).game;
    },
    human(name: string) {
      const p = t.do((g) => g.addHuman(name));
      connected.add(p.id);
      return p;
    },
    drop(id: string) {
      connected.delete(id);
      return t.game((g) => g.setConnected(id, false));
    },
    back(id: string) {
      connected.add(id);
      return t.game((g) => g.setConnected(id, true));
    },
    p: (id: string) => s.players.find((p) => p.id === id)!,
    seat: (i: number) => s.players.find((p) => p.id === s.order[i])!,
    hand: (id: string) => live!.cards[id],
    /** Play mid-hand from these hands (by seat), with `turn` to play. */
    setHands(cards: number[][], opts: { turn?: number; trick?: number[]; tricks?: number; heartsBroken?: boolean } = {}) {
      s.phase = "playing";
      live = { hand: s.hand, cards: {}, passes: {}, received: {} };
      s.order.forEach((id, i) => {
        live!.cards[id] = sortHand(cards[i]);
        t.p(id).cards = cards[i].length;
      });
      const turn = opts.turn ?? cards.findIndex((h) => h.includes(TWO_OF_CLUBS));
      const trick = opts.trick ?? [];
      // The trick so far was played by the seats before `turn`.
      s.trick = trick.map((c, i) => ({ by: s.order[(turn - trick.length + i + SEATS) % SEATS], card: c }));
      s.tricks = Array.from({ length: opts.tricks ?? 0 }, () => dummyTrick(s.order));
      s.heartsBroken = opts.heartsBroken ?? false;
      s.turnId = s.order[turn];
      s.timer = null;
      s.clockEnd = s.turnDeadline = null;
    },
  };
  return t;
}

function dummyTrick(order: string[]): DoneTrick {
  return { plays: order.map((by, i) => ({ by, card: card(0, i) })), winnerId: order[0], points: 0 };
}

/** Four humans, seated a, b, c, d clockwise, in hand 1 (passing left). */
function four(settings: Record<string, unknown> = {}) {
  const t = setup();
  const [a, b, c, d] = ["Ann", "Bob", "Cat", "Dan"].map((n) => t.human(n));
  t.do((g) => g.updateSettings(a.id, { turnSeconds: 0, ...settings }));
  t.do((g) => g.start(a.id));
  t.s.order = [a.id, b.id, c.id, d.id];
  return { t, a, b, c, d, ids: [a.id, b.id, c.id, d.id] };
}

/** Each seat holds one suit: clubs, diamonds, spades, hearts. */
const SUITS = [0, 1, 2, 3].map((suit) => Array.from({ length: 13 }, (_, r) => card(suit, r)));

const handMsgs = (g: Game) => g.direct.filter((d) => d.msg.t === "hand") as { pid: string; msg: HandMsg }[];

/** Whoever's turn it is plays their lowest legal card; full tricks are collected. Until the hand ends. */
function playOutHand(t: ReturnType<typeof setup>) {
  const hand = t.s.hand;
  for (let i = 0; i < 200 && t.s.hand === hand && t.s.phase === "playing"; i++) {
    if (t.s.trick.length === SEATS) {
      t.fire();
      continue;
    }
    const id = t.s.turnId!;
    const ctx = t.do((g) => g.playContext(id));
    t.do((g) => g.play(id, legalPlays(ctx)[0]));
  }
}

describe("seats", () => {
  it("fills the seats nobody took with CPUs at the host's level, and keeps lobby CPUs at their own", () => {
    const t = setup();
    const a = t.human("Ann");
    t.human("Bob");
    t.do((g) => g.updateSettings(a.id, { cpuLevel: "hard" }));
    t.do((g) => g.addCpu(a.id, "easy"));
    expect(t.s.players.find((p) => p.cpu)!.auto).toBe(false);
    t.do((g) => g.start(a.id));
    const seated = t.s.players.filter((p) => !p.spectator);
    expect(seated).toHaveLength(SEATS);
    expect(new Set(t.s.order)).toEqual(new Set(seated.map((p) => p.id)));
    const autos = seated.filter((p) => p.auto);
    expect(autos.map((p) => p.cpu)).toEqual(["hard"]);
    expect(seated.filter((p) => p.cpu && !p.auto).map((p) => p.cpu)).toEqual(["easy"]);
    expect(seated.every((p) => p.cpu === null || (p.connected && p.name.startsWith("CPU ")))).toBe(true);
    // Their own names, not Liar's Dice's.
    expect(seated.some((p) => /Pablo|Dolores|Snake Eyes/.test(p.name))).toBe(false);
    expect(new Set(seated.map((p) => p.name)).size).toBe(SEATS);
    expect(new Set(seated.map((p) => p.color)).size).toBe(SEATS);
  });

  it("plays solo against three CPUs", () => {
    const t = setup();
    const a = t.human("Ann");
    t.do((g) => g.start(a.id));
    expect(t.s.phase).toBe("passing");
    expect(t.s.order).toHaveLength(SEATS);
    expect(t.s.players.filter((p) => p.cpu && p.auto && p.cpu === "normal")).toHaveLength(3);
    // The CPUs passed at once; Ann hasn't.
    expect(t.s.players.filter((p) => p.passed).map((p) => p.id)).not.toContain(a.id);
    expect(t.s.players.filter((p) => p.passed)).toHaveLength(3);
  });

  it("seats a fifth arrival as a watcher, and everyone arriving mid-game too, with no hand", () => {
    const t = setup();
    const a = t.human("Ann");
    ["Bob", "Cat", "Dan"].forEach((n) => t.human(n));
    const fifth = t.human("Eve");
    expect(fifth.spectator).toBe(true);
    t.do((g) => g.start(a.id));
    expect(t.s.order).not.toContain(fifth.id);
    expect(t.s.players.some((p) => p.cpu)).toBe(false);
    const late = t.human("Late");
    expect(late.spectator).toBe(true);
    expect(t.live!.cards[late.id]).toBeUndefined();
    expect(handMsgs(t.back(late.id))).toEqual([]);
    expect(() => t.do((g) => g.play(late.id, 0))).toThrow("You're watching this game");
    expect(() => t.do((g) => g.pass(late.id, [0, 1, 2]))).toThrow("You're watching this game");
  });

  it("keeps the lobby shut mid-game", () => {
    const { t, a } = four();
    expect(() => t.do((g) => g.addCpu(a.id, "easy"))).toThrow("Wait for the round to end");
    expect(() => t.do((g) => g.updateSettings(a.id, { target: 50 }))).toThrow("Wait for the round to end");
    expect(() => t.do((g) => g.start(a.id))).toThrow("Wait for the round to end");
  });
});

describe("passing", () => {
  it("goes left, right, across, then holds, and round again", () => {
    const t = setup();
    const a = t.human("Ann");
    t.do((g) => g.start(a.id));
    const seen: string[] = [];
    for (let hand = 1; hand <= 5; hand++) {
      expect(t.s.hand).toBe(hand);
      expect(t.s.passDir).toBe(passDirection(hand));
      seen.push(t.s.passDir);
      // A hold hand goes straight to play, led by the two of clubs.
      if (t.s.passDir === "hold") {
        expect(t.s.phase).toBe("playing");
        expect(t.live!.cards[t.s.turnId!]).toContain(TWO_OF_CLUBS);
        expect(t.s.players.every((p) => !p.passed)).toBe(true);
      } else expect(t.s.phase).toBe("passing");
      expect(Object.values(t.live!.cards).every((c) => c.length === 13)).toBe(true);
      expect(t.s.players.every((p) => p.cards === 13 && p.handPoints === 0 && p.tricks === 0)).toBe(true);
      // Skip to the end of the hand.
      t.s.phase = "handEnd";
      t.s.timer = { kind: "hand", at: t.now() };
      t.fire();
    }
    expect(seen).toEqual(["left", "right", "across", "hold", "left"]);
  });

  it("takes three cards from your hand, once, and shows them only to you", () => {
    const { t, a, b } = four();
    const mine = t.hand(a.id);
    expect(() => t.do((g) => g.pass(a.id, [mine[0], mine[1]]))).toThrow("Pick 3 cards to pass");
    expect(() => t.do((g) => g.pass(a.id, [mine[0], mine[0], mine[1]]))).toThrow("Pick 3 different cards");
    const theirs = t.hand(b.id)[0];
    expect(() => t.do((g) => g.pass(a.id, [mine[0], mine[1], theirs]))).toThrow("You can only pass cards from your hand");
    expect(() => t.do((g) => g.pass(a.id, "nope"))).toThrow("Pick 3 cards to pass");
    expect(() => t.do((g) => g.play(a.id, mine[0]))).toThrow("Pass your three cards first");
    expect(() => t.do((g) => g.ready(a.id))).toThrow("Not right now");
    const g = t.game((g) => g.pass(a.id, [mine[5], mine[2], mine[9]]));
    expect(t.p(a.id).passed).toBe(true);
    expect(t.live!.passes[a.id]).toEqual([mine[2], mine[5], mine[9]]);
    expect(handMsgs(g)).toEqual([
      { pid: a.id, msg: { t: "hand", hand: 1, cards: mine, pass: [mine[2], mine[5], mine[9]], received: null } },
    ]);
    // Final once sent.
    expect(() => t.do((g) => g.pass(a.id, [mine[0], mine[1], mine[3]]))).toThrow("You've already passed your cards");
    // The state says who has passed, never what.
    expect(JSON.stringify(t.s)).not.toContain(JSON.stringify([mine[2], mine[5], mine[9]]));
    // A reload sends the hand with the pass.
    t.drop(a.id);
    expect(handMsgs(t.back(a.id))[0].msg.pass).toEqual([mine[2], mine[5], mine[9]]);
  });

  for (const [hand, dir, step] of [
    [1, "left", 1],
    [2, "right", 3],
    [3, "across", 2],
  ] as const) {
    it(`passes ${dir}: each seat gets the right three cards, and the two of clubs leads`, () => {
      const { t, ids } = four();
      t.s.hand = hand;
      t.s.passDir = dir;
      t.live = { hand, cards: Object.fromEntries(ids.map((id, i) => [id, SUITS[i]])), passes: {}, received: {} };
      // Each seat passes its three highest.
      let last: Game | null = null;
      for (const [i, id] of ids.entries()) {
        expect(t.s.phase).toBe("passing");
        last = t.game((g) => g.pass(id, SUITS[i].slice(10)));
      }
      expect(t.s.phase).toBe("playing");
      for (const [i, id] of ids.entries()) {
        const from = (i - step + SEATS) % SEATS;
        expect(t.live!.received[id]).toEqual(SUITS[from].slice(10));
        expect(t.live!.cards[id]).toEqual(sortHand([...SUITS[i].slice(0, 10), ...SUITS[from].slice(10)]));
        expect(t.p(id).cards).toBe(13);
      }
      expect(t.live!.passes).toEqual({});
      // Everyone is sent their new hand, with what they got.
      const sent = handMsgs(last!);
      expect(sent.map((h) => h.pid).sort()).toEqual([...ids].sort());
      for (const h of sent)
        expect(h.msg).toEqual({ t: "hand", hand, cards: t.live!.cards[h.pid], pass: null, received: t.live!.received[h.pid] });
      // Seat 0 kept its two of clubs, so it leads.
      expect(t.s.turnId).toBe(ids[0]);
    });
  }
});

describe("playing", () => {
  // a: 2♣ and twelve diamonds. b: ♣3–K, A♦, 2♠. c: A♣, ♠3–J, ♥2–4. d: Q♠ K♠ A♠, ♥5–A.
  const HANDS = [
    [0, ...Array.from({ length: 12 }, (_, r) => card(1, r))],
    [...Array.from({ length: 11 }, (_, r) => card(0, r + 1)), card(1, 12), card(2, 0)],
    [card(0, 12), ...Array.from({ length: 9 }, (_, r) => card(2, r + 1)), card(3, 0), card(3, 1), card(3, 2)],
    [QUEEN_OF_SPADES, card(2, 11), card(2, 12), ...Array.from({ length: 10 }, (_, r) => card(3, r + 3))],
  ];

  it("has the full deck between the test hands", () => {
    expect(sortHand(HANDS.flat())).toEqual(Array.from({ length: 52 }, (_, i) => i));
  });

  it("allows only legal cards, from the player whose turn it is, and says why", () => {
    const { t, a, b, c, d } = four();
    t.setHands(HANDS);
    expect(t.s.turnId).toBe(a.id);
    expect(() => t.do((g) => g.play(b.id, card(0, 1)))).toThrow("It's not your turn");
    expect(() => t.do((g) => g.play(a.id, 52))).toThrow("That isn't a card");
    expect(() => t.do((g) => g.play(a.id, "2C"))).toThrow("That isn't a card");
    expect(() => t.do((g) => g.play(a.id, card(0, 1)))).toThrow("That card isn't in your hand");
    expect(() => t.do((g) => g.play(a.id, card(1, 0)))).toThrow("The two of clubs leads the first trick");
    expect(() => t.do((g) => g.pass(a.id, [0, 13, 14]))).toThrow("There's nothing to pass right now");
    t.do((g) => g.play(a.id, TWO_OF_CLUBS));
    expect(() => t.do((g) => g.play(b.id, card(1, 12)))).toThrow("You must follow suit: play a club");
    t.do((g) => g.play(b.id, card(0, 1)));
    t.do((g) => g.play(c.id, card(0, 12)));
    expect(() => t.do((g) => g.play(d.id, card(3, 3)))).toThrow("No point cards on the first trick");
    expect(() => t.do((g) => g.play(d.id, QUEEN_OF_SPADES))).toThrow("No point cards on the first trick");
    t.do((g) => g.play(d.id, card(2, 11)));
    // The full trick is on show: nobody's turn.
    expect(t.s.turnId).toBeNull();
    expect(() => t.do((g) => g.play(a.id, card(1, 0)))).toThrow("Wait for the trick to be taken");
    t.fire();
    // c took it with the A♣, and leads, but not a heart yet.
    expect(t.s.turnId).toBe(c.id);
    expect(() => t.do((g) => g.play(c.id, card(3, 0)))).toThrow("Hearts can't be led until one has been played");
  });

  it("goes clockwise, keeps a full trick on show, then gives it to its winner, who leads", () => {
    const { t, a, b, c, d } = four();
    t.setHands(HANDS);
    const g = t.game((g) => g.play(a.id, TWO_OF_CLUBS));
    // Your hand comes back without the card.
    expect(handMsgs(g)).toEqual([
      { pid: a.id, msg: { t: "hand", hand: 1, cards: HANDS[0].slice(1), pass: null, received: null } },
    ]);
    expect(t.p(a.id).cards).toBe(12);
    expect(t.s.turnId).toBe(b.id);
    t.do((g) => g.play(b.id, card(0, 1)));
    expect(t.s.turnId).toBe(c.id);
    t.do((g) => g.play(c.id, card(0, 12)));
    expect(t.s.turnId).toBe(d.id);
    t.do((g) => g.play(d.id, card(2, 11)));
    expect(t.s.trick.map((p) => p.by)).toEqual([a.id, b.id, c.id, d.id]);
    expect(t.s.timer).toEqual({ kind: "trick", at: t.now() + TRICK_SHOW_MS });
    t.fire();
    expect(t.s.trick).toEqual([]);
    expect(t.s.tricks).toEqual([
      {
        plays: [
          { by: a.id, card: 0 },
          { by: b.id, card: card(0, 1) },
          { by: c.id, card: card(0, 12) },
          { by: d.id, card: card(2, 11) },
        ],
        winnerId: c.id,
        points: 0,
      },
    ]);
    expect(t.p(c.id).tricks).toBe(1);
    expect(t.s.turnId).toBe(c.id);

    // c leads a spade; d's queen wins it, with 13 points.
    t.do((g) => g.play(c.id, card(2, 1)));
    t.do((g) => g.play(d.id, QUEEN_OF_SPADES));
    t.do((g) => g.play(a.id, card(1, 0)));
    t.do((g) => g.play(b.id, card(2, 0)));
    const log = t.fire().logs.map((l) => l.text);
    expect(log).toContain(`♠ ${t.p(d.id).name} took the queen of spades`);
    expect(t.p(d.id)).toMatchObject({ handPoints: 13, tricks: 1 });
    expect(t.s.tricks[1]).toMatchObject({ winnerId: d.id, points: 13 });
    expect(t.s.turnId).toBe(d.id);

    // d still can't lead hearts (it has a spade); then a, out of spades... has no hearts either. c breaks them.
    expect(() => t.do((g) => g.play(d.id, card(3, 3)))).toThrow("Hearts can't be led");
    t.do((g) => g.play(d.id, card(2, 12)));
    t.do((g) => g.play(a.id, card(1, 1)));
    t.do((g) => g.play(b.id, card(0, 2)));
    expect(t.s.heartsBroken).toBe(false);
    // c follows spades... with a spade.
    t.do((g) => g.play(c.id, card(2, 2)));
    t.fire();
    expect(t.s.turnId).toBe(d.id);
    // d has only hearts left: it may lead one, and that breaks hearts.
    const broke = t.events((g) => g.play(d.id, card(3, 3)));
    expect(broke).toEqual([`♥ ${t.p(d.id).name} broke hearts`]);
    expect(t.s.heartsBroken).toBe(true);
  });
});

describe("scoring", () => {
  it("adds each hand's points to the scores, and keeps them in the results", () => {
    const { t, ids } = four({ target: 100 });
    for (const id of ids) {
      if (!t.p(id).passed) t.do((g) => g.pass(id, t.hand(id).slice(0, 3)));
    }
    playOutHand(t);
    expect(t.s.phase).toBe("handEnd");
    expect(t.s.tricks).toHaveLength(13);
    const r = t.s.results[0];
    expect(r.hand).toBe(1);
    expect(r.passDir).toBe("left");
    expect(Object.values(r.taken).reduce((x, y) => x + y, 0)).toBe(26);
    for (const id of ids) {
      expect(r.taken[id]).toBe(t.p(id).handPoints);
      expect(t.p(id).score).toBe(r.points[id]);
      expect(t.p(id).cards).toBe(0);
    }
    if (r.moonId === null) expect(r.points).toEqual(r.taken);
    expect(t.s.timer).toEqual({ kind: "hand", at: t.now() + HAND_END_MS });
  });

  it("gives everyone else 26 when one player takes every point", () => {
    const { t, a, b, c, d } = four();
    // Last trick: a leads the A♥ having taken 25 points already.
    t.setHands([[card(3, 12)], [card(1, 0)], [card(1, 1)], [card(1, 2)]], { turn: 0, tricks: 12, heartsBroken: true });
    t.p(a.id).handPoints = 25;
    t.p(b.id).score = 10;
    for (const [id, x] of [
      [a.id, card(3, 12)],
      [b.id, card(1, 0)],
      [c.id, card(1, 1)],
      [d.id, card(1, 2)],
    ] as const)
      t.do((g) => g.play(id, x));
    const log = t.fire().logs.map((l) => l.text);
    expect(t.s.results).toEqual([
      {
        hand: 1,
        passDir: "left",
        taken: { [a.id]: 26, [b.id]: 0, [c.id]: 0, [d.id]: 0 },
        points: { [a.id]: 0, [b.id]: 26, [c.id]: 26, [d.id]: 26 },
        moonId: a.id,
      },
    ]);
    expect(t.s.players.map((p) => p.score)).toEqual([0, 36, 26, 26]);
    expect(log[0]).toBe("🌙 Ann shot the moon! Everyone else takes 26.");
    expect(log[1]).toBe("Hand 1: Ann 0, Bob 26, Cat 26, Dan 26");
    expect(t.s.phase).toBe("handEnd");
  });

  /** End hand 1 with these game scores before it and this many points to `taker`. */
  function lastTrick(t: ReturnType<typeof setup>, scores: number[], taker: number, points: number) {
    t.s.order.forEach((id, i) => (t.p(id).score = scores[i]));
    t.setHands([[card(1, 0)], [card(1, 1)], [card(1, 2)], [card(1, 3)]], { turn: 0, tricks: 12 });
    t.seat(taker).handPoints = points;
    t.s.order.forEach((id, i) => t.do((g) => g.play(id, card(1, i))));
    // 26 points in the hand: the rest went to the seat after the taker.
    t.seat((taker + 1) % SEATS).handPoints = 26 - points;
    return t.fire();
  }

  it("ends the game after the hand in which someone reaches the target; the lowest score wins", () => {
    const { t, a, b, c, d } = four({ target: 50 });
    const g = lastTrick(t, [40, 20, 30, 10], 0, 10);
    expect(t.s.phase).toBe("gameover");
    expect(t.s.players.map((p) => p.score)).toEqual([50, 36, 30, 10]);
    expect(t.s.winnerIds).toEqual([d.id]);
    expect([a, b, c, d].map((p) => t.p(p.id).place)).toEqual([4, 3, 2, 1]);
    expect(t.s.timer).toBeNull();
    expect(t.s.turnId).toBeNull();
    expect(g.logs.at(-1)!.text).toBe("🏆 Dan wins with 10 points!");
    expect(() => t.do((g) => g.ready(a.id))).toThrow("Not right now");
    expect(() => t.do((g) => g.play(a.id, 0))).toThrow("Not right now");
  });

  it("lets equal lowest scores share the win", () => {
    const { t, a, b } = four({ target: 50 });
    const g = lastTrick(t, [20, 20, 40, 30], 2, 10);
    expect(t.s.players.map((p) => p.score)).toEqual([20, 20, 50, 46]);
    expect(t.s.winnerIds).toEqual([a.id, b.id]);
    expect(t.s.players.map((p) => p.place)).toEqual([1, 1, 4, 3]);
    expect(g.logs.at(-1)!.text).toBe("🏆 Ann and Bob share the win with 20 points!");
  });

  it("counts a moon toward the end of the game", () => {
    const { t, a } = four({ target: 50 });
    lastTrick(t, [44, 20, 30, 20], 0, 26);
    expect(t.s.players.map((p) => p.score)).toEqual([44, 46, 56, 46]);
    expect(t.s.phase).toBe("gameover");
    expect(t.s.winnerIds).toEqual([a.id]);
  });

  it("plays on while nobody has reached the target", () => {
    const { t } = four({ target: 50 });
    lastTrick(t, [44, 0, 20, 20], 1, 16);
    expect(t.s.players.map((p) => p.score)).toEqual([44, 16, 30, 20]);
    expect(t.s.phase).toBe("handEnd");
    expect(t.s.players.every((p) => p.place === null)).toBe(true);
  });
});

describe("between hands", () => {
  function atHandEnd() {
    const t = setup();
    const a = t.human("Ann");
    const b = t.human("Bob");
    t.do((g) => g.updateSettings(a.id, { turnSeconds: 0 }));
    t.do((g) => g.start(a.id));
    t.s.phase = "handEnd";
    t.s.timer = { kind: "hand", at: t.now() + HAND_END_MS };
    return { t, a, b };
  }

  it("starts the next hand at once when every human here is ready", () => {
    const { t, a, b } = atHandEnd();
    t.do((g) => g.ready(a.id));
    expect(t.p(a.id).ready).toBe(true);
    expect(t.s.phase).toBe("handEnd");
    t.do((g) => g.ready(b.id));
    expect(t.s.hand).toBe(2);
    expect(t.s.phase).toBe("passing");
    expect(t.s.players.every((p) => !p.ready)).toBe(true);
  });

  it("doesn't wait for someone who isn't here, and watchers can't hurry it", () => {
    const { t, a, b } = atHandEnd();
    const w = t.human("Wat");
    expect(() => t.do((g) => g.ready(w.id))).toThrow("You're watching this game");
    t.do((g) => g.ready(a.id));
    // Bob goes without saying he's ready: nobody here is waiting on anyone.
    t.drop(b.id);
    expect(t.s.hand).toBe(2);
  });

  it("goes on by itself after the pause", () => {
    const { t } = atHandEnd();
    t.fire();
    expect(t.s.hand).toBe(2);
    expect(t.s.passDir).toBe("right");
  });
});

describe("after a game", () => {
  function finished() {
    const t = setup();
    const a = t.human("Ann");
    const b = t.human("Bob");
    t.do((g) => g.start(a.id));
    const w = t.human("Wat");
    expect(w.spectator).toBe(true);
    // Bob leaves mid-game: a CPU takes his seat.
    t.do((g) => g.leave(b.id));
    t.s.phase = "gameover";
    t.s.timer = null;
    t.s.players.forEach((p, i) => (p.score = 10 * i));
    return { t, a, b, w };
  }

  it("Play again drops the game's own CPUs, seats watchers, and starts afresh", () => {
    const { t, a, b, w } = finished();
    expect(() => t.do((g) => g.start(w.id))).toThrow("Only the host can do that");
    t.do((g) => g.start(a.id));
    expect(t.s.phase).toBe("passing");
    expect(t.s.hand).toBe(1);
    expect(t.p(w.id).spectator).toBe(false);
    expect(t.s.order).toContain(w.id);
    // Bob's seat went with its CPU.
    expect(t.s.players.find((p) => p.id === b.id)).toBeUndefined();
    expect(t.s.players.filter((p) => p.auto)).toHaveLength(2);
    expect(t.s.players.every((p) => p.score === 0 && p.place === null)).toBe(true);
    expect(t.s.results).toEqual([]);
  });

  it("back to the lobby drops the game's own CPUs, keeps lobby ones, and seats watchers", () => {
    const t = setup();
    const a = t.human("Ann");
    t.do((g) => g.addCpu(a.id, "easy"));
    t.do((g) => g.start(a.id));
    const w = t.human("Wat");
    t.s.phase = "gameover";
    t.s.timer = null;
    t.do((g) => g.backToLobby(a.id));
    expect(t.s.phase).toBe("lobby");
    expect(t.s.players.map((p) => [p.id, p.cpu, p.spectator])).toEqual([
      [a.id, null, false],
      [expect.any(String), "easy", false],
      [w.id, null, false],
    ]);
    expect(t.live).toBeNull();
    expect(t.s.order).toEqual([]);
    expect(t.s.hand).toBe(0);
  });

  it("lets settings change before Play again", () => {
    const { t, a } = finished();
    t.do((g) => g.updateSettings(a.id, { target: 50 }));
    t.do((g) => g.start(a.id));
    expect(t.s.settings.target).toBe(50);
  });
});

describe("leaving mid-game", () => {
  it("hands the seat to a CPU with the same cards, colour and score, and the host on", () => {
    const { t, a, b, ids } = four({ cpuLevel: "hard" });
    for (const id of ids) t.do((g) => g.pass(id, t.hand(id).slice(0, 3)));
    expect(t.s.phase).toBe("playing");
    t.p(a.id).score = 17;
    const before = { ...t.p(a.id) };
    const cards = t.hand(a.id);
    const log = t.events((g) => g.leave(a.id));
    const p = t.p(a.id);
    expect(p).toMatchObject({ cpu: "hard", auto: true, connected: true, color: before.color, score: 17, cards: 13 });
    expect(p.name).toMatch(/^CPU /);
    expect(log).toEqual([`Ann left, and ${p.name} (hard) takes their seat`]);
    expect(t.hand(a.id)).toEqual(cards);
    expect(t.s.order).toEqual(ids);
    expect(t.s.hostId).toBe(b.id);
    // Nothing the person could send drives the seat now.
    expect(() => t.do((g) => g.play(a.id, cards[0]))).toThrow("A CPU is playing this seat");
  });

  it("lets the CPU play when it was the leaver's turn", () => {
    const { t, ids } = four({ turnSeconds: 30 });
    for (const id of ids) t.do((g) => g.pass(id, t.hand(id).slice(0, 3)));
    const holder = t.s.turnId!;
    expect(t.s.timer!.kind).toBe("turn");
    t.do((g) => g.leave(holder));
    expect(t.s.turnId).toBe(holder);
    expect(t.s.timer!.kind).toBe("cpu");
    expect(t.s.turnDeadline).toBeNull();
    t.fire();
    expect(t.s.trick).toEqual([{ by: holder, card: TWO_OF_CLUBS }]);
  });

  it("lets the CPU pass for a leaver who hadn't", () => {
    const { t, a, b, c, d } = four();
    for (const p of [a, b, c]) t.do((g) => g.pass(p.id, t.hand(p.id).slice(0, 3)));
    t.do((g) => g.leave(d.id));
    expect(t.s.phase).toBe("playing");
    expect(Object.values(t.live!.cards).every((h) => h.length === 13)).toBe(true);
  });

  it("removes a watcher who leaves, and a player who leaves the lobby or a finished game", () => {
    const t = setup();
    const a = t.human("Ann");
    const b = t.human("Bob");
    const c = t.human("Cat");
    t.do((g) => g.leave(c.id));
    expect(t.s.players.map((p) => p.id)).toEqual([a.id, b.id]);
    t.do((g) => g.start(a.id));
    const w = t.human("Wat");
    t.do((g) => g.leave(w.id));
    expect(t.s.players.find((p) => p.id === w.id)).toBeUndefined();
    t.s.phase = "gameover";
    t.do((g) => g.leave(b.id));
    expect(t.s.players.find((p) => p.id === b.id)).toBeUndefined();
  });

  it("starts the next hand when the leaver was the only one not ready", () => {
    const { t, a, b, c, d } = four();
    t.s.phase = "handEnd";
    t.s.timer = { kind: "hand", at: t.now() + HAND_END_MS };
    for (const p of [a, b, c]) t.do((g) => g.ready(p.id));
    expect(t.s.hand).toBe(1);
    t.do((g) => g.leave(d.id));
    expect(t.s.hand).toBe(2);
  });
});

describe("the clocks", () => {
  /** Ann's turn at the first trick with `turnSeconds` a turn. */
  function annToPlay(turnSeconds: number) {
    const { t, a, b, c, d, ids } = four({ turnSeconds });
    // Ann holds the clubs, so her turn starts the way the game starts it, once everyone has passed.
    t.live = { hand: 1, cards: Object.fromEntries(ids.map((id, i) => [id, SUITS[i]])), passes: {}, received: {} };
    for (const p of [b, c, d]) t.do((g) => g.pass(p.id, SUITS[ids.indexOf(p.id)].slice(10)));
    t.do((g) => g.pass(a.id, SUITS[0].slice(10)));
    expect(t.s.turnId).toBe(a.id);
    return { t, a, b, c, d };
  }

  it("has a Normal CPU play for whoever runs out of time", () => {
    const { t, a, b } = annToPlay(15);
    expect(t.s.turnDeadline).toBe(t.now() + 15_000);
    expect(t.s.clockEnd).toBe(t.now() + 15_000);
    expect(t.s.timer).toEqual({ kind: "turn", at: t.now() + 15_000 });
    t.advance(14_000);
    t.do((g) => g.onTimer());
    expect(t.s.trick).toEqual([]);
    const g = t.fire();
    expect(g.logs.map((l) => l.text)).toEqual(["⏱ Ann ran out of time, so a CPU played for them"]);
    expect(t.s.trick).toEqual([{ by: a.id, card: TWO_OF_CLUBS }]);
    expect(t.s.turnId).toBe(b.id);
    expect(t.s.turnDeadline).toBe(t.now() + 15_000);
    // The seat is still hers, and she's sent her hand.
    expect(t.p(a.id).cpu).toBeNull();
    expect(handMsgs(g).map((h) => h.pid)).toEqual([a.id]);
  });

  it("plays for a player who isn't here after a short grace, limit or not, and gives the clock back", () => {
    for (const secs of [0, 45]) {
      const { t, a } = annToPlay(secs);
      const start = t.now();
      t.advance(1_000);
      t.drop(a.id);
      expect(t.s.timer).toEqual({ kind: "turn", at: t.now() + AWAY_MS });
      t.advance(2_000);
      t.back(a.id);
      expect(t.s.turnDeadline).toBe(secs ? start + secs * 1000 : null);
      expect(t.s.timer).toEqual(secs ? { kind: "turn", at: start + secs * 1000 } : null);
      t.drop(a.id);
      const g = t.fire();
      expect(g.logs.map((l) => l.text)).toEqual(["Ann is away, so a CPU played for them"]);
      expect(t.s.trick).toHaveLength(1);
    }
  });

  it("gives someone back with under 5 seconds left 5 seconds, once a turn", () => {
    const { t, a } = annToPlay(15);
    const end = t.now() + 15_000;
    t.advance(13_000);
    t.drop(a.id);
    expect(t.s.turnDeadline).toBe(end);
    t.back(a.id);
    expect(t.s.turnDeadline).toBe(t.now() + 5_000);
    expect(t.s.clockTopUp).toBe(true);
    t.advance(1_000);
    t.drop(a.id);
    t.back(a.id);
    expect(t.s.turnDeadline).toBe(end);
  });

  it("gives CPUs their thinking time", () => {
    const t = setup();
    const a = t.human("Ann");
    t.do((g) => g.start(a.id));
    t.do((g) => g.pass(a.id, t.hand(a.id).slice(0, 3)));
    expect(t.s.phase).toBe("playing");
    if (t.s.turnId === a.id) t.do((g) => g.play(a.id, TWO_OF_CLUBS));
    expect(t.s.timer!.kind).toBe("cpu");
    expect(t.s.timer!.at - t.now()).toBeGreaterThanOrEqual(500);
    expect(t.s.timer!.at - t.now()).toBeLessThanOrEqual(1000);
    expect(t.s.turnDeadline).toBeNull();
    const n = t.s.trick.length;
    t.fire();
    expect(t.s.trick.length).toBe(n + 1);
  });

  it("passes for everyone who hasn't when the pass clock runs out", () => {
    const { t, a, b, c, d } = four({ turnSeconds: 15 });
    const end = t.now() + 15_000 * PASS_CLOCK_FACTOR;
    expect(t.s.clockEnd).toBe(end);
    expect(t.s.timer).toEqual({ kind: "pass", at: end });
    t.do((g) => g.pass(a.id, t.hand(a.id).slice(0, 3)));
    const g = t.fire();
    expect(g.logs.map((l) => l.text)).toEqual([b, c, d].map((p) => `⏱ ${p.name} ran out of time, so a CPU passed for them`));
    expect(t.s.phase).toBe("playing");
  });

  it("passes for someone who isn't here after a while, limit or not, and only for them", () => {
    for (const secs of [0, 45]) {
      const { t, a, b } = four({ turnSeconds: secs });
      t.advance(1_000);
      t.drop(b.id);
      expect(t.s.timer).toEqual({ kind: "pass", at: t.now() + PASS_AWAY_MS });
      expect(t.s.turnDeadline).toBe(t.now() + PASS_AWAY_MS);
      const g = t.fire();
      expect(g.logs.map((l) => l.text)).toEqual(["Bob is away, so a CPU passed for them"]);
      expect(t.p(b.id).passed).toBe(true);
      expect(t.p(a.id).passed).toBe(false);
      expect(t.s.phase).toBe("passing");
      expect(t.s.turnDeadline).toBe(secs ? t.s.clockEnd : null);
    }
  });

  it("goes back to the pass clock when the missing player is back", () => {
    const { t, b } = four({ turnSeconds: 0 });
    expect(t.s.timer).toBeNull();
    t.drop(b.id);
    expect(t.s.timer!.kind).toBe("pass");
    t.back(b.id);
    expect(t.s.timer).toBeNull();
    expect(t.s.turnDeadline).toBeNull();
  });

  it("doesn't pass for anyone the moment the room notices a deadline long gone", () => {
    const { t, b } = four({ turnSeconds: 0 });
    t.drop(b.id);
    t.advance(3_600_000);
    t.do((g) => g.onTimer());
    expect(t.p(b.id).passed).toBe(false);
    expect(t.s.timer).toEqual({ kind: "pass", at: t.now() + PASS_AWAY_MS });
  });
});

describe("lost hands", () => {
  it("deal the hand again from its start", () => {
    const { t, a, ids } = four();
    for (const id of ids) t.do((g) => g.pass(id, t.hand(id).slice(0, 3)));
    const id = t.s.turnId!;
    t.do((g) => g.play(id, TWO_OF_CLUBS));
    t.live = null;
    const g = t.back(a.id);
    expect(g.logs.map((l) => l.text)).toEqual(["The server restarted, so hand 1 was dealt again"]);
    expect(t.live!.hand).toBe(1);
    expect(t.s.phase).toBe("passing");
    expect(t.s.trick).toEqual([]);
    expect(t.s.players.every((p) => p.cards === 13 && !p.passed)).toBe(true);
    expect(
      handMsgs(g)
        .map((h) => h.pid)
        .sort(),
    ).toEqual([...ids].sort());
  });

  it("from another hand, deal this one again", () => {
    const { t, a } = four();
    t.live = { ...t.live!, hand: 7 };
    // The pass is judged against the hand dealt again, which may not hold these cards.
    try {
      t.do((g) => g.pass(a.id, [0, 1, 2]));
    } catch {}
    expect(t.live!.hand).toBe(1);
    expect(Object.values(t.live!.cards).every((c) => c.length === 13)).toBe(true);
  });
});

describe("a CPU's view", () => {
  it("holds only what that seat may know", () => {
    const { t, a, b, ids } = four();
    for (const [i, id] of ids.entries()) t.do((g) => g.pass(id, t.hand(id).slice(i, i + 3)));
    const view = t.do((g) => g.viewFor(b.id));
    expect(view.seat).toBe(1);
    expect(view.hand).toEqual(t.hand(b.id));
    expect(view.received).toEqual(t.live!.received[b.id]);
    // b passed left, to c.
    expect(view.passed).toEqual(t.live!.received[ids[2]]);
    expect(view.trick).toEqual([]);
    expect(view.scores).toEqual([0, 0, 0, 0]);
    const text = JSON.stringify(view);
    for (const id of ids) {
      if (id !== b.id) expect(text).not.toContain(JSON.stringify(t.hand(id)));
    }
    void a;
  });
});
