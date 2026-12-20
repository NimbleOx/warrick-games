import { dcos, dsin } from "@warrick/kit/shared/dmath";
import {
  BALL_RADIUS,
  COUNTDOWN_TICKS,
  CUP_RADIUS,
  MAX_BALLS,
  PENALTY_STROKES,
  SUB_DT,
  SUBSTEPS,
  TEE_PAD,
  secs,
} from "./constants";
import { cellAt, onGreen, poseOf, ZONE_BOOST, ZONE_SAND, ZONE_WATER, pointInShape, type Hole, type Pose } from "./hole";

/**
 * Tee Off's simulation: every ball on one hole, the movers, hazards, strokes and limits. Plain data
 * in and out: no randomness, no clock but the tick, and only + − × ÷, sqrt, abs, min, max, floor,
 * round and sign (with the kit's dmath for trig), so the room, a browser and a CPU golfer stepping
 * copies of a world agree.
 *
 * Units: x right, y down, angles in radians from +x towards +y, speeds in units/s, accelerations in
 * units/s², z (height of the ball's bottom above the felt) in units. Timers are in ticks.
 */

// ---------------------------------------------------------------------------------------------
// Tuning. Every number that decides how a ball rolls. Hole designers: see CLAUDE.md for what they
// add up to (how far a putt goes, what clears a jump).

export const TUNE = {
  /** Launch speed at full power; power p gives p × this (linear, so roll distance goes about as p²). */
  puttSpeed: 1250,
  /** The least power a putt is played with. */
  minPower: 0.04,
  /** No ball moves faster: 1400 / 240 substeps ≈ 5.8 units a substep, under a ball's radius. */
  maxSpeed: 1400,

  // Rolling.
  /** Felt: a constant deceleration plus drag in proportion to speed (per second). */
  rollDecel: 150,
  rollDrag: 0.4,
  /** Sand: the same, several times over. */
  sandDecel: 700,
  sandDrag: 1.6,
  /** Below this a ball stops dead, if what it's on can hold it (slope push ≤ its deceleration). */
  stopSpeed: 6,

  // Bouncing.
  /** Rails and blocks: the share of speed into them that comes back, and of speed along them kept. */
  railBounce: 0.75,
  railScrape: 0.95,
  /** Bumpers: bounce, and the least speed a ball leaves one at. */
  bumperBounce: 0.9,
  bumperKick: 420,
  /** Movers: bounce, relative to the mover's own surface speed. */
  moverBounce: 0.6,
  /** Ball on ball (equal masses). */
  ballBounce: 0.9,
  /** Resting balls that overlap are eased apart by at most this much a substep. */
  easeApart: 0.5,

  // The cup (its radius is CUP_RADIUS).
  /** A ball whose centre is over the cup drops if it's slower than this at the middle … */
  cupTop: 360,
  /** … falling to this at the rim (in a straight line between). Faster: it lips out. */
  cupEdge: 120,
  /** Over the cup and not dropping, it's pulled towards the middle this hard. */
  cupPull: 900,

  // Hazards.
  /** A ball that splashed or went out waits this long, hidden, before it's put back. */
  waitTicks: secs(0.7),
  /** Tunnels: a centre this close to the mouth goes in; it's inside this long; it comes out at
   * its entry speed times `tunnelKeep`, but never slower than `tunnelMin`. */
  tunnelMouth: 18,
  tunnelTicks: secs(0.6),
  tunnelKeep: 0.85,
  tunnelMin: 260,

  // Ramps.
  /** On a ramp a ball is pushed back downhill this hard (so a slow one rolls back). */
  rampSlope: 450,
  /** Leaving the far edge at least this fast along the ramp's direction, the ball flies. */
  jumpMin: 380,
  /** It takes off with this share of its speed along the ramp as vertical speed, from `rampTop` up. */
  jumpLift: 0.42,
  rampTop: 10,
  gravity: 1800,
  /** Landing keeps this share of the ball's speed. */
  landKeep: 0.75,

  // Events.
  /** Hits slower than this make no event (no click for a ball resting against a rail). */
  hitEventSpeed: 40,
};

// ---------------------------------------------------------------------------------------------
// States and reasons.

/** Resting on the tee pad: a ghost, nothing hits it. */
export const ST_TEE = 0;
/** At rest in play. */
export const ST_REST = 1;
export const ST_ROLL = 2;
export const ST_AIR = 3;
/** Inside a tunnel (hidden; `t` ticks until it comes out). */
export const ST_TUNNEL = 4;
/** Splashed or out of bounds: hidden, `t` ticks until it's put back at its spot. */
export const ST_WAIT = 5;
export const ST_HOLED = 6;
/** Its hole ended by a limit (see `why`). */
export const ST_OUT = 7;

