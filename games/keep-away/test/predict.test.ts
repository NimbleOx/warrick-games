import { mulberry32 } from "@warrick/kit/shared/rng";
import { describe, expect, it } from "vitest";
import { NetRound, ServerClock, fromView, toView, turnsFor } from "../src/client/predict";
import { ARENA, PADDLE_SPEED, QUARTER, TICK_MS } from "../src/shared/constants";
import { packWorld, type RoundSetup } from "../src/shared/protocol";
import { World, addDueBalls, cornerX, cornerY, startWorld } from "../src/shared/sim";

const SETUP: RoundSetup = { seats: ["a", "b", "c", "d"] };

/**
 * A room and one browser, `lag` ms apart each way. The room ticks every TICK_MS; the browser draws
 * every 16 ms. `control` is asked what the player wants before each drawn frame.
 */
function session(lag: number, me = "d") {
  const rng = mulberry32(42);
  const server = new World(startWorld([true, true, true, true]));
  const seat = SETUP.seats.indexOf(me);
  /** What happened in the room, and what the browser reported, as "tick:kind:ball". */
  const happened: string[] = [];
  const events: string[] = [];
  const round = new NetRound(SETUP, packWorld(server.snapshot()), me, {
    event: (ev, world) => events.push(`${world.tick}:${ev.k}:${ev.b}`),
  });
  /** Messages on the wire, with when they land. */
  const toClient: { at: number; f: ReturnType<typeof packWorld> }[] = [];
  const toServer: { at: number; tgt: number; hold: boolean }[] = [];
  let sent = { tgt: QUARTER / 2, hold: false };
  let now = 0;
  let nextTick = TICK_MS;
  return {
    server,
    round,
    events,
    happened,
    seat,
    get now() {
      return now;
    },
    /** Run for `ms`, drawing as a browser would. Returns each state drawn. */
    run(ms: number, control: (now: number) => { tgt: number; hold: boolean } = () => sent) {
      const drawn = [];
      const end = now + ms;
      while (now < end) {
        now += 16;
        while (nextTick <= now) {
          while (toServer.length && toServer[0].at <= nextTick) {
            const m = toServer.shift()!;
            if (seat >= 0) server.setInput(seat, m.tgt, m.hold);
          }
          addDueBalls(server, rng, 3);
          for (const ev of server.step()) happened.push(`${server.tick}:${ev.k}:${ev.b}`);
          toClient.push({ at: nextTick + lag, f: packWorld(server.snapshot()) });
          nextTick += TICK_MS;
        }
        while (toClient.length && toClient[0].at <= now) round.frame(toClient.shift()!.f, now);
        const want = control(now);
        if (want.tgt !== sent.tgt || want.hold !== sent.hold) {
          sent = want;
          round.setInput(want.tgt, want.hold);
          toServer.push({ at: now + lag, ...want });
        }
        drawn.push(round.view(now, true, lag * 2));
      }
      return drawn;
    },
  };
}

describe("the view", () => {
  it("puts your own corner at the bottom left, whichever it is", () => {
    for (let seat = 0; seat < 4; seat++) {
      const corner = toView(turnsFor(seat), cornerX(seat, 0), cornerY(seat, 0));
      expect(corner).toEqual({ x: 0, y: ARENA });
    }
    // Someone watching sees the arena as it is.
    expect(toView(turnsFor(-1), 120, 340)).toEqual({ x: 120, y: 340 });
  });

  it("turns a point on the screen back into the arena's", () => {
    for (let turns = 0; turns < 4; turns++) {
      const v = toView(turns, 123, 877);
      expect(fromView(turns, v.x, v.y)).toEqual({ x: 123, y: 877 });
    }
  });
});

