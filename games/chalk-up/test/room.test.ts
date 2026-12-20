// The real room (the kit's Room and this game's GameRoom) with fake sockets and storage: shots as
// browsers see them, the shot clock through drops, empty rooms and restarts, CPU racks played
// through the alarm, and the way back to the lobby.
import { type FakeSocket, type Json, type TestRoom, internals, openRoom } from "@warrick/kit/testing/room";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GameState } from "../src/shared/protocol";
import type { Shot } from "../src/shared/types";
import { AWAY_MS } from "../src/worker/game";
import { GameRoom } from "../src/worker/room";

const T0 = 1_000_000_000_000;
/** A soft shot straight back at the head cushion, away from the rack. */
const SOFT: Shot = { angle: Math.PI, power: 0.05, spinX: 0, spinY: 0 };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});
afterEach(() => {
  vi.useRealTimers();
});

function peek(r: TestRoom<GameRoom>) {
  const s = () => internals<GameState>(r.room).state!;
  return { s, byName: (name: string) => s().players.find((p) => p.name === name)! };
}

/** Let the clock reach the room's alarm, and run it. */
async function fireAlarm(r: TestRoom<GameRoom>) {
  const at = r.storage.alarm()!;
  if (Date.now() < at) vi.setSystemTime(at);
  await r.room.alarm();
}

/** Ann and Bo in a 1v1 rack, and which of them breaks. */
async function headToHead() {
  const r = await openRoom(GameRoom);
  const ws: Record<string, FakeSocket> = { Ann: await r.connect("Ann"), Bo: await r.connect("Bo") };
  await r.say(ws.Ann, { t: "start" });
  const { s, byName } = peek(r);
  expect(s().phase).toBe("playing");
  const shooter = byName("Ann").id === s().shooterId ? "Ann" : "Bo";
  const other = shooter === "Ann" ? "Bo" : "Ann";
  return { r, ws, s, byName, shooter, other };
}

/** The messages a socket got since `from`. */
function since(ws: FakeSocket, from: number): Json[] {
  return ws.received.slice(from);
}

describe("a shot", () => {
  it("goes out once, carrying the state after it, and no state message doubles it", async () => {
    const { r, ws, s, shooter, other } = await headToHead();
    const before = structuredClone(s().rack!.balls);
    const marks = { a: ws.Ann.received.length, b: ws.Bo.received.length };
    await r.say(ws[shooter], { t: "shoot", shot: SOFT });

    for (const [sock, from] of [
      [ws.Ann, marks.a],
      [ws.Bo, marks.b],
    ] as const) {
      const got = since(sock, from);
      expect(got.map((m) => m.t)).toEqual(["shot"]);
      const state = got[0].state as GameState;
      expect(state.last?.from).toEqual(before);
      expect(state.rack).toEqual(s().rack);
      expect(state.resolving).toBe(true);
      expect(state.shooterId).toBe(s().shooterId);
      expect(got[0].now).toBe(T0);
    }
    expect(r.storage.alarm()).toBe(s().settleAt);

    // The settle starts the next turn, for whoever is up, with a fresh clock.
    const next = s().shooterId!;
    await fireAlarm(r);
    expect(s().resolving).toBe(false);
    expect(s().timer).toEqual({ kind: "turn", at: Date.now() + 30_000 });
    expect(ws[other].last("state")!.state).toMatchObject({ resolving: false, shooterId: next });
    expect(r.storage.alarm()).toBe(Date.now() + 30_000);
  });

  it("is refused with a reason from whoever may not shoot", async () => {
    const { r, ws, s, other, shooter } = await headToHead();
    await r.say(ws[other], { t: "shoot", shot: SOFT });
    expect(ws[other].last("error")?.message).toBe("It's not your shot");
    await r.say(ws[shooter], { t: "shoot", shot: { ...SOFT, power: "hard" } });
    expect(ws[shooter].last("error")?.message).toBe("That shot doesn't add up");
    await r.say(ws[shooter], { t: "shoot", shot: SOFT, cue: { x: 990, y: 250 } });
    expect(ws[shooter].last("error")?.message).toMatch(/behind the line/);
    expect(s().shotCount).toBe(0);
  });

  it("can be watched in a reconnect mid-settle: the welcome has the shot and resolving", async () => {
    const { r, ws, s, shooter, other } = await headToHead();
    await r.say(ws[shooter], { t: "shoot", shot: SOFT });
    await r.drop(ws[other]);
    const back = await r.connect(other);
    const welcome = back.last("welcome")!;
    const state = welcome.state as GameState;
    expect(state.resolving).toBe(true);
    expect(state.last).toEqual(s().last);
    expect(state.last?.n).toBe(0);
  });
});

