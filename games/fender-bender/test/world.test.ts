import { describe, expect, it } from "vitest";
import { drive, newPilot } from "../src/shared/ai";
import { COUNTDOWN_TICKS, RESPAWN_TICKS } from "../src/shared/constants";
import {
  CAUSE_RAM,
  EV_END,
  EV_GO,
  EV_HIT,
  EV_KO,
  EV_RESPAWN,
  ITEM_MINE,
  ITEM_NONE,
  ITEM_ROCKET,
  TUNE,
  addKart,
  furthestSpawn,
  hitKart,
  isAlive,
  isOver,
  newWorld,
  packInput,
  removeKart,
  stepWorld,
  ticksLeft,
  type World,
} from "../src/shared/sim";
import { OPEN, TOP_DECK, ofKind, place, run, started } from "./helpers";

const GAS = packInput(0, true, false, false);

describe("hits", () => {
  it("take a heart and make the kart safe for 0.75 s", () => {
    const w = started([0, 1]);
    const k = place(w, 0, 1200, 750, 0);
    hitKart(w, k, 1, CAUSE_RAM);
    expect(k.hearts).toBe(2);
    expect(k.safe).toBe(TUNE.safeTicks);
    expect(k.hitBy).toBe(1);
    hitKart(w, k, 1, CAUSE_RAM);
    expect(k.hearts).toBe(2);
    run(w, TUNE.safeTicks, []);
    expect(k.safe).toBe(0);
    hitKart(w, k, 1, ITEM_ROCKET);
    expect(k.hearts).toBe(1);
  });

  it("wreck a kart on its last heart: a point for whoever did it", () => {
    const w = started([0, 1]);
    const k = place(w, 0, 1200, 750, 0);
    k.hearts = 1;
    k.item = ITEM_MINE;
    hitKart(w, k, 1, ITEM_ROCKET);
    expect(w.events).toContainEqual([EV_KO, 0, 1, ITEM_ROCKET]);
    expect(k.down).toBe(RESPAWN_TICKS);
    expect(k.wrecks).toBe(1);
    expect(k.item).toBe(ITEM_NONE);
    expect(w.karts[1]!.kos).toBe(1);
    expect(isAlive(k)).toBe(false);
  });

  it("can't touch a wrecked kart", () => {
    const w = started([0, 1]);
    const k = place(w, 0, 1200, 750, 0);
    k.down = 50;
    hitKart(w, k, 1, ITEM_ROCKET);
    expect(k.hearts).toBe(3);
    expect(w.events).toEqual([]);
  });
});

describe("wrecks", () => {
  it("leave the kart still, then bring it back after 2.5 s at the spawn point furthest from everyone", () => {
    const w = started([0, 1, 2]);
    // Two karts in the top left: the furthest spawn is the bottom right corner.
    place(w, 1, 300, 300, 0);
    place(w, 2, 500, 200, 0);
    const k = place(w, 0, 1200, 750, 0);
    k.hearts = 1;
    hitKart(w, k, 1, CAUSE_RAM);
    w.events = [];
    run(w, RESPAWN_TICKS - 1, [GAS]);
    expect(k.x).toBe(1200);
    expect(k.down).toBe(1);
    const events = run(w, 1, [GAS]);
    const sp = furthestSpawn(w, 0);
    expect(ofKind(events, EV_RESPAWN)).toEqual([[EV_RESPAWN, 0, sp.x, sp.y]]);
    expect(sp.x).toBeGreaterThan(2000);
    expect(sp.y).toBeGreaterThan(1300);
    expect([k.x, k.y, k.a]).toEqual([sp.x, sp.y, sp.a]);
    expect(k.hearts).toBe(3);
    expect(k.item).toBe(ITEM_NONE);
    expect(k.safe).toBe(TUNE.respawnSafe);
    // Safe for 2 s.
    hitKart(w, k, 1, ITEM_ROCKET);
    expect(k.hearts).toBe(3);
  });

  it("pick the spawn whose nearest kart is furthest away", () => {
    const w = started([0, 1, 2, 3]);
    place(w, 1, 1200, 110, 0);
    place(w, 2, 1200, 1390, 0);
    place(w, 3, 180, 750, 0);
    const sp = furthestSpawn(w, 0);
    const near = (x: number, y: number) => Math.min(...[1, 2, 3].map((s) => Math.hypot(w.karts[s]!.x - x, w.karts[s]!.y - y)));
    for (const o of OPEN.spawns) expect(near(o.x, o.y)).toBeLessThanOrEqual(near(sp.x, sp.y));
    expect(sp.x).toBeGreaterThan(2000);
  });
});

