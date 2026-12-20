import { describe, expect, it } from "vitest";
import { LocalRoom } from "../src/client/loopback";
import { NetRound, SNAP_DIST, restarted } from "../src/client/predict";
import { ROOM_TICK_MS, STEPS_PER_ROOM_TICK, TICK_HZ } from "../src/shared/constants";
import type { Course } from "../src/shared/courses";
import type { Frame } from "../src/shared/protocol";
import { EV_BUMP, EV_TAKEOFF, IN_HOP, PUSH, TAKEOFF_HOP, packInput, speedOf } from "../src/shared/sim";
import { KICKED, STRAIGHT, place } from "./helpers";

const TUCK = packInput(0, true, false, false);
const HOP = TUCK | IN_HOP;

/**
 * A room and a browser on a simulated clock: the room steps every 50 ms and sends a frame, each
 * way takes `oneWay` ms (`drop` loses some frames on the way), and the browser advances every
 * 10 ms, `lead` ticks ahead. Nobody else rides by themselves (no CPUs: their riding isn't what's
 * tested); `others` adds a sled in slot 1 that holds `otherBits`.
 */
function bench(
  oneWay: number,
  script: (tick: number) => number,
  opts: {
    others?: boolean;
    otherBits?: number;
    drop?: (n: number) => boolean;
    course?: Course;
    at?: number;
  } = {},
) {
  const course = opts.course ?? STRAIGHT;
  const seats: { slot: number; cpu: null }[] = [{ slot: 0, cpu: null }];
  if (opts.others) seats.push({ slot: 1, cpu: null });
  const room = new LocalRoom(course, seats, 7);
  place(room.world, 0, opts.at ?? 2000, -30);
  if (opts.others) {
    place(room.world, 1, (opts.at ?? 2000) - 300, 50);
    room.input(1, 0, opts.otherBits ?? 0);
  }
  let net = new NetRound(course);
  const lead = ((oneWay + 30) * TICK_HZ) / 1000;
  const toRoom: { at: number; k: number; b: number }[] = [];
  const toNet: { at: number; f: Frame }[] = [];
  /** Every input sent, as sent. */
  const sent: { k: number; b: number }[] = [];
  /** The room's sleds at each tick, to compare the prediction with. */
  const history = new Map<number, { x: number; y: number; z: number }>();
  const otherHistory = new Map<number, { x: number; y: number; z: number }>();
  /** The ticks the room's sled 0 hopped on (the tick the step started from). */
  const hops: number[] = [];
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
          const t = room.world.tick;
          const had = room.world.events.length;
          room.step();
          for (const e of room.world.events.slice(had))
            if (e[0] === EV_TAKEOFF && e[1] === 0 && e[2] === TAKEOFF_HOP) hops.push(t);
          const s = room.world.sleds[0]!;
          history.set(room.world.tick, { x: s.x, y: s.y, z: s.z });
          const o = room.world.sleds[1];
          if (o) otherHistory.set(room.world.tick, { x: o.x, y: o.y, z: o.z });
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
    renew: () => (net = new NetRound(course)),
    history,
    otherHistory,
    hops,
    sent,
    run,
    deliver: (f: Frame) => net.frame(f, 0),
  };
}

/** The worst distance (in 3D) between the prediction made for each tick and where the room had the sled then. */
function worstMiss(
  oneWay: number,
  script: (t: number) => number,
  drop?: (n: number) => boolean,
  ms = 11000,
): { worst: number; hops: number[]; predHops: number[] } {
  const b = bench(oneWay, script, { drop });
  const pred = new Map<number, { x: number; y: number; z: number }>();
  const predHops: number[] = [];
  b.run(ms, () => {
    const m = b.net.mine;
    if (m) pred.set(b.net.myTick, { x: m.cur.x, y: m.cur.y, z: m.cur.z });
    for (const e of b.net.ownEvents) if (e[0] === EV_TAKEOFF && e[2] === TAKEOFF_HOP) predHops.push(e[1]);
    b.net.ownEvents.length = 0;
  });
  let worst = 0;
  let seen = 0;
  for (const [tick, p] of pred) {
    const r = b.history.get(tick);
    if (!r || tick < 200) continue;
    seen++;
    worst = Math.max(worst, Math.hypot(r.x - p.x, r.y - p.y, r.z - p.z));
  }
  expect(seen).toBeGreaterThan(300);
  return { worst, hops: b.hops, predHops };
}

