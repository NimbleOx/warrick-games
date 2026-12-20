import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { datan2, dsin, wrapAngle } from "@warrick/kit/shared/dmath";
import { rngStep } from "@warrick/kit/shared/rng";
import { secs } from "./constants";
import { firstObstacle, iceAt, MAX_OBSTACLE_R, pointAt, sampleAt, segAt, type Course, type CoursePoint } from "./courses";
import { AIR, angleTo, dist, forwardSpeed, isFlying, packInput, speedOf, TOW, TUNE, type Sled, type World } from "./sim";

/**
 * CPU riders. A pilot thinks every few ticks and holds its input between.
 *
 * Before the race, once per course (`plan`), a line of its own: the smoothest line (least curvature,
 * eased coarse to fine) that keeps on the piste, `PLAN_CLEAR` clear of every obstacle by the side the
 * course's way passes it, and (for Normal and Hard) through every gate and kicker, flying straight on
 * from a kicker's lip as far as a tucked sled flies; and at each sample the fastest that line can be
 * taken, from its curvature against full grip, less the slope's sideways pull, ice's grip on ice.
 *
 * Each thought, in order:
 *
 * 1. Tumbling: nothing answers.
 * 2. In the air: line the nose up with the way it's travelling (off by its landing error), for a
 *    straight landing.
 * 3. Getting going: stopped, stuck or turned round, it steers for its line just ahead (round the
 *    side of whatever is in the way) and paddles; pressed against something beside it, straight
 *    down the run from where it is.
 * 4. Where across the run to be: its line plus its lane, which wanders (off the start, the lane it's
 *    in on the grid for a while); then, last one wins, a gate,
 *    kicker or patch of ice ahead worth going for (`aims`: only if it can get there, in a gentle
 *    bend, with nothing in the line to it; ice: on it straight, or off it in a bend); traffic (a
 *    sled ahead to tow behind, to pass, or to tuck in beside the tail of rather than run into: only
 *    where the bends ahead leave room);
 *    near its limit, no more than a little across from where it is; and its line itself if an
 *    obstacle it notices stands in that line. The point it steers for comes in until the straight
 *    line to it is clear.
 * 5. A hop over a log (or, timed, a rock) that both where it's heading and where it means to be
 *    run into (`hops`, `rocks`).
 * 6. The speed for what's coming: each sample's limit ahead by its pace, against the room to slow
 *    for it (braking done before it turns in): tucked when there's room (unless it's sitting up for
 *    a spell, `tuck`, or faster than it likes, `cruise`; but always in a tow), the brake to slow a
 *    lot (or about to run into a sled it can't pass; or, Easy, well over the speed it likes, `heels`).
 * 7. Steering for a point ahead (pure pursuit: the arc through the point, as a turn rate); on ice it
 *    hardly steers; never steering and braking at once (that slides it).
 *
 * It sees only what a player sees: the course and the sleds (where, how fast, which way, in the air,
 * tumbling, finished). Its randomness is its own `rngStep` state, never `Math.random`, so a race of
 * CPUs repeats from its seeds. It copes with any state it's handed (a dropped-out player's sled
 * mid-race, a recovered race): every counter is only ever counted down or reset.
 */

/** One CPU's memory: plain data. */
export interface Pilot {
  level: CpuLevel;
  /** How it rides: `SKILLS[level]`, copied (a measurement may change it). */
  skill: Skill;
  /** Its own random state (`rngStep`), apart from the world's; and the seed it was made with (what it notices hangs on it). */
  rng: number;
  seed: number;
  /** Its form this race: a share of its level's pace (1 at its best), drawn when it's made. */
  form: number;
  /** Ticks until it thinks again, and the input it holds until then. */
  wait: number;
  bits: number;
  /** Its offset from its line now, where it's easing to, and ticks until it picks another. */
  lane: number;
  laneTo: number;
  laneFor: number;
  /** Set by an obstacle it notices in its line: follow its own line (no lane, no detour) for this many ticks. */
  onWay: number;
  /** Ticks it has been nearly still; ticks left getting going again. */
  stuck: number;
  unstick: number;
  /** A mistake under way: ticks left, a steering error, and whether it sat up out of the tuck. */
  slip: number;
  slipSteer: number;
  slipLift: boolean;
  /** Sitting up for a spell (`Skill.tuck`): ticks left. */
  sitUp: number;
  /** In the air: whether it has drawn this flight's landing error, and the error (radians). */
  flying: boolean;
  landErr: number;
  /** A pass under way: the sled it's passing, which side (−1 left, 1 right), ticks left. */
  passSlot: number;
  passSide: number;
  passing: number;
}

/** What sets the levels apart. */
export interface Skill {
  /** Ticks between thoughts. */
  think: number;
  /** The share of its line's bend limits it rides to. */
  pace: number;
  /** It tucks only below this share of the speed a tuck holds on the slope it's on: the loose levels sit up at speed. */
  cruise: number;
  /** Above this share of it (out of a tow and a burst), it drags its heels as well: Easy, nervous of speed. */
  heels: number;
  /** The share of the time it holds a tuck it could hold (the rest it sits up, in spells of about a second). */
  tuck: number;
  /** How far off its best a pilot's form may be (a share, drawn per race): equal CPUs aren't clones. */
  form: number;
  /** How far beyond where it ought to it brakes (units): late on the brakes. */
  late: number;
  /** How far off its line its lane wanders (units). Past about 40 it can clip an obstacle its line avoids. */
  wander: number;
  /** Steering noise each thought (share of full lock). */
  wobble: number;
  /** Mistakes a minute: a moment's steering error or sitting up. */
  errors: number;
  /** The share of obstacles in its line it notices (and keeps to its own line for). */
  see: number;
  /** Whether it hops a log it's about to hit. */
  hops: boolean;
  /** Whether it times a hop over a rock it's about to hit. */
  rocks: boolean;
  /** The share of gates and kickers it goes for (fixed per feature and pilot), and whether it reads ice. */
  aims: number;
  ice: boolean;
  /** How far off straight it may line up a landing (radians, either way, drawn per flight). */
  landing: number;
  /** Whether it looks for tows and pulls out to pass (otherwise it only keeps clear of a sled it's catching). */
  overtakes: boolean;
}

