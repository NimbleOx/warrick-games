/**
 * The simulation: runners on a course. The room steps one `World` and is the authority; a browser
 * steps a copy of it ahead of the room to keep its own runner responsive (client/predict.ts), and
 * the CPU runners step copies of one runner to try things out (ai.ts).
 *
 * Everything is plain data. A step uses only the world, the runners' inputs and the course, and
 * the course's hazards are where the tick says (course.ts), so the same start and inputs give the
 * same round. Trig comes from the kit's `dmath`, so browsers agree with the room as closely as
 * possible; it needn't be bit for bit, since every frame corrects it.
 *
 * A runner is a circle of radius `R` with a mode: upright and under control (`UP`), diving
 * (`DIVE`), knocked over and tumbling (`DOWN`), getting up (`RISE`), fallen and waiting to be put
 * back (`OUT`), or across the line (`DONE`). x runs right and y runs down (see course.ts).
 */

import { dcos, dsin } from "@warrick/kit/shared/dmath";
import {
  COUNTDOWN_TICKS,
  DT,
  FINISH_COUNTDOWN_TICKS,
  LINGER_TICKS,
  MAX_RUNNERS,
  RESPAWN_TICKS,
  ROUND_CAP_TICKS,
} from "./constants";
import {
  GRID_GAP,
  ballAge,
  ballAt,
  barAngle,
  barSpin,
  boxAt,
  checkpointAt,
  colAt,
  newestBall,
  type Bar,
  type Box,
  type Cannon,
  type Course,
} from "./course";

// ---------------------------------------------------------------------------------------------
// Input.

export const IN_LEFT = 1;
export const IN_RIGHT = 2;
export const IN_JUMP = 4;
export const IN_DIVE = 8;
/** The highest input: every bit set. */
export const IN_MAX = 15;

// ---------------------------------------------------------------------------------------------
// Tuning.

/** A runner's radius. */
export const R = 18;

export const TUNE = {
  gravity: 1700,
  /** Top running speed, and how fast a runner gets to it (units a second, a second squared). */
  run: 270,
  accel: 2400,
  /** Slowing down on the ground with nothing pressed, and steering in the air. */
  friction: 2800,
  airAccel: 1400,
  /** A jump: up at `jump`; letting go early cuts a rise faster than `jumpCut` down to it. */
  jump: 600,
  jumpCut: 220,
  /** Ticks after leaving the ground when a jump still works, and ticks a press is remembered before landing. */
  coyote: 6,
  buffer: 7,
  /** Nothing moves faster than this. */
  maxSpeed: 1050,
  /** A dive: forward at `diveVx` and up at `diveVy`; on the ground it slides (`diveSlide` a tick) to `diveStop`. */
  diveVx: 450,
  diveVy: 230,
  diveSlide: 0.955,
  diveStop: 70,
  /** Ticks to get up after a dive, and after being knocked down. */
  diveRise: 14,
  downRise: 22,
  /** A tumbling runner bounces this much, and gets up once nearly still for `stillTicks`. */
  bounceDown: 0.42,
  slideDown: 0.965,
  stillSpeed: 75,
  stillTicks: 14,
  /** A tumble never lasts longer than this on the ground; one wedged somewhere this long is put back. */
  downMax: 150,
  stuckMax: 420,
  /**
   * A hazard knocks a runner over when it's moving at the runner faster than `knockApproach`
   * and they close faster than `knockClose`. The runner leaves at the bounce plus `fling`, with
   * `upKick` upward, and can't be knocked again for `hitTicks`.
   */
  knockApproach: 110,
  knockClose: 150,
  knockBounce: 0.55,
  fling: 170,
  upKick: 150,
  hitTicks: 14,
  /**
   * Upright runners don't touch each other: the pier is wide, and a pack runs abreast. (Measured:
   * any jostling between runners on their feet favours whoever starts in front.) A tumbling
   * runner does hit: the two trade this share of their closing speed.
   */
  bumpTake: 0.5,
  /** A dive that lands bounces this much. */
  bumpBounce: 0.25,
  /** A diving runner knocks an upright one over when they close faster than this. */
  shove: 230,
  shoveKick: 140,
  /** A bump this hard is worth a sound. */
  bumpLoud: 130,
  /** After being put back, a runner passes through others for this long. */
  safeTicks: 70,
  /** A runner may stand with its centre this far past a platform's edge. */
  ledge: 8,
  /** Seesaws: how hard a runner at the tip turns the plank, the spring back to level, and the damping. */
  sawWeight: 5,
  sawSpring: 6,
  sawDamp: 2.4,
} as const;

