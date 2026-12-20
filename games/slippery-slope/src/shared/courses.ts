import { datan2, dcos, deg, dsin } from "@warrick/kit/shared/dmath";
import { mulberry32, type Rng } from "@warrick/kit/shared/rng";
import { MAX_SLEDS } from "./constants";
import { TUNE } from "./tune";

/**
 * The courses: each a run down a mountain from a start gate to a finish line, as data
 * (`CourseDef`), built once at module load into the sampled form the sim, the pilots and the
 * screen use (`Course`).
 *
 * Geometry is built from plain arithmetic and `Math.sqrt` only (and the kit's deterministic
 * `datan2` for headings, and its seeded `mulberry32` for the scatter), so the room and every
 * browser build exactly the same course.
 *
 * Units: x right, y down the page; a sled is a circle of radius 20. The run is an open line:
 * sample 0 is the top (a bank closes the course behind the grid there), travel is towards rising
 * indices, and the last sample is the end of the run-out (a bank closes it). A lateral offset `d`
 * is positive to the right of travel. Heights fall down the run and depend only on the distance
 * along it: the course is level from side to side.
 */

export interface Point {
  x: number;
  y: number;
}

/** A place on the course with a heading (radians from +x towards +y). */
export interface Spawn {
  x: number;
  y: number;
  a: number;
}

export type Difficulty = "green" | "blue" | "black";
export type ObstacleKind = "tree" | "rock" | "log";
export type SceneryKind = "pine" | "birch" | "chalet" | "pylon" | "peak" | "hut" | "flags" | "cabin";

/** What the screen needs to dress a course. The view may add fields. */
export interface CourseTheme {
  /** Time of day: sets the light and the sky. */
  time: "morning" | "noon" | "dusk";
  /** Colours (CSS hex): the sky overhead and at the horizon, the fog, the powder and banks, the groomed piste, ice. */
  sky: string;
  horizon: string;
  fog: string;
  snow: string;
  piste: string;
  ice: string;
  /** Fog starts and is full at these distances from the camera (units). */
  fogNear: number;
  fogFar: number;
  /** The sun: colour, strength (about 0.5–2), height above the horizon and bearing in plan (degrees, from +x towards +y). */
  sun: { color: string; intensity: number; elevation: number; azimuth: number };
  /** The sky's fill light. */
  ambient: { color: string; intensity: number };
  /** How thick the forest is beyond the banks: 0 bare to 1 dense. */
  trees: number;
  /** What's scattered beyond the banks, placed from `seed`. */
  scenery: SceneryKind[];
  seed: number;
}

/** A hand-placed obstacle: a tree or rock at a place, or a log across the run (`len` long, centred at `d`). */
export interface ObstacleDef {
  kind: ObstacleKind;
  /** Fraction of the run from the start gate (0) to the finish line (1). */
  at: number;
  d: number;
  /** A log's length across the run. */
  len?: number;
}

export interface CourseDef {
  id: string;
  name: string;
  blurb: string;
  difficulty: Difficulty;
  /** Control points of the open line, in order of travel: the first is behind the start gate, the last at the end of the run-out. */
  points: [number, number][];
  /** Half the piste's width, and the powder's width beyond it each side. */
  half: number;
  powder: number;
  /** The steepness along the run: knots of [fraction of the run, grade], eased between. Grade is height lost per unit travelled. */
  profile: [number, number][];
  /** The run-out's length beyond the finish line, and its grade (0 level, negative rising). */
  runout: number;
  runoutGrade: number;
  /** Kickers: at a fraction of the run, centred at `d`, `half` wide each side, with `kick` the share of speed that becomes lift. */
  kickers: { at: number; d: number; half: number; kick: number }[];
  /** Speed gates: at a fraction of the run, centred at `d`. */
  gates: { at: number; d: number }[];
  /** Ice patches: from and to fractions of the run, centred at `d`, `half` wide each side. */
  ice: { from: number; to: number; d: number; half: number }[];
  /** Hand-placed obstacles. */
  obstacles: ObstacleDef[];
  /** Obstacles placed by rule from `seed` (see `buildCourse`). */
  scatter: { seed: number; trees: number; rocks: number; logs: number };
  theme: CourseTheme;
}

/** An obstacle: a circle. A sled whose `z` is above `h` clears it. */
export interface Obstacle {
  kind: ObstacleKind;
  x: number;
  y: number;
  r: number;
  h: number;
  along: number;
  d: number;
  /** Obstacles with the same group are one thing (a log's circles); every tree and rock is its own. */
  group: number;
}

/** A snow ramp: from its foot at `along` up to its lip at `end`, `height` high there, across `d ± half`. */
export interface Kicker {
  along: number;
  end: number;
  d: number;
  half: number;
  height: number;
  /** The share of the sled's speed down the run that becomes lift at the lip. */
  kick: number;
  /** The foot's centre and the run's heading there. */
  x: number;
  y: number;
  a: number;
}

/** A speed gate: two flags at `d ± half`, at `along`. */
export interface Gate {
  along: number;
  d: number;
  half: number;
  x: number;
  y: number;
  a: number;
}

/** A patch of ice: from `from` to `to` along the run, across `d ± half`. */
export interface Ice {
  from: number;
  to: number;
  d: number;
  half: number;
}

