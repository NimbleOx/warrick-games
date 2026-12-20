import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { mulberry32 } from "@warrick/kit/shared/rng";
import { describe, expect, it } from "vitest";
import { steer } from "../src/shared/ai";
import { SPRINT_MIN_LEN } from "../src/shared/constants";
import { LAYOUTS, startSpots } from "../src/shared/layouts";
import { DEFAULT_SETTINGS, simConfig } from "../src/shared/protocol";
import { DX, DY, Sim, lengthOf, opposite, type Dir, type Snake } from "../src/shared/sim";

const LEVELS: CpuLevel[] = ["easy", "normal", "hard"];
/** Food far off in the corners of a 40 x 30 arena, to keep a lone snake's floor full. */
const DECOYS = [39, 29, 0, 29, 39, 0];

function snake(id: string, cells: number[], dir: Dir, more: Partial<Snake> = {}): Snake {
  return {
    id,
    cells,
    dir,
    alive: true,
    away: false,
    backAt: 0,
    grow: 0,
    sprint: false,
    shield: 0,
    ghost: 0,
    shears: 0,
    slow: 0,
    best: cells.length / 2,
    kos: 0,
    crashes: 0,
    ...more,
  };
}

/** A hand-made arena. */
function arena(snakes: Snake[], food: number[] = [], w = 20, h = 14, walls: number[] = []): Sim {
  return new Sim({ w, h, walls, layout: 0, tps: 8, roundTicks: 960, pickups: false, tick: 10, snakes, food, pickup: null }, 1);
}

/** A straight body: head at (x, y), the rest trailing behind it (against `dir`). */
function line(x: number, y: number, dir: Dir, len: number): number[] {
  const out: number[] = [];
  for (let k = 0; k < len; k++) out.push(x - DX[dir] * k, y - DY[dir] * k);
  return out;
}

/** How many of the cells snake `i` could move into next are open (a tail moving on counts). */
function openWays(sim: Sim, i: number): number {
  const s = sim.snakes[i];
  let ways = 0;
  for (const d of [0, 1, 2, 3] as Dir[]) {
    if (d === opposite(s.dir)) continue;
    const x = s.cells[0] + DX[d];
    const y = s.cells[1] + DY[d];
    if (sim.wallAt(x, y)) continue;
    const tail = sim.snakes.some(
      (o) =>
        o.alive && o.grow === 0 && o.cells.length > 2 && o.cells[o.cells.length - 2] === x && o.cells[o.cells.length - 1] === y,
    );
    if (sim.occ[y * sim.cfg.w + x] === 0 || (sim.occ[y * sim.cfg.w + x] === 1 && tail)) ways++;
  }
  return ways;
}

/** Where snake `i`'s head goes on its next move, given what `steer` said. */
function next(sim: Sim, i: number, dir: Dir | null): [number, number] {
  const s = sim.snakes[i];
  const d = dir ?? s.dir;
  return [s.cells[0] + DX[d], s.cells[1] + DY[d]];
}