// ---------------------------------------------------------------------------------------------
// Events: lists of numbers, the kind first. They pile up in `world.events`; whoever steps the
// world reads them and clears them.

/** [EV_GO] the countdown is over. */
export const EV_GO = 1;
/** [EV_JUMP, slot] */
export const EV_JUMP = 2;
/** [EV_DIVE, slot] */
export const EV_DIVE = 3;
/** [EV_LAND, slot, speed] came down on the ground at `speed`. */
export const EV_LAND = 4;
/** [EV_KNOCK, slot, power, x, y] a hazard knocked the runner over. */
export const EV_KNOCK = 5;
/** [EV_BUMP, slotA, slotB, power, x, y] two runners bumped. */
export const EV_BUMP = 6;
/** [EV_SHOVE, bySlot, slot, power, x, y] a diving runner knocked another over. */
export const EV_SHOVE = 7;
/** [EV_BOUNCE, slot, x, y] off a pad. */
export const EV_BOUNCE = 8;
/** [EV_FALL, slot, x] fell off the course. */
export const EV_FALL = 9;
/** [EV_RESPAWN, slot, checkpoint] put back. */
export const EV_RESPAWN = 10;
/** [EV_CHECKPOINT, slot, checkpoint] reached a new checkpoint. */
export const EV_CHECKPOINT = 11;
/** [EV_FINISH, slot, place, tick] crossed the line. */
export const EV_FINISH = 12;
/** [EV_OVER] the round is decided. */
export const EV_OVER = 13;
/** [EV_GETUP, slot] back on their feet. */
export const EV_GETUP = 14;

export type SimEvent = number[];

// ---------------------------------------------------------------------------------------------
// Data.

export const UP = 0;
export const DIVE = 1;
export const DOWN = 2;
export const RISE = 3;
export const OUT = 4;
export const DONE = 5;

/** `flags` bits: a jump is still rising on the held button; the feet are on a seesaw. */
const F_RISING = 1;

export interface Runner {
  slot: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** The body's lean (radians, + is clockwise on screen) and spin: a tumble's roll, a dive's tilt. */
  a: number;
  w: number;
  mode: number;
  /** The mode's own clock: ticks tumbling, ticks left getting up, ticks left out. */
  t: number;
  /** Which way it faces: 1 right, −1 left. */
  face: number;
  /** The input it had on its last step (so a held button isn't a new press). */
  last: number;
  /** Ticks left in which a jump still works (`TUNE.coyote` while on the ground), and a press remembered. */
  coy: number;
  jbuf: number;
  /** The speed of what it stands on (a belt, a lift, a plank), which its own running is on top of. */
  gvx: number;
  gvy: number;
  /** Ticks left passing through other runners, and ticks left safe from another knock. */
  safe: number;
  hit: number;
  /** Ticks nearly still while down. */
  still: number;
  flags: number;
  /** The last checkpoint reached. */
  cp: number;
  /** The furthest along it has been. */
  far: number;
  /** The tick it crossed the line (−1: not yet) and its place (0: none). */
  finish: number;
  place: number;
  /** Not state, never sent: the ground's slope under it (kept between steps), and the seesaw it's on. */
  gnx: number;
  gny: number;
  saw: number;
  arm: number;
}

export interface World {
  course: Course;
  tick: number;
  /** Runners may move from this tick. */
  go: number;
  /** The round is decided by this tick at the latest: the cap, or the countdown after the first finisher. */
  deadline: number;
  /** The tick the round was decided (−1: still on). The world steps on for `LINGER_TICKS` after it. */
  end: number;
  /** How many go through. */
  quota: number;
  /** How many have crossed the line. */
  finished: number;
  /** By slot. */
  runners: (Runner | null)[];
  /** Each seesaw's angle and spin, two numbers each, in `course.saws` order. */
  saws: number[];
  events: SimEvent[];
}

export function newRunner(slot: number, x: number, y: number): Runner {
  return {
    slot,
    x,
    y,
    vx: 0,
    vy: 0,
    a: 0,
    w: 0,
    mode: UP,
    t: 0,
    face: 1,
    last: 0,
    coy: TUNE.coyote,
    jbuf: 0,
    gvx: 0,
    gvy: 0,
    safe: 0,
    hit: 0,
    still: 0,
    flags: 0,
    cp: 0,
    far: x,
    finish: -1,
    place: 0,
    gnx: 0,
    gny: -1,
    saw: -1,
    arm: 0,
  };
}

