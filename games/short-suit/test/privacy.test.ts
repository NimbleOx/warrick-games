// Hidden cards must stay hidden. This runs the real room (the kit's Room and this game's
// GameRoom) with fake sockets and storage through whole games: humans, a lobby CPU and one the
// game seats, watchers (one from the start of the second game, one arriving mid-game), a reload,
// a restart (a deploy), a player who leaves, and players whose clock runs out. Every message
// every socket receives is recorded with what the server knew when it was sent, then checked:
// the only cards anywhere are a player's own hand (in their own `hand` message) and played cards.
import { mulberry32 } from "@warrick/kit/shared/rng";
import { FakeSocket, type Json, type TestRoom, internals, openRoom } from "@warrick/kit/testing/room";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GameState, Hands } from "../src/shared/protocol";
import { cardLabel, cardName, legalPlays } from "../src/shared/rules";
import { GameRoom } from "../src/worker/room";

type Env = TestRoom<GameRoom>;

interface Received {
  msg: Json;
  /** The player the socket was for when it was sent. */
  pid: string;
  /** The server's hidden cards when it was sent. */
  live: Hands | null;
  /** The server's state when it was sent. */
  state: GameState;
}

class Client {
  pid = "";
  sockets: FakeSocket[] = [];
  seen: Received[] = [];
  constructor(
    readonly name: string,
    readonly token: string,
  ) {}
  get ws(): FakeSocket {
    return this.sockets.at(-1)!;
  }
  get online(): boolean {
    return !!this.ws && this.ws.readyState === WebSocket.OPEN;
  }
  async connect(env: () => Env): Promise<void> {
    const ws = new FakeSocket();
    ws.onSend = (msg) => {
      const { state, live } = internals<GameState, Hands>(env().room);
      this.seen.push({ msg, pid: ws.you, live: structuredClone(live), state: structuredClone(state!) });
    };
    this.sockets.push(ws);
    env().sockets.push(ws);
    await env().say(ws, { t: "hello", token: this.token, name: this.name });
    this.pid = ws.you;
  }
  async say(env: Env, msg: Json): Promise<void> {
    await env.say(this.ws, msg);
  }
  /** The last hand this socket was sent. */
  hand(): { hand: number; cards: number[] } | null {
    return (this.ws.last("hand") as { hand: number; cards: number[] } | undefined) ?? null;
  }
}

/** Every card still in someone's hand (passes and received cards are among them). */
function unplayed(live: Hands | null): Set<number> {
  return new Set(Object.values(live?.cards ?? {}).flat());
}

function walk(value: unknown, path: string, visit: (key: string, path: string, value: unknown) => void): void {
  if (!value || typeof value !== "object") return;
  for (const [k, v] of Object.entries(value)) {
    const p = path ? `${path}.${k}` : k;
    visit(k, p, v);
    walk(v, p, visit);
  }
}

/** Where a card may appear in a broadcast: a play in the trick on the table, or in a finished trick. */
const CARD_PATH = /^state\.(trick\.\d+|tricks\.\d+\.plays\.\d+)\.card$/;
const FORBIDDEN = new Set(["hands", "live", "passes", "pass", "received", "hand"]);
/**
 * Every number a broadcast may hold, by key: none of them is a card. A new numeric field fails
 * here until it's added, so whoever adds it checks it can't carry an unplayed card.
 */
const NUMBERS = new Set([
  ...["now", "at", "createdAt", "lastActive", "nextPlayerNum", "hand", "clockEnd", "turnDeadline"],
  ...["target", "turnSeconds", "score", "handPoints", "tricks", "cards", "place", "points", "c"],
]);
const NUMBER_PATH = /(^|\.)results\.\d+\.(taken|points)\.[^.]+$/;

