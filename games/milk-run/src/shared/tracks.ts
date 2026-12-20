import { datan2 } from "@warrick/kit/shared/dmath";
import { MAX_KARTS } from "./constants";
import { TUNE } from "./tune";

/**
 * The tracks: each a closed loop of road through a village, as data (`TrackDef`), built once at
 * module load into the sampled form the sim, the pilots and the screen use (`Track`).
 *
 * Geometry is built from plain arithmetic and `Math.sqrt` only (and the kit's deterministic
 * `datan2` for headings), so the room and every browser build exactly the same track.
 *
 * Units: x right, y down; a float is a circle of radius 20. Sample 0 is the start/finish line and
 * travel is towards rising indices. A lateral offset `d` is positive to the right of travel.
 */

export interface Point {
  x: number;
  y: number;
}

/** A place on the track with a heading (radians from +x towards +y). */
export interface Spawn {
  x: number;
  y: number;
  a: number;
}

/** What the screen needs to dress a track. */
export interface TrackTheme {
  /** What stands beyond the verge. */
  wall: "hedge" | "stone" | "railing";
  /** Colours (CSS hex). */
  road: string;
  grass: string;
  sky: string;
  fog: string;
  /** What's scattered outside the walls, placed from `seed`. */
  scenery: ("cottage" | "tree" | "lamp" | "pond" | "boat" | "church")[];
  seed: number;
}

export interface TrackDef {
  id: string;
  name: string;
  blurb: string;
  /** Control points of the closed loop, in order of travel; the first is near the start line. */
  points: [number, number][];
  /** Half the road's width. */
  half: number;
  /** The verge's width, beyond the road each side. */
  verge: number;
  /** Where the rows of crates are, as fractions of the lap. */
  crates: number[];
  theme: TrackTheme;
}

/** A crate's place: where it is, and where on the track. */
export interface CratePlace {
  x: number;
  y: number;
  along: number;
  d: number;
  /** Which row (index into the def's `crates`). */
  row: number;
}

/** A built track: the def and its samples. */
export interface Track {
  def: TrackDef;
  id: string;
  name: string;
  half: number;
  verge: number;
  /** The wall's distance from the centre line: `half + verge`. */
  wall: number;
  /** Samples. */
  n: number;
  px: Float64Array;
  py: Float64Array;
  /** Unit tangent and length of the segment from sample i to i + 1 (wrapping), and its heading. */
  tx: Float64Array;
  ty: Float64Array;
  len: Float64Array;
  heading: Float64Array;
  /** Distance along the lap at each sample (cum[0] = 0), and the lap's length. */
  cum: Float64Array;
  total: number;
  /** Signed curvature at each sample (1 / radius; positive turning right). */
  curv: Float64Array;
  /** For the pilots: a speed limit at each sample (from the grip, with room to brake), and the racing line's lateral offset. */
  vmax: Float64Array;
  line: Float64Array;
  /** Bounding box of everything inside the walls. */
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  /** The grid: eight places behind the line, two abreast, best first. */
  grid: Spawn[];
  /** Every crate, row by row. */
  crates: CratePlace[];
  theme: TrackTheme;
}

/** Where a point is on the track (`locate`). */
export interface Located {
  /** The nearest segment, how far along it (0–1), the distance along the lap, and the lateral offset (positive right). */
  seg: number;
  t: number;
  along: number;
  d: number;
  /** The nearest point of the centre line. */
  x: number;
  y: number;
}

/** A point at a distance along the lap and an offset (`pointAt`), with the road's heading there. */
export interface TrackPoint {
  x: number;
  y: number;
  a: number;
  seg: number;
}

/** The step between samples, about. */
export const SEG = 30;
/** `locate` searches this many segments either side of its hint. */
const SEARCH = 4;
/** The racing line keeps this far inside the road's edge (beyond a float's radius). */
const LINE_MARGIN = 20;
/** The racing line's string is pulled tight over these spans (samples either side), this many passes each. */
const LINE_SPANS = [12, 6, 3, 1];
const LINE_PASSES = 60;
/** Then eased over this many samples either side, so where it leaves an edge it bends gently. */
const LINE_EASE = 5;
/** The crates across a row: their offsets from the centre line. */
export const CRATE_LANES = [-72, -24, 24, 72];
/** The pilots' speed limits leave this share of the grip, and of the brakes, in hand. */
const GRIP_SHARE = 0.92;
const BRAKE_SHARE = 0.7;

