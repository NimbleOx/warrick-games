import { describe, expect, it } from "vitest";
import { mulberry32, shuffle, type Rng } from "@warrick/kit/shared/rng";
import { HAND_SIZE, PASS_COUNT, SEATS } from "../src/shared/constants";
import {
  CLUBS,
  DIAMONDS,
  HAND_POINTS,
  HEARTS,
  QUEEN_OF_SPADES,
  SPADES,
  TWO_OF_CLUBS,
  card,
  cardLabel,
  cardName,
  cardPoints,
  deal,
  exchange,
  gameOver,
  isCard,
  legalPlays,
  passDirection,
  passError,
  passSource,
  passTarget,
  places,
  playError,
  rankOf,
  scoreHand,
  sortHand,
  suitOf,
  trickPoints,
  trickWinner,
  type PassDir,
  type PlayContext,
} from "../src/shared/rules";

const ALL = Array.from({ length: 52 }, (_, i) => i);
const DIRS: PassDir[] = ["left", "right", "across", "hold"];

// Shorthand: c("QS"), c("10H"), c("2C").
const SUIT_LETTERS: Record<string, number> = { C: 0, D: 1, S: 2, H: 3 };
const RANK_LETTERS = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"];
function c(s: string): number {
  const suit = SUIT_LETTERS[s.slice(-1)];
  const rank = RANK_LETTERS.indexOf(s.slice(0, -1));
  if (suit === undefined || rank < 0) throw new Error(`bad card ${s}`);
  return suit * 13 + rank;
}
const cs = (s: string) => s.split(" ").map(c);

function ctx(hand: string, trick = "", opts: Partial<PlayContext> = {}): PlayContext {
  return { hand: cs(hand), trick: trick ? cs(trick) : [], firstTrick: false, heartsBroken: false, ...opts };
}

/** The legality rule written out from the rules text, independently of rules.ts, to check it against. */
function refLegal(p: PlayContext): number[] {
  const isPoint = (x: number) => x === QUEEN_OF_SPADES || Math.floor(x / 13) === 3;
  const isHeart = (x: number) => Math.floor(x / 13) === 3;
  if (p.trick.length === 0) {
    if (p.firstTrick && p.hand.includes(0)) return [0];
    if (p.heartsBroken || p.hand.every(isHeart)) return [...p.hand];
    return p.hand.filter((x) => !isHeart(x));
  }
  const led = Math.floor(p.trick[0] / 13);
  const follow = p.hand.filter((x) => Math.floor(x / 13) === led);
  if (follow.length) return follow;
  if (p.firstTrick && !p.hand.every(isPoint)) return p.hand.filter((x) => !isPoint(x));
  return [...p.hand];
}

function randomSubset(rng: Rng, from: readonly number[], n: number): number[] {
  return shuffle(rng, [...from]).slice(0, n);
}

// ---------------------------------------------------------------- cards and the deal

describe("cards", () => {
  it("numbers cards suit * 13 + rank, clubs, diamonds, spades, hearts, two to ace", () => {
    expect([CLUBS, DIAMONDS, SPADES, HEARTS]).toEqual([0, 1, 2, 3]);
    expect(TWO_OF_CLUBS).toBe(0);
    expect(QUEEN_OF_SPADES).toBe(2 * 13 + 10);
    expect(card(HEARTS, 12)).toBe(51);
    for (const x of ALL) {
      expect(card(suitOf(x), rankOf(x))).toBe(x);
      expect(isCard(x)).toBe(true);
    }
  });

  it("rejects anything that isn't a whole number 0–51", () => {
    for (const bad of [-1, 52, 1.5, NaN, "3", null, undefined, {}]) expect(isCard(bad)).toBe(false);
  });

  it("labels and names cards", () => {
    expect(cardLabel(QUEEN_OF_SPADES)).toBe("Q♠");
    expect(cardLabel(c("10H"))).toBe("10♥");
    expect(cardLabel(TWO_OF_CLUBS)).toBe("2♣");
    expect(cardName(QUEEN_OF_SPADES)).toBe("queen of spades");
    expect(cardName(c("AD"))).toBe("ace of diamonds");
  });

  it("scores a heart 1, the queen of spades 13, everything else 0, 26 in all", () => {
    expect(cardPoints(c("2H"))).toBe(1);
    expect(cardPoints(c("AH"))).toBe(1);
    expect(cardPoints(QUEEN_OF_SPADES)).toBe(13);
    expect(cardPoints(c("KS"))).toBe(0);
    expect(cardPoints(c("AS"))).toBe(0);
    expect(cardPoints(c("QC"))).toBe(0);
    expect(cardPoints(c("QD"))).toBe(0);
    expect(ALL.reduce((n, x) => n + cardPoints(x), 0)).toBe(26);
    expect(HAND_POINTS).toBe(26);
  });

  it("sorts a hand by suit then rank without changing the input", () => {
    const hand = cs("AH 2C QS 3D 10C");
    expect(sortHand(hand)).toEqual(cs("2C 10C 3D QS AH"));
    expect(hand).toEqual(cs("AH 2C QS 3D 10C"));
  });
});

