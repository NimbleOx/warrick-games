// CPU nations. A CPU reads the match and gives the same orders a player can, through the match's
// own methods (`pickSpawn`, `attack`, `boat`, `build`, `truce`); it never changes the match any
// other way, and it knows nothing a player can't see. It thinks every second or so, staggered by
// its seed, with its own seeded randomness, so a seeded match plays the same way again.
//
// Each think is one pass over the grid (`scan`): what it borders and what taking each neighbour's
// front would cost, where it could build, and how much unclaimed land is left on each landmass.
// Then, in order: answer truce offers, answer attacks by attacking back (opposing attacks cancel
// one for one, the cheapest defence), offer or break a truce, build one thing, send a boat, rush
// unclaimed land, and go to war with the neighbour that's cheapest to take. Levels differ only in
// the numbers of `STYLES`.

import { mulberry32, type Rng } from "@warrick/kit/shared/rng";
import { MAX_NATIONS, NONE, TICKS_PER_SEC, TUNE } from "./constants";
import { HILL, SEA, type GameMap } from "./maps";
import type { BuildingKind, CpuLevel } from "./protocol";
import { atPeace, boatLanding, buildCost, buildError, capOf, fortCover, spawnError, truceError } from "./rules";
import type { Match } from "./sim";

/** How a level plays: every difference between easy, normal and hard is a number here. */
export interface Style {
  /** Ticks between thoughts. */
  every: number;
  /** When in the pick it chooses its spot: a tick between these. */
  spawnAt: [number, number];
  /** Candidate spots it weighs, and how much luck there is in which one wins. */
  spotTries: number;
  spotNoise: number;
  /** Weighs a spot by the land nearer to it than to the others (rather than by its landmass's size). */
  voronoi: boolean;
  /** Looks one pick ahead: what its spot keeps once the next nation picks. */
  lookahead: boolean;
  /** While unclaimed land borders it, it keeps this share of its cap at home. */
  rushKeep: number;
  /** It goes to war once its people reach this share of its cap (or someone attacks it). */
  warAt: number;
  /** The most of its people one attack takes. */
  send: number;
  /** It keeps this share of its strongest hostile neighbour's people at home, up to `holdCap` of its own cap. */
  hold: number;
  holdCap: number;
  /** An attack must be able to take at least this many cells to be worth sending. */
  minGain: number;
  /** How much of a target's people it expects to answer an attack with (0: it doesn't think about it). */
  respect: number;
  /** Luck in choosing whom to attack: 0 always picks the cheapest. */
  choose: number;
  /** Answers an attack with this many people per attacker, this often. */
  counter: number;
  counterChance: number;
  /** How much more it likes attacking a runaway leader, or a nation others are already attacking. */
  pile: number;
  /** Builds a city once its people reach this share of its cap, or when what it grows pays this many times for it. */
  cityAt: number;
  cityPay: number;
  forts: boolean;
  /** Sends boats at rivals' coasts (every level sends them to unclaimed land). */
  boatRivals: boolean;
  /** Ticks between boats. */
  boatGap: number;
  /** Ticks between its truce offers (0: never offers), and before it asks the same nation again. */
  offerGap: number;
  reofferGap: number;
  /** Whether it weighs an offer (or takes it on a whim), and the chance it takes one. */
  judge: boolean;
  accept: number;
  /** Breaks truces (to stop a leader, or when its partner is the only way to grow). */
  breaks: boolean;
}

export const STYLES: Record<CpuLevel, Style> = {
  easy: {
    every: 20,
    spawnAt: [40, 90],
    spotTries: 40,
    spotNoise: 40,
    voronoi: false,
    lookahead: false,
    rushKeep: 0.2,
    warAt: 0.8,
    send: 0.3,
    hold: 0.6,
    holdCap: 0.5,
    minGain: 6,
    respect: 0,
    choose: 1.2,
    counter: 0.6,
    counterChance: 0.5,
    pile: 0,
    cityAt: 0.95,
    cityPay: 3,
    forts: false,
    boatRivals: false,
    boatGap: 200,
    offerGap: 0,
    reofferGap: 0,
    judge: false,
    accept: 0.5,
    breaks: false,
  },
  normal: {
    every: 10,
    spawnAt: [20, 60],
    spotTries: 150,
    spotNoise: 12,
    voronoi: true,
    lookahead: false,
    rushKeep: 0.12,
    warAt: 0.6,
    send: 0.45,
    hold: 0.4,
    holdCap: 0.4,
    minGain: 8,
    respect: 0.5,
    choose: 0.5,
    counter: 1,
    counterChance: 0.9,
    pile: 0.6,
    cityAt: 0.88,
    cityPay: 1.6,
    forts: true,
    boatRivals: true,
    boatGap: 80,
    offerGap: 600,
    reofferGap: 1500,
    judge: true,
    accept: 0.8,
    breaks: true,
  },
  hard: {
    every: 5,
    spawnAt: [15, 45],
    spotTries: 9999,
    spotNoise: 3,
    voronoi: true,
    lookahead: true,
    rushKeep: 0.1,
    warAt: 0.5,
    send: 0.55,
    hold: 0.35,
    holdCap: 0.35,
    minGain: 10,
    respect: 1,
    choose: 0.15,
    counter: 1.15,
    counterChance: 1,
    pile: 1,
    cityAt: 0.85,
    cityPay: 1.3,
    forts: true,
    boatRivals: true,
    boatGap: 50,
    offerGap: 450,
    reofferGap: 1200,
    judge: true,
    accept: 1,
    breaks: true,
  },
};

