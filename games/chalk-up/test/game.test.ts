// The game's rules over its state, without a room: seats and sides, starting, who may shoot, what
// a shot leaves behind, the shot clock, CPU turns and leaving. Where a test needs a shot to do
// something in particular (pot a ball, end the rack), it hands the rules a made-up outcome in
// place of the sim's; everywhere else the sim is the real one.
import { describe, expect, it, vi } from "vitest";
import { TICK_HZ } from "../src/shared/constants";
import type { Mode, PlayerState } from "../src/shared/protocol";
import { applyShot } from "../src/shared/rules";
import { runShot } from "../src/shared/sim";
import { CUE, EIGHT, type Balls, type Rack, type Shot, type ShotOutcome } from "../src/shared/types";
import {
  CPU_IN_HAND_MS,
  CPU_THINK_MS,
  CPU_THINK_SPREAD_MS,
  SETTLE_PAUSE_MS,
  TIMEOUT_SETTLE_MS,
  Game,
  GameError,
  newGameState,
} from "../src/worker/game";

vi.mock("../src/shared/sim", async (importOriginal) => {
  const sim = await importOriginal<typeof import("../src/shared/sim")>();
  return { ...sim, runShot: vi.fn(sim.runShot) };
});
const mockedRunShot = vi.mocked(runShot);

const T0 = 1_000_000;
/** A soft shot straight back at the head cushion, away from the rack. */
const SOFT: Shot = { angle: Math.PI, power: 0.05, spinX: 0, spinY: 0 };

function setup(mode: Mode = "1v1") {
  let now = T0;
  const connected = new Set<string>();
  const s = newGameState("ABCDE", now);
  s.settings.mode = mode;
  const io = { now: () => now, isConnected: (id: string) => connected.has(id) };
  const games: Game[] = [];
  const game = () => {
    const g = new Game(s, io);
    games.push(g);
    return g;
  };
  return {
    s,
    game,
    connected,
    now: () => now,
    /** A person arrives and stays connected. */
    human(name: string): PlayerState {
      const p = game().addHuman(name);
      connected.add(p.id);
      return p;
    },
    byName: (name: string) => s.players.find((p) => p.name === name)!,
    nameOf: (id: string | null) => s.players.find((p) => p.id === id)?.name,
    /** The log so far, and everything sent to everyone. */
    events: () => games.flatMap((g) => g.logs.map((l) => l.text)),
    outbox: () => games.flatMap((g) => g.outbox),
    advance(ms: number) {
      now += ms;
    },
    /** Run the timer that's due next. */
    runTimer() {
      now = Math.max(now, s.timer!.at);
      game().onTimer();
    },
  };
}

type Setup = ReturnType<typeof setup>;

/** The shooter's clock runs out, and the pause after it. */
function timeOut(t: Setup) {
  expect(t.s.timer?.kind).toBe("turn");
  t.runTimer();
  expect(t.s.last?.shot).toBeNull();
  t.runTimer();
}

function cloneRack(rack: Rack): Rack {
  return structuredClone(rack);
}

/** What a shot that pots `ids` (and touches `firstHit` first) leaves on the table. */
function potting(balls: Balls, ids: number[], firstHit: number | null = ids[0] ?? null): ShotOutcome {
  const after = structuredClone(balls);
  for (const id of ids) after[id].on = false;
  return { balls: after, ticks: 480, firstHit, potted: ids, pockets: ids.map(() => 0), railAfterHit: true };
}

