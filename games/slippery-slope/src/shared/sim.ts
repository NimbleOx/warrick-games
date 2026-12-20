import { dcos, dsin, datan2, wrapAngle } from "@warrick/kit/shared/dmath";
import { rngStep } from "@warrick/kit/shared/rng";
import { COUNTDOWN_TICKS, DT, FINISH_WINDOW_TICKS, MAX_SLEDS, RACE_CAP_TICKS, SETTLE_TICKS } from "./constants";
import {
  firstObstacle,
  GRID_LANE,
  gradeAt,
  iceAt,
  inPowder,
  locate,
  MAX_OBSTACLE_R,
  pointAt,
  type Course,
  type Located,
  type ObstacleKind,
} from "./courses";
import { AIR, BOOST, LAND, PADDLE, PUSH, TOW, TUNE, WIPE } from "./tune";

export { AIR, BOOST, LAND, PADDLE, PUSH, TOW, TUNE, WIPE };

/**
 * Slippery Slope's simulation: sleds racing down one course. Everything here is plain data, and a
 * step uses only the world, the inputs and the world's own seeded random numbers, so the same seed
 * and inputs give the same race. Trig comes from the kit's `dmath`, so a browser predicting its own
 * sled (`stepSled`) agrees with the room.
 *
 * Units: x right, y down, angles in radians from +x towards +y (so a positive turn is to the sled's
 * right). Heights and `z` are in the same units, up positive; `z` is the height above the slope
 * under the sled. Speeds are units a second; timers are in ticks (60 a second). The numbers are in
 * `tune.ts` (exported again here).
 */

// ---------------------------------------------------------------------------------------------
// Input.

/** Input bits. Steering is in bits 3–7: −8 (full left) to 8 (full right), as 5-bit two's complement. */
export const IN_TUCK = 1;
export const IN_BRAKE = 2;
export const IN_HOP = 4;
const STEER_SHIFT = 3;
const STEER_STEPS = 8;

/** Pack an input: steer from −1 (full left) to 1 (full right), rounded to eighths. */
export function packInput(steer: number, tuck: boolean, brake: boolean, hop: boolean): number {
  const s = Math.max(-STEER_STEPS, Math.min(STEER_STEPS, Math.round(steer * STEER_STEPS)));
  return (tuck ? IN_TUCK : 0) | (brake ? IN_BRAKE : 0) | (hop ? IN_HOP : 0) | ((s & 31) << STEER_SHIFT);
}

/** The steering in an input, from −1 (full left) to 1 (full right). */
export function steerOf(bits: number): number {
  const f = (bits >> STEER_SHIFT) & 31;
  return (f < 16 ? f : f - 32) / STEER_STEPS;
}

// ---------------------------------------------------------------------------------------------
// Events: what happened, for sounds, effects and the HUD. Each is a list of numbers, the kind
// first. Positions are rounded to whole units.

/** The countdown ended: sleds may move (every sled was pushed off). `[EV_GO]` */
export const EV_GO = 1;
/** The race ended. `[EV_END]` */
export const EV_END = 2;
/** Two sleds bumped. `[EV_BUMP, a, b, power, x, y]` (power: the closing speed). */
export const EV_BUMP = 3;
/** A sled hit a snow bank. `[EV_BANK, slot, power, x, y]` */
export const EV_BANK = 4;
/** A sled wiped out. `[EV_WIPEOUT, slot, cause, x, y]` (cause: `CAUSE_*`). */
export const EV_WIPEOUT = 5;
/** A sled left the ground. `[EV_TAKEOFF, slot, how, kicker]` (how: `TAKEOFF_*`; kicker: its index, −1 for a hop). */
export const EV_TAKEOFF = 6;
/** A sled landed. `[EV_LAND, slot, airTicks, how, burstTicks]` (how: `LAND_*`; burst: a straight landing's kick, 0 otherwise). */
export const EV_LAND = 7;
/** A sled rode through a speed gate. `[EV_GATE, slot, gate]` */
export const EV_GATE = 8;
/** A sled crossed the finish line. `[EV_FINISH, slot, place, raceTicks]` */
export const EV_FINISH = 9;

/** What a wipeout was on. */
export const CAUSE_TREE = 1;
export const CAUSE_ROCK = 2;
export const CAUSE_LOG = 3;
export const CAUSE_LANDING = 4;
export const CAUSE_NAMES = ["", "a tree", "a rock", "a log", "a sideways landing"] as const;
const CAUSE_OF: Record<ObstacleKind, number> = { tree: CAUSE_TREE, rock: CAUSE_ROCK, log: CAUSE_LOG };

