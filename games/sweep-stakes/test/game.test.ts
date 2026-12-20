// The match on its own: a fake round stands in for round.ts, so each test says exactly how a
// round goes (who finishes, what it sends) and checks what the game makes of it.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BETWEEN_MS, BOARDS, COUNTDOWN_MS, ROUND_CAP_MS, SOLO_RIVALS, mineCount } from "../src/shared/constants";
import type { Field } from "../src/shared/grid";
import type { BoardMsg, Frame, GameState, Op, RoundSnap, ServerMsg } from "../src/shared/protocol";
import { scoreRound, type SeatResult } from "../src/shared/scoring";
import type { Private, RoundApi, RoundOptions } from "../src/worker/api";
import { Game, factory, newGameState } from "../src/worker/game";

/** A mine list nothing else would contain, to look for in the state. */
const SECRET_MINES = [3, 17, 29, 41, 53, 67, 71, 83, 97, 101];

/** A round that does what the test says, and records what the game asked of it. */
class FakeRound implements RoundApi {
  over = false;
  ops: Op[] = [];
  direct: Private[] = [];
  safe = 90;
  calls: unknown[][] = [];
  /** How each board stands; by default nobody has done anything. */
  res: SeatResult[];

  constructor(public o: RoundOptions) {
    this.res = o.slots.map(({ slot }) => ({ slot, cleared: 0, hits: 0, sent: 0, place: 0, at: 0, gone: false }));
  }
  open(slot: number, c: number, now: number) {
    this.calls.push(["open", slot, c, now]);
  }
  chord(slot: number, c: number, now: number) {
    this.calls.push(["chord", slot, c, now]);
  }
  flag(slot: number, c: number, on: boolean, now: number) {
    this.calls.push(["flag", slot, c, on, now]);
  }
  tick(now: number) {
    this.calls.push(["tick", now]);
  }
  leave(slot: number, now: number) {
    this.calls.push(["leave", slot, now]);
    this.res.find((r) => r.slot === slot)!.gone = true;
    this.ops.push({ k: "out", s: slot });
    if (this.res.every((r) => r.gone)) this.end();
  }
  snapshot(who: (string | null)[]): RoundSnap {
    const { w, h, mines } = this.o.field;
    return {
      round: this.o.round,
      w,
      h,
      mines: mines.length,
      safe: this.safe,
      full: 17,
      goAt: this.o.goAt,
      capAt: this.o.capAt,
      endAt: null,
      open: ".".repeat(w * h),
      who,
      seats: who.map(() => null),
      over: this.over,
      reveal: this.over ? mines : null,
    };
  }
  board(slot: number): BoardMsg | null {
    if (!this.o.slots.some((s) => s.slot === slot)) return null;
    return { t: "board", r: this.o.round, cells: ".".repeat(this.o.field.w * this.o.field.h), fogs: [] };
  }
  results(): SeatResult[] {
    return this.res.map((r) => ({ ...r }));
  }

  /** Test helpers: set how a seat ends, and end the round with the mines revealed. */
  set(slot: number, r: Partial<SeatResult>) {
    Object.assign(
      this.res.find((x) => x.slot === slot)!,
      r,
    );
  }
  end() {
    this.over = true;
    this.ops.push({ k: "over", reveal: this.o.field.mines });
  }
}

let rounds: FakeRound[] = [];
let fields: { w: number; h: number; mines: number; seed: number }[] = [];
const real = { ...factory };

beforeEach(() => {
  rounds = [];
  fields = [];
  let seed = 1;
  factory.seed = () => seed++;
  factory.field = (w, h, mines, seed): Field => {
    fields.push({ w, h, mines, seed });
    return { w, h, mines: SECRET_MINES, start: 0, order: [] };
  };
  factory.round = (o) => {
    const r = new FakeRound(o);
    rounds.push(r);
    return r;
  };
});

afterEach(() => {
  Object.assign(factory, real);
});

