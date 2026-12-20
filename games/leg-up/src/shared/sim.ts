// The game on top of the physics: characters that run, jump, grab, carry, throw and hang; plates,
// movers, seesaws and ropes; checkpoints, hazards and the exit. The room steps one world per run
// (it's the authority); every screen steps its own copy ahead of it from the same inputs.
//
// A world is plain data (types.ts). The sim keeps a little of its own beside each world (the
// physics space, its bodies in a fixed order, and the solver's memory of last step's impulses),
// rebuilt from the world when it's missing, so a world unpacked from a frame steps on sensibly.
// Everything here is deterministic: only + − × ÷, Math.sqrt, abs, min, max, floor and round, and
// the kit's dsin/dcos, so the same inputs give the same level on every machine.
import { dcos, dsin } from "@warrick/kit/shared/dmath";
import {
  CHAR_H,
  CHAR_W,
  DT,
  IN_DOWN,
  IN_GRAB,
  IN_JUMP,
  IN_LEFT,
  IN_MASK,
  IN_RIGHT,
  IN_UP,
  INTRO_TICKS,
  RESPAWN_TICKS,
} from "./constants";
import { condHolds, spawnPoint } from "./level";
import {
  FLOOR_NY,
  J_HOLD,
  J_PIN,
  J_ROPE,
  addJoint,
  boxInvInertia,
  ignorePair,
  newSpace,
  setBodies,
  stepSpace,
  type Space,
} from "./physics";
import type { Body, Box, Char, Level, Mover, MoverDef, SimEvent, World } from "./types";
import { H_BOX, H_CHAR, H_HANG, H_LEDGE, H_NONE } from "./types";

// ---------------------------------------------------------------------------------------------
// Events: `[kind, ...numbers]`, in `world.events`.

/** `[EV_JUMP, slot]` */
export const EV_JUMP = 1;
/** `[EV_LAND, slot, speed]`: feet back on something, and how fast they came down. */
export const EV_LAND = 2;
/** `[EV_GRAB, slot, hk]`: the hands took hold of something (`H_*`). */
export const EV_GRAB = 3;
/** `[EV_LET_GO, slot, hk, thrown]`: the hands let go; `thrown` is 1 if it was thrown. */
export const EV_LET_GO = 4;
/** `[EV_PLATE, plate, down]`: a plate went down (1) or came up (0). */
export const EV_PLATE = 5;
/** `[EV_MOVER, mover, state]`: a mover set off (1), or stopped at an end (0). */
export const EV_MOVER = 6;
/**
 * `[EV_OUT, slot, cause]`: a character fell out (0), touched a hazard (1), was squashed (2), or
 * is tied by a rope to one who went back (3).
 */
export const EV_OUT = 7;
/** `[EV_BACK, slot]`: back at their checkpoint. */
export const EV_BACK = 8;
/** `[EV_CHECKPOINT, slot, checkpoint]`: a character reached a new checkpoint. */
export const EV_CHECKPOINT = 9;
/** `[EV_HOME, slot, inside]`: a character walked into the exit (1) or out of it (0). */
export const EV_HOME = 10;
/** `[EV_DONE, tick]`: everyone is home. */
export const EV_DONE = 11;
/** `[EV_BUMP, x, y, speed]`: a box hit something hard, there. */
export const EV_BUMP = 12;
/** `[EV_CLIMB, slot]`: a hanging character climbed up (from a ledge or a teammate). */
export const EV_CLIMB = 13;
/** `[EV_BOX_BACK, box]`: a box that fell out or was squashed is back where the level has it. */
export const EV_BOX_BACK = 14;

/**
 * The numbers that set how the game feels. Speeds are units a second, accelerations units a
 * second², forces in characters' weights (a character weighs 1). CLAUDE.md says why each is what
 * it is, and `test/sim.test.ts` measures what they add up to (the reach table).
 */
export const TUNE = {
  /** Everything falls at this. */
  gravity: 2200,
  /** A character falls no faster than this. */
  maxFall: 1100,
  /** A character walks up onto anything less than this high (a plank lying on the ground, a seam, a lip it nearly reached). */
  stepUp: 17,
  /** Running speed, and the share of it left while carrying something overhead. */
  run: 260,
  runLoad: 0.8,
  /** The friction of a character's feet while running or stopping, and while standing still (so a teammate can push it). */
  grip: 1.6,
  idleGrip: 0.8,
  /** Steering in the air. */
  airAccel: 1600,
  /** Take-off speed, gravity while a held jump rises, and the share of rising speed kept when jump is let go early. */
  jump: 505,
  jumpGravity: 1450,
  jumpCut: 0.4,
  /** Ticks of grace to jump after walking off an edge, and for a jump pressed before landing. */
  coyote: 6,
  buffer: 7,
  /** A load makes a jump lower: take-off speed over (1 + this × the load's weight). */
  jumpLoad: 0.25,
  /** A carried character hopping off. */
  hop: 420,
  /** Climbing from a hang: rises to clear the lip (or the teammate's head) by this, moving forward at `climbRun`. */
  climbClear: 8,
  climbRun: 150,
  /** How far in front of a character its hands reach for something to grab. */
  reach: 16,
  /** A lip is caught from up to `lipAbove` over the top of the head to `lipBelow` under it, if not rising faster than `catchRise`. */
  lipAbove: 2,
  lipBelow: 26,
  catchRise: 260,
  /** A teammate standing still with grab held and empty hands offers a hand this far below their feet. */
  offer: 36,
  /** Letting go overhead: tossed forward, and thrown up (up held): speeds added to the carrier's. */
  tossX: 580,
  tossY: 600,
  throwX: 200,
  throwY: 820,
  /** Ticks to put something down in front (down held). */
  putTicks: 10,
  /** The hold on a load overhead: spring hertz, damping, and the most it pulls, in the load's own weights. */
  carryHz: 7,
  carryDamp: 1.3,
  carryForce: 2.2,
  /** The hold on a gripped box: spring hertz and the most it pulls (a plank end, a block). */
  gripHz: 7,
  gripForce: 2.2,
  /**
   * The most torque a grip holds a box's angle with: enough to hold a 200 plank's end out a
   * little past an edge, not enough to hold one level from one end (that takes two).
   */
  gripTorque: 160_000,
  /** Down held while gripping lowers the hands this far below the waist. */
  gripDown: 8,
  /** The most a hold pulls its load down, in characters' weights: never enough to lift the holder. */
  holdDown: 0.5,
  /**
   * How far a grip on a box, and a load overhead, can be pulled from where the hands hold it
   * before they let go (a load starts this far from overhead as it's lifted from in front).
   */
  gripSlip: 24,
  carrySlip: 72,
  /** Hanging from a teammate: the most force, and how far stretched before the grip slips. */
  hangForce: 3,
  hangSlip: 24,
  /** Squeezed this far into something fixed for this many ticks in a row: squashed. */
  squashDepth: 6,
  squashTicks: 4,
  /** Friction in a seesaw's pivot (torque), so equal weights stay balanced. */
  seesawFriction: 70_000,
  /** Movers speed up and slow down at their ends at this, under gravity, so riders stay on. */
  moverAccel: 900,
  /** A box hitting something faster than this makes a bump. */
  bump: 320,
};