/** The levels' skills (measured: see "CPU riders" in CLAUDE.md). */
export const SKILLS: Record<CpuLevel, Skill> = {
  easy: {
    think: 8,
    pace: 0.82,
    cruise: 0.84,
    heels: 0.88,
    tuck: 0.8,
    form: 0.04,
    late: 60,
    wander: 34,
    wobble: 0.25,
    errors: 6,
    see: 0.85,
    hops: false,
    rocks: false,
    aims: 0,
    ice: false,
    landing: 0.5,
    overtakes: false,
  },
  normal: {
    think: 5,
    pace: 0.95,
    cruise: 0.92,
    heels: 9,
    tuck: 0.8,
    form: 0.03,
    late: 20,
    wander: 24,
    wobble: 0.1,
    errors: 2,
    see: 0.95,
    hops: true,
    rocks: false,
    aims: 0.6,
    ice: false,
    landing: 0.15,
    overtakes: true,
  },
  hard: {
    think: 3,
    pace: 1.03,
    cruise: 1,
    heels: 9,
    tuck: 1,
    form: 0.01,
    late: 0,
    wander: 8,
    wobble: 0,
    errors: 0,
    see: 1,
    hops: true,
    rocks: true,
    aims: 1,
    ice: true,
    landing: 0,
    overtakes: true,
  },
};

/** Nearly still for this long: stuck. Then it steers down the run and paddles for `UNSTICK_TICKS`. */
const STILL_SPEED = 40;
const STUCK_TICKS = secs(0.5);
const UNSTICK_TICKS = secs(1.2);
/** Getting going again, it steers for a point this far down the run, and this far aside to get round what's in the way. */
const UNSTICK_LOOK = 60;
const UNSTICK_SIDE = 90;
/** Pointing further than this off the run's way (radians): turn round first. */
const TURNED = 1.2;
/** The brakes it plans with: a share of them. */
const BRAKE_PLAN = TUNE.brake * 0.85;
/** Above this share of the bend's limit where it is, it moves across its line no more than `HOLD_MOVE` (and up to twice that further below the limit). */
const HOLD_NEAR = 0.85;
const HOLD_MOVE = 20;
/** A bend whose limit is under this share more than its speed is one it turns in for (and can't brake in). */
const TURN_IN = 1.1;
/** It means to be done braking this far before a bend's limit (it can't brake once it's steering hard). */
const BRAKE_EARLY = 150;
/** It looks this far ahead for the speed it needs (beyond the ground it covers before it thinks again). */
const SCAN = 2200;
/** No bend limit is above this (faster than a burst). */
const CORNER_CAP = 1400;
/** Its line keeps this far clear of an obstacle (beyond touching), and is eased this many times. */
const PLAN_CLEAR = 28;
const PLAN_PASSES = 200;
/** Through a kicker's flight (at the speed a tuck holds there) the line keeps within this of where it left the lip. */
const FLIGHT_HOLD = 12;
/** How much of the slope's sideways pull, crossing the run on its line, it allows for in a bend's limit. */
const PULL_SHARE = 2;
/** Braking while steering slides the back round: steering less than this waits while it brakes; more, and it sits up instead of braking. */
const BRAKE_STEER = 0.3;
/** The most it moves across for a feature, per unit along (a little under the way's own `WAY_SLOPE`). */
const AIM_SLOPE = 0.3;
/** Clear of an obstacle by this much beyond touching, in its planning (more for a feature, off its way). */
const CLEAR = 14;
const AIM_CLEAR = 30;
/** It leaves its line for a gate or kicker only where the run bends no sharper than this (radius, units). */
const AIM_BEND = 2500;
/** Off the start, it holds its grid lane this long. */
const START_LANE = secs(4);
/** Catching a sled in its line, it acts this many seconds of closing speed (plus a gap) before it would touch; and brakes within this many, with nowhere to go. */
const CLOSE_LOOK = 0.6;
const CLOSE_BRAKE = 0.4;
/** In a tow this strong it holds a tuck, whatever its spells and cruising speed (a tow helps only a tucked sled): `overtakes`. */
const TOW_TUCK = 0.3;
/** It moves across for a tow only to a sled at most this far off where it means to be. */
const TOW_REACH = 110;
/** Not passing (no room), it tucks in this far across from the tail of the sled it's caught. */
const TAIL_GAP = 2 * TUNE.radius + 6;
/** Passing: this far across from the sled it passes (centre to centre). */
const PASS_GAP = 2 * TUNE.radius + 26;
/** Pure pursuit: the point it steers for is this far ahead, plus this much a unit of speed. */
const LOOK_BASE = 70;
const LOOK_PER = 0.34;
/** It leaves its line (to pass or for a tow) only where every bend limit ahead is this much above its speed. */
const OPEN_MARGIN = 1.25;
/** A bend sharper than this (radius, units) is one to keep off ice in. */
const ICE_BEND = 4000;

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
    seed: seed >>> 0,
    form: 1,
    wait: 0,
    bits: 0,
    lane: 0,
    laneTo: 0,
    laneFor: 0,
    onWay: 0,
    stuck: 0,
    unstick: 0,
    slip: 0,
    slipSteer: 0,
    slipLift: false,
    sitUp: 0,
    flying: false,
    landErr: 0,
    passSlot: -1,
    passSide: 0,
    passing: 0,
  };
  p.form = 1 - rand(p) * p.skill.form;

  return p;
}

