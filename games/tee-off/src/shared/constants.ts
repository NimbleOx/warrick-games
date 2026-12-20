/** The world steps at a fixed rate, and time in it is counted in whole ticks. */
export const TICK_HZ = 60;
export const DT = 1 / TICK_HZ;
/** Each tick moves the balls in this many smaller steps, so a fast ball can't pass through a rail. */
export const SUBSTEPS = 4;
export const SUB_DT = DT / SUBSTEPS;

/** Seconds to ticks, and ticks to milliseconds (for times on screen). */
export const secs = (s: number): number => Math.round(s * TICK_HZ);
export const ticksToMs = (ticks: number): number => Math.round((ticks * 1000) / TICK_HZ);

/** At most this many balls on a hole (the kit's `MAX_PLAYERS`). Slots are 0 to 7. */
export const MAX_BALLS = 8;

// ---------------------------------------------------------------------------------------------
// The hole's measures, in world units (x right, y down).

/** Every hole fits inside this. */
export const WORLD_W = 1200;
export const WORLD_H = 720;
export const BALL_RADIUS = 10;
/** The cup: a ball's centre must come inside this to drop (see `TUNE.cupTop`, `TUNE.cupEdge`). */
export const CUP_RADIUS = 16;
/** A ball resting with its centre this close to the tee is on the tee pad: a ghost nothing hits. */
export const TEE_PAD = 24;
/** A rail's thickness (its centre line is the outline or wall it's built on), unless a wall says. */
export const RAIL_WIDTH = 8;
/**
 * A ball in the air whose bottom is above this passes over a low rail. Blocks and movers are tall.
 * A ramp's top (`TUNE.rampTop`) is higher, so a jump clears a rail right in front of it.
 */
export const RAIL_HEIGHT = 8;

// ---------------------------------------------------------------------------------------------
// The match over the network.

/** The room's loop runs this often: it steps the world and sends a frame. */
export const ROOM_TICK_MS = 50;
/** World steps per room tick (60 Hz in 20 Hz ticks). */
export const STEPS_PER_ROOM_TICK = 3;
/** The countdown before putting opens: `world.go`. */
export const COUNTDOWN_TICKS = secs(3);
/** A hole ended by a limit scores the stroke limit plus this. */
export const PENALTY_STROKES = 2;

/** One ball colour per seat: they read on green felt, sand and water. The last is the white ball. */
export const PLAYER_COLORS = [
  "#ff4f5e", // cherry
  "#2f8cff", // cobalt
  "#ffc928", // marigold
  "#ff8a2a", // tangerine
  "#b46cff", // violet
  "#ff6fc2", // bubblegum
  "#20d3e0", // aqua
  "#f7f4ea", // pearl
] as const;