export function copyRunner(from: Runner, into: Runner = newRunner(0, 0, 0)): Runner {
  return Object.assign(into, from);
}

/**
 * A new round on `course`. `grid` lists the slots in starting order, front first; `quota` is how
 * many go through.
 */
export function newWorld(course: Course, grid: number[], quota: number): World {
  const runners = Array<Runner | null>(MAX_RUNNERS).fill(null);
  grid.forEach((slot, place) => {
    runners[slot] = newRunner(slot, course.startX - place * GRID_GAP, course.checkpoints[0].y - R);
  });
  return {
    course,
    tick: 0,
    go: COUNTDOWN_TICKS,
    deadline: COUNTDOWN_TICKS + ROUND_CAP_TICKS,
    end: -1,
    quota,
    finished: 0,
    runners,
    saws: Array<number>(course.saws.length * 2).fill(0),
    events: [],
  };
}

/** The round is decided: the places are filled, everyone's across, or time's up. */
export function isOver(world: World): boolean {
  return world.end >= 0;
}

/** The round is decided and its last moment has played out: stop stepping. */
export function isDone(world: World): boolean {
  return world.end >= 0 && world.tick >= world.end + LINGER_TICKS;
}

export interface Standing {
  slot: number;
  /** 1 is first. */
  rank: number;
  /** The tick they crossed the line, or −1. */
  finish: number;
  /** How far along they got. */
  far: number;
  /** They go through: one of the first `quota`. */
  through: boolean;
}

/**
 * Everyone in order: finishers by the order they crossed, then the rest by how far they got.
 * The first `quota` go through, so places nobody ran into are filled by distance.
 */
export function standings(world: World): Standing[] {
  const rows: Standing[] = [];
  for (const r of world.runners) {
    if (r) rows.push({ slot: r.slot, rank: 0, finish: r.finish, far: r.far, through: false });
  }
  const place = (s: Standing) => world.runners[s.slot]!.place || 99;
  rows.sort((a, b) => place(a) - place(b) || b.far - a.far || a.slot - b.slot);
  rows.forEach((row, i) => {
    row.rank = i + 1;
    row.through = i < world.quota;
  });
  return rows;
}

/** How far along the course a runner is, 0 at the grid to 1 at the line. */
export function progress(course: Course, x: number): number {
  return Math.max(0, Math.min(1, (x - course.startX) / (course.finishX - course.startX)));
}

// ---------------------------------------------------------------------------------------------
// One runner's step.

/** What a step found under the runner. Scratch: rebuilt every step. */
const C = { ground: false, gvx: 0, gvy: 0, nx: 0, ny: -1, saw: -1, cur: -1, land: 0 };
const V = { x: 0, y: 0 };
const V2 = { x: 0, y: 0 };

const toward = (v: number, target: number, by: number): number =>
  v < target ? Math.min(target, v + by) : Math.max(target, v - by);
const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/** Knock a runner over, leaving at (vx, vy) with `spin`. */
export function knockDown(r: Runner, vx: number, vy: number, spin: number): void {
  if (r.mode === DONE || r.mode === OUT) return;
  r.mode = DOWN;
  r.t = 0;
  r.still = 0;
  r.vx = vx;
  r.vy = vy;
  r.w = clamp(spin, -16, 16);
  r.coy = 0;
  r.jbuf = 0;
  r.flags &= ~F_RISING;
  r.hit = TUNE.hitTicks;
}

/**
 * One tick of one runner against the course: its controls, gravity, the move, and everything
 * solid. Other runners, the seesaws' own motion, checkpoints, falls and the line are the world's
 * (`stepWorld`); a caller stepping a runner alone can use `settle` for the last three.
 *
 * `tick` is the tick being stepped from; hazards are met where they'll be at its end. `saws` is
 * the seesaws' state (`world.saws`). Events go to `events` if given.
 */