const aimPt: CoursePoint = { x: 0, y: 0, a: 0, seg: 0 };

/** Its line (`plan`) at a distance along the run. */
const wayAt = (c: Course, along: number): number => sampleAt(c, cur.line, along);

/** The plan of the pilot thinking now (set at the top of each thought). */
let cur: Plan = { line: new Float64Array(0), lim: new Float64Array(0) };

/** The input bits for this sled this tick. */
export function drive(p: Pilot, world: World, slot: number): number {
  const s = world.sleds[slot];
  if (!s || s.fin > 0) return 0;
  if (world.tick < world.go) return 0;
  if (--p.wait > 0) return p.bits;
  p.wait = p.skill.think;
  p.bits = thought(p, world, s, p.skill);
  return p.bits;
}

const clamp1 = (v: number): number => Math.max(-1, Math.min(1, v));
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/** Speed along the run (positive down it) and across it (positive to the right), on the segment it's on. */
const alongSpeed = (s: Sled, c: Course): number => s.vx * c.tx[s.seg] + s.vy * c.ty[s.seg];
const acrossSpeed = (s: Sled, c: Course): number => -s.vx * c.ty[s.seg] + s.vy * c.tx[s.seg];

function thought(p: Pilot, world: World, s: Sled, skill: Skill): number {
  const c = world.course;
  cur = plan(c, skill.aims > 0);
  const think = skill.think;
  const v = forwardSpeed(s);

  // Tumbling: nothing answers.
  if (s.spun > 0) {
    p.passing = 0;
    return 0;
  }

  // In the air: point the way it's travelling (off by this flight's error), for a straight landing.
  if (isFlying(s)) {
    if (!p.flying) {
      p.flying = true;
      p.landErr = (rand(p) * 2 - 1) * skill.landing;
    }
    const off = wrapAngle(datan2(s.vy, s.vx) + p.landErr - s.a);
    return packInput(clamp1(off * 4), false, false, false);
  }
  p.flying = false;

  // Stopped, stuck or turned round: steer down the run and paddle.
  const rel = wrapAngle(s.a - c.heading[s.seg]);
  if (speedOf(s) < STILL_SPEED) p.stuck += think;
  else p.stuck = 0;
  if (p.stuck >= STUCK_TICKS) {
    p.stuck = 0;
    p.unstick = UNSTICK_TICKS;
  }
  if (p.unstick > 0) p.unstick -= think;
  if (p.unstick > 0 || Math.abs(rel) > TURNED) {
    p.passing = 0;
    // A point close ahead on its line: against a log or a bank, that turns it to slide along and off it.
    // If an obstacle stands between, a clear way round it (if none is, its line all the same).
    // Pressed against something beside it with nothing in front (the end of a log, with its line lying
    // through the log): straight down the run from where it is, which slides it off.
    const reach = c.half - TUNE.radius - 16;
    const ahead = s.along + UNSTICK_LOOK;
    const line = clamp(wayAt(c, ahead), -reach, reach);
    let to = line;
    if (pressedBeside(c, s, ahead)) {
      const edge = c.wall - TUNE.radius - 8;
      to = clamp(s.d, -edge, edge);
    } else if (!chordClear(c, s, ahead, line)) {
      const near = clamp(s.d - UNSTICK_SIDE, -reach, reach);
      const far = clamp(s.d + UNSTICK_SIDE, -reach, reach);
      const [first, second] = line < s.d ? [near, far] : [far, near];
      to = chordClear(c, s, ahead, first) ? first : chordClear(c, s, ahead, second) ? second : line;
    }
    pointAt(c, ahead, to, aimPt);
    const off = angleTo(s, aimPt.x, aimPt.y);
    return packInput(clamp1(off * 3), speedOf(s) < 250, v < -30, false);
  }

  // Off the start it holds the lane it's in on the grid for a while (the field fans out rather than
  // queueing for one line), then eases back to its own.
  if (world.tick - world.go <= think) {
    p.lane = p.laneTo = s.d - wayAt(c, s.along);
    p.laneFor = START_LANE;
  }
  // A new lane now and then, eased into.
  p.laneFor -= think;
  if (p.laneFor <= 0) {
    p.laneTo = (rand(p) * 2 - 1) * skill.wander;
    p.laneFor = secs(1.5 + rand(p) * 3);
  }
  const ease = 1.2 * think;
  p.lane += clamp(p.laneTo - p.lane, -ease, ease);

  // A mistake now and then: a moment's wrong steering, or sitting up for nothing.
  if (p.slip > 0) p.slip -= think;
  else if (skill.errors > 0 && rand(p) < (skill.errors * think) / secs(60)) {
    p.slip = secs(0.3 + rand(p) * 0.6);
    p.slipLift = rand(p) < 0.4;
    p.slipSteer = p.slipLift ? 0 : (rand(p) < 0.5 ? -1 : 1) * (0.2 + rand(p) * 0.3);
  }
  // Sitting up for a spell: about a second each, as often as its `tuck` share leaves room for.
  if (p.sitUp > 0) p.sitUp -= think;
  else if (skill.tuck < 1) {
    const back = think / secs(1.1);
    if (rand(p) < (back * (1 - skill.tuck)) / skill.tuck) p.sitUp = secs(0.6 + rand(p));
  }

  // Where across the run: its line and its lane, then a feature to go for, then traffic; and back to
  // its line itself if an obstacle it notices stands in that line.
  const reach = c.half - TUNE.radius - 16;
  const look = LOOK_BASE + LOOK_PER * Math.max(0, v);
  let aimAlong = s.along + look;
  if (p.onWay > 0) p.onWay -= think;
  let laneOff = p.onWay > 0 ? 0 : p.lane;
  let want = wayAt(c, aimAlong) + laneOff;
  let keep = false;
  let free = true;
  if (p.onWay <= 0) {
    const f = feature(p, c, s, v, want, skill);
    if (f.along > 0) {
      want = f.d;
      keep = true;
      free = false;
      // Close to a kicker: be straight at the lip, so the aim point lies just beyond it.
      if (f.kicker && f.along - s.along < look + 120) aimAlong = Math.max(aimAlong, f.along + 60);
    }
  }
  const t = traffic(p, world, s, v, want, reach, skill);
  if (t.moved) {
    want = t.d;
    free = false;
  }
  want = clamp(want, -reach, reach);
  // Near the limit in a bend, off its line, it can't cut back across to it: it holds a line beside it and rejoins later.
  const here = cur.lim[s.seg] * skill.pace;
  if (v > here * HOLD_NEAR) {
    const most = HOLD_MOVE * Math.max(0, 1 - (v - here * HOLD_NEAR) / (here * (1 - HOLD_NEAR) + 1));
    const off = wayAt(c, aimAlong) - wayAt(c, s.along);
    const held = clamp(want, s.d + off - HOLD_MOVE - most, s.d + off + HOLD_MOVE + most);
    if (held !== want) free = false;
    want = held;
  }
  // An obstacle it notices in that line: back to its own line, whatever it costs.
  if (avoid(p, c, s, v, want, skill)) {
    laneOff = 0;
    want = clamp(wayAt(c, aimAlong), -reach, reach);
    keep = false;
    free = true;
    p.passing = 0;
  }
  // Not cutting a corner through an obstacle: the point comes in until the straight line to it is clear.
  for (let k = 0; k < 3 && !chordClear(c, s, aimAlong, want); k++) {
    aimAlong = s.along + Math.max(40, (aimAlong - s.along) * 0.5);
    if (free) want = clamp(wayAt(c, aimAlong) + laneOff, -reach, reach);
  }
  const hop = hopNeeded(c, s, v, want, skill);

  // Speed: tucked, sitting up, or braking, for the slowest it must be ahead.
  const pass = p.passing > 0;
  const need = speedNeed(s, c, v, skill, p.form * (pass ? 1.03 : 1));
  // Faster than it likes to go (`cruise`): it sits up, and well over it, drags its heels too (not in a burst: that would end it).
  const top = tucked(c, s);
  let tuck =
    need === 0 &&
    (pass || (skill.overtakes && s.tow > TOW_TUCK) || ((skill.cruise >= 1 || v < skill.cruise * top) && p.sitUp <= 0)) &&
    !(p.slip > 0 && p.slipLift) &&
    !t.lift;
  let brake = need === 2 || t.brake || (!pass && s.boost === 0 && s.tow < 0.3 && v > skill.heels * top);

  // Steer: the arc through the point ahead, as a turn rate for its speed (tucked turns less).
  pointAt(c, aimAlong, want, aimPt);
  const off = angleTo(s, aimPt.x, aimPt.y);
  const dx = aimPt.x - s.x;
  const dy = aimPt.y - s.y;
  const dist = Math.sqrt(dx * dx + dy * dy) || 1;
  const fwd = Math.max(60, v);
  const rate = (2 * fwd * dsin(off)) / dist;
  const onIce = iceAt(c, s.along, s.d) >= 0;
  const lock = Math.max(TUNE.turnMin, Math.min(1, fwd / TUNE.turnFullSpeed)) * (onIce ? TUNE.iceTurn : 1);
  let steer = rate / (TUNE.turnRate * lock * (tuck ? TUNE.tuckTurn : 1));
  if (tuck && Math.abs(steer) > 0.9 && v > 200) {
    // Tucked it can't turn hard enough: sit up.
    tuck = false;
    steer = rate / (TUNE.turnRate * lock);
  }
  // On ice, reading it: hardly steer (it can't turn there, and carving only costs speed).
  if (onIce && skill.ice && Math.abs(off) < 0.25) steer = 0;
  if (skill.wobble > 0) steer += (rand(p) * 2 - 1) * skill.wobble * (keep ? 0.5 : 1);
  if (p.slip > 0) steer += p.slipSteer;
  steer = clamp1(steer);
  // Braking while steering at all slides the back round (`brakeGrip`): brake straight, letting a
  // small correction wait, or sit up instead.
  if (brake && v > TUNE.slideSpeed) {
    if (Math.abs(steer) < BRAKE_STEER) steer = 0;
    else brake = false;
  }
  return packInput(steer, tuck, brake, hop);
}

