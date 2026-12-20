// Leg Up's physics: a small rigid-body engine over plain data, in the manner of Box2D-Lite. Every
// body is a box (`Body` in types.ts) by its centre, half sizes and angle; y runs down and gravity
// is +y. A body with `im` 0 is never moved by anything (a solid, or a mover whose speed the caller
// sets: it still carries and pushes what touches it); one with `ii` 0 never turns (characters).
//
// A step is split into substeps. Each substep adds gravity, finds the contacts (separating axes,
// then clipping, for up to two points a pair), solves the joints and contacts by sequential
// impulses with warm starting, and moves the bodies. Overlaps are pushed apart by split impulses
// (a second set of speeds that moves bodies but is thrown away after), so resting stacks don't
// gain energy from it. Contacts are found up to `MARGIN` before they touch and act as a limit on
// how fast the gap may close (speculative contacts), so a fast body stops at a surface instead of
// sinking into it.
//
// It's deterministic: only + − × ÷, Math.sqrt, abs, min, max, floor and round, and the kit's
// polynomial sine and cosine. The solver's memory of last step's impulses (`Space.warm`) is kept
// by body pair and contact feature, outside the bodies, and is optional: a space whose memory was
// lost (a world unpacked from a frame) steps on from zero impulses.
import { dcos, dsin } from "@warrick/kit/shared/dmath";
import type { Body } from "./types";

// ---------------------------------------------------------------------------------------------
// Joints.

/** Holds a point on B to a point on A (or in the world), with optional limits on B's angle less A's. */
export const J_PIN = 1;
/**
 * A soft hold: pulls a point on B towards a point fixed on A like a spring (`hz`, `damp`) that can
 * pull no harder than `force`, and can spring B's angle towards the nearest quarter turn (`up`
 * hertz, at most `torque`). What it does to B it does back to A, so a load weighs on its carrier.
 */
export const J_HOLD = 2;
/** Keeps a point on B no further than `len` from a point on A. Slack does nothing. */
export const J_ROPE = 3;

export interface Joint {
  /** `J_PIN`, `J_HOLD` or `J_ROPE`. */
  k: number;
  /** Body indices. `a` −1 is the world, and then `ax`, `ay` is a point in it. */
  a: number;
  b: number;
  /** The anchors, each in its own body's frame (unturned, from its centre). */
  ax: number;
  ay: number;
  bx: number;
  by: number;
  /** A pin's limits on B's angle less A's, in radians; `lo` > `hi` for none. */
  lo: number;
  hi: number;
  /** A hold's spring: hertz, damping ratio, and the most force it pulls with. */
  hz: number;
  damp: number;
  force: number;
  /**
   * A hold's spring towards upright: hertz (0 for none), and its most torque. On a pin, `torque`
   * is the friction in its pivot: it resists turning with up to that much.
   */
  up: number;
  torque: number;
  /** A hold's most force pulling B down (+y), so a holder can't lift itself off the ground by its hold. */
  down: number;
  /** A rope's length. */
  len: number;
  // The solver's own, rebuilt every substep.
  r1x: number;
  r1y: number;
  r2x: number;
  r2y: number;
  m11: number;
  m12: number;
  m22: number;
  bxv: number;
  byv: number;
  gamma: number;
  ma: number;
  ba: number;
  ga: number;
  ux: number;
  uy: number;
  ta: number;
  ih: number;
  mi: number;
  mti: number;
  md: number;
  /** Accumulated impulses: the point's, the angle spring's or rope's, and the two limits'. */
  px: number;
  py: number;
  pa: number;
  pl: number;
  pu: number;
}

export function newJoint(): Joint {
  return {
    k: 0,
    a: -1,
    b: -1,
    ax: 0,
    ay: 0,
    bx: 0,
    by: 0,
    lo: 1,
    hi: -1,
    hz: 0,
    damp: 1,
    force: 1e12,
    up: 0,
    torque: 0,
    down: 1e12,
    len: 0,
    r1x: 0,
    r1y: 0,
    r2x: 0,
    r2y: 0,
    m11: 0,
    m12: 0,
    m22: 0,
    bxv: 0,
    byv: 0,
    gamma: 0,
    ma: 0,
    ba: 0,
    ga: 0,
    ux: 0,
    uy: 0,
    ta: 0,
    ih: 0,
    mi: 0,
    mti: 0,
    md: 0,
    px: 0,
    py: 0,
    pa: 0,
    pl: 0,
    pu: 0,
  };
}

/** Sets a joint to its defaults (for reuse from a pool). */
export function resetJoint(j: Joint, k: number, a: number, b: number): Joint {
  j.k = k;
  j.a = a;
  j.b = b;
  j.ax = j.ay = j.bx = j.by = 0;
  j.lo = 1;
  j.hi = -1;
  j.hz = 0;
  j.damp = 1;
  j.force = 1e12;
  j.up = 0;
  j.torque = 0;
  j.down = 1e12;
  j.len = 0;
  return j;
}

// ---------------------------------------------------------------------------------------------
// Contacts.

