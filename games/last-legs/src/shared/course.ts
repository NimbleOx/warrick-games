/**
 * A course: what it's made of, where each moving thing is on any tick, and how one is put together
 * from a spec. Everything here is plain data and deterministic maths (the kit's `dsin`/`dcos`, and
 * its seeded random numbers), so the room and every browser build the same course from the same
 * spec, and every hazard is where the tick says it is: nothing about a hazard is sent.
 *
 * Units: x runs right, y runs DOWN. The deck's top is y = 0, so things above it have negative y.
 * A runner is a circle of radius `R` (in sim.ts); a standing runner's centre is at y = −R.
 *
 * The pieces (the sim knows only these; a section is just an arrangement of them):
 * - `Box`: a solid block. It can slide between two places on a loop (a lift), carry what stands on
 *   it sideways (a belt), or throw up whatever lands on it (a pad).
 * - `Bar`: a solid rod on a pivot, spinning or swinging, with an optional round head (a hammer).
 * - `Saw`: a seesaw plank on a pivot, tipped by the runners standing on it (the one piece with
 *   state of its own: `world.saws`).
 * - `Cannon`: a stream of balls, each flying the same path, one every `period` ticks.
 */

import { TAU, dcos, dsin } from "@warrick/kit/shared/dmath";
import { mulberry32, type Rng } from "@warrick/kit/shared/rng";
import { DT, MAX_RUNNERS, TICK_HZ } from "./constants";
import { SECTIONS, sectionById, type SectionDef } from "./sections";

// ---------------------------------------------------------------------------------------------
// The pieces.

export type BoxLook = "deck" | "block" | "lift" | "belt" | "pad" | "wall";

export interface Box {
  /** Top-left corner (at rest, for one that slides) and size. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** A slider goes from (x, y) to (x + mx, y + my) and back every `period` ticks (0: it stays put). */
  mx: number;
  my: number;
  period: number;
  phase: number;
  /** The share of each half-loop spent waiting at an end (0 to 0.4). */
  dwell: number;
  /** A belt: what stands on it is carried at this speed (units a second, + is right). */
  belt: number;
  /** A pad: what lands on it leaves upward at this speed (0: not a pad). */
  bounce: number;
  look: BoxLook;
}

export type BarLook = "sweeper" | "hammer";

export interface Bar {
  /** The pivot. */
  px: number;
  py: number;
  /** The solid part runs from `from` to `to` along the bar's direction (negative `from`: both ways). */
  from: number;
  to: number;
  /** Half its thickness. */
  r: number;
  /** A round head at `to`, of this radius (0: none). */
  head: number;
  /** Its angle at rest, from +x towards +y (so π/2 hangs straight down). */
  a0: number;
  /** It swings this far either side of `a0`; 0 means it spins all the way round instead. */
  amp: number;
  /** Ticks for one turn, or one swing there and back. */
  period: number;
  phase: number;
  /** Which way a spinner turns: 1 or −1. */
  dir: number;
  look: BarLook;
}

export interface Saw {
  /** The pivot, at the middle of the plank's top. */
  px: number;
  py: number;
  /** Half its length, its thickness, and how far it tips (radians). */
  half: number;
  thick: number;
  max: number;
}

export interface Cannon {
  /** Where each ball starts, and its velocity there (units a second). */
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** The balls' own gravity (0: they fly straight). */
  g: number;
  /** A ball's radius. */
  r: number;
  /** A ball every `period` ticks, each living `life` ticks. */
  period: number;
  phase: number;
  life: number;
}

export interface Checkpoint {
  /** Where a runner is put back: on the deck at `x`, whose top is `y`. */
  x: number;
  y: number;
}

/** Where one section sits along the course. */
export interface SectionSpan {
  id: string;
  name: string;
  x0: number;
  x1: number;
}

/** Everything a course is built from. The room keeps it in its state; browsers build from it. */
export interface CourseSpec {
  seed: number;
  /** The sections, in order (ids in `SECTIONS`). */
  ids: string[];
  /** How hard: 0 (gentle) to 1 (the final). */
  d: number;
}

/** What's near one column of the course, so a runner only checks what it could touch. */
export interface Col {
  boxes: Box[];
  bars: Bar[];
  /** Indexes into `course.saws` (and `world.saws`). */
  saws: number[];
  cannons: Cannon[];
}

