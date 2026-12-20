// Maps. A map is written as blobs of land (ellipses) roughened with seeded noise, a few narrow
// bridges of land, blobs of sea cut out of it (bays and straits), and blobs where hills rise in
// broken ridges. It's built into a grid of terrain the same way in the browser and the worker:
// only + − × ÷ and Math.floor, so both get the same cells. Nothing about a map goes over the wire
// but its id. To add a map, add a MapDef to MAP_DEFS (and to the `map` setting's choices, which
// read it).

import { mulberry32 } from "@warrick/kit/shared/rng";

export const SEA = 0;
export const PLAIN = 1;
export const HILL = 2;

/** An ellipse, in cells: centre and radii. */
export interface Blob {
  x: number;
  y: number;
  rx: number;
  ry: number;
}

export interface MapDef {
  id: string;
  name: string;
  w: number;
  h: number;
  seed: number;
  /** Land is the union of these, with its edge pushed in and out by noise. */
  land: Blob[];
  /** Narrow strips of land laid over it with only a little noise, so they stay whole (a neck between two mainlands). */
  bridges: Blob[];
  /** Cut out of the land afterwards, with a little noise: bays, and the straits that keep islands apart. */
  sea: Blob[];
  /** Hills rise in broken ridges inside these, on land away from the coast. */
  hills: Blob[];
  /** How far the noise moves a coast, in cells (about 4–8). */
  rough: number;
  /** How far the coast is twisted sideways, in cells, which makes capes and bays (about 3–6). */
  warp: number;
  /** Lower makes more hills (about −0.5–0.5). */
  hillLevel: number;
}

export interface GameMap {
  id: string;
  name: string;
  w: number;
  h: number;
  /** w × h. */
  size: number;
  /** SEA, PLAIN or HILL for each cell. The two cells along every edge are always sea. */
  terrain: Uint8Array;
  /** How many land cells there are: shares of the land are out of this. */
  landCells: number;
  /** 1 for land cells with sea on one of their four sides. */
  coast: Uint8Array;
  /** Each land cell's landmass (cells joined by their sides), or -1 for sea. */
  region: Int16Array;
  /** Cells in each landmass. */
  regionSize: number[];
  /** Each sea cell's body of water, or -1 for land. Boats stay in one. */
  water: Int16Array;
}

export const MAP_DEFS: MapDef[] = [
  {
    id: "brackwater",
    name: "Brackwater",
    w: 128,
    h: 80,
    seed: 60,
    rough: 6,
    warp: 5,
    hillLevel: -0.35,
    land: [
      // The west mainland, with its cape to the north-west.
      { x: 24, y: 38, rx: 18, ry: 24.4 },
      { x: 37, y: 27, rx: 12.7, ry: 12.7 },
      { x: 31, y: 56, rx: 13.8, ry: 9.5 },
      { x: 12, y: 25, rx: 8.5, ry: 10.6 },
      // The east mainland.
      { x: 101, y: 30, rx: 21.2, ry: 15.9 },
      { x: 86, y: 40, rx: 12, ry: 8.6 },
      { x: 113, y: 41, rx: 10.5, ry: 9.5 },
      // The north-east island.
      { x: 106, y: 16, rx: 11.7, ry: 7.4 },
      { x: 121, y: 8, rx: 4.8, ry: 4.2 },
      // The north island.
      { x: 62, y: 15, rx: 18, ry: 9.5 },
      { x: 75, y: 10, rx: 6.4, ry: 5.3 },
      // The south-east island.
      { x: 96, y: 68, rx: 20.3, ry: 9 },
      { x: 77, y: 64, rx: 9.5, ry: 7.4 },
      // The south-west island, and the isles.
      { x: 14, y: 70, rx: 11.7, ry: 6.9 },
      { x: 51, y: 67, rx: 8.5, ry: 5.3 },
      { x: 66, y: 31, rx: 5.3, ry: 4.2 },
    ],
    // The neck between the mainlands.
    bridges: [{ x: 60, y: 45, rx: 24, ry: 2.6 }],
    sea: [
      { x: 19, y: 16, rx: 5, ry: 4 },
      { x: 101, y: 48, rx: 5, ry: 4 },
      // Either side of the neck.
      { x: 60, y: 38, rx: 14, ry: 3.5 },
      { x: 60, y: 52, rx: 14, ry: 3.5 },
      // The straits that make the islands.
      { x: 98, y: 56, rx: 34, ry: 3.2 },
      { x: 68, y: 23, rx: 18, ry: 3.2 },
      { x: 84, y: 12, rx: 3, ry: 9 },
      { x: 44, y: 14, rx: 3, ry: 9 },
      { x: 102, y: 21.5, rx: 22, ry: 2.6 },
    ],
    hills: [
      { x: 24, y: 32, rx: 5, ry: 6 },
      { x: 29, y: 58, rx: 9, ry: 4.5 },
      { x: 32, y: 47, rx: 11, ry: 4 },
      { x: 37, y: 20, rx: 4, ry: 2.5 },
      { x: 96, y: 30, rx: 10, ry: 4.5 },
      { x: 111, y: 36, rx: 4, ry: 8 },
      { x: 86, y: 45, rx: 6, ry: 3 },
      { x: 60, y: 10, rx: 9, ry: 4 },
      { x: 99, y: 66, rx: 12, ry: 5 },
      { x: 104, y: 10, rx: 7, ry: 3 },
      { x: 14, y: 70, rx: 5, ry: 3 },
    ],
  },
];