/** A built course: the def and its samples. */
export interface Course {
  def: CourseDef;
  id: string;
  name: string;
  blurb: string;
  difficulty: Difficulty;
  half: number;
  powder: number;
  /** The snow bank's distance from the centre line: `half + powder`. */
  wall: number;
  /** Samples. */
  n: number;
  px: Float64Array;
  py: Float64Array;
  /** Unit tangent, length and heading of the segment from sample i to i + 1 (the last sample repeats the last segment's). */
  tx: Float64Array;
  ty: Float64Array;
  len: Float64Array;
  heading: Float64Array;
  /** Distance along the run at each sample (cum[0] = 0), and the whole line's length (to the end of the run-out). */
  cum: Float64Array;
  total: number;
  /** Signed curvature at each sample (1 / radius; positive turning right). */
  curv: Float64Array;
  /** The grade at each sample (height lost per unit travelled), and the ground's height (0 at the start gate, falling). */
  grade: Float64Array;
  h: Float64Array;
  /** Distances along: the start gate, the finish line. The run is `finish − start`; the run-out lies beyond `finish`. */
  start: number;
  finish: number;
  /** Bounding box of everything inside the banks. */
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  /** The grid: eight places behind the start gate, two rows of four. */
  grid: Spawn[];
  /** Every obstacle, in order along the run. */
  obstacles: Obstacle[];
  kickers: Kicker[];
  gates: Gate[];
  ice: Ice[];
  /**
   * For the pilots: the racing line (a lateral offset per sample, the line of least bending inside
   * the piste); the way through (a lateral offset per sample: the middle of a gap `WAY_GAP` wide
   * that no obstacle blocks, kept near the racing line, moving across at most `WAY_SLOPE` a unit
   * along); and a speed limit along the way (from the grip, with room to brake).
   */
  line: Float64Array;
  way: Float64Array;
  vmax: Float64Array;
  theme: CourseTheme;
}

/** Where a point is on the course (`locate`). */
export interface Located {
  /** The nearest segment, how far along it (0–1, beyond at the ends), the distance along the run, and the lateral offset (positive right). */
  seg: number;
  t: number;
  along: number;
  d: number;
  /** The nearest point of the centre line (beyond the ends, on its extension). */
  x: number;
  y: number;
}

/** A point at a distance along the run and an offset (`pointAt`), with the run's heading there. */
export interface CoursePoint {
  x: number;
  y: number;
  a: number;
  seg: number;
}

/** The step between samples, about. */
export const SEG = 30;
/** The start gate's distance along the run (the grid is behind it). */
export const START = 300;
/** The grid's lanes are this far apart across the run, and its rows this far behind the gate (measured: see "The start and the grid" in CLAUDE.md). */
export const GRID_LANE = 60;
export const GRID_ROWS = [60, 105];
/** The back row's lanes are this far across from the front row's: it looks through the gaps. */
export const GRID_STAGGER = 30;
/** Obstacle heights: a sled with `z` above clears it. Nothing clears a tree. */
export const OBSTACLE_HEIGHT: Record<ObstacleKind, number> = { tree: 400, rock: 22, log: 14 };
/** Obstacle sizes: a tree's radius (from), a rock's (from, to), a log's circles' radius and spacing. */
export const TREE_R = [26, 34];
export const ROCK_R = [16, 26];
export const LOG_R = 12;
export const LOG_STEP = 12;
/** The largest obstacle radius, for searching near a point. */
export const MAX_OBSTACLE_R = 34;
/** A kicker: its ramp's length along the run, and its lip's height. */
export const KICKER_LEN = 150;
export const KICKER_HEIGHT = 30;
/** A speed gate's half width (flag to flag, 140). */
export const GATE_HALF = 70;
/** The way through: a gap this wide, moving across at most this much a unit along. */
export const WAY_GAP = 120;
export const WAY_SLOPE = 0.4;

/** `locate` searches this many segments either side of its hint. */
const SEARCH = 4;
/** The racing line keeps this far inside the piste's edge (beyond a sled's radius). */
const LINE_MARGIN = 20;
const LINE_SPANS = [12, 6, 3, 1];
const LINE_PASSES = 60;
const LINE_EASE = 5;
/** The pilots' speed limits leave this share of the grip, and of the brakes, in hand; and never exceed `VMAX_CAP`. */
const GRIP_SHARE = 0.9;
const BRAKE_SHARE = 0.7;
const VMAX_CAP = 1200;
/** The run-out's grade is eased in over this distance past the finish. */
const RUNOUT_BLEND = 240;
/** The scatter places nothing this close after the start gate, this close before the finish, in a kicker's landing (this long past its lip) or this close to a gate. */
const CLEAR_START = 1500;
const CLEAR_FINISH = 400;
const CLEAR_LANDING = 1000;
const CLEAR_GATE = 250;
/** The way's lateral grid (units) and the most it moves across from one sample to the next (cells). */
const WAY_STEP = 5;
const WAY_MOVE = 2;
/** Passes of easing the way once it's found. */
const WAY_RELAX = 60;
/** An obstacle blocks a sample of the way this far along either side of its centre (beyond its radius): half a step and a sled. */
const WAY_ALONG = SEG / 2 + 20;

// ---------------------------------------------------------------------------------------------
// Building.

/** The open centripetal Catmull-Rom spline through the points, as a dense polyline (ends included). */
function spline(points: [number, number][], per: number): Point[] {
  const m = points.length;
  const at = (i: number): [number, number] => {
    if (i < 0) return [2 * points[0][0] - points[1][0], 2 * points[0][1] - points[1][1]];
    if (i >= m) return [2 * points[m - 1][0] - points[m - 2][0], 2 * points[m - 1][1] - points[m - 2][1]];
    return points[i];
  };
  const knot = (a: [number, number], b: [number, number]): number => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    return Math.sqrt(Math.sqrt(dx * dx + dy * dy)) || 1e-6;
  };
  const out: Point[] = [];
  for (let i = 0; i < m - 1; i++) {
    const p0 = at(i - 1);
    const p1 = at(i);
    const p2 = at(i + 1);
    const p3 = at(i + 2);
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
  out.push({ x: points[m - 1][0], y: points[m - 1][1] });
  return out;
}

