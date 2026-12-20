import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { mulberry32, shuffle } from "@warrick/kit/shared/rng";
import { describe, expect, it } from "vitest";
import { cpuPass, cpuPlay, holds, knowledge, moonChance, moonThreat, type CpuView } from "../src/shared/ai";
import { QUEEN_OF_SPADES, TWO_OF_CLUBS, card, legalPlays } from "../src/shared/rules";
import { counters, playGame, playHand, seatBalance, tableStats } from "./sim";

const LEVELS: CpuLevel[] = ["easy", "normal", "hard"];
const C = 0;
const D = 1;
const S = 2;
const H = 3;

type Trick = CpuView["tricks"][number];

function view(seat: number, hand: number[], opts: Partial<CpuView> = {}): CpuView {
  return {
    seat,
    hand,
    passDir: "hold",
    passed: null,
    received: null,
    trick: [],
    leadSeat: seat,
    tricks: [],
    heartsBroken: false,
    handPoints: [0, 0, 0, 0],
    scores: [0, 0, 0, 0],
    target: 100,
    ...opts,
  };
}

describe("CPU legality", () => {
  it("every pass and play is legal, at every level, over many seeded games", () => {
    // The sim throws on an illegal pass or play, or a game that never ends.
    const rng = mulberry32(42);
    const before = counters.plays;
    for (let g = 0; g < 120; g++) {
      const seats = [0, 1, 2, 3].map(() => LEVELS[Math.floor(rng() * 3)]);
      const r = playGame(seats, 50, rng);
      expect(Math.max(...r.scores)).toBeGreaterThanOrEqual(50);
    }
    // Every level, all four seats alike too.
    for (const level of LEVELS) for (let h = 1; h <= 8; h++) playHand([level, level, level, level], [0, 0, 0, 0], h, 100, rng);
    expect(counters.plays - before).toBeGreaterThan(30000);
  });

  it("plays the forced card: the two of clubs to lead, and a lone legal card", () => {
    const rng = mulberry32(1);
    const hand = [TWO_OF_CLUBS, card(C, 9), card(D, 4), card(S, 3), card(H, 12)];
    for (const level of LEVELS) {
      expect(cpuPlay(view(0, hand), level, rng)).toBe(TWO_OF_CLUBS);
      // One club in hand, clubs led: it must follow with it.
      const v = view(1, [card(C, 7), card(H, 2), QUEEN_OF_SPADES], {
        trick: [card(C, 5)],
        leadSeat: 0,
        tricks: [{ leadSeat: 1, cards: [0, 1, 2, 3], winnerSeat: 0 }],
      });
      expect(cpuPlay(v, level, rng)).toBe(card(C, 7));
    }
  });

  it("leads a heart with nothing else, even before hearts are broken", () => {
    const rng = mulberry32(2);
    const hand = [card(H, 2), card(H, 7), card(H, 12)];
    const v = view(0, hand, { tricks: [{ leadSeat: 1, cards: [0, 1, 2, 3], winnerSeat: 0 }] });
    for (const level of LEVELS) expect(hand).toContain(cpuPlay(v, level, rng));
  });

  it("passes three different cards from its hand", () => {
    const rng = mulberry32(3);
    for (const level of LEVELS) {
      for (let i = 0; i < 50; i++) {
        const deck = shuffle(
          rng,
          Array.from({ length: 52 }, (_, c) => c),
        );
        const hand = deck.slice(0, 13).sort((a, b) => a - b);
        const p = cpuPass(view(0, hand, { passDir: "left" }), level, rng);
        expect(new Set(p).size).toBe(3);
        for (const c of p) expect(hand).toContain(c);
      }
    }
  });
});

describe("CPU determinism", () => {
  it("plays the same game from the same seed", () => {
    const a = playGame(["easy", "normal", "hard", "normal"], 100, mulberry32(7));
    const b = playGame(["easy", "normal", "hard", "normal"], 100, mulberry32(7));
    expect(a).toEqual(b);
  });
});

