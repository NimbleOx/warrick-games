import { datan2, dcos, deg, dsin, TAU } from "@warrick/kit/shared/dmath";
import { BALL_RADIUS, CUP_RADIUS, RAIL_HEIGHT, RAIL_WIDTH, TEE_PAD, TICK_HZ, WORLD_H, WORLD_W, secs } from "./constants";

/**
 * A hole as data, and its compiler. A person writes a `HoleDef` (degrees, seconds, shapes by hand);
 * `buildHole` turns it into a `Hole`: rail segments with a grid to find the near ones, zones,
 * movers and tunnels, with every direction already a unit vector (from the kit's dmath, so every
 * engine gets the same numbers). The sim steps a `Hole`; the screen draws it (and its `def`).
 */

// ---------------------------------------------------------------------------------------------
// What a person writes.

/** A point: [x, y] in world units. */
export type Pt = readonly [number, number];

/**
 * A shape. A rect is given by its top-left corner and size, turned `angle` degrees (clockwise on
 * screen, since y is down) about its centre. A poly is any simple polygon.
 */
export type ShapeDef =
  | { type: "rect"; x: number; y: number; w: number; h: number; angle?: number }
  | { type: "circle"; x: number; y: number; r: number }
  | { type: "poly"; points: readonly Pt[] };

export const rect = (x: number, y: number, w: number, h: number, angle = 0): ShapeDef => ({ type: "rect", x, y, w, h, angle });
export const circle = (x: number, y: number, r: number): ShapeDef => ({ type: "circle", x, y, r });
export const poly = (...points: Pt[]): ShapeDef => ({ type: "poly", points });

/** An extra rail: a polyline (closed: back to its start). Low unless `tall` (then a ball can't fly over it). */
export interface WallDef {
  points: readonly Pt[];
  closed?: boolean;
  /** Thickness; `RAIL_WIDTH` if not given. */
  width?: number;
  tall?: boolean;
}

/**
 * The features. Directions (`dir`, `angle`) are degrees from +x towards +y (so 90 is down the
 * screen). Strengths are accelerations in units/s². Periods and phases are seconds.
 */
export type FeatureDef =
  /** A round post that kicks the ball away. `r`: 22 if not given. */
  | { kind: "bumper"; at: Pt; r?: number }
  /** Slows the ball (`TUNE.sandDecel`). */
  | { kind: "sand"; shape: ShapeDef }
  /** A stroke (if the ball was rolling from its own putt), and back where it lay. */
  | { kind: "water"; shape: ShapeDef }
  /**
   * Pushes the ball downhill along `dir`. At or below `TUNE.rollDecel` (150) a ball can rest on it;
   * above, it can't. May cover the cup.
   */
  | { kind: "slope"; shape: ShapeDef; dir: number; strength: number }
  /** Speeds the ball along `dir` while it's on the pad (`DEFAULT_BOOST`, 2400, if no strength). */
  | { kind: "boost"; shape: ShapeDef; dir: number; strength?: number }
  /** In at the `in` mouth, out of `out` moving along `dir`. One way. */
  | { kind: "tunnel"; in: Pt; out: Pt; dir: number }
  /**
   * A jump: a rectangle centred on `at`, rising along `dir`, `length` along it and `width` across.
   * Leave its far edge fast enough along `dir` and the ball flies.
   */
  | { kind: "ramp"; at: Pt; dir: number; length: number; width: number }
  /**
   * A bar `length` long (and `width` thick: `RAIL_WIDTH` × 2 if not given), its centre gliding
   * from `from` to `to` and back once a `period`, eased at the ends. The bar lies at `angle`
   * (default: square to its travel). `phase` shifts it along its beat.
   */
  | { kind: "slider"; from: Pt; to: Pt; length: number; width?: number; angle?: number; period: number; phase?: number }
  /**
   * Arms turning about a pivot `at`: `arms` of them (1 a gate, 2 a bar, 3, 4 a cross; 2 if not
   * given), each `reach` long from the pivot, starting at `angle`. A full turn takes `period`
   * seconds (negative: anticlockwise on screen). With `swing` (degrees) it rocks back and forth
   * through that arc about `angle` once a period instead of turning all the way.
   */
  | {
      kind: "spinner";
      at: Pt;
      reach: number;
      width?: number;
      arms?: number;
      period: number;
      phase?: number;
      angle?: number;
      swing?: number;
    };

