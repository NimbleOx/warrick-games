// The real room (the kit's Room and this game's GameRoom) with fake sockets and storage: a solo
// start with fillers, a whole match round by round to its results, inputs, frames and welcomes,
// a restart mid-round, leaving and joining mid-match, and fill Off. The seeds are pinned (the
// game's `seeds` seam), and rounds that need a given outcome are decided by the test, so nothing
// here assumes what a CPU does.
import { mulberry32 } from "@warrick/kit/shared/rng";
import { internals, openRoom, type FakeSocket, type TestRoom } from "@warrick/kit/testing/room";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  COUNTDOWN_TICKS,
  INTERVAL_MS,
  LINGER_TICKS,
  MAX_RUNNERS,
  ROOM_TICK_MS,
  STEPS_PER_ROOM_TICK,
  TICK_HZ,
} from "../src/shared/constants";
import { RUNNER_FIELDS, type Frame, type GameState, type PlayerState } from "../src/shared/protocol";
import { DONE, EV_GO, EV_JUMP, IN_JUMP, IN_RIGHT } from "../src/shared/sim";
import { INPUT_WINDOW_TICKS, MAX_QUEUE, seeds, type Live } from "../src/worker/game";
import { GameRoom } from "../src/worker/room";

const realNext = seeds.next;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000_000_000);
  const rng = mulberry32(12345);
  seeds.next = () => Math.floor(rng() * 2 ** 32);
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  seeds.next = realNext;
});

type R = TestRoom<GameRoom>;

const state = (r: R) => internals<GameState, Live>(r.room).state!;
const live = (r: R) => internals<GameState, Live>(r.room).live;
const world = (r: R) => live(r)!.world;
const logged = (r: R, text: string) => internals(r.room).log.some((e) => e.text.includes(text));
const player = (r: R, ws: FakeSocket) => state(r).players.find((p) => p.id === ws.you)!;
const runnerOf = (r: R, ws: FakeSocket) => world(r).runners[player(r, ws).slot]!;
const fillers = (r: R) => state(r).players.filter((p) => p.filler);
const frames = (ws: FakeSocket) => ws.all("f") as unknown as Frame[];
const looping = (r: R) => (r.room as unknown as { looping: boolean }).looping;
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const ms = (ticks: number) => (ticks * 1000) / TICK_HZ;
/** The countdown, and a room tick more. */
const pastCountdown = () => wait(ms(COUNTDOWN_TICKS) + ROOM_TICK_MS);
const runnersIn = (f: Frame) => f.r.length / RUNNER_FIELDS;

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
  expect(state(r).phase).toBe("racing");
}

/**
 * Decide the round now: the runners in `first` (slots; the rest of the grid after them) take the
 * places in that order, and the round plays out its last moment.
 */
async function decide(r: R, first: number[] = []) {
  const w = world(r);
  const order = [...first, ...state(r).grid.filter((s) => !first.includes(s) && w.runners[s])];
  order.slice(0, w.quota).forEach((slot, i) => {
    const runner = w.runners[slot]!;
    runner.finish = w.tick;
    runner.place = i + 1;
    runner.mode = DONE;
  });
  // The rest by how far they got, in the same order (a runner standing still keeps it).
  order.slice(w.quota).forEach((slot, i) => (w.runners[slot]!.far = w.course.finishX - 100 - i * 10));
  w.finished = w.quota;
  w.end = w.tick;
  await wait(ms(LINGER_TICKS) + 2 * ROOM_TICK_MS);
}

/** The interval runs out, and the room's alarm starts the next round. */
async function nextRound(r: R) {
  expect(state(r).phase).toBe("interval");
  expect(r.storage.alarm()).toBe(state(r).timer!.at);
  await wait(INTERVAL_MS);
  await r.room.alarm();
  expect(state(r).phase).toBe("racing");
}

