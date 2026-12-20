// The real room (the kit's Room and this game's GameRoom) with fake sockets and storage: frames go
// out while a round is played, controls come in, and the round picks back up for the first one back
// to an empty room, or after a restart.
import { internals, openRoom, type TestRoom } from "@warrick/kit/testing/room";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QUARTER } from "../src/shared/constants";
import type { GameState } from "../src/shared/protocol";
import type { Live } from "../src/worker/game";
import { GameRoom } from "../src/worker/room";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000_000_000);
});
afterEach(() => {
  vi.useRealTimers();
});

const state = (r: TestRoom<GameRoom>) => internals<GameState, Live>(r.room).state!;
const round = (r: TestRoom<GameRoom>) => internals<GameState, Live>(r.room).live?.round ?? null;
const logged = (r: TestRoom<GameRoom>, text: string) => internals(r.room).log.some((e) => e.text.includes(text));

/** Ann and a CPU, half a second into round 1. */
async function playing() {
  const r = await openRoom(GameRoom);
  const ann = await r.connect("Ann");
  await r.say(ann, { t: "addCpu", level: "easy" });
  await r.say(ann, { t: "start" });
  // The countdown runs off the alarm.
  vi.setSystemTime(r.storage.alarm()!);
  await r.room.alarm();
  expect(state(r).phase).toBe("playing");
  await vi.advanceTimersByTimeAsync(500);
  return { r, ann };
}

describe("a round in progress", () => {
  it("opens with the state and then the world", async () => {
    const { ann } = await playing();
    const kinds = ann.received.map((m) => m.t);
    const at = kinds.indexOf("round");
    expect(at).toBeGreaterThan(0);
    expect(kinds[at - 1]).toBe("state");
    const s = ann.received[at - 1].state as GameState;
    expect(s.phase).toBe("countdown");
    expect(s.setup!.seats.filter(Boolean)).toHaveLength(2);
  });

  it("sends the world every tick", async () => {
    const { r, ann } = await playing();
    const frames = ann.all("f");
    expect(frames.length).toBeGreaterThanOrEqual(14);
    expect(frames.at(-1)!.n).toBe(round(r)!.world.tick);
  });

  it("moves a player's paddle where their controls say", async () => {
    const { r, ann } = await playing();
    const me = state(r).players.find((p) => !p.cpu)!;
    const seat = state(r).setup!.seats.indexOf(me.id);
    await r.say(ann, { t: "in", a: QUARTER, c: 1 });
    await vi.advanceTimersByTimeAsync(300);
    const mine = round(r)!.world.seats[seat];
    expect(mine.tgt).toBe(QUARTER);
    expect(mine.a).toBeGreaterThan(QUARTER / 2);
    // Something that isn't an angle is ignored.
    await r.say(ann, { t: "in", a: "left" });
    await vi.advanceTimersByTimeAsync(100);
    expect(round(r)!.world.seats[seat].tgt).toBe(QUARTER);
  });

  it("carries on when someone arrives, and they're sent the world as it stands", async () => {
    const { r } = await playing();
    const before = round(r)!;
    const tick = before.world.tick;
    const bo = await r.connect("Bo");
    expect(state(r).phase).toBe("playing");
    const world = bo.last("welcome")!.world as { n: number } | null;
    expect(world?.n).toBe(tick);
    await vi.advanceTimersByTimeAsync(300);
    expect(round(r)).toBe(before);
    expect(before.world.tick).toBeGreaterThan(tick);
    expect(bo.all("f").length).toBeGreaterThan(0);
  });

  it("counts down again for the first one back after everyone went", async () => {
    const { r, ann } = await playing();
    await r.drop(ann);
    const tick = round(r)!.world.tick;
    await vi.advanceTimersByTimeAsync(5000);
    expect(round(r)!.world.tick).toBe(tick);
    await r.connect("Ann");
    expect(state(r).phase).toBe("countdown");
    expect(logged(r, "Round 1 resumes")).toBe(true);
    expect(round(r)!.world.tick).toBe(tick);
  });

  it("starts the round over after a restart", async () => {
    const { r } = await playing();
    const after = await r.restart();
    const ann = await after.connect("Ann");
    expect(state(after).phase).toBe("countdown");
    expect(state(after).round).toBe(1);
    expect(round(after)!.world.tick).toBe(0);
    expect(logged(after, "Round 1 restarted")).toBe(true);
    // The one who came back has the new world, by the welcome or by a round message after it.
    const got = (ann.last("welcome")!.world as { n: number } | null) ?? (ann.last("round")?.world as { n: number });
    expect(got.n).toBe(0);
  });
});
