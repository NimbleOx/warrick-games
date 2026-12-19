/**
 * One car on one stage: a fixed-step, deterministic 2D rigid-body sim. The browser steps the
 * player's own car with it, and the worker re-runs every car from the same inputs; both must get
 * the same bits, so this file (and `stages.ts`, `local.ts`) uses only + − × ÷, `Math.sqrt`,
 * `abs`, `min`, `max`, `floor`, `round` and `imul`, and the kit's `dmath` for sin and cos. A test
 * reads the source and checks.
 *
 * The car: a chassis (a rigid body: position, angle, speed, spin) and two wheels (point masses
 * with a radius and their own spin), each held under the chassis by a sprung, damped strut that
 * slides along the chassis' "down", and held stiffly across it. The engine turns the wheels (and
 * pushes back on the chassis, which is what lifts the nose); grip at the ground turns wheel spin
 * into speed. The chassis' outline is a handful of hull points; ones on the roof wreck the car.
 *
 * Each tick is `SUBSTEPS` substeps of: forces (gravity, struts, engine, brakes, air control),
 * speeds, positions, then contacts against the ground and the movers where they are at the end of
 * the substep (pushed out, and the speed into the surface taken out, relative to the surface's own
 * speed, so a lift carries the car).
 *
 * World units, y up, the car facing +x. Angles are radians, anticlockwise; wheel spin is
 * clockwise-positive, so a wheel rolling forwards has positive spin.
 */

import { TAU, dcos, dsin, wrapAngle } from "@warrick/kit/shared/dmath";
import { DT, SUBSTEPS, TICK_HZ } from "./constants";
import { CELL, type Mover, type Seg, type Spawn, type Stage } from "./stages";

// ---------------------------------------------------------------------------------------------
// Inputs and events.

/** Input bits: hold gas, hold brake (brake, then reverse once stopped). In the air, gas tips the nose up and brake tips it down. */
export const IN_GAS = 1;
export const IN_BRAKE = 2;

/** The car wrecked (`i`: how, see WRECK_*). */
export const EV_WRECK = 1;
/** Put back at the last checkpoint. */
export const EV_RESPAWN = 2;
/** Crossed checkpoint `i`. */
export const EV_CHECKPOINT = 3;
/** Crossed the finish line. */
export const EV_FINISH = 4;
/** Wheels back on the ground after `i` ticks in the air (only after a real jump). */
export const EV_LAND = 5;
/** A full turn in the air: `i` is 1 for a backflip, -1 for a front flip. */
export const EV_FLIP = 6;

export const WRECK_ROOF = 0;
export const WRECK_FELL = 1;
export const WRECK_STUCK = 2;

export interface CarEvent {
  k: number;
  i: number;
}

// ---------------------------------------------------------------------------------------------
// Tuning: everything about how the car feels, in one place.

