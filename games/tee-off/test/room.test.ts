// The real room (the kit's Room and this game's GameRoom) with fake sockets and storage: a whole
// match through the tick loop and the alarm, putts and refusals, the card, the scorecard's pause,
// players away, leaving, a restart mid-hole, ties and wins, newcomers, and how often frames go.
// CPU golfers play for real, so nothing here assumes how well one plays.
import { internals, openRoom, type FakeSocket, type TestRoom } from "@warrick/kit/testing/room";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BALL_FIELDS } from "../src/shared/frame";
import { COUNTDOWN_TICKS, PENALTY_STROKES, ROOM_TICK_MS, TICK_HZ, secs, ticksToMs } from "../src/shared/constants";
import type { FrameMsg, GameState, PlayerState } from "../src/shared/protocol";
import { EV_PUTT, ST_ROLL, cloneWorld, putt, stepWorld, type World } from "../src/shared/sim";
import { AWAY_MS, SCORECARD_MS, type Live } from "../src/worker/game";
import { GameRoom } from "../src/worker/room";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000_000_000);
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

type R = TestRoom<GameRoom>;

const state = (r: R) => internals<GameState, Live>(r.room).state!;
const live = (r: R) => internals<GameState, Live>(r.room).live;
const world = (r: R): World => live(r)!.world;
const logged = (r: R, text: string) => internals(r.room).log.some((e) => e.text.includes(text));
const player = (r: R, ws: FakeSocket) => state(r).players.find((p) => p.id === ws.you)!;
const slotOf = (r: R, ws: FakeSocket) => player(r, ws).slot;
const ballOf = (r: R, ws: FakeSocket) => world(r).balls[slotOf(r, ws)]!;
const frames = (ws: FakeSocket) => ws.all("f") as unknown as FrameMsg[];
const nos = (ws: FakeSocket) => ws.all("no") as unknown as { n: number; why: string }[];
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const pastCountdown = () => wait(ticksToMs(COUNTDOWN_TICKS) + ROOM_TICK_MS * 2);

/** A room with these players (the first is the host) and settings. */
async function room(names: string[], settings: Record<string, unknown> = {}) {
  const r = await openRoom(GameRoom);
  const ws: FakeSocket[] = [];
  for (const n of names) ws.push(await r.connect(n));
  if (Object.keys(settings).length) await r.say(ws[0], { t: "settings", settings });
  return { r, ws };
}

async function start(r: R, host: FakeSocket) {
  await r.say(host, { t: "start" });
  expect(state(r).phase).toBe("playing");
}

/** Move the clock on, firing the alarm whenever it comes due. */
async function advance(r: R, ms: number) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    await wait(ROOM_TICK_MS);
    const at = r.storage.alarm();
    if (at !== null && at <= Date.now()) await r.room.alarm();
  }
}

/** End the hole by the clock now (whatever's resting takes `time`). Returns the time limit it had then. */
async function timeUp(r: R): Promise<number> {
  const w = world(r);
  w.end = Math.max(w.go, w.tick + 1);
  await wait(ticksToMs(w.end - w.tick) + ROOM_TICK_MS * 2);
  return w.end - w.go;
}

/** Drop a ball into the cup: it rolls slowly over the middle and falls in. */
function sink(w: World, slot: number, strokes: number) {
  const b = w.balls[slot]!;
  b.strokes = strokes;
  b.x = w.hole.cup.x - 2;
  b.y = w.hole.cup.y;
  b.sx = b.x;
  b.sy = b.y;
  b.vx = 30;
  b.vy = 0;
  b.state = ST_ROLL;
}

/** A ball's numbers in a frame. */
function inFrame(f: FrameMsg, slot: number): number[] | null {
  for (let at = 0; at < f.b.length; at += BALL_FIELDS) if (f.b[at] === slot) return f.b.slice(at, at + BALL_FIELDS);
  return null;
}