describe("seats and sides", () => {
  it("seats a CPU on the other side when one player starts alone", () => {
    const t = setup();
    const ann = t.human("Ann");
    t.game().start(ann.id);
    expect(t.s.phase).toBe("playing");
    const seated = t.s.players.filter((p) => !p.spectator);
    expect(seated).toHaveLength(2);
    const cpu = seated.find((p) => p.cpu)!;
    expect(cpu.cpu).toBe("easy");
    expect(cpu.side).not.toBe(ann.side);
    expect(t.s.sides[ann.side]).toEqual([ann.id]);
    expect(t.s.sides[cpu.side]).toEqual([cpu.id]);
    expect(t.s.fillIns).toEqual([cpu.id]);
    expect(t.s.rack?.breaking).toBe(true);
    expect(t.s.shooterId).toBe(t.s.sides[t.s.breaker][0]);
    expect(t.events().some((e) => e.includes("takes the empty seat"))).toBe(true);
  });

  it("fills every empty seat in 2v2, two a side", () => {
    const t = setup("2v2");
    const ann = t.human("Ann");
    const bo = t.human("Bo");
    expect([ann.side, bo.side]).toEqual([0, 1]);
    t.game().start(ann.id);
    expect(t.s.sides[0]).toHaveLength(2);
    expect(t.s.sides[1]).toHaveLength(2);
    expect(t.s.sides[0]).toContain(ann.id);
    expect(t.s.sides[1]).toContain(bo.id);
    expect(t.s.players.filter((p) => p.cpu)).toHaveLength(2);
    for (const p of t.s.players) expect(t.s.sides[p.side]).toContain(p.id);
  });

  it("puts each arrival on the side with fewer players, and anyone past the seats watches", () => {
    const t = setup("2v2");
    const sides = ["Ann", "Bo", "Cy", "Di"].map((n) => t.human(n).side);
    expect(sides).toEqual([0, 1, 0, 1]);
    expect(t.human("Ed").spectator).toBe(true);
  });

  it("lets a player change side while it has room, in the lobby only", () => {
    const t = setup();
    const ann = t.human("Ann");
    const bo = t.human("Bo");
    const watcher = t.human("Cy");
    expect(() => t.game().setSide(ann.id, 1)).toThrow("That side is full");
    expect(() => t.game().setSide(watcher.id, 0)).toThrow(GameError);

    t.game().updateSettings(ann.id, { mode: "2v2" });
    expect(t.byName("Cy").spectator).toBe(false);
    t.game().setSide(ann.id, 1);
    expect(t.byName("Ann").side).toBe(1);
    // Side 1 now has Ann and Bo: full.
    expect(() => t.game().setSide(t.byName("Cy").id, 1)).toThrow("That side is full");

    t.game().start(ann.id);
    expect(() => t.game().setSide(bo.id, 0)).toThrow(GameError);
  });

  it("re-seats when the mode changes: the later ones watch, and sit again when there's room", () => {
    const t = setup("2v2");
    for (const n of ["Ann", "Bo", "Cy", "Di"]) t.human(n);
    const ann = t.byName("Ann");
    t.game().updateSettings(ann.id, { mode: "1v1" });
    expect(t.s.players.filter((p) => !p.spectator).map((p) => p.name)).toEqual(["Ann", "Bo"]);
    expect(t.byName("Ann").side).not.toBe(t.byName("Bo").side);
    t.game().updateSettings(ann.id, { mode: "2v2" });
    expect(t.s.players.every((p) => !p.spectator)).toBe(true);
    expect(t.s.players.filter((p) => p.side === 0)).toHaveLength(2);
  });

  it("drops the latest CPUs first when the mode shrinks", () => {
    const t = setup("2v2");
    const ann = t.human("Ann");
    for (let i = 0; i < 3; i++) t.game().addCpu(ann.id, "easy");
    const firstCpu = t.s.players[1].id;
    t.game().updateSettings(ann.id, { mode: "1v1" });
    expect(t.s.players.map((p) => p.id)).toEqual([ann.id, firstCpu]);
    expect(t.s.players[0].side).not.toBe(t.s.players[1].side);
  });

  it("gives a waiting watcher a fill-in CPU's seat at the next start", () => {
    const t = setup();
    const ann = t.human("Ann");
    t.game().start(ann.id);
    const cy = t.human("Cy");
    expect(cy.spectator).toBe(true);
    // The rack ends (the CPU's side forfeits), and Ann plays again.
    t.s.rack!.winner = ann.side;
    t.s.phase = "gameover";
    t.game().start(ann.id);
    expect(t.byName("Cy").spectator).toBe(false);
    expect(t.s.players.some((p) => p.cpu)).toBe(false);
    expect(t.s.sides.flat().sort()).toEqual([ann.id, cy.id].sort());
  });
});