describe("starting", () => {
  it("starts solo with the field filled to 8, and sends frames", async () => {
    const { r, ws } = await room(["Ann"], { cpuLevel: "hard" });
    const [ann] = ws;
    expect(ann.last("welcome")!.snap).toBeNull();
    await start(r, ann);
    const s = state(r);
    expect(s.players).toHaveLength(MAX_RUNNERS);
    expect(fillers(r)).toHaveLength(7);
    expect(fillers(r).every((p) => p.cpu === "hard" && !p.connected)).toBe(true);
    expect(new Set(s.players.map((p) => p.name)).size).toBe(8);
    expect(new Set(s.players.map((p) => p.color)).size).toBe(8);
    expect(s.players.map((p) => p.slot).sort()).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(s.players.every((p) => p.out === -1)).toBe(true);
    expect(s.match).toBe(1);
    expect(s.round).toBe(0);
    expect(s.plan).toEqual([5, 3, 1]);
    expect(s.run).toBe(1);
    expect(s.course!.ids.length).toBeGreaterThan(0);
    expect([...s.grid].sort()).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(s.startAt).toBe(Date.now());
    expect(s.timer).toBeNull();
    expect(world(r).runners.filter(Boolean)).toHaveLength(8);
    expect(world(r).quota).toBe(5);
    expect(live(r)!.pilots.filter(Boolean)).toHaveLength(7);
    expect(looping(r)).toBe(true);
    expect(logged(r, "solo against 7 CPUs, 3 rounds")).toBe(true);
    expect(logged(r, "The first 5 go through")).toBe(true);
    // The grid: front first.
    const xs = s.grid.map((slot) => world(r).runners[slot]!.x);
    expect([...xs].sort((a, b) => b - a)).toEqual(xs);

    await wait(1000);
    const got = frames(ann);
    expect(got.length).toBeGreaterThanOrEqual(19);
    for (const f of got) {
      expect(f.run).toBe(1);
      expect(runnersIn(f)).toBe(8);
      expect(f.q).toBe(5);
    }
    for (let i = 1; i < got.length; i++) expect(got[i].k - got[i - 1].k).toBe(STEPS_PER_ROOM_TICK);
    await pastCountdown();
    expect(frames(ann).flatMap((f) => f.e.filter((e) => e[0] === EV_GO))).toHaveLength(1);
    expect(world(r).events).toEqual([]);
  });

  it("refuses one player with fill Off, says why, and leaves the lobby as it was", async () => {
    const { r, ws } = await room(["Ann"], { fill: 0 });
    const before = JSON.stringify(state(r));
    await r.say(ws[0], { t: "start" });
    expect((ws[0].last("error") as { message: string }).message).toMatch(/Fill with CPUs is Off/);
    expect(JSON.stringify(state(r))).toBe(before);
    expect(live(r)).toBeNull();
  });

  it("starts with fill Off once there are two, and adds no fillers", async () => {
    const { r, ws } = await room(["Ann", "Bea"], { fill: 0 });
    await start(r, ws[0]);
    expect(state(r).players).toHaveLength(2);
    expect(fillers(r)).toHaveLength(0);
    expect(state(r).plan).toEqual([1]);
    expect(world(r).quota).toBe(1);
    expect(logged(r, "First across the line wins")).toBe(true);
  });
});

