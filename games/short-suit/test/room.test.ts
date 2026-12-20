// The real room (the kit's Room and this game's GameRoom) with fake sockets and storage: joining
// and starting, whole games driven by sockets and alarms, reloads, dropped players, leaving,
// restarts and hibernation, and how the hidden hands are saved and recovered.
import { type FakeSocket, type Json, type TestRoom, internals, openRoom } from "@warrick/kit/testing/room";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AWAY_MS, SEATS } from "../src/shared/constants";
import type { GameState, Hands } from "../src/shared/protocol";
import { TWO_OF_CLUBS, legalPlays } from "../src/shared/rules";
import { GameRoom } from "../src/worker/room";

const T0 = 1_000_000_000_000;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});
afterEach(() => {
  vi.useRealTimers();
});

interface HandMsg {
  t: "hand";
  hand: number;
  cards: number[];
  pass: number[] | null;
  received: number[] | null;
}

/** The room's state and hands, and a player by name. */
function peek(r: TestRoom<GameRoom>) {
  const s = () => internals<GameState, Hands>(r.room).state!;
  const live = () => internals<GameState, Hands>(r.room).live;
  return { s, live, byName: (name: string) => s().players.find((p) => p.name === name)! };
}

/** Let the clock reach the room's alarm, and run it. */
async function fireAlarm(r: TestRoom<GameRoom>) {
  const at = r.storage.alarm()!;
  if (Date.now() < at) vi.setSystemTime(at);
  await r.room.alarm();
}

const lastHand = (ws: FakeSocket) => ws.last("hand") as HandMsg | undefined;

/** Open a room, connect these players, set the settings and start. */
async function started(names: string[], settings: Json = {}) {
  const r = await openRoom(GameRoom);
  const ws: Record<string, FakeSocket> = {};
  for (const n of names) ws[n] = await r.connect(n);
  await r.say(ws[names[0]], { t: "settings", settings: { turnSeconds: 0, ...settings } });
  await r.say(ws[names[0]], { t: "start" });
  return { r, ws, ...peek(r) };
}

/**
 * One step of a game, as players would take it: everyone here who hasn't passed passes their
 * first three cards, the player whose turn it is plays their lowest legal card (from the hand
 * they were sent), everyone says they're ready after a hand, and otherwise the alarm runs.
 */
async function step(r: TestRoom<GameRoom>, ws: Record<string, FakeSocket>) {
  const { s } = peek(r);
  const st = s();
  const mine = Object.values(ws).filter((w) => w.readyState === WebSocket.OPEN && st.order.includes(w.you));
  const me = (id: string | null) => mine.find((w) => w.you === id && !st.players.find((p) => p.id === id)!.cpu);
  if (st.phase === "passing") {
    const w = mine.find((w) => !st.players.find((p) => p.id === w.you)!.passed && !st.players.find((p) => p.id === w.you)!.cpu);
    if (w) return r.say(w, { t: "pass", cards: lastHand(w)!.cards.slice(0, 3) });
  } else if (st.phase === "playing" && st.turnId && me(st.turnId)) {
    const w = me(st.turnId)!;
    const hand = lastHand(w)!;
    const legal = legalPlays({
      hand: hand.cards,
      trick: st.trick.map((t) => t.card),
      firstTrick: st.tricks.length === 0,
      heartsBroken: st.heartsBroken,
    });
    return r.say(w, { t: "play", card: legal[0] });
  } else if (st.phase === "handEnd") {
    const w = mine.find((w) => !st.players.find((p) => p.id === w.you)!.ready);
    if (w) return r.say(w, { t: "ready" });
  }
  await fireAlarm(r);
}

describe("joining and starting", () => {
  it("seats four, lets a fifth watch, deals 13 each and sends each human only their own", async () => {
    const { r, ws, s, live } = await started(["Ann", "Bo", "Cy", "Di", "Ed"]);
    expect(s().phase).toBe("passing");
    const ed = s().players.find((p) => p.id === ws.Ed.you)!;
    expect(ed.spectator).toBe(true);
    expect(s().order).toHaveLength(SEATS);
    expect(s().order).not.toContain(ws.Ed.you);
    expect(s().players.some((p) => p.cpu)).toBe(false);
    for (const n of ["Ann", "Bo", "Cy", "Di"]) {
      const h = lastHand(ws[n])!;
      expect(h).toEqual({ t: "hand", hand: 1, cards: live()!.cards[ws[n].you], pass: null, received: null });
      expect(h.cards).toHaveLength(13);
      expect(ws[n].all("hand")).toHaveLength(1);
    }
    expect(ws.Ed.all("hand")).toEqual([]);
    // A late arrival watches too.
    const late = await r.connect("Late");
    expect(s().players.find((p) => p.id === late.you)!.spectator).toBe(true);
    expect(late.all("hand")).toEqual([]);
  });

  it("plays solo: one human and three CPUs", async () => {
    const { ws, s } = await started(["Ann"]);
    expect(s().order).toHaveLength(SEATS);
    expect(s().players.filter((p) => p.cpu && p.auto)).toHaveLength(3);
    expect(lastHand(ws.Ann)!.cards).toHaveLength(13);
  });

  it("sends the hand before the state that comes with it", async () => {
    const r = await openRoom(GameRoom);
    const ann = await r.connect("Ann");
    await r.say(ann, { t: "start" });
    const types = ann.received.map((m) => m.t);
    const i = types.lastIndexOf("hand");
    expect(types.slice(i)).toEqual(["hand", "state"]);
  });
});

