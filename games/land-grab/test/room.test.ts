// The room around the game: the kit's Room and Land Grab's GameRoom, run with fake sockets and
// storage. Covers the wire (snapshots and frames rebuilding the match in a client's MatchView),
// orders and their refusals, joining, leaving, restarts, hibernation, saving and the results.
// The CPU nations may be the real ones or a stub: nothing here assumes what they do.
import { internals, openRoom, type FakeSocket, type TestRoom } from "@warrick/kit/testing/room";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NATION_NAMES, NONE, PICK_TICKS, PLAYER_COLORS, RESYNC_MS, SAVE_EVERY, TICK_MS } from "../src/shared/constants";
import type { Frame, GameState, LogEntry, Snapshot } from "../src/shared/protocol";
import { attackError, boatLanding, buildError, spawnError } from "../src/shared/rules";
import type { Match } from "../src/shared/sim";
import { MatchView } from "../src/shared/view";
import type { Live } from "../src/worker/game";
import { GameRoom } from "../src/worker/room";
import { fingerprint, wire } from "./helpers";

type Room = Awaited<ReturnType<typeof open>>;

/** The kit's test room, plus this game's state and match. */
async function open(r?: TestRoom<GameRoom>) {
  const room = r ?? (await openRoom(GameRoom));
  const s = () => internals<GameState, Live>(room.room).state!;
  const live = () => internals<GameState, Live>(room.room).live;
  return { ...room, s, live, match: () => live()!.match };
}

/** Ann on her own, with these settings, a match just started. */
async function solo(settings: Record<string, unknown> = {}) {
  const r = await open();
  const ann = await r.connect("Ann");
  if (Object.keys(settings).length) await r.say(ann, { t: "settings", settings });
  await r.say(ann, { t: "start" });
  expect(r.s().phase).toBe("playing");
  return { ...r, ann };
}

/** A spot `slot` may start on. */
function freeSpot(m: Match, slot: number): number {
  for (let c = 0; c < m.map.size; c++) if (!spawnError(m, slot, c)) return c;
  throw new Error("no spot");
}

/** Ann picks a spot, and the clock runs into the battle. */
async function toBattle(r: Room, ann: FakeSocket): Promise<void> {
  await r.say(ann, { t: "spawn", cell: freeSpot(r.match(), 0) });
  for (let i = 0; i < 40 && r.match().stage === "pick"; i++) await vi.advanceTimersByTimeAsync(500);
  expect(r.match().stage).toBe("battle");
}

const frames = (ws: FakeSocket) => ws.all("f") as unknown as Frame[];
const events = (ws: FakeSocket) => ws.all("log").flatMap((m) => (m as unknown as { entries: LogEntry[] }).entries);
const lastError = (ws: FakeSocket) => (ws.last("error") as { message: string } | undefined)?.message;
const stateOf = (ws: FakeSocket) => (ws.last("state") as unknown as { state: GameState }).state;

/** Every message a socket received from a snapshot on, replayed into a client's copy of the match. */
function replay(ws: FakeSocket): MatchView {
  let view: MatchView | null = null;
  for (const m of ws.received) {
    const snap = m.t === "welcome" ? (m.snap as Snapshot | null) : m.t === "snap" ? (m.snap as Snapshot) : null;
    if (snap) view = new MatchView(wire(snap));
    else if (m.t === "f" && view) expect(view.apply(wire(m as unknown as Frame)).ok).toBe(true);
  }
  return view!;
}

