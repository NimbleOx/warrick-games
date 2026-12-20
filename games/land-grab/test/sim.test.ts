import { describe, expect, it } from "vitest";
import { NONE, PICK_SETTLE_TICKS, PICK_TICKS, TUNE } from "../src/shared/constants";
import { getMap, SEA } from "../src/shared/maps";
import type { Ev, Frame } from "../src/shared/protocol";
import { capOf, growthOf } from "../src/shared/rules";
import { Match } from "../src/shared/sim";
import { MatchView } from "../src/shared/view";
import { at, bareBattle, box, drawMap, fingerprint, give, MAP, randomDriver, steps, wire } from "./helpers";

const BRACKWATER = getMap("brackwater");
const cell = (x: number, y: number) => y * BRACKWATER.w + x;

function dist(a: number, b: number, w = BRACKWATER.w): number {
  return Math.hypot((a % w) - (b % w), Math.floor(a / w) - Math.floor(b / w));
}

function events(frames: Frame[]): Ev[] {
  return frames.flatMap((f) => f.e ?? []);
}

/** Step until `done`, at most `limit` ticks. */
function until(m: Match, done: () => boolean, limit = 500): Frame[] {
  const out: Frame[] = [];
  while (!done()) {
    if (out.length >= limit) throw new Error(`not done after ${limit} ticks`);
    out.push(m.step());
  }
  return out;
}

/** Slot 0 holds the mainland's west, slot 1 the rest of it, slot 2 the island; 200 people each. */
function threeNations(): Match {
  const m = bareBattle(MAP, 3);
  give(m, 0, box(MAP, 0, 0, 4, 7));
  give(m, 1, box(MAP, 5, 0, 19, 7));
  give(m, 2, box(MAP, 28, 0, 35, 7));
  for (const x of m.nations) x.pop = 200;
  return m;
}

describe("picking spots", () => {
  const A = cell(28, 32);
  const B = cell(96, 29);

  it("starts the battle a few seconds after everyone has picked, each nation on its patch", () => {
    const m = new Match(BRACKWATER, 2, 3000, 1);
    expect(m.stage).toBe("pick");
    expect(m.pickEnd).toBe(PICK_TICKS);
    expect(m.nations.every((x) => x.alive && x.spawn === -1)).toBe(true);
    steps(m, 10);
    expect(m.pickSpawn(0, A)).toBeNull();
    let f = m.step();
    expect(f.sp).toEqual([A, -1]);
    expect(f.st).toBeUndefined();
    expect(m.pickEnd).toBe(PICK_TICKS);

    expect(m.pickSpawn(1, cell(98, 31))).toBeNull();
    f = m.step();
    expect(m.pickEnd).toBe(12 + PICK_SETTLE_TICKS);
    expect(f.st).toEqual([0, 12 + PICK_SETTLE_TICKS, 0, -1, -1]);
    // Moving a spot doesn't move the start.
    expect(m.pickSpawn(1, B)).toBeNull();
    const before = steps(m, PICK_SETTLE_TICKS - 1);
    expect(m.stage).toBe("pick");
    expect(before.some((x) => x.st)).toBe(false);

    f = m.step();
    expect(m.stage).toBe("battle");
    expect(m.endTick).toBe(m.n + 3000);
    expect(f.st).toEqual([1, m.n, m.n + 3000, -1, -1]);
    for (const [slot, spot] of [
      [0, A],
      [1, B],
    ]) {
      const x = m.nations[slot];
      // Every land cell within startRadius: 21 cells on open land.
      expect(x.cells).toBe(21);
      expect(x.pop).toBe(TUNE.startPop);
      expect(m.owner[spot]).toBe(slot);
      for (let c = 0; c < BRACKWATER.size; c++)
        if (m.owner[c] === slot) expect(dist(c, spot)).toBeLessThanOrEqual(TUNE.startRadius);
    }
    expect(f.c?.length).toBe(2 * 2 + 42);
    expect(m.peaks).toEqual([21, 21]);
  });

  it("refuses a spot too near another, and lets a nation move its own", () => {
    const m = new Match(BRACKWATER, 2, 3000, 1);
    m.pickSpawn(0, A);
    expect(m.pickSpawn(1, cell(30, 34))).toBe("Too close to another nation's spot");
    expect(m.nations[1].spawn).toBe(-1);
    expect(m.pickSpawn(0, cell(30, 34))).toBeNull();
    expect(m.nations[0].spawn).toBe(cell(30, 34));
  });

  it("gives a nation that didn't pick a spot far from the others when time is up", () => {
    const m = new Match(BRACKWATER, 3, 3000, 5);
    m.pickSpawn(0, A);
    m.pickSpawn(1, B);
    steps(m, PICK_TICKS - 1);
    expect(m.stage).toBe("pick");
    const f = m.step();
    expect(m.stage).toBe("battle");
    const s = m.nations[2].spawn;
    expect(f.sp).toEqual([A, B, s]);
    expect(BRACKWATER.terrain[s]).not.toBe(SEA);
    expect(BRACKWATER.regionSize[BRACKWATER.region[s]]).toBeGreaterThanOrEqual(TUNE.minSpawnRegion);
    expect(dist(s, A)).toBeGreaterThanOrEqual(TUNE.spawnGap);
    expect(dist(s, B)).toBeGreaterThanOrEqual(TUNE.spawnGap);
    expect(m.nations[2].cells).toBeGreaterThan(10);
  });

  it("finds room for eight nations that pick nothing", () => {
    for (const seed of [1, 2, 3]) {
      const m = new Match(BRACKWATER, 8, 3000, seed);
      steps(m, PICK_TICKS);
      expect(m.stage).toBe("battle");
      const spots = m.nations.map((x) => x.spawn);
      for (let i = 0; i < 8; i++) {
        expect(m.nations[i].cells).toBeGreaterThanOrEqual(15);
        for (let j = i + 1; j < 8; j++) expect(dist(spots[i], spots[j])).toBeGreaterThanOrEqual(TUNE.spawnGap);
      }
    }
  });
});

