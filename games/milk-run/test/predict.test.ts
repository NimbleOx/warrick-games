import { describe, expect, it } from "vitest";
import { LocalRoom } from "../src/client/loopback";
import { NetRound, SNAP_DIST, restarted } from "../src/client/predict";
import { ROOM_TICK_MS, STEPS_PER_ROOM_TICK, TICK_HZ } from "../src/shared/constants";
import type { Frame } from "../src/shared/protocol";
import { CHURN, EV_BUMP, packInput, speedOf } from "../src/shared/sim";
import { alongDelta, pointAt } from "../src/shared/tracks";
import { OVAL, place } from "./helpers";

const GAS = packInput(0, true, false, false);

/**
 * A room and a browser on a simulated clock: the room steps every 50 ms and sends a frame, each
 * way takes `oneWay` ms (`drop` loses some frames on the way), and the browser advances every
 * 10 ms, `lead` ticks ahead. Nobody else drives (no CPUs: their drivers aren't what's tested).
 */
function bench(
  oneWay: number,
  script: (tick: number) => number,
  opts: { others?: boolean; drop?: (n: number) => boolean; seed?: number } = {},
) {
  const seats: { slot: number; cpu: null }[] = [{ slot: 0, cpu: null }];
  if (opts.others) seats.push({ slot: 1, cpu: null });
  const room = new LocalRoom(OVAL, seats, opts.seed ?? 7, 3);
  // On the long straight, clear of the grid's bend, so going straight on stays on the road.
  place(room.world, 0, 2000, -30);
  if (opts.others) place(room.world, 1, 1500, 50);
  let net = new NetRound(OVAL);
  const lead = ((oneWay + 30) * TICK_HZ) / 1000;
  const toRoom: { at: number; k: number; b: number }[] = [];
  const toNet: { at: number; f: Frame }[] = [];
  /** Every input sent, as sent. */
  const sent: { k: number; b: number }[] = [];
  /** The room's float at each tick, to compare the prediction with. */
  const history = new Map<number, { x: number; y: number }>();
  let now = 0;
  let nextRoom = 0;
  let frames = 0;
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
        const f = room.frame();
        if (!opts.drop?.(frames++)) toNet.push({ at: now + oneWay, f });
      }
      while (toNet.length && toNet[0].at <= now) net.frame(toNet.shift()!.f, 0);
      if (now % 10 === 0) {
        const present = (now * TICK_HZ) / 1000;
        net.advance(
          present,
          lead,
          () => script(net.myTick),
          (k, b) => {
            sent.push({ k, b });
            toRoom.push({ at: now + oneWay, k, b });
          },
        );
      }
      each?.();
    }
  };
  return {
    room,
    get net() {
      return net;
    },
    renew: () => (net = new NetRound(OVAL)),
    history,
    sent,
    run,
    deliver: (f: Frame) => net.frame(f, 0),
  };
}

/** The worst distance between the prediction made for each tick and where the room had the float then. */
function worstMiss(oneWay: number, script: (t: number) => number, drop?: (n: number) => boolean): number {
  const b = bench(oneWay, script, { drop });
  const pred = new Map<number, { x: number; y: number }>();
  b.run(9000, () => {
    const m = b.net.mine;
    if (m) pred.set(b.net.myTick, { x: m.cur.x, y: m.cur.y });
  });
  let worst = 0;
  let seen = 0;
  for (const [tick, p] of pred) {
    const r = b.history.get(tick);
    if (!r || tick < 200) continue;
    seen++;
    worst = Math.max(worst, Math.hypot(r.x - p.x, r.y - p.y));
  }
  expect(seen).toBeGreaterThan(300);
  return worst;
}

