// The Game class driven directly, the way the room drives it: a fresh Game per action, `live`
// carried between them. Dice are pinned: fresh entropy is switched off (see dice.ts), and each
// throw's dice come from a generator state found for them.
import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  AWAY_MS,
  BANK_PAUSE_MS,
  BUST_PAUSE_MS,
  CPU_READY_MS,
  CPU_SHOW_MS,
  CPU_THINK_MAX_MS,
  CPU_THINK_MIN_MS,
  ROLL_MS,
} from "../src/shared/constants";
import type { Live } from "../src/shared/protocol";
import { pickError } from "../src/shared/rules";
import { entropy, throwDice } from "../src/worker/dice";
import { Game, newGameState } from "../src/worker/game";

const realDraw = entropy.draw;
beforeEach(() => {
  entropy.draw = () => 0;
});
afterEach(() => {
  entropy.draw = realDraw;
});

/** A generator state whose next throw is exactly `dice`. */
function seedFor(dice: number[]): number {
  for (let seed = 1; seed < 5_000_000; seed++) {
    if (throwDice(seed, dice.length).dice.join() === dice.join()) return seed;
  }
  throw new Error(`no seed throws ${dice}`);
}

function setup() {
  let now = 1_000_000;
  const connected = new Set<string>();
  const s = newGameState("ABCDE", now);
  const io = { now: () => now, isConnected: (id: string) => connected.has(id) };
  let live: Live | null = null;
  const run = <T>(fn: (g: Game) => T): { result: T; game: Game } => {
    const game = new Game(s, io, live);
    const result = fn(game);
    live = game.live;
    return { result, game };
  };
  const t = {
    s,
    connected,
    get live() {
      return live;
    },
    set live(l: Live | null) {
      live = l;
    },
    do: <T>(fn: (g: Game) => T) => run(fn).result,
    game: (fn: (g: Game) => void) => run(fn).game,
    advance(ms: number) {
      now += ms;
    },
    now: () => now,
    /** Fire the pending timer. */
    fire() {
      now = Math.max(now, s.timer!.at);
      return run((g) => g.onTimer()).game;
    },
    human(name: string) {
      const p = t.do((g) => g.addHuman(name));
      connected.add(p.id);
      return p;
    },
    p: (id: string) => s.players.find((p) => p.id === id)!,
    /** The next throw comes up `dice`. */
    nextRoll(dice: number[]) {
      live = { rng: seedFor(dice), plan: live?.plan ?? null };
    },
    /** Start turn `n` for `id`, as the game does between turns. */
    begin(id: string, n = (s.turn?.n ?? 0) + 1) {
      t.do((g) => (g as unknown as { beginTurn(id: string, n: number): void }).beginTurn(id, n));
    },
    /** `id` throws, and the dice come up `dice`. */
    throw(id: string, dice: number[]) {
      t.nextRoll(dice);
      t.do((g) => g.roll(id, []));
    },
    events: (game: Game) => game.logs.map((l) => l.text),
  };
  return t;
}

/** Humans with these names, seated in this order, the first to play; no time limit unless set. */
function table(names: string[], settings: Record<string, unknown> = {}) {
  const t = setup();
  const ps = names.map((n) => t.human(n));
  t.do((g) => g.updateSettings(ps[0].id, { turnSeconds: 0, ...settings }));
  t.do((g) => g.start(ps[0].id));
  t.s.order = ps.map((p) => p.id);
  t.begin(ps[0].id, 1);
  return { t, ps };
}

