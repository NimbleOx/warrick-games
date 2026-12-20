import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { dcos, dsin, wrapAngle } from "@warrick/kit/shared/dmath";
import { rngStep } from "@warrick/kit/shared/rng";
import { secs } from "./constants";
import { alongDelta, locate, pointAt, sampleAt, wrapSeg, type Located, type Track, type TrackPoint } from "./tracks";
import {
  angleTo,
  CHURN,
  forwardSpeed,
  ITEM_BOOST,
  ITEM_CHURN,
  ITEM_NONE,
  ITEM_SHIELD,
  ITEM_SPILL,
  packInput,
  PAD,
  speedOf,
  SPILL,
  TOW,
  TUNE,
  type Kart,
  type World,
} from "./sim";

/**
 * CPU drivers. A pilot thinks every few ticks and holds its input between. Each thought, in order:
 * recovering (stuck, or facing the wrong way: it backs out and turns round); where to be across the
 * road (the racing line shifted by its lane, or a dodge: round a float ahead it's catching, round a
 * puddle it notices, onto a crate when its hand is empty); steering for a point ahead there (pure
 * pursuit: the arc through the point, as a turn rate); the speed for what's coming (each sample's
 * limit ahead, scaled by its pace, against how far it has to lift or brake for it); then what to use.
 *
 * It sees only what a player sees: floats (where, how fast, which way, flashing, Bubble Wrap,
 * finished), churns, puddles and crates. Its own hand is `me.item`; other floats are only ever read
 * through `Seen` (see `seen`), which has no hand. Its randomness is its own `rngStep` state.
 */

/** One CPU's memory: plain data. */
export interface Pilot {
  level: CpuLevel;
  /** How it drives: `SKILLS[level]`, copied (a measurement may change it). */
  skill: Skill;
  /** Its own random state (`rngStep`), apart from the world's. */
  rng: number;
  /** Its form this race: a share of its level's pace and cruising speed (1 at its best), drawn when it's made. */
  form: number;
  /** Ticks until it thinks again, and the input it holds until then. */
  wait: number;
  bits: number;
  /** Its offset from the racing line now, where it's easing to, and ticks until it picks another. */
  lane: number;
  laneTo: number;
  laneFor: number;
  /** A dodge: where across the road to be instead of its lane (units), and ticks it lasts. */
  dodge: number;
  dodgeFor: number;
  /** Ticks it has wanted to go and hardly moved; ticks left backing out, and the steering for it. */
  stuck: number;
  back: number;
  backSteer: number;
  /** Ticks it has held its pickup. */
  held: number;
  /** A mistake under way: ticks left, a steering error, and whether it lifted. */
  slip: number;
  slipSteer: number;
  slipLift: boolean;
  /** Ticks left of a pass under way: it pushes to the float's top speed to finish it. */
  passing: number;
}

/** What sets the levels apart. */
export interface Skill {
  /** Ticks between thoughts. */
  think: number;
  /** The share of the track's speed limit it drives to in bends, and of top speed on the straights. */
  pace: number;
  cruise: number;
  /** How far off its best a pilot's form may be (a share, drawn per race): equal CPUs aren't clones. */
  form: number;
  /** How far beyond where it ought to it brakes (units): late on the brakes. */
  late: number;
  /** How far off the racing line its lane wanders (units). */
  wander: number;
  /** Steering noise each thought (share of full lock). */
  wobble: number;
  /** Mistakes a minute: a moment's steering error or lift. */
  errors: number;
  /** The share of puddles it notices. */
  see: number;
  /** Whether it moves over for a float ahead it's catching, and steers for a full crate. */
  overtakes: boolean;
  /** Whether it judges pickups well: not at a flashing or wrapped float, Gold Tops only with room. */
  careful: boolean;
  /** Uses a pickup it has no reason for after holding it this long (seconds). */
  patience: number;
}