describe("a match", () => {
  it("plays a solo 3-hole match against three CPUs to the results, counting no win; they go in the lobby", async () => {
    const { r, ws } = await room(["Ann"], { holes: 3 });
    const [ann] = ws;
    await start(r, ann);
    const s = state(r);
    expect(s.players).toHaveLength(4);
    const autos = s.players.filter((p) => p.auto);
    expect(autos.map((p) => p.cpu).sort()).toEqual(["easy", "hard", "normal"]);
    expect(s.players.map((p) => p.slot).sort()).toEqual([0, 1, 2, 3]);
    expect(new Set(s.players.map((p) => p.color)).size).toBe(4);
    expect(s.holes).toHaveLength(3);
    expect(s.match).toBe(1);
    expect(s.run).toBe(1);
    expect(live(r)!.golfers.filter(Boolean)).toHaveLength(3);
    // The state, then a first frame of this world.
    const firstState = ann.received.findIndex((m) => m.t === "state" && (m.state as GameState).run === 1);
    const firstFrame = ann.received.findIndex((m) => m.t === "f");
    expect(firstState).toBeGreaterThanOrEqual(0);
    expect(firstFrame).toBeGreaterThan(firstState);
    expect(frames(ann)[0].r).toBe(1);
    expect(frames(ann)[0].k).toBe(0);

    // Ann never putts; each hole's clock is cut to 12 s so the test is quick.
    const runs = new Set<number>();
    const until = Date.now() + 5 * 60_000;
    while (state(r).phase !== "results" && Date.now() < until) {
      const l = live(r);
      if (l && l.world.end > l.world.go + secs(12)) l.world.end = l.world.go + secs(12);
      if (state(r).phase === "playing") runs.add(state(r).run);
      await advance(r, ROOM_TICK_MS);
    }
    const after = state(r);
    expect(after.phase).toBe("results");
    expect([...runs]).toEqual([1, 2, 3]);
    expect(live(r)).toBeNull();
    expect(after.startAt).toBeNull();
    expect(after.timer).toBeNull();
    const res = after.results!;
    expect(res.solo).toBe(true);
    expect(res.rows).toHaveLength(4);
    expect(res.holes).toEqual(after.holes);
    expect(res.pars).toHaveLength(3);
    for (const row of res.rows) expect(row.holes).toHaveLength(3);
    const annRow = res.rows.find((row) => row.id === ann.you)!;
    expect(annRow.holes.every((h) => h.why === "time" && h.strokes === 0)).toBe(true);
    // No win in solo, whoever came first.
    expect(after.players.every((p) => p.wins === 0)).toBe(true);
    if (res.winnerId) expect(logged(r, `${res.rows[0].name} wins match 1`)).toBe(true);
    // The autos stay through the results, and go back in the lobby.
    expect(after.players.filter((p) => p.auto)).toHaveLength(3);
    await r.say(ann, { t: "lobby" });
    expect(state(r).phase).toBe("lobby");
    expect(state(r).players.map((p) => p.name)).toEqual(["Ann"]);
    expect(state(r).players[0].slot).toBe(-1);
    expect(state(r).results).toBeNull();
  });

  it("play again from the results starts a new match with fresh autos", async () => {
    const { r, ws } = await room(["Ann"], { holes: 3 });
    await start(r, ws[0]);
    state(r).holeNo = state(r).holes.length - 1;
    await timeUp(r);
    await advance(r, SCORECARD_MS + 100);
    expect(state(r).phase).toBe("results");
    await start(r, ws[0]);
    expect(state(r).match).toBe(2);
    expect(state(r).players.filter((p) => p.auto)).toHaveLength(3);
    expect(state(r).players).toHaveLength(4);
    expect(state(r).card).toEqual({});
  });
});

