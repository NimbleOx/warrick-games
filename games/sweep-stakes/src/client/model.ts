import { neighbours } from "../shared/grid";
import {
  BOOM,
  COVERED,
  FLAG,
  RUBBLE,
  type AttackKind,
  type BoardMsg,
  type DeltaMsg,
  type Fog,
  type HitMsg,
  type Op,
  type RoundSnap,
  type SeatPub,
} from "../shared/protocol";

// The round as this browser knows it: what main.ts keeps up to date from the server's messages,
// and what render.ts draws. Pure data and functions, no DOM. Times called `now` are the server's
// clock (shell.serverNow()); times called `t` are performance.now(), for animation only.

/** Something that just happened on our own board, for render.ts to animate and audio to sound. */
export interface Fx {
  kind: "open" | "boom" | "cave" | "magpie" | "fog" | "refused";
  cells: number[];
  /** performance.now() when it happened. */
  t: number;
}

/** Fx older than this are dropped. */
export const FX_MS = 900;

/** Our own board. */
export interface MyBoard {
  /** One character per cell (see `Cells` in the protocol). */
  cells: string[];
  /** Cells we've asked the server to open and not heard back about: drawn as being dug. */
  pending: Set<number>;
  fogs: Fog[];
  /** The last trouble that landed here, for the banner: what, who from (a slot) and when (`t`). */
  lastHit: { kind: AttackKind; from: number; t: number } | null;
  fx: Fx[];
}

/** A board's public progress, with what this browser adds for drawing. */
export interface SeatModel extends SeatPub {
  slot: number;
  /** The last trouble that landed on it (from the "atk" op), for a flash on its small board. */
  hitKind: AttackKind | null;
  hitT: number;
}

export interface RoundModel {
  n: number;
  w: number;
  h: number;
  mines: number;
  safe: number;
  full: number;
  goAt: number;
  capAt: number;
  endAt: number | null;
  over: boolean;
  /** Where the mines were, once the round is over. */
  reveal: number[] | null;
  who: (string | null)[];
  seats: (SeatModel | null)[];
  /** Our slot, or -1 when we're watching. */
  mySlot: number;
  /** Our board; null when we're watching. */
  mine: MyBoard | null;
}

export function fromSnap(snap: RoundSnap, myId: string): RoundModel {
  const mySlot = snap.who.indexOf(myId);
  const inRound = mySlot >= 0 && !!snap.seats[mySlot];
  return {
    n: snap.round,
    w: snap.w,
    h: snap.h,
    mines: snap.mines,
    safe: snap.safe,
    full: snap.full,
    goAt: snap.goAt,
    capAt: snap.capAt,
    endAt: snap.endAt,
    over: snap.over,
    reveal: snap.reveal,
    who: snap.who,
    seats: snap.seats.map((s, slot) => (s ? { ...s, slot, hitKind: null, hitT: -1e9 } : null)),
    mySlot: inRound ? mySlot : -1,
    mine: inRound ? { cells: [...snap.open], pending: new Set(), fogs: [], lastHit: null, fx: [] } : null,
  };
}

export const mySeat = (m: RoundModel): SeatModel | null => (m.mySlot >= 0 ? m.seats[m.mySlot] : null);

/**
 * A snapshot of the round we're already in (a reconnect's welcome): keep our board as we have it
 * until the server's "board" replaces it, rather than flash back to the bare opening. Anything we
 * were waiting on is dropped: its answer went to the old socket, and the board settles it.
 */
export function resume(next: RoundModel, prev: RoundModel | null): RoundModel {
  const same =
    !!prev?.mine &&
    !!next.mine &&
    prev.n === next.n &&
    prev.goAt === next.goAt &&
    prev.mySlot === next.mySlot &&
    prev.w === next.w &&
    prev.h === next.h;
  if (same) {
    next.mine!.cells = [...prev!.mine!.cells];
    next.mine!.fogs = prev!.mine!.fogs;
    next.mine!.lastHit = prev!.mine!.lastHit;
  }
  return next;
}

