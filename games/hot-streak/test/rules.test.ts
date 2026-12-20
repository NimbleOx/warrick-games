import { describe, expect, it } from "vitest";
import {
  bankError,
  bankingMove,
  bestPick,
  combosOf,
  counts,
  diceAfter,
  isBust,
  isStraight,
  isThreePairs,
  kindPoints,
  legalPicks,
  pickError,
  pickedDice,
  scorable,
  scoreOf,
  type TurnView,
} from "../src/shared/rules";

function view(roll: number[], opts: Partial<TurnView> = {}): TurnView {
  return { roll, points: 0, score: 0, others: [0], target: 5000, opening: 0, final: false, ...opts };
}

describe("scoring", () => {
  it("scores single 1s and 5s", () => {
    expect(scoreOf([1])).toBe(100);
    expect(scoreOf([5])).toBe(50);
    expect(scoreOf([1, 1])).toBe(200);
    expect(scoreOf([5, 5])).toBe(100);
    expect(scoreOf([1, 5])).toBe(150);
    expect(scoreOf([1, 1, 5, 5])).toBe(300);
  });

  it("scores three of a kind at 100 times the face, and three 1s at 1,000", () => {
    expect(scoreOf([1, 1, 1])).toBe(1000);
    expect(scoreOf([2, 2, 2])).toBe(200);
    expect(scoreOf([3, 3, 3])).toBe(300);
    expect(scoreOf([4, 4, 4])).toBe(400);
    expect(scoreOf([5, 5, 5])).toBe(500);
    expect(scoreOf([6, 6, 6])).toBe(600);
  });

  it("doubles for each die past three", () => {
    expect(scoreOf([4, 4, 4, 4])).toBe(800);
    expect(scoreOf([4, 4, 4, 4, 4])).toBe(1600);
    expect(scoreOf([4, 4, 4, 4, 4, 4])).toBe(3200);
    expect(scoreOf([1, 1, 1, 1])).toBe(2000);
    expect(scoreOf([1, 1, 1, 1, 1])).toBe(4000);
    expect(scoreOf([1, 1, 1, 1, 1, 1])).toBe(8000);
    expect(scoreOf([5, 5, 5, 5])).toBe(1000);
    expect(scoreOf([2, 2, 2, 2, 2, 2])).toBe(1600);
    expect(kindPoints(6, 2)).toBe(0);
    expect(kindPoints(6, 3)).toBe(600);
    expect(kindPoints(6, 6)).toBe(4800);
  });

  it("scores a 1 to 6 straight and three pairs at 1,500", () => {
    expect(scoreOf([3, 1, 6, 2, 5, 4])).toBe(1500);
    expect(combosOf([3, 1, 6, 2, 5, 4])).toEqual([{ name: "Straight", dice: [1, 2, 3, 4, 5, 6], points: 1500 }]);
    expect(scoreOf([2, 3, 2, 4, 3, 4])).toBe(1500);
    expect(combosOf([2, 2, 3, 3, 6, 6])![0].name).toBe("Three pairs");
    // Pairs of 1s and 5s are worth more as three pairs than as singles.
    expect(scoreOf([1, 1, 5, 5, 6, 6])).toBe(1500);
    expect(scoreOf([1, 1, 5, 5, 2, 2])).toBe(1500);
    expect(isStraight([1, 2, 3, 4, 5, 6])).toBe(true);
    expect(isStraight([1, 2, 3, 4, 5])).toBe(false);
    expect(isThreePairs([2, 2, 3, 3, 4, 4])).toBe(true);
    expect(isThreePairs([2, 2, 3, 3])).toBe(false);
  });

  it("counts four of a kind with a pair as three pairs, unless the dice score more as they are", () => {
    expect(scoreOf([3, 3, 3, 3, 6, 6])).toBe(1500);
    expect(scoreOf([2, 2, 2, 2, 4, 4])).toBe(1500);
    // Four 1s and two 5s: 2,000 + 100 beats 1,500.
    expect(scoreOf([1, 1, 1, 1, 5, 5])).toBe(2100);
    // Four 5s and two 1s: 1,000 + 200 is less than 1,500.
    expect(scoreOf([5, 5, 5, 5, 1, 1])).toBe(1500);
    // Six of a kind always scores as itself.
    expect(scoreOf([3, 3, 3, 3, 3, 3])).toBe(2400);
  });

  it("adds up mixed selections", () => {
    expect(scoreOf([2, 2, 2, 1])).toBe(300);
    expect(scoreOf([2, 2, 2, 5])).toBe(250);
    expect(scoreOf([6, 6, 6, 1, 5])).toBe(750);
    expect(scoreOf([3, 3, 3, 4, 4, 4])).toBe(700);
    expect(scoreOf([1, 1, 1, 5, 5, 5])).toBe(1500);
    expect(scoreOf([1, 1, 1, 1, 5])).toBe(2050);
    expect(combosOf([5, 1, 2, 2, 2])).toEqual([
      { name: "One 1", dice: [1], points: 100 },
      { name: "Three 2s", dice: [2, 2, 2], points: 200 },
      { name: "One 5", dice: [5], points: 50 },
    ]);
  });

  it("refuses a selection with a die that doesn't score", () => {
    expect(scoreOf([2])).toBe(0);
    expect(combosOf([2])).toBeNull();
    expect(scoreOf([3, 3])).toBe(0);
    expect(scoreOf([1, 2])).toBe(0);
    expect(scoreOf([2, 2, 2, 3])).toBe(0);
    expect(scoreOf([1, 1, 1, 6, 6])).toBe(0);
    expect(scoreOf([1, 2, 3, 4, 5])).toBe(0);
    expect(scoreOf([2, 2, 3, 3])).toBe(0);
    expect(combosOf([])).toBeNull();
    expect(combosOf([1, 1, 1, 1, 1, 1, 1])).toBeNull();
    expect(combosOf([0])).toBeNull();
    expect(combosOf([7])).toBeNull();
    expect(combosOf([1.5])).toBeNull();
  });

  it("counts faces", () => {
    expect(counts([1, 1, 6])).toEqual([0, 2, 0, 0, 0, 0, 1]);
  });
});

