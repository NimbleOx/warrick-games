// The real room (the kit's Room and this game's GameRoom) with fake sockets and storage, on three
// copies of the test level (everyone holding right finishes it, whatever the physics): starting
// (together and solo), frames and inputs, clearing levels and moving on, best times, how far the
// room has got, the results, joining, leaving and dropping out mid-level, a deploy and a
// hibernation, and the limits on restarts, pings, level picks and CPUs.
import { internals, openRoom, type FakeSocket, type TestRoom } from "@warrick/kit/testing/room";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AWAY_MS, CLEARED_MS, IN_LEFT, IN_RIGHT, PING_MS, ROOM_TICK_MS } from "../src/shared/constants";
import { TEST_LEVEL } from "../src/shared/levels/test-level";
import { bestKey, type Frame, type GameState, type Snapshot } from "../src/shared/protocol";
import { RESTART_MS, setLevelsForTest, type Live } from "../src/worker/game";
import { GameRoom } from "../src/worker/room";

const LEVELS = ["one", "two", "three"].map((id, i) => ({ ...TEST_LEVEL, id, name: `Test ${i + 1}` }));

beforeEach(() => {
  setLevelsForTest(LEVELS);
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000_000_000);
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  setLevelsForTest(null);
});

type R = TestRoom<GameRoom>;

const state = (r: R) => internals<GameState, Live>(r.room).state!;
const live = (r: R) => internals<GameState, Live>(r.room).live;
const world = (r: R) => live(r)!.world;
const logged = (r: R, text: string) => internals(r.room).log.some((e) => e.text.includes(text));
const player = (r: R, ws: FakeSocket) => state(r).players.find((p) => p.id === ws.you)!;
const frames = (ws: FakeSocket) => ws.all("f") as unknown as Frame[];
const runs = (ws: FakeSocket) => ws.all("run") as unknown as { snap: Snapshot; state: GameState; now: number }[];
const errors = (ws: FakeSocket) => ws.all("error").map((m) => m.message as string);
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

/** A room with these players (the first is the host). */
async function room(names: string[]) {
  const r = await openRoom(GameRoom);
  const ws: FakeSocket[] = [];
  for (const n of names) ws.push(await r.connect(n));
  return { r, ws };
}

/** Run the alarm once its time has come (the tick loop runs on meanwhile). */
async function alarm(r: R) {
  const at = r.storage.alarm()!;
  if (at > Date.now()) await wait(at - Date.now());
  await r.room.alarm();
}

/** This player's characters hold `bits` from now on. */
async function hold(r: R, ws: FakeSocket, bits: number) {
  const s = state(r);
  await r.say(ws, { t: "in", run: s.run, k: world(r).tick, b: s.solo ? [bits, bits] : [bits] });
}

/** Everyone playing holds right until the level is cleared. */
async function clearLevel(r: R, ws: FakeSocket[]) {
  for (const w of ws) if (player(r, w).slot >= 0) await hold(r, w, IN_RIGHT);
  for (let i = 0; i < 60 && state(r).phase === "playing"; i++) await wait(500);
  expect(state(r).phase).toBe("cleared");
}