describe("a whole game", () => {
  it("plays to game over with sockets and CPUs, then plays again", async () => {
    const { r, ws, s } = await started(["Ann", "Bo"], { target: 50, turnSeconds: 15 });
    for (let i = 0; i < 5000 && s().phase !== "gameover"; i++) await step(r, ws);
    expect(s().phase).toBe("gameover");
    const st = s();
    expect(st.results.length).toBeGreaterThan(1);
    for (const res of st.results) expect(Object.values(res.taken).reduce((a, b) => a + b, 0)).toBe(26);
    expect(st.players.some((p) => p.score >= 50)).toBe(true);
    const low = Math.min(...st.players.map((p) => p.score));
    expect(st.winnerIds.sort()).toEqual(
      st.players
        .filter((p) => p.score === low)
        .map((p) => p.id)
        .sort(),
    );
    expect(st.timer).toBeNull();
    // Each hand everyone human was sent their cards.
    for (const n of ["Ann", "Bo"]) {
      const hands = new Set(ws[n].all("hand").map((m) => m.hand));
      expect(hands.size).toBe(st.results.length);
    }

    // Play again.
    await r.say(ws.Bo, { t: "start" });
    expect(ws.Bo.last("error")).toEqual({ t: "error", message: "Only the host can do that" });
    await r.say(ws.Ann, { t: "start" });
    expect(s().phase).toBe("passing");
    expect(s().hand).toBe(1);
    expect(s().results).toEqual([]);
    expect(s().players.every((p) => p.score === 0)).toBe(true);
  });
});

