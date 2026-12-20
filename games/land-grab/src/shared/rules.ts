// The rules' questions, as pure functions of a World: the simulation (`Match`) asks them to run
// the match, and the client's copy (`MatchView`) asks them to show what an order would cost and
// why it isn't allowed. Each `…Error` returns null when the order is allowed, or the reason as one
// short sentence for the player: the room refuses with the same sentence the screen shows.

import { MAX_NATIONS, NONE, TICKS_PER_SEC, TUNE } from "./constants";
import { HILL, SEA, type GameMap } from "./maps";
import type { BuildingKind, Truce, TruceOp, World } from "./protocol";

/** Where a boat would land: the coastal cell, the port it leaves from, cells of sea crossed, and ticks at sea. */
export interface Landing {
  dest: number;
  src: number;
  dist: number;
  ticks: number;
}

const WORDS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"];

function seconds(ticks: number): string {
  return `${Math.max(1, Math.ceil(ticks / TICKS_PER_SEC))}s`;
}

/** A nation of the match that's still in it. */
function isNation(w: World, slot: number): boolean {
  return Number.isInteger(slot) && slot >= 0 && slot < w.nations.length;
}

function stageError(w: World): string | null {
  if (w.stage === "pick") return "Wait for the battle to start";
  if (w.stage === "over") return "The match is over";
  return null;
}

/** Why `slot` can't give orders in the battle at all, if it can't. */
function battleError(w: World, slot: number): string | null {
  if (!isNation(w, slot)) return "You're not in this match";
  const stage = stageError(w);
  if (stage) return stage;
  if (!w.nations[slot].alive) return "You're out";
  return null;
}

// ------------------------------------------------------------------ people

export function countOf(w: World, slot: number, kind: BuildingKind): number {
  let n = 0;
  for (const b of w.buildings) if (b.owner === slot && b.kind === kind) n++;
  return n;
}

/** The most people `slot` can hold. */
export function capOf(w: World, slot: number): number {
  return TUNE.capBase + TUNE.capPerCell * w.nations[slot].cells + TUNE.city.cap * countOf(w, slot, "city");
}

/** People `slot` gains a second, now (negative while it's over its cap and draining). */
export function growthOf(w: World, slot: number): number {
  const nation = w.nations[slot];
  if (!nation.alive || nation.cells === 0) return 0;
  const cap = capOf(w, slot);
  if (nation.pop > cap) return -(nation.pop - cap) * TUNE.overCapDecay * TICKS_PER_SEC;
  const cells = nation.cells + TUNE.city.growCells * countOf(w, slot, "city");
  return (TUNE.growBase + TUNE.growPerCell * cells) * (1 - nation.pop / cap);
}

/** People per cell. */
export function densityOf(w: World, slot: number): number {
  const nation = w.nations[slot];
  return nation.cells > 0 ? nation.pop / nation.cells : 0;
}

export function buildCost(w: World, slot: number, kind: BuildingKind): number {
  const t = TUNE[kind];
  return t.cost + t.step * countOf(w, slot, kind);
}

// ------------------------------------------------------------------ truces

/** The truce, offer or cooling-off between two nations, if there is one. */
export function truceOf(w: World, a: number, b: number): Truce | undefined {
  const lo = a < b ? a : b;
  const hi = a < b ? b : a;
  return w.truces.find((t) => t.a === lo && t.b === hi);
}

/** Whether two nations may not attack each other: a truce that's on, or ending. */
export function atPeace(w: World, a: number, b: number): boolean {
  if (a === NONE || b === NONE || a === b) return false;
  const t = truceOf(w, a, b);
  return !!t && (t.state === "on" || t.state === "ending");
}

// ------------------------------------------------------------------ land

/**
 * How many cell sides `slot` shares with each nation (by slot), and at index MAX_NATIONS with
 * unclaimed land. Sea doesn't count.
 */
export function borders(w: World, slot: number): number[] {
  const out = new Array<number>(MAX_NATIONS + 1).fill(0);
  const { owner, map } = w;
  const { terrain, size } = map;
  const step = [-map.w, -1, 1, map.w];
  for (let c = 0; c < size; c++) {
    if (owner[c] !== slot) continue;
    for (const d of step) {
      const n = c + d;
      if (terrain[n] === SEA) continue;
      const o = owner[n];
      if (o === slot) continue;
      out[o === NONE ? MAX_NATIONS : o]++;
    }
  }
  return out;
}

