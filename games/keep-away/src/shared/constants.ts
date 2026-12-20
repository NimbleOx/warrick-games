export const TICK_HZ = 30;
export const TICK_MS = 1000 / TICK_HZ;

/** The arena is a square this many units a side. x runs right and y runs DOWN (0 = top edge). */
export const ARENA = 1000;
/** One keep per corner: 0 top left, 1 top right, 2 bottom right, 3 bottom left. */
export const SEATS = 4;

// Angles are whole steps of 0.1°, so headings and paddle positions cross the wire as integers.
export const TURN = 3600;
export const HALF_TURN = 1800;
export const QUARTER = 900;

// A keep, in its own corner's units: the corner is the origin and both axes run into the arena.
/** Bricks are squares this size. */
export const CELL = 50;
/** The core is this many cells square, tucked into the corner. */
export const CORE_CELLS = 3;
/** Rings of bricks around the core. One: every brick is all that stands between a ball and the core behind it. */
export const LAYERS = 1;
export const CORE = CELL * CORE_CELLS;
/** How far the bricks reach from the corner along each wall. */
export const KEEP = CELL * (CORE_CELLS + LAYERS);

export interface Brick {
  /** The brick's corner nearest the keep's corner. */
  x: number;
  y: number;
}

/** Every brick of a keep. Bit i of a seat's `bricks` says whether brick i still stands. */
export const BRICKS: readonly Brick[] = (() => {
  const out: Brick[] = [];
  const n = CORE_CELLS + LAYERS;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      if (Math.max(i, j) >= CORE_CELLS) out.push({ x: i * CELL, y: j * CELL });
    }
  }
  return out;
})();
export const ALL_BRICKS = 2 ** BRICKS.length - 1;

// Paddles slide round a quarter circle centred on their corner.
export const PADDLE_R = 300;
/** Half the paddle's width, as an angle: 11° either side of its centre. */
export const PADDLE_HALF = 110;
/** Steps a paddle moves in a tick: 3.2°, so the whole arc in about two thirds of a second. */
export const PADDLE_SPEED = 32;
/** A ball that just clips the end of the paddle still bounces. */
export const PADDLE_PAD = 15;
/** How far a hit on the paddle's very tip turns the ball (30°); a hit on its centre adds nothing. */
export const ENGLISH = 300;
/** A ball always leaves a paddle within this angle of straight out (70°). */
export const PADDLE_CONE = 700;

// Balls. Speed is in eighths of a unit per tick.
export const BALL_R = 8;
export const SPEED_UNIT = 8;
export const BALL_START = 72;
export const BALL_MAX = 128;
/** Each paddle hit speeds the ball up a little. */
export const BALL_BUMP = 2;
/** A ball fired from a catch goes at least this fast, and gains HOT_BONUS over what it had. The brick it hits takes its neighbours with it. */
export const BALL_HOT = 100;
export const HOT_BONUS = 16;
/** The slowest any ball goes rises by one step every this many ticks of the round. */
export const RAMP_TICKS = 30;
/** After a bounce a ball's heading is kept this far (8°) from straight along a wall, so it can't rattle between two walls for ever. */
export const AXIS_MARGIN = 80;

/** A caught ball flies off by itself after this long (1.2 s). */
export const HOLD_MAX = 36;
/** After a launch, the paddle can't catch again for this long (2 s). */
export const CATCH_COOL = 60;

/** A new ball sits in the middle this long before it moves. */
export const FIRST_BALL_WAIT = 30;
export const NEW_BALL_WAIT = 45;
/** One more ball every 8 seconds, up to the game's setting. A keep that falls adds one more on top. */
export const BALL_EVERY = 8 * TICK_HZ;

/** From 40 seconds in, paddles shrink, down to nothing at 1:40. */
export const SHRINK_START = 40 * TICK_HZ;
export const SHRINK_END = 100 * TICK_HZ;
/** A round that still isn't settled by two minutes goes to whoever has the most bricks left. */
export const ROUND_MAX = 120 * TICK_HZ;
