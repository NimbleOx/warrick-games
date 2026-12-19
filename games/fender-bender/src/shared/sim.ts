import { dcos, dsin, datan2, wrapAngle } from "@warrick/kit/shared/dmath";
import { rngStep } from "@warrick/kit/shared/rng";
import type { Arena } from "./arenas";
import { COUNTDOWN_TICKS, DT, MAX_KARTS, RESPAWN_TICKS, secs } from "./constants";

/**
 * Fender Bender's simulation: karts, their pickups, hits and knockouts, in one arena. Everything
 * here is plain data, and a step uses only the world, the inputs and the world's own seeded random
 * numbers, so the same seed and inputs give the same round. Trig comes from the kit's `dmath`, so
 * a browser predicting its own kart (`stepKart`) agrees with the room.
 *
 * Units: x right, y down, angles in radians from +x towards +y (so a positive turn is to the
 * kart's right). Speeds are units a second; timers are in ticks (60 a second).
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
export const ITEM_ROCKET = 1;
export const ITEM_MINE = 2;
export const ITEM_SHIELD = 3;
export const ITEM_BOOST = 4;
export const ITEM_NAMES = ["", "Bottle Rocket", "Banger", "Airbag", "Nitro"] as const;
/** How often each item turns up on a pad (by item; none never). */
export const ITEM_WEIGHTS = [0, 3, 3, 2, 2];

/** What caused a hit: a ram, or the item that blew up (ITEM_ROCKET or ITEM_MINE). */
export const CAUSE_RAM = 0;

// ---------------------------------------------------------------------------------------------
// Tuning. Measure before changing (see the README).

export const TUNE = {
  /** A kart's radius. */
  radius: 20,

  // Driving.
  /** Top speed on the gas. */
  topSpeed: 520,
  /** The engine's push from a standstill; it tapers to nothing at top speed. */
  accel: 1100,
  /** Braking while still rolling forwards. */
  brake: 760,
  /** Reversing: its push from a standstill, and its top speed. */
  reverseAccel: 700,
  reverseTop: 220,
  /** Rolling drag with no pedal: a constant part and a part in proportion to speed (per second). */
  rollDrag: 150,
  linDrag: 0.8,
  /** Above top speed off the Nitro (or thrown), the extra speed bleeds off at this rate (per second). */
  overDrag: 2.2,

  // Grip and steering.
  /** Sideways speed taken off a second, at most: more than this and the kart slides. */
  gripMax: 1450,
  /** Grip's share while braking and steering above `slideSpeed` (the back steps out). */
  brakeGrip: 0.22,
  slideSpeed: 160,
  /** Turning is a little quicker in a brake slide. */
  brakeTurn: 1.35,
  /** Grip's share while `slip` runs (after a blast or a hard ram). */
  slipGrip: 0.1,
  /** Turn rate at full lock (radians a second), reached at `turnFullSpeed` and above; less below it. */
  turnRate: 2.25,
  turnFullSpeed: 240,
  /** Spin (from hits) dies away at this rate (per second). */
  spinDamp: 3.2,

  // Bumping.
  /** Walls and obstacles: the share of speed into them that bounces back. */
  wallBounce: 0.35,
  /** Speed along a wall kept when scraping it. */
  wallScrape: 0.92,
  /** Kart against kart: restitution, and a little extra push apart (units a second). */
  bumpBounce: 0.6,
  bumpPush: 45,
  /** Spin (radians a second) per unit of impulse, from where a bump landed. */
  spinKick: 0.012,

  // Ramming.
  /** Speed into the crash that rams, and how much faster than the other kart it must be. */
  ramSpeed: 420,
  ramMargin: 120,
  /** The rammer's nose must point into the crash: the cosine of the widest angle allowed. */
  ramCone: 0.5,
  /** A rammed kart is thrown this much harder, spun this fast, and slides this long. */
  ramKnock: 160,
  ramSpin: 6,
  ramSlip: secs(0.45),

  // Hits.
  /** After a hit, no heart is lost for this long. */
  safeTicks: secs(0.75),
  /** After coming back, no heart is lost for this long. */
  respawnSafe: secs(2),
  hearts: 3,
  /** A kart wrecked by its own Banger gives the point to whoever last hit it this recently. */
  creditTicks: secs(4),
};

/** The pickups' numbers. */
export const ROCKET = {
  speed: 900,
  life: secs(2.2),
  radius: 6,
  blast: 95,
  /** Bending towards a kart ahead: at most this fast (radians a second), at a kart this close, this far off the nose (cosine). */
  homing: 1.4,
  homingRange: 750,
  homingCone: 0.86,
};

