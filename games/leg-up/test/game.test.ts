// The rules on their own (no room around them): seating a run, the input queue, and the alarm's
// deadlines. The room tests drive the same rules through real sockets.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AWAY_MS, IN_JUMP, IN_RIGHT, INTRO_TICKS } from "../src/shared/constants";
import { TEST_LEVEL } from "../src/shared/levels/test-level";
import type { Frame, GameState } from "../src/shared/protocol";
import { EV_JUMP } from "../src/shared/sim";
import { Game, MAX_QUEUE, newGameState, setLevelsForTest, type GameIO, type Live } from "../src/worker/game";

let now = 1_000_000;
let here = new Set<string>();
const io: GameIO = { now: () => now, isConnected: (id) => here.has(id) };

beforeEach(() => {
  setLevelsForTest([TEST_LEVEL, { ...TEST_LEVEL, id: "two" }]);
  now = 1_000_000;
  here = new Set();
});
afterEach(() => setLevelsForTest(null));

/** A game in the lobby with these players, all here (the first is the host). */
function lobby(n: number): { s: GameState; live: Live | null; game: () => Game } {
  const box: { s: GameState; live: Live | null; game: () => Game } = {
    s: newGameState("ABCDE", now),
    live: null,
    game: () => {
      const g = new Game(box.s, io, box.live);
      return g;
    },
  };
  for (let i = 0; i < n; i++) {
    const g = box.game();
    const p = g.addHuman(`P${i}`);
    here.add(p.id);
  }
  return box;
}

/** Run an action on a fresh Game, keeping what it leaves in memory. */
function act(box: ReturnType<typeof lobby>, fn: (g: Game) => void): Game {
  const g = box.game();
  fn(g);
  box.live = g.live;
  return g;
}

describe("the rules", () => {
  it("a start seats everyone here in join order", () => {
    const box = lobby(3);
    act(box, (g) => g.start("p1"));
    expect(box.s).toMatchObject({ phase: "playing", count: 3, solo: false, seats: ["p1", "p2", "p3"], run: 1 });
    expect(box.live!.world.chars).toHaveLength(3);
  });

  it("a jump pressed and let go before its step still counts, once, and frames carry the held bits", () => {
    const box = lobby(2);
    act(box, (g) => g.start("p1"));
    // Past the intro, standing still.
    while (box.live!.world.tick < INTRO_TICKS + 30) {
      now += 50;
      act(box, (g) => g.tick());
    }
    const tick = box.live!.world.tick;
    act(box, (g) => {
      g.input("p1", 1, tick, [IN_RIGHT | IN_JUMP]);
      g.input("p1", 1, tick, [IN_RIGHT]);
    });
    now += 50;
    const g = act(box, (g) => g.tick());
    const f = g.outbox.find((m) => m.t === "f") as Frame;
    expect(f.k).toBe(box.live!.world.tick);
    expect(f.b).toEqual([IN_RIGHT, 0]);
    expect(f.e.filter((e) => e[0] === EV_JUMP && e[1] === 0)).toHaveLength(1);
    expect(box.live!.world.events).toHaveLength(0);
  });

  it("caps each character's queue", () => {
    const box = lobby(2);
    act(box, (g) => g.start("p1"));
    act(box, (g) => {
      for (let i = 0; i < MAX_QUEUE + 20; i++) g.input("p1", 1, 60, [i % 2 ? IN_RIGHT : 0]);
    });
    expect(box.live!.queues[0]).toHaveLength(MAX_QUEUE);
  });

  it("someone away too long while a level shows cleared is sat out, without a new run", () => {
    const box = lobby(2);
    act(box, (g) => g.start("p1"));
    box.s.phase = "cleared";
    box.s.phaseDeadline = now + 60_000;
    here.delete("p2");
    act(box, (g) => g.setConnected("p2", false));
    expect(box.s.players[1].awaySince).toBe(now);
    now += AWAY_MS;
    act(box, (g) => g.onTimer());
    expect(box.s.players[1]).toMatchObject({ awaySince: null, slot: -1 });
    expect(box.s).toMatchObject({ phase: "cleared", run: 1 });
  });
});