/** One CPU nation's memory. */
export interface Brain {
  level: CpuLevel;
  seed: number;
  rng: Rng;
  /** The next tick it thinks. */
  next: number;
  /** The tick of the pick it chooses its spot. */
  spawnAt: number;
  /** Orders given, and how many the rules refused (a CPU shouldn't give orders the rules refuse). */
  orders: number;
  refused: number;
  lastRefusal: string | null;
  /** Per nation: the tick it last offered them a truce, the offer it last answered (its `until`), and since when they've had a truce. */
  offered: number[];
  answered: number[];
  since: number[];
  lastOffer: number;
  /** Not before these ticks: the next boat, and the next look for a building. */
  boatNext: number;
  buildNext: number;
  /** A nation it broke a truce with, to attack once it's over (or -1). */
  foe: number;
}

export function newBrain(level: CpuLevel, seed: number): Brain {
  const style = STYLES[level] ?? STYLES.normal;
  const rng = mulberry32(seed ^ 0x5bd1e995);
  const [lo, hi] = style.spawnAt;
  return {
    level: STYLES[level] ? level : "normal",
    seed,
    rng,
    next: (seed >>> 0) % style.every,
    spawnAt: lo + Math.floor(rng() * (hi - lo + 1)),
    orders: 0,
    refused: 0,
    lastRefusal: null,
    offered: new Array<number>(MAX_NATIONS).fill(-1e9),
    answered: new Array<number>(MAX_NATIONS).fill(-1),
    since: new Array<number>(MAX_NATIONS).fill(-1),
    lastOffer: -1e9,
    boatNext: 0,
    buildNext: 0,
    foe: -1,
  };
}

/**
 * Called for each CPU nation every tick, just before the match steps. It gives its orders through
 * the match's own methods (`pickSpawn`, `attack`, `boat`, `build`, `truce`), and does nothing on
 * most ticks.
 */
export function think(match: Match, slot: number, brain: Brain): void {
  if (match.n < brain.next) return;
  const style = STYLES[brain.level];
  brain.next = match.n + style.every;
  if (match.stage === "pick") return pick(match, slot, brain, style);
  if (match.stage !== "battle" || !match.nations[slot]?.alive) return;
  battle(match, slot, brain, style);
}

/** Count an order, and whether the rules refused it. */
function did(brain: Brain, why: string | null): boolean {
  brain.orders++;
  if (why === null) return true;
  brain.refused++;
  brain.lastRefusal = why;
  return false;
}

// ------------------------------------------------------------------ what a map offers

interface MapInfo {
  /** Land in the square ROOM cells either side of each cell (at most 169), a hill counting half: it costs twice as much to take. */
  room: Float32Array;
  /** Coastal cells on the open sea (not a lake), where ports go and boats land. */
  seaside: Int32Array;
  isSeaside: Uint8Array;
  /** Every SAMPLE-th land cell across and down, by landmass: x, y and its worth (a hill half), … */
  samples: number[][];
  /** Of those, the ones a nation could start on with room around them, and how far each is on average from its landmass's land. */
  cands: Int32Array;
  spread: Float64Array;
}

const ROOM = 6;
/** A spot needs this much land around it (of 169) to be worth starting on. */
const ROOM_MIN = 75;
const SAMPLE = 3;
const infos = new WeakMap<GameMap, MapInfo>();

