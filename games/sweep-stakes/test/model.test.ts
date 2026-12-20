import { describe, expect, it } from "vitest";
import type { RoundSnap, SeatPub } from "../src/shared/protocol";
import {
  FX_MS,
  applyBoard,
  applyDelta,
  applyHit,
  applyOp,
  around,
  canAct,
  canDig,
  chordReady,
  chordTargets,
  fogged,
  frozenFor,
  fromSnap,
  isOpen,
  markPending,
  minesLeft,
  mySeat,
  prune,
  refuseHere,
  resume,
  setFlag,
} from "../src/client/model";

// The browser's model of a round, with no DOM: boards set up by hand on a 4 × 3 field.
//
//   cells:  0  1  2  3
//           4  5  6  7
//           8  9 10 11

const W = 4;
const H = 3;

const seat = (o: Partial<SeatPub> = {}): SeatPub => ({
  cl: 2,
  fl: 0,
  hits: 0,
  m: 0,
  fz: 0,
  sent: 0,
  place: 0,
  at: 0,
  gone: false,
  ...o,
});

function snap(o: Partial<RoundSnap> = {}): RoundSnap {
  return {
    round: 1,
    w: W,
    h: H,
    mines: 2,
    safe: 10,
    full: 6,
    goAt: 1000,
    capAt: 181_000,
    endAt: null,
    open: "........1.00",
    who: ["me", "rex", null],
    seats: [seat(), seat(), null],
    over: false,
    reveal: null,
    ...o,
  };
}

const cells = (m: ReturnType<typeof fromSnap>) => m.mine!.cells.join("");

describe("fromSnap", () => {
  it("gives a player their board, from the shared opening", () => {
    const m = fromSnap(snap(), "me");
    expect(m.mySlot).toBe(0);
    expect(cells(m)).toBe("........1.00");
    expect(m.mine!.pending.size).toBe(0);
    expect(m.seats[0]).toMatchObject({ slot: 0, cl: 2, hitKind: null });
    expect(m.seats[2]).toBeNull();
    expect(mySeat(m)?.slot).toBe(0);
    // Our board is our own copy, not the snap's.
    m.mine!.cells[0] = "f";
    expect(snap().open[0]).toBe(".");
  });

  it("gives a watcher no board", () => {
    const m = fromSnap(snap(), "someone-else");
    expect(m.mySlot).toBe(-1);
    expect(m.mine).toBeNull();
    expect(mySeat(m)).toBeNull();
    expect(minesLeft(m)).toBe(2);
    expect(canAct(m, 5000)).toBe(false);
  });

  it("treats a slot with no seat as watching", () => {
    const m = fromSnap(snap({ who: ["me", "rex", "late"] }), "late");
    expect(m.mySlot).toBe(-1);
    expect(m.mine).toBeNull();
  });
});