describe("a turn", () => {
  it("throws, shows the pick, sets dice aside, rolls on and banks, with the points at risk at each step", () => {
    const { t, ps } = table(["Ann", "Bob"]);
    const [a, b] = ps;
    expect(t.s.turn).toMatchObject({ id: a.id, n: 1, stage: "ready", roll: [], rollN: 0, points: 0 });

    t.throw(a.id, [1, 5, 2, 3, 3, 6]);
    expect(t.s.turn).toMatchObject({ stage: "rolled", roll: [1, 5, 2, 3, 3, 6], rollN: 1, rollAt: t.now(), pick: [] });

    // Picking is a live preview: it sets nothing aside and puts nothing at risk.
    t.do((g) => g.pick(a.id, [1, 0]));
    expect(t.s.turn).toMatchObject({ pick: [0, 1], points: 0, kept: [] });
    // An unchanged pick changes nothing.
    expect(t.game((g) => g.pick(a.id, [0, 1])).dirty).toBe(false);

    t.nextRoll([5, 2, 3, 4]);
    t.do((g) => g.roll(a.id, [0, 1]));
    expect(t.s.turn).toMatchObject({ stage: "rolled", roll: [5, 2, 3, 4], rollN: 2, pick: [], points: 150 });
    expect(t.s.turn!.kept).toEqual([{ dice: [1, 5], points: 150 }]);

    const game = t.game((g) => g.bank(a.id, [0]));
    expect(t.s.turn).toMatchObject({ stage: "banked", roll: [2, 3, 4], pick: [], points: 200 });
    expect(t.s.turn!.kept).toEqual([
      { dice: [1, 5], points: 150 },
      { dice: [5], points: 50 },
    ]);
    expect(t.p(a.id)).toMatchObject({ score: 200, scoredAt: 1, best: 200, last: { kind: "bank", points: 200 } });
    expect(t.events(game)).toEqual(["💰 Ann banked 200 and has 200"]);
    expect(t.s.timer).toEqual({ kind: "pause", at: t.now() + BANK_PAUSE_MS });

    t.fire();
    expect(t.p(a.id).turns).toBe(1);
    expect(t.s.turn).toMatchObject({ id: b.id, n: 2, stage: "ready", points: 0, kept: [] });
  });

  it("refuses moves out of turn, out of order and illegal selections, saying why", () => {
    const { t, ps } = table(["Ann", "Bob"]);
    const [a, b] = ps;
    expect(() => t.do((g) => g.roll(b.id, []))).toThrow("It's not your turn");
    expect(() => t.do((g) => g.pick(a.id, [0]))).toThrow("Roll the dice first");
    expect(() => t.do((g) => g.bank(a.id, [0]))).toThrow("Roll the dice first");
    expect(() => t.do((g) => g.roll(a.id, [0]))).toThrow("Roll first, then choose dice to set aside");

    t.throw(a.id, [1, 5, 2, 3, 3, 6]);
    expect(() => t.do((g) => g.roll(a.id, []))).toThrow("Set aside at least one scoring die");
    expect(() => t.do((g) => g.roll(a.id, [0, 2]))).toThrow("Every die you set aside has to score");
    expect(() => t.do((g) => g.roll(a.id, [9]))).toThrow("Those aren't dice from this roll");
    expect(() => t.do((g) => g.bank(a.id, [3]))).toThrow("Every die you set aside has to score");
    expect(() => t.do((g) => g.pick(a.id, [0, 0]))).toThrow("Those aren't dice from this roll");
    expect(() => t.do((g) => g.pick(b.id, [0]))).toThrow("It's not your turn");
    // Any dice can be shown while choosing, even ones that couldn't be set aside.
    t.do((g) => g.pick(a.id, [2]));
    expect(t.s.turn!.pick).toEqual([2]);
    expect(t.s.turn!.rollN).toBe(1);

    t.do((g) => g.bank(a.id, [0]));
    expect(() => t.do((g) => g.roll(a.id, []))).toThrow("This turn is over");
  });

  it("refuses moves before the game and after it", () => {
    const t = setup();
    const a = t.human("Ann");
    t.human("Bob");
    expect(() => t.do((g) => g.roll(a.id, []))).toThrow("The game hasn't started");
  });

  it("loses the turn's points on a bust, and passes the turn after the pause", () => {
    const { t, ps } = table(["Ann", "Bob"]);
    const [a, b] = ps;
    t.throw(a.id, [1, 1, 2, 3, 4, 6]);
    t.nextRoll([2, 3, 4, 6]);
    const game = t.game((g) => g.roll(a.id, [0, 1]));
    expect(t.s.turn).toMatchObject({ stage: "bust", roll: [2, 3, 4, 6], rollN: 2, points: 200 });
    expect(t.p(a.id)).toMatchObject({ score: 0, busts: 1, last: { kind: "bust", points: 200 } });
    // The log says so only once the bust has been on show, so it can't give the dice away.
    expect(t.events(game)).toEqual([]);
    expect(t.s.timer).toEqual({ kind: "pause", at: t.now() + BUST_PAUSE_MS });
    expect(t.s.turnDeadline).toBeNull();

    // Early, the pause does nothing.
    t.advance(BUST_PAUSE_MS - 500);
    t.do((g) => g.onTimer());
    expect(t.s.turn!.id).toBe(a.id);
    expect(t.events(t.fire())).toEqual(["💥 Ann busted and lost 200"]);
    expect(t.s.turn).toMatchObject({ id: b.id, n: 2, stage: "ready" });
    expect(t.p(a.id).turns).toBe(1);

    // A bust on the first throw loses nothing but the turn.
    const first = t.game(() => {});
    t.nextRoll([2, 2, 3, 3, 4, 6]);
    const bust = t.game((g) => g.roll(b.id, []));
    expect(first.logs).toEqual([]);
    expect(bust.logs).toEqual([]);
    expect(t.p(b.id).last).toEqual({ kind: "bust", points: 0 });
    expect(t.events(t.fire())).toEqual(["💥 Bob busted"]);
  });

  it("gives all six dice back on a hot streak, and keeps the points", () => {
    const { t, ps } = table(["Ann", "Bob"]);
    const [a] = ps;
    t.throw(a.id, [1, 5, 2, 2, 3, 4]);
    t.nextRoll([1, 1, 1, 5]);
    t.do((g) => g.roll(a.id, [0, 1]));
    expect(t.s.turn!.points).toBe(150);
    t.nextRoll([1, 3, 4, 4, 6, 6]);
    const game = t.game((g) => g.roll(a.id, [0, 1, 2, 3]));
    expect(t.s.turn).toMatchObject({ stage: "rolled", roll: [1, 3, 4, 4, 6, 6], rollN: 3, points: 1200, streaks: 1, kept: [] });
    expect(t.p(a.id).streaks).toBe(1);
    expect(t.events(game)).toEqual(["🔥 Hot streak! All six of Ann's dice scored and come back, with 1,200 at risk"]);
    // Set aside the 1 and throw five: a straight's worth of faces isn't a straight with five dice.
    t.nextRoll([1, 2, 3, 4, 5]);
    t.do((g) => g.roll(a.id, [0]));
    expect(t.s.turn).toMatchObject({ points: 1300, streaks: 1, roll: [1, 2, 3, 4, 5] });
    t.do((g) => g.bank(a.id, [0, 4]));
    expect(t.s.turn!.kept).toEqual([
      { dice: [1], points: 100 },
      { dice: [1, 5], points: 150 },
    ]);
    expect(t.p(a.id)).toMatchObject({ score: 1450, best: 1450, streaks: 1 });
  });
});