function infoOf(map: GameMap): MapInfo {
  let info = infos.get(map);
  if (info) return info;
  const { w, h, size, terrain } = map;
  // Land in the square of cells around each (a summed table, so it's one pass).
  const sum = new Int32Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      sum[(y + 1) * (w + 1) + x + 1] =
        (terrain[y * w + x] === SEA ? 0 : terrain[y * w + x] === HILL ? 1 : 2) +
        sum[y * (w + 1) + x + 1] +
        sum[(y + 1) * (w + 1) + x] -
        sum[y * (w + 1) + x];
  const room = new Float32Array(size);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - ROOM);
    const y1 = Math.min(h, y + ROOM + 1);
    for (let x = 0; x < w; x++) {
      if (terrain[y * w + x] === SEA) continue;
      const x0 = Math.max(0, x - ROOM);
      const x1 = Math.min(w, x + ROOM + 1);
      room[y * w + x] = (sum[y1 * (w + 1) + x1] - sum[y0 * (w + 1) + x1] - sum[y1 * (w + 1) + x0] + sum[y0 * (w + 1) + x0]) / 2;
    }
  }
  // The open sea is the biggest body of water.
  const counts = new Map<number, number>();
  for (let c = 0; c < size; c++) if (map.water[c] >= 0) counts.set(map.water[c], (counts.get(map.water[c]) ?? 0) + 1);
  let big = -1;
  let most = 0;
  for (const [id, n] of counts)
    if (n > most) {
      most = n;
      big = id;
    }
  const isSeaside = new Uint8Array(size);
  const list: number[] = [];
  for (let c = 0; c < size; c++) {
    if (!map.coast[c]) continue;
    if (map.water[c - w] === big || map.water[c + w] === big || map.water[c - 1] === big || map.water[c + 1] === big) {
      isSeaside[c] = 1;
      list.push(c);
    }
  }
  const samples: number[][] = map.regionSize.map(() => []);
  for (let y = 1; y < h; y += SAMPLE)
    for (let x = 1; x < w; x += SAMPLE)
      if (terrain[y * w + x] !== SEA) samples[map.region[y * w + x]].push(x, y, terrain[y * w + x] === HILL ? 0.5 : 1);
  const cands: number[] = [];
  const spread: number[] = [];
  for (let y = 1; y < h; y += SAMPLE)
    for (let x = 1; x < w; x += SAMPLE) {
      const c = y * w + x;
      if (terrain[c] === SEA || room[c] < ROOM_MIN || map.regionSize[map.region[c]] < TUNE.minSpawnRegion) continue;
      const list = samples[map.region[c]];
      let sum = 0;
      for (let i = 0; i < list.length; i += 3)
        sum += Math.sqrt((list[i] - x) * (list[i] - x) + (list[i + 1] - y) * (list[i + 1] - y));
      cands.push(c);
      spread.push(sum / (list.length / 3));
    }
  info = {
    room,
    seaside: Int32Array.from(list),
    isSeaside,
    samples,
    cands: Int32Array.from(cands),
    spread: Float64Array.from(spread),
  };
  infos.set(map, info);
  return info;
}

// ------------------------------------------------------------------ picking a spot