describe("deal", () => {
  it("gives four sorted hands of 13 that make up the 52 cards", () => {
    for (let seed = 1; seed <= 50; seed++) {
      const hands = deal(mulberry32(seed));
      expect(hands).toHaveLength(SEATS);
      for (const h of hands) {
        expect(h).toHaveLength(HAND_SIZE);
        expect(h).toEqual(sortHand(h));
      }
      expect(sortHand(hands.flat())).toEqual(ALL);
    }
  });

  it("is the same for the same seed and differs between seeds", () => {
    expect(deal(mulberry32(42))).toEqual(deal(mulberry32(42)));
    expect(deal(mulberry32(42))).not.toEqual(deal(mulberry32(43)));
  });
});

// ---------------------------------------------------------------- passing

describe("pass cycle", () => {
  it("goes left, right, across, hold, then round again", () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9].map(passDirection)).toEqual([
      "left",
      "right",
      "across",
      "hold",
      "left",
      "right",
      "across",
      "hold",
      "left",
    ]);
  });

  it("sends left to the next seat clockwise, across two on, right three on, hold to yourself", () => {
    expect([0, 1, 2, 3].map((s) => passTarget(s, "left"))).toEqual([1, 2, 3, 0]);
    expect([0, 1, 2, 3].map((s) => passTarget(s, "across"))).toEqual([2, 3, 0, 1]);
    expect([0, 1, 2, 3].map((s) => passTarget(s, "right"))).toEqual([3, 0, 1, 2]);
    expect([0, 1, 2, 3].map((s) => passTarget(s, "hold"))).toEqual([0, 1, 2, 3]);
  });

  it("makes passSource the inverse of passTarget, and each direction a permutation", () => {
    for (const dir of DIRS) {
      const targets = new Set<number>();
      for (let seat = 0; seat < SEATS; seat++) {
        expect(passSource(passTarget(seat, dir), dir)).toBe(seat);
        expect(passTarget(passSource(seat, dir), dir)).toBe(seat);
        targets.add(passTarget(seat, dir));
        if (dir !== "hold") expect(passTarget(seat, dir)).not.toBe(seat);
      }
      expect(targets.size).toBe(SEATS);
    }
  });
});

describe("passError", () => {
  const hand = cs("2C 5C 9D QS KS 3H 7H");

  it("accepts three different cards from the hand", () => {
    expect(PASS_COUNT).toBe(3);
    expect(passError(hand, cs("QS KS 7H"))).toBeNull();
  });

  it("wants exactly three", () => {
    expect(passError(hand, cs("QS KS"))).toMatch(/3/);
    expect(passError(hand, cs("QS KS 7H 3H"))).toMatch(/3/);
    expect(passError(hand, [])).toMatch(/3/);
    expect(passError(hand, "QS")).not.toBeNull();
    expect(passError(hand, null)).not.toBeNull();
  });

  it("wants three different cards", () => {
    expect(passError(hand, [QUEEN_OF_SPADES, QUEEN_OF_SPADES, c("KS")])).toMatch(/different/);
  });

  it("only takes cards from the hand", () => {
    expect(passError(hand, cs("QS KS AH"))).toMatch(/hand/);
    expect(passError(hand, [QUEEN_OF_SPADES, c("KS"), 99])).toMatch(/hand/);
    expect(passError(hand, [QUEEN_OF_SPADES, c("KS"), "x"])).not.toBeNull();
  });
});

