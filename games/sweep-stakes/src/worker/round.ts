import { MAX_PLAYERS } from "@warrick/kit/shared/constants";
import type { Rng } from "@warrick/kit/shared/rng";
import { cellDistance, cpuBlunder, cpuDelay, cpuForm, cpuPace, obviousSafe } from "../shared/ai";
import { Board, isOpen, layout, type Dig, type Layout } from "../shared/board";
import {
  ACTION_BURST,
  ACTION_RATE,
  CAVE_SIZE,
  FINISH_MS,
  FOG_MS,
  FOG_SHARE,
  MAGPIE_FLAGS,
  MAGPIE_MIN,
  freezeMs,
  meterFull,
} from "../shared/constants";
import { neighbours, type Field } from "../shared/grid";
import {
  COVERED,
  type Aim,
  type AttackKind,
  type BoardMsg,
  type CpuLevel,
  type Fog,
  type Op,
  type RoundSnap,
  type SeatPub,
} from "../shared/protocol";
import type { SeatResult } from "../shared/scoring";
import type { Private, RoundApi, RoundOptions } from "./api";

/** How likely each kind of trouble is, among those that apply to the target. */
const ATTACK_WEIGHTS: Record<AttackKind, number> = { fog: 4, cave: 4, magpie: 2 };
/** A cave-in needs the target to have at least this many open numbers to centre it on. */
const CAVE_MIN_NUMBERS = 6;

interface Seat {
  slot: number;
  cpu: CpuLevel | null;
  board: Board;
  hits: number;
  /** Frozen until this time; 0 if never frozen. */
  fz: number;
  /** The meter's charge, in cells. */
  m: number;
  sent: number;
  place: number;
  at: number;
  gone: boolean;
  /** Fog on this board, for its "board" message. Lifted fog is pruned in `tick`. */
  fogs: Fog[];
  /** Moves a browser may make right now, and when that was worked out. */
  tokens: number;
  tokensAt: number;
  /** A CPU's next move, and how far down the field's `order` it has got. */
  nextMoveAt: number;
  cursor: number;
  /** A CPU's form this round (a multiplier on its times; 0 until its first move), and the cell it last dug (-1 before). */
  form: number;
  last: number;
}

/**
 * One round on the server. It holds the minefield and every board, answers each open, chord and
 * flag, runs the freezes, the meters and the trouble they send, moves the CPUs and keeps the
 * round's clocks. Cell positions only ever leave it in `direct`, to the board's own slot; `ops`
 * (for everyone) carry counts, until the "over" op reveals the mines.
 */
export class Round implements RoundApi {
  readonly round: number;
  readonly goAt: number;
  readonly capAt: number;
  readonly aim: Aim;
  readonly safe: number;
  /** Cells cleared to fill the meter. */
  readonly full: number;
  over = false;
  /** Once someone has finished: when the round ends. */
  endAt: number | null = null;
  ops: Op[] = [];
  direct: Private[] = [];
  private readonly field: Field;
  private readonly lay: Layout;
  private readonly seats: (Seat | null)[];
  private readonly rng: Rng;
  /** The board everyone starts from, for the snapshot. */
  private readonly start: string;
  private finished = 0;
  /** Ticks the CPUs have moved in, to rotate which of them moves first. */
  private ticks = 0;
  /** The latest time the round has been told about, for pruning fog in `board`. */
  private now = 0;

  constructor(o: RoundOptions) {
    this.round = o.round;
    this.field = o.field;
    this.goAt = o.goAt;
    this.capAt = o.capAt;
    this.aim = o.aim;
    this.rng = o.rng;
    this.lay = layout(o.field);
    this.safe = o.field.w * o.field.h - o.field.mines.length;
    this.full = meterFull(this.safe);
    this.start = new Board(this.lay).encode();
    this.now = o.goAt - 1;
    const size = Math.max(MAX_PLAYERS, ...o.slots.map((s) => s.slot + 1));
    this.seats = Array<Seat | null>(size).fill(null);
    for (const { slot, cpu } of o.slots) {
      this.seats[slot] = {
        slot,
        cpu,
        board: new Board(this.lay),
        hits: 0,
        fz: 0,
        m: 0,
        sent: 0,
        place: 0,
        at: 0,
        gone: false,
        fogs: [],
        tokens: ACTION_BURST,
        tokensAt: o.goAt,
        nextMoveAt: cpu ? o.goAt + cpuPace(cpu, o.rng) : 0,
        cursor: 0,
        form: 0,
        last: -1,
      };
    }
  }

  // ---------------------------------------------------------------- a player's moves

  open(slot: number, c: number, now: number): void {
    this.playerDig(slot, c, now, (b) => b.open(c));
  }