/** Why a ball's hole ended. */
export const FIN_NONE = 0;
export const FIN_HOLED = 1;
export const FIN_STROKES = 2;
export const FIN_TIME = 3;
export const FIN_AWAY = 4;

/** Surfaces a ball is on (`Ball.on` bits), so entering one makes an event once. */
const ON_SAND = 1;
const ON_BOOST = 2;

// ---------------------------------------------------------------------------------------------
// Events: small tuples, kind first. Speeds are rounded to whole units/s, positions to whole units.

/** `[EV_PUTT, slot, power]` (power as played, after clamping). */
export const EV_PUTT = 1;
/** A rail. `[EV_WALL, slot, speed]` (speed into it). */
export const EV_WALL = 2;
/** A block. `[EV_BLOCK, slot, speed]` */
export const EV_BLOCK = 3;
/** A mover. `[EV_MOVER, slot, mover, speed]` */
export const EV_MOVER = 4;
/** A bumper. `[EV_BUMPER, slot, post, speed]` (post: its index in `hole.posts`). */
export const EV_BUMPER = 5;
/** Two balls. `[EV_BALL, a, b, speed]` */
export const EV_BALL = 6;
/** Rolled onto sand. `[EV_SAND, slot]` */
export const EV_SAND = 7;
/** `[EV_SPLASH, slot, x, y, cost]` (cost 1: a stroke added). */
export const EV_SPLASH = 8;
/** Came down or rolled off the green. `[EV_OOB, slot, x, y, cost]` */
export const EV_OOB = 9;
/** Rolled onto a boost pad. `[EV_BOOST, slot, zone]` */
export const EV_BOOST = 10;
/** `[EV_TUNNEL_IN, slot, tunnel]` */
export const EV_TUNNEL_IN = 11;
/** `[EV_TUNNEL_OUT, slot, tunnel]` */
export const EV_TUNNEL_OUT = 12;
/** Took off. `[EV_JUMP, slot, speed]` */
export const EV_JUMP = 13;
/** `[EV_LAND, slot, x, y]` */
export const EV_LAND = 14;
/** Rolled over the cup and out again. `[EV_LIP, slot]` */
export const EV_LIP = 15;
/** `[EV_HOLED, slot, strokes]` */
export const EV_HOLED = 16;
/** Its hole ended by a limit. `[EV_OUT, slot, why]` (FIN_*) */
export const EV_OUT = 17;
/** Put back after a splash or going out. `[EV_BACK, slot, x, y]` */
export const EV_BACK = 18;
/** Came to rest. `[EV_REST, slot, x, y]` */
export const EV_REST = 19;

export type SimEvent = number[];

// ---------------------------------------------------------------------------------------------
// The world.

export interface Ball {
  slot: number;
  x: number;
  y: number;
  /** Height of the ball's bottom (0 on the ground). */
  z: number;
  vx: number;
  vy: number;
  vz: number;
  /** ST_*. */
  state: number;
  strokes: number;
  /** Where it last lay at rest before it started moving: where it goes back to. */
  sx: number;
  sy: number;
  /** 1 while it's rolling from its own putt (a splash then costs a stroke). */
  own: number;
  /** Ticks left in a tunnel or waiting to be put back. */
  t: number;
  /** The tunnel it's in (−1: none). */
  tunnel: number;
  /** The tick its hole ended (−1: not yet), and why (FIN_*). */
  done: number;
  why: number;
  /** 1 while it's over the cup without dropping (leaving makes a lip-out). */
  lip: number;
  /** Surfaces it's on (bits). */
  on: number;
}

export interface World {
  hole: Hole;
  /** Steps taken. */
  tick: number;
  /** Putting opens at `go` (after the countdown) and closes at `end` (the time limit). */
  go: number;
  end: number;
  /** Balls in play knock each other. */
  bump: boolean;
  /** By slot (MAX_BALLS long); null is an empty slot. */
  balls: (Ball | null)[];
  /**
   * What happened since they were last cleared. The sim only adds to them: the room clears them
   * after each frame, and anyone stepping a copy clears them as it likes.
   */
  events: SimEvent[];
  /** False: no events are recorded (a CPU's trial putts). */
  record: boolean;
}

export interface WorldOptions {
  bump?: boolean;
  record?: boolean;
}