/** One point where two bodies touch, as the last substep of a step found and solved it. */
export interface Contact {
  /** The two bodies; the normal points from `a` to `b`. */
  a: number;
  b: number;
  nx: number;
  ny: number;
  /** The point, on `a`'s surface. */
  px: number;
  py: number;
  /** How far apart (negative: overlapping). Up to `MARGIN` apart counts. */
  sep: number;
  /** The normal impulse of the last substep (divide by the substep's length for a force). */
  pn: number;
  /** The speed they were closing at before the substep was solved (negative: closing). */
  vn: number;
  // The solver's own.
  pt: number;
  pb: number;
  key: number;
  r1x: number;
  r1y: number;
  r2x: number;
  r2y: number;
  mn: number;
  mt: number;
  bias: number;
  vbias: number;
  mu: number;
  tv: number;
}

function newContact(): Contact {
  return {
    a: 0,
    b: 0,
    nx: 0,
    ny: 0,
    px: 0,
    py: 0,
    sep: 0,
    pn: 0,
    vn: 0,
    pt: 0,
    pb: 0,
    key: 0,
    r1x: 0,
    r1y: 0,
    r2x: 0,
    r2y: 0,
    mn: 0,
    mt: 0,
    bias: 0,
    vbias: 0,
    mu: 0,
    tv: 0,
  };
}

/** Last step's impulses, kept by body pair and feature (or by joint). */
interface Warm {
  n: number;
  t: number;
  /** The step it was last used on. */
  at: number;
}

// ---------------------------------------------------------------------------------------------
// The space.

/** Contacts count from this far apart, so resting bodies stay in touch and fast ones stop at a surface. */
export const MARGIN = 1;
/** Overlap left alone, so resting contacts don't flicker. */
const SLOP = 0.4;
/** The share of an overlap pushed out per substep. */
const BETA = 0.25;
/** A joint's share of its error put right per substep. */
const JBETA = 0.2;
/** Bounce only above this closing speed, so resting things don't buzz. */
const BOUNCE_SPEED = 160;
/** A normal this close to vertical makes a contact a floor (or a ceiling). */
export const FLOOR_NY = 0.7;
/** Spin slows by this share a second, so tipped boxes settle. */
const SPIN_DAMP = 1.5;

export interface Space {
  /** Every body, by index. The caller fills it each step (the same objects, the same order). */
  bodies: Body[];
  /** Bodies from this index on never move (the level's solids): their bounds are worked out once. */
  fixedFrom: number;
  /** 1 for a body left out of everything this step (a character waiting to come back). */
  off: Uint8Array;
  /** Pairs of bodies that don't collide, flat: `[i, j, i, j, ...]`, the first `nIgnore` pairs. */
  ignore: number[];
  nIgnore: number;
  /** The joints, the first `nJoints` of them. */
  joints: Joint[];
  nJoints: number;
  gravity: number;
  substeps: number;
  iterations: number;
  /** No body goes faster than this (so it can't pass through a solid in one substep). */
  maxSpeed: number;
  /**
   * A body with `grip` set is a character: on a floor it grips with that friction and drives
   * towards its `run` speed, and against a wall or ceiling it has none. Floors are preferred over
   * walls by this much when a contact could be either, so it doesn't catch on seams or small steps.
   */
  upBias: number;
  /** After a step: the contacts of its last substep, the first `nContacts`. */
  contacts: Contact[];
  nContacts: number;
  /** After a step: for each body, the hardest it hit something during the step, and where. */
  hitV: Float64Array;
  hitX: Float64Array;
  hitY: Float64Array;
  /** The solver's memory. Optional: clear it and the next step starts from nothing. */
  warm: Map<number, Warm>;
  jwarm: Map<number, Warm>;
  stamp: number;
  // Scratch, by body.
  cs: Float64Array;
  sn: Float64Array;
  x0: Float64Array;
  y0: Float64Array;
  x1: Float64Array;
  y1: Float64Array;
  pvx: Float64Array;
  pvy: Float64Array;
  pw: Float64Array;
  /** How many bodies the fixed bounds were worked out for (−1: not yet). */
  fixedFor: number;
}

export function newSpace(gravity: number): Space {
  return {
    bodies: [],
    fixedFrom: 0,
    off: new Uint8Array(0),
    ignore: [],
    nIgnore: 0,
    joints: [],
    nJoints: 0,
    gravity,
    substeps: 2,
    iterations: 8,
    maxSpeed: 1400,
    upBias: 3,
    contacts: [],
    nContacts: 0,
    hitV: new Float64Array(0),
    hitX: new Float64Array(0),
    hitY: new Float64Array(0),
    warm: new Map(),
    jwarm: new Map(),
    stamp: 0,
    cs: new Float64Array(0),
    sn: new Float64Array(0),
    x0: new Float64Array(0),
    y0: new Float64Array(0),
    x1: new Float64Array(0),
    y1: new Float64Array(0),
    pvx: new Float64Array(0),
    pvy: new Float64Array(0),
    pw: new Float64Array(0),
    fixedFor: -1,
  };
}

/** Sets the bodies (and sizes the scratch for them); the ones from `fixedFrom` on never move. */
export function setBodies(s: Space, bodies: Body[], fixedFrom: number): void {
  s.bodies = bodies;
  s.fixedFrom = fixedFrom;
  const n = bodies.length;
  if (s.cs.length !== n) {
    s.off = new Uint8Array(n);
    s.hitV = new Float64Array(n);
    s.hitX = new Float64Array(n);
    s.hitY = new Float64Array(n);
    s.cs = new Float64Array(n);
    s.sn = new Float64Array(n);
    s.x0 = new Float64Array(n);
    s.y0 = new Float64Array(n);
    s.x1 = new Float64Array(n);
    s.y1 = new Float64Array(n);
    s.pvx = new Float64Array(n);
    s.pvy = new Float64Array(n);
    s.pw = new Float64Array(n);
    s.fixedFor = -1;
  }
}