describe("players coming and going", () => {
  it("puts a reloaded player back in their seat with the same hand", async () => {
    const { r, ws, s } = await started(["Ann", "Bo"]);
    await step(r, ws); // somebody passes
    const before = lastHand(ws.Ann)!;
    const pid = ws.Ann.you;
    await r.drop(ws.Ann);
    const back = await r.connect("Ann");
    expect(back.you).toBe(pid);
    expect(lastHand(back)).toEqual(before);
    expect(s().players.find((p) => p.id === pid)!.connected).toBe(true);
    // The welcome comes first, then the hand.
    expect(back.received.map((m) => m.t).slice(0, 2)).toEqual(["welcome", "hand"]);
  });

  it("has a CPU play for a dropped player after the grace, and keeps their seat", async () => {
    const { r, ws, s } = await started(["Ann", "Bo"], { turnSeconds: 30 });
    // Play until it's Bo's turn mid-trick.
    for (let i = 0; i < 500 && !(s().phase === "playing" && s().turnId === ws.Bo.you); i++) await step(r, ws);
    expect(s().turnId).toBe(ws.Bo.you);
    const cards = lastHand(ws.Bo)!.cards;
    const n = s().trick.length;
    vi.setSystemTime(Date.now() + 1000);
    await r.drop(ws.Bo);
    expect(s().turnDeadline).toBe(Date.now() + AWAY_MS);
    await fireAlarm(r);
    expect(s().trick.length === n + 1 || (n === 3 && s().trick.length === 4)).toBe(true);
    expect(s().trick.at(-1)!.by).toBe(ws.Bo.you);
    const log = internals(r.room).log.map((l) => l.text);
    expect(log).toContain("Bo is away, so a CPU played for them");
    const back = await r.connect("Bo");
    expect(back.you).toBe(ws.Bo.you);
    expect(lastHand(back)!.cards).toEqual(cards.filter((c) => c !== s().trick.at(-1)!.card));
    expect(s().players.find((p) => p.id === back.you)!.cpu).toBeNull();
  });

  it("hands a leaver's seat to a CPU, and their token never drives it again", async () => {
    const { r, ws, s } = await started(["Ann", "Bo"]);
    const pid = ws.Ann.you;
    const tab = await r.connect("Ann"); // a second tab
    await r.say(ws.Ann, { t: "leave" });
    expect(ws.Ann.closedWith).toBe(1000);
    expect(tab.closedWith).toBe(1000);
    const seat = s().players.find((p) => p.id === pid)!;
    expect(seat).toMatchObject({ cpu: "normal", auto: true, connected: true, spectator: false });
    expect(s().hostId).toBe(ws.Bo.you);
    expect(Object.values(internals(r.room).tokens)).not.toContain(pid);
    expect(Object.values(r.storage.data.get("tokens") as object)).not.toContain(pid);
    // Coming back, they're somebody new, watching.
    const again = await r.connect("Ann");
    expect(again.you).not.toBe(pid);
    expect(s().players.find((p) => p.id === again.you)!.spectator).toBe(true);
    expect(again.all("hand")).toEqual([]);
    await r.say(again, { t: "pass", cards: [0, 1, 2] });
    expect(again.last("error")).toEqual({ t: "error", message: "You're watching this game" });
    // And the game goes on without them.
    for (let i = 0; i < 300 && s().hand === 1; i++) await step(r, { Bo: ws.Bo });
    expect(s().hand).toBe(2);
  });

  it("answers moves from the wrong player or at the wrong time with errors", async () => {
    const r = await openRoom(GameRoom);
    const ann = await r.connect("Ann");
    const bo = await r.connect("Bo");
    await r.say(ann, { t: "pass", cards: [0, 1, 2] });
    expect(ann.last("error")).toEqual({ t: "error", message: "There's nothing to pass right now" });
    await r.say(ann, { t: "play", card: 0 });
    expect(ann.last("error")).toEqual({ t: "error", message: "Not right now" });
    await r.say(ann, { t: "settings", settings: { turnSeconds: 0 } });
    await r.say(ann, { t: "start" });
    const { s } = peek(r);
    await r.say(ann, { t: "play", card: 0 });
    expect(ann.last("error")).toEqual({ t: "error", message: "Pass your three cards first" });
    await r.say(ann, { t: "ready" });
    expect(ann.last("error")).toEqual({ t: "error", message: "Not right now" });
    for (const w of [ann, bo]) await r.say(w, { t: "pass", cards: lastHand(w)!.cards.slice(0, 3) });
    await r.say(ann, { t: "pass", cards: lastHand(ann)!.cards.slice(0, 3) });
    expect(ann.last("error")).toEqual({ t: "error", message: "There's nothing to pass right now" });
    while (s().phase !== "playing") await fireAlarm(r);
    const ws = { [ann.you]: ann, [bo.you]: bo };
    // Whoever isn't on turn: not your turn. (Skip if a CPU leads.)
    for (let i = 0; i < 20 && !ws[s().turnId ?? ""]; i++) await fireAlarm(r);
    const holder = ws[s().turnId!];
    const other = holder === ann ? bo : ann;
    await r.say(other, { t: "play", card: lastHand(other)!.cards[0] });
    expect(other.last("error")).toEqual({ t: "error", message: "It's not your turn" });
    const notMine = [...Array(52).keys()].find((c) => !lastHand(holder)!.cards.includes(c))!;
    await r.say(holder, { t: "play", card: notMine });
    expect(holder.last("error")).toEqual({ t: "error", message: "That card isn't in your hand" });
  });
});