export function newBall(slot: number, x: number, y: number): Ball {
  return {
    slot,
    x,
    y,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    state: ST_TEE,
    strokes: 0,
    sx: x,
    sy: y,
    own: 0,
    t: 0,
    tunnel: -1,
    done: -1,
    why: FIN_NONE,
    lip: 0,
    on: 0,
  };
}

/** A hole about to start: every slot's ball on the tee, the countdown running. */
export function newWorld(hole: Hole, slots: readonly number[], opts: WorldOptions = {}): World {
  const w: World = {
    hole,
    tick: 0,
    go: COUNTDOWN_TICKS,
    end: COUNTDOWN_TICKS + hole.timeTicks,
    bump: opts.bump ?? true,
    balls: Array<Ball | null>(MAX_BALLS).fill(null),
    events: [],
    record: opts.record ?? true,
  };
  for (const s of slots) addBall(w, s);
  return w;
}

/** A ball for `slot`, on the tee with no strokes (replacing any it had). */
export function addBall(w: World, slot: number): Ball {
  const b = newBall(slot, w.hole.tee.x, w.hole.tee.y);
  w.balls[slot] = b;
  return b;
}

export function removeBall(w: World, slot: number): void {
  w.balls[slot] = null;
}

export const isDone = (b: Ball): boolean => b.state === ST_HOLED || b.state === ST_OUT;
export const isMoving = (b: Ball): boolean =>
  b.state === ST_ROLL || b.state === ST_AIR || b.state === ST_TUNNEL || b.state === ST_WAIT;
export const speedOf = (b: Ball): number => Math.sqrt(b.vx * b.vx + b.vy * b.vy);
export const onTeePad = (hole: Hole, x: number, y: number): boolean =>
  (x - hole.tee.x) * (x - hole.tee.x) + (y - hole.tee.y) * (y - hole.tee.y) <= TEE_PAD * TEE_PAD;

/** Every ball's hole has ended (true with no balls). */
export function isOver(w: World): boolean {
  for (const b of w.balls) if (b && !isDone(b)) return false;
  return true;
}

/** Any ball rolling, flying, in a tunnel or waiting to be put back. */
export function anyMoving(w: World): boolean {
  for (const b of w.balls) if (b && isMoving(b)) return true;
  return false;
}

export const ticksLeft = (w: World): number => Math.max(0, w.end - w.tick);

/** A ball's score for the hole: its strokes if holed, else the stroke limit plus the penalty. */
export function holeScore(w: World, b: Ball): number {
  return b.state === ST_HOLED ? b.strokes : w.hole.strokeLimit + PENALTY_STROKES;
}

/** Ticks from `go` to holing out (at most the time limit); the whole limit if it didn't. */
export function timeUsed(w: World, b: Ball): number {
  const limit = w.end - w.go;
  return b.state === ST_HOLED ? Math.max(0, Math.min(limit, b.done - w.go)) : limit;
}

/** Why `slot` can't putt now, as a sentence for the HUD; null if it can. */
export function puttProblem(w: World, slot: number): string | null {
  const b = w.balls[slot];
  if (!b) return "You're watching this hole";
  if (b.state === ST_HOLED) return "You've holed out";
  if (b.state === ST_OUT) {
    if (b.why === FIN_STROKES) return "You're out of strokes";
    if (b.why === FIN_TIME) return "Time's up";
    return "Your hole has ended";
  }
  if (w.tick < w.go) return "The hole opens in a moment";
  if (w.tick >= w.end) return "Time's up";
  if (b.state === ST_WAIT) return "Your ball is being put back";
  if (b.state !== ST_REST && b.state !== ST_TEE) return "Your ball is still moving";
  if (b.strokes >= w.hole.strokeLimit) return "You're out of strokes";
  return null;
}

export const canPutt = (w: World, slot: number): boolean => puttProblem(w, slot) === null;

/** Putt `slot`'s ball at `angle` with `power` (clamped to [minPower, 1]). False if it can't. */
export function putt(w: World, slot: number, angle: number, power: number): boolean {
  if (!Number.isFinite(angle) || !Number.isFinite(power) || !canPutt(w, slot)) return false;
  const b = w.balls[slot]!;
  const p = Math.max(TUNE.minPower, Math.min(1, power));
  const v = p * TUNE.puttSpeed;
  b.vx = dcos(angle) * v;
  b.vy = dsin(angle) * v;
  b.sx = b.x;
  b.sy = b.y;
  b.strokes++;
  b.state = ST_ROLL;
  b.own = 1;
  b.lip = 0;
  if (w.record) w.events.push([EV_PUTT, slot, p]);
  return true;
}

