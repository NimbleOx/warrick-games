import { describe, expect, it } from "vitest";
import { MAX_NATIONS, NONE, TUNE } from "../src/shared/constants";
import type { BuildingKind } from "../src/shared/protocol";
import {
  atPeace,
  attackError,
  boatLanding,
  borders,
  buildCost,
  buildError,
  capOf,
  cellCost,
  countOf,
  densityOf,
  fortCover,
  growthOf,
  seaRoute,
  spawnError,
  truceError,
  truceOf,
} from "../src/shared/rules";
import { Match } from "../src/shared/sim";
import { at, bareBattle, box, give, MAP } from "./helpers";

/** Slot 0 holds the mainland's west, slot 1 the rest of it, slot 2 the island. */
function threeNations(): Match {
  const m = bareBattle(MAP, 3);
  give(m, 0, box(MAP, 0, 0, 4, 7));
  give(m, 1, box(MAP, 5, 0, 19, 7));
  give(m, 2, box(MAP, 28, 0, 35, 7));
  for (const x of m.nations) x.pop = 200;
  return m;
}

describe("people", () => {
  it("caps a nation by its land and its cities", () => {
    const m = bareBattle(MAP, 2);
    give(m, 0, box(MAP, 0, 0, 4, 7));
    expect(capOf(m, 0)).toBe(TUNE.capBase + 40 * TUNE.capPerCell);
    m.buildings.push({ kind: "city", cell: at(MAP, 1, 1), owner: 0 }, { kind: "city", cell: at(MAP, 1, 5), owner: 1 });
    expect(countOf(m, 0, "city")).toBe(1);
    expect(capOf(m, 0)).toBe(TUNE.capBase + 40 * TUNE.capPerCell + TUNE.city.cap);
  });

  it("grows faster with more land and slows as it fills", () => {
    const m = bareBattle(MAP, 2);
    give(m, 0, box(MAP, 0, 0, 4, 7));
    m.nations[0].pop = 100;
    const cap = capOf(m, 0);
    expect(growthOf(m, 0)).toBeCloseTo((TUNE.growBase + TUNE.growPerCell * 40) * (1 - 100 / cap));
    m.nations[0].pop = 300;
    expect(growthOf(m, 0)).toBeLessThan((TUNE.growBase + TUNE.growPerCell * 40) * (1 - 100 / cap));
    // A city grows people like growCells more cells.
    m.nations[0].pop = 100;
    m.buildings.push({ kind: "city", cell: at(MAP, 1, 1), owner: 0 });
    const withCity = capOf(m, 0);
    expect(growthOf(m, 0)).toBeCloseTo((TUNE.growBase + TUNE.growPerCell * (40 + TUNE.city.growCells)) * (1 - 100 / withCity));
  });

  it("drains people over the cap", () => {
    const m = bareBattle(MAP, 2);
    give(m, 0, box(MAP, 0, 0, 4, 7));
    const cap = capOf(m, 0);
    m.nations[0].pop = cap + 50;
    expect(growthOf(m, 0)).toBeCloseTo(-50 * TUNE.overCapDecay * 10);
  });

  it("counts people per cell", () => {
    const m = bareBattle(MAP, 2);
    give(m, 0, box(MAP, 0, 0, 4, 7));
    m.nations[0].pop = 80;
    expect(densityOf(m, 0)).toBe(2);
    expect(densityOf(m, 1)).toBe(0);
  });

  it("charges more for each building of a kind a nation already has", () => {
    const m = bareBattle(MAP, 2);
    expect(buildCost(m, 0, "city")).toBe(TUNE.city.cost);
    m.buildings.push(
      { kind: "city", cell: 0, owner: 0 },
      { kind: "city", cell: 1, owner: 0 },
      { kind: "fort", cell: 2, owner: 0 },
    );
    expect(buildCost(m, 0, "city")).toBe(TUNE.city.cost + 2 * TUNE.city.step);
    expect(buildCost(m, 0, "fort")).toBe(TUNE.fort.cost + TUNE.fort.step);
    expect(buildCost(m, 0, "port")).toBe(TUNE.port.cost);
    expect(buildCost(m, 1, "city")).toBe(TUNE.city.cost);
  });
});