/** Whether our board takes moves right now: the round is on, and we aren't frozen, finished or watching. */
export function canAct(m: RoundModel, now: number): boolean {
  const s = mySeat(m);
  return !!s && !!m.mine && !m.over && now >= m.goAt && now >= s.fz && !s.place && !s.gone;
}

/** Ms of freeze left on a seat. */
export const frozenFor = (s: SeatPub, now: number): number => Math.max(0, s.fz - now);

/** The mine counter: mines not yet flagged or marked. It goes below zero with too many flags. */
export function minesLeft(m: RoundModel): number {
  if (!m.mine) return m.mines;
  let marked = 0;
  for (const ch of m.mine.cells) if (ch === FLAG || ch === BOOM) marked++;
  return m.mines - marked;
}

export const isOpen = (ch: string): boolean => ch >= "0" && ch <= "8";
/** A cell a click can dig: covered or rubble, and not flagged. */
export const canDig = (ch: string): boolean => ch === COVERED || ch === RUBBLE;

/**
 * The cells a chord on `c` would dig: those around an open number whose flags and marked mines
 * add up to it. Empty when `c` isn't such a number, or there's nothing left around it to dig.
 */
export function chordTargets(m: RoundModel, c: number): number[] {
  return chordReady(m, c) ? around(m, c) : [];
}

/** The cells a click on the open number `c` is about: those around it still to dig, whether its flags add up or not. */
export function around(m: RoundModel, c: number): number[] {
  const b = m.mine;
  if (!b || !isOpen(b.cells[c]) || b.cells[c] === "0") return [];
  return neighbours(m.w, m.h)[c].filter((o) => canDig(b.cells[o]));
}

/** Whether `c` is an open number whose flags and marked mines add up to it, so a chord on it may go. */
export function chordReady(m: RoundModel, c: number): boolean {
  const b = m.mine;
  if (!b || !isOpen(b.cells[c]) || b.cells[c] === "0") return false;
  let marked = 0;
  for (const o of neighbours(m.w, m.h)[c]) if (b.cells[o] === FLAG || b.cells[o] === BOOM) marked++;
  return marked === Number(b.cells[c]);
}

/** Whether a cell is under fog right now. */
export function fogged(m: RoundModel, c: number, now: number): boolean {
  const b = m.mine;
  if (!b) return false;
  const x = c % m.w;
  const y = Math.floor(c / m.w);
  return b.fogs.some((f) => now < f.until && x >= f.x && x < f.x + f.w && y >= f.y && y < f.y + f.h);
}

// ------------------------------------------------------------------ our own moves, shown at once

/** We asked to dig these cells: show them as being dug until the answer comes. */
export function markPending(m: RoundModel, cells: readonly number[]): void {
  for (const c of cells) m.mine?.pending.add(c);
}

/**
 * A move of ours that never went to the server (the socket was down, or a chord whose flags don't
 * add up): nothing is being dug, and the board says no.
 */
export function refuseHere(m: RoundModel, cells: readonly number[], t: number): void {
  const b = m.mine;
  if (!b) return;
  for (const c of cells) b.pending.delete(c);
  b.fx.push({ kind: "refused", cells: [...cells], t });
}

/** Flag or unflag a covered cell here, without waiting (the server only answers if it refuses). Returns whether anything changed. */
export function setFlag(m: RoundModel, c: number, on: boolean): boolean {
  const b = m.mine;
  if (!b) return false;
  if (on ? b.cells[c] !== COVERED : b.cells[c] !== FLAG) return false;
  b.cells[c] = on ? FLAG : COVERED;
  return true;
}

// ------------------------------------------------------------------ the server's messages

/** Our board in full, as the server has it. Anything we were waiting on is settled by it. */
export function applyBoard(m: RoundModel, msg: BoardMsg): void {
  if (!m.mine || msg.r !== m.n) return;
  m.mine.cells = [...msg.cells];
  m.mine.fogs = msg.fogs;
  m.mine.pending.clear();
}

