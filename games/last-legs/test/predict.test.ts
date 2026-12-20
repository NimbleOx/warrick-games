import { describe, expect, test } from "vitest";
import { LocalRoom } from "../src/client/loopback";
import { NetRound, SNAP_DIST } from "../src/client/predict";
import { COUNTDOWN_TICKS, STEPS_PER_ROOM_TICK } from "../src/shared/constants";
import type { Course } from "../src/shared/course";
import type { Frame } from "../src/shared/protocol";
import { EV_JUMP, IN_DIVE, IN_JUMP, IN_RIGHT, OUT, UP, type World } from "../src/shared/sim";
import { layout } from "./helpers";

const FLAT = layout((b) => b.flat(4000));
const PIT = layout((b) => {
  b.flat(200);
  b.pit(500);
  b.flat(600);
});

/**
 * A room and a browser `lag` ticks apart each way. The room steps three ticks and sends a frame,
 * as the real one does; the browser runs `lead` ticks ahead of the room's present.
 */
class Bench {
  readonly room: LocalRoom;
  readonly net: NetRound;
  /** The room's present, in ticks. */
  now = 0;
  private toRoom: { at: number; k: number; b: number }[] = [];
  private toPage: { at: number; f: Frame }[] = [];
  sent: [number, number][] = [];

  constructor(
    course: Course,
    readonly lag: number,
    readonly lead: number,
    cpus = 0,
    idle = 0,
  ) {
    const seats = [{ slot: 0, cpu: null as null | "hard" }];
    for (let i = 1; i <= cpus; i++) seats.push({ slot: i, cpu: "hard" });
    // Seats nobody is driving: runners who stand where they are.
    for (let i = 1; i <= idle; i++) seats.push({ slot: cpus + i, cpu: null });
    this.room = new LocalRoom(course, seats, 5, 1, 3);
    this.net = new NetRound(course, 3);
    this.net.frame(this.room.frame(), 0);
  }

  get world(): World {
    return this.room.world;
  }

  /** One tick of time, with `bits` held at the controls. */
  tick(bits: number): void {
    this.now++;
    while (this.toRoom.length && this.toRoom[0].at <= this.now) {
      const m = this.toRoom.shift()!;
      this.room.input(0, m.k, m.b);
    }
    this.room.step();
    if (this.now % STEPS_PER_ROOM_TICK === 0) this.toPage.push({ at: this.now + this.lag, f: this.room.frame() });
    while (this.toPage.length && this.toPage[0].at <= this.now) this.net.frame(this.toPage.shift()!.f, 0);
    this.net.advance(
      this.now,
      this.lead,
      () => bits,
      (k, b) => {
        this.sent.push([k, b]);
        this.toRoom.push({ at: this.now + this.lag, k, b });
      },
    );
  }

  run(n: number, bits: number): void {
    for (let i = 0; i < n; i++) this.tick(bits);
  }
}

describe("your own runner", () => {
  test("with no lag, it's where the room has it", () => {
    const b = new Bench(FLAT, 0, 1);
    b.run(COUNTDOWN_TICKS, 0);
    for (let i = 0; i < 240; i++) {
      b.tick(IN_RIGHT | (i % 60 < 14 ? IN_JUMP : 0));
      // The browser is a tick ahead: compare after the room catches up.
    }
    b.run(40, 0);
    const mine = b.net.mine!;
    const room = b.world.runners[0]!;
    expect(Math.abs(mine.x - room.x)).toBeLessThan(1);
    expect(Math.abs(mine.y - room.y)).toBeLessThan(1);
    expect(mine.x).toBeGreaterThan(FLAT.startX + 800);
  });

  test("it answers the controls at once, however far the room is", () => {
    const b = new Bench(FLAT, 9, 12);
    b.run(COUNTDOWN_TICKS + 5, 0);
    const x0 = b.net.mine!.x;
    b.run(6, IN_RIGHT);
    // Six ticks of running here; the room hasn't even heard yet.
    expect(b.net.mine!.x).toBeGreaterThan(x0 + 8);
    expect(b.world.runners[0]!.x).toBe(x0);
  });

  test("across lag, the room ends up where the browser said, and what's drawn never lurches", () => {
    const b = new Bench(FLAT, 6, 9);
    b.run(COUNTDOWN_TICKS, 0);
    const pose = { x: 0, y: 0, a: 0 };
    let last = b.net.pose(0, b.now + b.lead, pose)!.x;
    let worst = 0;
    for (let i = 0; i < 300; i++) {
      const bits = (i % 120 < 90 ? IN_RIGHT : 0) | (i % 45 < 10 ? IN_JUMP : 0);
      b.tick(bits);
      const x = b.net.pose(0, b.now + b.lead, pose)!.x;
      worst = Math.max(worst, Math.abs(x - last));
      last = x;
    }
    // Running speed is 4.5 units a tick: nothing drawn moves much faster than that.
    expect(worst).toBeLessThan(8);
    b.run(60, 0);
    expect(Math.abs(b.net.mine!.x - b.world.runners[0]!.x)).toBeLessThan(1.5);
    expect(b.net.mine!.mode).toBe(UP);
  });

  test("inputs go out only when they change, stamped with the tick they took effect", () => {
    const b = new Bench(FLAT, 3, 6);
    b.run(COUNTDOWN_TICKS, 0);
    b.sent.length = 0;
    b.run(20, IN_RIGHT);
    b.run(5, IN_RIGHT | IN_JUMP);
    b.run(20, IN_RIGHT);
    expect(b.sent.map((s) => s[1])).toEqual([IN_RIGHT, IN_RIGHT | IN_JUMP, IN_RIGHT]);
    expect(b.sent[1][0] - b.sent[0][0]).toBe(20);
    expect(b.sent[2][0] - b.sent[1][0]).toBe(5);
    // After a reconnect the next one goes out whatever it is.
    b.net.resend();
    b.run(2, IN_RIGHT);
    expect(b.sent).toHaveLength(4);
  });

  test("your own jump is heard here at once, and only once", () => {
    const b = new Bench(FLAT, 6, 9);
    b.run(COUNTDOWN_TICKS + 3, 0);
    b.net.ownEvents.length = 0;
    b.run(4, IN_JUMP);
    expect(b.net.ownEvents.filter((e) => e[0] === EV_JUMP && e[1] === 0)).toHaveLength(1);
    // Replays after the frames that follow don't play it again.
    b.run(40, 0);
    expect(b.net.ownEvents.filter((e) => e[0] === EV_JUMP)).toHaveLength(1);
  });

  test("a press that comes and goes between two of the room's steps still counts", () => {
    const b = new Bench(FLAT, 2, 4);
    b.run(COUNTDOWN_TICKS + 3, 0);
    // The room hears both changes on the same tick, late.
    b.room.input(0, b.world.tick - 2, IN_DIVE);
    b.room.input(0, b.world.tick - 1, 0);
    b.room.step();
    expect(b.world.runners[0]!.mode).not.toBe(UP);
  });
});

