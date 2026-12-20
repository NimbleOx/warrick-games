import { secs } from "./constants";

/**
 * Slippery Slope's numbers: the sled's handling, the air, wipeouts and the slipstream. They live
 * apart from `sim.ts` so the courses (`courses.ts`, which `sim.ts` imports) can work out their
 * speed limits from the same grip and brakes; `sim.ts` exports them all again. Measure before
 * changing (the tests pin the speeds below).
 */

/** The pull down the fall line is `gravity × grade` (units a second, a second). */
const GRAVITY = 900;
/** The runners' constant drag (units a second, a second). */
const FRICTION = 6;

export const TUNE = {
  /** A sled's radius. */
  radius: 20,

  // The slope.
  gravity: GRAVITY,
  friction: FRICTION,
  /**
   * Drag along the heading with the square of speed (per unit): terminal speed on a grade g is
   * sqrt((gravity × g − friction) / drag). Untucked: 620 on 0.25, 785 on 0.40, 350 on 0.08.
   */
  drag: (GRAVITY * 0.25 - FRICTION) / (620 * 620),
  /** Tucked: 730 on 0.25, 925 on 0.40. */
  tuckDrag: (GRAVITY * 0.25 - FRICTION) / (730 * 730),
  /** The brake: a constant drag (heels in the snow). Enough to stop on the steepest pitch. */
  brake: 720,
  /** Carving: steering takes this share of the forward speed off a second, at full lock. */
  carve: 0.12,

  // The snow.
  /** In the powder the square drag is this many times more, plus a constant part: about half speed. */
  powderDrag: 3.6,
  powderFriction: 24,
  /** On ice: the drags' share (fast), the grip's share and the steering's share (hardly turns). */
  iceDrag: 0.7,
  iceGrip: 0.12,
  iceTurn: 0.25,

  // Grip and steering.
  /**
   * Sideways speed taken off a second, at most: more than this and the sled slides. A bend of
   * radius r can be taken at sqrt(grip × r): about 520 at 500, 640 at 760, 780 at 1130.
   */
  grip: 540,
  /** Grip's share while braking and steering above `slideSpeed` (the back slides round). */
  brakeGrip: 0.35,
  slideSpeed: 200,
  /** Turning is a little quicker in a brake slide. */
  brakeTurn: 1.3,
  /** Grip's share while `slip` runs (a wipeout). */
  slipGrip: 0.15,
  /** Turn rate at full lock (radians a second), from `turnFullSpeed` up. */
  turnRate: 1.9,
  turnFullSpeed: 220,
  /** Below `turnFullSpeed` the turn rate falls with speed, but never below this share: a stopped sled still turns. */
  turnMin: 0.7,
  /** Tucked, the turn rate's share. */
  tuckTurn: 0.55,
  /** Spin (from a wipeout) dies away at this rate (per second). */
  spinDamp: 2.4,

  // Bumping.
  /** Banks: the share of speed into them that bounces back, and the speed along them lost for each unit a second into them. */
  bankBounce: 0.35,
  bankScrape: 0.5,
  /** Pressed nose-first against a bank, a slow sled turns along it at this rate (radians a second), less the faster it goes, none from `bankTurnTop`. */
  bankTurn: 2.5,
  bankTurnTop: 400,
  /** Pressed against an obstacle in its way, a slow sled slips round it this fast across the run (units a second), with the same fade. */
  slipRound: 90,
  /** A sled slower than `clamberTop` isn't stopped by a log: it clambers over it, held to `clamber` while it does (units a second). */
  clamber: 70,
  clamberTop: 120,
  /** Sled against sled: restitution, a little extra push apart (units a second), and how far apart in height they pass. */
  bumpBounce: 0.3,
  bumpPush: 30,
  bumpHeight: 24,
};

/** Tucked from a crawl, the rider paddles: a push that tapers to nothing at `top`. */
export const PADDLE = { top: 150, accel: 220 };

/** At GO every sled is pushed off to this speed along its heading. */
export const PUSH = { speed: 260 };

/** The air. A hop: 0.5 s and 27 high on any grade (`z` is the height above the slope under the sled). */
export const AIR = {
  /** Gravity on `vz`. */
  gravity: 864,
  /** A hop's lift. */
  hop: 216,
  /** Turning in the air at full lock (radians a second): enough to line up a landing. */
  turn: 1.1,
};

/**
 * Landing: pointing within `straight` of the way it's travelling after `minAir` ticks or more of
 * air, a burst of `perAir` ticks for every tick of air (at most `max`); more than `sideways` off, a
 * wipeout.
 */
export const LAND = {
  minAir: secs(0.6),
  straight: 0.3,
  sideways: 1.0,
  perAir: 1,
  max: secs(1.2),
};

/** A speed burst (a gate, or a straight landing): pushes the sled towards `speed`. */
export const BOOST = { speed: 1000, accel: 800, gate: secs(1.2) };

/** A wipeout (an obstacle, or a sideways landing). */
export const WIPE = {
  /** The share of speed kept. Off an obstacle it glances away down the run, this much to the side (1: 45°). */
  keep: 0.3,
  glance: 0.6,
  /** Spin given (radians a second: about one turn over the tumble, so it comes out facing much as it went in), and how long it tumbles out of control. */
  spin: 15,
  spun: secs(1),
  /** After the tumble, how long it can't wipe out again (flashing). */
  safe: secs(1.5),
  /** Into an obstacle slower than this (units a second, towards its centre), it's only blocked: a graze, or pressed against it. */
  minSpeed: 100,
};

/**
 * The slipstream ("tow"): a sled running close behind another, in line with it, on the piste and
 * on the ground, gets less drag while it's tucked. The world sets each sled's `tow` (0 to 1) every tick; `stepSled`
 * uses it.
 */
export const TOW = {
  /** The sled ahead must be this far ahead along the run (centre to centre), at most, and this close across. */
  near: 50,
  far: 380,
  across: 40,
  /** `tow` rises to 1 over this many ticks in a tow, and falls to 0 over this many out of one. */
  rise: 30,
  fall: 50,
  /** At full tow, the square drag's share taken off a tucked sled (about 15% more terminal speed; none sitting up). */
  drag: 0.25,
};