// ---------------------------------------------------------------------------------------------
// Building.

/** The closed centripetal Catmull-Rom spline through the points, as a dense polyline. */
function spline(points: [number, number][], per: number): Point[] {
  const m = points.length;
  const out: Point[] = [];
  const knot = (a: [number, number], b: [number, number]): number => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    return Math.sqrt(Math.sqrt(dx * dx + dy * dy)) || 1e-6;
  };
  for (let i = 0; i < m; i++) {
    const p0 = points[(i - 1 + m) % m];
    const p1 = points[i];
    const p2 = points[(i + 1) % m];
    const p3 = points[(i + 2) % m];
    const t0 = 0;
    const t1 = t0 + knot(p0, p1);
    const t2 = t1 + knot(p1, p2);
    const t3 = t2 + knot(p2, p3);
    for (let s = 0; s < per; s++) {
      const t = t1 + ((t2 - t1) * s) / per;
      const c = [0, 1].map((k) => {
        const a1 = ((t1 - t) / (t1 - t0)) * p0[k] + ((t - t0) / (t1 - t0)) * p1[k];
        const a2 = ((t2 - t) / (t2 - t1)) * p1[k] + ((t - t1) / (t2 - t1)) * p2[k];
        const a3 = ((t3 - t) / (t3 - t2)) * p2[k] + ((t - t2) / (t3 - t2)) * p3[k];
        const b1 = ((t2 - t) / (t2 - t0)) * a1 + ((t - t0) / (t2 - t0)) * a2;
        const b2 = ((t3 - t) / (t3 - t1)) * a2 + ((t - t1) / (t3 - t1)) * a3;
        return ((t2 - t) / (t2 - t1)) * b1 + ((t - t1) / (t2 - t1)) * b2;
      });
      out.push({ x: c[0], y: c[1] });
    }
  }
  return out;
}

/** Resample a closed polyline at equal steps of about `step`. */
function resample(poly: Point[], step: number): Point[] {
  const m = poly.length;
  const seg: number[] = [];
  let total = 0;
  for (let i = 0; i < m; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % m];
    const l = Math.sqrt((b.x - a.x) * (b.x - a.x) + (b.y - a.y) * (b.y - a.y));
    seg.push(l);
    total += l;
  }
  const n = Math.max(8, Math.round(total / step));
  const h = total / n;
  const out: Point[] = [];
  let i = 0;
  let at = 0; // distance along the polyline at the start of segment i
  for (let k = 0; k < n; k++) {
    const want = k * h;
    while (i < m - 1 && at + seg[i] < want) {
      at += seg[i];
      i++;
    }
    const f = seg[i] > 0 ? (want - at) / seg[i] : 0;
    const a = poly[i];
    const b = poly[(i + 1) % m];
    out.push({ x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f });
  }
  return out;
}

/** Signed curvature of the circle through three points (positive turning right, with y down). */
function curvature3(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  const ux = bx - ax;
  const uy = by - ay;
  const vx = cx - bx;
  const vy = cy - by;
  const cross = ux * vy - uy * vx;
  const lu = Math.sqrt(ux * ux + uy * uy);
  const lv = Math.sqrt(vx * vx + vy * vy);
  const wx = cx - ax;
  const wy = cy - ay;
  const lw = Math.sqrt(wx * wx + wy * wy);
  const den = lu * lv * lw;
  return den > 0 ? (2 * cross) / den : 0;
}

/** A closed box filter of half width `r`, `passes` times. */
function smooth(src: Float64Array, r: number, passes: number): Float64Array {
  const n = src.length;
  let a = Float64Array.from(src);
  for (let p = 0; p < passes; p++) {
    const b = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let s = 0;
      for (let j = -r; j <= r; j++) s += a[(i + j + n) % n];
      b[i] = s / (2 * r + 1);
    }
    a = b;
  }
  return a;
}

