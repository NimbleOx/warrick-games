/**
 * The stages: each is written as a track, a list of pieces laid left to right (flat, hills,
 * ramps, gaps, steps and movers), which `buildStage` turns into ground segments, movers,
 * checkpoints and the finish. The same code builds them in the browser and the worker, with only
 * deterministic maths, so both get the same numbers.
 *
 * The world is side-on, in units (a car is about 100 long), y up. Ground is walked with the solid
 * on the right: a polyline listed left to right is ground below it. Movers are closed outlines,
 * listed clockwise (solid on the right again), turned and moved about a pivot on a fixed loop of
 * keyframes driven by the stage clock: they're kinematic, nothing the cars do moves them.
 */

import { PI, dcos, deg, dsin } from "@warrick/kit/shared/dmath";
import { TICK_HZ } from "./constants";

// ---------------------------------------------------------------------------------------------
// The format.

/**
 * One piece of track, from where the last one ended (x, y):
 * - `["flat", len]`
 * - `["slope", len, rise]`: a straight line up (or down, rise < 0)
 * - `["hill", len, height]`: a smooth bump up and back down (a dip with height < 0)
 * - `["bumps", len, height, count]`: a row of small bumps
 * - `["kicker", len, rise]`: a ramp that curves up, steepest at its lip
 * - `["gap", len, dy]`: a pit (falling in wrecks the car); the far side starts dy higher
 * - `["step", dy]`: a short, steep step up or down
 * - `["lift", len, rise, seconds]`: a pit with a platform that waits level with this side, rises
 *   by `rise` to the far ledge, waits, and comes back down, every `seconds`
 * - `["bridge", len, seconds]`: a pit with a drawbridge hinged on the far side, which stays down
 *   (across the pit) for half the loop, rises to stand up over the far edge, waits, and comes back
 *   down, every `seconds`
 * - `["seesaw", len, tilt, seconds]`: a plank on a post over flat ground, tipping between
 *   `tilt` degrees down this side and down the far side, every `seconds`
 * - `["gate", len, seconds]`: flat ground with a gate hung over its middle, a bar that hangs down
 *   across the track (closed), swings up and forward out of the way (open), and back, every
 *   `seconds`; it waits shut for the first 45% of the loop
 * - `["tunnel", len, height]`: a hump in the road (like `hill`) under a low roof that follows it
 *   `TUNNEL` over the road: a car slow enough to keep its wheels down passes under; one fast
 *   enough to take off over the top hits the roof with its own, and wrecks
 * - `["checkpoint"]`, `["finish"]`: the line where the car is
 */
export type Piece =
  | ["flat", number]
  | ["slope", number, number]
  | ["hill", number, number]
  | ["bumps", number, number, number]
  | ["kicker", number, number]
  | ["gap", number, number]
  | ["step", number]
  | ["lift", number, number, number]
  | ["bridge", number, number]
  | ["seesaw", number, number, number]
  | ["gate", number, number]
  | ["tunnel", number, number]
  | ["checkpoint"]
  | ["finish"];

export interface StageDef {
  /** Stable id, for personal bests. */
  id: string;
  name: string;
  /** 1 (easy) to 3: matches play stages in rising difficulty. */
  difficulty: number;
  /** The hard cap on the stage, in seconds. */
  cap: number;
  track: Piece[];
}

// ---------------------------------------------------------------------------------------------
// Built stages.

/** A ground segment, from a to b, with its direction (dx, dy), length and normal (out of the solid). */
export interface Seg {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  dx: number;
  dy: number;
  len: number;
  nx: number;
  ny: number;
}

/** A `roof` never moves: it's a tunnel's roof, kept with the movers because it isn't ground. */
export type MoverKind = "lift" | "bridge" | "seesaw" | "gate" | "roof";

/** A kinematic mover: an outline about a pivot, posed by keyframes on the stage clock. */
export interface Mover {
  kind: MoverKind;
  /** The pivot, at rest. */
  px: number;
  py: number;
  /** The outline around the pivot, closed, clockwise: x0, y0, x1, y1, … */
  shape: number[];
  /** Its edges, around the pivot. */
  local: Seg[];
  /** Keyframes [tick, dx, dy, angle (radians)], eased between; the loop is the last key's tick long. */
  keys: [number, number, number, number][];
  /** Furthest any of the outline gets from the pivot. */
  reach: number;
  /** How far the pivot moves from rest, at most. */
  travel: number;
}

