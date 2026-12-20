// The real room (the kit's Room and this game's GameRoom) with fake sockets and storage: starting
// (solo with fillers, alone with fill Off, two players), the frames, inputs, dropping out, leaving,
// joining mid-race, whole races to the results, shared places, the finish window and the cap,
// checkpoints, and recovering after a restart or a wake. CPUs drive for real, so nothing here
// assumes who wins or what a CPU does on a given tick: where it matters, the test sets the state.
import { internals, openRoom, type FakeSocket, type TestRoom } from "@warrick/kit/testing/room";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CHECKPOINT_TICKS,
  COUNTDOWN_TICKS,
  FINISH_WINDOW_TICKS,
  RACE_CAP_TICKS,
  ROOM_TICK_MS,
  STEPS_PER_ROOM_TICK,
  TICK_HZ,
  secs,
} from "../src/shared/constants";
import { KART_FIELDS, type Checkpoint, type Frame, type GameState, type PlayerState } from "../src/shared/protocol";
import {
  EV_FINISH,
  EV_GO,
  EV_LAP,
  EV_USE,
  IN_GAS,
  IN_USE,
  ITEM_NONE,
  ITEM_SHIELD,
  TUNE,
  placeKart,
  progress,
  raceTick,
  type Kart,
} from "../src/shared/sim";
import { TRACKS, trackById } from "../src/shared/tracks";
import { INPUT_WINDOW_TICKS, MAX_QUEUE, type Live } from "../src/worker/game";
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
const world = (r: R) => live(r)!.world;
const logged = (r: R, text: string) => internals(r.room).log.some((e) => e.text?.includes(text));
const player = (r: R, ws: FakeSocket) => state(r).players.find((p) => p.id === ws.you)!;
const kartOf = (r: R, ws: FakeSocket) => world(r).karts[player(r, ws).slot]!;
const fillers = (r: R) => state(r).players.filter((p) => p.filler);
const frames = (ws: FakeSocket) => ws.all("f") as unknown as Frame[];
const looping = (r: R) => (r.room as unknown as { looping: boolean }).looping;
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const ticksMs = (ticks: number) => (ticks * 1000) / TICK_HZ;
/** The countdown, and a room tick more. */
const pastCountdown = () => wait(ticksMs(COUNTDOWN_TICKS) + ROOM_TICK_MS);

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

/** Mark a float finished at race time `fin` (as the sim leaves one). */
function finishAt(k: Kart, laps: number, fin: number) {
  k.lap = laps + 1;
  k.top = laps + 1;
  k.fin = fin;
}

/** End the race on the next room tick (in the countdown, nothing moves, so what the test set stands). */
async function endNow(r: R) {
  world(r).end = world(r).tick + 1;
  await wait(ROOM_TICK_MS);
  expect(state(r).phase).toBe("results");
}

/** Move the clock on until the race is over (at most `maxMs`). */
async function raceToEnd(r: R, maxMs = ticksMs(COUNTDOWN_TICKS + RACE_CAP_TICKS) + 5_000) {
  for (let t = 0; t < maxMs && state(r).phase === "playing"; t += 5_000) await wait(5_000);
  expect(state(r).phase).toBe("results");
}

/** The stored state, as a restart would load it. */
const stored = (r: R) => r.storage.data.get("state") as GameState;

/** Every pair of floats is at least a float's width apart. */
function noOverlaps(karts: (Kart | null)[]) {
  const ks = karts.filter((k): k is Kart => !!k);
  for (let i = 0; i < ks.length; i++)
    for (let j = i + 1; j < ks.length; j++)
      expect(Math.hypot(ks[i].x - ks[j].x, ks[i].y - ks[j].y)).toBeGreaterThanOrEqual(2 * TUNE.radius - 0.01);
}

