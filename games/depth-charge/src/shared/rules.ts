import { randInt, type Rng } from "@warrick/kit/shared/rng";

// The rules of Depth Charge as pure functions: where a fleet may lie, what a shot does, and how
// many shots a turn gets. The server checks everything with these; the client uses the same ones
// to say why a placement isn't allowed, and the CPUs and the simulations play with them.

/** The grid is SIZE by SIZE. A cell is `y * SIZE + x`: 0 is A1 (top left), 99 is J10. */
export const SIZE = 10;
export const CELLS = SIZE * SIZE;

export interface ShipKind {
  name: string;
  len: number;
}

/** The fleet, longest first. A ship is known by its index here everywhere (fleets, sunk lists, logs). */
export const SHIPS: readonly ShipKind[] = [
  { name: "Kraken", len: 5 },
  { name: "Narwhal", len: 4 },
  { name: "Barracuda", len: 3 },
  { name: "Stingray", len: 3 },
  { name: "Minnow", len: 2 },
];

/** Cells a whole fleet covers. */
export const FLEET_CELLS = SHIPS.reduce((n, s) => n + s.len, 0);

/** Where one ship lies: its first cell, running right from it, or down when `v`. */
export interface Placement {
  x: number;
  y: number;
  v: boolean;
}

/** One placement per ship, in the order of SHIPS. */
export type Fleet = Placement[];

export function cellAt(x: number, y: number): number {
  return y * SIZE + x;
}

export function cellX(cell: number): number {
  return cell % SIZE;
}

export function cellY(cell: number): number {
  return Math.floor(cell / SIZE);
}

/** "A1" to "J10": the column's letter, then the row from the top. */
export function cellName(cell: number): string {
  return String.fromCharCode(65 + cellX(cell)) + (cellY(cell) + 1);
}

/** Does ship `ship`, placed at `p`, lie wholly on the grid? */
export function onGrid(ship: number, p: Placement): boolean {
  const len = SHIPS[ship].len;
  if (p.x < 0 || p.y < 0) return false;
  return p.v ? p.x < SIZE && p.y + len <= SIZE : p.y < SIZE && p.x + len <= SIZE;
}

/** The cells ship `ship` covers at `p`, first cell first. Only meaningful when it's on the grid. */
export function shipCells(ship: number, p: Placement): number[] {
  const cells: number[] = [];
  for (let i = 0; i < SHIPS[ship].len; i++) cells.push(cellAt(p.x + (p.v ? 0 : i), p.y + (p.v ? i : 0)));
  return cells;
}

/**
 * Why ship `ship` can't lie where the fleet has it, as a sentence for the player, or null if it
 * can. Ships may touch; they may not overlap or hang off the grid. `fleet` may have gaps (null)
 * for ships not put down yet.
 */
export function placementError(fleet: readonly (Placement | null)[], ship: number): string | null {
  const p = fleet[ship];
  if (!p) return `The ${SHIPS[ship].name} isn't placed yet`;
  if (!onGrid(ship, p)) return `The ${SHIPS[ship].name} hangs off the grid`;
  const mine = new Set(shipCells(ship, p));
  for (let o = 0; o < SHIPS.length; o++) {
    const q = fleet[o];
    if (o === ship || !q || !onGrid(o, q)) continue;
    if (shipCells(o, q).some((c) => mine.has(c))) return `The ${SHIPS[ship].name} overlaps the ${SHIPS[o].name}`;
  }
  return null;
}

/** The first thing wrong with a fleet, or null if it's legal. */
export function fleetError(fleet: readonly (Placement | null)[]): string | null {
  for (let i = 0; i < SHIPS.length; i++) {
    const err = placementError(fleet, i);
    if (err) return err;
  }
  return null;
}

/** A fleet from the wire, with only the fields and types a fleet has, or null if it isn't one. Not checked for legality. */
export function cleanFleet(raw: unknown): Fleet | null {
  if (!Array.isArray(raw) || raw.length !== SHIPS.length) return null;
  const fleet: Fleet = [];
  for (const r of raw as Partial<Placement>[]) {
    if (!r || !Number.isInteger(r.x) || !Number.isInteger(r.y) || typeof r.v !== "boolean") return null;
    fleet.push({ x: r.x as number, y: r.y as number, v: r.v });
  }
  return fleet;
}