/** The speed a tuck holds on the slope it's on (on the piste, out of a tow; never below a crawl's paddle). */
function tucked(c: Course, s: Sled): number {
  const pull = TUNE.gravity * sampleAt(c, c.grade, s.along) - TUNE.friction;
  return Math.max(300, Math.sqrt(Math.max(0, pull) / TUNE.tuckDrag));
}

/** A feature to go for: where (`along`, 0 for none) and at what offset. */
const featureOut = { along: 0, d: 0, kicker: false };

/**
 * A gate or kicker ahead worth going for (as many as its `aims` share: fixed per feature and
 * pilot), and ice reading it (`ice`): kept off in a bend, ridden straight on a straight. Only one it
 * can reach (moving across no faster than `AIM_SLOPE`) with nothing in the line to it.
 */
function feature(p: Pilot, c: Course, s: Sled, v: number, path: number, skill: Skill): typeof featureOut {
  featureOut.along = 0;
  featureOut.kicker = false;
  const R = TUNE.radius;
  const range = 200 + Math.max(0, v) * 2;
  const end = s.along + range;
  let best = Infinity;
  if (skill.aims > 0) {
    for (let i = 0; i < c.gates.length; i++) {
      const g = c.gates[i];
      const ahead = g.along - s.along;
      if (ahead < 0 || g.along > end || ahead >= best || !notices(p, 100 + i, skill.aims)) continue;
      const d = clamp(path, g.d - g.half + R, g.d + g.half - R);
      if (Math.abs(d - s.d) > AIM_SLOPE * ahead + 10 || bent(c, s.along, g.along) || !clear(c, s, g.along + 60, d, AIM_CLEAR))
        continue;
      best = ahead;
      featureOut.along = g.along;
      featureOut.d = d;
      featureOut.kicker = false;
    }
    for (let i = 0; i < c.kickers.length; i++) {
      const k = c.kickers[i];
      const ahead = k.end - s.along;
      if (ahead < 0 || k.end > end || ahead >= best || !notices(p, 200 + i, skill.aims)) continue;
      // Well inside the ramp, so a little drift still takes off.
      const d = clamp(path, k.d - k.half + 2 * R, k.d + k.half - 2 * R);
      if (
        Math.abs(d - s.d) > AIM_SLOPE * (ahead - 60) + 10 ||
        bent(c, s.along, k.end + 200) ||
        !clear(c, s, k.end + 60, d, AIM_CLEAR)
      )
        continue;
      best = ahead;
      featureOut.along = k.end;
      featureOut.d = d;
      featureOut.kicker = true;
    }
  }
  if (skill.ice) {
    for (let i = 0; i < c.ice.length; i++) {
      const ice = c.ice[i];
      const ahead = ice.from - s.along;
      if (ice.to < s.along || ice.from > end || ahead >= best) continue;
      const bent = bendAt(c, ice.from, ice.to) * ICE_BEND > 1;
      let d: number;
      if (bent) {
        // Off it: the near side, if there's room on the piste, else nothing to be done.
        if (Math.abs(path - ice.d) > ice.half + R) continue;
        const left = ice.d - ice.half - R - 10;
        const right = ice.d + ice.half + R + 10;
        const reach = c.half - R - 16;
        d = path < ice.d ? (left >= -reach ? left : right) : right <= reach ? right : left;
        if (d < -reach || d > reach) continue;
      } else {
        // On it, straight across: where its line leaves it, held from where it comes on.
        if (ahead < 0) continue;
        d = clamp(wayAt(c, ice.to + 100), ice.d - ice.half + R, ice.d + ice.half - R);
      }
      if (Math.abs(d - s.d) > AIM_SLOPE * Math.max(0, ahead) + 10 || !clear(c, s, ice.to + 60, d, AIM_CLEAR)) continue;
      best = ahead;
      featureOut.along = Math.max(s.along, ice.from);
      featureOut.d = d;
      featureOut.kicker = false;
    }
  }
  return featureOut;
}