/** Ann and Bo, both people, in a 1v1 rack. `shooter` is to break, `other` waits. */
function headToHead() {
  const t = setup();
  t.human("Ann");
  t.human("Bo");
  t.game().start(t.byName("Ann").id);
  const shooter = t.byName(t.nameOf(t.s.shooterId)!);
  const other = t.s.players.find((p) => p.id !== shooter.id)!;
  return { ...t, shooter, other };
}

describe("shooting", () => {
  it("only lets the shooter shoot, in play, with numbers that are numbers", () => {
    const t = headToHead();
    const cy = t.human("Cy");
    expect(cy.spectator).toBe(true);
    expect(() => t.game().shoot(t.other.id, SOFT)).toThrow("It's not your shot");
    expect(() => t.game().shoot(cy.id, SOFT)).toThrow("You're watching this rack");
    expect(() => t.game().shoot(t.shooter.id, { ...SOFT, power: NaN })).toThrow("That shot doesn't add up");
    expect(() => t.game().shoot(t.shooter.id, { ...SOFT, spinX: Infinity })).toThrow(GameError);
    expect(() => t.game().shoot(t.shooter.id, { angle: "1" } as unknown as Shot)).toThrow(GameError);
    expect(() => t.game().shoot(t.shooter.id, null as unknown as Shot)).toThrow(GameError);
    expect(t.s.shotCount).toBe(0);

    t.game().shoot(t.shooter.id, SOFT);
    expect(t.s.resolving).toBe(true);
    // Nobody shoots while the balls are rolling, not even whoever is up next.
    expect(() => t.game().shoot(t.s.shooterId!, SOFT)).toThrow("Wait for the balls to stop");
  });

  it("refuses a shot outside a rack", () => {
    const t = setup();
    const ann = t.human("Ann");
    expect(() => t.game().shoot(ann.id, SOFT)).toThrow(GameError);
  });

  it("checks where the cue ball goes", () => {
    const t = headToHead();
    const rack = t.s.rack!;
    // On the break it goes behind the head string.
    expect(() => t.game().shoot(t.shooter.id, SOFT, { x: 900, y: 250 })).toThrow("behind the line");
    // Not on top of another ball.
    const ball = rack.balls[1];
    rack.breaking = false;
    expect(() => t.game().shoot(t.shooter.id, SOFT, { x: ball.x, y: ball.y })).toThrow("clear of the other balls");
    expect(() => t.game().shoot(t.shooter.id, SOFT, { x: NaN, y: 3 })).toThrow(GameError);
    // Without ball in hand, the cue ball stays where it is.
    rack.ballInHand = false;
    expect(() => t.game().shoot(t.shooter.id, SOFT, { x: 100, y: 100 })).toThrow("You don't have ball in hand");
    expect(t.s.shotCount).toBe(0);
  });

  it("sends the shot with the state after it: the balls before, the balls after, and who's up", () => {
    const t = headToHead();
    const cue = { x: 200, y: 180 };
    const before = cloneRack(t.s.rack!);
    before.balls[CUE] = { ...cue, on: true };
    const shot: Shot = { angle: 0.02, power: 0.9, spinX: 0.1, spinY: -0.2 };
    t.game().shoot(t.shooter.id, shot, cue);

    const outcome = runShot(structuredClone(before.balls), shot);
    const expected = cloneRack(before);
    const verdict = applyShot(expected, outcome);
    const msg = t.outbox().find((m) => m.t === "shot")!;
    expect(msg.t === "shot" && msg.state).toBe(t.s);
    expect(t.s.last).toEqual({ n: 0, by: t.shooter.id, at: T0, shot, from: before.balls, ticks: outcome.ticks, verdict });
    expect(t.s.rack).toEqual(expected);
    expect(t.s.shotCount).toBe(1);
    expect(t.s.resolving).toBe(true);
    expect(t.s.settleAt).toBe(T0 + Math.ceil((outcome.ticks * 1000) / TICK_HZ) + SETTLE_PAUSE_MS);
    expect(t.s.timer).toEqual({ kind: "settle", at: t.s.settleAt });
    expect(t.s.turnDeadline).toBeNull();
    const next = expected.winner !== null ? null : verdict.keepsTurn ? t.shooter.id : t.other.id;
    expect(t.s.shooterId).toBe(next);
  });

  it("starts the next turn's clock for whoever is up once the shot has settled", () => {
    const t = headToHead();
    // A shot that pots nothing and fouls: the turn passes.
    mockedRunShot.mockImplementationOnce((balls) => potting(balls, [], null));
    t.game().shoot(t.shooter.id, SOFT);
    expect(t.s.shooterId).toBe(t.other.id);
    expect(t.s.rack!.ballInHand).toBe(true);
    t.runTimer();
    expect(t.s.resolving).toBe(false);
    expect(t.s.timer).toEqual({ kind: "turn", at: t.now() + 30_000 });
    expect(t.s.turnDeadline).toBe(t.now() + 30_000);
    expect(t.events().some((e) => e.startsWith(`Foul: ${t.shooter.name} hit no ball`))).toBe(true);
  });

  it("keeps the turn with the shooter on a run, and tells the groups", () => {
    const t = headToHead();
    const rack = t.s.rack!;
    rack.breaking = false;
    rack.ballInHand = false;
    rack.turn = t.shooter.side;
    mockedRunShot.mockImplementationOnce((balls) => potting(balls, [3]));
    t.game().shoot(t.shooter.id, SOFT);
    expect(t.s.last?.verdict.assigned).toBe("solids");
    expect(t.s.shooterId).toBe(t.shooter.id);
    t.runTimer();
    expect(t.s.timer?.kind).toBe("turn");
    expect(t.events()).toContain(`${t.shooter.name} on solids, ${t.other.name} on stripes`);
  });

  it("passes the turn with ball in hand when the shot clock runs out", () => {
    const t = headToHead();
    t.advance(10_000);
    t.runTimer();
    expect(t.now()).toBe(T0 + 30_000);
    expect(t.s.last).toMatchObject({ n: 0, by: t.shooter.id, shot: null, ticks: 0, at: T0 + 30_000 });
    expect(t.s.last?.verdict.foul).toBe("timeout");
    expect(t.s.rack!.ballInHand).toBe(true);
    expect(t.s.rack!.turn).toBe(t.other.side);
    expect(t.s.shooterId).toBe(t.other.id);
    expect(t.s.shotCount).toBe(1);
    expect(t.s.resolving).toBe(true);
    expect(t.s.timer).toEqual({ kind: "settle", at: T0 + 30_000 + TIMEOUT_SETTLE_MS });
    expect(t.events().some((e) => e.startsWith(`${t.shooter.name} ran out of time`))).toBe(true);
    t.runTimer();
    expect(t.s.timer).toEqual({ kind: "turn", at: t.now() + 30_000 });
  });

  it("ends the rack when the eight goes down, and counts the win", () => {
    const t = headToHead();
    const rack = t.s.rack!;
    rack.breaking = false;
    rack.ballInHand = false;
    rack.turn = t.shooter.side;
    rack.solids = t.shooter.side;
    for (let id = 1; id <= 7; id++) rack.balls[id].on = false;
    mockedRunShot.mockImplementationOnce((balls) => potting(balls, [EIGHT]));
    t.game().shoot(t.shooter.id, SOFT);
    expect(t.s.rack!.winner).toBe(t.shooter.side);
    expect(t.s.shooterId).toBeNull();
    expect(t.s.phase).toBe("playing");
    t.runTimer();
    expect(t.s.phase).toBe("gameover");
    expect(t.s.timer).toBeNull();
    expect(t.byName(t.shooter.name).wins).toBe(1);
    expect(t.byName(t.other.name).wins).toBe(0);
    expect(t.events()).toContain(`${t.shooter.name} won rack 1: ${t.shooter.name} potted the eight`);

    // Play again: the other side breaks.
    const breaker = t.s.breaker;
    t.game().start(t.byName("Ann").id);
    expect(t.s.rackNo).toBe(2);
    expect(t.s.breaker).toBe(1 - breaker);
    expect(t.s.shooterId).toBe(t.s.sides[1 - breaker][0]);
    expect(t.s.last).toBeNull();
  });
});