/** The answer to one of our opens or chords. */
export function applyDelta(m: RoundModel, msg: DeltaMsg, t: number): void {
  const b = m.mine;
  if (!b || msg.r !== m.n) return;
  // Whatever we were waiting on for this move is answered: the cell itself, or, for a chord (sent
  // on a number that's open), the cells around it. A plain open leaves its neighbours alone: they
  // may be waiting on answers of their own. What didn't open stays as it was.
  b.pending.delete(msg.a);
  if (isOpen(b.cells[msg.a])) for (const o of neighbours(m.w, m.h)[msg.a] ?? []) b.pending.delete(o);
  // An answer to a move made just before the round ended for us (it's over, or we've finished)
  // can't open anything, and isn't a refusal worth showing.
  const late = m.over || !!mySeat(m)?.place;
  const opened: number[] = [];
  for (let i = 0; i + 1 < msg.o.length; i += 2) {
    const c = msg.o[i];
    b.cells[c] = String(msg.o[i + 1]);
    b.pending.delete(c);
    opened.push(c);
  }
  for (const c of msg.x) {
    b.cells[c] = BOOM;
    b.pending.delete(c);
  }
  if (opened.length) b.fx.push({ kind: "open", cells: opened, t });
  if (msg.x.length) b.fx.push({ kind: "boom", cells: msg.x, t });
  if (!opened.length && !msg.x.length && !late) b.fx.push({ kind: "refused", cells: [msg.a], t });
}

/** Trouble landed on our board. */
export function applyHit(m: RoundModel, msg: HitMsg, t: number): void {
  const b = m.mine;
  if (!b || msg.r !== m.n) return;
  b.lastHit = { kind: msg.kind, from: msg.from, t };
  const cells = msg.cells ?? [];
  if (msg.kind === "fog" && msg.fog) b.fogs.push(msg.fog);
  if (msg.kind === "cave") for (const c of cells) b.cells[c] = RUBBLE;
  if (msg.kind === "magpie") for (const c of cells) if (b.cells[c] === FLAG) b.cells[c] = COVERED;
  b.fx.push({ kind: msg.kind, cells, t });
}

/** Something everyone hears about. */
export function applyOp(m: RoundModel, op: Op, t: number): void {
  switch (op.k) {
    case "p": {
      const s = m.seats[op.s];
      if (s) Object.assign(s, { cl: op.cl, fl: op.fl, m: op.m });
      break;
    }
    case "fz": {
      const s = m.seats[op.s];
      if (s) Object.assign(s, { fz: op.until, hits: op.hits });
      // A frozen board takes no moves, so nothing of ours is still being dug.
      if (op.s === m.mySlot) m.mine?.pending.clear();
      break;
    }
    case "atk": {
      const from = m.seats[op.from];
      const to = m.seats[op.to];
      if (from) from.sent = op.n;
      if (to) Object.assign(to, { hitKind: op.kind, hitT: t });
      break;
    }
    case "fin": {
      const s = m.seats[op.s];
      if (s) Object.assign(s, { place: op.place, at: op.at });
      break;
    }
    case "end":
      m.endAt = op.at;
      break;
    case "out": {
      const s = m.seats[op.s];
      if (s) s.gone = true;
      break;
    }
    case "over":
      m.over = true;
      m.reveal = op.reveal;
      m.mine?.pending.clear();
      break;
  }
}

/** Forget fog that has lifted and effects that have played. Call every frame. */
export function prune(m: RoundModel, now: number, t: number): void {
  const b = m.mine;
  if (!b) return;
  if (b.fogs.some((f) => now >= f.until)) b.fogs = b.fogs.filter((f) => now < f.until);
  if (b.fx.length && t - b.fx[0].t > FX_MS) b.fx = b.fx.filter((f) => t - f.t <= FX_MS);
}