describe("the opening minimum", () => {
  it("refuses a small bank until the player is on the board", () => {
    const { t, ps } = table(["Ann", "Bob"], { opening: 500 });
    const [a, b] = ps;
    t.throw(a.id, [1, 2, 3, 4, 6, 6]);
    expect(() => t.do((g) => g.bank(a.id, [0]))).toThrow("You need 500 in one turn to get on the board");
    expect(t.s.turn!.stage).toBe("rolled");
    // On the board, any bank will do.
    t.p(a.id).score = 600;
    t.do((g) => g.bank(a.id, [0]));
    expect(t.p(a.id).score).toBe(700);
    t.fire();
    expect(t.s.turn!.id).toBe(b.id);
  });

  it("makes the game roll on for a player it's banking for who isn't on the board", () => {
    const { t, ps } = table(["Ann", "Bob"], { opening: 500, turnSeconds: 15 });
    const [a] = ps;
    t.throw(a.id, [1, 2, 3, 4, 6, 6]);
    t.fire(); // the clock runs out: the pick goes on show
    expect(t.s.turn).toMatchObject({ auto: true, pick: [0] });
    expect(t.live!.plan).toEqual({ turn: 1, rollN: 1, then: "roll" });
    t.nextRoll([5, 5, 5, 2, 3]);
    t.fire();
    expect(t.s.turn).toMatchObject({ stage: "rolled", rollN: 2, points: 100, kept: [{ dice: [1], points: 100 }] });
    t.fire(); // shows three 5s: 600 is enough to bank
    expect(t.s.turn!.pick).toEqual([0, 1, 2]);
    expect(t.live!.plan!.then).toBe("bank");
    t.fire();
    expect(t.s.turn!.stage).toBe("banked");
    expect(t.p(a.id).score).toBe(600);
  });
});