/** The levels' skills (measured: see the CPU drivers in CLAUDE.md). */
export const SKILLS: Record<CpuLevel, Skill> = {
  easy: {
    think: 8,
    pace: 0.9,
    cruise: 0.9,
    form: 0.04,
    late: 70,
    wander: 50,
    wobble: 0.3,
    errors: 6,
    see: 0.25,
    overtakes: false,
    careful: false,
    patience: 8,
  },
  normal: {
    think: 5,
    pace: 1.03,
    cruise: 0.96,
    form: 0.03,
    late: 25,
    wander: 26,
    wobble: 0.12,
    errors: 2,
    see: 0.85,
    overtakes: true,
    careful: false,
    patience: 10,
  },
  hard: {
    think: 3,
    pace: 1.15,
    cruise: 1,
    form: 0.01,
    late: 0,
    wander: 8,
    wobble: 0,
    errors: 0,
    see: 1,
    overtakes: true,
    careful: true,
    patience: 14,
  },
};

/** Hardly moving, wanting to go, for this long: stuck. Then it backs out for `BACK_TICKS`. */
const STUCK_TICKS = secs(0.7);
const BACK_TICKS = secs(0.6);
const STILL_SPEED = 40;
/** A float's lateral reach on the road for its centre, keeping a little off the verge. */
const EDGE = 6;
/** The decelerations it plans with: the brakes, and lifting off (rolling drag at a typical speed). */
const BRAKE_PLAN = TUNE.brake * 0.9;
/** Look this far ahead for the speed it needs (beyond the ground it covers before it thinks again). */
const SCAN = 420;
/** The share of the grip a bend's limit is worked out with (a pilot's pace scales it). */
const BEND_GRIP = 1;
/** A bend's curvature is judged over this many samples either side. */
const BEND_SPAN = 2;
/** It looks for a tow with this much flat-out road ahead, from a float this far across at most. */
const DRAFT_RUN = 500;
const DRAFT_ACROSS = 90;
/** Pulling out to pass, it pushes to its float's top speed for this long (seconds). */
const PASS_PUSH = 2.5;

function rand(p: Pilot): number {
  const r = rngStep(p.rng);
  p.rng = r.state;
  return r.value;
}

export function newPilot(level: CpuLevel, seed: number): Pilot {
  const p: Pilot = {
    level,
    skill: { ...SKILLS[level] },
    rng: seed >>> 0,
    form: 1,
    wait: 0,
    bits: 0,
    lane: 0,
    laneTo: 0,
    laneFor: 0,
    dodge: 0,
    dodgeFor: 0,
    stuck: 0,
    back: 0,
    backSteer: 0,
    held: 0,
    slip: 0,
    slipSteer: 0,
    slipLift: false,
    passing: 0,
  };
  p.form = 1 - rand(p) * p.skill.form;
  return p;
}

// ---------------------------------------------------------------------------------------------
// What a pilot sees of another float: never its hand.

/** Another float as a player sees it. */
interface Seen {
  slot: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  along: number;
  d: number;
  /** Flashing (can't be hit), and wrapped in Bubble Wrap: both show on screen. */
  flashing: boolean;
  wrapped: boolean;
}

const seenPool: Seen[] = Array.from({ length: 8 }, () => ({
  slot: 0,
  x: 0,
  y: 0,
  vx: 0,
  vy: 0,
  along: 0,
  d: 0,
  flashing: false,
  wrapped: false,
}));

/**
 * The other floats still racing, as a player sees them (written into a reused pool; returns how
 * many). The only place a pilot reads another float, and it copies no hand.
 */
function seen(world: World, slot: number): number {
  let n = 0;
  for (const o of world.karts) {
    if (!o || o.slot === slot || o.fin > 0) continue;
    const s = seenPool[n++];
    s.slot = o.slot;
    s.x = o.x;
    s.y = o.y;
    s.vx = o.vx;
    s.vy = o.vy;
    s.along = o.along;
    s.d = o.d;
    s.flashing = o.safe > 0;
    s.wrapped = o.shield > 0;
  }
  return n;
}

// ---------------------------------------------------------------------------------------------
// What a pilot works out once per track.

interface TrackNotes {
  /** The speed limit of each sample's bend on its own (the racing line's curvature, all the grip), without room to brake. */
  bend: Float64Array;
  /** From each sample, how far ahead the road stays flat out. */
  run: Float64Array;
}

const notes = new WeakMap<Track, TrackNotes>();