/** Per cell, a bit for each nation with a fort within reach of it. */
export function fortCover(w: World): Uint8Array {
  const { map } = w;
  const cover = new Uint8Array(map.size);
  const r = TUNE.fortRadius;
  const reach = Math.floor(r);
  for (const b of w.buildings) {
    if (b.kind !== "fort" || b.owner === NONE) continue;
    const bit = 1 << b.owner;
    const bx = b.cell % map.w;
    const by = Math.floor(b.cell / map.w);
    for (let dy = -reach; dy <= reach; dy++) {
      const y = by + dy;
      if (y < 0 || y >= map.h) continue;
      for (let dx = -reach; dx <= reach; dx++) {
        const x = bx + dx;
        if (x < 0 || x >= map.w || dx * dx + dy * dy > r * r) continue;
        cover[y * map.w + x] |= bit;
      }
    }
  }
  return cover;
}

/** What taking `cell` from whoever holds it costs an attack now, in people. */
export function cellCost(w: World, cell: number, cover: Uint8Array): number {
  const o = w.owner[cell];
  let cost = o === NONE ? TUNE.neutralCost : TUNE.enemyBase + TUNE.defK * densityOf(w, o);
  if (w.map.terrain[cell] === HILL) cost *= TUNE.hillMult;
  if (o !== NONE && cover[cell] & (1 << o)) cost *= TUNE.fortMult;
  return cost;
}

function dist2(map: GameMap, a: number, b: number): number {
  const dx = (a % map.w) - (b % map.w);
  const dy = Math.floor(a / map.w) - Math.floor(b / map.w);
  return dx * dx + dy * dy;
}

function isCell(w: World, cell: number): boolean {
  return Number.isInteger(cell) && cell >= 0 && cell < w.map.size;
}

// ------------------------------------------------------------------ why not

export function spawnError(w: World, slot: number, cell: number): string | null {
  if (!isNation(w, slot)) return "You're not in this match";
  if (w.stage !== "pick") return "Spots are picked at the start";
  if (!isCell(w, cell) || w.map.terrain[cell] === SEA) return "Pick a spot on land";
  if (w.map.regionSize[w.map.region[cell]] < TUNE.minSpawnRegion) return "That island is too small to start on";
  const gap = TUNE.spawnGap * TUNE.spawnGap;
  for (let i = 0; i < w.nations.length; i++) {
    const s = w.nations[i].spawn;
    if (i !== slot && s >= 0 && dist2(w.map, s, cell) < gap) return "Too close to another nation's spot";
  }
  return null;
}

/** Why `slot` can't attack `to` (a slot, or NONE for unclaimed land). */
export function attackError(w: World, slot: number, to: number): string | null {
  const why = battleError(w, slot);
  if (why) return why;
  if (to === slot) return "That's your own land";
  if (to !== NONE) {
    if (!isNation(w, to)) return "Pick a neighbour to attack";
    if (!w.nations[to].alive) return "They're out";
    if (atPeace(w, slot, to)) return "You have a truce with them";
  }
  if (w.nations[slot].pop < 1) return "You have no people to send";
  const shared = borders(w, slot)[to === NONE ? MAX_NATIONS : to];
  if (!shared) return to === NONE ? "You don't border any unclaimed land" : "You don't share a border with them";
  return null;
}

export function buildError(w: World, slot: number, kind: BuildingKind, cell: number): string | null {
  const why = battleError(w, slot);
  if (why) return why;
  if (kind !== "city" && kind !== "fort" && kind !== "port") return "Pick something to build";
  if (!isCell(w, cell) || w.owner[cell] !== slot) return "Build on your own land";
  if (kind === "port" && !w.map.coast[cell]) return "Ports go on the coast";
  const gap = TUNE.buildGap * TUNE.buildGap;
  for (const b of w.buildings) if (dist2(w.map, b.cell, cell) < gap) return "Too close to another building";
  const cost = buildCost(w, slot, kind);
  if (w.nations[slot].pop < cost) return `Need ${cost} people`;
  return null;
}

/** Why `slot` can't do `op` to a truce with `to`. */
export function truceError(w: World, slot: number, to: number, op: TruceOp): string | null {
  const why = battleError(w, slot);
  if (why) return why;
  if (to === slot || !isNation(w, to)) return "Pick another nation";
  if (!w.nations[to].alive) return "They're out";
  const t = truceOf(w, slot, to);
  switch (op) {
    case "offer":
      if (!t || (t.state === "offer" && t.by === to) || (t.state === "cool" && t.by === to)) return null;
      if (t.state === "on") return "You have a truce with them";
      if (t.state === "ending") return "Your truce with them is ending";
      if (t.state === "offer") return "You've offered already";
      return `Ask them again in ${seconds(t.until - w.n)}`;
    case "accept":
      if (t?.state === "offer" && t.by === to) return null;
      if (t?.state === "offer") return "They haven't answered yet";
      if (t?.state === "on" || t?.state === "ending") return "You have a truce with them";
      return "They haven't offered a truce";
    case "decline":
      return t?.state === "offer" ? null : "There's no offer to turn down";
    case "break":
      if (t?.state === "on") return null;
      if (t?.state === "ending") return "Your truce is ending already";
      return "You have no truce with them";
    default:
      return "Pick what to do";
  }
}