const built = new Map<string, GameMap>();

/** The map with this id (built once), or the first map for an id nobody knows. */
export function getMap(id: string): GameMap {
  const def = MAP_DEFS.find((d) => d.id === id) ?? MAP_DEFS[0];
  let map = built.get(def.id);
  if (!map) built.set(def.id, (map = buildMap(def)));
  return map;
}

/** Smooth noise in about −1…1: random values on a lattice `scale` cells apart, blended between. */
function noise(seed: number, w: number, h: number, scale: number): (x: number, y: number) => number {
  const gw = Math.floor(w / scale) + 3;
  const gh = Math.floor(h / scale) + 3;
  const rng = mulberry32(seed);
  const v: number[] = [];
  for (let i = 0; i < gw * gh; i++) v.push(rng() * 2 - 1);
  return (x, y) => {
    const fx = x / scale;
    const fy = y / scale;
    const ix = Math.floor(fx);
    const iy = Math.floor(fy);
    let tx = fx - ix;
    let ty = fy - iy;
    tx = tx * tx * (3 - 2 * tx);
    ty = ty * ty * (3 - 2 * ty);
    const i = iy * gw + ix;
    const top = v[i] + (v[i + 1] - v[i]) * tx;
    const bottom = v[i + gw] + (v[i + gw + 1] - v[i + gw]) * tx;
    return top + (bottom - top) * ty;
  };
}

/**
 * How far inside the nearest blob a point is, roughly in cells: about the blob's smaller radius
 * over two at its centre, 0 on its edge, negative outside.
 */
function inside(blobs: Blob[], x: number, y: number): number {
  let best = -99;
  for (const b of blobs) {
    const dx = (x - b.x) / b.rx;
    const dy = (y - b.y) / b.ry;
    const r = b.rx < b.ry ? b.rx : b.ry;
    const f = (1 - dx * dx - dy * dy) * 0.5 * r;
    if (f > best) best = f;
  }
  return best;
}

/** Label the cells that pass `test` by connected group (joined by their sides). Returns each group's size. */
function label(w: number, h: number, test: (c: number) => boolean, out: Int16Array): number[] {
  const sizes: number[] = [];
  out.fill(-1);
  const stack: number[] = [];
  for (let start = 0; start < w * h; start++) {
    if (out[start] >= 0 || !test(start)) continue;
    const id = sizes.length;
    let n = 0;
    out[start] = id;
    stack.push(start);
    while (stack.length) {
      const c = stack.pop()!;
      n++;
      const x = c % w;
      if (x > 0 && out[c - 1] < 0 && test(c - 1)) ((out[c - 1] = id), stack.push(c - 1));
      if (x < w - 1 && out[c + 1] < 0 && test(c + 1)) ((out[c + 1] = id), stack.push(c + 1));
      if (c >= w && out[c - w] < 0 && test(c - w)) ((out[c - w] = id), stack.push(c - w));
      if (c < w * (h - 1) && out[c + w] < 0 && test(c + w)) ((out[c + w] = id), stack.push(c + w));
    }
    sizes.push(n);
  }
  return sizes;
}