/** Where a car starts, or comes back after a wreck: the chassis' x, and the ground's height there. */
export interface Spawn {
  x: number;
  ground: number;
}

export interface Stage {
  index: number;
  id: string;
  name: string;
  difficulty: number;
  /** The ground as polylines [x0, y0, x1, y1, …], for drawing. */
  ground: number[][];
  segs: Seg[];
  /** Static segments by column (`CELL` wide, from `x0`), for looking up what's near. */
  cells: number[][];
  x0: number;
  movers: Mover[];
  /** Checkpoint 0 is the start; the rest are lines the car crosses. */
  checkpoints: Spawn[];
  finish: number;
  /** A car below this has fallen: wrecked. */
  floor: number;
  capTicks: number;
  /** The track's left and right ends. */
  minX: number;
  maxX: number;
}

/** Width of a column in a stage's lookup. */
export const CELL = 128;
/** Pits go down to here; anything below `FLOOR` is wrecked. */
const PIT = -2400;
const FLOOR = -1800;
/** The gap between a pit's edge and the mover in it. */
const CLEAR = 8;
/** Thickness of platforms, planks and bridges. */
const PLANK = 18;
/**
 * A gate's bar: how long, and how far its foot hangs over the ground when shut: above a car's
 * bonnet (48) and below its roof (59–71), so a car that meets it shut hits it with the roof.
 */
const GATE = 98;
const GATE_GAP = 52;
/** A tunnel's roof: how far over the road its underside is (a car's roof is about 71 up), and how thick. */
const TUNNEL = 100;
const TUNNEL_THICK = 60;

// ---------------------------------------------------------------------------------------------
// Building.

function seg(ax: number, ay: number, bx: number, by: number): Seg {
  const ex = bx - ax;
  const ey = by - ay;
  const len = Math.sqrt(ex * ex + ey * ey);
  const dx = ex / len;
  const dy = ey / len;
  return { ax, ay, bx, by, dx, dy, len, nx: -dy, ny: dx };
}

/** Edges of a closed outline. */
function edges(shape: number[]): Seg[] {
  const out: Seg[] = [];
  const n = shape.length / 2;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    out.push(seg(shape[2 * i], shape[2 * i + 1], shape[2 * j], shape[2 * j + 1]));
  }
  return out;
}

/** A plank's outline, from (x0, 0) to (x1, 0) along its top, `PLANK` thick. */
function plank(x0: number, x1: number): number[] {
  return [x0, 0, x1, 0, x1, -PLANK, x0, -PLANK];
}

function mover(kind: MoverKind, px: number, py: number, shape: number[], keys: [number, number, number, number][]): Mover {
  let reach = 0;
  for (let i = 0; i < shape.length; i += 2) reach = Math.max(reach, Math.sqrt(shape[i] * shape[i] + shape[i + 1] * shape[i + 1]));
  let travel = 0;
  for (const k of keys) travel = Math.max(travel, Math.sqrt(k[1] * k[1] + k[2] * k[2]));
  // Seconds and degrees, to ticks and radians.
  const ticks = keys.map((k) => [k[0] * TICK_HZ, k[1], k[2], deg(k[3])] as [number, number, number, number]);
  return { kind, px, py, shape, local: edges(shape), keys: ticks, reach, travel };
}