/** End `slot`'s hole now (the room's away rule): it takes the penalty score. */
export function retire(w: World, slot: number, why: number = FIN_AWAY): void {
  const b = w.balls[slot];
  if (b && !isDone(b)) finish(w, b, why);
}

function finish(w: World, b: Ball, why: number): void {
  b.state = why === FIN_HOLED ? ST_HOLED : ST_OUT;
  b.done = w.tick;
  b.why = why;
  b.vx = 0;
  b.vy = 0;
  b.vz = 0;
  b.z = 0;
  b.lip = 0;
  b.on = 0;
  if (why === FIN_HOLED) {
    b.x = w.hole.cup.x;
    b.y = w.hole.cup.y;
  }
  if (w.record) w.events.push(why === FIN_HOLED ? [EV_HOLED, b.slot, b.strokes] : [EV_OUT, b.slot, why]);
}

// ---------------------------------------------------------------------------------------------
// Copies.

export function copyBall(src: Ball, dst: Ball): Ball {
  dst.slot = src.slot;
  dst.x = src.x;
  dst.y = src.y;
  dst.z = src.z;
  dst.vx = src.vx;
  dst.vy = src.vy;
  dst.vz = src.vz;
  dst.state = src.state;
  dst.strokes = src.strokes;
  dst.sx = src.sx;
  dst.sy = src.sy;
  dst.own = src.own;
  dst.t = src.t;
  dst.tunnel = src.tunnel;
  dst.done = src.done;
  dst.why = src.why;
  dst.lip = src.lip;
  dst.on = src.on;
  return dst;
}

/** A deep copy (sharing the hole), with no events. */
export function cloneWorld(w: World): World {
  return copyWorld(w, {
    hole: w.hole,
    tick: 0,
    go: 0,
    end: 0,
    bump: true,
    balls: Array<Ball | null>(MAX_BALLS).fill(null),
    events: [],
    record: w.record,
  });
}

/**
 * Copy `src` into `dst`, reusing `dst`'s balls (no allocation once both have the same slots
 * filled): for a CPU's many trial putts. `dst`'s events are cleared; its `record` is kept.
 */
export function copyWorld(src: World, dst: World): World {
  dst.hole = src.hole;
  dst.tick = src.tick;
  dst.go = src.go;
  dst.end = src.end;
  dst.bump = src.bump;
  dst.events.length = 0;
  for (let s = 0; s < MAX_BALLS; s++) {
    const b = src.balls[s];
    if (!b) dst.balls[s] = null;
    else dst.balls[s] = copyBall(b, dst.balls[s] ?? newBall(s, 0, 0));
  }
  return dst;
}

// ---------------------------------------------------------------------------------------------
// Stepping.

/** The movers' poses this substep, and their arms' unit directions (scratch, reused). */
const poses: Pose[] = [];
const armDirs: number[][] = [];

function placeMovers(hole: Hole, tick: number): void {
  const ms = hole.movers;
  for (let i = 0; i < ms.length; i++) {
    if (!poses[i]) {
      poses[i] = { x: 0, y: 0, a: 0, vx: 0, vy: 0, w: 0 };
      armDirs[i] = [];
    }
    const m = ms[i];
    const p = poseOf(m, tick, poses[i]);
    const c = dcos(p.a);
    const s = dsin(p.a);
    const d = armDirs[i];
    for (let k = 0; k < m.arms; k++) {
      d[k * 2] = c * m.armCos[k] - s * m.armSin[k];
      d[k * 2 + 1] = s * m.armCos[k] + c * m.armSin[k];
    }
  }
}

/** One tick: every ball moves `SUBSTEPS` times, then timers and limits. Adds to `world.events`. */
export function stepWorld(w: World): void {
  const hole = w.hole;
  const from = w.tick;
  w.tick++;
  for (let s = 1; s <= SUBSTEPS; s++) {
    if (hole.movers.length) placeMovers(hole, from + s / SUBSTEPS);
    for (let i = 0; i < MAX_BALLS; i++) {
      const b = w.balls[i];
      if (!b) continue;
      if (b.state === ST_ROLL) rollStep(w, b);
      else if (b.state === ST_AIR) airStep(w, b);
      else if (b.state === ST_REST) restStep(w, b);
    }
    if (w.bump) ballsMeet(w);
  }
  for (let i = 0; i < MAX_BALLS; i++) {
    const b = w.balls[i];
    if (!b) continue;
    if (b.state === ST_WAIT && --b.t <= 0) putBack(w, b);
    else if (b.state === ST_TUNNEL && --b.t <= 0) leaveTunnel(w, b);
    if (w.tick >= w.end && (b.state === ST_REST || b.state === ST_TEE || b.state === ST_WAIT)) finish(w, b, FIN_TIME);
  }
}

