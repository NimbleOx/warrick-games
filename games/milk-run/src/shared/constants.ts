/** The world steps at a fixed rate, and time in it is counted in whole ticks. */
export const TICK_HZ = 60;
export const DT = 1 / TICK_HZ;

/** Seconds to ticks, and ticks to milliseconds (for times on screen). */
export const secs = (s: number): number => Math.round(s * TICK_HZ);
export const ticksToMs = (ticks: number): number => Math.round((ticks * 1000) / TICK_HZ);

/** At most this many floats in a race (the kit's `MAX_PLAYERS`). Slots are 0 to 7. */
export const MAX_KARTS = 8;

// ---------------------------------------------------------------------------------------------
// The race over the network.

/** The room's loop runs this often: it steps the world and sends a frame. */
export const ROOM_TICK_MS = 50;
/** World steps per room tick (60 Hz in 20 Hz ticks). */
export const STEPS_PER_ROOM_TICK = 3;
/** The countdown on the grid before floats may move: `world.go`. */
export const COUNTDOWN_TICKS = secs(3);
/** Once the first float finishes, the rest have this long. */
export const FINISH_WINDOW_TICKS = secs(30);
/** A race ends at this much race time whatever happens. */
export const RACE_CAP_TICKS = secs(6 * 60);
/** Once every float has finished, the race ends this much later (so the last one crosses the line on screen). */
export const SETTLE_TICKS = secs(1);
/** The room saves each player's laps, place on the lap and times this often. */
export const CHECKPOINT_TICKS = secs(5);
/**
 * The room never steps more than this far behind its clock: past it (the loop stopped, or a slow
 * moment), it moves `startAt` on instead of sprinting to catch up.
 */
export const MAX_CATCHUP_TICKS = 12;

/** One paint per float: strong, warm and cool in turn, reading on grey tarmac and green grass. */
export const PLAYER_COLORS = [
  "#e8413c", // post-box red
  "#2f7fe0", // cornflower
  "#f5c52a", // butter
  "#8e4fd6", // violet
  "#ff8c2e", // marigold
  "#1fb8b0", // sea glass
  "#e85aa8", // strawberry
  "#f4f1e8", // cream
] as const;

/** CPU drivers are called "CPU <name>", the first not yet taken. */
export const CPU_NAMES = [
  "Pinta",
  "Crate",
  "Doorstep",
  "Skimmy",
  "Clink",
  "Churner",
  "Foil Cap",
  "Silvertop",
  "Dawn",
  "Bottlebank",
];