export function stepRunner(r: Runner, bits: number, course: Course, tick: number, saws: number[], events?: SimEvent[]): void {
  const prev = r.last;
  r.last = bits;
  if (r.mode === OUT) return;
  const grounded = r.coy === TUNE.coyote;
  let dir = (bits & IN_RIGHT ? 1 : 0) - (bits & IN_LEFT ? 1 : 0);
  let jumpHeld = (bits & IN_JUMP) !== 0;
  let pressJump = jumpHeld && !(prev & IN_JUMP);
  let pressDive = (bits & IN_DIVE) !== 0 && !(prev & IN_DIVE);
  if (r.mode === DONE) {
    // Across the line: trot on to a spot past it and stand there.
    const spot = course.finishX + 150 + r.slot * 38;
    dir = r.x < spot - 6 ? 1 : 0;
    jumpHeld = pressJump = pressDive = false;
  }

  // The speed along the ground it stands on, relative to that ground.
  const tx = -r.gny;
  const ty = r.gnx;
  let rel = grounded ? (r.vx - r.gvx) * tx + (r.vy - r.gvy) * ty : r.vx;

  if (r.mode === UP || r.mode === DONE) {
    if (dir) r.face = dir;
    if (pressJump) r.jbuf = TUNE.buffer;
    if (grounded) {
      rel = dir ? toward(rel, dir * TUNE.run, TUNE.accel * DT) : toward(rel, 0, TUNE.friction * DT);
      r.vx = r.gvx + tx * rel;
      r.vy = r.gvy + ty * rel;
    } else if (dir) {
      // In the air: steer towards running speed, but never brake a faster flight the same way.
      if (r.vx * dir < TUNE.run) r.vx = toward(r.vx, dir * TUNE.run, TUNE.airAccel * DT);
    }
    if (r.jbuf > 0 && r.coy > 0) {
      r.vy = Math.min(r.vy, r.gvy, 0) - TUNE.jump;
      r.coy = 0;
      r.jbuf = 0;
      r.flags |= F_RISING;
      events?.push([EV_JUMP, r.slot]);
    }
    if (r.flags & F_RISING) {
      if (r.vy >= 0) r.flags &= ~F_RISING;
      else if (!jumpHeld) {
        if (r.vy < -TUNE.jumpCut) r.vy = -TUNE.jumpCut;
        r.flags &= ~F_RISING;
      }
    }
    if (pressDive && r.mode === UP) {
      r.mode = DIVE;
      r.t = 0;
      r.vx = (grounded ? r.gvx : 0) + r.face * Math.max(TUNE.diveVx, Math.abs(rel));
      r.vy = Math.min(r.vy, 0) - TUNE.diveVy;
      r.coy = 0;
      r.jbuf = 0;
      r.flags &= ~F_RISING;
      events?.push([EV_DIVE, r.slot]);
    }
  } else if (r.mode === DIVE) {
    r.t++;
    if (grounded) {
      rel *= TUNE.diveSlide;
      r.vx = r.gvx + tx * rel;
      r.vy = r.gvy + ty * rel;
      if ((Math.abs(rel) < TUNE.diveStop && r.t > 8) || r.t > 150) {
        r.mode = RISE;
        r.t = TUNE.diveRise;
      }
    }
  } else if (r.mode === DOWN) {
    r.t++;
    if (grounded) {
      rel *= TUNE.slideDown;
      r.vx = r.gvx + tx * rel;
      if (Math.abs(rel) < TUNE.stillSpeed && Math.abs(r.vy - r.gvy) < TUNE.stillSpeed) r.still++;
      else r.still = 0;
      if (r.still >= TUNE.stillTicks || r.t > TUNE.downMax) {
        r.mode = RISE;
        r.t = TUNE.downRise;
      }
    } else r.still = 0;
  } else if (r.mode === RISE) {
    r.t--;
    if (grounded) {
      rel = toward(rel, 0, TUNE.friction * DT);
      r.vx = r.gvx + tx * rel;
      r.vy = r.gvy + ty * rel;
    }
    if (r.t <= 0) {
      r.mode = UP;
      r.t = 0;
      events?.push([EV_GETUP, r.slot]);
    }
  }

  // The body's lean: upright eases to level, a dive tips forward, a tumble rolls with the ground.
  if (r.mode === DOWN) {
    if (grounded) r.w += (rel / R - r.w) * 0.25;
    r.a += r.w * DT;
  } else {
    const want = r.mode === DIVE ? r.face * 1.35 : 0;
    r.a += (want - r.a) * (r.mode === DIVE ? 0.3 : 0.22);
    r.w = 0;
  }

  r.vy += TUNE.gravity * DT;
  const sp2 = r.vx * r.vx + r.vy * r.vy;
  if (sp2 > TUNE.maxSpeed * TUNE.maxSpeed) {
    const k = TUNE.maxSpeed / Math.sqrt(sp2);
    r.vx *= k;
    r.vy *= k;
  }
  r.x += r.vx * DT;
  r.y += r.vy * DT;
  if (r.jbuf > 0) r.jbuf--;
  if (r.coy > 0) r.coy--;
  if (r.safe > 0) r.safe--;
  if (r.hit > 0) r.hit--;

  // Everything solid, where it is at the end of this tick.
  C.ground = false;
  C.saw = -1;
  C.cur = -1;
  C.land = 0;
  const at = tick + 1;
  const col = colAt(course, r.x);
  for (const b of col.boxes) hitBox(r, b, at, events);
  for (const b of col.bars) hitBar(r, b, at, events);
  for (const i of col.saws) hitSaw(r, i, course, saws, events);
  for (const c of col.cannons) hitCannon(r, c, at, events);

  r.saw = -1;
  if (C.ground) {
    if (r.coy < TUNE.coyote - 2 && C.land > 260) events?.push([EV_LAND, r.slot, Math.round(C.land)]);
    r.coy = TUNE.coyote;
    r.gvx = C.gvx;
    r.gvy = C.gvy;
    r.gnx = C.nx;
    r.gny = C.ny;
    if (C.saw >= 0) {
      r.saw = C.saw;
      r.arm = clamp((r.x - course.saws[C.saw].px) / course.saws[C.saw].half, -1.15, 1.15);
    }
  } else {
    r.gvx = 0;
    r.gvy = 0;
    r.gnx = 0;
    r.gny = -1;
  }
  if (r.x > r.far) r.far = r.x;
}