function notesFor(t: Track): TrackNotes {
  let n = notes.get(t);
  if (n) return n;
  const N = t.n;
  // The racing line's curvature over a few samples either side, as the grip allows (`BEND_GRIP`).
  const lx = new Float64Array(N);
  const ly = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    lx[i] = t.px[i] - t.ty[i] * t.line[i];
    ly[i] = t.py[i] + t.tx[i] * t.line[i];
  }
  const raw = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const a = (i - BEND_SPAN + N) % N;
    const c = (i + BEND_SPAN) % N;
    const ux = lx[i] - lx[a];
    const uy = ly[i] - ly[a];
    const vx = lx[c] - lx[i];
    const vy = ly[c] - ly[i];
    const wx = lx[c] - lx[a];
    const wy = ly[c] - ly[a];
    const den = Math.sqrt((ux * ux + uy * uy) * (vx * vx + vy * vy) * (wx * wx + wy * wy));
    const k = den > 0 ? Math.abs((2 * (ux * vy - uy * vx)) / den) : 0;
    raw[i] = k > 1e-9 ? Math.min(TUNE.topSpeed, Math.sqrt((TUNE.gripMax * BEND_GRIP) / k)) : TUNE.topSpeed;
  }
  const bend = new Float64Array(N);
  for (let i = 0; i < N; i++) bend[i] = Math.min(raw[(i - 1 + N) % N], raw[i], raw[(i + 1) % N]);
  const run = new Float64Array(N);
  const flat = TUNE.topSpeed * 0.97;
  let acc = 0;
  for (let pass = 0; pass < 2; pass++) {
    for (let i = N - 1; i >= 0; i--) {
      acc = t.vmax[i] >= flat ? acc + t.len[i] : 0;
      run[i] = acc;
    }
  }
  n = { bend, run };
  notes.set(t, n);
  return n;
}

// ---------------------------------------------------------------------------------------------
// Driving.

const aimPt: TrackPoint = { x: 0, y: 0, a: 0, seg: 0 };
const spillAt: Located = { seg: 0, t: 0, along: 0, d: 0, x: 0, y: 0 };

/** The input bits for this float this tick. */
export function drive(p: Pilot, world: World, slot: number): number {
  const k = world.karts[slot];
  if (!k || k.fin > 0) return 0;
  if (world.tick < world.go) return packInput(0, true, false, false);
  if (k.item !== ITEM_NONE) p.held++;
  else p.held = 0;
  if (--p.wait > 0) return p.bits;
  const skill = p.skill;
  const think = skill.think;
  p.wait = think;
  p.bits = thought(p, world, k, skill);
  return p.bits;
}

