// The real room (the kit's Room and this game's GameRoom) with fake sockets and storage: whole
// games run by the alarm, reloads, dropped players, restarts, spectators and rematches.
import { type TestRoom, internals, openRoom } from "@warrick/kit/testing/room";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AWAY_MS } from "../src/shared/constants";
import type { GameState, Live } from "../src/shared/protocol";
import { entropy, throwDice } from "../src/worker/dice";
import { GameRoom } from "../src/worker/room";

const T0 = 1_000_000_000_000;
const realDraw = entropy.draw;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});
afterEach(() => {
  vi.useRealTimers();
  entropy.draw = realDraw;
});

function peek(r: TestRoom<GameRoom>) {
  const s = () => internals<GameState, Live>(r.room).state!;
  return { s, byName: (name: string) => s().players.find((p) => p.name === name)! };
}

/** Pin the room's next throw to `dice`. */
function nextRoll(r: TestRoom<GameRoom>, dice: number[]) {
  entropy.draw = () => 0;
  for (let seed = 1; ; seed++) {
    if (throwDice(seed, dice.length).dice.join() === dice.join()) {
      internals<GameState, Live>(r.room).live = { rng: seed, plan: null };
      return;
    }
  }
}

/** The turn and throw a client looking at the room now would stamp its move with. */
function stamp(r: TestRoom<GameRoom>) {
  const t = peek(r).s().turn!;
  return { n: t.n, rollN: t.rollN };
}

async function fireAlarm(r: TestRoom<GameRoom>) {
  const at = r.storage.alarm()!;
  if (Date.now() < at) vi.setSystemTime(at);
  await r.room.alarm();
}

/** Ann and Bo playing, `turnSeconds` a decision. */
async function playing(turnSeconds: number) {
  const r = await openRoom(GameRoom);
  const ws = { Ann: await r.connect("Ann"), Bo: await r.connect("Bo") };
  await r.say(ws.Ann, { t: "settings", settings: { turnSeconds } });
  await r.say(ws.Ann, { t: "start" });
  const { s, byName } = peek(r);
  expect(s().phase).toBe("playing");
  const holder = s().turn!.id === byName("Ann").id ? "Ann" : "Bo";
  return { r, ws, s, byName, holder: holder as "Ann" | "Bo" };
}