describe("the final round", () => {
  /** Ann, Bob, Cat and Dan; Ann is about to reach the target with `bank`. */
  function nearTheEnd() {
    const { t, ps } = table(["Ann", "Bob", "Cat", "Dan"]);
    const [a, b, c, d] = ps;
    t.p(a.id).score = 4900;
    t.p(b.id).score = 4000;
    t.p(c.id).score = 4900;
    t.p(d.id).score = 1000;
    t.throw(a.id, [1, 2, 3, 4, 6, 6]);
    const game = t.game((g) => g.bank(a.id, [0]));
    return { t, a, b, c, d, game };
  }

  it("starts when the target is reached, and everyone else gets exactly one more turn, in seat order", () => {
    const { t, a, b, c, d, game } = nearTheEnd();
    expect(t.p(a.id).score).toBe(5000);
    expect(t.s.finalBy).toBe(a.id);
    expect(t.s.finalLeft).toEqual([b.id, c.id, d.id]);
    expect(t.events(game)).toEqual([
      "💰 Ann banked 100 and has 5,000",
      "🏁 Ann reached 5,000: final round! Everyone else gets one more turn.",
    ]);
    // Bob overtakes with four 1s.
    t.fire();
    expect(t.s.turn).toMatchObject({ id: b.id, n: 2 });
    t.throw(b.id, [1, 1, 1, 1, 2, 3]);
    t.do((g) => g.bank(b.id, [0, 1, 2, 3]));
    expect(t.p(b.id).score).toBe(6000);
    expect(t.s.finalBy).toBe(a.id);
    t.fire();
    // Cat busts; Dan banks a little.
    expect(t.s.turn).toMatchObject({ id: c.id, n: 3 });
    expect(t.s.finalLeft).toEqual([c.id, d.id]);
    t.throw(c.id, [2, 2, 3, 3, 4, 6]);
    t.fire();
    expect(t.s.turn).toMatchObject({ id: d.id, n: 4 });
    t.throw(d.id, [5, 2, 3, 4, 6, 6]);
    t.do((g) => g.bank(d.id, [0]));
    const end = t.fire();
    // Ann doesn't get another turn: the game is over.
    expect(t.s.phase).toBe("gameover");
    expect(t.s.timer).toBeNull();
    expect(t.s.winnerId).toBe(b.id);
    expect([a, b, c, d].map((p) => t.p(p.id).place)).toEqual([2, 1, 3, 4]);
    expect([a, b, c, d].map((p) => t.p(p.id).turns)).toEqual([1, 1, 1, 1]);
    expect(t.events(end)).toEqual(["🏆 Bob wins with 6,000!"]);
    // The last turn stays on show.
    expect(t.s.turn).toMatchObject({ id: d.id, stage: "banked" });
  });

  it("doesn't let an equal score beat the leader", () => {
    const { t, a, b, c, d } = nearTheEnd();
    t.fire();
    t.throw(b.id, [2, 2, 3, 3, 4, 6]); // Bob busts
    t.fire();
    t.throw(c.id, [1, 2, 3, 4, 6, 6]);
    t.do((g) => g.bank(c.id, [0])); // Cat ties on 5,000, a turn later
    t.fire();
    t.throw(d.id, [2, 2, 3, 3, 4, 6]);
    t.fire();
    expect(t.s.phase).toBe("gameover");
    expect(t.p(c.id).score).toBe(t.p(a.id).score);
    expect(t.s.winnerId).toBe(a.id);
    expect([a, b, c, d].map((p) => t.p(p.id).place)).toEqual([1, 3, 2, 4]);
  });
});