/**
 * The runner's circle overlaps something solid: `(nx, ny)` points out of it at the runner, `pen`
 * is how deep, `(sx, sy)` how fast its surface is moving there. Pushes the runner out and takes
 * out its speed into the surface. A `hazard` moving fast at the runner knocks it over instead.
 */
function contact(
  r: Runner,
  nx: number,
  ny: number,
  pen: number,
  sx: number,
  sy: number,
  hazard: boolean,
  belt: number,
  events?: SimEvent[],
): void {
  r.x += nx * pen;
  r.y += ny * pen;
  const vn = (r.vx - sx) * nx + (r.vy - sy) * ny;
  if (hazard && r.hit === 0 && r.mode !== DONE && vn < -TUNE.knockClose && sx * nx + sy * ny > TUNE.knockApproach) {
    const k = (1 + TUNE.knockBounce) * vn;
    const tang = (r.vx - sx) * -ny + (r.vy - sy) * nx;
    knockDown(r, r.vx - k * nx + nx * TUNE.fling, r.vy - k * ny + ny * TUNE.fling - TUNE.upKick, tang / R + nx * 9);
    events?.push([EV_KNOCK, r.slot, Math.round(-vn), Math.round(r.x), Math.round(r.y)]);
    return;
  }
  if (vn < 0) {
    const e = r.mode === DOWN && vn < -110 ? TUNE.bounceDown : 0;
    r.vx -= (1 + e) * vn * nx;
    r.vy -= (1 + e) * vn * ny;
  }
  if (ny < -0.7) {
    if (!C.ground || ny < C.ny) {
      C.gvx = sx + belt;
      C.gvy = sy;
      C.nx = nx;
      C.ny = ny;
      C.saw = C.cur;
    }
    C.ground = true;
    if (-vn > C.land) C.land = -vn;
  }
}

