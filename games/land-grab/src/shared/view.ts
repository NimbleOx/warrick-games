// The client's copy of a match: built from a snapshot and kept up to date by frames. It holds
// what `World` holds, so the same rules questions (`rules.ts`) can be asked of it as of the
// simulation: what something costs, whether a spot can be built on, where a boat would land.

import { fnv1a, rleDecode } from "./codec";
import { NONE } from "./constants";
import { getMap, type GameMap } from "./maps";
import {
  BUILDING_KINDS,
  END_REASONS,
  STAGES,
  TRUCE_STATES,
  type Attack,
  type Boat,
  type Building,
  type EndReason,
  type Ev,
  type Frame,
  type NationView,
  type Snapshot,
  type Stage,
  type Truce,
  type World,
} from "./protocol";

export function decodeAttacks(flat: readonly number[]): Attack[] {
  const out: Attack[] = [];
  for (let i = 0; i + 2 < flat.length; i += 3) out.push({ from: flat[i], to: flat[i + 1], troops: flat[i + 2] });
  return out;
}

export function decodeBoats(flat: readonly number[]): Boat[] {
  const out: Boat[] = [];
  for (let i = 0; i + 6 < flat.length; i += 7) {
    out.push({
      id: flat[i],
      from: flat[i + 1],
      src: flat[i + 2],
      dest: flat[i + 3],
      troops: flat[i + 4],
      left: flat[i + 5],
      arrive: flat[i + 6],
    });
  }
  return out;
}

export function decodeBuildings(flat: readonly number[]): Building[] {
  const out: Building[] = [];
  for (let i = 0; i + 2 < flat.length; i += 3) out.push({ kind: BUILDING_KINDS[flat[i]], cell: flat[i + 1], owner: flat[i + 2] });
  return out;
}

export function decodeTruces(flat: readonly number[]): Truce[] {
  const out: Truce[] = [];
  for (let i = 0; i + 4 < flat.length; i += 5) {
    out.push({ a: flat[i], b: flat[i + 1], state: TRUCE_STATES[flat[i + 2]], by: flat[i + 3], until: flat[i + 4] });
  }
  return out;
}

/** What applying a frame did. */
export interface Applied {
  /** False: the frame didn't follow the last one, or its checksum didn't match. Ask for a snapshot. */
  ok: boolean;
  /** The nations whose land changed shape (the ones that gained and the ones that lost). */
  owners: Set<number>;
  /** The cells that changed owner, and who held each before. */
  cells: number[];
  was: number[];
  events: Ev[];
}

export class MatchView implements World {
  readonly map: GameMap;
  n = 0;
  stage: Stage = "pick";
  pickEnd = 0;
  endTick = 0;
  winner = -1;
  reason: EndReason | null = null;
  readonly owner: Uint8Array;
  nations: NationView[] = [];
  buildings: Building[] = [];
  attacks: Attack[] = [];
  boats: Boat[] = [];
  truces: Truce[] = [];

  constructor(snap: Snapshot) {
    this.map = getMap(snap.map);
    this.owner = new Uint8Array(this.map.size).fill(NONE);
    this.load(snap);
  }

  /** Take a snapshot's match whole. False if it's for another map or doesn't fit. */
  load(snap: Snapshot): boolean {
    if (snap.map !== this.map.id) return false;
    const owner = new Uint8Array(this.map.size);
    if (!rleDecode(snap.owner, owner)) return false;
    this.owner.set(owner);
    this.n = snap.n;
    this.stage = snap.stage;
    this.pickEnd = snap.pickEnd;
    this.endTick = snap.endTick;
    this.winner = snap.winner;
    this.reason = snap.reason;
    const cells = snap.pops.map(() => 0);
    for (let c = 0; c < owner.length; c++) if (owner[c] !== NONE) cells[owner[c]]++;
    this.nations = snap.pops.map((pop, i) => ({
      spawn: snap.spawns[i],
      pop,
      cells: cells[i],
      out: snap.outs[i],
      alive: snap.stage === "pick" || cells[i] > 0,
    }));
    this.attacks = decodeAttacks(snap.a);
    this.boats = decodeBoats(snap.bo);
    this.buildings = decodeBuildings(snap.bu);
    this.truces = decodeTruces(snap.tr);
    return true;
  }

  /** Apply the next frame. */
  apply(f: Frame): Applied {
    const out: Applied = { ok: true, owners: new Set(), cells: [], was: [], events: f.e ?? [] };
    if (f.n !== this.n + 1) {
      out.ok = false;
      return out;
    }
    this.n = f.n;
    const { owner, nations } = this;
    const c = f.c;
    if (c) {
      for (let i = 0; i + 1 < c.length;) {
        const to = c[i];
        const count = c[i + 1];
        i += 2;
        for (const end = i + count; i < end && i < c.length; i++) {
          const cell = c[i];
          const was = owner[cell];
          if (was === to) continue;
          owner[cell] = to;
          out.cells.push(cell);
          out.was.push(was);
          if (was !== NONE) {
            nations[was].cells--;
            out.owners.add(was);
          }
          if (to !== NONE) {
            nations[to].cells++;
            out.owners.add(to);
          }
        }
      }
    }
    for (let i = 0; i < nations.length; i++) nations[i].pop = f.p[i] ?? 0;
    this.attacks = decodeAttacks(f.a);
    if (f.bo) this.boats = decodeBoats(f.bo);
    if (f.bu) this.buildings = decodeBuildings(f.bu);
    if (f.tr) this.truces = decodeTruces(f.tr);
    if (f.sp) f.sp.forEach((spawn, i) => nations[i] && (nations[i].spawn = spawn));
    if (f.st) {
      this.stage = STAGES[f.st[0]];
      this.pickEnd = f.st[1];
      this.endTick = f.st[2];
      this.winner = f.st[3];
      this.reason = f.st[4] >= 0 ? END_REASONS[f.st[4]] : null;
    }
    for (const e of out.events) if (e.k === "out") nations[e.slot].out = f.n;
    if (this.stage !== "pick") for (const nation of nations) nation.alive = nation.cells > 0;
    if (f.h !== undefined && f.h !== fnv1a(owner)) out.ok = false;
    return out;
  }
}