/** Resample an open polyline at equal steps of about `step`, both ends kept. */
function resample(poly: Point[], step: number): Point[] {
  const m = poly.length;
  const seg: number[] = [];
  let total = 0;
  for (let i = 0; i < m - 1; i++) {
    const a = poly[i];
    const b = poly[i + 1];
    const l = Math.sqrt((b.x - a.x) * (b.x - a.x) + (b.y - a.y) * (b.y - a.y));
    seg.push(l);
    total += l;
  }
  const n = Math.max(2, Math.round(total / step));
  const h = total / n;
  const out: Point[] = [];
  let i = 0;
  let at = 0;
  for (let k = 0; k <= n; k++) {
    const want = k * h;
    while (i < m - 2 && at + seg[i] < want) {
      at += seg[i];
      i++;
    }
    const f = seg[i] > 0 ? Math.min(1, (want - at) / seg[i]) : 0;
    const a = poly[i];
    const b = poly[i + 1];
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

/** An open box filter of half width `r` (the window shrinks at the ends), `passes` times. */
function smooth(src: Float64Array, r: number, passes: number): Float64Array {
  const n = src.length;
  let a = Float64Array.from(src);
  for (let p = 0; p < passes; p++) {
    const b = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const lo = Math.max(0, i - r);
      const hi = Math.min(n - 1, i + r);
      let s = 0;
      for (let j = lo; j <= hi; j++) s += a[j];
      b[i] = s / (hi - lo + 1);
    }
    a = b;
  }
  return a;
}

const smoothstep = (t: number): number => t * t * (3 - 2 * t);

/** The profile's grade at a fraction of the run, eased between knots. */
function profileAt(profile: [number, number][], f: number): number {
  if (f <= profile[0][0]) return profile[0][1];
  for (let i = 1; i < profile.length; i++) {
    const [f1, g1] = profile[i];
    if (f <= f1) {
      const [f0, g0] = profile[i - 1];
      return g0 + (g1 - g0) * smoothstep((f - f0) / (f1 - f0));
    }
  }
  return profile[profile.length - 1][1];
}

/** Build a course from its def. Throws if its obstacles leave no way through. */
export function buildCourse(def: CourseDef): Course {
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
  for (let i = 0; i < n - 1; i++) {
    const dx = px[i + 1] - px[i];
    const dy = py[i + 1] - py[i];
    const l = Math.sqrt(dx * dx + dy * dy);
    len[i] = l;
    tx[i] = dx / l;
    ty[i] = dy / l;
    heading[i] = datan2(ty[i], tx[i]);
    cum[i] = total;
    total += l;
  }
  cum[n - 1] = total;
  tx[n - 1] = tx[n - 2];
  ty[n - 1] = ty[n - 2];
  len[n - 1] = len[n - 2];
  heading[n - 1] = heading[n - 2];
  const curv = new Float64Array(n);
  for (let i = 1; i < n - 1; i++) curv[i] = curvature3(px[i - 1], py[i - 1], px[i], py[i], px[i + 1], py[i + 1]);
  curv[0] = curv[1];
  curv[n - 1] = curv[n - 2];

  const start = START;
  const finish = total - def.runout;
  const run = finish - start;
  const at = (f: number): number => start + f * run;

  // The grade: the profile over the run, then eased into the run-out's. Heights fall from 0 at the gate.
  const grade = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const g = profileAt(def.profile, Math.max(0, Math.min(1, (cum[i] - start) / run)));
    const past = cum[i] - finish;
    grade[i] = past <= 0 ? g : g + (def.runoutGrade - g) * smoothstep(Math.min(1, past / RUNOUT_BLEND));
  }
  const h = new Float64Array(n);
  for (let i = 1; i < n; i++) h[i] = h[i - 1] - ((grade[i - 1] + grade[i]) / 2) * len[i - 1];

  const wall = def.half + def.powder;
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

  const course: Course = {
    def,
    id: def.id,
    name: def.name,
    blurb: def.blurb,
    difficulty: def.difficulty,
    half: def.half,
    powder: def.powder,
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
    grade,
    h,
    start,
    finish,
    minX,
    minY,
    maxX,
    maxY,
    grid: [],
    obstacles: [],
    kickers: [],
    gates: [],
    ice: [],
    line: new Float64Array(n),
    way: new Float64Array(n),
    vmax: new Float64Array(n),
    theme: def.theme,
  };
  const h0 = heightAt(course, start);
  for (let i = 0; i < n; i++) h[i] -= h0;

  course.line = racingLine(course);

  for (let g = 0; g < MAX_SLEDS; g++) {
    const p = pointAt(course, gridAlong(g), gridLane(g));
    course.grid.push({ x: p.x, y: p.y, a: p.a });
  }
  for (const k of def.kickers) {
    const along = at(k.at);
    const p = pointAt(course, along, k.d);
    course.kickers.push({
      along,
      end: along + KICKER_LEN,
      d: k.d,
      half: k.half,
      height: KICKER_HEIGHT,
      kick: k.kick,
      x: p.x,
      y: p.y,
      a: p.a,
    });
  }
  for (const g of def.gates) {
    const along = at(g.at);
    const p = pointAt(course, along, g.d);
    course.gates.push({ along, d: g.d, half: GATE_HALF, x: p.x, y: p.y, a: p.a });
  }
  for (const c of def.ice) course.ice.push({ from: at(c.from), to: at(c.to), d: c.d, half: c.half });

  // Obstacles: the hand-placed ones, then the scatter around a way through them, then the way.
  const obstacles: Obstacle[] = [];
  let group = 0;
  const addObstacle = (kind: ObstacleKind, along: number, d: number, r: number, g: number): void => {
    const p = pointAt(course, along, d);
    obstacles.push({ kind, x: p.x, y: p.y, r, h: OBSTACLE_HEIGHT[kind], along, d, group: g });
  };
  const addLog = (along: number, d: number, length: number, g: number): void => {
    const pieces = Math.max(2, Math.round(length / LOG_STEP) + 1);
    const step = length / (pieces - 1);
    for (let j = 0; j < pieces; j++) addObstacle("log", along, d - length / 2 + j * step, LOG_R, g);
  };
  for (const o of def.obstacles) {
    if (o.kind === "log") addLog(at(o.at), o.d, o.len ?? 160, group++);
    else addObstacle(o.kind, at(o.at), o.d, o.kind === "tree" ? TREE_R[0] : ROCK_R[1], group++);
  }
  sortObstacles(obstacles);
  const rng = mulberry32(def.scatter.seed);
  const target = wanderTarget(course, rng);
  const rough = wayThrough(course, obstacles, target);
  if (!rough) throw new Error(`${def.id}: its obstacles leave no way through`);
  scatter(course, obstacles, rough, rng, () => group++);
  sortObstacles(obstacles);
  course.obstacles = obstacles;
  const way = wayThrough(course, obstacles, course.line);
  if (!way) throw new Error(`${def.id}: its obstacles leave no way through`);
  course.way = relaxWay(course, obstacles, way);
  course.vmax = speedLimits(course);
  return course;
}