describe("people", () => {
  it("grow each tick, faster with more land, up to the cap, and drain over it", () => {
    const m = bareBattle(MAP, 2);
    give(m, 0, box(MAP, 0, 0, 4, 7));
    give(m, 1, box(MAP, 28, 0, 35, 7));
    m.nations[0].pop = 100;
    m.nations[1].pop = 100;
    const g0 = growthOf(m, 0);
    const g1 = growthOf(m, 1);
    expect(g1).toBeGreaterThan(g0);
    m.step();
    expect(m.nations[0].pop).toBeCloseTo(100 + g0 / 10);
    expect(m.nations[1].pop).toBeCloseTo(100 + g1 / 10);

    const cap = capOf(m, 0);
    m.nations[0].pop = cap - 0.001;
    steps(m, 5);
    expect(m.nations[0].pop).toBeLessThanOrEqual(cap);
    expect(m.nations[0].pop).toBeCloseTo(cap, 2);

    m.nations[0].pop = cap + 100;
    m.step();
    expect(m.nations[0].pop).toBeCloseTo(cap + 100 * (1 - TUNE.overCapDecay));
  });

  it("aren't counted while they're out attacking", () => {
    const m = threeNations();
    expect(m.attack(0, 1, 0.5)).toBeNull();
    expect(m.nations[0].pop).toBe(100);
    expect(m.attacks).toEqual([{ from: 0, to: 1, troops: 100 }]);
  });
});