/** Says bodies `i` and `j` don't collide this step. */
export function ignorePair(s: Space, i: number, j: number): void {
  const k = s.nIgnore * 2;
  s.ignore[k] = i;
  s.ignore[k + 1] = j;
  s.nIgnore++;
}

/** A joint from the space's pool, set to its defaults and added for this step. */
export function addJoint(s: Space, k: number, a: number, b: number): Joint {
  if (s.nJoints === s.joints.length) s.joints.push(newJoint());
  return resetJoint(s.joints[s.nJoints++], k, a, b);
}

/** Forgets the solver's memory (as a world unpacked from a frame has none). */
export function forget(s: Space): void {
  s.warm.clear();
  s.jwarm.clear();
}

/** One over the moment of inertia of a box of this mass and half sizes. */
export function boxInvInertia(mass: number, hw: number, hh: number): number {
  return 3 / (mass * (hw * hw + hh * hh));
}

// ---------------------------------------------------------------------------------------------
// A step.

/** Advances the space by `dt` seconds, in `substeps`. Clears the joints and ignored pairs after. */
export function stepSpace(s: Space, dt: number): void {
  const n = s.bodies.length;
  const h = dt / s.substeps;
  s.stamp++;
  s.hitV.fill(0);
  for (let i = 0; i < n; i++) {
    s.pvx[i] = s.pvy[i] = s.pw[i] = 0;
  }
  if (s.fixedFor !== n) {
    for (let i = s.fixedFrom; i < n; i++) pose(s, i);
    s.fixedFor = n;
  }
  for (let sub = 0; sub < s.substeps; sub++) {
    forces(s, h);
    for (let i = 0; i < s.fixedFrom; i++) if (!s.off[i]) pose(s, i);
    findContacts(s, h);
    for (let j = 0; j < s.nJoints; j++) prepJoint(s, s.joints[j], h);
    for (let it = 0; it < s.iterations; it++) {
      for (let j = 0; j < s.nJoints; j++) solveJoint(s, s.joints[j]);
      for (let c = 0; c < s.nContacts; c++) solveContact(s, s.contacts[c]);
    }
    remember(s);
    move(s, h);
  }
  // Forget what wasn't touched this step.
  for (const [k, w] of s.warm) if (w.at !== s.stamp) s.warm.delete(k);
  for (const [k, w] of s.jwarm) if (w.at !== s.stamp) s.jwarm.delete(k);
  s.nJoints = 0;
  s.nIgnore = 0;
}

/** Gravity and the speed limit, for every free body. */
function forces(s: Space, h: number): void {
  const g = s.gravity * h;
  const max = s.maxSpeed;
  const spin = 1 / (1 + h * SPIN_DAMP);
  for (let i = 0; i < s.fixedFrom; i++) {
    const b = s.bodies[i];
    if (s.off[i] || b.im === 0) continue;
    b.vy += g;
    const v2 = b.vx * b.vx + b.vy * b.vy;
    if (v2 > max * max) {
      const k = max / Math.sqrt(v2);
      b.vx *= k;
      b.vy *= k;
    }
    b.w *= spin;
  }
}

/** A body's cosine, sine and bounds (grown by the margin). */
function pose(s: Space, i: number): void {
  const b = s.bodies[i];
  const c = b.a === 0 ? 1 : dcos(b.a);
  const sn = b.a === 0 ? 0 : dsin(b.a);
  s.cs[i] = c;
  s.sn[i] = sn;
  const ex = Math.abs(c) * b.hw + Math.abs(sn) * b.hh + MARGIN;
  const ey = Math.abs(sn) * b.hw + Math.abs(c) * b.hh + MARGIN;
  s.x0[i] = b.x - ex;
  s.x1[i] = b.x + ex;
  s.y0[i] = b.y - ey;
  s.y1[i] = b.y + ey;
}

function ignored(s: Space, i: number, j: number): boolean {
  const ig = s.ignore;
  for (let k = 0, e = s.nIgnore * 2; k < e; k += 2) {
    if ((ig[k] === i && ig[k + 1] === j) || (ig[k] === j && ig[k + 1] === i)) return true;
  }
  return false;
}

function findContacts(s: Space, h: number): void {
  s.nContacts = 0;
  const n = s.bodies.length;
  const F = s.fixedFrom;
  for (let i = 0; i < F; i++) {
    if (s.off[i]) continue;
    const bi = s.bodies[i];
    const ax0 = s.x0[i];
    const ax1 = s.x1[i];
    const ay0 = s.y0[i];
    const ay1 = s.y1[i];
    for (let j = i + 1; j < n; j++) {
      if (s.off[j]) continue;
      if (ax1 < s.x0[j] || ax0 > s.x1[j] || ay1 < s.y0[j] || ay0 > s.y1[j]) continue;
      const bj = s.bodies[j];
      if (bi.im === 0 && bj.im === 0) continue;
      if (s.nIgnore > 0 && ignored(s, i, j)) continue;
      collide(s, i, j, h);
    }
  }
}

// Box against box: separating axes, then the incident edge clipped against the reference face's
// sides (Box2D-Lite's method). Features are edge numbers packed into one number, so a contact
// that persists keeps its key and its warm start.
const inc = new Float64Array(6);
const cl1 = new Float64Array(6);
const cl2 = new Float64Array(6);