describe("a room", () => {
  it("creates, joins and starts, with the lobby's settings", async () => {
    const r = await openRoom(GameRoom);
    const ann = await r.connect("Ann");
    const { s } = peek(r);
    await r.say(ann, { t: "start" });
    expect(ann.last("error")).toEqual({ t: "error", message: "Need at least two players — add a CPU?" });
    await r.say(ann, { t: "settings", settings: { target: 10000, opening: 500, turnSeconds: 45 } });
    await r.say(ann, { t: "addCpu", level: "hard" });
    await r.say(ann, { t: "start" });
    expect(s().phase).toBe("playing");
    expect(s().settings).toEqual({ target: 10000, opening: 500, turnSeconds: 45 });
    expect(s().order).toHaveLength(2);
    expect(s().turn).toMatchObject({ n: 1, stage: "ready", id: s().order[0] });
    expect(r.storage.alarm()).toBe(s().timer!.at);
    expect(ann.last("log")!.entries).toContainEqual(
      expect.objectContaining({
        text: "Game on! 2 players, first to 10,000 starts the final round, 500 in one turn to get on the board.",
      }),
    );
  });

  for (const level of ["easy", "normal", "hard"]) {
    it(`plays a whole game against ${level} CPUs, banking for a human who never moves`, async () => {
      const r = await openRoom(GameRoom);
      const ann = await r.connect("Ann");
      const { s } = peek(r);
      await r.say(ann, { t: "settings", settings: { turnSeconds: 15 } });
      for (let i = 0; i < 3; i++) await r.say(ann, { t: "addCpu", level });
      // Each turn's player, and whether the final round was on when it began.
      const turns = new Map<number, { id: string; final: boolean }>();
      ann.onSend = (msg) => {
        const st = msg.state as GameState | undefined;
        if (st?.turn && st.phase === "playing" && !turns.has(st.turn.n))
          turns.set(st.turn.n, { id: st.turn.id, final: st.finalBy !== null });
      };
      await r.say(ann, { t: "start" });
      // The dice are pinned; the seating is shuffled, so only what holds whoever wins is checked.
      entropy.draw = () => 0;
      internals<GameState, Live>(r.room).live = { rng: 20261220, plan: null };
      for (let i = 0; i < 20_000 && s().phase === "playing"; i++) await fireAlarm(r);

      expect(s().phase).toBe("gameover");
      const players = s().players;
      for (const p of players) expect(p.score % 50).toBe(0);
      const winner = players.find((p) => p.id === s().winnerId)!;
      expect(winner.place).toBe(1);
      expect(Math.max(...players.map((p) => p.score))).toBe(winner.score);
      expect(players.map((p) => p.place).sort()).toEqual([1, 2, 3, 4]);
      // Ann's turns were played for her.
      expect(players.find((p) => p.name === "Ann")!.turns).toBeGreaterThan(0);
      // A final round happened, and everyone but its starter had exactly one turn in it.
      expect(s().finalBy).not.toBeNull();
      const finalTurns = [...turns.values()].filter((x) => x.final).map((x) => x.id);
      expect(finalTurns.sort()).toEqual(
        s()
          .order.filter((id) => id !== s().finalBy)
          .sort(),
      );
      expect(players.find((p) => p.id === s().finalBy)!.score).toBeGreaterThanOrEqual(s().settings.target);
    });
  }

  it("puts a player who reloads back in their seat, mid-turn, with the turn intact", async () => {
    const { r, ws, s, byName, holder } = await playing(30);
    nextRoll(r, [1, 5, 2, 3, 3, 6]);
    await r.say(ws[holder], { t: "roll", pick: [], ...stamp(r) });
    await r.say(ws[holder], { t: "pick", pick: [0, 1], ...stamp(r) });
    const turn = structuredClone(s().turn);
    vi.setSystemTime(T0 + 10_000);
    await r.drop(ws[holder]);
    vi.setSystemTime(T0 + 12_000);
    const back = await r.connect(holder);
    expect(back.you).toBe(byName(holder).id);
    const welcome = back.last("welcome")!.state as GameState;
    expect(welcome.turn).toEqual(turn);
    expect(s().turnDeadline).toBe(T0 + 30_000);
    // And they play on.
    await r.say(back, { t: "bank", pick: [0, 1], ...stamp(r) });
    expect(byName(holder).score).toBe(150);
  });

  it("banks for the player whose turn it is AWAY_MS after they drop", async () => {
    const { r, ws, s, byName, holder } = await playing(0);
    nextRoll(r, [1, 5, 2, 3, 3, 6]);
    await r.say(ws[holder], { t: "roll", pick: [], ...stamp(r) });
    expect(s().timer).toBeNull();
    vi.setSystemTime(T0 + 3_000);
    await r.drop(ws[holder]);
    expect(r.storage.alarm()).toBe(T0 + 3_000 + AWAY_MS);
    await fireAlarm(r);
    expect(s().turn!.auto).toBe(true);
    const other = holder === "Ann" ? "Bo" : "Ann";
    expect(ws[other].last("log")!.entries).toContainEqual(
      expect.objectContaining({ text: `${holder} is away, so the game is banking for them` }),
    );
    for (let i = 0; i < 10 && s().turn!.id === byName(holder).id; i++) await fireAlarm(r);
    expect(byName(holder).score).toBe(150);
    expect(s().turn!.id).toBe(byName(other).id);
  });

  it("resumes the same turn after a restart, and still finishes", async () => {
    let r = await openRoom(GameRoom);
    const ann = await r.connect("Ann");
    await r.say(ann, { t: "settings", settings: { turnSeconds: 15 } });
    await r.say(ann, { t: "addCpu", level: "normal" });
    await r.say(ann, { t: "addCpu", level: "hard" });
    await r.say(ann, { t: "start" });
    let { s } = peek(r);
    // Run until a CPU's pick is on show.
    for (let i = 0; i < 500; i++) {
      const t = s().turn!;
      const cpu = s().players.find((p) => p.id === t.id)!.cpu;
      if (cpu && t.stage === "rolled" && t.pick.length) break;
      await fireAlarm(r);
    }
    const turn = structuredClone(s().turn!);
    expect(turn.pick.length).toBeGreaterThan(0);
    r = await r.restart();
    ({ s } = peek(r));
    expect(internals<GameState, Live>(r.room).live).toBeNull();
    const back = await r.connect("Ann");
    expect((back.last("welcome")!.state as GameState).turn).toEqual(turn);
    // The plan was lost: the CPU decides again, and the game goes on to the end.
    await fireAlarm(r);
    expect(s().turn!.n).toBe(turn.n);
    for (let i = 0; i < 20_000 && s().phase === "playing"; i++) await fireAlarm(r);
    expect(s().phase).toBe("gameover");
    expect(s().winnerId).not.toBeNull();
  });

  it("lets someone who arrives mid-game watch, seeing what everyone sees", async () => {
    const { r, ws, s } = await playing(30);
    nextRoll(r, [1, 5, 2, 3, 3, 6]);
    const holder = s().players.find((p) => p.id === s().turn!.id)!.name as "Ann" | "Bo";
    await r.say(ws[holder], { t: "roll", pick: [], ...stamp(r) });
    const cy = await r.connect("Cy");
    const me = s().players.find((p) => p.id === cy.you)!;
    expect(me.spectator).toBe(true);
    expect(s().order).not.toContain(cy.you);
    expect(cy.last("welcome")!.state).toEqual(ws.Ann.last("state")!.state);
    await r.say(cy, { t: "roll", pick: [0], ...stamp(r) });
    expect(cy.last("error")).toEqual({ t: "error", message: "It's not your turn" });
    // They see each pick as it's made.
    await r.say(ws[holder], { t: "pick", pick: [0], ...stamp(r) });
    expect((cy.last("state")!.state as GameState).turn!.pick).toEqual([0]);
  });

  it("goes back to the lobby after a game, and starts again", async () => {
    const { r, ws, s, byName } = await playing(30);
    await r.say(ws.Bo, { t: "leave" });
    expect(s().phase).toBe("gameover");
    expect(s().winnerId).toBe(byName("Ann").id);
    await r.say(ws.Ann, { t: "lobby" });
    expect(s().phase).toBe("lobby");
    expect(s().turn).toBeNull();
    await r.say(ws.Ann, { t: "addCpu", level: "easy" });
    await r.say(ws.Ann, { t: "start" });
    expect(s().phase).toBe("playing");
    expect(
      s()
        .players.map((p) => p.name)
        .sort(),
    ).toEqual(["Ann", "CPU Ember"]);
    expect(s().turn).toMatchObject({ n: 1, stage: "ready" });
    expect(byName("Ann")).toMatchObject({ score: 0, place: null, out: false });
  });
});

