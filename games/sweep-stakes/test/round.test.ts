import { mulberry32, type Rng } from "@warrick/kit/shared/rng";
import { describe, expect, it } from "vitest";
import { CPU_STYLES } from "../src/shared/ai";
import { ACTION_BURST, ACTION_RATE, FINISH_MS, FOG_MS, FOG_SHARE, TICK_MS, freezeMs, meterFull } from "../src/shared/constants";
import type { Field } from "../src/shared/grid";
import type { Aim, BoardMsg, CpuLevel, DeltaMsg, HitMsg, Op } from "../src/shared/protocol";
import { Round } from "../src/worker/round";
import { art, randomField, scripted } from "./fields";

const GO = 1000;
const CAP = 100_000;

function round(field: Field, slots: (CpuLevel | null)[], rng: Rng = () => 0, aim: Aim = "random"): Round {
  return new Round({
    round: 1,
    field,
    goAt: GO,
    capAt: CAP,
    aim,
    slots: slots.map((cpu, slot) => ({ slot, cpu })),
    rng,
  });
}

/** Take everything the round has queued, as the game would. */
function drain(r: Round): { ops: Op[]; direct: Round["direct"] } {
  const out = { ops: r.ops, direct: r.direct };
  r.ops = [];
  r.direct = [];
  return out;
}

const deltas = (d: Round["direct"]) => d.filter((p) => p.msg.t === "d") as { slot: number; msg: DeltaMsg }[];
const hits = (d: Round["direct"]) => d.filter((p) => p.msg.t === "hit") as { slot: number; msg: HitMsg }[];
const boards = (d: Round["direct"]) => d.filter((p) => p.msg.t === "board") as { slot: number; msg: BoardMsg }[];

// 8 × 8. The opening is the 4 × 4 at the bottom left. Rows 0 and 2 are lone numbers between rows
// of mines; the bottom right is a pocket that opens 12 cells from 63. 44 safe cells: the meter fills at 8.
const STRIPES = `
........
********
........
********
....*...
....*...
....*...
S...*...`;

// 5 × 4: a small opening at the top left.
const CORNER = `
S....
...*.
.....
*....`;

// Two mines in row 1; (2,1), cell 7, is a 2 touching both.
const PAIR = `
.....
.*.*.
.....
.....
....S`;

// Six mines along the top; cell 6 is the only cell left to clear.
const TOPROW = `
******.
.......
.......
.......
S......`;

// Two mines in the top corners: cell 1 is the only cell left to clear.
const LAST = `
*.*
...
...
..S`;

describe("answers", () => {
  it("every open and chord gets exactly one d, whatever comes of it", () => {
    const r = round(art(CORNER), [null]);
    r.open(0, 19, GO - 1); // too early
    r.open(0, 19, GO);
    r.open(0, 19, GO); // already open
    r.chord(0, 7, GO); // not satisfied
    r.open(0, 2.5, GO);
    r.open(0, -1, GO);
    r.open(0, 20, GO);
    r.open(0, "3" as unknown as number, GO);
    r.chord(0, Number.NaN, GO);
    const { direct } = drain(r);
    const d = deltas(direct);
    expect(d).toHaveLength(9);
    expect(direct).toHaveLength(9);
    expect(d.map((x) => x.msg.a)).toEqual([19, 19, 19, 7, -1, -1, 20, -1, -1]);
    expect(d.map((x) => x.msg.o.length)).toEqual([0, 12, 0, 0, 0, 0, 0, 0, 0]);
    expect(d[1].msg.r).toBe(1);
  });

  it("sends an opened cell with its number", () => {
    const r = round(art(CORNER), [null]);
    r.open(0, 3, GO);
    expect(deltas(drain(r).direct)[0].msg).toEqual({ t: "d", r: 1, a: 3, o: [3, 1], x: [] });
  });

  it("ignores slots that aren't in the round without throwing", () => {
    const r = round(art(CORNER), [null]);
    r.open(5, 19, GO);
    r.chord(-1, 7, GO);
    r.flag(1.5, 4, true, GO);
    r.open("0" as unknown as number, 19, GO);
    r.leave(7, GO);
    expect(drain(r)).toEqual({ ops: [], direct: [] });
    expect(r.board(5)).toBeNull();
  });

  it("answers a refused flag with the board, and an accepted one with nothing but the counts", () => {
    const r = round(art(CORNER), [null]);
    r.flag(0, 4, true, GO);
    let q = drain(r);
    expect(q.direct).toEqual([]);
    expect(q.ops).toEqual([{ k: "p", s: 0, cl: 9, fl: 1, m: 0 }]);
    r.flag(0, 0, true, GO); // open
    r.flag(0, 3, "yes" as unknown as boolean, GO);
    r.flag(0, 99, true, GO);
    r.flag(0, 3, true, GO - 1); // too early
    q = drain(r);
    expect(q.ops).toEqual([]);
    expect(boards(q.direct).map((b) => b.msg.cells)).toEqual(Array(4).fill("001.f001..111......."));
  });
});