/** How a sled left the ground. */
export const TAKEOFF_HOP = 0;
export const TAKEOFF_KICKER = 1;
/** How a sled landed: straight (after enough air: a burst), plain, sideways (a wipeout). */
export const LAND_STRAIGHT = 0;
export const LAND_PLAIN = 1;
export const LAND_SIDEWAYS = 2;

export type SimEvent = number[];

// ---------------------------------------------------------------------------------------------
// The world.

export interface Sled {
  slot: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Heading. */
  a: number;
  /** Spin from a wipeout (radians a second), on top of steering. */
  w: number;
  /** Height above the slope under it (0 on the ground), and its rate. */
  z: number;
  vz: number;
  /** Ticks left: can't wipe out (flashing); sliding; tumbling (no control); a speed burst. */
  safe: number;
  slip: number;
  spun: number;
  boost: number;
  /** Ticks since it left the ground (0 on it). */
  air: number;
  /** Last step's input, so a press of hop is told from a hold. */
  last: number;
  /** Where it is on the course: the segment, the distance along the run, the lateral offset (positive right). */
  seg: number;
  along: number;
  d: number;
  /** Race time (ticks) it finished at (0: still racing). */
  fin: number;
  /** The slipstream it's in: 0 (none) to 1 (full), set by the world each tick (`stepTow`). */
  tow: number;
  /** For the results: the fastest it has gone (units a second) and its wipeouts. */
  top: number;
  falls: number;
}

export interface World {
  course: Course;
  /** Steps taken. Sleds move from `go` on; nothing moves from `end` on. */
  tick: number;
  go: number;
  end: number;
  /** Race time carried over from before a recovery (ticks): race time is `base + tick − go`. */
  base: number;
  /** The world's random state (`rngStep`). */
  rng: number;
  /** By slot; null is an empty slot. */
  sleds: (Sled | null)[];
  /** Sleds finished so far. */
  finished: number;
  /** What happened since the room last cleared them (it does after each frame). */
  events: SimEvent[];
}

/** A random number in [0, 1) from the world's own state. */
export function rand(world: World): number {
  const r = rngStep(world.rng);
  world.rng = r.state;
  return r.value;
}

export function newSled(slot: number, x: number, y: number, a: number): Sled {
  return {
    slot,
    x,
    y,
    vx: 0,
    vy: 0,
    a,
    w: 0,
    z: 0,
    vz: 0,
    safe: 0,
    slip: 0,
    spun: 0,
    boost: 0,
    air: 0,
    last: 0,
    seg: 0,
    along: 0,
    d: 0,
    fin: 0,
    tow: 0,
    top: 0,
    falls: 0,
  };
}

const scratchLoc: Located = { seg: 0, t: 0, along: 0, d: 0, x: 0, y: 0 };
const racingBefore: boolean[] = Array<boolean>(MAX_SLEDS).fill(false);

/** Put a sled's course fields right for where it stands (a whole-run search). */
function settle(s: Sled, course: Course): void {
  const at = locate(course, s.x, s.y, -1, scratchLoc);
  s.seg = at.seg;
  s.along = at.along;
  s.d = at.d;
}

/**
 * A new race on `course` with sleds in `slots`, on the grid in an order dealt at random. They wait
 * `COUNTDOWN_TICKS`, then race. `base` is race time carried over (a recovery): the race's 4-minute
 * cap counts it.
 */
export function newWorld(course: Course, slots: number[], seed: number, base = 0): World {
  const world: World = {
    course,
    tick: 0,
    go: COUNTDOWN_TICKS,
    end: COUNTDOWN_TICKS + Math.max(1, RACE_CAP_TICKS - base),
    base,
    rng: seed >>> 0,
    sleds: Array<Sled | null>(MAX_SLEDS).fill(null),
    finished: 0,
    events: [],
  };
  const order = slots.slice();
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rand(world) * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  order.forEach((slot, g) => {
    const sp = course.grid[g % course.grid.length];
    const s = newSled(slot, sp.x, sp.y, sp.a);
    settle(s, course);
    world.sleds[slot] = s;
  });
  return world;
}

/** The lateral room between lanes, for `placeSled`. */
export const LANE_GAP = GRID_LANE;

/**
 * Stand a sled on the course at a distance along the run, in a lane (0 the centre line, ±1 either
 * side, `LANE_GAP` apart, kept on the piste), stopped on the ground and facing down the run, timers
 * and tow cleared. It keeps `fin`, `top` and `falls`: a recovery sets them itself. The sled is
 * made if the slot is empty.
 */
