import { mulberry32 } from "@warrick/kit/shared/rng";
import { describe, expect, it } from "vitest";
import {
  clampTo,
  dragTo,
  grabAt,
  nudgeShip,
  placementOf,
  sameFleet,
  shipAt,
  shipErrors,
  turnShip,
  withShip,
} from "../../src/client/placing";
import { cellAt, fleetError, onGrid, randomFleet, shipCells, type Fleet } from "../../src/shared/rules";

// A legal fleet laid out by hand: every ship across, one to a row, from the left edge.
const rows = (): Fleet => [
  { x: 0, y: 0, v: false },
  { x: 0, y: 2, v: false },
  { x: 0, y: 4, v: false },
  { x: 0, y: 6, v: false },
  { x: 0, y: 8, v: false },
];

describe("laying out the fleet in the browser", () => {
  it("starts from a legal fleet", () => {
    expect(fleetError(rows())).toBeNull();
  });

  it("slides a ship back onto the grid the least distance", () => {
    expect(clampTo(0, { x: 8, y: 3, v: false })).toEqual({ x: 5, y: 3, v: false });
    expect(clampTo(0, { x: -2, y: 11, v: false })).toEqual({ x: 0, y: 9, v: false });
    expect(clampTo(4, { x: 9, y: 9, v: true })).toEqual({ x: 9, y: 8, v: true });
    expect(clampTo(4, { x: 3, y: 3, v: true })).toEqual({ x: 3, y: 3, v: true });
  });

  it("turns a ship about its first square, sliding it in when it would hang off", () => {
    const f = withShip(rows(), 0, { x: 2, y: 7, v: false });
    const turned = turnShip(f, 0);
    // Down from row 8 the Kraken would run to row 12: it slides up to end on row 10.
    expect(turned[0]).toEqual({ x: 2, y: 5, v: true });
    expect(onGrid(0, turned[0])).toBe(true);
    expect(turnShip(turned, 0)[0]).toEqual({ x: 2, y: 5, v: false });
  });

  it("doesn't change the fleet it was given", () => {
    const f = rows();
    turnShip(f, 1);
    nudgeShip(f, 2, 1, 0);
    expect(f).toEqual(rows());
  });

  it("nudges with the arrow keys, stopping at the edge", () => {
    let f = rows();
    f = nudgeShip(f, 4, 1, 0);
    expect(f[4]).toEqual({ x: 1, y: 8, v: false });
    f = nudgeShip(f, 4, 0, 5);
    expect(f[4]).toEqual({ x: 1, y: 9, v: false });
    f = nudgeShip(f, 4, -5, 0);
    expect(f[4]).toEqual({ x: 0, y: 9, v: false });
  });

  it("drags a ship by the square it was picked up by, kept on the grid", () => {
    const p = { x: 0, y: 0, v: false };
    const grab = grabAt(0, p, cellAt(3, 0));
    expect(grab).toEqual({ dx: 3, dy: 0 });
    expect(dragTo(0, p, grab, 6, 4)).toEqual({ x: 3, y: 4, v: false });
    // A finger past the right edge: the ship stops against it.
    expect(dragTo(0, p, grab, 14, 4)).toEqual({ x: 5, y: 4, v: false });
    // And past the top left corner.
    expect(dragTo(0, p, grab, -3, -3)).toEqual({ x: 0, y: 0, v: false });
    const down = { x: 5, y: 2, v: true };
    const g2 = grabAt(1, down, cellAt(5, 4));
    expect(g2).toEqual({ dx: 0, dy: 2 });
    expect(dragTo(1, down, g2, 1, 9)).toEqual({ x: 1, y: 6, v: true });
  });

  it("holds a ship by one of its own squares even from just beside it", () => {
    expect(grabAt(4, { x: 2, y: 2, v: false }, cellAt(7, 2))).toEqual({ dx: 1, dy: 0 });
    expect(grabAt(4, { x: 2, y: 2, v: false }, cellAt(0, 2))).toEqual({ dx: 0, dy: 0 });
  });

  it("finds the ship on a square, the top one where they overlap", () => {
    const f = rows();
    expect(shipAt(f, cellAt(4, 0))).toBe(0);
    expect(shipAt(f, cellAt(5, 0))).toBe(-1);
    expect(shipAt(f, cellAt(1, 8))).toBe(4);
    const over = withShip(f, 4, { x: 0, y: 0, v: false });
    expect(shipAt(over, cellAt(0, 0))).toBe(4);
    expect(shipAt(over, cellAt(3, 0))).toBe(0);
  });

  it("says what's wrong with each ship, for both ships of an overlap", () => {
    const over = withShip(rows(), 4, { x: 3, y: 0, v: true });
    const errs = shipErrors(over);
    expect(errs[0]).toBe("The Kraken overlaps the Minnow");
    expect(errs[4]).toBe("The Minnow overlaps the Kraken");
    expect(errs[1]).toBeNull();
    expect(fleetError(over)).not.toBeNull();
    // Moving it off again makes the fleet legal.
    expect(fleetError(nudgeShip(over, 4, 2, 0))).toBeNull();
  });

  it("tells fleets apart", () => {
    expect(sameFleet(rows(), rows())).toBe(true);
    expect(sameFleet(rows(), turnShip(rows(), 4))).toBe(false);
    expect(sameFleet(null, rows())).toBe(false);
    expect(sameFleet(null, null)).toBe(true);
  });

  it("reads where a sunk ship lay from its squares", () => {
    const rng = mulberry32(7);
    for (let n = 0; n < 50; n++) {
      const f = randomFleet(rng);
      f.forEach((p, i) => {
        const cells = shipCells(i, p);
        expect(placementOf(cells)).toEqual(p);
        expect(placementOf([...cells].reverse())).toEqual(p);
      });
    }
  });

  it("keeps every ship on the grid whatever is done to it", () => {
    const rng = mulberry32(42);
    let f = randomFleet(rng);
    for (let n = 0; n < 2000; n++) {
      const ship = Math.floor(rng() * 5);
      const r = rng();
      if (r < 0.3) f = turnShip(f, ship);
      else if (r < 0.6) f = nudgeShip(f, ship, Math.floor(rng() * 5) - 2, Math.floor(rng() * 5) - 2);
      else {
        const grab = grabAt(ship, f[ship], shipCells(ship, f[ship])[0]);
        f = withShip(f, ship, dragTo(ship, f[ship], grab, Math.floor(rng() * 16) - 3, Math.floor(rng() * 16) - 3));
      }
      for (let i = 0; i < 5; i++) expect(onGrid(i, f[i])).toBe(true);
    }
  });
});
