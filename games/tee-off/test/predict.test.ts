import { describe, expect, it } from "vitest";
import { NetHole, SNAP_DIST, type PuttMsg, type RunFrame } from "../src/client/predict";
import { ROOM_TICK_MS, TICK_HZ } from "../src/shared/constants";
import { frameOf } from "../src/shared/frame";
import type { Hole } from "../src/shared/hole";
import {
  EV_PUTT,
  ST_REST,
  ST_ROLL,
  ST_TEE,
  isMoving,
  newWorld,
  putt,
  stepWorld,
  type SimEvent,
  type World,
} from "../src/shared/sim";
import { BOX, testHole } from "./helpers";

const RUN = 4;

/** A railed box: balls bounce round it, so there are knocks to hear. */
const hole: Hole = testHole({ green: [BOX], tee: [200, 360], cup: [1120, 80] });

/**
 * A room and a browser on a simulated clock: the room steps to its clock every 50 ms and sends a
 * frame, each way takes `oneWay` ms, and the browser advances every 10 ms, half the round trip and
 * a margin ahead, as `main.ts` does.
 */
function bench(oneWay: number, slots = [0, 1]) {
  const room = newWorld(hole, slots);
  const net = new NetHole(hole, RUN, 0, true);
  const lead = ((oneWay + 35) * TICK_HZ) / 1000;
  const toRoom: { at: number; m: PuttMsg }[] = [];
  const toNet: { at: number; f?: RunFrame; no?: number }[] = [];
  /** Putts that reached the room, waiting for their tick. */
  const queued: PuttMsg[] = [];
  /** Where the room had slot 0 at each tick. */
  const history = new Map<number, { x: number; y: number }>();
  const roomEvents: SimEvent[] = [];
  const netEvents: SimEvent[] = [];
  /** Other balls' putts to make in the room: at room tick k. */
  const otherPutts: { slot: number; k: number; a: number; p: number }[] = [];
  let now = 0;
  let nextRoom = 0;

  const playQueued = () => {
    for (let i = 0; i < queued.length;) {
      const m = queued[i];
      if (m.k > room.tick) {
        i++;
        continue;
      }
      queued.splice(i, 1);
      if (!putt(room, 0, m.a, m.p)) toNet.push({ at: now + oneWay, no: m.n });
    }
    for (let i = 0; i < otherPutts.length;) {
      const o = otherPutts[i];
      if (o.k > room.tick) {
        i++;
        continue;
      }
      otherPutts.splice(i, 1);
      putt(room, o.slot, o.a, o.p);
    }
  };

  const run = (ms: number, each?: () => void) => {
    const until = now + ms;
    for (; now < until; now += 5) {
      while (toRoom.length && toRoom[0].at <= now) queued.push(toRoom.shift()!.m);
      if (now >= nextRoom) {
        nextRoom += ROOM_TICK_MS;
        const target = Math.floor((now * TICK_HZ) / 1000);
        while (room.tick < target) {
          playQueued();
          stepWorld(room);
          const b = room.balls[0];
          if (b) history.set(room.tick, { x: b.x, y: b.y });
        }
        playQueued();
        const f: RunFrame = { ...frameOf(room), r: RUN };
        roomEvents.push(...room.events);
        room.events.length = 0;
        toNet.push({ at: now + oneWay, f });
      }
      while (toNet.length && toNet[0].at <= now) {
        const m = toNet.shift()!;
        if (m.f) net.frame(m.f);
        else if (m.no !== undefined) net.refused(m.no);
      }
      if (now % 10 === 0) {
        net.advance((now * TICK_HZ) / 1000 + lead);
        netEvents.push(...net.takeEvents());
        each?.();
      }
    }
  };

  const send = (m: PuttMsg | null) => {
    if (m) toRoom.push({ at: now + oneWay, m });
    return m;
  };

  return { room, net, history, roomEvents, netEvents, otherPutts, run, send, now: () => now };
}

const count = (events: SimEvent[], kind: number, slot: number) => events.filter((e) => e[0] === kind && e[1] === slot).length;