export function placeSled(world: World, slot: number, along: number, lane: number): Sled {
  const c = world.course;
  const reach = c.half - TUNE.radius;
  const d = Math.max(-reach, Math.min(reach, lane * LANE_GAP));
  const p = pointAt(c, along, d);
  const s = world.sleds[slot] ?? newSled(slot, p.x, p.y, p.a);
  s.x = p.x;
  s.y = p.y;
  s.a = p.a;
  s.vx = 0;
  s.vy = 0;
  s.w = 0;
  s.z = 0;
  s.vz = 0;
  s.safe = 0;
  s.slip = 0;
  s.spun = 0;
  s.boost = 0;
  s.air = 0;
  s.tow = 0;
  s.seg = p.seg;
  s.along = along;
  s.d = d;
  world.sleds[slot] = s;
  return s;
}

/** Take a sled out. */
export function removeSled(world: World, slot: number): void {
  world.sleds[slot] = null;
}

/** On the course and not finished: solid, can wipe out. */
export function isRacing(s: Sled | null): s is Sled {
  return !!s && s.fin === 0;
}

/** Off the ground: a hop or a kicker. */
export function isFlying(s: Sled): boolean {
  return s.z > 0 || s.vz > 0;
}

export function isOver(world: World): boolean {
  return world.tick >= world.end;
}

/** Race time now, in ticks: 0 through the countdown, then counting (with `base` carried over). */
export function raceTick(world: World): number {
  return world.base + Math.max(0, world.tick - world.go);
}

// ---------------------------------------------------------------------------------------------
// Geometry helpers, for the sim, the pilots and the screen.

export function dist(ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  return Math.sqrt(dx * dx + dy * dy);
}

/** How far the point is off the sled's nose: −π to π, positive to its right. */
export function angleTo(s: { x: number; y: number; a: number }, x: number, y: number): number {
  return wrapAngle(datan2(y - s.y, x - s.x) - s.a);
}

/** The sled's speed along its heading (negative sliding backwards). */
export function forwardSpeed(s: Sled): number {
  return s.vx * dcos(s.a) + s.vy * dsin(s.a);
}

export function speedOf(s: { vx: number; vy: number }): number {
  return Math.sqrt(s.vx * s.vx + s.vy * s.vy);
}

/** The sled's speed down the run (along the course's line where it is). */
export function downSpeed(s: Sled, course: Course): number {
  return s.vx * course.tx[s.seg] + s.vy * course.ty[s.seg];
}

/** How much the sled points down the run (1: straight down it, −1: back up it). For "Wrong way". */
export function facingCourse(s: Sled, course: Course): number {
  return dcos(s.a) * course.tx[s.seg] + dsin(s.a) * course.ty[s.seg];
}

/** How far down the race a sled is: its distance along the run. A finished sled's is beyond any racing one's, earlier finishers first. */
export function progress(s: Sled): number {
  if (s.fin > 0) return 1e9 - s.fin;
  return s.along;
}

/** Slots with a sled, best placed first (by progress; level on progress, the lower slot). */
export function standings(world: World): number[] {
  const slots: number[] = [];
  for (const s of world.sleds) if (s) slots.push(s.slot);
  return slots.sort((a, b) => progress(world.sleds[b]!) - progress(world.sleds[a]!) || a - b);
}

/** A sled's place, 1 first (0: no sled in that slot). */
export function placeOf(world: World, slot: number): number {
  return standings(world).indexOf(slot) + 1;
}

// ---------------------------------------------------------------------------------------------
// One sled.

/** Within this of a side bank (units), a sled is pressed against it. */
const BANK_TOUCH = 0.5;
/** A bank knock this hard makes an event. */
const BANK_EVENT_SPEED = 120;
/** A sled this high or lower passes through a speed gate (above it, it flies over). */
const GATE_HIGH = 80;
/** A kicker launches a sled going at least this fast down the run. */
const KICK_MIN_SPEED = 60;

/**
 * Keep a sled inside the banks (either side, behind the grid, at the end of the run-out), by where
 * `locate` last put it. Returns the impact's speed (0: none).
 */
