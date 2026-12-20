// A minesweeper solver that plays as a player would: it knows the board's size, the total mine
// count and the numbers on the cells it has opened, and nothing else. The generator uses it to
// prove a field can be cleared by logic alone, and its opening order is what the CPUs play down.
//
// It can't cheat by accident: nothing here is handed the mine layout. `Solver` only learns a
// cell's number through `see`, and `solve` only calls the caller's `reveal(c)` for a cell it has
// already proved safe (a cell beside an open 0, or one a deduction cleared). A `reveal` that
// answers from the real field can check that promise by throwing on a mine; the generator's does.
//
// Deductions come in layers, cheapest first, and a layer only runs when the ones before it found
// nothing:
//   1. single: a number whose covered neighbours are all mines, or all safe.
//   2. pair: two overlapping numbers, where one's surplus over the other must fill (or skip) the
//      cells only it touches. This includes the subset rule.
//   3. count: every placement of mines on each connected part of the frontier that fits the
//      numbers there, put together with the total mine count. Exact, but bounded: a part too big
//      to enumerate within the budget is treated as "anything goes", which stays sound and may
//      leave the solver stuck.

import { neighbours } from "./grid";

/** A cell's state in the solver's knowledge. 0 to 8: open, with that number. */
const COVERED = -1;
const MINE = -2;

/** Which layer made a deduction. */
export type Rule = "single" | "pair" | "count";

export interface Deduction {
  safe: number[];
  mines: number[];
  /** The layer that found them, or null when nothing could be deduced. */
  rule: Rule | null;
}

/** Search nodes allowed for enumerating one connected part of the frontier. */
export const ENUM_BUDGET = 40_000;

/** What a player knows about a board: its size, its mine count, and the numbers showing. */
export class Solver {
  readonly w: number;
  readonly h: number;
  readonly total: number;
  /** COVERED, MINE (proved, not seen) or the number on an open cell. */
  readonly state: Int8Array;
  /** Open cells so far. */
  opened = 0;
  /** Cells proved to be mines so far. */
  marked = 0;
  /** Enumeration budget per frontier part. */
  budget: number;
  private readonly near: number[][];

  constructor(w: number, h: number, total: number, budget = ENUM_BUDGET) {
    this.w = w;
    this.h = h;
    this.total = total;
    this.budget = budget;
    this.state = new Int8Array(w * h).fill(COVERED);
    this.near = neighbours(w, h);
  }

  /** Learn that cell `c` is open and shows `n`. */
  see(c: number, n: number): void {
    if (this.state[c] >= 0) return;
    if (this.state[c] === MINE) throw new Error(`cell ${c} was proved a mine but opened`);
    this.state[c] = n;
    this.opened++;
  }

  /** Record a proved mine. */
  mark(c: number): void {
    if (this.state[c] !== COVERED) return;
    this.state[c] = MINE;
    this.marked++;
  }

  isOpen(c: number): boolean {
    return this.state[c] >= 0;
  }

  isMine(c: number): boolean {
    return this.state[c] === MINE;
  }

  /** Every safe cell is open. */
  cleared(): boolean {
    return this.opened === this.w * this.h - this.total;
  }

  /** Mines not yet proved. */
  remaining(): number {
    return this.total - this.marked;
  }

  /** The safe cells and mines the cheapest layer that finds any can prove. */
  deduce(): Deduction {
    let d = this.single();
    if (d.safe.length || d.mines.length) return { ...d, rule: "single" };
    d = this.pair();
    if (d.safe.length || d.mines.length) return { ...d, rule: "pair" };
    d = this.count();
    if (d.safe.length || d.mines.length) return { ...d, rule: "count" };
    return { safe: [], mines: [], rule: null };
  }

  /** Layer 1: each number on its own. */
  single(): { safe: number[]; mines: number[] } {
    const st = this.state;
    const safe = new Set<number>();
    const mines = new Set<number>();
    for (let c = 0; c < st.length; c++) {
      const n = st[c];
      if (n < 0) continue;
      let covered = 0;
      let known = 0;
      for (const o of this.near[c]) {
        if (st[o] === COVERED) covered++;
        else if (st[o] === MINE) known++;
      }
      if (!covered) continue;
      if (n - known === 0) {
        for (const o of this.near[c]) if (st[o] === COVERED) safe.add(o);
      } else if (n - known === covered) {
        for (const o of this.near[c]) if (st[o] === COVERED) mines.add(o);
      }
    }
    return { safe: [...safe], mines: [...mines] };
  }

  /** The numbers with covered neighbours, as constraints: these cells hold exactly `need` mines. */
  constraints(): { cells: number[]; need: number }[] {
    const st = this.state;
    const out: { cells: number[]; need: number }[] = [];
    for (let c = 0; c < st.length; c++) {
      const n = st[c];
      if (n < 0) continue;
      const cells: number[] = [];
      let need = n;
      for (const o of this.near[c]) {
        if (st[o] === COVERED) cells.push(o);
        else if (st[o] === MINE) need--;
      }
      if (cells.length) out.push({ cells, need });
    }
    return out;
  }

