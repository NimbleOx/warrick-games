import { secs } from "./constants";

/**
 * Milk Run's numbers: the float's handling and the pickups. They live apart from `sim.ts` so the
 * tracks (`tracks.ts`, which `sim.ts` imports) can work out their speed limits from the same grip;
 * `sim.ts` exports them all again. Measure before changing (see the README).
 */
export const TUNE = {
  /** A float's radius. */
  radius: 20,

  // Driving.
  /** Top speed on the gas, on the road. */
  topSpeed: 600,
  /** The engine's push from a standstill; it tapers to nothing at top speed. */
  accel: 1000,
  /** Braking while still rolling forwards. */
  brake: 800,
  /** Reversing: its push from a standstill, and its top speed. */
  reverseAccel: 600,
  reverseTop: 200,
  /** Rolling drag with no pedal: a constant part and a part in proportion to speed (per second). */
  rollDrag: 120,
  linDrag: 0.6,
  /** Above top speed (off a Gold Top, or thrown), the extra speed bleeds off at this rate (per second). */
  overDrag: 2.2,

  // The verge.
  /** On the verge the engine's top speed is this, and faster than it bleeds off at `vergeDrag` a second. */
  vergeTop: 300,
  vergeDrag: 3,

  // Grip and steering.
  /**
   * Sideways speed taken off a second, at most: more than this and the float slides. A bend of
   * radius r can be taken at sqrt(gripMax × r): flat out (600) from about 670 up, about 490 at 450,
   * about 370 at 250 (the hairpin).
   */
  gripMax: 540,
  /** Grip's share while braking and steering above `slideSpeed` (the back steps out). */
  brakeGrip: 0.3,
  slideSpeed: 160,
  /** Turning is a little quicker in a brake slide. */
  brakeTurn: 1.3,
  /** Grip's share while `slip` runs (spun out). */
  slipGrip: 0.15,
  /** Turn rate at full lock (radians a second), reached at `turnFullSpeed` and above; less below it. */
  turnRate: 2.0,
  turnFullSpeed: 220,
  /** Spin (from hits) dies away at this rate (per second). */
  spinDamp: 2.4,

  // Bumping.
  /** Walls: the share of speed into them that bounces back, and of speed along them kept. */
  wallBounce: 0.3,
  wallScrape: 0.85,
  /** Float against float: restitution, and a little extra push apart (units a second). */
  bumpBounce: 0.3,
  bumpPush: 30,
};

/** Gold Top: a boost. */
export const BOOST = { ticks: secs(1.5), speed: 860, accel: 2400 };

/** Runaway Churn: rolls down the road following the track. */
export const CHURN = {
  speed: 1000,
  life: secs(4),
  radius: 14,
  /** Launched this far ahead of the float's centre (along the track). */
  ahead: 40,
  /** Drifts across the road towards the nearest float in front within `seek` (along the track), at most this fast. */
  drift: 320,
  seek: 1500,
};

/** Spilt Milk: a puddle. */
export const SPILL = {
  life: secs(30),
  radius: 24,
  /** Dropped this far behind the float's centre. */
  drop: 46,
  /** Its owner sets it off only once it's this old (a lap later, or coming back for it). */
  ownerSafe: secs(5),
  perKart: 3,
};

/** Bubble Wrap: a shield. */
export const SHIELD = { ticks: secs(8) };

/** A hit (a Churn or a puddle). */
export const HIT = {
  /** The share of speed kept. */
  keep: 0.3,
  /** Spin given (radians a second), and how long the engine and steering are out. */
  spin: 14,
  spun: secs(1),
  /** After the spin-out, how long it can't be hit again (flashing). */
  safe: secs(1.5),
};

/**
 * What a crate deals by place (`dealItem`): each pickup's weight is `[a, b]` → a + b × f, where f
 * runs from 0 (the leader) to 1 (last). The leader never gets a Churn.
 */
export const DEAL = {
  boost: [1, 3],
  churn: [0.75, 3],
  spill: [2.5, -1.5],
  shield: [2.5, -1.5],
};

/** Milk crates. */
export const PAD = {
  /** A float's centre this close takes the pickup. */
  reach: 34,
  /** A taken crate comes back after this long. */
  refill: secs(3),
};

/**
 * The slipstream ("tow"): a float running close behind another, roughly in line with it, gets a
 * little more top speed and pull. The world sets each float's `tow` (0 to 1) every tick; `stepKart`
 * uses it, on the road only, not while boosting or spun out.
 */
export const TOW = {
  /** The float ahead must be this far ahead along the track (its centre), at most, and this close across. */
  near: 60,
  far: 450,
  across: 45,
  /** `tow` rises to 1 over this many ticks in a tow, and falls to 0 over this many out of one. */
  rise: 30,
  fall: 50,
  /** At full tow: top speed's share more, and the engine's push's share more. */
  top: 0.08,
  accel: 0.4,
};