describe("starting", () => {
  it("two players start, and the run message already says playing", async () => {
    const { r, ws } = await room(["Ann", "Bob"]);
    const [ann, bob] = ws;
    expect(ann.last("welcome")!.snap).toBeNull();
    await r.say(ann, { t: "start" });
    const s = state(r);
    expect(s.phase).toBe("playing");
    expect(s.run).toBe(1);
    expect(s.count).toBe(2);
    expect(s.solo).toBe(false);
    expect(s.seats).toEqual([ann.you, bob.you]);
    expect([player(r, ann).slot, player(r, bob).slot]).toEqual([0, 1]);
    expect(s.startAt).toBe(Date.now());
    expect(s.why).toBeNull();
    for (const w of ws) {
      const [run] = runs(w);
      expect(run.state.phase).toBe("playing");
      expect(run.state.run).toBe(1);
      expect(run.snap).toMatchObject({ run: 1, level: 0, count: 2, k: 0 });
      expect(run.snap.b).toEqual([0, 0]);
      // The run stands in for the state message.
      expect(w.all("state").filter((m) => (m.state as GameState).run === 1)).toHaveLength(0);
    }
    expect(world(r).chars).toHaveLength(2);
  });

  it("frames carry the run, and both characters go right when both hold right", async () => {
    const { r, ws } = await room(["Ann", "Bob"]);
    const [ann, bob] = ws;
    await r.say(ann, { t: "start" });
    const x0 = world(r).chars.map((c) => c.x);
    await hold(r, ann, IN_RIGHT);
    await hold(r, bob, IN_RIGHT);
    await wait(2500);
    const fs = frames(bob);
    expect(fs.length).toBeGreaterThan(40);
    expect(fs.every((f) => f.run === 1)).toBe(true);
    // Three steps a room tick.
    expect(fs[1].k - fs[0].k).toBe(3);
    expect(fs.at(-1)!.b).toEqual([IN_RIGHT, IN_RIGHT]);
    world(r).chars.forEach((c, i) => expect(c.x).toBeGreaterThan(x0[i] + 20));
    // A welcome mid-level has the run.
    const cat = await r.connect("Cat");
    expect((cat.last("welcome")!.snap as Snapshot).run).toBe(state(r).run);
  });

  it("one player gets a solo run: two characters, two numbers an input", async () => {
    const { r, ws } = await room(["Ann"]);
    const [ann] = ws;
    await r.say(ann, { t: "start" });
    const s = state(r);
    expect(s).toMatchObject({ phase: "playing", solo: true, count: 2, seats: [ann.you, ann.you] });
    expect(player(r, ann).slot).toBe(0);
    // One number is the wrong shape for a solo player.
    await r.say(ann, { t: "in", run: s.run, k: 0, b: [IN_RIGHT] });
    expect(live(r)!.queues[0]).toHaveLength(0);
    await r.say(ann, { t: "in", run: s.run, k: 0, b: [IN_RIGHT, IN_LEFT] });
    expect(live(r)!.queues.map((q) => q.length)).toEqual([1, 1]);
    await r.say(ann, { t: "in", run: s.run, k: 0, b: [IN_RIGHT, IN_RIGHT] });
    await clearLevel(r, ws);
    expect(state(r).best[bestKey("one", 2, true)]).toMatchObject({ names: ["Ann"] });
    expect(state(r).best[bestKey("one", 2, false)]).toBeUndefined();
  });

  it("nobody can add a CPU", async () => {
    const { r, ws } = await room(["Ann"]);
    await r.say(ws[0], { t: "addCpu", level: "normal" });
    expect(errors(ws[0]).at(-1)).toMatch(/no CPU/);
    expect(state(r).players).toHaveLength(1);
  });
});