describe("CPU set pieces", () => {
  // Trick 1: seat 0 leads the two of clubs, seat 2 takes it with the jack.
  // Trick 2: seat 2 leads diamonds, seat 1 takes it with the king.
  const early: Trick[] = [
    { leadSeat: 0, cards: [TWO_OF_CLUBS, card(C, 4), card(C, 9), card(C, 5)], winnerSeat: 2 },
    { leadSeat: 2, cards: [card(D, 1), card(D, 7), card(D, 3), card(D, 11)], winnerSeat: 1 },
  ];

  it("normal and hard dump the queen of spades when void in the suit led", () => {
    const rng = mulberry32(4);
    // Seat 0, void in hearts, holding the queen; seat 1 leads a heart.
    const hand = [
      card(C, 6),
      card(C, 11),
      card(D, 2),
      card(S, 0),
      card(S, 1),
      QUEEN_OF_SPADES,
      card(D, 10),
      card(C, 3),
      card(D, 12),
      card(S, 4),
      card(C, 7),
    ];
    const v = view(0, hand, { tricks: early, trick: [card(H, 6)], leadSeat: 1, heartsBroken: true });
    for (const level of ["normal", "hard"] as CpuLevel[]) {
      for (let i = 0; i < 10; i++) expect(cpuPlay(v, level, rng)).toBe(QUEEN_OF_SPADES);
    }
  });

  it("normal and hard duck under a trick holding the queen when last to play", () => {
    const rng = mulberry32(5);
    // Seat 1 leads the nine of clubs, seat 2 (out of clubs) drops the queen, seat 3 plays the four.
    const hand = [
      card(C, 6),
      card(C, 11),
      card(D, 2),
      card(S, 0),
      card(S, 1),
      card(H, 0),
      card(H, 1),
      card(H, 6),
      card(H, 8),
      card(H, 11),
      card(H, 12),
    ];
    const v = view(0, hand, { tricks: early, trick: [card(C, 7), QUEEN_OF_SPADES, card(C, 2)], leadSeat: 1 });
    for (const level of ["normal", "hard"] as CpuLevel[]) {
      for (let i = 0; i < 10; i++) expect(cpuPlay(v, level, rng)).toBe(card(C, 6));
    }
  });

  it("normal and hard pass an unprotected queen of spades", () => {
    const rng = mulberry32(6);
    const hand = [
      0,
      1,
      2,
      3,
      4,
      card(D, 0),
      card(D, 1),
      card(D, 2),
      card(D, 3),
      card(H, 0),
      QUEEN_OF_SPADES,
      card(S, 11),
      card(S, 12),
    ];
    for (const level of ["normal", "hard"] as CpuLevel[]) {
      expect(cpuPass(view(0, hand, { passDir: "left" }), level, rng)).toContain(QUEEN_OF_SPADES);
    }
    // Easy passes its three highest cards.
    expect(cpuPass(view(0, hand, { passDir: "left" }), "easy", rng).sort((a, b) => a - b)).toEqual([
      QUEEN_OF_SPADES,
      card(S, 11),
      card(S, 12),
    ]);
  });

  // Seat 1 has taken every point: the queen in trick 2, two hearts in trick 3, four in trick 4.
  const moonTricks: Trick[] = [
    { leadSeat: 0, cards: [TWO_OF_CLUBS, card(C, 7), card(C, 3), card(C, 4)], winnerSeat: 1 },
    { leadSeat: 1, cards: [card(C, 12), QUEEN_OF_SPADES, card(C, 1), card(C, 5)], winnerSeat: 1 },
    { leadSeat: 1, cards: [card(D, 12), card(H, 0), card(H, 1), card(D, 2)], winnerSeat: 1 },
    { leadSeat: 1, cards: [card(H, 12), card(H, 2), card(H, 3), card(H, 9)], winnerSeat: 1 },
  ];
  const moonHand = [card(C, 8), card(C, 10), card(D, 3), card(D, 4), card(S, 0), card(S, 1), card(S, 2), card(H, 6), card(H, 8)];
  // Seat 1 leads the nine of hearts; six and seven follow. Seat 0 holds the eight and the ten.
  const moonView = view(0, moonHand, {
    tricks: moonTricks,
    trick: [card(H, 7), card(H, 4), card(H, 5)],
    leadSeat: 1,
    heartsBroken: true,
    handPoints: [0, 19, 0, 0],
  });

  it("hard sees a moon coming; nobody does once two seats have points", () => {
    const m = moonChance(moonView);
    expect(m.seat).toBe(1);
    expect(m.p).toBeGreaterThan(0.2);
    expect(moonThreat(moonView)).toBe(1);
    expect(moonThreat({ ...moonView, handPoints: [1, 18, 0, 0] })).toBe(-1);
    expect(moonThreat({ ...moonView, seat: 1 })).toBe(-1);
  });

  it("hard takes a cheap heart to stop a moon; normal ducks", () => {
    const rng = mulberry32(8);
    for (let i = 0; i < 10; i++) {
      expect(cpuPlay(moonView, "hard", rng)).toBe(card(H, 8));
      expect(cpuPlay(moonView, "normal", rng)).toBe(card(H, 6));
    }
  });

  it("hard keeps its points off the shooter's trick when void", () => {
    const rng = mulberry32(9);
    // Seat 1 is winning a club trick, last to play; seat 0 is out of clubs with hearts and spades to throw.
    const hand = [card(D, 3), card(D, 9), card(S, 0), card(S, 1), card(S, 2), card(H, 6), card(H, 8), card(S, 11), card(S, 12)];
    const v = view(0, hand, {
      tricks: moonTricks,
      trick: [card(C, 11), card(D, 5), card(C, 9)],
      leadSeat: 1,
      heartsBroken: true,
      handPoints: [0, 19, 0, 0],
    });
    for (let i = 0; i < 10; i++) {
      const c = cpuPlay(v, "hard", rng);
      expect(c < card(H, 0) && c !== QUEEN_OF_SPADES).toBe(true);
    }
  });

  it("works out voids and the cards it passed", () => {
    const v = view(0, [card(C, 8)], {
      passDir: "left",
      passed: [card(S, 12), card(H, 12), card(D, 5)],
      tricks: [{ leadSeat: 0, cards: [TWO_OF_CLUBS, card(C, 4), card(H, 0), card(C, 5)], winnerSeat: 3 }],
    });
    const k = knowledge(v, true);
    expect(k.voids[2][C]).toBe(true);
    expect(k.voids[1][C]).toBe(false);
    // It passed the ace of spades left, to seat 1.
    expect(holds(k, 1, card(S, 12))).toBe(1);
    expect(holds(k, 2, card(S, 12))).toBe(0);
    // Seat 2 is out of clubs, so the clubs left are with seats 1 and 3.
    expect(holds(k, 2, card(C, 10))).toBe(0);
    expect(holds(k, 1, card(C, 10)) + holds(k, 3, card(C, 10))).toBeCloseTo(1);
    // Without the passes (Normal), nothing is known about the ace.
    expect(holds(knowledge(v, false), 1, card(S, 12))).toBeLessThan(1);
    // Hard's legal-move list for this seat is never empty.
    expect(legalPlays({ hand: v.hand, trick: [], firstTrick: false, heartsBroken: false })).toEqual([card(C, 8)]);
  });
});