/** Check one message a player received. */
function checkMessage(r: Received): void {
  const { msg, live, state, pid } = r;
  if (msg.t === "hand") {
    // Yours, exactly, for the hand in play, and only while you hold a seat.
    expect(state.order).toContain(pid);
    const me = state.players.find((p) => p.id === pid)!;
    expect(me.spectator).toBe(false);
    expect(me.cpu).toBeNull();
    expect(msg.hand).toBe(live!.hand);
    expect(msg.cards).toEqual(live!.cards[pid]);
    expect(msg.pass).toEqual(state.phase === "passing" ? (live!.passes[pid] ?? null) : null);
    expect(msg.received).toEqual(live!.received[pid] ?? null);
    expect(Object.keys(msg).sort()).toEqual(["cards", "hand", "pass", "received", "t"]);
    return;
  }

  // Structure: no hidden fields, no arrays of numbers, and cards only where played cards go.
  walk(msg, "", (key, path, value) => {
    if (FORBIDDEN.has(key) && typeof value === "object" && value !== null) expect.fail(`${pid} was sent ${path}`);
    if (Array.isArray(value) && value.some((v) => typeof v === "number")) expect.fail(`${pid} was sent numbers at ${path}`);
    if (key === "card") expect(path).toMatch(CARD_PATH);
    else if (typeof value === "number" && !NUMBERS.has(key) && !NUMBER_PATH.test(path))
      expect.fail(`${pid} was sent a number at ${path}`);
    if (key === "cards") expect(typeof value).toBe("number");
  });

  // Values: every card in it has been played. (A welcome or state carries the state as it is now.)
  const held = unplayed(live);
  const st = msg.state as GameState | undefined;
  if (st) {
    for (const play of [...st.trick, ...st.tricks.flatMap((t) => t.plays)]) {
      expect(held.has(play.card), `${pid} was sent the unplayed ${cardName(play.card)}`).toBe(false);
    }
    // Belt and braces: no hand, pass or received set shows up anywhere, as JSON.
    if (live && st.hand === live.hand) {
      const text = JSON.stringify(msg);
      for (const sets of [live.cards, live.passes, live.received]) {
        for (const cards of Object.values(sets)) {
          if (cards.length) expect(text.includes(JSON.stringify(cards))).toBe(false);
        }
      }
    }
  }

  // The log as it's written never names a card still in someone's hand.
  if (msg.t === "log") {
    for (const e of msg.entries as { text: string; kind: string }[]) {
      if (e.kind !== "event") continue;
      for (const c of held) {
        expect(e.text.includes(cardName(c)), `log named ${cardName(c)}: ${e.text}`).toBe(false);
        expect(e.text.includes(cardLabel(c)), `log named ${cardLabel(c)}: ${e.text}`).toBe(false);
      }
    }
  }
}

/** Everything one player learned about unplayed cards in each hand: only their own deal and what they were passed. */
function checkKnowledge(c: Client): void {
  // Hand messages come in runs, one run per hand (the next game starts again at hand 1).
  const byHand: { dealt: Set<number>; learned: Set<number>; received: Set<number> }[] = [];
  let last = -1;
  for (const r of c.seen) {
    if (r.msg.t !== "hand") continue;
    const m = r.msg as { hand: number; cards: number[]; received: number[] | null; pass: number[] | null };
    if (m.hand !== last) byHand.push({ dealt: new Set(m.cards), learned: new Set(), received: new Set() });
    last = m.hand;
    const k = byHand.at(-1)!;
    for (const x of m.received ?? []) k.received.add(x);
    for (const x of [...m.cards, ...(m.pass ?? []), ...(m.received ?? [])]) k.learned.add(x);
  }
  for (const k of byHand) {
    for (const x of k.learned) expect(k.dealt.has(x) || k.received.has(x)).toBe(true);
    expect(k.received.size === 0 || k.received.size === 3).toBe(true);
  }
}