  chord(slot: number, c: number, now: number): void {
    this.playerDig(slot, c, now, (b) => b.chord(c));
  }

  flag(slot: number, c: number, on: boolean, now: number): void {
    const seat = this.seat(slot);
    if (!seat) return;
    this.see(now);
    // The clocks are only looked at on a tick: a move that comes after time ran out ends the round, and is refused.
    this.checkOver(now);
    const before = seat.board.fl;
    const ok = this.spend(seat, now) && this.canMove(seat, now) && typeof on === "boolean" && seat.board.flag(c, on);
    if (!ok) {
      this.direct.push({ slot, msg: this.boardMsg(seat) });
      return;
    }
    if (seat.board.fl !== before) this.progress(seat);
  }

  /** An open or chord from a browser: always answered with exactly one "d". */
  private playerDig(slot: number, c: number, now: number, move: (b: Board) => Dig | null): void {
    const seat = this.seat(slot);
    if (!seat) return;
    this.see(now);
    // The clocks are only looked at on a tick: a move that comes after time ran out ends the round, and is refused.
    this.checkOver(now);
    const ok = this.spend(seat, now) && this.canMove(seat, now) && seat.board.has(c);
    const dig = ok ? move(seat.board) : null;
    this.direct.push({
      slot,
      msg: {
        t: "d",
        r: this.round,
        a: Number.isInteger(c) ? c : -1,
        o: dig ? seat.board.pairs(dig.opened) : [],
        x: dig ? dig.boom : [],
      },
    });
    if (dig) this.dug(seat, dig, now);
  }

  // ---------------------------------------------------------------- the clocks and the CPUs

  tick(now: number): void {
    if (this.over) return;
    this.see(now);
    for (const s of this.seats) if (s?.fogs.length) s.fogs = s.fogs.filter((f) => f.until > now);
    this.checkOver(now);
    if (this.over || now < this.goAt) return;
    // The CPUs take turns to move first, tick by tick, so no seat wins every tie for being first in line.
    const n = this.seats.length;
    const first = this.ticks++ % n;
    for (let i = 0; i < n; i++) {
      const seat = this.seats[(first + i) % n];
      if (this.over) break;
      if (!seat?.cpu || seat.place || seat.gone) continue;
      if (now < seat.nextMoveAt || now < seat.fz) continue;
      if (this.cpuMove(seat, seat.cpu, now)) {
        // A CPU that hit a mine waits out its freeze, which is time enough to look, then makes a plain move.
        seat.nextMoveAt = Math.max(now, seat.fz) + cpuPace(seat.cpu, this.rng) * seat.form;
      } else {
        // Otherwise the time to its next move depends on where that is, and whether it takes thought.
        const next = this.cpuPlan(seat, now);
        const dist = next.c < 0 || seat.last < 0 ? 0 : cellDistance(this.field.w, seat.last, next.c);
        const aim = { dist, size: seat.board.cells.length, hard: next.hard, fogged: next.fogged };
        seat.nextMoveAt = now + cpuDelay(seat.cpu, this.rng, seat.form, aim);
      }
    }
    this.checkOver(now);
  }

  leave(slot: number, now: number): void {
    const seat = this.seat(slot);
    if (!seat || seat.gone || this.over) return;
    this.see(now);
    seat.gone = true;
    this.ops.push({ k: "out", s: slot });
    this.checkOver(now);
  }

  // ---------------------------------------------------------------- what others may know

  snapshot(who: (string | null)[]): RoundSnap {
    return {
      round: this.round,
      w: this.field.w,
      h: this.field.h,
      mines: this.field.mines.length,
      safe: this.safe,
      full: this.full,
      goAt: this.goAt,
      capAt: this.capAt,
      endAt: this.endAt,
      open: this.start,
      who,
      seats: this.seats.map((s) => (s ? this.pub(s) : null)),
      over: this.over,
      reveal: this.over ? [...this.field.mines] : null,
    };
  }

  board(slot: number): BoardMsg | null {
    const seat = this.seat(slot);
    return seat ? this.boardMsg(seat) : null;
  }

  results(): SeatResult[] {
    const out: SeatResult[] = [];
    for (const s of this.seats) {
      if (s) out.push({ slot: s.slot, cleared: s.board.cl, hits: s.hits, sent: s.sent, place: s.place, at: s.at, gone: s.gone });
    }
    return out;
  }

  // ---------------------------------------------------------------- internals

  /** The seat in `slot`, or null for anything that isn't one (a browser may send anything). */
  private seat(slot: unknown): Seat | null {
    if (!Number.isInteger(slot) || (slot as number) < 0) return null;
    return this.seats[slot as number] ?? null;
  }