describe("a match", () => {
  it("plays through every round to the results: 8, then 5, then 3, then a winner; no win solo", async () => {
    const { r, ws } = await room(["Ann"]);
    const [ann] = ws;
    await start(r, ann);
    const me = () => player(r, ann);
    await pastCountdown();

    // Round 1: Ann first.
    await decide(r, [me().slot]);
    let s = state(r);
    expect(s.phase).toBe("interval");
    expect(live(r)).toBeNull();
    expect(looping(r)).toBe(false);
    expect(s.startAt).toBeNull();
    expect(s.timer).toEqual({ kind: "next", at: expect.any(Number) });
    expect(s.roundResult!.round).toBe(0);
    expect(s.roundResult!.of).toBe(3);
    expect(s.roundResult!.rows).toHaveLength(8);
    expect(s.roundResult!.rows.filter((x) => x.through)).toHaveLength(5);
    expect(s.roundResult!.rows[0].id).toBe(ann.you);
    expect(s.players.filter((p) => p.out === 0)).toHaveLength(3);
    expect(s.players.every((p) => p.slot >= 0)).toBe(true);
    expect(logged(r, "go through;")).toBe(true);
    // Nothing in the interval: no snap for someone arriving.
    const late = await r.connect("Lee");
    expect(late.last("welcome")!.snap).toBeNull();
    await r.say(late, { t: "leave" });

    // Round 2: five runners, three go through.
    await nextRound(r);
    s = state(r);
    expect(s.round).toBe(1);
    expect(s.run).toBe(2);
    expect(s.grid).toHaveLength(5);
    expect(world(r).runners.filter(Boolean)).toHaveLength(5);
    expect(world(r).quota).toBe(3);
    const outFirst = s.players.filter((p) => p.out === 0);
    expect(outFirst.every((p) => !world(r).runners[p.slot])).toBe(true);
    await pastCountdown();
    await decide(r, [me().slot]);
    expect(state(r).players.filter((p) => p.out === 1)).toHaveLength(2);

    // The final: three runners, one wins.
    await nextRound(r);
    expect(state(r).round).toBe(2);
    expect(state(r).grid).toHaveLength(3);
    expect(world(r).quota).toBe(1);
    expect(logged(r, "The final")).toBe(true);
    await pastCountdown();
    const outSecond = state(r).players.filter((p) => p.out === 1);
    const roundTwo = state(r)
      .roundResult!.rows.filter((x) => !x.through)
      .map((x) => x.id);
    await decide(r, [me().slot]);

    s = state(r);
    expect(s.phase).toBe("results");
    expect(looping(r)).toBe(false);
    expect(live(r)).toBeNull();
    expect(s.startAt).toBeNull();
    expect(s.course).toBeNull();
    expect(s.timer).toBeNull();
    const res = s.results!;
    expect(res.match).toBe(1);
    expect(res.solo).toBe(true);
    expect(res.winnerId).toBe(ann.you);
    expect(res.rows.map((x) => x.place)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(res.rows.map((x) => x.round)).toEqual([2, 2, 2, 1, 1, 0, 0, 0]);
    expect(res.rows.slice(3, 5).map((x) => x.id)).toEqual(roundTwo);
    expect(new Set(res.rows.slice(3, 5).map((x) => x.id))).toEqual(new Set(outSecond.map((p) => p.id)));
    expect(res.rows.filter((x) => x.filler)).toHaveLength(7);
    // The fillers have gone, and nobody has a slot.
    expect(s.players.map((p) => p.name)).toEqual(["Ann"]);
    expect(s.players.every((p) => p.slot === -1 && p.out === -1)).toBe(true);
    expect(me().wins).toBe(0);
    expect(logged(r, "Ann won the match against 7 CPUs")).toBe(true);

    // Back to the lobby clears it.
    await r.say(ann, { t: "lobby" });
    expect(state(r).phase).toBe("lobby");
    expect(state(r).results).toBeNull();
    expect(state(r).roundResult).toBeNull();
  });

  it("counts a win when it isn't solo, and the places follow the rounds and the ranks", async () => {
    const { r, ws } = await room(["Ann", "Bea"]);
    const [ann, bea] = ws;
    await start(r, ann);
    const slot = (w: FakeSocket) => player(r, w).slot;
    // Round 1: Bea through, Ann last of all.
    const annSlot = slot(ann);
    const rest = state(r).grid.filter((x) => x !== annSlot);
    await decide(r, [slot(bea), ...rest, annSlot]);
    expect(player(r, ann).out).toBe(0);
    expect(state(r).roundResult!.rows.at(-1)!.id).toBe(ann.you);
    // Ann watches: her inputs do nothing.
    await nextRound(r);
    await r.say(ann, { t: "in", run: state(r).run, k: world(r).tick, b: IN_RIGHT });
    expect(live(r)!.queues.every((q) => q.length === 0)).toBe(true);
    await decide(r, [slot(bea)]);
    await nextRound(r);
    await decide(r, [slot(bea)]);
    const res = state(r).results!;
    expect(res.solo).toBe(false);
    expect(res.winnerId).toBe(bea.you);
    expect(res.rows[0].id).toBe(bea.you);
    expect(res.rows.at(-1)!.id).toBe(ann.you);
    expect(player(r, bea).wins).toBe(1);
    expect(player(r, ann).wins).toBe(0);
    expect(logged(r, "Bea wins match 1!")).toBe(true);

    // Play again from the results.
    await start(r, ann);
    expect(state(r).match).toBe(2);
    expect(state(r).players).toHaveLength(8);
  });

  it("plays a real first round with CPUs to its end", async () => {
    const { r, ws } = await room(["Ann"]);
    await start(r, ws[0]);
    // Ann sends nothing; the CPUs run. Whatever happens, five go through within the round's cap.
    for (let i = 0; i < 140 && state(r).phase === "racing"; i++) await wait(1000);
    const s = state(r);
    expect(s.phase).toBe("interval");
    expect(s.roundResult!.rows.filter((x) => x.through)).toHaveLength(5);
    expect(s.players.filter((p) => p.out === 0)).toHaveLength(3);
    const last = frames(ws[0]).at(-1)!;
    expect(last.end).toBeGreaterThanOrEqual(0);
    expect(last.k).toBeGreaterThanOrEqual(last.end + LINGER_TICKS);
  });
});

describe("inputs", () => {
  /** Two players, no CPUs: Bea sends nothing, so only Ann's inputs move anything. */
  async function duel() {
    const { r, ws } = await room(["Ann", "Bea"], { fill: 0 });
    await start(r, ws[0]);
    await pastCountdown();
    return { r, ann: ws[0], bea: ws[1] };
  }
  const say = (r: R, ws: FakeSocket, k: unknown, b: unknown, run: unknown = state(r).run) => r.say(ws, { t: "in", run, k, b });

  it("holding right runs the runner forward", async () => {
    const { r, ann, bea } = await duel();
    // Bea goes, so nobody is in Ann's way.
    await r.say(bea, { t: "leave" });
    const me = runnerOf(r, ann);
    const x = me.x;
    await say(r, ann, world(r).tick, IN_RIGHT);
    await wait(500);
    expect(me.x - x).toBeGreaterThan(60);
    expect(me.last).toBe(IN_RIGHT);
  });

  it("nobody moves without an input", async () => {
    const { r, ann, bea } = await duel();
    const xs = [runnerOf(r, ann).x, runnerOf(r, bea).x];
    await wait(500);
    expect(Math.abs(runnerOf(r, ann).x - xs[0])).toBeLessThan(20);
    expect(Math.abs(runnerOf(r, bea).x - xs[1])).toBeLessThan(20);
  });

  it("a press of jump that came and went between steps jumps once", async () => {
    const { r, ann } = await duel();
    const me = runnerOf(r, ann);
    const seen = frames(ann).length;
    const t = world(r).tick;
    await say(r, ann, t, IN_JUMP);
    await say(r, ann, t, 0);
    await wait(300);
    const jumps = frames(ann)
      .slice(seen)
      .flatMap((f) => f.e)
      .filter((e) => e[0] === EV_JUMP && e[1] === me.slot);
    expect(jumps).toHaveLength(1);
  });

  it("drops nonsense, stale runs, and inputs from anyone without a runner", async () => {
    const { r, ann } = await duel();
    const slot = player(r, ann).slot;
    const t = world(r).tick;
    const run = state(r).run;
    for (const [k, b, rn] of [
      [t, IN_RIGHT, run - 1],
      [t, IN_RIGHT, run + 1],
      [t, IN_RIGHT, "1"],
      [t + INPUT_WINDOW_TICKS + 30, IN_RIGHT, run],
      [t - INPUT_WINDOW_TICKS - 30, IN_RIGHT, run],
      [t, -1, run],
      [t, 16, run],
      [t, 1.5, run],
      [t + 0.5, IN_RIGHT, run],
      ["soon", IN_RIGHT, run],
      [t, null, run],
    ]) {
      await say(r, ann, k, b, rn);
    }
    expect(live(r)!.queues[slot]).toEqual([]);
    // A queue that's too long applies its oldest at once rather than growing.
    for (let i = 0; i < 100; i++) await say(r, ann, t + 60, i % 2);
    expect(live(r)!.queues[slot].length).toBeLessThanOrEqual(MAX_QUEUE);
  });
});

describe("welcomes, restarts and empty rooms", () => {
  it("a reconnect's welcome carries the newest frame, without its events", async () => {
    const { r, ws } = await room(["Ann"]);
    await start(r, ws[0]);
    await wait(4_000);
    await r.drop(ws[0]);
    const ann = await r.connect("Ann");
    expect(ann.you).toBe(ws[0].you);
    const snap = ann.last("welcome")!.snap as Frame;
    expect(snap.run).toBe(state(r).run);
    expect(snap.k).toBe(frames(ws[0]).at(-1)!.k);
    expect(snap.e).toEqual([]);
    expect(runnersIn(snap)).toBe(8);
  });

  it("after a restart, runs the same round again on the same course and grid, from a fresh countdown", async () => {
    const { r, ws } = await room(["Ann"]);
    await start(r, ws[0]);
    await wait(8_000);
    const before = state(r);
    const course = structuredClone(before.course);
    const grid = [...before.grid];
    const run = before.run;

    vi.clearAllTimers(); // the old instance is gone
    const after = await r.restart();
    expect(live(after)).toBeNull();
    const ann = await after.connect("Ann");
    const s = state(after);
    expect(s.phase).toBe("racing");
    expect(s.course).toEqual(course);
    expect(s.grid).toEqual(grid);
    expect(s.run).toBe(run + 1);
    expect(s.startAt).toBe(Date.now());
    const w = world(after);
    expect(w.tick).toBe(0);
    expect(w.go).toBe(COUNTDOWN_TICKS);
    expect(w.runners.filter(Boolean)).toHaveLength(8);
    const xs = grid.map((slot) => w.runners[slot]!.x);
    expect([...xs].sort((a, b) => b - a)).toEqual(xs);
    expect(live(after)!.pilots.filter(Boolean)).toHaveLength(7);
    expect(logged(after, "restarted")).toBe(true);
    const snap = ann.last("welcome")!.snap as Frame;
    expect(snap.k).toBe(0);
    expect(snap.run).toBe(run + 1);
    await wait(500);
    expect(frames(ann).length).toBeGreaterThanOrEqual(9);
    expect(frames(ann).every((f) => f.run === run + 1)).toBe(true);
  });

  it("stops when everyone goes, and doesn't sprint when they come back", async () => {
    const { r, ws } = await room(["Ann"]);
    await start(r, ws[0]);
    await wait(5_000);
    await r.drop(ws[0]);
    expect(looping(r)).toBe(false);
    const tick = world(r).tick;
    await wait(60_000);
    expect(world(r).tick).toBe(tick);

    await r.connect("Ann");
    expect(looping(r)).toBe(true);
    await wait(ROOM_TICK_MS);
    expect(world(r).tick - tick).toBe(STEPS_PER_ROOM_TICK);
    expect(state(r).startAt!).toBeGreaterThan(1_000_000_000_000 + 59_000);
  });
});

describe("players mid-match", () => {
  it("leaving takes the runner and the player out", async () => {
    const { r, ws } = await room(["Ann", "Bea"]);
    const [ann, bea] = ws;
    await start(r, ann);
    await pastCountdown();
    const slot = player(r, bea).slot;
    await r.say(bea, { t: "leave" });
    expect(world(r).runners[slot]).toBeNull();
    expect(state(r).players.some((p) => p.id === bea.you)).toBe(false);
    expect(state(r).phase).toBe("racing");
    await wait(ROOM_TICK_MS);
    expect(runnersIn(frames(ann).at(-1)!)).toBe(7);
    await decide(r);
    expect(state(r).roundResult!.rows).toHaveLength(7);
    expect(state(r).roundResult!.rows.some((x) => x.id === bea.you)).toBe(false);
  });

  it("with nobody left running, the match ends back in the lobby", async () => {
    const { r, ws } = await room(["Ann", "Bea", "Cy", "Di", "Ed"], { fill: 0 });
    const [ann] = ws;
    await start(r, ann);
    expect(state(r).plan).toEqual([3, 1]);
    // Round 1: Ann goes out last, then the three still running leave between rounds.
    const annSlot = player(r, ann).slot;
    await decide(
      r,
      state(r).grid.filter((x) => x !== annSlot),
    );
    expect(player(r, ann).out).toBe(0);
    const running = state(r).players.filter((p) => p.slot >= 0 && p.out < 0);
    expect(running).toHaveLength(3);
    for (const w of ws) if (running.some((p) => p.id === w.you)) await r.say(w, { t: "leave" });
    const s = state(r);
    expect(s.phase).toBe("lobby");
    expect(s.players.every((p) => p.slot === -1 && p.out === -1)).toBe(true);
    expect(s.timer).toBeNull();
    expect(logged(r, "back to the lobby")).toBe(true);
  });

  it("someone who joins mid-match gets a lobby seat, watches, and runs in the next match", async () => {
    const { r, ws } = await room(["Ann", "Bea"], { fill: 0 });
    const [ann] = ws;
    await start(r, ann);
    await pastCountdown();
    const cy = await r.connect("Cy");
    const p = player(r, cy);
    expect(p.spectator).toBe(false);
    expect(p.slot).toBe(-1);
    expect(p.out).toBe(-1);
    expect((cy.last("welcome")!.snap as Frame).run).toBe(state(r).run);
    await r.say(cy, { t: "in", run: state(r).run, k: world(r).tick, b: IN_RIGHT });
    expect(live(r)!.queues.every((q) => q.length === 0)).toBe(true);
    await wait(ROOM_TICK_MS);
    expect(runnersIn(frames(cy).at(-1)!)).toBe(2);

    await decide(r, [player(r, ann).slot]);
    expect(state(r).phase).toBe("results");
    await start(r, ann);
    expect(player(r, cy).slot).toBeGreaterThanOrEqual(0);
    expect(world(r).runners.filter(Boolean)).toHaveLength(3);
  });

  it("with the field full of fillers, a newcomer watches until the next match", async () => {
    const { r, ws } = await room(["Ann"]);
    await start(r, ws[0]);
    const bea = await r.connect("Bea");
    expect(player(r, bea).spectator).toBe(true);
    expect(player(r, bea).slot).toBe(-1);
    for (let i = 0; i < 3; i++) {
      await decide(r);
      if (state(r).phase === "interval") await nextRound(r);
    }
    expect(state(r).phase).toBe("results");
    await start(r, ws[0]);
    expect(player(r, bea).spectator).toBe(false);
    expect(player(r, bea).slot).toBeGreaterThanOrEqual(0);
    expect(state(r).players.filter((x: PlayerState) => x.slot >= 0)).toHaveLength(8);
  });
});