function thought(p: Pilot, world: World, k: Kart, skill: Skill): number {
  const t = world.track;
  const v = forwardSpeed(k);
  const think = skill.think;
  const reach = t.half - TUNE.radius - EDGE;

  // Backing out of trouble: hold it.
  if (p.back > 0) {
    p.back -= think;
    return packInput(p.backSteer, false, true, false);
  }

  // Facing the track: the nose against the road's way (positive: pointing to the right of it).
  const rel = wrapAngle(k.a - t.heading[k.seg]);

  // Stuck: wanting to go and hardly moving (not while spun out). Back out, nose coming round.
  if (k.spun <= 0 && speedOf(k) < STILL_SPEED) p.stuck += think;
  else p.stuck = 0;
  if (p.stuck >= STUCK_TICKS) {
    p.stuck = 0;
    p.back = BACK_TICKS;
    // Reversing turns the nose the other way: steer with the angle to bring it round to the track.
    p.backSteer = rel > 0 ? 1 : -1;
    return packInput(p.backSteer, false, true, false);
  }

  // Facing well away from the way (spun, or turned round): come round.
  if (Math.abs(rel) > 1.5 && k.spun <= 0) return turnRound(p, k, t, v, rel);

  // A new lane now and then, eased into.
  p.laneFor -= think;
  if (p.laneFor <= 0) {
    p.laneTo = (rand(p) * 2 - 1) * skill.wander;
    p.laneFor = secs(1.5 + rand(p) * 3);
  }
  const ease = 1.5 * think;
  p.lane += Math.max(-ease, Math.min(ease, p.laneTo - p.lane));

  // A mistake now and then (Easy and Normal): a moment's wrong steering, or a lift for nothing.
  if (p.slip > 0) p.slip -= think;
  else if (skill.errors > 0 && rand(p) < (skill.errors * think) / secs(60)) {
    p.slip = secs(0.3 + rand(p) * 0.6);
    p.slipLift = rand(p) < 0.4;
    p.slipSteer = p.slipLift ? 0 : (rand(p) < 0.5 ? -1 : 1) * (0.25 + rand(p) * 0.35);
  }

  // Where across the road: the line and its lane, unless dodging.
  const look = 80 + 0.38 * Math.max(0, v);
  const aimAlong = k.along + look;
  let want = sampleAt(t, t.line, aimAlong) + p.lane;
  let lift = false;
  if (p.dodgeFor > 0) p.dodgeFor -= think;
  const n = seen(world, k.slot);
  if (skill.overtakes) {
    draft(p, k, t, n, reach);
    lift = moveOver(p, k, t, v, want, n, reach);
  }
  avoidPuddles(p, world, k, t, want, skill, reach);
  if (skill.overtakes && k.item === ITEM_NONE && p.dodgeFor <= 0) {
    const c = crateLane(world, k, t, v);
    if (c !== null) {
      p.dodge = c;
      p.dodgeFor = think;
    }
  }
  if (p.dodgeFor > 0) want = p.dodge;
  want = Math.max(-reach, Math.min(reach, want));

  // Steer: the arc through the point ahead, as a turn rate for its speed.
  pointAt(t, aimAlong, want, aimPt);
  const off = angleTo(k, aimPt.x, aimPt.y);
  const dx = aimPt.x - k.x;
  const dy = aimPt.y - k.y;
  const dist = Math.sqrt(dx * dx + dy * dy) || 1;
  const fwd = Math.max(40, v);
  const rate = (2 * fwd * Math.sin(off)) / dist;
  const lock = Math.min(1, fwd / TUNE.turnFullSpeed);
  let steer = rate / (TUNE.turnRate * lock);
  if (skill.wobble > 0) steer += (rand(p) * 2 - 1) * skill.wobble;
  if (p.slip > 0) steer += p.slipSteer;
  steer = Math.max(-1, Math.min(1, steer));

  // Speed: the slowest it must be at any sample ahead, against the room to get down to it.
  let gas = true;
  let brake = false;
  if (p.passing > 0) p.passing -= think;
  const need = speedNeed(k, t, v, skill, p.passing > 0 ? 1 / skill.cruise : p.form);
  if (need === 2) {
    // Braking while steering would make the back slide: brake straight, or only lift.
    gas = false;
    if (Math.abs(steer) < 0.3) {
      brake = true;
      steer = 0;
    }
  } else if (need === 1 || lift || (p.slip > 0 && p.slipLift)) gas = false;

  return packInput(steer, gas, brake, wantsUse(p, world, k, skill, n, v));
}

/**
 * The speed it needs for what's coming: 0 gas, 1 lift, 2 brake. Each sample ahead has a limit (its
 * bend's, by the pilot's pace, and its cruising speed): it must be able to get down to it in the
 * room there is, less the ground it covers before it next thinks.
 */
function speedNeed(k: Kart, t: Track, v: number, skill: Skill, form: number): number {
  // (`form` is the share of its level's speeds it drives to; passing, it's enough for top speed.)
  if (v <= 0) return 0;
  const bend = notesFor(t).bend;
  // In a tow its float will go faster: so will it.
  const cruise = TUNE.topSpeed * skill.cruise * form * (1 + TOW.top * k.tow);
  const pace = skill.pace * form;
  const react = v * ((skill.think + 2) / 60);
  const v2 = v * v;
  let need = 0;
  let s = t.cum[k.seg] - k.along; // to the start of the segment it's on (≤ 0)
  for (let j = 0; s < SCAN + react; j++) {
    const i = wrapSeg(t, k.seg + j);
    const u = Math.min(cruise, bend[i] * pace);
    if (v > u) {
      const room = Math.max(0, s - react + skill.late);
      const liftDecel = TUNE.rollDrag + TUNE.linDrag * u;
      if (v2 > u * u + 2 * BRAKE_PLAN * room) return 2;
      if (v2 > u * u + 2 * liftDecel * room) need = 1;
    }
    s += t.len[i];
  }
  return need;
}