/** A feature's four edge numbers (0 to 4 each) in one number: in1 + 5·out1 + 25·in2 + 125·out2. */
function fpack(in1: number, out1: number, in2: number, out2: number): number {
  return in1 + 5 * out1 + 25 * in2 + 125 * out2;
}

function clip(vIn: Float64Array, vOut: Float64Array, nx: number, ny: number, offset: number, edge: number): number {
  let num = 0;
  const d0 = nx * vIn[0] + ny * vIn[1] - offset;
  const d1 = nx * vIn[3] + ny * vIn[4] - offset;
  if (d0 <= 0) {
    vOut[0] = vIn[0];
    vOut[1] = vIn[1];
    vOut[2] = vIn[2];
    num = 1;
  }
  if (d1 <= 0) {
    const o = num * 3;
    vOut[o] = vIn[3];
    vOut[o + 1] = vIn[4];
    vOut[o + 2] = vIn[5];
    num++;
  }
  if (d0 * d1 < 0 && num < 2) {
    const t = d0 / (d0 - d1);
    const o = num * 3;
    vOut[o] = vIn[0] + t * (vIn[3] - vIn[0]);
    vOut[o + 1] = vIn[1] + t * (vIn[4] - vIn[1]);
    if (d0 > 0) {
      const f = vIn[2];
      const out1 = Math.floor(f / 5) % 5;
      const out2 = Math.floor(f / 125);
      vOut[o + 2] = fpack(edge, out1, 0, out2);
    } else {
      const f = vIn[5];
      const in1 = f % 5;
      const in2 = Math.floor(f / 25) % 5;
      vOut[o + 2] = fpack(in1, edge, in2, 0);
    }
    num++;
  }
  return num;
}

/** The edge of box (h, pos, rot) most facing against `n`, into `inc`. */
function incidentEdge(hw: number, hh: number, px: number, py: number, c: number, sn: number, nx: number, ny: number): void {
  // The normal in the box's frame, reversed.
  const lx = -(c * nx + sn * ny);
  const ly = -(-sn * nx + c * ny);
  let ax: number, ay: number, bx: number, by: number, f0: number, f1: number;
  if (Math.abs(lx) > Math.abs(ly)) {
    if (lx > 0) {
      ax = hw;
      ay = -hh;
      f0 = fpack(0, 0, 3, 4);
      bx = hw;
      by = hh;
      f1 = fpack(0, 0, 4, 1);
    } else {
      ax = -hw;
      ay = hh;
      f0 = fpack(0, 0, 1, 2);
      bx = -hw;
      by = -hh;
      f1 = fpack(0, 0, 2, 3);
    }
  } else if (ly > 0) {
    ax = hw;
    ay = hh;
    f0 = fpack(0, 0, 4, 1);
    bx = -hw;
    by = hh;
    f1 = fpack(0, 0, 1, 2);
  } else {
    ax = -hw;
    ay = -hh;
    f0 = fpack(0, 0, 2, 3);
    bx = hw;
    by = -hh;
    f1 = fpack(0, 0, 3, 4);
  }
  inc[0] = px + c * ax - sn * ay;
  inc[1] = py + sn * ax + c * ay;
  inc[2] = f0;
  inc[3] = px + c * bx - sn * by;
  inc[4] = py + sn * bx + c * by;
  inc[5] = f1;
}