describe("prediction", () => {
  // Gas down the straight, a long turn into the wall, a brake slide, then gas again.
  const script = (t: number) =>
    t < 300
      ? GAS
      : t < 380
        ? packInput(0.5, true, false, false)
        : t < 430
          ? packInput(-1, false, true, false)
          : packInput(0.25, true, false, false);

  it("runs ahead of the room and agrees with it", () => {
    expect(worstMiss(60, script)).toBeLessThan(2);
  });

  it("agrees with the room when frames are lost on the way", () => {
    expect(worstMiss(90, script, (n) => n % 3 === 1 || n % 7 === 0)).toBeLessThan(2);
  });

  it("sends each input change once, stamped with the tick it took effect", () => {
    const b = bench(60, script);
    b.run(9000);
    const ks = b.sent.map((s) => s.k);
    // Never the same input twice running, and the ticks only go up.
    for (let i = 1; i < b.sent.length; i++) {
      expect(b.sent[i].b).not.toBe(b.sent[i - 1].b);
      expect(ks[i]).toBeGreaterThan(ks[i - 1]);
    }
    // Each change in the script went once, on the tick it changed (four changes from nothing).
    expect(b.sent.map((s) => s.b)).toEqual([GAS, script(300), script(380), script(430)]);
    expect(ks.slice(1)).toEqual([300, 380, 430]);
  });

  it("ignores a frame that comes late", () => {
    const b = bench(40, () => GAS);
    b.run(4000);
    const older: Frame = { ...b.room.frame() };
    b.run(500);
    const tick = b.net.view.tick;
    const x = b.net.mine!.cur.x;
    older.k = tick - 6;
    expect(restarted(b.net, older)).toBe(false);
    expect(b.deliver(older)).toBe(false);
    expect(b.net.view.tick).toBe(tick);
    expect(b.net.mine!.cur.x).toBe(x);
  });

  it("tells a recovered race (its ticks start again) from a late frame, and a new round takes it", () => {
    const b = bench(40, () => GAS);
    b.run(6000);
    // The room restarted: a new world, ticks from 0, the float stood back on the track.
    const fresh = new LocalRoom(OVAL, [{ slot: 0, cpu: null }], 11, 3);
    place(fresh.world, 0, 5000);
    const f = fresh.frame();
    expect(restarted(b.net, f)).toBe(true);
    expect(b.deliver(f)).toBe(false);
    b.renew();
    expect(b.deliver(f)).toBe(true);
    expect(b.net.view.tick).toBe(0);
    expect(Math.abs(alongDelta(OVAL, b.net.mine!.cur.along, 5000))).toBeLessThan(1);
  });

  it("blends a small correction in over about 150 ms", () => {
    const b = bench(40, () => GAS);
    b.run(4000);
    // The room's float is knocked sideways (a bump the browser couldn't know about).
    b.room.world.karts[0]!.y += 30;
    b.run(60);
    const tr = b.net.mine!;
    // At first it's drawn about where it was...
    expect(Math.abs(tr.offY)).toBeGreaterThan(5);
    // ...and 150 ms on, the correction has all but gone.
    b.run(150);
    expect(Math.abs(b.net.mine!.offY)).toBeLessThan(2);
  });

  it("takes a jump at once", () => {
    const b = bench(40, () => GAS);
    b.run(4000);
    const k = b.room.world.karts[0]!;
    k.x += 400;
    b.run(100);
    const tr = b.net.mine!;
    // Nothing left to blend but the frame's rounding.
    expect(Math.abs(tr.offX)).toBeLessThan(1);
    expect(Math.abs(tr.offY)).toBeLessThan(1);
    expect(Math.abs(tr.cur.x - b.room.world.karts[0]!.x)).toBeLessThan(SNAP_DIST);
  });

  it("doesn't move before go", () => {
    const b = bench(40, () => GAS);
    b.run(1500);
    const k = b.net.mine!.cur;
    const start = b.room.world.karts[0]!;
    expect(b.net.myTick).toBeLessThan(b.net.view.go);
    // Where the room stood it (frames round positions to 0.01).
    expect(k.x).toBeCloseTo(start.x, 1);
    expect(k.y).toBeCloseTo(start.y, 1);
    expect(speedOf(k)).toBe(0);
  });

  it("feels a bump with another float at once", () => {
    const b = bench(80, () => GAS, { others: true });
    b.run(4000);
    // Park the other float in front of ours; the room and the prediction both see it.
    const w = b.room.world;
    const me = w.karts[0]!;
    place(w, 1, me.along + 150, me.d);
    b.run(80);
    b.net.ownEvents = [];
    b.run(800);
    expect(b.net.ownEvents.some((e) => e[0] === EV_BUMP)).toBe(true);
  });

  it("takes no input once the float has finished", () => {
    const b = bench(40, () => GAS);
    b.run(5000);
    // The room says it finished.
    const k = b.room.world.karts[0]!;
    k.fin = 100;
    k.lap = 4;
    k.top = 4;
    b.run(300);
    const fast = speedOf(b.net.mine!.cur);
    b.run(1000);
    expect(b.net.mine!.cur.fin).toBeGreaterThan(0);
    expect(speedOf(b.net.mine!.cur)).toBeLessThan(fast);
  });

  it("rolls churns on between frames, and counts puddles and crates down", () => {
    const b = bench(40, () => 0);
    b.run(4000);
    const w = b.room.world;
    const p = pointAt(OVAL, 3000, 0);
    w.churns.push({ id: 99, owner: 5, along: 3000, d: 20, life: CHURN.life });
    w.spills.push({ id: 98, owner: 5, x: p.x, y: p.y + 2000, life: 600 });
    b.run(100);
    const c = b.net.churns.find((x) => x.id === 99)!;
    const s = b.net.spills.find((x) => x.id === 98)!;
    const along = c.along;
    const life = s.life;
    // Between two frames (10 ms is under one room tick), the churn rolls on and the puddle dries a little.
    b.net.advance(
      b.net.coastTick + 1,
      0,
      () => 0,
      () => {},
    );
    expect(alongDelta(OVAL, along, c.along)).toBeCloseTo(CHURN.speed / TICK_HZ, 5);
    expect(c.d).toBe(20);
    expect(s.life).toBe(life - 1);
    // Drawn about where the room has it.
    b.run(200);
    const shown = b.net.churns.find((x) => x.id === 99)!;
    const room = w.churns.find((x) => x.id === 99)!;
    expect(Math.abs(alongDelta(OVAL, room.along, shown.along))).toBeLessThan(CHURN.speed / 10);
  });
});