export const MINE = {
  arm: secs(0.75),
  life: secs(20),
  radius: 12,
  /** A kart's centre this close sets it off (about touching it). */
  trigger: 34,
  /** Dropped this far behind the kart's centre: out of reach of a kart that stops on the spot. */
  drop: 42,
  blast: 115,
  perKart: 3,
};

export const SHIELD = { ticks: secs(6) };
export const BOOST = { ticks: secs(1.6), speed: 860, accel: 2600 };

export const BLAST = {
  /** Speed given at the blast's centre; half at its edge. */
  push: 560,
  spin: 9,
  slip: secs(0.9),
};

export const PAD = {
  /** A kart's centre this close takes the pickup. */
  reach: 36,
  /** An emptied pad refills after this many ticks, at random in between. */
  refillMin: secs(5),
  refillMax: secs(7),
};

// ---------------------------------------------------------------------------------------------
// Events: what happened, for sounds, effects and the feed. Each is a list of numbers, the kind
// first. Positions are rounded to whole units.

/** The countdown ended: karts may move. `[EV_GO]` */
export const EV_GO = 1;
/** The round's time ran out. `[EV_END]` */
export const EV_END = 2;
/** Two karts bumped. `[EV_BUMP, a, b, power, x, y]` (power: the closing speed). */
export const EV_BUMP = 3;
/** A kart hit a wall or obstacle. `[EV_WALL, slot, power, x, y]` */
export const EV_WALL = 4;
/** A kart was hit. `[EV_HIT, victim, by, cause, heartsLeft, shielded]` (by: −1 nobody; shielded 1: the Airbag took it). */
export const EV_HIT = 5;
/** A knockout. `[EV_KO, victim, credit, cause]` (credit: who gets the point, or −1). */
export const EV_KO = 6;
/** A wrecked kart came back. `[EV_RESPAWN, slot, x, y]` */
export const EV_RESPAWN = 7;
/** A kart took a pickup. `[EV_PICKUP, slot, item, pad]` */
export const EV_PICKUP = 8;
/** A kart used its pickup. `[EV_USE, slot, item]` */
export const EV_USE = 9;
/** Something blew up. `[EV_BLAST, x, y, owner, item, radius]` */
export const EV_BLAST = 10;
/** A Banger fizzled out (its time, or its owner's fourth). `[EV_FIZZLE, x, y, owner]` */
export const EV_FIZZLE = 11;
/** A pad refilled. `[EV_REFILL, pad, item]` */
export const EV_REFILL = 12;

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
  hearts: number;
  /** What it holds: ITEM_*. */
  item: number;
  /** Ticks left: no heart lost (flashing); sliding; Nitro; Airbag; wrecked (0: on the track). */
  safe: number;
  slip: number;
  boost: number;
  shield: number;
  down: number;
  /** Last step's input, so a press of use is told from a hold. */
  last: number;
  /** Knockouts scored, and times wrecked, this round. */
  kos: number;
  wrecks: number;
  /** Who last cost it a heart (−1: nobody), and on which tick. */
  hitBy: number;
  hitAt: number;
}

export interface Rocket {
  id: number;
  owner: number;
  x: number;
  y: number;
  a: number;
  /** Ticks until it blows up by itself. */
  life: number;
}

export interface Mine {
  id: number;
  owner: number;
  x: number;
  y: number;
  /** Ticks until armed (0: armed), and until it fizzles. */
  arm: number;
  life: number;
}

export interface Pad {
  x: number;
  y: number;
  /** What's on it (ITEM_NONE while empty). */
  item: number;
  /** Ticks until it refills, while empty. */
  refill: number;
}

export interface World {
  arena: Arena;
  /** Steps taken. Karts move from `go` on; nothing moves from `end` on. */
  tick: number;
  go: number;
  end: number;
  /** The world's random state (`rngStep`). */
  rng: number;
  /** By slot; null is an empty slot. */
  karts: (Kart | null)[];
  rockets: Rocket[];
  mines: Mine[];
  pads: Pad[];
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

function randomItem(world: World): number {
  let total = 0;
  for (const w of ITEM_WEIGHTS) total += w;
  let pick = rand(world) * total;
  for (let i = 1; i < ITEM_WEIGHTS.length; i++) {
    pick -= ITEM_WEIGHTS[i];
    if (pick < 0) return i;
  }
  return ITEM_ROCKET;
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
    hearts: TUNE.hearts,
    item: ITEM_NONE,
    safe: 0,
    slip: 0,
    boost: 0,
    shield: 0,
    down: 0,
    last: 0,
    kos: 0,
    wrecks: 0,
    hitBy: -1,
    hitAt: -1,
  };
}

