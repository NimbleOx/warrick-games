// The real room (the kit's Room and this game's GameRoom) with fake sockets and storage: starting
// (solo with fillers, and refused with fill Off), inputs driving a kart, the frames, joining,
// leaving and dropping out mid-round, a restart and a wake mid-round, everyone going and coming
// back, and the results. CPUs drive for real, so nothing here assumes what one does.
import { internals, openRoom, type FakeSocket, type TestRoom } from "@warrick/kit/testing/room";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ARENAS } from "../src/shared/arenas";
import { COUNTDOWN_TICKS, MAX_KARTS, ROOM_TICK_MS, STEPS_PER_ROOM_TICK, TICK_HZ } from "../src/shared/constants";
import { KART_FIELDS, roundTicks, type Frame, type GameState, type PlayerState } from "../src/shared/protocol";
import { EV_GO, EV_USE, IN_GAS, IN_USE, ITEM_NONE, ITEM_SHIELD, type Kart } from "../src/shared/sim";
import { INPUT_WINDOW_TICKS, type Live } from "../src/worker/game";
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
const logged = (r: R, text: string) => internals(r.room).log.some((e) => e.text.includes(text));
const player = (r: R, ws: FakeSocket) => state(r).players.find((p) => p.id === ws.you)!;
const kartOf = (r: R, ws: FakeSocket) => world(r).karts[player(r, ws).slot]!;
const fillers = (r: R) => state(r).players.filter((p) => p.filler);
const frames = (ws: FakeSocket) => ws.all("f") as unknown as Frame[];
const looping = (r: R) => (r.room as unknown as { looping: boolean }).looping;
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
/** The countdown, and a room tick more. */
const pastCountdown = () => wait((COUNTDOWN_TICKS * 1000) / TICK_HZ + ROOM_TICK_MS);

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

/** Set a kart's score. */
function score(k: Kart, kos: number, wrecks: number) {
  k.kos = kos;
  k.wrecks = wrecks;
}

/** End the round on the next room tick (while nothing moves, in the countdown, so the scores stand). */
async function endNow(r: R) {
  world(r).end = world(r).tick + 1;
  await wait(ROOM_TICK_MS);
  expect(state(r).phase).toBe("results");
}

