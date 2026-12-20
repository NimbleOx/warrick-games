// The room around the game: the kit's Room and this game's GameRoom, with the real Round and
// field generator, run with fake sockets and storage the way browsers use them. The fields come
// from pinned seeds, but nothing here assumes what a CPU does: only what holds on any field.
import { internals, openRoom, type FakeSocket, type Json, type TestRoom } from "@warrick/kit/testing/room";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COUNTDOWN_MS, ROUND_CAP_MS, TICK_MS } from "../src/shared/constants";
import { mineMask, numbers, opening, type Field } from "../src/shared/grid";
import type { GameState, RoundSnap } from "../src/shared/protocol";
import { factory, type Live } from "../src/worker/game";
import { GameRoom } from "../src/worker/room";

const real = { ...factory };
/** The fields the room made, newest last: what only the server may know. */
let fields: Field[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
  fields = [];
  let seed = 4242;
  factory.seed = () => seed++;
  factory.field = (w, h, mines, s) => {
    const f = real.field(w, h, mines, s);
    fields.push(f);
    return f;
  };
});

afterEach(() => {
  Object.assign(factory, real);
  vi.useRealTimers();
});

async function open(r?: TestRoom<GameRoom>) {
  const room = r ?? (await openRoom(GameRoom));
  const s = () => internals<GameState, Live>(room.room).state!;
  return { ...room, s, live: () => internals<GameState, Live>(room.room).live };
}

/** The round as the newest message that carries one has it. */
function lastSnap(ws: FakeSocket): RoundSnap {
  const m = ws.received.filter((x) => (x.t === "snap" || x.t === "welcome") && x.snap).at(-1) as { snap: RoundSnap };
  return m.snap;
}

/** What a field says about each cell: mine or number. */
function truth(f: Field) {
  const mask = mineMask(f.w, f.h, f.mines);
  return { mask, nums: numbers(f.w, f.h, mask), start: new Set(opening(f)) };
}

/** Every cell position a message gives away, by kind: cells it says are safe, and cells it says are mines. */
function positions(msg: Json): { safe: number[]; mines: number[] } {
  switch (msg.t) {
    case "d":
      return { safe: (msg.o as number[]).filter((_, i) => i % 2 === 0), mines: msg.x as number[] };
    case "board": {
      const cells = msg.cells as string;
      const safe: number[] = [];
      const mines: number[] = [];
      for (let c = 0; c < cells.length; c++) {
        if (/[0-8r]/.test(cells[c])) safe.push(c);
        else if (cells[c] === "x") mines.push(c);
      }
      return { safe, mines };
    }
    case "hit":
      return { safe: msg.kind === "cave" ? ((msg.cells as number[]) ?? []) : [], mines: [] };
    default:
      return { safe: [], mines: [] };
  }
}

/** Two players in a started match, past the countdown. */
async function twoPlaying() {
  const r = await open();
  const ann = await r.connect("Ann");
  const bob = await r.connect("Bob");
  await r.say(ann, { t: "start" });
  await vi.advanceTimersByTimeAsync(COUNTDOWN_MS);
  return { r, ann, bob };
}

/** A safe covered cell next to the opening (the kind a player opens first), and its number. */
function safeCell(f: Field, skip: Set<number> = new Set()): number {
  const { mask, start } = truth(f);
  for (const c of f.order) if (!mask[c] && !start.has(c) && !skip.has(c)) return c;
  throw new Error("no safe cell left");
}