describe.each(LEVELS)("%s", (level) => {
  it("turns away from a wall ahead", () => {
    for (let seed = 1; seed <= 50; seed++) {
      // Heading up, one cell under the top wall.
      const sim = arena([snake("a", line(8, 0, 0, 4), 0)]);
      const move = steer(sim, 0, level, mulberry32(seed));
      const [x, y] = next(sim, 0, move.dir);
      expect(sim.blocked(x, y)).toBe(false);
    }
  });

  it("takes the one way out of a corner", () => {
    for (let seed = 1; seed <= 50; seed++) {
      // Heading up in the top-left corner: up and left are walls, so right it is.
      const sim = arena([snake("a", line(0, 0, 0, 4), 0)]);
      expect(steer(sim, 0, level, mulberry32(seed)).dir).toBe(1);
    }
  });

  it("doesn't drive into a body across its path", () => {
    for (let seed = 1; seed <= 50; seed++) {
      // Heading right with a rival's body right across the cell ahead.
      const rival = snake("b", line(9, 2, 2, 10), 2);
      const sim = arena([snake("a", line(8, 6, 1, 4), 1), rival]);
      const move = steer(sim, 0, level, mulberry32(seed));
      const [x, y] = next(sim, 0, move.dir);
      expect(sim.blocked(x, y)).toBe(false);
    }
  });

  it("follows its own tail closely, since the tail moves on", () => {
    // A ring round one hedge cell. Head at (1,1) heading left, body clockwise round it, tail at (1,2).
    const ring = [1, 1, 2, 1, 3, 1, 3, 2, 3, 3, 2, 3, 1, 3, 1, 2];
    // Walls fence the ring in so the tail's cell is the only way on.
    const walls: number[] = [];
    for (let x = 0; x <= 4; x++) walls.push(x, 0, x, 4);
    for (let y = 1; y <= 3; y++) walls.push(0, y, 4, y);
    walls.push(2, 2);
    for (let seed = 1; seed <= 20; seed++) {
      const sim = arena([snake("a", ring, 3)], [], 10, 8, walls);
      // Heading left from (1,1): left is a wall, up is a wall; down is its own tail, moving on.
      const move = steer(sim, 0, level, mulberry32(seed));
      expect(move.dir).toBe(2);
    }
  });

  it("never asks for a reversal, never sprints too short, and leaves the sim alone", () => {
    for (let seed = 1; seed <= 6; seed++) {
      const n = 2 + seed;
      const rng = mulberry32(seed);
      const cfg = simConfig({ ...DEFAULT_SETTINGS, minutes: 1 }, n, seed % LAYOUTS.length);
      const sim = Sim.create(
        cfg,
        startSpots(n, cfg.w, cfg.h, rng).map((st, k) => ({ id: `p${k}`, ...st })),
        seed,
      );
      while (!sim.over) {
        for (let i = 0; i < n; i++) {
          const before = JSON.stringify(sim.snapshot());
          const planned = sim.plannedDir(i);
          const move = steer(sim, i, level, rng);
          expect(JSON.stringify(sim.snapshot())).toBe(before);
          expect(sim.plannedDir(i)).toBe(planned);
          if (move.dir !== null) expect(move.dir).not.toBe(opposite(planned));
          if (move.sprint) expect(lengthOf(sim.snakes[i])).toBeGreaterThanOrEqual(SPRINT_MIN_LEN);
          if (level === "easy") expect(move.sprint).toBe(false);
          if (move.dir !== null) sim.queueTurn(i, move.dir);
          sim.setSprint(i, move.sprint);
        }
        sim.step();
      }
    }
  });

  it("is the same every time for the same sim and dice", () => {
    const play = () => {
      const rng = mulberry32(99);
      const cfg = simConfig({ ...DEFAULT_SETTINGS, minutes: 1 }, 6, 2);
      const sim = Sim.create(
        cfg,
        startSpots(6, cfg.w, cfg.h, rng).map((st, k) => ({ id: `p${k}`, ...st })),
        5,
      );
      const frames: string[] = [];
      while (!sim.over) {
        for (let i = 0; i < 6; i++) {
          const move = steer(sim, i, level, rng);
          if (move.dir !== null) sim.queueTurn(i, move.dir);
          sim.setSprint(i, move.sprint);
        }
        frames.push(JSON.stringify(sim.step()));
      }
      return frames;
    };
    expect(play()).toEqual(play());
  });
});

