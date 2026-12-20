// The real room (the kit's Room and this game's GameRoom) with fake sockets and storage: a solo
// match through all its stages to the results, a match with CPUs to the results, the cost of
// seven hard CPUs, a two-player stage with the finish countdown,
// a dropped player's car rolling to a stop, joining and leaving mid-match, a restart mid-match,
// and a full-snapshot resync.
import { internals, openRoom, type FakeSocket, type TestRoom } from "@warrick/kit/testing/room";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FINISH_GRACE, TICK_HZ } from "../src/shared/constants";
import { LocalCar } from "../src/shared/local";
import { F_AWAY, type CarFrame, type GameState, type RaceSnapshot } from "../src/shared/protocol";
import { carHash32 } from "../src/shared/sim";
import { STAGES } from "../src/shared/stages";
import type { Race } from "../src/worker/race";
import { Game } from "../src/worker/game";
import { GameRoom } from "../src/worker/room";
import { CpuPilot } from "../src/shared/ai";

// The real clock, for timing the room's tick, taken before the fake timers replace it.
const realNow = performance.now.bind(performance);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000_000_000);
});
afterEach(() => {
  vi.useRealTimers();
});

const state = (r: TestRoom<GameRoom>) => internals<GameState, Race>(r.room).state!;
const race = (r: TestRoom<GameRoom>) => internals<GameState, Race>(r.room).live;
const logged = (r: TestRoom<GameRoom>, text: string) => internals(r.room).log.some((e) => e.text.includes(text));
const clockTick = (s: GameState) => Math.floor(((Date.now() - s.startAt!) * TICK_HZ) / 1000);

/** Runs the alarm if it's due by now. */
async function alarms(r: TestRoom<GameRoom>) {
  const at = r.storage.alarm();
  if (at !== null && at <= Date.now()) await r.room.alarm();
}

/** Starts the match and runs the countdown off the alarm. */
async function go(r: TestRoom<GameRoom>, host: FakeSocket) {
  await r.say(host, { t: "start" });
  vi.setSystemTime(r.storage.alarm()!);
  await r.room.alarm();
  expect(state(r).phase).toBe("racing");
}

/**
 * A player's screen: drives its own car to the stage clock (a hard CPU's pilot stands in for the
 * player, or it holds nothing) and sends its inputs every 100 ms, as the real screen does. It picks
 * up each new stage from the room's `race` messages, and takes the room's car from a `sync`.
 */
function screen(r: TestRoom<GameRoom>, ws: FakeSocket, drives = true) {
  let local: LocalCar | null = null;
  let pilot = new CpuPilot("hard", 7);
  const take = (snap: RaceSnapshot | null) => {
    if (!snap) return;
    const i = snap.seats.indexOf(ws.you);
    if (i < 0) return;
    if (local?.run === snap.run) local.adopt(snap.cars[i], snap.inputs[i]);
    else {
      const stage = STAGES[snap.stage];
      local = new LocalCar(stage, snap.run, { car: snap.cars[i], bits: snap.inputs[i] });
      pilot = new CpuPilot("hard", 7);
    }
  };
  take(((ws.last("race") ?? ws.last("welcome")) as { race: RaceSnapshot } | undefined)?.race ?? null);
  ws.onSend = (msg) => {
    if (msg.t === "race") take(msg.race as RaceSnapshot);
    if (msg.t === "sync" && local && msg.run === local.run) local.adopt(msg.car as number[], msg.bits as number);
  };
  return {
    get local() {
      return local;
    },
    /** Plays `ms` of the match, sending every 100 ms and running the alarm when it's due. */
    async run(ms: number) {
      for (let t = 0; t < ms; t += 100) {
        await vi.advanceTimersByTimeAsync(100);
        await alarms(r);
        const s = state(r);
        if (!local || s.run !== local.run || s.phase !== "racing") continue;
        const car = local.car;
        local.advance(Math.min(clockTick(s), s.stageEnd ?? local.stage.capTicks), () =>
          drives ? pilot.decide(car, local!.stage) : 0,
        );
        const msg = local.message();
        await r.say(ws, msg as unknown as Record<string, unknown>);
        local.sent(msg);
      }
    },
  };
}

