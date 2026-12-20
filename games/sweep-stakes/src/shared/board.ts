// SERVER ONLY. A board holds the field's mine layout, so nothing in src/client may import this
// file: what a browser knows of its board comes from the server's "board", "d" and "hit" messages.
//
// One player's board over a `Field`: its cells, and the moves as pure rules. There is no clock
// here and nothing random: freezes, the meter and trouble are the round's (src/worker/round.ts).

import { mineMask, neighbours, numbers, opening, spread, type Field } from "./grid";
import { BOOM, COVERED, FLAG, RUBBLE, type Cells } from "./protocol";

/** What a dig (an open or a chord) did. */
export interface Dig {
  /** Safe cells that opened, in the order they opened. */
  opened: number[];
  /** Mines dug: now marked "x". */
  boom: number[];
  /** How many of `opened` had never been open before: what charges the meter. */
  fresh: number;
}

/** The mine layout worked out once per field, shared by every board on it. */
export interface Layout {
  field: Field;
  mask: Uint8Array;
  nums: Uint8Array;
  /** The opening everyone starts with. */
  open: number[];
}

export function layout(field: Field): Layout {
  const mask = mineMask(field.w, field.h, field.mines);
  return { field, mask, nums: numbers(field.w, field.h, mask), open: opening(field) };
}

/** Whether a cell character is an open cell ("0" to "8"). */
export const isOpen = (ch: string): boolean => ch >= "0" && ch <= "8";

export class Board {
  readonly w: number;
  readonly h: number;
  readonly safe: number;
  /** One character per cell (see `Cells` in the protocol). */
  readonly cells: string[];
  /** 1 for each cell that has ever been open on this board, the opening included. */
  private readonly ever: Uint8Array;
  /** Safe cells open now, and flags down now ("x" not counted). */
  cl = 0;
  fl = 0;

  constructor(readonly lay: Layout) {
    const { w, h, mines } = lay.field;
    this.w = w;
    this.h = h;
    this.safe = w * h - mines.length;
    this.cells = Array<string>(w * h).fill(COVERED);
    this.ever = new Uint8Array(w * h);
    for (const c of lay.open) {
      this.cells[c] = String(lay.nums[c]);
      this.ever[c] = 1;
    }
    this.cl = lay.open.length;
  }

  get done(): boolean {
    return this.cl === this.safe;
  }

  /** Whether `c` is a cell of this board. */
  has(c: unknown): c is number {
    return Number.isInteger(c) && (c as number) >= 0 && (c as number) < this.cells.length;
  }

  /** How many mines touch cell `c`. */
  num(c: number): number {
    return this.lay.nums[c];
  }

  isMine(c: number): boolean {
    return this.lay.mask[c] === 1;
  }

  /** Dig a covered cell or rubble. Null if it can't be dug (open, flagged, marked, or off the board). */
  open(c: number): Dig | null {
    if (!this.has(c) || !diggable(this.cells[c])) return null;
    const dig: Dig = { opened: [], boom: [], fresh: 0 };
    if (this.isMine(c)) this.boom(c, dig);
    else this.spreadFrom(c, dig);
    return dig;
  }

  /**
   * A chord on an open number whose flags and marked mines add up to it: dig every covered or
   * rubble cell around it. Mines among them are all marked; the safe ones still open, with
   * spread. Null when `c` isn't such a number. A satisfied number with nothing left around it is
   * a legal chord that digs nothing.
   */
  chord(c: number): Dig | null {
    if (!this.chordable(c)) return null;
    const around = neighbours(this.w, this.h)[c].filter((o) => diggable(this.cells[o]));
    const dig: Dig = { opened: [], boom: [], fresh: 0 };
    for (const o of around) if (this.isMine(o)) this.boom(o, dig);
    // A cell an earlier spread already opened is skipped by spread itself.
    for (const o of around) if (!this.isMine(o)) this.spreadFrom(o, dig);
    return dig;
  }

