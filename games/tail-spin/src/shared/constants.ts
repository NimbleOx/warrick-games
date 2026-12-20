// The arena is a grid of cells with y pointing DOWN (0 = top row). One tick moves a snake one cell.

/** Ticks (cells) per second for each speed setting. */
export const SPEEDS = {
  chill: 6,
  classic: 8,
  quick: 10,
} as const;

export type Speed = keyof typeof SPEEDS;

export function tickMsFor(speed: Speed): number {
  return 1000 / SPEEDS[speed];
}

/** How long a snake is when a round starts, and when it comes back after a crash. */
export const START_LEN = 4;
export const RESPAWN_LEN = 3;

/** A snake shorter than this can't sprint. */
export const SPRINT_MIN_LEN = 5;
/** A sprinting snake sheds one segment every this many ticks (it moves two cells a tick). */
export const SHED_EVERY = 4;

/** Turns a snake can have waiting. Two, so a quick double turn (a hairpin) works. */
export const MAX_QUEUED_TURNS = 2;

/** A crashed snake comes back after this long, and nothing can hurt it for the first while. */
export const RESPAWN_SECONDS = 3;
export const SHIELD_SECONDS = 2;

/** Food on the floor is topped up to this many pieces, one piece every `foodEvery` ticks. */
export function foodTarget(snakes: number): number {
  return snakes + 3;
}
/** A small field's food comes slower, so each snake gets about as much to eat whatever the field. */
export function foodEvery(snakes: number): number {
  return Math.max(3, Math.round(14 / snakes));
}

// Pickups. One is on the floor at a time, and it's used the moment a snake takes it.
export const GHOST_SECONDS = 5;
export const FREEZE_SECONDS = 4;
export const SHEARS_SECONDS = 8;
/** The first pickup of a round appears after between these many seconds; later ones after the gap. */
export const PICKUP_FIRST_SECONDS = [8, 12] as const;
export const PICKUP_GAP_SECONDS = [10, 16] as const;
/** A pickup nobody takes goes away after this long. */
export const PICKUP_LIFE_SECONDS = 12;

/** A round opens with a countdown, and its results stay up this long. */
export const COUNTDOWN_MS = 3000;
export const ROUNDOVER_MS = 6000;

/** Tail Spin's snake colours: bright, and apart from each other on the dark soil. */
export const PLAYER_COLORS = [
  "#ff5a4e", // tomato
  "#4db8ff", // sky
  "#ffd23f", // corn
  "#b06bff", // plum
  "#ff9a3c", // carrot
  "#3fe0c0", // mint
  "#ff7ad1", // radish
  "#f2f0e6", // garlic
] as const;
