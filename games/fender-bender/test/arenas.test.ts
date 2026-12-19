import { describe, expect, it } from "vitest";
import { ARENAS, arenaById } from "../src/shared/arenas";
import { MAX_KARTS } from "../src/shared/constants";
import { TUNE, angleTo, pointBlocked } from "../src/shared/sim";

describe.each(ARENAS.map((a) => [a.name, a] as const))("%s", (_name, arena) => {
  it("is found by its id", () => {
    expect(arenaById(arena.id)).toBe(arena);
  });

  it("has a spawn point per kart, each clear of everything and facing the middle", () => {
    expect(arena.spawns.length).toBe(MAX_KARTS);
    for (const s of arena.spawns) {
      expect(pointBlocked(arena, s.x, s.y, TUNE.radius + 10)).toBe(false);
      expect(Math.abs(angleTo(s, arena.w / 2, arena.h / 2))).toBeLessThan(1e-9);
    }
    const spots = new Set(arena.spawns.map((s) => `${s.x},${s.y}`));
    expect(spots.size).toBe(arena.spawns.length);
  });

  it("has pads a kart can reach, away from the spawn points", () => {
    expect(arena.pads.length).toBeGreaterThan(0);
    for (const p of arena.pads) {
      expect(pointBlocked(arena, p.x, p.y, TUNE.radius + 10)).toBe(false);
      for (const s of arena.spawns) expect(Math.hypot(p.x - s.x, p.y - s.y)).toBeGreaterThan(150);
    }
  });

  it("is the same mirrored left to right and top to bottom", () => {
    const key = (x: number, y: number, extra: string) => `${Math.round(x)},${Math.round(y)},${extra}`;
    const sets = (fx: boolean, fy: boolean) => {
      const mx = (x: number) => (fx ? arena.w - x : x);
      const my = (y: number) => (fy ? arena.h - y : y);
      return {
        obstacles: new Set(
          arena.obstacles.map((o) => key(mx(o.x), my(o.y), o.kind === "circle" ? `c${o.r}` : `b${o.hx}x${o.hy}`)),
        ),
        spawns: new Set(arena.spawns.map((s) => key(mx(s.x), my(s.y), ""))),
        pads: new Set(arena.pads.map((p) => key(mx(p.x), my(p.y), ""))),
      };
    };
    const base = sets(false, false);
    for (const [fx, fy] of [
      [true, false],
      [false, true],
    ]) {
      const m = sets(fx, fy);
      expect(m.obstacles).toEqual(base.obstacles);
      expect(m.spawns).toEqual(base.spawns);
      expect(m.pads).toEqual(base.pads);
    }
  });
});