function setup() {
  let now = 1_000_000;
  const connected = new Set<string>();
  const state: GameState = newGameState("ABCDE", now);
  const io = { now: () => now, isConnected: (id: string) => connected.has(id) };
  let live: Game["live"] = null;
  const sent: ServerMsg[] = [];
  const direct: { pid: string; msg: ServerMsg }[] = [];
  let lastDirty = false;
  const act = <T>(fn: (g: Game) => T): T => {
    const g = new Game(state, io, live);
    const out = fn(g);
    live = g.live;
    sent.push(...g.outbox);
    direct.push(...g.direct);
    lastDirty = g.dirty;
    // Whatever happened, the mines never went into the state.
    expect(JSON.stringify(state)).not.toContain(JSON.stringify(SECRET_MINES));
    return out;
  };
  const join = (name: string) => {
    const p = act((g) => g.addHuman(name));
    connected.add(p.id);
    p.connected = true;
    return p.id;
  };
  return {
    state,
    act,
    join,
    sent,
    direct,
    connected,
    advance: (ms: number) => (now += ms),
    get now() {
      return now;
    },
    get live() {
      return live;
    },
    get dirty() {
      return lastDirty;
    },
    round: () => rounds.at(-1)!,
  };
}

const frames = (msgs: ServerMsg[]) => msgs.filter((m): m is Frame => m.t === "f");
const snaps = (msgs: ServerMsg[]) => msgs.filter((m): m is Extract<ServerMsg, { t: "snap" }> => m.t === "snap");

/** Two players, Ann the host, in round 1. */
function started() {
  const t = setup();
  const ann = t.join("Ann");
  const bob = t.join("Bob");
  t.act((g) => g.start(ann));
  // Not a spread: it would read the getters (now, live) once, here.
  return Object.assign(t, { ann, bob });
}

/** End the current round with these results by slot. */
function endRound(t: ReturnType<typeof setup>, by: Record<number, Partial<SeatResult>>) {
  const r = t.round();
  for (const [slot, res] of Object.entries(by)) r.set(Number(slot), res);
  r.end();
  t.act((g) => g.tick());
}

describe("starting", () => {
  it("gives every player a slot for the match and sends the round's snap", () => {
    const t = started();
    const s = t.state;
    expect(s.phase).toBe("playing");
    expect(s.round).toBe(1);
    expect(s.solo).toBe(false);
    expect(s.players.map((p) => p.slot)).toEqual([0, 1]);
    expect(s.players.filter((p) => p.cpu)).toHaveLength(0);

    const r = t.round();
    expect(r.o.round).toBe(1);
    expect(r.o.slots).toEqual([
      { slot: 0, cpu: null },
      { slot: 1, cpu: null },
    ]);
    expect(r.o.goAt).toBe(t.now + COUNTDOWN_MS);
    expect(r.o.capAt).toBe(r.o.goAt + ROUND_CAP_MS[0]);
    expect(r.o.aim).toBe("random");
    expect(fields[0]).toMatchObject({ ...BOARDS[0], mines: mineCount(1, "normal") });

    const [snap] = snaps(t.sent);
    expect(snap.snap.who.slice(0, 3)).toEqual([t.ann, t.bob, null]);
    expect(snap.snap.who).toHaveLength(8);
    expect(t.act((g) => g.snapshot())).toEqual(snap.snap);
  });

  it("adds three CPUs for one player on their own, and calls it solo", () => {
    const t = setup();
    const ann = t.join("Ann");
    t.act((g) => g.start(ann));
    const s = t.state;
    expect(s.solo).toBe(true);
    const cpus = s.players.filter((p) => p.cpu);
    expect(cpus.map((p) => p.cpu)).toEqual([...SOLO_RIVALS]);
    for (const c of cpus) expect(c.name).toMatch(/^CPU /);
    expect(new Set(s.players.map((p) => p.color)).size).toBe(4);
    expect(t.round().o.slots).toEqual([
      { slot: 0, cpu: null },
      { slot: 1, cpu: "easy" },
      { slot: 2, cpu: "normal" },
      { slot: 3, cpu: "hard" },
    ]);
  });

  it("uses the settings for the mines and the aim", () => {
    const t = setup();
    const ann = t.join("Ann");
    t.join("Bob");
    t.act((g) => g.updateSettings(ann, { mines: "heavy", aim: "leader" }));
    t.act((g) => g.start(ann));
    expect(fields[0].mines).toBe(mineCount(1, "heavy"));
    expect(t.round().o.aim).toBe("leader");
  });
});