describe("hidden cards", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_700_000_000_000);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  for (const seed of [1, 2]) {
    it(`never reach anyone but their holder until played (run ${seed})`, async () => {
      let env = await openRoom(GameRoom);
      const cur = () => env;
      const storage = env.storage;
      const ann = new Client("Ann", "token-ann-0001");
      const bob = new Client("Bob", "token-bob-0002");
      const cat = new Client("Cat", "token-cat-0003");
      const dan = new Client("Dan", "token-dan-0004");
      const eve = new Client("Eve", "token-eve-0005");
      const clients = [ann, bob, cat, dan, eve];
      const s = () => internals<GameState>(env.room).state!;
      for (const c of [ann, bob, cat]) await c.connect(cur);
      await ann.say(env, { t: "settings", settings: { target: 50, turnSeconds: 15, cpuLevel: "hard" } });
      await ann.say(env, { t: "addCpu", level: "easy" });
      await ann.say(env, { t: "start" });
      expect(s().phase).toBe("passing");
      expect(s().players.filter((p) => p.cpu)).toHaveLength(1);
      // A fifth arrives: there's no seat, so she watches.
      await eve.connect(cur);
      expect(s().players.find((p) => p.id === eve.pid)!.spectator).toBe(true);

      const rng = mulberry32(seed);
      let reloaded = false;
      let restarted = false;
      let left = false;
      let games = 0;
      const firstGame = new Map<Client, number>();
      for (let step = 0; step < 20000 && games < 2; step++) {
        const st = s();
        if (st.phase === "gameover") {
          games++;
          if (games < 2) {
            // Play again: the watchers take the seats the game's own CPUs had.
            for (const c of clients) firstGame.set(c, c.seen.length);
            await ann.say(env, { t: "start" });
            expect(s().order).toContain(eve.pid);
          }
          continue;
        }
        if (step === 30) await dan.connect(cur); // arrives mid-game: watches

        // Cat reloads mid-hand: same seat, same cards.
        if (!reloaded && !left && st.hand === 1 && st.phase === "playing" && st.tricks.length >= 2 && cat.online) {
          reloaded = true;
          const before = cat.hand();
          await env.drop(cat.ws);
          await cat.connect(cur);
          expect(cat.hand()).toEqual(before);
        }

        // A deploy mid-trick: every socket drops; everyone comes back to the same cards.
        if (!restarted && st.hand === 2 && st.phase === "playing" && st.trick.length === 2) {
          restarted = true;
          const before = new Map(clients.map((c) => [c, c.online ? c.hand() : null]));
          env = await env.restart();
          for (const c of clients) if (c.sockets.length) await c.connect(cur);
          for (const c of clients) {
            const had = before.get(c);
            if (had) expect(c.hand()).toEqual(had);
          }
          continue;
        }

        // Bob leaves mid-game; back with the same token, he's a new watcher.
        if (!left && st.hand === 2 && st.phase === "playing" && st.tricks.length === 5) {
          left = true;
          const seat = bob.pid;
          await bob.say(env, { t: "leave" });
          expect(s().players.find((p) => p.id === seat)!.cpu).toBe("hard");
          await bob.connect(cur);
          expect(bob.pid).not.toBe(seat);
          continue;
        }

        const seated = clients.filter(
          (c) => c.online && st.order.includes(c.pid) && !st.players.find((p) => p.id === c.pid)!.cpu,
        );
        const lazy = rng() < 0.1; // now and then nobody moves, and the clock runs out
        if (!lazy && st.phase === "passing") {
          const c = seated.find((c) => !st.players.find((p) => p.id === c.pid)!.passed);
          if (c) {
            const cards = [...c.hand()!.cards].sort(() => rng() - 0.5).slice(0, 3);
            await c.say(env, { t: "pass", cards });
            continue;
          }
        } else if (!lazy && st.phase === "playing" && st.trick.length < 4) {
          const c = seated.find((c) => c.pid === st.turnId);
          if (c) {
            const legal = legalPlays({
              hand: c.hand()!.cards,
              trick: st.trick.map((t) => t.card),
              firstTrick: st.tricks.length === 0,
              heartsBroken: st.heartsBroken,
            });
            await c.say(env, { t: "play", card: legal[Math.floor(rng() * legal.length)] });
            continue;
          }
        } else if (!lazy && st.phase === "handEnd") {
          const c = seated.find((c) => !st.players.find((p) => p.id === c.pid)!.ready);
          if (c && rng() < 0.5) {
            await c.say(env, { t: "ready" });
            continue;
          }
        }
        // Somebody else's move (a CPU, or a timer): run the room's alarm.
        vi.setSystemTime(Math.max(Date.now(), storage.alarm() ?? Date.now()) + 1);
        await env.room.alarm();
      }
      expect(games).toBe(2);
      expect(reloaded && restarted && left).toBe(true);
      // Somebody's clock ran out at least once.
      const log = internals(env.room).log.map((l) => l.text);
      expect(log.some((l) => /ran out of time|is away/.test(l))).toBe(true);

      let checked = 0;
      for (const c of clients) {
        for (const r of c.seen) {
          checkMessage(r);
          checked++;
        }
      }
      expect(checked).toBeGreaterThan(1000);
      for (const c of clients) checkKnowledge(c);
      // The watchers saw the first game, and never a hand in it; seated for the second, they got theirs.
      for (const c of [dan, eve]) {
        const first = c.seen.slice(0, firstGame.get(c));
        expect(first.some((r) => r.msg.t === "state")).toBe(true);
        expect(first.some((r) => r.msg.t === "hand")).toBe(false);
      }
      expect(eve.seen.some((r) => r.msg.t === "hand")).toBe(true);
      // The seated humans got their cards every hand they held a seat.
      for (const c of [ann, cat]) {
        const hands = new Set(c.seen.filter((r) => r.msg.t === "hand").map((r) => `${r.state.results.length}:${r.msg.hand}`));
        expect(hands.size).toBeGreaterThan(3);
      }
    });
  }

  it("sends hands only to their holders: never to watchers, a leaver or another seat", async () => {
    const env = await openRoom(GameRoom);
    const cur = () => env;
    const ann = new Client("Ann", "token-ann-0001");
    const bob = new Client("Bob", "token-bob-0002");
    const eve = new Client("Eve", "token-eve-0005");
    await ann.connect(cur);
    await bob.connect(cur);
    await ann.say(env, { t: "settings", settings: { turnSeconds: 0 } });
    await ann.say(env, { t: "start" });
    await eve.connect(cur);
    const s = () => internals<GameState, Hands>(env.room).state!;
    const live = () => internals<GameState, Hands>(env.room).live!;
    // Each hand message a socket gets is its own player's.
    for (const c of [ann, bob]) {
      for (const r of c.seen.filter((r) => r.msg.t === "hand")) checkMessage(r);
      expect(c.hand()!.cards).toEqual(live().cards[c.pid]);
    }
    expect(eve.seen.filter((r) => r.msg.t === "hand")).toEqual([]);
    // Bob leaves; his seat's hands go nowhere from now on.
    const seat = bob.pid;
    const had = bob.seen.length;
    await bob.say(env, { t: "leave" });
    await ann.say(env, { t: "pass", cards: ann.hand()!.cards.slice(0, 3) });
    expect(s().phase).toBe("playing");
    expect(bob.seen.slice(had).filter((r) => r.msg.t === "hand")).toEqual([]);
    expect(eve.seen.filter((r) => r.msg.t === "hand")).toEqual([]);
    await bob.connect(cur);
    expect(bob.pid).not.toBe(seat);
    expect(bob.ws.all("hand")).toEqual([]);
    // Nobody but Ann ever got a hand holding her cards.
    for (const c of [bob, eve]) for (const r of c.seen) checkMessage(r);
    for (const c of [ann, bob, eve]) checkKnowledge(c);
  });

  it("never puts a chosen pass in the state, before or after the exchange", async () => {
    const env = await openRoom(GameRoom);
    const cur = () => env;
    const ann = new Client("Ann", "token-ann-0001");
    const bob = new Client("Bob", "token-bob-0002");
    await ann.connect(cur);
    await bob.connect(cur);
    await ann.say(env, { t: "settings", settings: { turnSeconds: 0 } });
    await ann.say(env, { t: "start" });
    const pass = ann.hand()!.cards.slice(4, 7);
    await ann.say(env, { t: "pass", cards: pass });
    expect(ann.hand()).toMatchObject({ pass });
    await bob.say(env, { t: "pass", cards: bob.hand()!.cards.slice(0, 3) });
    const s = () => internals<GameState>(env.room).state!;
    expect(s().phase).toBe("playing");
    for (const c of [ann, bob]) {
      for (const r of c.seen) {
        if (r.msg.t === "hand") continue;
        expect(JSON.stringify(r.msg).includes(JSON.stringify(pass))).toBe(false);
        checkMessage(r);
      }
    }
    // The hands are in storage under their own key, which no message carries.
    expect(env.storage.data.has("hands")).toBe(true);
    for (const c of [ann, bob]) for (const r of c.seen) expect(Object.keys(r.msg)).not.toContain("hands");
  });

  it("catches a leak: these would fail the checks", () => {
    const live: Hands = { hand: 2, cards: { p1: [3, 17, 40], p2: [5, 36, 51] }, passes: {}, received: { p1: [17, 40, 3] } };
    const state = {
      hand: 2,
      phase: "playing",
      order: ["p1", "p2"],
      trick: [],
      tricks: [],
      players: [{ id: "p1", spectator: false, cpu: null }],
    } as unknown as GameState;
    const ok = (msg: Json) => () => checkMessage({ msg, pid: "p1", live, state });
    // A state that carried a hand, a pass, an unplayed card on the table, or a number array.
    expect(ok({ t: "state", state: { ...state, hands: { p2: [5, 36, 51] } } })).toThrow();
    expect(ok({ t: "state", state: { ...state, passes: { p2: [5, 36, 51] } } })).toThrow();
    expect(ok({ t: "state", state: { ...state, trick: [{ by: "p2", card: 36 }] } })).toThrow();
    expect(ok({ t: "state", state: { ...state, peek: [5, 36, 51] } })).toThrow();
    expect(ok({ t: "state", state: { ...state, lastPass: { by: "p2", first: 36 } } })).toThrow();
    expect(ok({ t: "state", state: { ...state, players: [{ id: "p2", cards: [5, 36, 51] }] } })).toThrow();
    // Someone else's hand, or a log line naming an unplayed card.
    expect(ok({ t: "hand", hand: 2, cards: [5, 36, 51], pass: null, received: null })).toThrow();
    expect(ok({ t: "log", entries: [{ kind: "event", at: 0, text: "Bob holds the queen of spades" }] })).toThrow();
    expect(ok({ t: "log", entries: [{ kind: "event", at: 0, text: "Bob holds the A♥" }] })).toThrow();
    // And what's allowed passes.
    expect(ok({ t: "hand", hand: 2, cards: [3, 17, 40], pass: null, received: [17, 40, 3] })).not.toThrow();
    expect(ok({ t: "state", state: { ...state, trick: [{ by: "p2", card: 12 }] } })).not.toThrow();
    expect(ok({ t: "log", entries: [{ kind: "event", at: 0, text: "♠ Bob took the queen of spades" }] })).toThrow();
  });
});