export function buildStage(def: StageDef, index: number): Stage {
  const ground: number[][] = [];
  const movers: Mover[] = [];
  const cps: number[] = [];
  let finish = NaN;
  let line: number[] = [];
  let x = 0;
  let y = 0;
  const to = (nx: number, ny: number) => {
    x = nx;
    y = ny;
    line.push(x, y);
  };
  /** A curve from here over `len`, rising by f(u) for u from 0 to 1, a point every 32 units or so. */
  const curve = (len: number, f: (u: number) => number) => {
    const n = Math.max(2, Math.round(len / 32));
    const x0 = x;
    const y0 = y;
    for (let i = 1; i <= n; i++) to(x0 + (len * i) / n, y0 + f(i / n));
  };
  /** A pit from here, `len` wide; its far wall goes back up to dy above this side. */
  const pit = (len: number, dy: number) => {
    const x0 = x;
    const y0 = y;
    to(x0, PIT);
    to(x0 + len, PIT);
    to(x0 + len, y0 + dy);
  };

  // A wall behind the start.
  line.push(-300, 600);
  to(-300, 0);
  for (const piece of def.track) {
    switch (piece[0]) {
      case "flat":
        to(x + piece[1], y);
        break;
      case "slope":
        to(x + piece[1], y + piece[2]);
        break;
      case "hill": {
        const h = piece[2];
        curve(piece[1], (u) => (h * (1 - dcos(2 * PI * u))) / 2);
        break;
      }
      case "bumps": {
        const [, len, h, count] = piece;
        curve(len, (u) => (h * (1 - dcos(2 * PI * u * count))) / 2);
        break;
      }
      case "kicker": {
        const rise = piece[2];
        curve(piece[1], (u) => rise * u * u);
        break;
      }
      case "gap":
        pit(piece[1], piece[2]);
        break;
      case "step":
        to(x + 24, y + piece[1]);
        break;
      case "lift": {
        const [, len, rise, secs] = piece;
        const x0 = x;
        const y0 = y;
        pit(len, rise);
        // The platform's top is level with this side at rest; it waits, rises, waits, comes down.
        const w = len - 2 * CLEAR;
        const s = secs / 4;
        movers.push(
          mover("lift", x0 + len / 2, y0, plank(-w / 2, w / 2), [
            [0, 0, 0, 0],
            [s, 0, 0, 0],
            [2 * s, 0, rise, 0],
            [3 * s, 0, rise, 0],
            [secs, 0, 0, 0],
          ]),
        );
        break;
      }
      case "bridge": {
        const [, len, secs] = piece;
        const x0 = x;
        const y0 = y;
        pit(len, 0);
        // Hinged on the far side: down (across the pit) for half the loop, then its near end
        // rises, slowly, to stand up over the far edge, waits, and comes back down. Raised, the
        // pit is open and the bridge is a wall beyond it; a car on it as it rises rolls off forwards.
        movers.push(
          mover("bridge", x0 + len - CLEAR, y0, plank(-(len - 2 * CLEAR), 0), [
            [0, 0, 0, 0],
            [secs * 0.45, 0, 0, 0],
            [secs * 0.65, 0, 0, -85],
            [secs * 0.8, 0, 0, -85],
            [secs * 0.95, 0, 0, 0],
            [secs, 0, 0, 0],
          ]),
        );
        break;
      }
      case "seesaw": {
        const [, len, tilt, secs] = piece;
        const x0 = x;
        const y0 = y;
        const half = len / 2;
        // High enough that the low end just touches the ground.
        const post = half * dsin(deg(tilt)) + 2;
        // The post, as part of the ground: a narrow mound under the pivot.
        to(x0 + half - 30, y0);
        to(x0 + half - 8, y0 + post - PLANK);
        to(x0 + half + 8, y0 + post - PLANK);
        to(x0 + half + 30, y0);
        to(x0 + len, y0);
        movers.push(
          mover("seesaw", x0 + half, y0 + post, plank(-half, half), [
            [0, 0, 0, tilt],
            [secs * 0.4, 0, 0, tilt],
            [secs * 0.5, 0, 0, -tilt],
            [secs * 0.9, 0, 0, -tilt],
            [secs, 0, 0, tilt],
          ]),
        );
        break;
      }
      case "gate": {
        const [, len, secs] = piece;
        const x0 = x;
        const y0 = y;
        to(x0 + len, y0);
        // Hung from its top; turning it +90° swings the foot up and forward, out of the way.
        const keys: [number, number, number, number][] = [
          [0, 0, 0, 0],
          [secs * 0.45, 0, 0, 0],
          [secs * 0.58, 0, 0, 90],
          [secs * 0.85, 0, 0, 90],
          [secs, 0, 0, 0],
        ];
        movers.push(
          mover(
            "gate",
            x0 + len / 2,
            y0 + GATE + GATE_GAP,
            [-PLANK / 2, 0, PLANK / 2, 0, PLANK / 2, -GATE, -PLANK / 2, -GATE],
            keys,
          ),
        );
        break;
      }
      case "tunnel": {
        const [, len, h] = piece;
        const x0 = x;
        const y0 = y;
        const hump = (u: number) => (h * (1 - dcos(2 * PI * u))) / 2;
        curve(len, hump);
        // The roof, about its middle: along the top left to right, down, back along the
        // underside (the hump, TUNNEL higher), and up: clockwise.
        const px = x0 + len / 2;
        const py = y0 + h + TUNNEL;
        const top = TUNNEL_THICK;
        const n = Math.max(2, Math.round(len / 100));
        const shape = [-len / 2, top, len / 2, top];
        for (let i = n; i >= 0; i--) shape.push((len * i) / n - len / 2, y0 + hump(i / n) + TUNNEL - py);
        movers.push(
          mover("roof", px, py, shape, [
            [0, 0, 0, 0],
            [1, 0, 0, 0],
          ]),
        );
        break;
      }
      case "checkpoint":
        cps.push(x);
        break;
      case "finish":
        finish = x;
        break;
    }
  }
  // A run-off after the finish, and a wall at the end.
  to(x + 1400, y);
  to(x, y + 600);
  ground.push(line);
  line = [];

  const segs: Seg[] = [];
  for (const l of ground) for (let i = 0; i + 3 < l.length; i += 2) segs.push(seg(l[i], l[i + 1], l[i + 2], l[i + 3]));
  let minX = Infinity;
  let maxX = -Infinity;
  for (const s of segs) {
    minX = Math.min(minX, s.ax, s.bx);
    maxX = Math.max(maxX, s.ax, s.bx);
  }
  const x0 = Math.floor(minX / CELL) * CELL;
  const cells: number[][] = [];
  segs.forEach((s, i) => {
    const c0 = Math.floor((Math.min(s.ax, s.bx) - x0) / CELL);
    const c1 = Math.floor((Math.max(s.ax, s.bx) - x0) / CELL);
    for (let c = c0; c <= c1; c++) (cells[c] ??= []).push(i);
  });
  for (let c = 0; c < cells.length; c++) cells[c] ??= [];

  const stage: Stage = {
    index,
    id: def.id,
    name: def.name,
    difficulty: def.difficulty,
    ground,
    segs,
    cells,
    x0,
    movers,
    checkpoints: [],
    finish,
    floor: FLOOR,
    capTicks: def.cap * TICK_HZ,
    minX,
    maxX,
  };
  stage.checkpoints = [150, ...cps].map((cx) => ({ x: cx, ground: groundAt(stage, cx) }));
  return stage;
}