describe("putts", () => {
  /** Ann and Bob, no CPUs, past the countdown. */
  async function duel() {
    const { r, ws } = await room(["Ann", "Bob"]);
    await start(r, ws[0]);
    await pastCountdown();
    return { r, ann: ws[0], bob: ws[1] };
  }

  /** The world as the room has it, stepped on with Ann's putt at tick `k`, to `to`. */
  function replay(w: World, slot: number, k: number, to: number, a: number, p: number): World {
    const c = cloneWorld(w);
    while (c.tick < k) stepWorld(c);
    expect(putt(c, slot, a, p)).toBe(true);
    while (c.tick < to) stepWorld(c);
    return c;
  }

  it("plays a putt on the tick it was stamped with, and the next frame shows it", async () => {
    const { r, ann } = await duel();
    const slot = slotOf(r, ann);
    const k = world(r).tick + 2;
    const before = cloneWorld(world(r));
    const seen = frames(ann).length;
    await r.say(ann, { t: "putt", k, a: 0.4, p: 0.5, n: 1 });
    expect(ballOf(r, ann).strokes).toBe(0);
    await wait(ROOM_TICK_MS * 2);
    const news = frames(ann).slice(seen);
    const f = news.find((fr) => fr.e.some((e) => e[0] === EV_PUTT && e[1] === slot))!;
    expect(f).toBeDefined();
    const mine = inFrame(f, slot)!;
    expect(mine[8]).toBe(1); // strokes
    const c = replay(before, slot, k, f.k, 0.4, 0.5);
    expect(mine[1]).toBeCloseTo(c.balls[slot]!.x, 1);
    expect(mine[2]).toBeCloseTo(c.balls[slot]!.y, 1);
    expect(nos(ann)).toHaveLength(0);
  });

  it("plays a putt for a tick already gone on the next step", async () => {
    const { r, ann } = await duel();
    const slot = slotOf(r, ann);
    const now = world(r).tick;
    const before = cloneWorld(world(r));
    await r.say(ann, { t: "putt", k: now - 20, a: 1, p: 0.3, n: 1 });
    await wait(ROOM_TICK_MS);
    const f = frames(ann).at(-1)!;
    const c = replay(before, slot, now, f.k, 1, 0.3);
    expect(inFrame(f, slot)![1]).toBeCloseTo(c.balls[slot]!.x, 1);
  });

  it("plays a putt stamped far ahead now", async () => {
    const { r, ann } = await duel();
    await r.say(ann, { t: "putt", k: world(r).tick + secs(30), a: 1, p: 0.3, n: 1 });
    await wait(ROOM_TICK_MS);
    expect(ballOf(r, ann).strokes).toBe(1);
  });

  it("refuses a putt before the hole opens, with a reason, to its sender only", async () => {
    const { r, ws } = await room(["Ann", "Bob"]);
    const [ann, bob] = ws;
    await start(r, ann);
    await r.say(ann, { t: "putt", k: world(r).tick, a: 0, p: 0.5, n: 1 });
    await wait(ROOM_TICK_MS);
    expect(nos(ann)).toEqual([{ t: "no", n: 1, why: "The hole opens in a moment" }]);
    expect(nos(bob)).toHaveLength(0);
    expect(ballOf(r, ann).strokes).toBe(0);
  });

  it("refuses a putt while the ball is still moving", async () => {
    const { r, ann, bob } = await duel();
    const k = world(r).tick;
    await r.say(ann, { t: "putt", k, a: 0, p: 0.6, n: 1 });
    await r.say(ann, { t: "putt", k: k + 1, a: 0, p: 0.6, n: 2 });
    await wait(ROOM_TICK_MS);
    expect(nos(ann)).toEqual([{ t: "no", n: 2, why: "Your ball is still moving" }]);
    expect(nos(bob)).toHaveLength(0);
    expect(ballOf(r, ann).strokes).toBe(1);
  });

  it("ignores nonsense and answers a watcher", async () => {
    const { r, ann } = await duel();
    for (const m of [
      { k: "soon", a: 0, p: 0.5, n: 1 },
      { k: world(r).tick, a: null, p: 0.5, n: 1 },
      { k: world(r).tick, a: 0, p: Infinity, n: 1 },
      { k: world(r).tick, a: 0, p: 0.5 },
    ]) {
      await r.say(ann, { t: "putt", ...m });
    }
    await wait(ROOM_TICK_MS);
    expect(ballOf(r, ann).strokes).toBe(0);
    const cara = await r.connect("Cara");
    expect(player(r, cara).spectator).toBe(true);
    await r.say(cara, { t: "putt", k: world(r).tick, a: 0, p: 0.5, n: 1 });
    expect(nos(cara)[0].why).toMatch(/next match/);
  });

  it("drops a flood of messages", async () => {
    const { r, ann } = await duel();
    for (let i = 0; i < 200; i++) await r.say(ann, { t: "putt", k: world(r).tick + 60, a: 0, p: 0.5, n: i + 1 });
    // A few were queued or refused; most never reached the game.
    expect(nos(ann).length + live(r)!.queues[slotOf(r, ann)].length).toBeLessThan(40);
  });
});

