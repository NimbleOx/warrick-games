import { dcos, dsin, datan2, wrapAngle } from "@warrick/kit/shared/dmath";
import { rngStep } from "@warrick/kit/shared/rng";
import { COUNTDOWN_TICKS, DT, FINISH_WINDOW_TICKS, MAX_KARTS, RACE_CAP_TICKS, SETTLE_TICKS } from "./constants";
import { alongDelta, GRID_LANE, locate, pointAt, wrapAlong, type Located, type Track, type TrackPoint } from "./tracks";
import { BOOST, CHURN, DEAL, HIT, PAD, SHIELD, SPILL, TOW, TUNE } from "./tune";

export { BOOST, CHURN, DEAL, HIT, PAD, SHIELD, SPILL, TOW, TUNE };

/**
 * Milk Run's simulation: floats racing laps of one track, their pickups and hits. Everything here
 * is plain data, and a step uses only the world, the inputs and the world's own seeded random
 * numbers, so the same seed and inputs give the same race. Trig comes from the kit's `dmath`, so a
 * browser predicting its own float (`stepKart`) agrees with the room.
 *
 * Units: x right, y down, angles in radians from +x towards +y (so a positive turn is to the
 * float's right). Speeds are units a second; timers are in ticks (60 a second). The numbers are in
 * `tune.ts` (exported again here).
 */

// ---------------------------------------------------------------------------------------------
// Input.

/** Input bits. Steering is in bits 3–7: −8 (full left) to 8 (full right), as 5-bit two's complement. */
export const IN_GAS = 1;
export const IN_BRAKE = 2;
export const IN_USE = 4;
const STEER_SHIFT = 3;
const STEER_STEPS = 8;

/** Pack an input: steer from −1 (full left) to 1 (full right), rounded to eighths. */
export function packInput(steer: number, gas: boolean, brake: boolean, use: boolean): number {
  const s = Math.max(-STEER_STEPS, Math.min(STEER_STEPS, Math.round(steer * STEER_STEPS)));
  return (gas ? IN_GAS : 0) | (brake ? IN_BRAKE : 0) | (use ? IN_USE : 0) | ((s & 31) << STEER_SHIFT);
}

/** The steering in an input, from −1 (full left) to 1 (full right). */
export function steerOf(bits: number): number {
  const f = (bits >> STEER_SHIFT) & 31;
  return (f < 16 ? f : f - 32) / STEER_STEPS;
}

// ---------------------------------------------------------------------------------------------
// Pickups.

export const ITEM_NONE = 0;
export const ITEM_BOOST = 1;
export const ITEM_CHURN = 2;
export const ITEM_SPILL = 3;
export const ITEM_SHIELD = 4;
export const ITEM_NAMES = ["", "Gold Top", "Runaway Churn", "Spilt Milk", "Bubble Wrap"] as const;

// ---------------------------------------------------------------------------------------------
// Events: what happened, for sounds, effects and the HUD. Each is a list of numbers, the kind
// first. Positions are rounded to whole units.

/** The countdown ended: floats may move. `[EV_GO]` */
export const EV_GO = 1;
/** The race ended. `[EV_END]` */
export const EV_END = 2;
/** Two floats bumped. `[EV_BUMP, a, b, power, x, y]` (power: the closing speed). */
export const EV_BUMP = 3;
/** A float hit a wall. `[EV_WALL, slot, power, x, y]` */
export const EV_WALL = 4;
/** A float was hit. `[EV_HIT, victim, by, cause, shielded]` (by: who sent it, or −1; cause: ITEM_CHURN or ITEM_SPILL; shielded 1: Bubble Wrap took it). */
export const EV_HIT = 5;
/** A float took a crate. `[EV_PICKUP, slot, item, crate]` */
export const EV_PICKUP = 6;
/** A float used its pickup. `[EV_USE, slot, item]` */
export const EV_USE = 7;
/** A puddle went. `[EV_SPILL_GONE, id, x, y, how]` (how: 0 dried up, 1 driven through, 2 its owner's fourth). */
export const EV_SPILL_GONE = 8;
/** A float finished a lap (not the line crossed off the grid). `[EV_LAP, slot, lap, lapTicks]` (lap: the one now begun; past `laps` it's the finish). */
export const EV_LAP = 9;
/** A float finished the race. `[EV_FINISH, slot, place, raceTicks]` */
export const EV_FINISH = 10;
/** A churn went without hitting anyone. `[EV_CHURN_GONE, id, x, y]` */
export const EV_CHURN_GONE = 11;