/** Build a track from its def. */
export function buildTrack(def: TrackDef): Track {
  const pts = resample(spline(def.points, 64), SEG);
  const n = pts.length;
  const px = new Float64Array(n);
  const py = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    px[i] = pts[i].x;
    py[i] = pts[i].y;
  }
  const tx = new Float64Array(n);
  const ty = new Float64Array(n);
  const len = new Float64Array(n);
  const heading = new Float64Array(n);
  const cum = new Float64Array(n);
  let total = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const dx = px[j] - px[i];
    const dy = py[j] - py[i];
    const l = Math.sqrt(dx * dx + dy * dy);
    len[i] = l;
    tx[i] = dx / l;
    ty[i] = dy / l;
    heading[i] = datan2(ty[i], tx[i]);
    cum[i] = total;
    total += l;
  }
  const curv = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = (i - 1 + n) % n;
    const c = (i + 1) % n;
    curv[i] = curvature3(px[a], py[a], px[i], py[i], px[c], py[c]);
  }

  // The racing line: a string pulled tight round the lap inside the road (each point eased
  // towards the midpoint of its neighbours, coarse spans first, kept `LINE_MARGIN` inside the
  // edges). That is the line of least bending: wide into a bend, the inside at its apex, wide out.
  const reach = def.half - TUNE.radius - LINE_MARGIN;
  const line = new Float64Array(n);
  for (const span of LINE_SPANS) {
    for (let pass = 0; pass < LINE_PASSES; pass++) {
      for (let i = 0; i < n; i++) {
        const a = (i - span + n) % n;
        const c = (i + span) % n;
        const mx = (px[a] - ty[a] * line[a] + px[c] - ty[c] * line[c]) / 2;
        const my = (py[a] + tx[a] * line[a] + py[c] + tx[c] * line[c]) / 2;
        const want = (mx - px[i]) * -ty[i] + (my - py[i]) * tx[i];
        line[i] = Math.max(-reach, Math.min(reach, want));
      }
    }
  }
  const eased = smooth(line, LINE_EASE, 2);
  for (let i = 0; i < n; i++) line[i] = Math.max(-reach, Math.min(reach, eased[i]));

  // Speed limits along the racing line, then a backward pass so there's room to brake.
  const lx = new Float64Array(n);
  const ly = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    lx[i] = px[i] - ty[i] * line[i];
    ly[i] = py[i] + tx[i] * line[i];
  }
  const lc = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = (i - 2 + n) % n;
    const c = (i + 2) % n;
    lc[i] = curvature3(lx[a], ly[a], lx[i], ly[i], lx[c], ly[c]);
  }
  const lcs = smooth(lc, 2, 1);
  const vmax = new Float64Array(n);
  const grip = TUNE.gripMax * GRIP_SHARE;
  for (let i = 0; i < n; i++) {
    const k = Math.max(Math.abs(lcs[i]), Math.abs(lc[i]));
    vmax[i] = k > 1e-9 ? Math.min(TUNE.topSpeed, Math.sqrt(grip / k)) : TUNE.topSpeed;
  }
  const decel = TUNE.brake * BRAKE_SHARE;
  for (let pass = 0; pass < 2; pass++) {
    for (let i = n - 1; i >= 0; i--) {
      const next = vmax[(i + 1) % n];
      vmax[i] = Math.min(vmax[i], Math.sqrt(next * next + 2 * decel * len[i]));
    }
  }

  const wall = def.half + def.verge;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    minX = Math.min(minX, px[i] - wall);
    minY = Math.min(minY, py[i] - wall);
    maxX = Math.max(maxX, px[i] + wall);
    maxY = Math.max(maxY, py[i] + wall);
  }

  const track: Track = {
    def,
    id: def.id,
    name: def.name,
    half: def.half,
    verge: def.verge,
    wall,
    n,
    px,
    py,
    tx,
    ty,
    len,
    heading,
    cum,
    total,
    curv,
    vmax,
    line,
    minX,
    minY,
    maxX,
    maxY,
    grid: [],
    crates: [],
    theme: def.theme,
  };

  for (let g = 0; g < MAX_KARTS; g++) {
    const p = pointAt(track, gridAlong(track, g), (g & 1 ? 1 : -1) * GRID_LANE);
    track.grid.push({ x: p.x, y: p.y, a: p.a });
  }
  def.crates.forEach((f, row) => {
    const along = f * total;
    for (const d of CRATE_LANES) {
      const p = pointAt(track, along, d);
      track.crates.push({ x: p.x, y: p.y, along, d, row });
    }
  });
  return track;
}

/** The grid's lanes: this far either side of the centre line. */
export const GRID_LANE = 45;