describe.each(["normal", "hard"] as CpuLevel[])("%s", (level) => {
  it("heads for food with nothing in the way", () => {
    for (let seed = 1; seed <= 30; seed++) {
      for (const [fx, fy] of [
        [12, 7],
        [5, 2],
        [5, 12],
        [15, 2],
      ]) {
        // Three more pieces far off in corners, so the floor is full and no nearer food turns up.
        const sim = arena([snake("a", line(5, 7, 1, 4), 1)], [fx, fy, ...DECOYS], 40, 30);
        const rng = mulberry32(seed);
        const far = Math.abs(fx - 5) + Math.abs(fy - 7);
        let ate = -1;
        for (let t = 1; t <= far + 6 && ate < 0; t++) {
          const move = steer(sim, 0, level, rng);
          if (move.dir !== null) sim.queueTurn(0, move.dir);
          sim.setSprint(0, move.sprint);
          if (sim.step().e.some((op) => op.k === "eat" && op.x === fx && op.y === fy)) ate = t;
        }
        expect(ate).toBeGreaterThan(0);
      }
    }
  });

  it("takes the straight road to food when there's no rival to wander for", () => {
    // Hard doesn't drift: food dead ahead means carry on, food straight above means turn now.
    if (level !== "hard") return;
    for (let seed = 1; seed <= 30; seed++) {
      expect(steer(arena([snake("a", line(5, 7, 1, 4), 1)], [11, 7]), 0, level, mulberry32(seed)).dir).toBe(null);
      expect(steer(arena([snake("a", line(5, 7, 1, 4), 1)], [5, 2]), 0, level, mulberry32(seed)).dir).toBe(0);
      expect(steer(arena([snake("a", line(5, 7, 1, 4), 1)], [5, 12]), 0, level, mulberry32(seed)).dir).toBe(2);
    }
  });

  it("keeps out of the cell a rival head could take", () => {
    for (let seed = 1; seed <= 30; seed++) {
      // Both heading for the cell between them, (10,7); a head-on would end them both.
      const a = snake("a", line(9, 7, 1, 4), 1);
      const b = snake("b", line(11, 7, 3, 4), 3);
      const sim = arena([a, b], [10, 7]);
      const move = steer(sim, 0, level, mulberry32(seed));
      expect(next(sim, 0, move.dir)).not.toEqual([10, 7]);
    }
  });

  it("doesn't turn into a dead end, even for food", () => {
    for (let seed = 1; seed <= 30; seed++) {
      // Heading right along y = 6 under a ceiling of hedge at y = 4. Above it, (15,5) is a
      // one-cell pocket between two hedges, with food in it. Below is open floor.
      const walls: number[] = [14, 5, 16, 5];
      for (let x = 0; x < 20; x++) walls.push(x, 4);
      const sim = arena([snake("a", line(15, 6, 1, 12), 1)], [15, 5], 20, 14, walls);
      const move = steer(sim, 0, level, mulberry32(seed));
      expect(next(sim, 0, move.dir)).not.toEqual([15, 5]);
    }
  });
});

describe("easy", () => {
  it("gets to food it can see", () => {
    for (let seed = 1; seed <= 30; seed++) {
      const sim = arena([snake("a", line(5, 7, 1, 4), 1)], [9, 3, ...DECOYS], 40, 30);
      const rng = mulberry32(seed);
      let ate = false;
      for (let t = 0; t < 30 && !ate; t++) {
        const move = steer(sim, 0, "easy", rng);
        if (move.dir !== null) sim.queueTurn(0, move.dir);
        ate = sim.step().e.some((op) => op.k === "eat" && op.x === 9 && op.y === 3);
      }
      expect(ate).toBe(true);
    }
  });
});

describe.each(LEVELS)("%s, alone", (level) => {
  it.each(LAYOUTS.map((l, k) => [l.name, k] as const))("doesn't crash for a minute on %s", (_name, layout) => {
    for (let seed = 1; seed <= 4; seed++) {
      const rng = mulberry32(seed * 31 + layout);
      // The smallest arena, where a long snake runs out of room soonest.
      const cfg = simConfig({ ...DEFAULT_SETTINGS, minutes: 1 }, 2, layout);
      const [spot] = startSpots(1, cfg.w, cfg.h, rng);
      const sim = Sim.create(cfg, [{ id: "a", ...spot }], seed);
      let suicides = 0;
      while (!sim.over) {
        const s = sim.snakes[0];
        const way = s.alive && openWays(sim, 0) > 0;
        const move = steer(sim, 0, level, rng);
        if (move.dir !== null) sim.queueTurn(0, move.dir);
        sim.setSprint(0, move.sprint);
        if (sim.step().e.some((op) => op.k === "crash") && way) suicides++;
      }
      // Easy misjudges now and then (it looks only a few cells ahead), but only ever crashes when
      // it has boxed itself in; the others don't crash at all.
      if (level === "easy") expect(suicides).toBe(0);
      else expect(sim.snakes[0].crashes).toBe(0);
      // And it ate (it didn't just go round in a loop).
      expect(sim.snakes[0].best).toBeGreaterThan(level === "easy" ? 10 : 20);
    }
  });
});