describe("progress ops", () => {
  it("carry a board's counts whenever they change", () => {
    const r = round(art(CORNER), [null]);
    r.open(0, 19, GO);
    expect(drain(r).ops).toEqual([{ k: "p", s: 0, cl: 15, fl: 0, m: 6 }]);
    r.flag(0, 4, true, GO);
    r.flag(0, 4, false, GO);
    expect(drain(r).ops).toEqual([
      { k: "p", s: 0, cl: 15, fl: 1, m: 6 },
      { k: "p", s: 0, cl: 15, fl: 0, m: 6 },
    ]);
    r.open(0, 19, GO); // nothing changes
    expect(drain(r).ops).toEqual([]);
  });
});

describe("freezes", () => {
  it("last 3 s, then 5, 7… up to the most, and refuse moves and flags until they end", () => {
    const r = round(art(TOPROW), [null]);
    let now = GO;
    const lengths: number[] = [];
    for (let mine = 0; mine < 6; mine++) {
      r.open(0, mine, now);
      const { ops, direct } = drain(r);
      expect(deltas(direct)[0].msg.x).toEqual([mine]);
      const fz = ops.find((o) => o.k === "fz") as Extract<Op, { k: "fz" }>;
      expect(fz).toMatchObject({ s: 0, hits: mine + 1 });
      lengths.push(fz.until - now);
      // Frozen: a dig is answered with an empty d, a flag with the board.
      r.open(0, 6, fz.until - 1);
      r.chord(0, 7, fz.until - 1);
      r.flag(0, 6, true, fz.until - 1);
      const refused = drain(r);
      expect(deltas(refused.direct).map((d) => [d.msg.o, d.msg.x])).toEqual([
        [[], []],
        [[], []],
      ]);
      expect(boards(refused.direct)).toHaveLength(1);
      expect(refused.ops).toEqual([]);
      expect(r.snapshot([]).seats[0]!.fz).toBe(fz.until);
      now = fz.until;
    }
    expect(lengths).toEqual([3000, 5000, 7000, 9000, 11000, 11000]);
    expect(lengths).toEqual([1, 2, 3, 4, 5, 6].map(freezeMs));
    // Thawed: it takes moves again.
    r.flag(0, 6, true, now);
    r.flag(0, 6, false, now);
    r.open(0, 6, now);
    const { ops, direct } = drain(r);
    expect(boards(direct)).toEqual([]);
    expect(deltas(direct)[0].msg.o).toEqual([6, 1]);
    expect(ops).toContainEqual({ k: "fin", s: 0, place: 1, at: now - GO });
    expect(r.results()[0].hits).toBe(6);
  });

  it("count a chord onto several mines as one hit, and still open its safe cells", () => {
    const r = round(art(PAIR), [null]);
    r.open(0, 7, GO);
    r.flag(0, 1, true, GO);
    r.flag(0, 3, true, GO);
    drain(r);
    r.chord(0, 7, GO);
    const { ops, direct } = drain(r);
    const d = deltas(direct);
    expect(d).toHaveLength(1);
    expect(d[0].msg.o).toEqual([2, 2]);
    expect([...d[0].msg.x].sort()).toEqual([6, 8]);
    expect(ops.filter((o) => o.k === "fz")).toEqual([{ k: "fz", s: 0, until: GO + 3000, hits: 1 }]);
    expect(r.board(0)!.cells.slice(0, 10)).toBe(".f2f..x2x.");
  });
});

