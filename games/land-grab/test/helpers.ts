// Helpers for Land Grab's tests: small maps drawn as text, matches set up on them, and a driver
// that gives random orders.

import { mulberry32, type Rng } from "@warrick/kit/shared/rng";
import { MAX_NATIONS, NONE } from "../src/shared/constants";
import { HILL, mapOf, PLAIN, SEA, type GameMap } from "../src/shared/maps";
import { BUILDING_KINDS, type Frame, type Snapshot, type TruceOp, type World } from "../src/shared/protocol";
import { borders } from "../src/shared/rules";
import { Match } from "../src/shared/sim";

/**
 * A map from rows of text: `.` sea, `#` plain, `^` hill. Two rows and columns of sea are added
 * around it, so the rows can start with land.
 */
export function drawMap(rows: string[], id = "test"): GameMap {
  const h = rows.length + 4;
  const w = Math.max(...rows.map((r) => r.length)) + 4;
  const terrain = new Uint8Array(w * h);
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      terrain[(y + 2) * w + x + 2] = row[x] === "#" ? PLAIN : row[x] === "^" ? HILL : SEA;
    }
  });
  return mapOf(id, id, w, h, terrain);
}

// A mainland 20 cells wide with two hills in it, a strait, an island of 64 cells, and a tiny isle.
export const MAP = drawMap([
  "####################........########",
  "####################........########",
  "####################........########",
  "#########^^#########........########",
  "#########^^#########........########",
  "####################........########",
  "####################........########",
  "####################........########",
  "....................................",
  "###.................................",
  "###.................................",
]);

/** The cell at (x, y) of a drawn map, counted as in its rows (without the border of sea). */
export function at(map: GameMap, x: number, y: number): number {
  return (y + 2) * map.w + x + 2;
}

/** A match already in its battle, with nobody holding anything and no people: set it up by hand. */
export function bareBattle(map: GameMap, nations: number, seed = 1, ticks = 6000): Match {
  const m = new Match(map, nations, ticks, seed);
  m.stage = "battle";
  m.endTick = ticks;
  m.nations.forEach((x) => (x.spawn = 0));
  return m;
}

/** Give `cells` to `slot` (or to nobody), keeping the nations' counts right. */
export function give(m: Match, slot: number, cells: Iterable<number>): void {
  for (const c of cells) {
    const was = m.owner[c];
    if (was === slot) continue;
    if (was !== NONE) m.nations[was].cells--;
    if (slot !== NONE) m.nations[slot].cells++;
    m.owner[c] = slot;
  }
  for (const x of m.nations) x.alive = x.cells > 0;
}

/** The cells of a drawn map from x0…x1 and y0…y1 (inclusive). */
export function box(map: GameMap, x0: number, y0: number, x1: number, y1: number): number[] {
  const out: number[] = [];
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) out.push(at(map, x, y));
  return out;
}

export function steps(m: Match, n: number): Frame[] {
  const out: Frame[] = [];
  for (let i = 0; i < n; i++) out.push(m.step());
  return out;
}

/** Through and over the wire, as the room sends it. */
export function wire<T>(x: T): T {
  return JSON.parse(JSON.stringify(x)) as T;
}

export function randomLand(rng: Rng, map: GameMap): number {
  for (;;) {
    const c = Math.floor(rng() * map.size);
    if (map.terrain[c] !== SEA) return c;
  }
}

/** A cell `slot` holds, picked at random (or -1). */
export function randomOwn(rng: Rng, w: World, slot: number): number {
  for (let i = 0; i < 400; i++) {
    const c = Math.floor(rng() * w.map.size);
    if (w.owner[c] === slot) return c;
  }
  return -1;
}

/**
 * Picks spots for all but `leave` nations, then each tick gives each nation an order now and then:
 * attacks on its neighbours, buildings, boats and truces, at random. Counts what was allowed.
 */
export function randomDriver(m: Match, seed: number, leave = 1): () => void {
  const rng = mulberry32(seed);
  const ops: TruceOp[] = ["offer", "accept", "decline", "break"];
  return () => {
    if (m.stage === "pick") {
      for (let s = leave; s < m.nations.length; s++) {
        if (m.nations[s].spawn >= 0 && rng() > 0.01) continue;
        for (let i = 0; i < 50 && m.pickSpawn(s, randomLand(rng, m.map)); i++);
      }
      return;
    }
    if (m.stage !== "battle") return;
    for (let s = 0; s < m.nations.length; s++) {
      if (!m.nations[s].alive || rng() > 0.06) continue;
      const roll = rng();
      if (roll < 0.6) {
        const b = borders(m, s);
        const targets: number[] = [];
        for (let t = 0; t <= MAX_NATIONS; t++) if (b[t]) targets.push(t === MAX_NATIONS ? NONE : t);
        if (targets.length) m.attack(s, targets[Math.floor(rng() * targets.length)], 0.1 + rng() * 0.6);
      } else if (roll < 0.75) {
        const kind = BUILDING_KINDS[Math.floor(rng() * 3)];
        const cell = kind === "port" ? coastOf(rng, m, s) : randomOwn(rng, m, s);
        if (cell >= 0) m.build(s, kind, cell);
      } else if (roll < 0.88) {
        m.boat(s, randomLand(rng, m.map), 0.2 + rng() * 0.5);
      } else {
        m.truce(s, Math.floor(rng() * m.nations.length), ops[Math.floor(rng() * ops.length)]);
      }
    }
  };
}

function coastOf(rng: Rng, w: World, slot: number): number {
  for (let i = 0; i < 2000; i++) {
    const c = Math.floor(rng() * w.map.size);
    if (w.owner[c] === slot && w.map.coast[c]) return c;
  }
  return -1;
}

/** Everything a client should agree with the server on, as one string. */
export function fingerprint(w: World): string {
  return JSON.stringify([
    w.n,
    w.stage,
    w.pickEnd,
    w.endTick,
    w.winner,
    w.reason,
    String.fromCharCode(...w.owner),
    w.nations.map((x) => [x.spawn, x.cells, Math.floor(x.pop), x.alive, x.out]),
    w.attacks.map((a) => [a.from, a.to, Math.floor(a.troops)]),
    w.boats.map((b) => [b.id, b.from, b.src, b.dest, Math.floor(b.troops), b.left, b.arrive]),
    w.buildings.map((b) => [b.kind, b.cell, b.owner]),
    w.truces.map((t) => [t.a, t.b, t.state, t.by, t.until]),
  ]);
}

export function sameSnapshot(a: Snapshot, b: Snapshot): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