function hitBox(r: Runner, b: Box, at: number, events?: SimEvent[]): void {
  boxAt(b, at, V);
  const bx = V.x;
  const by = V.y;
  let sx = 0;
  let sy = 0;
  if (b.period) {
    boxAt(b, at - 1, V2);
    sx = (bx - V2.x) / DT;
    sy = (by - V2.y) / DT;
  }
  let qx = clamp(r.x, bx, bx + b.w);
  const qy = clamp(r.y, by, by + b.h);
  let nx: number;
  let ny: number;
  let pen: number;
  if (qx === r.x && qy === r.y) {
    // The centre is inside: out by the nearest face.
    const l = r.x - bx;
    const rt = bx + b.w - r.x;
    const u = r.y - by;
    const d = by + b.h - r.y;
    const m = Math.min(l, rt, u, d);
    nx = m === l ? -1 : m === rt ? 1 : 0;
    ny = nx ? 0 : m === u ? -1 : 1;
    pen = m + R;
  } else {
    // Standing a little past an edge counts as standing on the top.
    if (qx !== r.x && r.y < by && Math.abs(r.x - qx) <= TUNE.ledge && r.mode !== DOWN) qx = r.x;
    const dx = r.x - qx;
    const dy = r.y - qy;
    const d2 = dx * dx + dy * dy;
    if (d2 >= R * R) return;
    const d = Math.sqrt(d2);
    nx = d > 1e-6 ? dx / d : 0;
    ny = d > 1e-6 ? dy / d : -1;
    pen = R - d;
  }
  const top = ny < -0.7;
  if (top && b.bounce && r.mode !== DONE) {
    // A pad: whatever lands on it is thrown up.
    r.y += ny * pen;
    r.vy = Math.min(r.vy, -b.bounce);
    r.coy = 0;
    r.flags &= ~F_RISING;
    if (r.mode === DIVE || r.mode === RISE) r.mode = UP;
    events?.push([EV_BOUNCE, r.slot, Math.round(r.x), Math.round(r.y)]);
    return;
  }
  // A slider shoving a runner sideways can knock it over; one it stands on only carries it.
  contact(r, nx, ny, pen, sx, sy, b.period > 0 && !top, top ? b.belt : 0, events);
}

/** The nearest point of the segment from (ax, ay) to (bx, by) to the runner, into `V`. */
function nearest(r: Runner, ax: number, ay: number, bx: number, by: number): void {
  const ex = bx - ax;
  const ey = by - ay;
  const len2 = ex * ex + ey * ey;
  const t = len2 > 0 ? clamp(((r.x - ax) * ex + (r.y - ay) * ey) / len2, 0, 1) : 0;
  V.x = ax + ex * t;
  V.y = ay + ey * t;
}

/** The runner against a round thing of radius `rad` centred on (qx, qy), turning at `spin` about (px, py). */
function hitRound(
  r: Runner,
  qx: number,
  qy: number,
  rad: number,
  px: number,
  py: number,
  spin: number,
  hazard: boolean,
  events?: SimEvent[],
): boolean {
  const dx = r.x - qx;
  const dy = r.y - qy;
  const lim = R + rad;
  const d2 = dx * dx + dy * dy;
  if (d2 >= lim * lim) return false;
  const d = Math.sqrt(d2);
  const nx = d > 1e-6 ? dx / d : 0;
  const ny = d > 1e-6 ? dy / d : -1;
  // The surface's speed where they touch.
  const cx = qx + nx * rad - px;
  const cy = qy + ny * rad - py;
  contact(r, nx, ny, lim - d, -spin * cy, spin * cx, hazard, 0, events);
  return true;
}

function hitBar(r: Runner, b: Bar, at: number, events?: SimEvent[]): void {
  const reach = Math.max(Math.abs(b.from), Math.abs(b.to)) + Math.max(b.r, b.head) + R;
  const ox = r.x - b.px;
  const oy = r.y - b.py;
  if (ox * ox + oy * oy > reach * reach) return;
  const a = barAngle(b, at);
  const spin = barSpin(b, at);
  const cos = dcos(a);
  const sin = dsin(a);
  const tipX = b.px + cos * b.to;
  const tipY = b.py + sin * b.to;
  if (b.head && hitRound(r, tipX, tipY, b.head, b.px, b.py, spin, true, events)) return;
  nearest(r, b.px + cos * b.from, b.py + sin * b.from, tipX, tipY);
  hitRound(r, V.x, V.y, b.r, b.px, b.py, spin, true, events);
}

function hitSaw(r: Runner, i: number, course: Course, saws: number[], events?: SimEvent[]): void {
  const s = course.saws[i];
  const a = saws[i * 2] ?? 0;
  const spin = saws[i * 2 + 1] ?? 0;
  const cos = dcos(a);
  const sin = dsin(a);
  // The plank's centre line lies half its thickness under the pivot.
  const half = s.thick / 2;
  const mx = s.px - sin * half;
  const my = s.py + cos * half;
  nearest(r, mx - cos * s.half, my - sin * s.half, mx + cos * s.half, my + sin * s.half);
  // A plank carries a runner, however fast it's turning: it never knocks one over.
  C.cur = i;
  hitRound(r, V.x, V.y, half, s.px, s.py, spin, false, events);
  C.cur = -1;
}