export type SimEvent = number[];

// ---------------------------------------------------------------------------------------------
// The world.

export interface Kart {
  slot: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Heading. */
  a: number;
  /** Spin from hits (radians a second), on top of steering. */
  w: number;
  /** What it holds: ITEM_*. */
  item: number;
  /** Ticks left: can't be hit (flashing); sliding; spun out (no engine or steering); Gold Top; Bubble Wrap. */
  safe: number;
  slip: number;
  spun: number;
  boost: number;
  shield: number;
  /** Last step's input, so a press of use is told from a hold. */
  last: number;
  /** Where it is on the track: the segment, the distance along the lap, the lateral offset (positive right). */
  seg: number;
  along: number;
  d: number;
  /** Lines crossed (0 on the grid, 1 on the first lap), and the most it has ever been (so a lap re-crossed after backing over the line isn't timed). */
  lap: number;
  top: number;
  /** Race time (ticks) it finished at (0: still racing); its best lap (0: none yet); the race time its lap began. */
  fin: number;
  best: number;
  lapAt: number;
  /** The slipstream it's in: 0 (none) to 1 (full), set by the world each tick (`stepTow`). */
  tow: number;
}

/** A Runaway Churn: rolls along the track. */
export interface Churn {
  id: number;
  owner: number;
  along: number;
  d: number;
  /** Ticks until it's gone. */
  life: number;
}

/** A puddle of Spilt Milk. */
export interface Spill {
  id: number;
  owner: number;
  x: number;
  y: number;
  /** Ticks until it dries up. */
  life: number;
}

/** A milk crate. */
export interface Pad {
  x: number;
  y: number;
  /** Ticks until it's back (0: there to take). */
  refill: number;
}

export interface World {
  track: Track;
  /** Laps to race. */
  laps: number;
  /** Steps taken. Floats move from `go` on; nothing moves from `end` on. */
  tick: number;
  go: number;
  end: number;
  /** Race time carried over from before a recovery (ticks): race time is `base + tick − go`. */
  base: number;
  /** The world's random state (`rngStep`). */
  rng: number;
  /** By slot; null is an empty slot. */
  karts: (Kart | null)[];
  churns: Churn[];
  spills: Spill[];
  /** One per `track.crates`, in its order. */
  pads: Pad[];
  /** Floats finished so far. */
  finished: number;
  nextId: number;
  /** What happened since the room last cleared them (it does after each frame). */
  events: SimEvent[];
}

/** A random number in [0, 1) from the world's own state. */
export function rand(world: World): number {
  const r = rngStep(world.rng);
  world.rng = r.state;
  return r.value;
}

export function newKart(slot: number, x: number, y: number, a: number): Kart {
  return {
    slot,
    x,
    y,
    vx: 0,
    vy: 0,
    a,
    w: 0,
    item: ITEM_NONE,
    safe: 0,
    slip: 0,
    spun: 0,
    boost: 0,
    shield: 0,
    last: 0,
    seg: 0,
    along: 0,
    d: 0,
    lap: 0,
    top: 0,
    fin: 0,
    best: 0,
    lapAt: 0,
    tow: 0,
  };
}

/** Put a kart's track fields right for where it stands (a whole-lap search). */
function settle(k: Kart, track: Track): void {
  const at = locate(track, k.x, k.y, -1, scratchLoc);
  k.seg = at.seg;
  k.along = at.along;
  k.d = at.d;
}

/**
 * A new race on `track` with floats in `slots`, on the grid in an order dealt at random. They wait
 * `COUNTDOWN_TICKS`, then race `laps` laps. `base` is race time carried over (a recovery): the
 * race's 6-minute cap counts it.
 */