export const TUNE = {
  gravity: 1200,
  /** The chassis. */
  mass: 10,
  /** The chassis' size, for its inertia (a box). */
  inertiaW: 100,
  inertiaH: 34,
  /** Wheels: mass, radius, and their spin's inertia (as a fraction of m r²). */
  wheelMass: 1,
  wheelR: 17,
  wheelInertia: 0.5,
  /** Where the struts meet the chassis (rear, front), in the chassis' own frame. */
  mountX: [-36, 36],
  mountY: -4,
  /** Strut length at rest (unloaded), its travel, spring and damping. Loaded, it sits about 7 shorter. */
  rest: 22,
  minTravel: 3,
  maxTravel: 30,
  spring: 1000,
  damping: 42,
  /** The bump stops past the ends of the travel. */
  stop: 40000,
  stopDamping: 260,
  /** How stiffly a wheel is held across the strut. */
  lateral: 40000,
  lateralDamping: 300,
  /** Engine torque at a standstill (falling to nothing at top speed), and how it splits rear/front. */
  torque: 240000,
  rearShare: 0.62,
  topSpeed: 1300,
  /** Reverse: torque and top speed. */
  reverseTorque: 80000,
  reverseSpeed: 380,
  /** Brakes, while the wheels are turning forwards faster than `brakeAbove` (then brake means reverse). */
  brakeTorque: 240000,
  brakeAbove: 40,
  /** Rolling resistance with nothing pressed, per second. */
  rollDrag: 0.35,
  /** How much of the engine's and brakes' torque pushes back on the chassis (1 is physical). */
  reaction: 0.45,
  /** Grip between tyre and ground. */
  grip: 1.15,
  /** In the air: gas and brake tip the car (radians/s²), up to this spin (radians/s). */
  airTorque: 8,
  airSpin: 6,
  airRamp: 6,
  /** On the ground: a little of the same, so a wheelie can be held. */
  groundLean: 1.2,
  /** Hull points: radius, bounce, friction. */
  hullR: 6,
  hullBounce: 0.2,
  hullFriction: 0.5,
  /** The roof wrecks the car hitting the ground faster than this, or resting on it this many ticks. */
  roofSpeed: 90,
  roofTicks: 4,
  /** On its side or back, or beached (the hull down), nearly still, for this many ticks: stuck, so it's wrecked and put back. */
  stuckTicks: 90,
  stuckSpeed: 60,
  /** How long a wreck waits before the car is put back, in ticks. */
  wreckTicks: 75,
  /** In the air at least this long (ticks) to count as a jump when it lands. */
  jumpTicks: 12,
  /** Speed caps: chassis, wheels, and the chassis' spin. */
  maxSpeed: 2000,
  maxSpin: 16,
};

/** The chassis' outline: hull points in its own frame [x, y, roof (1) or not (0)]. */
export const HULL: readonly (readonly [number, number, number])[] = [
  [-52, -8, 0], // rear, low
  [-52, 10, 0], // rear, high
  [-30, -10, 0], // belly
  [0, -10, 0],
  [30, -10, 0],
  [54, -6, 0], // nose, low
  [52, 6, 0], // nose, high
  [-26, 30, 1], // roof
  [-4, 32, 1],
  [18, 29, 1],
];

const M = TUNE.mass;
const I = (M * (TUNE.inertiaW * TUNE.inertiaW + TUNE.inertiaH * TUNE.inertiaH)) / 12;
const MW = TUNE.wheelMass;
const R = TUNE.wheelR;
const IW = TUNE.wheelInertia * MW * R * R;
const H = DT / SUBSTEPS;
/** Contacts are found this far behind a surface, no further (so thin things have a back). */
const BEHIND = 8;

// ---------------------------------------------------------------------------------------------
// State.

/** Everything about one car on one stage. All of it is state (saved, hashed) except `events`. */
export class Car {
  /** Ticks since the stage started. */
  tick = 0;
  /** Chassis: position, angle, speed, spin. */
  x = 0;
  y = 0;
  a = 0;
  vx = 0;
  vy = 0;
  w = 0;
  /** Wheels (rear, front): position, speed, spin (clockwise, radians/s) and turn (for drawing). */
  wx = [0, 0];
  wy = [0, 0];
  wvx = [0, 0];
  wvy = [0, 0];
  ws = [0, 0];
  wr = [0, 0];
  /** The input bits last tick. */
  bits = 0;
  /** What touched the ground on the last substep: 1 rear wheel, 2 front wheel, 4 the hull. */
  touch = 0;
  /** The last checkpoint crossed (0: the start). */
  cp = 0;
  /** The tick it crossed the finish, or -1. */
  finish = -1;
  /** Ticks until it's put back after a wreck (0: driving). */
  wreck = 0;
  /** How it last wrecked (WRECK_*). */
  wreckKind = 0;
  wrecks = 0;
  /** Roof on the ground, ticks in a row; on its side or back and still, ticks in a row. */
  roofT = 0;
  stuckT = 0;
  /** Ticks with no wheel down, and how far it has turned since. */
  airT = 0;
  spin = 0;
  flips = 0;
  /** What happened on the last tick: for sounds, the screen and the room. Not state. */
  events: CarEvent[] = [];

