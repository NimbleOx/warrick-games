/** The world steps at a fixed rate, and time in it is counted in whole ticks. */
export const TICK_HZ = 60;
export const DT = 1 / TICK_HZ;

/** Seconds to ticks, and ticks to milliseconds (for times on screen). */
export const secs = (s: number): number => Math.round(s * TICK_HZ);
export const ticksToMs = (ticks: number): number => Math.round((ticks * 1000) / TICK_HZ);

/** The field: at most this many runners in a round (the kit's `MAX_PLAYERS`). Slots are 0 to 7. */
export const MAX_RUNNERS = 8;

// ---------------------------------------------------------------------------------------------
// A round.

/** The countdown before runners may move: `world.go`. */
export const COUNTDOWN_TICKS = secs(3);
/** Once the first runner is across the line, everyone else has this long. */
export const FINISH_COUNTDOWN_TICKS = secs(20);
/** A round never runs longer than this after `go`, finisher or not. */
export const ROUND_CAP_TICKS = secs(120);
/** The world goes on stepping this long after the round is decided, so the last moment plays out. */
export const LINGER_TICKS = secs(1.5);
/** A runner who fell is back at their checkpoint after this long. */
export const RESPAWN_TICKS = secs(0.8);
/** Between rounds: who's through and who's out, before the next countdown. */
export const INTERVAL_MS = 7000;

/**
 * How many go through from a round of `n` runners: 8 → 5 → 3 → 1. One means the round is a final:
 * first across the line wins.
 */
export function placesFor(n: number): number {
  if (n >= 7) return 5;
  if (n === 6) return 4;
  if (n === 5) return 3;
  if (n === 4) return 2;
  return 1;
}

/** The rounds of a match that starts with `n` runners: how many go through from each ([5, 3, 1] for 8). */
export function roundPlan(n: number): number[] {
  const plan: number[] = [];
  while (n > 1) {
    n = placesFor(n);
    plan.push(n);
  }
  return plan.length ? plan : [1];
}

// ---------------------------------------------------------------------------------------------
// The round over the network.

/** The room's loop runs this often: it steps the world and sends a frame. */
export const ROOM_TICK_MS = 50;
/** World steps per room tick (60 Hz in 20 Hz ticks). */
export const STEPS_PER_ROOM_TICK = 3;
/**
 * The room never steps more than this far behind its clock: past it (the loop stopped, or a slow
 * moment), it moves `startAt` on instead of sprinting to catch up.
 */
export const MAX_CATCHUP_TICKS = 12;

/** One colour per runner: bright, warm and cool in turn. */
export const PLAYER_COLORS = [
  "#ff5d73", // raspberry
  "#3fb8ff", // sky
  "#ffcf3f", // custard
  "#55d68b", // mint
  "#ff934f", // apricot
  "#b490ff", // lilac
  "#35d9cf", // lagoon
  "#ff8fd0", // bubblegum
] as const;

/** CPU runners are called "CPU <name>", the first not yet taken. */
export const CPU_NAMES = ["Shanks", "Stilts", "Totter", "Pins", "Gams", "Hobble", "Lanky", "Trotter", "Knees", "Wobble"];