/** Facing well away from the track's way: turn round forwards with room, or backwards against a wall. */
function turnRound(p: Pilot, k: Kart, t: Track, v: number, rel: number): number {
  // Still going fast the wrong way: stop first.
  if (v > 160) return packInput(0, false, true, false);
  if (v < -60) return packInput(rel > 0 ? 1 : -1, false, true, false);
  // The wall in the way the nose points: the nose's sideways share against the room that side.
  const side = Math.sin(rel); // positive: pointing to the right of the track
  const room = side > 0 ? t.wall - k.d : t.wall + k.d;
  const ahead = Math.abs(side) > 0.2 ? room / Math.abs(side) : 1e9;
  if (ahead < 170) {
    // Back away from the wall, swinging the nose round to the track's way.
    p.back = secs(0.5);
    p.backSteer = rel > 0 ? 1 : -1;
    return packInput(p.backSteer, false, true, false);
  }
  return packInput(rel > 0 ? -1 : 1, v < 130, false, false);
}

/**
 * Looking for a tow: down a straight, with a float a little way ahead, it gets in line behind it
 * (`moveOver` pulls out to pass once it's close).
 */
function draft(p: Pilot, k: Kart, t: Track, n: number, reach: number): void {
  if (notesFor(t).run[k.seg] < DRAFT_RUN) return;
  let best = -1;
  let nearest = TOW.far + 80;
  for (let i = 0; i < n; i++) {
    const o = seenPool[i];
    const ahead = alongDelta(t, k.along, o.along);
    if (ahead < TOW.near + 20 || ahead >= nearest || Math.abs(o.d - k.d) > DRAFT_ACROSS) continue;
    nearest = ahead;
    best = i;
  }
  if (best < 0) return;
  p.dodge = Math.max(-reach, Math.min(reach, seenPool[best].d));
  p.dodgeFor = Math.max(p.dodgeFor, 1);
}

/**
 * Moving over for a float ahead it's catching: the side it's already taking, or the one nearer its
 * way when there's room both sides. Alongside, it keeps to its side rather than turn into it. With
 * no room either side it lifts rather than run into it (true).
 */
function moveOver(p: Pilot, k: Kart, t: Track, v: number, want: number, n: number, reach: number): boolean {
  let lift = false;
  const gap = 2 * TUNE.radius + 14;
  const near = 2 * TUNE.radius + 12;
  for (let i = 0; i < n; i++) {
    const o = seenPool[i];
    const ahead = alongDelta(t, k.along, o.along);
    if (ahead < -near || ahead > 320) continue;
    const mine = p.dodgeFor > 0 ? p.dodge : want;
    if (Math.abs(o.d - mine) >= gap) continue;
    let side: number;
    if (ahead <= near) {
      // Alongside: stay on the side it's on.
      side = k.d >= o.d ? 1 : -1;
    } else {
      const ov = o.vx * dcos(k.a) + o.vy * dsin(k.a);
      const closing = v - ov;
      // Not catching it, or not yet: nothing to do.
      // In a tow it pulls out late, to keep the tow as long as it can.
      if (closing < 10 || ahead > (k.tow > 0.5 ? TOW.near + 25 + closing : 60 + closing * 2)) continue;
      p.passing = secs(PASS_PUSH);
      if (p.dodgeFor > 0 && p.dodge !== o.d) side = p.dodge > o.d ? 1 : -1;
      else side = want >= o.d ? 1 : -1;
    }
    let to = o.d + side * gap;
    if (to > reach || to < -reach) {
      // No room that side: the other, if it's ahead and there's room there.
      const other = o.d - side * gap;
      if (ahead > near && other <= reach && other >= -reach) to = other;
      else {
        if (ahead > 0 && v - (o.vx * dcos(k.a) + o.vy * dsin(k.a)) > 10) lift = true;
        continue;
      }
    }
    p.dodge = to;
    p.dodgeFor = secs(0.5);
  }
  return lift;
}