// ---------------------------------------------------------------------------------------------
// The physics bodies of a world, in a fixed order: characters (by slot), boxes, movers, the
// level's solids, then two walls at the level's sides.

/** A body's index in the physics. `kind` 0: a character's slot; 1: a box; 2: a mover; 3: a solid. */
export function bodyOf(level: Level, kind: 0 | 1 | 2 | 3, i: number): number {
  const nb = level.boxes.length;
  const nm = level.movers.length;
  return kind === 0 ? i : kind === 1 ? level.count + i : kind === 2 ? level.count + nb + i : level.count + nb + nm + i;
}

const CHAR_FR = 0.8;
const BOX_FR = 0.4;
const SOLID_FR = 0.8;
const BOX_RE = 0.1;

function body(x: number, y: number, hw: number, hh: number, im: number, ii: number, fr: number, re: number): Body {
  return { x, y, a: 0, vx: 0, vy: 0, w: 0, hw, hh, im, ii, fr, re };
}

/** The sim's own beside a world: none of it needs carrying in a frame. */
interface Mem {
  level: Level;
  space: Space;
  bodies: Body[];
  nc: number;
  nb: number;
  nm: number;
  /** Each slot's rope group (characters tied together, directly or through others). */
  group: number[];
  /** Scratch: each character's fall speed before the step, what each stands on, how far each is squeezed, and a set of bodies. */
  vy0: Float64Array;
  foot: Int32Array;
  squeeze: Float64Array;
  inSet: Uint8Array;
}

const mems = new WeakMap<World, Mem>();
const fixedOf = new WeakMap<Level, Body[]>();

function fixedBodies(level: Level): Body[] {
  let fixed = fixedOf.get(level);
  if (!fixed) {
    fixed = level.solids.map((r) => {
      const b = body(r.x + r.w / 2, r.y + r.h / 2, r.w / 2, r.h / 2, 0, 0, SOLID_FR, 0);
      b.a = r.a;
      return b;
    });
    // Walls at the sides, so nothing leaves sideways.
    fixed.push(body(-100, level.h / 2 - 2000, 100, level.h / 2 + 2000, 0, 0, 0, 0));
    fixed.push(body(level.w + 100, level.h / 2 - 2000, 100, level.h / 2 + 2000, 0, 0, 0, 0));
    fixedOf.set(level, fixed);
  }
  return fixed;
}

function memOf(world: World): Mem {
  const { level } = world;
  let m = mems.get(world);
  if (!m || m.level !== level) {
    const space = newSpace(TUNE.gravity);
    space.upBias = TUNE.stepUp;
    const group = Array.from({ length: level.count }, (_, i) => i);
    const find = (i: number): number => (group[i] === i ? i : find(group[i]));
    for (const r of level.ropes) group[find(r.a)] = find(r.b);
    for (let i = 0; i < level.count; i++) group[i] = find(i);
    m = {
      level,
      space,
      bodies: [],
      nc: level.count,
      nb: level.boxes.length,
      nm: level.movers.length,
      group,
      vy0: new Float64Array(level.count),
      foot: new Int32Array(level.count + level.boxes.length),
      squeeze: new Float64Array(level.count + level.boxes.length),
      inSet: new Uint8Array(0),
    };
    mems.set(world, m);
  }
  // The world's own objects, in order (a world may have had its arrays replaced).
  const bodies = m.bodies;
  let k = 0;
  for (const c of world.chars) bodies[k++] = c;
  for (const b of world.boxes) bodies[k++] = b;
  for (const mv of world.movers) bodies[k++] = mv;
  const fixed = fixedBodies(level);
  for (const f of fixed) bodies[k++] = f;
  bodies.length = k;
  setBodies(m.space, bodies, k - fixed.length);
  if (m.inSet.length !== k) m.inSet = new Uint8Array(k);
  return m;
}

// ---------------------------------------------------------------------------------------------
// A new world.

function place(level: Level, c: Char): void {
  const at = spawnPoint(level, c.cp, c.slot);
  c.x = at.x;
  c.y = at.y - CHAR_H / 2;
  c.vx = c.vy = 0;
  c.air = 0;
  c.hk = H_NONE;
  c.hi = -1;
  c.hx = c.hy = 0;
  c.by = -1;
  c.jb = 99;
  c.jp = 0;
  c.sq = 0;
  c.gi = -1;
  c.pt = 0;
  c.gc = 0;
  c.on = -1;
}

function placeBox(level: Level, b: Box): void {
  const d = level.boxes[b.def];
  b.x = d.x + d.w / 2;
  b.y = d.y + d.h / 2;
  b.a = 0;
  b.vx = b.vy = b.w = 0;
  b.dead = 0;
  b.sq = 0;
}

export function newWorld(level: Level): World {
  const chars: Char[] = [];
  for (let slot = 0; slot < level.count; slot++) {
    const c: Char = {
      ...body(0, 0, CHAR_W / 2, CHAR_H / 2, 1, 0, CHAR_FR, 0),
      grip: TUNE.grip,
      run: 0,
      slot,
      face: 1,
      bits: 0,
      prev: 0,
      air: 0,
      hk: H_NONE,
      hi: -1,
      hx: 0,
      hy: 0,
      by: -1,
      cp: 0,
      dead: 0,
      home: false,
    };
    place(level, c);
    chars.push(c);
  }
  const boxes: Box[] = level.boxes.map((d, def) => {
    const b: Box = {
      ...body(0, 0, d.w / 2, d.h / 2, 1 / d.mass, boxInvInertia(d.mass, d.w / 2, d.h / 2), BOX_FR, BOX_RE),
      def,
    };
    placeBox(level, b);
    return b;
  });
  const movers: Mover[] = level.movers.map((m) => ({
    ...body(m.x + m.w / 2, m.y + m.h / 2, m.w / 2, m.h / 2, 0, 0, SOLID_FR, 0),
    p: 0,
  }));
  return {
    level,
    tick: 0,
    chars,
    boxes,
    movers,
    plates: level.plates.map(() => ({ on: false, load: 0 })),
    done: null,
    events: [],
  };
}