function keepIn(s: Sled, c: Course): number {
  const R = TUNE.radius;
  let power = 0;
  const lim = c.wall - R;
  if (s.d > lim || s.d < -lim) {
    const side = s.d > 0 ? 1 : -1;
    // The outward normal is the segment's right-hand normal (−ty, tx) times the side.
    power = Math.max(power, bounce(s, -c.ty[s.seg] * side, c.tx[s.seg] * side, side * s.d - lim));
    s.d = side * lim;
  }
  if (s.z <= 0 && Math.abs(s.d) >= lim - BANK_TOUCH) bankTurn(s, c, s.d > 0 ? 1 : -1);
  if (s.along < R) {
    power = Math.max(power, bounce(s, -c.tx[0], -c.ty[0], R - s.along));
    s.along = R;
  } else if (s.along > c.total - R) {
    const i = c.n - 2;
    power = Math.max(power, bounce(s, c.tx[i], c.ty[i], s.along - (c.total - R)));
    s.along = c.total - R;
  }
  return power;
}

/**
 * Pressed against a side bank with its nose into it, a slow sled is turned along it, towards the
 * run's way (`TUNE.bankTurn`, fading to nothing by `TUNE.bankTurnTop`): otherwise a sled run
 * straight into the bank stays pinned there, the bank taking the speed into it and grip the rest.
 * It costs a fast sled nothing and gives it nothing: hitting a bank hard costs what `bounce` takes.
 */
function bankTurn(s: Sled, c: Course, side: number): void {
  const into = wrapAngle(s.a - c.heading[s.seg]) * side;
  if (into <= 0) return;
  const fade = 1 - speedOf(s) / TUNE.bankTurnTop;
  if (fade <= 0) return;
  s.a = wrapAngle(s.a - side * Math.min(into, TUNE.bankTurn * fade * DT));
}

/** A sled slips round an obstacle only while it points this nearly down the run (the cosine of the angle off it). */
const SLIP_FACING = 0.8;

/**
 * Pressed against a tree or rock that's in its way down the run, a slow sled that points down the
 * run and isn't being steered slips round it (`TUNE.slipRound` units a second across the run, with
 * the bank turn's fade): otherwise a sled that slides down a bank into a rock beside it, or comes
 * to rest behind a tree, sits there until it's steered, since the runners grip sideways and the
 * obstacle can't push it round. In the powder it slips towards the piste, where the room is; on
 * the piste, to the side of the obstacle it's already on. Not for a log (a hop's the way over, and
 * a row of circles has no side), nor for a sled turned across the run (it's being paddled round).
 * (nx, ny) points from the obstacle to the sled.
 */
function slipRound(s: Sled, c: Course, nx: number, ny: number): void {
  const fade = 1 - speedOf(s) / TUNE.bankTurnTop;
  if (fade <= 0) return;
  const tx = c.tx[s.seg];
  const ty = c.ty[s.seg];
  if (nx * tx + ny * ty >= 0) return; // It's beside the obstacle or below it: nothing's in its way.
  if (dcos(s.a) * tx + dsin(s.a) * ty < SLIP_FACING) return;
  // The run's right is (−ty, tx).
  let side = -nx * ty + ny * tx >= 0 ? 1 : -1;
  if (s.d > c.half) side = -1;
  else if (s.d < -c.half) side = 1;
  const step = side * TUNE.slipRound * fade * DT;
  s.x -= ty * step;
  s.y += tx * step;
}

/** Push a sled `depth` back along the outward normal (nx, ny), bouncing its speed into it. Returns that speed. */
function bounce(s: Sled, nx: number, ny: number, depth: number): number {
  s.x -= nx * depth;
  s.y -= ny * depth;
  const vn = s.vx * nx + s.vy * ny;
  if (vn <= 0) return 0;
  // Along the bank it loses speed in proportion to how hard it went in (a graze costs little).
  let tx = s.vx - vn * nx;
  let ty = s.vy - vn * ny;
  const along = Math.sqrt(tx * tx + ty * ty);
  if (along > 0) {
    const keep = Math.max(0, along - vn * TUNE.bankScrape) / along;
    tx *= keep;
    ty *= keep;
  }
  s.vx = tx - vn * TUNE.bankBounce * nx;
  s.vy = ty - vn * TUNE.bankBounce * ny;
  return vn;
}

/**
 * Locate a sled from its last segment, keep it inside the banks, and see whether it crossed the
 * finish line (from `before`, its distance along before it moved). Returns the bank impact's speed.
 */
function place1(s: Sled, c: Course, before: number, raceTick: number): number {
  const at = locate(c, s.x, s.y, s.seg, scratchLoc);
  s.seg = at.seg;
  s.along = at.along;
  s.d = at.d;
  const power = keepIn(s, c);
  if (s.fin === 0 && before < c.finish && s.along >= c.finish) s.fin = Math.max(1, raceTick);
  return power;
}

