/** The sim steps at a fixed rate, and time is counted in whole ticks. */
export const TICK_HZ = 60;
export const DT = 1 / TICK_HZ;
/**
 * Each tick is this many small steps (480 Hz). At the speed cap (`TUNE.maxSpeed`, 2,000 units/s)
 * anything moves 4.2 units a substep: less than a hull point's radius (6) and a wheel's (17), so
 * nothing passes through the ground.
 */
export const SUBSTEPS = 8;

/** Ticks to milliseconds, for times on screen. */
export const ticksToMs = (ticks: number): number => Math.round((ticks * 1000) / TICK_HZ);

// ---------------------------------------------------------------------------------------------
// The match over the network.

/** The room's tick loop: it steps every car and sends a frame this often. */
export const FRAME_MS = 50;
/** How often a client sends its inputs. */
export const SEND_MS = 100;
/** The countdown before each stage (and before a paused stage goes on). */
export const COUNTDOWN_MS = 3000;
/** How long a stage's results show before the next stage's countdown. */
export const STAGE_RESULTS_MS = 6000;
/**
 * Once the first car finishes, the others have this long, in ticks (12 s). Measured over matches of
 * one CPU of each level: 10 s left easy unfinished on 4% of stages, 12 s on 2%, and the leader waits
 * no longer on average (a stage ends once everyone's home). A share of the leader's time did no
 * better until 60% of it, and is harder to show.
 */
export const FINISH_GRACE = 12 * TICK_HZ;
/**
 * The room steps a player's car only as far as their inputs reach, but never lets it fall more
 * than this far behind the stage clock: past that (they've gone, or their page stalled) it steps
 * it with nothing pressed, so it rolls to a stop, and sends them where it is.
 */
export const MAX_BEHIND = TICK_HZ;
/** Nor more than this far ahead of the stage clock (a fast clock, or a cheat). */
export const AHEAD_SLACK = TICK_HZ / 4;
/** The room hashes each player's car at every multiple of this tick, for the player to check. */
export const HASH_EVERY = 60;

/** Points for 1st, 2nd, … on each stage; a car that doesn't finish scores nothing. */
export const POINTS = [10, 8, 6, 5, 4, 3, 2, 1];

/** One per player: soft, bright paints that read on a light or a dark sky. */
export const PLAYER_COLORS = [
  "#ff8a3d", // tangerine
  "#3db7ff", // sky
  "#ff5f8f", // rose
  "#4fd18b", // mint
  "#b48cff", // lilac
  "#ffd23d", // sunflower
  "#2fd6c8", // teal
  "#f2efe6", // chalk
] as const;