function collide(s: Space, ia: number, ib: number, h: number): void {
  const A = s.bodies[ia];
  const B = s.bodies[ib];
  const cA = s.cs[ia];
  const sA = s.sn[ia];
  const cB = s.cs[ib];
  const sB = s.sn[ib];
  const dpx = B.x - A.x;
  const dpy = B.y - A.y;
  // The offset in each box's frame, and B's turn relative to A's.
  const dAx = cA * dpx + sA * dpy;
  const dAy = -sA * dpx + cA * dpy;
  const dBx = cB * dpx + sB * dpy;
  const dBy = -sB * dpx + cB * dpy;
  const cd = Math.abs(cA * cB + sA * sB);
  const sd = Math.abs(cA * sB - sA * cB);
  const faceAx = Math.abs(dAx) - A.hw - (cd * B.hw + sd * B.hh);
  const faceAy = Math.abs(dAy) - A.hh - (sd * B.hw + cd * B.hh);
  if (faceAx > MARGIN || faceAy > MARGIN) return;
  const faceBx = Math.abs(dBx) - (cd * A.hw + sd * A.hh) - B.hw;
  const faceBy = Math.abs(dBy) - (sd * A.hw + cd * A.hh) - B.hh;
  if (faceBx > MARGIN || faceBy > MARGIN) return;

  // The best axis. A character prefers floors: a contact that could be a floor or a wall is a
  // floor unless the wall is clearly the better fit, so it runs over seams and small steps.
  const up = A.grip !== undefined || B.grip !== undefined ? s.upBias : 0;
  let nx = dAx > 0 ? cA : -cA;
  let ny = dAx > 0 ? sA : -sA;
  let axis = 0;
  let best = faceAx + (Math.abs(ny) > FLOOR_NY ? up : 0);
  {
    const tx = dAy > 0 ? -sA : sA;
    const ty = dAy > 0 ? cA : -cA;
    const score = faceAy + (Math.abs(ty) > FLOOR_NY ? up : 0);
    if (score > best + 0.05) {
      axis = 1;
      best = score;
      nx = tx;
      ny = ty;
    }
  }
  {
    const tx = dBx > 0 ? cB : -cB;
    const ty = dBx > 0 ? sB : -sB;
    const score = faceBx + (Math.abs(ty) > FLOOR_NY ? up : 0);
    if (score > best + 0.05) {
      axis = 2;
      best = score;
      nx = tx;
      ny = ty;
    }
  }
  {
    const tx = dBy > 0 ? -sB : sB;
    const ty = dBy > 0 ? cB : -cB;
    const score = faceBy + (Math.abs(ty) > FLOOR_NY ? up : 0);
    if (score > best + 0.05) {
      axis = 3;
      best = score;
      nx = tx;
      ny = ty;
    }
  }

  // The reference face and its sides.
  let fnx: number, fny: number, front: number, snx: number, sny: number, negSide: number, posSide: number;
  let negEdge: number, posEdge: number;
  if (axis === 0) {
    fnx = nx;
    fny = ny;
    front = A.x * fnx + A.y * fny + A.hw;
    snx = -sA;
    sny = cA;
    const side = A.x * snx + A.y * sny;
    negSide = -side + A.hh;
    posSide = side + A.hh;
    negEdge = 3;
    posEdge = 1;
    incidentEdge(B.hw, B.hh, B.x, B.y, cB, sB, fnx, fny);
  } else if (axis === 1) {
    fnx = nx;
    fny = ny;
    front = A.x * fnx + A.y * fny + A.hh;
    snx = cA;
    sny = sA;
    const side = A.x * snx + A.y * sny;
    negSide = -side + A.hw;
    posSide = side + A.hw;
    negEdge = 2;
    posEdge = 4;
    incidentEdge(B.hw, B.hh, B.x, B.y, cB, sB, fnx, fny);
  } else if (axis === 2) {
    fnx = -nx;
    fny = -ny;
    front = B.x * fnx + B.y * fny + B.hw;
    snx = -sB;
    sny = cB;
    const side = B.x * snx + B.y * sny;
    negSide = -side + B.hh;
    posSide = side + B.hh;
    negEdge = 3;
    posEdge = 1;
    incidentEdge(A.hw, A.hh, A.x, A.y, cA, sA, fnx, fny);
  } else {
    fnx = -nx;
    fny = -ny;
    front = B.x * fnx + B.y * fny + B.hh;
    snx = cB;
    sny = sB;
    const side = B.x * snx + B.y * sny;
    negSide = -side + B.hw;
    posSide = side + B.hw;
    negEdge = 2;
    posEdge = 4;
    incidentEdge(A.hw, A.hh, A.x, A.y, cA, sA, fnx, fny);
  }
  if (clip(inc, cl1, -snx, -sny, negSide, negEdge) < 2) return;
  if (clip(cl1, cl2, snx, sny, posSide, posEdge) < 2) return;

  for (let p = 0; p < 2; p++) {
    const vx = cl2[p * 3];
    const vy = cl2[p * 3 + 1];
    const d = fnx * vx + fny * vy - front;
    if (d > MARGIN) continue;
    let f = cl2[p * 3 + 2];
    if (axis >= 2) {
      const in1 = f % 5;
      const out1 = Math.floor(f / 5) % 5;
      const in2 = Math.floor(f / 25) % 5;
      const out2 = Math.floor(f / 125);
      f = fpack(in2, out2, in1, out1);
    }
    if (s.nContacts === s.contacts.length) s.contacts.push(newContact());
    const c = s.contacts[s.nContacts++];
    c.a = ia;
    c.b = ib;
    c.nx = nx;
    c.ny = ny;
    c.sep = d;
    // The point on the reference face. For a B face that's B's surface: move it to A's.
    c.px = vx - d * fnx;
    c.py = vy - d * fny;
    if (axis >= 2) {
      c.px = vx;
      c.py = vy;
    }
    c.key = (ia * 1024 + ib) * 1024 + f;
    prepContact(s, c, h);
  }
}