describe("NetHole", () => {
  it("runs ahead of the room and agrees with it", () => {
    const b = bench(70);
    b.run(3500);
    expect(b.net.canPutt()).toBe(true);
    const m = b.send(b.net.putt(-0.3, 0.9));
    expect(m).not.toBeNull();
    // Where the prediction had the ball at each tick, against where the room ended up having it.
    const pred = new Map<number, { x: number; y: number }>();
    b.run(5000, () => {
      const ball = b.net.myBall()!;
      pred.set(b.net.world.tick, { x: ball.x, y: ball.y });
    });
    let worst = 0;
    let compared = 0;
    for (const [tick, p] of pred) {
      const r = b.history.get(tick);
      if (!r) continue;
      compared++;
      worst = Math.max(worst, Math.hypot(r.x - p.x, r.y - p.y));
    }
    expect(compared).toBeGreaterThan(200);
    expect(worst).toBeLessThan(2);
    // Caught up and at rest: the same spot.
    const mine = b.net.myBall()!;
    const room = b.room.balls[0]!;
    expect(isMoving(room)).toBe(false);
    expect(Math.hypot(mine.x - room.x, mine.y - room.y)).toBeLessThan(0.5);
    expect(mine.strokes).toBe(1);
  });

  it("shows a putt at once and doesn't play it twice", () => {
    const b = bench(90);
    b.run(3500);
    b.net.takeEvents();
    const before = b.netEvents.length;
    const m = b.send(b.net.putt(0, 0.5))!;
    expect(m.n).toBe(1);
    expect(m.k).toBe(b.net.world.tick);
    // At once: rolling, a stroke, and its event to hear.
    expect(b.net.myBall()!.state).toBe(ST_ROLL);
    expect(b.net.myBall()!.strokes).toBe(1);
    expect(count(b.net.takeEvents(), EV_PUTT, 0)).toBe(1);
    // The putt reaches the room before its tick, and the room plays it on that tick.
    b.run(4000);
    expect(b.room.balls[0]!.strokes).toBe(1);
    expect(b.net.myBall()!.strokes).toBe(1);
    expect(b.net.unconfirmed).toBe(0);
    expect(count(b.netEvents.slice(before), EV_PUTT, 0)).toBe(0);
    expect(b.net.puttCount).toBe(2);
  });

  it("takes back a refused putt", () => {
    const b = bench(60);
    b.run(3500);
    const m = b.net.putt(0.5, 0.6)!;
    expect(b.net.myBall()!.state).toBe(ST_ROLL);
    // Not sent: the room says no.
    expect(b.net.refused(m.n)).toBe(true);
    expect(b.net.refused(m.n)).toBe(false);
    const ball = b.net.myBall()!;
    expect(ball.strokes).toBe(0);
    expect(ball.state === ST_TEE || ball.state === ST_REST).toBe(true);
    expect(ball.x).toBeCloseTo(hole.tee.x, 1);
    b.run(500);
    expect(b.net.myBall()!.strokes).toBe(0);
  });

  it("blends another player's late putt in rather than snapping it", () => {
    const b = bench(80, [0, 1]);
    b.run(3500);
    // Slot 1 putts in the room: the screen hears of it a frame and a trip later.
    b.otherPutts.push({ slot: 1, k: b.room.tick + 1, a: 1.2, p: 0.5 });
    let prev: { x: number; y: number } | null = null;
    let biggestStep = 0;
    let biggestTruthGap = 0;
    b.run(1500, () => {
      const shown = b.net.balls(b.net.world.tick).find((s) => s.slot === 1)!;
      const truth = b.net.world.balls[1]!;
      biggestTruthGap = Math.max(biggestTruthGap, Math.hypot(shown.x - truth.x, shown.y - truth.y));
      if (prev) biggestStep = Math.max(biggestStep, Math.hypot(shown.x - prev.x, shown.y - prev.y));
      prev = { x: shown.x, y: shown.y };
    });
    // The correction was real (the ball was drawn away from where the world had it) and under
    // the snap distance, so it was eased in: no 10 ms moved the ball as far as the correction.
    expect(biggestTruthGap).toBeGreaterThan(20);
    expect(biggestTruthGap).toBeLessThan(SNAP_DIST);
    expect(biggestStep).toBeLessThan(biggestTruthGap * 0.4);
    // And it ends where the room has it.
    b.run(4000);
    expect(isMoving(b.room.balls[1]!)).toBe(false);
    const shown = b.net.balls().find((s) => s.slot === 1)!;
    const room = b.room.balls[1]!;
    expect(Math.hypot(shown.x - room.x, shown.y - room.y)).toBeLessThan(0.5);
  });

  it("ignores a frame of another run, and one older than the newest", () => {
    const b = bench(50);
    b.run(1000);
    const f: RunFrame = { ...frameOf(b.room), r: RUN + 1 };
    expect(b.net.frame(f)).toBe(false);
    const old: RunFrame = { ...frameOf(b.room), r: RUN, k: b.net.frameTick - 3 };
    expect(b.net.frame(old)).toBe(false);
    const other = new NetHole(hole, RUN + 1, 0, true);
    expect(other.frame(f)).toBe(true);
    expect(other.started).toBe(true);
  });

  it("gives each event once", () => {
    const b = bench(75, [0, 1]);
    b.run(3500);
    b.send(b.net.putt(-0.6, 1));
    b.otherPutts.push({ slot: 1, k: b.room.tick + 4, a: 2.4, p: 0.8 });
    b.run(6000);
    b.send(b.net.putt(2.2, 0.7));
    b.run(6000);
    expect(isMoving(b.room.balls[0]!)).toBe(false);
    expect(isMoving(b.room.balls[1]!)).toBe(false);
    // Every kind of event, for each ball, as many times as the room had it.
    const kinds = new Set(b.roomEvents.map((e) => e[0]));
    expect(kinds.size).toBeGreaterThan(2);
    for (const kind of kinds) {
      for (const slot of [0, 1]) {
        expect([kind, slot, count(b.netEvents, kind, slot)]).toEqual([kind, slot, count(b.roomEvents, kind, slot)]);
      }
    }
  });

  it("a welcome's snapshot after a reconnect resyncs and forgets unsent putts", () => {
    const b = bench(50);
    b.run(3500);
    // A putt that was lost with the connection.
    b.net.putt(0, 0.7);
    const snap: RunFrame = { ...frameOf(b.room as World), r: RUN };
    expect(b.net.frame(snap, true)).toBe(true);
    expect(b.net.unconfirmed).toBe(0);
    expect(b.net.myBall()!.strokes).toBe(0);
  });
});
