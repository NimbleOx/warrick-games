import type { CpuLevel } from "@warrick/kit/shared/protocol";
import type { Rng } from "@warrick/kit/shared/rng";
import { CELLS, MISS, SHIPS, SIZE, UNKNOWN, cellAt, cellX, cellY, openHits, randomFleet, type Board, type Fleet } from "./rules";

// The CPU players. They are given only what their seat may know: the public record of the grid
// they're firing at (the shots and the ships sunk on it), never a fleet. All three hunt for a
// ship until they hit one, then finish it off; they differ in how well they do each.
//
// - Easy fires at random, and after a hit follows it up on a neighbouring square only some of
//   the time, so it takes most of the grid to win.
// - Normal hunts on a lattice spaced by the smallest ship still afloat (a checkerboard while the
//   Minnow swims), and once it has a hit works along the line of hits until the ship goes down.
// - Hard counts, for every square, the ways the ships still afloat could lie over it, and fires
//   at the likeliest. With a hit on the board it counts only the ways through that hit.
//
// The server also uses `chooseShot` at "normal" to fire for a player whose clock ran out.

/** Easy follows up a hit on a neighbour this often; the rest of the time it fires at random. */
const EASY_FOLLOW = 0.35;
/** In hard's count, each open hit a placement covers multiplies its weight by this. */
const HIT_WEIGHT = 50;

/**
 * The cell a CPU of this level fires at next. `target` is the other player's public board; at
 * least one cell is UNKNOWN (if none is, -1). The cell returned is always an UNKNOWN one.
 */
export function chooseShot(target: Board, level: CpuLevel, rng: Rng): number {
  const unknown = unknownCells(target);
  if (unknown.length === 0) return -1;
  let pick: number[];
  if (level === "easy") pick = easyCells(target, rng);
  else if (level === "hard") pick = hardCells(target);
  else pick = normalCells(target);
  // Every strategy only offers UNKNOWN cells; anything else (it can't happen in a real game) falls back to any.
  if (pick.length === 0) pick = unknown;
  return pick[Math.floor(rng() * pick.length)];
}

/** The fleet a CPU of this level lays out. Uniform random: nothing about it can be learnt. */
export function cpuFleet(_level: CpuLevel, rng: Rng): Fleet {
  return randomFleet(rng);
}

// ------------------------------------------------------------------ helpers

function unknownCells(b: Board): number[] {
  const cells: number[] = [];
  for (let c = 0; c < CELLS; c++) if (b.shots[c] === UNKNOWN) cells.push(c);
  return cells;
}

/** The cell next to `c` one step along (dx, dy), or -1 off the grid. */
function step(c: number, dx: number, dy: number): number {
  const x = cellX(c) + dx;
  const y = cellY(c) + dy;
  return x < 0 || y < 0 || x >= SIZE || y >= SIZE ? -1 : cellAt(x, y);
}

const DIRS: [number, number][] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

/** Unknown squares next to an open hit. */
function hitNeighbours(b: Board, open: number[]): number[] {
  const out = new Set<number>();
  for (const h of open) {
    for (const [dx, dy] of DIRS) {
      const n = step(h, dx, dy);
      if (n >= 0 && b.shots[n] === UNKNOWN) out.add(n);
    }
  }
  return [...out];
}

/** Ships not sunk yet, by index. */
function afloatShips(b: Board): number[] {
  const down = new Set(b.sunk.map((s) => s.ship));
  return SHIPS.map((_, i) => i).filter((i) => !down.has(i));
}

// ------------------------------------------------------------------ easy

function easyCells(b: Board, rng: Rng): number[] {
  const open = openHits(b);
  if (open.length > 0 && rng() < EASY_FOLLOW) {
    const near = hitNeighbours(b, open);
    if (near.length > 0) return near;
  }
  return unknownCells(b);
}

// ------------------------------------------------------------------ normal