/** Whether the run bends too sharply between two distances along to leave its line for a feature. */
const bent = (c: Course, from: number, to: number): boolean => bendAt(c, from, to) * AIM_BEND > 1;

/** The sharpest the run bends between two distances along (1/radius). */
function bendAt(c: Course, from: number, to: number): number {
  let k = 0;
  const end = Math.min(c.n - 1, segAt(c, to) + 1);
  for (let i = Math.max(0, segAt(c, from) - 1); i <= end; i++) k = Math.max(k, Math.abs(c.curv[i]));
  return k;
}

/**
 * Whether the line from where it is now across to offset `d` (moving across at `AIM_SLOPE`, then
 * holding it) is clear of obstacles as far as `until` along.
 */
function clear(c: Course, s: Sled, until: number, d: number, margin = CLEAR): boolean {
  const R = TUNE.radius;
  const ramp = Math.max(60, Math.abs(d - s.d) / AIM_SLOPE);
  const list = c.obstacles;
  for (let i = firstObstacle(c, s.along); i < list.length && list[i].along <= until; i++) {
    const o = list[i];
    const u = Math.min(1, (o.along - s.along) / ramp);
    const at = s.d + (d - s.d) * u;
    if (Math.abs(o.d - at) < o.r + R + margin) return false;
  }
  return true;
}

/** Whether the run ahead (the next 1.5 s or so) bends gently enough at this speed to leave its line: every bend limit well above it. */
function open(c: Course, along: number, v: number): boolean {
  const lim = cur.lim;
  const end = segAt(c, along + 200 + 1.5 * Math.max(0, v));
  for (let i = segAt(c, along); i <= end; i++) if (lim[i] < v * OPEN_MARGIN) return false;
  return true;
}

/** Whether the straight line from the sled to a point ahead (along, d) misses every obstacle it isn't above. */
function chordClear(c: Course, s: Sled, along: number, d: number): boolean {
  const R = TUNE.radius;
  const span = Math.max(1, along - s.along);
  const list = c.obstacles;
  for (let i = firstObstacle(c, s.along); i < list.length && list[i].along <= along; i++) {
    const o = list[i];
    const at = s.d + ((d - s.d) * (o.along - s.along)) / span;
    if (Math.abs(o.d - at) < o.r + R + 4) return false;
  }
  return true;
}

/**
 * Whether the sled is touching an obstacle that's beside it (not in its way down the run), with none
 * in its way as far as `along`: then straight down the run slides it off, where a turn across the
 * run would press it on.
 */
function pressedBeside(c: Course, s: Sled, along: number): boolean {
  const R = TUNE.radius;
  const list = c.obstacles;
  let touching = false;
  for (let i = firstObstacle(c, s.along - MAX_OBSTACLE_R - R - 4); i < list.length && list[i].along <= along; i++) {
    const o = list[i];
    const across = Math.abs(o.d - s.d);
    const inWay = across < o.r + R - 4;
    if (inWay && o.along >= s.along) return false;
    if (!inWay && dist(o.x, o.y, s.x, s.y) < o.r + R + 3) touching = true;
  }
  return touching;
}