  private see(now: number): void {
    if (now > this.now) this.now = now;
  }

  private pub(s: Seat): SeatPub {
    return {
      cl: s.board.cl,
      fl: s.board.fl,
      hits: s.hits,
      m: s.m,
      fz: s.fz,
      sent: s.sent,
      place: s.place,
      at: s.at,
      gone: s.gone,
    };
  }

  private boardMsg(s: Seat): BoardMsg {
    return { t: "board", r: this.round, cells: s.board.encode(), fogs: s.fogs.filter((f) => f.until > this.now) };
  }

  /** Whether a board takes moves now: the round is on, and it isn't frozen, finished or gone. */
  private canMove(s: Seat, now: number): boolean {
    return !this.over && now >= this.goAt && now >= s.fz && !s.place && !s.gone;
  }

  /** Take one move from a browser's allowance. False if it's moving faster than anyone can. */
  private spend(s: Seat, now: number): boolean {
    if (now > s.tokensAt) {
      s.tokens = Math.min(ACTION_BURST, s.tokens + ((now - s.tokensAt) * ACTION_RATE) / 1000);
      s.tokensAt = now;
    }
    if (s.tokens < 1) return false;
    s.tokens--;
    return true;
  }

  /** What a dig did to a board: a hit and its freeze, the meter and what it sends, finishing. */
  private dug(seat: Seat, dig: Dig, now: number): void {
    const before = { cl: seat.board.cl - dig.opened.length, m: seat.m };
    if (dig.boom.length) {
      // However many mines one move digs, it's one hit and one freeze.
      seat.hits++;
      seat.fz = now + freezeMs(seat.hits);
      this.ops.push({ k: "fz", s: seat.slot, until: seat.fz, hits: seat.hits });
    }
    if (dig.fresh) {
      seat.m += dig.fresh;
      if (seat.m >= this.full) this.charge(seat, now);
    }
    if (seat.board.cl !== before.cl || seat.m !== before.m) this.progress(seat);
    if (seat.board.done) this.finish(seat, now);
  }

  /** A full meter sends one lot of trouble and keeps what's over; with nobody to send to, it waits full. */
  private charge(seat: Seat, now: number): void {
    const target = this.target(seat.slot);
    if (!target) {
      seat.m = this.full;
      return;
    }
    seat.m = Math.min(this.full, seat.m - this.full);
    seat.sent++;
    this.trouble(seat, target, now);
  }

  /** Who a full meter's trouble goes to: anyone still digging, or with aim "leader" whoever has cleared most. */
  private target(from: number): Seat | null {
    const opps = this.seats.filter((s): s is Seat => !!s && s.slot !== from && !s.place && !s.gone);
    if (!opps.length) return null;
    if (this.aim === "leader") {
      const most = Math.max(...opps.map((s) => s.board.cl));
      const top = opps.filter((s) => s.board.cl === most);
      return top[Math.floor(this.rng() * top.length)];
    }
    return opps[Math.floor(this.rng() * opps.length)];
  }

  /** Choose a kind of trouble that applies to the target, and land it. */
  private trouble(from: Seat, to: Seat, now: number): void {
    const board = to.board;
    const numbered = board.numbered();
    const kinds: AttackKind[] = ["fog"];
    if (numbered.length >= CAVE_MIN_NUMBERS) kinds.push("cave");
    if (board.fl >= MAGPIE_MIN) kinds.push("magpie");
    const kind = pickWeighted(this.rng, kinds);
    const fl = board.fl;
    const cl = board.cl;
    if (kind === "fog") {
      const { w, h } = this.field;
      const fw = Math.max(1, Math.round(w * FOG_SHARE));
      const fh = Math.max(1, Math.round(h * FOG_SHARE));
      const fog: Fog = {
        x: Math.floor(this.rng() * (w - fw + 1)),
        y: Math.floor(this.rng() * (h - fh + 1)),
        w: fw,
        h: fh,
        until: now + FOG_MS,
        from: from.slot,
      };
      to.fogs.push(fog);
      this.direct.push({ slot: to.slot, msg: { t: "hit", r: this.round, kind, from: from.slot, fog } });
    } else {
      let cells: number[];
      if (kind === "cave") {
        cells = board.cave(numbered[Math.floor(this.rng() * numbered.length)], CAVE_SIZE);
      } else {
        const flags = board.flags();
        const taken: number[] = [];
        while (taken.length < MAGPIE_FLAGS && flags.length) taken.push(flags.splice(Math.floor(this.rng() * flags.length), 1)[0]);
        cells = board.takeFlags(taken.sort((a, b) => a - b));
      }
      this.direct.push({ slot: to.slot, msg: { t: "hit", r: this.round, kind, from: from.slot, cells } });
    }
    this.ops.push({ k: "atk", from: from.slot, to: to.slot, kind, n: from.sent });
    if (board.fl !== fl || board.cl !== cl) this.progress(to);
  }