/**
 * A new round in `arena` with karts in `slots`, each at a spawn point dealt at random. The karts
 * wait `COUNTDOWN_TICKS`, then play for `roundTicks`.
 */
export function newWorld(arena: Arena, slots: number[], seed: number, roundTicks: number): World {
  const world: World = {
    arena,
    tick: 0,
    go: COUNTDOWN_TICKS,
    end: COUNTDOWN_TICKS + roundTicks,
    rng: seed >>> 0,
    karts: Array<Kart | null>(MAX_KARTS).fill(null),
    rockets: [],
    mines: [],
    pads: [],
    nextId: 1,
    events: [],
  };
  const order = arena.spawns.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rand(world) * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  slots.forEach((slot, i) => {
    const sp = arena.spawns[order[i % order.length]];
    world.karts[slot] = newKart(slot, sp.x, sp.y, sp.a);
  });
  world.pads = arena.pads.map((p) => ({ x: p.x, y: p.y, item: randomItem(world), refill: 0 }));
  return world;
}

/** Put a kart in a free slot mid-round, at the spawn point furthest from everyone, safe for a while. */
export function addKart(world: World, slot: number): Kart {
  const sp = furthestSpawn(world, slot);
  const k = newKart(slot, sp.x, sp.y, sp.a);
  k.safe = TUNE.respawnSafe;
  world.karts[slot] = k;
  return k;
}

/** Take a kart out, with its rockets and Bangers. */
export function removeKart(world: World, slot: number): void {
  world.karts[slot] = null;
  world.rockets = world.rockets.filter((r) => r.owner !== slot);
  world.mines = world.mines.filter((m) => m.owner !== slot);
}

/** On the track (not wrecked). */
export function isAlive(k: Kart | null): k is Kart {
  return !!k && k.down <= 0;
}

export function isOver(world: World): boolean {
  return world.tick >= world.end;
}

/** Ticks of play left (all of it during the countdown). */
export function ticksLeft(world: World): number {
  return Math.max(0, world.end - Math.max(world.tick, world.go));
}

// ---------------------------------------------------------------------------------------------
// Geometry helpers, for the sim, the pilots and the screen.

export function dist(ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  return Math.sqrt(dx * dx + dy * dy);
}

/** How far the point is off the kart's nose: −π to π, positive to its right. */
export function angleTo(k: { x: number; y: number; a: number }, x: number, y: number): number {
  return wrapAngle(datan2(y - k.y, x - k.x) - k.a);
}

/** The kart's speed along its heading (negative reversing). */
export function forwardSpeed(k: Kart): number {
  return k.vx * dcos(k.a) + k.vy * dsin(k.a);
}

export function speedOf(k: { vx: number; vy: number }): number {
  return Math.sqrt(k.vx * k.vx + k.vy * k.vy);
}

/** The closest point of a segment to a point, as a fraction along it (0 to 1). */
function segmentT(x1: number, y1: number, x2: number, y2: number, px: number, py: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return 0;
  return Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len2));
}

/**
 * Whether a circle of radius `pad` can travel the straight line from (x1, y1) to (x2, y2) without
 * touching an obstacle or leaving the walls. `pad` 0 is line of sight.
 */
export function segmentClear(arena: Arena, x1: number, y1: number, x2: number, y2: number, pad = 0): boolean {
  if (Math.min(x1, x2) < pad || Math.min(y1, y2) < pad) return false;
  if (Math.max(x1, x2) > arena.w - pad || Math.max(y1, y2) > arena.h - pad) return false;
  for (const o of arena.obstacles) {
    if (o.kind === "circle") {
      const t = segmentT(x1, y1, x2, y2, o.x, o.y);
      const cx = x1 + (x2 - x1) * t;
      const cy = y1 + (y2 - y1) * t;
      if (dist(cx, cy, o.x, o.y) < o.r + pad) return false;
    } else {
      // Slab test against the box grown by pad.
      const minX = o.x - o.hx - pad;
      const maxX = o.x + o.hx + pad;
      const minY = o.y - o.hy - pad;
      const maxY = o.y + o.hy + pad;
      let t0 = 0;
      let t1 = 1;
      const dx = x2 - x1;
      const dy = y2 - y1;
      let hit = true;
      for (const [p, d, lo, hi] of [
        [x1, dx, minX, maxX],
        [y1, dy, minY, maxY],
      ]) {
        if (d === 0) {
          if (p < lo || p > hi) hit = false;
        } else {
          let ta = (lo - p) / d;
          let tb = (hi - p) / d;
          if (ta > tb) [ta, tb] = [tb, ta];
          t0 = Math.max(t0, ta);
          t1 = Math.min(t1, tb);
        }
      }
      if (hit && t0 <= t1) return false;
    }
  }
  return true;
}