describe("aim", () => {
  it("is relayed from the shooter only, and isn't saved", async () => {
    const { r, ws, shooter, other } = await headToHead();
    const puts = r.storage.puts();
    const mark = ws[other].received.length;
    await r.say(ws[shooter], { t: "aim", aim: { angle: 0.5, power: 0.3 } });
    await r.say(ws[other], { t: "aim", aim: { angle: 2, power: 0.3 } });
    const got = since(ws[other], mark);
    expect(got).toEqual([{ t: "aim", id: ws[shooter].you, aim: { angle: 0.5, power: 0.3 } }]);
    expect(r.storage.puts()).toBe(puts);
  });

  it("is rate-limited", async () => {
    const { r, ws, shooter, other } = await headToHead();
    const mark = ws[other].received.length;
    for (let i = 0; i < 200; i++) await r.say(ws[shooter], { t: "aim", aim: { angle: i, power: 0.3 } });
    const relayed = since(ws[other], mark).filter((m) => m.t === "aim").length;
    expect(relayed).toBeGreaterThan(10);
    expect(relayed).toBeLessThan(100);
  });
});

describe("the shot clock", () => {
  it("running out passes the turn with ball in hand", async () => {
    const { r, ws, s, byName, shooter, other } = await headToHead();
    await fireAlarm(r);
    expect(Date.now()).toBe(T0 + 30_000);
    expect(s().last).toMatchObject({ n: 0, by: byName(shooter).id, shot: null, ticks: 0 });
    expect(s().rack!.ballInHand).toBe(true);
    expect(s().shooterId).toBe(byName(other).id);
    expect(ws[other].last("state")!.state).toMatchObject({ resolving: true, shooterId: byName(other).id });
    await fireAlarm(r);
    expect(s().timer).toEqual({ kind: "turn", at: Date.now() + 30_000 });
  });

  it("gives whoever drops on their turn a while to come back, then moves on", async () => {
    const { r, ws, s, byName, shooter, other } = await headToHead();
    vi.setSystemTime(T0 + 2000);
    await r.drop(ws[shooter]);
    expect(s().timer).toEqual({ kind: "turn", at: T0 + 2000 + AWAY_MS });
    await fireAlarm(r);
    expect(s().last?.verdict.foul).toBe("timeout");
    expect(s().shooterId).toBe(byName(other).id);
  });

  it("stops while nobody is here, and starts afresh when someone is back", async () => {
    const { r, ws, s, byName, shooter } = await headToHead();
    await r.drop(ws.Ann);
    await r.drop(ws.Bo);
    vi.setSystemTime(T0 + 10 * 60_000);
    // Whatever the alarm is set for, it does nothing while the room is empty.
    await r.room.alarm();
    expect(s().shotCount).toBe(0);
    expect(r.storage.alarm()).toBeGreaterThan(Date.now() + 60 * 60_000);

    const back = await r.connect(shooter);
    expect(s().shooterId).toBe(byName(shooter).id);
    expect(s().timer).toEqual({ kind: "turn", at: Date.now() + 30_000 });
    expect(r.storage.alarm()).toBe(Date.now() + 30_000);
    await r.say(back, { t: "shoot", shot: SOFT });
    expect(s().shotCount).toBe(1);
  });
});

/** Ann alone against a CPU, at the CPU's turn (Ann lets her clock run out if she breaks). */
async function soloAtCpuTurn() {
  const r = await openRoom(GameRoom);
  const ann = await r.connect("Ann");
  await r.say(ann, { t: "start" });
  const { s, byName } = peek(r);
  const cpu = s().players.find((p) => p.cpu)!;
  expect(cpu.side).not.toBe(byName("Ann").side);
  if (s().shooterId !== cpu.id) {
    await fireAlarm(r); // the clock runs out
    await fireAlarm(r); // the pause after it
  }
  expect(s().shooterId).toBe(cpu.id);
  expect(s().timer?.kind).toBe("cpu");
  return { r, ann, s, cpu };
}

describe("CPU turns", () => {
  it("shoot after the think, through the alarm", async () => {
    const { r, s, cpu, ann } = await soloAtCpuTurn();
    const mark = ann.received.length;
    await fireAlarm(r);
    expect(s().last?.by).toBe(cpu.id);
    expect(s().last?.shot).not.toBeNull();
    expect(since(ann, mark).map((m) => m.t)).toEqual(["shot"]);
  });
});

describe("restarts", () => {
  it("carry on mid-turn", async () => {
    const { r, s, byName, shooter } = await headToHead();
    const timer = s().timer;
    vi.setSystemTime(T0 + 3000);
    const r2 = await r.restart();
    const s2 = () => internals<GameState>(r2.room).state!;
    const a = await r2.connect("Ann");
    const b = await r2.connect("Bo");
    expect(s2().phase).toBe("playing");
    expect(s2().shooterId).toBe(byName(shooter).id);
    expect(s2().timer).toEqual(timer);
    expect(r2.storage.alarm()).toBe(timer!.at);
    await r2.say(shooter === "Ann" ? a : b, { t: "shoot", shot: SOFT });
    expect(s2().shotCount).toBe(1);
    expect(s().shotCount).toBe(0); // the old instance is gone
  });

  it("carry on mid-settle", async () => {
    const { r, ws, shooter } = await headToHead();
    await r.say(ws[shooter], { t: "shoot", shot: SOFT });
    const r2 = await r.restart();
    const s2 = () => internals<GameState>(r2.room).state!;
    const a = await r2.connect("Ann");
    expect((a.last("welcome")!.state as GameState).resolving).toBe(true);
    await fireAlarm(r2);
    expect(s2().resolving).toBe(false);
    expect(s2().timer?.kind).toBe("turn");
    expect(s2().turnDeadline).toBeGreaterThan(Date.now());
  });

  it("carry on mid-think", async () => {
    const { r, cpu } = await soloAtCpuTurn();
    const r2 = await r.restart();
    const s2 = () => internals<GameState>(r2.room).state!;
    await r2.connect("Ann");
    expect(s2().timer?.kind).toBe("cpu");
    await fireAlarm(r2);
    expect(s2().last?.by).toBe(cpu.id);
    expect(s2().last?.shot).not.toBeNull();
  });
});