export function newWorld(track: Track, slots: number[], seed: number, laps: number, base = 0): World {
  const world: World = {
    track,
    laps,
    tick: 0,
    go: COUNTDOWN_TICKS,
    end: COUNTDOWN_TICKS + Math.max(1, RACE_CAP_TICKS - base),
    base,
    rng: seed >>> 0,
    karts: Array<Kart | null>(MAX_KARTS).fill(null),
    churns: [],
    spills: [],
    pads: track.crates.map((c) => ({ x: c.x, y: c.y, refill: 0 })),
    finished: 0,
    nextId: 1,
    events: [],
  };
  const order = slots.slice();
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rand(world) * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  order.forEach((slot, g) => {
    const sp = track.grid[g % track.grid.length];
    const k = newKart(slot, sp.x, sp.y, sp.a);
    settle(k, track);
    world.karts[slot] = k;
  });
  return world;
}

/** The lateral room between lanes, for `placeKart`. */
export const LANE_GAP = 2 * GRID_LANE;

/**
 * Stand a float on the track at a distance along the lap, in a lane (0 the centre line, ±1 either
 * side, `LANE_GAP` apart, kept on the road), stopped and facing the way of the track. It keeps its
 * laps and times: a recovery sets `lap`, `top`, `fin`, `best` and `lapAt` itself. The float is made
 * if the slot is empty.
 */
export function placeKart(world: World, slot: number, along: number, lane: number): Kart {
  const t = world.track;
  const reach = t.half - TUNE.radius;
  const d = Math.max(-reach, Math.min(reach, lane * LANE_GAP));
  const p = pointAt(t, along, d);
  const k = world.karts[slot] ?? newKart(slot, p.x, p.y, p.a);
  k.x = p.x;
  k.y = p.y;
  k.a = p.a;
  k.vx = 0;
  k.vy = 0;
  k.w = 0;
  k.item = ITEM_NONE;
  k.safe = 0;
  k.slip = 0;
  k.spun = 0;
  k.boost = 0;
  k.shield = 0;
  k.tow = 0;
  k.seg = p.seg;
  k.along = wrapAlong(t, along);
  k.d = d;
  world.karts[slot] = k;
  return k;
}

/** Take a float out, with its churns and puddles. */
export function removeKart(world: World, slot: number): void {
  world.karts[slot] = null;
  world.churns = world.churns.filter((c) => c.owner !== slot);
  world.spills = world.spills.filter((s) => s.owner !== slot);
}