describe("the meter and trouble", () => {
  it("charges for new cells, sends one lot of trouble when full and keeps what's over", () => {
    const f = art(STRIPES);
    const r = round(f, [null, null]);
    expect(r.safe).toBe(44);
    expect(r.snapshot([]).full).toBe(meterFull(44));
    expect(meterFull(44)).toBe(8);
    r.open(0, 63, GO); // 12 new cells
    let q = drain(r);
    expect(q.ops).toEqual([
      { k: "atk", from: 0, to: 1, kind: "fog", n: 1 },
      { k: "p", s: 0, cl: 28, fl: 0, m: 4 },
    ]);
    for (const c of [0, 1, 2]) r.open(0, c, GO);
    expect(r.snapshot([]).seats[0]!.m).toBe(7);
    drain(r);
    r.open(0, 3, GO);
    q = drain(r);
    expect(q.ops.filter((o) => o.k === "atk")).toEqual([{ k: "atk", from: 0, to: 1, kind: "fog", n: 2 }]);
    expect(r.snapshot([]).seats[0]).toMatchObject({ m: 0, sent: 2 });
    expect(r.results()[0].sent).toBe(2);
  });

  it("tells only the target what hit it and where", () => {
    const r = round(art(STRIPES), [null, null, null], scripted([0.4]));
    r.open(0, 63, GO);
    const { ops, direct } = drain(r);
    const h = hits(direct);
    expect(h).toHaveLength(1);
    expect(h[0].slot).toBe(1);
    expect(h[0].msg).toMatchObject({ t: "hit", r: 1, kind: "fog", from: 0 });
    expect(direct.filter((p) => p.slot === 2)).toEqual([]);
    expect(ops.find((o) => o.k === "atk")).toEqual({ k: "atk", from: 0, to: 1, kind: "fog", n: 1 });
  });

  it("fog: a patch within the board, until FOG_MS has passed", () => {
    const f = art(STRIPES);
    const r = round(f, [null, null], scripted([0, 0, 0.99, 0.99]));
    r.open(0, 63, GO);
    const fog = hits(drain(r).direct)[0].msg.fog!;
    const fw = Math.round(f.w * FOG_SHARE);
    const fh = Math.round(f.h * FOG_SHARE);
    expect(fog).toEqual({ x: f.w - fw, y: f.h - fh, w: fw, h: fh, until: GO + FOG_MS, from: 0 });
    expect(fog.x + fog.w).toBeLessThanOrEqual(f.w);
    expect(fog.y + fog.h).toBeLessThanOrEqual(f.h);
    expect(r.board(1)!.fogs).toEqual([fog]);
    expect(r.board(0)!.fogs).toEqual([]);
    r.tick(GO + FOG_MS - 1);
    expect(r.board(1)!.fogs).toEqual([fog]);
    r.tick(GO + FOG_MS);
    expect(r.board(1)!.fogs).toEqual([]);
  });

  it("cave-in: open cells around a number turn to rubble, and digging them again doesn't charge", () => {
    const r = round(art(STRIPES), [null, null], scripted([0, 0.6, 0]));
    r.open(0, 63, GO);
    const { ops, direct } = drain(r);
    const h = hits(direct)[0].msg;
    expect(h.kind).toBe("cave");
    expect(h.cells).toEqual([32, 33, 40, 41]);
    expect(ops).toContainEqual({ k: "p", s: 1, cl: 12, fl: 0, m: 0 });
    expect([32, 33, 40, 41].map((c) => r.board(1)!.cells[c])).toEqual(["r", "r", "r", "r"]);
    expect(r.snapshot([]).seats[1]!.cl).toBe(12);
    // Dig it again: the spread runs through the rubble, the count comes back, the meter doesn't move.
    r.open(1, 40, GO);
    const again = drain(r);
    expect(
      deltas(again.direct)[0]
        .msg.o.filter((_, i) => i % 2 === 0)
        .sort(),
    ).toEqual([32, 33, 40, 41]);
    expect(again.ops).toEqual([{ k: "p", s: 1, cl: 16, fl: 0, m: 0 }]);
  });

  it("magpie: takes the target's flags", () => {
    const r = round(art(STRIPES), [null, null], scripted([0, 0.9]));
    for (const c of [8, 9, 10]) r.flag(1, c, true, GO);
    drain(r);
    r.open(0, 63, GO);
    const { ops, direct } = drain(r);
    const h = hits(direct)[0].msg;
    expect(h.kind).toBe("magpie");
    expect(h.cells).toEqual([8, 9, 10]);
    expect(r.board(1)!.cells.slice(8, 11)).toBe("...");
    expect(ops).toContainEqual({ k: "p", s: 1, cl: 16, fl: 0, m: 0 });
  });

  it("magpie needs the target to have enough flags", () => {
    const r = round(art(STRIPES), [null, null], scripted([0, 0.9]));
    r.flag(1, 8, true, GO);
    r.open(0, 63, GO);
    expect(hits(drain(r).direct)[0].msg.kind).toBe("cave");
    expect(r.snapshot([]).seats[1]!.fl).toBe(1);
  });

  it("aim leader: goes to whoever has cleared most", () => {
    const r = round(art(STRIPES), [null, null, null], () => 0.99, "leader");
    r.open(2, 0, GO);
    r.open(2, 1, GO);
    r.open(1, 0, GO);
    drain(r);
    r.open(0, 63, GO);
    expect(drain(r).ops.find((o) => o.k === "atk")).toMatchObject({ from: 0, to: 2 });
  });

  it("with nobody to send to, the meter waits full", () => {
    const r = round(art(STRIPES), [null, null]);
    r.leave(1, GO);
    drain(r);
    r.open(0, 63, GO);
    r.open(0, 0, GO);
    const { ops, direct } = drain(r);
    expect(ops.filter((o) => o.k === "atk")).toEqual([]);
    expect(hits(direct)).toEqual([]);
    expect(r.snapshot([]).seats[0]!.m).toBe(8);
  });

  it("doesn't send trouble to a board that has finished, and a finished board's meter stops", () => {
    const r = round(art(STRIPES), [null, null, null]);
    for (const c of [63, 0, 2, 4, 6, 16, 17, 18, 19, 20, 21, 22, 23, 1, 3, 5, 7]) r.open(1, c, GO);
    const done = r.snapshot([]).seats[1]!;
    expect(done.place).toBe(1);
    drain(r);
    // Slot 0 fills its meter twice: the pocket (12 cells), then four lone numbers.
    for (const c of [63, 0, 1, 2, 3]) r.open(0, c, GO);
    const atk = drain(r).ops.filter((o) => o.k === "atk");
    expect(atk).toEqual([
      { k: "atk", from: 0, to: 2, kind: "fog", n: 1 },
      { k: "atk", from: 0, to: 2, kind: "fog", n: 2 },
    ]);
    expect(r.snapshot([]).seats[1]!.m).toBe(done.m);
  });
});