// Scratch for what a ball is on, filled by `surface` (no allocation in the step).
let sAx = 0;
let sAy = 0;
let sSand = false;
let sBoost = -1;
let sRamp = -1;

/** What's under (x, y): the push from slopes, boosts and ramps, and whether it's sand. */
function surface(hole: Hole, x: number, y: number): void {
  sAx = 0;
  sAy = 0;
  sSand = false;
  sBoost = -1;
  sRamp = -1;
  const zs = hole.zones;
  for (let i = 0; i < zs.length; i++) {
    const z = zs[i];
    if (z.kind === ZONE_WATER || !pointInShape(z.shape, x, y)) continue;
    if (z.kind === ZONE_SAND) sSand = true;
    else {
      sAx += z.ux * z.strength;
      sAy += z.uy * z.strength;
      if (z.kind === ZONE_BOOST && sBoost < 0) sBoost = i;
    }
  }
  const rs = hole.ramps;
  for (let i = 0; i < rs.length; i++) {
    const r = rs[i];
    const dx = x - r.cx;
    const dy = y - r.cy;
    const along = dx * r.ux + dy * r.uy;
    const across = dy * r.ux - dx * r.uy;
    if (along >= -r.hl && along <= r.hl && across >= -r.hw && across <= r.hw) {
      sRamp = i;
      sAx -= r.ux * TUNE.rampSlope;
      sAy -= r.uy * TUNE.rampSlope;
      break;
    }
  }
}

function capSpeed(b: Ball): void {
  const v2 = b.vx * b.vx + b.vy * b.vy;
  if (v2 > TUNE.maxSpeed * TUNE.maxSpeed) {
    const k = TUNE.maxSpeed / Math.sqrt(v2);
    b.vx *= k;
    b.vy *= k;
  }
}

function rollStep(w: World, b: Ball): void {
  const hole = w.hole;
  const dt = SUB_DT;
  surface(hole, b.x, b.y);
  const sand = sSand;
  const ramp = sRamp;
  const pushX = sAx;
  const pushY = sAy;

  // Surface events.
  const on = (sand ? ON_SAND : 0) | (sBoost >= 0 ? ON_BOOST : 0);
  if (w.record) {
    if (sand && !(b.on & ON_SAND)) w.events.push([EV_SAND, b.slot]);
    if (sBoost >= 0 && !(b.on & ON_BOOST)) w.events.push([EV_BOOST, b.slot, sBoost]);
  }
  b.on = on;

  // Pushes, then friction (which never turns a ball round).
  b.vx += pushX * dt;
  b.vy += pushY * dt;
  const decel = sand ? TUNE.sandDecel : TUNE.rollDecel;
  const drag = sand ? TUNE.sandDrag : TUNE.rollDrag;
  let v = Math.sqrt(b.vx * b.vx + b.vy * b.vy);
  const loss = (decel + drag * v) * dt;
  if (loss >= v) {
    b.vx = 0;
    b.vy = 0;
  } else {
    const k = (v - loss) / v;
    b.vx *= k;
    b.vy *= k;
  }
  capSpeed(b);

  b.x += b.vx * dt;
  b.y += b.vy * dt;
  collide(w, b);
  if (!Number.isFinite(b.x + b.y + b.vx + b.vy)) return lose(w, b, false);

  // Off the end of a ramp, fast enough along it: up it goes.
  if (ramp >= 0) {
    const r = hole.ramps[ramp];
    const dx = b.x - r.cx;
    const dy = b.y - r.cy;
    const along = dx * r.ux + dy * r.uy;
    const across = dy * r.ux - dx * r.uy;
    const vAlong = b.vx * r.ux + b.vy * r.uy;
    if (along > r.hl && across >= -r.hw && across <= r.hw && vAlong >= TUNE.jumpMin) {
      b.state = ST_AIR;
      b.z = TUNE.rampTop;
      b.vz = vAlong * TUNE.jumpLift;
      b.lip = 0;
      b.on = 0;
      if (w.record) w.events.push([EV_JUMP, b.slot, Math.round(vAlong)]);
      return;
    }
  }

  if (ground(w, b)) return;

  // Stopping: slow enough, and what it's on can hold it.
  v = Math.sqrt(b.vx * b.vx + b.vy * b.vy);
  if (v < TUNE.stopSpeed && pushX * pushX + pushY * pushY <= decel * decel) settle(w, b);
}

