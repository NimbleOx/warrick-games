import { mulberry32 } from "@warrick/kit/shared/rng";
import { describe, expect, it } from "vitest";
import {
  CELLS,
  FLEET_CELLS,
  HIT,
  MISS,
  SHIPS,
  UNKNOWN,
  afloat,
  cellAt,
  cellName,
  cleanFleet,
  fire,
  fleetError,
  newBoard,
  openHits,
  placementError,
  randomFleet,
  shipCells,
  shotError,
  shotsAfter,
  turnShots,
  type Board,
  type Fleet,
  type Placement,
  type ShotResult,
} from "../src/shared/rules";

/** A cell from its name, "A1" to "J10". */
const at = (name: string) => cellAt(name.charCodeAt(0) - 65, Number(name.slice(1)) - 1);
const cells = (names: string) => names.split(" ").map(at);

// Kraken A1–E1, Narwhal A2–D2 (touching it), Barracuda J1–J3, Stingray F6–F8, Minnow I10–J10.
const FLEET: Fleet = [
  { x: 0, y: 0, v: false },
  { x: 0, y: 1, v: false },
  { x: 9, y: 0, v: true },
  { x: 5, y: 5, v: true },
  { x: 8, y: 9, v: false },
];

const CLASSIC = { hitAgain: false, salvo: false };
const HIT_AGAIN = { hitAgain: true, salvo: false };
const SALVO = { hitAgain: false, salvo: true };

function with1(ship: number, p: Placement): Fleet {
  return FLEET.map((q, i) => (i === ship ? p : q));
}

function fireAll(board: Board, names: string): ShotResult[] {
  return cells(names).map((c) => fire(board, FLEET, c));
}

const result = (hit: boolean, won = false): ShotResult => ({ cell: 0, hit, sunk: null, won });

describe("the grid", () => {
  it("names squares A1 to J10, A1 top left", () => {
    expect(cellName(0)).toBe("A1");
    expect(cellName(9)).toBe("J1");
    expect(cellName(10)).toBe("A2");
    expect(cellName(CELLS - 1)).toBe("J10");
    expect(cellName(cellAt(4, 6))).toBe("E7");
    for (let c = 0; c < CELLS; c++) expect(at(cellName(c))).toBe(c);
  });

  it("has a fleet of five, 17 squares in all", () => {
    expect(SHIPS.map((s) => s.len)).toEqual([5, 4, 3, 3, 2]);
    expect(FLEET_CELLS).toBe(17);
    expect(shipCells(0, FLEET[0])).toEqual(cells("A1 B1 C1 D1 E1"));
    expect(shipCells(2, FLEET[2])).toEqual(cells("J1 J2 J3"));
  });
});