describe("restarts", () => {
  it("resume mid-pass with the same cards and passes", async () => {
    const first = await started(["Ann", "Bo"]);
    await first.r.say(first.ws.Ann, { t: "pass", cards: lastHand(first.ws.Ann)!.cards.slice(0, 3) });
    const before = { Ann: lastHand(first.ws.Ann)!, Bo: lastHand(first.ws.Bo)! };
    expect(before.Ann.pass).toHaveLength(3);
    const r = await first.r.restart();
    const { s } = peek(r);
    const ann = await r.connect("Ann");
    const bo = await r.connect("Bo");
    expect(lastHand(ann)).toEqual(before.Ann);
    expect(lastHand(bo)).toEqual(before.Bo);
    expect(s().phase).toBe("passing");
    // Bo passes, and the cards change hands.
    await r.say(bo, { t: "pass", cards: lastHand(bo)!.cards.slice(0, 3) });
    expect(s().phase).toBe("playing");
    expect(lastHand(ann)!.received).toHaveLength(3);
  });

  it("resume mid-trick, and with a full trick on show", async () => {
    const first = await started(["Ann", "Bo"]);
    const { s } = first;
    for (let i = 0; i < 500 && !(s().phase === "playing" && s().trick.length === 2); i++) await step(first.r, first.ws);
    const trick = structuredClone(s().trick);
    const before = { Ann: lastHand(first.ws.Ann)!, Bo: lastHand(first.ws.Bo)! };
    let r = await first.r.restart();
    let ws = { Ann: await r.connect("Ann"), Bo: await r.connect("Bo") };
    expect(peek(r).s().trick).toEqual(trick);
    expect(lastHand(ws.Ann)).toEqual(before.Ann);
    expect(lastHand(ws.Bo)).toEqual(before.Bo);
    // Play on to a full trick, then restart again.
    for (let i = 0; i < 50 && peek(r).s().trick.length < 4; i++) await step(r, ws);
    const full = structuredClone(peek(r).s().trick);
    expect(full).toHaveLength(4);
    expect(peek(r).s().timer!.kind).toBe("trick");
    r = await r.restart();
    ws = { Ann: await r.connect("Ann"), Bo: await r.connect("Bo") };
    expect(peek(r).s().trick).toEqual(full);
    await fireAlarm(r);
    expect(peek(r).s().trick).toEqual([]);
    expect(peek(r).s().tricks.at(-1)!.plays).toEqual(full);
  });

  it("deal the hand again when its cards are missing", async () => {
    const first = await started(["Ann", "Bo"]);
    for (let i = 0; i < 500 && !(first.s().phase === "playing" && first.s().trick.length === 1); i++)
      await step(first.r, first.ws);
    first.r.storage.data.delete("hands");
    const r = await first.r.restart();
    const { s, live } = peek(r);
    const ann = await r.connect("Ann");
    expect(internals(r.room).log.map((l) => l.text)).toContain("The server restarted, so hand 1 was dealt again");
    expect(s().phase).toBe("passing");
    expect(s().trick).toEqual([]);
    expect(lastHand(ann)).toEqual({ t: "hand", hand: 1, cards: live()!.cards[ann.you], pass: null, received: null });
    expect(r.storage.data.get("hands")).toEqual(live());
    const bo = await r.connect("Bo");
    expect(lastHand(bo)!.cards).toEqual(live()!.cards[bo.you]);
  });

  it("deal the hand again when the saved cards are another hand's", async () => {
    const first = await started(["Ann", "Bo"]);
    const stale = structuredClone(first.live()!);
    stale.hand = 0;
    first.r.storage.data.set("hands", stale);
    const r = await first.r.restart();
    await r.connect("Ann");
    expect(peek(r).live()!.hand).toBe(1);
    expect(peek(r).live()).not.toEqual(stale);
  });

  it("survive hibernation with the same sockets", async () => {
    const first = await started(["Ann", "Bo"]);
    await first.r.say(first.ws.Ann, { t: "pass", cards: lastHand(first.ws.Ann)!.cards.slice(0, 3) });
    const r = await first.r.wake();
    await r.say(first.ws.Bo, { t: "pass", cards: lastHand(first.ws.Bo)!.cards.slice(0, 3) });
    const { s } = peek(r);
    expect(s().phase).toBe("playing");
    for (let i = 0; i < 300 && s().hand === 1; i++) await step(r, first.ws);
    expect(s().hand).toBe(2);
  });
});

describe("the hands in storage", () => {
  it("are saved in the same write as the state, and only when they change", async () => {
    const r = await openRoom(GameRoom);
    const { s, live } = peek(r);
    const ann = await r.connect("Ann");
    await r.say(ann, { t: "settings", settings: { turnSeconds: 0 } });
    const put = vi.spyOn(r.storage, "put");
    const written = () =>
      put.mock.calls.map(([keys]) =>
        Object.keys(keys as object)
          .filter((k) => k === "hands" || k === "state")
          .sort(),
      );
    await r.say(ann, { t: "start" });
    expect(written()).toEqual([["hands", "state"]]);
    expect(r.storage.data.get("hands")).toEqual(live());
    // A chat doesn't change the hands (the kit saves the state with every write).
    put.mockClear();
    await r.say(ann, { t: "chat", text: "hi" });
    expect(written()).toEqual([["state"]]);
    // A pass changes both.
    put.mockClear();
    await r.say(ann, { t: "pass", cards: lastHand(ann)!.cards.slice(0, 3) });
    expect(written()).toEqual([["hands", "state"]]);
    expect(s().phase).toBe("playing");
    // A CPU's play moves a card: both again. A trick being collected: the state only.
    for (let i = 0; i < 20 && s().trick.length < 4; i++) {
      put.mockClear();
      if (s().turnId === ann.you) {
        const h = lastHand(ann)!;
        const legal = legalPlays({ hand: h.cards, trick: s().trick.map((t) => t.card), firstTrick: true, heartsBroken: false });
        await r.say(ann, { t: "play", card: legal[0] });
      } else await fireAlarm(r);
      expect(written()).toEqual([["hands", "state"]]);
    }
    expect(s().trick.map((t) => t.card)).toContain(TWO_OF_CLUBS);
    put.mockClear();
    await fireAlarm(r);
    expect(written()).toEqual([["state"]]);
  });
});