function sortObstacles(list: Obstacle[]): void {
  list.sort((a, b) => a.along - b.along || a.d - b.d);
}

/**
 * The racing line: a string pulled tight down the run inside the piste (each point eased towards
 * the midpoint of its neighbours, coarse spans first), so wide into a bend, the inside at its apex.
 */
function racingLine(c: Course): Float64Array {
  const { n, px, py, tx, ty } = c;
  const reach = c.half - TUNE.radius - LINE_MARGIN;
  const line = new Float64Array(n);
  for (const span of LINE_SPANS) {
    for (let pass = 0; pass < LINE_PASSES; pass++) {
      for (let i = 1; i < n - 1; i++) {
        const a = Math.max(0, i - span);
        const b = Math.min(n - 1, i + span);
        const mx = (px[a] - ty[a] * line[a] + px[b] - ty[b] * line[b]) / 2;
        const my = (py[a] + tx[a] * line[a] + py[b] + tx[b] * line[b]) / 2;
        const want = (mx - px[i]) * -ty[i] + (my - py[i]) * tx[i];
        line[i] = Math.max(-reach, Math.min(reach, want));
      }
    }
  }
  const eased = smooth(line, LINE_EASE, 2);
  for (let i = 0; i < n; i++) line[i] = Math.max(-reach, Math.min(reach, eased[i]));
  return line;
}

/** A target for the scatter's rough way: the racing line, wandering slowly across the piste, so obstacles sometimes sit on the line. */
function wanderTarget(c: Course, rng: Rng): Float64Array {
  const reach = c.half - WAY_GAP / 2;
  const every = 2400;
  const knots: number[] = [];
  for (let s = 0; s <= c.total / every + 1; s++) knots.push((rng() * 2 - 1) * reach * 0.8);
  const out = new Float64Array(c.n);
  for (let i = 0; i < c.n; i++) {
    const f = c.cum[i] / every;
    const k = Math.floor(f);
    const w = knots[k] + (knots[k + 1] - knots[k]) * smoothstep(f - k);
    out[i] = Math.max(-reach, Math.min(reach, c.line[i] + w));
  }
  return out;
}

/** Whether an obstacle blocks the way's gap centred at `d` at a sample `along`. */
function blocks(o: Obstacle, along: number, d: number): boolean {
  return Math.abs(o.along - along) < o.r + WAY_ALONG && Math.abs(o.d - d) < o.r + WAY_GAP / 2;
}

/**
 * The way through: a lateral offset per sample, the middle of a gap `WAY_GAP` wide on the piste
 * that no obstacle blocks, moving across at most `WAY_MOVE` cells a sample, as near `target` as it
 * can be (and as straight). Null if there is none. Obstacles must be in order along the run.
 */
function wayThrough(c: Course, obstacles: Obstacle[], target: Float64Array): Float64Array | null {
  const reach = c.half - WAY_GAP / 2;
  const cells = Math.floor((2 * reach) / WAY_STEP) + 1;
  const lo = -((cells - 1) * WAY_STEP) / 2;
  const n = c.n;
  const INF = 1e18;
  let cost = new Float64Array(cells);
  let next = new Float64Array(cells);
  const from = new Int16Array(n * cells);
  const blocked = new Uint8Array(cells);
  let first = 0;
  for (let i = 0; i < n; i++) {
    const along = c.cum[i];
    while (first < obstacles.length && obstacles[first].along < along - MAX_OBSTACLE_R - WAY_ALONG) first++;
    blocked.fill(0);
    for (let j = first; j < obstacles.length && obstacles[j].along < along + MAX_OBSTACLE_R + WAY_ALONG; j++) {
      const o = obstacles[j];
      for (let k = 0; k < cells; k++) if (!blocked[k] && blocks(o, along, lo + k * WAY_STEP)) blocked[k] = 1;
    }
    const t = target[i];
    for (let k = 0; k < cells; k++) {
      if (blocked[k]) {
        next[k] = INF;
        continue;
      }
      const dev = Math.abs(lo + k * WAY_STEP - t);
      if (i === 0) {
        next[k] = dev;
        continue;
      }
      let best = INF;
      let arg = -1;
      for (let m = Math.max(0, k - WAY_MOVE); m <= Math.min(cells - 1, k + WAY_MOVE); m++) {
        const v = cost[m] + Math.abs(m - k) * WAY_STEP * 4;
        if (v < best) {
          best = v;
          arg = m;
        }
      }
      next[k] = best + dev;
      from[i * cells + k] = arg;
    }
    [cost, next] = [next, cost];
  }
  let end = -1;
  let best = INF;
  for (let k = 0; k < cells; k++)
    if (cost[k] < best) {
      best = cost[k];
      end = k;
    }
  if (end < 0 || best >= INF) return null;
  const way = new Float64Array(n);
  for (let i = n - 1, k = end; i >= 0; i--) {
    way[i] = lo + k * WAY_STEP;
    if (i > 0) k = from[i * cells + k];
  }
  return way;
}