describe("attacks", () => {
  it("take unclaimed land for neutralCost a cell, and send what's left home", () => {
    const m = bareBattle(MAP, 2);
    give(m, 0, box(MAP, 0, 0, 0, 7));
    give(m, 1, box(MAP, 28, 0, 35, 7));
    m.nations[0].pop = 41;
    expect(m.attack(0, NONE, 0.5)).toBeNull();
    expect(m.attacks).toEqual([{ from: 0, to: NONE, troops: 20.5 }]);
    let first = true;
    for (let i = 0; i < 300 && m.attacks.length; i++) {
      const pop = m.nations[0].pop;
      const grow = growthOf(m, 0) / 10;
      const f = m.step();
      if (first) {
        expect(f.a.slice(0, 2)).toEqual([0, NONE]);
        expect(f.e ?? []).toEqual([]);
        first = false;
      }
      if (!m.attacks.length) expect(m.nations[0].pop).toBeCloseTo(pop + grow + 0.5);
    }
    expect(m.attacks).toEqual([]);
    expect(m.nations[0].cells).toBe(8 + 20);
  });

  it("take a rival's cells for enemyBase + defK × their people per cell, which they lose with each", () => {
    const m = bareBattle(MAP, 2);
    give(m, 0, box(MAP, 0, 0, 4, 7));
    give(m, 1, box(MAP, 5, 0, 8, 7));
    m.nations[0].pop = 400;
    m.nations[1].pop = 96;
    expect(m.attack(0, 1, 0.1)).toBeNull();
    const sent = 40;
    expect(m.attacks[0].troops).toBe(sent);
    let paid = 0;
    let taken = 0;
    const frames: Frame[] = [];
    for (let i = 0; i < 300 && m.attacks.length; i++) {
      const cells = m.nations[1].cells;
      const pop = m.nations[1].pop + growthOf(m, 1) / 10;
      const density = pop / cells;
      const cost = TUNE.enemyBase + TUNE.defK * density;
      const troops = m.attacks[0].troops;
      frames.push(m.step());
      const k = cells - m.nations[1].cells;
      taken += k;
      paid += k * cost;
      expect(m.nations[1].pop).toBeCloseTo(pop - k * density * TUNE.defLoss);
      if (m.nations[1].cells) expect(m.nations[1].pop / m.nations[1].cells).toBeCloseTo(density);
      if (m.attacks.length) expect(m.attacks[0].troops).toBeCloseTo(troops - k * cost);
      else expect(troops - k * cost).toBeLessThan(cost);
    }
    expect(taken).toBeGreaterThan(5);
    expect(paid).toBeLessThanOrEqual(sent);
    expect(m.nations[0].cells).toBe(40 + taken);
    expect(events(frames)).toEqual([{ k: "war", from: 0, to: 1 }]);
  });

  it("pay double for hills, and end at once when they can't pay for any cell on the front", () => {
    const map = drawMap(["#^^#####"]);
    const m = bareBattle(map, 2);
    give(m, 0, [at(map, 0, 0)]);
    give(m, 1, [at(map, 7, 0)]);
    m.nations[0].pop = 30;
    expect(m.attack(0, NONE, 0.05)).toBeNull();
    expect(m.attacks[0].troops).toBeCloseTo(1.5);
    const pop = m.nations[0].pop + growthOf(m, 0) / 10;
    m.step();
    expect(m.attacks).toEqual([]);
    expect(m.nations[0].pop).toBeCloseTo(pop + 1.5);
    expect(m.nations[0].cells).toBe(1);

    m.nations[0].pop = 30;
    m.attack(0, NONE, 0.1);
    until(m, () => !m.attacks.length);
    // Three people: one hill for two, then one left can't pay for the next hill.
    expect(m.nations[0].cells).toBe(2);
    expect(m.owner[at(map, 1, 0)]).toBe(0);
  });

  it("add to the attack already under way at the same target", () => {
    const m = threeNations();
    m.attack(0, 1, 0.5);
    m.attack(0, 1, 0.5);
    expect(m.attacks).toEqual([{ from: 0, to: 1, troops: 150 }]);
    const f = m.step();
    expect(events([f])).toEqual([{ k: "war", from: 0, to: 1 }]);
  });

  it("cancel out one for one against an attack the other way", () => {
    const m = threeNations();
    m.nations[0].pop = 100;
    m.nations[1].pop = 100;
    m.attack(0, 1, 0.5);
    m.attack(1, 0, 0.3);
    expect(m.attacks).toEqual([{ from: 0, to: 1, troops: 20 }]);
    expect(m.nations[1].pop).toBe(70);
    m.attack(1, 0, 0.5);
    expect(m.attacks).toEqual([{ from: 1, to: 0, troops: 15 }]);
    m.attack(1, 0, 1);
    expect(m.attacks).toEqual([{ from: 1, to: 0, troops: 50 }]);
    expect(events([m.step()])).toEqual([
      { k: "war", from: 0, to: 1 },
      { k: "war", from: 1, to: 0 },
    ]);
  });

  it("end when they have no front left, and their people go home", () => {
    const m = threeNations();
    m.attack(0, 1, 0.5);
    give(m, NONE, box(MAP, 5, 0, 5, 7));
    const pop = m.nations[0].pop + growthOf(m, 0) / 10;
    m.step();
    expect(m.attacks).toEqual([]);
    expect(m.nations[0].pop).toBeCloseTo(pop + 100);
  });

  it("refuse with the rules' reasons, and a share too small to send", () => {
    const m = threeNations();
    expect(m.attack(0, 2, 0.5)).toBe("You don't share a border with them");
    expect(m.attack(0, 1, Number.NaN)).toBe("Pick how many to send");
    m.nations[0].pop = 10;
    expect(m.attack(0, 1, 0.01)).toBe("Not enough people to send");
    expect(m.attacks).toEqual([]);
    expect(m.nations[0].pop).toBe(10);
    // Shares are kept between MIN_SEND and MAX_SEND.
    m.nations[0].pop = 100;
    m.attack(0, 1, 3);
    expect(m.attacks[0].troops).toBe(100);
  });
});