describe("land", () => {
  it("counts the cell sides a nation shares with each neighbour and with unclaimed land", () => {
    const m = bareBattle(MAP, 3);
    give(m, 0, box(MAP, 0, 0, 4, 7));
    give(m, 1, box(MAP, 5, 0, 9, 7));
    const b0 = borders(m, 0);
    expect(b0).toHaveLength(MAX_NATIONS + 1);
    expect(b0[1]).toBe(8);
    expect(b0[MAX_NATIONS]).toBe(0);
    const b1 = borders(m, 1);
    expect(b1[0]).toBe(8);
    // Hills are land too; the sea isn't.
    expect(b1[MAX_NATIONS]).toBe(8);
    expect(b1[2]).toBe(0);
  });

  it("prices cells: unclaimed, a rival's by their people per cell, hills, forts", () => {
    const m = bareBattle(MAP, 2);
    give(m, 1, box(MAP, 5, 0, 9, 7));
    m.nations[1].pop = 80; // 2 a cell
    let cover = fortCover(m);
    expect(cellCost(m, at(MAP, 12, 0), cover)).toBe(TUNE.neutralCost);
    expect(cellCost(m, at(MAP, 10, 3), cover)).toBe(TUNE.neutralCost * TUNE.hillMult);
    const rival = TUNE.enemyBase + TUNE.defK * 2;
    expect(cellCost(m, at(MAP, 5, 0), cover)).toBeCloseTo(rival);
    expect(cellCost(m, at(MAP, 9, 3), cover)).toBeCloseTo(rival * TUNE.hillMult);

    // A fort covers its owner's cells within fortRadius, and only its owner's.
    give(m, 0, box(MAP, 0, 0, 4, 7));
    m.nations[0].pop = 40;
    m.buildings.push({ kind: "fort", cell: at(MAP, 7, 1), owner: 1 });
    cover = fortCover(m);
    expect(cover[at(MAP, 5, 0)]).toBe(1 << 1);
    expect(cellCost(m, at(MAP, 5, 0), cover)).toBeCloseTo(rival * TUNE.fortMult);
    expect(cellCost(m, at(MAP, 9, 3), cover)).toBeCloseTo(rival * TUNE.hillMult * TUNE.fortMult);
    expect(cellCost(m, at(MAP, 5, 7), cover)).toBeCloseTo(rival);
    expect(cellCost(m, at(MAP, 4, 1), cover)).toBeCloseTo(TUNE.enemyBase + TUNE.defK * 1);
    expect(cellCost(m, at(MAP, 11, 1), cover)).toBe(TUNE.neutralCost);
  });
});

describe("truces", () => {
  it("finds the truce between two nations either way round, and knows which are peace", () => {
    const m = bareBattle(MAP, 3);
    m.truces.push({ a: 0, b: 2, state: "offer", by: 0, until: 200 });
    expect(truceOf(m, 2, 0)).toBe(m.truces[0]);
    expect(truceOf(m, 0, 1)).toBeUndefined();
    for (const [state, peace] of [
      ["offer", false],
      ["on", true],
      ["ending", true],
      ["cool", false],
    ] as const) {
      m.truces[0].state = state;
      expect(atPeace(m, 0, 2)).toBe(peace);
    }
    expect(atPeace(m, 0, NONE)).toBe(false);
  });
});

