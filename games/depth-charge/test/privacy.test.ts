// Hidden fleets must stay hidden. This runs the real room (the kit's Room and this game's
// GameRoom) with fake sockets and storage: two players and a watcher, or a player against a CPU
// with a watcher, through reloads, a deploy, illegal messages, the clocks firing for someone and
// both host options. Every message every socket receives is then checked against what the server
// knew when it was sent: a fleet only ever goes to its owner, and nothing else anyone is sent
// says where an unsunk ship lies until the game is over.
//
// The server's own random numbers (the coin toss, the deals, the CPUs) are pinned, so each run
// is the same every time.
import { mulberry32, randInt, type Rng } from "@warrick/kit/shared/rng";
import { FakeSocket, type Json, type TestRoom, internals, openRoom } from "@warrick/kit/testing/room";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Fleets, GameState } from "../src/shared/protocol";
import { CELLS, SHIPS, UNKNOWN, cellAt, randomFleet, shipCells, type Board, type Fleet } from "../src/shared/rules";
import { GameRoom } from "../src/worker/room";

let seeds = 0;
vi.mock("@warrick/kit/shared/rng", async (importOriginal) => {
  const real = await importOriginal<typeof import("@warrick/kit/shared/rng")>();
  return { ...real, randomSeed: () => (seeds++ * 2654435761 + 12345) >>> 0 };
});

type Env = TestRoom<GameRoom>;

interface Received {
  msg: Json;
  /** The server's view when it was sent. */
  live: Fleets | null;
  phase: string;
  seats: string[];
  boards: Board[];
}

class Client {
  pid = "";
  sockets: FakeSocket[] = [];
  /** Every message this player was sent, on any socket, with what the server knew then. */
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
  async connect(env: Env): Promise<void> {
    const ws = new FakeSocket();
    ws.onSend = (msg) => {
      const { state, live } = internals<GameState, Fleets>(env.room);
      this.seen.push({
        msg,
        live: structuredClone(live),
        phase: state?.phase ?? "",
        seats: [...(state?.seats ?? [])],
        boards: structuredClone(state?.boards ?? []),
      });
    };
    this.sockets.push(ws);
    env.sockets.push(ws);
    await env.say(ws, { t: "hello", token: this.token, name: this.name });
    this.pid = ws.you;
  }
  async say(env: Env, msg: Json): Promise<void> {
    await env.say(this.ws, msg);
  }
  async drop(env: Env): Promise<void> {
    await env.drop(this.ws);
  }
  /** The last fleet this player was sent. */
  lastFleet(): Fleet | null {
    return (this.seen.filter((r) => r.msg.t === "fleet").at(-1)?.msg.fleet as Fleet | undefined) ?? null;
  }
}

function walk(value: unknown, path: string, visit: (key: string, path: string, value: unknown) => void): void {
  if (!value || typeof value !== "object") return;
  for (const [k, v] of Object.entries(value)) {
    const p = path ? `${path}.${k}` : k;
    visit(k, p, v);
    walk(v, p, visit);
  }
}

/** A ship placement anywhere in a message: an object with x, y and v. */
function isPlacement(v: unknown): boolean {
  return !!v && typeof v === "object" && "x" in v && "y" in v && "v" in v;
}

/** Every square named in a piece of text ("B7", "J10"). */
function squaresNamed(text: string): number[] {
  return [...text.matchAll(/\b([A-J])(10|[1-9])\b/g)].map((m) => cellAt(m[1].charCodeAt(0) - 65, Number(m[2]) - 1));
}

/** Check one message a player received. */
function checkMessage(pid: string, r: Received): void {
  const { msg, live } = r;
  if (msg.t === "fleet") {
    // Your own fleet, exactly, for the game in play, and only to someone seated in it.
    expect(["placing", "playing"]).toContain(r.phase);
    expect(r.seats).toContain(pid);
    expect(msg.game).toBe(live?.game);
    expect(msg.fleet).toEqual(live?.fleets[pid]);
    return;
  }

  // Structure: no fleets or placements anywhere, but a reveal of a finished game.
  const state = msg.state as GameState | undefined;
  const over = state?.phase === "gameover";
  walk(msg, "", (key, path, value) => {
    if (key === "fleet" || key === "fleets" || key === "live") throw new Error(`${pid} was sent ${path}`);
    if (isPlacement(value) && !(over && path.startsWith("state.reveal.")))
      throw new Error(`${pid} was sent a placement at ${path}`);
  });
  if (state && !over) expect(state.reveal, `${pid} saw a reveal before the end`).toBeNull();

  // Values: while a game is on, what's said about a grid is only what has been fired at it.
  if (r.phase !== "placing" && r.phase !== "playing") return;
  if (state) {
    for (const [seat, board] of state.boards.entries()) {
      const fleet = live?.fleets[state.seats[seat]];
      if (!fleet) continue;
      for (const sunk of board.sunk) {
        // A sunk ship's squares, which are all hit by then.
        expect(sunk.cells).toEqual(shipCells(sunk.ship, fleet[sunk.ship]));
        for (const c of sunk.cells) expect(board.shots[c]).not.toBe(UNKNOWN);
      }
    }
    if (state.last) expect(state.boards[1 - state.last.seat].shots[state.last.cell]).not.toBe(UNKNOWN);
  }
  // A square named in the log or an error has been fired at.
  const texts =
    msg.t === "log" ? (msg.entries as { text: string }[]).map((e) => e.text) : msg.t === "error" ? [msg.message as string] : [];
  for (const text of texts) {
    for (const c of squaresNamed(text)) {
      expect(
        r.boards.some((b) => b.shots[c] !== UNKNOWN),
        `${pid} was told about ${text}`,
      ).toBe(true);
    }
  }
}