describe("2v2", () => {
  it("has teammates take turns at the table", () => {
    const t = setup("2v2");
    for (const n of ["Ann", "Bo", "Cy", "Di"]) t.human(n);
    t.game().start(t.byName("Ann").id);
    const a = t.s.sides[t.s.breaker];
    const b = t.s.sides[1 - t.s.breaker];
    const order: (string | null)[] = [];
    for (let i = 0; i < 5; i++) {
      order.push(t.s.shooterId);
      timeOut(t);
    }
    expect(order).toEqual([a[0], b[0], a[1], b[1], a[0]]);
  });

  it("keeps the same player at the table through a run, then moves on to the teammate", () => {
    const t = setup("2v2");
    for (const n of ["Ann", "Bo", "Cy", "Di"]) t.human(n);
    t.game().start(t.byName("Ann").id);
    const a = t.s.sides[t.s.breaker];
    t.s.rack!.breaking = false;
    mockedRunShot.mockImplementationOnce((balls) => potting(balls, [2]));
    t.game().shoot(a[0], SOFT);
    t.runTimer();
    expect(t.s.shooterId).toBe(a[0]);
    timeOut(t); // a[0] times out: the other side, then a[1]
    timeOut(t);
    expect(t.s.shooterId).toBe(a[1]);
  });
});