/** How far along the lap grid place `g` is: behind the line, two abreast, the right-hand file a little back. */
export function gridAlong(track: Track, g: number): number {
  return track.total - 70 - (g >> 1) * 90 - (g & 1) * 40;
}

// ---------------------------------------------------------------------------------------------
// Where things are.

export function wrapSeg(track: Track, i: number): number {
  const n = track.n;
  return ((i % n) + n) % n;
}

/** A distance along the lap, wrapped into [0, total). */
export function wrapAlong(track: Track, along: number): number {
  const t = track.total;
  const a = along % t;
  return a < 0 ? a + t : a;
}

/** The signed shorter way round from one distance along the lap to another (positive: `to` is ahead). */
export function alongDelta(track: Track, from: number, to: number): number {
  const t = track.total;
  let d = (to - from) % t;
  if (d > t / 2) d -= t;
  else if (d <= -t / 2) d += t;
  return d;
}

/** The segment holding a distance along the lap. */
export function segAt(track: Track, along: number): number {
  const a = wrapAlong(track, along);
  const cum = track.cum;
  let lo = 0;
  let hi = track.n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (cum[mid] <= a) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function nearestIn(track: Track, x: number, y: number, from: number, to: number, out: Located): number {
  const { px, py, tx, ty, len, n } = track;
  let bestD2 = Infinity;
  for (let k = from; k <= to; k++) {
    const i = ((k % n) + n) % n;
    const rx = x - px[i];
    const ry = y - py[i];
    let s = rx * tx[i] + ry * ty[i];
    if (s < 0) s = 0;
    else if (s > len[i]) s = len[i];
    const qx = px[i] + tx[i] * s;
    const qy = py[i] + ty[i] * s;
    const dx = x - qx;
    const dy = y - qy;
    const d2 = dx * dx + dy * dy;
    if (d2 < bestD2) {
      bestD2 = d2;
      out.seg = i;
      out.t = s / len[i];
      out.x = qx;
      out.y = qy;
      // Lateral: along the segment's right-hand normal (−ty, tx).
      out.d = rx * -ty[i] + ry * tx[i];
    }
  }
  out.along = track.cum[out.seg] + out.t * len[out.seg];
  return out.seg;
}

/**
 * Where (x, y) is on the track: the nearest point of the centre line among the segments within a
 * few of `hint` (the last segment known for this thing; −1 searches the whole lap). Searching only
 * near the hint keeps progress continuous and two stretches of road that pass near each other apart.
 * Allocation-free with `out`.
 */
export function locate(track: Track, x: number, y: number, hint: number, out?: Located): Located {
  const o = out ?? { seg: 0, t: 0, along: 0, d: 0, x: 0, y: 0 };
  if (hint < 0) {
    nearestIn(track, x, y, 0, track.n - 1, o);
    return o;
  }
  const seg = nearestIn(track, x, y, hint - SEARCH, hint + SEARCH, o);
  // At the window's edge: it moved further than a step ever takes it; look wider, once.
  const off = alongDelta(track, track.cum[hint], track.cum[seg]);
  if (Math.abs(off) >= (SEARCH - 0.5) * SEG) nearestIn(track, x, y, hint - SEARCH * 4, hint + SEARCH * 4, o);
  return o;
}

/** The point at a distance along the lap and a lateral offset (positive right), with the road's heading. */
export function pointAt(track: Track, along: number, d: number, out?: TrackPoint): TrackPoint {
  const o = out ?? { x: 0, y: 0, a: 0, seg: 0 };
  const a = wrapAlong(track, along);
  const i = segAt(track, a);
  const s = a - track.cum[i];
  const tx = track.tx[i];
  const ty = track.ty[i];
  o.x = track.px[i] + tx * s - ty * d;
  o.y = track.py[i] + ty * s + tx * d;
  o.a = track.heading[i];
  o.seg = i;
  return o;
}

/** A value per sample (like `vmax` or `line`) at a distance along the lap, interpolated. */
export function sampleAt(track: Track, values: Float64Array, along: number): number {
  const a = wrapAlong(track, along);
  const i = segAt(track, a);
  const f = (a - track.cum[i]) / track.len[i];
  return values[i] + (values[(i + 1) % track.n] - values[i]) * f;
}

// ---------------------------------------------------------------------------------------------
// The tracks.

const VILLAGE_GREEN: TrackDef = {
  id: "village-green",
  name: "Village Green",
  blurb: "Wide sweepers round the green and the duck pond. The gentle one.",
  points: [
    [0, 0],
    [1200, 0],
    [2400, 0],
    [3400, 300],
    [3900, 1100],
    [3800, 2000],
    [3200, 2600],
    [2200, 2800],
    [1200, 2500],
    [0, 2500],
    [-1100, 2800],
    [-2000, 2400],
    [-2400, 1500],
    [-2200, 600],
    [-1400, 30],
    [-700, 0],
  ],
  half: 110,
  verge: 50,
  crates: [0.18, 0.5, 0.78],
  theme: {
    wall: "stone",
    road: "#55585e",
    grass: "#6fae4c",
    sky: "#f6c9a0",
    fog: "#e9d6c4",
    scenery: ["cottage", "tree", "lamp", "pond", "church"],
    seed: 11,
  },
};

const DAIRY_LANE: TrackDef = {
  id: "dairy-lane",
  name: "Dairy Lane",
  blurb: "Twisty lanes between the hedgerows, out past the dairy. Mind the bends.",
  points: [
    [0, 0],
    [1000, 0],
    [1600, 250],
    [1800, 800],
    [2200, 1190],
    [2800, 1200],
    [3200, 1200],
    [3390, 1251],
    [3529, 1390],
    [3580, 1580],
    [3529, 1770],
    [3390, 1909],
    [3200, 1960],
    [2850, 1960],
    [2697, 1990],
    [2567, 2077],
    [2480, 2207],
    [2450, 2360],
    [2425, 2560],
    [2330, 2710],
    [2150, 2800],
    [1850, 2780],
    [1550, 2650],
    [1300, 2590],
    [1050, 2650],
    [700, 2800],
    [0, 3100],
    [-700, 2900],
    [-1100, 2500],
    [-1100, 1900],
    [-1400, 1350],
    [-1900, 1050],
    [-2100, 500],
    [-1700, 0],
    [-900, 0],
  ],
  half: 110,
  verge: 50,
  crates: [0.12, 0.42, 0.72],
  theme: {
    wall: "hedge",
    road: "#5b5a58",
    grass: "#5f9a43",
    sky: "#f3b98f",
    fog: "#dccbb6",
    scenery: ["cottage", "tree", "lamp"],
    seed: 23,
  },
};

const HARBOUR_ROAD: TrackDef = {
  id: "harbour-road",
  name: "Harbour Road",
  blurb: "Fast along the sea front, with one hairpin by the slipway.",
  points: [
    [0, 0],
    [1200, 0],
    [2200, 0],
    [3000, 250],
    [3300, 1000],
    [2900, 1800],
    [2000, 2240],
    [1000, 2240],
    [0, 2240],
    [-700, 2240],
    [-1000, 2240],
    [-1300, 2240],
    [-1470, 2194],
    [-1594, 2070],
    [-1640, 1900],
    [-1594, 1730],
    [-1470, 1606],
    [-1300, 1560],
    [-1000, 1560],
    [-700, 1560],
    [-300, 1560],
    [-85, 1502],
    [72, 1345],
    [130, 1130],
    [72, 915],
    [-85, 758],
    [-300, 700],
    [-1000, 700],
    [-1800, 700],
    [-2100, 700],
    [-2400, 700],
    [-2575, 653],
    [-2703, 525],
    [-2750, 350],
    [-2703, 175],
    [-2575, 47],
    [-2400, 0],
    [-2100, 0],
    [-1200, 0],
  ],
  half: 110,
  verge: 50,
  crates: [0.2, 0.47, 0.8],
  theme: {
    wall: "railing",
    road: "#4f5359",
    grass: "#78a957",
    sky: "#f0c4a8",
    fog: "#d7dde0",
    scenery: ["cottage", "lamp", "boat", "tree"],
    seed: 37,
  },
};

export const TRACK_DEFS: TrackDef[] = [VILLAGE_GREEN, DAIRY_LANE, HARBOUR_ROAD];

/** The built tracks, in the order the lobby lists them. */
export const TRACKS: Track[] = TRACK_DEFS.map(buildTrack);

/** A track by id (the first if unknown). */
export function trackById(id: string): Track {
  return TRACKS.find((t) => t.id === id) ?? TRACKS[0];
}