function prepContact(s: Space, c: Contact, h: number): void {
  const A = s.bodies[c.a];
  const B = s.bodies[c.b];
  const nx = c.nx;
  const ny = c.ny;
  const tx = ny;
  const ty = -nx;
  const r1x = c.px - A.x;
  const r1y = c.py - A.y;
  const r2x = c.px - B.x;
  const r2y = c.py - B.y;
  c.r1x = r1x;
  c.r1y = r1y;
  c.r2x = r2x;
  c.r2y = r2y;
  const rn1 = r1x * nx + r1y * ny;
  const rn2 = r2x * nx + r2y * ny;
  const kn = A.im + B.im + A.ii * (r1x * r1x + r1y * r1y - rn1 * rn1) + B.ii * (r2x * r2x + r2y * r2y - rn2 * rn2);
  c.mn = 1 / kn;
  const rt1 = r1x * tx + r1y * ty;
  const rt2 = r2x * tx + r2y * ty;
  const kt = A.im + B.im + A.ii * (r1x * r1x + r1y * r1y - rt1 * rt1) + B.ii * (r2x * r2x + r2y * r2y - rt2 * rt2);
  c.mt = 1 / kt;

  const dvx = B.vx - B.w * r2y - A.vx + A.w * r1y;
  const dvy = B.vy + B.w * r2x - A.vy - A.w * r1x;
  const vn = dvx * nx + dvy * ny;
  c.vn = vn;
  if (vn < -s.hitV[c.a] || vn < -s.hitV[c.b]) {
    // Remember the hardest hit each body took, for the sounds.
    if (-vn > s.hitV[c.a]) {
      s.hitV[c.a] = -vn;
      s.hitX[c.a] = c.px;
      s.hitY[c.a] = c.py;
    }
    if (-vn > s.hitV[c.b]) {
      s.hitV[c.b] = -vn;
      s.hitX[c.b] = c.px;
      s.hitY[c.b] = c.py;
    }
  }
  const re = Math.max(A.re, B.re);
  if (c.sep > 0) c.vbias = -c.sep / h;
  else c.vbias = vn < -BOUNCE_SPEED ? -re * vn : 0;
  c.bias = c.sep < -SLOP ? (BETA * (-c.sep - SLOP)) / h : 0;

  // Friction, and characters' feet.
  let mu = Math.sqrt(A.fr * B.fr);
  let tv = 0;
  const bOnTop = ny < -FLOOR_NY;
  const aOnTop = ny > FLOOR_NY;
  const floor = bOnTop || aOnTop;
  if (bOnTop && B.grip !== undefined) {
    mu = B.grip;
    tv = (B.run ?? 0) * (tx < 0 ? -1 : 1);
  } else if (aOnTop && A.grip !== undefined) {
    mu = A.grip;
    tv = -(A.run ?? 0) * (tx < 0 ? -1 : 1);
  } else if (!floor && (A.grip !== undefined || B.grip !== undefined)) {
    mu = 0;
  }
  c.mu = mu;
  c.tv = tv;
  c.pb = 0;

  const w = s.warm.get(c.key);
  if (w) {
    c.pn = w.n;
    c.pt = Math.max(-mu * w.n, Math.min(mu * w.n, w.t));
    const px = c.pn * nx + c.pt * tx;
    const py = c.pn * ny + c.pt * ty;
    A.vx -= A.im * px;
    A.vy -= A.im * py;
    A.w -= A.ii * (r1x * py - r1y * px);
    B.vx += B.im * px;
    B.vy += B.im * py;
    B.w += B.ii * (r2x * py - r2y * px);
  } else {
    c.pn = 0;
    c.pt = 0;
  }
}

function solveContact(s: Space, c: Contact): void {
  const A = s.bodies[c.a];
  const B = s.bodies[c.b];
  const nx = c.nx;
  const ny = c.ny;
  const tx = ny;
  const ty = -nx;
  const r1x = c.r1x;
  const r1y = c.r1y;
  const r2x = c.r2x;
  const r2y = c.r2y;

  // The normal.
  let dvx = B.vx - B.w * r2y - A.vx + A.w * r1y;
  let dvy = B.vy + B.w * r2x - A.vy - A.w * r1x;
  const vn = dvx * nx + dvy * ny;
  let dp = c.mn * (c.vbias - vn);
  const pn0 = c.pn;
  c.pn = Math.max(pn0 + dp, 0);
  dp = c.pn - pn0;
  let px = dp * nx;
  let py = dp * ny;
  A.vx -= A.im * px;
  A.vy -= A.im * py;
  A.w -= A.ii * (r1x * py - r1y * px);
  B.vx += B.im * px;
  B.vy += B.im * py;
  B.w += B.ii * (r2x * py - r2y * px);

  // The overlap, on the speeds that are thrown away after.
  if (c.bias > 0 || c.pb > 0) {
    const ia = c.a;
    const ib = c.b;
    const pvx = s.pvx[ib] - s.pw[ib] * r2y - s.pvx[ia] + s.pw[ia] * r1y;
    const pvy = s.pvy[ib] + s.pw[ib] * r2x - s.pvy[ia] - s.pw[ia] * r1x;
    const pvn = pvx * nx + pvy * ny;
    let db = c.mn * (c.bias - pvn);
    const pb0 = c.pb;
    c.pb = Math.max(pb0 + db, 0);
    db = c.pb - pb0;
    const bx = db * nx;
    const by = db * ny;
    s.pvx[ia] -= A.im * bx;
    s.pvy[ia] -= A.im * by;
    s.pw[ia] -= A.ii * (r1x * by - r1y * bx);
    s.pvx[ib] += B.im * bx;
    s.pvy[ib] += B.im * by;
    s.pw[ib] += B.ii * (r2x * by - r2y * bx);
  }

  // Friction (towards a character's running speed, on its feet).
  if (c.mu > 0) {
    dvx = B.vx - B.w * r2y - A.vx + A.w * r1y;
    dvy = B.vy + B.w * r2x - A.vy - A.w * r1x;
    const vt = dvx * tx + dvy * ty;
    let dt = c.mt * (c.tv - vt);
    const max = c.mu * c.pn;
    const pt0 = c.pt;
    c.pt = Math.max(-max, Math.min(max, pt0 + dt));
    dt = c.pt - pt0;
    px = dt * tx;
    py = dt * ty;
    A.vx -= A.im * px;
    A.vy -= A.im * py;
    A.w -= A.ii * (r1x * py - r1y * px);
    B.vx += B.im * px;
    B.vy += B.im * py;
    B.w += B.ii * (r2x * py - r2y * px);
  }
}