/**
 * What the ground does to a ball that's on it: water, out of bounds, a tunnel, the cup. True if
 * it left play (for now or for good).
 */
function ground(w: World, b: Ball): boolean {
  const hole = w.hole;
  const zs = hole.zones;
  for (let i = 0; i < zs.length; i++) {
    if (zs[i].kind === ZONE_WATER && pointInShape(zs[i].shape, b.x, b.y)) {
      lose(w, b, true);
      return true;
    }
  }
  if (!onGreen(hole, b.x, b.y)) {
    lose(w, b, false);
    return true;
  }
  const ts = hole.tunnels;
  for (let i = 0; i < ts.length; i++) {
    const dx = b.x - ts[i].ix;
    const dy = b.y - ts[i].iy;
    if (dx * dx + dy * dy < TUNE.tunnelMouth * TUNE.tunnelMouth) {
      b.state = ST_TUNNEL;
      b.tunnel = i;
      b.t = TUNE.tunnelTicks;
      b.x = ts[i].ix;
      b.y = ts[i].iy;
      b.lip = 0;
      b.on = 0;
      if (w.record) w.events.push([EV_TUNNEL_IN, b.slot, i]);
      return true;
    }
  }
  // The cup: slow balls drop from the rim, faster ones need to be nearer the middle.
  const dx = b.x - hole.cup.x;
  const dy = b.y - hole.cup.y;
  const d2 = dx * dx + dy * dy;
  if (d2 < CUP_RADIUS * CUP_RADIUS) {
    const d = Math.sqrt(d2);
    const v = Math.sqrt(b.vx * b.vx + b.vy * b.vy);
    if (v <= TUNE.cupEdge + (TUNE.cupTop - TUNE.cupEdge) * (1 - d / CUP_RADIUS)) {
      finish(w, b, FIN_HOLED);
      return true;
    }
    b.lip = 1;
    if (d > 1e-6) {
      b.vx -= (dx / d) * TUNE.cupPull * SUB_DT;
      b.vy -= (dy / d) * TUNE.cupPull * SUB_DT;
    }
  } else if (b.lip) {
    b.lip = 0;
    if (w.record) w.events.push([EV_LIP, b.slot]);
  }
  return false;
}

/** Splashed (`water`) or out of bounds: a stroke if it was rolling from its own putt, then a wait. */
function lose(w: World, b: Ball, water: boolean): void {
  const cost = b.own;
  b.strokes += cost;
  if (!Number.isFinite(b.x) || !Number.isFinite(b.y)) {
    b.x = b.sx;
    b.y = b.sy;
  }
  if (w.record) w.events.push([water ? EV_SPLASH : EV_OOB, b.slot, Math.round(b.x), Math.round(b.y), cost]);
  b.state = ST_WAIT;
  b.t = TUNE.waitTicks;
  b.vx = 0;
  b.vy = 0;
  b.vz = 0;
  b.z = 0;
  b.own = 0;
  b.lip = 0;
  b.on = 0;
}

function putBack(w: World, b: Ball): void {
  b.x = b.sx;
  b.y = b.sy;
  if (w.record) w.events.push([EV_BACK, b.slot, Math.round(b.x), Math.round(b.y)]);
  settle(w, b, false);
  // A spot that can no longer hold it (it never should): let it roll.
  if (b.state === ST_REST) {
    surface(w.hole, b.x, b.y);
    const hold = sSand ? TUNE.sandDecel : TUNE.rollDecel;
    if (sAx * sAx + sAy * sAy > hold * hold) wake(b);
  }
}

function leaveTunnel(w: World, b: Ball): void {
  const t = w.hole.tunnels[b.tunnel];
  const v = Math.max(TUNE.tunnelMin, Math.min(TUNE.maxSpeed, speedOf(b) * TUNE.tunnelKeep));
  b.x = t.ox;
  b.y = t.oy;
  b.vx = t.ux * v;
  b.vy = t.uy * v;
  b.state = ST_ROLL;
  if (w.record) w.events.push([EV_TUNNEL_OUT, b.slot, b.tunnel]);
  b.tunnel = -1;
}

/** Comes to rest: on the tee pad it's a ghost again. Out if it has no strokes left. */
function settle(w: World, b: Ball, event = true): void {
  b.vx = 0;
  b.vy = 0;
  b.vz = 0;
  b.z = 0;
  b.own = 0;
  b.lip = 0;
  b.on = 0;
  b.state = onTeePad(w.hole, b.x, b.y) ? ST_TEE : ST_REST;
  if (event && w.record) w.events.push([EV_REST, b.slot, Math.round(b.x), Math.round(b.y)]);
  if (b.strokes >= w.hole.strokeLimit) finish(w, b, FIN_STROKES);
}