describe("our moves, shown at once", () => {
  it("clears what an open was waiting on when its answer comes", () => {
    const m = fromSnap(snap(), "me");
    markPending(m, [5]);
    expect(m.mine!.pending.has(5)).toBe(true);
    applyDelta(m, { t: "d", r: 1, a: 5, o: [5, 1], x: [] }, 10);
    expect(m.mine!.pending.size).toBe(0);
    expect(m.mine!.cells[5]).toBe("1");
    expect(m.mine!.fx).toEqual([{ kind: "open", cells: [5], t: 10 }]);
  });

  it("opens a spread: every cell listed, with its number", () => {
    const m = fromSnap(snap({ open: "............" }), "me");
    markPending(m, [0]);
    applyDelta(m, { t: "d", r: 1, a: 0, o: [0, 0, 1, 0, 4, 1, 5, 2], x: [] }, 0);
    expect(cells(m)).toBe("00..12......");
  });

  it("clears a chord's neighbours, opened or not", () => {
    // Cell 5 is a 1 with a flag on 0: a chord digs 1, 2, 4, 6, 8, 9, 10 that are still covered.
    const m = fromSnap(snap({ open: "f....1......" }), "me");
    const targets = chordTargets(m, 5);
    expect(targets).toEqual([1, 2, 4, 6, 8, 9, 10]);
    markPending(m, targets);
    // The server opens some and hits a mine on 10.
    applyDelta(m, { t: "d", r: 1, a: 5, o: [1, 1, 2, 0, 4, 1], x: [10] }, 0);
    expect(m.mine!.pending.size).toBe(0);
    expect(cells(m)).toBe("f10.11....x.");
    expect(m.mine!.fx.map((f) => f.kind)).toEqual(["open", "boom"]);
  });

  it("answers a plain open without touching its neighbours' own pending digs", () => {
    // Two digs in flight, side by side: 1's answer mustn't end 2's "being dug" look.
    const m = fromSnap(snap(), "me");
    markPending(m, [1, 2]);
    applyDelta(m, { t: "d", r: 1, a: 1, o: [1, 2], x: [] }, 0);
    expect(m.mine!.cells[1]).toBe("2");
    expect([...m.mine!.pending]).toEqual([2]);
    applyDelta(m, { t: "d", r: 1, a: 2, o: [2, 1], x: [] }, 0);
    expect(m.mine!.pending.size).toBe(0);
  });

  it("a chord's answer still settles every cell around it, with a dig beside it left alone", () => {
    // A chord on 8 (a 1, flag on 4) and a plain dig on 3, which isn't next to 8.
    const m = fromSnap(snap({ open: "....f...1.00" }), "me");
    const targets = chordTargets(m, 8);
    expect(targets).toEqual([5, 9]);
    markPending(m, [...targets, 3]);
    applyDelta(m, { t: "d", r: 1, a: 8, o: [5, 1], x: [] }, 0);
    expect([...m.mine!.pending]).toEqual([3]);
  });

  it("shows no refusal for an answer that comes once the round is over or we've finished", () => {
    const m = fromSnap(snap(), "me");
    markPending(m, [1]);
    applyOp(m, { k: "fin", s: 0, place: 1, at: 5000 }, 0);
    applyDelta(m, { t: "d", r: 1, a: 1, o: [], x: [] }, 7);
    expect(m.mine!.pending.size).toBe(0);
    expect(m.mine!.fx).toEqual([]);
  });

  it("refuses a move here that never went out", () => {
    const m = fromSnap(snap(), "me");
    markPending(m, [1, 2]);
    refuseHere(m, [1], 9);
    expect([...m.mine!.pending]).toEqual([2]);
    expect(m.mine!.fx).toEqual([{ kind: "refused", cells: [1], t: 9 }]);
  });

  it("leaves the board alone for a refused move, and says it was refused", () => {
    const m = fromSnap(snap(), "me");
    markPending(m, [1]);
    const before = cells(m);
    applyDelta(m, { t: "d", r: 1, a: 1, o: [], x: [] }, 7);
    expect(cells(m)).toBe(before);
    expect(m.mine!.pending.size).toBe(0);
    expect(m.mine!.fx).toEqual([{ kind: "refused", cells: [1], t: 7 }]);
  });

  it("ignores answers for another round", () => {
    const m = fromSnap(snap(), "me");
    markPending(m, [1]);
    applyDelta(m, { t: "d", r: 2, a: 1, o: [1, 3], x: [] }, 0);
    expect(m.mine!.cells[1]).toBe(".");
    expect(m.mine!.pending.has(1)).toBe(true);
  });

  it("marks a mine hit", () => {
    const m = fromSnap(snap(), "me");
    markPending(m, [3]);
    applyDelta(m, { t: "d", r: 1, a: 3, o: [], x: [3] }, 0);
    expect(m.mine!.cells[3]).toBe("x");
    expect(m.mine!.pending.size).toBe(0);
    // A marked mine counts as found.
    expect(minesLeft(m)).toBe(1);
  });

  it("flags and unflags only covered cells", () => {
    const m = fromSnap(snap({ open: "...r....1.00" }), "me");
    expect(setFlag(m, 0, true)).toBe(true);
    expect(m.mine!.cells[0]).toBe("f");
    expect(setFlag(m, 0, true)).toBe(false);
    expect(setFlag(m, 3, true)).toBe(false); // rubble
    expect(setFlag(m, 8, true)).toBe(false); // open
    expect(setFlag(m, 1, false)).toBe(false); // not flagged
    expect(setFlag(m, 0, false)).toBe(true);
    expect(m.mine!.cells[0]).toBe(".");
  });
});