describe("leaving mid-game", () => {
  it("ends the leaver's turn at once, with the points lost, and skips their seat", () => {
    const { t, ps } = table(["Ann", "Bob", "Cat"]);
    const [a, b, c] = ps;
    t.p(a.id).score = 800;
    t.throw(a.id, [1, 1, 2, 3, 4, 6]);
    t.nextRoll([5, 2, 3, 4]);
    t.do((g) => g.roll(a.id, [0, 1]));
    t.do((g) => g.leave(a.id));
    expect(t.p(a.id)).toMatchObject({ out: true, connected: false, score: 800, busts: 0 });
    expect(t.s.turn).toMatchObject({ id: b.id, n: 2, stage: "ready" });
    t.throw(b.id, [2, 2, 3, 3, 4, 6]);
    t.fire();
    t.throw(c.id, [2, 2, 3, 3, 4, 6]);
    t.fire();
    expect(t.s.turn!.id).toBe(b.id);
  });

  it("in the final round, takes the leaver out of it; when the starter leaves, it carries on", () => {
    const { t, ps } = table(["Ann", "Bob", "Cat", "Dan"]);
    const [a, b, c, d] = ps;
    t.p(a.id).score = 4900;
    t.throw(a.id, [1, 2, 3, 4, 6, 6]);
    t.do((g) => g.bank(a.id, [0]));
    expect(t.s.finalLeft).toEqual([b.id, c.id, d.id]);
    t.do((g) => g.leave(c.id));
    t.do((g) => g.leave(a.id));
    expect(t.s.finalLeft).toEqual([b.id, d.id]);
    expect(t.s.phase).toBe("playing");
    // Ann's turn ended when she left, banked points and all.
    expect(t.s.turn).toMatchObject({ id: b.id, n: 2 });
    t.throw(b.id, [2, 2, 3, 3, 4, 6]);
    t.fire();
    expect(t.s.turn!.id).toBe(d.id);
    t.throw(d.id, [2, 2, 3, 3, 4, 6]);
    t.fire();
    expect(t.s.phase).toBe("gameover");
    // Those who stayed rank first; Ann's 5,000 still ranks her above Cat.
    expect(t.s.winnerId).toBe(b.id);
    expect([a, b, c, d].map((p) => t.p(p.id).place)).toEqual([3, 1, 4, 2]);
  });

  it("finishes when one seat is left", () => {
    const { t, ps } = table(["Ann", "Bob"]);
    const [a, b] = ps;
    t.p(a.id).score = 300;
    t.p(b.id).score = 900;
    t.do((g) => g.leave(b.id));
    expect(t.s.phase).toBe("gameover");
    expect(t.s.winnerId).toBe(a.id);
    expect(t.p(a.id).place).toBe(1);
    expect(t.p(b.id).place).toBe(2);
  });
});

describe("a CPU turn", () => {
  for (const level of ["easy", "normal", "hard"] as CpuLevel[]) {
    it(`goes ready, throw, show the pick, act, at the CPU's pace (${level})`, () => {
      const t = setup();
      const host = t.human("Host");
      t.do((g) => g.addCpu(host.id, level));
      t.do((g) => g.start(host.id));
      const cpu = t.s.players.find((p) => p.cpu)!;
      expect(cpu.name).toBe("CPU Ember");
      t.begin(cpu.id, 1);
      const t0 = t.now();
      expect(t.s.timer).toEqual({ kind: "cpu", at: t0 + CPU_READY_MS });
      expect(t.s.turnDeadline).toBeNull();
      // A human's moves can't touch it.
      expect(() => t.do((g) => g.roll(host.id, []))).toThrow("It's not your turn");

      t.nextRoll([1, 5, 2, 3, 3, 6]);
      t.fire();
      expect(t.s.turn).toMatchObject({ stage: "rolled", rollN: 1, roll: [1, 5, 2, 3, 3, 6], pick: [] });
      const wait = t.s.timer!.at - t.s.turn!.rollAt;
      expect(t.s.timer!.kind).toBe("cpu");
      expect(wait).toBeGreaterThanOrEqual(ROLL_MS + CPU_THINK_MIN_MS);
      expect(wait).toBeLessThanOrEqual(ROLL_MS + CPU_THINK_MAX_MS);

      t.fire();
      const pick = t.s.turn!.pick;
      expect(pickError(t.s.turn!.roll, pick)).toBeNull();
      expect(t.live!.plan).toMatchObject({ turn: 1, rollN: 1 });
      expect(t.s.timer).toEqual({ kind: "cpu", at: t.now() + CPU_SHOW_MS });
      expect(t.s.turn!.rollN).toBe(1);

      // Then it plays on, however it decides, until it banks or busts.
      for (let i = 0; i < 200 && t.s.turn!.id === cpu.id; i++) t.fire();
      expect(t.s.turn!.id).toBe(host.id);
      expect(t.p(cpu.id).turns).toBe(1);
      expect(t.p(cpu.id).last).not.toBeNull();
      expect(t.p(cpu.id).score % 50).toBe(0);
    });
  }

  it("decides again when its plan was lost to a restart", () => {
    const t = setup();
    const host = t.human("Host");
    t.do((g) => g.addCpu(host.id, "normal"));
    t.do((g) => g.start(host.id));
    const cpu = t.s.players.find((p) => p.cpu)!;
    t.begin(cpu.id, 1);
    t.nextRoll([1, 5, 2, 3, 3, 6]);
    t.fire();
    t.fire();
    expect(t.live!.plan).not.toBeNull();
    t.live = null;
    t.fire();
    // Still on show, freshly decided, and then carried out.
    expect(t.s.turn!.rollN).toBe(1);
    expect(t.live!.plan).toMatchObject({ turn: 1, rollN: 1 });
    t.fire();
    expect(t.s.turn!.rollN === 2 || t.s.turn!.stage === "banked").toBe(true);
  });
});