const trafficOut = { moved: false, d: 0, lift: false, brake: false };

/**
 * Other sleds. A pass under way holds its side until it's by. Catching a sled in its line, it pulls
 * out to pass (`overtakes`: the side it's already on, or the one with more room, if the line there
 * is clear) or else moves aside or sits up. Looking for a tow (`overtakes`, at speed): the nearest
 * sled a little ahead, in line behind it. Alongside one, it doesn't turn into it.
 */
function traffic(p: Pilot, world: World, s: Sled, v: number, want: number, reach: number, skill: Skill): typeof trafficOut {
  const c = world.course;
  const R = TUNE.radius;
  trafficOut.moved = false;
  trafficOut.lift = false;
  trafficOut.brake = false;
  const mine = alongSpeed(s, c);

  // The nearest sled ahead in its line (now or where it's heading), and one to tow behind.
  const wide = open(c, s.along, v);

  if (p.passing > 0) {
    p.passing -= skill.think;
    const o = p.passSlot >= 0 ? world.sleds[p.passSlot] : null;
    if (!o || o.fin > 0 || o.spun > 0 || s.along > o.along + 2 * R + 10 || !wide) p.passing = 0;
    else {
      trafficOut.moved = true;
      trafficOut.d = clamp(o.d + p.passSide * PASS_GAP, -reach, reach);
      return trafficOut;
    }
  }

  let block: Sled | null = null;
  let blockAhead = Infinity;
  let tow: Sled | null = null;
  let towAhead = Infinity;
  for (const o of world.sleds) {
    if (!o || o === s || o.fin > 0) continue;
    const ahead = o.along - s.along;
    if (ahead < -2 * R || ahead > 600) continue;
    const across = o.d - s.d;
    if (Math.abs(ahead) < 2 * R + 4 && Math.abs(across) < PASS_GAP + 10 && wide) {
      // Alongside, where there's room to: don't turn into it.
      if (across > 0 && want > o.d - PASS_GAP) want = o.d - PASS_GAP;
      else if (across < 0 && want < o.d + PASS_GAP) want = o.d + PASS_GAP;
      trafficOut.moved = true;
      trafficOut.d = want;
      continue;
    }
    if (ahead <= 0) continue;
    if (isFlying(o) && o.z > TUNE.bumpHeight) continue;
    const inLine = Math.abs(across) < 2 * R + 12 || Math.abs(o.d - want) < 2 * R + 12;
    if (inLine && ahead < blockAhead) {
      block = o;
      blockAhead = ahead;
    }
    if (ahead >= TOW.near && ahead < towAhead && Math.abs(across) < 140) {
      tow = o;
      towAhead = ahead;
    }
  }

  if (block) {
    const closing = mine - alongSpeed(block, c);
    if (closing > 10 && blockAhead < 2 * R + 30 + closing * CLOSE_LOOK) {
      // Catching it: pass on the side it's already on, or the side with more room, if that's clear.
      const sides = s.d >= block.d ? [1, -1] : [-1, 1];
      // Not off its line in a bend it's taking near the limit (it couldn't hold the other line), nor
      // (not overtaking) when its own line already misses it.
      if (!wide || (!skill.overtakes && Math.abs(want - block.d) > 2 * R + 6)) sides.length = 0;
      for (const side of sides) {
        const d = block.d + side * PASS_GAP;
        if (d < -reach || d > reach || !clear(c, s, block.along + 200, d)) continue;
        trafficOut.moved = true;
        trafficOut.d = d;
        if (skill.overtakes) {
          p.passing = secs(3);
          p.passSlot = block.slot;
          p.passSide = side;
        }
        return trafficOut;
      }
      // No room to pass: beside its tail, just clear of it, if that's clear (not in a bend near its limit).
      for (const side of wide ? (s.d >= block.d ? [1, -1] : [-1, 1]) : []) {
        const d = block.d + side * TAIL_GAP;
        if (d < -reach || d > reach || !clear(c, s, block.along + 100, d)) continue;
        trafficOut.moved = true;
        trafficOut.d = d;
        trafficOut.lift = blockAhead < 2 * R + 12;
        return trafficOut;
      }
      // Nowhere to go: sit up rather than run into it (and about to, brake).
      trafficOut.lift = true;
      trafficOut.brake = blockAhead < 2 * R + 12 + closing * CLOSE_BRAKE;
      return trafficOut;
    }
  }

  if (skill.overtakes && tow && v > 350 && towAhead <= TOW.far + 60 && !trafficOut.moved && wide) {
    // In line behind it, for the tow, if the line there is clear (and it isn't far off its own).
    const d = clamp(tow.d, -reach, reach);
    if (Math.abs(d - want) < TOW_REACH && clear(c, s, tow.along, d)) {
      trafficOut.moved = true;
      trafficOut.d = d;
    }
  }
  return trafficOut;
}

/**
 * Obstacles ahead in its line (to `want`): if it notices one (`see`), it keeps to its own line
 * until past it. Returns whether it turned back to that line.
 */
function avoid(p: Pilot, c: Course, s: Sled, v: number, want: number, skill: Skill): boolean {
  const R = TUNE.radius;
  const scan = 150 + Math.max(0, v) * 1.1;
  const list = c.obstacles;
  const ramp = Math.max(60, Math.abs(want - s.d) / AIM_SLOPE);
  let back = false;
  for (let i = firstObstacle(c, s.along - 40); i < list.length && list[i].along < s.along + scan; i++) {
    const o = list[i];
    if (o.d > c.half + o.r || o.d < -c.half - o.r) continue;
    const ahead = o.along - s.along;
    if (ahead < 0) continue;
    const u = Math.min(1, ahead / ramp);
    const at = s.d + (want - s.d) * u;
    const onIt = Math.abs(o.d - at) < o.r + R + 10;
    if (!onIt || !notices(p, i, skill.see)) continue;
    p.onWay = Math.max(p.onWay, Math.ceil(((ahead + 80) / Math.max(100, v)) * 60));
    back = true;
  }
  return back;
}