describe("a two-player round", () => {
  it("sends both players the same opening, and no mines", async () => {
    const { r, ann, bob } = await twoPlaying();
    const a = lastSnap(ann);
    const b = lastSnap(bob);
    expect(r.s().phase).toBe("playing");
    expect(a.open).toBe(b.open);
    expect(a.reveal).toBeNull();
    expect(b.reveal).toBeNull();
    expect(a.who.slice(0, 2)).toEqual([ann.you, bob.you]);
    const f = fields.at(-1)!;
    const { start } = truth(f);
    // The opening is exactly the cells that show.
    for (let c = 0; c < a.open.length; c++) expect(a.open[c] !== ".").toBe(start.has(c));
  });

  it("answers an open with one delta to its player, and only progress to everyone else", async () => {
    const { r, ann, bob } = await twoPlaying();
    const f = fields.at(-1)!;
    const c = safeCell(f);
    const a0 = ann.received.length;
    const b0 = bob.received.length;
    await r.say(ann, { t: "open", r: 1, c });
    const toAnn = ann.received.slice(a0);
    const toBob = bob.received.slice(b0);
    expect(toAnn.filter((m) => m.t === "d")).toHaveLength(1);
    expect(toAnn.find((m) => m.t === "d")).toMatchObject({ t: "d", r: 1, a: c, x: [] });
    expect(toBob.filter((m) => m.t === "d" || m.t === "board" || m.t === "hit")).toHaveLength(0);
    const ops = toBob.filter((m) => m.t === "f").flatMap((m) => m.o as Json[]);
    expect(ops.some((o) => o.k === "p" && o.s === 0)).toBe(true);
    // The same frame went to Ann.
    expect(toAnn.filter((m) => m.t === "f")).toEqual(toBob.filter((m) => m.t === "f"));
  });

  it("never lets a player see another board's cells, or anyone see the mines, before the round ends", async () => {
    const { r, ann, bob } = await twoPlaying();
    const f = fields.at(-1)!;
    const round = r.live()!.round;
    const { mask, nums } = truth(f);
    // Both dig down the field's own order, Ann a little ahead, with a few misclicks on mines.
    const opened = new Set<number>();
    let k = 0;
    for (const c of f.order) {
      if (round.over) break;
      await r.say(k % 3 === 0 ? bob : ann, { t: "open", r: 1, c });
      if (k % 11 === 5) await r.say(bob, { t: "open", r: 1, c: f.mines[k % f.mines.length] });
      if (k % 7 === 0) await vi.advanceTimersByTimeAsync(TICK_MS);
      opened.add(c);
      k++;
      if (k > 40) break;
    }
    expect(r.s().phase).toBe("playing");
    expect(round.over).toBe(false);

    for (const [ws, other] of [
      [ann, bob],
      [bob, ann],
    ] as const) {
      // Everything this socket was sent that says where something is came to it as its own.
      const own = new Set<number>();
      for (const m of ws.received) {
        const { safe, mines } = positions(m);
        for (const c of safe) {
          expect(mask[c]).toBe(0);
          own.add(c);
        }
        for (const c of mines) expect(mask[c]).toBe(1);
        if (m.t === "d") {
          // Numbers are the field's own numbers.
          const o = m.o as number[];
          for (let i = 0; i < o.length; i += 2) expect(o[i + 1]).toBe(nums[o[i]]);
        }
      }
      // And it matches the board the server keeps for this player, not the other's.
      const slot = lastSnap(ws).who.indexOf(ws.you);
      const mine = round.board(slot)!.cells;
      const theirs = round.board(lastSnap(other).who.indexOf(other.you))!.cells;
      for (const c of own) expect(/[0-8r]/.test(mine[c]) || lastSnap(ws).open[c] !== ".").toBe(true);
      expect(mine).not.toBe(theirs);
      // Broadcasts carry no positions, and nothing reveals the mines.
      for (const m of ws.received) {
        if (m.t === "snap" || m.t === "welcome") expect((m.snap as RoundSnap | null)?.reveal ?? null).toBeNull();
        if (m.t === "f") for (const o of m.o as Json[]) expect(o.k).not.toBe("over");
        if (m.t === "state" || m.t === "welcome") {
          const text = JSON.stringify(m.state);
          expect(text).not.toContain(JSON.stringify(f.mines));
          expect(text).not.toContain(JSON.stringify(f.order));
        }
        if (m.t === "f" || m.t === "state" || m.t === "log" || m.t === "snap" || m.t === "welcome") {
          expect(JSON.stringify(m)).not.toContain(JSON.stringify(f.mines));
        }
      }
    }
    // Storage holds no field either.
    expect(JSON.stringify([...r.storage.data.values()])).not.toContain(JSON.stringify(f.mines));
  });

  it("puts a player back on their own board after a reconnect", async () => {
    const { r, ann } = await twoPlaying();
    const f = fields.at(-1)!;
    const c = safeCell(f);
    await r.say(ann, { t: "open", r: 1, c });
    const d = ann.last("d") as { o: number[] };
    await r.drop(ann);
    const back = await r.connect("Ann");
    expect(back.you).toBe(ann.you);
    const types = back.received.map((m) => m.t);
    expect(types[0]).toBe("welcome");
    const welcome = back.received[0] as { snap: RoundSnap };
    expect(welcome.snap.reveal).toBeNull();
    expect(welcome.snap.round).toBe(1);
    expect(types.filter((t) => t === "snap")).toHaveLength(0);
    expect(types.filter((t) => t === "board")).toHaveLength(1);
    expect(types.indexOf("board")).toBeGreaterThan(0);
    const board = back.last("board") as { r: number; cells: string };
    expect(board.r).toBe(1);
    for (let i = 0; i < d.o.length; i += 2) expect(board.cells[d.o[i]]).toBe(String(d.o[i + 1]));
  });

  it("starts a round lost to a restart over, and the scores so far stand", async () => {
    const { r, ann } = await twoPlaying();
    await r.say(ann, { t: "open", r: 1, c: safeCell(fields.at(-1)!) });
    const after = await open(await r.restart());
    expect(after.live()).toBeNull();
    const before = fields.length;
    const back = await after.connect("Ann");
    expect(back.you).toBe(ann.you);
    expect(after.s().phase).toBe("playing");
    expect(after.s().round).toBe(1);
    expect(after.live()).not.toBeNull();
    expect(fields.length).toBe(before + 1);
    const log = back.received.find((m) => m.t === "log") as { entries: { text: string }[] } | undefined;
    const welcome = back.received[0] as { snap: RoundSnap; log: { text: string }[] };
    const texts = [...welcome.log, ...(log?.entries ?? [])].map((e) => e.text);
    expect(texts).toContain("The server restarted, so round 1 starts over");
    // A fresh board: the welcome's opening, nothing of hers dug yet.
    expect(welcome.snap.open).toBe(lastSnap(back).open);
    const board = back.last("board") as { cells: string };
    expect(board.cells).toBe(welcome.snap.open);
    expect(back.all("snap")).toHaveLength(0);
  });
});

