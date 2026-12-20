import { SHIPS, SIZE, cellX, cellY, placementError, shipCells, type Fleet, type Placement } from "../shared/rules";

// The fleet being laid out, as pure functions over plain data, so they can be tested without a
// page. Every move keeps a ship wholly on the grid; ships may overlap while the player is still
// moving them (the screen draws that as wrong and says why), but only a legal fleet is sent.

/** The ship slid back onto the grid, the least distance, if any of it hangs off. */
export function clampTo(ship: number, p: Placement): Placement {
  const len = SHIPS[ship].len;
  const maxX = p.v ? SIZE - 1 : SIZE - len;
  const maxY = p.v ? SIZE - len : SIZE - 1;
  return { x: Math.max(0, Math.min(maxX, p.x)), y: Math.max(0, Math.min(maxY, p.y)), v: p.v };
}

/** The fleet with one ship put somewhere else (kept on the grid). */
export function withShip(fleet: Fleet, ship: number, p: Placement): Fleet {
  return fleet.map((q, i) => (i === ship ? clampTo(ship, p) : { ...q }));
}

/** Turn a ship across or down about its first square, sliding it back in if it would hang off. */
export function turnShip(fleet: Fleet, ship: number): Fleet {
  const p = fleet[ship];
  return withShip(fleet, ship, { x: p.x, y: p.y, v: !p.v });
}

/** Move a ship a square or more (the arrow keys), stopping at the edge. */
export function nudgeShip(fleet: Fleet, ship: number, dx: number, dy: number): Fleet {
  const p = fleet[ship];
  return withShip(fleet, ship, { x: p.x + dx, y: p.y + dy, v: p.v });
}

/** Where on a ship the player took hold of it: the square under the pointer, from its first square. */
export interface Grab {
  dx: number;
  dy: number;
}

/** The grab for a pointer on `cell`, clamped to the ship (a finger near its edge still holds it by a square of it). */
export function grabAt(ship: number, p: Placement, cell: number): Grab {
  const len = SHIPS[ship].len;
  const along = p.v ? cellY(cell) - p.y : cellX(cell) - p.x;
  const k = Math.max(0, Math.min(len - 1, along));
  return p.v ? { dx: 0, dy: k } : { dx: k, dy: 0 };
}

/**
 * Where a dragged ship lies with the pointer over square (`x`, `y`) (which may be off the grid,
 * for a finger past the edge): the square it was held by goes under the pointer, and the ship
 * stays on the grid.
 */
export function dragTo(ship: number, start: Placement, grab: Grab, x: number, y: number): Placement {
  return clampTo(ship, { x: x - grab.dx, y: y - grab.dy, v: start.v });
}

/** The ship on `cell`, or -1. Where ships overlap, the last one in the fleet (drawn on top). */
export function shipAt(fleet: readonly Placement[], cell: number): number {
  for (let i = fleet.length - 1; i >= 0; i--) if (shipCells(i, fleet[i]).includes(cell)) return i;
  return -1;
}

/** Each ship's problem, as the sentence the player is shown, or null where it's fine. */
export function shipErrors(fleet: Fleet): (string | null)[] {
  return fleet.map((_, i) => placementError(fleet, i));
}

export function samePlacement(a: Placement, b: Placement): boolean {
  return a.x === b.x && a.y === b.y && a.v === b.v;
}

export function sameFleet(a: readonly Placement[] | null, b: readonly Placement[] | null): boolean {
  if (!a || !b) return a === b;
  return a.length === b.length && a.every((p, i) => samePlacement(p, b[i]));
}

/** Where a sunk ship lay, from its squares (first square first). */
export function placementOf(cells: readonly number[]): Placement {
  const first = Math.min(...cells);
  return { x: cellX(first), y: cellY(first), v: cells.length > 1 && cells.some((c) => cellX(c) === cellX(first) && c !== first) };
}