describe("the game banking for a player", () => {
  it("when the clock runs out at the start of a turn: it throws, shows a pick and banks", () => {
    const { t, ps } = table(["Ann", "Bob"], { turnSeconds: 15 });
    const [a, b] = ps;
    expect(t.s.timer).toEqual({ kind: "turn", at: t.now() + 15_000 });
    t.nextRoll([1, 5, 2, 3, 3, 6]);
    const game = t.fire();
    expect(t.events(game)).toEqual(["⏱ Ann ran out of time, so the game is banking for them"]);
    expect(t.s.turn).toMatchObject({ auto: true, stage: "rolled", rollN: 1 });
    expect(t.s.turnDeadline).toBeNull();
    expect(t.s.timer!.kind).toBe("cpu");
    expect(() => t.do((g) => g.bank(a.id, [0]))).toThrow("The game is finishing this turn for you");
    t.fire();
    expect(t.s.turn!.pick).toEqual([0, 1]);
    t.fire();
    expect(t.s.turn!.stage).toBe("banked");
    expect(t.p(a.id).score).toBe(150);
    t.fire();
    // Bob's turn is his own, and so is Ann's next one.
    expect(t.s.turn).toMatchObject({ id: b.id, auto: false });
  });

  it("restarts the clock after each throw", () => {
    const { t, ps } = table(["Ann", "Bob"], { turnSeconds: 15 });
    const [a] = ps;
    t.advance(10_000);
    t.throw(a.id, [1, 5, 2, 3, 3, 6]);
    expect(t.s.timer).toEqual({ kind: "turn", at: t.now() + 15_000 });
    // A pick doesn't.
    t.advance(5_000);
    t.do((g) => g.pick(a.id, [0]));
    expect(t.s.timer).toEqual({ kind: "turn", at: t.now() + 10_000 });
    t.fire();
    // Out of time mid-turn: its pick goes on show at once.
    expect(t.s.turn).toMatchObject({ auto: true, pick: [0, 1] });
    expect(t.s.timer).toEqual({ kind: "cpu", at: t.now() + CPU_SHOW_MS });
  });

  it("when the player whose turn it is is away", () => {
    const { t, ps } = table(["Ann", "Bob"]);
    const [a] = ps;
    t.throw(a.id, [1, 5, 2, 3, 3, 6]);
    expect(t.s.timer).toBeNull();
    t.connected.delete(a.id);
    t.do((g) => g.setConnected(a.id, false));
    expect(t.s.timer).toEqual({ kind: "turn", at: t.now() + AWAY_MS });
    const game = t.fire();
    expect(t.events(game)).toEqual(["Ann is away, so the game is banking for them"]);
    expect(t.s.turn).toMatchObject({ auto: true, pick: [0, 1] });
    // Back in time to see it, but it's the game's turn to finish now.
    t.connected.add(a.id);
    t.do((g) => g.setConnected(a.id, true));
    expect(t.s.timer!.kind).toBe("cpu");
    t.fire();
    expect(t.p(a.id).score).toBe(150);
  });

  it("when the player is away at the start of their turn", () => {
    const { t, ps } = table(["Ann", "Bob"]);
    const [a, b] = ps;
    t.connected.delete(b.id);
    t.do((g) => g.setConnected(b.id, false));
    t.throw(a.id, [2, 2, 3, 3, 4, 6]);
    t.fire();
    expect(t.s.turn).toMatchObject({ id: b.id, stage: "ready" });
    expect(t.s.timer).toEqual({ kind: "turn", at: t.now() + AWAY_MS });
    t.nextRoll([5, 2, 3, 4, 6, 6]);
    t.fire();
    expect(t.s.turn).toMatchObject({ auto: true, stage: "rolled", rollN: 1 });
    t.fire();
    t.fire();
    expect(t.p(b.id).score).toBe(50);
  });
});