describe("moves", () => {
  it("reach the round only for this round, on a real cell, from someone with a board", () => {
    const t = started();
    const r = t.round();
    t.act((g) => g.open(t.ann, 1, 5));
    t.act((g) => g.chord(t.bob, 1, 6));
    t.act((g) => g.flag(t.ann, 1, 7, true));
    expect(r.calls).toEqual([
      ["open", 0, 5, t.now],
      ["chord", 1, 6, t.now],
      ["flag", 0, 7, true, t.now],
    ]);

    const n = r.calls.length;
    t.act((g) => g.open(t.ann, 2, 5)); // wrong round
    t.act((g) => g.open(t.ann, "1", 5));
    t.act((g) => g.open(t.ann, 1, 1.5));
    t.act((g) => g.open(t.ann, 1, -1));
    t.act((g) => g.open(t.ann, 1, BOARDS[0].w * BOARDS[0].h));
    t.act((g) => g.open(t.ann, 1, "5"));
    t.act((g) => g.open("p99", 1, 5));
    expect(r.calls).toHaveLength(n);

    // A flag that is neither on nor off goes to the round, which refuses it and answers with the
    // board: that browser may be showing a flag that isn't there.
    t.act((g) => g.flag(t.ann, 1, 7, "yes"));
    expect(r.calls).toHaveLength(n + 1);
  });

  it("makes one frame of the ops, and sends each board's news to its own player only", () => {
    const t = started();
    const r = t.round();
    const before = t.sent.length;
    r.open = (slot, c) => {
      r.ops.push({ k: "p", s: slot, cl: 20, fl: 0, m: 3 }, { k: "fz", s: 1, until: 5, hits: 1 });
      r.direct.push({ slot, msg: { t: "d", r: 1, a: c, o: [c, 1], x: [] } });
      r.direct.push({ slot: 1, msg: { t: "hit", r: 1, kind: "cave", from: 0, cells: [1, 2] } });
    };
    t.act((g) => g.open(t.ann, 1, 9));
    const out = t.sent.slice(before);
    expect(out).toEqual([
      {
        t: "f",
        r: 1,
        o: [
          { k: "p", s: 0, cl: 20, fl: 0, m: 3 },
          { k: "fz", s: 1, until: 5, hits: 1 },
        ],
      },
    ]);
    expect(r.ops).toEqual([]);
    expect(t.direct).toEqual([
      { pid: t.ann, msg: { t: "d", r: 1, a: 9, o: [9, 1], x: [] } },
      { pid: t.bob, msg: { t: "hit", r: 1, kind: "cave", from: 0, cells: [1, 2] } },
    ]);
    expect(r.direct).toEqual([]);

    // Nothing new: no frame at all.
    const n = t.sent.length;
    t.act((g) => g.tick());
    expect(t.sent).toHaveLength(n);
  });

  it("are ignored between rounds and after the match", () => {
    const t = started();
    endRound(t, {});
    const r = t.round();
    const n = r.calls.length;
    t.act((g) => g.open(t.ann, 1, 5));
    expect(r.calls).toHaveLength(n);
  });
});

