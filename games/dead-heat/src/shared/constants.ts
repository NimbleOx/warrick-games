// Dead Heat's numbers. Distances are in px of the logical view (VIEW_W × VIEW_H), heights are
// above the running line (up is positive), times are in ticks (TICK_HZ a second).
//
// Every vertical number in the sim is a multiple of 1/16 px, so heights and speeds stay exact in
// floating point and a runner's state packs into integers (see runner.ts and solver.ts). Keep it
// that way when changing them.

export const TICK_HZ = 60;

// ---------------------------------------------------------------------------------------------
// The round.

/** Lives a runner starts a round with. */
export const LIVES = 3;
/** The finish line is this many ticks in (75 s). */
export const COURSE_TICKS = 4500;
/** Clear road at the start before the first obstacle. */
export const RUNUP_TICKS = 150;

/** Ticks from the pack reaching a pickup to the pack reaching its drop slot (3.5 s). */
export const DROP_TICKS = 210;
/** A human whose inputs are more than this behind the clock is run on with the button let go. */
export const MAX_LAG_TICKS = 60;

/** Points for each full second lasted. */
export const POINTS_PER_SECOND = 1;
/** Points for winning (or sharing) a round. */
export const WIN_POINTS = 10;

// ---------------------------------------------------------------------------------------------
// Speed: px per tick, a function of the tick alone (course.ts `speedAt`, `xAt`). It rises in a
// straight line from SPEED_START to SPEED_MID at SPEED_MID_TICK, then faster to SPEED_END at the
// finish, and stays there after.

export const SPEED_START = 3;
export const SPEED_MID = 4;
export const SPEED_MID_TICK = 3600;
export const SPEED_END = 5;

// ---------------------------------------------------------------------------------------------
// The runner.

/** The runner's sprite box: its x is the pack's x (xAt), its y the feet's height. */
export const RUNNER_W = 10;
export const RUNNER_H = 14;
/** The part of the runner that touches things: feet and body, from x + BODY_X0 to x + BODY_X1. */
export const BODY_X0 = 2;
export const BODY_X1 = 8;
/** How tall the body is for hazards (a little under the sprite: near misses don't count). */
export const BODY_H = 12;

/** Speed straight up on the tick of a jump. */
export const JUMP_V = 4.5;
/** Gravity while a jump rises with the button held: a hold is a long jump. */
export const GRAVITY_HOLD = 0.1875;
/** Gravity otherwise: a tap (let go at once) is a short hop. */
export const GRAVITY = 0.5;
/** Fastest fall. */
export const MAX_FALL = 8;
/** A press this many ticks before landing (counting the press's tick) still jumps on landing. */
export const BUFFER_TICKS = 6;
/** A press this many ticks after running off an edge still jumps. */
export const COYOTE_TICKS = 5;

/** A runner whose feet drop this far below the running line (in a pit) has crashed. */
export const PIT_DEPTH = 32;

/** After a crash, off the course for this long (0.8 s). */
export const DOWN_TICKS = 48;
/** Blinking lasts at least this long (1 s)... */
export const BLINK_MIN_TICKS = 60;
/** ...and ends only when nothing (obstacle, pit or drop) is within this many ticks of running ahead. */
export const REACT_TICKS = 45;

// ---------------------------------------------------------------------------------------------
// Pickups.

/** A pickup's box: PICKUP_SIZE square, its bottom PICKUP_Y above the running line (a long jump reaches it, a hop doesn't). */
export const PICKUP_SIZE = 10;
export const PICKUP_Y = 50;

// ---------------------------------------------------------------------------------------------
// The screen (client).

/** The logical view, scaled up without smoothing. */
export const VIEW_W = 480;
export const VIEW_H = 270;
/** Screen y of the running line. */
export const GROUND_Y = 200;
/** Screen x of your own runner's x (the course scrolls under it). */
export const RUNNER_SCREEN_X = 96;
/** Other runners are drawn this many ticks behind the clock (see the design notes). */
export const GHOST_DELAY_TICKS = 6;
/** Your own runner's states kept by tick, to compare with the room's and rewind (5 s). */
export const KEEP_TICKS = 300;

// ---------------------------------------------------------------------------------------------
// The network and the room.

/** The client sends its inputs this often. */
export const SEND_MS = 100;
/** The room's loop sends a frame this often while a round is on. */
export const FRAME_MS = 100;
/** The countdown before each round. */
export const COUNTDOWN_MS = 3000;
/** The results after a round, before the next countdown. */
export const ROUNDOVER_MS = 7000;