// ------------------------------------------------------------------ boats

const NEXT = [0, 0, 0, 0];

/**
 * Where a boat from `slot`, aimed at `cell`, would land: the nearest coastal cell (within
 * landReach of `cell`) held by whoever holds `cell`, that the sea from one of `slot`'s ports
 * reaches; then the shortest crossing. Or the reason it can't go.
 */
export function boatLanding(w: World, slot: number, cell: number): Landing | string {
  const why = battleError(w, slot);
  if (why) return why;
  const { map, owner } = w;
  if (!isCell(w, cell) || map.terrain[cell] === SEA) return "Aim at land";
  const holder = owner[cell];
  if (holder === slot) return "That's your own land";
  if (atPeace(w, slot, holder)) return "You have a truce with them";
  const ports = w.buildings.filter((b) => b.kind === "port" && b.owner === slot);
  if (!ports.length) return "Build a port first";
  let out = 0;
  for (const b of w.boats) if (b.from === slot) out++;
  if (out >= TUNE.maxBoats) return `${WORDS[TUNE.maxBoats] ?? TUNE.maxBoats} boats are out already`;

  // Flood the sea from beside every port, remembering how far each cell is and from which port.
  const { size } = map;
  const dist = new Int32Array(size).fill(-1);
  const from = new Int32Array(size);
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  NEXT[0] = -map.w;
  NEXT[1] = -1;
  NEXT[2] = 1;
  NEXT[3] = map.w;
  for (const p of ports) {
    for (const d of NEXT) {
      const s = p.cell + d;
      if (map.terrain[s] !== SEA || dist[s] >= 0) continue;
      dist[s] = 1;
      from[s] = p.cell;
      queue[tail++] = s;
    }
  }
  while (head < tail) {
    const c = queue[head++];
    const x = c % map.w;
    for (const d of NEXT) {
      if ((d === -1 && x === 0) || (d === 1 && x === map.w - 1)) continue;
      const n = c + d;
      if (n < 0 || n >= size || map.terrain[n] !== SEA || dist[n] >= 0) continue;
      dist[n] = dist[c] + 1;
      from[n] = from[c];
      queue[tail++] = n;
    }
  }

  // The nearest coast held by the same nation, beside a reached sea cell.
  const reach = TUNE.landReach;
  const cx = cell % map.w;
  const cy = Math.floor(cell / map.w);
  let best: Landing | null = null;
  let bestD2 = Infinity;
  for (let y = Math.max(0, cy - reach); y <= Math.min(map.h - 1, cy + reach); y++) {
    for (let x = Math.max(0, cx - reach); x <= Math.min(map.w - 1, cx + reach); x++) {
      const d2 = (x - cx) * (x - cx) + (y - cy) * (y - cy);
      if (d2 > reach * reach || d2 > bestD2) continue;
      const c = y * map.w + x;
      if (!map.coast[c] || owner[c] !== holder) continue;
      let sea = -1;
      for (const d of NEXT) {
        const n = c + d;
        if (map.terrain[n] === SEA && dist[n] >= 0 && (sea < 0 || dist[n] < dist[sea])) sea = n;
      }
      if (sea < 0) continue;
      const crossing = dist[sea] + 1;
      if (best && d2 === bestD2 && crossing >= best.dist) continue;
      bestD2 = d2;
      best = { dest: c, src: from[sea], dist: crossing, ticks: Math.ceil(crossing / TUNE.boatSpeed) };
    }
  }
  return best ?? "Nothing near there can be reached by sea";
}

/** The sea cells a boat crosses from the port at `src` to land at `dest`, in order (empty if no way). */
export function seaRoute(map: GameMap, src: number, dest: number): number[] {
  const { size, terrain } = map;
  const step = [-map.w, -1, 1, map.w];
  const goal = new Uint8Array(size);
  for (const d of step) if (terrain[dest + d] === SEA) goal[dest + d] = 1;
  const prev = new Int32Array(size).fill(-2);
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  for (const d of step) {
    const s = src + d;
    if (s < 0 || s >= size || terrain[s] !== SEA || prev[s] !== -2) continue;
    prev[s] = -1;
    queue[tail++] = s;
  }
  while (head < tail) {
    const c = queue[head++];
    if (goal[c]) {
      const route: number[] = [];
      for (let at = c; at >= 0; at = prev[at]) route.push(at);
      return route.reverse();
    }
    const x = c % map.w;
    for (const d of step) {
      if ((d === -1 && x === 0) || (d === 1 && x === map.w - 1)) continue;
      const n = c + d;
      if (n < 0 || n >= size || terrain[n] !== SEA || prev[n] !== -2) continue;
      prev[n] = c;
      queue[tail++] = n;
    }
  }
  return [];
}