/** The height of the highest upward-facing static ground at x. */
export function groundAt(stage: Stage, x: number): number {
  let best = -Infinity;
  for (const s of stage.segs) {
    if (s.ny <= 0.2) continue;
    const lo = Math.min(s.ax, s.bx);
    const hi = Math.max(s.ax, s.bx);
    if (x < lo || x > hi) continue;
    const u = (x - s.ax) / (s.bx - s.ax);
    best = Math.max(best, s.ay + (s.by - s.ay) * u);
  }
  return best;
}

// ---------------------------------------------------------------------------------------------
// The stages. Each starts at x = 0 on flat ground; checkpoints sit on flat ground, so a car put
// back there lands on its wheels.

export const STAGE_DEFS: StageDef[] = [
  {
    // Hills, bumps and a dip: nothing to catch a car on full gas. The one stage that's all speed.
    id: "rolling-start",
    name: "Rolling Start",
    difficulty: 1,
    cap: 60,
    track: [
      ["flat", 700],
      ["hill", 900, 80],
      ["flat", 200],
      ["hill", 1500, 150],
      ["flat", 300],
      ["bumps", 900, 22, 3],
      ["flat", 300],
      ["checkpoint"],
      ["flat", 300],
      ["hill", 1300, -90],
      ["flat", 200],
      ["kicker", 300, 70],
      ["slope", 500, -70],
      ["flat", 300],
      ["hill", 1600, 240],
      ["flat", 200],
      ["slope", 600, 140],
      ["hill", 700, 120],
      ["slope", 600, -140],
      ["flat", 300],
      ["checkpoint"],
      ["flat", 300],
      ["bumps", 1200, 30, 4],
      ["flat", 400],
      ["hill", 1200, 200],
      ["flat", 400],
      ["checkpoint"],
      ["flat", 300],
      ["hill", 1000, -120],
      ["flat", 300],
      ["kicker", 300, 60],
      ["slope", 500, -60],
      ["flat", 300],
      ["hill", 1400, 180],
      ["flat", 300],
      ["bumps", 800, 24, 3],
      ["flat", 600],
      ["finish"],
    ],
  },
  {
    // Whoops: rows of bumps, small and quick, then big rollers that throw the car up. Gas over
    // the small ones, ease off over the big ones, and keep the nose level between. Twice a crest
    // comes just before a short shelf and a pit: too fast over it and the car flies past the shelf.
    id: "washboard",
    name: "Washboard",
    difficulty: 1,
    cap: 60,
    track: [
      ["flat", 700],
      ["bumps", 1000, 16, 5],
      ["flat", 300],
      ["bumps", 1200, 34, 4],
      ["flat", 400],
      ["checkpoint"],
      ["flat", 300],
      ["hill", 1000, 120],
      ["bumps", 1000, 22, 6],
      ["flat", 300],
      ["hill", 1200, 200],
      ["flat", 400],
      ["checkpoint"],
      ["flat", 300],
      ["bumps", 1400, 50, 3],
      ["flat", 300],
      ["slope", 500, -100],
      ["hill", 600, 110],
      ["flat", 250],
      ["kicker", 200, 50],
      ["gap", 300, -120],
      ["flat", 400],
      ["slope", 500, 170],
      ["flat", 300],
      ["checkpoint"],
      ["flat", 300],
      ["bumps", 1200, 40, 4],
      ["flat", 600],
      ["slope", 500, -100],
      ["hill", 600, 110],
      ["flat", 250],
      ["kicker", 200, 50],
      ["gap", 300, -120],
      ["flat", 600],
      ["finish"],
    ],
  },
  {
    // Climbs: steep ramps and hills that need a run at them. Too slow and the car rolls back
    // (or, on full gas, rears up and over): carry speed out of each dip into the next climb. But
    // the bottom of two dips runs under a low roof, and three climbs end in a crest over a pit.
    id: "steep-street",
    name: "Steep Street",
    difficulty: 1,
    cap: 75,
    track: [
      ["flat", 700],
      ["slope", 600, 200],
      ["flat", 200],
      ["slope", 500, -200],
      ["flat", 200],
      ["tunnel", 900, 120],
      ["flat", 300],
      ["hill", 1300, 340],
      ["flat", 400],
      ["checkpoint"],
      ["flat", 600],
      ["slope", 500, 300],
      ["flat", 200],
      ["checkpoint"],
      ["flat", 300],
      ["slope", 500, -100],
      ["hill", 600, 110],
      ["flat", 250],
      ["kicker", 200, 50],
      ["gap", 300, -120],
      ["flat", 400],
      ["checkpoint"],
      ["flat", 300],
      ["slope", 600, 250],
      ["flat", 160],
      ["slope", 500, 260],
      ["flat", 500],
      ["slope", 500, -100],
      ["hill", 600, 110],
      ["flat", 250],
      ["kicker", 200, 50],
      ["gap", 300, -120],
      ["flat", 400],
      ["checkpoint"],
      ["flat", 500],
      ["hill", 1200, 380],
      ["tunnel", 900, 120],
      ["flat", 200],
      ["slope", 500, 280],
      ["flat", 300],
      ["checkpoint"],
      ["flat", 400],
      ["slope", 500, -100],
      ["hill", 600, 110],
      ["flat", 250],
      ["kicker", 200, 50],
      ["gap", 300, -120],
      ["flat", 600],
      ["finish"],
    ],
  },
  {
    // Kickers over pits, a seesaw and steps, then two doubles: a kicker onto a short shelf and
    // another kicker straight off it. A middling speed hops both; flat out overshoots the shelf.
    id: "gap-year",
    name: "Gap Year",
    difficulty: 2,
    cap: 75,
    track: [
      ["flat", 1400],
      ["kicker", 360, 80],
      ["gap", 340, -80],
      ["slope", 500, -60],
      ["flat", 500],
      ["checkpoint"],
      ["flat", 300],
      ["hill", 900, 150],
      ["flat", 400],
      ["kicker", 420, 120],
      ["gap", 520, -70],
      ["slope", 600, -110],
      ["flat", 400],
      ["checkpoint"],
      ["flat", 300],
      ["seesaw", 600, 14, 4],
      ["flat", 500],
      ["step", 20],
      ["flat", 300],
      ["step", 20],
      ["flat", 600],
      ["checkpoint"],
      ["flat", 1100],
      ["kicker", 500, 150],
      ["gap", 620, -60],
      ["slope", 700, -200],
      ["flat", 400],
      ["checkpoint"],
      ["flat", 1300],
      ["kicker", 260, 90],
      ["gap", 240, 0],
      ["flat", 150],
      ["kicker", 180, 50],
      ["gap", 300, -100],
      ["flat", 500],
      ["checkpoint"],
      ["flat", 1300],
      ["kicker", 300, 100],
      ["gap", 260, 0],
      ["flat", 200],
      ["kicker", 180, 50],
      ["gap", 320, -120],
      ["flat", 700],
      ["finish"],
    ],
  },
  {
    // Seesaws: planks that tip one way and the other. Drive on as the near end comes down;
    // two in a row on different beats, one straight after a dip, one before a jump, and a low
    // roof on the run to the finish.
    id: "teeter-town",
    name: "Teeter Town",
    difficulty: 2,
    cap: 85,
    track: [
      ["flat", 900],
      ["seesaw", 600, 14, 3.2],
      ["flat", 700],
      ["hill", 900, 140],
      ["flat", 400],
      ["checkpoint"],
      ["flat", 300],
      ["seesaw", 600, 14, 3.6],
      ["flat", 250],
      ["seesaw", 600, 14, 2.8],
      ["flat", 600],
      ["checkpoint"],
      ["flat", 300],
      ["hill", 1100, -160],
      ["flat", 300],
      ["seesaw", 700, 16, 4],
      ["flat", 900],
      ["kicker", 400, 100],
      ["gap", 420, -40],
      ["flat", 400],
      ["checkpoint"],
      ["flat", 300],
      ["seesaw", 640, 18, 3],
      ["flat", 400],
      ["bumps", 900, 24, 3],
      ["flat", 600],
      ["checkpoint"],
      ["flat", 300],
      ["hill", 800, 120],
      ["flat", 600],
      ["seesaw", 600, 14, 3.4],
      ["flat", 200],
      ["checkpoint"],
      ["flat", 250],
      ["seesaw", 700, 16, 4.2],
      ["flat", 400],
      ["tunnel", 800, 120],
      ["flat", 300],
      ["finish"],
    ],
  },
  {
    // Crests: a dip, then a hump, then a shelf with a kicker over a pit. Come over the hump too
    // fast and the car lands hard at the foot of the kicker and goes into the pit; at a middling
    // speed it comes down on the hump's far side and hops the pit. Climbs win the height back.
    id: "brake-check",
    name: "Brake Check",
    difficulty: 2,
    cap: 85,
    track: [
      ["flat", 1300],
      ["slope", 500, -100],
      ["hill", 600, 110],
      ["flat", 250],
      ["kicker", 200, 50],
      ["gap", 300, -120],
      ["flat", 400],
      ["slope", 600, 170],
      ["flat", 300],
      ["checkpoint"],
      ["flat", 400],
      ["slope", 500, -100],
      ["hill", 600, 110],
      ["flat", 250],
      ["kicker", 200, 50],
      ["gap", 300, -120],
      ["flat", 400],
      ["slope", 600, 170],
      ["flat", 300],
      ["checkpoint"],
      ["flat", 500],
      ["slope", 500, -100],
      ["hill", 600, 110],
      ["flat", 250],
      ["kicker", 200, 50],
      ["gap", 300, -120],
      ["flat", 400],
      ["slope", 600, 170],
      ["flat", 300],
      ["checkpoint"],
      ["flat", 400],
      ["slope", 500, -100],
      ["hill", 600, 110],
      ["flat", 250],
      ["kicker", 200, 50],
      ["gap", 300, -120],
      ["flat", 700],
      ["finish"],
    ],
  },
  {
    // A lift, a drawbridge, a seesaw, two gaps, and a low roof on the run to the finish.
    id: "lift-off",
    name: "Lift Off",
    difficulty: 2,
    cap: 90,
    track: [
      ["flat", 800],
      ["bumps", 800, 26, 3],
      ["flat", 200],
      ["checkpoint"],
      ["flat", 200],
      ["lift", 360, 240, 6],
      ["flat", 500],
      ["checkpoint"],
      ["flat", 300],
      ["slope", 500, -120],
      ["flat", 450],
      ["bridge", 420, 5],
      ["flat", 500],
      ["checkpoint"],
      ["flat", 300],
      ["seesaw", 640, 16, 3.6],
      ["flat", 1200],
      ["kicker", 420, 120],
      ["gap", 560, 0],
      ["flat", 200],
      ["hill", 800, 180],
      ["flat", 400],
      ["checkpoint"],
      ["flat", 300],
      ["hill", 1000, -200],
      ["flat", 400],
      ["kicker", 380, 130],
      ["gap", 440, -20],
      ["flat", 300],
      ["slope", 600, -120],
      ["flat", 500],
      ["tunnel", 900, 120],
      ["flat", 400],
      ["finish"],
    ],
  },
  {
    // Drawbridges: a row of them over pits, each on its own beat. Arrive as one comes back
    // up; too early and you wait at the edge, too late and it drops away under you.
    id: "drawbridge-row",
    name: "Drawbridge Row",
    difficulty: 2,
    cap: 90,
    track: [
      ["flat", 1000],
      ["bridge", 400, 4],
      ["flat", 700],
      ["hill", 800, 120],
      ["flat", 400],
      ["checkpoint"],
      ["flat", 300],
      ["bridge", 450, 5],
      ["flat", 500],
      ["bridge", 380, 3.5],
      ["flat", 600],
      ["checkpoint"],
      ["flat", 300],
      ["slope", 600, -150],
      ["flat", 600],
      ["bridge", 500, 4.5],
      ["flat", 400],
      ["kicker", 350, 90],
      ["gap", 400, -90],
      ["flat", 500],
      ["checkpoint"],
      ["flat", 600],
      ["bridge", 420, 3.4],
      ["flat", 150],
      ["checkpoint"],
      ["flat", 300],
      ["bridge", 420, 4],
      ["flat", 800],
      ["checkpoint"],
      ["flat", 300],
      ["hill", 900, -140],
      ["flat", 600],
      ["bridge", 460, 3.8],
      ["flat", 250],
      ["checkpoint"],
      ["flat", 250],
      ["hill", 800, 140],
      ["flat", 600],
      ["bridge", 400, 4.6],
      ["flat", 700],
      ["finish"],
    ],
  },
  {
    // Gates: bars hung over the track that swing up out of the way and back down. Time the run
    // under each one; the last two are close together on different beats.
    id: "swing-shift",
    name: "Swing Shift",
    difficulty: 3,
    cap: 90,
    track: [
      ["flat", 900],
      ["gate", 300, 3],
      ["flat", 600],
      ["hill", 900, 150],
      ["flat", 400],
      ["checkpoint"],
      ["flat", 300],
      ["gate", 300, 2.6],
      ["flat", 400],
      ["kicker", 380, 100],
      ["gap", 400, -100],
      ["flat", 500],
      ["checkpoint"],
      ["flat", 300],
      ["gate", 300, 3.4],
      ["flat", 300],
      ["seesaw", 640, 14, 3.4],
      ["flat", 600],
      ["checkpoint"],
      ["flat", 300],
      ["bumps", 800, 24, 3],
      ["flat", 300],
      ["gate", 300, 2.4],
      ["flat", 200],
      ["gate", 300, 3.2],
      ["flat", 800],
      ["checkpoint"],
      ["flat", 300],
      ["slope", 700, -200],
      ["flat", 800],
      ["gate", 300, 2.8],
      ["flat", 300],
      ["kicker", 360, 90],
      ["gap", 380, -60],
      ["flat", 400],
      ["checkpoint"],
      ["gate", 300, 3.6],
      ["flat", 300],
      ["hill", 900, 140],
      ["flat", 300],
      ["gate", 300, 2.6],
      ["flat", 700],
      ["finish"],
    ],
  },
  {
    // Lifts: platforms that carry the car up to ledges (and one down into a hollow). Get on while
    // it waits at the bottom, stop, and drive off at the top.
    id: "elevator-pitch",
    name: "Elevator Pitch",
    difficulty: 3,
    cap: 90,
    track: [
      ["flat", 900],
      ["lift", 360, 200, 5],
      ["flat", 600],
      ["hill", 700, 100],
      ["flat", 400],
      ["checkpoint"],
      ["flat", 300],
      ["lift", 400, 300, 6],
      ["flat", 500],
      ["slope", 500, -150],
      ["flat", 400],
      ["checkpoint"],
      ["flat", 300],
      ["lift", 380, -240, 5],
      ["flat", 400],
      ["lift", 360, 220, 4.4],
      ["flat", 600],
      ["checkpoint"],
      ["flat", 400],
      ["kicker", 380, 110],
      ["gap", 460, -60],
      ["flat", 300],
      ["checkpoint"],
      ["flat", 400],
      ["lift", 360, 180, 4],
      ["flat", 800],
      ["finish"],
    ],
  },
  {
    // Long jumps: kickers over pits, bigger as it goes, landings lower, level and higher, and two
    // crests before short shelves. A low roof just before the biggest jump: through it slowly,
    // then a long run-up to the kicker.
    id: "canyon-hop",
    name: "Canyon Hop",
    difficulty: 3,
    cap: 90,
    track: [
      ["flat", 1300],
      ["kicker", 360, 80],
      ["gap", 380, -120],
      ["slope", 500, -80],
      ["flat", 600],
      ["kicker", 420, 110],
      ["gap", 520, -60],
      ["flat", 500],
      ["checkpoint"],
      ["flat", 1000],
      ["kicker", 460, 140],
      ["gap", 600, -140],
      ["slope", 600, -120],
      ["flat", 400],
      ["checkpoint"],
      ["flat", 600],
      ["slope", 500, -100],
      ["hill", 600, 110],
      ["flat", 250],
      ["kicker", 200, 50],
      ["gap", 300, -120],
      ["flat", 500],
      ["checkpoint"],
      ["flat", 300],
      ["tunnel", 900, 120],
      ["flat", 1800],
      ["kicker", 500, 160],
      ["gap", 520, 40],
      ["flat", 800],
      ["checkpoint"],
      ["flat", 600],
      ["slope", 500, -100],
      ["hill", 600, 110],
      ["flat", 250],
      ["kicker", 200, 50],
      ["gap", 300, -120],
      ["flat", 300],
      ["checkpoint"],
      ["flat", 400],
      ["hill", 900, 160],
      ["flat", 400],
      ["kicker", 440, 130],
      ["gap", 560, -40],
      ["flat", 700],
      ["finish"],
    ],
  },
  {
    // The lot: whoops, a climb, a drop to a shelf, a seesaw, a gate, a lift, a drawbridge and two
    // big jumps, with checkpoints between.
    id: "last-orders",
    name: "Last Orders",
    difficulty: 3,
    cap: 90,
    track: [
      ["flat", 800],
      ["bumps", 1000, 30, 4],
      ["flat", 300],
      ["slope", 500, 260],
      ["flat", 300],
      ["step", -240],
      ["flat", 500],
      ["kicker", 300, 80],
      ["gap", 380, -120],
      ["flat", 500],
      ["checkpoint"],
      ["flat", 300],
      ["seesaw", 640, 16, 3.4],
      ["flat", 150],
      ["checkpoint"],
      ["flat", 300],
      ["gate", 300, 2.8],
      ["flat", 500],
      ["checkpoint"],
      ["flat", 300],
      ["lift", 380, 260, 4.4],
      ["flat", 200],
      ["checkpoint"],
      ["flat", 200],
      ["bridge", 420, 4],
      ["flat", 600],
      ["checkpoint"],
      ["flat", 1000],
      ["kicker", 460, 140],
      ["gap", 580, -100],
      ["slope", 500, -100],
      ["flat", 400],
      ["checkpoint"],
      ["flat", 1000],
      ["kicker", 480, 150],
      ["gap", 520, 20],
      ["flat", 300],
      ["hill", 900, -150],
      ["flat", 600],
      ["finish"],
    ],
  },
];

export const STAGES: Stage[] = STAGE_DEFS.map(buildStage);

/** A stage by its id (stage indexes move as the pool grows; ids don't). */
export function stageById(id: string): Stage | undefined {
  return STAGES.find((s) => s.id === id);
}