describe("selections", () => {
  const roll = [1, 2, 5, 2, 2, 6];

  it("reads a selection's dice by index", () => {
    expect(pickedDice(roll, [0, 2])).toEqual([1, 5]);
    expect(pickedDice(roll, [])).toEqual([]);
  });

  it("refuses bad input", () => {
    for (const bad of [[0, 0], [6], [-1], [0.5], ["0"], "0", 0, null, undefined, {}, [0, 1, 2, 3, 4, 5, 0]]) {
      expect(pickedDice(roll, bad)).toBeNull();
      expect(pickError(roll, bad)).toBe("Those aren't dice from this roll");
    }
  });

  it("allows only selections in which every die scores", () => {
    expect(pickError(roll, [0])).toBeNull();
    expect(pickError(roll, [1, 3, 4])).toBeNull();
    expect(pickError(roll, [0, 1, 2, 3, 4])).toBeNull();
    expect(pickError(roll, [])).toBe("Set aside at least one scoring die");
    expect(pickError(roll, [1])).toBe("Every die you set aside has to score");
    expect(pickError(roll, [1, 3])).toBe("Every die you set aside has to score");
    expect(pickError(roll, [0, 5])).toBe("Every die you set aside has to score");
    expect(pickError([3, 3, 4], [0, 1])).toBe("Every die you set aside has to score");
  });

  it("lists every different legal selection, most points first", () => {
    const picks = legalPicks(roll);
    const byFaces = picks.map((p) => [...p.dice].sort((a, b) => a - b).join(""));
    expect(new Set(byFaces).size).toBe(picks.length);
    expect(byFaces.sort()).toEqual(["1", "12225", "15", "1222", "222", "2225", "5"].sort());
    expect(picks.map((p) => p.points)).toEqual([350, 300, 250, 200, 150, 100, 50]);
    for (const p of picks) expect(pickError(roll, p.pick)).toBeNull();
  });

  it("finds the best selection, with the fewest dice between equals", () => {
    expect(bestPick(roll)!.points).toBe(350);
    expect(bestPick([2, 3, 4, 6, 6, 3])).toBeNull();
    // Three pairs or the 1s and 5s inside them: three pairs.
    expect(bestPick([1, 1, 5, 5, 3, 3])!.points).toBe(1500);
    // Four 5s and two 1s: three pairs (1,500) beats the 1,200 the dice make one by one.
    expect(bestPick([5, 1, 5, 1, 5, 5])!.points).toBe(1500);
  });

  it("marks the dice that can score", () => {
    expect(scorable(roll)).toEqual([true, true, true, true, true, false]);
    expect(scorable([2, 3, 4, 6, 6, 3])).toEqual([false, false, false, false, false, false]);
    expect(scorable([2, 2, 3, 3, 4, 4])).toEqual([true, true, true, true, true, true]);
    expect(scorable([6, 2, 3, 4, 5, 1])).toEqual([true, true, true, true, true, true]);
    expect(scorable([4, 4, 4, 2, 3])).toEqual([true, true, true, false, false]);
  });
});