export type FeatureKind = FeatureDef["kind"];

export interface HoleDef {
  id: string;
  name: string;
  par: number;
  /** A ball with this many strokes that comes to rest short of the cup is out. */
  strokeLimit: number;
  /** The time limit, from when putting opens. */
  seconds: number;
  /** 1 easy, 2 middling, 3 hard: the quick game takes one hole of each third. */
  difficulty: 1 | 2 | 3;
  tee: Pt;
  cup: Pt;
  /**
   * Where a ball may lie: one or more closed outlines (don't repeat the first point), each railed
   * all the way round. A second outline is an island, reached by a jump or a tunnel.
   */
  green: readonly (readonly Pt[])[];
  walls?: readonly WallDef[];
  /** Solid shapes (tall: nothing flies over them). */
  blocks?: readonly ShapeDef[];
  features?: readonly FeatureDef[];
}

// ---------------------------------------------------------------------------------------------
// What the sim steps.

/** A shape ready for tests: a circle, or a polygon as flat [x0, y0, x1, y1, …], with its bounds. */
export interface CShape {
  circle: boolean;
  /** The circle's centre and radius (for a polygon: its centroid, and 0). */
  cx: number;
  cy: number;
  r: number;
  pts: number[];
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** What a segment is part of. */
export const SEG_GREEN = 0;
export const SEG_WALL = 1;
export const SEG_BLOCK = 2;

/** A rail or a block's edge: a capsule from a to b, `hw` thick each side. */
export interface Seg {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  /** b − a, and its length squared. */
  dx: number;
  dy: number;
  len2: number;
  /** A unit normal (to the left of a → b), for when a ball sits exactly on the line. */
  nx: number;
  ny: number;
  hw: number;
  /** A ball in the air with its bottom above this passes over (Infinity: tall). */
  h: number;
  /** SEG_GREEN, SEG_WALL or SEG_BLOCK, and which outline, wall or block. */
  kind: number;
  of: number;
}

/** Segments by cell: a ball tests only the list for the cell its centre is in. */
export interface Grid {
  size: number;
  cols: number;
  rows: number;
  cells: number[][];
}

export const ZONE_SAND = 1;
export const ZONE_WATER = 2;
export const ZONE_SLOPE = 3;
export const ZONE_BOOST = 4;

/** Sand, water, a slope or a boost pad. `ux`, `uy`: its direction (slopes and boosts). */
export interface Zone {
  kind: number;
  shape: CShape;
  ux: number;
  uy: number;
  strength: number;
  /** Its index in `def.features`. */
  feature: number;
}

/** A round post: a bumper (it kicks) or a round block. */
export interface Post {
  x: number;
  y: number;
  r: number;
  bumper: boolean;
  feature: number;
}

export interface Ramp {
  cx: number;
  cy: number;
  /** Uphill, along which it launches. */
  ux: number;
  uy: number;
  /** Half its length (along) and width (across). */
  hl: number;
  hw: number;
  shape: CShape;
  feature: number;
}

export interface Tunnel {
  ix: number;
  iy: number;
  ox: number;
  oy: number;
  ux: number;
  uy: number;
  feature: number;
}

export const MOVER_SLIDER = 0;
export const MOVER_SPINNER = 1;

/**
 * A moving blocker: `arms` capsules from its centre, each `reach` long and `hw` thick each side,
 * at its angle plus `k`/`arms` of a turn. A slider is a two-armed bar whose centre moves.
 */
export interface Mover {
  kind: number;
  /** Slider: the ends of its travel. Spinner: both are the pivot. */
  fx: number;
  fy: number;
  tx: number;
  ty: number;
  reach: number;
  hw: number;
  arms: number;
  armCos: number[];
  armSin: number[];
  /** Radians. */
  angle: number;
  /** Seconds; a spinner's sign is its direction. */
  period: number;
  phase: number;
  /** Half the swing's arc in radians (0: turning all the way, or a slider). */
  swing: number;
  feature: number;
}

/** Where a mover is at a moment: centre, angle, and their rates (units/s, radians/s). */
export interface Pose {
  x: number;
  y: number;
  a: number;
  vx: number;
  vy: number;
  w: number;
}

export interface Hole {
  def: HoleDef;
  /** Its place in the course (0-based). */
  index: number;
  id: string;
  name: string;
  par: number;
  strokeLimit: number;
  /** The time limit in ticks. */
  timeTicks: number;
  difficulty: number;
  w: number;
  h: number;
  tee: { x: number; y: number };
  cup: { x: number; y: number };
  greens: CShape[];
  /** Every block's shape (polygon blocks are also in `segs`, round ones in `posts`). */
  blockShapes: CShape[];
  segs: Seg[];
  grid: Grid;
  posts: Post[];
  zones: Zone[];
  ramps: Ramp[];
  tunnels: Tunnel[];
  movers: Mover[];
}

// ---------------------------------------------------------------------------------------------
// Shapes.

function polyShape(pts: number[]): CShape {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let sx = 0;
  let sy = 0;
  const n = pts.length / 2;
  for (let i = 0; i < pts.length; i += 2) {
    minX = Math.min(minX, pts[i]);
    maxX = Math.max(maxX, pts[i]);
    minY = Math.min(minY, pts[i + 1]);
    maxY = Math.max(maxY, pts[i + 1]);
    sx += pts[i];
    sy += pts[i + 1];
  }
  return { circle: false, cx: n ? sx / n : 0, cy: n ? sy / n : 0, r: 0, pts, minX, minY, maxX, maxY };
}

/** A rect's corners, clockwise on screen from its top-left (before turning). */
function rectPoints(x: number, y: number, w: number, h: number, angleDeg: number): number[] {
  const cx = x + w / 2;
  const cy = y + h / 2;
  const c = dcos(deg(angleDeg));
  const s = dsin(deg(angleDeg));
  const out: number[] = [];
  for (const [px, py] of [
    [-w / 2, -h / 2],
    [w / 2, -h / 2],
    [w / 2, h / 2],
    [-w / 2, h / 2],
  ]) {
    out.push(cx + px * c - py * s, cy + px * s + py * c);
  }
  return out;
}

/** Compile a shape. */
export function compileShape(def: ShapeDef): CShape {
  if (def.type === "circle") {
    return {
      circle: true,
      cx: def.x,
      cy: def.y,
      r: def.r,
      pts: [],
      minX: def.x - def.r,
      minY: def.y - def.r,
      maxX: def.x + def.r,
      maxY: def.y + def.r,
    };
  }
  if (def.type === "rect") return polyShape(rectPoints(def.x, def.y, def.w, def.h, def.angle ?? 0));
  return polyShape(def.points.flatMap((p) => [p[0], p[1]]));
}

/** Is (x, y) inside the shape? (Even–odd for polygons.) */
export function pointInShape(s: CShape, x: number, y: number): boolean {
  if (x < s.minX || x > s.maxX || y < s.minY || y > s.maxY) return false;
  if (s.circle) {
    const dx = x - s.cx;
    const dy = y - s.cy;
    return dx * dx + dy * dy <= s.r * s.r;
  }
  const p = s.pts;
  const n = p.length;
  let inside = false;
  for (let i = 0, j = n - 2; i < n; j = i, i += 2) {
    const yi = p[i + 1];
    const yj = p[j + 1];
    if (yi > y !== yj > y && x < ((p[j] - p[i]) * (y - yi)) / (yj - yi) + p[i]) inside = !inside;
  }
  return inside;
}

/** Twice a polygon's signed area (flat points). */
function area2(p: readonly number[]): number {
  let a = 0;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) a += p[j] * p[i + 1] - p[i] * p[j + 1];
  return a;
}

