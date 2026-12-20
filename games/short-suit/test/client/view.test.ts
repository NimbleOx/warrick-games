import { describe, expect, it } from "vitest";
import type { GameState, HandResult, PlayerState } from "../../src/shared/protocol";
import { DEFAULT_SETTINGS } from "../../src/shared/protocol";
import { QUEEN_OF_SPADES, TWO_OF_CLUBS, card, CLUBS, DIAMONDS, HEARTS, SPADES } from "../../src/shared/rules";
import {
  cardErrors,
  listNames,
  myTurnPrompt,
  passButtonText,
  passTargetId,
  playContext,
  posOf,
  scoreSheet,
  seatsAround,
  togglePick,
  trickTaker,
  trickView,
  turnPrompt,
  waitingReady,
  waitingToPass,
} from "../../src/client/view";

const ORDER = ["a", "b", "c", "d"];
const NAMES: Record<string, string> = { a: "Ann", b: "Bo", c: "Cy", d: "Di" };
const name = (id: string | null | undefined) => (id ? (NAMES[id] ?? "?") : "?");

function player(id: string, over: Partial<PlayerState> = {}): PlayerState {
  return {
    id,
    name: NAMES[id] ?? id,
    color: "#fff",
    cpu: null,
    connected: true,
    spectator: false,
    score: 0,
    handPoints: 0,
    tricks: 0,
    cards: 13,
    passed: false,
    ready: false,
    auto: false,
    place: null,
    ...over,
  };
}

function state(over: Partial<GameState> = {}): GameState {
  return {
    code: "ABCDE",
    createdAt: 0,
    lastActive: 0,
    phase: "playing",
    hostId: "a",
    settings: { ...DEFAULT_SETTINGS },
    players: ORDER.map((id) => player(id)),
    nextPlayerNum: 5,
    hand: 1,
    order: ORDER,
    passDir: "left",
    turnId: "a",
    trick: [],
    tricks: [],
    heartsBroken: false,
    turnDeadline: null,
    results: [],
    timer: null,
    winnerIds: [],
    ...over,
  };
}

const done = { plays: ORDER.map((by, i) => ({ by, card: card(CLUBS, i) })), winnerId: "d", points: 0 };

describe("seats around the table", () => {
  it("puts you at the bottom and the next seat clockwise on your left", () => {
    expect(seatsAround(ORDER, "c")).toEqual(["c", "d", "a", "b"]);
    expect(posOf(ORDER, "c", "c")).toBe("bottom");
    expect(posOf(ORDER, "c", "d")).toBe("left");
    expect(posOf(ORDER, "c", "a")).toBe("top");
    expect(posOf(ORDER, "c", "b")).toBe("right");
  });

  it("shows anyone watching the table from seat 0's side", () => {
    expect(seatsAround(ORDER, "zed")).toEqual(ORDER);
    expect(posOf(ORDER, "zed", "a")).toBe("bottom");
    expect(posOf(ORDER, "zed", "b")).toBe("left");
    expect(posOf(ORDER, "a", "zed")).toBeNull();
  });

  it("passes left to the seat on your left, right to the right, across to the top", () => {
    expect(passTargetId(state({ passDir: "left" }), "a")).toBe("b");
    expect(posOf(ORDER, "a", passTargetId(state({ passDir: "left" }), "a")!)).toBe("left");
    expect(posOf(ORDER, "a", passTargetId(state({ passDir: "right" }), "a")!)).toBe("right");
    expect(posOf(ORDER, "a", passTargetId(state({ passDir: "across" }), "a")!)).toBe("top");
    expect(passTargetId(state({ passDir: "hold" }), "a")).toBeNull();
    expect(passTargetId(state(), "zed")).toBeNull();
  });
});

