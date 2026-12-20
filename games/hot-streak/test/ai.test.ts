import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { mulberry32, randInt } from "@warrick/kit/shared/rng";
import { describe, expect, it } from "vitest";
import { EASY, NORMAL, chanceToMake, cpuMove, expectedTurn } from "../src/shared/ai";
import { bankError, isBust, pickError, pickedDice, scoreOf, type TurnView } from "../src/shared/rules";
import { playGame, playTurn, tableWins, winRate } from "./sim";

const LEVELS: CpuLevel[] = ["easy", "normal", "hard"];

function view(roll: number[], opts: Partial<TurnView> = {}): TurnView {
  return { roll, points: 0, score: 1000, others: [1000], target: 5000, opening: 0, final: false, ...opts };
}

/** The points a move sets aside. */
const kept = (v: TurnView, pick: number[]): number => scoreOf(pickedDice(v.roll, pick)!);

describe("the odds", () => {
  it("knows what a turn is worth and how likely a total is", () => {
    // Played for points, a turn from scratch banks about 590 on average; the opening minimum costs a little.
    expect(expectedTurn()).toBeGreaterThan(580);
    expect(expectedTurn()).toBeLessThan(600);
    expect(expectedTurn(500)).toBeLessThan(expectedTurn());
    // Any first throw of six dice scores 50 or more unless it busts (1,080 throws in 46,656).
    expect(chanceToMake(50)).toBeCloseTo(1 - 1080 / 46656, 12);
    expect(chanceToMake(500)).toBeGreaterThan(chanceToMake(1000));
    expect(chanceToMake(1000)).toBeGreaterThan(chanceToMake(3000));
  });
});

describe("CPU moves", () => {
  it("are always legal, at every level, in any position", () => {
    const rng = mulberry32(7);
    let checked = 0;
    while (checked < 3000) {
      const n = randInt(rng, 1, 6);
      const roll = Array.from({ length: n }, () => randInt(rng, 1, 6));
      if (isBust(roll)) continue;
      const target = rng() < 0.5 ? 5000 : 10000;
      const v: TurnView = {
        roll,
        points: rng() < 0.3 ? 0 : randInt(rng, 1, 40) * 50,
        score: rng() < 0.3 ? 0 : randInt(rng, 1, target / 50 - 1) * 50,
        others: Array.from({ length: randInt(rng, 1, 7) }, () => randInt(rng, 0, (target + 2000) / 50) * 50),
        target,
        opening: rng() < 0.5 ? 0 : 500,
        final: rng() < 0.25,
      };
      for (const level of LEVELS) {
        const m = cpuMove(v, level, rng);
        expect(pickError(v.roll, m.pick), JSON.stringify({ v, level, m })).toBeNull();
        if (m.then === "bank") expect(bankError(v.score, v.points + kept(v, m.pick), v.opening)).toBeNull();
        else expect(m.then).toBe("roll");
      }
      checked++;
    }
  });

  it("play whole games legally, at every level and with every option", () => {
    const rng = mulberry32(42);
    for (const target of [5000, 10000]) {
      for (const opening of [0, 500]) {
        for (let g = 0; g < 12; g++) {
          const seats = Array.from({ length: 2 + (g % 7) }, (_, i) => LEVELS[(i + g) % 3]);
          // playTurn throws on an illegal pick or bank, and playGame on a game that never ends.
          const r = playGame(seats, { target, opening }, rng);
          expect(r.scores[r.winner]).toBeGreaterThanOrEqual(target);
          expect(Math.max(...r.scores)).toBe(r.scores[r.winner]);
        }
      }
    }
  });
});