/** The squared distance from (px, py) to the segment a–b. */
export function distToSegment2(ax: number, ay: number, bx: number, by: number, px: number, py: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  let u = l2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
  u = u < 0 ? 0 : u > 1 ? 1 : u;
  const qx = ax + u * dx - px;
  const qy = ay + u * dy - py;
  return qx * qx + qy * qy;
}

/** The distance from (px, py) to the segment a–b. */
export const distToSegment = (ax: number, ay: number, bx: number, by: number, px: number, py: number): number =>
  Math.sqrt(distToSegment2(ax, ay, bx, by, px, py));

/** Is (x, y) on one of the hole's green outlines? (Off them all is out of bounds.) */
export function onGreen(hole: Hole, x: number, y: number): boolean {
  for (const g of hole.greens) if (pointInShape(g, x, y)) return true;
  return false;
}

/** The first zone of `kind` (ZONE_*) holding (x, y), or −1. */
export function zoneAt(hole: Hole, kind: number, x: number, y: number): number {
  const zs = hole.zones;
  for (let i = 0; i < zs.length; i++) if (zs[i].kind === kind && pointInShape(zs[i].shape, x, y)) return i;
  return -1;
}

/** Is (x, y) inside a block (polygon or round)? */
export function inBlock(hole: Hole, x: number, y: number): boolean {
  for (const s of hole.blockShapes) if (pointInShape(s, x, y)) return true;
  return false;
}

