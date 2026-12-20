/** Always four at the table: CPUs take the seats nobody did. */
export const SEATS = 4;
export const HAND_SIZE = 13;
export const PASS_COUNT = 3;

/** CPU thinking time for a play, so everyone can follow. */
export const CPU_THINK_MIN_MS = 500;
export const CPU_THINK_MAX_MS = 1000;
/** How long the game waits for a player who isn't connected before it plays for them. */
export const AWAY_MS = 5000;
/** The same, while everyone is choosing their pass. */
export const PASS_AWAY_MS = 10000;
/** Choosing a pass gets this many times the play clock. */
export const PASS_CLOCK_FACTOR = 2;

/** A full trick stays on the table this long before its winner takes it. */
export const TRICK_SHOW_MS = 1400;
/** The score sheet after a hand stays up this long, unless everyone here says they're ready first. */
export const HAND_END_MS = 12000;