/**
 * A wipeout: the sled keeps `WIPE.keep` of its speed, tumbles out of control for `WIPE.spun`, then
 * flashes for `WIPE.safe`. Not a finished or flashing sled (false).
 */
export function wipeOut(s: Sled, cause: number, events?: SimEvent[]): boolean {
  if (s.fin > 0 || s.safe > 0) return false;
  const side = -s.vx * dsin(s.a) + s.vy * dcos(s.a);
  s.vx *= WIPE.keep;
  s.vy *= WIPE.keep;
  s.w = (side >= 0 ? 1 : -1) * WIPE.spin;
  s.spun = WIPE.spun;
  s.slip = WIPE.spun;
  s.safe = WIPE.spun + WIPE.safe;
  s.boost = 0;
  s.falls++;
  events?.push([EV_WIPEOUT, s.slot, cause, Math.round(s.x), Math.round(s.y)]);
  return true;
}

/** On the ground: drag, the brake, carving, a burst, the paddle, grip and steering. */
function groundStep(s: Sled, c: Course, tuck: boolean, brake: boolean, steer: number, out: boolean): void {
  const T = TUNE;
  const powder = inPowder(c, s.d);
  const ice = iceAt(c, s.along, s.d) >= 0;
  const fx = dcos(s.a);
  const fy = dsin(s.a);
  let fwd = s.vx * fx + s.vy * fy;
  let side = -s.vx * fy + s.vy * fx;

  // Drag along the heading: the runners, the air (less tucked, less in a tow tucked), the snow.
  const tow = powder || out || !tuck ? 0 : s.tow;
  const k = (tuck ? T.tuckDrag : T.drag) * (powder ? T.powderDrag : 1) * (ice ? T.iceDrag : 1) * (1 - TOW.drag * tow);
  const decel =
    T.friction * (ice ? T.iceDrag : 1) +
    (powder ? T.powderFriction : 0) +
    k * fwd * fwd +
    (brake ? T.brake : 0) +
    T.carve * Math.abs(steer) * Math.abs(fwd);
  const drop = decel * DT;
  fwd = Math.abs(fwd) <= drop ? 0 : fwd - Math.sign(fwd) * drop;

  // A speed burst pushes it on (braking ends it); from a crawl, tucked, the rider paddles.
  if (brake) s.boost = 0;
  if (s.boost > 0 && !out && fwd < BOOST.speed) fwd = Math.min(BOOST.speed, fwd + BOOST.accel * DT);
  if (tuck && fwd < PADDLE.top) fwd = Math.min(PADDLE.top, fwd + PADDLE.accel * (1 - Math.max(0, fwd) / PADDLE.top) * DT);

  // Grip takes sideways speed off, up to a limit: past it, the sled slides.
  const sliding = brake && steer !== 0 && fwd > T.slideSpeed;
  let grip = T.grip * (ice ? T.iceGrip : 1);
  if (s.slip > 0) grip *= T.slipGrip;
  else if (sliding) grip *= T.brakeGrip;
  const g = grip * DT;
  side = Math.abs(side) <= g ? 0 : side - Math.sign(side) * g;

  s.vx = fx * fwd - fy * side;
  s.vy = fy * fwd + fx * side;

  // Steering: the sled's own left and right, slower with less speed but never nothing.
  const lock = Math.max(T.turnMin, Math.min(1, Math.abs(fwd) / T.turnFullSpeed));
  const turn = steer * T.turnRate * lock * (tuck ? T.tuckTurn : 1) * (sliding ? T.brakeTurn : 1) * (ice ? T.iceTurn : 1);
  spin(s, turn);
}

/** In the air: gravity on `vz`, the untucked drag, no grip, a little turning. */
function airStep(s: Sled, steer: number): void {
  s.vz -= AIR.gravity * DT;
  s.z += s.vz * DT;
  const v = speedOf(s);
  if (v > 0) {
    const f = Math.max(0, 1 - ((TUNE.friction + TUNE.drag * v * v) * DT) / v);
    s.vx *= f;
    s.vy *= f;
  }
  spin(s, steer * AIR.turn);
}

function spin(s: Sled, turn: number): void {
  s.a = wrapAngle(s.a + (turn + s.w) * DT);
  s.w -= s.w * Math.min(1, TUNE.spinDamp * DT);
  if (Math.abs(s.w) < 0.01) s.w = 0;
}