describe("refusals", () => {
  it("says why a spot can't be picked", () => {
    const m = new Match(MAP, 3, 1000, 1);
    expect(spawnError(m, 5, at(MAP, 3, 3))).toBe("You're not in this match");
    expect(spawnError(m, 0, at(MAP, 22, 0))).toBe("Pick a spot on land");
    expect(spawnError(m, 0, -4)).toBe("Pick a spot on land");
    expect(spawnError(m, 0, at(MAP, 1, 9))).toBe("That island is too small to start on");
    expect(spawnError(m, 0, at(MAP, 3, 3))).toBeNull();
    m.pickSpawn(0, at(MAP, 3, 3));
    expect(spawnError(m, 1, at(MAP, 10, 3))).toBe("Too close to another nation's spot");
    expect(spawnError(m, 1, at(MAP, 16, 3))).toBeNull();
    expect(spawnError(m, 0, at(MAP, 4, 3))).toBeNull();
    expect(spawnError(m, 2, at(MAP, 31, 3))).toBeNull();
    m.stage = "battle";
    expect(spawnError(m, 1, at(MAP, 16, 3))).toBe("Spots are picked at the start");
  });

  it("says why an attack can't go", () => {
    const m = threeNations();
    expect(attackError(m, 0, 1)).toBeNull();
    expect(attackError(m, 9, 1)).toBe("You're not in this match");
    expect(attackError(m, 0, 0)).toBe("That's your own land");
    expect(attackError(m, 0, 7)).toBe("Pick a neighbour to attack");
    expect(attackError(m, 0, 2)).toBe("You don't share a border with them");
    expect(attackError(m, 0, NONE)).toBe("You don't border any unclaimed land");
    m.truces.push({ a: 0, b: 1, state: "on", by: 0, until: 0 });
    expect(attackError(m, 0, 1)).toBe("You have a truce with them");
    m.truces[0].state = "ending";
    expect(attackError(m, 1, 0)).toBe("You have a truce with them");
    m.truces = [];
    m.nations[0].pop = 0.5;
    expect(attackError(m, 0, 1)).toBe("You have no people to send");
    give(m, 1, box(MAP, 19, 0, 19, 7));
    give(m, NONE, box(MAP, 6, 0, 18, 7));
    give(m, 0, box(MAP, 5, 0, 5, 7));
    m.nations[0].pop = 10;
    expect(attackError(m, 0, NONE)).toBeNull();
    give(m, 0, box(MAP, 28, 0, 35, 7));
    expect(m.nations[2].alive).toBe(false);
    expect(attackError(m, 0, 2)).toBe("They're out");
    expect(attackError(m, 2, 0)).toBe("You're out");
    m.stage = "pick";
    expect(attackError(m, 0, 1)).toBe("Wait for the battle to start");
    m.stage = "over";
    expect(attackError(m, 0, 1)).toBe("The match is over");
  });

  it("says why a building can't go up", () => {
    const m = threeNations();
    m.nations[0].pop = 100;
    expect(buildError(m, 0, "tower" as BuildingKind, at(MAP, 2, 2))).toBe("Pick something to build");
    expect(buildError(m, 0, "city", at(MAP, 6, 2))).toBe("Build on your own land");
    expect(buildError(m, 0, "city", at(MAP, 22, 2))).toBe("Build on your own land");
    expect(buildError(m, 0, "city", at(MAP, 2, 2))).toBe(`Need ${TUNE.city.cost} people`);
    expect(buildError(m, 0, "fort", at(MAP, 2, 2))).toBeNull();
    expect(buildError(m, 0, "port", at(MAP, 2, 2))).toBe("Ports go on the coast");
    m.nations[0].pop = 500;
    expect(buildError(m, 0, "port", at(MAP, 0, 3))).toBeNull();
    m.buildings.push({ kind: "city", cell: at(MAP, 2, 2), owner: 0 });
    expect(buildError(m, 0, "fort", at(MAP, 3, 3))).toBe("Too close to another building");
    expect(buildError(m, 0, "fort", at(MAP, 4, 4))).toBe("Too close to another building");
    expect(buildError(m, 0, "fort", at(MAP, 2, 5))).toBeNull();
    // Another nation's building counts too.
    m.buildings.push({ kind: "fort", cell: at(MAP, 5, 6), owner: 1 });
    expect(buildError(m, 0, "fort", at(MAP, 4, 6))).toBe("Too close to another building");
    m.nations[0].pop = 200;
    expect(buildError(m, 0, "city", at(MAP, 2, 5))).toBe(`Need ${TUNE.city.cost + TUNE.city.step} people`);
    m.stage = "over";
    expect(buildError(m, 0, "fort", at(MAP, 2, 5))).toBe("The match is over");
  });

  it("says why a truce can't be offered, answered or broken", () => {
    const m = threeNations();
    expect(truceError(m, 0, 0, "offer")).toBe("Pick another nation");
    expect(truceError(m, 0, 6, "offer")).toBe("Pick another nation");
    expect(truceError(m, 0, 1, "offer")).toBeNull();
    expect(truceError(m, 0, 2, "offer")).toBeNull();
    expect(truceError(m, 0, 1, "accept")).toBe("They haven't offered a truce");
    expect(truceError(m, 0, 1, "decline")).toBe("There's no offer to turn down");
    expect(truceError(m, 0, 1, "break")).toBe("You have no truce with them");
    expect(truceError(m, 0, 1, "nap" as "offer")).toBe("Pick what to do");

    m.truces.push({ a: 0, b: 1, state: "offer", by: 0, until: 200 });
    expect(truceError(m, 0, 1, "offer")).toBe("You've offered already");
    expect(truceError(m, 0, 1, "accept")).toBe("They haven't answered yet");
    expect(truceError(m, 0, 1, "decline")).toBeNull();
    expect(truceError(m, 1, 0, "accept")).toBeNull();
    expect(truceError(m, 1, 0, "offer")).toBeNull();
    expect(truceError(m, 1, 0, "decline")).toBeNull();

    m.truces[0].state = "on";
    expect(truceError(m, 0, 1, "offer")).toBe("You have a truce with them");
    expect(truceError(m, 1, 0, "accept")).toBe("You have a truce with them");
    expect(truceError(m, 1, 0, "break")).toBeNull();

    m.truces[0].state = "ending";
    expect(truceError(m, 0, 1, "offer")).toBe("Your truce with them is ending");
    expect(truceError(m, 1, 0, "break")).toBe("Your truce is ending already");

    m.truces[0] = { a: 0, b: 1, state: "cool", by: 0, until: 150 };
    m.n = 20;
    expect(truceError(m, 0, 1, "offer")).toBe("Ask them again in 13s");
    expect(truceError(m, 1, 0, "offer")).toBeNull();

    give(m, 1, box(MAP, 28, 0, 35, 7));
    expect(truceError(m, 0, 2, "offer")).toBe("They're out");
    m.stage = "pick";
    expect(truceError(m, 0, 1, "offer")).toBe("Wait for the battle to start");
  });
});

