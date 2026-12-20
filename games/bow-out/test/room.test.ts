// The room around the game: the kit's Room and this game's GameRoom, run with fake sockets and
// storage. The welcome's snapshot, inputs reaching the round, the tick loop's frames (which mustn't
// save anything), and a restart mid-round and between rounds.
import { internals, openRoom, type TestRoom } from "@warrick/kit/testing/room";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FRAME_MS } from "../src/shared/constants";
import type { Frame, GameState, Snapshot } from "../src/shared/protocol";
import type { Live } from "../src/worker/game";
import { GameRoom } from "../src/worker/room";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
});
afterEach(() => {
  vi.useRealTimers();
});

const state = (r: TestRoom<GameRoom>) => internals<GameState, Live>(r.room).state!;
const live = (r: TestRoom<GameRoom>) => internals<GameState, Live>(r.room).live;

/** Ann (the host) and Bo, in a match's first round, past its countdown. */
async function playing() {
  const r = await openRoom(GameRoom);
  const ann = await r.connect("Ann");
  const bo = await r.connect("Bo");
  await r.say(ann, { t: "start" });
  expect(state(r).phase).toBe("countdown");
  await vi.advanceTimersByTimeAsync(3200);
  expect(state(r).phase).toBe("playing");
  return { r, ann, bo };
}

/** Take Bo's archer out, as if shot, and let the room see it. */
async function boOut(r: TestRoom<GameRoom>) {
  live(r)!.round.remove(1);
  await vi.advanceTimersByTimeAsync(FRAME_MS);
  expect(state(r).phase).toBe("roundEnd");
}

describe("the room", () => {
  it("sends a snapshot in the welcome and at a round's start, then frames", async () => {
    const r = await openRoom(GameRoom);
    const ann = await r.connect("Ann");
    expect((ann.last("welcome") as { snap: Snapshot | null }).snap).toBeNull();
    const bo = await r.connect("Bo");
    await r.say(ann, { t: "start" });
    const snap = (bo.last("round") as { snap: Snapshot }).snap;
    expect(snap.run).toBe(state(r).run);
    expect(snap.f.a).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1000);
    const frames = bo.all("frame") as { run: number; f: Frame }[];
    expect(frames.length).toBeGreaterThanOrEqual(19);
    expect(frames.every((m) => m.run === snap.run)).toBe(true);

    // Someone arriving mid-round gets the round in their welcome, and watches.
    const cy = await r.connect("Cy");
    const welcome = cy.last("welcome") as { snap: Snapshot; you: string; state: GameState };
    expect(welcome.snap.run).toBe(snap.run);
    expect(welcome.snap.f.k).toBe(live(r)!.round.tick);
    expect(welcome.state.players.find((p) => p.id === welcome.you)!.spectator).toBe(true);
  });

  it("passes inputs to the round at once", async () => {
    const { r, ann, bo } = await playing();
    const round = live(r)!.round;
    await r.say(ann, { t: "draw", a: -250, p: 90 });
    expect(round.archers[0].wantDraw).toBe(true);
    expect(round.archers[0].aim).toBeCloseTo(-0.25, 5);
    await r.say(ann, { t: "cancel" });
    expect(round.archers[0].wantDraw).toBe(false);
    await r.say(bo, { t: "dodge", k: "duck" });
    expect(round.archers[1].cd).toBeGreaterThan(0);
    // A team move outside the lobby is refused.
    await r.say(bo, { t: "team", id: bo.you });
    expect(bo.last("error")).toBeTruthy();
  });

  it("doesn't save anything for frames", async () => {
    const { r, ann } = await playing();
    const puts = r.storage.puts();
    const frames = ann.all("frame").length;
    await vi.advanceTimersByTimeAsync(5000);
    expect(ann.all("frame").length).toBeGreaterThanOrEqual(frames + 99);
    expect(r.storage.puts()).toBe(puts);
  });

  it("plays a round lost to a restart again, the score kept", async () => {
    const { r } = await playing();
    await boOut(r);
    await vi.advanceTimersByTimeAsync(3600 + 3200);
    expect(state(r)).toMatchObject({ phase: "playing", round: 2 });
    const run = state(r).run;

    const after = await r.restart();
    expect(live(after)).toBeNull();
    const ann = await after.connect("Ann");
    const welcome = ann.last("welcome") as { snap: Snapshot };
    expect(welcome.snap.run).toBe(run + 1);
    expect(welcome.snap.f.k).toBe(0);
    // The welcome had it; the same round doesn't come twice.
    expect(ann.all("round")).toHaveLength(0);
    expect(state(after)).toMatchObject({ phase: "countdown", round: 2, run: run + 1 });
    expect(state(after).sides.map((x) => x.wins)).toEqual([1, 0]);
    expect(internals(after.room).log.some((e) => e.text.includes("restarted"))).toBe(true);

    // Bo's hello changes nothing, and the round goes on.
    const bo = await after.connect("Bo");
    expect((bo.last("welcome") as { snap: Snapshot }).snap.run).toBe(run + 1);
    expect(state(after).run).toBe(run + 1);
    await vi.advanceTimersByTimeAsync(3200);
    expect(state(after).phase).toBe("playing");
  });

  it("goes straight on after a restart between rounds", async () => {
    const { r } = await playing();
    await boOut(r);
    const after = await r.restart();
    const ann = await after.connect("Ann");
    expect(state(after)).toMatchObject({ phase: "countdown", round: 2 });
    expect((ann.last("welcome") as { snap: Snapshot }).snap.run).toBe(state(after).run);
    await vi.advanceTimersByTimeAsync(3200);
    expect(state(after).phase).toBe("playing");
  });

  it("carries on where it was when someone comes back to a room everyone left", async () => {
    const { r, ann, bo } = await playing();
    const tick = live(r)!.round.tick;
    await r.drop(ann);
    await r.drop(bo);
    // Nobody here: the loop stops, and the round's clock with it.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(live(r)!.round.tick).toBeLessThan(tick + 6);
    const back = await r.connect("Ann");
    expect((back.last("welcome") as { snap: Snapshot }).snap.run).toBe(state(r).run);
    expect(state(r).phase).toBe("playing");
    await vi.advanceTimersByTimeAsync(1000);
    expect(live(r)!.round.tick).toBeGreaterThan(tick + 50);
  });
});