/** Touching down: straight after enough air (a burst), sideways (a wipeout), or plain. */
function land(s: Sled, events?: SimEvent[]): void {
  const air = s.air;
  s.z = 0;
  s.vz = 0;
  s.air = 0;
  const v = speedOf(s);
  const off = v > 40 ? Math.abs(wrapAngle(datan2(s.vy, s.vx) - s.a)) : 0;
  let how = LAND_PLAIN;
  let burst = 0;
  if (off <= LAND.straight && air >= LAND.minAir && s.spun === 0) {
    how = LAND_STRAIGHT;
    burst = Math.min(LAND.max, air * LAND.perAir);
    s.boost = Math.max(s.boost, burst);
  } else if (off >= LAND.sideways && s.safe === 0 && s.fin === 0) how = LAND_SIDEWAYS;
  events?.push([EV_LAND, s.slot, air, how, burst]);
  if (how === LAND_SIDEWAYS) wipeOut(s, CAUSE_LANDING, events);
}

/**
 * Step one sled: its timers, the hop, then on the ground the pull down the fall line, drag,
 * braking, carving, a burst, the paddle, grip and steering, or in the air the pull, gravity on `vz`
 * and a little turning (and the landing); then moving, `locate`, the banks, kickers (a launch),
 * gates (a burst), obstacles (a wipeout, or if flashing just pushed out) and the finish line (`fin`
 * is set to `raceTick`; the world gives the place). The room runs it for every sled; a browser runs
 * it for its own. A finished sled ignores its input and brakes to a stop. It reads `tow` but never
 * sets it. Events (a takeoff, a landing, a wipeout, a gate, a bank knock) go to `events` if given.
 */
export function stepSled(s: Sled, bits: number, c: Course, raceTick: number, events?: SimEvent[]): void {
  if (s.safe > 0) s.safe--;
  if (s.slip > 0) s.slip--;
  if (s.spun > 0) s.spun--;
  if (s.boost > 0) s.boost--;
  if (s.fin > 0) bits = IN_BRAKE;

  const out = s.spun > 0;
  const pressed = (bits & IN_HOP) !== 0 && (s.last & IN_HOP) === 0;
  s.last = bits;
  const tuck = !out && (bits & IN_TUCK) !== 0;
  const brake = !out && (bits & IN_BRAKE) !== 0;
  const steer = out ? 0 : steerOf(bits);

  let flying = isFlying(s);
  if (!flying && pressed && !out) {
    s.vz = AIR.hop;
    s.air = 0;
    flying = true;
    events?.push([EV_TAKEOFF, s.slot, TAKEOFF_HOP, -1]);
  }

  // The slope pulls the sled down the fall line, on the ground and in the air.
  const pull = TUNE.gravity * gradeAt(c, s.along) * DT;
  s.vx += c.tx[s.seg] * pull;
  s.vy += c.ty[s.seg] * pull;

  if (flying) {
    s.air++;
    airStep(s, steer);
    if (s.z <= 0 && s.vz <= 0) land(s, events);
  } else groundStep(s, c, tuck, brake, steer, out);

  const before = s.along;
  s.x += s.vx * DT;
  s.y += s.vy * DT;
  const power = place1(s, c, before, raceTick);
  if (events && power >= BANK_EVENT_SPEED) events.push([EV_BANK, s.slot, Math.round(power), Math.round(s.x), Math.round(s.y)]);

  if (s.fin === 0) {
    features(s, c, before, events);
    obstacles(s, c, steer === 0, events);
    const v = speedOf(s);
    if (v > s.top) s.top = v;
  }
}

/** Kickers launch a grounded sled crossing a lip; gates give a burst to a sled passing between their flags. */
function features(s: Sled, c: Course, before: number, events?: SimEvent[]): void {
  if (!isFlying(s)) {
    for (let i = 0; i < c.kickers.length; i++) {
      const k = c.kickers[i];
      if (before >= k.end || s.along < k.end || Math.abs(s.d - k.d) > k.half) continue;
      const down = downSpeed(s, c);
      if (down < KICK_MIN_SPEED) continue;
      s.z = k.height;
      s.vz = k.kick * down;
      s.air = 0;
      events?.push([EV_TAKEOFF, s.slot, TAKEOFF_KICKER, i]);
      break;
    }
  }
  for (let i = 0; i < c.gates.length; i++) {
    const g = c.gates[i];
    if (before >= g.along || s.along < g.along || Math.abs(s.d - g.d) > g.half || s.z > GATE_HIGH) continue;
    s.boost = Math.max(s.boost, BOOST.gate);
    events?.push([EV_GATE, s.slot, i]);
  }
}