/**
 * A hop over a log (`hops`) or a rock (`rocks`, which only a well-timed hop clears) it will hit
 * where it'll be, running as it is, and where it means to be (so one it's steering round it leaves
 * alone): pressed when the hop's time high enough is best centred on the
 * time it's over the obstacle.
 */
function hopNeeded(c: Course, s: Sled, v: number, want: number, skill: Skill): boolean {
  if (!(skill.hops || skill.rocks) || v < 150) return false;
  const R = TUNE.radius;
  const across = acrossSpeed(s, c);
  const list = c.obstacles;
  const dt = skill.think / 60;
  const ramp = Math.max(60, Math.abs(want - s.d) / AIM_SLOPE);
  for (let i = firstObstacle(c, s.along); i < list.length && list[i].along < s.along + v * 0.6; i++) {
    const o = list[i];
    if (o.kind === "tree" || (o.kind === "log" && !skill.hops) || (o.kind === "rock" && !skill.rocks)) continue;
    const ahead = o.along - s.along;
    const tc = ahead / v;
    const there = s.d + across * tc;
    const miss = o.r + R;
    // Where it's running now and where it means to be: if either misses it, steering will do.
    const meant = s.d + (want - s.d) * Math.min(1, ahead / ramp);
    if (Math.abs(o.d - there) >= miss || Math.abs(o.d - meant) >= miss) continue;
    // The times it's touching the obstacle, and the hop's window high enough to clear it.
    const half = Math.sqrt(miss * miss - (o.d - there) * (o.d - there)) / v;
    const [lo, hi] = hopWindow(o.h);
    const mid = (lo + hi) / 2;
    if (tc - half < lo - 0.02 || tc + half > hi + 0.02) {
      // Too late for a clean one; a log is low enough that late still beats hitting it.
      if (o.kind === "log" && tc - half < lo && tc + half <= hi + 0.05 && tc + half > 0.1) return true;
      continue;
    }
    // Hop now if waiting for the next thought would be past the best moment.
    if (tc - dt < mid) return true;
  }
  return false;
}

/** When a hop is higher than `h` (seconds after the press). */
function hopWindow(h: number): [number, number] {
  const g = AIR.gravity;
  const u = AIR.hop;
  const disc = u * u - 2 * g * h;
  if (disc <= 0) return [1, 0];
  const r = Math.sqrt(disc);
  return [(u - r) / g, (u + r) / g];
}

