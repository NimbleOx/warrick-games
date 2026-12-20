import { describe, expect, it } from "vitest";
import { cleanPick, summarize, tapDie } from "../../src/client/select";
import { comboLine, heatLevel, num, rollLabel } from "../../src/client/text";
import { pickError } from "../../src/shared/rules";

/** Tap the dice at these indices in turn, from nothing selected. */
function taps(roll: number[], ...is: number[]): number[] {
  return is.reduce<number[]>((sel, i) => tapDie(roll, sel, i), []);
}

describe("tapping dice", () => {
  it("toggles a 1 or a 5 on its own", () => {
    const roll = [1, 3, 5, 2, 6, 4];
    expect(taps(roll, 0)).toEqual([0]);
    expect(taps(roll, 0, 2)).toEqual([0, 2]);
    expect(taps(roll, 0, 2, 0)).toEqual([2]);
  });

  it("ignores dice that can't score", () => {
    const roll = [1, 3, 3, 2, 6, 4];
    expect(taps(roll, 1)).toEqual([]);
    expect(taps(roll, 0, 4)).toEqual([0]);
  });

  it("selects three of a face that only scores as a set", () => {
    const roll = [4, 2, 4, 1, 4, 6];
    expect(taps(roll, 2)).toEqual([0, 2, 4]);
    expect(summarize(roll, taps(roll, 2, 3)).points).toBe(500);
  });

  it("adds a fourth of a set one at a time, and drops the set when it falls short of three", () => {
    const roll = [2, 2, 2, 2, 5, 3];
    const three = taps(roll, 3);
    expect(three).toEqual([0, 1, 3]);
    const four = tapDie(roll, three, 2);
    expect(four).toEqual([0, 1, 2, 3]);
    expect(summarize(roll, four).points).toBe(400);
    // Four back to three is still a set.
    expect(tapDie(roll, four, 0)).toEqual([1, 2, 3]);
    // Three of a kind, tap one: the whole set goes, other picks stay.
    expect(tapDie(roll, [0, 1, 3, 4], 1)).toEqual([4]);
  });

  it("selects all six for a straight's dice that only score together", () => {
    const roll = [6, 2, 5, 1, 3, 4];
    expect(taps(roll, 1)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(summarize(roll, taps(roll, 1)).points).toBe(1500);
    // A 1 or a 5 still goes on its own.
    expect(taps(roll, 3)).toEqual([3]);
    // Tapping any die of the whole straight puts it all back.
    expect(taps(roll, 1, 4)).toEqual([]);
  });

  it("selects all six for three pairs, including four of a kind and a pair", () => {
    expect(taps([2, 3, 6, 2, 6, 3], 0)).toEqual([0, 1, 2, 3, 4, 5]);
    const roll = [2, 2, 3, 2, 3, 2];
    // A 3 only scores in the three pairs.
    expect(taps(roll, 2)).toEqual([0, 1, 2, 3, 4, 5]);
    // A 2 makes a set of three first.
    expect(taps(roll, 0)).toEqual([0, 1, 3]);
  });

  it("keeps every result legal", () => {
    const rolls = [[1, 1, 5, 2, 2, 2], [3, 3, 3, 3, 3, 1], [6, 6, 6, 5, 5, 5], [1, 2, 3, 4, 5, 6], [4, 4, 1], [2, 2, 2], [5]];
    for (const roll of rolls) {
      // Every sequence of up to three taps.
      const seqs: number[][] = [[]];
      for (let depth = 0; depth < 3; depth++)
        for (const s of [...seqs]) for (let i = 0; i < roll.length; i++) seqs.push([...s, i]);
      for (const seq of seqs) {
        const sel = taps(roll, ...seq);
        if (sel.length) expect(pickError(roll, sel), `${roll} after ${seq}`).toBeNull();
      }
    }
  });
});

describe("what a selection is worth", () => {
  it("breaks it down", () => {
    const roll = [4, 4, 1, 4, 2, 3];
    const sum = summarize(roll, [0, 1, 2, 3]);
    expect(sum.error).toBeNull();
    expect(comboLine(sum.combos!)).toBe("One 1 100 + Three 4s 400 = 500");
    expect(comboLine(summarize(roll, [2]).combos!)).toBe("One 1 100");
  });

  it("says why it can't be set aside", () => {
    const roll = [4, 4, 1, 4, 2, 3];
    expect(summarize(roll, []).error).toBe("Pick at least one scoring die");
    expect(summarize(roll, [2, 4]).error).toBe("Every die you set aside has to score");
    expect(summarize(roll, [2, 4]).points).toBe(0);
  });

  it("cleans a selection from the server", () => {
    expect(cleanPick([1, 2, 3], [2, 0, 0, 7, -1])).toEqual([0, 2]);
    expect(cleanPick([1, 2, 3], undefined)).toEqual([]);
  });
});

describe("table words", () => {
  it("labels the roll button", () => {
    expect(rollLabel(3, false)).toBe("Roll 3 dice");
    expect(rollLabel(1, false)).toBe("Roll 1 die");
    expect(rollLabel(6, true)).toBe("Roll all 6");
  });

  it("formats numbers and heat", () => {
    expect(num(5250)).toBe("5,250");
    expect([0, 50, 400, 1000, 2000, 3500].map(heatLevel)).toEqual([0, 1, 2, 3, 4, 5]);
  });
});
