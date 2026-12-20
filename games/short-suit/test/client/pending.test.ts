import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Outbox, passSettled, playSettled } from "../../src/client/pending";
import type { GameState } from "../../src/shared/protocol";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

type S = Pick<GameState, "phase" | "hand" | "trick" | "tricks" | "players">;

function s(over: Partial<S> = {}): S {
  return { phase: "playing", hand: 2, trick: [], tricks: [], players: [], ...over };
}

describe("a move on its way", () => {
  it("is given up on if the server doesn't answer, handing back what it was", () => {
    const timedOut = vi.fn();
    const box = new Outbox<number>(6000, timedOut);
    box.send(7);
    expect(box.waiting).toBe(true);
    expect(box.value).toBe(7);
    vi.advanceTimersByTime(5999);
    expect(timedOut).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(timedOut).toHaveBeenCalledWith(7);
    expect(box.waiting).toBe(false);
  });

  it("isn't given up on when an earlier, settled move's time runs out", () => {
    const timedOut = vi.fn();
    const box = new Outbox<number>(6000, timedOut);
    box.send(1);
    vi.advanceTimersByTime(200);
    box.settle();
    vi.advanceTimersByTime(5700);
    box.send(2);
    vi.advanceTimersByTime(200);
    expect(timedOut).not.toHaveBeenCalled();
    expect(box.value).toBe(2);
    box.settle();
    vi.advanceTimersByTime(60_000);
    expect(timedOut).not.toHaveBeenCalled();
  });
});

describe("a card on its way to the table", () => {
  const p = { card: 30, hand: 2 };

  it("stays out of the hand while other players' moves arrive", () => {
    expect(playSettled(s({ trick: [{ by: "b", card: 31 }] }), "a", p)).toBe(false);
  });

  it("is settled once the table shows it, in this trick or a finished one", () => {
    expect(playSettled(s({ trick: [{ by: "a", card: 30 }] }), "a", p)).toBe(true);
    expect(playSettled(s({ tricks: [{ plays: [{ by: "a", card: 30 }], winnerId: "a", points: 0 }] }), "a", p)).toBe(true);
  });

  it("is settled if the clock played a different card for me, or the hand moved on", () => {
    expect(playSettled(s({ trick: [{ by: "a", card: 12 }] }), "a", p)).toBe(true);
    expect(playSettled(s({ hand: 3 }), "a", p)).toBe(true);
    expect(playSettled(s({ phase: "handEnd" }), "a", p)).toBe(true);
  });
});

describe("a pass on its way", () => {
  const p = { cards: [1, 2, 3], hand: 2 };
  const me = (passed: boolean) => [{ id: "a", passed }] as GameState["players"];

  it("waits until the state shows I've passed", () => {
    expect(passSettled(s({ phase: "passing", players: me(false) }), "a", p)).toBe(false);
    expect(passSettled(s({ phase: "passing", players: me(true) }), "a", p)).toBe(true);
    expect(passSettled(s({ phase: "playing", players: me(false) }), "a", p)).toBe(true);
  });
});