describe("placing", () => {
  it("allows a legal fleet, with ships touching", () => {
    expect(fleetError(FLEET)).toBeNull();
    for (let i = 0; i < SHIPS.length; i++) expect(placementError(FLEET, i)).toBeNull();
    // End to end as well as side by side.
    expect(fleetError(with1(4, { x: 5, y: 0, v: false }))).toBeNull();
  });

  it("says a ship hangs off the grid in every direction", () => {
    const off = "The Narwhal hangs off the grid";
    expect(placementError(with1(1, { x: -1, y: 4, v: false }), 1)).toBe(off);
    expect(placementError(with1(1, { x: 4, y: -1, v: true }), 1)).toBe(off);
    expect(placementError(with1(1, { x: 7, y: 4, v: false }), 1)).toBe(off);
    expect(placementError(with1(1, { x: 4, y: 7, v: true }), 1)).toBe(off);
    expect(placementError(with1(1, { x: 10, y: 4, v: true }), 1)).toBe(off);
    expect(placementError(with1(1, { x: 4, y: 10, v: false }), 1)).toBe(off);
    // Right up to the edge is fine.
    expect(placementError(with1(1, { x: 6, y: 4, v: false }), 1)).toBeNull();
    expect(placementError(with1(1, { x: 4, y: 6, v: true }), 1)).toBeNull();
    expect(fleetError(with1(4, { x: 9, y: 9, v: false }))).toBe("The Minnow hangs off the grid");
  });

  it("says which ship overlaps which", () => {
    // The Narwhal laid down across the Kraken.
    const f = with1(1, { x: 2, y: 0, v: true });
    expect(placementError(f, 1)).toBe("The Narwhal overlaps the Kraken");
    expect(placementError(f, 0)).toBe("The Kraken overlaps the Narwhal");
    expect(fleetError(f)).toBe("The Kraken overlaps the Narwhal");
    // The two threes on the same squares.
    const g = with1(3, FLEET[2]);
    expect(placementError(g, 3)).toBe("The Stingray overlaps the Barracuda");
    // A ship off the grid doesn't count as overlapping anything.
    const h = FLEET.map((q, i) => (i === 1 ? { x: 8, y: 0, v: false } : q));
    expect(placementError(h, 2)).toBeNull();
    expect(placementError(h, 1)).toBe("The Narwhal hangs off the grid");
  });

  it("says a ship isn't placed yet", () => {
    const f: (Placement | null)[] = [...FLEET];
    f[3] = null;
    expect(placementError(f, 3)).toBe("The Stingray isn't placed yet");
    expect(fleetError(f)).toBe("The Stingray isn't placed yet");
    expect(placementError(f, 2)).toBeNull();
  });

  it("cleans a fleet from the wire, or turns it away", () => {
    const junk = FLEET.map((p) => ({ ...p, extra: "x", fleet: [1, 2] }));
    expect(cleanFleet(junk)).toEqual(FLEET);
    expect(Object.keys(cleanFleet(junk)![0])).toEqual(["x", "y", "v"]);
    expect(cleanFleet(null)).toBeNull();
    expect(cleanFleet("fleet")).toBeNull();
    expect(cleanFleet({ length: 5 })).toBeNull();
    expect(cleanFleet(FLEET.slice(0, 4))).toBeNull();
    expect(cleanFleet([...FLEET, FLEET[0]])).toBeNull();
    expect(cleanFleet(with1(0, { x: 1.5, y: 0, v: false }))).toBeNull();
    expect(cleanFleet(with1(0, { x: "1", y: 0, v: false } as unknown as Placement))).toBeNull();
    expect(cleanFleet(with1(0, { x: 1, y: 0, v: 1 } as unknown as Placement))).toBeNull();
    expect(cleanFleet(with1(0, null as unknown as Placement))).toBeNull();
    expect(cleanFleet(with1(0, { x: NaN, y: 0, v: false }))).toBeNull();
    // Cleaning doesn't judge where the ships are: that's fleetError's job.
    const off = cleanFleet(with1(0, { x: 50, y: -3, v: true }))!;
    expect(off[0]).toEqual({ x: 50, y: -3, v: true });
    expect(fleetError(off)).toBe("The Kraken hangs off the grid");
  });

  it("deals legal random fleets", () => {
    const seen = new Set<string>();
    for (let seed = 0; seed < 500; seed++) {
      const f = randomFleet(mulberry32(seed));
      expect(fleetError(f)).toBeNull();
      expect(new Set(f.flatMap((p, i) => shipCells(i, p))).size).toBe(FLEET_CELLS);
      seen.add(JSON.stringify(f));
    }
    expect(seen.size).toBe(500);
    // The same seed deals the same fleet.
    expect(randomFleet(mulberry32(7))).toEqual(randomFleet(mulberry32(7)));
  });
});