  /** Whether `c` is an open number 1 to 8 whose flags and marked mines add up to it. */
  chordable(c: number): boolean {
    if (!this.has(c)) return false;
    const ch = this.cells[c];
    if (!isOpen(ch) || ch === "0") return false;
    let marked = 0;
    for (const o of neighbours(this.w, this.h)[c]) if (this.cells[o] === FLAG || this.cells[o] === BOOM) marked++;
    return marked === Number(ch);
  }

  /**
   * Put a flag on a covered cell, or take one off. True if the cell now is as asked (including
   * when it already was); false if it can't be (open, rubble, marked, or off the board).
   */
  flag(c: number, on: boolean): boolean {
    if (!this.has(c)) return false;
    const ch = this.cells[c];
    if (ch === (on ? FLAG : COVERED)) return true;
    if (ch !== (on ? COVERED : FLAG)) return false;
    this.cells[c] = on ? FLAG : COVERED;
    this.fl += on ? 1 : -1;
    return true;
  }

  /** Open cells showing 1 to 8: where a cave-in can be centred. */
  numbered(): number[] {
    const out: number[] = [];
    for (let c = 0; c < this.cells.length; c++) if (isOpen(this.cells[c]) && this.cells[c] !== "0") out.push(c);
    return out;
  }

  /** The flagged cells, in ascending order. */
  flags(): number[] {
    const out: number[] = [];
    for (let c = 0; c < this.cells.length; c++) if (this.cells[c] === FLAG) out.push(c);
    return out;
  }

  /** Rubble cells, in ascending order. */
  rubble(): number[] {
    const out: number[] = [];
    for (let c = 0; c < this.cells.length; c++) if (this.cells[c] === RUBBLE) out.push(c);
    return out;
  }

  /**
   * A cave-in: the open cells in the `size` × `size` square centred on `centre` (clipped to the
   * board) turn to rubble. Returns the cells that did; the cleared count drops by as many.
   */
  cave(centre: number, size: number): number[] {
    const x0 = (centre % this.w) - Math.floor(size / 2);
    const y0 = Math.floor(centre / this.w) - Math.floor(size / 2);
    const out: number[] = [];
    for (let y = Math.max(0, y0); y < Math.min(this.h, y0 + size); y++) {
      for (let x = Math.max(0, x0); x < Math.min(this.w, x0 + size); x++) {
        const c = y * this.w + x;
        if (!isOpen(this.cells[c])) continue;
        this.cells[c] = RUBBLE;
        out.push(c);
      }
    }
    this.cl -= out.length;
    return out;
  }

  /** Take the flags off these cells (those that have one). Returns the cells whose flag went. */
  takeFlags(cells: readonly number[]): number[] {
    const out = cells.filter((c) => this.has(c) && this.cells[c] === FLAG);
    for (const c of out) this.cells[c] = COVERED;
    this.fl -= out.length;
    return out;
  }

  /** The board as its owner sees it. */
  encode(): Cells {
    return this.cells.join("");
  }

  /** The cells opened, as the "d" message's pairs: cell, number, cell, number… */
  pairs(cells: readonly number[]): number[] {
    const out: number[] = [];
    for (const c of cells) out.push(c, this.lay.nums[c]);
    return out;
  }

  private boom(c: number, dig: Dig): void {
    this.cells[c] = BOOM;
    dig.boom.push(c);
  }

  /** Open safe cell `c` with the usual spread, through covered cells and rubble alike. */
  private spreadFrom(c: number, dig: Dig): void {
    const cells = this.cells;
    const mask = this.lay.mask;
    const got = spread(this.w, this.h, this.lay.nums, c, (o) => mask[o] === 1 || !diggable(cells[o]));
    for (const o of got) {
      cells[o] = String(this.lay.nums[o]);
      if (!this.ever[o]) {
        this.ever[o] = 1;
        dig.fresh++;
      }
      dig.opened.push(o);
    }
    this.cl += got.length;
  }
}

/** A cell a dig can open: covered or rubble (a flag has to come off first). */
function diggable(ch: string): boolean {
  return ch === COVERED || ch === RUBBLE;
}