/**
 * Obstacles near the sled that it isn't above: a wipeout if it hit one hard enough (and isn't
 * flashing), and pushed out of them. With `slips` (it isn't being steered), a slow sled pressed
 * against one in its way slips round it.
 */
/** Whether a sled is slow enough to clamber over a log instead of being stopped by it. */
function clambers(s: Sled): boolean {
  return speedOf(s) < TUNE.clamberTop;
}

/** Whether a sled is clambering over a log now: slow, below the log's height and on it (the HUD says so). */
export function overLog(s: Sled, c: Course): boolean {
  if (!clambers(s)) return false;
  const reach = MAX_OBSTACLE_R + TUNE.radius;
  const list = c.obstacles;
  for (let i = firstObstacle(c, s.along - reach); i < list.length && list[i].along <= s.along + reach; i++) {
    const o = list[i];
    if (o.kind !== "log" || s.z >= o.h) continue;
    if (dist(s.x, s.y, o.x, o.y) < o.r + TUNE.radius) return true;
  }
  return false;
}

function obstacles(s: Sled, c: Course, slips: boolean, events?: SimEvent[]): void {
  const R = TUNE.radius;
  const list = c.obstacles;
  const reach = MAX_OBSTACLE_R + R;
  for (let i = firstObstacle(c, s.along - reach); i < list.length && list[i].along <= s.along + reach; i++) {
    const o = list[i];
    if (s.z >= o.h) continue;
    let dx = s.x - o.x;
    let dy = s.y - o.y;
    let d = Math.sqrt(dx * dx + dy * dy);
    const min = o.r + R;
    if (d >= min) continue;
    if (d < 1e-9) {
      dx = -c.tx[s.seg];
      dy = -c.ty[s.seg];
      d = 1;
    }
    const nx = dx / d;
    const ny = dy / d;
    // A log is low: a slow sled isn't stopped by it, but clambers over, held to a crawl while it
    // does. So a sled at rest behind a log (after a wipeout on it, say) is never left there.
    if (o.kind === "log" && clambers(s)) {
      const v = speedOf(s);
      if (v > TUNE.clamber) {
        s.vx *= TUNE.clamber / v;
        s.vy *= TUNE.clamber / v;
      }
      continue;
    }
    // A knock wipes it out, glancing off down the run to the side it hit on; a touch (pressed
    // against it, a graze) only blocks it.
    const knocked = -(s.vx * nx + s.vy * ny) > WIPE.minSpeed && wipeOut(s, CAUSE_OF[o.kind], events);
    if (slips && !knocked && o.kind !== "log" && s.z <= 0 && s.spun <= 0) slipRound(s, c, nx, ny);
    if (knocked) {
      const side = s.d >= o.d ? 1 : -1;
      let gx = c.tx[s.seg] - c.ty[s.seg] * side * WIPE.glance;
      let gy = c.ty[s.seg] + c.tx[s.seg] * side * WIPE.glance;
      const gl = Math.sqrt(gx * gx + gy * gy);
      gx /= gl;
      gy /= gl;
      const v = speedOf(s);
      s.vx = gx * v;
      s.vy = gy * v;
    }
    s.x += nx * (min - d);
    s.y += ny * (min - d);
    const vn = s.vx * nx + s.vy * ny;
    if (vn < 0) {
      s.vx -= vn * nx;
      s.vy -= vn * ny;
    }
  }
}

/** What `collideSleds` found: where, and how hard (the closing speed; 0 if they were parting). */
export interface Bump {
  x: number;
  y: number;
  power: number;
}

/**
 * Two sleds touching: push them apart and bounce them softly (equal weight). Returns null if
 * they aren't touching, or one is in the air over the other. The world keeps them inside the
 * banks afterwards.
 */
export function collideSleds(a: Sled, b: Sled): Bump | null {
  const T = TUNE;
  if (Math.abs(a.z - b.z) >= T.bumpHeight) return null;
  let dx = b.x - a.x;
  let dy = b.y - a.y;
  let d = Math.sqrt(dx * dx + dy * dy);
  const min = T.radius * 2;
  if (d >= min) return null;
  if (d < 1e-9) {
    dx = 1;
    dy = 0;
    d = 1;
  }
  const nx = dx / d;
  const ny = dy / d;
  const push = (min - d) / 2;
  a.x -= nx * push;
  a.y -= ny * push;
  b.x += nx * push;
  b.y += ny * push;
  const closing = a.vx * nx + a.vy * ny - (b.vx * nx + b.vy * ny);
  const x = a.x + nx * T.radius;
  const y = a.y + ny * T.radius;
  if (closing <= 0) return { x, y, power: 0 };
  const j = ((1 + T.bumpBounce) * closing) / 2 + T.bumpPush;
  a.vx -= nx * j;
  a.vy -= ny * j;
  b.vx += nx * j;
  b.vy += ny * j;
  return { x, y, power: closing };
}