function pick(m: Match, me: number, brain: Brain, style: Style): void {
  const nation = m.nations[me];
  if (nation.spawn >= 0) return;
  if (m.n < brain.spawnAt && m.n < m.pickEnd - 2 * style.every) return;
  const { map } = m;
  const info = infoOf(map);
  const spots: number[] = [];
  for (let i = 0; i < m.nations.length; i++) if (i !== me && m.nations[i].spawn >= 0) spots.push(m.nations[i].spawn);
  const fair = map.landCells / m.nations.length;
  const gap2 = TUNE.spawnGap * TUNE.spawnGap;
  const reach = TUNE.spawnGap * 2.5;
  const rng = brain.rng;
  const scored: Spot[] = [];
  if (style.voronoi) {
    // The land that would be nearer to it than to anyone (a sample of it), from spots with room.
    const cands = info.cands;
    const all = style.spotTries >= cands.length;
    for (let t = 0; t < (all ? cands.length : style.spotTries); t++) {
      const k = all ? t : Math.floor(rng() * cands.length);
      const c = cands[k];
      const near = nearestSpot(map, c, spots, reach);
      if (near < gap2) continue;
      const land = nearerLand(map, info, c, spots);
      const score = spotScore(land, fair, info.room[c], near) - info.spread[k] * 0.05 + rng() * style.spotNoise;
      scored.push({ c, near, score });
    }
  } else {
    // A guess at a landmass's worth from its size and the spots on it already.
    const onRegion = new Map<number, number>();
    for (const s of spots) onRegion.set(map.region[s], (onRegion.get(map.region[s]) ?? 0) + 1);
    for (let t = 0; t < style.spotTries; t++) {
      const c = Math.floor(rng() * map.size);
      if (map.terrain[c] === SEA) continue;
      const r = map.region[c];
      const size = map.regionSize[r];
      if (size < TUNE.minSpawnRegion) continue;
      const near = nearestSpot(map, c, spots, reach);
      if (near < gap2) continue;
      const land = size / ((onRegion.get(r) ?? 0) + 1);
      scored.push({ c, near, score: spotScore(land, fair, info.room[c], near) + rng() * style.spotNoise });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  let best = -1;
  // Hard looks ahead: what its best few spots keep once the next nations (up to two) pick the
  // spots that suit them best.
  const waiting = m.nations.filter((x, i) => i !== me && x.spawn < 0).length;
  if (style.lookahead && waiting > 0 && scored.length > 1) {
    const pool = scored.slice(0, 60);
    const options = pool.slice(0, 5);
    for (let i = 0; i < 5 && pool.length > 5; i++) options.push(pool[5 + Math.floor(rng() * (pool.length - 5))]);
    let bestKept = -Infinity;
    for (const mine of options) {
      if (spawnError(m, me, mine.c) !== null) continue;
      const placed = [...spots, mine.c];
      for (let r = 0; r < Math.min(waiting, 2); r++) {
        let reply = -1;
        let replyLand = -1;
        for (const o of pool) {
          if (nearestSpot(map, o.c, placed, reach) < gap2) continue;
          const land = nearerLand(map, info, o.c, placed);
          if (land > replyLand) {
            replyLand = land;
            reply = o.c;
          }
        }
        if (reply >= 0) placed.push(reply);
      }
      const kept = spotScore(nearerLand(map, info, mine.c, placed), fair, info.room[mine.c], mine.near);
      if (kept > bestKept) {
        bestKept = kept;
        best = mine.c;
      }
    }
  }
  if (best < 0)
    for (const x of scored)
      if (spawnError(m, me, x.c) === null) {
        best = x.c;
        break;
      }
  if (best >= 0) did(brain, m.pickSpawn(me, best));
  // Found nothing: try again next time; the match gives a spot to whoever has none at the end.
}

interface Spot {
  c: number;
  score: number;
  near: number;
}

/** The squared distance from `c` to the nearest of `spots`, up to `reach`. */
function nearestSpot(map: GameMap, c: number, spots: number[], reach: number): number {
  const x = c % map.w;
  const y = Math.floor(c / map.w);
  let near = reach * reach;
  for (const s of spots) {
    const dx = (s % map.w) - x;
    const dy = Math.floor(s / map.w) - y;
    const d2 = dx * dx + dy * dy;
    if (d2 < near) near = d2;
  }
  return near;
}

/** A spot's worth: the land it would get (counting more than a fair share for less), its room, and its distance from the others. */
function spotScore(land: number, fair: number, room: number, near2: number): number {
  const worth = Math.min(land, fair * 1.25) + 0.15 * Math.min(land, fair * 3);
  return (worth / fair) * 40 + room * 0.07 + Math.sqrt(near2) * 0.2;
}

/** About how much land on its landmass (a hill counting half) is nearer to `c` than to any of `spots`. */
function nearerLand(map: GameMap, info: MapInfo, c: number, spots: number[]): number {
  const r = map.region[c];
  const list = info.samples[r];
  if (!list) return 0;
  const x = c % map.w;
  const y = Math.floor(c / map.w);
  const rivals: number[] = [];
  for (const s of spots) if (map.region[s] === r) rivals.push(s % map.w, Math.floor(s / map.w));
  let n = 0;
  for (let i = 0; i < list.length; i += 3) {
    const sx = list[i];
    const sy = list[i + 1];
    const d = (sx - x) * (sx - x) + (sy - y) * (sy - y);
    let mine = true;
    for (let k = 0; k < rivals.length; k += 2) {
      const e = (sx - rivals[k]) * (sx - rivals[k]) + (sy - rivals[k + 1]) * (sy - rivals[k + 1]);
      if (e < d) {
        mine = false;
        break;
      }
    }
    if (mine) n += list[i + 2];
  }
  return n * SAMPLE * SAMPLE;
}

// ------------------------------------------------------------------ the scan

const SLOTS = MAX_NATIONS + 1;
const EDGE_SAMPLES = 3;
const INNER_SAMPLES = 8;
const COAST_SAMPLES = 8;

/** What one pass over the grid found, from one nation's side. Reused between thinks. */
const scanned = {
  /** Cell sides shared with each nation (index MAX_NATIONS: unclaimed land), as `borders` counts them. */
  sides: new Float64Array(SLOTS),
  /** The sum, over those sides, of what taking the cell across would cost. */
  cost: new Float64Array(SLOTS),
  /** Of the sides with each nation, how many of ours are under one of our forts. */
  covered: new Float64Array(SLOTS),
  /** A few of our cells on the border with each nation, and the step from each towards them. */
  edge: new Int32Array(SLOTS * EDGE_SAMPLES),
  edgeStep: new Int32Array(SLOTS * EDGE_SAMPLES),
  edgeSeen: new Int32Array(SLOTS),
  /** A few of our cells with only our own land around them, and a few on the open sea. */
  inner: new Int32Array(INNER_SAMPLES),
  innerSeen: 0,
  coast: new Int32Array(COAST_SAMPLES),
  coastSeen: 0,
  /** Unclaimed cells on each landmass, and ours. */
  free: [] as number[],
  mine: [] as number[],
  /** Our land's centre. */
  cx: 0,
  cy: 0,
};

let coverFor: Match | null = null;
let coverKey = -1;
let coverAt: Uint8Array | null = null;

/** Fort cover, worked out again only when the forts change (every CPU in a tick shares it). */
function coverOf(m: Match): Uint8Array | null {
  let key = 0;
  let forts = 0;
  for (const b of m.buildings) {
    if (b.kind !== "fort") continue;
    forts++;
    key = (Math.imul(key, 31) + b.cell * 9 + b.owner + 1) | 0;
  }
  if (!forts) return null;
  if (coverFor !== m || coverKey !== key) {
    coverFor = m;
    coverKey = key;
    coverAt = fortCover(m);
  }
  return coverAt;
}

function scan(m: Match, me: number, rng: Rng, dens: Float64Array, cover: Uint8Array | null, info: MapInfo): void {
  const s = scanned;
  s.sides.fill(0);
  s.cost.fill(0);
  s.covered.fill(0);
  s.edgeSeen.fill(0);
  s.innerSeen = 0;
  s.coastSeen = 0;
  const { map, owner } = m;
  const { terrain, size, region } = map;
  const regions = map.regionSize.length;
  if (s.free.length !== regions) {
    s.free = new Array<number>(regions);
    s.mine = new Array<number>(regions);
  }
  s.free.fill(0);
  s.mine.fill(0);
  const w = map.w;
  const myBit = 1 << me;
  const hillMult = TUNE.hillMult;
  const fortMult = TUNE.fortMult;
  let sx = 0;
  let sy = 0;
  let cells = 0;
  for (let c = 0; c < size; c++) {
    if (terrain[c] === SEA) continue;
    const o = owner[c];
    if (o === NONE) {
      s.free[region[c]]++;
      continue;
    }
    if (o !== me) continue;
    s.mine[region[c]]++;
    cells++;
    sx += c % w;
    sy += (c / w) | 0;
    const mineCovered = cover !== null && (cover[c] & myBit) !== 0;
    let edge = false;
    for (let k = 0; k < 4; k++) {
      const d = k === 0 ? -w : k === 1 ? -1 : k === 2 ? 1 : w;
      const n = c + d;
      if (terrain[n] === SEA) continue;
      const t = owner[n];
      if (t === me) continue;
      edge = true;
      const i = t === NONE ? MAX_NATIONS : t;
      let cost = t === NONE ? TUNE.neutralCost : TUNE.enemyBase + TUNE.defK * dens[t];
      if (terrain[n] === HILL) cost *= hillMult;
      if (t !== NONE && cover !== null && cover[n] & (1 << t)) cost *= fortMult;
      s.sides[i]++;
      s.cost[i] += cost;
      if (mineCovered) s.covered[i]++;
      const seen = s.edgeSeen[i]++;
      const slot = seen < EDGE_SAMPLES ? seen : Math.floor(rng() * (seen + 1));
      if (slot < EDGE_SAMPLES) {
        s.edge[i * EDGE_SAMPLES + slot] = c;
        s.edgeStep[i * EDGE_SAMPLES + slot] = d;
      }
    }
    if (!edge) {
      const seen = s.innerSeen++;
      const slot = seen < INNER_SAMPLES ? seen : Math.floor(rng() * (seen + 1));
      if (slot < INNER_SAMPLES) s.inner[slot] = c;
    }
    if (info.isSeaside[c]) {
      const seen = s.coastSeen++;
      const slot = seen < COAST_SAMPLES ? seen : Math.floor(rng() * (seen + 1));
      if (slot < COAST_SAMPLES) s.coast[slot] = c;
    }
  }
  s.cx = cells ? sx / cells : 0;
  s.cy = cells ? sy / cells : 0;
}

// ------------------------------------------------------------------ the battle

const dens = new Float64Array(MAX_NATIONS);
const incoming = new Float64Array(MAX_NATIONS);
const outgoing = new Float64Array(SLOTS);
const attackers = new Int32Array(SLOTS);

function battle(m: Match, me: number, brain: Brain, style: Style): void {
  const { map, nations } = m;
  const info = infoOf(map);
  const rng = brain.rng;
  const count = nations.length;
  for (let i = 0; i < count; i++) dens[i] = nations[i].cells > 0 ? nations[i].pop / nations[i].cells : 0;
  const cover = coverOf(m);
  scan(m, me, rng, dens, cover, info);
  const s = scanned;

  // Who attacks whom.
  incoming.fill(0);
  outgoing.fill(0);
  attackers.fill(0);
  for (const a of m.attacks) {
    if (a.to === me) incoming[a.from] += a.troops;
    if (a.from === me) outgoing[a.to === NONE ? MAX_NATIONS : a.to] += a.troops;
    if (a.to !== NONE) attackers[a.to]++;
  }

  // The leader, and whether it's running away with the match.
  let leader = -1;
  let second = 0;
  for (let i = 0; i < count; i++) {
    if (!nations[i].alive) continue;
    if (leader < 0 || nations[i].cells > nations[leader].cells) {
      if (leader >= 0) second = Math.max(second, nations[leader].cells);
      leader = i;
    } else second = Math.max(second, nations[i].cells);
  }
  const runaway =
    leader >= 0 && leader !== me && nations[leader].cells >= 0.3 * map.landCells && nations[leader].cells >= 1.4 * second
      ? leader
      : -1;

  // Truces as they stand.
  for (let i = 0; i < count; i++) {
    if (i === me) continue;
    if (atPeace(m, me, i)) {
      if (brain.since[i] < 0) brain.since[i] = m.n;
    } else brain.since[i] = -1;
  }

  // Hostile neighbours by land, and the strongest of them.
  let hostile = 0;
  let threat = 0;
  for (let i = 0; i < count; i++) {
    if (i === me || !s.sides[i] || !nations[i].alive || atPeace(m, me, i)) continue;
    hostile++;
    threat = Math.max(threat, nations[i].pop);
  }
  const cap = capOf(m, me);
  const reserve = Math.min(style.hold * threat, style.holdCap * cap);
  const pop = () => nations[me].pop;

  answerOffers(m, me, brain, style, runaway, hostile);
  counterAttacks(m, me, brain, style);
  truces(m, me, brain, style, runaway, hostile, leader);
  if (m.n >= brain.buildNext) buildSomething(m, me, brain, style, cap, reserve, threat, hostile);
  if (m.n >= brain.boatNext) sail(m, me, brain, style, reserve, runaway);

  // The land rush: keep enough at unclaimed land to take what its front can until the next think.
  const freeSides = s.sides[MAX_NATIONS];
  if (freeSides > 0) {
    const avg = s.cost[MAX_NATIONS] / freeSides;
    const need = freeSides * TUNE.neutralSpeed * 0.75 * style.every * avg * 1.3 + 4;
    const keep = Math.max(reserve, style.rushKeep * cap);
    // An order sends at least a twentieth of its people: more than needed waits in the attack.
    const amount = Math.max(Math.min(need - outgoing[MAX_NATIONS], pop() - keep), 0);
    const pct = Math.max(amount / pop(), 0.05);
    if (amount >= 1 && pop() * (1 - pct) >= keep * 0.5) {
      did(brain, m.attack(me, NONE, pct));
      outgoing[MAX_NATIONS] += pop() * pct;
    }
  }

  war(m, me, brain, style, cap, reserve, runaway);
}

/** Answer the truce offers made to it: once each. */
function answerOffers(m: Match, me: number, brain: Brain, style: Style, runaway: number, hostile: number): void {
  const nations = m.nations;
  for (const t of m.truces) {
    if (t.state !== "offer" || t.by === me || (t.a !== me && t.b !== me)) continue;
    const x = t.by;
    if (brain.answered[x] === t.until) continue;
    brain.answered[x] = t.until;
    const mine = nations[me].pop;
    const theirs = nations[x].pop;
    // Prey: a weaker nation it's attacking now.
    const prey = outgoing[x] > 0 && theirs < 0.8 * mine;
    const suits = x !== runaway && !prey && (hostile >= 2 || theirs >= 0.7 * mine || !scanned.sides[x]);
    const yes = (suits || !style.judge) && brain.rng() < style.accept;
    const op = yes ? "accept" : "decline";
    if (truceError(m, me, x, op) === null) did(brain, m.truce(me, x, op));
  }
}

/** Attack back whoever attacks it: opposing attacks cancel one for one before either takes land. */
function counterAttacks(m: Match, me: number, brain: Brain, style: Style): void {
  if (!style.counter) return;
  const nations = m.nations;
  for (let x = 0; x < nations.length; x++) {
    const t = incoming[x];
    if (!t || !scanned.sides[x] || atPeace(m, me, x)) continue;
    if (brain.rng() >= style.counterChance) continue;
    const pop = nations[me].pop;
    const amount = Math.max(Math.min(t * style.counter - outgoing[x], pop * 0.9), 0.05 * pop);
    if (amount < 1) continue;
    if (did(brain, m.attack(me, x, amount / pop))) {
      outgoing[x] += Math.max(0, amount - t);
      incoming[x] = Math.max(0, t - amount);
    }
  }
}

/** Offer a truce when pressed on two sides; break one to stop a leader, or when the partner is the only way to grow. */
function truces(m: Match, me: number, brain: Brain, style: Style, runaway: number, hostile: number, leader: number): void {
  const nations = m.nations;
  const s = scanned;
  const mine = nations[me].pop;
  if (style.breaks) {
    let pick = -1;
    for (let x = 0; x < nations.length; x++) {
      if (x === me || brain.since[x] < 0) continue;
      const t = m.truces.find((q) => q.state === "on" && ((q.a === me && q.b === x) || (q.b === me && q.a === x)));
      if (!t) continue;
      const age = m.n - brain.since[x];
      // Stop a runaway leader.
      if (x === runaway && age >= 20 * TICKS_PER_SEC) {
        pick = x;
        break;
      }
      // Nowhere else to go: no unclaimed land, no other neighbour worth fighting, and they're weaker.
      if (
        age >= 60 * TICKS_PER_SEC &&
        s.sides[x] > 0 &&
        !s.sides[MAX_NATIONS] &&
        hostile === 0 &&
        nations[x].pop < mine * 1.1 &&
        (pick < 0 || nations[x].pop < nations[pick].pop)
      )
        pick = x;
    }
    if (pick >= 0 && truceError(m, me, pick, "break") === null && did(brain, m.truce(me, pick, "break"))) {
      brain.foe = pick;
      return;
    }
  }
  if (!style.offerGap || m.n < brain.lastOffer + style.offerGap) return;
  // Pressed on two sides: someone attacks it, or a hostile neighbour is stronger.
  if (hostile < 2) return;
  let pressed = false;
  for (let x = 0; x < nations.length; x++) if (incoming[x] > 0 || (s.sides[x] && nations[x].pop > mine)) pressed = true;
  if (!pressed) return;
  let ask = -1;
  for (let x = 0; x < nations.length; x++) {
    if (x === me || !nations[x].alive || !s.sides[x] || atPeace(m, me, x)) continue;
    if (x === runaway || x === leader || x === brain.foe) continue;
    // Not one it's beating.
    if (outgoing[x] > 0 && nations[x].pop < 0.8 * mine) continue;
    if (m.n < brain.offered[x] + style.reofferGap) continue;
    if (ask < 0 || nations[x].pop + incoming[x] > nations[ask].pop + incoming[ask]) ask = x;
  }
  if (ask < 0 || truceError(m, me, ask, "offer") !== null) return;
  brain.offered[ask] = m.n;
  brain.lastOffer = m.n;
  did(brain, m.truce(me, ask, "offer"));
}

/** At most one building a think: a port when it needs one, a fort against a stronger neighbour, a city when nearly full. */
function buildSomething(
  m: Match,
  me: number,
  brain: Brain,
  style: Style,
  cap: number,
  reserve: number,
  threat: number,
  hostile: number,
): void {
  const s = scanned;
  const nations = m.nations;
  const map = m.map;
  const pop = nations[me].pop;
  const spare = (kind: BuildingKind) => pop - buildCost(m, me, kind) >= Math.min(reserve, pop * 0.5) * 0.7;
  brain.buildNext = m.n + 2 * style.every;

  // A port: when there's no unclaimed land left on its own landmass to take by land, and there's
  // unclaimed land elsewhere (or, for those that sail at rivals, nobody left to fight by land).
  let hasPort = false;
  for (const b of m.buildings) if (b.owner === me && b.kind === "port") hasPort = true;
  if (!hasPort && s.coastSeen > 0) {
    let freeAway = 0;
    let freeHome = 0;
    for (let r = 0; r < s.free.length; r++) {
      if (map.regionSize[r] < 8) continue;
      if (s.mine[r]) freeHome += s.free[r];
      else freeAway += s.free[r];
    }
    const stuck = !s.sides[MAX_NATIONS] || freeHome < 0.05 * nations[me].cells;
    const want = stuck && (freeAway >= 20 || (style.boatRivals && hostile === 0));
    if (want && spare("port")) {
      const cell = portSpot(m, me);
      if (cell >= 0) {
        did(brain, m.build(me, "port", cell));
        return;
      }
    }
  }

  // A fort facing a stronger neighbour (or one attacking it) along a border its forts don't cover.
  if (style.forts && hostile > 0) {
    let foe = -1;
    let worst = 0;
    for (let x = 0; x < nations.length; x++) {
      if (x === me || !s.sides[x] || !nations[x].alive || atPeace(m, me, x)) continue;
      if (s.sides[x] < 6 || s.covered[x] > 0.5 * s.sides[x]) continue;
      const press = nations[x].pop / Math.max(1, pop) + (incoming[x] > 0 ? 0.5 : 0);
      if (press > 1.2 && press > worst) {
        worst = press;
        foe = x;
      }
    }
    if (foe >= 0 && spare("fort")) {
      const cell = fortSpot(m, me, foe);
      if (cell >= 0) {
        did(brain, m.build(me, "fort", cell));
        return;
      }
    }
  }

  // A city when nearly full, or when what it grows before the clock runs out pays for it well,
  // once there's no unclaimed land to spend on instead.
  const left = (m.endTick - m.n) / TICKS_PER_SEC;
  const grows = TUNE.city.growCells * TUNE.growPerCell * (1 - pop / cap) * left;
  const worth = pop >= style.cityAt * cap || (!s.sides[MAX_NATIONS] && grows >= buildCost(m, me, "city") * style.cityPay);
  if (worth && spare("city") && threat < pop * 1.5) {
    const cell = citySpot(m, me);
    if (cell >= 0) did(brain, m.build(me, "city", cell));
  }
}

/** The inner cell furthest from its border, of those sampled. */
function citySpot(m: Match, me: number): number {
  const s = scanned;
  const { owner, map } = m;
  let best = -1;
  let bestDepth = -1;
  for (let i = 0; i < Math.min(s.innerSeen, INNER_SAMPLES); i++) {
    const c = s.inner[i];
    let depth = 99;
    for (const d of [-map.w, -1, 1, map.w]) {
      let k = 1;
      while (k < 8 && owner[c + d * k] === me) k++;
      if (k < depth) depth = k;
    }
    if (depth > bestDepth && buildError(m, me, "city", c) === null) {
      bestDepth = depth;
      best = c;
    }
  }
  return best;
}

/** A cell a few steps back from the border with `foe`, so the fort covers it without standing on it. */
function fortSpot(m: Match, me: number, foe: number): number {
  const s = scanned;
  const seen = Math.min(s.edgeSeen[foe], EDGE_SAMPLES);
  for (const back of [2, 3, 1]) {
    for (let i = 0; i < seen; i++) {
      const c = s.edge[foe * EDGE_SAMPLES + i] - s.edgeStep[foe * EDGE_SAMPLES + i] * back;
      if (c >= 0 && c < m.map.size && m.owner[c] === me && buildError(m, me, "fort", c) === null) return c;
    }
  }
  return -1;
}

/** A coastal cell on the open sea, away from its land borders if it can. */
function portSpot(m: Match, me: number): number {
  const s = scanned;
  const { owner, map } = m;
  let best = -1;
  let bestScore = -1;
  for (let i = 0; i < Math.min(s.coastSeen, COAST_SAMPLES); i++) {
    const c = s.coast[i];
    let safe = 0;
    for (const d of [-map.w, -1, 1, map.w]) {
      const n = c + d;
      if (map.terrain[n] === SEA || owner[n] === me) safe++;
    }
    if (safe > bestScore && buildError(m, me, "port", c) === null) {
      bestScore = safe;
      best = c;
    }
  }
  return best;
}

/** Send a boat: to unclaimed coasts it can't reach by land, or (if it does that) to weak rivals' coasts. */
function sail(m: Match, me: number, brain: Brain, style: Style, reserve: number, runaway: number): void {
  const s = scanned;
  const { map, owner, nations } = m;
  let ports = 0;
  for (const b of m.buildings) if (b.owner === me && b.kind === "port") ports++;
  if (!ports) return;
  let out = 0;
  for (const b of m.boats) if (b.from === me) out++;
  if (out >= TUNE.maxBoats) return;
  const pop = nations[me].pop;
  const avail = pop - reserve;
  if (avail < TUNE.minBoat * 2) return;
  brain.boatNext = m.n + style.boatGap;

  // Weigh a sample of the open sea's coasts.
  const info = infoOf(map);
  const rng = brain.rng;
  const cover = coverOf(m);
  let best = -1;
  let bestValue = 0;
  const tries = style.boatRivals ? 40 : 20;
  for (let t = 0; t < tries; t++) {
    const c = info.seaside[Math.floor(rng() * info.seaside.length)];
    const o = owner[c];
    if (o === me) continue;
    let value: number;
    if (o === NONE) {
      const r = map.region[c];
      // Unclaimed land it borders by land on this landmass is for its land rush.
      if (s.mine[r] && s.sides[MAX_NATIONS]) continue;
      value = Math.min(s.free[r], 300) / 30;
    } else {
      if (!style.boatRivals || s.sides[o] || atPeace(m, me, o) || !nations[o].alive) continue;
      let cost = TUNE.enemyBase + TUNE.defK * dens[o];
      if (map.terrain[c] === HILL) cost *= TUNE.hillMult;
      if (cover && cover[c] & (1 << o)) cost *= TUNE.fortMult;
      if (cost * 6 > avail) continue;
      value = (3 / cost) * (o === runaway ? 1 + style.pile : 1);
    }
    const dx = (c % map.w) - s.cx;
    const dy = Math.floor(c / map.w) - s.cy;
    value /= 1 + Math.sqrt(dx * dx + dy * dy) / 50;
    if (value > bestValue) {
      bestValue = value;
      best = c;
    }
  }
  if (best < 0) return;
  const landing = boatLanding(m, me, best);
  if (typeof landing === "string") return;
  const holder = owner[landing.dest];
  let amount: number;
  if (holder === NONE) {
    amount = Math.min(avail * 0.6, 20 + Math.min(s.free[map.region[landing.dest]], 200) * 0.4);
  } else {
    let cost = TUNE.enemyBase + TUNE.defK * dens[holder];
    if (map.terrain[landing.dest] === HILL) cost *= TUNE.hillMult;
    if (cover && cover[landing.dest] & (1 << holder)) cost *= TUNE.fortMult;
    amount = Math.min(avail * 0.5, cost * 16);
    if (amount < cost * 5) return;
  }
  amount = Math.max(amount, 0.05 * pop);
  if (amount < TUNE.minBoat || amount > avail) return;
  did(brain, m.boat(me, best, Math.min(1, amount / pop)));
}

/**
 * Go to war with the neighbour that's cheapest to take, if it has people to spare: what an attack
 * takes is what's left of it after the target answers (attacks cancel one for one), over what each
 * of the target's cells costs.
 */
function war(m: Match, me: number, brain: Brain, style: Style, cap: number, reserve: number, runaway: number): void {
  const s = scanned;
  const nations = m.nations;
  const pop = nations[me].pop;
  if (pop < 1) return;
  const amount = Math.min(pop - reserve, pop * style.send);
  if (amount < 1 || amount < 0.05 * pop) return;
  const rng = brain.rng;
  let best = -1;
  let bestScore = 0;
  let bestAttacked = false;
  for (let x = 0; x < nations.length; x++) {
    if (x === me || !s.sides[x] || !nations[x].alive || atPeace(m, me, x)) continue;
    const avg = s.cost[x] / s.sides[x];
    // What the target can send back: what it holds, less what it's sending at us already (that
    // we cancel first).
    const answer = style.respect * Math.max(0, nations[x].pop);
    const gain = (amount - answer) / avg;
    if (gain < style.minGain) continue;
    let score = gain * Math.min(1, Math.sqrt(s.sides[x] / 12));
    if (incoming[x] > 0) score *= 1.4;
    // Pile on: a runaway leader, and a nation others are already attacking.
    const others = attackers[x] - (outgoing[x] > 0 ? 1 : 0);
    score *= 1 + 0.25 * style.pile * others;
    if (x === runaway) score *= 1 + style.pile;
    if (x === brain.foe) score *= 1.5;
    score *= Math.exp(style.choose * (rng() * 2 - 1));
    if (score > bestScore) {
      bestScore = score;
      best = x;
      bestAttacked = incoming[x] > 0 || x === brain.foe;
    }
  }
  if (best < 0) return;
  // Wait for people while there's unclaimed land to grow into, unless it's answering a war.
  if (!bestAttacked && pop < style.warAt * cap * (s.sides[MAX_NATIONS] > 0 ? 1 : 0.8)) return;
  did(brain, m.attack(me, best, amount / pop));
}