describe("stamps", () => {
  it("drop a move with a wrong or missing stamp, and take one with the right stamp", async () => {
    const { r, ws, s, byName, holder } = await playing(30);
    nextRoll(r, [1, 5, 2, 3, 3, 6]);
    await r.say(ws[holder], { t: "roll", pick: [] });
    expect(s().turn!.rollN).toBe(0);
    await r.say(ws[holder], { t: "roll", pick: [], n: 1, rollN: 0 });
    expect(s().turn).toMatchObject({ rollN: 1, roll: [1, 5, 2, 3, 3, 6] });
    const puts = r.storage.puts();
    await r.say(ws[holder], { t: "bank", pick: [0, 1] });
    await r.say(ws[holder], { t: "bank", pick: [0, 1], n: 1, rollN: 0 });
    await r.say(ws[holder], { t: "pick", pick: [0], n: 2, rollN: 1 });
    expect(r.storage.puts()).toBe(puts);
    expect(ws[holder].all("error")).toEqual([]);
    expect(s().turn).toMatchObject({ stage: "rolled", pick: [] });
    await r.say(ws[holder], { t: "bank", pick: [0, 1], n: 1, rollN: 1 });
    expect(byName(holder).score).toBe(150);
  });
});

describe("rate limits", () => {
  it("let a player tap dice quickly", async () => {
    const { r, ws, s, holder } = await playing(30);
    nextRoll(r, [1, 5, 2, 3, 3, 6]);
    await r.say(ws[holder], { t: "roll", pick: [], ...stamp(r) });
    for (let i = 0; i < 30; i++) await r.say(ws[holder], { t: "pick", pick: i % 2 ? [0] : [0, 1], ...stamp(r) });
    expect(s().turn!.pick).toEqual([0]);
    expect(ws[holder].all("error")).toEqual([]);
  });
});