describe("corrections", () => {
  test("falling and being put back is taken at once, not slid across the course", () => {
    const b = new Bench(PIT, 5, 8);
    b.run(COUNTDOWN_TICKS, 0);
    const pose = { x: 0, y: 0, a: 0 };
    let out = false;
    let back = false;
    for (let i = 0; i < 600 && !back; i++) {
      b.tick(IN_RIGHT);
      const r = b.net.mine!;
      if (r.mode === OUT) out = true;
      else if (out) {
        back = true;
        // Drawn where it was put back, within a step or two.
        b.net.pose(0, b.now + b.lead, pose);
        expect(Math.abs(pose.x - r.x)).toBeLessThan(12);
        expect(Math.abs(pose.x - PIT.checkpoints[1].x)).toBeLessThan(60);
      }
    }
    expect(back).toBe(true);
  });

  test("a rival who turns up somewhere the browser didn't expect is eased into place", () => {
    const b = new Bench(FLAT, 5, 8, 0, 1);
    b.run(COUNTDOWN_TICKS + 30, IN_RIGHT);
    const pose = { x: 0, y: 0, a: 0 };
    // The room's runner 1 is moved, as a shove the browser didn't see would move it.
    const rival = b.world.runners[1]!;
    const from = rival.x;
    rival.x += 60;
    let last = b.net.pose(1, b.now + b.lead, pose)!.x;
    expect(last).toBeCloseTo(from, 3);
    let worst = 0;
    for (let i = 0; i < 40; i++) {
      b.tick(IN_RIGHT);
      const x = b.net.pose(1, b.now + b.lead, pose)!.x;
      worst = Math.max(worst, Math.abs(x - last));
      last = x;
    }
    // 60 units over the blend, not in one step.
    expect(worst).toBeLessThan(20);
    expect(last).toBeCloseTo(rival.x, 0);
  });

  test("one who turns up a long way off is put there at once", () => {
    const b = new Bench(FLAT, 5, 8, 0, 1);
    b.run(COUNTDOWN_TICKS + 30, IN_RIGHT);
    const pose = { x: 0, y: 0, a: 0 };
    const rival = b.world.runners[1]!;
    rival.x += SNAP_DIST * 3;
    let last = b.net.pose(1, b.now + b.lead, pose)!.x;
    let steps = 0;
    for (let i = 0; i < 40; i++) {
      // Standing still, so nobody runs into the rival and moves it again.
      b.tick(0);
      const x = b.net.pose(1, b.now + b.lead, pose)!.x;
      if (Math.abs(x - last) > 0.5) steps++;
      last = x;
    }
    expect(steps).toBe(1);
    expect(last).toBeCloseTo(rival.x, 0);
  });
});

describe("frames", () => {
  test("a frame of another run, or an older one, changes nothing", () => {
    const b = new Bench(FLAT, 0, 1);
    b.run(COUNTDOWN_TICKS + 20, IN_RIGHT);
    const tick = b.net.world.tick;
    const f = b.room.frame();
    expect(b.net.frame({ ...f, run: 99 }, 0)).toBe(false);
    expect(b.net.frame({ ...f, k: f.k - 30 }, 0)).toBe(false);
    expect(b.net.world.tick).toBe(tick);
    expect(b.net.frame(f, 0)).toBe(true);
  });

  test("the room's word on the round is kept as it came", () => {
    const b = new Bench(FLAT, 4, 6, 2);
    b.run(COUNTDOWN_TICKS + 10, IN_RIGHT);
    expect(b.net.info.go).toBe(COUNTDOWN_TICKS);
    expect(b.net.info.quota).toBe(1);
    expect(b.net.info.end).toBe(-1);
    expect(b.net.auth[1]!.slot).toBe(1);
    expect(b.net.auth[5]).toBeNull();
    // Watching: no runner of your own, and the world still runs.
    const w = new NetRound(FLAT, 3);
    w.frame(b.room.frame(), -1);
    expect(w.mine).toBeNull();
    const t = w.world.tick;
    w.advance(
      t + 5,
      3,
      () => IN_RIGHT,
      () => {
        throw new Error("a watcher sends nothing");
      },
    );
    expect(w.world.tick).toBe(t + 8);
  });
});