export interface Course {
  spec: CourseSpec;
  boxes: Box[];
  bars: Bar[];
  saws: Saw[];
  cannons: Cannon[];
  /** In order along the course; 0 is the start. */
  checkpoints: Checkpoint[];
  sections: SectionSpan[];
  /** Where the front of the starting grid stands; each place behind it is `GRID_GAP` further back. */
  startX: number;
  /** The line: a runner whose centre reaches it has finished. */
  finishX: number;
  /** The far end of the last deck. */
  endX: number;
  /** A runner whose centre falls below this is out, and goes back to their checkpoint. */
  killY: number;
  cols: Col[];
}

/** The deck's thickness, and how far below it a faller is caught. */
export const DECK_H = 460;
export const KILL_Y = 400;
/**
 * The starting grid: places are this far apart. Runners on their feet don't touch, so the grid
 * is a tight pack: the back place is 56 units (a fifth of a second) behind the front. Measured,
 * no place does better than chance allows (see the README).
 */
export const GRID_GAP = 8;
/** Columns of the lookup are this wide, and everything is listed this far past its own reach. */
export const COL_W = 200;
const REACH = 70;

// ---------------------------------------------------------------------------------------------
// Where the moving pieces are.

export interface Vec {
  x: number;
  y: number;
}

/** How far along its slide a box is on `tick`: 0 at rest, 1 at the far end, eased at both. */
export function slide(b: Box, tick: number): number {
  if (!b.period) return 0;
  const p = (((tick + b.phase) % b.period) + b.period) % b.period;
  const tri = 1 - Math.abs((2 * p) / b.period - 1);
  const s = Math.max(0, Math.min(1, (tri - b.dwell) / (1 - 2 * b.dwell)));
  return s * s * (3 - 2 * s);
}

/** A box's top-left corner on `tick`. */
export function boxAt(b: Box, tick: number, out: Vec): Vec {
  if (!b.period) {
    out.x = b.x;
    out.y = b.y;
  } else {
    const s = slide(b, tick);
    out.x = b.x + b.mx * s;
    out.y = b.y + b.my * s;
  }
  return out;
}

function turn(b: Bar, tick: number): number {
  const p = (((tick + b.phase) % b.period) + b.period) % b.period;
  return (TAU * p) / b.period;
}

/** A bar's angle on `tick`. */
export function barAngle(b: Bar, tick: number): number {
  const t = turn(b, tick);
  return b.amp ? b.a0 + b.amp * dsin(t) : b.a0 + b.dir * t;
}

/** How fast a bar is turning on `tick`, in radians a second. */
export function barSpin(b: Bar, tick: number): number {
  const rate = (TAU / b.period) * TICK_HZ;
  return b.amp ? b.amp * rate * dcos(turn(b, tick)) : b.dir * rate;
}

/** The newest ball a cannon has fired by `tick` (−1: none yet). Ball `i` left at `phase + i × period`. */
export function newestBall(c: Cannon, tick: number): number {
  return Math.floor((tick - c.phase) / c.period);
}

/** How many ticks old ball `i` is on `tick`. It's in the air while that's 0 up to `c.life`. */
export function ballAge(c: Cannon, i: number, tick: number): number {
  return tick - c.phase - i * c.period;
}

/** Where a ball of this age is. */
export function ballAt(c: Cannon, age: number, out: Vec): Vec {
  const t = age * DT;
  out.x = c.x + c.vx * t;
  out.y = c.y + c.vy * t + 0.5 * c.g * t * t;
  return out;
}