  /** Layer 2: pairs of overlapping numbers (the subset rule and its general form). */
  pair(): { safe: number[]; mines: number[] } {
    const cons = this.constraints();
    const byCell = new Map<number, number[]>();
    cons.forEach((k, i) => {
      for (const c of k.cells) {
        const l = byCell.get(c);
        if (l) l.push(i);
        else byCell.set(c, [i]);
      }
    });
    const safe = new Set<number>();
    const mines = new Set<number>();
    const tried = new Set<number>();
    const size = cons.length;
    for (let a = 0; a < size; a++) {
      const A = cons[a];
      for (const c of A.cells) {
        for (const b of byCell.get(c)!) {
          if (b === a || tried.has(a * size + b)) continue;
          tried.add(a * size + b);
          const B = cons[b];
          const onlyA = A.cells.filter((x) => !B.cells.includes(x));
          const onlyB = B.cells.filter((x) => !A.cells.includes(x));
          // The overlap holds at most need_B mines, so A's cells outside B hold at least
          // need_A - need_B. When that is all of them, they are all mines, the overlap holds
          // exactly need_B, and B's cells outside A are all safe. With onlyA empty this is the
          // subset rule.
          if (A.need - B.need === onlyA.length) {
            for (const x of onlyA) mines.add(x);
            for (const x of onlyB) safe.add(x);
          }
        }
      }
    }
    return { safe: [...safe], mines: [...mines] };
  }

  /** Layer 3: exact enumeration over each connected part of the frontier, with the mine count. */
  count(): { safe: number[]; mines: number[] } {
    const st = this.state;
    const R = this.remaining();
    const cons = this.constraints();
    // Variables: covered cells touching a number. The rest of the covered cells are "inland".
    const varOf = new Map<number, number>();
    const vars: number[] = [];
    const varCons: number[][] = [];
    cons.forEach((k, i) => {
      for (const c of k.cells) {
        let v = varOf.get(c);
        if (v === undefined) {
          v = vars.length;
          varOf.set(c, v);
          vars.push(c);
          varCons.push([]);
        }
        varCons[v].push(i);
      }
    });
    let inland = 0;
    for (let c = 0; c < st.length; c++) if (st[c] === COVERED && !varOf.has(c)) inland++;

    // Split the variables into connected parts (sharing a constraint).
    const part = new Int32Array(vars.length).fill(-1);
    const parts: number[][] = [];
    for (let v0 = 0; v0 < vars.length; v0++) {
      if (part[v0] >= 0) continue;
      const p = parts.length;
      const list = [v0];
      part[v0] = p;
      for (let i = 0; i < list.length; i++) {
        for (const ci of varCons[list[i]]) {
          for (const c of cons[ci].cells) {
            const u = varOf.get(c)!;
            if (part[u] < 0) {
              part[u] = p;
              list.push(u);
            }
          }
        }
      }
      parts.push(list);
    }

    // For each part: which mine totals k fit, and for each variable, the k with it a mine / safe.
    const feasible: Uint8Array[] = [];
    const canMine: Uint8Array[] = []; // per var, length R + 1
    const canSafe: Uint8Array[] = [];
    const exact: boolean[] = [];
    for (let v = 0; v < vars.length; v++) {
      canMine.push(new Uint8Array(R + 1));
      canSafe.push(new Uint8Array(R + 1));
    }
    const cMines = new Int32Array(cons.length);
    const cLeft = new Int32Array(cons.length);
    for (let i = 0; i < cons.length; i++) cLeft[i] = cons[i].cells.length;
    const assign = new Int8Array(vars.length);

    for (const list of parts) {
      const ok = new Uint8Array(R + 1);
      let nodes = 0;
      let over = false;
      const n = list.length;
      const rec = (i: number, k: number): void => {
        if (over) return;
        if (++nodes > this.budget) {
          over = true;
          return;
        }
        if (i === n) {
          ok[k] = 1;
          for (const v of list) (assign[v] ? canMine : canSafe)[v][k] = 1;
          return;
        }
        const v = list[i];
        for (let val = 0; val <= 1; val++) {
          if (val && k + 1 > R) break;
          let fits = true;
          for (const ci of varCons[v]) {
            cLeft[ci]--;
            cMines[ci] += val;
            if (cMines[ci] > cons[ci].need || cMines[ci] + cLeft[ci] < cons[ci].need) fits = false;
          }
          assign[v] = val;
          if (fits) rec(i + 1, k + val);
          for (const ci of varCons[v]) {
            cLeft[ci]++;
            cMines[ci] -= val;
          }
          if (over) return;
        }
      };
      rec(0, 0);
      if (over) {
        // Too big to enumerate: assume any total, and learn nothing about its cells. Still sound.
        ok.fill(0);
        for (let k = 0; k <= Math.min(n, R); k++) ok[k] = 1;
        for (const v of list) {
          canMine[v].fill(1);
          canSafe[v].fill(1);
        }
      }
      feasible.push(ok);
      exact.push(!over);
    }

    // Which totals the parts other than `skip` can make together.
    const sums = (skip: number): Uint8Array => {
      let reach = new Uint8Array(R + 1);
      reach[0] = 1;
      for (let p = 0; p < parts.length; p++) {
        if (p === skip) continue;
        const next = new Uint8Array(R + 1);
        for (let s = 0; s <= R; s++) {
          if (!reach[s]) continue;
          for (let k = 0; s + k <= R; k++) if (feasible[p][k]) next[s + k] = 1;
        }
        reach = next;
      }
      return reach;
    };

    const safe: number[] = [];
    const mines: number[] = [];
    for (let p = 0; p < parts.length; p++) {
      if (!exact[p]) continue;
      const others = sums(p);
      // fits[k]: this part holding k mines leaves a total the others and the inland cells can take.
      const fits = new Uint8Array(R + 1);
      for (let k = 0; k <= R; k++) {
        if (!feasible[p][k]) continue;
        for (let s = 0; s + k <= R; s++) {
          if (others[s] && R - k - s <= inland) {
            fits[k] = 1;
            break;
          }
        }
      }
      for (const v of parts[p]) {
        let mine = false;
        let free = false;
        for (let k = 0; k <= R; k++) {
          if (!fits[k]) continue;
          if (canMine[v][k]) mine = true;
          if (canSafe[v][k]) free = true;
        }
        if (!mine) safe.push(vars[v]);
        else if (!free) mines.push(vars[v]);
      }
    }
    if (inland) {
      const all = sums(-1);
      let mine = false;
      let free = false;
      for (let T = 0; T <= R; T++) {
        if (!all[T] || R - T > inland) continue;
        if (R - T >= 1) mine = true;
        if (R - T <= inland - 1) free = true;
      }
      if (!mine || !free) {
        for (let c = 0; c < st.length; c++) {
          if (st[c] === COVERED && !varOf.has(c)) (mine ? mines : safe).push(c);
        }
      }
    }
    return { safe, mines };
  }
}