/** Keeps this substep's impulses for the next. */
function remember(s: Space): void {
  for (let i = 0; i < s.nContacts; i++) {
    const c = s.contacts[i];
    const w = s.warm.get(c.key);
    if (w) {
      w.n = c.pn;
      w.t = c.pt;
      w.at = s.stamp;
    } else s.warm.set(c.key, { n: c.pn, t: c.pt, at: s.stamp });
  }
  for (let i = 0; i < s.nJoints; i++) {
    const j = s.joints[i];
    if (j.k <= 0) continue;
    const key = jointKey(j);
    const w = s.jwarm.get(key);
    // A pin's and a hold's point impulse, and a rope's (in px).
    if (w) {
      w.n = j.px;
      w.t = j.py;
      w.at = s.stamp;
    } else s.jwarm.set(key, { n: j.px, t: j.py, at: s.stamp });
  }
}

function jointKey(j: Joint): number {
  return ((j.a + 1) * 1024 + j.b) * 4 + j.k;
}

/** Moves every body that isn't fixed by its speed and its overlap-fixing speed. */
function move(s: Space, h: number): void {
  for (let i = 0; i < s.fixedFrom; i++) {
    if (s.off[i]) continue;
    const b = s.bodies[i];
    b.x += (b.vx + s.pvx[i]) * h;
    b.y += (b.vy + s.pvy[i]) * h;
    if (b.ii !== 0) b.a += (b.w + s.pw[i]) * h;
    s.pvx[i] = s.pvy[i] = s.pw[i] = 0;
  }
}

// ---------------------------------------------------------------------------------------------
// Joints, solved.

/** The world position of a joint's anchor on A (`r` is its offset from A's centre). */
function anchors(s: Space, j: Joint): boolean {
  const B = s.bodies[j.b];
  if (j.b < 0 || s.off[j.b] || B.im === 0) return false;
  if (j.a >= 0) {
    if (s.off[j.a]) return false;
    const c = s.cs[j.a];
    const sn = s.sn[j.a];
    j.r1x = c * j.ax - sn * j.ay;
    j.r1y = sn * j.ax + c * j.ay;
  } else {
    j.r1x = 0;
    j.r1y = 0;
  }
  const c = s.cs[j.b];
  const sn = s.sn[j.b];
  j.r2x = c * j.bx - sn * j.by;
  j.r2y = sn * j.bx + c * j.by;
  return true;
}

const NOBODY: Body = { x: 0, y: 0, a: 0, vx: 0, vy: 0, w: 0, hw: 0, hh: 0, im: 0, ii: 0, fr: 0, re: 0 };

function prepJoint(s: Space, j: Joint, h: number): void {
  if (!anchors(s, j)) {
    j.k = -Math.abs(j.k);
    return;
  }
  const A = j.a >= 0 ? s.bodies[j.a] : NOBODY;
  const B = s.bodies[j.b];
  const p1x = j.a >= 0 ? A.x + j.r1x : j.ax;
  const p1y = j.a >= 0 ? A.y + j.r1y : j.ay;
  const p2x = B.x + j.r2x;
  const p2y = B.y + j.r2y;
  const w = s.jwarm.get(jointKey(j));
  j.pa = 0;
  j.pl = 0;
  j.pu = 0;
  j.ih = 1 / h;
  j.mi = j.force * h;
  j.mti = j.torque * h;
  j.md = j.down * h;
  if (j.k === J_PIN || j.k === J_HOLD) {
    const r1x = j.r1x;
    const r1y = j.r1y;
    const r2x = j.r2x;
    const r2y = j.r2y;
    let gamma = 0;
    let beta = JBETA / h;
    if (j.k === J_HOLD) {
      const m = 1 / B.im;
      const omega = 2 * 3.141592653589793 * j.hz;
      const k = m * omega * omega;
      const d = 2 * m * j.damp * omega;
      gamma = h * (d + h * k);
      gamma = gamma > 0 ? 1 / gamma : 0;
      beta = h * k * gamma;
    }
    j.gamma = gamma;
    const k11 = A.im + B.im + A.ii * r1y * r1y + B.ii * r2y * r2y + gamma;
    const k12 = -A.ii * r1x * r1y - B.ii * r2x * r2y;
    const k22 = A.im + B.im + A.ii * r1x * r1x + B.ii * r2x * r2x + gamma;
    const det = k11 * k22 - k12 * k12;
    const id = det !== 0 ? 1 / det : 0;
    j.m11 = k22 * id;
    j.m12 = -k12 * id;
    j.m22 = k11 * id;
    j.bxv = (p2x - p1x) * beta;
    j.byv = (p2y - p1y) * beta;
    if (w) {
      j.px = w.n;
      j.py = w.t;
    } else j.px = j.py = 0;
    if (j.k === J_HOLD) clampHold(j);
    applyPoint(A, B, j, j.px, j.py);
    // A pin's limits, or a hold's spring to upright.
    const ii = A.ii + B.ii;
    if (j.k === J_PIN && ii > 0 && (j.lo <= j.hi || j.torque > 0)) {
      j.ma = 1 / ii;
      j.ta = B.a - A.a;
    } else if (j.k === J_HOLD && j.up > 0 && B.ii > 0) {
      const I = 1 / B.ii;
      const omega = 2 * 3.141592653589793 * j.up;
      const k = I * omega * omega;
      const d = 2 * I * omega;
      let ga = h * (d + h * k);
      ga = ga > 0 ? 1 / ga : 0;
      const quarter = 1.5707963267948966;
      const err = B.a - quarter * Math.round(B.a / quarter);
      j.ga = ga;
      j.ma = 1 / (ii + ga);
      j.ba = err * h * k * ga;
    } else j.ma = 0;
  } else if (j.k === J_ROPE) {
    let dx = p2x - p1x;
    let dy = p2y - p1y;
    const len = Math.sqrt(dx * dx + dy * dy);
    if (len < 1e-6) {
      dx = 0;
      dy = 1;
    } else {
      dx /= len;
      dy /= len;
    }
    j.ux = dx;
    j.uy = dy;
    const c = len - j.len;
    const cr1 = j.r1x * dy - j.r1y * dx;
    const cr2 = j.r2x * dy - j.r2y * dx;
    const k = A.im + B.im + A.ii * cr1 * cr1 + B.ii * cr2 * cr2;
    j.ma = k > 0 ? 1 / k : 0;
    // Pulled tight: close the overstretch gently. Slack: let it close, but not overshoot.
    j.ba = c > 0 ? -(JBETA * c) / h : -c / h;
    j.px = w && c > -2 ? Math.min(0, w.n) : 0;
    j.py = 0;
    applyPoint(A, B, j, j.px * dx, j.px * dy);
  }
}