/** The ramp holding (x, y), or −1. */
export function rampAt(hole: Hole, x: number, y: number): number {
  const rs = hole.ramps;
  for (let i = 0; i < rs.length; i++) {
    const r = rs[i];
    const dx = x - r.cx;
    const dy = y - r.cy;
    const along = dx * r.ux + dy * r.uy;
    const across = dy * r.ux - dx * r.uy;
    if (along >= -r.hl && along <= r.hl && across >= -r.hw && across <= r.hw) return i;
  }
  return -1;
}

/** The distance from (x, y) to the nearest rail, block or post surface (negative: inside one). Not for stepped code. */
export function clearance(hole: Hole, x: number, y: number): number {
  let best = Infinity;
  for (const s of hole.segs) best = Math.min(best, Math.sqrt(distToSegment2(s.ax, s.ay, s.bx, s.by, x, y)) - s.hw);
  for (const p of hole.posts) best = Math.min(best, Math.sqrt((x - p.x) * (x - p.x) + (y - p.y) * (y - p.y)) - p.r);
  return best;
}

// ---------------------------------------------------------------------------------------------
// Movers.

const frac = (v: number): number => v - Math.floor(v);

/**
 * Where mover `i` is at `tick` (fractions allowed): its centre, angle and their rates. Only a
 * function of the tick, so every copy of the world agrees. Writes into `out` if given.
 */
export function moverPose(hole: Hole, i: number, tick: number, out?: Pose): Pose {
  return poseOf(hole.movers[i], tick, out ?? { x: 0, y: 0, a: 0, vx: 0, vy: 0, w: 0 });
}