export function buildMap(def: MapDef): GameMap {
  const { w, h, seed } = def;
  const size = w * h;
  const terrain = new Uint8Array(size);
  // Three sizes of noise for the coast, two to twist it sideways, three for the hills.
  const big = noise(seed, w, h, 13);
  const mid = noise(seed + 1, w, h, 6);
  const fine = noise(seed + 2, w, h, 3);
  const warpX = noise(seed + 3, w, h, 11);
  const warpY = noise(seed + 4, w, h, 11);
  const ridge = noise(seed + 5, w, h, 8);
  const ridgeFine = noise(seed + 6, w, h, 4);
  const breaks = noise(seed + 7, w, h, 9);

  for (let y = 2; y < h - 2; y++) {
    for (let x = 2; x < w - 2; x++) {
      const px = x + 0.5 + warpX(x, y) * def.warp;
      const py = y + 0.5 + warpY(x, y) * def.warp;
      const n = big(x, y) * 0.3 + mid(x, y) * 0.4 + fine(x, y) * 0.3;
      let f = inside(def.land, px, py) + def.rough * n;
      // Land fades out near the map's edge, so no coast runs straight along it.
      const ex = x < w - 1 - x ? x : w - 1 - x;
      const ey = y < h - 1 - y ? y : h - 1 - y;
      const e = ex < ey ? ex : ey;
      if (e < 7) f -= (7 - e) * 0.9;
      const c = y * w + x;
      if (f > 0) terrain[c] = PLAIN;
      if (inside(def.bridges, x + 0.5, y + 0.5) + fine(x, y) * 0.6 > 0) terrain[c] = PLAIN;
      if (inside(def.sea, px, py) + def.rough * n * 0.25 > 0) terrain[c] = SEA;
    }
  }

  // Tidy up: specks of land sink, puddles fill in.
  const groups = new Int16Array(size);
  let sizes = label(w, h, (c) => terrain[c] !== SEA, groups);
  for (let c = 0; c < size; c++) if (groups[c] >= 0 && sizes[groups[c]] < 8) terrain[c] = SEA;
  sizes = label(w, h, (c) => terrain[c] === SEA, groups);
  for (let c = 0; c < size; c++) if (groups[c] >= 0 && sizes[groups[c]] < 6) terrain[c] = PLAIN;

  const coast = coastOf(w, h, terrain);

  // Hills: along the crests of the ridge noise (where it crosses zero), broken up by more noise,
  // inside the hill blobs and never on a coast.
  for (let y = 3; y < h - 3; y++) {
    for (let x = 3; x < w - 3; x++) {
      const c = y * w + x;
      if (terrain[c] === SEA || coast[c]) continue;
      const m = inside(def.hills, x + 0.5 + warpX(x, y) * 3, y + 0.5 + warpY(x, y) * 3);
      if (m <= -1) continue;
      let r = ridge(x, y) + ridgeFine(x, y) * 0.35;
      if (r < 0) r = -r;
      const v = 1 - r * 5 + (m > 2 ? 0.25 : m * 0.125) + breaks(x, y) * 0.4;
      if (v > def.hillLevel) terrain[c] = HILL;
    }
  }

  return mapOf(def.id, def.name, w, h, terrain);
}

function coastOf(w: number, h: number, terrain: Uint8Array): Uint8Array {
  const coast = new Uint8Array(w * h);
  for (let c = 0; c < w * h; c++) {
    if (terrain[c] === SEA) continue;
    if (terrain[c - 1] === SEA || terrain[c + 1] === SEA || terrain[c - w] === SEA || terrain[c + w] === SEA) coast[c] = 1;
  }
  return coast;
}

/**
 * A GameMap from a finished grid of terrain (the two cells along every edge must be sea): works
 * out its coast, landmasses and bodies of water. Tests use it for small maps drawn by hand.
 */
export function mapOf(id: string, name: string, w: number, h: number, terrain: Uint8Array): GameMap {
  const size = w * h;
  let landCells = 0;
  for (let c = 0; c < size; c++) if (terrain[c] !== SEA) landCells++;
  const region = new Int16Array(size);
  const regionSize = label(w, h, (c) => terrain[c] !== SEA, region);
  const water = new Int16Array(size);
  label(w, h, (c) => terrain[c] === SEA, water);
  return { id, name, w, h, size, terrain, landCells, coast: coastOf(w, h, terrain), region, regionSize, water };
}