describe("prediction", () => {
  // Tuck down the run, a turn, hops (a press each: held over several ticks, then let go), a brake slide
  // into a hop that lands sideways (a wipeout), then a hop once it is over.
  const script = (t: number) =>
    t < 300
      ? TUCK
      : t < 340
        ? packInput(0.5, true, false, false)
        : t < 352
          ? HOP
          : t < 400
            ? packInput(-0.25, false, false, false)
            : t < 450
              ? packInput(-1, false, true, false)
              : t < 460
                ? HOP | packInput(0.25, true, false, false)
                : t < 570
                  ? packInput(0.25, true, false, false)
                  : t < 574
                    ? HOP
                    : TUCK;

  it("runs ahead of the room and agrees with it, in the air too", () => {
    const { worst, hops } = worstMiss(60, script);
    expect(hops.length).toBe(3);
    expect(worst).toBeLessThan(2);
  });

  it("agrees with the room when frames are lost on the way", () => {
    expect(worstMiss(90, script, (n) => n % 3 === 1 || n % 7 === 0).worst).toBeLessThan(2);
  });

  it("hops on the press, as the room does, and never again while it's held", () => {
    // Hop held from tick 300 for two seconds: one hop.
    const held = (t: number) => (t >= 300 && t < 420 ? HOP : TUCK);
    const b = bench(60, held);
    const mine: number[] = [];
    b.run(9000, () => {
      for (const e of b.net.ownEvents) if (e[0] === EV_TAKEOFF) mine.push(b.net.myTick);
      b.net.ownEvents.length = 0;
    });
    expect(b.hops).toEqual([300]);
    expect(mine.length).toBe(1);
  });

  it("doesn't hop at GO on a hop held through the countdown", () => {
    const b = bench(40, () => HOP);
    b.run(5000);
    expect(b.hops).toEqual([]);
    expect(b.net.mine!.cur.z).toBe(0);
  });

  it("sends each input change once, stamped with the tick it took effect", () => {
    const b = bench(60, script);
    b.run(11000);
    const ks = b.sent.map((s) => s.k);
    for (let i = 1; i < b.sent.length; i++) {
      expect(b.sent[i].b).not.toBe(b.sent[i - 1].b);
      expect(ks[i]).toBeGreaterThan(ks[i - 1]);
    }
    const changes = [300, 340, 352, 400, 450, 460, 570, 574];
    expect(b.sent.map((s) => s.b)).toEqual([TUCK, ...changes.map(script)]);
    expect(ks.slice(1)).toEqual(changes);
  });

  it("ignores a frame that comes late", () => {
    const b = bench(40, () => TUCK);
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
    const b = bench(40, () => TUCK);
    b.run(6000);
    const fresh = new LocalRoom(STRAIGHT, [{ slot: 0, cpu: null }], 11);
    place(fresh.world, 0, 5000);
    const f = fresh.frame();
    expect(restarted(b.net, f)).toBe(true);
    expect(b.deliver(f)).toBe(false);
    b.renew();
    expect(b.deliver(f)).toBe(true);
    expect(b.net.view.tick).toBe(0);
    expect(Math.abs(b.net.mine!.cur.along - 5000)).toBeLessThan(1);
  });

  it("blends a small correction in over about 150 ms", () => {
    const b = bench(40, () => TUCK);
    b.run(4000);
    // The room's sled is knocked sideways (a bump the browser couldn't know about).
    b.room.world.sleds[0]!.y += 30;
    b.run(60);
    const tr = b.net.mine!;
    expect(Math.hypot(tr.offX, tr.offY)).toBeGreaterThan(5);
    b.run(150);
    expect(Math.hypot(b.net.mine!.offX, b.net.mine!.offY)).toBeLessThan(2);
  });

  it("takes a jump at once", () => {
    const b = bench(40, () => TUCK);
    b.run(4000);
    const s = b.room.world.sleds[0]!;
    s.y += 400;
    s.x += 0;
    b.run(100);
    const tr = b.net.mine!;
    expect(Math.abs(tr.offX)).toBeLessThan(1);
    expect(Math.abs(tr.offY)).toBeLessThan(1);
    expect(Math.hypot(tr.cur.x - b.room.world.sleds[0]!.x, tr.cur.y - b.room.world.sleds[0]!.y)).toBeLessThan(SNAP_DIST);
  });

  it("doesn't move before go, and gets the push-off at GO", () => {
    const b = bench(40, () => 0);
    b.run(1500);
    const s = b.net.mine!.cur;
    const start = b.room.world.sleds[0]!;
    expect(b.net.myTick).toBeLessThan(b.net.view.go);
    expect(s.x).toBeCloseTo(start.x, 1);
    expect(s.y).toBeCloseTo(start.y, 1);
    expect(speedOf(s)).toBe(0);
    // Just past GO: moving off at the push-off's speed, near enough.
    b.run(1560);
    expect(b.net.myTick).toBeGreaterThan(b.net.view.go);
    expect(speedOf(b.net.mine!.cur)).toBeGreaterThan(PUSH.speed * 0.8);
  });

  it("feels a bump with another sled at once", () => {
    const b = bench(80, () => TUCK, { others: true });
    b.run(4000);
    const w = b.room.world;
    const me = w.sleds[0]!;
    // Park the other sled just in front of ours; the room and the prediction both see it.
    place(w, 1, me.along + 150, me.d);
    b.run(80);
    b.net.ownEvents = [];
    b.run(800);
    expect(b.net.ownEvents.some((e) => e[0] === EV_BUMP)).toBe(true);
  });

  it("coasts another sled over a kicker and through the air as the room has it", () => {
    // The other sled rides untucked down the centre line, over the kicker at 5000.
    const b = bench(60, () => packInput(-1, false, false, false), {
      others: true,
      otherBits: TUCK,
      course: KICKED,
      at: 1500,
    });
    let flew = 0;
    let worst = 0;
    b.run(12000, () => {
      const o = b.net.others[1];
      if (!o) return;
      const r = b.otherHistory.get(b.net.coastTick);
      if (!r) return;
      if (o.cur.z > 5) flew++;
      worst = Math.max(worst, Math.hypot(r.x - o.cur.x, r.y - o.cur.y, r.z - o.cur.z));
    });
    expect(flew).toBeGreaterThan(20);
    expect(worst).toBeLessThan(2);
  });

  it("takes no input once the sled has finished", () => {
    const b = bench(40, () => TUCK);
    b.run(5000);
    b.room.world.sleds[0]!.fin = 100;
    b.run(300);
    const fast = speedOf(b.net.mine!.cur);
    b.run(1000);
    expect(b.net.mine!.cur.fin).toBeGreaterThan(0);
    expect(speedOf(b.net.mine!.cur)).toBeLessThan(fast);
  });
});