/** A random legal action for the player whose turn it is, or something illegal now and then. */
async function act(env: Env, me: Client, other: Client, s: GameState, rng: Rng): Promise<void> {
  const seat = s.seats.indexOf(me.pid);
  const target = s.boards[1 - seat];
  const open = [...Array(CELLS).keys()].filter((c) => target.shots[c] === UNKNOWN);
  const fired = [...Array(CELLS).keys()].filter((c) => target.shots[c] !== UNKNOWN);
  const roll = rng();
  if (roll < 0.04 && fired.length) await me.say(env, { t: "fire", cell: fired[randInt(rng, 0, fired.length - 1)] });
  else if (roll < 0.06) await me.say(env, { t: "fire", cell: rng() < 0.5 ? -1 : "B7" });
  else if (roll < 0.08 && other.online) await other.say(env, { t: "fire", cell: open[0] });
  else if (roll < 0.09) await me.say(env, { t: "place", fleet: randomFleet(rng) });
  else await me.say(env, { t: "fire", cell: open[randInt(rng, 0, open.length - 1)] });
}

/** Run the alarm, moving the clock to it. */
async function alarm(env: Env): Promise<void> {
  vi.setSystemTime(Math.max(Date.now(), env.storage.alarm() ?? Date.now()) + 1);
  await env.room.alarm();
}

function checkAll(clients: Client[], s: GameState, live: Fleets | null): number {
  let checked = 0;
  for (const c of clients) {
    for (const r of c.seen) {
      checkMessage(c.pid, r);
      checked++;
    }
  }
  // The end shows both fleets, exactly as they lay.
  expect(s.phase).toBe("gameover");
  expect(s.reveal).toEqual(s.seats.map((id) => live!.fleets[id]));
  return checked;
}