  /** Tell everyone a board's counts. */
  private progress(s: Seat): void {
    this.ops.push({ k: "p", s: s.slot, cl: s.board.cl, fl: s.board.fl, m: s.m });
  }

  private finish(seat: Seat, now: number): void {
    seat.place = ++this.finished;
    seat.at = now - this.goAt;
    this.ops.push({ k: "fin", s: seat.slot, place: seat.place, at: seat.at });
    if (this.endAt === null) {
      this.endAt = now + FINISH_MS;
      this.ops.push({ k: "end", at: this.endAt });
    }
    this.checkOver(now);
  }

  /** End the round if its time is up, or nobody still here has anything left to dig. */
  private checkOver(now: number): void {
    if (this.over) return;
    const left = this.seats.some((s) => s && !s.gone && !s.place);
    const timeUp = this.endAt !== null ? now >= this.endAt : now >= this.capAt;
    if (left && !timeUp) return;
    this.over = true;
    this.ops.push({ k: "over", reveal: [...this.field.mines] });
  }

  /**
   * A CPU's move: now and then a slip onto a mine beside the cell it meant, otherwise the cell it
   * planned (see `cpuPlan`). True if it hit a mine.
   */
  private cpuMove(seat: Seat, level: CpuLevel, now: number): boolean {
    if (!seat.form) seat.form = cpuForm(level, this.rng);
    const board = seat.board;
    const plan = this.cpuPlan(seat, now);
    if (plan.c < 0) return false;
    const slip = this.rng() < cpuBlunder(level, plan.hard) ? this.slip(board, plan.c) : null;
    const c = slip ?? plan.c;
    seat.last = c;
    const dig = board.open(c);
    if (dig) this.dug(seat, dig, now);
    return !!dig?.boom.length;
  }

  /**
   * A covered mine beside an open cell, as a misclick would find: one touching the cell it meant
   * if there is one, else any; null if there's none.
   */
  private slip(board: Board, meant: number): number | null {
    const near = neighbours(board.w, board.h);
    const options: number[] = [];
    for (const c of this.field.mines) {
      if (board.cells[c] === COVERED && near[c].some((o) => isOpen(board.cells[o]))) options.push(c);
    }
    const close = options.filter((c) => near[meant].includes(c));
    const from = close.length ? close : options;
    return from.length ? from[Math.floor(this.rng() * from.length)] : null;
  }

  /**
   * The cell a CPU digs next, as a person would choose it: rubble first (known safe), then a cell
   * one number gives away, nearest the last cell it dug; failing those, the next cell of the
   * field's logical order, which takes thought. -1 if there's nothing left to dig.
   */
  private cpuPlan(seat: Seat, now: number): { c: number; hard: boolean; fogged: boolean } {
    const board = seat.board;
    let hard = false;
    let c = nearest(board.rubble(), seat.last, this.field.w);
    if (c < 0) c = nearest(obviousSafe(board.cells, board.w, board.h), seat.last, this.field.w);
    if (c < 0) {
      hard = true;
      const order = this.field.order;
      while (seat.cursor < order.length && isOpen(board.cells[order[seat.cursor]])) seat.cursor++;
      if (seat.cursor < order.length) c = order[seat.cursor];
      // A valid field's order covers every safe cell, so this only guards a bad one: any covered safe cell.
      else c = board.cells.findIndex((ch, o) => ch === COVERED && !board.isMine(o));
    }
    const x = c % this.field.w;
    const y = Math.floor(c / this.field.w);
    const fogged = c >= 0 && seat.fogs.some((f) => f.until > now && x >= f.x && x < f.x + f.w && y >= f.y && y < f.y + f.h);
    return { c, hard, fogged };
  }
}

/** The cell of `cells` nearest `from` (the first of them if `from` is -1); -1 if there are none. */
function nearest(cells: readonly number[], from: number, w: number): number {
  if (from < 0) return cells.length ? cells[0] : -1;
  let best = -1;
  let bestD = Infinity;
  for (const c of cells) {
    const d = cellDistance(w, from, c);
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  return best;
}

function pickWeighted(rng: Rng, kinds: readonly AttackKind[]): AttackKind {
  const total = kinds.reduce((n, k) => n + ATTACK_WEIGHTS[k], 0);
  let r = rng() * total;
  for (const k of kinds) {
    r -= ATTACK_WEIGHTS[k];
    if (r < 0) return k;
  }
  return kinds[kinds.length - 1];
}
