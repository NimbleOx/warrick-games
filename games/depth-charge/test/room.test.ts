// The game through the real room, the way browsers use it: placing, firing, reloads, a watcher,
// deploys and alarms. The room reads Date.now(), so the clock is faked; alarms fire when a test
// says so.
import { type FakeSocket, type TestRoom, internals, openRoom } from "@warrick/kit/testing/room";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AWAY_MS, CPU_MS, type Fleets, type GameState } from "../src/shared/protocol";
import { HIT, MISS, UNKNOWN, type Fleet } from "../src/shared/rules";
import { GameRoom } from "../src/worker/room";

const T0 = 1_000_000_000_000;

/** Ships along the left of the grid, one a row (cells 0–4, 10–13, 20–22, 30–32, 40–41). */
const WEST: Fleet = [0, 1, 2, 3, 4].map((y) => ({ x: 0, y, v: false }));
/** The same, from column F (cells 5–9, 15–18, 25–27, 35–37, 45–46). */
const EAST: Fleet = [0, 1, 2, 3, 4].map((y) => ({ x: 5, y, v: false }));

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});
afterEach(() => {
  vi.useRealTimers();
});

function peek(r: TestRoom<GameRoom>) {
  const s = () => internals<GameState, Fleets>(r.room).state!;
  const live = () => internals<GameState, Fleets>(r.room).live;
  return { s, live, holder: () => s().players.find((p) => p.id === s().turnPlayerId)! };
}

/** Let the clock reach the room's alarm, and run it. */
async function fireAlarm(r: TestRoom<GameRoom>) {
  const at = r.storage.alarm()!;
  if (Date.now() < at) vi.setSystemTime(at);
  await r.room.alarm();
}

/** Ann and Bo placing. `bySeat` gives their sockets in seat order. */
async function placing(settings: Record<string, unknown> = {}) {
  const r = await openRoom(GameRoom);
  const ann = await r.connect("Ann");
  const bo = await r.connect("Bo");
  await r.say(ann, { t: "settings", settings });
  await r.say(ann, { t: "start" });
  const { s } = peek(r);
  expect(s().phase).toBe("placing");
  const bySeat = s().seats.map((id) => (id === ann.you ? ann : bo));
  return { r, ann, bo, bySeat, s };
}

/** Ann and Bo in battle: the first seat's fleet is WEST, the second's EAST. */
async function playing(settings: Record<string, unknown> = {}) {
  const p = await placing(settings);
  const [a, b] = p.bySeat;
  await p.r.say(a, { t: "place", fleet: WEST });
  await p.r.say(b, { t: "place", fleet: EAST });
  await p.r.say(a, { t: "ready", ready: true });
  await p.r.say(b, { t: "ready", ready: true });
  expect(p.s().phase).toBe("playing");
  return p;
}

function fleetOf(ws: FakeSocket): Fleet | undefined {
  return (ws.last("fleet") as { fleet: Fleet } | undefined)?.fleet;
}