describe("a match", () => {
  it("drives a solo match through every stage to the results, the room agreeing with the screen", async () => {
    const r = await openRoom(GameRoom);
    const ann = await r.connect("Ann");
    await go(r, ann);
    const me = screen(r, ann);
    const seen = new Set<number>();
    for (let i = 0; i < 300 && state(r).phase !== "results"; i++) {
      await me.run(1000);
      const s = state(r);
      if (s.phase === "stageResults") seen.add(s.stageResult!.stageNo);
    }
    const s = state(r);
    expect(s.phase).toBe("results");
    expect([...seen].sort()).toEqual([0, 1]);
    expect(s.results!.solo).toBe(true);
    expect(s.results!.rows[0].finished).toBe(3);
    expect(s.tally[ann.you].points).toBe(30);
    // Every hash the room sent for Ann's car matched hers: she never needed the room's car.
    expect(ann.all("sync").length).toBe(0);
    expect(logged(r, "Ann finished in")).toBe(true);
    // The host can go again straight from the results.
    await r.say(ann, { t: "start" });
    expect(state(r).phase).toBe("countdown");
    expect(state(r).match).toBe(2);
  });

  it("gives the others FINISH_GRACE once someone's home, then scores the stage", async () => {
    const r = await openRoom(GameRoom);
    const ann = await r.connect("Ann");
    const bo = await r.connect("Bo");
    await go(r, ann);
    const a = screen(r, ann);
    const b = screen(r, bo, false);
    for (let i = 0; i < 600 && !state(r).leader; i++) {
      await a.run(100);
      await b.run(0);
    }
    const s = state(r);
    expect(s.leader!.id).toBe(ann.you);
    expect(s.stageEnd).toBe(s.leader!.tick + FINISH_GRACE);
    expect(logged(r, `${FINISH_GRACE / TICK_HZ} seconds left`)).toBe(true);
    // Bo sits still; the stage ends at the grace's end, not before.
    await a.run(FINISH_GRACE * (1000 / TICK_HZ) - 1500);
    expect(state(r).phase).toBe("racing");
    for (let i = 0; i < 40 && state(r).phase === "racing"; i++) await a.run(100);
    const after = state(r);
    expect(after.phase).toBe("stageResults");
    const rows = after.stageResult!.rows;
    expect(rows.map((x) => [x.id, x.place, x.points])).toEqual([
      [ann.you, 1, 10],
      [bo.you, 0, 0],
    ]);
    // The next stage comes by itself.
    await a.run(7000);
    expect(state(r).stageNo).toBe(1);
    expect(["countdown", "racing"]).toContain(state(r).phase);
  });

  it("rolls a dropped player's car to a stop and marks it away", async () => {
    const r = await openRoom(GameRoom);
    const ann = await r.connect("Ann");
    const bo = await r.connect("Bo");
    await go(r, ann);
    const a = screen(r, ann);
    const b = screen(r, bo);
    for (let i = 0; i < 20; i++) {
      await a.run(100);
      await b.run(0);
    }
    await r.drop(bo);
    await a.run(3000);
    const seat = race(r)!.seat(bo.you)!;
    expect(seat.away).toBe(true);
    expect(seat.bits).toBe(0);
    const frame = ann.last("frame") as { r: CarFrame[] };
    const row = frame.r.find((x) => x[0] === bo.you)!;
    expect(row[9] & F_AWAY).toBe(F_AWAY);
    await a.run(4000);
    expect(Math.abs(seat.car.vx)).toBeLessThan(40);
  });

  it("lets someone arriving mid-match watch, and drive from the next match", async () => {
    const r = await openRoom(GameRoom);
    const ann = await r.connect("Ann");
    await go(r, ann);
    await screen(r, ann).run(1000);
    const cy = await r.connect("Cy");
    const welcome = cy.last("welcome") as { race: RaceSnapshot };
    expect(welcome.race.seats).toEqual([ann.you]);
    expect(state(r).seats).not.toContain(cy.you);
    expect(state(r).players.find((p) => p.id === cy.you)!.spectator).toBe(false);
  });

  it("takes a leaving player's car out, and goes back to the lobby when nobody's left", async () => {
    const r = await openRoom(GameRoom);
    const ann = await r.connect("Ann");
    const bo = await r.connect("Bo");
    await go(r, ann);
    await r.say(bo, { t: "leave" });
    expect(race(r)!.seats.map((x) => x.id)).toEqual([ann.you]);
    await r.say(ann, { t: "leave" });
    expect(state(r).phase).toBe("lobby");
  });
});