describe("starting", () => {
  it("plays a solo round against fillers to the results, and the fillers leave", async () => {
    const { r, ws } = await room(["Ann"], { roundSeconds: 120, fill: 6, cpuLevel: "hard" });
    const [ann] = ws;
    await start(r, ann);
    const s = state(r);
    expect(s.players).toHaveLength(6);
    expect(fillers(r)).toHaveLength(5);
    expect(fillers(r).every((p) => p.cpu === "hard" && !p.connected)).toBe(true);
    expect(new Set(s.players.map((p) => p.name)).size).toBe(6);
    expect(new Set(s.players.map((p) => p.color)).size).toBe(6);
    expect(s.players.map((p) => p.slot).sort()).toEqual([0, 1, 2, 3, 4, 5]);
    expect(s.round).toBe(1);
    expect(s.startAt).toBe(Date.now());
    expect(s.results).toBeNull();
    expect(world(r).karts.filter(Boolean)).toHaveLength(6);
    expect(world(r).end - world(r).go).toBe(roundTicks(s.settings));
    expect(live(r)!.pilots.filter(Boolean)).toHaveLength(5);
    expect(looping(r)).toBe(true);
    expect(logged(r, "solo against 5 CPUs")).toBe(true);

    await wait(3_000 + 120_000 + 500);
    const after = state(r);
    expect(after.phase).toBe("results");
    expect(after.players.map((p) => p.name)).toEqual(["Ann"]);
    expect(after.players[0].slot).toBe(-1);
    expect(after.players[0].wins).toBe(0);
    expect(after.startAt).toBeNull();
    expect(live(r)).toBeNull();
    expect(looping(r)).toBe(false);
    const res = after.results!;
    expect(res.solo).toBe(true);
    expect(res.winnerId).toBeNull();
    expect(res.rows).toHaveLength(6);
    expect(res.rows.filter((row) => row.filler)).toHaveLength(5);
    expect(res.rows[0].place).toBe(1);
    // Every row is placed, best first.
    for (let i = 1; i < res.rows.length; i++) {
      const [a, b] = [res.rows[i - 1], res.rows[i]];
      expect(a.kos > b.kos || (a.kos === b.kos && a.wrecks <= b.wrecks)).toBe(true);
    }
    // The last frame said the round was over.
    expect(frames(ann).at(-1)!.k).toBeGreaterThanOrEqual(frames(ann).at(-1)!.end);
  });

  it("refuses one player with fill Off, says why, and leaves the lobby as it was", async () => {
    const { r, ws } = await room(["Ann"], { fill: 0 });
    const before = JSON.stringify(state(r).players);
    await r.say(ws[0], { t: "start" });
    expect((ws[0].last("error") as { message: string }).message).toMatch(/Fill with CPUs is Off/);
    expect(state(r).phase).toBe("lobby");
    expect(state(r).round).toBe(0);
    expect(JSON.stringify(state(r).players)).toBe(before);
    expect(live(r)).toBeNull();
  });

  it("starts with fill Off once there are two, and adds no fillers", async () => {
    const { r, ws } = await room(["Ann"], { fill: 0 });
    await r.say(ws[0], { t: "addCpu", level: "easy" });
    await start(r, ws[0]);
    expect(state(r).players).toHaveLength(2);
    expect(fillers(r)).toHaveLength(0);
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

  it("holding gas drives the kart forward", async () => {
    const { r, ann } = await duel();
    const k = kartOf(r, ann);
    const [x, y, a] = [k.x, k.y, k.a];
    await r.say(ann, { t: "in", k: world(r).tick, b: IN_GAS });
    await wait(500);
    const along = (k.x - x) * Math.cos(a) + (k.y - y) * Math.sin(a);
    expect(along).toBeGreaterThan(80);
    expect(k.last).toBe(IN_GAS);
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
    await wait(30 * (1000 / TICK_HZ) + ROOM_TICK_MS);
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

  it("drops nonsense, and inputs from watchers", async () => {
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
    expect(live(r)!.queues[slot].length).toBeLessThanOrEqual(64);
  });
});

describe("frames", () => {
  it("carry the whole round every room tick, and each event once", async () => {
    const { r, ws } = await room(["Ann"]);
    const [ann] = ws;
    expect(ann.last("welcome")!.snap).toBeNull();
    await start(r, ann);
    await wait(4_000);
    const before = frames(ann).length;
    await wait(1_000);
    const got = frames(ann).slice(before);
    expect(got.length).toBeGreaterThanOrEqual(19);
    expect(got.length).toBeLessThanOrEqual(21);
    for (let i = 1; i < got.length; i++) expect(got[i].k - got[i - 1].k).toBe(STEPS_PER_ROOM_TICK);
    for (const f of got) {
      expect(f.ka).toHaveLength(4 * KART_FIELDS);
      expect(f.p).toHaveLength(ARENAS[0].pads.length * 2);
    }
    const gos = frames(ann).flatMap((f) => f.e.filter((e) => e[0] === EV_GO));
    expect(gos).toHaveLength(1);
    expect(world(r).events).toEqual([]);

    // Someone arriving now gets the newest frame with the welcome, without its old events.
    const bea = await r.connect("Bea");
    const snap = bea.last("welcome")!.snap as Frame;
    expect(snap.k).toBe(frames(ann).at(-1)!.k);
    expect(snap.e).toEqual([]);
    expect(bea.all("f")).toHaveLength(0);
  });
});

describe("joining, leaving and dropping out mid-round", () => {
  it("gives a newcomer a kart, and leaving takes it out", async () => {
    const { r, ws } = await room(["Ann"]);
    await start(r, ws[0]);
    await wait(4_000);
    const bea = await r.connect("Bea");
    const p = player(r, bea);
    expect(p.spectator).toBe(false);
    expect(p.slot).toBe(4);
    expect(world(r).karts[4]).not.toBeNull();
    expect(world(r).karts[4]!.safe).toBeGreaterThan(0);
    await wait(ROOM_TICK_MS);
    expect(frames(bea).at(-1)!.ka).toHaveLength(5 * KART_FIELDS);

    await r.say(bea, { t: "leave" });
    expect(world(r).karts[4]).toBeNull();
    expect(state(r).players.some((o) => o.id === bea.you)).toBe(false);
    await wait(ROOM_TICK_MS);
    expect(frames(ws[0]).at(-1)!.ka).toHaveLength(4 * KART_FIELDS);
  });

  it("with 8 karts, a newcomer takes the place of the filler with the fewest knockouts", async () => {
    const { r, ws } = await room(["Ann"], { fill: 8 });
    await start(r, ws[0]);
    const fs = fillers(r);
    expect(fs).toHaveLength(7);
    // In the countdown, so nothing changes the scores.
    for (const f of fs) score(world(r).karts[f.slot]!, 2, 0);
    const goes = fs[3];
    score(world(r).karts[goes.slot]!, 1, 0);
    const bea = await r.connect("Bea");
    expect(player(r, bea).spectator).toBe(false);
    expect(player(r, bea).slot).toBe(goes.slot);
    expect(state(r).players.some((p) => p.id === goes.id)).toBe(false);
    expect(fillers(r)).toHaveLength(6);
    expect(world(r).karts[goes.slot]!.kos).toBe(0);
    expect(live(r)!.pilots[goes.slot]).toBeNull();
    expect(logged(r, `${goes.name} makes way`)).toBe(true);
  });

  it("with 8 karts and no fillers, a newcomer watches, gets frames, and their inputs do nothing", async () => {
    const { r, ws } = await room(["Ann"]);
    for (let i = 0; i < 7; i++) await r.say(ws[0], { t: "addCpu", level: "easy" });
    await start(r, ws[0]);
    expect(fillers(r)).toHaveLength(0);
    const bea = await r.connect("Bea");
    expect(player(r, bea).spectator).toBe(true);
    expect(player(r, bea).slot).toBe(-1);
    await r.say(bea, { t: "in", k: world(r).tick, b: IN_GAS });
    expect(live(r)!.queues.every((q) => q.length === 0)).toBe(true);
    await wait(ROOM_TICK_MS);
    expect(frames(bea)).toHaveLength(1);
  });

  it("drives a dropped player's kart until they're back", async () => {
    const { r, ws } = await room(["Ann", "Bea"], { fill: 0 });
    await start(r, ws[0]);
    await pastCountdown();
    const slot = player(r, ws[1]).slot;
    const kart = world(r).karts[slot];
    await r.drop(ws[1]);
    await wait(ROOM_TICK_MS);
    expect(player(r, ws[1]).connected).toBe(false);
    expect(live(r)!.pilots[slot]).not.toBeNull();
    expect(live(r)!.pilots[slot]!.level).toBe("normal");

    const bea = await r.connect("Bea");
    expect(bea.you).toBe(ws[1].you);
    await wait(ROOM_TICK_MS);
    expect(live(r)!.pilots[slot]).toBeNull();
    expect(player(r, bea).slot).toBe(slot);
    expect(world(r).karts[slot]).toBe(kart);
  });
});

describe("restarts, wakes and empty rooms", () => {
  it("after a restart, goes on from the checkpoint with a fresh countdown", async () => {
    const { r, ws } = await room(["Ann"], { roundSeconds: 120 });
    await start(r, ws[0]);
    await wait(10_000);
    score(kartOf(r, ws[0]), 4, 2);
    await wait(6_000);
    const saved = (r.storage.data.get("state") as GameState).saved!;
    expect(saved).not.toBeNull();
    expect(saved.scores[ws[0].you].kos).toBeGreaterThanOrEqual(4);
    expect(saved.left).toBeGreaterThan(0);
    expect(saved.left).toBeLessThan(roundTicks(state(r).settings) - 10 * TICK_HZ);
    const ids = state(r).players.map((p) => p.id);

    vi.clearAllTimers(); // the old instance is gone
    const after = await r.restart();
    expect(live(after)).toBeNull();
    const ann = await after.connect("Ann");
    expect(ann.you).toBe(ws[0].you);
    const s = state(after);
    expect(s.phase).toBe("playing");
    expect(s.startAt).toBe(Date.now());
    expect(s.players.map((p) => p.id)).toEqual(ids);
    const w = world(after);
    expect(w.tick).toBe(0);
    expect(w.go).toBe(COUNTDOWN_TICKS);
    expect(w.end - w.go).toBe(saved.left);
    for (const p of s.players) {
      const k = w.karts[p.slot]!;
      expect({ kos: k.kos, wrecks: k.wrecks }).toEqual(saved.scores[p.id]);
    }
    expect(live(after)!.pilots.filter(Boolean)).toHaveLength(3);
    expect(logged(after, "restarted")).toBe(true);
    expect((ann.last("welcome")!.snap as Frame).k).toBe(0);
    await wait(500);
    expect(frames(ann).length).toBeGreaterThanOrEqual(9);
  });

  it("after a wake with the sockets still open, recovers on the next input", async () => {
    const { r, ws } = await room(["Ann"]);
    await start(r, ws[0]);
    await wait(8_000);
    vi.clearAllTimers(); // the old instance is gone
    const woke = await r.wake();
    expect(live(woke)).toBeNull();
    await woke.say(ws[0], { t: "in", k: 0, b: IN_GAS });
    expect(live(woke)).not.toBeNull();
    expect(state(woke).startAt).toBe(Date.now());
    expect(world(woke).tick).toBe(0);
    expect(live(woke)!.queues[player(woke, ws[0]).slot]).toEqual([[0, IN_GAS]]);
    expect(looping(woke)).toBe(true);
    const seen = frames(ws[0]).length;
    await wait(200);
    expect(frames(ws[0]).length - seen).toBe(4);
    expect(frames(ws[0]).at(-1)!.k).toBe(4 * STEPS_PER_ROOM_TICK);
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
    // The clock agrees with the world from here on.
    await wait(1_000);
    expect(Math.abs(Math.floor(((Date.now() - moved) * TICK_HZ) / 1000) - world(r).tick)).toBeLessThanOrEqual(
      STEPS_PER_ROOM_TICK,
    );
  });
});

describe("results", () => {
  const row = (r: R, ws: FakeSocket) => state(r).results!.rows.find((x) => x.id === ws.you)!;

  it("places best first, shares places on level scores, and calls a draw", async () => {
    const { r, ws } = await room(["Ann", "Bea", "Cy"], { fill: 0 });
    const [ann, bea, cy] = ws;
    await start(r, ann);
    score(kartOf(r, ann), 3, 1);
    score(kartOf(r, bea), 1, 0);
    score(kartOf(r, cy), 3, 1);
    await endNow(r);
    const res = state(r).results!;
    expect(res.rows.map((x) => x.place)).toEqual([1, 1, 3]);
    expect(row(r, bea).place).toBe(3);
    expect(res.winnerId).toBeNull();
    expect(res.solo).toBe(false);
    expect(state(r).players.every((p) => p.wins === 0)).toBe(true);
    expect(logged(r, "draw")).toBe(true);

    // Play again from the results: fewest wrecks breaks a tie on knockouts.
    await start(r, ann);
    expect(state(r).round).toBe(2);
    score(kartOf(r, ann), 3, 1);
    score(kartOf(r, bea), 3, 0);
    score(kartOf(r, cy), 0, 4);
    await endNow(r);
    const again = state(r).results!;
    expect(again.rows.map((x) => x.id)).toEqual([bea.you, ann.you, cy.you]);
    expect(again.rows.map((x) => x.place)).toEqual([1, 2, 3]);
    expect(again.winnerId).toBe(bea.you);
    expect(player(r, bea).wins).toBe(1);
    expect(logged(r, "Bea wins round 2")).toBe(true);

    // Back to the lobby clears the round.
    await r.say(ann, { t: "lobby" });
    const s = state(r);
    expect(s.phase).toBe("lobby");
    expect(s.results).toBeNull();
    expect(s.startAt).toBeNull();
    expect(s.players.every((p: PlayerState) => p.slot === -1)).toBe(true);
    expect(player(r, bea).wins).toBe(1);
  });

  it("counts no win in a solo round, and keeps the fillers' rows", async () => {
    const { r, ws } = await room(["Ann"]);
    await start(r, ws[0]);
    score(kartOf(r, ws[0]), 5, 0);
    await endNow(r);
    const res = state(r).results!;
    expect(res.solo).toBe(true);
    expect(res.winnerId).toBeNull();
    expect(res.rows[0].id).toBe(ws[0].you);
    expect(res.rows.filter((x) => x.filler)).toHaveLength(3);
    expect(state(r).players).toHaveLength(1);
    expect(state(r).players[0].wins).toBe(0);
    expect(logged(r, "finished 1st of 4")).toBe(true);
  });

  it("against a CPU from the lobby isn't solo, and the CPU can win", async () => {
    const { r, ws } = await room(["Ann"], { fill: 0 });
    await r.say(ws[0], { t: "addCpu", level: "easy" });
    await start(r, ws[0]);
    const cpu = state(r).players.find((p) => p.cpu)!;
    score(world(r).karts[cpu.slot]!, 2, 0);
    await endNow(r);
    const res = state(r).results!;
    expect(res.solo).toBe(false);
    expect(res.winnerId).toBe(cpu.id);
    expect(state(r).players.find((p) => p.id === cpu.id)!.wins).toBe(1);
  });

  it("a newcomer between rounds plays the next one", async () => {
    const { r, ws } = await room(["Ann"]);
    await start(r, ws[0]);
    await endNow(r);
    const bea = await r.connect("Bea");
    expect(player(r, bea).spectator).toBe(false);
    await start(r, ws[0]);
    expect(player(r, bea).slot).toBeGreaterThanOrEqual(0);
    expect(state(r).players.filter((p) => p.slot >= 0)).toHaveLength(4);
    expect(world(r).karts.filter(Boolean)).toHaveLength(Math.min(4, MAX_KARTS));
  });
});