describe("starting", () => {
  it("starts a solo race against fillers", async () => {
    const { r, ws } = await room(["Ann"], { fill: 6, cpuLevel: "hard", laps: 2, track: TRACKS[1].id });
    await start(r, ws[0]);
    const s = state(r);
    expect(s.players).toHaveLength(6);
    expect(fillers(r)).toHaveLength(5);
    expect(fillers(r).every((p) => p.cpu === "hard" && !p.connected)).toBe(true);
    expect(new Set(s.players.map((p) => p.name)).size).toBe(6);
    expect(new Set(s.players.map((p) => p.color)).size).toBe(6);
    expect(s.players.map((p) => p.slot).sort()).toEqual([0, 1, 2, 3, 4, 5]);
    expect(s.round).toBe(1);
    expect(s.track).toBe(TRACKS[1].id);
    expect(s.startAt).toBe(Date.now());
    expect(s.saved).toBeNull();
    expect(s.results).toBeNull();
    const w = world(r);
    expect(w.track).toBe(TRACKS[1]);
    expect(w.laps).toBe(2);
    expect(w.karts.filter(Boolean)).toHaveLength(6);
    expect(w.base).toBe(0);
    expect(live(r)!.pilots.filter(Boolean)).toHaveLength(5);
    expect(live(r)!.pilots[player(r, ws[0]).slot]).toBeNull();
    expect(looping(r)).toBe(true);
    expect(logged(r, `Race 1: solo against 5 CPUs on ${TRACKS[1].name}, 2 laps`)).toBe(true);
  });

  it("with fill Off, one player races the clock alone, and it's solo", async () => {
    const { r, ws } = await room(["Ann"], { fill: 0 });
    await start(r, ws[0]);
    expect(state(r).players).toHaveLength(1);
    expect(world(r).karts.filter(Boolean)).toHaveLength(1);
    expect(live(r)!.pilots.every((p) => p === null)).toBe(true);
    expect(logged(r, "Ann against the clock")).toBe(true);

    finishAt(kartOf(r, ws[0]), world(r).laps, 5000);
    kartOf(r, ws[0]).best = 1600;
    await endNow(r);
    const res = state(r).results!;
    expect(res.solo).toBe(true);
    expect(res.winnerId).toBeNull();
    expect(res.rows).toEqual([
      {
        id: ws[0].you,
        name: "Ann",
        color: player(r, ws[0]).color,
        cpu: null,
        filler: false,
        place: 1,
        time: 5000,
        best: 1600,
        laps: 3,
        finished: true,
      },
    ]);
    expect(player(r, ws[0]).wins).toBe(0);
    expect(logged(r, "Ann's best lap: 0:26.67")).toBe(true);
    expect(logged(r, "finished 1st")).toBe(false);
  });

  it("a solo player who didn't finish is told so at the end", async () => {
    const { r, ws } = await room(["Ann"], { fill: 4 });
    await start(r, ws[0]);
    kartOf(r, ws[0]).lap = 2;
    await endNow(r);
    expect(state(r).results!.solo).toBe(true);
    expect(logged(r, "Ann didn't finish")).toBe(true);
    expect(logged(r, "best lap")).toBe(false);
  });

  it("two players with fill Off race each other, and no fillers come", async () => {
    const { r, ws } = await room(["Ann", "Bea"], { fill: 0 });
    await start(r, ws[0]);
    expect(fillers(r)).toHaveLength(0);
    expect(
      state(r)
        .players.map((p) => p.slot)
        .sort(),
    ).toEqual([0, 1]);
    expect(world(r).karts.filter(Boolean)).toHaveLength(2);
    expect(logged(r, "Race 1 on")).toBe(true);
    expect(logged(r, "2 floats, 3 laps")).toBe(true);
  });

  it("only the host starts", async () => {
    const { r, ws } = await room(["Ann", "Bea"]);
    await r.say(ws[1], { t: "start" });
    expect(state(r).phase).toBe("lobby");
    expect(ws[1].last("error")).toBeDefined();
  });
});