function hitCannon(r: Runner, c: Cannon, at: number, events?: SimEvent[]): void {
  for (let i = newestBall(c, at); i >= 0; i--) {
    const age = ballAge(c, i, at);
    if (age >= c.life) break;
    ballAt(c, age, V);
    const dx = r.x - V.x;
    const dy = r.y - V.y;
    const lim = R + c.r;
    const d2 = dx * dx + dy * dy;
    if (d2 >= lim * lim) continue;
    const d = Math.sqrt(d2);
    const nx = d > 1e-6 ? dx / d : 0;
    const ny = d > 1e-6 ? dy / d : -1;
    contact(r, nx, ny, lim - d, c.vx, c.vy + c.g * age * DT, true, 0, events);
  }
}

/** The seesaws' own motion for one tick, under the runners standing on them. */
export function stepSaws(course: Course, saws: number[], runners: readonly (Runner | null)[]): void {
  for (let i = 0; i < course.saws.length; i++) {
    let load = 0;
    for (const r of runners) if (r && r.saw === i && r.mode !== OUT) load += r.arm;
    const max = course.saws[i].max;
    let a = saws[i * 2];
    let w = saws[i * 2 + 1];
    w += (TUNE.sawWeight * load - TUNE.sawSpring * a - TUNE.sawDamp * w) * DT;
    a += w * DT;
    if (a > max) {
      a = max;
      if (w > 0) w = 0;
    } else if (a < -max) {
      a = -max;
      if (w < 0) w = 0;
    }
    saws[i * 2] = a;
    saws[i * 2 + 1] = w;
  }
}

/** Put a runner back at its checkpoint, dropping in from just above it. */
export function respawn(r: Runner, course: Course): void {
  const cp = course.checkpoints[r.cp] ?? course.checkpoints[0];
  r.x = cp.x + (r.slot - (MAX_RUNNERS - 1) / 2) * 10;
  r.y = cp.y - R - 46;
  r.vx = 0;
  r.vy = 0;
  r.a = 0;
  r.w = 0;
  r.mode = UP;
  r.t = 0;
  r.coy = 0;
  r.jbuf = 0;
  r.still = 0;
  r.hit = 0;
  r.flags = 0;
  r.gvx = 0;
  r.gvy = 0;
  r.gnx = 0;
  r.gny = -1;
  r.saw = -1;
  r.safe = TUNE.safeTicks;
}

/**
 * What follows a runner's move: a new checkpoint, falling off (or being wedged too long), the wait
 * to be put back, and crossing the line (`place` is left for the world). `tick` is the tick the
 * step ends on.
 */
export function settle(r: Runner, course: Course, tick: number, events?: SimEvent[]): void {
  if (r.mode === OUT) {
    if (--r.t <= 0) {
      respawn(r, course);
      events?.push([EV_RESPAWN, r.slot, r.cp]);
    }
    return;
  }
  if (r.mode === DONE) return;
  if (r.y > course.killY || (r.mode === DOWN && r.t > TUNE.stuckMax)) {
    events?.push([EV_FALL, r.slot, Math.round(r.x)]);
    r.mode = OUT;
    r.t = RESPAWN_TICKS;
    r.vx = 0;
    r.vy = 0;
    r.saw = -1;
    return;
  }
  const cp = checkpointAt(course, r.x);
  if (cp > r.cp) {
    r.cp = cp;
    events?.push([EV_CHECKPOINT, r.slot, cp]);
  }
  if (r.x >= course.finishX && r.finish < 0) {
    r.finish = tick;
    r.mode = DONE;
    r.t = 0;
    r.a = 0;
    r.w = 0;
  }
}

// ---------------------------------------------------------------------------------------------
// The world's step.

function active(r: Runner | null): r is Runner {
  return !!r && r.mode !== OUT && r.mode !== DONE && r.safe === 0;
}

/**
 * Two runners. On their feet they don't touch (see `TUNE.bumpTake`). A diver knocks an upright
 * runner over, and a tumbling runner jolts whoever it flies into.
 */