/**
 * Ease the way's steps and swings (each point towards the middle of its neighbours, many passes),
 * never into an obstacle's way: a smoother path for the pilots, and a truer speed limit.
 */
function relaxWay(c: Course, obstacles: Obstacle[], way: Float64Array): Float64Array {
  const reach = c.half - WAY_GAP / 2;
  const out = Float64Array.from(way);
  const near: number[][] = [];
  let first = 0;
  for (let i = 0; i < c.n; i++) {
    const along = c.cum[i];
    while (first < obstacles.length && obstacles[first].along < along - MAX_OBSTACLE_R - WAY_ALONG) first++;
    const list: number[] = [];
    for (let j = first; j < obstacles.length && obstacles[j].along < along + MAX_OBSTACLE_R + WAY_ALONG; j++) list.push(j);
    near.push(list);
  }
  for (let pass = 0; pass < WAY_RELAX; pass++) {
    for (let i = 1; i < c.n - 1; i++) {
      const d = out[i] + ((out[i - 1] + out[i + 1]) / 2 - out[i]) * 0.5;
      if (d > reach || d < -reach) continue;
      if (near[i].some((j) => blocks(obstacles[j], c.cum[i], d))) continue;
      out[i] = d;
    }
  }
  return out;
}

/**
 * The scatter: trees, rocks and logs by rule from the def's seed. None in the first stretch after
 * the gate, near the finish, in a kicker's landing, near a gate or on ice; trees mostly and rocks
 * often in the powder; logs on the piste; nothing on the rough way's gap (with a margin), so a way
 * through is left; nothing too close to another obstacle.
 */
function scatter(c: Course, obstacles: Obstacle[], rough: Float64Array, rng: Rng, nextGroup: () => number): void {
  const lo = c.start + CLEAR_START;
  const hi = c.finish - CLEAR_FINISH;
  const roughAt = (along: number): number => sampleAt(c, rough, along);
  const clearOfFeatures = (along: number, d: number, r: number): boolean => {
    for (const k of c.kickers) if (along > k.along - 200 - r && along < k.end + CLEAR_LANDING + r) return false;
    for (const g of c.gates) if (Math.abs(along - g.along) < CLEAR_GATE + r) return false;
    for (const i of c.ice)
      if (along > i.from - r - 60 && along < i.to + r + 60 && Math.abs(d - i.d) < i.half + r + 40) return false;
    return true;
  };
  const clearOfOthers = (along: number, d: number, r: number): boolean => {
    for (const o of obstacles)
      if (
        Math.abs(o.along - along) < 200 &&
        Math.sqrt((o.along - along) * (o.along - along) + (o.d - d) * (o.d - d)) < o.r + r + 50
      )
        return false;
    return true;
  };
  const clearOfWay = (along: number, d: number, r: number): boolean => {
    for (let s = -r - WAY_ALONG; s <= r + WAY_ALONG; s += 10)
      if (Math.abs(roughAt(along + s) - d) < r + WAY_GAP / 2 + 20) return false;
    return true;
  };
  const place = (kind: "tree" | "rock", count: number, powderShare: number): void => {
    let left = count;
    for (let tries = 0; left > 0 && tries < count * 40; tries++) {
      const along = lo + rng() * (hi - lo);
      const r = kind === "tree" ? TREE_R[0] + rng() * (TREE_R[1] - TREE_R[0]) : ROCK_R[0] + rng() * (ROCK_R[1] - ROCK_R[0]);
      const inPowder = rng() < powderShare;
      const side = rng() < 0.5 ? -1 : 1;
      const d = inPowder ? side * (c.half + r + rng() * Math.max(0, c.powder - 2 * r)) : (rng() * 2 - 1) * (c.half - r);
      if (!clearOfFeatures(along, d, r) || !clearOfOthers(along, d, r)) continue;
      if (!inPowder && !clearOfWay(along, d, r)) continue;
      const p = pointAt(c, along, d);
      obstacles.push({ kind, x: p.x, y: p.y, r, h: OBSTACLE_HEIGHT[kind], along, d, group: nextGroup() });
      left--;
    }
  };
  place("tree", c.def.scatter.trees, 0.7);
  place("rock", c.def.scatter.rocks, 0.5);
  let logs = c.def.scatter.logs;
  for (let tries = 0; logs > 0 && tries < c.def.scatter.logs * 60; tries++) {
    const along = lo + rng() * (hi - lo);
    const length = 120 + rng() * 140;
    const reach = c.half - length / 2 - LOG_R;
    const d = (rng() * 2 - 1) * reach;
    let ok = clearOfFeatures(along, d, length / 2) && clearOfOthers(along, d, length / 2);
    const pieces = Math.max(2, Math.round(length / LOG_STEP) + 1);
    const step = length / (pieces - 1);
    for (let j = 0; ok && j < pieces; j++) ok = clearOfWay(along, d - length / 2 + j * step, LOG_R);
    if (!ok) continue;
    const g = nextGroup();
    for (let j = 0; j < pieces; j++) {
      const dd = d - length / 2 + j * step;
      const p = pointAt(c, along, dd);
      obstacles.push({ kind: "log", x: p.x, y: p.y, r: LOG_R, h: OBSTACLE_HEIGHT.log, along, d: dd, group: g });
    }
    logs--;
  }
}

