/** Dice in the game. */
export const DICE = 6;

/**
 * How long a throw tumbles on screen. The server never waits for it: clients animate from
 * `Turn.rollAt` on timers, and the pauses below are long enough to hold it.
 */
export const ROLL_MS = 900;
/** How long a bust stays on show before the next turn (the tumble, then the bad news). */
export const BUST_PAUSE_MS = 2800;
/** How long a bank stays on show before the next turn. */
export const BANK_PAUSE_MS = 1800;

/** A CPU thinks this long after the dice have landed, so everyone can read the roll. */
export const CPU_THINK_MIN_MS = 900;
export const CPU_THINK_MAX_MS = 1700;
/** A CPU's pick is on show this long before it banks or rolls. */
export const CPU_SHOW_MS = 1000;
/** A CPU's wait before a turn's first throw. */
export const CPU_READY_MS = 800;

/** How long the game waits for a player who isn't connected before it plays their turn out. */
export const AWAY_MS = 5000;