describe("exchange", () => {
  it("moves each seat's three cards to its target and conserves the deck", () => {
    const rng = mulberry32(7);
    for (let round = 0; round < 100; round++) {
      const hands = deal(rng);
      const passes = hands.map((h) => randomSubset(rng, h, PASS_COUNT));
      const dir = DIRS[round % 3]; // left, right, across
      const { hands: next, received } = exchange(hands, passes, dir);
      expect(sortHand(next.flat())).toEqual(ALL);
      for (let seat = 0; seat < SEATS; seat++) {
        expect(next[seat]).toHaveLength(HAND_SIZE);
        expect(next[seat]).toEqual(sortHand(next[seat]));
        expect(received[seat]).toEqual(sortHand(passes[passSource(seat, dir)]));
        for (const x of passes[seat]) {
          expect(next[seat]).not.toContain(x);
          expect(next[passTarget(seat, dir)]).toContain(x);
        }
        for (const x of hands[seat]) if (!passes[seat].includes(x)) expect(next[seat]).toContain(x);
      }
    }
  });

  it("passes left to seat + 1 on a set-up deal", () => {
    const hands = deal(mulberry32(3));
    const passes = hands.map((h) => h.slice(0, 3));
    const { received } = exchange(hands, passes, "left");
    expect(received[1]).toEqual(passes[0]);
    expect(received[0]).toEqual(passes[3]);
  });

  it("changes nothing on a hold hand", () => {
    const hands = deal(mulberry32(9));
    const passes = hands.map((h) => h.slice(0, 3));
    const { hands: next, received } = exchange(hands, passes, "hold");
    expect(next).toEqual(hands);
    expect(received).toEqual([[], [], [], []]);
  });
});

// ---------------------------------------------------------------- playing