describe("frames", () => {
  it("go every room tick while a ball moves, and every half second at rest", async () => {
    const { r, ws } = await room(["Ann", "Bob"]);
    const [ann] = ws;
    await start(r, ann);
    let seen = frames(ann).length;
    await wait(1000);
    const resting = frames(ann).length - seen;
    expect(resting).toBeGreaterThanOrEqual(1);
    expect(resting).toBeLessThanOrEqual(3);
    await pastCountdown();
    await r.say(ann, { t: "putt", k: world(r).tick, a: 0, p: 0.4, n: 1 });
    seen = frames(ann).length;
    await wait(500);
    expect(frames(ann).length - seen).toBeGreaterThanOrEqual(9);
    for (const f of frames(ann)) expect(f.r).toBe(state(r).run);
  });

  it("the welcome carries the world without its events", async () => {
    const { r, ws } = await room(["Ann", "Bob"]);
    await start(r, ws[0]);
    await wait(500);
    const cara = await r.connect("Cara");
    const w = cara.last("welcome") as { snap: FrameMsg };
    expect(w.snap.r).toBe(state(r).run);
    expect(w.snap.k).toBe(world(r).tick);
    expect(w.snap.e).toEqual([]);
    expect(w.snap.b.length).toBe(2 * BALL_FIELDS);
  });
});

describe("the card and the scorecard", () => {
  it("writes each golfer's hole with why it ended; limits score the stroke limit plus 2", async () => {
    const { r, ws } = await room(["Ann", "Bob", "Cara"]);
    const [ann, bob, cara] = ws;
    await start(r, ann);
    await pastCountdown();
    const hole = world(r).hole;
    const go = world(r).go;
    sink(world(r), slotOf(r, ann), 2);
    // Bob's last stroke, a tap that stays near the tee.
    ballOf(r, bob).strokes = hole.strokeLimit - 1;
    await r.say(bob, { t: "putt", k: world(r).tick, a: 0, p: 0.01, n: 1 });
    await wait(2000);
    expect(state(r).phase).toBe("playing");
    const sank = ballOf(r, ann).done;
    const ticks = await timeUp(r);
    const s = state(r);
    expect(s.phase).toBe("scorecard");
    const limit = hole.strokeLimit + PENALTY_STROKES;
    expect(s.card[ann.you]).toEqual([{ score: 2, strokes: 2, why: "holed", ticks: sank - go }]);
    expect(s.card[bob.you]).toEqual([{ score: limit, strokes: hole.strokeLimit, why: "strokes", ticks }]);
    expect(s.card[cara.you]).toEqual([{ score: limit, strokes: 0, why: "time", ticks }]);
  });

  it("pauses 8 s on the scorecard, then the next hole starts with a higher run", async () => {
    const { r, ws } = await room(["Ann", "Bob"], { holes: 3 });
    await start(r, ws[0]);
    const run = state(r).run;
    await timeUp(r);
    const s = state(r);
    expect(s.phase).toBe("scorecard");
    expect(s.phaseDeadline).toBe(s.timer!.at);
    expect(s.timer!.at - Date.now()).toBeGreaterThan(SCORECARD_MS - 200);
    expect(s.timer!.at - Date.now()).toBeLessThanOrEqual(SCORECARD_MS);
    expect(s.saved).toBeNull();
    expect(s.startAt).toBeNull();
    expect(live(r)).toBeNull();
    expect(r.storage.alarm()).toBe(s.timer!.at);
    await advance(r, SCORECARD_MS - 300);
    expect(state(r).phase).toBe("scorecard");
    await advance(r, 400);
    expect(state(r).phase).toBe("playing");
    expect(state(r).holeNo).toBe(1);
    expect(state(r).run).toBe(run + 1);
    expect(world(r).hole.index).toBe(state(r).holes[1]);
    expect(frames(ws[0]).at(-1)!.r).toBe(run + 1);
  });
});