/** Ends the battle a few ticks from now, as if its clock had run down. */
async function runOutClock(r: Room): Promise<void> {
  r.match().endTick = r.match().n + 3;
  await vi.advanceTimersByTimeAsync(10 * TICK_MS);
  expect(r.s().phase).toBe("results");
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("starting a match", () => {
  it("seats a solo player and fills the rest with CPU nations", async () => {
    const r = await solo();
    const seats = r.s().seats;
    expect(seats).toHaveLength(8);
    expect(seats[0]).toMatchObject({ slot: 0, pid: r.ann.you, name: "Ann", cpu: null });
    expect(r.s().players.map((p) => p.slot)).toEqual([0]);
    seats.slice(1).forEach((seat, i) => {
      expect(seat).toMatchObject({ slot: i + 1, pid: null, cpu: "normal" });
      expect(NATION_NAMES).toContain(seat.name);
      expect(r.live()!.brains[seat.slot]).not.toBeNull();
    });
    expect(new Set(seats.map((x) => x.color)).size).toBe(8);
    for (const seat of seats) expect(PLAYER_COLORS).toContain(seat.color);
    expect(r.live()!.brains[0]).toBeNull();
    expect(r.match().nations).toHaveLength(8);
    expect(r.match().stage).toBe("pick");
    // Everyone gets the match at its start.
    const snap = r.ann.last("snap") as unknown as { snap: Snapshot };
    expect(snap.snap).toMatchObject({ n: 0, stage: "pick" });
    expect(events(r.ann).at(-1)?.text).toMatch(/solo against 7 CPU nations/);
  });

  it("makes as many nations as the setting says, never fewer than the players or two", async () => {
    for (const [nations, cpus, want] of [
      [4, 0, 4],
      [2, 0, 2],
      [2, 3, 4],
      [8, 7, 8],
    ]) {
      const r = await open();
      const ann = await r.connect("Ann");
      await r.say(ann, { t: "settings", settings: { nations } });
      for (let i = 0; i < cpus; i++) {
        vi.advanceTimersByTime(600); // the lobby's own rate limit
        await r.say(ann, { t: "addCpu", level: "easy" });
      }
      await r.say(ann, { t: "start" });
      expect(r.s().seats).toHaveLength(want);
      expect(r.match().nations).toHaveLength(want);
      expect(r.s().players.map((p) => p.slot)).toEqual(Array.from({ length: cpus + 1 }, (_, i) => i));
    }
  });

  it("lets lobby CPUs keep their own level", async () => {
    const r = await open();
    const ann = await r.connect("Ann");
    await r.say(ann, { t: "addCpu", level: "hard" });
    await r.say(ann, { t: "settings", settings: { cpu: "easy", nations: 4 } });
    await r.say(ann, { t: "start" });
    const cpu = r.s().players.find((p) => p.cpu)!;
    expect(r.s().seats.map((x) => x.cpu)).toEqual([null, "hard", "easy", "easy"]);
    expect(r.s().seats[1]).toMatchObject({ pid: cpu.id, name: cpu.name, color: cpu.color });
    expect(r.live()!.brains.map((b) => b?.level ?? null)).toEqual([null, "hard", "easy", "easy"]);
  });
});

describe("the wire", () => {
  it("runs the pick into the battle on the clock, with a frame every tick", async () => {
    const r = await solo();
    await vi.advanceTimersByTimeAsync(PICK_TICKS * TICK_MS + 1000);
    expect(r.match().stage).toBe("battle");
    const fs = frames(r.ann);
    expect(fs.length).toBe(r.match().n);
    fs.forEach((f, i) => expect(f.n).toBe(i + 1));
    expect(fs.some((f) => f.st?.[0] === 1)).toBe(true); // the battle began
  });

  it("rebuilds the room's match exactly in a client's view, from the snapshot and the frames", async () => {
    const r = await solo({ minutes: 12 });
    await toBattle(r, r.ann);
    // Bo comes to watch: his welcome carries the match.
    const bo = await r.connect("Bo");
    expect((bo.last("welcome") as { snap: Snapshot }).snap.n).toBe(r.match().n);
    for (let i = 0; i < 60; i++) {
      // Ann pushes into whatever borders her now and then.
      if (i % 5 === 0) await r.say(r.ann, { t: "attack", to: NONE, pct: 0.4 });
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(r.match().n).toBeGreaterThanOrEqual(600);
    for (const ws of [r.ann, bo]) {
      const view = replay(ws);
      expect(view.n).toBe(r.match().n);
      expect(fingerprint(view)).toBe(fingerprint(r.match()));
    }
    expect(r.match().nations[0].cells).toBeGreaterThan(30);
  });

  it("answers each socket's resyncs once a second at most", async () => {
    const r = await solo();
    const bo = await r.connect("Bo");
    const snaps = (ws: FakeSocket) => ws.all("snap").length;
    const before = snaps(r.ann);

    await r.say(r.ann, { t: "resync" });
    expect(snaps(r.ann)).toBe(before + 1);
    for (let i = 0; i < 20; i++) await r.say(r.ann, { t: "resync" });
    expect(snaps(r.ann)).toBe(before + 1);

    // Another socket has its own allowance.
    await r.say(bo, { t: "resync" });
    expect(snaps(bo)).toBe(1);

    vi.setSystemTime(Date.now() + RESYNC_MS);
    await r.say(r.ann, { t: "resync" });
    expect(snaps(r.ann)).toBe(before + 2);
    const snap = (r.ann.last("snap") as unknown as { snap: Snapshot }).snap;
    expect(snap.n).toBe(r.match().n);
  });
});

describe("orders", () => {
  it("reach the match while picking, and come back refused with the rule's reason", async () => {
    const r = await solo();
    const m = r.match();
    const spot = freeSpot(m, 0);
    await r.say(r.ann, { t: "spawn", cell: spot });
    expect(m.nations[0].spawn).toBe(spot);
    await r.say(r.ann, { t: "spawn", cell: 0 });
    expect(lastError(r.ann)).toBe("Pick a spot on land");
    await r.say(r.ann, { t: "spawn", cell: 1.5 });
    expect(lastError(r.ann)).toBe("Pick a cell on the map");
    await r.say(r.ann, { t: "attack", to: NONE, pct: 0.5 });
    expect(lastError(r.ann)).toBe(attackError(m, 0, NONE));
  });

  it("reach the match in the battle, and come back refused with the rule's reason", async () => {
    const r = await solo();
    await toBattle(r, r.ann);
    const m = r.match();
    const mine = m.nations[0].spawn;
    const say = (msg: Record<string, unknown>) => r.say(r.ann, msg);
    let errors = r.ann.all("error").length;
    const refused = () => r.ann.all("error").length > errors && (errors = r.ann.all("error").length);

    // Attacks: unclaimed land goes; a far nation doesn't.
    const pop = m.nations[0].pop;
    await say({ t: "attack", to: NONE, pct: 0.5 });
    expect(refused()).toBe(false);
    expect(m.attacks.find((a) => a.from === 0 && a.to === NONE)?.troops).toBeCloseTo(pop * 0.5);
    const far = m.nations.findIndex((_, i) => i > 0 && attackError(m, 0, i));
    const why = attackError(m, 0, far);
    await say({ t: "attack", to: far, pct: 0.5 });
    expect(lastError(r.ann)).toBe(why);
    await say({ t: "attack", to: NONE, pct: "lots" });
    expect(lastError(r.ann)).toBe("Pick how many to send");
    await say({ t: "attack", to: 42, pct: 0.5 });
    expect(lastError(r.ann)).toBe("Pick a neighbour to attack");

    // Buildings.
    await vi.advanceTimersByTimeAsync(20_000); // people to pay with
    const inland = [...m.owner.keys()].find((c) => m.owner[c] === 0 && !m.map.coast[c])!;
    await say({ t: "build", kind: "port", cell: inland });
    expect(lastError(r.ann)).toBe(buildError(m, 0, "port", inland));
    await say({ t: "build", kind: "castle", cell: inland });
    expect(lastError(r.ann)).toBe("Pick something to build");
    errors = r.ann.all("error").length;
    const city = [...m.owner.keys()].find((c) => m.owner[c] === 0 && !buildError(m, 0, "city", c));
    if (city !== undefined) {
      await say({ t: "build", kind: "city", cell: city });
      expect(refused()).toBe(false);
      expect(m.buildings).toContainEqual({ kind: "city", cell: city, owner: 0 });
    }

    // Boats: no port yet.
    const landing = boatLanding(m, 0, mine);
    expect(typeof landing).toBe("string");
    await say({ t: "boat", cell: mine, pct: 0.5 });
    expect(lastError(r.ann)).toBe(landing);

    // Truces: an offer stands; nonsense doesn't.
    errors = r.ann.all("error").length;
    await say({ t: "truce", to: 1, op: "offer" });
    if (!refused()) expect(m.truces.some((t) => t.a === 0 && t.b === 1 && (t.state === "offer" || t.state === "on"))).toBe(true);
    await say({ t: "truce", to: 1, op: "hug" });
    expect(lastError(r.ann)).toBe("Not a truce order");
    await say({ t: "truce", to: 0, op: "offer" });
    expect(lastError(r.ann)).toBe("Pick a nation");
  });

  it("can't be given by someone watching", async () => {
    const r = await solo();
    const bo = await r.connect("Bo");
    expect(r.s().players.find((p) => p.id === bo.you)).toMatchObject({ spectator: true, slot: -1 });
    await r.say(bo, { t: "spawn", cell: freeSpot(r.match(), 1) });
    expect(lastError(bo)).toBe("You're watching this match");
    await r.say(bo, { t: "attack", to: NONE, pct: 0.5 });
    expect(lastError(bo)).toBe("You're watching this match");
  });
});

describe("joining and leaving", () => {
  it("has a player who joins mid-match watch, and play in the next", async () => {
    const r = await solo({ nations: 3 });
    await toBattle(r, r.ann);
    const bo = await r.connect("Bo");
    expect(r.s().seats.map((x) => x.pid)).toEqual([r.ann.you, null, null]);
    await runOutClock(r);
    await r.say(r.ann, { t: "start" });
    expect(r.s().phase).toBe("playing");
    expect(r.s().seats.map((x) => x.pid)).toEqual([r.ann.you, bo.you, null]);
    expect(r.s().players.map((p) => [p.name, p.slot, p.spectator])).toEqual([
      ["Ann", 0, false],
      ["Bo", 1, false],
    ]);
  });

  it("hands a leaver's nation to a CPU, and the match goes on", async () => {
    const r = await open();
    const ann = await r.connect("Ann");
    const bo = await r.connect("Bo");
    await r.say(ann, { t: "settings", settings: { nations: 4, cpu: "hard" } });
    await r.say(ann, { t: "start" });
    await toBattle(r, ann);
    const n = r.match().n;
    await r.say(bo, { t: "leave" });
    expect(r.s().seats[1]).toMatchObject({ pid: null, cpu: "hard", name: "Bo" });
    expect(r.live()!.brains[1]?.level).toBe("hard");
    expect(r.s().players.map((p) => p.name)).toEqual(["Ann"]);
    expect(events(ann).map((e) => e.text)).toContain("A CPU (hard) plays Bo's nation now");
    await vi.advanceTimersByTimeAsync(2000);
    expect(r.s().phase).toBe("playing");
    expect(r.match().n).toBeGreaterThan(n + 15);
  });

  it("keeps a dropped player's nation, idle, until they're back", async () => {
    const r = await open();
    const ann = await r.connect("Ann");
    const bo = await r.connect("Bo");
    await r.say(ann, { t: "start" });
    await toBattle(r, ann);
    await r.drop(bo);
    await vi.advanceTimersByTimeAsync(2000);
    expect(r.s().seats[1]).toMatchObject({ pid: bo.you, cpu: null });
    expect(r.live()!.brains[1]).toBeNull();
    const back = await r.connect("Bo");
    expect(back.you).toBe(bo.you);
    expect((back.last("welcome") as { snap: Snapshot }).snap.n).toBe(r.match().n);
  });
});

describe("restarts", () => {
  it("brings a battle back within SAVE_EVERY ticks, for the same players, and says so", async () => {
    const r = await solo();
    await toBattle(r, r.ann);
    await vi.advanceTimersByTimeAsync(23_000);
    const was = r.match();
    const seats = structuredClone(r.s().seats);

    const after = await open(await r.restart());
    expect(after.live()).toBeNull();
    const ann = await after.connect("Ann");
    expect(ann.you).toBe(r.ann.you);
    const m = after.match();
    expect(m.stage).toBe("battle");
    expect(m.n).toBeLessThanOrEqual(was.n);
    expect(m.n).toBeGreaterThan(was.n - SAVE_EVERY);
    expect(m.nations[0].cells).toBeGreaterThan(0);
    expect(after.s().seats).toEqual(seats);
    expect(after.s().players.find((p) => p.id === ann.you)?.slot).toBe(0);
    expect(after.live()!.brains.map((b) => b?.level ?? null)).toEqual(seats.map((x) => x.cpu));
    expect(events(ann).map((e) => e.text)).toContain("The server restarted: match 1 picks up from a few seconds before");
    // The welcome carries the match as it came back, and the frames follow on from it.
    expect((ann.last("welcome") as { snap: Snapshot }).snap.n).toBe(m.n);
    expect(ann.all("snap")).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(3000);
    const view = replay(ann);
    expect(fingerprint(view)).toBe(fingerprint(after.match()));
    // Her orders still count.
    const why = attackError(after.match(), 0, NONE);
    await after.say(ann, { t: "attack", to: NONE, pct: 0.3 });
    if (why) expect(lastError(ann)).toBe(why);
    else expect(after.match().attacks.some((a) => a.from === 0 && a.to === NONE)).toBe(true);
  });

  it("starts a match lost while picking spots over, with the same seats", async () => {
    const r = await solo({ nations: 3 });
    await vi.advanceTimersByTimeAsync(5000);
    const seats = structuredClone(r.s().seats);
    const after = await open(await r.restart());
    const ann = await after.connect("Ann");
    expect(after.match()).toMatchObject({ n: 0, stage: "pick" });
    expect(after.s().seats).toEqual(seats);
    expect((ann.last("welcome") as { snap: Snapshot }).snap).toMatchObject({ n: 0, stage: "pick" });
    expect(events(ann).map((e) => e.text)).toContain(
      "The server restarted while spots were being picked, so match 1 starts over",
    );
  });

  it("hands the nation of a player who left before a restart to a CPU", async () => {
    const r = await open();
    const ann = await r.connect("Ann");
    const bo = await r.connect("Bo");
    await r.say(ann, { t: "start" });
    await toBattle(r, ann);
    await vi.advanceTimersByTimeAsync(6000);
    await r.say(bo, { t: "leave" });
    const after = await open(await r.restart());
    await after.connect("Ann");
    expect(after.s().seats[1]).toMatchObject({ pid: null, cpu: "normal" });
    expect(after.live()!.brains[1]).not.toBeNull();
  });

  it("brings the battle back when the room wakes from hibernation", async () => {
    const r = await solo();
    await toBattle(r, r.ann);
    await vi.advanceTimersByTimeAsync(12_000);
    const n = r.match().n;
    // The same sockets, a new instance: the next message finds the match gone, and the save brings
    // it back. The old instance is gone, its tick loop with it.
    vi.clearAllTimers();
    const after = await open(await r.wake());
    expect(after.live()).toBeNull();
    await after.say(r.ann, { t: "ping" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(after.match().n).toBeGreaterThan(n - SAVE_EVERY);
    expect(events(r.ann).map((e) => e.text)).toContain("The server restarted: match 1 picks up from a few seconds before");
    // The socket's view jumps back with the snapshot, and carries on.
    const view = replay(r.ann);
    expect(fingerprint(view)).toBe(fingerprint(after.match()));
  });
});

describe("saving", () => {
  it("writes the state only every SAVE_EVERY ticks of battle, with the match", async () => {
    const r = await solo();
    await toBattle(r, r.ann);
    await vi.advanceTimersByTimeAsync(1000);
    const puts = r.storage.puts();
    const n = r.match().n;
    await vi.advanceTimersByTimeAsync(50_000);
    const ticks = r.match().n - n;
    expect(ticks).toBeGreaterThanOrEqual(490);
    const writes = r.storage.puts() - puts;
    expect(writes).toBeGreaterThanOrEqual(Math.floor(ticks / SAVE_EVERY) - 1);
    expect(writes).toBeLessThanOrEqual(Math.ceil(ticks / SAVE_EVERY) + 1);
    const saved = r.storage.data.get("saved") as { round: number; snap: Snapshot };
    expect(saved.round).toBe(1);
    expect(r.match().n - saved.snap.n).toBeLessThan(SAVE_EVERY);
  });

  it("saves nothing while picking, and forgets the save when the match ends", async () => {
    const r = await solo();
    await vi.advanceTimersByTimeAsync(5000);
    expect(r.storage.data.get("saved") ?? null).toBeNull();
    await toBattle(r, r.ann);
    await vi.advanceTimersByTimeAsync(1000);
    expect(r.storage.data.get("saved")).toBeTruthy();
    await runOutClock(r);
    expect(r.storage.data.get("saved")).toBeNull();
  });
});

describe("the end", () => {
  it("ends at the clock, with standings that add up", async () => {
    const r = await solo({ nations: 4 });
    await toBattle(r, r.ann);
    await r.say(r.ann, { t: "attack", to: NONE, pct: 1 });
    await vi.advanceTimersByTimeAsync(10_000);
    const view = replay(r.ann);
    await runOutClock(r);
    const s = stateOf(r.ann);
    expect(s.phase).toBe("results");
    expect(r.live()).toBeNull();
    const res = s.results!;
    // The last frames finished the view.
    const final = replay(r.ann);
    expect(final.stage).toBe("over");
    expect(view.n).toBeLessThan(final.n);
    expect(res).toMatchObject({ round: 1, land: final.map.landCells });
    expect(res.reason).toBe("clock");
    expect(res.standings).toHaveLength(4);
    expect(res.standings.map((x) => x.slot).sort()).toEqual([0, 1, 2, 3]);
    for (const st of res.standings) {
      expect(st.cells).toBe(final.nations[st.slot].cells);
      expect(st.peak).toBeGreaterThanOrEqual(st.cells);
    }
    const held = [...final.owner].filter((o) => o !== NONE).length;
    expect(res.standings.reduce((sum, x) => sum + x.cells, 0)).toBe(held);
    for (let i = 1; i < res.standings.length; i++) {
      const [a, b] = [res.standings[i - 1], res.standings[i]];
      expect(a.cells > b.cells || (a.cells === b.cells && a.pop >= b.pop)).toBe(true);
    }
    expect(res.winner).toBe(res.standings[0].slot);
    expect(res.winner).toBe(final.winner);
    expect(res.winnerId).toBe(res.winner === 0 ? r.ann.you : null);
    expect(s.players[0]).toMatchObject({ slot: -1, wins: res.winner === 0 ? 1 : 0 });
    expect(events(r.ann).at(-1)?.text).toMatch(/^Time's up: .+ wins match 1 with [\d.]+% of the land!$/);
  });

  it("ends at once when no player's nation is left", async () => {
    const r = await solo({ nations: 3 });
    await toBattle(r, r.ann);
    // Ann's land goes, as if taken.
    const m = r.match();
    for (let c = 0; c < m.map.size; c++) if (m.owner[c] === 0) m.owner[c] = NONE;
    m.nations[0].cells = 0;
    await vi.advanceTimersByTimeAsync(5 * TICK_MS);
    const res = stateOf(r.ann).results!;
    expect(res).toMatchObject({ reason: "abandoned", winner: -1, winnerId: null });
    expect(res.standings.at(-1)).toMatchObject({ slot: 0, cells: 0 });
    expect(events(r.ann).at(-1)?.text).toBe("Match 1 is over: no player's nation is left in it");
  });

  it("plays again, or goes back to the lobby, from the results", async () => {
    const r = await solo({ nations: 2 });
    await toBattle(r, r.ann);
    await runOutClock(r);
    await r.say(r.ann, { t: "start" });
    expect(r.s()).toMatchObject({ phase: "playing", round: 2, results: null });
    expect(r.match()).toMatchObject({ n: 0, stage: "pick" });
    expect(r.storage.data.get("saved")).toBeNull();
    await toBattle(r, r.ann);
    await runOutClock(r);
    vi.advanceTimersByTime(1000);
    await r.say(r.ann, { t: "lobby" });
    expect(r.s()).toMatchObject({ phase: "lobby", results: null });
    expect(r.live()).toBeNull();
    expect(stateOf(r.ann).phase).toBe("lobby");
  });
});