describe("hidden fleets", () => {
  beforeEach(() => {
    seeds = 0;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_700_000_000_000);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const modes = [
    { hitAgain: false, salvo: false, turnSeconds: 15 },
    { hitAgain: true, salvo: false, turnSeconds: 0 },
    { hitAgain: false, salvo: true, turnSeconds: 30 },
  ];

  for (const [i, settings] of modes.entries()) {
    it(`never reach another socket before the end, two players and a watcher (${JSON.stringify(settings)})`, async () => {
      let env = await openRoom(GameRoom);
      const ann = new Client("Ann", "token-ann-0001");
      const bo = new Client("Bo", "token-bo-00002");
      const cat = new Client("Cat", "token-cat-0003");
      const clients = [ann, bo, cat];
      await ann.connect(env);
      await bo.connect(env);
      await ann.say(env, { t: "settings", settings });
      await ann.say(env, { t: "start" });
      await cat.connect(env); // arrives mid-game: watches
      const s = () => internals<GameState>(env.room).state!;
      expect(s().phase).toBe("placing");

      const rng = mulberry32(100 + i);
      // Placing: Ann moves her ships, tries an illegal layout and a shot, takes Ready back once.
      await ann.say(env, { t: "place", fleet: randomFleet(rng) });
      await ann.say(env, {
        t: "place",
        fleet: [{ x: 0, y: 0, v: false }, ...randomFleet(rng).slice(1)].map((p, k) => (k === 1 ? { x: 0, y: 0, v: true } : p)),
      });
      await ann.say(env, { t: "fire", cell: 0 });
      await ann.say(env, { t: "ready", ready: true });
      await ann.say(env, { t: "ready", ready: false });
      await ann.say(env, { t: "ready", ready: true });
      await cat.say(env, { t: "place", fleet: randomFleet(rng) });
      // Bo goes mid-placing and is put in as he is, by the away rule or the clock.
      await bo.say(env, { t: "place", fleet: randomFleet(rng) });
      await bo.drop(env);
      while (s().phase === "placing") await alarm(env);
      await bo.connect(env);
      expect(bo.lastFleet()).toEqual(internals<GameState, Fleets>(env.room).live!.fleets[bo.pid]);

      let reloaded = false;
      let restarted = false;
      let away = 0;
      let dropped = false;
      for (let step = 0; step < 3000 && s().phase !== "gameover"; step++) {
        const st = s();
        // Bo reloads: the same seat and the same fleet.
        if (!reloaded && step === 10) {
          reloaded = true;
          const before = bo.lastFleet();
          await bo.drop(env);
          await bo.connect(env);
          expect(bo.lastFleet()).toEqual(before);
        }
        // A deploy mid-battle: everyone comes back to the same fleets.
        if (!restarted && step === 25) {
          restarted = true;
          const before = clients.map((c) => c.lastFleet());
          env = await env.restart();
          for (const c of clients) await c.connect(env);
          expect(clients.map((c) => c.lastFleet())).toEqual(before);
          continue;
        }
        // Ann steps away on her turn, and the game fires for her twice before she's back.
        if (!dropped && step >= 30 && st.turnPlayerId === ann.pid) {
          dropped = true;
          await ann.drop(env);
        }
        if (!ann.online && away >= 2) await ann.connect(env);
        if (!ann.online && st.turnPlayerId === ann.pid) away++;

        const me = [ann, bo].find((c) => c.pid === st.turnPlayerId && c.online);
        if (me) await act(env, me, me === ann ? bo : ann, st, rng);
        else await alarm(env);
      }
      expect(reloaded && restarted).toBe(true);
      expect(cat.seen.some((r) => r.msg.t === "state")).toBe(true);
      expect(cat.seen.some((r) => r.msg.t === "fleet")).toBe(false);
      // The game fired for Ann while she was away.
      expect(away).toBe(2);
      expect(cat.seen.some((r) => (r.msg.state as GameState | undefined)?.last?.auto)).toBe(true);
      const live = internals<GameState, Fleets>(env.room).live;
      expect(checkAll(clients, s(), live)).toBeGreaterThan(300);
    });
  }

  for (const [i, settings] of [modes[1], modes[2]].entries()) {
    it(`never reach the player or the watcher against a CPU (${JSON.stringify(settings)})`, async () => {
      let env = await openRoom(GameRoom);
      const ann = new Client("Ann", "token-ann-0001");
      const cat = new Client("Cat", "token-cat-0003");
      const clients = [ann, cat];
      await ann.connect(env);
      await ann.say(env, { t: "settings", settings });
      await ann.say(env, { t: "addCpu", level: "hard" });
      await cat.connect(env);
      await ann.say(env, { t: "start" });
      const s = () => internals<GameState>(env.room).state!;
      const rng = mulberry32(200 + i);
      await ann.say(env, { t: "place", fleet: randomFleet(rng) });
      await ann.say(env, { t: "ready", ready: true });
      let restarted = false;
      for (let step = 0; step < 3000 && s().phase !== "gameover"; step++) {
        const st = s();
        if (!restarted && step === 15) {
          restarted = true;
          env = await env.restart();
          for (const c of clients) await c.connect(env);
          continue;
        }
        if (step === 20) {
          await ann.drop(env);
          await ann.connect(env);
        }
        const cpu = st.players.find((p) => p.cpu)!;
        if (st.turnPlayerId === ann.pid) await act(env, ann, cat, st, rng);
        else {
          expect(st.turnPlayerId).toBe(cpu.id);
          await alarm(env);
        }
      }
      expect(cat.seen.some((r) => r.msg.t === "fleet")).toBe(false);
      const live = internals<GameState, Fleets>(env.room).live;
      expect(checkAll(clients, s(), live)).toBeGreaterThan(200);
    });
  }

  it("sends the opponent and the watcher exactly the same, wherever an unfound ship lies", async () => {
    // Two games, alike in every shot and every message, but for where Bo's Minnow lies. Nobody
    // fires at either place, so nothing Ann or Cat is sent may differ.
    const WEST: Fleet = [0, 1, 2, 3, 4].map((y) => ({ x: 0, y, v: false }));
    const EAST: Fleet = [0, 1, 2, 3, 4].map((y) => ({ x: 5, y, v: false }));
    const MOVED: Fleet = EAST.map((p, k) => (k === 4 ? { x: 8, y: 8, v: false } : p));
    const unseen = [45, 46, 88, 89];

    async function run(boFleet: Fleet): Promise<{ ann: Json[]; cat: Json[] }> {
      seeds = 0;
      vi.setSystemTime(1_700_000_000_000);
      let env = await openRoom(GameRoom);
      const ann = new Client("Ann", "token-ann-0001");
      const bo = new Client("Bo", "token-bo-00002");
      const cat = new Client("Cat", "token-cat-0003");
      await ann.connect(env);
      await bo.connect(env);
      await cat.connect(env);
      await ann.say(env, { t: "settings", settings: { hitAgain: true, turnSeconds: 15 } });
      await ann.say(env, { t: "start" });
      await ann.say(env, { t: "place", fleet: WEST });
      await bo.say(env, { t: "place", fleet: boFleet });
      // Firing before the battle, at a ship and at water: the same answer.
      await ann.say(env, { t: "fire", cell: 45 });
      await ann.say(env, { t: "fire", cell: 88 });
      await ann.say(env, { t: "ready", ready: true });
      await bo.say(env, { t: "ready", ready: true });
      const s = () => internals<GameState>(env.room).state!;
      // Ann sinks the Kraken, hits the Narwhal twice, and misses in the bottom left.
      const annShots = [5, 6, 7, 8, 9, 15, 16, 70, 71, 72, 73, 80, 81];
      const boShots = [99, 98, 97, 96, 95, 94, 93, 92];
      for (let step = 0; step < 40 && (annShots.length || boShots.length); step++) {
        if (step === 6) {
          env = await env.restart();
          for (const c of [ann, bo, cat]) await c.connect(env);
        }
        const annTurn = s().turnPlayerId === ann.pid;
        // Out of turn, at a ship and at water: the same answer.
        if (!annTurn) await ann.say(env, { t: "fire", cell: step % 2 ? 46 : 89 });
        if (annTurn && annShots.length) {
          const cell = annShots.shift()!;
          await ann.say(env, { t: "fire", cell });
          // Again at the same square: the same answer, hit or miss.
          await ann.say(env, { t: "fire", cell });
        } else if (!annTurn && boShots.length) await bo.say(env, { t: "fire", cell: boShots.shift()! });
        else break;
        vi.setSystemTime(Date.now() + 1000);
      }
      expect(s().phase).toBe("playing");
      const boBoard = s().boards[s().seats.indexOf(bo.pid)];
      for (const c of unseen) expect(boBoard.shots[c]).toBe(UNKNOWN);
      return { ann: ann.seen.map((r) => r.msg), cat: cat.seen.map((r) => r.msg) };
    }

    const a = await run(EAST);
    const b = await run(MOVED);
    expect(a.ann.length).toBeGreaterThan(50);
    expect(b.ann).toEqual(a.ann);
    expect(b.cat).toEqual(a.cat);
    // Ann was told "not your turn" and "already fired" in the same words either way.
    const errors = a.ann.filter((m) => m.t === "error").map((m) => m.message);
    expect(errors).toContain("It's not your turn");
    expect(errors).toContain("You've already fired at F1");
    expect(errors).toContain("Both fleets have to be placed first");
  });

  it("catches a leak: messages that carried a fleet or named an unfired square would fail the check", () => {
    const WEST: Fleet = [0, 1, 2, 3, 4].map((y) => ({ x: 0, y, v: false }));
    const EAST: Fleet = [0, 1, 2, 3, 4].map((y) => ({ x: 5, y, v: false }));
    const live: Fleets = { game: 1, fleets: { p1: WEST, p2: EAST } };
    const boards = [
      { shots: new Array<number>(CELLS).fill(UNKNOWN), sunk: [] },
      { shots: new Array<number>(CELLS).fill(UNKNOWN), sunk: [] },
    ];
    const base = { live, phase: "playing", seats: ["p1", "p2"], boards };
    const state = { phase: "playing", seats: ["p1", "p2"], boards, reveal: null, last: null };
    const ok = (msg: Json) => () => checkMessage("p1", { ...base, msg });
    expect(ok({ t: "state", state })).not.toThrow();
    expect(ok({ t: "fleet", game: 1, fleet: EAST })).toThrow();
    expect(ok({ t: "state", state: { ...state, ships: [EAST[0]] } })).toThrow();
    expect(ok({ t: "state", state: { ...state, reveal: [WEST, EAST] } })).toThrow();
    expect(ok({ t: "log", entries: [{ text: "Bo's Minnow is at F5" }] })).toThrow();
    expect(ok({ t: "error", message: "You've already fired at F1" })).toThrow();
    expect(ok({ t: "log", entries: [{ text: "Ann fires at J10" }] })).toThrow();
    // A watcher is never sent a fleet, even the right one.
    expect(() => checkMessage("p3", { ...base, msg: { t: "fleet", game: 1, fleet: WEST } })).toThrow();
    expect(SHIPS).toHaveLength(5);
  });
});