describe("the round's clock", () => {
  it("moves nothing before go, then says go", () => {
    const w = newWorld(OPEN, [0, 1], 3, 600);
    const before = JSON.stringify(w.karts);
    const events: number[][] = [];
    for (let t = 0; t < COUNTDOWN_TICKS; t++) {
      stepWorld(w, [GAS, packInput(1, true, false, true)]);
      events.push(...w.events);
      w.events = [];
    }
    expect(w.tick).toBe(w.go);
    expect(events).toEqual([[EV_GO]]);
    // Only what was held (so use held through the countdown isn't a press).
    const after = JSON.parse(JSON.stringify(w.karts));
    for (const k of after) if (k) k.last = 0;
    expect(JSON.stringify(after)).toBe(before);
    run(w, 1, [GAS]);
    expect(w.karts[0]!.vx ** 2 + w.karts[0]!.vy ** 2).toBeGreaterThan(0);
  });

  it("moves nothing from the end on, and says so once", () => {
    const w = started([0], OPEN, 1, 120);
    expect(ticksLeft(w)).toBe(120);
    const events = run(w, 120, [GAS]);
    expect(isOver(w)).toBe(true);
    expect(ofKind(events, EV_END).length).toBe(1);
    const frozen = JSON.stringify(w);
    expect(run(w, 30, [GAS])).toEqual([]);
    expect(JSON.stringify(w)).toBe(frozen);
    expect(ticksLeft(w)).toBe(0);
  });
});

describe("karts coming and going", () => {
  it("adds a kart mid-round at the furthest spawn, safe, and takes one out with its Bangers and rockets", () => {
    const w = started([0, 1]);
    place(w, 0, 300, 300, 0);
    place(w, 1, 400, 300, 0);
    const k = addKart(w, 5);
    expect(w.karts[5]).toBe(k);
    expect(k.safe).toBe(TUNE.respawnSafe);
    expect(k.x).toBeGreaterThan(2000);
    w.mines.push({ id: 1, owner: 1, x: 900, y: 900, arm: 0, life: 100 });
    w.rockets.push({ id: 2, owner: 1, x: 900, y: 600, a: 0, life: 100 });
    w.mines.push({ id: 3, owner: 0, x: 900, y: 1000, arm: 0, life: 100 });
    removeKart(w, 1);
    expect(w.karts[1]).toBeNull();
    expect(w.mines.map((m) => m.id)).toEqual([3]);
    expect(w.rockets).toEqual([]);
    run(w, 10, []);
  });
});

/** A round of CPU stubs: the same seed and pilot seeds every time. */
function cpuRound(seed: number, ticks: number): World {
  const w = newWorld(TOP_DECK, [0, 1, 2, 3, 4, 5], seed, 60 * 60);
  const pilots = w.karts.map((k, i) => (k ? newPilot("normal", 1000 + i) : null));
  for (let t = 0; t < ticks; t++) {
    stepWorld(
      w,
      pilots.map((p, i) => (p ? drive(p, w, i) : 0)),
    );
    w.events = [];
  }
  return w;
}

describe("determinism", () => {
  it("gives the same round from the same seed and inputs", () => {
    const a = cpuRound(42, 3000);
    const b = cpuRound(42, 3000);
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    // Something happened in it.
    expect(a.karts.some((k) => k && (k.hearts < 3 || k.wrecks > 0 || k.item !== ITEM_NONE))).toBe(true);
  });

  it("deals the spawn points by the seed", () => {
    const deal = (seed: number) =>
      JSON.stringify(newWorld(TOP_DECK, [0, 1, 2, 3, 4, 5, 6, 7], seed, 60).karts.map((k) => [k!.x, k!.y]));
    expect(deal(5)).toBe(deal(5));
    const deals = new Set([1, 2, 3, 4, 5, 6].map(deal));
    expect(deals.size).toBeGreaterThan(1);
    // Every kart on its own spawn point.
    const w = newWorld(TOP_DECK, [0, 1, 2, 3, 4, 5, 6, 7], 9, 60);
    const spots = new Set(w.karts.map((k) => `${k!.x},${k!.y}`));
    expect(spots.size).toBe(8);
  });
});

describe("the hit event", () => {
  it("says who, by whom, how, and the hearts left", () => {
    const w = started([0, 1]);
    const k = place(w, 0, 1200, 750, 0);
    hitKart(w, k, 1, ITEM_MINE);
    expect(ofKind(w.events, EV_HIT)).toEqual([[EV_HIT, 0, 1, ITEM_MINE, 2, 0]]);
  });
});
