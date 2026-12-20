// Bow Out's numbers: the world, the archer's body, the bow, the arrows. The room, the screen and the
// CPU archers all read them here, so the arc preview and a CPU's aim match what the room flies.
//
// The world is 1600 × 900 units, x to the right and y DOWN (as a canvas draws). Angles are in
// radians, measured from +x towards +y, so "up and to the right" is a negative angle.

/** Physics steps a second, and how many the room takes per frame it sends (20 frames a second). */
export const SIM_HZ = 60;
export const DT = 1 / SIM_HZ;
export const STEPS_PER_FRAME = 3;
export const FRAME_MS = (1000 * STEPS_PER_FRAME) / SIM_HZ;

export const WORLD_W = 1600;
export const WORLD_H = 900;
/** A body whose hips fall below this is out. */
export const KILL_Y = WORLD_H + 140;
/** Most archers in a round. */
export const MAX_ARCHERS = 4;

/** Player colours, picked to read on the arenas' skies. */
export const PLAYER_COLORS = ["#ff5d5d", "#4aa8ff", "#57d977", "#ffc93c", "#ff7ad9", "#35e0d0", "#ff9742", "#b89cff"] as const;

// ---------------------------------------------------------------- timing (in physics ticks)

/** The countdown before a round opens. */
export const COUNTDOWN_TICKS = 3 * SIM_HZ;
/** How long a round may last before it goes to the side with the most health: 90 s for two archers, 15 s more for each one more. */
export const roundTicks = (archers: number): number => (60 + 15 * Math.min(4, Math.max(2, archers))) * SIM_HZ;
/** How long a finished round stays on screen before the next one's countdown. */
export const ROUND_END_TICKS = Math.round(3.5 * SIM_HZ);

// ---------------------------------------------------------------- the bow

/** The least power a shot can have, and the launch speeds at power 0 and 1 (units a second). */
export const MIN_POWER = 0.2;
export const SPEED_MIN = 430;
export const SPEED_MAX = 1400;
/** A release sooner than this after the draw began waits until it. */
export const DRAW_MIN_TICKS = 18;
/** The draw is at full power from here. */
export const DRAW_FULL_TICKS = 54;
/** After a shot, how long until the next draw can begin (nocking an arrow). */
export const NOCK_TICKS = 24;
/** The arrow leaves from this far along the aim, measured from the shoulder (the body's NECK point). */
export const BOW_REACH = 36;
/** Arrows fall at this (units/s²); bodies fall faster, so a hop is quick. */
export const ARROW_G = 900;
export const BODY_G = 1500;
export const ARROW_LEN = 46;

/** The most power a draw held for `ticks` can loose: MIN_POWER at DRAW_MIN_TICKS, 1 from DRAW_FULL_TICKS. */
export function chargeAt(ticks: number): number {
  const t = (ticks - DRAW_MIN_TICKS) / (DRAW_FULL_TICKS - DRAW_MIN_TICKS);
  return MIN_POWER + (1 - MIN_POWER) * Math.min(1, Math.max(0, t));
}

// ---------------------------------------------------------------- arrows

/** What an arrow is. 0 is the plain one; the others come from crates, one held at a time. */
export const A_PLAIN = 0;
/** Anvil: slower, hits half as hard again and always knocks its target down. */
export const A_HEAVY = 1;
/** Fork: splits into three a moment after it leaves the bow. */
export const A_SPLIT = 2;
/** Skipper: bounces off platforms, blocks and the arena's sides up to three times. */
export const A_BOUNCE = 3;
export type ArrowKind = typeof A_PLAIN | typeof A_HEAVY | typeof A_SPLIT | typeof A_BOUNCE;
export const SPECIAL_KINDS = [A_HEAVY, A_SPLIT, A_BOUNCE] as const;

export interface ArrowSpec {
  /** What the screen calls it. */
  name: string;
  /** One line for the HUD. */
  blurb: string;
  /** Launch speed, damage and shove, as multiples of the plain arrow's. */
  speed: number;
  damage: number;
  knock: number;
}

export const ARROWS: Readonly<Record<ArrowKind, ArrowSpec>> = {
  [A_PLAIN]: { name: "Arrow", blurb: "", speed: 1, damage: 1, knock: 1 },
  [A_HEAVY]: { name: "Anvil", blurb: "Slow and heavy: knocks them flat", speed: 0.82, damage: 1.5, knock: 2.6 },
  [A_SPLIT]: { name: "Fork", blurb: "Splits into three in the air", speed: 1, damage: 0.6, knock: 0.6 },
  [A_BOUNCE]: { name: "Skipper", blurb: "Bounces three times", speed: 1, damage: 1.1, knock: 1 },
};

/** A Fork splits this long after it leaves the bow, into arrows this far apart (radians). */
export const SPLIT_TICKS = 13;
export const SPLIT_SPREAD = 0.11;
export const BOUNCES = 3;
export const BOUNCE_KEEP = 0.72;

/** The launch speed of a shot of `power` (0–1) with an arrow of `kind`. */
export function speedOf(power: number, kind: ArrowKind = A_PLAIN): number {
  const p = Math.min(1, Math.max(0, power));
  return (SPEED_MIN + (SPEED_MAX - SPEED_MIN) * p) * ARROWS[kind].speed;
}

/** Where an arrow loosed at (x, y) with speed (vx, vy) is `t` seconds later, while nothing stops it. */
export function arcAt(x: number, y: number, vx: number, vy: number, t: number): { x: number; y: number } {
  return { x: x + vx * t, y: y + vy * t + 0.5 * ARROW_G * t * t };
}