describe("away", () => {
  it("counts down when everyone still playing has gone, stops when one is back, and retires them when it runs out", async () => {
    const { r, ws } = await room(["Ann", "Bob"]);
    const [ann, bob] = ws;
    await start(r, ann);
    const cara = await r.connect("Cara"); // watching: keeps the loop going
    await pastCountdown();
    await r.drop(ann);
    expect(state(r).awayAt).toBeNull();
    await r.drop(bob);
    const at = state(r).awayAt!;
    expect(at).not.toBeNull();
    expect(Math.abs(at - (Date.now() + AWAY_MS))).toBeLessThan(200);
    expect((cara.last("state") as { state: GameState }).state.awayAt).toBe(at);

    await wait(3000);
    const bob2 = await r.connect("Bob");
    expect(state(r).awayAt).toBeNull();
    expect(state(r).phase).toBe("playing");
    await r.drop(bob2);
    expect(state(r).awayAt).not.toBeNull();
    await wait(AWAY_MS + 500);
    const s = state(r);
    expect(s.phase).toBe("scorecard");
    const ids = s.players.filter((p) => !p.spectator).map((p) => p.id);
    for (const id of ids) expect(s.card[id][0].why).toBe("away");
    expect(s.awayAt).toBeNull();
  });

  it("isn't counted while a CPU is still playing", async () => {
    const { r, ws } = await room(["Ann", "Bob"]);
    await r.say(ws[0], { t: "addCpu", level: "easy" });
    await start(r, ws[0]);
    await r.drop(ws[1]);
    await r.connect("Cara");
    await r.drop(ws[0]);
    expect(state(r).awayAt).toBeNull();
  });
});

describe("leaving", () => {
  it("takes the ball, the row and the slot; the last human leaving ends the match", async () => {
    const { r, ws } = await room(["Ann", "Bob", "Dan"], { holes: 3 });
    const [ann, bob, dan] = ws;
    await r.say(ann, { t: "addCpu", level: "easy" });
    await start(r, ann);
    const danSlot = slotOf(r, dan);
    await r.say(dan, { t: "leave" });
    expect(world(r).balls[danSlot]).toBeNull();
    expect(state(r).players.some((p) => p.name === "Dan")).toBe(false);
    expect(live(r)!.golfers.filter(Boolean)).toHaveLength(1);

    await timeUp(r);
    expect(state(r).phase).toBe("scorecard");
    expect(Object.keys(state(r).card)).toHaveLength(3);
    expect(state(r).card[dan.you]).toBeUndefined();
    const bobId = bob.you;
    await r.say(bob, { t: "leave" });
    expect(state(r).card[bobId]).toBeUndefined();
    expect(Object.keys(state(r).card)).toHaveLength(2);

    await advance(r, SCORECARD_MS + 100);
    expect(state(r).phase).toBe("playing");
    expect(world(r).balls.filter(Boolean)).toHaveLength(2);
    await r.say(ann, { t: "leave" });
    expect(state(r).phase).toBe("lobby");
    expect(live(r)).toBeNull();
    expect(state(r).players.every((p) => p.slot === -1)).toBe(true);
    expect(logged(r, "Nobody is left playing")).toBe(true);
  });

  it("ends the hole if everyone left in it is done", async () => {
    const { r, ws } = await room(["Ann", "Bob"]);
    await start(r, ws[0]);
    await pastCountdown();
    sink(world(r), slotOf(r, ws[0]), 3);
    await wait(500);
    expect(state(r).phase).toBe("playing");
    await r.say(ws[1], { t: "leave" });
    expect(state(r).phase).toBe("scorecard");
    expect(state(r).card[ws[0].you][0].why).toBe("holed");
  });
});