/** A legal fleet, every legal spot for each ship equally likely given the ships before it. */
export function randomFleet(rng: Rng): Fleet {
  for (;;) {
    const fleet: (Placement | null)[] = SHIPS.map(() => null);
    let ok = true;
    for (let i = 0; i < SHIPS.length && ok; i++) {
      ok = false;
      for (let tries = 0; tries < 200 && !ok; tries++) {
        fleet[i] = { x: randInt(rng, 0, SIZE - 1), y: randInt(rng, 0, SIZE - 1), v: rng() < 0.5 };
        ok = placementError(fleet, i) === null;
      }
    }
    if (ok) return fleet as Fleet;
  }
}

// ------------------------------------------------------------------ shots

/** What's publicly known about a cell of someone's grid. */
export const UNKNOWN = 0;
export const MISS = 1;
export const HIT = 2;

/** A sunk ship. Sinking one shows where it lay. */
export interface Sunk {
  ship: number;
  cells: number[];
}

/**
 * Everything public about one player's grid: the shots fired at it and the ships sunk on it.
 * It never says where an unsunk ship is. This is also all a CPU is given to aim with.
 */
export interface Board {
  /** CELLS entries: UNKNOWN, MISS or HIT. */
  shots: number[];
  /** In the order they went down. */
  sunk: Sunk[];
}

export function newBoard(): Board {
  return { shots: new Array<number>(CELLS).fill(UNKNOWN), sunk: [] };
}

export interface ShotResult {
  cell: number;
  hit: boolean;
  /** The ship this shot sank, or null. */
  sunk: number | null;
  /** That was the last ship. */
  won: boolean;
}

/** Why `cell` can't be fired at, or null if it can. */
export function shotError(board: Board, cell: unknown): string | null {
  if (typeof cell !== "number" || !Number.isInteger(cell) || cell < 0 || cell >= CELLS) return "That isn't a square on the grid";
  if (board.shots[cell] !== UNKNOWN) return `You've already fired at ${cellName(cell)}`;
  return null;
}

/**
 * Fire at `cell` of the grid `fleet` lies on, and record it on `board` (changed in place).
 * The caller checks `shotError` first.
 */
export function fire(board: Board, fleet: Fleet, cell: number): ShotResult {
  let sunk: number | null = null;
  let hit = false;
  for (let i = 0; i < SHIPS.length && !hit; i++) {
    const cells = shipCells(i, fleet[i]);
    if (!cells.includes(cell)) continue;
    hit = true;
    board.shots[cell] = HIT;
    if (cells.every((c) => board.shots[c] === HIT)) {
      sunk = i;
      board.sunk.push({ ship: i, cells });
    }
  }
  if (!hit) board.shots[cell] = MISS;
  return { cell, hit, sunk, won: board.sunk.length === SHIPS.length };
}

/** Ships still afloat on a grid. */
export function afloat(board: Board): number {
  return SHIPS.length - board.sunk.length;
}

/** Hits on ships that haven't gone down yet: where to aim next. */
export function openHits(board: Board): number[] {
  const down = new Set(board.sunk.flatMap((s) => s.cells));
  const cells: number[] = [];
  for (let c = 0; c < CELLS; c++) if (board.shots[c] === HIT && !down.has(c)) cells.push(c);
  return cells;
}

// ------------------------------------------------------------------ turns

/** The host's options that change a turn. With `salvo` on, `hitAgain` doesn't apply. */
export interface TurnRules {
  hitAgain: boolean;
  salvo: boolean;
}

/** Shots a player gets when their turn starts: in a salvo game one per ship they still have afloat, otherwise one. */
export function turnShots(rules: TurnRules, own: Board): number {
  return rules.salvo ? afloat(own) : 1;
}

/** Shots left in the turn after a shot, given how many there were before it (0: the turn is over). */
export function shotsAfter(rules: TurnRules, left: number, result: ShotResult): number {
  if (result.won) return 0;
  if (rules.salvo) return left - 1;
  return rules.hitAgain && result.hit ? 1 : 0;
}