// ---------------------------------------------------------------------------------------------
// The slipstream.

/**
 * Set each sled's `tow` for this step: easing up towards 1 while the nearest racing sled ahead of
 * it is `TOW.near` to `TOW.far` ahead along the run and within `TOW.across` of its line, it being on
 * the piste, on the ground and in control; easing down otherwise. Finished sleds give and get none.
 * `stepSled` reads it; only the world sets it.
 */
export function stepTow(world: World): void {
  const c = world.course;
  for (const s of world.sleds) {
    if (!s) continue;
    let towed = false;
    if (s.fin === 0 && !inPowder(c, s.d) && !isFlying(s) && s.spun === 0) {
      let nearest = Infinity;
      let across = Infinity;
      for (const o of world.sleds) {
        if (!isRacing(o) || o === s) continue;
        const ahead = o.along - s.along;
        if (ahead <= 0 || ahead >= nearest) continue;
        nearest = ahead;
        across = Math.abs(o.d - s.d);
      }
      towed = nearest >= TOW.near && nearest <= TOW.far && across <= TOW.across;
    }
    s.tow = towed ? Math.min(1, s.tow + 1 / TOW.rise) : Math.max(0, s.tow - 1 / TOW.fall);
  }
}

// ---------------------------------------------------------------------------------------------
// The world's step.

/**
 * Step the world one tick, with each sled's input by slot (missing: nothing pressed). Nothing moves
 * before `go` or from `end` on; at `go` every sled is pushed off. `end` starts at the 4-minute cap,
 * comes down to 30 s after the first sled finishes, and to 1 s after the last.
 */
export function stepWorld(world: World, inputs: readonly (number | undefined)[]): void {
  if (world.tick >= world.end) return;
  if (world.tick < world.go) {
    // Held buttons are remembered, so holding hop through the countdown doesn't fire.
    for (const s of world.sleds) if (s) s.last = inputs[s.slot] ?? 0;
    world.tick++;
    if (world.tick === world.go) world.events.push([EV_GO]);
    return;
  }

  const c = world.course;
  if (world.tick === world.go) {
    for (const s of world.sleds) {
      if (!s || s.fin > 0 || forwardSpeed(s) >= PUSH.speed) continue;
      s.vx = dcos(s.a) * PUSH.speed;
      s.vy = dsin(s.a) * PUSH.speed;
    }
  }
  const now = raceTick(world) + 1;
  for (let i = 0; i < MAX_SLEDS; i++) racingBefore[i] = isRacing(world.sleds[i]);
  stepTow(world);
  for (const s of world.sleds) if (s) stepSled(s, inputs[s.slot] ?? 0, c, now, world.events);

  // Sled against sled (finished sleds are ghosts), then back inside the banks (a bump can push one over the line too).
  for (let i = 0; i < MAX_SLEDS; i++) {
    const a = world.sleds[i];
    if (!isRacing(a)) continue;
    for (let j = i + 1; j < MAX_SLEDS; j++) {
      const b = world.sleds[j];
      if (!isRacing(b) || !isRacing(a)) continue;
      const bump = collideSleds(a, b);
      if (!bump) continue;
      place1(a, c, a.along, now);
      place1(b, c, b.along, now);
      if (bump.power > 0)
        world.events.push([EV_BUMP, a.slot, b.slot, Math.round(bump.power), Math.round(bump.x), Math.round(bump.y)]);
    }
  }

  // Finishers, in slot order within the tick: places, and the race's end coming nearer.
  let all = true;
  let any = false;
  for (let i = 0; i < MAX_SLEDS; i++) {
    const s = world.sleds[i];
    if (!s) continue;
    any = true;
    if (s.fin === 0) all = false;
    else if (racingBefore[i]) {
      world.finished++;
      world.events.push([EV_FINISH, s.slot, world.finished, s.fin]);
      if (world.finished === 1) world.end = Math.min(world.end, world.tick + 1 + FINISH_WINDOW_TICKS);
    }
  }
  if (any && all) world.end = Math.min(world.end, world.tick + 1 + SETTLE_TICKS);

  world.tick++;
  if (world.tick === world.end) world.events.push([EV_END]);
}
