import type { Rng } from "@warrick/kit/shared/rng";
import { neighbours } from "./grid";
import { BOOM, COVERED, FLAG, type CpuLevel } from "./protocol";

// How the CPUs play. They only ever open a cell a logical player could: rubble (known safe),
// a cell one number on the board gives away, or else the next cell of the field's logical
// `order` (src/shared/grid.ts), which needs more thought. What sets the levels apart is how fast
// they dig, how long they stop to think or to move far across the board, and how often they slip.
//
// The round (src/worker/round.ts) asks for the time to each move: `cpuPace` for the first move
// and the one after a freeze (the freeze was time enough to look), `cpuDelay` for the rest.
// Tuned with `npm run sim` (test/cpu.sim.ts), over 300 seeded matches a line-up.

interface CpuStyle {
  /** Ms for a plain move to a cell beside the last one, on average, and how far either side it may fall. */
  pace: number;
  jitter: number;
  /** Ms more a move for every 100 cells of the board: a bigger board takes longer to look over. */
  scan: number;
  /** Ms more for every doubling of the distance to the next cell (moving the pointer, finding the spot). */
  reach: number;
  /** Ms more, on average (spread as people's are: mostly short, now and then long), when no single number gives a cell away. */
  think: number;
  /** The chance of a longer pause after a move (a look at the rivals, a moment's doubt), and its average ms. */
  pause: number;
  pauseMs: number;
  /** How much a round's form may speed it up or slow it down: its times are multiplied by up to e^form, or divided. */
  form: number;
  /** The chance a move digs a mine beside the cell it meant, as a misclick would; `hardBlunder` on a move that took thought. */
  blunder: number;
  hardBlunder: number;
}

/** Each level's pace and mistakes: the one table to tune CPU strength by. */
export const CPU_STYLES: Record<CpuLevel, CpuStyle> = {
  easy: {
    pace: 720,
    jitter: 350,
    scan: 300,
    reach: 260,
    think: 6000,
    pause: 0.08,
    pauseMs: 3000,
    form: 0.75,
    blunder: 0.03,
    hardBlunder: 0.12,
  },
  normal: {
    pace: 440,
    jitter: 250,
    scan: 160,
    reach: 160,
    think: 3500,
    pause: 0.06,
    pauseMs: 2500,
    form: 0.75,
    blunder: 0.012,
    hardBlunder: 0.06,
  },
  hard: {
    pace: 360,
    jitter: 180,
    scan: 110,
    reach: 120,
    think: 2500,
    pause: 0.04,
    pauseMs: 2000,
    form: 0.75,
    blunder: 0.006,
    hardBlunder: 0.03,
  },
};

/** Fog on the next cell slows a move by this much: the numbers around it can't be read. */
export const FOG_SLOW = 1.6;

/** Ms until a CPU's next plain move. */
export function cpuPace(level: CpuLevel, rng: Rng): number {
  const s = CPU_STYLES[level];
  return Math.round(s.pace + (rng() * 2 - 1) * s.jitter);
}

/** The chance a CPU's move hits a mine, 0 to 1; higher on a move that needed thought. */
export function cpuBlunder(level: CpuLevel, hard = false): number {
  const s = CPU_STYLES[level];
  return hard ? s.hardBlunder : s.blunder;
}

/** A CPU's form for one round: a multiplier on its times, as likely to halve as to double them, near 1 more often than not. */
export function cpuForm(level: CpuLevel, rng: Rng): number {
  return Math.exp(CPU_STYLES[level].form * (rng() - rng()));
}

/** What a CPU's next move is aimed at. */
export interface CpuAim {
  /** Cells from the last move to the next one. */
  dist: number;
  /** Cells on the board. */
  size: number;
  /** No single number gives the next cell away. */
  hard: boolean;
  /** The next cell is under fog. */
  fogged: boolean;
}

/** Ms until a CPU's next move, after a move that didn't hit a mine. */
export function cpuDelay(level: CpuLevel, rng: Rng, form: number, aim: CpuAim): number {
  const s = CPU_STYLES[level];
  let ms = cpuPace(level, rng) + (s.scan * aim.size) / 100 + s.reach * Math.log2(1 + aim.dist);
  // Mostly a short think, now and then a long one: stuck on a tricky spot, as people get.
  if (aim.hard) ms += -s.think * Math.log(1 - rng());
  if (aim.fogged) ms *= FOG_SLOW;
  if (rng() < s.pause) ms += s.pauseMs * (0.5 + rng());
  return ms * form;
}

/**
 * The covered cells one number on the board proves safe, from what the board shows alone: a
 * number with as many covered (or marked) cells around it as it says has only mines around it,
 * and a number with that many known mines around it has only safe cells left around it.
 */
export function obviousSafe(cells: readonly string[], w: number, h: number): number[] {
  const near = neighbours(w, h);
  const mine = new Uint8Array(cells.length);
  const opened = (ch: string) => ch >= "1" && ch <= "8";
  const num = (c: number) => cells[c].charCodeAt(0) - 48;
  const hidden = (ch: string) => ch === COVERED || ch === FLAG || ch === BOOM;
  for (let c = 0; c < cells.length; c++) {
    if (cells[c] === BOOM) mine[c] = 1;
    if (!opened(cells[c])) continue;
    let n = 0;
    for (const o of near[c]) if (hidden(cells[o])) n++;
    if (n === num(c)) for (const o of near[c]) if (hidden(cells[o])) mine[o] = 1;
  }
  const safe = new Uint8Array(cells.length);
  const out: number[] = [];
  for (let c = 0; c < cells.length; c++) {
    if (!opened(cells[c])) continue;
    let n = 0;
    for (const o of near[c]) n += mine[o];
    if (n !== num(c)) continue;
    for (const o of near[c]) {
      if (cells[o] === COVERED && !mine[o] && !safe[o]) {
        safe[o] = 1;
        out.push(o);
      }
    }
  }
  return out;
}

/** Cells between two cells of a w-wide board, as the crow flies. */
export function cellDistance(w: number, a: number, b: number): number {
  return Math.hypot((a % w) - (b % w), Math.floor(a / w) - Math.floor(b / w));
}