/** Play ticks so far (or in all, once the level is done): the level's clock. */
export function playTicks(world: World): number {
  return Math.max(0, (world.done ?? world.tick) - INTRO_TICKS);
}

// ---------------------------------------------------------------------------------------------
// Geometry.

/** A body's bounds: left, top, right, bottom. */
const bx0 = (b: Body): number => b.x - extentX(b);
const bx1 = (b: Body): number => b.x + extentX(b);
const by0 = (b: Body): number => b.y - extentY(b);
const by1 = (b: Body): number => b.y + extentY(b);
function extentX(b: Body): number {
  if (b.a === 0) return b.hw;
  return Math.abs(dcos(b.a)) * b.hw + Math.abs(dsin(b.a)) * b.hh;
}
function extentY(b: Body): number {
  if (b.a === 0) return b.hh;
  return Math.abs(dsin(b.a)) * b.hw + Math.abs(dcos(b.a)) * b.hh;
}
/** Whether two bodies' bounds are more than `gap` apart (a negative gap: overlapping by less than that). */
function apart(a: Body, b: Body, gap: number): boolean {
  return bx1(a) + gap < bx0(b) || bx1(b) + gap < bx0(a) || by1(a) + gap < by0(b) || by1(b) + gap < by0(a);
}
/** Whether a world point is inside a (turned) body. */
function inside(b: Body, x: number, y: number, grow: number): boolean {
  const dx = x - b.x;
  const dy = y - b.y;
  const c = b.a === 0 ? 1 : dcos(b.a);
  const s = b.a === 0 ? 0 : dsin(b.a);
  const lx = c * dx + s * dy;
  const ly = -s * dx + c * dy;
  return Math.abs(lx) <= b.hw + grow && Math.abs(ly) <= b.hh + grow;
}

const alive = (c: Char): boolean => c.dead === 0;
const boxAlive = (b: Box): boolean => !b.dead;

// ---------------------------------------------------------------------------------------------
// Holding and letting go.

/** The weight of what a character holds overhead, and whatever that holds overhead in turn. */
function loadOf(world: World, c: Char): number {
  if (c.hk === H_BOX) {
    const d = world.level.boxes[c.hi];
    return d.carry ? d.mass : 0;
  }
  if (c.hk === H_CHAR) return 1 + loadOf(world, world.chars[c.hi]);
  return 0;
}

const carries = (world: World, c: Char): boolean => c.hk === H_CHAR || (c.hk === H_BOX && world.level.boxes[c.hi].carry);

/** The physics body a character's hands hold (−1 for none, or a ledge). */
function heldBody(world: World, c: Char): number {
  if (c.hk === H_BOX) return bodyOf(world.level, 1, c.hi);
  if (c.hk === H_CHAR || c.hk === H_HANG) return c.hi;
  return -1;
}

/** Lets go of whatever the hands hold. `vx`, `vy`: speed added to a released load (from the carrier's). */
function release(world: World, c: Char, thrown: boolean, vx = 0, vy = 0): void {
  if (c.hk === H_NONE) return;
  const hk = c.hk;
  const held = heldBody(world, c);
  if (hk === H_BOX || hk === H_CHAR) {
    const b = memOf(world).bodies[held];
    if (thrown) {
      b.vx = c.vx + vx;
      b.vy = c.vy + vy;
    }
    // A load from overhead passes through its carrier until they're apart. (A gripped box
    // doesn't: it was never inside the one gripping it, who may well be standing on it.)
    if (carries(world, c)) c.gi = held;
  }
  if (hk === H_CHAR) {
    const t = world.chars[c.hi];
    t.by = -1;
    t.air = Math.max(t.air, TUNE.coyote + 1);
    t.jp = 0;
  }
  if (hk === H_HANG) c.gi = held;
  c.hk = H_NONE;
  c.hi = -1;
  c.pt = 0;
  world.events.push([EV_LET_GO, c.slot, hk, thrown ? 1 : 0]);
}

/** Takes hold of something: the hands were empty. */
function take(world: World, c: Char, hk: number, hi: number, hx: number, hy: number): void {
  c.hk = hk;
  c.hi = hi;
  c.hx = hx;
  c.hy = hy;
  c.pt = 0;
  if (hk === H_CHAR) {
    const t = world.chars[hi];
    t.by = c.slot;
    // A teammate lifted while gripping a heavy box lets go of it (they can keep a crate).
    if (t.hk === H_BOX && !world.level.boxes[t.hi].carry) release(world, t, false);
    if (t.hk === H_LEDGE || t.hk === H_HANG) release(world, t, false);
  }
  world.events.push([EV_GRAB, c.slot, hk]);
}

// ---------------------------------------------------------------------------------------------
// Grabbing: what's in reach.