describe("the server's clock", () => {
  it("goes by the frame that arrived soonest, not the ones held up", () => {
    const clock = new ServerClock();
    expect(clock.ready).toBe(false);
    clock.observe(10, 10 * TICK_MS + 80);
    clock.observe(11, 11 * TICK_MS + 50);
    clock.observe(12, 12 * TICK_MS + 120);
    expect(clock.ready).toBe(true);
    expect(clock.tick(13 * TICK_MS + 50)).toBeCloseTo(13);
  });
});

describe("a round as the browser sees it", () => {
  it("draws the newest frame as it stands until the round is being played", () => {
    const s = session(40);
    const state = s.round.view(0, false, 80);
    expect(state.tick).toBe(0);
    expect(state.seats).toEqual(s.round.base.seats);
  });

  it("draws ahead of the frames arriving, by about the round trip", () => {
    for (const lag of [10, 40, 90]) {
      const s = session(lag);
      const drawn = s.run(2000);
      const last = drawn.at(-1)!;
      // The drawn moment is the one an input sent now would land in.
      const ahead = last.tick - s.round.base.tick;
      expect(ahead).toBeGreaterThanOrEqual(Math.floor((lag * 2) / TICK_MS) - 1);
      expect(ahead).toBeLessThanOrEqual(8);
    }
  });

  it("agrees with the room about a ball nobody is steering", () => {
    const s = session(50);
    s.run(1500);
    // What it drew for a tick matches what the room has when it gets there.
    const drawn = s.round.view(s.now, true, 100);
    const target = drawn.tick;
    while (s.server.tick < target) {
      addDueBalls(s.server, mulberry32(1), 0);
      s.server.step();
    }
    for (const b of drawn.balls) {
      const real = s.server.balls.find((o) => o.id === b.id)!;
      expect(Math.hypot(b.x - real.x, b.y - real.y)).toBeLessThan(40);
    }
  });

  it("moves your own paddle at once, and the room's copy follows without pulling it back", () => {
    const s = session(60);
    s.run(1000);
    const before = s.round.view(s.now, true, 120).seats[s.seat].a;
    expect(before).toBe(QUARTER / 2);
    const drawn = s.run(700, () => ({ tgt: 800, hold: false }));
    const angles = drawn.map((d) => d.seats[s.seat].a);
    // Moving within two drawn frames, long before the room has heard.
    expect(angles[2]).toBeGreaterThan(before);
    // Never backwards, never faster than a paddle goes.
    for (let i = 1; i < angles.length; i++) {
      expect(angles[i]).toBeGreaterThanOrEqual(angles[i - 1] - 0.001);
      expect(angles[i] - angles[i - 1]).toBeLessThanOrEqual(PADDLE_SPEED * 1.2);
    }
    expect(angles.at(-1)).toBe(790);
    expect(s.server.seats[s.seat].a).toBe(790);
    expect(s.round.angleAt(s.now)).toBe(790);
  });

  it("reports each bounce once, when the drawn moment reaches it", () => {
    const s = session(40);
    s.run(20_000);
    // Nobody is steering, so what it steps through ahead of the room is what the room then does.
    const upTo = s.round.base.tick;
    const tickOf = (e: string) => Number(e.split(":")[0]);
    const seen = s.events.filter((e) => tickOf(e) <= upTo);
    expect(seen.length).toBeGreaterThan(3);
    expect(seen).toEqual(s.happened.filter((e) => tickOf(e) <= upTo));
  });

  it("only watches, for someone without a keep", () => {
    const s = session(40, "nobody");
    expect(s.round.me).toBe(-1);
    expect(s.round.myAlive).toBe(false);
    const drawn = s.run(500);
    expect(drawn.at(-1)!.tick).toBeGreaterThan(5);
  });

  it("ignores a frame older than the one it has", () => {
    const s = session(40);
    s.run(500);
    const tick = s.round.base.tick;
    const old = new World(startWorld([true, true, true, true]));
    s.round.frame(packWorld(old.snapshot()), s.now);
    expect(s.round.base.tick).toBe(tick);
  });
});