describe("clearing levels", () => {
  it("clears, keeps the time and stars, and starts the next level after CLEARED_MS", async () => {
    const { r, ws } = await room(["Ann", "Bob"]);
    await r.say(ws[0], { t: "start" });
    await clearLevel(r, ws);
    const s = state(r);
    expect(s.cleared).toMatchObject({ level: 0, count: 2, solo: false, stars: 3, before: null });
    expect(s.cleared!.ticks).toBeGreaterThan(0);
    expect(s.best[bestKey("one", 2, false)]).toEqual({ ticks: s.cleared!.ticks, stars: 3, names: ["Ann", "Bob"] });
    expect(s.reached).toBe(1);
    expect(s.phaseDeadline! - Date.now()).toBeGreaterThan(CLEARED_MS - 1000);
    expect(r.storage.alarm()).toBe(s.phaseDeadline);
    // The last frame says the level is done.
    expect(frames(ws[0]).at(-1)!.e.length).toBeGreaterThan(0);
    const run = s.run;
    await alarm(r);
    expect(state(r)).toMatchObject({ phase: "playing", level: 1, run: run + 1, why: null, cleared: null });
  });

  it("the host moves on sooner with next; nobody else can", async () => {
    const { r, ws } = await room(["Ann", "Bob"]);
    await r.say(ws[0], { t: "start" });
    await clearLevel(r, ws);
    await r.say(ws[1], { t: "next" });
    expect(errors(ws[1]).at(-1)).toMatch(/Only the host/);
    expect(state(r).phase).toBe("cleared");
    await r.say(ws[0], { t: "next" });
    expect(state(r)).toMatchObject({ phase: "playing", level: 1 });
  });

  it("keeps the best time, and only improves it", async () => {
    const { r, ws } = await room(["Ann", "Bob"]);
    const key = bestKey("one", 2, false);
    await r.say(ws[0], { t: "start" });
    await clearLevel(r, ws);
    const first = state(r).best[key].ticks;
    // Pretend the room once did it far quicker: a slower time doesn't replace it.
    state(r).best[key] = { ticks: 5, stars: 3, names: ["Zed", "Yan"] };
    await r.say(ws[0], { t: "level", i: 0 });
    await clearLevel(r, ws);
    expect(state(r).cleared!.before).toBe(5);
    expect(state(r).best[key]).toEqual({ ticks: 5, stars: 3, names: ["Zed", "Yan"] });
    // And one far slower is beaten.
    state(r).best[key] = { ticks: first + 10_000, stars: 1, names: ["Zed", "Yan"] };
    await r.say(ws[0], { t: "level", i: 0 });
    await clearLevel(r, ws);
    expect(state(r).cleared!.before).toBe(first + 10_000);
    expect(state(r).best[key].names).toEqual(["Ann", "Bob"]);
  });

  it("reached moves on and gates the level list, which only the host picks from", async () => {
    const { r, ws } = await room(["Ann", "Bob"]);
    const [ann, bob] = ws;
    await r.say(ann, { t: "level", i: 1 });
    expect(errors(ann).at(-1)).toMatch(/levels before it/);
    await r.say(bob, { t: "level", i: 0 });
    expect(errors(bob).at(-1)).toMatch(/Only the host picks the level/);
    await r.say(ann, { t: "level", i: 7 });
    expect(errors(ann).at(-1)).toMatch(/no such level/);
    await r.say(ann, { t: "start" });
    await clearLevel(r, ws);
    expect(state(r).reached).toBe(1);
    // Mid-level and after one, a pick starts it now.
    await r.say(ann, { t: "level", i: 1 });
    expect(state(r)).toMatchObject({ phase: "playing", level: 1, why: { kind: "picked", name: "Ann" } });
    expect(logged(r, "Ann picked level 2")).toBe(true);
    await r.say(ann, { t: "level", i: 2 });
    expect(errors(ann).at(-1)).toMatch(/levels before it/);
    await r.say(bob, { t: "level", i: 0 });
    expect(errors(bob).at(-1)).toMatch(/Only the host/);
  });

  it("after the last level come the results, and from there the lobby or another go", async () => {
    const { r, ws } = await room(["Ann", "Bob"]);
    const [ann] = ws;
    await r.say(ann, { t: "start" });
    for (let level = 0; level < 3; level++) {
      expect(state(r).level).toBe(level);
      await clearLevel(r, ws);
      await r.say(ann, { t: "next" });
    }
    const s = state(r);
    expect(s.phase).toBe("results");
    expect(s.reached).toBe(2);
    expect(Object.keys(s.best).sort()).toEqual(["one:2", "three:2", "two:2"]);
    expect(live(r)).toBeNull();
    // Another go from the results starts at the first level; a pick plays any.
    await r.say(ann, { t: "level", i: 2 });
    expect(state(r)).toMatchObject({ phase: "playing", level: 2 });
    await clearLevel(r, ws);
    await alarm(r);
    expect(state(r).phase).toBe("results");
    await r.say(ann, { t: "lobby" });
    expect(state(r)).toMatchObject({ phase: "lobby", seats: [], reached: 2 });
    await r.say(ann, { t: "start" });
    expect(state(r)).toMatchObject({ phase: "playing", level: 0 });
  });
});

