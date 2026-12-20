import { describe, expect, it } from "vitest";
import { TUNE } from "../src/shared/constants";
import { buildMap, getMap, HILL, MAP_DEFS, SEA, type GameMap } from "../src/shared/maps";

const map = getMap("brackwater");
const step = (m: GameMap) => [-m.w, -1, 1, m.w];

/** The map as text: `.` sea, `#` plain, `^` hill. Handy when tuning it: print(map). */
export function print(m: GameMap): string {
  const rows: string[] = [];
  for (let y = 0; y < m.h; y++) {
    let row = "";
    for (let x = 0; x < m.w; x++) row += ".#^"[m.terrain[y * m.w + x]];
    rows.push(row);
  }
  return rows.join("\n");
}

describe("the map", () => {
  it("is the first map, and an unknown id gets it too", () => {
    expect(MAP_DEFS[0].id).toBe("brackwater");
    expect(getMap("nowhere")).toBe(map);
    expect(map).toMatchObject({ w: 128, h: 80, size: 128 * 80 });
  });

  it("builds the same cells every time", () => {
    const again = buildMap(MAP_DEFS[0]);
    expect(again.terrain).toEqual(map.terrain);
    expect(again.region).toEqual(map.region);
    expect(again.water).toEqual(map.water);
  });

  it("has sea along every edge, two cells deep", () => {
    for (let y = 0; y < map.h; y++) {
      for (let x = 0; x < map.w; x++) {
        if (x < 2 || y < 2 || x >= map.w - 2 || y >= map.h - 2) expect(map.terrain[y * map.w + x]).toBe(SEA);
      }
    }
  });

  it("counts its land, coast, landmasses and waters right", () => {
    let land = 0;
    for (let c = 0; c < map.size; c++) {
      const t = map.terrain[c];
      expect([0, 1, 2]).toContain(t);
      if (t === SEA) {
        expect(map.coast[c]).toBe(0);
        expect(map.region[c]).toBe(-1);
        expect(map.water[c]).toBeGreaterThanOrEqual(0);
        continue;
      }
      land++;
      expect(map.water[c]).toBe(-1);
      expect(map.region[c]).toBeGreaterThanOrEqual(0);
      const shore = step(map).some((d) => map.terrain[c + d] === SEA);
      expect(map.coast[c]).toBe(shore ? 1 : 0);
      // Neighbours on land share a landmass; neighbours at sea share a body of water.
      for (const d of step(map)) if (map.terrain[c + d] !== SEA) expect(map.region[c + d]).toBe(map.region[c]);
    }
    for (let c = map.w; c < map.size - map.w; c++) {
      if (map.terrain[c] !== SEA) continue;
      for (const d of step(map))
        if (c % map.w && (c + 1) % map.w && map.terrain[c + d] === SEA) expect(map.water[c + d]).toBe(map.water[c]);
    }
    expect(map.landCells).toBe(land);
    expect(map.regionSize.reduce((a, b) => a + b, 0)).toBe(land);
    const sizes = new Array<number>(map.regionSize.length).fill(0);
    for (let c = 0; c < map.size; c++) if (map.region[c] >= 0) sizes[map.region[c]]++;
    expect(sizes).toEqual(map.regionSize);
  });

  it("is about half land, in two mainlands joined by a neck, islands and isles", () => {
    const share = map.landCells / map.size;
    expect(share).toBeGreaterThanOrEqual(0.45);
    expect(share).toBeLessThanOrEqual(0.5);
    const sizes = [...map.regionSize].sort((a, b) => b - a);
    expect(sizes[0] / map.landCells).toBeLessThanOrEqual(0.6);
    // Islands that need a port: at least two of 400 cells or more, and a few small isles.
    expect(sizes.slice(1).filter((s) => s >= 400).length).toBeGreaterThanOrEqual(2);
    expect(sizes.filter((s) => s < 250).length).toBeGreaterThanOrEqual(3);

    // The west and east mainlands are one landmass, joined by a neck no more than 5 cells across
    // for at least 10 columns.
    const main = map.region[38 * map.w + 24];
    expect(map.region[30 * map.w + 100]).toBe(main);
    expect(map.regionSize[main]).toBe(sizes[0]);
    let run = 0;
    let best = 0;
    for (let x = 40; x < 90; x++) {
      let across = 0;
      for (let y = 0; y < map.h; y++) if (map.region[y * map.w + x] === main) across++;
      run = across > 0 && across <= 5 ? run + 1 : 0;
      best = Math.max(best, run);
    }
    expect(best).toBeGreaterThanOrEqual(10);
  });

  it("has hills in broken ridges, 10–15% of the land", () => {
    let hills = 0;
    let edge = 0;
    const patch = new Int32Array(map.size).fill(-1);
    const patches: number[] = [];
    for (let c = 0; c < map.size; c++) {
      if (map.terrain[c] !== HILL) continue;
      hills++;
      expect(map.coast[c]).toBe(0);
      if (step(map).some((d) => map.terrain[c + d] !== HILL)) edge++;
      if (patch[c] >= 0) continue;
      let size = 0;
      const stack = [c];
      patch[c] = patches.length;
      while (stack.length) {
        const at = stack.pop()!;
        size++;
        for (const d of step(map)) {
          if (map.terrain[at + d] === HILL && patch[at + d] < 0) {
            patch[at + d] = patches.length;
            stack.push(at + d);
          }
        }
      }
      patches.push(size);
    }
    expect(hills / map.landCells).toBeGreaterThanOrEqual(0.1);
    expect(hills / map.landCells).toBeLessThanOrEqual(0.15);
    // Ridges and patches, not solid ovals: most hill cells have open land on a side, and the
    // hills are in many pieces, none of them most of the hills.
    expect(edge / hills).toBeGreaterThan(0.6);
    expect(patches.length).toBeGreaterThanOrEqual(10);
    expect(Math.max(...patches) / hills).toBeLessThan(0.3);
  });

  it("has room for eight starting spots spawnGap apart, each with open land around it", () => {
    const spots: number[] = [];
    for (let c = 0; c < map.size && spots.length < 8; c++) {
      if (map.terrain[c] === SEA || map.regionSize[map.region[c]] < TUNE.minSpawnRegion) continue;
      const x = c % map.w;
      const y = Math.floor(c / map.w);
      let open = true;
      for (let dy = -3; dy <= 3; dy++)
        for (let dx = -3; dx <= 3; dx++) if (dx * dx + dy * dy <= 9 && map.terrain[c + dy * map.w + dx] === SEA) open = false;
      if (!open) continue;
      const gap = TUNE.spawnGap * TUNE.spawnGap;
      if (spots.every((s) => ((s % map.w) - x) ** 2 + (Math.floor(s / map.w) - y) ** 2 >= gap)) spots.push(c);
    }
    expect(spots).toHaveLength(8);
  });
});