describe("a round ending", () => {
  it("scores the standings, adds the points to the totals, and waits for the next round", () => {
    const t = started();
    const r = t.round();
    const goAt = r.o.goAt;
    t.advance(COUNTDOWN_MS + 40_000);
    const res = {
      0: { cleared: 60, hits: 2, sent: 1 },
      1: { cleared: 90, place: 1, at: 37_250, sent: 3 },
    };
    endRound(t, res);
    expect(goAt).toBeGreaterThan(0);

    const s = t.state;
    expect(t.live).toBeNull();
    expect(s.phase).toBe("playing");
    expect(s.nextAt).toBe(t.now + BETWEEN_MS);
    expect(s.results).toHaveLength(1);
    const scores = scoreRound(r.results(), r.safe);
    const bob = scores.find((x) => x.slot === 1)!;
    const ann = scores.find((x) => x.slot === 0)!;
    expect(s.results[0]).toEqual({
      round: 1,
      standings: [
        {
          id: t.bob,
          name: "Bob",
          color: s.players[1].color,
          cpu: false,
          place: 1,
          finished: true,
          secs: 37.3,
          cleared: 90,
          safe: 90,
          hits: 0,
          sent: 3,
          points: bob.points,
          total: bob.points,
        },
        {
          id: t.ann,
          name: "Ann",
          color: s.players[0].color,
          cpu: false,
          place: 2,
          finished: false,
          secs: null,
          cleared: 60,
          safe: 90,
          hits: 2,
          sent: 1,
          points: ann.points,
          total: ann.points,
        },
      ],
    });
    expect(s.players.map((p) => [p.score, p.rounds])).toEqual([
      [ann.points, [ann.points]],
      [bob.points, [bob.points]],
    ]);
    expect(t.state.players.map((p) => p.slot)).toEqual([0, 1]);
  });

  it("queues the over frame before the state goes out", () => {
    const t = started();
    const n = t.sent.length;
    endRound(t, {});
    expect(t.sent.slice(n)).toEqual([{ t: "f", r: 1, o: [{ k: "over", reveal: SECRET_MINES }] }]);
    expect(t.dirty).toBe(true);
  });

  it("starts the next round, on the next board, when the gap is over", () => {
    const t = started();
    endRound(t, { 0: { cleared: 10 } });
    const nextAt = t.state.nextAt!;
    t.advance(BETWEEN_MS - 100);
    t.act((g) => g.tick());
    expect(rounds).toHaveLength(1);
    t.advance(100);
    const n = t.sent.length;
    t.act((g) => g.tick());
    expect(rounds).toHaveLength(2);
    expect(t.state.round).toBe(2);
    expect(t.state.nextAt).toBeNull();
    expect(t.round().o.goAt).toBe(nextAt + COUNTDOWN_MS);
    expect(t.round().o.capAt).toBe(nextAt + COUNTDOWN_MS + ROUND_CAP_MS[1]);
    expect(fields[1]).toMatchObject({ ...BOARDS[1], mines: mineCount(2, "normal") });
    expect(fields[1].seed).not.toBe(fields[0].seed);
    expect(snaps(t.sent.slice(n))).toHaveLength(1);
    // The new round got its first tick too.
    expect(t.round().calls).toEqual([["tick", t.now]]);
  });

  it("ends the match after round 3: the highest total wins", () => {
    const t = started();
    for (let i = 0; i < 3; i++) {
      if (i) {
        t.advance(BETWEEN_MS);
        t.act((g) => g.tick());
      }
      endRound(t, { 0: { cleared: 50 + i }, 1: { cleared: 40 } });
    }
    const s = t.state;
    expect(s.phase).toBe("results");
    expect(s.results.map((r) => r.round)).toEqual([1, 2, 3]);
    expect(s.winnerId).toBe(t.ann);
    expect(s.nextAt).toBeNull();
    expect(s.players.map((p) => p.wins)).toEqual([1, 0]);
    expect(s.players.map((p) => p.slot)).toEqual([-1, -1]);
    expect(s.players[0].rounds).toHaveLength(3);
    expect(s.players[0].score).toBe(s.players[0].rounds.reduce((a, b) => a + b));
    // The loop has nothing to do now.
    t.act((g) => g.tick());
    expect(rounds).toHaveLength(3);
  });

  it("calls a tie at the top a tie", () => {
    const t = started();
    for (let i = 0; i < 3; i++) {
      if (i) {
        t.advance(BETWEEN_MS);
        t.act((g) => g.tick());
      }
      endRound(t, { 0: { cleared: 45 }, 1: { cleared: 45 } });
    }
    expect(t.state.phase).toBe("results");
    expect(t.state.winnerId).toBeNull();
    expect(t.state.players.map((p) => p.wins)).toEqual([0, 0]);
  });
});