function normalCells(b: Board): number[] {
  const open = openHits(b);
  if (open.length > 0) {
    const openSet = new Set(open);
    // Two hits side by side make a line: fire at the unknown square just past either end of it.
    const ends = new Set<number>();
    for (const h of open) {
      for (const [dx, dy] of DIRS) {
        const n = step(h, dx, dy);
        if (n < 0 || !openSet.has(n)) continue;
        // h and n are in a line along (dx, dy): walk past the hits both ways.
        for (const s of [1, -1]) {
          let c = h;
          while (c >= 0 && openSet.has(c)) c = step(c, dx * s, dy * s);
          if (c >= 0 && b.shots[c] === UNKNOWN) ends.add(c);
        }
      }
    }
    if (ends.size > 0) return [...ends];
    const near = hitNeighbours(b, open);
    if (near.length > 0) return near;
  }
  // Hunting: any ship still afloat covers a square of a lattice spaced by the shortest one.
  const ships = afloatShips(b);
  const spacing = Math.min(...ships.map((i) => SHIPS[i].len));
  const unknown = unknownCells(b);
  // Of the lattice's shifts, use the one with the most unknown squares left (so a lattice can't run dry).
  let lattice: number[] = [];
  for (let shift = 0; shift < spacing; shift++) {
    const cells = unknown.filter((c) => (cellX(c) + cellY(c)) % spacing === shift);
    if (cells.length > lattice.length) lattice = cells;
  }
  if (lattice.length === 0) lattice = unknown;
  // Like a person, it looks at open water first: squares with the most room around them for the
  // longest ship afloat, across and down.
  const longest = Math.max(...ships.map((i) => SHIPS[i].len));
  let best = -1;
  let out: number[] = [];
  for (const c of lattice) {
    const room = Math.min(run(b, c, 1, 0), longest) + Math.min(run(b, c, 0, 1), longest);
    if (room > best) {
      best = room;
      out = [c];
    } else if (room === best) out.push(c);
  }
  return out;
}

/** Unknown squares in a row through `c` along (dx, dy), `c` included. */
function run(b: Board, c: number, dx: number, dy: number): number {
  let n = 1;
  for (const s of [1, -1]) {
    let d = step(c, dx * s, dy * s);
    while (d >= 0 && b.shots[d] === UNKNOWN) {
      n++;
      d = step(d, dx * s, dy * s);
    }
  }
  return n;
}

// ------------------------------------------------------------------ hard

/**
 * The unknown cells most ship placements cover. A placement is a ship still afloat lying wholly
 * on the grid over no miss and no sunk ship's square. When there are open hits, a placement
 * counts only if it runs through one, and HIT_WEIGHT times more for each further one it covers,
 * so the CPU finishes off a ship it has found and follows a line of hits.
 */
function hardCells(b: Board): number[] {
  const blocked = new Uint8Array(CELLS);
  for (let c = 0; c < CELLS; c++) if (b.shots[c] === MISS) blocked[c] = 1;
  for (const s of b.sunk) for (const c of s.cells) blocked[c] = 1;
  const open = new Uint8Array(CELLS);
  const opens = openHits(b);
  for (const h of opens) open[h] = 1;
  const targeting = opens.length > 0;

  const score = new Float64Array(CELLS);
  for (const ship of afloatShips(b)) {
    const len = SHIPS[ship].len;
    for (let v = 0; v < 2; v++) {
      const dx = v ? 0 : 1;
      const dy = v ? 1 : 0;
      const maxX = v ? SIZE - 1 : SIZE - len;
      const maxY = v ? SIZE - len : SIZE - 1;
      for (let y = 0; y <= maxY; y++) {
        for (let x = 0; x <= maxX; x++) {
          let hits = 0;
          let ok = true;
          for (let i = 0; i < len; i++) {
            const c = (y + dy * i) * SIZE + x + dx * i;
            if (blocked[c]) {
              ok = false;
              break;
            }
            hits += open[c];
          }
          if (!ok || (targeting && hits === 0)) continue;
          const w = hits === 0 ? 1 : HIT_WEIGHT ** (hits - 1);
          for (let i = 0; i < len; i++) score[(y + dy * i) * SIZE + x + dx * i] += w;
        }
      }
    }
  }

  let best = 0;
  let cells: number[] = [];
  for (let c = 0; c < CELLS; c++) {
    if (b.shots[c] !== UNKNOWN || score[c] === 0) continue;
    if (score[c] > best) {
      best = score[c];
      cells = [c];
    } else if (score[c] === best) cells.push(c);
  }
  return cells;
}