describe("resume", () => {
  it("keeps our board through a reconnect to the same round, until the board comes", () => {
    const prev = fromSnap(snap(), "me");
    prev.mine!.cells[0] = "f";
    prev.mine!.cells[1] = "2";
    markPending(prev, [3]);
    const fog = { x: 0, y: 0, w: 2, h: 2, until: 9000, from: 1 };
    prev.mine!.fogs = [fog];
    const m = resume(fromSnap(snap(), "me"), prev);
    expect(cells(m)).toBe("f2......1.00");
    expect(m.mine!.fogs).toEqual([fog]);
    expect(m.mine!.pending.size).toBe(0);
    // Our own copy still.
    m.mine!.cells[2] = "f";
    expect(prev.mine!.cells[2]).toBe(".");
  });

  it("starts from the opening for a new round, or a round started again", () => {
    const prev = fromSnap(snap(), "me");
    prev.mine!.cells[0] = "f";
    expect(cells(resume(fromSnap(snap({ round: 2 }), "me"), prev))).toBe("........1.00");
    expect(cells(resume(fromSnap(snap({ goAt: 5000 }), "me"), prev))).toBe("........1.00");
    expect(cells(resume(fromSnap(snap(), "me"), null))).toBe("........1.00");
  });
});

describe("applyBoard", () => {
  it("takes the server's board and settles everything pending", () => {
    const m = fromSnap(snap(), "me");
    markPending(m, [1, 2]);
    setFlag(m, 0, true);
    const fog = { x: 0, y: 0, w: 2, h: 2, until: 9000, from: 1 };
    applyBoard(m, { t: "board", r: 1, cells: "..1.....1.00", fogs: [fog] });
    expect(cells(m)).toBe("..1.....1.00");
    expect(m.mine!.pending.size).toBe(0);
    expect(m.mine!.fogs).toEqual([fog]);
  });

  it("ignores another round's board", () => {
    const m = fromSnap(snap(), "me");
    markPending(m, [1]);
    applyBoard(m, { t: "board", r: 3, cells: "111111111111", fogs: [] });
    expect(cells(m)).toBe("........1.00");
    expect(m.mine!.pending.size).toBe(1);
  });
});

describe("applyHit", () => {
  it("fog: adds the patch", () => {
    const m = fromSnap(snap(), "me");
    const fog = { x: 1, y: 0, w: 2, h: 2, until: 8000, from: 1 };
    applyHit(m, { t: "hit", r: 1, kind: "fog", from: 1, fog }, 50);
    expect(m.mine!.fogs).toEqual([fog]);
    expect(m.mine!.lastHit).toEqual({ kind: "fog", from: 1, t: 50 });
    expect(m.mine!.fx.at(-1)).toMatchObject({ kind: "fog" });
  });

  it("cave: turns the cells to rubble, to dig again", () => {
    const m = fromSnap(snap({ open: "0011001100.." }), "me");
    applyHit(m, { t: "hit", r: 1, kind: "cave", from: 1, cells: [0, 1, 4, 5] }, 0);
    expect(cells(m)).toBe("rr11rr1100..");
    expect(canDig("r")).toBe(true);
    expect(m.mine!.lastHit?.kind).toBe("cave");
  });

  it("magpie: takes the flags named, and only flags", () => {
    const m = fromSnap(snap({ open: "ff.f....1.00" }), "me");
    applyHit(m, { t: "hit", r: 1, kind: "magpie", from: 1, cells: [0, 3, 8] }, 0);
    expect(cells(m)).toBe(".f......1.00");
    expect(minesLeft(m)).toBe(1);
  });

  it("ignores another round's trouble", () => {
    const m = fromSnap(snap(), "me");
    applyHit(m, { t: "hit", r: 2, kind: "cave", from: 1, cells: [8] }, 0);
    expect(m.mine!.cells[8]).toBe("1");
    expect(m.mine!.lastHit).toBeNull();
  });
});