describe("finishing", () => {
  it("places finishers in order, starts the countdown and ends the round when it runs out", () => {
    const f = art(LAST);
    const r = round(f, [null, null, null]);
    r.open(0, 1, GO + 500);
    let ops = drain(r).ops;
    expect(ops).toContainEqual({ k: "fin", s: 0, place: 1, at: 500 });
    expect(ops).toContainEqual({ k: "end", at: GO + 500 + FINISH_MS });
    expect(r.endAt).toBe(GO + 500 + FINISH_MS);
    expect(r.snapshot([]).endAt).toBe(GO + 500 + FINISH_MS);
    r.open(1, 1, GO + 800);
    ops = drain(r).ops;
    expect(ops).toContainEqual({ k: "fin", s: 1, place: 2, at: 800 });
    expect(ops.filter((o) => o.k === "end")).toEqual([]);
    // A finished board takes no more moves.
    r.open(0, 1, GO + 900);
    expect(deltas(drain(r).direct)[0].msg.o).toEqual([]);
    r.tick(GO + 500 + FINISH_MS - 1);
    expect(r.over).toBe(false);
    expect(r.snapshot([]).reveal).toBeNull();
    r.tick(GO + 500 + FINISH_MS);
    expect(r.over).toBe(true);
    expect(drain(r).ops).toEqual([{ k: "over", reveal: [0, 2] }]);
    expect(r.snapshot([]).reveal).toEqual([0, 2]);
    expect(r.results()).toEqual([
      { slot: 0, cleared: 10, hits: 0, sent: 0, place: 1, at: 500, gone: false },
      { slot: 1, cleared: 10, hits: 0, sent: 0, place: 2, at: 800, gone: false },
      { slot: 2, cleared: 9, hits: 0, sent: 0, place: 0, at: 0, gone: false },
    ]);
    // Nothing more once it's over.
    r.open(2, 1, GO + 30_000);
    r.tick(GO + 30_000);
    const after = drain(r);
    expect(after.ops).toEqual([]);
    expect(deltas(after.direct)[0].msg.o).toEqual([]);
  });

  it("ends early when everyone still here has finished", () => {
    const r = round(art(LAST), [null, null]);
    r.open(0, 1, GO);
    r.open(1, 1, GO + 100);
    expect(r.over).toBe(true);
    expect(drain(r).ops.at(-1)).toEqual({ k: "over", reveal: [0, 2] });
  });

  it("ends when the last one still digging leaves", () => {
    const r = round(art(LAST), [null, null, null]);
    r.open(0, 1, GO);
    r.leave(2, GO + 100);
    expect(r.over).toBe(false);
    r.leave(1, GO + 200);
    expect(r.over).toBe(true);
    const ops = drain(r).ops;
    expect(ops.filter((o) => o.k === "out")).toEqual([
      { k: "out", s: 2 },
      { k: "out", s: 1 },
    ]);
    expect(r.results()[1].gone).toBe(true);
    // A board that's gone takes no moves.
    expect(r.snapshot([]).seats[2]!.gone).toBe(true);
  });

  it("ends at the cap when nobody finishes", () => {
    const r = round(art(LAST), [null, null]);
    r.tick(CAP - 1);
    expect(r.over).toBe(false);
    r.tick(CAP);
    expect(r.over).toBe(true);
    expect(drain(r).ops).toEqual([{ k: "over", reveal: [0, 2] }]);
  });

  it("ends on a move that comes after time ran out, and refuses it", () => {
    // The tick loop stops while nobody is connected, so the first thing after the cap may be a move.
    const r = round(art(LAST), [null, null]);
    const before = r.board(0)!.cells;
    r.open(0, before.indexOf("."), CAP + 5000);
    expect(r.over).toBe(true);
    const { ops, direct } = drain(r);
    expect(deltas(direct)[0].msg).toMatchObject({ o: [], x: [] });
    expect(ops).toEqual([{ k: "over", reveal: [0, 2] }]);
    expect(r.board(0)!.cells).toBe(before);

    const f = round(art(LAST), [null, null]);
    f.flag(0, before.indexOf("."), true, CAP + 5000);
    expect(f.over).toBe(true);
    expect(boards(drain(f).direct)).toHaveLength(1);
  });

  it("ends when everyone has gone", () => {
    const r = round(art(LAST), [null, null]);
    r.leave(0, GO);
    r.leave(1, GO);
    expect(r.over).toBe(true);
  });

  it("refuses a gone player's moves", () => {
    const r = round(art(LAST), [null, null, null]);
    r.leave(1, GO);
    drain(r);
    r.open(1, 1, GO);
    expect(deltas(drain(r).direct)[0].msg.o).toEqual([]);
  });
});