describe("the dice generator", () => {
  it("is never in the state or a message", () => {
    const t = setup();
    const host = t.human("Host");
    t.do((g) => g.addCpu(host.id, "hard"));
    entropy.draw = realDraw;
    const start = t.game((g) => g.start(host.id));
    const seen: string[] = [JSON.stringify(t.s), JSON.stringify(start.outbox), JSON.stringify(start.direct)];
    for (let i = 0; i < 100 && t.s.phase === "playing" && t.s.timer; i++) {
      const g = t.fire();
      seen.push(JSON.stringify(t.s), JSON.stringify(g.outbox), JSON.stringify(g.direct));
      const rng = String(t.live!.rng);
      expect(seen.some((x) => x.includes(rng))).toBe(false);
    }
    expect(seen.some((x) => x.includes('"rng"') || x.includes('"plan"'))).toBe(false);
  });

  it("mixes fresh randomness into every throw", () => {
    const seed = 12345;
    entropy.draw = () => 0;
    const pinned = throwDice(seed, 6).dice;
    entropy.draw = () => 0x9e3779b9;
    expect(throwDice(seed, 6).dice).not.toEqual(pinned);
  });
});

describe("stale moves", () => {
  it("drops a move stamped with a throw that's no longer on the table, without an error", () => {
    const { t, ps } = table(["Ann", "Bob"]);
    const [a, b] = ps;
    // A roll at the start, sent twice (a retry, or a second tab): one throw.
    t.nextRoll([1, 5, 2, 3, 3, 6]);
    t.do((g) => g.roll(a.id, [], { n: 1, rollN: 0 }));
    const twice = t.game((g) => g.roll(a.id, [], { n: 1, rollN: 0 }));
    expect(twice.dirty).toBe(false);
    expect(t.s.turn).toMatchObject({ rollN: 1, roll: [1, 5, 2, 3, 3, 6] });

    // A roll on, sent twice: the second would set aside dice of a throw Ann never saw.
    t.nextRoll([5, 2, 3, 4]);
    t.do((g) => g.roll(a.id, [0, 1], { n: 1, rollN: 1 }));
    const before = structuredClone(t.s.turn);
    t.nextRoll([1, 1, 1]);
    expect(t.game((g) => g.roll(a.id, [0, 1], { n: 1, rollN: 1 })).dirty).toBe(false);
    // A stale bank and a stale pick change nothing either.
    expect(t.game((g) => g.bank(a.id, [0], { n: 1, rollN: 1 })).dirty).toBe(false);
    expect(t.game((g) => g.pick(a.id, [1, 2], { n: 1, rollN: 1 })).dirty).toBe(false);
    // Nor does one from another turn, or one whose stamp isn't a stamp.
    for (const stamp of [{ n: 2, rollN: 2 }, { n: 1 }, { n: 1, rollN: 2.5 }, { n: "1", rollN: 2 }, null, 7]) {
      expect(t.game((g) => g.bank(a.id, [0], stamp)).dirty).toBe(false);
    }
    expect(t.s.turn).toEqual(before);
    expect(t.p(a.id).score).toBe(0);

    // The current stamp works.
    t.do((g) => g.pick(a.id, [0], { n: 1, rollN: 2 }));
    expect(t.s.turn!.pick).toEqual([0]);
    t.do((g) => g.bank(a.id, [0], { n: 1, rollN: 2 }));
    expect(t.p(a.id).score).toBe(200);
    // Who may move is checked before the stamp, and the stage after it.
    expect(() => t.do((g) => g.roll(b.id, [], { n: 9, rollN: 9 }))).toThrow("It's not your turn");
    expect(() => t.do((g) => g.roll(a.id, [], { n: 1, rollN: 2 }))).toThrow("This turn is over");
    t.fire();
    expect(() => t.do((g) => g.bank(b.id, [0], { n: 2, rollN: 0 }))).toThrow("Roll the dice first");
  });
});