describe("players coming and going", () => {
  it("tells the round when someone leaves mid-round, and carries on without them", () => {
    const t = started();
    const carl = t.join("Carl");
    expect(t.state.players.find((p) => p.id === carl)!.spectator).toBe(true);
    const r = t.round();
    t.act((g) => g.leave(t.bob));
    expect(r.calls).toContainEqual(["leave", 1, t.now]);
    expect(frames(t.sent).at(-1)!.o).toEqual([{ k: "out", s: 1 }]);
    expect(t.state.phase).toBe("playing");
    endRound(t, { 0: { cleared: 30 } });
    expect(t.state.results[0].standings.map((x) => x.id)).toEqual([t.ann]);
    expect(t.act((g) => g.snapshot())).toBeNull();
  });

  it("goes back to the lobby when everyone leaves", () => {
    const t = started();
    t.act((g) => g.leave(t.bob));
    t.act((g) => g.leave(t.ann));
    expect(t.state.phase).toBe("lobby");
    expect(t.state.players).toHaveLength(0);
    expect(t.live).toBeNull();
    expect(t.state.round).toBe(0);
    t.act((g) => g.tick());
    expect(rounds).toHaveLength(1);
  });

  it("calls the match off when only CPUs are left, and drops a solo match's CPUs", () => {
    const t = setup();
    const ann = t.join("Ann");
    t.act((g) => g.start(ann));
    t.act((g) => g.leave(ann));
    expect(t.state.phase).toBe("lobby");
    expect(t.state.players).toHaveLength(0);
    expect(t.live).toBeNull();
  });

  it("plays again from the results with the same players, scores reset", () => {
    const t = started();
    for (let i = 0; i < 3; i++) {
      if (i) {
        t.advance(BETWEEN_MS);
        t.act((g) => g.tick());
      }
      endRound(t, { 0: { cleared: 50 }, 1: { cleared: 40 } });
    }
    t.act((g) => g.start(t.ann));
    const s = t.state;
    expect(s.phase).toBe("playing");
    expect(s.round).toBe(1);
    expect(s.results).toEqual([]);
    expect(s.winnerId).toBeNull();
    expect(s.players.map((p) => [p.slot, p.score, p.rounds, p.wins])).toEqual([
      [0, 0, [], 1],
      [1, 0, [], 0],
    ]);
  });

  it("plays a solo match again with the same rivals, and leaves them out of the lobby", () => {
    const t = setup();
    const ann = t.join("Ann");
    t.act((g) => g.start(ann));
    for (let i = 0; i < 3; i++) {
      if (i) {
        t.advance(BETWEEN_MS);
        t.act((g) => g.tick());
      }
      endRound(t, {});
    }
    t.act((g) => g.start(ann));
    expect(t.state.solo).toBe(true);
    expect(t.state.players).toHaveLength(4);
    for (let i = 0; i < 3; i++) {
      if (i) {
        t.advance(BETWEEN_MS);
        t.act((g) => g.tick());
      }
      endRound(t, {});
    }
    t.act((g) => g.backToLobby(ann));
    expect(t.state.players.map((p) => p.id)).toEqual([ann]);
    expect(t.state.solo).toBe(false);
  });

  it("resets the match on the way back to the lobby", () => {
    const t = started();
    for (let i = 0; i < 3; i++) {
      if (i) {
        t.advance(BETWEEN_MS);
        t.act((g) => g.tick());
      }
      endRound(t, { 0: { cleared: 50 } });
    }
    t.act((g) => g.addCpu(t.ann, "hard"));
    t.act((g) => g.backToLobby(t.ann));
    const s = t.state;
    expect(s.phase).toBe("lobby");
    expect(s.round).toBe(0);
    expect(s.results).toEqual([]);
    expect(s.winnerId).toBeNull();
    expect(s.nextAt).toBeNull();
    // CPUs the host added stay.
    expect(s.players.filter((p) => p.cpu)).toHaveLength(1);
  });
});

describe("a restart", () => {
  it("starts a lost round over on a new field, and the scores so far stand", () => {
    const t = started();
    endRound(t, { 0: { cleared: 70 }, 1: { cleared: 20 } });
    t.advance(BETWEEN_MS);
    t.act((g) => g.tick());
    const scores = t.state.players.map((p) => p.score);
    // The object restarts: the round in memory is gone.
    const g = new Game(t.state, { now: () => t.now, isConnected: () => true }, null);
    g.recover();
    expect(g.logs.map((l) => l.text)).toEqual(["The server restarted, so round 2 starts over"]);
    expect(rounds).toHaveLength(3);
    expect(fields[2].seed).not.toBe(fields[1].seed);
    expect(g.live!.round).toBe(rounds[2]);
    expect(g.outbox.map((m) => m.t)).toEqual(["snap"]);
    expect(t.state.round).toBe(2);
    expect(t.state.players.map((p) => p.score)).toEqual(scores);
  });

  it("is also caught by the tick, and not mistaken for the gap between rounds", () => {
    const t = started();
    endRound(t, {});
    const g = new Game(t.state, { now: () => t.now, isConnected: () => true }, null);
    g.recover();
    g.tick();
    expect(rounds).toHaveLength(1); // between rounds: nothing was lost

    t.advance(BETWEEN_MS);
    t.act((g) => g.tick());
    const lost = new Game(t.state, { now: () => t.now, isConnected: () => true }, null);
    lost.tick();
    expect(rounds).toHaveLength(3);
    expect(lost.logs.map((l) => l.text)).toContain("The server restarted, so round 2 starts over");
  });
});

describe("the mines", () => {
  it("stay out of the state all through a match (checked after every action)", () => {
    const t = started();
    t.act((g) => g.open(t.ann, 1, 5));
    endRound(t, { 0: { cleared: 10 } });
    // Revealed in the over frame, as they should be, and still not in the state.
    expect(JSON.stringify(t.state)).not.toContain(JSON.stringify(SECRET_MINES));
    expect(t.act((g) => g.boardFor(t.ann))).toBeNull();
  });

  it("go to a player's own board only through boardFor", () => {
    const t = started();
    expect(t.act((g) => g.boardFor(t.ann))).toMatchObject({ t: "board", r: 1 });
    expect(t.act((g) => g.boardFor("p99"))).toBeNull();
  });
});