/**
 * The angle to loose at, at `speed`, to pass through a point (dx, dy) away (y down). The flatter of
 * the two arcs, or the lobbed one with `lob`. Null when the point is out of reach at that speed.
 */
export function aimAt(dx: number, dy: number, speed: number, lob = false): number | null {
  const g = ARROW_G;
  const ax = Math.abs(dx);
  if (ax < 1e-6) return dy < 0 ? -Math.PI / 2 : Math.PI / 2;
  const v2 = speed * speed;
  // With up = -dy: tan θ = (v² ∓ √(v⁴ − g(g·ax² + 2·up·v²))) / (g·ax).
  const up = -dy;
  const disc = v2 * v2 - g * (g * ax * ax + 2 * up * v2);
  if (disc < 0) return null;
  const root = Math.sqrt(disc);
  const elev = Math.atan2(lob ? v2 + root : v2 - root, g * ax);
  // `elev` is above the horizon; on screen that's a negative angle, mirrored for a target to the left.
  return dx >= 0 ? -elev : -(Math.PI - elev);
}

// ---------------------------------------------------------------- the body

/** The body's points. F is the front (bow) side, B the back (string) side. */
export const HEAD = 0;
export const NECK = 1;
export const HIP = 2;
export const ELBOW_F = 3;
export const HAND_F = 4;
export const ELBOW_B = 5;
export const HAND_B = 6;
export const KNEE_F = 7;
export const FOOT_F = 8;
export const KNEE_B = 9;
export const FOOT_B = 10;
export const POINTS = 11;

/** Where an arrow can land on a body. */
export const PART_HEAD = 0;
export const PART_TORSO = 1;
export const PART_ARM = 2;
export const PART_LEG = 3;
export type Part = typeof PART_HEAD | typeof PART_TORSO | typeof PART_ARM | typeof PART_LEG;
export const PART_NAMES = ["head", "body", "arm", "leg"] as const;

export const HEAD_R = 13;

/**
 * The body's bones: the two points each joins, how thick it is (the radius an arrow hits), its
 * length when standing, and which part it counts as. Bone 0 is the head: a circle of HEAD_R round
 * the HEAD point (its two points are HEAD and NECK, for the angle an arrow sticks at).
 */
export const BONES: readonly { a: number; b: number; r: number; len: number; part: Part }[] = [
  { a: HEAD, b: NECK, r: HEAD_R, len: 19, part: PART_HEAD },
  { a: NECK, b: HIP, r: 10, len: 40, part: PART_TORSO },
  { a: NECK, b: ELBOW_F, r: 5, len: 19, part: PART_ARM },
  { a: ELBOW_F, b: HAND_F, r: 5, len: 19, part: PART_ARM },
  { a: NECK, b: ELBOW_B, r: 5, len: 19, part: PART_ARM },
  { a: ELBOW_B, b: HAND_B, r: 5, len: 19, part: PART_ARM },
  { a: HIP, b: KNEE_F, r: 6, len: 26, part: PART_LEG },
  { a: KNEE_F, b: FOOT_F, r: 6, len: 26, part: PART_LEG },
  { a: HIP, b: KNEE_B, r: 6, len: 26, part: PART_LEG },
  { a: KNEE_B, b: FOOT_B, r: 6, len: 26, part: PART_LEG },
];

/** Standing, the top of the head is this far over the feet; ducked, this far. */
export const STAND_H = 124;
export const DUCK_H = 82;

export const MAX_HEALTH = 100;
/** Damage by part at a middling impact speed. It scales with the impact speed (see `impactScale`). */
export const PART_DAMAGE: readonly number[] = [38, 20, 10, 12];
/** How an arrow's speed at impact scales its damage: 0.6 for a slow one up to 1.25 flat out. */
export function impactScale(speed: number): number {
  return Math.min(1.25, Math.max(0.6, speed / 1100));
}

// ---------------------------------------------------------------- dodging

export type Dodge = "hop" | "duck";
/** One cooldown for both dodges, from when the dodge began. */
export const DODGE_TICKS = 84;
/** A hop's take-off speed (about 95 units high, 0.7 s in the air). */
export const HOP_V = 535;
/** How long a duck stays down. */
export const DUCK_TICKS = 34;

// ---------------------------------------------------------------- archer states

/** Standing on a platform: can draw, loose and dodge. */
export const ST_STAND = 0;
/** In the air from a hop: can draw and loose; any hit knocks it down. */
export const ST_HOP = 1;
/** Ducked: can draw and loose. */
export const ST_DUCK = 2;
/** Knocked down: a loose body. It gets up if it comes to rest on a platform. */
export const ST_DOWN = 3;
/** Getting up: nothing to do for a moment. */
export const ST_RISE = 4;
/** Out of the round, the body still on screen (loose). */
export const ST_OUT = 5;
/** Out of the round and gone from the world (it fell away, or its player left). Not drawn. */
export const ST_GONE = 6;

// ---------------------------------------------------------------- crates

/** A crate is hit within this of its centre. It drifts down at CRATE_FALL units a second. */
export const CRATE_R = 26;
export const CRATE_FALL = 62;
/** The first crate comes this long into a round, the next this long after the last one went (ticks, lo–hi). */
export const CRATE_FIRST: readonly [number, number] = [5 * SIM_HZ, 8 * SIM_HZ];
export const CRATE_GAP: readonly [number, number] = [7 * SIM_HZ, 12 * SIM_HZ];