/** On the ground, grab pressed: a crate, a teammate or a heavy box in front, the nearest. */
function grabInFront(world: World, c: Char, m: Mem): void {
  const { level } = world;
  const f = c.face;
  const ax = c.x + f * (c.hw - 4);
  const bx = c.x + f * (c.hw + TUNE.reach);
  const zx0 = Math.min(ax, bx);
  const zx1 = Math.max(ax, bx);
  const zy0 = c.y - c.hh - 6;
  const zy1 = c.y + c.hh + 10;
  const front = c.x + f * c.hw;
  let best = 1e9;
  let kind = 0;
  let pick = -1;
  for (let i = 0; i < world.boxes.length; i++) {
    const b = world.boxes[i];
    if (!boxAlive(b)) continue;
    if (bx1(b) < zx0 || bx0(b) > zx1 || by1(b) < zy0 || by0(b) > zy1) continue;
    // Someone else carrying it overhead has it all to themselves.
    if (world.chars.some((o) => o !== c && o.hk === H_BOX && o.hi === i && level.boxes[i].carry)) continue;
    const near = f > 0 ? bx0(b) : bx1(b);
    const d = Math.abs(near - front);
    if (d < best) {
      best = d;
      kind = 1;
      pick = i;
    }
  }
  for (const t of world.chars) {
    if (t === c || !alive(t) || t.by >= 0 || t.hk === H_CHAR || t.hk === H_LEDGE || t.hk === H_HANG) continue;
    if (t.air > 2 || Math.abs(t.y + t.hh - (c.y + c.hh)) > 12) continue;
    if (bx1(t) < zx0 || bx0(t) > zx1) continue;
    const near = f > 0 ? bx0(t) : bx1(t);
    const d = Math.abs(near - front);
    if (d < best) {
      best = d;
      kind = 2;
      pick = t.slot;
    }
  }
  if (kind === 2) return take(world, c, H_CHAR, pick, 0, 0);
  if (kind !== 1) return;
  const b = world.boxes[pick];
  const d = level.boxes[pick];
  if (d.carry && !d.pivot && !loaded(m, bodyOf(level, 1, pick))) return take(world, c, H_BOX, pick, 0, 0);
  // Gripped where the hands are: the hands' point, pulled into the box, in its own frame.
  const hx = c.x + f * (c.hw + 2) - b.x;
  const hy = c.y - b.y;
  const cs = b.a === 0 ? 1 : dcos(b.a);
  const sn = b.a === 0 ? 0 : dsin(b.a);
  const lx = Math.max(-b.hw, Math.min(b.hw, cs * hx + sn * hy));
  const ly = Math.max(-b.hh, Math.min(b.hh, -sn * hx + cs * hy));
  take(world, c, H_BOX, pick, lx, ly);
}

/** Whether something rests on top of body `i` (then it's too heavy to lift: it's gripped instead). */
function loaded(m: Mem, i: number): boolean {
  const b = m.bodies[i];
  const top = by0(b);
  for (let k = 0; k < m.nc + m.nb; k++) {
    if (k === i) continue;
    const o = m.bodies[k];
    if (k < m.nc ? !alive(o as Char) : !boxAlive(o as Box)) continue;
    if (Math.abs(by1(o) - top) < 3 && bx1(o) > bx0(b) + 2 && bx0(o) < bx1(b) - 2) return true;
  }
  return false;
}

/** In the air with grab held: a ledge's lip, or a teammate, in reach of the hands. */
function catchInAir(world: World, c: Char, m: Mem): void {
  const { level } = world;
  if (c.vy < -TUNE.catchRise) return;
  const f = c.face;
  const front = c.x + f * c.hw;
  const top = c.y - c.hh;
  // A lip: the top corner of a solid or a mover on the side the character faces, with nothing on it.
  const first = bodyOf(level, 2, 0);
  const last = bodyOf(level, 3, level.solids.length);
  for (let i = first; i < last; i++) {
    const s = m.bodies[i];
    if (s.a !== 0) continue;
    const lipX = f > 0 ? s.x - s.hw : s.x + s.hw;
    const lipY = s.y - s.hh;
    if (Math.abs(front - lipX) > 6 || (c.x - lipX) * f > 0) continue;
    if (lipY - top < -TUNE.lipAbove || lipY - top > TUNE.lipBelow) continue;
    let open = true;
    for (let k = first; k < last && open; k++) {
      if (k !== i && (inside(m.bodies[k], lipX + f * 4, lipY - 4, 0) || inside(m.bodies[k], lipX + f * 4, lipY - 30, 0)))
        open = false;
    }
    if (!open) continue;
    c.vx = 0;
    c.vy = 0;
    c.jp = 0;
    take(world, c, H_LEDGE, i, lipX, lipY);
    return;
  }
  // A teammate: their body, or the hand they offer standing at an edge.
  const hx = front;
  const hy = top + 2;
  let best = 1e9;
  let pick = -1;
  let gx = 0;
  let gy = 0;
  for (const t of world.chars) {
    if (t === c || !alive(t) || c.by === t.slot || t.by === c.slot) continue;
    if (t.hk === H_HANG && t.hi === c.slot) continue;
    if (inside(t, hx, hy, 5)) {
      const d = Math.abs(hx - t.x) + Math.abs(hy - t.y);
      if (d < best) {
        best = d;
        pick = t.slot;
        gx = Math.max(-t.hw, Math.min(t.hw, hx - t.x));
        gy = Math.max(-t.hh, Math.min(t.hh, hy - t.y));
      }
    }
    if (t.air === 0 && t.bits & IN_GRAB && t.hk === H_NONE) {
      const ox = t.x + t.face * t.hw;
      const oy = t.y + t.hh + TUNE.offer;
      if (Math.abs(hx - ox) < 14 && Math.abs(hy - oy) < 16) {
        const d = Math.abs(hx - ox) + Math.abs(hy - oy);
        if (d < best) {
          best = d;
          pick = t.slot;
          gx = t.face * t.hw;
          gy = t.hh + TUNE.offer;
        }
      }
    }
  }
  if (pick < 0) return;
  c.jp = 0;
  take(world, c, H_HANG, pick, gx, gy);
}

/** Climbs up from a hang: a pop that clears the lip (or the teammate's head), moving forward. */
function climb(world: World, c: Char): void {
  const target = c.hk === H_LEDGE ? c.hy : world.chars[c.hi].y - CHAR_H / 2;
  const rise = c.y + c.hh - target + TUNE.climbClear;
  const hk = c.hk;
  const held = heldBody(world, c);
  c.hk = H_NONE;
  c.hi = -1;
  if (hk === H_HANG) c.gi = held;
  c.vy = -Math.sqrt(2 * TUNE.gravity * Math.max(rise, 1));
  c.vx = c.face * TUNE.climbRun;
  c.jp = 0;
  c.air = TUNE.coyote + 1;
  c.jb = 99;
  c.gc = 12;
  world.events.push([EV_CLIMB, c.slot]);
}

// ---------------------------------------------------------------------------------------------
// Going out and coming back.

function out(world: World, c: Char, cause: number): void {
  if (!alive(c)) return;
  const m = memOf(world);
  c.dead = RESPAWN_TICKS;
  c.home = false;
  if (c.hk !== H_NONE) release(world, c, false);
  if (c.by >= 0) {
    const carrier = world.chars[c.by];
    if (carrier.hk === H_CHAR && carrier.hi === c.slot) release(world, carrier, false);
    c.by = -1;
  }
  for (const o of world.chars) if (o.hk === H_HANG && o.hi === c.slot) release(world, o, false);
  world.events.push([EV_OUT, c.slot, cause]);
  // Everyone tied to them goes back too.
  for (const o of world.chars) if (o !== c && m.group[o.slot] === m.group[c.slot]) out(world, o, 3);
}

