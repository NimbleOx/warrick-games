/** The world steps at a fixed rate, and time in it is counted in whole ticks. */
export const TICK_HZ = 60;
export const DT = 1 / TICK_HZ;

/** Seconds to ticks, and ticks to milliseconds (for times on screen). */
export const secs = (s: number): number => Math.round(s * TICK_HZ);
export const ticksToMs = (ticks: number): number => Math.round((ticks * 1000) / TICK_HZ);

/** At most this many sleds in a race (the kit's `MAX_PLAYERS`). Slots are 0 to 7. */
export const MAX_SLEDS = 8;

/** Units a second to km/h, for the HUD: a sled (radius 20) is about 0.6 m, so 600 units/s is about 65 km/h. */
export const KMH_PER_UNIT = 0.108;

// ---------------------------------------------------------------------------------------------
// The race over the network.

/** The room's loop runs this often: it steps the world and sends a frame. */
export const ROOM_TICK_MS = 50;
/** World steps per room tick (60 Hz in 20 Hz ticks). */
export const STEPS_PER_ROOM_TICK = 3;
/** The countdown at the start gate before sleds may move: `world.go`. */
export const COUNTDOWN_TICKS = secs(3);
/** Once the first sled finishes, the rest have this long. */
export const FINISH_WINDOW_TICKS = secs(30);
/** A race ends at this much race time whatever happens. */
export const RACE_CAP_TICKS = secs(4 * 60);
/** Once every sled has finished, the race ends this much later (so the last one crosses the line on screen). */
export const SETTLE_TICKS = secs(1);
/** The room saves each player's distance down the run, finish time, top speed and wipeouts this often. */
export const CHECKPOINT_TICKS = secs(5);
/**
 * The room never steps more than this far behind its clock: past it (the loop stopped, or a slow
 * moment), it moves `startAt` on instead of sprinting to catch up.
 */
export const MAX_CATCHUP_TICKS = 12;

/** One colour per sled: strong and saturated, so each reads against white snow and dark pines. */
export const PLAYER_COLORS = [
  "#e8413c", // signal red
  "#2f6fe0", // glacier blue
  "#f5b51f", // amber
  "#8e4fd6", // violet
  "#ff7a1f", // tangerine
  "#13a89e", // teal
  "#e2479b", // fuchsia
  "#3f9b2f", // fir green
] as const;

/** CPU riders are called "CPU <name>", the first not yet taken. */
export const CPU_NAMES = [
  "Flurry",
  "Mogul",
  "Cornice",
  "Rime",
  "Bobble",
  "Mittens",
  "Sastrugi",
  "Snowdrop",
  "Ptarmigan",
  "Hoarfrost",
];