function airStep(w: World, b: Ball): void {
  const dt = SUB_DT;
  b.vz -= TUNE.gravity * dt;
  b.x += b.vx * dt;
  b.y += b.vy * dt;
  b.z += b.vz * dt;
  if (b.z > 0) {
    collide(w, b);
    if (!Number.isFinite(b.x + b.y + b.vx + b.vy)) lose(w, b, false);
    return;
  }
  b.z = 0;
  b.vz = 0;
  b.vx *= TUNE.landKeep;
  b.vy *= TUNE.landKeep;
  b.state = ST_ROLL;
  if (w.record) w.events.push([EV_LAND, b.slot, Math.round(b.x), Math.round(b.y)]);
  collide(w, b);
  ground(w, b);
}

/** A resting ball only moves if a mover reaches it. */
function restStep(w: World, b: Ball): void {
  if (w.hole.movers.length) hitMovers(w, b);
}

// ---------------------------------------------------------------------------------------------
// Collisions.

function collide(w: World, b: Ball): void {
  if (w.hole.movers.length) hitMovers(w, b);
  hitSegs(w, b);
  hitPosts(w, b);
  capSpeed(b);
}

/** Bounce off a surface with outward normal (nx, ny) moving at (ux, uy): reflect the part into it. */
function bounce(b: Ball, nx: number, ny: number, ux: number, uy: number, e: number, scrape: number): number {
  const rx = b.vx - ux;
  const ry = b.vy - uy;
  const vn = rx * nx + ry * ny;
  if (vn >= 0) return 0;
  const tx = rx - vn * nx;
  const ty = ry - vn * ny;
  b.vx = ux + tx * scrape - e * vn * nx;
  b.vy = uy + ty * scrape - e * vn * ny;
  return -vn;
}

function hitSegs(w: World, b: Ball): void {
  const hole = w.hole;
  const list = cellAt(hole.grid, b.x, b.y);
  const segs = hole.segs;
  for (let i = 0; i < list.length; i++) {
    const s = segs[list[i]];
    if (b.z > s.h) continue;
    let u = s.len2 > 0 ? ((b.x - s.ax) * s.dx + (b.y - s.ay) * s.dy) / s.len2 : 0;
    u = u < 0 ? 0 : u > 1 ? 1 : u;
    const dx = b.x - (s.ax + u * s.dx);
    const dy = b.y - (s.ay + u * s.dy);
    const R = BALL_RADIUS + s.hw;
    const d2 = dx * dx + dy * dy;
    if (d2 >= R * R) continue;
    let nx = s.nx;
    let ny = s.ny;
    let d = 0;
    if (d2 > 1e-12) {
      d = Math.sqrt(d2);
      nx = dx / d;
      ny = dy / d;
    }
    b.x += nx * (R - d);
    b.y += ny * (R - d);
    const hit = bounce(b, nx, ny, 0, 0, TUNE.railBounce, TUNE.railScrape);
    if (hit > TUNE.hitEventSpeed && w.record) {
      w.events.push([s.h === Infinity && s.hw === 0 ? EV_BLOCK : EV_WALL, b.slot, Math.round(hit)]);
    }
  }
}

function hitPosts(w: World, b: Ball): void {
  const ps = w.hole.posts;
  for (let i = 0; i < ps.length; i++) {
    const p = ps[i];
    const dx = b.x - p.x;
    const dy = b.y - p.y;
    const R = BALL_RADIUS + p.r;
    const d2 = dx * dx + dy * dy;
    if (d2 >= R * R) continue;
    let nx = 1;
    let ny = 0;
    let d = 0;
    if (d2 > 1e-12) {
      d = Math.sqrt(d2);
      nx = dx / d;
      ny = dy / d;
    }
    b.x += nx * (R - d);
    b.y += ny * (R - d);
    if (p.bumper) {
      const hit = bounce(b, nx, ny, 0, 0, TUNE.bumperBounce, 1);
      // A bumper sends it away at no less than its kick.
      const out = b.vx * nx + b.vy * ny;
      if (out < TUNE.bumperKick) {
        b.vx += (TUNE.bumperKick - out) * nx;
        b.vy += (TUNE.bumperKick - out) * ny;
      }
      if (w.record) w.events.push([EV_BUMPER, b.slot, i, Math.round(hit)]);
    } else {
      const hit = bounce(b, nx, ny, 0, 0, TUNE.railBounce, TUNE.railScrape);
      if (hit > TUNE.hitEventSpeed && w.record) w.events.push([EV_BLOCK, b.slot, Math.round(hit)]);
    }
  }
}