/**
 * The pilots' speed limit at each sample along the way: the way's curvature against the grip (a
 * share, and ice's on ice), capped, then a backward pass so there's room to brake (the brakes
 * against the slope's pull).
 */
function speedLimits(c: Course): Float64Array {
  const { n } = c;
  const wx = new Float64Array(n);
  const wy = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    wx[i] = c.px[i] - c.ty[i] * c.way[i];
    wy[i] = c.py[i] + c.tx[i] * c.way[i];
  }
  const span = 3;
  const k = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - span);
    const b = Math.min(n - 1, i + span);
    if (a === i || b === i) continue;
    k[i] = Math.abs(curvature3(wx[a], wy[a], wx[i], wy[i], wx[b], wy[b]));
  }
  const ks = smooth(k, 2, 1);
  const vmax = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const kk = Math.max(ks[i], Math.abs(c.curv[i]) * 0.5);
    const grip = TUNE.grip * GRIP_SHARE * (iceAt(c, c.cum[i], c.way[i]) >= 0 ? TUNE.iceGrip : 1);
    vmax[i] = kk > 1e-9 ? Math.min(VMAX_CAP, Math.sqrt(grip / kk)) : VMAX_CAP;
  }
  for (let i = n - 2; i >= 0; i--) {
    const decel = Math.max(60, TUNE.brake * BRAKE_SHARE - TUNE.gravity * c.grade[i]);
    vmax[i] = Math.min(vmax[i], Math.sqrt(vmax[i + 1] * vmax[i + 1] + 2 * decel * c.len[i]));
  }
  return vmax;
}

/** How far along the run grid place `g` is (0–3 the front row, 4–7 the back). */
export function gridAlong(g: number): number {
  return START - GRID_ROWS[g >> 2];
}

/** Grid place `g`'s offset across the run: four lanes `GRID_LANE` apart, the back row's `GRID_STAGGER` across from the front row's (centred between them). */
export function gridLane(g: number): number {
  return ((g & 3) - 1.5) * GRID_LANE + ((g >> 2) - 0.5) * GRID_STAGGER;
}

// ---------------------------------------------------------------------------------------------
// Where things are.