describe("CPU strength", () => {
  // Seats rotate each game and each block of four games replays the same deals, one per seat.
  // Measured margins are in the game's CLAUDE.md; these bounds sit well inside them.
  const T = 100;
  const N = 400;

  it("a lone hard beats three normals", () => {
    const s = tableStats(["hard", "normal", "normal", "normal"], N, T, 1000);
    expect(s.byLevel.hard!.winShare).toBeGreaterThan(0.29);
    expect(s.byLevel.normal!.pointsPerHand - s.byLevel.hard!.pointsPerHand).toBeGreaterThan(0.5);
  });

  it("a lone normal beats three easies", () => {
    const s = tableStats(["normal", "easy", "easy", "easy"], N, T, 1001);
    expect(s.byLevel.normal!.winShare).toBeGreaterThan(0.4);
    expect(s.byLevel.easy!.pointsPerHand - s.byLevel.normal!.pointsPerHand).toBeGreaterThan(1.2);
  });

  it("a lone easy loses to three normals", () => {
    const s = tableStats(["easy", "normal", "normal", "normal"], N, T, 1003);
    expect(s.byLevel.easy!.winShare).toBeLessThan(0.15);
    expect(s.byLevel.easy!.pointsPerHand - s.byLevel.normal!.pointsPerHand).toBeGreaterThan(1.5);
  });

  it("a lone normal loses to three hards", () => {
    const s = tableStats(["normal", "hard", "hard", "hard"], N, T, 1004);
    expect(s.byLevel.normal!.winShare).toBeLessThan(0.21);
    expect(s.byLevel.normal!.pointsPerHand - s.byLevel.hard!.pointsPerHand).toBeGreaterThan(0.5);
  });

  it("a lone hard crushes three easies (short games)", () => {
    const s = tableStats(["hard", "easy", "easy", "easy"], 200, 50, 1002);
    expect(s.byLevel.hard!.winShare).toBeGreaterThan(0.38);
    expect(s.byLevel.easy!.pointsPerHand - s.byLevel.hard!.pointsPerHand).toBeGreaterThan(2);
  });

  it("no seat is favoured", () => {
    const share = seatBalance("normal", 400, 50, 77);
    for (const w of share) expect(Math.abs(w - 0.25)).toBeLessThan(0.06);
  });
});