/** Every ball in the air on `tick`, for the screen. */
export function ballsAt(course: Course, tick: number): { x: number; y: number; r: number; age: number }[] {
  const out: { x: number; y: number; r: number; age: number }[] = [];
  const v = { x: 0, y: 0 };
  for (const c of course.cannons) {
    for (let i = newestBall(c, tick); i >= 0; i--) {
      const age = ballAge(c, i, tick);
      if (age >= c.life) break;
      ballAt(c, age, v);
      out.push({ x: v.x, y: v.y, r: c.r, age });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Building one.

const BOX: Box = { x: 0, y: 0, w: 0, h: 0, mx: 0, my: 0, period: 0, phase: 0, dwell: 0.1, belt: 0, bounce: 0, look: "block" };
const BAR: Bar = { px: 0, py: 0, from: 0, to: 0, r: 8, head: 0, a0: 0, amp: 0, period: 180, phase: 0, dir: 1, look: "sweeper" };
const SAW: Saw = { px: 0, py: 0, half: 110, thick: 16, max: 0.42 };
const CANNON: Cannon = { x: 0, y: 0, vx: -300, vy: 0, g: 0, r: 15, period: 100, phase: 0, life: 120 };

/**
 * What a section builds with. It lays pieces from left to right: `x` is where the next piece of
 * deck starts, and `flat` and `pit` move it on. `box`, `bar`, `saw` and `cannon` take the course's
 * own coordinates (work them out from `x`), and don't move it.
 */
export class Builder {
  x = 0;
  readonly boxes: Box[] = [];
  readonly bars: Bar[] = [];
  readonly saws: Saw[] = [];
  readonly cannons: Cannon[] = [];
  readonly checkpoints: Checkpoint[] = [];
  /** This section's random numbers. */
  rng: Rng = () => 0;

  /** `d` is how hard the course is, 0 to 1. */
  constructor(readonly d: number) {}

  /** A number between `lo` and `hi`. */
  rand(lo: number, hi: number): number {
    return lo + (hi - lo) * this.rng();
  }

  /** A whole number from `lo` to `hi`, both included. */
  int(lo: number, hi: number): number {
    return lo + Math.floor(this.rng() * (hi - lo + 1));
  }

  chance(p: number): boolean {
    return this.rng() < p;
  }

  /** `easy` on the gentlest course, `hard` on the final, and in between by `d`. */
  scale(easy: number, hard: number): number {
    return easy + (hard - easy) * this.d;
  }

  /** A whole number of ticks for a hazard's `phase`, anywhere in its loop. */
  phase(period: number): number {
    return Math.floor(this.rng() * period);
  }

  /** A stretch of deck `len` long with its top at `y`, from `x` on. */
  flat(len: number, y = 0, look: BoxLook = "deck"): Box {
    const b = this.box({ x: this.x, y, w: len, h: DECK_H - y, look });
    this.x += len;
    return b;
  }

  /** Nothing for `len`: a pit to fall into. */
  pit(len: number): void {
    this.x += len;
  }

  box(o: Partial<Box> & { x: number; y: number; w: number; h: number }): Box {
    const b = { ...BOX, ...o };
    this.boxes.push(b);
    return b;
  }

  bar(o: Partial<Bar> & { px: number; py: number; to: number }): Bar {
    const b = { ...BAR, ...o };
    this.bars.push(b);
    return b;
  }

  saw(o: Partial<Saw> & { px: number; py: number }): Saw {
    const s = { ...SAW, ...o };
    this.saws.push(s);
    return s;
  }

  cannon(o: Partial<Cannon> & { x: number; y: number }): Cannon {
    const c = { ...CANNON, ...o };
    this.cannons.push(c);
    return c;
  }

  /** A checkpoint on the deck at `x` (its top at `y`). Every section gets one at its start anyway. */
  checkpoint(x: number, y = 0): void {
    this.checkpoints.push({ x, y });
  }
}

/** The run-in at the start, the deck before each section (with its checkpoint), and the run-out. */
export const START_LEN = 640;
export const JOIN_LEN = 280;
export const FINISH_LEN = 900;
/** The line is this far into the last deck. */
const FINISH_AT = 170;

function hash(seed: number, i: number): number {
  return (Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) + Math.imul(i + 1, 0xc2b2ae35)) >>> 0;
}

/** Sections in a match's first course; each round after has one more, up to two more. */
export const FIRST_SECTIONS = 5;

/**
 * A round's course: which sections and how hard. `round` is 0 for the first round of `rounds`;
 * courses get longer and harder as the match goes on, and the final is the hardest.
 */
export function planCourse(seed: number, round: number, rounds: number): CourseSpec {
  const rng = mulberry32(hash(seed, 977));
  const ids = SECTIONS.map((s) => s.id);
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  const count = Math.min(ids.length, FIRST_SECTIONS + Math.min(round, 2));
  const d = rounds <= 1 ? 0.6 : 0.2 + (0.8 * round) / (rounds - 1);
  return { seed, ids: ids.slice(0, count), d: Math.round(d * 100) / 100 };
}

/**
 * Builds the course for a spec. The same spec gives the same course, everywhere. `lookup` finds a
 * section by id (the tests pass their own, to lay out a course by hand).
 */
export function buildCourse(spec: CourseSpec, lookup: (id: string) => SectionDef | undefined = sectionById): Course {
  const b = new Builder(spec.d);
  // The start: a wall behind, the grid, and a run-in.
  b.box({ x: -120, y: -600, w: 120, h: 600 + DECK_H, look: "wall" });
  b.flat(START_LEN);
  b.checkpoint(START_LEN - 380);
  const startX = START_LEN - 380 + ((MAX_RUNNERS - 1) * GRID_GAP) / 2;

  const sections: SectionSpan[] = [];
  spec.ids.forEach((id, i) => {
    const def = lookup(id);
    if (!def) return;
    const x0 = b.x;
    b.rng = mulberry32(hash(spec.seed, i));
    b.checkpoint(x0 + 90);
    b.flat(JOIN_LEN);
    def.build(b);
    sections.push({ id: def.id, name: def.name, x0, x1: b.x });
  });

  const finishX = b.x + FINISH_AT;
  b.checkpoint(b.x + 60);
  b.flat(FINISH_LEN);
  const endX = b.x;
  b.box({ x: endX, y: -600, w: 120, h: 600 + DECK_H, look: "wall" });

  const course: Course = {
    spec,
    boxes: b.boxes,
    bars: b.bars,
    saws: b.saws,
    cannons: b.cannons,
    checkpoints: b.checkpoints.slice().sort((p, q) => p.x - q.x),
    sections,
    startX,
    finishX,
    endX,
    killY: KILL_Y,
    cols: [],
  };
  index(course);
  return course;
}

function index(course: Course): void {
  const n = Math.ceil((course.endX + 400) / COL_W) + 2;
  // Column 0 starts at x = −COL_W, so the wall behind the start is in it.
  const cols: Col[] = Array.from({ length: n }, () => ({ boxes: [], bars: [], saws: [], cannons: [] }));
  const span = (lo: number, hi: number, add: (c: Col) => void) => {
    const a = Math.max(0, colOf(lo - REACH));
    const z = Math.min(n - 1, colOf(hi + REACH));
    for (let i = a; i <= z; i++) add(cols[i]);
  };
  for (const box of course.boxes) {
    span(Math.min(box.x, box.x + box.mx), Math.max(box.x, box.x + box.mx) + box.w, (c) => c.boxes.push(box));
  }
  for (const bar of course.bars) {
    const reach = Math.max(Math.abs(bar.from), Math.abs(bar.to)) + Math.max(bar.r, bar.head);
    span(bar.px - reach, bar.px + reach, (c) => c.bars.push(bar));
  }
  course.saws.forEach((saw, i) => span(saw.px - saw.half - saw.thick, saw.px + saw.half + saw.thick, (c) => c.saws.push(i)));
  for (const cannon of course.cannons) {
    const end = cannon.x + cannon.vx * cannon.life * DT;
    span(Math.min(cannon.x, end) - cannon.r, Math.max(cannon.x, end) + cannon.r, (c) => c.cannons.push(cannon));
  }
  course.cols = cols;
}

/** Which column of `course.cols` holds `x`. */
export function colOf(x: number): number {
  return Math.floor(x / COL_W) + 1;
}

const EMPTY: Col = { boxes: [], bars: [], saws: [], cannons: [] };

/** What a runner at `x` could touch. */
export function colAt(course: Course, x: number): Col {
  return course.cols[colOf(x)] ?? EMPTY;
}

/** The last checkpoint at or before `x`. */
export function checkpointAt(course: Course, x: number): number {
  let i = 0;
  while (i + 1 < course.checkpoints.length && course.checkpoints[i + 1].x <= x) i++;
  return i;
}

/** The section `x` is in, or null (the start, a join's far side, the finish). */
export function sectionAt(course: Course, x: number): SectionSpan | null {
  for (const s of course.sections) if (x >= s.x0 && x < s.x1) return s;
  return null;
}