  copyFrom(o: Car): void {
    carFromNumbers(carNumbers(o), this);
  }
}

export function carNumbers(c: Car): number[] {
  return [
    c.tick,
    c.x,
    c.y,
    c.a,
    c.vx,
    c.vy,
    c.w,
    c.wx[0],
    c.wx[1],
    c.wy[0],
    c.wy[1],
    c.wvx[0],
    c.wvx[1],
    c.wvy[0],
    c.wvy[1],
    c.ws[0],
    c.ws[1],
    c.wr[0],
    c.wr[1],
    c.bits,
    c.touch,
    c.cp,
    c.finish,
    c.wreck,
    c.wreckKind,
    c.wrecks,
    c.roofT,
    c.stuckT,
    c.airT,
    c.spin,
    c.flips,
  ];
}

export function carFromNumbers(nums: readonly number[], into = new Car()): Car {
  let i = 0;
  const n = () => nums[i++];
  into.tick = n();
  into.x = n();
  into.y = n();
  into.a = n();
  into.vx = n();
  into.vy = n();
  into.w = n();
  into.wx[0] = n();
  into.wx[1] = n();
  into.wy[0] = n();
  into.wy[1] = n();
  into.wvx[0] = n();
  into.wvx[1] = n();
  into.wvy[0] = n();
  into.wvy[1] = n();
  into.ws[0] = n();
  into.ws[1] = n();
  into.wr[0] = n();
  into.wr[1] = n();
  into.bits = n();
  into.touch = n();
  into.cp = n();
  into.finish = n();
  into.wreck = n();
  into.wreckKind = n();
  into.wrecks = n();
  into.roofT = n();
  into.stuckT = n();
  into.airT = n();
  into.spin = n();
  into.flips = n();
  into.events.length = 0;
  return into;
}

/** FNV-1a over the state's bytes: any difference at all changes it. */
export function carHash32(c: Car): number {
  const bytes = new Uint8Array(new Float64Array(carNumbers(c)).buffer);
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 0x01000193);
  return h >>> 0;
}

export function carHash(c: Car): string {
  return carHash32(c).toString(16).padStart(8, "0");
}

// ---------------------------------------------------------------------------------------------
// Starting and putting back.

/** A new car at the stage's start, at tick 0. */
export function startCar(stage: Stage): Car {
  const c = new Car();
  place(c, stage, stage.checkpoints[0]);
  return c;
}

/** Puts the car at a spawn point, level and still, wheels just touching the ground. */
function place(c: Car, stage: Stage, at: Spawn): void {
  let ground = at.ground;
  for (const mx of TUNE.mountX) ground = Math.max(ground, groundNear(stage, at.x + mx));
  const loaded = TUNE.rest - 6;
  c.x = at.x;
  c.y = ground + R + 1 + loaded - TUNE.mountY;
  c.a = 0;
  c.vx = c.vy = c.w = 0;
  for (let i = 0; i < 2; i++) {
    c.wx[i] = c.x + TUNE.mountX[i];
    c.wy[i] = c.y + TUNE.mountY - loaded;
    c.wvx[i] = c.wvy[i] = c.ws[i] = 0;
  }
  c.roofT = c.stuckT = c.airT = 0;
  c.spin = 0;
  c.touch = 3;
}

function groundNear(stage: Stage, x: number): number {
  let best = -Infinity;
  for (const s of stage.segs) {
    if (s.ny <= 0.2) continue;
    const lo = Math.min(s.ax, s.bx);
    const hi = Math.max(s.ax, s.bx);
    if (x < lo || x > hi) continue;
    best = Math.max(best, s.ay + ((s.by - s.ay) * (x - s.ax)) / (s.bx - s.ax));
  }
  return best;
}