/** Movers are capsules moving with the tick: a ball is bounced relative to the surface's own velocity. */
function hitMovers(w: World, b: Ball): void {
  const ms = w.hole.movers;
  for (let i = 0; i < ms.length; i++) {
    const m = ms[i];
    const p = poses[i];
    const R = BALL_RADIUS + m.hw;
    const cx = b.x - p.x;
    const cy = b.y - p.y;
    const bound = m.reach + R;
    if (cx * cx + cy * cy >= bound * bound) continue;
    const dirs = armDirs[i];
    for (let k = 0; k < m.arms; k++) {
      const ux = dirs[k * 2];
      const uy = dirs[k * 2 + 1];
      let along = (b.x - p.x) * ux + (b.y - p.y) * uy;
      along = along < 0 ? 0 : along > m.reach ? m.reach : along;
      const qx = p.x + ux * along;
      const qy = p.y + uy * along;
      const dx = b.x - qx;
      const dy = b.y - qy;
      const d2 = dx * dx + dy * dy;
      if (d2 >= R * R) continue;
      let nx = -uy;
      let ny = ux;
      let d = 0;
      if (d2 > 1e-12) {
        d = Math.sqrt(d2);
        nx = dx / d;
        ny = dy / d;
      }
      if (b.state === ST_REST) wake(b);
      b.x += nx * (R - d);
      b.y += ny * (R - d);
      // The surface's velocity at the contact: the centre's, plus the turn's.
      const sx = p.vx - p.w * (qy - p.y);
      const sy = p.vy + p.w * (qx - p.x);
      const hit = bounce(b, nx, ny, sx, sy, TUNE.moverBounce, 1);
      if (hit > TUNE.hitEventSpeed && w.record) w.events.push([EV_MOVER, b.slot, i, Math.round(hit)]);
    }
  }
}

/** A resting ball that's hit starts rolling, not from its own putt. */
function wake(b: Ball): void {
  b.sx = b.x;
  b.sy = b.y;
  b.state = ST_ROLL;
  b.own = 0;
}

const inPlay = (b: Ball): boolean => b.state === ST_ROLL || b.state === ST_REST;

/** Ball on ball, between balls on the ground in play (never the tee pad's ghosts). */
function ballsMeet(w: World): void {
  const D = BALL_RADIUS * 2;
  for (let i = 0; i < MAX_BALLS; i++) {
    const a = w.balls[i];
    if (!a || !inPlay(a)) continue;
    for (let j = i + 1; j < MAX_BALLS; j++) {
      const b = w.balls[j];
      if (!b || !inPlay(b)) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d2 = dx * dx + dy * dy;
      if (d2 >= D * D) continue;
      let nx = 1;
      let ny = 0;
      let d = 0;
      if (d2 > 1e-12) {
        d = Math.sqrt(d2);
        nx = dx / d;
        ny = dy / d;
      }
      const over = D - d;
      if (a.state === ST_REST && b.state === ST_REST) {
        const m = Math.min(over / 2, TUNE.easeApart);
        a.x -= nx * m;
        a.y -= ny * m;
        b.x += nx * m;
        b.y += ny * m;
        continue;
      }
      const rvn = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
      if (rvn < 0) {
        if (a.state === ST_REST) wake(a);
        if (b.state === ST_REST) wake(b);
        const j2 = (-(1 + TUNE.ballBounce) / 2) * rvn;
        a.vx -= j2 * nx;
        a.vy -= j2 * ny;
        b.vx += j2 * nx;
        b.vy += j2 * ny;
        capSpeed(a);
        capSpeed(b);
        if (-rvn > TUNE.hitEventSpeed && w.record) w.events.push([EV_BALL, a.slot, b.slot, Math.round(-rvn)]);
        a.x -= (nx * over) / 2;
        a.y -= (ny * over) / 2;
        b.x += (nx * over) / 2;
        b.y += (ny * over) / 2;
      } else if (a.state === ST_REST) {
        // Parting already: only the rolling one gives way.
        b.x += nx * over;
        b.y += ny * over;
      } else if (b.state === ST_REST) {
        a.x -= nx * over;
        a.y -= ny * over;
      } else {
        a.x -= (nx * over) / 2;
        a.y -= (ny * over) / 2;
        b.x += (nx * over) / 2;
        b.y += (ny * over) / 2;
      }
    }
  }
}
