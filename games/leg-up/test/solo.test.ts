import { describe, expect, it } from "vitest";
import { IN_GRAB, IN_JUMP, IN_LEFT, IN_RIGHT, IN_UP } from "../src/shared/constants";
import { SOLO_START, plays, soloBits, swap, toggleBoth, type SoloLast, type SoloMode } from "../src/shared/solo";

/** Feeds the player's (mode, bits) tick by tick through `soloBits` and gives the two characters' bits on each. */
function run(steps: [SoloMode, number][], from: SoloLast = SOLO_START): [number, number][] {
  let s = from;
  return steps.map(([mode, bits]) => {
    s = soloBits(mode, bits, s);
    return s.bits;
  });
}

describe("solo", () => {
  it("the one being played gets the player's bits, the other nothing", () => {
    expect(run([["first", IN_RIGHT | IN_JUMP]])).toEqual([[IN_RIGHT | IN_JUMP, 0]]);
    expect(run([["second", IN_LEFT]])).toEqual([[0, IN_LEFT]]);
  });

  it("in both, each gets the player's bits", () => {
    expect(run([["both", IN_RIGHT | IN_JUMP]])).toEqual([[IN_RIGHT | IN_JUMP, IN_RIGHT | IN_JUMP]]);
  });

  it("the one left standing keeps its grab and nothing else", () => {
    const out = run([
      ["first", IN_RIGHT | IN_GRAB],
      ["second", IN_RIGHT | IN_GRAB],
      ["second", IN_LEFT],
      ["second", 0],
    ]);
    expect(out.map((b) => b[0])).toEqual([IN_RIGHT | IN_GRAB, IN_GRAB, IN_GRAB, IN_GRAB]);
  });

  it("a character left without grab gets nothing at all", () => {
    const out = run([
      ["first", IN_RIGHT | IN_UP],
      ["second", IN_RIGHT],
    ]);
    expect(out[1][0]).toBe(0);
  });

  it("swapping to one that holds, with the key up, keeps its grab until the player presses and releases grab", () => {
    const out = run([
      ["first", IN_GRAB], // the first takes hold
      ["second", 0], // swap: the first keeps holding
      ["second", IN_RIGHT],
      ["first", 0], // swap back, key up: still holding, not dropped for a tick
      ["first", IN_RIGHT], // runs, still holding
      ["first", IN_GRAB], // the key takes over
      ["first", IN_GRAB | IN_UP],
      ["first", IN_UP], // released: lets go (with up: a throw)
    ]);
    expect(out.map((b) => b[0] & IN_GRAB)).toEqual([IN_GRAB, IN_GRAB, IN_GRAB, IN_GRAB, IN_GRAB, IN_GRAB, IN_GRAB, 0]);
    expect(out[4][0]).toBe(IN_RIGHT | IN_GRAB);
    expect(out[7][0]).toBe(IN_UP);
  });

  it("swapping to one that holds, with the key still down from the other, doesn't let go when the key comes up", () => {
    const out = run([
      ["second", IN_GRAB], // the second takes hold
      ["first", IN_GRAB], // swap with the key down: the second keeps holding
      ["first", IN_GRAB],
      ["second", IN_GRAB], // swap back with the key still down
      ["second", 0], // key up: the second still holds
      ["second", IN_GRAB], // pressed: the key has it
      ["second", 0], // released: lets go
    ]);
    expect(out.map((b) => b[1] & IN_GRAB)).toEqual([IN_GRAB, IN_GRAB, IN_GRAB, IN_GRAB, IN_GRAB, IN_GRAB, 0]);
    // The first, taken up with the key held over from the second, never grabbed.
    expect(out[1][0] | out[2][0]).toBe(0);
  });

  it("swapping to one that holds nothing, with the key down, doesn't grab until the key is pressed again", () => {
    const out = run([
      ["first", IN_GRAB],
      ["second", IN_GRAB | IN_RIGHT],
      ["second", IN_GRAB | IN_RIGHT],
      ["second", IN_RIGHT],
      ["second", IN_RIGHT | IN_GRAB],
    ]);
    expect(out.map((b) => b[1])).toEqual([0, IN_RIGHT, IN_RIGHT, IN_RIGHT, IN_RIGHT | IN_GRAB]);
    // And the first kept its grab throughout.
    expect(out.every((b) => b[0] & IN_GRAB)).toBe(true);
  });

  it("bringing a holder into both keeps its grab; a press hands both to the key", () => {
    const out = run([
      ["second", IN_GRAB], // the second holds something
      ["first", 0],
      ["both", IN_RIGHT], // both run; the second still holds, the first doesn't grab
      ["both", IN_RIGHT | IN_GRAB], // a press: both follow the key
      ["both", IN_RIGHT], // released: both let go
    ]);
    expect(out[2]).toEqual([IN_RIGHT, IN_RIGHT | IN_GRAB]);
    expect(out[3]).toEqual([IN_RIGHT | IN_GRAB, IN_RIGHT | IN_GRAB]);
    expect(out[4]).toEqual([IN_RIGHT, IN_RIGHT]);
  });

  it("is pure: the same arguments give the same answer, and last isn't changed", () => {
    const last: SoloLast = { mode: "first", key: IN_GRAB, bits: [IN_GRAB, IN_GRAB], latch: [false, true] };
    const copy = JSON.parse(JSON.stringify(last));
    expect(soloBits("second", IN_RIGHT, last)).toEqual(soloBits("second", IN_RIGHT, last));
    expect(last).toEqual(copy);
  });

  it("swap and both go where they say", () => {
    expect(swap("first")).toBe("second");
    expect(swap("second")).toBe("first");
    expect(swap("both", "first")).toBe("second");
    expect(swap("both", "second")).toBe("first");
    expect(toggleBoth("first")).toBe("both");
    expect(toggleBoth("second")).toBe("both");
    expect(toggleBoth("both", "second")).toBe("second");
    expect(toggleBoth("both", "first")).toBe("first");
    expect([plays("first", 0), plays("first", 1), plays("second", 1), plays("both", 0), plays("both", 1)]).toEqual([
      true,
      false,
      true,
      true,
      true,
    ]);
  });
});