describe("the action rate limit", () => {
  it("refuses a burst beyond ACTION_BURST and recovers", () => {
    const r = round(art(CORNER), [null]);
    const burst = (n: number, now: number) => {
      for (let i = 0; i < n; i++) r.flag(0, 4, i % 2 === 0, now);
      return boards(drain(r).direct).length;
    };
    expect(burst(ACTION_BURST, GO)).toBe(0);
    expect(burst(1, GO)).toBe(1);
    r.open(0, 19, GO);
    expect(deltas(drain(r).direct)[0].msg.o).toEqual([]);
    expect(burst(ACTION_RATE, GO + 1000)).toBe(0);
    expect(burst(1, GO + 1000)).toBe(1);
    r.open(0, 19, GO + 2000);
    expect(deltas(drain(r).direct)[0].msg.o.length).toBeGreaterThan(0);
  });
});

describe("CPUs", () => {
  it("dig rubble first", () => {
    // The CPU's first pace, then trouble from slot 0: a cave-in on the CPU's board at cell 32. No slips after.
    const r = round(art(STRIPES), [null, "easy"], scripted([0.5, 0, 0.6, 0], 0.99));
    r.open(0, 63, GO);
    expect(hits(drain(r).direct)[0].msg.cells).toEqual([32, 33, 40, 41]);
    r.tick(GO + CPU_STYLES.easy.pace - 1);
    expect(r.board(1)!.cells[32]).toBe("r");
    r.tick(GO + CPU_STYLES.easy.pace);
    expect(r.board(1)!.cells[32]).toBe("2");
    expect(drain(r).ops).toEqual([{ k: "p", s: 1, cl: 13, fl: 0, m: 0 }]);
  });

  it("slip onto a mine beside an open cell, and wait out the freeze", () => {
    // An rng of 0: every move slips, and every pace is the shortest.
    const r = round(art(STRIPES), [null, "easy"], () => 0);
    const pace = CPU_STYLES.easy.pace - CPU_STYLES.easy.jitter;
    r.tick(GO + pace - 1);
    expect(drain(r).ops).toEqual([]);
    r.tick(GO + pace);
    const fz = drain(r).ops;
    expect(fz).toEqual([{ k: "fz", s: 1, until: GO + pace + 3000, hits: 1 }]);
    expect(r.board(1)!.cells).toContain("x");
    r.tick(GO + pace + 3000 + pace - 1);
    expect(drain(r).ops).toEqual([]);
    r.tick(GO + pace + 3000 + pace);
    expect(drain(r).ops).toEqual([{ k: "fz", s: 1, until: GO + 2 * pace + 3000 + 5000, hits: 2 }]);
    // CPUs never get a "d": nobody is waiting for one.
    expect(r.direct).toEqual([]);
  });
});

