/** The world steps at a fixed rate, and time in it is counted in whole ticks. */
export const TICK_HZ = 60;
export const DT = 1 / TICK_HZ;

/** Seconds to ticks, and ticks to milliseconds (for times on screen). */
export const secs = (s: number): number => Math.round(s * TICK_HZ);
export const ticksToMs = (ticks: number): number => Math.round((ticks * 1000) / TICK_HZ);

/** At most this many karts in a round (the kit's `MAX_PLAYERS`). Slots are 0 to 7. */
export const MAX_KARTS = 8;

// ---------------------------------------------------------------------------------------------
// The round over the network.

/** The room's loop runs this often: it steps the world and sends a frame. */
export const ROOM_TICK_MS = 50;
/** World steps per room tick (60 Hz in 20 Hz ticks). */
export const STEPS_PER_ROOM_TICK = 3;
/** The countdown before karts may move: `world.go`. */
export const COUNTDOWN_TICKS = secs(3);
/** A wrecked kart comes back after this long. */
export const RESPAWN_TICKS = secs(2.5);
/** The room saves each player's knockouts, wrecks and the time left this often. */
export const CHECKPOINT_TICKS = secs(5);
/**
 * The room never steps more than this far behind its clock: past it (the loop stopped, or a slow
 * moment), it moves `startAt` on instead of sprinting to catch up.
 */
export const MAX_CATCHUP_TICKS = 12;

/** One paint per kart: bright, warm and cool in turn, reading on the dark grey deck. */
export const PLAYER_COLORS = [
  "#ff5f6b", // cherry
  "#3db7ff", // sky
  "#ffd23d", // sunflower
  "#4fd18b", // mint
  "#ff8a3d", // tangerine
  "#b48cff", // lilac
  "#2fd6c8", // teal
  "#f2efe6", // chalk
] as const;

/** CPU drivers are called "CPU <name>", the first not yet taken. */
export const CPU_NAMES = ["Dent", "Scuff", "Clunk", "Rivet", "Grille", "Hubcap", "Tailgate", "Sprocket", "Dinky", "Wobble"];
