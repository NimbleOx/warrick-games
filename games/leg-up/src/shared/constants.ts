/** The world steps at a fixed rate, and time in it is counted in whole ticks. */
export const TICK_HZ = 60;
export const DT = 1 / TICK_HZ;

/** Seconds to ticks, and ticks to milliseconds (for times on screen). */
export const secs = (s: number): number => Math.round(s * TICK_HZ);
export const ticksToMs = (ticks: number): number => Math.round((ticks * 1000) / TICK_HZ);

// ---------------------------------------------------------------------------------------------
// Characters and their input.

/** A level is played by 2, 3 or 4 characters. Slots are 0 to 3. */
export const MAX_CHARS = 4;
/** A character's box, in world units (about pixels at 1:1). Its position is its centre. */
export const CHAR_W = 28;
export const CHAR_H = 44;
/** Characters start side by side, this far apart, centred on the spawn point or checkpoint. */
export const SPAWN_GAP = 40;

/** Input bits: what a character's player is holding on a tick. 0 is nothing pressed. */
export const IN_LEFT = 1;
export const IN_RIGHT = 2;
export const IN_JUMP = 4;
export const IN_GRAB = 8;
export const IN_UP = 16;
export const IN_DOWN = 32;
export const IN_MASK = 63;

// ---------------------------------------------------------------------------------------------
// A level over time.

/** Nobody can move for this long at the start of a run, and the level's clock starts after it. */
export const INTRO_TICKS = secs(1.5);
/** A character that fell or was squashed is back at its checkpoint after this long. */
export const RESPAWN_TICKS = secs(1);

// ---------------------------------------------------------------------------------------------
// The level over the network.

/** The room's loop runs this often: it steps the world and sends a frame. */
export const ROOM_TICK_MS = 50;
/** World steps per room tick (60 Hz in 20 Hz ticks). */
export const STEPS_PER_ROOM_TICK = 3;
/**
 * The room never steps more than this far behind its clock: past it (the loop stopped, or a slow
 * moment), it moves `startAt` on instead of sprinting to catch up.
 */
export const MAX_CATCHUP_TICKS = 12;
/** A cleared level's stars stay up this long before the next level starts by itself. */
export const CLEARED_MS = 9000;
/** A player who drops out mid-level has this long to come back before the level restarts without them. */
export const AWAY_MS = 15_000;
/** One "over here" ping per player this often, at most. */
export const PING_MS = 1200;

/** One colour per character: bright and well apart, reading on the levels' soft backdrops. */
export const PLAYER_COLORS = [
  "#ff6b5e", // coral
  "#3fb4ff", // sky
  "#ffcc3d", // sunflower
  "#58d68d", // mint
  "#b78cff", // lilac
  "#ff9140", // tangerine
  "#35d4c5", // teal
  "#f48fc1", // rose
] as const;