/** The segment holding a distance along the run (clamped to the first and last). */
export function segAt(c: Course, along: number): number {
  const cum = c.cum;
  let lo = 0;
  let hi = c.n - 2;
  if (along <= 0) return 0;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (cum[mid] <= along) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function nearestIn(c: Course, x: number, y: number, from: number, to: number, out: Located): number {
  const { px, py, tx, ty, len } = c;
  const last = c.n - 2;
  const a = Math.max(0, from);
  const b = Math.min(last, to);
  let bestD2 = Infinity;
  for (let i = a; i <= b; i++) {
    const rx = x - px[i];
    const ry = y - py[i];
    let s = rx * tx[i] + ry * ty[i];
    // The ends run on: before the first segment and past the last, the line extends straight.
    if (s < 0 && i > 0) s = 0;
    else if (s > len[i] && i < last) s = len[i];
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
  out.along = c.cum[out.seg] + out.t * len[out.seg];
  return out.seg;
}

/**
 * Where (x, y) is on the course: the nearest point of the centre line among the segments within a
 * few of `hint` (the last segment known for this thing; −1 searches the whole run). Searching only
 * near the hint keeps progress continuous. Before the top and past the bottom, `along` runs on
 * below 0 and beyond `total`. Allocation-free with `out`.
 */
export function locate(c: Course, x: number, y: number, hint: number, out?: Located): Located {
  const o = out ?? { seg: 0, t: 0, along: 0, d: 0, x: 0, y: 0 };
  if (hint < 0) {
    nearestIn(c, x, y, 0, c.n - 2, o);
    return o;
  }
  const seg = nearestIn(c, x, y, hint - SEARCH, hint + SEARCH, o);
  // At the window's edge: it moved further than a step ever takes it; look wider, once.
  const off = c.cum[seg] - c.cum[Math.min(hint, c.n - 1)];
  if (Math.abs(off) >= (SEARCH - 0.5) * SEG) nearestIn(c, x, y, hint - SEARCH * 4, hint + SEARCH * 4, o);
  return o;
}

/** The point at a distance along the run and a lateral offset (positive right), with the run's heading. Beyond the ends, on the line's extension. */
export function pointAt(c: Course, along: number, d: number, out?: CoursePoint): CoursePoint {
  const o = out ?? { x: 0, y: 0, a: 0, seg: 0 };
  const i = segAt(c, along);
  const s = along - c.cum[i];
  const tx = c.tx[i];
  const ty = c.ty[i];
  o.x = c.px[i] + tx * s - ty * d;
  o.y = c.py[i] + ty * s + tx * d;
  o.a = c.heading[i];
  o.seg = i;
  return o;
}

/** A value per sample (like `vmax`, `line`, `way`, `grade` or `h`) at a distance along the run, interpolated (held at the ends). */
export function sampleAt(c: Course, values: Float64Array, along: number): number {
  if (along <= 0) return values[0];
  if (along >= c.total) return values[c.n - 1];
  const i = segAt(c, along);
  const f = (along - c.cum[i]) / c.len[i];
  return values[i] + (values[i + 1] - values[i]) * f;
}

/** The ground's height at a distance along the run (0 at the start gate, falling; level from side to side). */
export function heightAt(c: Course, along: number): number {
  return sampleAt(c, c.h, along);
}

/** The grade at a distance along the run: height lost per unit travelled (negative rising). */
export function gradeAt(c: Course, along: number): number {
  return sampleAt(c, c.grade, along);
}

/** The ground's height at (x, y), and the grade there, with where it is (for the screen: one `locate` for both). */
export function groundAt(
  c: Course,
  x: number,
  y: number,
  hint: number,
  out?: Located,
): { h: number; grade: number; at: Located } {
  const at = locate(c, x, y, hint, out);
  return { h: heightAt(c, at.along), grade: gradeAt(c, at.along), at };
}

/** The index of the first obstacle at or beyond `along` (obstacles are in order along the run); `obstacles.length` if none. */
export function firstObstacle(c: Course, along: number): number {
  const list = c.obstacles;
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].along < along) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The ice patch at a place on the course, or −1. */
export function iceAt(c: Course, along: number, d: number): number {
  for (let i = 0; i < c.ice.length; i++) {
    const p = c.ice[i];
    if (along >= p.from && along <= p.to && Math.abs(d - p.d) <= p.half) return i;
  }
  return -1;
}

/** Whether an offset across the run is in the powder (or beyond: the bank). */
export function inPowder(c: Course, d: number): boolean {
  return d > c.half || d < -c.half;
}

/** A kicker's surface above the ground at a place (0 off every ramp), for drawing a grounded sled on it. */
export function rampAt(c: Course, along: number, d: number): number {
  for (const k of c.kickers) {
    if (along < k.along || along > k.end || Math.abs(d - k.d) > k.half) continue;
    return (k.height * (along - k.along)) / (k.end - k.along);
  }
  return 0;
}

/** How far down the run a distance along is: 0 at the start gate, 1 at the finish line (beyond either end, clamped). */
export function runShare(c: Course, along: number): number {
  return Math.max(0, Math.min(1, (along - c.start) / (c.finish - c.start)));
}

// ---------------------------------------------------------------------------------------------
// The courses.

/** A leg of a course's line: a straight `[length]`, or a bend `[radius, degrees]` (positive turning right). */
type Leg = [number] | [number, number];

/**
 * Control points for a line drawn as legs from the top, heading straight down the page (+y):
 * straights every 1000 or so, bends every 250 or so of arc. Plain arithmetic and the kit's `dsin`
 * and `dcos`, rounded to whole units.
 */
export function legs(list: Leg[]): [number, number][] {
  let x = 0;
  let y = 0;
  let a = deg(90);
  const out: [number, number][] = [[0, 0]];
  for (const leg of list) {
    if (leg.length === 1) {
      const steps = Math.max(1, Math.round(leg[0] / 1000));
      for (let s = 0; s < steps; s++) {
        x += (dcos(a) * leg[0]) / steps;
        y += (dsin(a) * leg[0]) / steps;
        out.push([Math.round(x), Math.round(y)]);
      }
    } else {
      const [r, degrees] = leg;
      const turn = deg(degrees);
      const steps = Math.max(2, Math.round((r * Math.abs(turn)) / 250));
      // Round the bend's centre, to the right for a right turn.
      const side = turn > 0 ? 1 : -1;
      const cx = x - dsin(a) * r * side;
      const cy = y + dcos(a) * r * side;
      const a0 = a - side * deg(90);
      for (let s = 1; s <= steps; s++) {
        const t = a0 + (turn * s) / steps;
        x = cx + dcos(t) * r;
        y = cy + dsin(t) * r;
        out.push([Math.round(x), Math.round(y)]);
      }
      a += turn;
    }
  }
  return out;
}

const MARMOT_MEADOW: CourseDef = {
  id: "marmot-meadow",
  name: "Marmot Meadow",
  blurb: "Broad sunny sweeps above the tree line, with room to learn. The gentle one.",
  difficulty: "green",
  points: legs([
    [2400],
    [1400, 40],
    [2800],
    [1400, -80],
    [2800],
    [1600, 80],
    [3100],
    [1500, -70],
    [2800],
    [1400, 60],
    [3100],
    [1600, -50],
    [2800],
    [1500, 60],
    [2800],
    [1500, -40],
    [3600],
    [1800],
  ]),
  half: 190,
  powder: 70,
  profile: [
    [0, 0.15],
    [0.1, 0.21],
    [0.25, 0.17],
    [0.4, 0.24],
    [0.55, 0.19],
    [0.7, 0.25],
    [0.85, 0.17],
    [1, 0.13],
  ],
  runout: 1600,
  runoutGrade: -0.04,
  kickers: [
    { at: 0.345, d: 0, half: 90, kick: 0.45 },
    { at: 0.7, d: -40, half: 80, kick: 0.45 },
  ],
  gates: [
    { at: 0.1, d: 40 },
    { at: 0.48, d: -50 },
    { at: 0.6, d: 50 },
    { at: 0.82, d: 0 },
  ],
  ice: [],
  obstacles: [],
  scatter: { seed: 101, trees: 40, rocks: 12, logs: 0 },
  theme: {
    time: "morning",
    sky: "#6fb4ec",
    horizon: "#dcefff",
    fog: "#e3eef8",
    snow: "#f7fbff",
    piste: "#eef4fb",
    ice: "#a9d6f2",
    fogNear: 2500,
    fogFar: 12000,
    sun: { color: "#fff2d6", intensity: 1.5, elevation: 28, azimuth: 120 },
    ambient: { color: "#cfe3ff", intensity: 0.7 },
    trees: 0.35,
    scenery: ["pine", "chalet", "pylon", "peak", "flags"],
    seed: 11,
  },
};

const OWLWOOD: CourseDef = {
  id: "owlwood",
  name: "Owlwood",
  blurb: "Twisting down through the old pines at midday. Logs lie across the trail: hop them.",
  difficulty: "blue",
  points: legs([
    [2600],
    [900, 50],
    [2000],
    [800, -100],
    [2400],
    [900, 90],
    [1800],
    [750, -90],
    [2800],
    [1000, 70],
    [2000],
    [800, -80],
    [2400],
    [850, 100],
    [1800],
    [900, -90],
    [2600],
    [800, 80],
    [2000],
    [1000, -70],
    [2400],
    [900, 60],
    [2000],
    [800, -50],
    [3600],
    [1800],
  ]),
  half: 165,
  powder: 70,
  profile: [
    [0, 0.18],
    [0.12, 0.28],
    [0.25, 0.22],
    [0.38, 0.32],
    [0.5, 0.2],
    [0.62, 0.3],
    [0.75, 0.24],
    [0.88, 0.34],
    [1, 0.2],
  ],
  runout: 1600,
  runoutGrade: -0.04,
  kickers: [
    { at: 0.31, d: 0, half: 80, kick: 0.5 },
    { at: 0.63, d: 30, half: 80, kick: 0.5 },
  ],
  gates: [
    { at: 0.16, d: -30 },
    { at: 0.47, d: 40 },
    { at: 0.785, d: -20 },
    { at: 0.925, d: 30 },
  ],
  ice: [{ from: 0.862, to: 0.876, d: -60, half: 60 }],
  obstacles: [
    { kind: "log", at: 0.245, d: -70, len: 170 },
    { kind: "log", at: 0.405, d: 70, len: 170 },
    { kind: "log", at: 0.56, d: -75, len: 160 },
    { kind: "log", at: 0.715, d: 70, len: 170 },
  ],
  scatter: { seed: 202, trees: 120, rocks: 30, logs: 14 },
  theme: {
    time: "noon",
    sky: "#5a9ad6",
    horizon: "#cfe2f2",
    fog: "#c9d8e6",
    snow: "#f2f7fc",
    piste: "#e8eff7",
    ice: "#9fcbe8",
    fogNear: 1800,
    fogFar: 9000,
    sun: { color: "#ffe9c4", intensity: 1.3, elevation: 40, azimuth: 60 },
    ambient: { color: "#c4d6ea", intensity: 0.75 },
    trees: 0.9,
    scenery: ["pine", "birch", "cabin", "hut", "peak"],
    seed: 23,
  },
};

const FROSTBITE_FACE: CourseDef = {
  id: "frostbite-face",
  name: "Frostbite Face",
  blurb: "Steep, icy and fast under a dusk sky, with big kickers. Brake for the bends.",
  difficulty: "black",
  points: legs([
    [4400],
    [800, 70],
    [3800],
    [750, -110],
    [5000],
    [900, 80],
    [4600],
    [800, -60],
    [5600],
    [750, 90],
    [3800],
    [850, -100],
    [5000],
    [800, 70],
    [4400],
    [1000, -40],
    [4600],
    [2000],
  ]),
  half: 160,
  powder: 70,
  profile: [
    [0, 0.22],
    [0.08, 0.36],
    [0.2, 0.42],
    [0.3, 0.3],
    [0.42, 0.44],
    [0.55, 0.34],
    [0.66, 0.42],
    [0.78, 0.3],
    [0.9, 0.4],
    [1, 0.25],
  ],
  runout: 1800,
  runoutGrade: -0.05,
  kickers: [
    { at: 0.12, d: 0, half: 100, kick: 0.6 },
    { at: 0.355, d: 0, half: 100, kick: 0.62 },
    { at: 0.59, d: -30, half: 90, kick: 0.6 },
    { at: 0.82, d: 0, half: 100, kick: 0.65 },
  ],
  gates: [
    { at: 0.25, d: 30 },
    { at: 0.48, d: -40 },
    { at: 0.71, d: 20 },
  ],
  ice: [
    { from: 0.05, to: 0.07, d: 50, half: 70 },
    { from: 0.27, to: 0.29, d: -40, half: 90 },
    { from: 0.46, to: 0.49, d: 0, half: 120 },
    { from: 0.74, to: 0.77, d: 40, half: 80 },
    { from: 0.92, to: 0.95, d: -50, half: 70 },
  ],
  obstacles: [
    { kind: "rock", at: 0.2, d: -95 },
    { kind: "rock", at: 0.2, d: 95 },
    { kind: "log", at: 0.625, d: -60, len: 170 },
  ],
  scatter: { seed: 303, trees: 70, rocks: 40, logs: 6 },
  theme: {
    time: "dusk",
    sky: "#2c3e78",
    horizon: "#f2a477",
    fog: "#b8a6c2",
    snow: "#eef0fa",
    piste: "#e2e6f4",
    ice: "#8fc0ec",
    fogNear: 2000,
    fogFar: 10000,
    sun: { color: "#ffb37a", intensity: 1.1, elevation: 8, azimuth: 200 },
    ambient: { color: "#9aa6d8", intensity: 0.65 },
    trees: 0.6,
    scenery: ["pine", "pylon", "peak", "hut"],
    seed: 37,
  },
};

export const COURSE_DEFS: CourseDef[] = [MARMOT_MEADOW, OWLWOOD, FROSTBITE_FACE];

/** The built courses, easiest first (the order the lobby lists them). */
export const COURSES: Course[] = COURSE_DEFS.map(buildCourse);

/** A course by id (the first if unknown). */
export function courseById(id: string): Course {
  return COURSES.find((c) => c.id === id) ?? COURSES[0];
}