// ---------------------------------------------------------------------------------------------
// Movers.

/** A mover's pose at a moment of the stage clock (in ticks, fractions allowed): its offset and angle. */
export function moverPose(m: Mover, t: number, out = { dx: 0, dy: 0, a: 0 }): { dx: number; dy: number; a: number } {
  const keys = m.keys;
  const period = keys[keys.length - 1][0];
  const u = t - period * Math.floor(t / period);
  let i = 0;
  while (i < keys.length - 2 && u >= keys[i + 1][0]) i++;
  const k0 = keys[i];
  const k1 = keys[i + 1];
  const span = k1[0] - k0[0];
  let f = span > 0 ? (u - k0[0]) / span : 1;
  f = Math.min(1, Math.max(0, f));
  const e = f * f * (3 - 2 * f);
  out.dx = k0[1] + (k1[1] - k0[1]) * e;
  out.dy = k0[2] + (k1[2] - k0[2]) * e;
  out.a = k0[3] + (k1[3] - k0[3]) * e;
  return out;
}

/** A segment in the world this substep, with the speed of the surface it belongs to. */
interface Surface extends Seg {
  /** Linear speed of the pivot, its spin, and where it is (zero for the ground). */
  svx: number;
  svy: number;
  sw: number;
  spx: number;
  spy: number;
}

const poseA = { dx: 0, dy: 0, a: 0 };
const poseB = { dx: 0, dy: 0, a: 0 };
/** Scratch: every mover's edges in the world this substep (rebuilt each substep, never state). */
const moving: Surface[] = [];
/** Scratch: which movers are near the car this substep. */
let movingCount = 0;

function surface(): Surface {
  return { ax: 0, ay: 0, bx: 0, by: 0, dx: 0, dy: 0, len: 0, nx: 0, ny: 0, svx: 0, svy: 0, sw: 0, spx: 0, spy: 0 };
}