describe("boats", () => {
  function withPort(): Match {
    const m = threeNations();
    give(m, NONE, box(MAP, 28, 0, 35, 7));
    m.buildings.push({ kind: "port", cell: at(MAP, 19, 3), owner: 1 });
    return m;
  }

  it("lands on the nearest coast held by whoever holds the cell aimed at, then by the shortest crossing", () => {
    const m = withPort();
    const landing = boatLanding(m, 1, at(MAP, 31, 3));
    expect(landing).toEqual({ dest: at(MAP, 28, 3), src: at(MAP, 19, 3), dist: 9, ticks: Math.ceil(9 / TUNE.boatSpeed) });
    // Aimed at a coast, it lands right there.
    expect(boatLanding(m, 1, at(MAP, 35, 5))).toMatchObject({ dest: at(MAP, 35, 5) });
    // Aimed past landReach from any coast it can reach: nothing.
    give(m, 0, box(MAP, 28, 0, 35, 7));
    give(m, 2, [at(MAP, 31, 3)]);
    expect(boatLanding(m, 1, at(MAP, 31, 3))).toBe("Nothing near there can be reached by sea");
  });

  it("only lands on coast held by the same nation", () => {
    const m = withPort();
    give(m, 2, box(MAP, 28, 0, 28, 7));
    // Aimed at unclaimed land beside slot 2's strip: the nearest unclaimed coast is past it.
    const landing = boatLanding(m, 1, at(MAP, 29, 3));
    expect(typeof landing).toBe("object");
    if (typeof landing === "object") {
      expect(m.owner[landing.dest]).toBe(NONE);
      expect(MAP.coast[landing.dest]).toBe(1);
    }
    expect(boatLanding(m, 1, at(MAP, 28, 3))).toMatchObject({ dest: at(MAP, 28, 3) });
  });

  it("says why a boat can't go", () => {
    const m = withPort();
    expect(boatLanding(m, 0, at(MAP, 31, 3))).toBe("Build a port first");
    expect(boatLanding(m, 1, at(MAP, 24, 3))).toBe("Aim at land");
    expect(boatLanding(m, 1, at(MAP, 10, 3))).toBe("That's your own land");
    give(m, 2, box(MAP, 28, 0, 35, 7));
    m.truces.push({ a: 1, b: 2, state: "on", by: 1, until: 0 });
    expect(boatLanding(m, 1, at(MAP, 31, 3))).toBe("You have a truce with them");
    m.truces = [];
    for (let i = 0; i < TUNE.maxBoats; i++)
      m.boats.push({ id: i + 1, from: 1, src: 0, dest: 0, troops: 10, left: 0, arrive: 99 });
    expect(boatLanding(m, 1, at(MAP, 31, 3))).toBe("Three boats are out already");
    m.boats = [];
    // Slot 0 holds only cells away from the sea.
    give(m, 1, box(MAP, 0, 0, 4, 7));
    give(m, 0, box(MAP, 11, 2, 14, 5));
    expect(boatLanding(m, 1, at(MAP, 12, 3))).toBe("Nothing near there can be reached by sea");
  });

  it("routes a boat over the sea from beside its port to beside where it lands", () => {
    const src = at(MAP, 19, 3);
    const dest = at(MAP, 28, 3);
    const route = seaRoute(MAP, src, dest);
    expect(route).toHaveLength(8);
    const next = (a: number, b: number) => Math.abs(a - b) === 1 || Math.abs(a - b) === MAP.w;
    expect(next(route[0], src)).toBe(true);
    expect(next(route[route.length - 1], dest)).toBe(true);
    for (let i = 1; i < route.length; i++) expect(next(route[i - 1], route[i])).toBe(true);
    for (const c of route) expect(MAP.terrain[c]).toBe(0);
    // A route round the island to its far side.
    const far = seaRoute(MAP, src, at(MAP, 35, 3));
    expect(far.length).toBeGreaterThan(8);
    expect(next(far[far.length - 1], at(MAP, 35, 3))).toBe(true);
  });
});
