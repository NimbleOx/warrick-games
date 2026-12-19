import { mulberry32 } from "@warrick/kit/shared/rng";
import { describe, expect, test } from "vitest";
import { TICK_HZ } from "../src/shared/constants";
import { STAGES, STAGE_DEFS, groundAt } from "../src/shared/stages";
import { pickStages } from "../src/worker/game";

// That every stage can be driven, and how long it takes, is tested with the CPU drivers
// (test/ai.test.ts), which also check no leg between checkpoints is too long.
describe("the stages", () => {
  test("each is well formed: ids unique, checkpoints in order before the finish, ground under every spawn", () => {
    expect(new Set(STAGE_DEFS.map((d) => d.id)).size).toBe(STAGE_DEFS.length);
    expect(new Set(STAGE_DEFS.map((d) => d.name)).size).toBe(STAGE_DEFS.length);
    for (const stage of STAGES) {
      expect(Number.isFinite(stage.finish)).toBe(true);
      const xs = stage.checkpoints.map((c) => c.x);
      for (let i = 1; i < xs.length; i++) expect(xs[i]).toBeGreaterThan(xs[i - 1]);
      expect(xs[xs.length - 1]).toBeLessThan(stage.finish);
      for (const cp of stage.checkpoints) expect(cp.ground).toBeGreaterThan(stage.floor + 500);
      for (const s of stage.segs) expect(s.len).toBeGreaterThan(1e-6);
      expect(stage.capTicks / TICK_HZ).toBeGreaterThanOrEqual(60);
      expect(stage.capTicks / TICK_HZ).toBeLessThanOrEqual(90);
    }
  });

  test("the ground stays well above the floor, so only a pit can swallow a car", () => {
    for (const stage of STAGES) {
      for (const s of stage.segs) {
        for (const y of [s.ay, s.by])
          if (y > stage.floor) expect({ id: stage.id, y: y > stage.floor + 700 }).toEqual({ id: stage.id, y: true });
      }
    }
  });

  test("checkpoints sit on flat ground, so a car put back there lands on its wheels", () => {
    for (const stage of STAGES) {
      for (const cp of stage.checkpoints) {
        for (const dx of [-80, -40, 40, 80]) expect(Math.abs(groundAt(stage, cp.x + dx) - cp.ground)).toBeLessThan(1);
      }
    }
  });

  test("there are about twelve, and they rise in difficulty", () => {
    expect(STAGES.length).toBeGreaterThanOrEqual(12);
    const d = STAGES.map((s) => s.difficulty);
    expect([...d].sort((a, b) => a - b)).toEqual(d);
    expect(d[0]).toBe(1);
    expect(d[d.length - 1]).toBe(3);
  });
});

describe("a match's stages", () => {
  test("one from each band of the pool, so they rise in difficulty and never repeat", () => {
    for (let seed = 1; seed < 200; seed++) {
      for (const n of [3, 5, 7]) {
        const picks = pickStages(n, mulberry32(seed));
        expect(picks.length).toBe(n);
        for (let i = 1; i < n; i++) expect(picks[i]).toBeGreaterThan(picks[i - 1]);
        // The first comes from the gentlest band, the last from the hardest.
        expect(picks[0]).toBeLessThan(Math.ceil(STAGES.length / n));
        expect(picks[n - 1]).toBeGreaterThanOrEqual(Math.floor(((n - 1) * STAGES.length) / n));
      }
    }
  });

  test("every stage comes up, and the seed decides which", () => {
    const seen = new Set<number>();
    for (let seed = 1; seed < 100; seed++) for (const i of pickStages(3, mulberry32(seed))) seen.add(i);
    expect(seen.size).toBe(STAGES.length);
    expect(pickStages(5, mulberry32(9))).toEqual(pickStages(5, mulberry32(9)));
  });
});