describe("CPU turns", () => {
  it("shoots after a short think", () => {
    const t = setup();
    const ann = t.human("Ann");
    t.game().start(ann.id);
    if (t.s.shooterId === ann.id) timeOut(t);
    const cpu = t.s.players.find((p) => p.cpu)!;
    expect(t.s.shooterId).toBe(cpu.id);
    const t0 = t.now();
    expect(t.s.timer?.kind).toBe("cpu");
    const wait = t.s.timer!.at - t0;
    // It has the cue ball in hand either way: it's the break, or Ann's clock ran out.
    expect(wait).toBeGreaterThanOrEqual(CPU_THINK_MS + CPU_IN_HAND_MS);
    expect(wait).toBeLessThan(CPU_THINK_MS + CPU_THINK_SPREAD_MS + CPU_IN_HAND_MS);
    // Its clock runs for show.
    expect(t.s.turnDeadline).toBe(t0 + 30_000);
    t.runTimer();
    expect(t.s.last?.by).toBe(cpu.id);
    expect(t.s.last?.shot).not.toBeNull();
    expect(t.s.resolving).toBe(true);
  });
});

describe("aim", () => {
  it("relays the shooter's aim to everyone, without saving it", () => {
    const t = headToHead();
    const g = t.game();
    g.aim(t.shooter.id, { angle: 1, power: 0.5, cue: { x: 100, y: 200 } });
    expect(g.outbox).toEqual([{ t: "aim", id: t.shooter.id, aim: { angle: 1, power: 0.5, cue: { x: 100, y: 200 } } }]);
    expect(g.dirty).toBe(false);

    const others = t.game();
    others.aim(t.other.id, { angle: 1, power: 0.5 });
    others.aim(t.shooter.id, { angle: NaN, power: 0.5 });
    others.aim(t.shooter.id, null as never);
    expect(others.outbox).toEqual([]);
  });
});