describe("the game ending during a pause", () => {
  it("still counts the turn and announces the bust on show when the last other seat leaves", () => {
    const { t, ps } = table(["Ann", "Bob"]);
    const [a, b] = ps;
    t.throw(a.id, [1, 1, 2, 3, 4, 6]);
    t.nextRoll([2, 3, 4, 6]);
    t.do((g) => g.roll(a.id, [0, 1]));
    const game = t.game((g) => g.leave(b.id));
    expect(t.s.phase).toBe("gameover");
    expect(t.events(game)).toEqual(["Bob left the game", "💥 Ann busted and lost 200", "🏆 Ann wins with 0!"]);
    expect(t.p(a.id)).toMatchObject({ turns: 1, busts: 1, place: 1 });
    expect(t.s.timer).toBeNull();
  });

  it("still counts the turn of the bank on show when the last other seat leaves", () => {
    const { t, ps } = table(["Ann", "Bob"]);
    const [a, b] = ps;
    t.throw(a.id, [1, 5, 2, 3, 3, 6]);
    t.do((g) => g.bank(a.id, [0, 1]));
    const game = t.game((g) => g.leave(b.id));
    expect(t.events(game)).toEqual(["Bob left the game", "🏆 Ann wins with 150!"]);
    expect(t.p(a.id)).toMatchObject({ turns: 1, score: 150, best: 150, place: 1 });
  });

  it("doesn't count a turn cut short mid-throw by everyone else leaving", () => {
    const { t, ps } = table(["Ann", "Bob"]);
    const [a, b] = ps;
    t.throw(a.id, [1, 5, 2, 3, 3, 6]);
    t.do((g) => g.leave(b.id));
    expect(t.s.phase).toBe("gameover");
    expect(t.p(a.id)).toMatchObject({ turns: 0, busts: 0, score: 0 });
  });

  it("announces your own bust once, and counts the turn once, when you leave during it", () => {
    // With others still playing: the turn passes on at once.
    const three = table(["Ann", "Bob", "Cat"]);
    let [a, b] = three.ps;
    three.t.throw(a.id, [2, 2, 3, 3, 4, 6]);
    const left = three.t.game((g) => g.leave(a.id));
    expect(three.t.events(left)).toEqual(["Ann left the game", "💥 Ann busted"]);
    expect(three.t.p(a.id)).toMatchObject({ turns: 1, busts: 1, out: true });
    expect(three.t.s.turn).toMatchObject({ id: b.id, stage: "ready" });

    // The last but one: the game ends with it.
    const two = table(["Ann", "Bob"]);
    [a, b] = two.ps;
    two.t.throw(a.id, [2, 2, 3, 3, 4, 6]);
    const ended = two.t.game((g) => g.leave(a.id));
    expect(two.t.events(ended)).toEqual(["Ann left the game", "💥 Ann busted", "🏆 Bob wins with 0!"]);
    expect(two.t.p(a.id)).toMatchObject({ turns: 1, busts: 1, place: 2 });
    expect(two.t.s.timer).toBeNull();
  });
});

describe("back to the lobby", () => {
  it("clears the game", () => {
    const { t, ps } = table(["Ann", "Bob"]);
    const [a, b] = ps;
    t.p(a.id).score = 1000;
    t.do((g) => g.leave(b.id));
    expect(t.s.phase).toBe("gameover");
    t.do((g) => g.backToLobby(a.id));
    expect(t.s).toMatchObject({
      phase: "lobby",
      order: [],
      turn: null,
      finalBy: null,
      finalLeft: [],
      timer: null,
      winnerId: null,
    });
    expect(t.live).toBeNull();
    expect(t.p(a.id)).toMatchObject({ score: 0, place: null, out: false, turns: 0 });
  });
});