describe("applyOp", () => {
  it("p: a board's progress", () => {
    const m = fromSnap(snap(), "me");
    applyOp(m, { k: "p", s: 1, cl: 7, fl: 1, m: 3 }, 0);
    expect(m.seats[1]).toMatchObject({ cl: 7, fl: 1, m: 3 });
  });

  it("fz: a freeze, which settles our pending cells", () => {
    const m = fromSnap(snap(), "me");
    markPending(m, [1]);
    applyOp(m, { k: "fz", s: 0, until: 6000, hits: 1 }, 0);
    expect(m.seats[0]).toMatchObject({ fz: 6000, hits: 1 });
    expect(m.mine!.pending.size).toBe(0);
    expect(frozenFor(m.seats[0]!, 4000)).toBe(2000);
    expect(frozenFor(m.seats[0]!, 7000)).toBe(0);
    // Someone else's freeze leaves ours alone.
    markPending(m, [2]);
    applyOp(m, { k: "fz", s: 1, until: 6000, hits: 2 }, 0);
    expect(m.mine!.pending.size).toBe(1);
    expect(m.seats[1]!.hits).toBe(2);
  });

  it("atk: what the sender has sent, and a mark on the target", () => {
    const m = fromSnap(snap(), "me");
    applyOp(m, { k: "atk", from: 0, to: 1, kind: "magpie", n: 3 }, 123);
    expect(m.seats[0]!.sent).toBe(3);
    expect(m.seats[1]).toMatchObject({ hitKind: "magpie", hitT: 123 });
  });

  it("fin, end, out and over", () => {
    const m = fromSnap(snap(), "me");
    markPending(m, [1]);
    applyOp(m, { k: "fin", s: 1, place: 1, at: 41_000 }, 0);
    expect(m.seats[1]).toMatchObject({ place: 1, at: 41_000 });
    applyOp(m, { k: "end", at: 57_000 }, 0);
    expect(m.endAt).toBe(57_000);
    applyOp(m, { k: "out", s: 1 }, 0);
    expect(m.seats[1]!.gone).toBe(true);
    applyOp(m, { k: "over", reveal: [3, 10] }, 0);
    expect(m.over).toBe(true);
    expect(m.reveal).toEqual([3, 10]);
    expect(m.mine!.pending.size).toBe(0);
  });

  it("ignores ops for empty slots", () => {
    const m = fromSnap(snap(), "me");
    expect(() => applyOp(m, { k: "p", s: 2, cl: 1, fl: 0, m: 0 }, 0)).not.toThrow();
    expect(m.seats[2]).toBeNull();
  });
});

describe("chordTargets", () => {
  it("is empty unless the number's flags add up", () => {
    const m = fromSnap(snap({ open: ".....2......" }), "me");
    expect(chordTargets(m, 5)).toEqual([]);
    setFlag(m, 0, true);
    expect(chordTargets(m, 5)).toEqual([]);
    m.mine!.cells[10] = "x"; // a marked mine counts as a flag
    expect(chordTargets(m, 5)).toEqual([1, 2, 4, 6, 8, 9]);
    setFlag(m, 1, true); // too many flags
    expect(chordTargets(m, 5)).toEqual([]);
  });

  it("is empty on covered cells, zeros, and a number with nothing left to dig", () => {
    const m = fromSnap(snap({ open: "f1..11..0..." }), "me");
    expect(chordTargets(m, 2)).toEqual([]);
    expect(chordTargets(m, 8)).toEqual([]);
    const done = fromSnap(snap({ open: "f1001100...." }), "me");
    expect(chordTargets(done, 1)).toEqual([]);
  });

  it("digs rubble too", () => {
    const m = fromSnap(snap({ open: "f1r.11......" }), "me");
    expect(chordTargets(m, 1)).toEqual([2, 6]);
  });

  it("is empty for a watcher", () => {
    expect(chordTargets(fromSnap(snap(), "nobody"), 8)).toEqual([]);
  });

  it("around and chordReady: what a click on a number is about, and whether it may go", () => {
    const m = fromSnap(snap({ open: ".....2......" }), "me");
    expect(around(m, 5)).toEqual([0, 1, 2, 4, 6, 8, 9, 10]);
    expect(chordReady(m, 5)).toBe(false);
    setFlag(m, 0, true);
    setFlag(m, 10, true);
    expect(around(m, 5)).toEqual([1, 2, 4, 6, 8, 9]);
    expect(chordReady(m, 5)).toBe(true);
    expect(around(m, 0)).toEqual([]);
    expect(chordReady(m, 0)).toBe(false);
  });
});