describe("how the levels play", () => {
  it(`easy is timid: it grabs every scoring die and banks at ${EASY.bankAt}`, () => {
    const rng = mulberry32(1);
    // A 1 and a 5 with four dice left: 150 banks.
    expect(cpuMove(view([1, 5, 2, 3, 3, 6]), "easy", rng)).toEqual({
      pick: [0, 1],
      then: "bank",
    });
    expect(cpuMove(view([5, 2, 3, 3, 4, 6]), "easy", rng)).toEqual({ pick: [0], then: "roll" });
    // Even six dice back after a hot streak don't tempt it.
    expect(cpuMove(view([1, 5], { points: 300 }), "easy", rng)).toEqual({ pick: [0, 1], then: "bank" });
  });

  it(`normal is bold: it won't bank under ${NORMAL.bankAt} however few dice are left, and always throws a hot streak`, () => {
    const rng = mulberry32(1);
    expect(cpuMove(view([5, 2, 3], { points: 300 }), "normal", rng)).toEqual({ pick: [0], then: "roll" });
    expect(cpuMove(view([1, 2, 3], { points: 300 }), "normal", rng)).toEqual({ pick: [0], then: "bank" });
    // A hot streak with 2,000 at risk: it throws all six again.
    expect(cpuMove(view([1, 5], { points: 2000 }), "normal", rng)).toEqual({ pick: [0, 1], then: "roll" });
  });

  it("hard keeps a lone 1 over a 1 and a 5, to throw five dice", () => {
    const rng = mulberry32(1);
    expect(cpuMove(view([1, 5, 2, 3, 3, 6]), "hard", rng)).toEqual({ pick: [0], then: "roll" });
    // Easy and normal take both.
    expect(cpuMove(view([1, 5, 2, 3, 3, 6]), "normal", rng).pick).toEqual([0, 1]);
  });

  it("hard banks small with few dice and rolls on with many", () => {
    const rng = mulberry32(1);
    expect(cpuMove(view([5, 2, 3], { points: 300 }), "hard", rng)).toEqual({ pick: [0], then: "bank" });
    expect(cpuMove(view([5, 2, 3, 4, 6, 6], { points: 300 }), "hard", rng)).toEqual({ pick: [0], then: "roll" });
    expect(cpuMove(view([1, 5], { points: 2000 }), "hard", rng)).toEqual({ pick: [0, 1], then: "roll" });
  });

  it("hard reads the game near the end", () => {
    const rng = mulberry32(1);
    // Reaching the target with 600 and two dice left: far ahead, it banks and starts the final round.
    expect(cpuMove(view([5, 2, 3], { score: 4500, points: 550, others: [1000] }), "hard", rng).then).toBe("bank");
    // With the other player 100 short, 5,100 is too easy to beat: it plays for a bigger lead.
    expect(cpuMove(view([5, 2, 3], { score: 4500, points: 550, others: [4900] }), "hard", rng).then).toBe("roll");
    // Far behind someone about to finish, 600 with three dice left isn't enough: it rolls on, where
    // it would bank earlier in the game.
    expect(cpuMove(view([5, 2, 3, 4], { score: 2000, points: 550, others: [4800] }), "hard", rng).then).toBe("roll");
    expect(cpuMove(view([5, 2, 3, 4], { score: 2000, points: 550, others: [2000] }), "hard", rng).then).toBe("bank");
  });

  it("every level rolls on under the opening minimum", () => {
    const rng = mulberry32(1);
    for (const level of LEVELS) {
      expect(cpuMove(view([5, 2, 3], { points: 400, score: 0, opening: 500 }), level, rng).then).toBe("roll");
      expect(cpuMove(view([5, 2, 3], { points: 450, score: 0, opening: 500 }), level, rng)).toEqual({
        pick: [0],
        then: "bank",
      });
    }
  });

  it("differ in risk: easy busts least and normal most", () => {
    const rng = mulberry32(5);
    const bustRate = (level: CpuLevel): number => {
      let busts = 0;
      for (let i = 0; i < 2000; i++) {
        if (playTurn(0, level, [1000, 1000], { target: 1e9, opening: 0 }, false, rng).bust) busts++;
      }
      return busts / 2000;
    };
    const easy = bustRate("easy");
    const normal = bustRate("normal");
    const hard = bustRate("hard");
    expect(easy).toBeLessThan(0.1);
    expect(hard).toBeGreaterThan(easy + 0.08);
    expect(normal).toBeGreaterThan(hard + 0.08);
  });
});

describe("the final round", () => {
  const behind = { final: true, score: 3000, others: [5200, 4000] };

  it("every level rolls on while banking would still lose, however much is at risk", () => {
    const rng = mulberry32(2);
    for (const level of LEVELS) {
      // 3,000 + 2,000 + 50 is 5,050: short of 5,200.
      expect(cpuMove(view([5, 2, 3], { ...behind, points: 2000 }), level, rng).then).toBe("roll");
      // Equal isn't enough: the leader got there first.
      expect(cpuMove(view([5, 2, 3], { ...behind, points: 2150 }), level, rng).then).toBe("roll");
    }
  });

  it("every level banks as soon as it's ahead", () => {
    const rng = mulberry32(2);
    for (const level of LEVELS) {
      expect(cpuMove(view([5, 2, 3], { ...behind, points: 2200 }), level, rng)).toEqual({ pick: [0], then: "bank" });
      expect(cpuMove(view([1, 5, 2, 3, 3, 6], { ...behind, points: 2150 }), level, rng).then).toBe("bank");
    }
  });

  it("hard picks its dice for the best chance of getting there", () => {
    const rng = mulberry32(2);
    // Needing 2,250 from scratch, a lone 1 leaves five dice, a far better chance than four.
    expect(cpuMove(view([1, 5, 2, 3, 3, 6], { ...behind, points: 0 }), "hard", rng)).toEqual({
      pick: [0],
      then: "roll",
    });
  });
});

describe("strength", () => {
  // Pinned seeds: Farkle is a lucky game, so a few hundred games only show the order with
  // margin on a fixed sequence of throws. The README has the rates over thousands of games.
  it("is ordered easy < normal < hard heads-up, at both targets and both opening settings", { timeout: 20000 }, () => {
    for (const target of [5000, 10000]) {
      for (const opening of [0, 500]) {
        const o = { target, opening };
        expect(winRate("normal", "easy", 300, o, 11), `normal v easy ${target}/${opening}`).toBeGreaterThan(0.55);
        expect(winRate("hard", "normal", 300, o, 12), `hard v normal ${target}/${opening}`).toBeGreaterThan(0.55);
      }
    }
  });

  it("is ordered easy < normal < hard at a table of four", { timeout: 20000 }, () => {
    for (const target of [5000, 10000]) {
      for (const opening of [0, 500]) {
        const t = tableWins(["easy", "normal", "hard", "normal"], 300, { target, opening }, 13);
        const per = { easy: t.easy ?? 0, normal: (t.normal ?? 0) / 2, hard: t.hard ?? 0 };
        expect(per.normal, `normal v easy ${target}/${opening}`).toBeGreaterThan(per.easy);
        expect(per.hard, `hard v normal ${target}/${opening}`).toBeGreaterThan(per.normal);
      }
    }
  });
});
