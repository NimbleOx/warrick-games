// Sweep Stakes' numbers. Cells are numbered row by row: cell `c` is column `c % w`, row
// `Math.floor(c / w)`, with row 0 at the top. Every time in a message is the server's clock, in ms.

/** A match is this many rounds, each on a bigger board. */
export const ROUNDS = 3;

/** The board for each round, columns by rows. Tall, so they fit a phone held upright. */
export const BOARDS: readonly { w: number; h: number }[] = [
  { w: 9, h: 12 },
  { w: 11, h: 15 },
  { w: 13, h: 18 },
];

/** How much of the board is mines, by the "mines" setting. */
export const DENSITY = { light: 0.12, normal: 0.155, heavy: 0.19 } as const;

/** Mines on round `round`'s board (1-based). */
export function mineCount(round: number, mines: keyof typeof DENSITY): number {
  const b = BOARDS[Math.min(BOARDS.length, Math.max(1, round)) - 1];
  return Math.round(b.w * b.h * DENSITY[mines]);
}

/** Server loop rate while a match is on: CPU moves, the round's clocks and the gap between rounds. */
export const TICK_MS = 100;
/** "3, 2, 1" before the boards unlock. The opening is already showing. */
export const COUNTDOWN_MS = 3000;
/** A round started over after the server restarted counts down for longer, so everyone has time to reconnect. */
export const RECOVER_COUNTDOWN_MS = 8000;
/** Once the first player clears their board, everyone else has this long. */
export const FINISH_MS = 15000;
/** The standings show for this long between rounds. */
export const BETWEEN_MS = 9000;
/** A round nobody finishes ends by itself, by round. */
export const ROUND_CAP_MS: readonly number[] = [180_000, 270_000, 360_000];

/** Hitting a mine freezes the board: this long the first time, longer each time, up to the most. */
export const FREEZE_BASE_MS = 3000;
export const FREEZE_STEP_MS = 2000;
export const FREEZE_MAX_MS = 11000;

/** How long the freeze for a player's `hits`th mine lasts (1 is their first). */
export function freezeMs(hits: number): number {
  return Math.min(FREEZE_MAX_MS, FREEZE_BASE_MS + FREEZE_STEP_MS * (Math.max(1, hits) - 1));
}

/** The meter fills after clearing this share of the board's safe cells. */
export const METER_SHARE = 0.18;

/** Cells cleared to fill the meter on a board with `safe` safe cells. */
export function meterFull(safe: number): number {
  return Math.max(6, Math.ceil(safe * METER_SHARE));
}

/** The three kinds of trouble a full meter sends. */
export const ATTACKS = ["fog", "cave", "magpie"] as const;
/** Fog: a patch this share of the board's width and height can't be read for this long. */
export const FOG_MS = 7000;
export const FOG_SHARE = 0.55;
/** Cave-in: opened cells in a square this many cells across turn back into rubble, to dig again. */
export const CAVE_SIZE = 3;
/** Magpie: takes up to this many of the target's flags. It needs at least `MAGPIE_MIN` to be picked. */
export const MAGPIE_FLAGS = 4;
export const MAGPIE_MIN = 2;

/** Points for a round: up to this many for the share of the board cleared... */
export const CLEAR_POINTS = 100;
/** ...plus these for finishing 1st, 2nd, 3rd; anyone else who finishes gets the last. */
export const PLACE_POINTS: readonly number[] = [100, 60, 40, 25];

/** Opens, chords and flags a browser may send: bursts of this many, refilling at ACTION_RATE a second. */
export const ACTION_BURST = 24;
export const ACTION_RATE = 16;

/** Solo: one player on their own gets these CPUs to race. */
export const SOLO_RIVALS = ["easy", "normal", "hard"] as const;

/** A phone's long press that flags a cell. */
export const LONG_PRESS_MS = 350;

/** Sweep Stakes' player colours: the usual ones, with violet in place of white (white is the numbers'). */
export const PLAYER_COLORS = [
  "#ff4d4d", // red
  "#4da6ff", // blue
  "#5ce65c", // green
  "#ffd23f", // yellow
  "#ff6bd6", // pink
  "#3ff0e0", // cyan
  "#ff9a3c", // orange
  "#b48cff", // violet
] as const;