export function poseOf(m: Mover, tick: number, out: Pose): Pose {
  const t = tick / TICK_HZ + m.phase;
  const p = Math.abs(m.period);
  if (m.kind === MOVER_SLIDER) {
    const u = frac(t / p);
    const tri = u < 0.5 ? 2 * u : 2 - 2 * u;
    const s = tri * tri * (3 - 2 * tri);
    const rate = 6 * tri * (1 - tri) * ((u < 0.5 ? 2 : -2) / p);
    out.x = m.fx + (m.tx - m.fx) * s;
    out.y = m.fy + (m.ty - m.fy) * s;
    out.vx = (m.tx - m.fx) * rate;
    out.vy = (m.ty - m.fy) * rate;
    out.a = m.angle;
    out.w = 0;
    return out;
  }
  out.x = m.fx;
  out.y = m.fy;
  out.vx = 0;
  out.vy = 0;
  const u = frac(t / p);
  if (m.swing > 0) {
    out.a = m.angle + m.swing * dsin(TAU * u);
    out.w = (m.swing * dcos(TAU * u) * TAU) / p;
  } else {
    const dir = m.period < 0 ? -1 : 1;
    out.a = m.angle + dir * TAU * u;
    out.w = (dir * TAU) / p;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Compiling.

const GRID_SIZE = 64;
const DEFAULT_BUMPER_R = 22;
/** A boost pad's push if it doesn't say (units/s²). */
export const DEFAULT_BOOST = 2400;

function addSeg(
  segs: Seg[],
  ax: number,
  ay: number,
  bx: number,
  by: number,
  hw: number,
  h: number,
  kind: number,
  of: number,
): void {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const len = Math.sqrt(len2);
  segs.push({ ax, ay, bx, by, dx, dy, len2, nx: len > 0 ? -dy / len : 0, ny: len > 0 ? dx / len : 1, hw, h, kind, of });
}

function addLoop(segs: Seg[], pts: readonly number[], closed: boolean, hw: number, h: number, kind: number, of: number): void {
  const n = pts.length / 2;
  const last = closed ? n : n - 1;
  for (let i = 0; i < last; i++) {
    const j = (i + 1) % n;
    addSeg(segs, pts[i * 2], pts[i * 2 + 1], pts[j * 2], pts[j * 2 + 1], hw, h, kind, of);
  }
}

function buildGrid(segs: Seg[], w: number, h: number): Grid {
  const cols = Math.ceil(w / GRID_SIZE);
  const rows = Math.ceil(h / GRID_SIZE);
  const cells: number[][] = [];
  for (let i = 0; i < cols * rows; i++) cells.push([]);
  segs.forEach((s, i) => {
    const pad = s.hw + BALL_RADIUS + 2;
    const c0 = Math.max(0, Math.floor((Math.min(s.ax, s.bx) - pad) / GRID_SIZE));
    const c1 = Math.min(cols - 1, Math.floor((Math.max(s.ax, s.bx) + pad) / GRID_SIZE));
    const r0 = Math.max(0, Math.floor((Math.min(s.ay, s.by) - pad) / GRID_SIZE));
    const r1 = Math.min(rows - 1, Math.floor((Math.max(s.ay, s.by) + pad) / GRID_SIZE));
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) cells[r * cols + c].push(i);
  });
  return { size: GRID_SIZE, cols, rows, cells };
}

/** The grid cell's segment list for a point (clamped to the grid, so a ball off the edge still gets the edge's). */
export function cellAt(grid: Grid, x: number, y: number): number[] {
  let c = Math.floor(x / grid.size);
  let r = Math.floor(y / grid.size);
  c = c < 0 ? 0 : c >= grid.cols ? grid.cols - 1 : c;
  r = r < 0 ? 0 : r >= grid.rows ? grid.rows - 1 : r;
  return grid.cells[r * grid.cols + c];
}

const flat = (pts: readonly Pt[]): number[] => pts.flatMap((p) => [p[0], p[1]]);

/** Compile a hole. `index` is its place in the course. */
export function buildHole(def: HoleDef, index = 0): Hole {
  const segs: Seg[] = [];
  const greens: CShape[] = [];
  def.green.forEach((outline, i) => {
    const pts = flat(outline);
    greens.push(polyShape(pts));
    addLoop(segs, pts, true, RAIL_WIDTH / 2, RAIL_HEIGHT, SEG_GREEN, i);
  });
  (def.walls ?? []).forEach((w, i) => {
    addLoop(segs, flat(w.points), !!w.closed, (w.width ?? RAIL_WIDTH) / 2, w.tall ? Infinity : RAIL_HEIGHT, SEG_WALL, i);
  });
  const posts: Post[] = [];
  const blockShapes: CShape[] = [];
  (def.blocks ?? []).forEach((b, i) => {
    const s = compileShape(b);
    blockShapes.push(s);
    if (s.circle) posts.push({ x: s.cx, y: s.cy, r: s.r, bumper: false, feature: -1 });
    else addLoop(segs, s.pts, true, 0, Infinity, SEG_BLOCK, i);
  });

  const zones: Zone[] = [];
  const ramps: Ramp[] = [];
  const tunnels: Tunnel[] = [];
  const movers: Mover[] = [];
  (def.features ?? []).forEach((f, i) => {
    switch (f.kind) {
      case "bumper":
        posts.push({ x: f.at[0], y: f.at[1], r: f.r ?? DEFAULT_BUMPER_R, bumper: true, feature: i });
        break;
      case "sand":
        zones.push({ kind: ZONE_SAND, shape: compileShape(f.shape), ux: 0, uy: 0, strength: 0, feature: i });
        break;
      case "water":
        zones.push({ kind: ZONE_WATER, shape: compileShape(f.shape), ux: 0, uy: 0, strength: 0, feature: i });
        break;
      case "slope":
      case "boost":
        zones.push({
          kind: f.kind === "slope" ? ZONE_SLOPE : ZONE_BOOST,
          shape: compileShape(f.shape),
          ux: dcos(deg(f.dir)),
          uy: dsin(deg(f.dir)),
          strength: f.kind === "slope" ? f.strength : (f.strength ?? DEFAULT_BOOST),
          feature: i,
        });
        break;
      case "tunnel":
        tunnels.push({
          ix: f.in[0],
          iy: f.in[1],
          ox: f.out[0],
          oy: f.out[1],
          ux: dcos(deg(f.dir)),
          uy: dsin(deg(f.dir)),
          feature: i,
        });
        break;
      case "ramp": {
        const x = f.at[0] - f.length / 2;
        const y = f.at[1] - f.width / 2;
        ramps.push({
          cx: f.at[0],
          cy: f.at[1],
          ux: dcos(deg(f.dir)),
          uy: dsin(deg(f.dir)),
          hl: f.length / 2,
          hw: f.width / 2,
          shape: polyShape(rectPoints(x, y, f.length, f.width, f.dir)),
          feature: i,
        });
        break;
      }
      case "slider": {
        const dx = f.to[0] - f.from[0];
        const dy = f.to[1] - f.from[1];
        const angle = f.angle !== undefined ? deg(f.angle) : squareTo(dx, dy);
        movers.push(mover(MOVER_SLIDER, f.from, f.to, f.length / 2, f.width, 2, angle, f.period, f.phase ?? 0, 0, i));
        break;
      }
      case "spinner":
        movers.push(
          mover(
            MOVER_SPINNER,
            f.at,
            f.at,
            f.reach,
            f.width,
            f.arms ?? 2,
            deg(f.angle ?? 0),
            f.period,
            f.phase ?? 0,
            f.swing ? deg(f.swing) / 2 : 0,
            i,
          ),
        );
        break;
    }
  });

  return {
    def,
    index,
    id: def.id,
    name: def.name,
    par: def.par,
    strokeLimit: def.strokeLimit,
    timeTicks: secs(def.seconds),
    difficulty: def.difficulty,
    w: WORLD_W,
    h: WORLD_H,
    tee: { x: def.tee[0], y: def.tee[1] },
    cup: { x: def.cup[0], y: def.cup[1] },
    greens,
    segs,
    grid: buildGrid(segs, WORLD_W, WORLD_H),
    posts,
    blockShapes,
    zones,
    ramps,
    tunnels,
    movers,
  };
}

/** The angle (radians) square to the direction (dx, dy): a slider's default bar. */
const squareTo = (dx: number, dy: number): number => (dx === 0 && dy === 0 ? 0 : datan2(dx, -dy));

function mover(
  kind: number,
  from: Pt,
  to: Pt,
  reach: number,
  width: number | undefined,
  arms: number,
  angle: number,
  period: number,
  phase: number,
  swing: number,
  feature: number,
): Mover {
  const n = Math.max(1, Math.round(arms));
  const armCos: number[] = [];
  const armSin: number[] = [];
  for (let k = 0; k < n; k++) {
    armCos.push(dcos((TAU * k) / n));
    armSin.push(dsin((TAU * k) / n));
  }
  return {
    kind,
    fx: from[0],
    fy: from[1],
    tx: to[0],
    ty: to[1],
    reach,
    hw: (width ?? RAIL_WIDTH * 2) / 2,
    arms: n,
    armCos,
    armSin,
    angle,
    period,
    phase,
    swing,
    feature,
  };
}

/** The arms of a mover at a pose, as segments [ax, ay, bx, by] (from the centre out). */
export function moverArms(m: Mover, pose: Pose): number[][] {
  const c = dcos(pose.a);
  const s = dsin(pose.a);
  const out: number[][] = [];
  for (let k = 0; k < m.arms; k++) {
    const ac = c * m.armCos[k] - s * m.armSin[k];
    const as = s * m.armCos[k] + c * m.armSin[k];
    out.push([pose.x, pose.y, pose.x + ac * m.reach, pose.y + as * m.reach]);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Checking.

const inBounds = (x: number, y: number): boolean => x >= 0 && x <= WORLD_W && y >= 0 && y <= WORLD_H;

function shapeProblem(s: ShapeDef): string | null {
  if (s.type === "rect") return s.w > 0 && s.h > 0 ? null : "a rect with no width or height";
  if (s.type === "circle") return s.r > 0 ? null : "a circle with no radius";
  if (s.points.length < 3) return "a polygon with fewer than 3 points";
  return Math.abs(area2(flat(s.points))) > 1 ? null : "a polygon with no area";
}

function shapeOutOfBounds(s: CShape): boolean {
  return s.minX < 0 || s.minY < 0 || s.maxX > WORLD_W || s.maxY > WORLD_H;
}

/** What's wrong with a hole, as sentences (none: it's fine). */
export function validateHole(def: HoleDef): string[] {
  const out: string[] = [];
  const bad = (m: string): void => void out.push(`${def.id || "?"}: ${m}`);
  if (!def.id) bad("no id");
  if (!def.name) bad("no name");
  if (!(def.par >= 1 && def.par <= 9 && Number.isInteger(def.par))) bad("par must be a whole number from 1 to 9");
  if (!(def.strokeLimit > def.par && Number.isInteger(def.strokeLimit))) bad("the stroke limit must be a whole number above par");
  if (!(def.seconds >= 10)) bad("the time limit is missing or under 10 seconds");
  if (![1, 2, 3].includes(def.difficulty)) bad("difficulty must be 1, 2 or 3");
  if (!def.green.length) bad("no green");
  def.green.forEach((g, i) => {
    if (g.length < 3 || Math.abs(area2(flat(g))) < 1) bad(`green outline ${i} is degenerate`);
    for (const p of g) if (!inBounds(p[0], p[1])) bad(`green outline ${i} goes outside the bounds`);
  });
  (def.walls ?? []).forEach((w, i) => {
    if (w.points.length < 2) bad(`wall ${i} has fewer than 2 points`);
    for (const p of w.points) if (!inBounds(p[0], p[1])) bad(`wall ${i} goes outside the bounds`);
  });
  (def.blocks ?? []).forEach((b, i) => {
    const p = shapeProblem(b);
    if (p) bad(`block ${i} is ${p}`);
  });
  (def.features ?? []).forEach((f, i) => {
    const name = `${f.kind} ${i}`;
    if ("shape" in f) {
      const p = shapeProblem(f.shape);
      if (p) bad(`${name} is ${p}`);
      else if (shapeOutOfBounds(compileShape(f.shape))) bad(`${name} goes outside the bounds`);
    }
    if (f.kind === "slope" && !(f.strength > 0)) bad(`${name} has no strength`);
    if (f.kind === "boost" && f.strength !== undefined && !(f.strength > 0)) bad(`${name} has no strength`);
    if (f.kind === "bumper" && (f.r ?? DEFAULT_BUMPER_R) <= 0) bad(`${name} has no radius`);
    if (f.kind === "ramp" && !(f.length > 0 && f.width > 0)) bad(`${name} has no length or width`);
    if (f.kind === "slider") {
      if (!(f.length > 0)) bad(`${name} has no length`);
      if (f.from[0] === f.to[0] && f.from[1] === f.to[1]) bad(`${name} doesn't move`);
      if (!(f.period > 0)) bad(`${name} needs a period above 0`);
    }
    if (f.kind === "spinner") {
      if (!(f.reach > 0)) bad(`${name} has no reach`);
      if (!f.period) bad(`${name} needs a period`);
      if (f.arms !== undefined && !(f.arms >= 1 && f.arms <= 8)) bad(`${name} needs 1 to 8 arms`);
    }
    const pts: Pt[] = f.kind === "tunnel" ? [f.in, f.out] : f.kind === "slider" ? [f.from, f.to] : "at" in f ? [f.at] : [];
    for (const p of pts) if (!inBounds(p[0], p[1])) bad(`${name} is outside the bounds`);
  });
  if (out.length) return out;

  // The rest needs it compiled.
  const hole = buildHole(def);
  const spot = (what: string, x: number, y: number, room: number): void => {
    if (!onGreen(hole, x, y)) bad(`${what} is off the green`);
    else if (inBlock(hole, x, y)) bad(`${what} is inside a block`);
    else if (clearance(hole, x, y) < room) bad(`${what} is too close to a rail or block`);
    if (zoneAt(hole, ZONE_WATER, x, y) >= 0) bad(`${what} is in water`);
  };
  spot("the tee", hole.tee.x, hole.tee.y, BALL_RADIUS + 2);
  spot("the cup", hole.cup.x, hole.cup.y, CUP_RADIUS);
  const dtc = Math.hypot(hole.tee.x - hole.cup.x, hole.tee.y - hole.cup.y);
  if (dtc < TEE_PAD + CUP_RADIUS + BALL_RADIUS) bad("the tee and the cup are too close");
  if (zoneAt(hole, ZONE_BOOST, hole.tee.x, hole.tee.y) >= 0) bad("the tee is on a boost pad");
  if (rampAt(hole, hole.tee.x, hole.tee.y) >= 0) bad("the tee is on a ramp");
  if (rampAt(hole, hole.cup.x, hole.cup.y) >= 0) bad("the cup is on a ramp");
  if (zoneAt(hole, ZONE_BOOST, hole.cup.x, hole.cup.y) >= 0) bad("the cup is on a boost pad");
  for (const z of hole.zones) {
    if (z.kind === ZONE_SLOPE && z.strength > 150 && pointInShape(z.shape, hole.tee.x, hole.tee.y)) {
      bad("the tee is on a slope too steep to hold a ball");
    }
  }
  hole.tunnels.forEach((t, i) => {
    if (!onGreen(hole, t.ix, t.iy)) bad(`tunnel ${i}'s mouth is off the green`);
    spot(`tunnel ${i}'s exit`, t.ox, t.oy, BALL_RADIUS + 2);
  });
  hole.posts.forEach((p) => {
    if (p.bumper && Math.hypot(p.x - hole.tee.x, p.y - hole.tee.y) < p.r + TEE_PAD + BALL_RADIUS) {
      bad(`bumper ${p.feature} is on the tee pad`);
    }
  });
  // A mover must never reach the tee pad: a ball putted from it would be hit before it's away, and
  // one put back on it could be pinned.
  const pose: Pose = { x: 0, y: 0, a: 0, vx: 0, vy: 0, w: 0 };
  hole.movers.forEach((m, i) => {
    const room = m.hw + BALL_RADIUS + TEE_PAD;
    let teeHit = false;
    for (let k = 0; k < 64 && !teeHit; k++) {
      poseOf(m, (k / 64) * Math.abs(m.period) * TICK_HZ, pose);
      for (const [ax, ay, bx, by] of moverArms(m, pose)) {
        if (distToSegment2(ax, ay, bx, by, hole.tee.x, hole.tee.y) < room * room) teeHit = true;
      }
    }
    if (teeHit) bad(`${def.features![m.feature].kind} ${m.feature} reaches the tee pad`);
    if (m.kind === MOVER_SLIDER && !onGreen(hole, m.fx, m.fy)) bad(`slider ${m.feature} starts off the green`);
    if (m.kind === MOVER_SPINNER && !onGreen(hole, m.fx, m.fy)) bad(`spinner ${m.feature}'s pivot is off the green`);
  });
  return out;
}