describe("busts", () => {
  it("is a bust when nothing scores", () => {
    expect(isBust([2])).toBe(true);
    expect(isBust([3, 4])).toBe(true);
    expect(isBust([2, 2, 3, 3, 4, 6])).toBe(true);
    expect(isBust([2, 3, 4, 6, 6])).toBe(true);
  });

  it("isn't a bust with a 1, a 5, a set, a straight or three pairs", () => {
    expect(isBust([1])).toBe(false);
    expect(isBust([5, 2])).toBe(false);
    expect(isBust([3, 3, 3])).toBe(false);
    expect(isBust([6, 5, 4, 3, 2, 1])).toBe(false);
    // Three pairs without a 1 or a 5 still scores.
    expect(isBust([2, 2, 3, 3, 4, 4])).toBe(false);
    expect(isBust([6, 4, 6, 3, 4, 3])).toBe(false);
  });

  it("happens 1 time in 3 with one die and about 1 in 43 with six", () => {
    const bustRate = (n: number): number => {
      let busts = 0;
      let all = 0;
      const walk = (dice: number[]): void => {
        if (dice.length === n) {
          all++;
          if (isBust(dice)) busts++;
          return;
        }
        for (let f = 1; f <= 6; f++) walk([...dice, f]);
      };
      walk([]);
      return busts / all;
    };
    expect(bustRate(1)).toBeCloseTo(4 / 6, 12);
    expect(bustRate(2)).toBeCloseTo(16 / 36, 12);
    // Six dice: 4^6 with no 1 or 5, less the straights (none) and the sets and pairs among them.
    expect(bustRate(6)).toBeCloseTo(1080 / 46656, 12);
  });
});

describe("turns", () => {
  it("gives all six dice back when every die has scored", () => {
    expect(diceAfter(6, 1)).toBe(5);
    expect(diceAfter(3, 2)).toBe(1);
    expect(diceAfter(6, 6)).toBe(6);
    expect(diceAfter(2, 2)).toBe(6);
    expect(diceAfter(1, 1)).toBe(6);
  });

  it("banks any points without the opening minimum", () => {
    expect(bankError(0, 50, 0)).toBeNull();
    expect(bankError(1200, 50, 500)).toBeNull();
    expect(bankError(0, 0, 0)).toBe("Set aside some scoring dice first");
  });

  it("needs the opening minimum in one turn to get on the board", () => {
    expect(bankError(0, 450, 500)).toBe("You need 500 in one turn to get on the board");
    expect(bankError(0, 500, 500)).toBeNull();
    expect(bankError(0, 1500, 500)).toBeNull();
  });

  it("plays a turn out by taking the most points and banking", () => {
    expect(bankingMove(view([1, 2, 5, 2, 2, 6]))).toEqual({ pick: [0, 1, 2, 3, 4], then: "bank" });
    expect(bankingMove(view([4, 3, 5], { points: 300, score: 1000, opening: 500 }))).toEqual({ pick: [2], then: "bank" });
  });

  it("rolls on for a player under the opening minimum", () => {
    expect(bankingMove(view([4, 3, 5], { points: 300, opening: 500 }))).toEqual({ pick: [2], then: "roll" });
    expect(bankingMove(view([4, 3, 5], { points: 450, opening: 500 }))).toEqual({ pick: [2], then: "bank" });
  });

  it("can't play out a bust", () => {
    expect(() => bankingMove(view([2, 3, 4]))).toThrow();
  });
});