/** Puts the movers near (x, y) where they are at tick-time t, into `moving`. */
function poseMovers(stage: Stage, t: number, x: number, y: number): void {
  movingCount = 0;
  for (const m of stage.movers) {
    const far = m.reach + m.travel + 120;
    if (Math.abs(x - m.px) > far || Math.abs(y - m.py) > far) continue;
    moverPose(m, t, poseB);
    moverPose(m, t - 1 / SUBSTEPS, poseA);
    const cos = dcos(poseB.a);
    const sin = dsin(poseB.a);
    const px = m.px + poseB.dx;
    const py = m.py + poseB.dy;
    const svx = (poseB.dx - poseA.dx) / H;
    const svy = (poseB.dy - poseA.dy) / H;
    const sw = (poseB.a - poseA.a) / H;
    for (const l of m.local) {
      const s = (moving[movingCount] ??= surface());
      movingCount++;
      s.ax = px + l.ax * cos - l.ay * sin;
      s.ay = py + l.ax * sin + l.ay * cos;
      s.bx = px + l.bx * cos - l.by * sin;
      s.by = py + l.bx * sin + l.by * cos;
      s.dx = l.dx * cos - l.dy * sin;
      s.dy = l.dx * sin + l.dy * cos;
      s.len = l.len;
      s.nx = -s.dy;
      s.ny = s.dx;
      s.svx = svx;
      s.svy = svy;
      s.sw = sw;
      s.spx = px;
      s.spy = py;
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Contacts.

/** The contact found by `touches`: its normal, depth and the surface's speed there. */
const hit = { nx: 0, ny: 0, depth: 0, vx: 0, vy: 0 };

/** Whether a circle at (px, py) of radius r overlaps a segment; fills `hit` if so. */
function touches(s: Seg, px: number, py: number, r: number): boolean {
  const rx = px - s.ax;
  const ry = py - s.ay;
  const sd = rx * s.nx + ry * s.ny;
  if (sd >= r || sd <= -BEHIND) return false;
  const along = rx * s.dx + ry * s.dy;
  if (along >= 0 && along <= s.len) {
    hit.nx = s.nx;
    hit.ny = s.ny;
    hit.depth = r - sd;
    return true;
  }
  // Past an end: the corner, and only from in front.
  if (sd <= 0) return false;
  const cx = along < 0 ? s.ax : s.bx;
  const cy = along < 0 ? s.ay : s.by;
  const ex = px - cx;
  const ey = py - cy;
  const d2 = ex * ex + ey * ey;
  if (d2 >= r * r || d2 === 0) return false;
  const d = Math.sqrt(d2);
  hit.nx = ex / d;
  hit.ny = ey / d;
  hit.depth = r - d;
  return true;
}

/** The surface's speed at (px, py), into `hit`. */
function surfaceSpeed(s: Surface | null, px: number, py: number): void {
  if (!s) {
    hit.vx = hit.vy = 0;
    return;
  }
  hit.vx = s.svx - s.sw * (py - s.spy);
  hit.vy = s.svy + s.sw * (px - s.spx);
}

/** Scratch: the circle being tested (`forContacts` reads it, and the callback moves it). */
let qx = 0;
let qy = 0;
let qr = 0;
let stamp = 0;
const seen: number[] = [];

/**
 * Calls `fn` for every surface (ground near it, then the movers posed this substep) that the
 * circle (qx, qy, qr) touches, with `hit` filled in. `fn` resolves the contact and moves the
 * circle, so each test sees where it is after the ones before.
 */
function forContacts(stage: Stage, fn: () => void): void {
  stamp++;
  const c0 = Math.max(0, Math.floor((qx - qr - stage.x0) / CELL));
  const c1 = Math.min(stage.cells.length - 1, Math.floor((qx + qr - stage.x0) / CELL));
  for (let c = c0; c <= c1; c++) {
    for (const i of stage.cells[c]) {
      if (seen[i] === stamp) continue;
      seen[i] = stamp;
      if (!touches(stage.segs[i], qx, qy, qr)) continue;
      surfaceSpeed(null, qx, qy);
      fn();
    }
  }
  for (let i = 0; i < movingCount; i++) {
    if (!touches(moving[i], qx, qy, qr)) continue;
    surfaceSpeed(moving[i], qx, qy);
    fn();
  }
}

// ---------------------------------------------------------------------------------------------
// Stepping.

/** Whether the car is still being driven (not wrecked, not finished). */
export function driving(c: Car): boolean {
  return c.wreck === 0 && c.finish < 0;
}

/** One tick of the car on the stage, with input bits held. Fills `c.events`. */
export function stepCar(c: Car, bits: number, stage: Stage): void {
  c.events.length = 0;
  const live = driving(c);
  const gas = live && (bits & IN_GAS) !== 0;
  const brake = live && (bits & IN_BRAKE) !== 0;
  // A finished car brakes itself to a stop.
  const hold = c.finish >= 0;
  const wasAir = c.airT;
  roofHit = false;
  roofHard = false;
  for (let sub = 0; sub < SUBSTEPS; sub++) substep(c, stage, gas, brake, hold, c.tick + (sub + 1) / SUBSTEPS);
  c.tick++;
  c.bits = bits;
  rules(c, stage, wasAir);
}

// Scratch for the tick: whether the roof touched the ground, and whether it hit it hard.
let roofHit = false;
let roofHard = false;

function substep(c: Car, stage: Stage, gas: boolean, brake: boolean, hold: boolean, t: number): void {
  const cos = dcos(c.a);
  const sin = dsin(c.a);
  // Strut axis (the chassis' down) and across it (the chassis' forward).
  const ax = sin;
  const ay = -cos;
  const bx = cos;
  const by = sin;
  const g = TUNE.gravity;

  // Forces on the chassis (fx, fy, torque) and each wheel.
  let fx = 0;
  let fy = -M * g;
  let tq = 0;
  const onGround = (c.touch & 3) !== 0;
  for (let i = 0; i < 2; i++) {
    const lx = TUNE.mountX[i];
    const ly = TUNE.mountY;
    // The mount in the world, relative to the chassis' centre, and its speed.
    const rx = lx * cos - ly * sin;
    const ry = lx * sin + ly * cos;
    const mvx = c.vx - c.w * ry;
    const mvy = c.vy + c.w * rx;
    const dx = c.wx[i] - (c.x + rx);
    const dy = c.wy[i] - (c.y + ry);
    const along = dx * ax + dy * ay;
    const lat = dx * bx + dy * by;
    const rvx = c.wvx[i] - mvx;
    const rvy = c.wvy[i] - mvy;
    const vAlong = rvx * ax + rvy * ay;
    const vLat = rvx * bx + rvy * by;
    let fa = -TUNE.spring * (along - TUNE.rest) - TUNE.damping * vAlong;
    if (along < TUNE.minTravel) fa += -TUNE.stop * (along - TUNE.minTravel) - TUNE.stopDamping * vAlong;
    else if (along > TUNE.maxTravel) fa += -TUNE.stop * (along - TUNE.maxTravel) - TUNE.stopDamping * vAlong;
    const fl = -TUNE.lateral * lat - TUNE.lateralDamping * vLat;
    // On the wheel; the opposite on the chassis at the mount.
    const wfx = ax * fa + bx * fl;
    const wfy = ay * fa + by * fl;
    c.wvx[i] += (wfx / MW) * H;
    c.wvy[i] += (wfy / MW - g) * H;
    fx -= wfx;
    fy -= wfy;
    tq -= rx * wfy - ry * wfx;

    // Engine and brakes on the wheel's spin; the chassis feels the opposite.
    const share = i === 0 ? TUNE.rearShare : 1 - TUNE.rearShare;
    const speed = c.ws[i] * R;
    const before = c.ws[i];
    if (gas) {
      const f = speed < 0 ? 1 : Math.max(0, 1 - speed / TUNE.topSpeed);
      c.ws[i] += (TUNE.torque * share * f * H) / IW;
    } else if (hold || (brake && onGround)) {
      // In the air, brake only tips the car: locked wheels would cost the landing its speed.
      if (speed > TUNE.brakeAbove || hold) {
        const d = (TUNE.brakeTorque * share * H) / IW;
        c.ws[i] = c.ws[i] > 0 ? Math.max(0, c.ws[i] - d) : Math.min(0, c.ws[i] + d);
      } else {
        const f = speed > 0 ? 1 : Math.max(0, 1 + speed / TUNE.reverseSpeed);
        c.ws[i] -= (TUNE.reverseTorque * share * f * H) / IW;
      }
    } else if (!brake) {
      c.ws[i] -= c.ws[i] * TUNE.rollDrag * H;
    }
    tq += (TUNE.reaction * (c.ws[i] - before) * IW) / H;
  }
  // Tipping the car with gas and brake: freely in the air, a little on the ground.
  const lean = (gas ? 1 : 0) - (brake ? 1 : 0);
  if (lean !== 0 && !hold) {
    // In the air, control builds up over `airRamp` ticks: a hop over a crest barely tips the car.
    const air = TUNE.airTorque * Math.min(1, c.airT / TUNE.airRamp);
    const accel = (onGround ? TUNE.groundLean : air) * lean;
    if (c.w * lean < TUNE.airSpin) tq += accel * I;
  }

  c.vx += (fx / M) * H;
  c.vy += (fy / M) * H;
  c.w += (tq / I) * H;

  // Caps.
  const sp = Math.sqrt(c.vx * c.vx + c.vy * c.vy);
  if (sp > TUNE.maxSpeed) {
    c.vx *= TUNE.maxSpeed / sp;
    c.vy *= TUNE.maxSpeed / sp;
  }
  c.w = Math.max(-TUNE.maxSpin, Math.min(TUNE.maxSpin, c.w));
  for (let i = 0; i < 2; i++) {
    const ws = Math.sqrt(c.wvx[i] * c.wvx[i] + c.wvy[i] * c.wvy[i]);
    if (ws > TUNE.maxSpeed) {
      c.wvx[i] *= TUNE.maxSpeed / ws;
      c.wvy[i] *= TUNE.maxSpeed / ws;
    }
    c.ws[i] = Math.max(-TUNE.maxSpeed / R, Math.min(TUNE.maxSpeed / R, c.ws[i]));
  }

  // Positions.
  c.x += c.vx * H;
  c.y += c.vy * H;
  const da = c.w * H;
  c.a = wrapAngle(c.a + da);
  if (c.airT > 0) c.spin += da;
  for (let i = 0; i < 2; i++) {
    c.wx[i] += c.wvx[i] * H;
    c.wy[i] += c.wvy[i] * H;
    c.wr[i] = wrapAngle(c.wr[i] - c.ws[i] * H);
  }

  // Contacts, against the ground and the movers where they are now.
  poseMovers(stage, t, c.x, c.y);
  let touch = 0;
  for (let i = 0; i < 2; i++) {
    qx = c.wx[i];
    qy = c.wy[i];
    qr = R;
    forContacts(stage, () => {
      touch |= 1 << i;
      wheelContact(c, i);
      qx = c.wx[i];
      qy = c.wy[i];
    });
  }
  const cos2 = dcos(c.a);
  const sin2 = dsin(c.a);
  for (const [hx, hy, roof] of HULL) {
    const rx = hx * cos2 - hy * sin2;
    const ry = hx * sin2 + hy * cos2;
    qx = c.x + rx;
    qy = c.y + ry;
    qr = TUNE.hullR;
    forContacts(stage, () => {
      touch |= 4;
      hullContact(c, rx, ry, roof === 1);
      qx = c.x + rx;
      qy = c.y + ry;
    });
  }
  c.touch = touch;
}

/** A wheel touching a surface (in `hit`): pushed out, stopped going into it, and gripping. */
function wheelContact(c: Car, i: number): void {
  const nx = hit.nx;
  const ny = hit.ny;
  c.wx[i] += nx * hit.depth;
  c.wy[i] += ny * hit.depth;
  const rvx = c.wvx[i] - hit.vx;
  const rvy = c.wvy[i] - hit.vy;
  const vn = rvx * nx + rvy * ny;
  if (vn >= 0) return;
  const jn = -vn * MW;
  c.wvx[i] += (nx * jn) / MW;
  c.wvy[i] += (ny * jn) / MW;
  // Grip: the tyre's speed over the surface (along it, less what the spin rolls) goes to nothing,
  // as far as friction allows.
  const tx = ny;
  const ty = -nx;
  const slip = (c.wvx[i] - hit.vx) * tx + (c.wvy[i] - hit.vy) * ty - c.ws[i] * R;
  const meff = 1 / (1 / MW + (R * R) / IW);
  const lim = TUNE.grip * jn;
  const jt = Math.max(-lim, Math.min(lim, -slip * meff));
  c.wvx[i] += (tx * jt) / MW;
  c.wvy[i] += (ty * jt) / MW;
  c.ws[i] -= (jt * R) / IW;
}

/** A hull point (at rx, ry from the chassis' centre) touching a surface (in `hit`). */
function hullContact(c: Car, rx: number, ry: number, roof: boolean): void {
  const nx = hit.nx;
  const ny = hit.ny;
  c.x += nx * hit.depth;
  c.y += ny * hit.depth;
  const pvx = c.vx - c.w * ry - hit.vx;
  const pvy = c.vy + c.w * rx - hit.vy;
  const vn = pvx * nx + pvy * ny;
  if (roof) {
    roofHit = true;
    if (-vn > TUNE.roofSpeed) roofHard = true;
  }
  if (vn >= 0) return;
  const rn = rx * ny - ry * nx;
  const jn = (-(1 + TUNE.hullBounce) * vn) / (1 / M + (rn * rn) / I);
  c.vx += (nx * jn) / M;
  c.vy += (ny * jn) / M;
  c.w += (rn * jn) / I;
  // Friction along the surface.
  const tx = ny;
  const ty = -nx;
  const vt = (c.vx - c.w * ry - hit.vx) * tx + (c.vy + c.w * rx - hit.vy) * ty;
  const rt = rx * ty - ry * tx;
  const lim = TUNE.hullFriction * jn;
  const jt = Math.max(-lim, Math.min(lim, -vt / (1 / M + (rt * rt) / I)));
  c.vx += (tx * jt) / M;
  c.vy += (ty * jt) / M;
  c.w += (rt * jt) / I;
}

/** After a tick's physics: the air, flips, wrecks, checkpoints, the finish, putting back. */
function rules(c: Car, stage: Stage, wasAir: number): void {
  const wheelsDown = (c.touch & 3) !== 0;
  // In the air, and landing.
  if (wheelsDown) {
    if (wasAir >= TUNE.jumpTicks && c.wreck === 0) c.events.push({ k: EV_LAND, i: wasAir });
    c.airT = 0;
    c.spin = 0;
  } else {
    c.airT++;
    if (c.spin >= TAU || c.spin <= -TAU) {
      const dir = c.spin > 0 ? 1 : -1;
      c.spin -= dir * TAU;
      if (c.wreck === 0) {
        c.flips++;
        c.events.push({ k: EV_FLIP, i: dir });
      }
    }
  }

  if (c.wreck > 0) {
    c.wreck--;
    if (c.wreck === 0) {
      place(c, stage, stage.checkpoints[c.cp]);
      c.events.push({ k: EV_RESPAWN, i: c.cp });
    }
    return;
  }
  if (c.finish >= 0) return;

  // Wrecks: the roof on the ground, fallen out of the world, or stuck on its side or back.
  let wreck = -1;
  c.roofT = roofHit ? c.roofT + 1 : 0;
  if (roofHard || c.roofT >= TUNE.roofTicks) wreck = WRECK_ROOF;
  if (c.y < stage.floor) wreck = WRECK_FELL;
  const speed = Math.sqrt(c.vx * c.vx + c.vy * c.vy);
  // On its side or back, or beached: the body on the ground (on a kicker's lip, say, wheels
  // hanging), nearly still for long enough, and it's stuck. A car on its wheels never rests on its body.
  const beached = (c.touch & 4) !== 0;
  if ((dcos(c.a) < 0.3 || beached) && speed < TUNE.stuckSpeed) c.stuckT++;
  else c.stuckT = 0;
  if (wreck < 0 && c.stuckT >= TUNE.stuckTicks) wreck = WRECK_STUCK;
  if (wreck >= 0) {
    c.wreck = TUNE.wreckTicks;
    c.wreckKind = wreck;
    c.wrecks++;
    c.roofT = 0;
    c.stuckT = 0;
    c.events.push({ k: EV_WRECK, i: wreck });
    return;
  }

  // Checkpoints and the finish: the chassis' centre crossing the line.
  while (c.cp + 1 < stage.checkpoints.length && c.x >= stage.checkpoints[c.cp + 1].x) {
    c.cp++;
    c.events.push({ k: EV_CHECKPOINT, i: c.cp });
  }
  if (c.x >= stage.finish) {
    c.finish = c.tick;
    c.events.push({ k: EV_FINISH, i: c.tick });
  }
}

/** A car's stage time in ticks so far: its finish, or the clock. */
export function carTime(c: Car): number {
  return c.finish >= 0 ? c.finish : c.tick;
}

/** Ticks a second, for the screen. */
export const SECOND = TICK_HZ;