export function collideRunners(a: Runner, b: Runner, events?: SimEvent[]): void {
  const diverA = a.mode === DIVE;
  const dive = diverA !== (b.mode === DIVE);
  if (!dive && a.mode !== DOWN && b.mode !== DOWN) return;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const d2 = dx * dx + dy * dy;
  if (d2 >= 4 * R * R) return;
  const d = Math.sqrt(d2);
  const nx = d > 1e-6 ? dx / d : a.slot < b.slot ? 1 : -1;
  const ny = d > 1e-6 ? dy / d : 0;
  const vn = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
  if (vn >= 0) return;
  const mx = Math.round((a.x + b.x) / 2);
  const my = Math.round((a.y + b.y) / 2);

  if (dive) {
    const by = diverA ? a : b;
    const hit = diverA ? b : a;
    if (-vn > TUNE.shove && (hit.mode === UP || hit.mode === RISE) && hit.hit === 0) {
      const j = ((1 + TUNE.bumpBounce) * vn) / 2;
      a.vx += j * nx;
      a.vy += j * ny;
      b.vx -= j * nx;
      b.vy -= j * ny;
      const sign = diverA ? 1 : -1;
      knockDown(hit, hit.vx + sign * nx * TUNE.shoveKick, hit.vy + sign * ny * TUNE.shoveKick - TUNE.upKick * 0.7, sign * nx * 7);
      events?.push([EV_SHOVE, by.slot, hit.slot, Math.round(-vn), mx, my]);
    }
    return;
  }

  const j = TUNE.bumpTake * vn;
  a.vx += j * nx;
  a.vy += j * ny;
  b.vx -= j * nx;
  b.vy -= j * ny;
  if (-vn > TUNE.bumpLoud) events?.push([EV_BUMP, a.slot, b.slot, Math.round(-vn), mx, my]);
}

/**
 * One tick of the world. `inputs` are by slot (missing: nothing pressed). Before `go` nobody
 * moves, but held buttons are remembered, so a button held through the countdown isn't a press.
 */
export function stepWorld(world: World, inputs: readonly (number | undefined)[]): void {
  const { course, runners, events } = world;
  if (isDone(world)) return;
  const t = world.tick;
  if (t < world.go) {
    for (const r of runners) if (r) r.last = inputs[r.slot] ?? 0;
    world.tick++;
    if (world.tick === world.go) events.push([EV_GO]);
    return;
  }
  for (const r of runners) if (r) stepRunner(r, inputs[r.slot] ?? 0, course, t, world.saws, events);
  for (let i = 0; i < MAX_RUNNERS; i++) {
    const a = runners[i];
    if (!active(a)) continue;
    for (let j = i + 1; j < MAX_RUNNERS; j++) {
      const b = runners[j];
      if (active(b)) collideRunners(a, b, events);
    }
  }
  stepSaws(course, world.saws, runners);
  world.tick++;

  // Checkpoints, falls and the line. Runners who cross on the same tick place by how far past it they are.
  let crossed: Runner[] | null = null;
  for (const r of runners) {
    if (!r) continue;
    const before = r.finish;
    settle(r, course, world.tick, events);
    if (r.finish >= 0 && before < 0) (crossed ??= []).push(r);
  }
  if (crossed && world.end < 0) {
    crossed.sort((a, b) => b.x - a.x || a.slot - b.slot);
    for (const r of crossed) {
      r.place = ++world.finished;
      events.push([EV_FINISH, r.slot, r.place, world.tick]);
    }
    // The first across starts the countdown for the rest.
    if (world.finished === crossed.length) world.deadline = Math.min(world.deadline, world.tick + FINISH_COUNTDOWN_TICKS);
  }
  if (world.end < 0) {
    let running = 0;
    for (const r of runners) if (r && r.finish < 0) running++;
    if (world.finished >= world.quota || running === 0 || world.tick >= world.deadline) {
      world.end = world.tick;
      events.push([EV_OVER]);
    }
  }
}

/** Take a runner out of the round (their player left). */
export function removeRunner(world: World, slot: number): void {
  world.runners[slot] = null;
}

// ---------------------------------------------------------------------------------------------
// Helpers for the screen and the CPU runners.

export const speedOf = (r: Runner): number => Math.sqrt(r.vx * r.vx + r.vy * r.vy);
/** Feet on something: it can jump. */
export const onGround = (r: Runner): boolean => r.coy === TUNE.coyote;
/** Under the player's control: upright and in the round. */
export const inControl = (r: Runner): boolean => r.mode === UP;