describe("two players", () => {
  it("each get their own fleet, place, ready up and fire", async () => {
    const { r, bySeat, s } = await placing({ turnSeconds: 0 });
    const [a, b] = bySeat;
    const { live } = peek(r);
    expect(fleetOf(a)).toEqual(live()!.fleets[a.you]);
    expect(fleetOf(b)).toEqual(live()!.fleets[b.you]);
    expect(a.all("fleet")).toHaveLength(1);

    await r.say(a, { t: "place", fleet: [...WEST.slice(0, 4), { x: 9, y: 0, v: false }] });
    expect(a.last("error")).toEqual({ t: "error", message: "The Minnow hangs off the grid" });
    await r.say(a, { t: "place", fleet: WEST });
    expect(fleetOf(a)).toEqual(WEST);
    expect(b.all("fleet")).toHaveLength(1);
    await r.say(b, { t: "place", fleet: EAST });
    await r.say(a, { t: "ready", ready: true });
    await r.say(a, { t: "fire", cell: 5 });
    expect(a.last("error")).toEqual({ t: "error", message: "Both fleets have to be placed first" });
    await r.say(b, { t: "ready", ready: true });

    await r.say(b, { t: "fire", cell: 0 });
    expect(b.last("error")).toEqual({ t: "error", message: "It's not your turn" });
    await r.say(a, { t: "fire", cell: 5 });
    const seen = (b.last("state") as { state: GameState }).state;
    expect(seen.boards[1].shots[5]).toBe(HIT);
    expect(seen.last).toMatchObject({ n: 1, seat: 0, cell: 5, hit: true, sunk: null });
    expect(seen.turnPlayerId).toBe(b.you);
    expect(s().reveal).toBeNull();
  });

  it("gives a reload its seat, its fleet, its Ready and the shots so far", async () => {
    const { r, ann, bySeat } = await playing({ turnSeconds: 0 });
    const [a, b] = bySeat;
    await r.say(a, { t: "fire", cell: 99 });
    await r.say(b, { t: "fire", cell: 0 });
    await r.drop(b);
    const again = await r.connect(b === ann ? "Ann" : "Bo");
    expect(again.you).toBe(b.you);
    const welcome = again.received.findIndex((m) => m.t === "welcome");
    const fleet = again.received.findIndex((m) => m.t === "fleet");
    expect(welcome).toBeGreaterThanOrEqual(0);
    expect(fleet).toBeGreaterThan(welcome);
    expect(fleetOf(again)).toEqual(EAST);
    const st = (again.received[welcome] as { state: GameState }).state;
    expect(st.players.find((p) => p.id === b.you)).toMatchObject({ seat: 1, ready: true });
    expect(st.boards[1].shots[99]).toBe(MISS);
    expect(st.boards[0].shots[0]).toBe(HIT);
  });

  it("keeps fleets, readiness, boards and the turn through a deploy, mid-placing and mid-battle", async () => {
    const { r, ann, bo, bySeat } = await placing({ turnSeconds: 30 });
    const [a, b] = bySeat;
    await r.say(a, { t: "place", fleet: WEST });
    await r.say(a, { t: "ready", ready: true });
    await r.say(b, { t: "place", fleet: EAST });
    const r2 = await r.restart();
    const names = new Map([
      [ann.you, "Ann"],
      [bo.you, "Bo"],
    ]);
    const a2 = await r2.connect(names.get(a.you)!);
    const b2 = await r2.connect(names.get(b.you)!);
    const { s, live } = peek(r2);
    expect(s().phase).toBe("placing");
    expect(s().players.find((p) => p.id === a.you)!.ready).toBe(true);
    expect(live()!.fleets).toEqual({ [a.you]: WEST, [b.you]: EAST });
    expect(fleetOf(a2)).toEqual(WEST);
    expect(fleetOf(b2)).toEqual(EAST);

    await r2.say(b2, { t: "ready", ready: true });
    await r2.say(a2, { t: "fire", cell: 5 });
    await r2.say(b2, { t: "fire", cell: 50 });
    const before = structuredClone(s());
    const r3 = await r2.restart();
    const a3 = await r3.connect(names.get(a.you)!);
    const b3 = await r3.connect(names.get(b.you)!);
    const p3 = peek(r3);
    expect(p3.s().boards).toEqual(before.boards);
    expect(p3.s().turnPlayerId).toBe(before.turnPlayerId);
    expect(p3.live()!.fleets).toEqual({ [a.you]: WEST, [b.you]: EAST });
    expect(fleetOf(a3)).toEqual(WEST);
    expect(fleetOf(b3)).toEqual(EAST);
    await r3.say(a3, { t: "fire", cell: 6 });
    expect(a3.all("error")).toHaveLength(0);
    expect(p3.s().boards[1].shots[6]).toBe(HIT);
  });

  it("calls a battle off, back to the lobby, if its fleets were lost", async () => {
    const { r } = await playing({ turnSeconds: 0 });
    r.storage.data.delete("fleets");
    const r2 = await r.restart();
    const back = await r2.connect("Ann");
    expect(peek(r2).s().phase).toBe("lobby");
    expect(back.all("fleet")).toHaveLength(0);
    expect(JSON.stringify(back.received)).toContain("The server lost the fleets, so this game is off");
  });

  it("makes a third joiner a watcher, who is never sent a fleet", async () => {
    const { r, bySeat } = await playing({ turnSeconds: 0 });
    const cat = await r.connect("Cat");
    const { s } = peek(r);
    expect(s().players.find((p) => p.id === cat.you)).toMatchObject({ spectator: true, seat: -1 });
    await r.say(cat, { t: "fire", cell: 5 });
    expect(cat.last("error")).toEqual({ t: "error", message: "You're watching this game" });
    await r.say(bySeat[0], { t: "fire", cell: 5 });
    expect((cat.last("state") as { state: GameState }).state.boards[1].shots[5]).toBe(HIT);
    expect(cat.all("fleet")).toHaveLength(0);
  });

  it("fires for a player who's away when the alarm comes", async () => {
    const { r, bySeat, s } = await playing({ turnSeconds: 30 });
    const [a, b] = bySeat;
    vi.setSystemTime(T0 + 2_000);
    await r.drop(a);
    expect(r.storage.alarm()).toBe(T0 + 2_000 + AWAY_MS);
    await fireAlarm(r);
    expect(s().last).toMatchObject({ n: 1, seat: 0, auto: true });
    expect(s().turnPlayerId).toBe(b.you);
    const log = b.all("log").flatMap((m) => (m as { entries: { text: string }[] }).entries.map((e) => e.text));
    expect(log.some((t) => /is away, so the game fires at [A-J]\d+ for them/.test(t))).toBe(true);
    // Then the clock runs on Bo's turn: his shot is fired when it's up.
    expect(r.storage.alarm()).toBe(Date.now() + 30_000);
  });
});

describe("solo", () => {
  it("adds a CPU, which is ready at once, and plays to the end by alarms", async () => {
    const r = await openRoom(GameRoom);
    const ann = await r.connect("Ann");
    await r.say(ann, { t: "start" });
    const { s, holder } = peek(r);
    expect(s().players.map((p) => p.cpu)).toEqual([null, "normal"]);
    expect(s().players[1].ready).toBe(true);
    expect(s().timer).toBeNull();
    await r.say(ann, { t: "ready", ready: true });
    expect(s().phase).toBe("playing");
    let guard = 0;
    while (s().phase === "playing" && guard++ < 400) {
      if (holder().cpu) {
        expect(s().timer).toEqual({ kind: "cpu", at: Date.now() + CPU_MS });
        await fireAlarm(r);
      } else {
        const board = s().boards[1 - holder().seat];
        await r.say(ann, { t: "fire", cell: board.shots.indexOf(UNKNOWN) });
        expect(s().timer === null || s().timer!.kind === "cpu").toBe(true);
      }
    }
    expect(s().phase).toBe("gameover");
    expect(ann.all("error")).toHaveLength(0);
    expect(s().reveal).toHaveLength(2);
    // Play again: lobby and start, and the other seat fires first.
    const first = s().seats[0];
    await r.say(ann, { t: "lobby" });
    await r.say(ann, { t: "start" });
    expect(s()).toMatchObject({ phase: "placing", game: 2 });
    expect(s().seats[1]).toBe(first);
  });
});