describe("minesLeft", () => {
  it("counts flags and marked mines, and goes below zero", () => {
    const m = fromSnap(snap(), "me");
    expect(minesLeft(m)).toBe(2);
    setFlag(m, 0, true);
    expect(minesLeft(m)).toBe(1);
    m.mine!.cells[1] = "x";
    expect(minesLeft(m)).toBe(0);
    setFlag(m, 2, true);
    expect(minesLeft(m)).toBe(-1);
  });
});

describe("canAct", () => {
  it("only once the round is on, and not frozen, finished, gone or over", () => {
    const m = fromSnap(snap(), "me");
    expect(canAct(m, 999)).toBe(false); // before the go
    expect(canAct(m, 1000)).toBe(true);
    m.seats[0]!.fz = 5000;
    expect(canAct(m, 4999)).toBe(false);
    expect(canAct(m, 5000)).toBe(true);
    m.seats[0]!.place = 1;
    expect(canAct(m, 6000)).toBe(false);
    m.seats[0]!.place = 0;
    m.seats[0]!.gone = true;
    expect(canAct(m, 6000)).toBe(false);
    m.seats[0]!.gone = false;
    m.over = true;
    expect(canAct(m, 6000)).toBe(false);
  });
});

describe("fogged", () => {
  it("covers the patch until it lifts", () => {
    const m = fromSnap(snap(), "me");
    m.mine!.fogs.push({ x: 1, y: 1, w: 2, h: 2, until: 5000, from: 1 });
    expect(fogged(m, 5, 1000)).toBe(true); // (1, 1)
    expect(fogged(m, 10, 1000)).toBe(true); // (2, 2)
    expect(fogged(m, 4, 1000)).toBe(false); // (0, 1)
    expect(fogged(m, 7, 1000)).toBe(false); // (3, 1)
    expect(fogged(m, 1, 1000)).toBe(false); // (1, 0)
    expect(fogged(m, 5, 5000)).toBe(false);
  });

  it("is never true for a watcher", () => {
    expect(fogged(fromSnap(snap(), "nobody"), 0, 0)).toBe(false);
  });
});

describe("prune", () => {
  it("drops lifted fog and played effects", () => {
    const m = fromSnap(snap(), "me");
    const b = m.mine!;
    b.fogs.push({ x: 0, y: 0, w: 1, h: 1, until: 2000, from: 1 }, { x: 0, y: 0, w: 1, h: 1, until: 9000, from: 1 });
    b.fx.push({ kind: "open", cells: [1], t: 0 }, { kind: "boom", cells: [2], t: 500 });
    prune(m, 3000, FX_MS + 100);
    expect(b.fogs.map((f) => f.until)).toEqual([9000]);
    expect(b.fx.map((f) => f.kind)).toEqual(["boom"]);
    prune(m, 9000, 500 + FX_MS + 1);
    expect(b.fogs).toEqual([]);
    expect(b.fx).toEqual([]);
  });
});

describe("isOpen and canDig", () => {
  it("tell the cell kinds apart", () => {
    expect(["0", "5", "8"].every(isOpen)).toBe(true);
    expect([".", "f", "x", "r"].some(isOpen)).toBe(false);
    expect([".", "r"].every(canDig)).toBe(true);
    expect(["f", "x", "3"].some(canDig)).toBe(false);
  });
});
