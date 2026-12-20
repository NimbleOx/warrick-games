import { mulberry32 } from "@warrick/kit/shared/rng";
import { afterEach, describe, expect, it } from "vitest";
import {
  FREEZE_SECONDS,
  GHOST_SECONDS,
  PICKUP_FIRST_SECONDS,
  PICKUP_GAP_SECONDS,
  PICKUP_LIFE_SECONDS,
  RESPAWN_LEN,
  RESPAWN_SECONDS,
  SHED_EVERY,
  SHIELD_SECONDS,
  SPRINT_MIN_LEN,
  foodEvery,
  foodTarget,
} from "../src/shared/constants";
import { LAYOUTS, startSpots } from "../src/shared/layouts";
import { DEFAULT_SETTINGS, simConfig } from "../src/shared/protocol";
import {
  DX,
  DY,
  PICKUP_KINDS,
  Sim,
  lengthOf,
  opposite,
  type Dir,
  type Op,
  type Pickup,
  type Snake,
  type Snapshot,
} from "../src/shared/sim";

// Every board here is laid out by hand, and runs at 8 ticks a second.
const TPS = 8;
const ticks = (seconds: number) => Math.max(1, Math.round(seconds * TPS));

function snake(cells: number[], dir: Dir, more: Partial<Snake> = {}): Snake {
  return {
    id: "",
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

/** A snake that's off the floor for good (its player has gone). */
const gone = (): Snake => snake([], 1, { alive: false, away: true });

interface Board {
  w?: number;
  h?: number;
  walls?: number[];
  food?: number[];
  pickup?: Pickup | null;
  pickups?: boolean;
  tick?: number;
  roundTicks?: number;
  /** Fill the floor's food up to its target along the bottom row, so no food turns up at random. Default on. */
  pantry?: boolean;
}

function board(snakes: Snake[], b: Board = {}): Snapshot {
  const w = b.w ?? 20;
  const h = b.h ?? 12;
  const food = [...(b.food ?? [])];
  if (b.pantry !== false) for (let k = 0; food.length / 2 < foodTarget(snakes.length); k++) food.push(w - 1 - k, h - 1);
  return {
    w,
    h,
    walls: b.walls ?? [],
    layout: 0,
    tps: TPS,
    roundTicks: b.roundTicks ?? 1e6,
    pickups: b.pickups ?? false,
    tick: b.tick ?? 0,
    snakes: snakes.map((s, i) => ({ ...s, id: s.id || `s${i}` })),
    food,
    pickup: b.pickup ?? null,
  };
}

/** Food on the floor, as "x,y" strings. */
function foodSet(sim: Sim): Set<string> {
  const out = new Set<string>();
  const f = sim.snapshot().food;
  for (let k = 0; k < f.length; k += 2) out.add(`${f[k]},${f[k + 1]}`);
  return out;
}

/** The arena is what its parts say: `occ`, `foodAt` and `foodCount` agree with the bodies and the food. */
function expectConsistent(sim: Sim): void {
  const { w, h } = sim.cfg;
  const occ = new Uint8Array(w * h);
  for (const s of sim.snakes) {
    if (!s.alive) expect(s.cells).toEqual([]);
    else expect(s.cells.length).toBeGreaterThan(0);
    for (let k = 0; k < s.cells.length; k += 2) {
      expect(sim.wallAt(s.cells[k], s.cells[k + 1])).toBe(false);
      occ[s.cells[k + 1] * w + s.cells[k]]++;
    }
  }
  expect([...sim.occ]).toEqual([...occ]);
  let food = 0;
  for (let at = 0; at < w * h; at++) {
    if (!sim.foodAt[at]) continue;
    food++;
    expect(sim.wall[at]).toBe(0);
    expect(occ[at]).toBe(0); // nothing lies on food: a head that reaches it eats it
  }
  expect(sim.foodCount).toBe(food);
  const p = sim.pickup;
  if (p) {
    expect(sim.wallAt(p.x, p.y)).toBe(false);
    expect(sim.foodAt[p.y * w + p.x]).toBe(0);
    expect(occ[p.y * w + p.x]).toBe(0);
  }
}

function expectParity(server: Sim, client: Sim): void {
  expect(client.snapshot()).toEqual(server.snapshot());
  expectConsistent(server);
  expectConsistent(client);
  // A screen joining now, from a snapshot, starts out with the same arena.
  const late = new Sim(JSON.parse(JSON.stringify(server.snapshot())));
  expect(late.snapshot()).toEqual(server.snapshot());
  expect([...late.occ]).toEqual([...server.occ]);
  expect([...late.foodAt]).toEqual([...server.foodAt]);
}

/** A server's arena and a client's copy of it, fed every frame the server makes (through JSON, as over the wire). */
class World {
  readonly sim: Sim;
  readonly client: Sim;
  /** The food there was to begin with, and the food the floor was topped up with. */
  private laid = new Set<string>();
  constructor(snap: Snapshot, seed = 1) {
    for (let k = 0; k < snap.food.length; k += 2) this.laid.add(`${snap.food[k]},${snap.food[k + 1]}`);
    this.sim = new Sim(snap, seed);
    this.client = new Sim(JSON.parse(JSON.stringify(this.sim.snapshot())));
    worlds.push(this);
  }
  /** Play `n` ticks; the ops they made. */
  step(n = 1): Op[] {
    const ops: Op[] = [];
    for (let k = 0; k < n; k++) {
      const f = this.sim.step();
      this.client.apply(JSON.parse(JSON.stringify(f)));
      ops.push(...f.e);
      for (const op of f.e) if (op.k === "food") this.laid.add(`${op.x},${op.y}`);
    }
    return ops;
  }
  /** The food left by bodies: what's on the floor that wasn't laid out or topped up. */
  scraps(): Set<string> {
    return new Set([...foodSet(this.sim)].filter((c) => !this.laid.has(c)));
  }
  get s(): Snake[] {
    return this.sim.snakes;
  }
}
const worlds: World[] = [];

// Every scenario ends with the client's copy the same as the server's.
afterEach(() => {
  for (const w of worlds.splice(0)) expectParity(w.sim, w.client);
});

const crashes = (ops: Op[]) => ops.filter((o): o is Extract<Op, { k: "crash" }> => o.k === "crash");
const of = <K extends Op["k"]>(ops: Op[], k: K) => ops.filter((o): o is Extract<Op, { k: K }> => o.k === k);
const head = (s: Snake) => [s.cells[0], s.cells[1]];

describe("moving and turning", () => {
  it("moves one cell a tick, its tail following", () => {
    const w = new World(board([snake([5, 5, 4, 5, 3, 5], 1)]));
    expect(w.step()).toEqual([{ k: "move", i: 0, x: 6, y: 5, d: 1 }]);
    expect(w.s[0].cells).toEqual([6, 5, 5, 5, 4, 5]);
  });

  it("queues two turns, so a hairpin works, and refuses a third", () => {
    const w = new World(board([snake([5, 3, 4, 3, 3, 3], 1)]));
    expect(w.sim.queueTurn(0, 2)).toBe(true);
    expect(w.sim.queueTurn(0, 3)).toBe(true);
    expect(w.sim.queueTurn(0, 0)).toBe(false); // a fine turn, but two are waiting
    expect(w.sim.plannedDir(0)).toBe(3);
    w.step();
    expect(head(w.s[0])).toEqual([5, 4]);
    expect(w.s[0].dir).toBe(2);
    w.step();
    expect(head(w.s[0])).toEqual([4, 4]);
    expect(w.s[0].dir).toBe(3);
    w.step();
    expect(head(w.s[0])).toEqual([3, 4]);
  });

  it("ignores a turn the way it's going, or straight back, as planned after the turns waiting", () => {
    const w = new World(board([snake([5, 5, 4, 5], 1)]));
    expect(w.sim.queueTurn(0, 1)).toBe(false);
    expect(w.sim.queueTurn(0, 3)).toBe(false);
    expect(w.sim.queueTurn(0, 2)).toBe(true);
    expect(w.sim.queueTurn(0, 2)).toBe(false);
    expect(w.sim.queueTurn(0, 0)).toBe(false);
    expect(w.sim.queueTurn(0, 9 as Dir)).toBe(false);
    expect(w.sim.plannedDir(0)).toBe(2);
    w.step();
    expect(w.s[0].dir).toBe(2);
  });

  it("makes one turn a move", () => {
    const w = new World(board([snake([5, 5, 4, 5], 1)]));
    w.sim.queueTurn(0, 2);
    w.sim.queueTurn(0, 1);
    w.step();
    expect(head(w.s[0])).toEqual([5, 6]);
    w.step();
    expect(head(w.s[0])).toEqual([6, 6]);
  });

  it("makes both waiting turns in one tick while sprinting", () => {
    const w = new World(board([snake([10, 3, 9, 3, 8, 3, 7, 3, 6, 3, 5, 3], 1)]));
    w.sim.setSprint(0, true);
    w.sim.queueTurn(0, 2);
    w.sim.queueTurn(0, 3);
    const ops = w.step();
    expect(ops).toContainEqual({ k: "sprint", i: 0, on: true });
    expect(of(ops, "move").map((m) => m.d)).toEqual([2, 3]);
    expect(w.s[0].cells).toEqual([9, 4, 10, 4, 10, 3, 9, 3, 8, 3, 7, 3]);
  });

  it("keeps a frozen snake's turn for the tick it next moves on", () => {
    const w = new World(board([snake([5, 5, 4, 5], 1, { slow: 100 })]));
    w.sim.queueTurn(0, 2);
    expect(w.step()).toEqual([]); // tick 1: odd, it stays put
    expect(w.sim.plannedDir(0)).toBe(2);
    w.step();
    expect(head(w.s[0])).toEqual([5, 6]);
  });

  it("won't queue a turn for a snake that's down", () => {
    const w = new World(board([snake([19, 5, 18, 5], 1)]));
    w.step();
    expect(w.s[0].alive).toBe(false);
    expect(w.sim.queueTurn(0, 0)).toBe(false);
  });
});

describe("crashes", () => {
  it.each([
    ["right", [19, 5, 18, 5], 1],
    ["left", [0, 5, 1, 5], 3],
    ["top", [5, 0, 5, 1], 0],
    ["bottom", [5, 11, 5, 10], 2],
  ] as const)("crashes into the %s edge of the grid", (_, cells, dir) => {
    const w = new World(board([snake([...cells], dir)], { pantry: false }));
    const ops = w.step();
    expect(crashes(ops)).toEqual([{ k: "crash", i: 0, by: -1, why: "wall", back: 1 + ticks(RESPAWN_SECONDS) }]);
    expect(w.s[0]).toMatchObject({ alive: false, cells: [], crashes: 1, backAt: 1 + ticks(RESPAWN_SECONDS) });
    // Its body is food where it lay.
    expect(w.scraps()).toEqual(new Set([`${cells[0]},${cells[1]}`, `${cells[2]},${cells[3]}`]));
  });

  it("crashes into a hedge", () => {
    const w = new World(board([snake([7, 5, 6, 5], 1)], { walls: [8, 5] }));
    expect(crashes(w.step())).toMatchObject([{ i: 0, why: "wall" }]);
  });

  it("crashes into its own body", () => {
    const w = new World(board([snake([5, 5, 4, 5, 4, 6, 5, 6, 6, 6], 1)]));
    w.sim.queueTurn(0, 2);
    expect(crashes(w.step())).toMatchObject([{ i: 0, by: 0, why: "self" }]);
    expect(w.s[0].kos).toBe(0);
  });

  it("follows its own tail, unless it's growing and the tail stays", () => {
    const loop = [5, 5, 5, 6, 6, 6, 6, 5];
    const a = new World(board([snake([...loop], 0)]));
    a.sim.queueTurn(0, 1);
    expect(crashes(a.step())).toEqual([]);
    expect(a.s[0].cells).toEqual([6, 5, 5, 5, 5, 6, 6, 6]);

    const b = new World(board([snake([...loop], 0, { grow: 1 })]));
    b.sim.queueTurn(0, 1);
    expect(crashes(b.step())).toMatchObject([{ i: 0, why: "self" }]);
  });

  it("crashes into another snake's body, and the other gets the KO", () => {
    const w = new World(board([snake([3, 5, 2, 5], 1), snake([4, 3, 4, 4, 4, 5, 4, 6, 4, 7], 0)]));
    const ops = w.step();
    expect(crashes(ops)).toMatchObject([{ i: 0, by: 1, why: "body" }]);
    expect(w.s[1].kos).toBe(1);
    expect(w.s[1].alive).toBe(true);
    expect(w.s[0].crashes).toBe(1);
    expect(foodSet(w.sim).has("3,5")).toBe(true);
    expect(foodSet(w.sim).has("2,5")).toBe(true);
  });

  it("crashes both when two heads enter one cell", () => {
    const w = new World(board([snake([4, 5, 3, 5], 1), snake([6, 5, 7, 5], 3)], { pantry: false }));
    const ops = crashes(w.step());
    expect(ops).toMatchObject([
      { i: 0, by: 1, why: "head" },
      { i: 1, by: 0, why: "head" },
    ]);
    expect(w.s.map((s) => s.kos)).toEqual([0, 0]);
    expect(w.scraps()).toEqual(new Set(["4,5", "3,5", "6,5", "7,5"]));
  });

  it("crashes both when two heads swap cells", () => {
    const w = new World(board([snake([4, 5, 3, 5], 1), snake([5, 5, 6, 5], 3)]));
    expect(crashes(w.step())).toMatchObject([
      { i: 0, by: 1, why: "head" },
      { i: 1, by: 0, why: "head" },
    ]);
  });

  it("crashes all three when three heads enter one cell", () => {
    const w = new World(board([snake([4, 5, 3, 5], 1), snake([6, 5, 7, 5], 3), snake([5, 4, 5, 3], 2)]));
    expect(crashes(w.step()).map((c) => [c.i, c.why])).toEqual([
      [0, "head"],
      [1, "head"],
      [2, "head"],
    ]);
  });

  it("follows another snake's tail as it moves away", () => {
    const w = new World(board([snake([4, 5, 3, 5], 1), snake([5, 3, 5, 4, 5, 5], 0)]));
    expect(crashes(w.step())).toEqual([]);
    expect(head(w.s[0])).toEqual([5, 5]);
  });

  it("follows a one-cell snake into the cell it leaves", () => {
    // Its head is its tail, and it moves on this same move.
    const w = new World(board([snake([4, 5, 3, 5], 1), snake([5, 5], 0)]));
    expect(crashes(w.step())).toEqual([]);
    expect(head(w.s[0])).toEqual([5, 5]);
    expect(w.s[1].cells).toEqual([5, 4]);
  });

  it("crashes into a tail that stays: one growing, or one frozen on an odd tick", () => {
    const a = new World(board([snake([4, 5, 3, 5], 1), snake([5, 3, 5, 4, 5, 5], 0, { grow: 1 })]));
    expect(crashes(a.step())).toMatchObject([{ i: 0, by: 1, why: "body" }]);
    const b = new World(board([snake([4, 5, 3, 5], 1), snake([5, 3, 5, 4, 5, 5], 0, { slow: 100 })]));
    expect(crashes(b.step())).toMatchObject([{ i: 0, by: 1, why: "body" }]);
  });

  it("crashes into the cell a head leaves, since the neck comes into it (positions before anyone moved)", () => {
    const w = new World(board([snake([4, 5, 3, 5], 1), snake([5, 5, 5, 6, 5, 7], 0)]));
    expect(crashes(w.step())).toMatchObject([{ i: 0, by: 1, why: "body" }]);
  });

  it("frees a crashed snake's tail cell for a snake following it, with no food left under the follower", () => {
    // Snake 1 hits the wall; snake 0 was following its tail.
    const w = new World(board([snake([4, 1, 3, 1], 1), snake([5, 0, 5, 1], 0)]));
    expect(crashes(w.step())).toMatchObject([{ i: 1, why: "wall" }]);
    expect(head(w.s[0])).toEqual([5, 1]);
    expect(foodSet(w.sim).has("5,0")).toBe(true);
    expect(foodSet(w.sim).has("5,1")).toBe(false);
  });
});

describe("growing", () => {
  it("eats food to grow by one, and its tail stays put for a move", () => {
    const w = new World(board([snake([4, 5, 3, 5], 1)], { food: [5, 5] }));
    const ops = w.step();
    expect(ops).toContainEqual({ k: "eat", i: 0, x: 5, y: 5 });
    expect(w.s[0]).toMatchObject({ cells: [5, 5, 4, 5], grow: 1, best: 3 });
    expect(lengthOf(w.s[0])).toBe(3);
    expect(w.sim.foodAt[5 * 20 + 5]).toBe(0);
    w.step();
    expect(w.s[0]).toMatchObject({ cells: [6, 5, 5, 5, 4, 5], grow: 0 });
    expect(lengthOf(w.s[0])).toBe(3);
  });

  it("counts a downed snake as length 0", () => {
    expect(lengthOf(snake([], 1, { alive: false, grow: 3 }))).toBe(0);
    expect(lengthOf(snake([1, 1, 2, 1], 3, { grow: 3 }))).toBe(5);
  });
});

describe("sprinting", () => {
  const long = (len: number, more: Partial<Snake> = {}) => {
    const cells: number[] = [];
    for (let k = 0; k < len; k++) cells.push(10 - k, 5);
    return snake(cells, 1, more);
  };

  it("moves two cells a tick, sheds a segment every few ticks as food, and stops below the minimum", () => {
    const w = new World(board([long(6)], { w: 40 }));
    w.sim.setSprint(0, true);
    let ops = w.step();
    expect(ops).toContainEqual({ k: "sprint", i: 0, on: true });
    expect(of(ops, "move")).toHaveLength(2);
    expect(head(w.s[0])).toEqual([12, 5]);
    expect(w.s[0].sprint).toBe(true);
    for (let n = 2; n < SHED_EVERY; n++) expect(of(w.step(), "shed")).toEqual([]);
    ops = w.step(); // tick SHED_EVERY
    expect(of(ops, "shed")).toEqual([{ k: "shed", i: 0, food: true }]);
    expect(lengthOf(w.s[0])).toBe(5);
    const headX = 10 + 2 * SHED_EVERY;
    expect(head(w.s[0])).toEqual([headX, 5]);
    // The shed segment is the tail it had after moving, left behind as food.
    expect(foodSet(w.sim).has(`${headX - 5},5`)).toBe(true);
    // Five is still enough.
    for (let n = 0; n < SHED_EVERY; n++) ops = w.step();
    expect(of(ops, "shed")).toHaveLength(1);
    expect(lengthOf(w.s[0])).toBe(SPRINT_MIN_LEN - 1);
    // Now it isn't.
    ops = w.step();
    expect(ops).toContainEqual({ k: "sprint", i: 0, on: false });
    expect(of(ops, "move")).toHaveLength(1);
    expect(w.sim.canSprint(0)).toBe(false);
  });

  it("does nothing for a snake shorter than the minimum", () => {
    const w = new World(board([long(SPRINT_MIN_LEN - 1)]));
    w.sim.setSprint(0, true);
    const ops = w.step();
    expect(of(ops, "sprint")).toEqual([]);
    expect(of(ops, "move")).toHaveLength(1);
    expect(w.sim.canSprint(0)).toBe(false);
  });

  it("counts the segments still to come towards the minimum, and sheds those first, leaving no food", () => {
    const w = new World(board([long(4, { grow: 10 })], { w: 40 }));
    expect(w.sim.canSprint(0)).toBe(true);
    w.sim.setSprint(0, true);
    const ops = w.step(SHED_EVERY);
    expect(of(ops, "move")).toHaveLength(2 * SHED_EVERY);
    expect(of(ops, "shed")).toEqual([{ k: "shed", i: 0, food: false }]);
    expect(lengthOf(w.s[0])).toBe(13);
    expect(foodSet(w.sim).size).toBe(foodTarget(1));
  });

  it("stops when let go", () => {
    const w = new World(board([long(6)], { w: 40 }));
    w.sim.setSprint(0, true);
    w.step();
    w.sim.setSprint(0, false);
    const ops = w.step();
    expect(ops).toContainEqual({ k: "sprint", i: 0, on: false });
    expect(of(ops, "move")).toHaveLength(1);
  });

  it("starts its shed count over each time it sprints", () => {
    const w = new World(board([long(8)], { w: 60 }));
    w.sim.setSprint(0, true);
    w.step(SHED_EVERY - 1);
    w.sim.setSprint(0, false);
    w.step();
    w.sim.setSprint(0, true);
    expect(of(w.step(SHED_EVERY - 1), "shed")).toEqual([]);
    expect(of(w.step(), "shed")).toHaveLength(1);
  });
});

describe("coming back", () => {
  it("comes back after the respawn time, three long, with a shield", () => {
    const w = new World(board([snake([19, 5, 18, 5], 1)]), 7);
    w.step();
    const back = 1 + ticks(RESPAWN_SECONDS);
    expect(w.s[0].backAt).toBe(back);
    expect(of(w.step(back - 2), "spawn")).toEqual([]);
    expect(w.sim.tick).toBe(back - 1);
    const ops = w.step();
    const spawn = of(ops, "spawn");
    expect(spawn).toHaveLength(1);
    expect(spawn[0].shield).toBe(back + ticks(SHIELD_SECONDS));
    const s = w.s[0];
    expect(s).toMatchObject({ alive: true, backAt: 0, crashes: 1 });
    expect(lengthOf(s)).toBe(RESPAWN_LEN);
    // It made its first move from the spot it came back on, the way it came back heading.
    expect(s.cells.slice(2)).toEqual([spawn[0].x, spawn[0].y]);
    expect(of(ops, "move")[0].d).toBe(spawn[0].d);
  });

  it("comes back heading the way it came back facing, not by a turn left waiting from before it crashed", () => {
    for (let seed = 1; seed <= 12; seed++) {
      const w = new World(board([snake([0, 5, 0, 6], 0)]), seed);
      expect(w.sim.queueTurn(0, 3)).toBe(true); // into the wall
      expect(w.sim.queueTurn(0, seed % 2 ? 0 : 2)).toBe(true);
      expect(crashes(w.step())).toMatchObject([{ why: "wall" }]);
      const ops = w.step(ticks(RESPAWN_SECONDS));
      const spawn = of(ops, "spawn")[0];
      expect(w.sim.plannedDir(0)).toBe(w.s[0].dir);
      expect(of(ops, "move")[0].d).toBe(spawn.d);
    }
  });

  it("passes through bodies while shielded", () => {
    const w = new World(board([snake([3, 5, 2, 5], 1, { shield: 100 }), snake([4, 3, 4, 4, 4, 5, 4, 6, 4, 7], 0)], { h: 12 }));
    expect(crashes(w.step())).toEqual([]);
    expect(head(w.s[0])).toEqual([4, 5]);
    expect(w.sim.occ[5 * 20 + 4]).toBe(2);
    expect(crashes(w.step())).toEqual([]);
  });

  it("lets others pass through it while shielded", () => {
    const w = new World(board([snake([3, 5, 2, 5], 1), snake([4, 3, 4, 4, 4, 5, 4, 6, 4, 7], 0, { shield: 100 })]));
    expect(crashes(w.step())).toEqual([]);
    expect(head(w.s[0])).toEqual([4, 5]);
    expect(w.s[1].kos).toBe(0);
  });

  it("meets a head without a crash while shielded, from either side", () => {
    for (const shielded of [0, 1]) {
      const w = new World(
        board([
          snake([4, 5, 3, 5], 1, { shield: shielded === 0 ? 100 : 0 }),
          snake([6, 5, 7, 5], 3, { shield: shielded === 1 ? 100 : 0 }),
        ]),
      );
      expect(crashes(w.step())).toEqual([]);
      expect(w.sim.occ[5 * 20 + 5]).toBe(2);
    }
  });

  it("still crashes into a wall while shielded", () => {
    const w = new World(board([snake([19, 5, 18, 5], 1, { shield: 100 })]));
    expect(crashes(w.step())).toMatchObject([{ i: 0, why: "wall" }]);
  });

  it("is solid again once its shield runs out", () => {
    const w = new World(board([snake([2, 5, 1, 5], 1, { shield: 2 }), snake([4, 2, 4, 3, 4, 4, 4, 5, 4, 6, 4, 7, 4, 8], 0)]));
    expect(crashes(w.step())).toEqual([]);
    expect(crashes(w.step())).toMatchObject([{ i: 0, by: 1, why: "body" }]);
  });
});

describe("pickups", () => {
  const at = (x: number, y: number, kind: Pickup["kind"]): Pickup => ({ x, y, kind, until: 1000 });

  it("is taken by the snake whose head enters it", () => {
    const w = new World(board([snake([4, 5, 3, 5], 1)], { pickup: at(5, 5, "ghost") }));
    const ops = w.step();
    expect(ops).toContainEqual({ k: "take", i: 0, kind: "ghost", until: 1 + ticks(GHOST_SECONDS) });
    expect(w.sim.pickup).toBeNull();
    expect(w.s[0].ghost).toBe(1 + ticks(GHOST_SECONDS));
  });

  it("ghost: passes through other bodies and its own, until it runs out", () => {
    const column: number[] = [];
    for (let y = 12; y >= 0; y--) column.push(7, y);
    const w = new World(
      board([snake([4, 5, 3, 5, 2, 5, 1, 5, 0, 5], 1), snake(column, 2)], { h: 30, pickup: at(5, 5, "ghost") }),
    );
    w.step(); // takes it
    w.step();
    expect(crashes(w.step())).toEqual([]); // through snake 1 at (7, 5)
    expect(head(w.s[0])).toEqual([7, 5]);
    expect(w.sim.occ[5 * 20 + 7]).toBe(2);
    // A hairpin back into itself.
    w.sim.queueTurn(0, 0);
    w.sim.queueTurn(0, 3);
    w.step(2);
    w.sim.queueTurn(0, 2);
    expect(crashes(w.step())).toEqual([]);
    expect(head(w.s[0])).toEqual([6, 5]);
    expect(w.s[0].cells.slice(2, 8)).toEqual([6, 4, 7, 4, 7, 5]);
  });

  it("ghost: crashes into a body once it has run out", () => {
    const w = new World(board([snake([3, 5, 2, 5], 1, { ghost: 2 }), snake([5, 3, 5, 4, 5, 5, 5, 6, 5, 7, 5, 8], 0)]));
    expect(crashes(w.step())).toEqual([]);
    expect(crashes(w.step())).toMatchObject([{ i: 0, by: 1, why: "body" }]);
  });

  it("ghost: still crashes into a wall", () => {
    const w = new World(board([snake([19, 5, 18, 5], 1, { ghost: 100 })]));
    expect(crashes(w.step())).toMatchObject([{ why: "wall" }]);
  });

  it("ghost: others still crash into its body", () => {
    const w = new World(board([snake([3, 5, 2, 5], 1), snake([4, 3, 4, 4, 4, 5, 4, 6, 4, 7], 0, { ghost: 100 })]));
    expect(crashes(w.step())).toMatchObject([{ i: 0, by: 1, why: "body" }]);
    expect(w.s[1].kos).toBe(1);
  });

  it("ghost: in a head-on, only the other snake crashes", () => {
    const w = new World(board([snake([4, 5, 3, 5], 1, { ghost: 100 }), snake([6, 5, 7, 5], 3)]));
    expect(crashes(w.step())).toMatchObject([{ i: 1, by: 0, why: "head" }]);
    expect(w.s[0].alive).toBe(true);
  });

  it("freeze: every other live snake moves only on even ticks till it runs out; a frozen sprinter moves a cell a tick", () => {
    const w = new World(
      board(
        [
          snake([4, 3, 3, 3], 1),
          snake([3, 6, 2, 6], 1),
          snake([5, 9, 4, 9, 3, 9, 2, 9, 1, 9, 0, 9], 1, { grow: 40 }),
          snake([79, 12, 78, 12], 1), // crashes on tick 1, before the freeze: it isn't frozen when it comes back
        ],
        { w: 80, h: 14, pickup: at(5, 3, "freeze") },
      ),
    );
    w.sim.setSprint(2, true);
    const ops = w.step();
    const until = 1 + ticks(FREEZE_SECONDS);
    expect(ops).toContainEqual({ k: "take", i: 0, kind: "freeze", until });
    expect(w.s.map((s) => s.slow)).toEqual([0, until, until, 0]);
    // On tick 1 the others had moved already; the sprinter's second move is stopped.
    expect(head(w.s[1])).toEqual([4, 6]);
    expect(head(w.s[2])).toEqual([6, 9]);
    for (let n = 2; n < until; n++) {
      const x = [w.s[0].cells[0], w.s[1].cells[0], w.s[2].cells[0]];
      w.step();
      expect(w.s[0].cells[0] - x[0]).toBe(1);
      expect(w.s[1].cells[0] - x[1]).toBe(n % 2 === 0 ? 1 : 0);
      expect(w.s[2].cells[0] - x[2]).toBe(1);
    }
    // It has run out.
    const x = [w.s[1].cells[0], w.s[2].cells[0]];
    w.step(2);
    expect(w.s[1].cells[0] - x[0]).toBe(2);
    expect(w.s[2].cells[0] - x[1]).toBe(4);
  });

  it("shears: cut a rival's body where the head enters; the rival keeps what's ahead and the rest is food, but not the cut cell", () => {
    const w = new World(
      board([snake([4, 5, 3, 5], 1, { shears: 100 }), snake([5, 2, 5, 3, 5, 4, 5, 5, 5, 6, 5, 7], 0, { grow: 2 })], {
        pantry: false,
      }),
    );
    const ops = w.step();
    expect(ops).toContainEqual({ k: "cut", i: 0, j: 1, x: 5, y: 5 });
    expect(crashes(ops)).toEqual([]);
    expect(w.s[0]).toMatchObject({ cells: [5, 5, 4, 5], shears: 0, kos: 0 });
    expect(w.s[1]).toMatchObject({ cells: [5, 1, 5, 2, 5, 3], grow: 0, alive: true });
    expect(w.scraps()).toEqual(new Set(["5,6", "5,7"]));
  });

  it("shears: used up by a cut, so the next body crashes", () => {
    const w = new World(
      board(
        [
          snake([4, 5, 3, 5], 1, { shears: 100 }),
          snake([5, 2, 5, 3, 5, 4, 5, 5, 5, 6, 5, 7], 0),
          snake([7, 9, 7, 8, 7, 7, 7, 6, 7, 5, 7, 4, 7, 3, 7, 2, 7, 1, 7, 0], 2),
        ],
        { h: 20 },
      ),
    );
    expect(of(w.step(), "cut")).toHaveLength(1);
    expect(crashes(w.step(2)).filter((c) => c.i === 0)).toMatchObject([{ i: 0, by: 2, why: "body" }]);
  });

  it("shears: a head still crashes", () => {
    const w = new World(board([snake([4, 5, 3, 5], 1, { shears: 100 }), snake([5, 5, 5, 6, 5, 7], 0)]));
    const ops = w.step();
    expect(of(ops, "cut")).toEqual([]);
    expect(crashes(ops)).toMatchObject([{ i: 0, by: 1, why: "body" }]);
  });

  it("shears: a head-on still crashes both", () => {
    const w = new World(board([snake([4, 5, 3, 5], 1, { shears: 100 }), snake([6, 5, 7, 5], 3)]));
    expect(crashes(w.step()).map((c) => c.why)).toEqual(["head", "head"]);
  });

  it("shears: following a tail that moves on isn't a cut, and keeps the shears", () => {
    const w = new World(board([snake([4, 5, 3, 5], 1, { shears: 100 }), snake([5, 3, 5, 4, 5, 5], 0)]));
    const ops = w.step();
    expect(of(ops, "cut")).toEqual([]);
    expect(crashes(ops)).toEqual([]);
    expect(w.s[0].shears).toBe(100);
  });

  it("shears: don't cut its own body", () => {
    const w = new World(board([snake([5, 5, 4, 5, 4, 6, 5, 6, 6, 6], 1, { shears: 100 })]));
    w.sim.queueTurn(0, 2);
    expect(crashes(w.step())).toMatchObject([{ why: "self" }]);
  });

  it("shears: crash into a body once they've run out", () => {
    const w = new World(board([snake([4, 5, 3, 5], 1, { shears: 1 }), snake([5, 2, 5, 3, 5, 4, 5, 5, 5, 6, 5, 7], 0)]));
    expect(crashes(w.step())).toMatchObject([{ i: 0, by: 1, why: "body" }]);
  });

  it.each([
    ["the front cutter listed first", false],
    ["the back cutter listed first", true],
  ])("shears: two snakes cut one rival on the same tick (%s)", (_, swap) => {
    // The rival lies along row 5 heading left; one cutter comes down into (6, 5), the other up into (9, 5).
    const rival: number[] = [];
    for (let x = 3; x <= 12; x++) rival.push(x, 5);
    const front = snake([6, 4, 6, 3], 2, { shears: 100 });
    const back = snake([9, 6, 9, 7], 0, { shears: 100 });
    const w = new World(board([swap ? back : front, swap ? front : back, snake(rival, 3)], { pantry: false }));
    const ops = w.step();
    expect(of(ops, "cut")).toHaveLength(2);
    expect(crashes(ops)).toEqual([]);
    expect(of(ops, "eat")).toEqual([]);
    expect(w.s[2].cells).toEqual([2, 5, 3, 5, 4, 5]);
    expect(w.s[0].shears).toBe(0);
    expect(w.s[1].shears).toBe(0);
    expect(w.scraps()).toEqual(new Set(["7,5", "8,5", "10,5", "11,5", "12,5"]));
  });

  it("puts one on the floor at a time, for its lifetime, then waits the gap for the next", () => {
    const [f0, f1] = PICKUP_FIRST_SECONDS.map(ticks);
    const [g0, g1] = PICKUP_GAP_SECONDS.map(ticks);
    for (let seed = 1; seed <= 20; seed++) {
      const w = new World(board([], { pickups: true }), seed);
      let last = 0;
      let on = false;
      let appeared = 0;
      for (let n = 1; n <= 1000; n++) {
        const ops = w.step();
        for (const op of ops) {
          if (op.k === "pickup") {
            expect(on).toBe(false);
            const wait = n - last;
            expect(wait).toBeGreaterThanOrEqual(appeared ? g0 : f0);
            expect(wait).toBeLessThanOrEqual(appeared ? g1 : f1);
            expect(op.until).toBe(n + ticks(PICKUP_LIFE_SECONDS));
            expect(PICKUP_KINDS).toContain(op.kind);
            on = true;
            appeared++;
          } else if (op.k === "gone") {
            expect(on).toBe(true);
            expect(n).toBe(w.sim.snapshot().tick);
            on = false;
            last = n;
          }
        }
        if (w.sim.pickup) expect(n).toBeLessThan(w.sim.pickup.until);
      }
      expect(appeared).toBeGreaterThanOrEqual(4);
    }
  });

  it("waits the gap after one is taken", () => {
    const [g0, g1] = PICKUP_GAP_SECONDS.map(ticks);
    for (let seed = 1; seed <= 10; seed++) {
      const w = new World(
        board([snake([4, 5, 3, 5], 1, { ghost: 1000 })], { w: 120, pickups: true, pickup: at(5, 5, "shears") }),
        seed,
      );
      expect(of(w.step(), "take")).toHaveLength(1);
      let next = 0;
      for (let n = 2; !next && n <= g1 + 5; n++) if (of(w.step(), "pickup").length) next = n;
      expect(next - 1).toBeGreaterThanOrEqual(g0);
      expect(next - 1).toBeLessThanOrEqual(g1);
    }
  });

  it("never puts one down with pickups off", () => {
    const w = new World(board([], { pickups: false }), 3);
    expect(of(w.step(2000), "pickup")).toEqual([]);
  });
});

describe("the floor's food", () => {
  it("tops it up one piece every few ticks, to the target", () => {
    const w = new World(board([gone(), gone()], { pantry: false }), 5);
    const at: number[] = [];
    for (let n = 1; n <= 40; n++) if (of(w.step(), "food").length) at.push(n);
    const want: number[] = [];
    for (let k = 0; k < foodTarget(2); k++) want.push(1 + k * foodEvery(2));
    expect(at).toEqual(want);
    expect(w.sim.foodCount).toBe(foodTarget(2));
  });

  it("comes slower to a small field, and no faster than every third tick", () => {
    expect([2, 3, 4, 5, 6, 8].map(foodEvery)).toEqual([7, 5, 4, 3, 3, 3]);
  });

  it("tops it up again after some is eaten", () => {
    const w = new World(board([snake([4, 5, 3, 5], 1)], { food: [5, 5] }));
    expect(w.sim.foodCount).toBe(foodTarget(1));
    const ops = w.step();
    expect(of(ops, "eat")).toHaveLength(1);
    expect(of(ops, "food")).toHaveLength(1);
    expect(w.sim.foodCount).toBe(foodTarget(1));
  });
});

describe("going away", () => {
  it("takes an away snake off the floor on the next tick, and brings it back the respawn time after its player returns", () => {
    const w = new World(board([snake([5, 5, 4, 5], 1), snake([5, 8, 4, 8], 1)], { w: 200 }));
    w.sim.setAway(0, true);
    expect(w.s[0].alive).toBe(true);
    const ops = w.step();
    expect(ops.slice(0, 2)).toEqual([
      { k: "crash", i: 0, by: -1, why: "away", back: 0 },
      { k: "away", i: 0, on: true, back: 0 },
    ]);
    expect(w.s[0]).toMatchObject({ alive: false, away: true, backAt: 0, crashes: 0, cells: [] });
    expect(foodSet(w.sim).has("5,5")).toBe(true);
    expect(w.sim.queueTurn(0, 0)).toBe(false);
    expect(of(w.step(100), "spawn")).toEqual([]);
    w.sim.setAway(0, false);
    const n = w.sim.tick + 1;
    expect(w.step()).toContainEqual({ k: "away", i: 0, on: false, back: n + ticks(RESPAWN_SECONDS) });
    expect(w.s[0].away).toBe(false);
    expect(of(w.step(ticks(RESPAWN_SECONDS) - 1), "spawn")).toEqual([]);
    expect(of(w.step(), "spawn")).toMatchObject([{ i: 0 }]);
    expect(w.s[0].alive).toBe(true);
  });

  it("only marks a snake that's already down, and makes no change for a repeat", () => {
    const w = new World(board([snake([19, 5, 18, 5], 1)]));
    w.step(); // crashes
    w.sim.setAway(0, true);
    expect(w.step()).toEqual([{ k: "away", i: 0, on: true, back: 0 }]);
    expect(w.s[0].crashes).toBe(1);
    w.sim.setAway(0, true);
    expect(w.step(100)).toEqual([]);
    w.sim.setAway(0, false);
    w.sim.setAway(0, true); // the last word counts
    expect(w.step()).toEqual([]);
  });
});

describe("the round", () => {
  it("is over once its ticks are played", () => {
    const w = new World(board([snake([5, 5, 4, 5], 1)], { roundTicks: 3 }));
    w.step(2);
    expect(w.sim.over).toBe(false);
    w.step();
    expect(w.sim.over).toBe(true);
  });

  it("lays each snake out behind its head, cut short by a wall, the rest still to grow", () => {
    const cfg = { ...simConfig(DEFAULT_SETTINGS, 2, 0), w: 20, h: 12, walls: [3, 5] };
    const sim = Sim.create(
      cfg,
      [
        { id: "a", x: 5, y: 5, dir: 1 },
        { id: "b", x: 10, y: 1, dir: 2 },
      ],
      1,
    );
    expect(sim.snakes[0]).toMatchObject({ cells: [5, 5, 4, 5], grow: 2, best: 4 });
    expect(sim.snakes[1]).toMatchObject({ cells: [10, 1, 10, 0], grow: 2 });
    expect(sim.foodCount).toBe(foodTarget(2));
    expectConsistent(sim);
  });
});

describe("a client replaying the frames", () => {
  it("ends up with the server's arena over long seeded rounds that use every rule", () => {
    const seen: Record<string, number> = {};
    const count = (k: string) => (seen[k] = (seen[k] ?? 0) + 1);
    for (let seed = 1; seed <= 30; seed++) {
      const rng = mulberry32(seed);
      const n = 2 + (seed % 7);
      const cfg = simConfig({ ...DEFAULT_SETTINGS, minutes: 1 }, n, seed % LAYOUTS.length);
      const spots = startSpots(n, cfg.w, cfg.h, rng);
      const sim = Sim.create(
        cfg,
        spots.map((s, i) => ({ id: `p${i}`, ...s })),
        seed,
      );
      let client = new Sim(JSON.parse(JSON.stringify(sim.snapshot())));
      while (!sim.over) {
        for (let i = 0; i < n; i++) {
          const s = sim.snakes[i];
          if (rng() < 0.002) sim.setAway(i, !s.away);
          if (!s.alive) continue;
          const ahead = (d: Dir) => sim.blocked(s.cells[0] + DX[d], s.cells[1] + DY[d]);
          // Mostly steer clear; sometimes not, so there are crashes and cuts.
          if ((ahead(s.dir) && rng() < 0.9) || rng() < 0.08) {
            const opts = ([0, 1, 2, 3] as Dir[]).filter((d) => !ahead(d) && d !== opposite(s.dir));
            if (opts.length) sim.queueTurn(i, opts[Math.floor(rng() * opts.length)]);
          }
          if (rng() < 0.03) sim.queueTurn(i, Math.floor(rng() * 4) as Dir);
          // Now and then head for the pickup, so every kind gets taken.
          const pk = sim.pickup;
          if (pk && rng() < 0.2) {
            const dx = pk.x - s.cells[0];
            const dy = pk.y - s.cells[1];
            const d: Dir = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 1 : 3) : dy > 0 ? 2 : 0;
            if (!ahead(d)) sim.queueTurn(i, d);
          }
          // Holding shears, go for a rival's body.
          if (sim.on(s.shears)) {
            const body = ([0, 1, 2, 3] as Dir[]).find(
              (d) =>
                d !== opposite(s.dir) &&
                sim.occ[(s.cells[1] + DY[d]) * cfg.w + s.cells[0] + DX[d]] &&
                !sim.wallAt(s.cells[0] + DX[d], s.cells[1] + DY[d]),
            );
            if (body !== undefined) sim.queueTurn(i, body);
          }
          if (rng() < 0.04) sim.setSprint(i, rng() < 0.6);
        }
        const f = sim.step();
        for (const op of f.e) {
          count(op.k);
          if (op.k === "crash") count(`crash:${op.why}`);
          if (op.k === "take") count(`take:${op.kind}`);
          if (op.k === "shed" && op.food) count("shed:food");
        }
        client.apply(JSON.parse(JSON.stringify(f)));
        if (sim.tick % 20 === 0) expectParity(sim, client);
        // Someone joins half way through.
        if (sim.tick === 200) client = new Sim(JSON.parse(JSON.stringify(sim.snapshot())));
      }
      expectParity(sim, client);
    }
    for (const k of [
      "crash:wall",
      "crash:self",
      "crash:body",
      "crash:head",
      "crash:away",
      "spawn",
      "eat",
      "shed:food",
      "take:ghost",
      "take:freeze",
      "take:shears",
      "cut",
      "gone",
      "away",
    ])
      expect(seen[k] ?? 0, k).toBeGreaterThan(0);
  });
});
