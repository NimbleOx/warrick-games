import { describe, expect, it } from "vitest";
import { placeRound } from "../src/shared/protocol";

const row = (id: string, length: number, best = length) => ({ id, length, best });
const places = (r: ReturnType<typeof placeRound>) => r.rows.map((x) => [x.id, x.place, x.points]);

describe("placing a round", () => {
  it("puts the longest first, worth n minus the place, and one more for a sole first: 4, 2, 1, 0 for four", () => {
    const r = placeRound(2, [row("a", 3), row("b", 9), row("c", 5), row("d", 7)]);
    expect(r.round).toBe(2);
    expect(places(r)).toEqual([
      ["b", 1, 4],
      ["d", 2, 2],
      ["c", 3, 1],
      ["a", 4, 0],
    ]);
    expect(r.rows[0]).toEqual({ id: "b", length: 9, best: 9, place: 1, points: 4 });
  });

  it("breaks a tie on length by the longest it was during the round", () => {
    const r = placeRound(1, [row("a", 6, 8), row("b", 6, 12), row("c", 2, 20)]);
    expect(places(r)).toEqual([
      ["b", 1, 3],
      ["a", 2, 1],
      ["c", 3, 0],
    ]);
  });

  it("shares a place level on both, and gives no bonus for a shared first", () => {
    const r = placeRound(1, [row("a", 5), row("b", 5), row("c", 3)]);
    expect(places(r)).toEqual([
      ["a", 1, 2],
      ["b", 1, 2],
      ["c", 3, 0],
    ]);
  });

  it("shares a place lower down, and the next place skips past it", () => {
    const r = placeRound(1, [row("a", 1), row("b", 4), row("c", 9), row("d", 4)]);
    expect(places(r)).toEqual([
      ["c", 1, 4],
      ["b", 2, 2],
      ["d", 2, 2],
      ["a", 4, 0],
    ]);
  });

  it("counts a snake that's down as 0 long, placed by its best", () => {
    const r = placeRound(1, [row("a", 0, 10), row("b", 0, 4), row("c", 3, 4)]);
    expect(places(r)).toEqual([
      ["c", 1, 3],
      ["a", 2, 1],
      ["b", 3, 0],
    ]);
  });

  it("handles everyone level, a pair, one snake and none", () => {
    expect(places(placeRound(1, [row("a", 4), row("b", 4), row("c", 4)]))).toEqual([
      ["a", 1, 2],
      ["b", 1, 2],
      ["c", 1, 2],
    ]);
    expect(places(placeRound(1, [row("a", 4), row("b", 6)]))).toEqual([
      ["b", 1, 2],
      ["a", 2, 0],
    ]);
    expect(places(placeRound(1, [row("a", 4)]))).toEqual([["a", 1, 0]]);
    expect(placeRound(1, []).rows).toEqual([]);
  });

  it("leaves its input alone", () => {
    const input = [row("a", 1), row("b", 2)];
    placeRound(1, input);
    expect(input.map((r) => r.id)).toEqual(["a", "b"]);
  });
});