/** On the track and not finished: solid, takes pickups, can be hit. */
export function isRacing(k: Kart | null): k is Kart {
  return !!k && k.fin === 0;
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

/** How far the point is off the float's nose: −π to π, positive to its right. */
export function angleTo(k: { x: number; y: number; a: number }, x: number, y: number): number {
  return wrapAngle(datan2(y - k.y, x - k.x) - k.a);
}

/** The float's speed along its heading (negative reversing). */
export function forwardSpeed(k: Kart): number {
  return k.vx * dcos(k.a) + k.vy * dsin(k.a);
}

export function speedOf(k: { vx: number; vy: number }): number {
  return Math.sqrt(k.vx * k.vx + k.vy * k.vy);
}

/** How much the float points the way of the track (1: along it, −1: the wrong way). For "Wrong way". */
export function facingTrack(k: Kart, track: Track): number {
  return dcos(k.a) * track.tx[k.seg] + dsin(k.a) * track.ty[k.seg];
}

/**
 * How far round the race a float is: `lap × total + along`. A finished float's is beyond any
 * racing one's, earlier finishers first.
 */
export function progress(k: Kart, track: Track): number {
  if (k.fin > 0) return 1e9 - k.fin;
  return k.lap * track.total + k.along;
}

/** Slots with a float, best placed first (by progress; level on progress, the lower slot). */
export function standings(world: World): number[] {
  const t = world.track;
  const slots: number[] = [];
  for (const k of world.karts) if (k) slots.push(k.slot);
  return slots.sort((a, b) => progress(world.karts[b]!, t) - progress(world.karts[a]!, t) || a - b);
}

/** A float's place, 1 first (0: no float in that slot). */
export function placeOf(world: World, slot: number): number {
  return standings(world).indexOf(slot) + 1;
}

const scratchLoc: Located = { seg: 0, t: 0, along: 0, d: 0, x: 0, y: 0 };
const scratchPt: TrackPoint = { x: 0, y: 0, a: 0, seg: 0 };
const racingBefore: boolean[] = Array<boolean>(MAX_KARTS).fill(false);

/** Where a churn is: its position and heading. */
export function churnPose(track: Track, c: Churn, out?: TrackPoint): TrackPoint {
  return pointAt(track, c.along, c.d, out);
}

// ---------------------------------------------------------------------------------------------
// One float.

/** A wall knock this hard makes an event. */
const WALL_EVENT_SPEED = 120;

/**
 * Keep a float inside the walls, by where `locate` last put it (`k.seg`, `k.d`). Returns the
 * impact's speed (0: none).
 */
function keepIn(k: Kart, track: Track): number {
  const lim = track.wall - TUNE.radius;
  if (k.d <= lim && k.d >= -lim) return 0;
  const side = k.d > 0 ? 1 : -1;
  // The outward normal is the segment's right-hand normal (−ty, tx) times the side.
  const nx = -track.ty[k.seg] * side;
  const ny = track.tx[k.seg] * side;
  const depth = side * k.d - lim;
  k.x -= nx * depth;
  k.y -= ny * depth;
  k.d = side * lim;
  const vn = k.vx * nx + k.vy * ny;
  if (vn <= 0) return 0;
  const tx = k.vx - vn * nx;
  const ty = k.vy - vn * ny;
  k.vx = tx * TUNE.wallScrape - vn * TUNE.wallBounce * nx;
  k.vy = ty * TUNE.wallScrape - vn * TUNE.wallBounce * ny;
  return vn;
}

/**
 * Locate a float from its last segment, keep it inside the walls, and count the line if it crossed
 * it: forwards is a lap, backwards takes one off. Progress is continuous, so a jump of more than
 * half the lap is the wrap at the line. Returns the wall impact's speed.
 */
function track1(k: Kart, track: Track, laps: number, raceTick: number, events?: SimEvent[]): number {
  const before = k.along;
  const at = locate(track, k.x, k.y, k.seg, scratchLoc);
  k.seg = at.seg;
  k.along = at.along;
  k.d = at.d;
  const power = keepIn(k, track);
  const moved = k.along - before;
  if (moved < -track.total / 2) crossed(k, laps, raceTick, events);
  else if (moved > track.total / 2 && k.fin === 0) k.lap--;
  return power;
}

/**
 * Step one float: its timers, the use button, the engine, grip and steering, then moving,
 * locating it on the track, the verge's drag, the wall's bounce and the lap count. The room runs it
 * for every float; a browser runs it for its own. A Gold Top or Bubble Wrap takes effect here; a
 * Churn or Spilt Milk empties the hand and is returned for the world to launch (ITEM_NONE
 * otherwise). Crossing the line for the last time sets `fin` to `raceTick` (the world gives the
 * place). A finished float ignores its input and rolls to a stop. Events (a use, a wall knock, a
 * lap) go to `events` if given.
 */
export function stepKart(k: Kart, bits: number, track: Track, laps: number, raceTick: number, events?: SimEvent[]): number {
  if (k.safe > 0) k.safe--;
  if (k.slip > 0) k.slip--;
  if (k.spun > 0) k.spun--;
  if (k.boost > 0) k.boost--;
  if (k.shield > 0) k.shield--;
  if (k.fin > 0) bits = 0;

  // The use button: a press, not a hold.
  let launch = ITEM_NONE;
  const pressed = (bits & IN_USE) !== 0 && (k.last & IN_USE) === 0;
  k.last = bits;
  if (pressed && k.item !== ITEM_NONE) {
    const item = k.item;
    k.item = ITEM_NONE;
    if (item === ITEM_BOOST) k.boost = BOOST.ticks;
    else if (item === ITEM_SHIELD) k.shield = SHIELD.ticks;
    else launch = item;
    events?.push([EV_USE, k.slot, item]);
  }

  const T = TUNE;
  const out = k.spun > 0;
  const gas = !out && (bits & IN_GAS) !== 0;
  const brake = !out && (bits & IN_BRAKE) !== 0;
  const steer = out ? 0 : steerOf(bits);
  const onVerge = k.d > track.half || k.d < -track.half;
  // A tow: a little more top speed and pull, on the road, not while boosting or spun out.
  const tow = onVerge || out || k.boost > 0 ? 0 : k.tow;
  const roadTop = T.topSpeed * (1 + TOW.top * tow);
  const top = onVerge ? T.vergeTop : roadTop;
  const fx = dcos(k.a);
  const fy = dsin(k.a);
  // Forward along the heading, sideways to its right.
  let fwd = k.vx * fx + k.vy * fy;
  let side = -k.vx * fy + k.vy * fx;

  if (k.boost > 0 && !out) {
    // The Gold Top drives the float forwards whatever the pedals say, on the verge too.
    if (fwd < BOOST.speed) fwd = Math.min(BOOST.speed, fwd + BOOST.accel * DT);
  } else if (brake) {
    if (fwd > 1) fwd = Math.max(0, fwd - T.brake * DT);
    else if (fwd > -T.reverseTop) fwd = Math.max(-T.reverseTop, fwd - T.reverseAccel * (1 + fwd / T.reverseTop) * DT);
  } else if (gas && fwd < top) {
    // Rolling backwards, the gas brakes first.
    fwd = fwd < 0 ? Math.min(0, fwd + T.brake * DT) : Math.min(top, fwd + T.accel * (1 + TOW.accel * tow) * (1 - fwd / top) * DT);
  } else if (!gas) {
    const drag = (T.rollDrag + T.linDrag * Math.abs(fwd)) * DT;
    fwd = Math.abs(fwd) <= drag ? 0 : fwd - Math.sign(fwd) * drag;
  }
  if (k.boost <= 0) {
    // Over top speed (off a Gold Top, or onto the verge), the extra bleeds away.
    if (fwd > roadTop) fwd = Math.max(roadTop, fwd - (fwd - roadTop) * T.overDrag * DT);
    if (onVerge && fwd > T.vergeTop) fwd = Math.max(T.vergeTop, fwd - (fwd - T.vergeTop) * T.vergeDrag * DT);
    if (onVerge && fwd < -T.vergeTop) fwd = -T.vergeTop;
  }

  // Grip takes sideways speed off, up to a limit: past it, the float slides.
  const sliding = brake && steer !== 0 && fwd > T.slideSpeed;
  let grip = T.gripMax;
  if (k.slip > 0) grip *= T.slipGrip;
  else if (sliding) grip *= T.brakeGrip;
  const g = grip * DT;
  side = Math.abs(side) <= g ? 0 : side - Math.sign(side) * g;

  k.vx = fx * fwd - fy * side;
  k.vy = fy * fwd + fx * side;

  // Steering turns the float with its forward speed (the other way reversing; not on the spot).
  const lock = Math.min(1, Math.abs(fwd) / T.turnFullSpeed) * Math.sign(fwd);
  const turn = steer * T.turnRate * lock * (sliding ? T.brakeTurn : 1);
  k.a = wrapAngle(k.a + (turn + k.w) * DT);
  k.w -= k.w * Math.min(1, T.spinDamp * DT);
  if (Math.abs(k.w) < 0.01) k.w = 0;

  k.x += k.vx * DT;
  k.y += k.vy * DT;
  const power = track1(k, track, laps, raceTick, events);
  if (events && power >= WALL_EVENT_SPEED) events.push([EV_WALL, k.slot, Math.round(power), Math.round(k.x), Math.round(k.y)]);
  return launch;
}

/** A float crossed the line going the right way. */
function crossed(k: Kart, laps: number, raceTick: number, events?: SimEvent[]): void {
  if (k.fin > 0) return;
  k.lap++;
  if (k.lap <= k.top) return; // Made good a line it had backed over: nothing new.
  k.top = k.lap;
  if (k.lap >= 2) {
    const time = raceTick - k.lapAt;
    if (k.best === 0 || time < k.best) k.best = time;
    events?.push([EV_LAP, k.slot, k.lap, time]);
  }
  k.lapAt = raceTick;
  if (k.lap > laps) {
    k.fin = Math.max(1, raceTick);
    k.item = ITEM_NONE;
  }
}

/** What `collideKartKart` found: where, and how hard (the closing speed; 0 if they were parting). */
export interface Bump {
  x: number;
  y: number;
  power: number;
}

/**
 * Two floats touching: push them apart and bounce them softly (equal weight). Returns null if
 * they aren't touching. The world keeps them inside the walls afterwards.
 */
export function collideKartKart(a: Kart, b: Kart): Bump | null {
  const T = TUNE;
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
// Hits.

/**
 * Hit a float with a Churn or a puddle (`cause`), sent by `by` (−1: nobody). A finished or
 * flashing float can't be hit (false). Bubble Wrap takes it: nothing but the flashing. Otherwise
 * it loses most of its speed and spins out. Returns whether it counted.
 */
export function hitKart(world: World, victim: Kart, by: number, cause: number): boolean {
  if (victim.fin > 0 || victim.safe > 0) return false;
  if (victim.shield > 0) {
    victim.shield = 0;
    victim.safe = HIT.safe;
    world.events.push([EV_HIT, victim.slot, by, cause, 1]);
    return true;
  }
  victim.vx *= HIT.keep;
  victim.vy *= HIT.keep;
  victim.w = (rand(world) < 0.5 ? -1 : 1) * HIT.spin;
  victim.spun = HIT.spun;
  victim.slip = HIT.spun;
  victim.safe = HIT.spun + HIT.safe;
  victim.boost = 0;
  world.events.push([EV_HIT, victim.slot, by, cause, 0]);
  return true;
}

// ---------------------------------------------------------------------------------------------
// Pickups.

/**
 * Deal a pickup for a float in `place` (1 first) of `racing` floats still racing. Floats at the
 * back get more Gold Tops and Churns, floats at the front more Spilt Milk and Bubble Wrap; the
 * leader never gets a Churn (nor does a float racing alone).
 */
export function dealItem(world: World, place: number, racing: number): number {
  const f = racing > 1 ? Math.max(0, Math.min(1, (place - 1) / (racing - 1))) : 0;
  const D = DEAL;
  const boost = D.boost[0] + D.boost[1] * f;
  const churn = place <= 1 || racing <= 1 ? 0 : D.churn[0] + D.churn[1] * f;
  const spill = D.spill[0] + D.spill[1] * f;
  const shield = D.shield[0] + D.shield[1] * f;
  let pick = rand(world) * (boost + churn + spill + shield);
  if ((pick -= boost) < 0) return ITEM_BOOST;
  if ((pick -= churn) < 0) return ITEM_CHURN;
  if ((pick -= spill) < 0) return ITEM_SPILL;
  return ITEM_SHIELD;
}

function launch(world: World, k: Kart, item: number): void {
  const t = world.track;
  if (item === ITEM_CHURN) {
    const reach = t.wall - CHURN.radius;
    world.churns.push({
      id: world.nextId++,
      owner: k.slot,
      along: wrapAlong(t, k.along + CHURN.ahead),
      d: Math.max(-reach, Math.min(reach, k.d)),
      life: CHURN.life,
    });
  } else if (item === ITEM_SPILL) {
    const s: Spill = {
      id: world.nextId++,
      owner: k.slot,
      x: k.x - dcos(k.a) * SPILL.drop,
      y: k.y - dsin(k.a) * SPILL.drop,
      life: SPILL.life,
    };
    const own = world.spills.filter((o) => o.owner === k.slot);
    if (own.length >= SPILL.perKart) {
      const oldest = own[0];
      world.spills = world.spills.filter((o) => o !== oldest);
      world.events.push([EV_SPILL_GONE, oldest.id, Math.round(oldest.x), Math.round(oldest.y), 2]);
    }
    world.spills.push(s);
  }
}

function stepChurns(world: World): void {
  const t = world.track;
  const reach = t.wall - CHURN.radius;
  const keep: Churn[] = [];
  const hitR = TUNE.radius + CHURN.radius;
  for (const c of world.churns) {
    // Drift across towards the nearest float in front (along the track).
    let aim = -1;
    let near = CHURN.seek;
    for (const k of world.karts) {
      if (!isRacing(k) || k.slot === c.owner) continue;
      const ahead = alongDelta(t, c.along, k.along);
      if (ahead <= 0 || ahead >= near) continue;
      near = ahead;
      aim = k.slot;
    }
    if (aim >= 0) {
      const want = world.karts[aim]!.d - c.d;
      const max = CHURN.drift * DT;
      c.d += Math.max(-max, Math.min(max, want));
    }
    c.d = Math.max(-reach, Math.min(reach, c.d));
    c.along = wrapAlong(t, c.along + CHURN.speed * DT);
    c.life--;
    const p = churnPose(t, c, scratchPt);
    let gone = false;
    for (const k of world.karts) {
      if (!isRacing(k) || k.slot === c.owner || k.safe > 0) continue;
      if (dist(p.x, p.y, k.x, k.y) >= hitR) continue;
      hitKart(world, k, c.owner, ITEM_CHURN);
      gone = true;
      break;
    }
    if (gone) continue;
    if (c.life <= 0) {
      world.events.push([EV_CHURN_GONE, c.id, Math.round(p.x), Math.round(p.y)]);
      continue;
    }
    keep.push(c);
  }
  world.churns = keep;
}

function stepSpills(world: World): void {
  const keep: Spill[] = [];
  const hitR = TUNE.radius + SPILL.radius;
  for (const s of world.spills) {
    s.life--;
    if (s.life <= 0) {
      world.events.push([EV_SPILL_GONE, s.id, Math.round(s.x), Math.round(s.y), 0]);
      continue;
    }
    const ownerOk = SPILL.life - s.life >= SPILL.ownerSafe;
    let gone = false;
    for (const k of world.karts) {
      if (!isRacing(k) || k.safe > 0 || (k.slot === s.owner && !ownerOk)) continue;
      if (dist(s.x, s.y, k.x, k.y) >= hitR) continue;
      hitKart(world, k, s.owner, ITEM_SPILL);
      world.events.push([EV_SPILL_GONE, s.id, Math.round(s.x), Math.round(s.y), 1]);
      gone = true;
      break;
    }
    if (!gone) keep.push(s);
  }
  world.spills = keep;
}

function stepPads(world: World): void {
  for (const p of world.pads) if (p.refill > 0) p.refill--;
  // Who gets to a crate first in the same step takes turns by tick, so no slot is favoured.
  let racing = 0;
  for (const k of world.karts) if (isRacing(k)) racing++;
  for (let n = 0; n < MAX_KARTS; n++) {
    const k = world.karts[(n + world.tick) % MAX_KARTS];
    if (!isRacing(k) || k.item !== ITEM_NONE) continue;
    for (let i = 0; i < world.pads.length; i++) {
      const p = world.pads[i];
      if (p.refill > 0 || dist(p.x, p.y, k.x, k.y) > PAD.reach) continue;
      k.item = dealItem(world, racingPlace(world, k), racing);
      p.refill = PAD.refill;
      world.events.push([EV_PICKUP, k.slot, k.item, i]);
      break;
    }
  }
}

/** A float's place among the floats still racing (1 first). */
function racingPlace(world: World, k: Kart): number {
  const t = world.track;
  const mine = progress(k, t);
  let place = 1;
  for (const o of world.karts) {
    if (!isRacing(o) || o === k) continue;
    const p = progress(o, t);
    if (p > mine || (p === mine && o.slot < k.slot)) place++;
  }
  return place;
}

// ---------------------------------------------------------------------------------------------
// The slipstream.

/**
 * Set each float's `tow` for this step: easing up towards 1 while the nearest float ahead of it is
 * `TOW.near` to `TOW.far` ahead along the track and within `TOW.across` of its line, on the road;
 * easing down otherwise. Finished floats give and get none. `stepKart` reads it; only the world sets it.
 */
export function stepTow(world: World): void {
  const t = world.track;
  for (const k of world.karts) {
    if (!k) continue;
    let towed = false;
    if (k.fin === 0 && k.d <= t.half && k.d >= -t.half) {
      let nearest = Infinity;
      let across = Infinity;
      for (const o of world.karts) {
        if (!isRacing(o) || o === k) continue;
        const ahead = alongDelta(t, k.along, o.along);
        if (ahead <= 0 || ahead >= nearest) continue;
        nearest = ahead;
        across = Math.abs(o.d - k.d);
      }
      towed = nearest >= TOW.near && nearest <= TOW.far && across <= TOW.across;
    }
    k.tow = towed ? Math.min(1, k.tow + 1 / TOW.rise) : Math.max(0, k.tow - 1 / TOW.fall);
  }
}

// ---------------------------------------------------------------------------------------------
// The world's step.

/**
 * Step the world one tick, with each float's input by slot (missing: nothing pressed). Nothing
 * moves before `go` or from `end` on. `end` starts at the 6-minute cap, comes down to 30 s after
 * the first float finishes, and to 1 s after the last.
 */
export function stepWorld(world: World, inputs: readonly (number | undefined)[]): void {
  if (world.tick >= world.end) return;
  if (world.tick < world.go) {
    // Held buttons are remembered, so holding use through the countdown doesn't fire.
    for (const k of world.karts) if (k) k.last = inputs[k.slot] ?? 0;
    world.tick++;
    if (world.tick === world.go) world.events.push([EV_GO]);
    return;
  }

  const t = world.track;
  const now = raceTick(world) + 1;
  for (let s = 0; s < MAX_KARTS; s++) racingBefore[s] = isRacing(world.karts[s]);
  stepTow(world);
  for (const k of world.karts) {
    if (!k) continue;
    const item = stepKart(k, inputs[k.slot] ?? 0, t, world.laps, now, world.events);
    if (item !== ITEM_NONE) launch(world, k, item);
  }

  // Float against float (finished floats are ghosts), then back inside the walls (a bump can push
  // one over the line too).
  for (let i = 0; i < MAX_KARTS; i++) {
    const a = world.karts[i];
    if (!isRacing(a)) continue;
    for (let j = i + 1; j < MAX_KARTS; j++) {
      const b = world.karts[j];
      if (!isRacing(b) || !isRacing(a)) continue;
      const bump = collideKartKart(a, b);
      if (!bump) continue;
      track1(a, t, world.laps, now, world.events);
      track1(b, t, world.laps, now, world.events);
      if (bump.power > 0)
        world.events.push([EV_BUMP, a.slot, b.slot, Math.round(bump.power), Math.round(bump.x), Math.round(bump.y)]);
    }
  }

  // Finishers, in slot order within the tick: places, and the race's end coming nearer.
  let all = true;
  let any = false;
  for (let s = 0; s < MAX_KARTS; s++) {
    const k = world.karts[s];
    if (!k) continue;
    any = true;
    if (k.fin === 0) all = false;
    else if (racingBefore[s]) {
      world.finished++;
      world.events.push([EV_FINISH, k.slot, world.finished, k.fin]);
      if (world.finished === 1) world.end = Math.min(world.end, world.tick + 1 + FINISH_WINDOW_TICKS);
    }
  }
  if (any && all) world.end = Math.min(world.end, world.tick + 1 + SETTLE_TICKS);

  stepChurns(world);
  stepSpills(world);
  stepPads(world);

  world.tick++;
  if (world.tick === world.end) world.events.push([EV_END]);
}