describe("buildings", () => {
  it("cost people, raise the cap (cities) and go up only where the rules allow", () => {
    const m = threeNations();
    m.nations[0].pop = 390;
    const cap = capOf(m, 0);
    expect(m.build(0, "city", at(MAP, 2, 2))).toBeNull();
    expect(m.nations[0].pop).toBe(390 - TUNE.city.cost);
    expect(capOf(m, 0)).toBe(cap + TUNE.city.cap);
    expect(m.build(0, "city", at(MAP, 2, 5))).toBe(`Need ${TUNE.city.cost + TUNE.city.step} people`);
    expect(m.build(0, "port", at(MAP, 2, 6))).toBe("Ports go on the coast");
    expect(m.build(0, "port", at(MAP, 2, 7))).toBeNull();
    expect(m.build(0, "fort", at(MAP, 3, 3))).toBe("Too close to another building");
    const f = m.step();
    expect(f.bu).toEqual([0, at(MAP, 2, 2), 0, 2, at(MAP, 2, 7), 0]);
    expect(events([f])).toEqual([
      { k: "built", slot: 0, kind: "city", cell: at(MAP, 2, 2) },
      { k: "built", slot: 0, kind: "port", cell: at(MAP, 2, 7) },
    ]);
    expect(m.step().bu).toBeUndefined();
  });

  it("go with their cell, and a nation with no land left is out", () => {
    const m = threeNations();
    give(m, 1, box(MAP, 0, 0, 4, 7));
    give(m, 0, [at(MAP, 4, 3)]);
    m.nations[0].pop = 500;
    m.build(0, "fort", at(MAP, 4, 3));
    m.nations[0].pop = 10;
    m.attack(0, 1, 0.5);
    m.attack(2, 1, 0.5);
    m.nations[1].pop = 400;
    m.attack(1, 0, 0.5);
    const frames = until(m, () => !m.nations[0].alive);
    const f = frames[frames.length - 1];
    expect(m.buildings).toEqual([{ kind: "fort", cell: at(MAP, 4, 3), owner: 1 }]);
    expect(f.bu).toEqual([1, at(MAP, 4, 3), 1]);
    expect(events([f])).toEqual(
      expect.arrayContaining([
        { k: "took", slot: 1, from: 0, kind: "fort", cell: at(MAP, 4, 3) },
        { k: "out", slot: 0, by: 1 },
      ]),
    );
    expect(m.nations[0]).toMatchObject({ alive: false, out: m.n, pop: 0, cells: 0 });
    // Its attacks are gone and attacks on it went home.
    expect(m.attacks.some((a) => a.from === 0 || a.to === 0)).toBe(false);
  });
});