function boxOut(world: World, i: number): void {
  const b = world.boxes[i];
  if (b.dead) return;
  b.dead = RESPAWN_TICKS;
  for (const c of world.chars) if (c.hk === H_BOX && c.hi === i) release(world, c, false);
}

// ---------------------------------------------------------------------------------------------
// A step.

/** One tick: `inputs` are the input bits by slot (missing: nothing pressed). */
export function stepWorld(world: World, inputs: readonly number[]): void {
  if (world.done !== null) return;
  const frozen = world.tick < INTRO_TICKS;
  world.tick++;
  if (frozen) {
    for (const c of world.chars) {
      c.prev = c.bits;
      c.bits = 0;
    }
    return;
  }
  const m = memOf(world);
  const { level } = world;
  const s = m.space;

  // Coming back.
  for (const c of world.chars) {
    if (c.dead > 0 && --c.dead === 0) {
      place(level, c);
      world.events.push([EV_BACK, c.slot]);
    }
  }
  for (let i = 0; i < world.boxes.length; i++) {
    const b = world.boxes[i];
    if (b.dead && --b.dead === 0) {
      placeBox(level, b);
      world.events.push([EV_BOX_BACK, i]);
    }
  }

  moveMovers(world);
  for (const c of world.chars) if (alive(c)) control(world, c, inputs[c.slot] ?? 0, m);
  // Nobody is carried by someone whose hands hold something else.
  for (const c of world.chars) {
    if (c.by < 0) continue;
    const carrier = world.chars[c.by];
    if (!alive(carrier) || carrier.hk !== H_CHAR || carrier.hi !== c.slot) c.by = -1;
  }
  build(world, m);
  for (let i = 0; i < m.nc; i++) m.vy0[i] = world.chars[i].vy;
  stepSpace(s, DT);
  after(world, m);
}

/**
 * A mover's travel: how long its path is, and the easing at each end (so what rides on it isn't
 * thrown off when it starts or stops: it speeds up and slows down at no more than `moverAccel`).
 */
function travel(d: MoverDef): { len: number; ease: number; u: number } {
  const len = Math.sqrt(d.dx * d.dx + d.dy * d.dy) || 1;
  const ease = Math.min(len / 4, Math.max(2, (d.speed * d.speed) / (2 * TUNE.moverAccel)));
  return { len, ease, u: len + 2 * ease };
}

/** How far along its path (0 to 1) a mover is at `p`: steady in the middle, eased at the ends. */
function along(d: MoverDef, p: number): number {
  const { len, ease, u: total } = travel(d);
  const u = p * total;
  const s =
    u < 2 * ease ? (u * u) / (4 * ease) : u > total - 2 * ease ? len - ((total - u) * (total - u)) / (4 * ease) : u - ease;
  return s / len;
}

/** Movers head for the end their condition says, and get the speed that takes them there this tick. */
function moveMovers(world: World): void {
  const { level } = world;
  const down = (id: string): boolean => {
    for (let i = 0; i < level.plates.length; i++) if (level.plates[i].id === id) return world.plates[i].on;
    return false;
  };
  for (let i = 0; i < level.movers.length; i++) {
    const d = level.movers[i];
    const mv = world.movers[i];
    const step = (d.speed * DT) / travel(d).u;
    const want = condHolds(d.when, down) ? 1 : 0;
    const p = want > mv.p ? Math.min(1, mv.p + step) : want < mv.p ? Math.max(0, mv.p - step) : mv.p;
    if (p !== mv.p && (mv.p === 0 || mv.p === 1)) world.events.push([EV_MOVER, i, 1]);
    if (p !== mv.p && (p === 0 || p === 1)) world.events.push([EV_MOVER, i, 0]);
    mv.p = p;
    const f = along(d, p);
    const x = d.x + d.w / 2 + d.dx * f;
    const y = d.y + d.h / 2 + d.dy * f;
    mv.vx = (x - mv.x) / DT;
    mv.vy = (y - mv.y) / DT;
  }
}