describe("solo", () => {
  it("races three CPUs, and the standings arrive when the round ends", async () => {
    const r = await open();
    const ann = await r.connect("Ann");
    await r.say(ann, { t: "start" });
    expect(r.s().solo).toBe(true);
    expect(r.s().players.filter((p) => p.cpu)).toHaveLength(3);
    const snap = lastSnap(ann);
    expect(snap.who.filter(Boolean)).toHaveLength(4);

    // Ann does nothing; the CPUs dig until the round ends, however they get on.
    const limit = COUNTDOWN_MS + ROUND_CAP_MS[0] + 2000;
    let waited = 0;
    while (r.s().results.length === 0 && waited < limit) {
      await vi.advanceTimersByTimeAsync(TICK_MS);
      waited += TICK_MS;
    }
    const s = r.s();
    expect(s.results).toHaveLength(1);
    expect(s.phase).toBe("playing");
    expect(s.nextAt).not.toBeNull();
    expect(r.live()).toBeNull();
    const st = s.results[0].standings;
    expect(st).toHaveLength(4);
    expect(st.map((x) => x.place)).toEqual([1, 2, 3, 4]);
    const annSt = st.find((x) => x.id === ann.you)!;
    expect(annSt.finished).toBe(false);
    for (const x of st) {
      expect(x.total).toBe(x.points);
      expect(x.cleared).toBeLessThanOrEqual(x.safe);
    }

    // The over frame came before the state with the standings, and it named the mines.
    const iOver = ann.received.findIndex((m) => m.t === "f" && (m.o as Json[]).some((o) => o.k === "over"));
    const iState = ann.received.findIndex((m) => m.t === "state" && (m.state as GameState).results.length === 1);
    expect(iOver).toBeGreaterThan(-1);
    expect(iOver).toBeLessThan(iState);
    const over = (ann.received[iOver].o as Json[]).find((o) => o.k === "over")!;
    expect(over.reveal).toEqual(fields[0].mines);

    // And the next round starts by itself.
    await vi.advanceTimersByTimeAsync(s.nextAt! - Date.now() + TICK_MS);
    expect(r.s().round).toBe(2);
    expect(lastSnap(ann).round).toBe(2);
  });
});