describe("playError and legalPlays", () => {
  it("refuses a card that isn't in the hand", () => {
    expect(playError(ctx("3C 4C"), c("5C"))).toMatch(/hand/);
  });

  it("makes the two of clubs lead the first trick", () => {
    const p = ctx("2C 9C AD KS", "", { firstTrick: true });
    expect(legalPlays(p)).toEqual([TWO_OF_CLUBS]);
    expect(playError(p, c("AD"))).toMatch(/two of clubs/i);
  });

  it("makes players follow the suit led, and says which suit", () => {
    const p = ctx("3C 9D KD QS 4H", "5D", { heartsBroken: true });
    expect(legalPlays(p)).toEqual(cs("9D KD"));
    expect(playError(p, c("3C"))).toMatch(/follow suit/);
    expect(playError(p, c("3C"))).toMatch(/diamond/);
    expect(playError(p, QUEEN_OF_SPADES)).toMatch(/follow suit/);
  });

  it("follows the suit of the first card, not later ones", () => {
    const p = ctx("3C 9D", "5D AC");
    expect(legalPlays(p)).toEqual(cs("9D"));
  });

  it("lets a player who can't follow play anything after the first trick", () => {
    const p = ctx("9D QS 4H", "5C 9C");
    expect(legalPlays(p)).toEqual(cs("9D QS 4H"));
  });

  it("bars point cards from the first trick when the player can't follow", () => {
    const p = ctx("9D QS KS 4H AH", "2C", { firstTrick: true });
    expect(legalPlays(p)).toEqual(cs("9D KS"));
    expect(playError(p, c("4H"))).toMatch(/point cards/i);
    expect(playError(p, QUEEN_OF_SPADES)).toMatch(/point cards/i);
  });

  it("allows points on the first trick when the hand holds nothing else", () => {
    const allHearts = ctx("2H 3H 4H", "2C", { firstTrick: true });
    expect(legalPlays(allHearts)).toEqual(cs("2H 3H 4H"));
    const heartsAndQueen = ctx("QS 5H 9H", "2C", { firstTrick: true });
    expect(legalPlays(heartsAndQueen)).toEqual(cs("QS 5H 9H"));
  });

  it("still makes a player follow clubs on the first trick, even with points in hand", () => {
    const p = ctx("8C QS AH", "2C", { firstTrick: true });
    expect(legalPlays(p)).toEqual(cs("8C"));
  });

  it("doesn't let a heart lead before hearts are broken", () => {
    const p = ctx("3C 9D 4H AH");
    expect(legalPlays(p)).toEqual(cs("3C 9D"));
    expect(playError(p, c("4H"))).toMatch(/hearts can't be led/i);
  });

  it("lets a heart lead once hearts are broken", () => {
    const p = ctx("3C 9D 4H AH", "", { heartsBroken: true });
    expect(legalPlays(p)).toEqual(cs("3C 9D 4H AH"));
  });

  it("lets a heart lead before hearts are broken when the hand is all hearts", () => {
    const p = ctx("4H 9H AH");
    expect(legalPlays(p)).toEqual(cs("4H 9H AH"));
  });

  it("doesn't count the queen of spades as a heart: hearts and the queen must lead the queen", () => {
    const p = ctx("QS 4H 9H");
    expect(legalPlays(p)).toEqual([QUEEN_OF_SPADES]);
  });

  it("lets the queen of spades lead before hearts are broken", () => {
    expect(playError(ctx("3C QS 4H"), QUEEN_OF_SPADES)).toBeNull();
  });

  it("lets a heart be discarded on a non-heart lead before hearts are broken", () => {
    expect(playError(ctx("4H 9H", "5C"), c("4H"))).toBeNull();
  });

  it("allows following with a heart when hearts are led", () => {
    expect(legalPlays(ctx("3C 4H 9H", "AH", { heartsBroken: true }))).toEqual(cs("4H 9H"));
  });

  it("gives null for every legal card and a reason for every other", () => {
    const p = ctx("2C 9C AD KS QS 3H", "", { firstTrick: true });
    for (const x of p.hand) expect(playError(p, x) === null).toBe(legalPlays(p).includes(x));
    for (const x of p.hand) if (x !== TWO_OF_CLUBS) expect(typeof playError(p, x)).toBe("string");
  });

  it("agrees with the rules written out, and is never empty, over random deals and situations", () => {
    const rng = mulberry32(2026);
    for (let i = 0; i < 3000; i++) {
      const deck = shuffle(rng, [...ALL]);
      const trickLen = Math.floor(rng() * 4);
      let p: PlayContext;
      if (rng() < 0.3) {
        // First trick: a full hand; the two of clubs leads it, so the leader holds it and anyone
        // later in the trick doesn't.
        const rest = deck.filter((x) => x !== TWO_OF_CLUBS);
        const hand = sortHand(trickLen === 0 ? [TWO_OF_CLUBS, ...rest.slice(0, 12)] : rest.slice(0, 13));
        const trick = trickLen === 0 ? [] : [TWO_OF_CLUBS, ...rest.slice(13, 13 + trickLen - 1)];
        p = { hand, trick, firstTrick: true, heartsBroken: false };
      } else {
        const size = 1 + Math.floor(rng() * 12);
        p = {
          hand: sortHand(deck.slice(0, size)),
          trick: deck.slice(13, 13 + trickLen),
          firstTrick: false,
          heartsBroken: rng() < 0.5,
        };
      }
      const legal = legalPlays(p);
      expect(legal.length).toBeGreaterThan(0);
      expect(legal).toEqual(refLegal(p));
    }
  });
});

describe("trickWinner and trickPoints", () => {
  it("gives the trick to the highest card of the suit led", () => {
    expect(trickWinner(cs("5C 9C KC 3C"))).toBe(2);
    expect(trickWinner(cs("AC 9C KC 3C"))).toBe(0);
    expect(trickWinner(cs("5D 9D 2D 10D"))).toBe(3);
  });

  it("never gives it to an off-suit card, however high", () => {
    expect(trickWinner(cs("5C AH AS AD"))).toBe(0);
    expect(trickWinner(cs("5C AH 6C AD"))).toBe(2);
    expect(trickWinner(cs("2H AS KS QS"))).toBe(0);
  });

  it("works on a part trick", () => {
    expect(trickWinner(cs("5C"))).toBe(0);
    expect(trickWinner(cs("5C 7C"))).toBe(1);
  });

  it("counts the points in a trick", () => {
    expect(trickPoints(cs("5C 9C KC 3C"))).toBe(0);
    expect(trickPoints(cs("5C 2H QS 3H"))).toBe(15);
    expect(trickPoints(cs("AH KH QH JH"))).toBe(4);
  });
});

// ---------------------------------------------------------------- scoring

describe("scoreHand", () => {
  it("scores the points each seat took", () => {
    expect(scoreHand([13, 5, 8, 0])).toEqual({ points: [13, 5, 8, 0], moon: null });
    expect(scoreHand([0, 0, 0, 26 - 1])).toEqual({ points: [0, 0, 0, 25], moon: null });
  });

  it("gives everyone else 26 when one seat takes all 26", () => {
    expect(scoreHand([0, 26, 0, 0])).toEqual({ points: [26, 0, 26, 26], moon: 1 });
    expect(scoreHand([26, 0, 0, 0])).toEqual({ points: [0, 26, 26, 26], moon: 0 });
    expect(scoreHand([0, 0, 0, 26])).toEqual({ points: [26, 26, 26, 0], moon: 3 });
  });

  it("doesn't change its input", () => {
    const taken = [0, 26, 0, 0];
    scoreHand(taken);
    expect(taken).toEqual([0, 26, 0, 0]);
  });
});

describe("gameOver and places", () => {
  it("ends the game once any score reaches the target", () => {
    expect(gameOver([10, 20, 49, 30], 50)).toBe(false);
    expect(gameOver([10, 20, 50, 30], 50)).toBe(true);
    expect(gameOver([10, 20, 77, 30], 50)).toBe(true);
    expect(gameOver([10, 20, 77, 30], 100)).toBe(false);
    expect(gameOver([100, 0, 0, 0], 100)).toBe(true);
  });

  it("places the lowest score first", () => {
    expect(places([40, 10, 30, 20])).toEqual([4, 1, 3, 2]);
  });

  it("lets equal scores share a place", () => {
    expect(places([10, 20, 20, 30])).toEqual([1, 2, 2, 4]);
    expect(places([5, 5, 5, 5])).toEqual([1, 1, 1, 1]);
    expect(places([50, 12, 12, 60])).toEqual([3, 1, 1, 4]);
  });
});

// ---------------------------------------------------------------- whole hands

interface HandLog {
  tricks: number;
  taken: number[];
  firstCard: number;
  badHeartLead: boolean;
  unforcedFirstTrickPoints: boolean;
}

/** One whole hand with random legal plays, checking what must hold as it goes. */
function playHand(rng: Rng, handNo: number): HandLog {
  let hands = deal(rng);
  const dir = passDirection(handNo);
  const passes = hands.map((h) => randomSubset(rng, h, PASS_COUNT));
  for (let s = 0; s < SEATS; s++) expect(passError(hands[s], passes[s])).toBeNull();
  hands = exchange(hands, passes, dir).hands;

  let leader = hands.findIndex((h) => h.includes(TWO_OF_CLUBS));
  let heartsBroken = false;
  let firstCard = -1;
  let badHeartLead = false;
  let unforcedFirstTrickPoints = false;
  const taken = [0, 0, 0, 0];
  let tricks = 0;
  while (hands[0].length > 0) {
    const firstTrick = tricks === 0;
    const trick: number[] = [];
    for (let i = 0; i < SEATS; i++) {
      const seat = (leader + i) % SEATS;
      const p: PlayContext = { hand: hands[seat], trick, firstTrick, heartsBroken };
      const legal = legalPlays(p);
      expect(legal.length).toBeGreaterThan(0);
      const x = legal[Math.floor(rng() * legal.length)];
      expect(playError(p, x)).toBeNull();
      if (firstCard < 0) firstCard = x;
      if (i === 0 && suitOf(x) === HEARTS && !heartsBroken && !hands[seat].every((h) => suitOf(h) === HEARTS))
        badHeartLead = true;
      if (firstTrick && cardPoints(x) > 0) {
        const led = suitOf(trick[0] ?? x);
        const canFollow = hands[seat].some((h) => suitOf(h) === led);
        const onlyPoints = hands[seat].every((h) => cardPoints(h) > 0);
        if (canFollow || !onlyPoints) unforcedFirstTrickPoints = true;
      }
      trick.push(x);
      hands[seat] = hands[seat].filter((h) => h !== x);
    }
    if (trick.some((x) => suitOf(x) === HEARTS)) heartsBroken = true;
    const winner = (leader + trickWinner(trick)) % SEATS;
    taken[winner] += trickPoints(trick);
    leader = winner;
    tricks++;
  }
  expect(hands.every((h) => h.length === 0)).toBe(true);
  return { tricks, taken, firstCard, badHeartLead, unforcedFirstTrickPoints };
}

describe("whole hands with random legal play", () => {
  it("keep every rule over hundreds of hands", () => {
    const rng = mulberry32(12345);
    let moons = 0;
    for (let n = 1; n <= 500; n++) {
      const log = playHand(rng, n);
      expect(log.tricks).toBe(13);
      expect(log.taken.reduce((a, b) => a + b, 0)).toBe(26);
      expect(log.firstCard).toBe(TWO_OF_CLUBS);
      expect(log.badHeartLead).toBe(false);
      expect(log.unforcedFirstTrickPoints).toBe(false);
      const { points, moon } = scoreHand(log.taken);
      if (moon === null) expect(points.reduce((a, b) => a + b, 0)).toBe(26);
      else {
        moons++;
        expect(points.reduce((a, b) => a + b, 0)).toBe(78);
      }
    }
    expect(moons).toBeLessThan(500);
  });
});