function applyPoint(A: Body, B: Body, j: Joint, px: number, py: number): void {
  A.vx -= A.im * px;
  A.vy -= A.im * py;
  A.w -= A.ii * (j.r1x * py - j.r1y * px);
  B.vx += B.im * px;
  B.vy += B.im * py;
  B.w += B.ii * (j.r2x * py - j.r2y * px);
}

function solveJoint(s: Space, j: Joint): void {
  if (j.k <= 0) return;
  const A = j.a >= 0 ? s.bodies[j.a] : NOBODY;
  const B = s.bodies[j.b];
  if (j.k === J_ROPE) {
    const dvx = B.vx - B.w * j.r2y - A.vx + A.w * j.r1y;
    const dvy = B.vy + B.w * j.r2x - A.vy - A.w * j.r1x;
    const cdot = dvx * j.ux + dvy * j.uy;
    let d = j.ma * (j.ba - cdot);
    const p0 = j.px;
    j.px = Math.min(0, p0 + d);
    d = j.px - p0;
    applyPoint(A, B, j, d * j.ux, d * j.uy);
    return;
  }
  // The angle first: a pin's limits, or a hold's spring.
  if (j.ma > 0) {
    const wrel = B.w - A.w;
    if (j.k === J_PIN) {
      // Friction in the pivot: it resists turning up to its torque, so a balanced seesaw stays
      // where it is instead of toppling off the top of its pivot.
      if (j.mti > 0) {
        let d = -j.ma * (B.w - A.w);
        const p0 = j.pa;
        j.pa = Math.max(-j.mti, Math.min(j.mti, p0 + d));
        d = j.pa - p0;
        A.w -= A.ii * d;
        B.w += B.ii * d;
      }
      if (j.lo > j.hi) return solvePoint(j, A, B);
      // Each limit lets the angle approach it, but not pass it, and pushes back past it.
      const lo = j.lo - j.ta;
      const hi = j.hi - j.ta;
      const cl = lo < 0 ? lo * j.ih : lo * JBETA * j.ih;
      const cu = hi > 0 ? hi * j.ih : hi * JBETA * j.ih;
      let d = j.ma * (cl - (B.w - A.w));
      let p0 = j.pl;
      j.pl = Math.max(0, p0 + d);
      d = j.pl - p0;
      A.w -= A.ii * d;
      B.w += B.ii * d;
      const wrel2 = B.w - A.w;
      d = j.ma * (cu - wrel2);
      p0 = j.pu;
      j.pu = Math.min(0, p0 + d);
      d = j.pu - p0;
      A.w -= A.ii * d;
      B.w += B.ii * d;
    } else {
      let d = -j.ma * (wrel + j.ba + j.ga * j.pa);
      const p0 = j.pa;
      const max = j.mti;
      j.pa = Math.max(-max, Math.min(max, p0 + d));
      d = j.pa - p0;
      A.w -= A.ii * d;
      B.w += B.ii * d;
    }
  }
  solvePoint(j, A, B);
}

/** A hold pulls no harder than its force, and pulls B down no harder than its `down`. */
function clampHold(j: Joint): void {
  const max = j.mi;
  const len = Math.sqrt(j.px * j.px + j.py * j.py);
  if (len > max) {
    j.px *= max / len;
    j.py *= max / len;
  }
  if (j.py > j.md) j.py = j.md;
}

function solvePoint(j: Joint, A: Body, B: Body): void {
  const dvx = B.vx - B.w * j.r2y - A.vx + A.w * j.r1y;
  const dvy = B.vy + B.w * j.r2x - A.vy - A.w * j.r1x;
  let ix = -(dvx + j.bxv + j.gamma * j.px);
  let iy = -(dvy + j.byv + j.gamma * j.py);
  const px = j.m11 * ix + j.m12 * iy;
  const py = j.m12 * ix + j.m22 * iy;
  const ox = j.px;
  const oy = j.py;
  j.px += px;
  j.py += py;
  if (j.k === J_HOLD) clampHold(j);
  ix = j.px - ox;
  iy = j.py - oy;
  applyPoint(A, B, j, ix, iy);
}