describe("CPU drivers", () => {
  it("plays a whole match with CPUs, scoring them like anyone, to the results", async () => {
    const r = await openRoom(GameRoom);
    const ann = await r.connect("Ann");
    for (const level of ["easy", "normal", "hard"]) await r.say(ann, { t: "addCpu", level });
    expect(state(r).players.filter((p) => p.cpu).length).toBe(3);
    await go(r, ann);
    // Ann watches her car sit at the start; the CPUs drive.
    const a = screen(r, ann, false);
    const stagesDone: number[] = [];
    for (let i = 0; i < 400 && state(r).phase !== "results"; i++) {
      await a.run(1000);
      const s = state(r);
      if (s.phase === "stageResults" && !stagesDone.includes(s.stageResult!.stageNo)) stagesDone.push(s.stageResult!.stageNo);
    }
    const s = state(r);
    expect(s.phase).toBe("results");
    expect(stagesDone).toEqual([0, 1]);
    const cpus = s.players.filter((p) => p.cpu).map((p) => p.id);
    const rows = s.results!.rows;
    expect(rows.length).toBe(4);
    // Every CPU finished at least one stage and scored; the winner is a CPU, and Ann scored nothing.
    for (const id of cpus) expect(rows.find((x) => x.id === id)!.finished).toBeGreaterThan(0);
    expect(cpus).toContain(rows[0].id);
    expect(rows.find((x) => x.id === ann.you)!.points).toBe(0);
    expect(rows.reduce((t, x) => t + x.points, 0)).toBeGreaterThan(0);
    expect(logged(r, "wins with")).toBe(true);
  }, 60_000);

  it("steps seven hard CPUs well inside a frame", async () => {
    const r = await openRoom(GameRoom);
    const ann = await r.connect("Ann");
    for (let i = 0; i < 7; i++) await r.say(ann, { t: "addCpu", level: "hard" });
    await go(r, ann);
    const a = screen(r, ann, false);
    // Time the room's tick (the cars and the frame) with a clock the fake timers don't touch.
    const tick = Game.prototype.tick;
    const ms: number[] = [];
    const spy = vi.spyOn(Game.prototype, "tick").mockImplementation(function (this: InstanceType<typeof Game>) {
      const t0 = realNow();
      tick.call(this);
      ms.push(realNow() - t0);
    });
    const stage = state(r).stages[0];
    for (let i = 0; i < 90 && state(r).phase === "racing"; i++) await a.run(1000);
    spy.mockRestore();
    ms.sort((x, y) => x - y);
    const total = ms.reduce((t, x) => t + x, 0);
    const perSecond = (total / ms.length) * (1000 / 50);
    const p99 = ms[Math.floor(ms.length * 0.99)];
    console.log(
      `Seven hard CPUs on ${STAGES[stage].name}: ${ms.length} frames, ${perSecond.toFixed(0)} ms of CPU per second, ` +
        `median ${ms[ms.length >> 1].toFixed(2)} ms a frame, 99th percentile ${p99.toFixed(2)} ms, worst ${ms[ms.length - 1].toFixed(2)} ms`,
    );
    expect(ms.length).toBeGreaterThan(100);
    // A frame is 50 ms; the room's tick should use well under half of it, even at worst.
    expect(p99).toBeLessThan(25);
  }, 120_000);
});

describe("keeping in step", () => {
  it("starts the stage again after a restart, keeping the match's points", async () => {
    const r = await openRoom(GameRoom);
    const ann = await r.connect("Ann");
    await go(r, ann);
    const a = screen(r, ann);
    for (let i = 0; i < 120 && state(r).stageNo === 0; i++) await a.run(1000);
    // Into the second stage.
    for (let i = 0; i < 20 && state(r).phase !== "racing"; i++) await a.run(500);
    expect(state(r).stageNo).toBe(1);
    await a.run(2000);
    const run = state(r).run;
    const after = await r.restart();
    expect(race(after)).toBe(null);
    const ann2 = await after.connect("Ann");
    const s = state(after);
    expect(s.phase).toBe("countdown");
    expect(s.run).toBe(run + 1);
    expect(s.stageNo).toBe(1);
    expect(s.tally[ann2.you].points).toBe(10);
    expect(race(after)!.seats[0].car.tick).toBe(0);
    expect(logged(after, "The stage was interrupted")).toBe(true);
    expect((ann2.last("welcome") as { race: RaceSnapshot }).race.run).toBe(run + 1);
    // And it plays on to the end of the match.
    const a2 = screen(after, ann2);
    for (let i = 0; i < 200 && state(after).phase !== "results"; i++) await a2.run(1000);
    expect(state(after).phase).toBe("results");
  });

  it("sends the room's car when the screen's drifts, and the screen agrees again after", async () => {
    const r = await openRoom(GameRoom);
    const ann = await r.connect("Ann");
    await go(r, ann);
    const a = screen(r, ann);
    await a.run(1500);
    // The screen's car goes wrong.
    a.local!.car.x += 25;
    await a.run(1500);
    // The screen would notice from the frames' hashes and ask; this one asks straight away.
    await r.say(ann, { t: "resync", run: state(r).run });
    const sync = ann.last("sync") as { car: number[] };
    expect(sync).toBeTruthy();
    await a.run(1500);
    await vi.advanceTimersByTimeAsync(60);
    const seat = race(r)!.seat(ann.you)!;
    expect(seat.car.tick).toBe(a.local!.car.tick);
    expect(carHash32(seat.car)).toBe(carHash32(a.local!.car));
  });

  it("goes on with the stage for the first one back after everyone went", async () => {
    const r = await openRoom(GameRoom);
    const ann = await r.connect("Ann");
    await go(r, ann);
    await screen(r, ann).run(2000);
    await r.drop(ann);
    const clock = race(r)!.clock;
    await vi.advanceTimersByTimeAsync(5000);
    expect(race(r)!.clock).toBe(clock);
    await r.connect("Ann");
    expect(state(r).phase).toBe("countdown");
    expect(logged(r, "Going on with the stage")).toBe(true);
    vi.setSystemTime(r.storage.alarm()!);
    await r.room.alarm();
    await vi.advanceTimersByTimeAsync(100);
    expect(race(r)!.clock).toBeGreaterThanOrEqual(clock);
    expect(race(r)!.clock).toBeLessThan(clock + 15);
  });
});