/** A character's input: hands, jumps and running. */
function control(world: World, c: Char, input: number, m: Mem): void {
  const { level } = world;
  c.prev = c.bits;
  c.bits = input & IN_MASK;
  const pressed = c.bits & ~c.prev;
  const dir = (c.bits & IN_RIGHT ? 1 : 0) - (c.bits & IN_LEFT ? 1 : 0);
  c.jb = pressed & IN_JUMP ? 0 : Math.min((c.jb ?? 99) + 1, 99);
  if ((c.gc ?? 0) > 0) c.gc = (c.gc ?? 0) - 1;
  const grab = (c.bits & IN_GRAB) !== 0;
  const carried = c.by >= 0;
  c.run = 0;
  c.grip = TUNE.grip;

  // Hanging: jump climbs, down or letting go drops.
  if (c.hk === H_LEDGE || c.hk === H_HANG) {
    if (c.jb <= 1) {
      climb(world, c);
    } else if (!grab || c.bits & IN_DOWN) {
      release(world, c, false);
      c.gc = 15;
    } else {
      if (c.hk === H_LEDGE) {
        // A mover's lip moves with it.
        const b = m.bodies[c.hi];
        const d = c.hi >= bodyOf(level, 3, 0) ? level.solids[c.hi - bodyOf(level, 3, 0)] : null;
        if (!d) {
          c.hx = c.face > 0 ? b.x - b.hw : b.x + b.hw;
          c.hy = b.y - b.hh;
        }
      }
      return;
    }
  }

  // Carried overhead: jump hops off; nothing else moves the feet.
  if (carried) {
    if (pressed & IN_JUMP) {
      const carrier = world.chars[c.by];
      release(world, carrier, false);
      c.vy = Math.min(c.vy, 0) - TUNE.hop;
      c.vx = carrier.vx + dir * 100;
      c.jb = 99;
      world.events.push([EV_JUMP, c.slot]);
    }
  }

  // Holding: letting go of grab lets go (overhead: put down, thrown up, or tossed).
  if (c.hk === H_BOX || c.hk === H_CHAR) {
    const overhead = carries(world, c);
    if ((c.pt ?? 0) > 0) {
      c.pt = (c.pt ?? 0) - 1;
      if (c.pt === 0) release(world, c, false);
    } else if (!grab) {
      if (!overhead) release(world, c, false);
      else if (c.bits & IN_DOWN) c.pt = TUNE.putTicks;
      else if (c.bits & IN_UP) release(world, c, true, c.face * TUNE.throwX, -TUNE.throwY);
      else release(world, c, true, c.face * TUNE.tossX, -TUNE.tossY);
    }
  }

  // Grabbing.
  if (c.hk === H_NONE && grab) {
    if (!carried && c.air <= 1 && pressed & IN_GRAB) grabInFront(world, c, m);
    else if ((carried || c.air > 1) && (c.gc ?? 0) === 0) {
      catchInAir(world, c, m);
      // Caught something from a teammate's hands: they let go.
      if (c.hk !== H_NONE && carried) {
        const carrier = world.chars[c.by];
        release(world, carrier, false);
      }
    }
  }
  if (c.hk === H_LEDGE || c.hk === H_HANG || c.by >= 0) return;

  // Jumping (with grace after leaving an edge, and a press just before landing).
  const busy = (c.pt ?? 0) > 0;
  if ((c.jb ?? 99) <= TUNE.buffer && c.air <= TUNE.coyote && !busy) {
    const load = loadOf(world, c);
    const v = TUNE.jump / (1 + TUNE.jumpLoad * load);
    c.vy = Math.min(c.vy, 0) - v;
    c.jb = 99;
    c.air = TUNE.coyote + 1;
    c.jp = 1;
    if (carries(world, c)) {
      const held = m.bodies[heldBody(world, c)];
      held.vy = Math.min(held.vy, 0) - v;
    }
    world.events.push([EV_JUMP, c.slot]);
  }
  if (c.jp) {
    if (c.bits & IN_JUMP && c.vy < 0) c.vy -= (TUNE.gravity - TUNE.jumpGravity) * DT;
    else {
      if (!(c.bits & IN_JUMP) && c.vy < 0) c.vy *= TUNE.jumpCut;
      c.jp = 0;
    }
  }

  // Running: on the ground the feet's friction does it; in the air, steering.
  const gripping = c.hk === H_BOX && !level.boxes[c.hi].carry;
  if (dir && !gripping && !busy) c.face = dir;
  const speed = TUNE.run * (carries(world, c) ? TUNE.runLoad : 1);
  c.run = busy ? 0 : dir * speed;
  const on = c.on ?? -1;
  const under = on >= 0 && on < m.bodies.length ? m.bodies[on] : null;
  const rel = c.vx - (under ? under.vx : 0);
  c.grip = dir !== 0 || Math.abs(rel) > 30 ? TUNE.grip : TUNE.idleGrip;
  if (c.air > 0 && dir !== 0 && !busy) {
    const want = dir * speed;
    if (dir * c.vx < speed)
      c.vx = dir > 0 ? Math.min(want, c.vx + TUNE.airAccel * DT) : Math.max(want, c.vx - TUNE.airAccel * DT);
  }
  if (c.vy > TUNE.maxFall) c.vy = TUNE.maxFall;
}

/** This step's joints and the pairs that don't collide. */
function build(world: World, m: Mem): void {
  const { level } = world;
  const s = m.space;
  const g = TUNE.gravity;
  for (let i = 0; i < m.nc; i++) s.off[i] = alive(world.chars[i]) ? 0 : 1;
  for (let i = 0; i < m.nb; i++) s.off[m.nc + i] = boxAlive(world.boxes[i]) ? 0 : 1;

  for (let i = 0; i < level.boxes.length; i++) {
    const d = level.boxes[i];
    if (!d.pivot || world.boxes[i].dead) continue;
    const j = addJoint(s, J_PIN, -1, bodyOf(level, 1, i));
    j.ax = d.x + d.w / 2;
    j.ay = d.y + d.h / 2;
    j.lo = -d.tilt;
    j.hi = d.tilt;
    j.torque = TUNE.seesawFriction;
  }
  for (const r of level.ropes) {
    if (!alive(world.chars[r.a]) || !alive(world.chars[r.b])) continue;
    addJoint(s, J_ROPE, r.a, r.b).len = r.len;
  }
  for (const c of world.chars) {
    if (!alive(c)) continue;
    const i = c.slot;
    if ((c.gi ?? -1) >= 0) ignorePair(s, i, c.gi ?? -1);
    if (c.hk === H_BOX || c.hk === H_CHAR) {
      const held = heldBody(world, c);
      ignorePair(s, i, held);
      const j = addJoint(s, J_HOLD, i, held);
      if (carries(world, c)) {
        const hh = c.hk === H_CHAR ? CHAR_H / 2 : level.boxes[c.hi].h / 2;
        const hw = c.hk === H_CHAR ? CHAR_W / 2 : level.boxes[c.hi].w / 2;
        const over = -(c.hh + hh + 2);
        const pt = c.pt ?? 0;
        if (pt > 0) {
          // Putting down: round the front, from overhead to the feet.
          const th = (1 - pt / TUNE.putTicks) * 1.5707963267948966;
          const sn = dsin(th);
          j.ax = c.face * (c.hw + hw + 2) * sn;
          j.ay = over * dcos(th) + (c.hh - hh) * sn;
        } else j.ay = over;
        j.hz = TUNE.carryHz;
        j.damp = TUNE.carryDamp;
        j.down = TUNE.holdDown * g;
        j.force = TUNE.carryForce * g * (c.hk === H_CHAR ? 1 : level.boxes[c.hi].mass);
        if (c.hk === H_BOX) {
          j.up = 4;
          j.torque = 2 * g * hw * level.boxes[c.hi].mass;
        }
      } else {
        // A grip, at the hands: up raises them, down lowers them.
        j.ax = c.face * (c.hw + 1);
        j.ay = c.bits & IN_UP ? -c.hh : c.bits & IN_DOWN ? TUNE.gripDown : 0;
        j.bx = c.hx;
        j.by = c.hy;
        j.hz = TUNE.gripHz;
        j.force = TUNE.gripForce * g;
        j.down = TUNE.holdDown * g;
        // A loose box is held at its angle too, as far as the hands can (a seesaw's end isn't).
        if (!level.boxes[c.hi].pivot) {
          j.up = TUNE.gripHz;
          j.torque = TUNE.gripTorque;
        }
      }
    } else if (c.hk === H_LEDGE) {
      const b = m.bodies[c.hi];
      const j = addJoint(s, J_PIN, c.hi, i);
      j.ax = c.hx - b.x;
      j.ay = c.hy - b.y;
      j.bx = c.face * c.hw;
      j.by = -c.hh;
    } else if (c.hk === H_HANG) {
      ignorePair(s, i, c.hi);
      const j = addJoint(s, J_HOLD, c.hi, i);
      j.ax = c.hx;
      j.ay = c.hy;
      j.bx = c.face * c.hw;
      j.by = -c.hh;
      j.hz = 10;
      j.force = TUNE.hangForce * g;
    }
  }
}