export interface SolveResult {
  /** Every safe cell was opened. */
  cleared: boolean;
  /** Every cell opened, in order: `start` first, then each as it was proved safe or spread to. */
  order: number[];
  /** The cells still covered and unproved when it got stuck (empty when cleared). */
  unknown: number[];
  /** How many deductions each layer made that found something (single runs after every move). */
  rules: Record<Rule, number>;
}

/**
 * Play a board from `start` by logic alone. `reveal(c)` gives the number on cell `c` and is only
 * called for cells proved safe. Of the cells proved safe, it opens the one nearest the last one
 * opened, so the order moves across the board as a person's would. Cells beside an open 0 open
 * at once, as in the game.
 */
export function solve(
  w: number,
  h: number,
  total: number,
  start: number,
  reveal: (c: number) => number,
  budget = ENUM_BUDGET,
): SolveResult {
  const s = new Solver(w, h, total, budget);
  const order: number[] = [];
  const rules: Record<Rule, number> = { single: 0, pair: 0, count: 0 };
  const pool = new Set<number>();
  const nums = new Uint8Array(w * h);

  const near = neighbours(w, h);
  // Open `c` with the usual spread. grid.ts's spread() needs every number up front, which a
  // player doesn't have, so this is the same breadth-first walk asking reveal() as it goes. Only
  // a 0 spreads, and a 0's neighbours are all safe, so every cell it reaches is proved safe.
  const dig = (c: number): void => {
    const queue = [c];
    s.see(c, (nums[c] = reveal(c)));
    order.push(c);
    pool.delete(c);
    for (let i = 0; i < queue.length; i++) {
      const x = queue[i];
      if (nums[x] !== 0) continue;
      for (const o of near[x]) {
        if (s.state[o] !== COVERED) continue;
        s.see(o, (nums[o] = reveal(o)));
        order.push(o);
        pool.delete(o);
        queue.push(o);
      }
    }
  };

  dig(start);
  let last = start;
  while (!s.cleared()) {
    // The cheap layer after every move, so nearby deductions join the pool as they appear.
    let d: Deduction = { ...s.single(), rule: "single" };
    if (!d.safe.length && !d.mines.length && !pool.size) d = s.deduce();
    if (d.rule && (d.safe.length || d.mines.length)) {
      rules[d.rule]++;
      for (const m of d.mines) s.mark(m);
      for (const c of d.safe) if (s.state[c] === COVERED) pool.add(c);
    }
    if (!pool.size) {
      if (d.mines.length) continue;
      break;
    }
    // The pool cell nearest the last one opened.
    const lx = last % w;
    const ly = (last / w) | 0;
    let best = -1;
    let bestD = Infinity;
    for (const c of pool) {
      const dx = (c % w) - lx;
      const dy = ((c / w) | 0) - ly;
      const dd = dx * dx + dy * dy;
      if (dd < bestD || (dd === bestD && c < best)) {
        best = c;
        bestD = dd;
      }
    }
    dig(best);
    last = best;
  }
  const unknown: number[] = [];
  if (!s.cleared()) for (let c = 0; c < w * h; c++) if (s.state[c] === COVERED) unknown.push(c);
  return { cleared: s.cleared(), order, unknown, rules };
}