describe("leaving", () => {
  it("forfeits a 1v1 rack, and the one left wins it", async () => {
    const { r, ws, s, byName } = await headToHead();
    await r.say(ws.Bo, { t: "leave" });
    expect(s().phase).toBe("gameover");
    expect(s().rack!.reason).toBe("forfeit");
    expect(byName("Ann").wins).toBe(1);
    expect(ws.Ann.last("state")!.state).toMatchObject({ phase: "gameover" });
  });

  it("hands a 2v2 side's turns to the teammate who stays", async () => {
    const r = await openRoom(GameRoom);
    const names = ["Ann", "Bo", "Cy", "Di"];
    const ws: Record<string, FakeSocket> = {};
    for (const n of names) ws[n] = await r.connect(n);
    await r.say(ws.Ann, { t: "settings", settings: { mode: "2v2" } });
    const { s } = peek(r);
    expect(s().players.every((p) => !p.spectator)).toBe(true);
    await r.say(ws.Ann, { t: "start" });
    const team = s().sides[s().breaker];
    const leaver = names.find((n) => ws[n].you === team[0])!;
    const stays = team[1];
    await r.say(ws[leaver], { t: "leave" });
    expect(s().phase).toBe("playing");
    expect(s().sides[s().breaker]).toEqual([stays]);
    expect(s().shooterId).toBe(stays);
  });
});

describe("whole racks", () => {
  /** A host who watches two CPUs play. */
  async function cpusOnly() {
    const r = await openRoom(GameRoom);
    const host = await r.connect("Host");
    const { s } = peek(r);
    s().players[0].spectator = true;
    await r.say(host, { t: "addCpu", level: "normal" });
    await r.say(host, { t: "addCpu", level: "normal" });
    await r.say(host, { t: "start" });
    expect(s().phase).toBe("playing");
    expect(s().players.find((p) => p.name === "Host")!.spectator).toBe(true);
    expect(s().fillIns).toEqual([]);
    return { r, host, s };
  }

  async function playOut(r: TestRoom<GameRoom>, s: () => GameState) {
    for (let i = 0; i < 4000 && s().phase === "playing"; i++) await fireAlarm(r);
  }

  it("are played through by CPUs to a winner and a reason, and play again alternates the break", async () => {
    const { r, host, s } = await cpusOnly();
    await playOut(r, s);
    expect(s().phase).toBe("gameover");
    const rack = s().rack!;
    expect(rack.winner).not.toBeNull();
    expect(rack.reason).not.toBeNull();
    expect(s().shotCount).toBeLessThan(400);
    const winner = s().sides[rack.winner!][0];
    expect(s().players.find((p) => p.id === winner)!.wins).toBe(1);
    expect(host.all("log").some((m) => (m.entries as { text: string }[]).some((e) => e.text.includes("won rack 1")))).toBe(true);
    expect(r.storage.alarm()).toBeGreaterThan(Date.now() + 60 * 60_000);

    const breaker = s().breaker;
    await r.say(host, { t: "start" });
    expect(s().rackNo).toBe(2);
    expect(s().breaker).toBe(1 - breaker);
    expect(s().last).toBeNull();
    await playOut(r, s);
    expect(s().phase).toBe("gameover");
    const wins = s()
      .players.filter((p) => p.cpu)
      .map((p) => p.wins);
    expect(wins.reduce((a, b) => a + b, 0)).toBe(2);
  });

  it("go back to the lobby with the table cleared", async () => {
    const r = await openRoom(GameRoom);
    const ann = await r.connect("Ann");
    await r.say(ann, { t: "start" });
    const { s } = peek(r);
    s().rack!.winner = 0;
    s().phase = "gameover";
    s().timer = null;
    await r.say(ann, { t: "lobby" });
    expect(s().phase).toBe("lobby");
    expect(s().rack).toBeNull();
    expect(s().sides).toEqual([[], []]);
    expect(s().players.map((p) => p.name)).toEqual(["Ann"]);
    expect(ann.last("state")!.state).toMatchObject({ phase: "lobby", rack: null, last: null, shooterId: null });
  });
});