describe("leaving mid-rack", () => {
  it("forfeits the rack in 1v1", () => {
    const t = headToHead();
    const bo = t.byName("Bo");
    const ann = t.byName("Ann");
    t.game().leave(bo.id);
    expect(t.s.phase).toBe("gameover");
    expect(t.s.rack!.winner).toBe(ann.side);
    expect(t.s.rack!.reason).toBe("forfeit");
    expect(t.byName("Ann").wins).toBe(1);
    expect(t.s.timer).toBeNull();
    expect(t.events()).toContain("Ann won rack 1: Bo left");
  });

  it("hands the turns to the teammate in 2v2", () => {
    const t = setup("2v2");
    for (const n of ["Ann", "Bo", "Cy", "Di"]) t.human(n);
    t.game().start(t.byName("Ann").id);
    const a = [...t.s.sides[t.s.breaker]];
    const b = [...t.s.sides[1 - t.s.breaker]];
    t.advance(5000);
    t.game().leave(a[0]);
    expect(t.s.phase).toBe("playing");
    expect(t.s.shooterId).toBe(a[1]);
    expect(t.s.turnDeadline).toBe(t.now() + 30_000);
    expect(t.s.sides[t.s.breaker]).toEqual([a[1]]);
    const order: (string | null)[] = [];
    for (let i = 0; i < 4; i++) {
      order.push(t.s.shooterId);
      timeOut(t);
    }
    expect(order).toEqual([a[1], b[0], a[1], b[1]]);
  });

  it("forfeits when only a CPU teammate is left", () => {
    const t = setup("2v2");
    const ann = t.human("Ann");
    const bo = t.human("Bo");
    t.game().start(ann.id);
    t.game().leave(ann.id);
    expect(t.s.phase).toBe("gameover");
    expect(t.s.rack!.winner).toBe(bo.side);
    expect(t.byName("Bo").wins).toBe(1);
  });

  it("just ends the rack when no person is left at the table", () => {
    const t = setup();
    const ann = t.human("Ann");
    t.game().start(ann.id);
    t.game().leave(ann.id);
    expect(t.s.phase).toBe("lobby");
    expect(t.s.rack).toBeNull();
    expect(t.s.players).toEqual([]);
  });

  it("lets a watcher just go", () => {
    const t = headToHead();
    const cy = t.human("Cy");
    const before = structuredClone(t.s.rack);
    t.game().leave(cy.id);
    expect(t.s.players.map((p) => p.name)).toEqual(["Ann", "Bo"]);
    expect(t.s.rack).toEqual(before);
    expect(t.s.phase).toBe("playing");
  });
});

describe("back to the lobby", () => {
  it("clears the table and sends the fill-in CPUs home", () => {
    const t = setup();
    const ann = t.human("Ann");
    t.game().addCpu(ann.id, "hard");
    t.game().updateSettings(ann.id, { mode: "2v2" });
    t.game().start(ann.id);
    expect(t.s.players).toHaveLength(4);
    t.s.rack!.winner = 0;
    t.s.phase = "gameover";
    t.game().backToLobby(ann.id);
    expect(t.s.phase).toBe("lobby");
    expect(t.s.rack).toBeNull();
    expect(t.s.sides).toEqual([[], []]);
    expect(t.s.shooterId).toBeNull();
    expect(t.s.last).toBeNull();
    expect(t.s.timer).toBeNull();
    expect(t.s.fillIns).toEqual([]);
    // The CPU Ann added stays; the ones that filled in go.
    expect(t.s.players.filter((p) => p.cpu).map((p) => p.cpu)).toEqual(["hard"]);
  });
});
