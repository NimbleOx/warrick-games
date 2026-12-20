import { describe, expect, it } from "vitest";
import { LIFT, MIN_STEP, handLayout } from "../../src/client/layout";

/** The width a finger gets on each card: to the next card in its row, or the whole card for the last. */
function tapWidths(width: number, n: number): number[] {
  const lay = handLayout(width, n);
  return lay.slots.map((s, i) => {
    const next = lay.slots[i + 1];
    return next && next.row === s.row ? next.x - s.x : lay.cardW;
  });
}

describe("laying out a hand", () => {
  it("gives every card of 13 at least 44px on a 375px phone (355px for the hand)", () => {
    const lay = handLayout(355, 13);
    expect(lay.rows).toBe(2);
    expect(lay.slots).toHaveLength(13);
    expect(Math.min(...tapWidths(355, 13))).toBeGreaterThanOrEqual(44);
    // The upper row shows a strip at least as tall as it is wide enough to tap.
    expect(lay.rowStep).toBeGreaterThanOrEqual(MIN_STEP);
    // Every card fits across.
    for (const s of lay.slots) expect(s.x + lay.cardW).toBeLessThanOrEqual(355);
  });

  it("never gives a card less than the minimum, from small phones to wide screens, at any hand size", () => {
    for (const width of [300, 320, 340, 355, 375, 414, 500, 600, 700, 820, 1000]) {
      for (let n = 1; n <= 13; n++) {
        const lay = handLayout(width, n);
        expect(lay.slots).toHaveLength(n);
        expect(Math.min(...tapWidths(width, n))).toBeGreaterThanOrEqual(MIN_STEP);
        for (const s of lay.slots) {
          expect(s.x).toBeGreaterThanOrEqual(0);
          expect(s.x + lay.cardW).toBeLessThanOrEqual(Math.max(240, width) + 0.5);
          expect(s.y + lay.cardH).toBeLessThanOrEqual(lay.height);
        }
      }
    }
  });

  it("uses one row with big cards on a wide screen", () => {
    const lay = handLayout(760, 13);
    expect(lay.rows).toBe(1);
    expect(lay.cardW).toBe(92);
    expect(lay.slots.every((s) => s.y === LIFT)).toBe(true);
  });

  it("keeps the order left to right, top row first", () => {
    const lay = handLayout(355, 13);
    expect(lay.slots.filter((s) => s.row === 0)).toHaveLength(7);
    expect(lay.slots.filter((s) => s.row === 1)).toHaveLength(6);
    for (let i = 1; i < 7; i++) expect(lay.slots[i].x).toBeGreaterThan(lay.slots[i - 1].x);
  });

  it("takes smaller cards when asked (a short desktop window), still one row", () => {
    const lay = handLayout(860, 13, 80);
    expect(lay.cardW).toBe(80);
    expect(lay.rows).toBe(1);
    expect(lay.height).toBeLessThan(handLayout(860, 13).height);
  });

  it("an empty hand takes no room", () => {
    expect(handLayout(355, 0).height).toBe(0);
  });
});