describe("a restart mid-hole", () => {
  it("builds the world again from the checkpoint and the clock carries on", async () => {
    const { r, ws } = await room(["Ann", "Bob"]);
    const [ann] = ws;
    await start(r, ann);
    await pastCountdown();
    await r.say(ann, { t: "putt", k: world(r).tick, a: 0.2, p: 0.4, n: 1 });
    await wait(5000);
    const saved = state(r).saved!;
    expect(saved.k).toBeGreaterThan(COUNTDOWN_TICKS);
    const run = state(r).run;
    const slot = slotOf(r, ann);
    const annBall = inFrame(saved as FrameMsg, slot)!;
    expect(annBall[8]).toBe(1);

    const r2 = await r.restart();
    expect(live(r2)).toBeNull();
    const ann2 = await r2.connect("Ann");
    const s = state(r2);
    expect(s.phase).toBe("playing");
    expect(s.run).toBe(run + 1);
    expect(world(r2).tick).toBe(saved.k);
    expect(s.startAt).toBe(Date.now() - ticksToMs(saved.k));
    const b = world(r2).balls[slot]!;
    expect(b.strokes).toBe(1);
    expect(b.x).toBe(annBall[1]);
    expect(b.y).toBe(annBall[2]);
    expect(world(r2).balls.filter(Boolean)).toHaveLength(2);
    expect(logged(r2, "The server restarted")).toBe(true);
    expect((ann2.last("welcome") as { snap: FrameMsg }).snap.r).toBe(run + 1);
    expect(frames(ann2).at(-1)!.r).toBe(run + 1);

    await wait(1000);
    expect(world(r2).tick).toBeGreaterThanOrEqual(saved.k + TICK_HZ - 6);
    expect(world(r2).tick).toBeLessThanOrEqual(saved.k + TICK_HZ + 6);
  });

  it("starts the hole again with no checkpoint", async () => {
    const { r, ws } = await room(["Ann", "Bob"]);
    await start(r, ws[0]);
    state(r).saved = null;
    await r.say(ws[0], { t: "chat", text: "hi" }); // a chat line saves the state
    const r2 = await r.restart();
    expect(state(r2).saved).toBeNull();
    await r2.connect("Ann");
    expect(state(r2).phase).toBe("playing");
    expect(world(r2).tick).toBe(0);
    expect(logged(r2, "starts again")).toBe(true);
  });
});

describe("the results", () => {
  /** Jump to the match's last hole. */
  async function lastHole(r: R) {
    state(r).holeNo = state(r).holes.length - 1;
  }

  it("counts a clear win and names the winner", async () => {
    const { r, ws } = await room(["Ann", "Bob"], { holes: 3 });
    const [ann, bob] = ws;
    await start(r, ann);
    await lastHole(r);
    await pastCountdown();
    sink(world(r), slotOf(r, ann), 2);
    await wait(500);
    await timeUp(r);
    await advance(r, SCORECARD_MS + 100);
    const s = state(r);
    expect(s.phase).toBe("results");
    expect(s.results!.winnerId).toBe(ann.you);
    expect(s.results!.solo).toBe(false);
    expect(player(r, ann).wins).toBe(1);
    expect(player(r, bob).wins).toBe(0);
    expect(logged(r, "Ann wins match 1")).toBe(true);
  });

  it("a full tie shares first place, with no winner and no win", async () => {
    const { r, ws } = await room(["Ann", "Bob"], { holes: 3 });
    await start(r, ws[0]);
    await lastHole(r);
    await timeUp(r);
    await advance(r, SCORECARD_MS + 100);
    const res = state(r).results!;
    expect(res.winnerId).toBeNull();
    expect(res.rows.map((row) => row.place)).toEqual([1, 1]);
    expect(state(r).players.every((p) => p.wins === 0)).toBe(true);
    expect(logged(r, "share first place")).toBe(true);
  });

  it("a newcomer mid-match watches, and plays the next match", async () => {
    const { r, ws } = await room(["Ann", "Bob"], { holes: 3 });
    await start(r, ws[0]);
    const cara = await r.connect("Cara");
    const p: PlayerState = player(r, cara);
    expect(p.spectator).toBe(true);
    expect(p.slot).toBe(-1);
    expect(world(r).balls.filter(Boolean)).toHaveLength(2);
    await lastHole(r);
    await timeUp(r);
    await advance(r, SCORECARD_MS + 100);
    expect(state(r).phase).toBe("results");
    expect(state(r).results!.rows).toHaveLength(2);
    await start(r, ws[0]);
    expect(player(r, cara).spectator).toBe(false);
    expect(player(r, cara).slot).toBeGreaterThanOrEqual(0);
    expect(world(r).balls.filter(Boolean)).toHaveLength(3);
  });
});
