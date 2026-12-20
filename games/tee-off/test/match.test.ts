// The match's arithmetic: which holes a match plays, the standings, and what a score is called.
import { describe, expect, it } from "vitest";
import { formatToPar, pickHoles, scoreName, standings } from "../src/shared/match";
import type { HoleScore, PlayerState } from "../src/shared/protocol";

describe("pickHoles", () => {
  it("plays the whole course in order", () => {
    expect(pickHoles(9, 9, 123)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("picks one hole from each third, rising, the same for the same seed", () => {
    const seen = [new Set<number>(), new Set<number>(), new Set<number>()];
    for (let seed = 1; seed <= 300; seed++) {
      const holes = pickHoles(3, 9, seed);
      expect(holes).toHaveLength(3);
      holes.forEach((h, i) => {
        expect(h).toBeGreaterThanOrEqual(i * 3);
        expect(h).toBeLessThan(i * 3 + 3);
        seen[i].add(h);
      });
      expect(pickHoles(3, 9, seed)).toEqual(holes);
    }
    // Every hole of each third comes up.
    for (const s of seen) expect(s.size).toBe(3);
  });

  it("copes with a course of holes that doesn't divide evenly", () => {
    const holes = pickHoles(3, 7, 5);
    expect(holes).toHaveLength(3);
    for (let i = 1; i < holes.length; i++) expect(holes[i]).toBeGreaterThan(holes[i - 1]);
    expect(holes.every((h) => h >= 0 && h < 7)).toBe(true);
  });
});

const golfer = (id: string, slot: number, extra: Partial<PlayerState> = {}): PlayerState => ({
  id,
  name: id.toUpperCase(),
  color: "#fff",
  cpu: null,
  connected: true,
  spectator: false,
  slot,
  wins: 0,
  auto: false,
  ...extra,
});
const holed = (score: number, ticks: number): HoleScore => ({ score, strokes: score, why: "holed", ticks });

describe("standings", () => {
  const pars = [2, 3, 3];

  it("puts fewest strokes first, with totals and score to par", () => {
    const rows = standings(
      [golfer("a", 0), golfer("b", 1)],
      { a: [holed(3, 600), holed(4, 600)], b: [holed(2, 900), holed(3, 900)] },
      pars,
    );
    expect(rows.map((r) => r.id)).toEqual(["b", "a"]);
    expect(rows[0]).toMatchObject({ total: 5, toPar: 0, ticks: 1800, place: 1 });
    expect(rows[1]).toMatchObject({ total: 7, toPar: 2, ticks: 1200, place: 2 });
  });

  it("splits equal strokes by time", () => {
    const rows = standings([golfer("a", 0), golfer("b", 1)], { a: [holed(3, 700)], b: [holed(3, 650)] }, pars);
    expect(rows.map((r) => [r.id, r.place])).toEqual([
      ["b", 1],
      ["a", 2],
    ]);
  });

  it("shares a place when strokes and time are equal, in seat order", () => {
    const rows = standings(
      [golfer("c", 2), golfer("a", 0), golfer("b", 1)],
      { a: [holed(4, 600)], b: [holed(3, 600)], c: [holed(4, 600)] },
      pars,
    );
    expect(rows.map((r) => [r.id, r.place])).toEqual([
      ["b", 1],
      ["a", 2],
      ["c", 2],
    ]);
  });

  it("leaves out watchers, and gives an empty card a zero row", () => {
    const rows = standings([golfer("a", 0), golfer("w", -1, { spectator: true }), golfer("b", 1)], { a: [holed(2, 60)] }, pars);
    expect(rows.map((r) => r.id)).toEqual(["b", "a"]);
    expect(rows[0]).toMatchObject({ total: 0, toPar: 0, holes: [] });
  });
});

describe("formatToPar and scoreName", () => {
  it("writes a score against par as a card does", () => {
    expect(formatToPar(0)).toBe("E");
    expect(formatToPar(2)).toBe("+2");
    expect(formatToPar(-1)).toBe("−1");
  });

  it("names holed scores", () => {
    expect(scoreName(1, 3)).toBe("Hole in one");
    expect(scoreName(1, 1)).toBe("Hole in one");
    expect(scoreName(2, 5)).toBe("Albatross");
    expect(scoreName(2, 4)).toBe("Eagle");
    expect(scoreName(2, 3)).toBe("Birdie");
    expect(scoreName(3, 3)).toBe("Par");
    expect(scoreName(4, 3)).toBe("Bogey");
    expect(scoreName(5, 3)).toBe("Double bogey");
    expect(scoreName(7, 3)).toBe("4 over");
  });
});