/** Run a CPU-only round on a field to its end with a fake clock. Returns every op, in order. */
function playOut(r: Round, from = GO - 500): { ops: Op[]; direct: Round["direct"]; end: number } {
  const ops: Op[] = [];
  const direct: Round["direct"] = [];
  let now = from;
  while (!r.over && now <= CAP + TICK_MS) {
    r.tick(now);
    const q = drain(r);
    ops.push(...q.ops);
    direct.push(...q.direct);
    if (!r.over) expect(r.snapshot([]).reveal).toBeNull();
    now += TICK_MS;
  }
  return { ops, direct, end: now };
}

const SHAPES: Record<Exclude<Op["k"], "over">, string[]> = {
  p: ["cl", "fl", "k", "m", "s"],
  fz: ["hits", "k", "s", "until"],
  atk: ["from", "k", "kind", "n", "to"],
  fin: ["at", "k", "place", "s"],
  end: ["at", "k"],
  out: ["k", "s"],
};

describe("a CPU-only round", () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    it(`on seed ${seed} runs to the end, with no cell positions before it`, () => {
      const field = randomField(9, 12, 17, seed);
      const r = round(field, ["easy", "normal", "hard", "hard"], mulberry32(seed * 7919));
      const { ops, direct } = playOut(r);
      expect(r.over).toBe(true);
      // Mines are secret: every op before "over" is one of the shapes with counts only.
      const last = ops.at(-1)!;
      expect(last).toEqual({ k: "over", reveal: field.mines });
      expect(ops.filter((o) => o.k === "over")).toHaveLength(1);
      for (const op of ops.slice(0, -1)) {
        expect(op.k).not.toBe("over");
        expect(Object.keys(op).sort()).toEqual(SHAPES[op.k as keyof typeof SHAPES]);
      }
      // Anything with cells went only to the board it's about.
      for (const p of direct) expect(p.msg.t).toBe("hit");
      // Places 1..n among finishers, no gaps; everyone else is unplaced; the countdown or everyone finishing ended it.
      const res = r.results();
      const places = res
        .map((s) => s.place)
        .filter(Boolean)
        .sort((a, b) => a - b);
      expect(places).toEqual(places.map((_, i) => i + 1));
      for (const s of res) expect(s.place > 0).toBe(s.cleared === r.safe);
      expect(places.length).toBeGreaterThan(0);
      const fin = ops.filter((o) => o.k === "fin");
      expect(fin.map((o) => o.place)).toEqual(places);
      const end = ops.find((o) => o.k === "end") as Extract<Op, { k: "end" }>;
      expect(end.at).toBe(GO + Math.min(...res.filter((s) => s.place).map((s) => s.at)) + FINISH_MS);
      // The last progress op for each board matches how it ended.
      const snap = r.snapshot([]);
      for (const s of res) {
        const p = ops.filter((o): o is Extract<Op, { k: "p" }> => o.k === "p" && o.s === s.slot).at(-1);
        if (p) expect([p.cl, p.fl, p.m]).toEqual([s.cleared, snap.seats[s.slot]!.fl, snap.seats[s.slot]!.m]);
      }
    });
  }

  it("replays exactly on the same seed", () => {
    const field = randomField(11, 15, 26, 9);
    const a = playOut(round(field, ["easy", "normal", "hard"], mulberry32(42)));
    const b = playOut(round(field, ["easy", "normal", "hard"], mulberry32(42)));
    expect(a.ops).toEqual(b.ops);
    expect(a.direct).toEqual(b.direct);
  });
});