describe("boats", () => {
  /** Slot 1 holds the mainland's east with a port facing the island; the island is unclaimed. */
  function harbour(): Match {
    const m = threeNations();
    give(m, NONE, box(MAP, 28, 0, 35, 7));
    give(m, 2, [at(MAP, 1, 9)]);
    m.buildings.push({ kind: "port", cell: at(MAP, 19, 3), owner: 1 });
    m.nations[1].pop = 500;
    return m;
  }

  it("cross the sea, take the cell they land on and attack on from there", () => {
    const m = harbour();
    expect(m.boat(1, at(MAP, 31, 3), 0.1)).toBeNull();
    const ticks = Math.ceil(9 / TUNE.boatSpeed);
    expect(m.boats).toEqual([{ id: 1, from: 1, src: at(MAP, 19, 3), dest: at(MAP, 28, 3), troops: 50, left: 0, arrive: ticks }]);
    expect(m.nations[1].pop).toBe(450);
    let f = m.step();
    expect(f.bo).toEqual([1, 1, at(MAP, 19, 3), at(MAP, 28, 3), 50, 0, ticks]);
    expect(events([f])).toEqual([{ k: "sail", from: 1, to: NONE, dest: at(MAP, 28, 3) }]);
    steps(m, ticks - 2);
    expect(m.boats).toHaveLength(1);
    f = m.step();
    expect(m.boats).toEqual([]);
    expect(f.bo).toEqual([]);
    expect(m.owner[at(MAP, 28, 3)]).toBe(1);
    expect(events([f])).toContainEqual({ k: "landed", from: 1, to: NONE, dest: at(MAP, 28, 3), ok: true });
    expect(m.attacks).toHaveLength(1);
    expect(m.attacks[0]).toMatchObject({ from: 1, to: NONE });
    until(m, () => !m.attacks.length);
    expect(m.nations[1].cells).toBeGreaterThan(120 + 40);
  });

  it("are beaten off by a coast that costs more than they carry", () => {
    const m = harbour();
    give(m, 2, box(MAP, 28, 0, 35, 7));
    m.nations[2].pop = 400;
    m.buildings.push({ kind: "fort", cell: at(MAP, 31, 3), owner: 2 });
    m.nations[1].pop = 110;
    expect(m.boat(1, at(MAP, 31, 3), 0.1)).toBeNull();
    // Its people are lost: slot 1 has only what it grew.
    let pop = m.nations[1].pop;
    const frames: Frame[] = [];
    while (m.boats.length) {
      pop += growthOf(m, 1) / 10;
      frames.push(m.step());
    }
    expect(events(frames)).toContainEqual({ k: "landed", from: 1, to: 2, dest: at(MAP, 28, 3), ok: false });
    expect(m.owner[at(MAP, 28, 3)]).toBe(2);
    expect(m.attacks).toEqual([]);
    expect(m.nations[1].pop).toBeCloseTo(pop);
  });

  it("join their own nation's people if it holds the coast by the time they land, or a truce partner does", () => {
    const m = harbour();
    m.boat(1, at(MAP, 31, 3), 0.1);
    give(m, 1, [at(MAP, 28, 3)]);
    m.step();
    m.nations[1].pop = 100;
    m.boat(1, at(MAP, 31, 5), 0.5);
    const dest = m.boats[1].dest;
    give(m, 2, [dest]);
    m.truces.push({ a: 1, b: 2, state: "on", by: 1, until: 0 });
    const frames = until(m, () => !m.boats.length);
    expect(events(frames).filter((e) => e.k === "landed")).toEqual([
      { k: "landed", from: 1, to: 1, dest: at(MAP, 28, 3), ok: true },
      { k: "landed", from: 1, to: 2, dest, ok: false },
    ]);
    expect(m.owner[dest]).toBe(2);
    expect(m.attacks).toEqual([]);
  });

  it("go out three at a time at most, with at least minBoat people", () => {
    const m = harbour();
    for (let i = 0; i < 3; i++) expect(m.boat(1, at(MAP, 31, 3), 0.05)).toBeNull();
    expect(m.boat(1, at(MAP, 31, 3), 0.05)).toBe("Three boats are out already");
    const n = harbour();
    n.nations[1].pop = 100;
    expect(n.boat(1, at(MAP, 31, 3), 0.05)).toBe(`A boat needs ${TUNE.minBoat} people`);
    expect(n.boat(1, at(MAP, 10, 3), 0.5)).toBe("That's your own land");
    expect(n.boats).toEqual([]);
  });
});