/** Noticed puddles ahead on its way: go round, the side with more room. Puddles stay put, so a noticed one is noticed for good. */
function avoidPuddles(p: Pilot, world: World, k: Kart, t: Track, want: number, skill: Skill, reach: number): void {
  if (skill.see <= 0 || world.spills.length === 0) return;
  const fx = dcos(k.a);
  const fy = dsin(k.a);
  const clear = TUNE.radius + SPILL.radius + 12;
  for (const s of world.spills) {
    const rx = s.x - k.x;
    const ry = s.y - k.y;
    const fwd = rx * fx + ry * fy;
    if (fwd < 0 || fwd > 420) continue;
    if (rx * rx + ry * ry > 450 * 450) continue;
    if (!notices(p, s.id, skill.see)) continue;
    // A puddle its owner can still drive through is no danger to it.
    if (s.owner === k.slot && SPILL.life - s.life < SPILL.ownerSafe) continue;
    locate(t, s.x, s.y, wrapSeg(t, k.seg + Math.round(fwd / 30)), spillAt);
    const ahead = alongDelta(t, k.along, spillAt.along);
    if (ahead <= 0) continue;
    const mine = p.dodgeFor > 0 ? p.dodge : want;
    if (Math.abs(spillAt.d - mine) >= clear) continue;
    const left = spillAt.d - clear;
    const right = spillAt.d + clear;
    let to: number;
    if (left >= -reach && (right > reach || Math.abs(left - mine) <= Math.abs(right - mine))) to = left;
    else to = Math.min(reach, right);
    p.dodge = to;
    p.dodgeFor = secs(0.5);
  }
}

/** Whether this pilot noticed this puddle: fixed per puddle, from its own seed. */
function notices(p: Pilot, id: number, see: number): boolean {
  if (see >= 1) return true;
  let h = Math.imul(id ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(p.level.length + 7, 0xc2b2ae35);
  h ^= h >>> 13;
  h = Math.imul(h, 0x27d4eb2f);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296 < see;
}

/** Empty-handed, nearing a row of crates: the full crate nearest its way (null: none to aim at). */
function crateLane(world: World, k: Kart, t: Track, v: number): number | null {
  const crates = t.crates;
  let best: number | null = null;
  let bestDiff = Infinity;
  for (let i = 0; i < crates.length; i++) {
    const c = crates[i];
    const ahead = alongDelta(t, k.along, c.along);
    if (ahead < 20 || ahead > 120 + 0.5 * v) continue;
    if (world.pads[i].refill > 0) continue;
    const diff = Math.abs(c.d - k.d);
    if (diff < PAD.reach - 4) return null; // On its way already.
    if (diff < bestDiff) {
      bestDiff = diff;
      best = c.d;
    }
  }
  return best !== null && bestDiff < 90 ? best : null;
}

// ---------------------------------------------------------------------------------------------
// Pickups.

/** Whether to use what it holds now. */
function wantsUse(p: Pilot, world: World, k: Kart, skill: Skill, n: number, v: number): boolean {
  if (k.item === ITEM_NONE || k.spun > 0) return false;
  // A press: let go of the button if it's held.
  if (p.bits & 4) return false;
  const t = world.track;
  const bored = p.held >= secs(skill.patience);
  switch (k.item) {
    case ITEM_BOOST: {
      // On a straight: flat out for the next stretch. Careful levels also fire it to get going
      // again after a hit, with the road ahead open enough.
      const run = notesFor(t).run[k.seg];
      if (run >= (skill.careful ? 1300 : 900)) return true;
      if (skill.careful && v < 300 && run >= 500) return true;
      return bored && run >= 400;
    }
    case ITEM_CHURN: {
      // A float ahead within reach (careful levels: one it can hit).
      const far = skill.careful ? 1300 : 1800;
      for (let i = 0; i < n; i++) {
        const o = seenPool[i];
        if (skill.careful && (o.flashing || o.wrapped)) continue;
        const ahead = alongDelta(t, k.along, o.along);
        if (ahead > CHURN.ahead + 30 && ahead < far) return true;
      }
      return bored;
    }
    case ITEM_SPILL: {
      // A float close behind on its line.
      for (let i = 0; i < n; i++) {
        const o = seenPool[i];
        if (skill.careful && o.flashing) continue;
        const behind = alongDelta(t, o.along, k.along);
        if (behind > 40 && behind < 380 && (!skill.careful || Math.abs(o.d - k.d) < 70)) return true;
      }
      // After a while, on the racing line into a bend.
      if (p.held >= secs(skill.patience * 0.5)) {
        const onLine = Math.abs(k.d - sampleAt(t, t.line, k.along)) < 30;
        if (onLine && notesFor(t).run[k.seg] < 200) return true;
      }
      return bored;
    }
    case ITEM_SHIELD: {
      // A churn coming up behind.
      for (const c of world.churns) {
        if (c.owner === k.slot) continue;
        const behind = alongDelta(t, c.along, k.along);
        if (behind > 0 && behind < 800) return true;
      }
      return bored;
    }
  }
  return false;
}