describe("players coming and going", () => {
  it("a third joining mid-level restarts it for 3, leaving restarts it for 2, a fifth watches", async () => {
    const { r, ws } = await room(["Ann", "Bob"]);
    await r.say(ws[0], { t: "start" });
    const cat = await r.connect("Cat");
    expect(state(r)).toMatchObject({ count: 3, run: 2, why: { kind: "joined", name: "Cat" } });
    expect(player(r, cat).slot).toBe(2);
    expect(runs(ws[0]).at(-1)!.snap.count).toBe(3);
    expect(runs(ws[0]).at(-1)!.state.why).toEqual({ kind: "joined", name: "Cat" });
    await r.say(cat, { t: "leave" });
    expect(state(r)).toMatchObject({ count: 2, run: 3, why: { kind: "left", name: "Cat" } });
    const more = [await r.connect("Dee"), await r.connect("Eve")];
    expect(state(r).count).toBe(4);
    const run = state(r).run;
    const fay = await r.connect("Fay");
    expect(player(r, fay)).toMatchObject({ spectator: true, slot: -1 });
    expect(state(r).run).toBe(run);
    // A seat comes free: the watcher has it in the next run.
    await r.say(more[0], { t: "leave" });
    expect(state(r).count).toBe(4);
    expect(player(r, fay)).toMatchObject({ spectator: false, slot: 3 });
  });

  it("joining while a level shows cleared seats them from the next level", async () => {
    const { r, ws } = await room(["Ann", "Bob"]);
    await r.say(ws[0], { t: "start" });
    await clearLevel(r, ws);
    const cat = await r.connect("Cat");
    expect(player(r, cat)).toMatchObject({ spectator: false, slot: -1 });
    expect(state(r).phase).toBe("cleared");
    await r.say(ws[0], { t: "next" });
    expect(state(r).count).toBe(3);
    expect(player(r, cat).slot).toBe(2);
  });

  it("down to one mid-level goes solo; down to none, back to the lobby", async () => {
    const { r, ws } = await room(["Ann", "Bob"]);
    const [ann, bob] = ws;
    await r.say(ann, { t: "start" });
    await r.say(bob, { t: "leave" });
    expect(state(r)).toMatchObject({ phase: "playing", solo: true, count: 2, seats: [ann.you, ann.you], why: { kind: "left" } });
    await r.say(ann, { t: "leave" });
    expect(state(r).phase).toBe("lobby");
  });

  it("dropping out briefly restarts nothing; too long restarts without them; back restarts with them", async () => {
    const { r, ws } = await room(["Ann", "Bob", "Cat"]);
    const [ann, bob] = ws;
    await r.say(ann, { t: "start" });
    await hold(r, bob, IN_RIGHT);
    await r.drop(bob);
    const p = player(r, bob);
    expect(p.awaySince).toBe(Date.now());
    expect(r.storage.alarm()).toBe(Date.now() + AWAY_MS);
    // Their character stands still.
    const x = world(r).chars[p.slot].x;
    await wait(3000);
    expect(world(r).chars[p.slot].x).toBeCloseTo(x, 0);
    const bob2 = await r.connect("Bob");
    expect(player(r, bob2).awaySince).toBeNull();
    expect(state(r)).toMatchObject({ run: 1, count: 3 });

    await r.drop(bob2);
    await alarm(r);
    expect(state(r)).toMatchObject({ run: 2, count: 2, why: { kind: "away", name: "Bob" } });
    expect(player(r, bob2)).toMatchObject({ slot: -1, awaySince: null, spectator: false });
    expect(logged(r, "Bob dropped out")).toBe(true);
    const bob3 = await r.connect("Bob");
    expect(state(r)).toMatchObject({ run: 3, count: 3, why: { kind: "back", name: "Bob" } });
    expect(player(r, bob3).slot).toBe(1);
  });

  it("with nobody here the clock stops, and nobody is sat out for it", async () => {
    const { r, ws } = await room(["Ann", "Bob"]);
    const [ann, bob] = ws;
    await r.say(ann, { t: "start" });
    await wait(2000);
    const tick = world(r).tick;
    await r.drop(bob);
    await wait(1000);
    await r.drop(ann);
    await wait(60_000);
    // Nobody is here: the alarm waits.
    await r.room.alarm();
    expect(state(r).run).toBe(1);
    const ann2 = await r.connect("Ann");
    expect(state(r).run).toBe(1);
    // Bob's wait starts again now that someone is here.
    expect(player(r, bob).awaySince).toBe(Date.now());
    await wait(ROOM_TICK_MS * 2);
    expect(world(r).tick).toBeLessThan(tick + 60 + 20);
    expect(player(r, ann2).awaySince).toBeNull();
  });
});