describe("truces", () => {
  it("are offered, agreed (ending attacks between the two), broken, and over after the warning", () => {
    const m = threeNations();
    m.attack(0, 1, 0.25);
    m.attack(1, 0, 0.1);
    expect(m.attacks).toEqual([{ from: 0, to: 1, troops: 30 }]);
    expect(m.truce(0, 1, "offer")).toBeNull();
    let f = m.step();
    expect(m.truces).toEqual([{ a: 0, b: 1, state: "offer", by: 0, until: TUNE.offerTicks }]);
    expect(f.tr).toEqual([0, 1, 0, 0, TUNE.offerTicks]);
    expect(events([f])).toContainEqual({ k: "truce", op: "offer", a: 0, b: 1, by: 0 });
    // An offer isn't a truce yet.
    expect(m.attacks).toHaveLength(1);

    const troops = m.attacks[0].troops;
    const pop = m.nations[0].pop;
    expect(m.truce(1, 0, "accept")).toBeNull();
    expect(m.truces[0]).toMatchObject({ state: "on", until: 0 });
    expect(m.attacks).toEqual([]);
    expect(m.nations[0].pop).toBeCloseTo(pop + troops);
    expect(m.attack(0, 1, 0.5)).toBe("You have a truce with them");
    expect(m.attack(1, 0, 0.5)).toBe("You have a truce with them");
    f = m.step();
    expect(events([f])).toEqual([{ k: "truce", op: "on", a: 0, b: 1, by: 1 }]);

    expect(m.truce(1, 0, "break")).toBeNull();
    f = m.step();
    expect(m.truces[0]).toMatchObject({ state: "ending", by: 1, until: m.n - 1 + TUNE.breakTicks });
    expect(events([f])).toEqual([{ k: "truce", op: "breaking", a: 0, b: 1, by: 1 }]);
    expect(m.attack(1, 0, 0.1)).toBe("You have a truce with them");
    steps(m, TUNE.breakTicks - 2);
    expect(m.truces).toHaveLength(1);
    f = m.step();
    expect(m.truces).toEqual([]);
    expect(f.tr).toEqual([]);
    expect(events([f])).toEqual([{ k: "truce", op: "over", a: 0, b: 1, by: 1 }]);
    expect(m.attack(1, 0, 0.1)).toBeNull();
  });

  it("run out if nobody answers, and then the asker waits before asking again", () => {
    const m = threeNations();
    m.truce(2, 0, "offer");
    const frames = steps(m, TUNE.offerTicks);
    expect(events(frames)).toContainEqual({ k: "truce", op: "expired", a: 0, b: 2, by: 2 });
    expect(m.truces).toEqual([{ a: 0, b: 2, state: "cool", by: 2, until: m.n + TUNE.reofferTicks }]);
    expect(m.truce(2, 0, "offer")).toBe(`Ask them again in ${TUNE.reofferTicks / 10}s`);
    expect(m.truce(0, 2, "accept")).toBe("They haven't offered a truce");
    // The other side can ask, and asking back agrees.
    expect(m.truce(0, 2, "offer")).toBeNull();
    expect(m.truce(2, 0, "offer")).toBeNull();
    expect(m.truces[0]).toMatchObject({ state: "on", by: 0 });
    expect(events([m.step()]).map((e) => e.k === "truce" && e.op)).toEqual(["offer", "on"]);
  });

  it("can be turned down, or taken back, and the cooling-off passes", () => {
    const m = threeNations();
    m.truce(0, 1, "offer");
    expect(m.truce(1, 0, "decline")).toBeNull();
    expect(m.truces[0]).toMatchObject({ state: "cool", by: 0 });
    m.truce(1, 2, "offer");
    expect(m.truce(1, 2, "decline")).toBeNull();
    expect(m.truces[1]).toMatchObject({ state: "cool", by: 1 });
    expect(events([m.step()]).filter((e) => e.k === "truce" && e.op === "declined")).toHaveLength(2);
    steps(m, TUNE.reofferTicks);
    expect(m.truces).toEqual([]);
    expect(m.truce(0, 1, "offer")).toBeNull();
  });

  it("end with a nation that's out", () => {
    const m = threeNations();
    m.truce(0, 2, "offer");
    m.truce(2, 0, "accept");
    give(m, 1, box(MAP, 0, 0, 4, 6));
    m.nations[1].pop = 600;
    m.attack(1, 0, 1);
    until(m, () => !m.nations[0].alive);
    expect(m.truces).toEqual([]);
  });
});