/** After the physics: feet, squashes, plates, falls, hazards, checkpoints and the exit. */
function after(world: World, m: Mem): void {
  const { level } = world;
  const s = m.space;
  const firstFixed = bodyOf(level, 2, 0);

  // Movers end exactly where they're meant to be.
  for (let i = 0; i < level.movers.length; i++) {
    const d = level.movers[i];
    const mv = world.movers[i];
    const f = along(d, mv.p);
    mv.x = d.x + d.w / 2 + d.dx * f;
    mv.y = d.y + d.h / 2 + d.dy * f;
  }

  // Feet: a contact under a character (a floor, not a wall) is something it stands on.
  // Squeezes: how far each character and box is pushed into something fixed.
  const n = m.nc + m.nb;
  const foot = m.foot;
  const squeeze = m.squeeze;
  foot.fill(-1);
  squeeze.fill(0);
  for (let k = 0; k < s.nContacts; k++) {
    const ct = s.contacts[k];
    if (ct.sep > 1.5) continue;
    if (ct.b < m.nc && ct.ny < -FLOOR_NY && (foot[ct.b] < 0 || ct.pn > 0)) foot[ct.b] = ct.a;
    if (ct.a < m.nc && ct.ny > FLOOR_NY && (foot[ct.a] < 0 || ct.pn > 0)) foot[ct.a] = ct.b;
    if (ct.a < n && ct.b >= firstFixed) squeeze[ct.a] = Math.min(squeeze[ct.a], ct.sep);
    if (ct.b < n && ct.a >= firstFixed) squeeze[ct.b] = Math.min(squeeze[ct.b], ct.sep);
  }

  for (const c of world.chars) {
    if (!alive(c)) continue;
    const i = c.slot;
    const was = c.air;
    if (foot[i] >= 0 && c.vy > -200 + (foot[i] < m.bodies.length ? m.bodies[foot[i]].vy : 0)) {
      if (was > 8) world.events.push([EV_LAND, i, Math.round(m.vy0[i])]);
      c.air = 0;
      c.on = foot[i];
    } else {
      c.air = Math.min(c.air + 1, 999);
      c.on = -1;
    }
    if ((c.gi ?? -1) >= 0) {
      // The ghost ends once they're apart, unless the character is still rising towards it from
      // below (climbing up over a teammate they hung under): then it lasts until they're past.
      const g = m.bodies[c.gi ?? -1];
      const rising = c.vy < 0 && by0(c) > by1(g) - 1 && bx1(c) > bx0(g) && bx1(g) > bx0(c);
      if (apart(c, g, 1) && !rising) c.gi = -1;
    }
    c.sq = squeeze[i] < -TUNE.squashDepth ? (c.sq ?? 0) + 1 : 0;
  }

  // Bumps.
  for (let i = 0; i < m.nb; i++) {
    const k = m.nc + i;
    if (s.hitV[k] > TUNE.bump && !world.boxes[i].dead)
      world.events.push([EV_BUMP, Math.round(s.hitX[k]), Math.round(s.hitY[k]), Math.round(s.hitV[k])]);
  }

  // Boxes: squashed, or fallen out.
  for (let i = 0; i < m.nb; i++) {
    const b = world.boxes[i];
    if (b.dead) continue;
    b.sq = squeeze[m.nc + i] < -TUNE.squashDepth ? (b.sq ?? 0) + 1 : 0;
    if ((b.sq ?? 0) >= TUNE.squashTicks || by0(b) > level.h + 100) boxOut(world, i);
  }

  plates(world, m);

  for (const c of world.chars) {
    if (!alive(c)) continue;
    if (c.y - c.hh > level.h) out(world, c, 0);
    else if (level.hazards.some((h) => c.x + c.hw > h.x && c.x - c.hw < h.x + h.w && c.y + c.hh > h.y && c.y - c.hh < h.y + h.h))
      out(world, c, 1);
    else if ((c.sq ?? 0) >= TUNE.squashTicks) out(world, c, 2);
  }

  // Checkpoints: the last one touched (shared by everyone tied together).
  for (const c of world.chars) {
    if (!alive(c)) continue;
    for (let i = 1; i < level.checkpoints.length; i++) {
      const cp = level.checkpoints[i];
      if (i === c.cp || Math.abs(c.x - cp.x) >= 30 || Math.abs(c.y + c.hh - cp.y) >= 50) continue;
      for (const o of world.chars) {
        if (o.slot === c.slot || (m.group[o.slot] === m.group[c.slot] && alive(o))) {
          if (o.cp !== i) {
            o.cp = i;
            world.events.push([EV_CHECKPOINT, o.slot, i]);
          }
        }
      }
    }
  }

  const e = level.exit;
  for (const c of world.chars) {
    const home = alive(c) && c.x - c.hw >= e.x && c.x + c.hw <= e.x + e.w && c.y - c.hh >= e.y && c.y + c.hh <= e.y + e.h + 1;
    if (home !== c.home) world.events.push([EV_HOME, c.slot, home ? 1 : 0]);
    c.home = home;
  }
  if (world.chars.every((c) => c.home)) {
    world.done = world.tick;
    world.events.push([EV_DONE, world.tick]);
  }

  // A hold that's been pulled too far slips: a hang, a grip on a box too heavy or stuck to
  // move, a load caught on something.
  for (const c of world.chars) {
    if (!alive(c)) continue;
    let dx = 0;
    let dy = 0;
    let slip = 0;
    if (c.hk === H_HANG) {
      const t = world.chars[c.hi];
      dx = t.x + c.hx - (c.x + c.face * c.hw);
      dy = t.y + c.hy - (c.y - c.hh);
      slip = TUNE.hangSlip;
    } else if (c.hk === H_BOX && !carries(world, c)) {
      const b = world.boxes[c.hi];
      const cs = b.a === 0 ? 1 : dcos(b.a);
      const sn = b.a === 0 ? 0 : dsin(b.a);
      dx = b.x + cs * c.hx - sn * c.hy - (c.x + c.face * (c.hw + 1));
      dy = b.y + sn * c.hx + cs * c.hy - c.y;
      slip = TUNE.gripSlip;
    } else if (carries(world, c) && (c.pt ?? 0) === 0) {
      // From where it's held to: over the head.
      const b = m.bodies[heldBody(world, c)];
      dx = b.x - c.x;
      dy = b.y + b.hh + 2 - (c.y - c.hh);
      slip = TUNE.carrySlip;
    } else continue;
    if (dx * dx + dy * dy > slip * slip) {
      release(world, c, false);
      c.gc = 15;
    }
  }
}