describe("restarts, pings and the room restarting", () => {
  it("anyone playing restarts, once every few seconds in the room; watchers can't", async () => {
    const { r, ws } = await room(["Ann", "Bob", "Cat", "Dee", "Eve"]);
    const [ann, bob] = ws;
    await r.say(ann, { t: "start" });
    await r.say(bob, { t: "restart" });
    expect(state(r)).toMatchObject({ run: 2, why: { kind: "restart", name: "Bob" } });
    expect(logged(r, "Bob restarted the level")).toBe(true);
    await r.say(ann, { t: "restart" });
    expect(state(r).run).toBe(2);
    expect(errors(ann).at(-1)).toMatch(/only just restarted/);
    await r.say(ws[4], { t: "restart" });
    expect(errors(ws[4]).at(-1)).toMatch(/Only the players/);
    await wait(RESTART_MS);
    await r.say(ann, { t: "restart" });
    expect(state(r).run).toBe(3);
  });

  it("a ping reaches everyone, once every PING_MS each", async () => {
    const { r, ws } = await room(["Ann", "Bob"]);
    const [ann, bob] = ws;
    await r.say(ann, { t: "start" });
    await r.say(bob, { t: "here" });
    expect(ann.last("here")).toEqual({ t: "here", slot: 1, id: bob.you });
    await r.say(bob, { t: "here" });
    await r.say(ann, { t: "here" });
    expect(ann.all("here")).toHaveLength(2);
    await wait(PING_MS);
    await r.say(bob, { t: "here" });
    expect(bob.all("here")).toHaveLength(3);
  });

  it("drops inputs from another run and nonsense", async () => {
    const { r, ws } = await room(["Ann", "Bob"]);
    const [ann] = ws;
    await r.say(ann, { t: "start" });
    const q = () => live(r)!.queues[0];
    await r.say(ann, { t: "in", run: 0, k: 0, b: [IN_RIGHT] });
    await r.say(ann, { t: "in", run: 1, k: 10_000, b: [IN_RIGHT] });
    await r.say(ann, { t: "in", run: 1, k: 0, b: [64] });
    await r.say(ann, { t: "in", run: 1, k: 0, b: [IN_RIGHT, IN_RIGHT] });
    await r.say(ann, { t: "in", run: 1, k: 0.5, b: [IN_RIGHT] });
    await r.say(ann, { t: "in", run: 1, k: 0, b: "2" });
    expect(q()).toHaveLength(0);
    for (let i = 0; i < 100; i++) await r.say(ann, { t: "in", run: 1, k: 50, b: [i % 2 ? IN_RIGHT : 0] });
    expect(q().length).toBeLessThanOrEqual(64);
  });

  it("a deploy keeps reached and best, and the first hello starts the level again", async () => {
    let { r, ws } = await room(["Ann", "Bob"]);
    await r.say(ws[0], { t: "start" });
    await clearLevel(r, ws);
    await r.say(ws[0], { t: "next" });
    const before = structuredClone(state(r));
    r = await r.restart();
    expect(live(r)).toBeNull();
    const ann = await r.connect("Ann");
    const s = state(r);
    expect(s).toMatchObject({
      phase: "playing",
      level: 1,
      reached: 1,
      best: before.best,
      run: before.run + 1,
      why: { kind: "deploy" },
    });
    // Bob isn't back yet, but he has his seat while he comes back.
    expect(s.count).toBe(2);
    expect(s.players.find((p) => p.name === "Bob")!.awaySince).toBe(Date.now());
    expect((ann.last("welcome")!.snap as Snapshot).run).toBe(s.run);
    const bob = await r.connect("Bob");
    expect(state(r).run).toBe(s.run);
    expect(player(r, bob).awaySince).toBeNull();
    // And the loop runs again.
    await hold(r, ann, IN_RIGHT);
    await wait(500);
    expect(frames(bob).length).toBeGreaterThan(5);
  });

  it("an input after a restart also starts the level again", async () => {
    let { r, ws } = await room(["Ann", "Bob"]);
    await r.say(ws[0], { t: "start" });
    r = await r.wake();
    expect(live(r)).toBeNull();
    await r.say(ws[0], { t: "in", run: 1, k: 0, b: [IN_RIGHT] });
    expect(state(r)).toMatchObject({ phase: "playing", run: 2, why: { kind: "deploy" } });
    expect(runs(ws[1]).at(-1)!.snap.run).toBe(2);
  });

  it("hibernating while a level shows cleared loses nothing", async () => {
    let { r, ws } = await room(["Ann", "Bob"]);
    await r.say(ws[0], { t: "start" });
    await clearLevel(r, ws);
    const before = structuredClone(state(r));
    r = await r.wake();
    expect(state(r)).toEqual(before);
    await alarm(r);
    expect(state(r)).toMatchObject({ phase: "playing", level: 1, run: before.run + 1 });
  });
});