describe("frames", () => {
  it("carry the whole race every room tick, and each event once", async () => {
    const { r, ws } = await room(["Ann"], { fill: 4 });
    const [ann] = ws;
    expect(ann.last("welcome")!.snap).toBeNull();
    await start(r, ann);
    await wait(4_000);
    const before = frames(ann).length;
    await wait(1_000);
    const got = frames(ann).slice(before);
    expect(got.length).toBeGreaterThanOrEqual(19);
    expect(got.length).toBeLessThanOrEqual(21);
    const crates = trackById(state(r).track).crates.length;
    for (let i = 1; i < got.length; i++) expect(got[i].k - got[i - 1].k).toBe(STEPS_PER_ROOM_TICK);
    for (const f of got) {
      expect(f.ka).toHaveLength(4 * KART_FIELDS);
      expect(f.p).toHaveLength(crates);
      expect(f.go).toBe(COUNTDOWN_TICKS);
      expect(f.laps).toBe(3);
      expect(f.c.length % 5).toBe(0);
      expect(f.s.length % 5).toBe(0);
    }
    const gos = frames(ann).flatMap((f) => f.e.filter((e) => e[0] === EV_GO));
    expect(gos).toHaveLength(1);
    expect(world(r).events).toEqual([]);

    // Someone arriving now gets the newest frame with the welcome, without its old events.
    const bea = await r.connect("Bea");
    const snap = bea.last("welcome")!.snap as Frame;
    expect(snap.k).toBe(frames(ann).at(-1)!.k);
    expect(snap.ka).toEqual(frames(ann).at(-1)!.ka);
    expect(snap.e).toEqual([]);
    expect(bea.all("f")).toHaveLength(0);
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

  it("holding gas drives the float forward", async () => {
    const { r, ann, bea } = await duel();
    const k = kartOf(r, ann);
    const [x, y, a] = [k.x, k.y, k.a];
    const still = { ...kartOf(r, bea) };
    await r.say(ann, { t: "in", k: world(r).tick, b: IN_GAS });
    await wait(500);
    const along = (k.x - x) * Math.cos(a) + (k.y - y) * Math.sin(a);
    expect(along).toBeGreaterThan(80);
    expect(k.last).toBe(IN_GAS);
    expect(kartOf(r, bea).x).toBeCloseTo(still.x, 6);
  });

  it("a late input applies at once, and a future one waits for its tick", async () => {
    const { r, ann } = await duel();
    const slot = player(r, ann).slot;
    await r.say(ann, { t: "in", k: world(r).tick - 30, b: IN_GAS });
    await wait(ROOM_TICK_MS);
    expect(live(r)!.queues[slot]).toEqual([]);
    expect(live(r)!.held[slot]).toBe(IN_GAS);

    const later = world(r).tick + 30;
    await r.say(ann, { t: "in", k: later, b: 0 });
    await wait(ROOM_TICK_MS);
    expect(live(r)!.held[slot]).toBe(IN_GAS);
    await wait(ticksMs(30) + ROOM_TICK_MS);
    expect(world(r).tick).toBeGreaterThan(later);
    expect(live(r)!.held[slot]).toBe(0);
  });

  it("a press of use that came and went between steps fires once", async () => {
    const { r, ann } = await duel();
    const k = kartOf(r, ann);
    k.item = ITEM_SHIELD;
    const seen = frames(ann).length;
    const t = world(r).tick;
    await r.say(ann, { t: "in", k: t, b: IN_USE });
    await r.say(ann, { t: "in", k: t, b: 0 });
    await wait(500);
    expect(k.item).toBe(ITEM_NONE);
    expect(k.shield).toBeGreaterThan(0);
    const uses = frames(ann)
      .slice(seen)
      .flatMap((f) => f.e)
      .filter((e) => e[0] === EV_USE && e[1] === k.slot);
    expect(uses).toHaveLength(1);
  });

  it("drops nonsense, and keeps the queue bounded", async () => {
    const { r, ann } = await duel();
    const slot = player(r, ann).slot;
    const t = world(r).tick;
    for (const [k, b] of [
      [t + INPUT_WINDOW_TICKS + 30, IN_GAS],
      [t - INPUT_WINDOW_TICKS - 30, IN_GAS],
      [t, -1],
      [t, 256],
      [t, 1.5],
      [t + 0.5, IN_GAS],
      ["soon", IN_GAS],
      [t, null],
    ]) {
      await r.say(ann, { t: "in", k, b });
    }
    expect(live(r)!.queues[slot]).toEqual([]);
    // A queue that's too long applies its oldest at once rather than growing.
    for (let i = 0; i < 100; i++) await r.say(ann, { t: "in", k: t + 60, b: i % 2 });
    expect(live(r)!.queues[slot].length).toBeLessThanOrEqual(MAX_QUEUE);
  });
});

describe("dropping out, leaving and joining mid-race", () => {
  it("drives a dropped player's float until they're back", async () => {
    const { r, ws } = await room(["Ann", "Bea"], { fill: 0 });
    await start(r, ws[0]);
    await pastCountdown();
    const slot = player(r, ws[1]).slot;
    const kart = world(r).karts[slot];
    await r.say(ws[1], { t: "in", k: world(r).tick + 60, b: IN_GAS });
    await r.drop(ws[1]);
    await wait(ROOM_TICK_MS);
    expect(player(r, ws[1]).connected).toBe(false);
    expect(live(r)!.pilots[slot]).not.toBeNull();
    expect(live(r)!.pilots[slot]!.level).toBe("normal");
    expect(live(r)!.queues[slot]).toEqual([]);
    // A pilot drives it: it gets going.
    await wait(2_000);
    expect(Math.hypot(kart!.vx, kart!.vy)).toBeGreaterThan(0);

    const bea = await r.connect("Bea");
    expect(bea.you).toBe(ws[1].you);
    await wait(ROOM_TICK_MS);
    expect(live(r)!.pilots[slot]).toBeNull();
    expect(player(r, bea).slot).toBe(slot);
    expect(world(r).karts[slot]).toBe(kart);
    await r.say(bea, { t: "in", k: world(r).tick, b: IN_GAS });
    await wait(ROOM_TICK_MS);
    expect(live(r)!.held[slot]).toBe(IN_GAS);
  });

  it("leaving takes the float out; the last human leaving ends the race", async () => {
    const { r, ws } = await room(["Ann", "Bea"], { fill: 4 });
    await start(r, ws[0]);
    await wait(4_000);
    const beaSlot = player(r, ws[1]).slot;
    await r.say(ws[1], { t: "leave" });
    expect(world(r).karts[beaSlot]).toBeNull();
    expect(live(r)!.pilots[beaSlot]).toBeNull();
    expect(state(r).players.some((p) => p.id === ws[1].you)).toBe(false);
    await wait(ROOM_TICK_MS);
    expect(frames(ws[0]).at(-1)!.ka).toHaveLength(3 * KART_FIELDS);

    // Cy watches; Ann leaves, so nobody is racing and the race ends.
    const cy = await r.connect("Cy");
    expect(player(r, cy).spectator).toBe(true);
    await r.say(ws[0], { t: "leave" });
    const s = state(r);
    expect(s.phase).toBe("results");
    expect(s.results!.rows.every((x) => x.cpu)).toBe(true);
    expect(s.results!.winnerId).toBeNull();
    expect(s.players.map((p) => p.name)).toEqual(["Cy"]);
    expect(live(r)).toBeNull();
    expect(looping(r)).toBe(false);
  });

  it("a late joiner watches, their inputs do nothing, and they race next time", async () => {
    const { r, ws } = await room(["Ann"], { fill: 4 });
    await start(r, ws[0]);
    await wait(4_000);
    const bea = await r.connect("Bea");
    const p = player(r, bea);
    expect(p.spectator).toBe(true);
    expect(p.slot).toBe(-1);
    expect(logged(r, "Bea is watching")).toBe(true);
    expect((bea.last("welcome")!.snap as Frame).ka).toHaveLength(4 * KART_FIELDS);
    await r.say(bea, { t: "in", k: world(r).tick, b: IN_GAS });
    expect(live(r)!.queues.every((q) => q.length === 0)).toBe(true);
    await wait(ROOM_TICK_MS);
    expect(frames(bea)).toHaveLength(1);
    expect(frames(bea)[0].ka).toHaveLength(4 * KART_FIELDS);

    await endNow(r);
    await start(r, ws[0]);
    expect(player(r, bea).spectator).toBe(false);
    expect(player(r, bea).slot).toBeGreaterThanOrEqual(0);
    expect(fillers(r)).toHaveLength(2);
    expect(world(r).karts.filter(Boolean)).toHaveLength(4);
  });
});

describe("results", () => {
  const row = (r: R, ws: FakeSocket) => state(r).results!.rows.find((x) => x.id === ws.you)!;

  it("a whole race with CPUs ends in well-formed results, and the fillers leave", async () => {
    const { r, ws } = await room(["Ann"], { fill: 4, cpuLevel: "hard", laps: 2 });
    const [ann] = ws;
    await start(r, ann);
    // Ann goes, so a CPU drives her float too, and Zed watches.
    await r.drop(ann);
    const watch = await r.connect("Zed", "token-zed-watching");
    expect(player(r, watch).spectator).toBe(true);
    await raceToEnd(r);

    const s = state(r);
    const res = s.results!;
    expect(res.round).toBe(1);
    expect(res.track).toBe(s.track);
    expect(res.laps).toBe(2);
    expect(res.solo).toBe(true);
    expect(res.winnerId).toBeNull();
    expect(res.rows).toHaveLength(4);
    expect(res.rows.filter((x) => x.filler)).toHaveLength(3);
    expect(res.rows[0].place).toBe(1);
    const done = res.rows.filter((x) => x.finished);
    // Finishers first, by time; then the rest, not finished.
    expect(res.rows.slice(0, done.length)).toEqual(done);
    for (let i = 0; i < res.rows.length; i++) {
      const x = res.rows[i];
      if (x.finished) {
        expect(x.time).toBeGreaterThan(0);
        expect(x.laps).toBe(2);
        expect(x.best).toBeGreaterThan(0);
        expect(x.best!).toBeLessThan(x.time!);
      } else {
        expect(x.time).toBeNull();
        expect(x.laps).toBeLessThan(2);
        expect(x.place).toBe(i + 1);
      }
      if (i > 0 && x.finished) expect(x.time!).toBeGreaterThanOrEqual(res.rows[i - 1].time!);
    }
    // Any competent pilot gets round two laps in six minutes.
    expect(done.length).toBeGreaterThan(0);
    expect(logged(r, `${done[0].name} finishes 1st in`)).toBe(true);
    const finishes = frames(watch).flatMap((f) => f.e.filter((e) => e[0] === EV_FINISH));
    expect(finishes).toHaveLength(done.length);
    if (done.length < 4) expect(logged(r, "30 seconds to finish")).toBe(true);

    expect(s.players.map((p) => p.name).sort()).toEqual(["Ann", "Zed"]);
    expect(s.players.every((p) => p.slot === -1 && p.wins === 0)).toBe(true);
    expect(s.startAt).toBeNull();
    expect(s.saved).toBeNull();
    expect(live(r)).toBeNull();
    expect(looping(r)).toBe(false);
  });

  it("shares a place on the same finish tick, plays again, and goes back to the lobby", async () => {
    const { r, ws } = await room(["Ann", "Bea", "Cy"], { fill: 0 });
    const [ann, bea, cy] = ws;
    await start(r, ann);
    const laps = world(r).laps;
    finishAt(kartOf(r, ann), laps, 5000);
    finishAt(kartOf(r, cy), laps, 5000);
    kartOf(r, bea).lap = 2;
    await endNow(r);
    const res = state(r).results!;
    expect(res.rows.map((x) => x.place)).toEqual([1, 1, 3]);
    expect(row(r, bea)).toMatchObject({ place: 3, finished: false, time: null, best: null, laps: 1 });
    expect(res.winnerId).toBeNull();
    expect(res.solo).toBe(false);
    expect(state(r).players.every((p) => p.wins === 0)).toBe(true);
    expect(logged(r, "dead heat")).toBe(true);

    // Play again from the results.
    await start(r, ann);
    expect(state(r).round).toBe(2);
    finishAt(kartOf(r, ann), laps, 4500);
    finishAt(kartOf(r, bea), laps, 4000);
    kartOf(r, cy).lap = 3;
    await endNow(r);
    const again = state(r).results!;
    expect(again.rows.map((x) => x.id)).toEqual([bea.you, ann.you, cy.you]);
    expect(again.rows.map((x) => x.place)).toEqual([1, 2, 3]);
    expect(again.winnerId).toBe(bea.you);
    expect(player(r, bea).wins).toBe(1);
    expect(logged(r, "Bea wins race 2 in 1:06.67")).toBe(true);

    // Back to the lobby clears the race.
    await r.say(ann, { t: "lobby" });
    const s = state(r);
    expect(s.phase).toBe("lobby");
    expect(s.results).toBeNull();
    expect(s.startAt).toBeNull();
    expect(s.players.every((p: PlayerState) => p.slot === -1)).toBe(true);
    expect(player(r, bea).wins).toBe(1);
  });

  it("puts the rest by how far they got", async () => {
    const { r, ws } = await room(["Ann", "Bea", "Cy"], { fill: 0 });
    const [ann, bea, cy] = ws;
    await start(r, ann);
    const total = world(r).track.total;
    placeKart(world(r), player(r, ann).slot, 1000, 0).lap = 2;
    placeKart(world(r), player(r, bea).slot, 3000, 0).lap = 2;
    placeKart(world(r), player(r, cy).slot, total - 500, 0).lap = 1;
    await endNow(r);
    expect(state(r).results!.rows.map((x) => x.id)).toEqual([bea.you, ann.you, cy.you]);
    expect(state(r).results!.rows.map((x) => x.laps)).toEqual([1, 1, 0]);
    expect(state(r).results!.winnerId).toBeNull();
    expect(logged(r, "nobody finished")).toBe(true);
  });

  it("against a CPU from the lobby isn't solo, and the CPU can win", async () => {
    const { r, ws } = await room(["Ann"], { fill: 0 });
    await r.say(ws[0], { t: "addCpu", level: "easy" });
    await start(r, ws[0]);
    const cpu = state(r).players.find((p) => p.cpu)!;
    finishAt(world(r).karts[cpu.slot]!, world(r).laps, 6000);
    await endNow(r);
    const res = state(r).results!;
    expect(res.solo).toBe(false);
    expect(res.winnerId).toBe(cpu.id);
    expect(state(r).players.find((p) => p.id === cpu.id)!.wins).toBe(1);
    expect(state(r).players).toHaveLength(2);
  });

  it("the finish window opens at the first finish and ends the race 30 s later", async () => {
    const { r, ws } = await room(["Ann", "Bea"], { fill: 0, laps: 2 });
    const [ann, bea] = ws;
    await start(r, ann);
    await pastCountdown();
    const w = world(r);
    placeKart(w, player(r, bea).slot, w.track.total / 2, 0);
    const k = placeKart(w, player(r, ann).slot, w.track.total - 150, 0);
    k.lap = 2;
    k.top = 2;
    k.lapAt = raceTick(w) - 100;
    k.vx = Math.cos(k.a) * 500;
    k.vy = Math.sin(k.a) * 500;
    await r.say(ann, { t: "in", k: w.tick, b: IN_GAS });
    await wait(1_000);
    expect(k.fin).toBeGreaterThan(0);
    expect(w.finished).toBe(1);
    expect(w.end).toBeLessThanOrEqual(w.tick + FINISH_WINDOW_TICKS);
    expect(w.end).toBeGreaterThan(w.tick + FINISH_WINDOW_TICKS - secs(1.5));
    expect(logged(r, "Ann finishes 1st in")).toBe(true);
    expect(logged(r, "30 seconds to finish")).toBe(true);

    // The checkpoint keeps the window's ticks left.
    await wait(ticksMs(CHECKPOINT_TICKS) + ROOM_TICK_MS);
    const saved = stored(r).saved!;
    expect(saved.left).not.toBeNull();
    expect(Math.abs(saved.left! - (w.end - w.tick))).toBeLessThanOrEqual(CHECKPOINT_TICKS + STEPS_PER_ROOM_TICK);
    expect(saved.floats[ann.you].fin).toBe(k.fin);

    await wait(ticksMs(FINISH_WINDOW_TICKS) - 5_000);
    expect(state(r).phase).toBe("results");
    const res = state(r).results!;
    expect(res.rows.map((x) => x.id)).toEqual([ann.you, bea.you]);
    expect(res.rows[0]).toMatchObject({ finished: true, place: 1, laps: 2 });
    expect(res.rows[0].time).toBe(k.fin);
    expect(res.rows[1]).toMatchObject({ finished: false, place: 2, time: null });
    expect(res.winnerId).toBe(ann.you);
    expect(player(r, ann).wins).toBe(1);
  });

  it("the 6-minute cap ends a race nobody finishes", async () => {
    const { r, ws } = await room(["Ann", "Bea"], { fill: 0 });
    await start(r, ws[0]);
    expect(world(r).end - world(r).go).toBe(RACE_CAP_TICKS);
    await wait(ticksMs(COUNTDOWN_TICKS + RACE_CAP_TICKS) - 1_000);
    expect(state(r).phase).toBe("playing");
    await wait(2_000);
    expect(state(r).phase).toBe("results");
    expect(state(r).results!.rows.every((x) => !x.finished)).toBe(true);
    expect(state(r).results!.winnerId).toBeNull();
  });
});

describe("checkpoints and recovery", () => {
  it("checkpoints every float's laps, place on the lap and times by player id", async () => {
    const { r, ws } = await room(["Ann"], { fill: 4 });
    await start(r, ws[0]);
    await wait(ticksMs(CHECKPOINT_TICKS) - 500);
    expect(stored(r).saved).toBeNull();
    await wait(500);
    expect(world(r).tick).toBe(CHECKPOINT_TICKS);
    const saved = stored(r).saved!;
    expect(saved).not.toBeNull();
    expect(saved.left).toBeNull();
    expect(saved.time).toBe(CHECKPOINT_TICKS - COUNTDOWN_TICKS);
    const s = state(r);
    expect(Object.keys(saved.floats).sort()).toEqual(s.players.map((p) => p.id).sort());
    expect(live(r)!.nextSave).toBe(2 * CHECKPOINT_TICKS);
    for (const p of s.players) {
      const k = world(r).karts[p.slot]!;
      expect(Object.keys(saved.floats[p.id]).sort()).toEqual(["along", "best", "fin", "lap", "lapAt", "top"]);
      expect(saved.floats[p.id].lap).toBe(k.lap);
      expect(saved.floats[p.id].top).toBe(k.top);
      expect(saved.floats[p.id].along).toBeCloseTo(k.along, 6);
    }
  });

  /** A race on, then a checkpoint the test sets: floats bunched up, and one finished with the window open. */
  async function bunched(lapAlong: number) {
    const { r, ws } = await room(["Ann"], { fill: 8, laps: 3 });
    await start(r, ws[0]);
    await wait(ticksMs(CHECKPOINT_TICKS) + 1_000);
    const s = stored(r);
    const ids = s.players.map((p) => p.id);
    const floats: Checkpoint["floats"] = {};
    ids.forEach((id, i) => {
      floats[id] =
        i === 0
          ? { lap: 4, along: 40, fin: 4000, best: 1200, lapAt: 4000 }
          : // The second had backed over the line (top 3); the rest are as an older build saved them, without top.
            { lap: 2, along: lapAlong, fin: 0, best: 1300 + i, lapAt: 2000 + i, ...(i === 1 ? { top: 3 } : {}) };
    });
    s.saved = { time: 4100, left: 900, floats };
    r.storage.data.set("state", s);
    return { r, ws, floats };
  }

  function expectRecovered(r: R, floats: Checkpoint["floats"], saved: Checkpoint) {
    const s = state(r);
    expect(s.phase).toBe("playing");
    expect(s.startAt).toBe(Date.now());
    const w = world(r);
    expect(w.tick).toBe(0);
    expect(w.go).toBe(COUNTDOWN_TICKS);
    expect(w.base).toBe(saved.time);
    expect(w.end).toBe(COUNTDOWN_TICKS + saved.left!);
    expect(w.finished).toBe(1);
    const total = w.track.total;
    for (const p of s.players) {
      const k = w.karts[p.slot]!;
      const f = floats[p.id];
      expect({ fin: k.fin, best: k.best, lapAt: k.lapAt }).toEqual({ fin: f.fin, best: f.best, lapAt: f.lapAt });
      expect(k.item).toBe(ITEM_NONE);
      expect(k.vx).toBe(0);
      if (f.fin > 0) {
        expect(k.lap).toBe(f.lap);
        continue;
      }
      // Where it was, or a few float lengths further back (the lap counted right if that's over the line).
      const was = f.lap * total + f.along;
      const now = progress(k, w.track);
      expect(now).toBeLessThanOrEqual(was + 0.01);
      expect(now).toBeGreaterThan(was - 3 * 70 - 1);
      expect(k.top).toBe(f.top ?? f.lap);
    }
    noOverlaps(w.karts);
    // The pilots drive the CPUs, and the hellos' players' floats wait for them.
    expect(live(r)!.pilots.filter(Boolean)).toHaveLength(7);
  }

  it("after a restart, goes on from the checkpoint: laps, times, places on track and the finish window", async () => {
    const { r, ws, floats } = await bunched(6000);
    const saved = stored(r).saved!;
    const ids = state(r).players.map((p) => p.id);

    vi.clearAllTimers(); // the old instance is gone
    const after = await r.restart();
    expect(live(after)).toBeNull();
    const ann = await after.connect("Ann");
    expect(ann.you).toBe(ws[0].you);
    expect(state(after).players.map((p) => p.id)).toEqual(ids);
    expectRecovered(after, floats, saved);
    expect(logged(after, "restarted")).toBe(true);
    expect((ann.last("welcome")!.snap as Frame).k).toBe(0);
    await wait(500);
    expect(frames(ann).length).toBeGreaterThanOrEqual(9);

    // The float that had backed over the line isn't timed a lap when it makes the line good again.
    await pastCountdown();
    const w = world(after);
    const back = state(after).players.find((p) => p.id === ids[1])!;
    const k = placeKart(w, back.slot, w.track.total - 100, 0);
    k.vx = Math.cos(k.a) * 500;
    k.vy = Math.sin(k.a) * 500;
    const seen = frames(ann).length;
    await wait(1_000);
    expect(k.lap).toBe(3);
    expect(k.best).toBe(floats[ids[1]].best);
    const laps = frames(ann)
      .slice(seen)
      .flatMap((f) => f.e)
      .filter((e) => e[0] === EV_LAP && e[1] === back.slot);
    expect(laps).toEqual([]);

    // The race still finishes: the window runs out.
    await wait(ticksMs(saved.left!));
    const res = state(after).results!;
    expect(res.rows[0].id).toBe(ids[0]);
    expect(res.rows[0]).toMatchObject({ finished: true, time: 4000, laps: 3 });
    expect(live(after)).toBeNull();
  });

  it("takes a lap off a float moved back over the line to make room", async () => {
    const { r, floats } = await bunched(30);
    const saved = stored(r).saved!;
    vi.clearAllTimers();
    const after = await r.restart();
    await after.connect("Ann");
    expectRecovered(after, floats, saved);
    expect(world(after).karts.some((k) => k && k.fin === 0 && k.lap === 1)).toBe(true);
  });

  it("after a wake with the sockets still open, recovers on the next input", async () => {
    const { r, ws, floats } = await bunched(9000);
    const saved = stored(r).saved!;
    vi.clearAllTimers(); // the old instance is gone
    const woke = await r.wake();
    expect(live(woke)).toBeNull();
    await woke.say(ws[0], { t: "in", k: 0, b: IN_GAS });
    expect(live(woke)).not.toBeNull();
    expectRecovered(woke, floats, saved);
    expect(logged(woke, "restarted")).toBe(true);
    expect(live(woke)!.queues[player(woke, ws[0]).slot]).toEqual([[0, IN_GAS]]);
    expect(looping(woke)).toBe(true);
    const seen = frames(ws[0]).length;
    await wait(200);
    expect(frames(ws[0]).length - seen).toBe(4);
    expect(frames(ws[0]).at(-1)!.k).toBe(4 * STEPS_PER_ROOM_TICK);
  });

  it("with no checkpoint, the race starts over from the grid", async () => {
    const { r, ws } = await room(["Ann"], { fill: 4 });
    await start(r, ws[0]);
    await wait(2_000);
    expect(stored(r).saved).toBeNull();
    vi.clearAllTimers();
    const after = await r.restart();
    await after.connect("Ann");
    const w = world(after);
    expect(w.tick).toBe(0);
    expect(w.base).toBe(0);
    expect(w.end - w.go).toBe(RACE_CAP_TICKS);
    expect(w.karts.filter(Boolean).every((k) => k!.lap === 0 && k!.fin === 0)).toBe(true);
    noOverlaps(w.karts);
    expect(logged(after, "starts over")).toBe(true);
  });

  it("a recovered race in which everyone had finished goes straight to the results", async () => {
    const { r, ws } = await room(["Ann"], { fill: 4 });
    await start(r, ws[0]);
    await wait(ticksMs(CHECKPOINT_TICKS) + 1_000);
    const s = stored(r);
    const floats: Checkpoint["floats"] = {};
    s.players.forEach(
      (p, i) => (floats[p.id] = { lap: 4, along: 50 + i * 10, fin: 5000 + i * 60, best: 1500, lapAt: 5000 + i * 60 }),
    );
    s.saved = { time: 5300, left: 30, floats };
    r.storage.data.set("state", s);
    vi.clearAllTimers();
    const after = await r.restart();
    const ann = await after.connect("Ann");
    const res = state(after).results!;
    expect(state(after).phase).toBe("results");
    expect(res.rows.map((x) => x.time)).toEqual([5000, 5060, 5120, 5180]);
    expect(res.rows.every((x) => x.finished)).toBe(true);
    expect(live(after)).toBeNull();
    expect(looping(after)).toBe(false);
    expect((ann.last("welcome")!.state as GameState).phase).toBe("results");
  });

  it("stops when everyone goes, and doesn't sprint when they come back", async () => {
    const { r, ws } = await room(["Ann"]);
    await start(r, ws[0]);
    await wait(5_000);
    await r.drop(ws[0]);
    expect(looping(r)).toBe(false);
    const tick = world(r).tick;
    const startAt = state(r).startAt!;
    await wait(60_000);
    expect(world(r).tick).toBe(tick);

    const ann = await r.connect("Ann");
    expect(looping(r)).toBe(true);
    await wait(ROOM_TICK_MS);
    expect(world(r).tick - tick).toBe(STEPS_PER_ROOM_TICK);
    const moved = state(r).startAt!;
    expect(moved).toBeGreaterThan(startAt + 59_000);
    expect((ann.last("state")!.state as GameState).startAt).toBe(moved);
  });
});