describe("the end", () => {
  it("comes at once for a nation holding WIN_SHARE of the land", () => {
    const m = bareBattle(MAP, 2);
    give(m, 0, box(MAP, 0, 0, 17, 7));
    give(m, 0, box(MAP, 0, 9, 2, 10));
    give(m, 1, box(MAP, 28, 0, 35, 7));
    m.nations[0].pop = 400;
    m.attack(0, NONE, 1);
    const frames = until(m, () => m.stage === "over");
    expect(m.reason).toBe("domination");
    expect(m.winner).toBe(0);
    expect(m.nations[0].cells).toBeGreaterThanOrEqual(0.7 * MAP.landCells);
    expect(frames[frames.length - 1].st).toEqual([2, m.pickEnd, m.endTick, 0, 0]);
    // What was under way went home, and nothing moves after.
    expect(m.attacks).toEqual([]);
    const pop = m.nations[0].pop;
    const f = m.step();
    expect(m.nations[0].pop).toBe(pop);
    expect(f.st).toBeUndefined();
  });

  it("comes when one nation is left", () => {
    const m = threeNations();
    give(m, 1, box(MAP, 0, 0, 4, 6));
    give(m, NONE, box(MAP, 28, 0, 35, 7));
    m.nations[1].pop = 600;
    m.attack(1, 0, 1);
    until(m, () => m.stage === "over");
    expect(m.reason).toBe("last");
    expect(m.winner).toBe(1);
    expect(m.nations.map((x) => x.alive)).toEqual([false, true, false]);
  });

  it("comes with the clock: the most land wins, then the most people", () => {
    const m = threeNations();
    m.endTick = 5;
    steps(m, 4);
    expect(m.stage).toBe("battle");
    m.step();
    expect(m.reason).toBe("clock");
    expect(m.winner).toBe(1);

    const tie = bareBattle(MAP, 2);
    tie.endTick = 1;
    give(tie, 0, box(MAP, 0, 0, 4, 7));
    give(tie, 1, box(MAP, 28, 0, 32, 7));
    tie.nations[0].pop = 50;
    tie.nations[1].pop = 60;
    tie.step();
    expect(tie.winner).toBe(1);
  });

  it("comes when the match is abandoned", () => {
    const m = threeNations();
    m.abandon();
    const f = m.step();
    expect(m.stage).toBe("over");
    expect(m.winner).toBe(-1);
    expect(f.st).toEqual([2, m.pickEnd, m.endTick, -1, 3]);
  });
});

describe("snapshots", () => {
  it("bring back the same match", () => {
    const m = new Match(BRACKWATER, 6, 3000, 3);
    const drive = randomDriver(m, 4, 1);
    for (let i = 0; i < 900; i++) {
      drive();
      m.step();
    }
    expect(m.stage).toBe("battle");
    expect(m.buildings.length + m.boats.length + m.truces.length).toBeGreaterThan(0);
    const snap = wire(m.snapshot());
    const back = Match.fromSnapshot(snap, 99);
    expect(back.snapshot()).toEqual(snap);
    expect(fingerprint(back)).toBe(fingerprint(m));
    expect(back.peaks).toEqual(m.peaks);

    // It carries on, and a client made from the same snapshot follows it.
    const view = new MatchView(snap);
    const more = randomDriver(back, 5, 0);
    for (let i = 0; i < 600 && back.stage !== "over"; i++) {
      more();
      expect(view.apply(wire(back.step())).ok).toBe(true);
    }
    expect(fingerprint(view)).toBe(fingerprint(back));
  });

  it("bring back a match that was still picking spots", () => {
    const m = new Match(BRACKWATER, 3, 1200, 3);
    m.pickSpawn(0, cell(28, 32));
    steps(m, 20);
    const back = Match.fromSnapshot(wire(m.snapshot()), 8, 1200);
    expect(back.stage).toBe("pick");
    expect(back.nations.map((x) => x.spawn)).toEqual([cell(28, 32), -1, -1]);
    steps(back, PICK_TICKS);
    expect(back.stage).toBe("battle");
    expect(back.endTick - back.pickEnd).toBe(1200);
  });
});