/**
 * Plates: a plate is pressed by every character and box resting on the ground over it, and on
 * top of those, and carried overhead or hanging from them, each counting 1.
 */
function plates(world: World, m: Mem): void {
  const { level } = world;
  if (level.plates.length === 0) return;
  const s = m.space;
  const n = m.nc + m.nb;
  const firstFixed = bodyOf(level, 2, 0);
  const inSet = m.inSet;
  for (let p = 0; p < level.plates.length; p++) {
    const plate = level.plates[p];
    inSet.fill(0);
    let count = 0;
    let again = true;
    // Those on the plate itself.
    for (let k = 0; k < s.nContacts; k++) {
      const ct = s.contacts[k];
      if (ct.sep > 1.5) continue;
      let top = -1;
      if (ct.ny < -FLOOR_NY && ct.a >= firstFixed && ct.b < n) top = ct.b;
      else if (ct.ny > FLOOR_NY && ct.b >= firstFixed && ct.a < n) top = ct.a;
      if (top < 0) continue;
      if (ct.px < plate.x - 2 || ct.px > plate.x + plate.w + 2 || Math.abs(ct.py - plate.y) > 8) continue;
      inSet[top] = 1;
    }
    // And everything resting on, carried by or hanging from those, until nothing more is added.
    while (again) {
      again = false;
      for (let k = 0; k < s.nContacts; k++) {
        const ct = s.contacts[k];
        if (ct.sep > 1.5 || ct.a >= n || ct.b >= n) continue;
        if (ct.ny < -FLOOR_NY && inSet[ct.a] && !inSet[ct.b]) {
          inSet[ct.b] = 1;
          again = true;
        } else if (ct.ny > FLOOR_NY && inSet[ct.b] && !inSet[ct.a]) {
          inSet[ct.a] = 1;
          again = true;
        }
      }
      for (const c of world.chars) {
        if (!alive(c)) continue;
        if (inSet[c.slot] && carries(world, c)) {
          const h = heldBody(world, c);
          if (!inSet[h]) {
            inSet[h] = 1;
            again = true;
          }
        }
        if (c.hk === H_HANG && inSet[c.hi] && !inSet[c.slot]) {
          inSet[c.slot] = 1;
          again = true;
        }
      }
    }
    for (let i = 0; i < n; i++) {
      if (!inSet[i]) continue;
      if (i < m.nc) count += alive(world.chars[i]) ? 1 : 0;
      else if (!level.boxes[i - m.nc].pivot && !world.boxes[i - m.nc].dead) count++;
    }
    const st = world.plates[p];
    st.load = count;
    const down = count >= plate.need || (plate.latch && st.on);
    if (down !== st.on) world.events.push([EV_PLATE, p, down ? 1 : 0]);
    st.on = down;
  }
}

// ---------------------------------------------------------------------------------------------
// A world as numbers, for frames: everything that changes, rounded for the wire.

const r2 = (n: number): number => Math.round(n * 100) / 100;
const r4 = (n: number): number => Math.round(n * 10000) / 10000;

/** Everything in the world that changes (but not its events), as a flat list of numbers. */
export function packState(world: World): number[] {
  const s: number[] = [world.tick, world.done ?? -1];
  for (const c of world.chars) {
    s.push(
      r2(c.x),
      r2(c.y),
      r2(c.vx),
      r2(c.vy),
      c.face,
      c.bits,
      c.prev,
      c.air,
      c.hk,
      c.hi,
      r4(c.hx),
      r4(c.hy),
      c.by,
      c.cp,
      c.dead,
      c.home ? 1 : 0,
      c.jb ?? 99,
      c.jp ?? 0,
      c.sq ?? 0,
      c.gi ?? -1,
      c.pt ?? 0,
      c.gc ?? 0,
      c.on ?? -1,
    );
  }
  for (const b of world.boxes) s.push(r2(b.x), r2(b.y), r4(b.a), r2(b.vx), r2(b.vy), r4(b.w), b.dead ?? 0, b.sq ?? 0);
  for (const m of world.movers) s.push(r4(m.p), r2(m.x), r2(m.y));
  for (const p of world.plates) s.push(p.on ? 1 : 0, p.load);
  return s;
}

/** Put a packed state into a world of the same level and count (from `newWorld`). */
export function unpackState(world: World, s: readonly number[]): void {
  let i = 0;
  world.tick = s[i++];
  const done = s[i++];
  world.done = done < 0 ? null : done;
  for (const c of world.chars) {
    c.x = s[i++];
    c.y = s[i++];
    c.vx = s[i++];
    c.vy = s[i++];
    c.face = s[i++];
    c.bits = s[i++];
    c.prev = s[i++];
    c.air = s[i++];
    c.hk = s[i++];
    c.hi = s[i++];
    c.hx = s[i++];
    c.hy = s[i++];
    c.by = s[i++];
    c.cp = s[i++];
    c.dead = s[i++];
    c.home = s[i++] === 1;
    c.jb = s[i++];
    c.jp = s[i++];
    c.sq = s[i++];
    c.gi = s[i++];
    c.pt = s[i++];
    c.gc = s[i++];
    c.on = s[i++];
  }
  for (const b of world.boxes) {
    b.x = s[i++];
    b.y = s[i++];
    b.a = s[i++];
    b.vx = s[i++];
    b.vy = s[i++];
    b.w = s[i++];
    b.dead = s[i++];
    b.sq = s[i++];
  }
  for (const m of world.movers) {
    m.p = s[i++];
    m.x = s[i++];
    m.y = s[i++];
  }
  for (const p of world.plates) {
    p.on = s[i++] === 1;
    p.load = s[i++];
  }
}

export type { SimEvent };
