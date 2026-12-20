import { mulberry32, type Rng } from "@warrick/kit/shared/rng";
import { describe, expect, it } from "vitest";
import { START_LEN } from "../src/shared/constants";
import { LAYOUTS, RING_INSET, arenaSize, layoutWalls, startSpots } from "../src/shared/layouts";
import { DX, DY, Sim, opposite, type Dir } from "../src/shared/sim";

const FIELDS = [2, 3, 4, 5, 6, 7, 8];
const SIZES = [...new Set(FIELDS.map((n) => JSON.stringify(arenaSize(n))))].map((s) => JSON.parse(s) as { w: number; h: number });

/** A spread of rngs: seeded, and the two ends of the range. */
function rngs(): Rng[] {
  const out: Rng[] = [() => 0, () => 0.999999];
  for (let seed = 1; seed <= 150; seed++) out.push(mulberry32(seed));
  return out;
}

/** The way round the ring a snake on it heads: clockwise, with y down. */
function clockwise(x: number, y: number, w: number, h: number): Dir | null {
  const m = RING_INSET;
  const [l, r, t, b] = [m, w - 1 - m, m, h - 1 - m];
  if (y === t && x >= l && x < r) return 1;
  if (x === r && y >= t && y < b) return 2;
  if (y === b && x > l && x <= r) return 3;
  if (x === l && y > t && y <= b) return 0;
  return null;
}

/** A start's head and the START_LEN - 1 cells behind it, as the sim lays them. */
function bodyOf(s: { x: number; y: number; dir: Dir }): [number, number][] {
  const back = opposite(s.dir);
  const out: [number, number][] = [];
  for (let k = 0; k < START_LEN; k++) out.push([s.x + DX[back] * k, s.y + DY[back] * k]);
  return out;
}

describe("arena sizes", () => {
  it("grow with the field", () => {
    expect(FIELDS.map((n) => arenaSize(n))).toEqual([
      { w: 28, h: 20 },
      { w: 28, h: 20 },
      { w: 36, h: 24 },
      { w: 36, h: 24 },
      { w: 44, h: 28 },
      { w: 44, h: 28 },
      { w: 44, h: 28 },
    ]);
  });
});

describe("layouts", () => {
  it("has hedges in every layout but the open one", () => {
    expect(LAYOUTS[0].cells(28, 20)).toEqual([]);
    for (let l = 1; l < LAYOUTS.length; l++)
      for (const { w, h } of SIZES) expect(LAYOUTS[l].cells(w, h).length).toBeGreaterThan(0);
    expect(new Set(LAYOUTS.map((l) => l.name)).size).toBe(LAYOUTS.length);
  });

  it.each(LAYOUTS.map((l, i) => [l.name, i] as const))(
    "%s: inside the grid, whole cells, no repeats, the same turned half way round, and clear of the start ring",
    (_, l) => {
      for (const { w, h } of SIZES) {
        const cells = LAYOUTS[l].cells(w, h);
        const set = new Set(cells.map(([x, y]) => `${x},${y}`));
        expect(set.size).toBe(cells.length);
        for (const [x, y] of cells) {
          expect(Number.isInteger(x) && Number.isInteger(y)).toBe(true);
          // Strictly inside the ring, so the ring and everything outside it is open.
          expect(x).toBeGreaterThan(RING_INSET);
          expect(x).toBeLessThan(w - 1 - RING_INSET);
          expect(y).toBeGreaterThan(RING_INSET);
          expect(y).toBeLessThan(h - 1 - RING_INSET);
          expect(set.has(`${w - 1 - x},${h - 1 - y}`)).toBe(true);
        }
      }
    },
  );

  it("flattens a layout's cells for the sim, and wraps the layout number", () => {
    const { w, h } = SIZES[1];
    expect(layoutWalls(1, w, h)).toEqual(LAYOUTS[1].cells(w, h).flat());
    expect(layoutWalls(1 + LAYOUTS.length, w, h)).toEqual(layoutWalls(1, w, h));
  });
});

describe("start spots", () => {
  it("puts n snakes on the ring, heading clockwise, with their bodies fitting behind and apart", () => {
    for (const n of FIELDS) {
      const { w, h } = arenaSize(n);
      for (const rng of rngs()) {
        const spots = startSpots(n, w, h, rng);
        expect(spots).toHaveLength(n);
        const taken = new Set<string>();
        for (const s of spots) {
          expect(clockwise(s.x, s.y, w, h)).toBe(s.dir);
          for (const [x, y] of bodyOf(s)) {
            expect(x >= 0 && y >= 0 && x < w && y < h).toBe(true);
            const key = `${x},${y}`;
            expect(taken.has(key)).toBe(false);
            taken.add(key);
          }
        }
        for (let l = 0; l < LAYOUTS.length; l++) {
          const hedge = new Set(layoutWalls(l, w, h).map((v, k, a) => (k % 2 ? "" : `${v},${a[k + 1]}`)));
          for (const key of taken) expect(hedge.has(key)).toBe(false);
        }
      }
    }
  });

  it("gives every snake a clear run: all going straight for a few ticks, nobody crashes", () => {
    for (const n of FIELDS) {
      const { w, h } = arenaSize(n);
      for (let l = 0; l < LAYOUTS.length; l++) {
        for (let seed = 1; seed <= 40; seed++) {
          const spots = startSpots(n, w, h, mulberry32(seed));
          const cfg = { w, h, walls: layoutWalls(l, w, h), layout: l, tps: 8, roundTicks: 1000, pickups: false };
          const sim = Sim.create(
            cfg,
            spots.map((s, i) => ({ id: `p${i}`, ...s })),
            seed,
          );
          // Full length from the start: nothing behind any of them was in the way.
          for (const s of sim.snakes) expect(s.cells.length / 2).toBe(START_LEN);
          for (let t = 0; t < 5; t++) expect(sim.step().e.filter((o) => o.k === "crash")).toEqual([]);
        }
      }
    }
  });

  it("turns the field round the ring by the rng", () => {
    const { w, h } = arenaSize(4);
    const firsts = new Set(rngs().map((rng) => JSON.stringify(startSpots(4, w, h, rng)[0])));
    expect(firsts.size).toBeGreaterThan(10);
  });
});