describe("firing", () => {
  it("records a miss", () => {
    const b = newBoard();
    expect(fire(b, FLEET, at("E5"))).toEqual({ cell: at("E5"), hit: false, sunk: null, won: false });
    expect(b.shots[at("E5")]).toBe(MISS);
    expect(b.shots.filter((s) => s !== UNKNOWN)).toHaveLength(1);
    expect(b.sunk).toEqual([]);
  });

  it("records a hit, and sinks a ship on its last square, naming it with its squares", () => {
    const b = newBoard();
    expect(fire(b, FLEET, at("J2"))).toEqual({ cell: at("J2"), hit: true, sunk: null, won: false });
    expect(b.shots[at("J2")]).toBe(HIT);
    fire(b, FLEET, at("J1"));
    expect(b.sunk).toEqual([]);
    expect(fire(b, FLEET, at("J3"))).toEqual({ cell: at("J3"), hit: true, sunk: 2, won: false });
    expect(b.sunk).toEqual([{ ship: 2, cells: cells("J1 J2 J3") }]);
    expect(afloat(b)).toBe(4);
  });

  it("tells touching ships apart", () => {
    const b = newBoard();
    // A1–D1 and A2–D2 lie side by side: sinking the Narwhal doesn't sink the Kraken.
    fireAll(b, "A1 B1 C1 D1 A2 B2 C2");
    const r = fire(b, FLEET, at("D2"));
    expect(r.sunk).toBe(1);
    expect(b.sunk.map((s) => s.ship)).toEqual([1]);
    expect(fire(b, FLEET, at("E1")).sunk).toBe(0);
    expect(b.sunk.map((s) => s.ship)).toEqual([1, 0]);
  });

  it("wins on the last square of the last ship", () => {
    const b = newBoard();
    const rs = fireAll(b, "A1 B1 C1 D1 E1 A2 B2 C2 D2 J1 J2 J3 F6 F7 F8 I10");
    expect(rs.some((r) => r.won)).toBe(false);
    expect(afloat(b)).toBe(1);
    expect(fire(b, FLEET, at("J10"))).toEqual({ cell: at("J10"), hit: true, sunk: 4, won: true });
    expect(afloat(b)).toBe(0);
    expect(b.sunk.map((s) => s.ship)).toEqual([0, 1, 2, 3, 4]);
  });

  it("refuses squares off the grid, non-integers and squares already fired at", () => {
    const b = newBoard();
    fire(b, FLEET, at("C3"));
    fire(b, FLEET, at("A1"));
    for (const bad of [-1, CELLS, 100.5, 1.5, NaN, Infinity, "5", null, undefined, {}]) {
      expect(shotError(b, bad)).toBe("That isn't a square on the grid");
    }
    expect(shotError(b, at("C3"))).toBe("You've already fired at C3");
    expect(shotError(b, at("A1"))).toBe("You've already fired at A1");
    expect(shotError(b, at("J10"))).toBeNull();
  });

  it("lists the hits on ships still afloat", () => {
    const b = newBoard();
    fireAll(b, "A1 E5 J1 J2 J3 F7");
    expect(openHits(b)).toEqual(cells("A1 F7"));
    fireAll(b, "F6 F8");
    expect(openHits(b)).toEqual(cells("A1"));
    expect(openHits(newBoard())).toEqual([]);
  });
});

describe("turns", () => {
  it("are one shot in a classic game, hit or miss", () => {
    expect(turnShots(CLASSIC, newBoard())).toBe(1);
    expect(shotsAfter(CLASSIC, 1, result(false))).toBe(0);
    expect(shotsAfter(CLASSIC, 1, result(true))).toBe(0);
  });

  it("go on while you hit with Hit again", () => {
    expect(turnShots(HIT_AGAIN, newBoard())).toBe(1);
    expect(shotsAfter(HIT_AGAIN, 1, result(true))).toBe(1);
    expect(shotsAfter(HIT_AGAIN, 1, result(false))).toBe(0);
    // A sinking is a hit too.
    expect(shotsAfter(HIT_AGAIN, 1, { cell: 0, hit: true, sunk: 3, won: false })).toBe(1);
  });

  it("are a shot per ship still afloat in a salvo game, hit or miss", () => {
    const own = newBoard();
    expect(turnShots(SALVO, own)).toBe(5);
    fireAll(own, "J1 J2 J3 I10 J10");
    expect(turnShots(SALVO, own)).toBe(3);
    // Only your own losses count: the other grid doesn't come into it.
    expect(turnShots(CLASSIC, own)).toBe(1);
    expect(shotsAfter(SALVO, 3, result(false))).toBe(2);
    expect(shotsAfter(SALVO, 2, result(true))).toBe(1);
    expect(shotsAfter(SALVO, 1, result(true))).toBe(0);
  });

  it("ignore Hit again in a salvo game", () => {
    const both = { hitAgain: true, salvo: true };
    expect(turnShots(both, newBoard())).toBe(5);
    expect(shotsAfter(both, 5, result(true))).toBe(4);
    expect(shotsAfter(both, 1, result(true))).toBe(0);
  });

  it("end on the winning shot whatever the option", () => {
    for (const rules of [CLASSIC, HIT_AGAIN, SALVO, { hitAgain: true, salvo: true }]) {
      expect(shotsAfter(rules, 4, result(true, true))).toBe(0);
      expect(shotsAfter(rules, 1, result(true, true))).toBe(0);
    }
  });
});