/** Whether the point is inside an obstacle grown by `pad`, or within `pad` of the walls. */
export function pointBlocked(arena: Arena, x: number, y: number, pad = 0): boolean {
  if (x < pad || y < pad || x > arena.w - pad || y > arena.h - pad) return true;
  for (const o of arena.obstacles) {
    if (o.kind === "circle") {
      if (dist(x, y, o.x, o.y) < o.r + pad) return true;
    } else {
      const cx = Math.max(o.x - o.hx, Math.min(o.x + o.hx, x));
      const cy = Math.max(o.y - o.hy, Math.min(o.y + o.hy, y));
      if (dist(x, y, cx, cy) < pad || (cx === x && cy === y)) return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------------------------
// One kart.

/** Bounce a kart off a surface whose outward normal is (nx, ny), given how deep it went in. */
function bounce(k: Kart, nx: number, ny: number, depth: number): number {
  k.x += nx * depth;
  k.y += ny * depth;
  const vn = k.vx * nx + k.vy * ny;
  if (vn >= 0) return 0;
  // Take the speed into the surface off, bounce some back, and scrape a little along it.
  const tx = k.vx - vn * nx;
  const ty = k.vy - vn * ny;
  k.vx = tx * TUNE.wallScrape - vn * TUNE.wallBounce * nx;
  k.vy = ty * TUNE.wallScrape - vn * TUNE.wallBounce * ny;
  return -vn;
}

/** Push a kart out of the walls and obstacles. Returns the hardest impact's speed (0: none). */
export function keepIn(k: Kart, arena: Arena): number {
  const r = TUNE.radius;
  let power = 0;
  for (const o of arena.obstacles) {
    if (o.kind === "circle") {
      const dx = k.x - o.x;
      const dy = k.y - o.y;
      const d = Math.sqrt(dx * dx + dy * dy);
      const min = o.r + r;
      if (d >= min) continue;
      const nx = d > 1e-9 ? dx / d : 1;
      const ny = d > 1e-9 ? dy / d : 0;
      power = Math.max(power, bounce(k, nx, ny, min - d));
    } else {
      const cx = Math.max(o.x - o.hx, Math.min(o.x + o.hx, k.x));
      const cy = Math.max(o.y - o.hy, Math.min(o.y + o.hy, k.y));
      const dx = k.x - cx;
      const dy = k.y - cy;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d >= r) continue;
      if (d > 1e-9) {
        power = Math.max(power, bounce(k, dx / d, dy / d, r - d));
      } else {
        // The centre is inside the box: out the nearest side.
        const left = k.x - (o.x - o.hx);
        const right = o.x + o.hx - k.x;
        const top = k.y - (o.y - o.hy);
        const bottom = o.y + o.hy - k.y;
        const m = Math.min(left, right, top, bottom);
        if (m === left) power = Math.max(power, bounce(k, -1, 0, left + r));
        else if (m === right) power = Math.max(power, bounce(k, 1, 0, right + r));
        else if (m === top) power = Math.max(power, bounce(k, 0, -1, top + r));
        else power = Math.max(power, bounce(k, 0, 1, bottom + r));
      }
    }
  }
  // The walls last, so nothing pushes a kart out through them.
  if (k.x < r) power = Math.max(power, bounce(k, 1, 0, r - k.x));
  if (k.x > arena.w - r) power = Math.max(power, bounce(k, -1, 0, k.x - (arena.w - r)));
  if (k.y < r) power = Math.max(power, bounce(k, 0, 1, r - k.y));
  if (k.y > arena.h - r) power = Math.max(power, bounce(k, 0, -1, k.y - (arena.h - r)));
  return power;
}

/** A wall knock this hard makes an event. */
const WALL_EVENT_SPEED = 140;

/**
 * Step one kart: its timers, the use button, the engine, grip and steering, then moving and
 * bouncing off the walls and obstacles. The room runs it for every kart; a browser runs it for its
 * own. A Nitro or Airbag takes effect here; a Rocket or Banger empties the hand and is returned for
 * the world to launch (ITEM_NONE otherwise). Events (a use, a wall knock) go to `events` if given.
 * A wrecked kart doesn't step.
 */
export function stepKart(k: Kart, bits: number, arena: Arena, events?: SimEvent[]): number {
  if (k.down > 0) return ITEM_NONE;
  if (k.safe > 0) k.safe--;
  if (k.slip > 0) k.slip--;
  if (k.boost > 0) k.boost--;
  if (k.shield > 0) k.shield--;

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
  const gas = (bits & IN_GAS) !== 0;
  const brake = (bits & IN_BRAKE) !== 0;
  const steer = steerOf(bits);
  const fx = dcos(k.a);
  const fy = dsin(k.a);
  // Forward along the heading, sideways to its right.
  let fwd = k.vx * fx + k.vy * fy;
  let side = -k.vx * fy + k.vy * fx;

  if (k.boost > 0) {
    // The Nitro drives the kart forwards whatever the pedals say.
    if (fwd < BOOST.speed) fwd = Math.min(BOOST.speed, fwd + BOOST.accel * DT);
  } else if (brake) {
    if (fwd > 1) fwd = Math.max(0, fwd - T.brake * DT);
    else if (fwd > -T.reverseTop) fwd = Math.max(-T.reverseTop, fwd - T.reverseAccel * (1 + fwd / T.reverseTop) * DT);
  } else if (gas && fwd < T.topSpeed) {
    // Rolling backwards, the gas brakes first.
    fwd = fwd < 0 ? Math.min(0, fwd + T.brake * DT) : Math.min(T.topSpeed, fwd + T.accel * (1 - fwd / T.topSpeed) * DT);
  } else if (!gas) {
    const drag = (T.rollDrag + T.linDrag * Math.abs(fwd)) * DT;
    fwd = Math.abs(fwd) <= drag ? 0 : fwd - Math.sign(fwd) * drag;
  }
  // Over top speed (off a Nitro, or thrown), the extra bleeds away.
  if (k.boost <= 0 && fwd > T.topSpeed) fwd = Math.max(T.topSpeed, fwd - (fwd - T.topSpeed) * T.overDrag * DT);

  // Grip takes sideways speed off, up to a limit: past it, the kart slides.
  const sliding = brake && steer !== 0 && fwd > T.slideSpeed;
  let grip = T.gripMax;
  if (k.slip > 0) grip *= T.slipGrip;
  else if (sliding) grip *= T.brakeGrip;
  const g = grip * DT;
  side = Math.abs(side) <= g ? 0 : side - Math.sign(side) * g;

  k.vx = fx * fwd - fy * side;
  k.vy = fy * fwd + fx * side;

  // Steering turns the kart with its forward speed (the other way reversing; not on the spot).
  const lock = Math.min(1, Math.abs(fwd) / T.turnFullSpeed) * Math.sign(fwd);
  const turn = steer * T.turnRate * lock * (sliding ? T.brakeTurn : 1);
  k.a = wrapAngle(k.a + (turn + k.w) * DT);
  k.w -= k.w * Math.min(1, T.spinDamp * DT);
  if (Math.abs(k.w) < 0.01) k.w = 0;

  k.x += k.vx * DT;
  k.y += k.vy * DT;
  const power = keepIn(k, arena);
  if (events && power >= WALL_EVENT_SPEED) events.push([EV_WALL, k.slot, Math.round(power), Math.round(k.x), Math.round(k.y)]);
  return launch;
}

/** What `collideKartKart` found: where, how hard, and who rammed whom (null: nobody). */
export interface Bump {
  x: number;
  y: number;
  /** Closing speed. */
  power: number;
  rammer: Kart | null;
  victim: Kart | null;
}

/**
 * Two karts touching: push them apart, bounce them (equal weight, a bouncy bumper), and kick
 * their spin from where the hit landed. Decides the ram rule: a kart driving nose first into the
 * other at `ramSpeed` or more, and `ramMargin` faster into the crash than it, rams it. Returns
 * null if they aren't touching. The world applies the ram's hit; a browser predicting its own
 * kart uses only the bounce.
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
  // Apart, half each.
  const push = (min - d) / 2;
  a.x -= nx * push;
  a.y -= ny * push;
  b.x += nx * push;
  b.y += ny * push;

  // Speed of each into the crash.
  const sa = a.vx * nx + a.vy * ny;
  const sb = -(b.vx * nx + b.vy * ny);
  const closing = sa + sb;
  if (closing <= 0) return { x: a.x + nx * T.radius, y: a.y + ny * T.radius, power: 0, rammer: null, victim: null };

  const j = ((1 + T.bumpBounce) * closing) / 2 + T.bumpPush;
  a.vx -= nx * j;
  a.vy -= ny * j;
  b.vx += nx * j;
  b.vy += ny * j;

  // Spin: a blow behind the middle pushed sideways swings the tail.
  const afx = dcos(a.a);
  const afy = dsin(a.a);
  const bfx = dcos(b.a);
  const bfy = dsin(b.a);
  const aAlong = nx * afx + ny * afy;
  const bAlong = -(nx * bfx + ny * bfy);
  a.w += T.spinKick * j * aAlong * (afx * -ny - afy * -nx);
  b.w += T.spinKick * j * bAlong * (bfx * ny - bfy * nx);

  let rammer: Kart | null = null;
  let victim: Kart | null = null;
  if (sa >= T.ramSpeed && sa - sb >= T.ramMargin && aAlong >= T.ramCone) {
    rammer = a;
    victim = b;
  } else if (sb >= T.ramSpeed && sb - sa >= T.ramMargin && bAlong >= T.ramCone) {
    rammer = b;
    victim = a;
  }
  return { x: a.x + nx * T.radius, y: a.y + ny * T.radius, power: closing, rammer, victim };
}

// ---------------------------------------------------------------------------------------------
// Hits and knockouts.

/** The spawn point furthest from every kart on the track (but `except`). */
export function furthestSpawn(world: World, except: number): { x: number; y: number; a: number } {
  let best = world.arena.spawns[0];
  let bestD = -1;
  for (const sp of world.arena.spawns) {
    let near = Infinity;
    for (const k of world.karts) if (isAlive(k) && k.slot !== except) near = Math.min(near, dist(sp.x, sp.y, k.x, k.y));
    if (near > bestD) {
      bestD = near;
      best = sp;
    }
  }
  return best;
}

/**
 * Hit a kart: a heart off unless it's safe or its Airbag takes it. `by` is the kart that caused
 * it (−1: nobody); `cause` CAUSE_RAM or the item. Throwing it is up to the caller.
 */
export function hitKart(world: World, victim: Kart, by: number, cause: number): void {
  if (victim.down > 0 || victim.safe > 0) return;
  if (victim.shield > 0) {
    victim.shield = 0;
    victim.safe = TUNE.safeTicks;
    world.events.push([EV_HIT, victim.slot, by, cause, victim.hearts, 1]);
    return;
  }
  victim.hearts--;
  victim.safe = TUNE.safeTicks;
  world.events.push([EV_HIT, victim.slot, by, cause, victim.hearts, 0]);
  if (victim.hearts > 0) {
    if (by >= 0 && by !== victim.slot) {
      victim.hitBy = by;
      victim.hitAt = world.tick;
    }
    return;
  }
  // A knockout. Wrecked by your own Banger (or nobody's), the point goes to whoever last hit you.
  let credit = by;
  if (credit === victim.slot || credit < 0) {
    credit = victim.hitBy >= 0 && world.tick - victim.hitAt <= TUNE.creditTicks ? victim.hitBy : -1;
  }
  const scorer = credit >= 0 ? world.karts[credit] : null;
  if (scorer) scorer.kos++;
  else credit = -1;
  victim.wrecks++;
  victim.down = RESPAWN_TICKS;
  victim.vx = 0;
  victim.vy = 0;
  victim.w = 0;
  victim.item = ITEM_NONE;
  victim.boost = 0;
  victim.shield = 0;
  victim.slip = 0;
  world.events.push([EV_KO, victim.slot, credit, cause]);
}

function respawn(world: World, k: Kart): void {
  const sp = furthestSpawn(world, k.slot);
  k.x = sp.x;
  k.y = sp.y;
  k.a = sp.a;
  k.vx = 0;
  k.vy = 0;
  k.w = 0;
  k.hearts = TUNE.hearts;
  k.item = ITEM_NONE;
  k.safe = TUNE.respawnSafe;
  k.slip = 0;
  k.boost = 0;
  k.shield = 0;
  k.down = 0;
  k.hitBy = -1;
  k.hitAt = -1;
  world.events.push([EV_RESPAWN, k.slot, Math.round(k.x), Math.round(k.y)]);
}

/** Throw a kart away from (x, y) and spin it, as a blast does. */
function throwKart(k: Kart, x: number, y: number, radius: number): void {
  let dx = k.x - x;
  let dy = k.y - y;
  let d = Math.sqrt(dx * dx + dy * dy);
  if (d < 1e-6) {
    dx = dcos(k.a);
    dy = dsin(k.a);
    d = 1;
  }
  const nx = dx / d;
  const ny = dy / d;
  const push = BLAST.push * (1 - 0.5 * Math.min(1, d / (radius + TUNE.radius)));
  k.vx += nx * push;
  k.vy += ny * push;
  // Spun the way the blast pushes it round: towards its right if the blast came from its left.
  const cross = dcos(k.a) * ny - dsin(k.a) * nx;
  k.w += (cross >= 0 ? 1 : -1) * BLAST.spin;
  k.slip = Math.max(k.slip, BLAST.slip);
}

/**
 * Something blows up at (x, y): every kart in reach is thrown and hit (a rocket spares its owner),
 * and every Banger in reach goes off too.
 */
export function explode(world: World, x: number, y: number, owner: number, item: number): void {
  const radius = item === ITEM_ROCKET ? ROCKET.blast : MINE.blast;
  world.events.push([EV_BLAST, Math.round(x), Math.round(y), owner, item, radius]);
  for (const k of world.karts) {
    if (!isAlive(k)) continue;
    if (item === ITEM_ROCKET && k.slot === owner) continue;
    if (dist(x, y, k.x, k.y) > radius + TUNE.radius) continue;
    throwKart(k, x, y, radius);
    hitKart(world, k, owner, item);
  }
  // Chain: Bangers in reach go off, each once.
  const caught = world.mines.filter((m) => dist(x, y, m.x, m.y) <= radius + MINE.radius);
  if (!caught.length) return;
  world.mines = world.mines.filter((m) => !caught.includes(m));
  for (const m of caught) explode(world, m.x, m.y, m.owner, ITEM_MINE);
}

// ---------------------------------------------------------------------------------------------
// Rockets and Bangers.

function launch(world: World, k: Kart, item: number): void {
  const fx = dcos(k.a);
  const fy = dsin(k.a);
  if (item === ITEM_ROCKET) {
    const off = TUNE.radius + ROCKET.radius + 2;
    const r: Rocket = { id: world.nextId++, owner: k.slot, x: k.x + fx * off, y: k.y + fy * off, a: k.a, life: ROCKET.life };
    // Fired with its nose in a wall: it goes off at once.
    if (pointBlocked(world.arena, r.x, r.y, ROCKET.radius)) explode(world, r.x, r.y, r.owner, ITEM_ROCKET);
    else world.rockets.push(r);
  } else if (item === ITEM_MINE) {
    const a = world.arena;
    const x = Math.max(MINE.radius, Math.min(a.w - MINE.radius, k.x - fx * MINE.drop));
    const y = Math.max(MINE.radius, Math.min(a.h - MINE.radius, k.y - fy * MINE.drop));
    const mine: Mine = { id: world.nextId++, owner: k.slot, x, y, arm: MINE.arm, life: MINE.life };
    const own = world.mines.filter((m) => m.owner === k.slot);
    if (own.length >= MINE.perKart) {
      // The oldest goes.
      const oldest = own[0];
      world.mines = world.mines.filter((m) => m !== oldest);
      world.events.push([EV_FIZZLE, Math.round(oldest.x), Math.round(oldest.y), oldest.owner]);
    }
    world.mines.push(mine);
  }
}

function stepRockets(world: World): void {
  const keep: Rocket[] = [];
  for (const r of world.rockets) {
    // Bend towards the nearest kart ahead.
    let best: Kart | null = null;
    let bestD = ROCKET.homingRange;
    const fx = dcos(r.a);
    const fy = dsin(r.a);
    for (const k of world.karts) {
      if (!isAlive(k) || k.slot === r.owner) continue;
      const d = dist(r.x, r.y, k.x, k.y);
      if (d >= bestD || d < 1) continue;
      if (((k.x - r.x) * fx + (k.y - r.y) * fy) / d < ROCKET.homingCone) continue;
      best = k;
      bestD = d;
    }
    if (best) {
      const off = wrapAngle(datan2(best.y - r.y, best.x - r.x) - r.a);
      const max = ROCKET.homing * DT;
      r.a = wrapAngle(r.a + Math.max(-max, Math.min(max, off)));
    }
    r.x += dcos(r.a) * ROCKET.speed * DT;
    r.y += dsin(r.a) * ROCKET.speed * DT;
    r.life--;

    let boom = r.life <= 0 || pointBlocked(world.arena, r.x, r.y, ROCKET.radius);
    if (!boom) {
      for (const k of world.karts) {
        if (isAlive(k) && k.slot !== r.owner && dist(r.x, r.y, k.x, k.y) < TUNE.radius + ROCKET.radius) boom = true;
      }
      for (const m of world.mines) if (dist(r.x, r.y, m.x, m.y) < MINE.radius + ROCKET.radius) boom = true;
    }
    if (boom) explode(world, r.x, r.y, r.owner, ITEM_ROCKET);
    else keep.push(r);
  }
  world.rockets = keep;
}

function stepMines(world: World): void {
  for (const m of world.mines.slice()) {
    if (!world.mines.includes(m)) continue; // A chain took it already.
    if (m.arm > 0) m.arm--;
    m.life--;
    if (m.life <= 0) {
      world.mines = world.mines.filter((o) => o !== m);
      world.events.push([EV_FIZZLE, Math.round(m.x), Math.round(m.y), m.owner]);
      continue;
    }
    if (m.arm > 0) continue;
    for (const k of world.karts) {
      if (isAlive(k) && dist(m.x, m.y, k.x, k.y) < MINE.trigger) {
        world.mines = world.mines.filter((o) => o !== m);
        explode(world, m.x, m.y, m.owner, ITEM_MINE);
        break;
      }
    }
  }
}

function stepPads(world: World): void {
  world.pads.forEach((p, i) => {
    if (p.item !== ITEM_NONE || --p.refill > 0) return;
    p.item = randomItem(world);
    world.events.push([EV_REFILL, i, p.item]);
  });
  // Who gets to a pad first in the same step takes turns by tick, so no slot is favoured.
  for (let n = 0; n < MAX_KARTS; n++) {
    const k = world.karts[(n + world.tick) % MAX_KARTS];
    if (!isAlive(k) || k.item !== ITEM_NONE) continue;
    for (let i = 0; i < world.pads.length; i++) {
      const p = world.pads[i];
      if (p.item === ITEM_NONE || dist(p.x, p.y, k.x, k.y) > PAD.reach) continue;
      k.item = p.item;
      p.item = ITEM_NONE;
      p.refill = PAD.refillMin + Math.floor(rand(world) * (PAD.refillMax - PAD.refillMin + 1));
      world.events.push([EV_PICKUP, k.slot, k.item, i]);
      break;
    }
  }
}

// ---------------------------------------------------------------------------------------------
// The world's step.

/**
 * Step the world one tick, with each kart's input by slot (missing: nothing pressed). Nothing
 * moves before `go` or from `end` on; a wrecked kart waits, then comes back at the spawn point
 * furthest from everyone.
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

  for (const k of world.karts) {
    if (!k) continue;
    if (k.down > 0) {
      k.last = inputs[k.slot] ?? 0;
      if (--k.down === 0) respawn(world, k);
      continue;
    }
    const item = stepKart(k, inputs[k.slot] ?? 0, world.arena, world.events);
    if (item !== ITEM_NONE) launch(world, k, item);
  }

  // Kart against kart, then back inside the walls.
  for (let i = 0; i < MAX_KARTS; i++) {
    const a = world.karts[i];
    if (!isAlive(a)) continue;
    for (let j = i + 1; j < MAX_KARTS; j++) {
      const b = world.karts[j];
      if (!isAlive(b) || !isAlive(a)) continue;
      const bump = collideKartKart(a, b);
      if (!bump) continue;
      keepIn(a, world.arena);
      keepIn(b, world.arena);
      if (bump.power > 0)
        world.events.push([EV_BUMP, a.slot, b.slot, Math.round(bump.power), Math.round(bump.x), Math.round(bump.y)]);
      if (bump.rammer && bump.victim) ram(world, bump.rammer, bump.victim);
    }
  }

  stepRockets(world);
  stepMines(world);
  stepPads(world);

  world.tick++;
  if (world.tick === world.end) world.events.push([EV_END]);
}

/** A ram landed: the victim is knocked harder, spun, made to slide, and hit. */
function ram(world: World, rammer: Kart, victim: Kart): void {
  const dx = victim.x - rammer.x;
  const dy = victim.y - rammer.y;
  const d = Math.sqrt(dx * dx + dy * dy) || 1;
  const nx = dx / d;
  const ny = dy / d;
  victim.vx += nx * TUNE.ramKnock;
  victim.vy += ny * TUNE.ramKnock;
  const cross = dcos(victim.a) * ny - dsin(victim.a) * nx;
  victim.w += (cross >= 0 ? 1 : -1) * TUNE.ramSpin;
  victim.slip = Math.max(victim.slip, TUNE.ramSlip);
  hitKart(world, victim, rammer.slot, CAUSE_RAM);
}

/** Standings order: most knockouts, then fewest times wrecked. */
export function compareScores(a: { kos: number; wrecks: number }, b: { kos: number; wrecks: number }): number {
  return b.kos - a.kos || a.wrecks - b.wrecks;
}
