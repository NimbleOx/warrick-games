// The real room (the kit's Room and this game's GameRoom) with fake sockets and storage: input
// reaching the round, the welcome's snapshot, a round pausing when everyone goes and picking back up
// for the first one back, and a round started over after a restart.
import { internals, openRoom, type TestRoom } from "@warrick/kit/testing/room";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GameState } from "../src/shared/protocol";
import type { Dir, Sim } from "../src/shared/sim";
import { GameRoom } from "../src/worker/room";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000_000_000);
});
afterEach(() => {
  vi.useRealTimers();
});

const state = (r: TestRoom<GameRoom>) => internals<GameState, Sim>(r.room).state!;
const sim = (r: TestRoom<GameRoom>) => internals<GameState, Sim>(r.room).live;
const logged = (r: TestRoom<GameRoom>, text: string) => internals(r.room).log.some((e) => e.text?.includes(text));

/** Ann on her own (so with CPUs), half a second into round 1. */
async function playing() {
  const r = await openRoom(GameRoom);
  const ann = await r.connect("Ann");
  await r.say(ann, { t: "start" });
  expect(state(r).phase).toBe("countdown");
  expect(ann.last("snap")).toBeDefined();
  // The countdown runs off the alarm.
  vi.setSystemTime(r.storage.alarm()!);
  await r.room.alarm();
  expect(state(r).phase).toBe("playing");
  await vi.advanceTimersByTimeAsync(500);
  return { r, ann };
}

describe("a round in progress", () => {
  it("ticks and sends frames, and takes the player's input", async () => {
    const { r, ann } = await playing();
    const live = sim(r)!;
    expect(live.tick).toBeGreaterThan(0);
    expect(ann.all("frame").length).toBe(live.tick);
    // Ordinary ticks don't save.
    const puts = r.storage.puts();
    await vi.advanceTimersByTimeAsync(500);
    expect(r.storage.puts()).toBe(puts);

    const i = live.index(ann.you);
    const turns = vi.spyOn(live, "queueTurn");
    const sprints = vi.spyOn(live, "setSprint");
    const dir = ((live.snakes[i].dir + 1) % 4) as Dir;
    await r.say(ann, { t: "turn", dir: 7 });
    await r.say(ann, { t: "turn", dir: "1" });
    expect(turns).not.toHaveBeenCalled();
    await r.say(ann, { t: "turn", dir });
    expect(turns).toHaveBeenCalledWith(i, dir);
    await r.say(ann, { t: "sprint", on: "yes" });
    expect(sprints).toHaveBeenLastCalledWith(i, false);
    await r.say(ann, { t: "sprint", on: true });
    expect(sprints).toHaveBeenLastCalledWith(i, true);
  });

  it("welcomes a newcomer with the arena, in a filler's seat", async () => {
    const { r } = await playing();
    const bo = await r.connect("Bo");
    const welcome = bo.last("welcome") as { snap: { tick: number; snakes: { id: string }[] } | null };
    expect(welcome.snap).not.toBeNull();
    expect(welcome.snap!.snakes.some((s) => s.id === bo.you)).toBe(true);
    expect(state(r).phase).toBe("playing");
    expect(logged(r, "Bo takes over CPU")).toBe(true);
  });

  it("welcomes with no arena between matches", async () => {
    const r = await openRoom(GameRoom);
    const ann = await r.connect("Ann");
    expect((ann.last("welcome") as { snap: unknown }).snap).toBeNull();
  });

  it("takes a dropped player's snake off the floor, and puts it back when they return", async () => {
    const r = await openRoom(GameRoom);
    const ann = await r.connect("Ann");
    const bo = await r.connect("Bo");
    await r.say(ann, { t: "settings", settings: { fill: 0 } });
    await r.say(ann, { t: "start" });
    vi.setSystemTime(r.storage.alarm()!);
    await r.room.alarm();
    await vi.advanceTimersByTimeAsync(300);
    const live = sim(r)!;
    const i = live.index(bo.you);

    await r.drop(bo);
    await vi.advanceTimersByTimeAsync(300);
    expect(live.snakes[i].away).toBe(true);
    expect(state(r).phase).toBe("playing");

    await r.connect("Bo");
    await vi.advanceTimersByTimeAsync(300);
    expect(live.snakes[i].away).toBe(false);
    await vi.advanceTimersByTimeAsync(4000);
    expect(live.snakes[i].alive).toBe(true);
  });

  it("pauses when everyone goes, and counts down again for the first one back", async () => {
    const { r, ann } = await playing();
    await r.drop(ann);
    const tick = sim(r)!.tick;
    await vi.advanceTimersByTimeAsync(5000);
    expect(sim(r)!.tick).toBe(tick);

    const back = await r.connect("Ann");
    expect(state(r).phase).toBe("countdown");
    expect(logged(r, "Resuming round 1")).toBe(true);
    expect(sim(r)!.tick).toBe(tick);
    expect((back.last("welcome") as { snap: { tick: number } }).snap.tick).toBe(tick);
    // Ann's snake didn't leave the floor while the round stood still.
    expect(sim(r)!.snakes[sim(r)!.index(back.you)].away).toBe(false);

    vi.setSystemTime(r.storage.alarm()!);
    await r.room.alarm();
    expect(state(r).phase).toBe("playing");
    await vi.advanceTimersByTimeAsync(500);
    expect(sim(r)!.tick).toBeGreaterThan(tick);
  });

  it("starts the round over after a restart", async () => {
    const { r } = await playing();
    const after = await r.restart();
    const ann = await after.connect("Ann");
    expect(state(after).phase).toBe("countdown");
    expect(state(after).round).toBe(1);
    expect(sim(after)!.tick).toBe(0);
    expect(logged(after, "Round 1 was interrupted")).toBe(true);
    expect((ann.last("welcome") as { snap: { tick: number } }).snap.tick).toBe(0);
  });

  it("plays a whole match through the room", async () => {
    const r = await openRoom(GameRoom);
    const ann = await r.connect("Ann");
    await r.say(ann, { t: "settings", settings: { rounds: 1, minutes: 1, speed: "quick" } });
    await r.say(ann, { t: "start" });
    vi.setSystemTime(r.storage.alarm()!);
    await r.room.alarm();
    await vi.advanceTimersByTimeAsync(61_000);
    expect(state(r).phase).toBe("roundover");
    expect(state(r).result?.rows).toHaveLength(4);
    vi.setSystemTime(r.storage.alarm()!);
    await r.room.alarm();
    expect(state(r).phase).toBe("gameover");
    await r.say(ann, { t: "lobby" });
    expect(state(r).phase).toBe("lobby");
    expect(state(r).players).toHaveLength(1);
  });
});