describe("which cards can be played, and the prompt that says so", () => {
  const twoClubs = [TWO_OF_CLUBS, card(CLUBS, 9), card(HEARTS, 4), QUEEN_OF_SPADES];

  it("the two of clubs leads the first trick", () => {
    const ctx = playContext(state(), twoClubs);
    expect(myTurnPrompt(ctx)).toBe("The two of clubs leads");
    const errs = cardErrors(ctx);
    expect(errs.get(TWO_OF_CLUBS)).toBeNull();
    expect(errs.get(card(CLUBS, 9))).toMatch(/two of clubs/);
  });

  it("hearts can't be led until broken, unless that's all you hold", () => {
    const hand = [card(DIAMONDS, 3), card(HEARTS, 4)];
    const ctx = playContext(state({ tricks: [done] }), hand);
    expect(myTurnPrompt(ctx)).toBe("Lead anything but hearts");
    expect(cardErrors(ctx).get(card(HEARTS, 4))).toMatch(/Hearts can't be led/);
    expect(myTurnPrompt(playContext(state({ tricks: [done] }), [card(HEARTS, 4)]))).toBe("Only hearts left: lead one");
    expect(myTurnPrompt(playContext(state({ tricks: [done], heartsBroken: true }), hand))).toBe("Lead any card");
  });

  it("asks you to follow suit, and says why the others can't go", () => {
    const s = state({ tricks: [done], trick: [{ by: "d", card: card(SPADES, 3) }] });
    const hand = [card(SPADES, 8), card(HEARTS, 2), card(CLUBS, 5)];
    const ctx = playContext(s, hand);
    expect(myTurnPrompt(ctx)).toBe("Follow suit: spades");
    const errs = cardErrors(ctx);
    expect(errs.get(card(SPADES, 8))).toBeNull();
    expect(errs.get(card(HEARTS, 2))).toMatch(/follow suit/);
    expect(errs.get(card(CLUBS, 5))).toMatch(/follow suit/);
  });

  it("can't follow: no points on the first trick, anything after", () => {
    const first = state({ trick: [{ by: "d", card: TWO_OF_CLUBS }] });
    const hand = [card(DIAMONDS, 2), card(HEARTS, 2), QUEEN_OF_SPADES];
    expect(myTurnPrompt(playContext(first, hand))).toBe("No clubs: play anything but points");
    expect(cardErrors(playContext(first, hand)).get(QUEEN_OF_SPADES)).toMatch(/point cards/);
    expect(myTurnPrompt(playContext(first, [card(HEARTS, 2), QUEEN_OF_SPADES]))).toBe("Only point cards left: play any");
    const later = state({ tricks: [done], trick: [{ by: "d", card: card(CLUBS, 7) }] });
    expect(myTurnPrompt(playContext(later, hand))).toBe("No clubs: play any card");
  });

  it("says whose turn it is when it isn't yours", () => {
    expect(turnPrompt(state({ turnId: "b" }), "a", [TWO_OF_CLUBS], name)).toBe("Bo leads the two of clubs");
    expect(turnPrompt(state({ turnId: "b", tricks: [done] }), "a", [], name)).toBe("Bo leads");
    expect(turnPrompt(state({ turnId: "c", tricks: [done], trick: [{ by: "b", card: 5 }] }), "a", [], name)).toBe("Cy to play");
    expect(turnPrompt(state({ turnId: "a" }), "a", [TWO_OF_CLUBS], name)).toBe("The two of clubs leads");
  });

  it("names who takes a full trick on show, and the points with it", () => {
    const trick = [
      { by: "a", card: card(SPADES, 3) },
      { by: "b", card: QUEEN_OF_SPADES },
      { by: "c", card: card(SPADES, 12) },
      { by: "d", card: card(HEARTS, 12) },
    ];
    expect(trickTaker(trick)).toEqual({ id: "c", points: 14, queen: true });
    expect(trickTaker(trick.slice(0, 3))).toBeNull();
    expect(turnPrompt(state({ turnId: null, trick, tricks: [done] }), "a", [], name)).toBe("Cy takes the trick (+14)");
    expect(turnPrompt(state({ turnId: null, trick, tricks: [done] }), "c", [], name)).toBe("You take the trick (+14)");
  });

  it("places each trick card toward its player and marks the high card", () => {
    const s = state({
      trick: [
        { by: "b", card: card(CLUBS, 3) },
        { by: "c", card: card(CLUBS, 9) },
        { by: "d", card: card(HEARTS, 12) },
      ],
    });
    const v = trickView(s, "a");
    expect(v.map((x) => x.pos)).toEqual(["left", "top", "right"]);
    expect(v.map((x) => x.high)).toEqual([false, true, false]);
  });

  it("watchers see the table but get no turn prompt of their own", () => {
    const s = state({ turnId: "a", players: [...ORDER.map((id) => player(id)), player("w", { spectator: true })] });
    expect(turnPrompt(s, "w", null, name)).toBe("Ann leads the two of clubs");
  });
});

describe("passing", () => {
  it("toggles up to three cards and says why not a fourth", () => {
    let r = togglePick([], 5);
    r = togglePick(r.picked, 2);
    r = togglePick(r.picked, 9);
    expect(r.picked).toEqual([2, 5, 9]);
    const four = togglePick(r.picked, 11);
    expect(four.picked).toEqual([2, 5, 9]);
    expect(four.error).toMatch(/tap one to put it back/);
    expect(togglePick(r.picked, 5)).toEqual({ picked: [2, 9], error: null });
  });

  it("the button says how many more, then where they go", () => {
    expect(passButtonText(0, "left", "Bo")).toBe("Pick 3 cards to pass left");
    expect(passButtonText(2, "left", "Bo")).toBe("Pick 1 more");
    expect(passButtonText(3, "across", "Cy")).toBe("Pass 3 across to Cy");
  });

  it("names who hasn't passed, and the prompt waits for them", () => {
    const players = ORDER.map((id) => player(id, { passed: id === "a" || id === "c" }));
    const s = state({ phase: "passing", turnId: null, players });
    expect(waitingToPass(s)).toEqual(["b", "d"]);
    expect(turnPrompt(s, "a", [], name)).toBe("Waiting for Bo and Di to pass");
    expect(turnPrompt(s, "b", [], name)).toBe("Pick three cards to pass left to Cy");
  });
});

describe("hand end and the score sheet", () => {
  it("waits only for humans who are here", () => {
    const players = [player("a", { ready: true }), player("b", { cpu: "easy" }), player("c", { connected: false }), player("d")];
    expect(waitingReady(state({ phase: "handEnd", players }))).toEqual(["d"]);
  });

  it("keeps running totals and marks a moon", () => {
    const results: HandResult[] = [
      { hand: 1, passDir: "left", taken: { a: 3, b: 0, c: 10, d: 13 }, points: { a: 3, b: 0, c: 10, d: 13 }, moonId: null },
      { hand: 2, passDir: "right", taken: { a: 0, b: 26, c: 0, d: 0 }, points: { a: 26, b: 0, c: 26, d: 26 }, moonId: "b" },
    ];
    const rows = scoreSheet(results, ["b", "a", "c", "d"]);
    expect(rows).toHaveLength(2);
    expect(rows[0].cells.map((c) => c.total)).toEqual([0, 3, 10, 13]);
    expect(rows[1].cells.map((c) => c.total)).toEqual([0, 29, 36, 39]);
    expect(rows[1].cells[0]).toMatchObject({ id: "b", moon: true, points: 0, taken: 26 });
    expect(rows[1].cells.filter((c) => c.moon)).toHaveLength(1);
  });

  it("copes with someone in the results who has since left", () => {
    const results: HandResult[] = [{ hand: 1, passDir: "left", taken: { gone: 26 }, points: { gone: 0, a: 26 }, moonId: "gone" }];
    expect(scoreSheet(results, ["a"])[0].cells).toEqual([{ id: "a", points: 26, taken: 0, moon: false, total: 26 }]);
  });

  it("lists names in plain English", () => {
    expect(listNames([])).toBe("");
    expect(listNames(["Ann"])).toBe("Ann");
    expect(listNames(["Ann", "Bo"])).toBe("Ann and Bo");
    expect(listNames(["Ann", "Bo", "Cy"])).toBe("Ann, Bo and Cy");
  });
});
