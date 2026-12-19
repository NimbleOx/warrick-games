import { describe, expect, it } from "vitest";
import { LocalRoom } from "../src/client/loopback";
import { NetRound, SNAP_DIST } from "../src/client/predict";
import { ROOM_TICK_MS, STEPS_PER_ROOM_TICK, TICK_HZ } from "../src/shared/constants";
import type { Frame } from "../src/shared/protocol";
import { packInput } from "../src/shared/sim";
import { OPEN } from "./helpers";

/**
 * A room and a browser on a simulated clock: the room steps every 50 ms and sends a frame, each
 * way takes `oneWay` ms, and the browser advances every 10 ms, `lead` ticks ahead.
 */
function bench(oneWay: number, script: (tick: number) => number, opts: { others?: boolean } = {}) {
  const seats: { slot: number; cpu: null }[] = [{ slot: 0, cpu: null }];
  // A second kart that nobody drives.
  if (opts.others) seats.push({ slot: 1, cpu: null });
  const room = new LocalRoom(OPEN, seats, 7, 60 * TICK_HZ);
  const net = new NetRound(OPEN);
  const lead = ((oneWay + 30) * TICK_HZ) / 1000;
  const toRoom: { at: number; k: number; b: number }[] = [];
  const toNet: { at: number; f: Frame }[] = [];
  /** The room's kart at each tick, to compare the prediction with. */
  const history = new Map<number, { x: number; y: number }>();
  let now = 0;
  let nextRoom = 0;
  const run = (ms: number, each?: () => void) => {
    const until = now + ms;
    for (; now < until; now += 5) {
      while (toRoom.length && toRoom[0].at <= now) {
        const m = toRoom.shift()!;
        room.input(0, m.k, m.b);
      }
      if (now >= nextRoom) {
        nextRoom += ROOM_TICK_MS;
        const target = Math.floor((now * TICK_HZ) / 1000);
        let n = 0;
        while (room.world.tick < target && n++ < STEPS_PER_ROOM_TICK * 4) {
          room.step();
          const k = room.world.karts[0]!;
          history.set(room.world.tick, { x: k.x, y: k.y });
        }
        toNet.push({ at: now + oneWay, f: room.frame() });
      }
      while (toNet.length && toNet[0].at <= now) net.frame(toNet.shift()!.f, 0);
      if (now % 10 === 0) {
        const present = (now * TICK_HZ) / 1000;
        net.advance(
          present,
          lead,
          () => script(net.myTick),
          (k, b) => toRoom.push({ at: now + oneWay, k, b }),
        );
      }
      each?.();
    }
  };
  return { room, net, history, run, deliver: (f: Frame) => net.frame(f, 0) };
}

describe("prediction", () => {
  it("runs ahead of the room and agrees with it", () => {
    // Gas, then a long turn, then a brake slide.
    const script = (t: number) =>
      t < 260
        ? packInput(0, true, false, false)
        : t < 400
          ? packInput(0.6, true, false, false)
          : packInput(1, false, true, false);
    let worst = 0;
    const pred = new Map<number, { x: number; y: number }>();
    const b2 = bench(60, script);
    // The prediction made at each tick, against where the room ended up at it.
    b2.run(4000, () => {
      const m = b2.net.mine;
      if (m) pred.set(b2.net.myTick, { x: m.cur.x, y: m.cur.y });
    });
    for (const [tick, p] of pred) {
      const r = b2.history.get(tick);
      if (!r || tick < 200) continue;
      worst = Math.max(worst, Math.hypot(r.x - p.x, r.y - p.y));
    }
    expect(worst).toBeLessThan(2);
  });

  it("ignores a frame that comes late", () => {
    const b = bench(40, () => packInput(0, true, false, false));
    b.run(1500);
    const older: Frame = { ...b.room.frame() };
    b.run(500);
    const tick = b.net.view.tick;
    const x = b.net.mine!.cur.x;
    older.k = tick - 6;
    expect(b.deliver(older)).toBe(false);
    expect(b.net.view.tick).toBe(tick);
    expect(b.net.mine!.cur.x).toBe(x);
  });

  it("blends a small correction in over about 150 ms", () => {
    const b = bench(40, () => packInput(0, true, false, false));
    b.run(4000);
    // The room's kart is knocked sideways (a bump the browser couldn't know about).
    b.room.world.karts[0]!.y += 30;
    b.run(60);
    const tr = b.net.mine!;
    // At first it's drawn about where it was...
    expect(Math.abs(tr.offY)).toBeGreaterThan(5);
    // ...and 150 ms on, the correction has all but gone.
    b.run(150);
    expect(Math.abs(b.net.mine!.offY)).toBeLessThan(2);
    expect(Math.abs(b.net.mine!.cur.y - b.room.world.karts[0]!.y)).toBeLessThan(40);
  });

  it("takes a jump at once (back after a wreck)", () => {
    const b = bench(40, () => packInput(0, true, false, false));
    b.run(4000);
    const k = b.room.world.karts[0]!;
    // Wrecked, about to come back far away.
    k.down = 40;
    k.vx = k.vy = 0;
    b.run(120);
    expect(b.net.mine!.cur.down).toBeGreaterThan(0);
    b.run(800);
    const tr = b.net.mine!;
    expect(tr.cur.down).toBe(0);
    expect(tr.offX).toBe(0);
    expect(tr.offY).toBe(0);
    expect(Math.hypot(tr.cur.x - b.room.world.karts[0]!.x, tr.cur.y - b.room.world.karts[0]!.y)).toBeLessThan(SNAP_DIST);
  });

  it("doesn't move before go", () => {
    const b = bench(40, () => packInput(0, true, false, false));
    b.run(1500);
    const k = b.net.mine!.cur;
    const start = b.room.world.karts[0]!;
    expect(b.net.myTick).toBeLessThan(b.net.view.go);
    expect(k.x).toBe(start.x);
    expect(k.y).toBe(start.y);
  });

  it("feels a bump with another kart at once", () => {
    const b = bench(80, () => packInput(0, true, false, false), { others: true });
    b.run(3200);
    // Park the other kart in front of ours; the room and the prediction both see it.
    const w = b.room.world;
    const me = w.karts[0]!;
    const other = w.karts[1]!;
    other.x = me.x + Math.cos(me.a) * 150;
    other.y = me.y + Math.sin(me.a) * 150;
    other.vx = other.vy = 0;
    b.run(80);
    b.net.ownEvents = [];
    b.run(800);
    expect(b.net.ownEvents.some((e) => e[0] === 3)).toBe(true);
  });
});