/** Whether this pilot notices or goes for this thing (an obstacle's index, or a feature's key): fixed per thing and pilot. */
function notices(p: Pilot, index: number, share: number): boolean {
  if (share >= 1) return true;
  if (share <= 0) return false;
  let h = Math.imul(index ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(p.seed | 0, 0xc2b2ae35);
  h ^= h >>> 13;
  h = Math.imul(h, 0x27d4eb2f);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296 < share;
}

/**
 * The speed it needs for what's coming: 0 tucked, 1 sitting up, 2 braking. Each sample ahead has a
 * limit (its own reading of the bend there, `corners`, by the pilot's pace): it must be able to get
 * down to it in the room there is, less the ground it covers before it next thinks. Sitting up
 * slows it only where the slope is gentle enough; otherwise it holds its speed down until the brake
 * is needed.
 */
function speedNeed(s: Sled, c: Course, v: number, skill: Skill, form: number): number {
  if (v <= 0) return 0;
  const lim = cur.lim;
  const pace = skill.pace * form;
  const react = v * ((skill.think + 2) / 60);
  const v2 = v * v;
  let need = 0;
  let room = c.cum[s.seg] - s.along; // to the start of the segment it's on (≤ 0)
  // Where it turns in (the first bend it must steer hard for, where it can't brake): braking is done by then.
  let turnIn = Infinity;
  for (let i = s.seg; i < c.n && room < SCAN + react; i++) {
    const u = lim[i] * pace;
    if (turnIn === Infinity && u < v * TURN_IN) turnIn = Math.max(0, room);
    if (v > u) {
      const left = Math.max(0, Math.min(room, turnIn + BRAKE_EARLY) - react - BRAKE_EARLY + skill.late);
      const pull = TUNE.gravity * c.grade[i];
      const brakeDecel = Math.max(60, BRAKE_PLAN + TUNE.drag * u * u - pull);
      if (v2 > u * u + 2 * brakeDecel * left) return 2;
      const rideDecel = TUNE.friction + TUNE.drag * u * u - pull;
      if (rideDecel <= 0 || v2 > u * u + 2 * rideDecel * left) need = 1;
    }
    room += c.len[i];
  }
  return need;
}

/** A pilot's reading of a course: its line down it and the fastest it can take each sample there. */
export interface Plan {
  /** The line: an offset across the run per sample (as the course's `way`). */
  line: Float64Array;
  /** The bend limit along the line per sample (units a second). */
  lim: Float64Array;
}

/** Each course's plans (through its features, and not), worked out once (they're the course's alone, so every pilot shares them). */
const plans = new WeakMap<Course, Plan[]>();

/**
 * The line it rides and the speed it can take it at. The line starts as the course's way through
 * and is bent as gently as it can be (each sample eased towards the point that would make the
 * curvature even with its neighbours', two either side, many times over) inside the gap the way runs
 * through: the piste less a margin, and clear of every obstacle by `PLAN_CLEAR`. That takes a bend
 * wide, cuts in to the apex and runs out wide where there's room, and keeps to the way where
 * there isn't. With `features` (Normal and Hard) it is held through every gate and onto every
 * kicker, and from a kicker's lip flies straight on as far as a tucked sled flies there. The limit is
 * the line's curvature (through the points 3 samples either side, the sharpest within 2) against all
 * the grip (ice's on ice) less the slope's sideways pull where the line crosses the run, with no
 * braking pass: the pilot's pace is its share of it, and `speedNeed` does its own braking.
 */
export function plan(c: Course, features = true): Plan {
  const both = plans.get(c) ?? [];
  plans.set(c, both);
  let p = both[features ? 1 : 0];
  if (p) return p;
  const { n, px, py, tx, ty } = c;
  const R = TUNE.radius;
  const reach = c.half - R - 16;
  // The gap round the way at each sample.
  const lo = new Float64Array(n).fill(-reach);
  const hi = new Float64Array(n).fill(reach);
  for (let i = 0; i < n; i++) {
    const at = c.cum[i];
    const way = c.way[i];
    for (let j = firstObstacle(c, at - 80); j < c.obstacles.length && c.obstacles[j].along <= at + 80; j++) {
      const o = c.obstacles[j];
      const m = o.r + R + PLAN_CLEAR;
      const dl = o.along - at;
      if (dl * dl >= m * m) continue;
      const w = Math.sqrt(m * m - dl * dl);
      if (way <= o.d - w) hi[i] = Math.min(hi[i], o.d - w);
      else if (way >= o.d + w) lo[i] = Math.max(lo[i], o.d + w);
    }
    if (lo[i] > way) lo[i] = way;
    if (hi[i] < way) hi[i] = way;
  }
  // Through the kickers (well inside the ramp, from its foot to its lip) and the gates, where the gap allows.
  const through = (from: number, to: number, a: number, b: number): void => {
    for (let i = segAt(c, from); i <= Math.min(n - 1, segAt(c, to) + 1); i++) {
      if (Math.max(a, lo[i]) > Math.min(b, hi[i])) continue;
      lo[i] = Math.max(a, lo[i]);
      hi[i] = Math.min(b, hi[i]);
    }
  };
  if (features) {
    for (const k of c.kickers) through(k.along - 60, k.end, k.d - k.half + 2 * R, k.d + k.half - 2 * R);
    for (const g of c.gates) through(g.along - 30, g.along + 30, g.d - g.half + R, g.d + g.half - R);
  }
  const line = Float64Array.from(c.way);
  for (let i = 0; i < n; i++) line[i] = clamp(line[i], lo[i], hi[i]);
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    x[i] = px[i] - ty[i] * line[i];
    y[i] = py[i] + tx[i] * line[i];
  }
  // Coarse to fine: neighbours h and 2h away, h halving, so a long bend settles in few passes.
  const ease = (from: number): void => {
    for (let h = from; h >= 1; h >>= 1)
      for (let it = 0; it < PLAN_PASSES; it++) {
        for (let i = 2 * h; i < n - 2 * h; i++) {
          const gx = (4 * (x[i - h] + x[i + h]) - x[i - 2 * h] - x[i + 2 * h]) / 6;
          const gy = (4 * (y[i - h] + y[i + h]) - y[i - 2 * h] - y[i + 2 * h]) / 6;
          const d = clamp((gx - px[i]) * -ty[i] + (gy - py[i]) * tx[i], lo[i], hi[i]);
          line[i] = d;
          x[i] = px[i] - ty[i] * d;
          y[i] = py[i] + tx[i] * d;
        }
      }
  };
  ease(16);
  // In the air off a kicker it can't steer: the line flies on straight from where it left the lip, then eases again.
  for (const k of features ? c.kickers : []) {
    const v = Math.sqrt(Math.max(0, TUNE.gravity * sampleAt(c, c.grade, k.end) - TUNE.friction) / TUNE.tuckDrag);
    const flight = (2 * k.kick * v * v) / AIR.gravity;
    const at = sampleAt(c, line, k.end);
    through(k.end, k.end + flight, at - FLIGHT_HOLD, at + FLIGHT_HOLD);
  }
  ease(4);
  const k = new Float64Array(n);
  for (let i = 3; i < n - 3; i++) {
    const ux = x[i] - x[i - 3];
    const uy = y[i] - y[i - 3];
    const vx = x[i + 3] - x[i];
    const vy = y[i + 3] - y[i];
    const qx = x[i + 3] - x[i - 3];
    const qy = y[i + 3] - y[i - 3];
    const den = Math.sqrt((ux * ux + uy * uy) * (vx * vx + vy * vy) * (qx * qx + qy * qy));
    k[i] = den > 0 ? Math.abs(2 * (ux * vy - uy * vx)) / den : 0;
  }
  const lim = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let kk = 0;
    for (let j = Math.max(0, i - 2); j <= Math.min(n - 1, i + 2); j++) kk = Math.max(kk, k[j]);
    // The slope's pull is along the run: crossing it at an angle, part of it pulls sideways, and the grip must hold that too.
    const a = Math.max(0, i - 1);
    const b = Math.min(n - 1, i + 1);
    const cross = Math.abs(line[b] - line[a]) / Math.max(1, c.cum[b] - c.cum[a]);
    const grip =
      Math.max(TUNE.grip * 0.3, TUNE.grip - TUNE.gravity * c.grade[i] * cross * PULL_SHARE) *
      (iceAt(c, c.cum[i], line[i]) >= 0 ? TUNE.iceGrip : 1);
    lim[i] = kk > 1e-9 ? Math.min(CORNER_CAP, Math.sqrt(grip / kk)) : CORNER_CAP;
  }
  p = { line, lim };
  both[features ? 1 : 0] = p;
  return p;
}
