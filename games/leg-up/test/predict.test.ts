import { describe, expect, it } from "vitest";
import { LoopbackRoom } from "../src/client/loopback";
import { MAX_AHEAD, MAX_STEPS, NetLevel, type InMsg } from "../src/client/predict";
import { IN_GRAB, IN_JUMP, IN_LEFT, IN_RIGHT, INTRO_TICKS } from "../src/shared/constants";
import { buildLevel } from "../src/shared/level";
import { TEST_LEVEL } from "../src/shared/levels/test-level";
import type { Frame } from "../src/shared/protocol";
import { EV_DONE, EV_JUMP, EV_PLATE } from "../src/shared/sim";
import type { Count, SimEvent, World } from "../src/shared/types";
import { FLOOR_Y, face, floor, grab, gym, idle, jump, play, runTo, seq, until, type Prog } from "./gym";

// Only what holds whatever the physics: the test level is finished by everyone holding right, and
// the same inputs give the same world.

interface ScreenSpec {
  slots: number[];
  /** The input for a slot, on the screen's tick. */
  script?: (tick: number, slot: number) => number;
  /** The round trip the screen believes (default: the real one). */
  rtt?: number;
  /** Lose this message on the way to the room. */
  drop?: (m: InMsg) => boolean;
}

interface Screen extends Required<Omit<ScreenSpec, "rtt" | "drop">> {
  net: NetLevel;
  rtt: number;
  drop: ((m: InMsg) => boolean) | null;
  /** Every event the screen was told to play. */
  played: SimEvent[];
  sent: InMsg[];
  /** Where it predicted its own characters, by tick: [x, y] per slot of its own. */
  predicted: Map<number, number[][]>;
  /** The biggest move of a drawn character between two draws 16 ms apart. */
  worstDrawStep: number;
  /** The biggest correction a frame made to a character (what would have been a jump on screen). */
  worstJump: number;
}

/**
 * A room and its screens on a simulated clock: the room steps every 50 ms, each way takes
 * `oneWay` ms (plus up to `jitter`), each screen's timer fires every 8 ms and it draws every 16.
 */
function bench(count: Count, oneWay: number, specs: ScreenSpec[], jitter = 0) {
  const level = buildLevel(TEST_LEVEL, count);
  const room = new LoopbackRoom(level, 0, { delayMs: oneWay, jitterMs: jitter, seed: 3 });
  const truth = new Map<number, number[][]>();
  room.onStep = (w) =>
    truth.set(
      w.tick,
      w.chars.map((c) => [c.x, c.y]),
    );
  const snap = room.snapshot();
  const screens: Screen[] = specs.map((s) => ({
    slots: s.slots,
    script: s.script ?? (() => IN_RIGHT),
    rtt: s.rtt ?? 2 * oneWay + jitter,
    drop: s.drop ?? null,
    net: new NetLevel(snap, s.slots, { level }),
    played: [],
    sent: [],
    predicted: new Map(),
    worstDrawStep: 0,
    worstJump: 0,
  }));
  const lastDrawn = screens.map(() => null as number[] | null);
  let now = 0;
  let paused = false;

  const timer = (sc: Screen) => {
    const net = sc.net;
    const target = net.targetTick(now, room.startAt, sc.rtt);
    const before = net.at;
    sc.played.push(...net.advance(target, (slot) => sc.script(net.at, slot)));
    if (net.at !== before && net.world.done === null)
      sc.predicted.set(
        net.world.tick,
        sc.slots.map((s) => [net.world.chars[s].x, net.world.chars[s].y]),
      );
    for (const m of net.take()) {
      sc.sent.push(m);
      if (!sc.drop?.(m)) room.send(m, sc.slots, now);
    }
    return target;
  };

  const run = (ms: number, until?: () => boolean) => {
    const end = now + ms;
    for (; now < end && !until?.(); now += 2) {
      room.update(now);
      for (const f of room.receive(now)) {
        screens.forEach((sc) => {
          const w = sc.net.world;
          const was = w.chars.map((c) => [c.x, c.y]);
          sc.played.push(...sc.net.frame(f));
          w.chars.forEach((c, i) => (sc.worstJump = Math.max(sc.worstJump, Math.hypot(c.x - was[i][0], c.y - was[i][1]))));
        });
      }
      if (paused) continue;
      if (now % 8 === 0) screens.forEach(timer);
      if (now % 16 === 0) {
        screens.forEach((sc, i) => {
          const at = sc.net.targetTick(now, room.startAt, sc.rtt);
          const d = sc.net.scene(at);
          const xy = d.chars.flatMap((c) => [c.x, c.y]);
          const last = lastDrawn[i];
          // A respawn is taken at once, on purpose; nothing here dies.
          if (last && now > 300)
            for (let j = 0; j < xy.length; j += 2)
              sc.worstDrawStep = Math.max(sc.worstDrawStep, Math.hypot(xy[j] - last[j], xy[j + 1] - last[j + 1]));
          lastDrawn[i] = xy;
        });
      }
    }
  };

  return {
    room,
    screens,
    truth,
    run,
    now: () => now,
    pause: (p: boolean) => (paused = p),
    /** The worst gap between where a screen put its own characters and where the room had them, at the same tick. */
    worstPrediction(sc: Screen, from = 0) {
      let worst = 0;
      for (const [tick, xy] of sc.predicted) {
        const t = truth.get(tick);
        if (!t || tick < from) continue;
        sc.slots.forEach((s, i) => (worst = Math.max(worst, Math.hypot(t[s][0] - xy[i][0], t[s][1] - xy[i][1]))));
      }
      return worst;
    },
  };
}

/** The most a character moved in one tick, in the room. */
function fastest(truth: Map<number, number[][]>, slot: number): number {
  let most = 0;
  for (const [k, now] of truth) {
    const was = truth.get(k - 1);
    if (was) most = Math.max(most, Math.hypot(now[slot][0] - was[slot][0], now[slot][1] - was[slot][1]));
  }
  return most;
}

const kinds = (events: SimEvent[], kind: number, slot?: number) =>
  events.filter((e) => e[0] === kind && (slot === undefined || e[1] === slot)).length;

describe("NetLevel", () => {
  for (const lag of [0, 80, 250]) {
    it(`with ${lag} ms each way, holding right finishes on the screen and in the room`, () => {
      const b = bench(2, lag, [{ slots: [0] }, { slots: [1] }], lag ? 20 : 0);
      b.run(20_000, () => b.screens.every((s) => s.net.finished));
      expect(b.room.world.done).not.toBeNull();
      for (const sc of b.screens) {
        expect(sc.net.finished).toBe(true);
        expect(sc.net.world.done).toBe(b.room.world.done);
        // Each screen's own character was where the room later had it.
        expect(b.worstPrediction(sc)).toBeLessThan(4);
        expect(kinds(sc.played, EV_DONE)).toBe(1);
      }
      // On time, every input reached the room before its tick.
      expect(b.room.late).toBe(0);
    });
  }

  it("runs ahead of the room by half the round trip and a margin, eased", () => {
    const b = bench(2, 80, [{ slots: [0] }, { slots: [1] }], 20);
    b.run(1000);
    const net = b.screens[0].net;
    const room = ((b.now() - b.room.startAt) * 60) / 1000;
    expect(net.at - room).toBeGreaterThan(4);
    expect(net.at - room).toBeLessThan(10);
    // A ping that jumps doesn't move the lead at once.
    const lead = net.lead;
    net.targetTick(b.now() + 8, b.room.startAt, 600);
    expect(Math.abs(net.lead - lead)).toBeLessThan(0.1);
    // A watcher has none.
    const w = new NetLevel(b.room.snapshot(), [], { level: b.room.world.level });
    expect(w.targetTick(1000, 0, 200)).toBe(60);
  });

  it("input changes reach the room in time, and the room agrees with the prediction", () => {
    // Run, stop, run, with jumps.
    const script = (t: number) => (t % 70 < 45 ? IN_RIGHT : 0) | (t % 50 < 6 ? IN_JUMP : 0);
    const b = bench(2, 80, [{ slots: [0], script }, { slots: [1] }], 15);
    b.run(5000);
    expect(b.screens[0].sent.length).toBeGreaterThan(20);
    expect(b.room.late).toBe(0);
    expect(b.worstPrediction(b.screens[0])).toBeLessThan(4);
  });

  it("an input that arrives late is corrected without a jump on screen", () => {
    // The screen thinks the line is quick: its inputs reach the room after their ticks.
    const script = (t: number) => (t % 60 < 40 ? IN_RIGHT : 0);
    const b = bench(2, 120, [
      { slots: [0], script, rtt: 0 },
      { slots: [1], script: () => 0 },
    ]);
    b.run(4000);
    const sc = b.screens[0];
    expect(b.room.late).toBeGreaterThan(0);
    // The prediction was wrong, and frames put it right...
    expect(sc.net.matched).toBeLessThan(sc.net.frames);
    expect(sc.worstJump).toBeGreaterThan(1);
    // ...but what's drawn never moved much more than the character itself moves in a tick.
    expect(sc.worstDrawStep).toBeLessThan(fastest(b.truth, 0) + 2);
  });

  it("ignores frames from another run and frames out of order", () => {
    const b = bench(2, 40, [{ slots: [0] }, { slots: [1] }]);
    b.run(2500);
    const net = b.screens[0].net;
    const frames: Frame[] = [];
    b.room.update(b.now() + 50);
    frames.push(...b.room.receive(b.now() + 200));
    const f = frames[frames.length - 1];
    const x = net.world.chars[0].x;
    const tick = net.world.tick;
    expect(net.frame({ ...f, run: f.run - 1, k: f.k + 100 })).toEqual([]);
    expect(net.frame({ ...f, k: net.newest - 3, s: b.room.snapshot().s.map(() => 0), e: [] })).toEqual([]);
    expect(net.world.chars[0].x).toBe(x);
    expect(net.world.tick).toBe(tick);
  });

  it("a lost input is healed by the repeat", () => {
    let lost = 0;
    const b = bench(2, 60, [
      {
        slots: [0],
        // Lose the first message that says "right".
        drop: (m) => m.b[0] === IN_RIGHT && lost++ === 0,
      },
      { slots: [1] },
    ]);
    b.run(15_000, () => b.room.world.done !== null);
    expect(lost).toBeGreaterThan(0);
    expect(b.room.world.done).not.toBeNull();
    expect(b.screens[0].sent.length).toBeGreaterThan(1);
  });

  it("after a 2 s stall it jumps to the present, and doesn't sprint", () => {
    // Standing still, so the level isn't over before the stall ends.
    const b = bench(2, 60, [
      { slots: [0], script: () => 0 },
      { slots: [1], script: () => 0 },
    ]);
    b.run(2500);
    const net = b.screens[0].net;
    b.pause(true);
    // Frames keep coming (a hidden tab still gets messages); the timer doesn't fire.
    b.run(2000);
    b.pause(false);
    const steps = net.steps;
    const target = net.targetTick(b.now(), b.room.startAt, 120);
    net.advance(target, () => 0);
    expect(net.at).toBe(Math.ceil(target));
    expect(net.steps - steps).toBeLessThanOrEqual(MAX_AHEAD);
    expect(net.offset(0)).toBe(0);
    // From then on it's a step or two a timer.
    const s2 = net.steps;
    b.run(100);
    expect(net.steps - s2).toBeLessThan(MAX_STEPS * 2);
  });

  it("a stall with no frames either stops a little past the newest", () => {
    const b = bench(2, 60, [{ slots: [0] }, { slots: [1] }]);
    b.run(2500);
    const net = b.screens[0].net;
    net.advance(net.at + 600, () => IN_RIGHT);
    expect(net.at).toBeLessThanOrEqual(net.newest + MAX_AHEAD);
  });

  it("on your own, two characters: each message carries two numbers", () => {
    const script = (_t: number, slot: number) => (slot === 0 ? IN_RIGHT : IN_RIGHT | (_t % 40 < 3 ? IN_JUMP : 0));
    const b = bench(2, 80, [{ slots: [0, 1], script }], 10);
    b.run(20_000, () => b.screens[0].net.finished);
    const sc = b.screens[0];
    expect(sc.sent.length).toBeGreaterThan(2);
    for (const m of sc.sent) expect(m.b).toHaveLength(2);
    expect(sc.net.finished).toBe(true);
    expect(b.worstPrediction(sc)).toBeLessThan(4);
  });

  it("a watcher sends nothing and follows the room smoothly", () => {
    const b = bench(2, 100, [{ slots: [0] }, { slots: [1] }, { slots: [] }], 20);
    b.run(20_000, () => b.screens[2].net.finished);
    const w = b.screens[2];
    expect(w.sent).toEqual([]);
    expect(w.net.finished).toBe(true);
    expect(w.net.world.done).toBe(b.room.world.done);
    expect(w.worstDrawStep).toBeLessThan(6);
    // Everything it plays is the room's.
    expect(kinds(w.played, EV_DONE)).toBe(1);
  });

  it("plays each event once: its own jumps from the prediction, the rest from the room", () => {
    const script = (t: number) => IN_RIGHT | (t > INTRO_TICKS && t % 45 < 4 ? IN_JUMP : 0);
    const b = bench(
      2,
      80,
      [
        { slots: [0], script },
        { slots: [1], script },
      ],
      10,
    );
    const roomEvents: SimEvent[] = [];
    const step = b.room.onStep!;
    b.room.onStep = (w) => {
      roomEvents.push(...w.events);
      step(w);
    };
    b.run(20_000, () => b.screens.every((s) => s.net.finished));
    expect(kinds(roomEvents, EV_JUMP, 0)).toBeGreaterThan(2);
    for (const sc of b.screens) {
      for (const slot of [0, 1]) expect(kinds(sc.played, EV_JUMP, slot)).toBe(kinds(roomEvents, EV_JUMP, slot));
      expect(kinds(sc.played, EV_PLATE)).toBe(kinds(roomEvents, EV_PLATE));
      expect(kinds(sc.played, EV_DONE)).toBe(1);
    }
  });

  it("an own jump the room had and the prediction didn't still isn't played twice", () => {
    const b = bench(2, 40, [{ slots: [0] }, { slots: [1] }]);
    b.run(2000);
    const net = b.screens[0].net;
    const f: Frame = {
      t: "f",
      run: net.run,
      k: net.newest + 3,
      s: b.room.snapshot().s,
      b: [IN_RIGHT, IN_RIGHT],
      e: [
        [EV_JUMP, 0],
        [EV_JUMP, 1],
        [EV_PLATE, 0, 1],
      ],
    };
    expect(net.frame(f)).toEqual([
      [EV_JUMP, 1],
      [EV_PLATE, 0, 1],
    ]);
    // The same frame again plays nothing.
    expect(net.frame(f)).toEqual([]);
  });

  it("scene() hands back the same objects every call", () => {
    const b = bench(3, 40, [{ slots: [0] }, { slots: [1] }, { slots: [2] }]);
    b.run(2500);
    const net = b.screens[0].net;
    const a = net.scene(net.at - 0.5);
    const c = net.scene(net.at);
    expect(c).toBe(a);
    expect(c.chars[0]).toBe(a.chars[0]);
    expect(c.boxes[0]).toBe(a.boxes[0]);
    expect(c.chars).toHaveLength(3);
    expect(c.chars[0]).not.toBe(net.world.chars[0]);
  });
});

// ---------------------------------------------------------------------------------------------
// The real physics over the network: small scenes from the sim's gym, each played once offline to
// record everyone's inputs, then replayed through a room and its screens. A screen playing every
// character knows every input, so nothing is mispredicted; a screen playing one holds the other's
// input until a frame says it changed, which is where corrections come from with friends.

interface Scene {
  name: string;
  make: () => { w: World; progs: (Prog | null)[]; max: number };
}

const G = IN_GRAB;
const SCENES: Scene[] = [
  {
    name: "one runs and jumps alone",
    make: () => {
      const w = gym([floor()], [[300, FLOOR_Y]]);
      const p = seq(
        idle(20),
        runTo(w, 0, 800),
        jump(20, IN_RIGHT, 30),
        runTo(w, 0, 500),
        jump(4),
        idle(40),
        jump(20, IN_LEFT, 40),
        idle(60),
      );
      return { w, progs: [p, null], max: 900 };
    },
  },
  {
    name: "one stands on the other's head while the lower one walks",
    make: () => {
      const w = gym(
        [floor()],
        [
          [500, FLOOR_Y],
          [500, FLOOR_Y - 44],
        ],
      );
      return { w, progs: [seq(idle(60), runTo(w, 0, 800), idle(60), runTo(w, 0, 500), idle(120)), null], max: 900 };
    },
  },
  {
    name: "one carries a teammate",
    make: () => {
      const w = gym(
        [floor()],
        [
          [930, FLOOR_Y],
          [972, FLOOR_Y],
        ],
      );
      const a = seq(face(1), grab(40), runTo(w, 0, 1300, G), idle(60, G), runTo(w, 0, 1000, G), idle(60, G));
      return { w, progs: [a, null], max: 900 };
    },
  },
  {
    name: "two carry a plank",
    make: () => {
      const w = gym(
        [floor(), { t: "box", x: 400, y: 584, w: 200, h: 16 }],
        [
          [382, FLOOR_Y],
          [618, FLOOR_Y],
        ],
      );
      const plank = w.boxes[0];
      const carry = (dir: number) =>
        seq(
          face(dir),
          grab(10),
          idle(20, G),
          until(w, () => plank.x > 800, IN_RIGHT | G, 400),
          idle(60, G),
        );
      return { w, progs: [carry(1), carry(-1)], max: 900 };
    },
  },
  {
    name: "one rides a lift the other works",
    make: () => {
      const w = gym(
        [
          floor(),
          { t: "plate", id: "p", x: 300, y: FLOOR_Y, w: 60 },
          { t: "mover", x: 600, y: 580, w: 120, h: 20, dx: 0, dy: -200, when: "p", look: "lift" },
        ],
        [
          [660, 580],
          [200, FLOOR_Y],
        ],
      );
      const b = seq(idle(20), runTo(w, 1, 330), idle(150), runTo(w, 1, 200), idle(150), runTo(w, 1, 330), idle(150));
      return { w, progs: [null, b], max: 900 };
    },
  },
  {
    name: "a tied pair, one dangling and swinging",
    make: () => {
      const w = gym(
        [
          { t: "solid", x: 0, y: 400, w: 800, h: 600 },
          { t: "rope", len: 100 },
        ],
        [
          [760, 400],
          [815, 490],
        ],
      );
      const b = seq(idle(60), idle(40, IN_RIGHT), idle(40, IN_LEFT), idle(40, IN_RIGHT), idle(40, IN_LEFT), idle(120));
      return { w, progs: [null, b], max: 900 };
    },
  },
];

const STILL: Scene = {
  name: "a stack of two standing still",
  make: () => {
    const w = gym(
      [floor()],
      [
        [500, FLOOR_Y],
        [500, FLOOR_Y - 44],
      ],
    );
    return { w, progs: [idle(300), idle(300)], max: 300 };
  },
};

interface SceneStats {
  slots: number[];
  net: NetLevel;
  /** Each frame's correction: the most a character or box moved when it was taken. */
  corrections: number[];
  /** The most a drawn character moved between two draws 16 ms apart, and the most that changed from one draw to the next (a lurch). */
  step: number;
  lurch: number;
  /** Re-simulated steps a second. */
  resimPerSec: number;
}

/**
 * Replays a scene's recorded inputs through a room with `oneWay` ms each way (and `jitter`), with
 * one screen for each list of slots. Drawn motion is measured for the characters a screen doesn't
 * play (all of them when it plays every one, or none).
 */
function playScene(scene: Scene, oneWay: number, slotsPer: number[][], jitter = 0): SceneStats[] {
  const rec = scene.make();
  const used = play(rec.w, rec.progs, rec.max);
  const start = scene.make().w;
  const t0 = start.tick;
  const bitsAt = (t: number, slot: number) => used[Math.min(used.length - 1, Math.max(0, t - t0))][slot] ?? 0;
  const level = start.level;
  const room = new LoopbackRoom(level, 0, { world: start, delayMs: oneWay, jitterMs: jitter, seed: 5 });
  const snap = room.snapshot();
  const rtt = 2 * oneWay + jitter;
  const all = level.count;
  const screens = slotsPer.map((slots) => ({
    stats: { slots, net: new NetLevel(snap, slots, { level }), corrections: [], step: 0, lurch: 0, resimPerSec: 0 } as SceneStats,
    watch: Array.from({ length: all }, (_, s) => slots.length === all || slots.length === 0 || !slots.includes(s)),
    last: null as number[] | null,
    lastStep: null as number[] | null,
  }));
  const ms = ((used.length + 30) * 1000) / 60;
  for (let now = 0; now < ms; now += 2) {
    room.update(now);
    for (const f of room.receive(now))
      for (const { stats } of screens) {
        const w = stats.net.world;
        const bodies = [...w.chars, ...w.boxes];
        const was = bodies.map((b) => [b.x, b.y]);
        stats.net.frame(f);
        let most = 0;
        bodies.forEach((b, i) => (most = Math.max(most, Math.hypot(b.x - was[i][0], b.y - was[i][1]))));
        stats.corrections.push(most);
      }
    if (now % 8 === 0)
      for (const { stats } of screens) {
        const net = stats.net;
        net.advance(net.targetTick(now, room.startAt, rtt), (s) => bitsAt(net.at, s));
        for (const m of net.take()) room.send(m, stats.slots, now);
      }
    if (now % 16 === 0 && now > 500)
      for (const sc of screens) {
        const d = sc.stats.net.scene(sc.stats.net.targetTick(now, room.startAt, rtt));
        const xy = d.chars.flatMap((c) => [c.x, c.y]);
        if (sc.last) {
          const step = xy.map((v, i) => v - sc.last![i]);
          for (let s = 0; s < all; s++) {
            if (!sc.watch[s]) continue;
            const j = s * 2;
            sc.stats.step = Math.max(sc.stats.step, Math.hypot(step[j], step[j + 1]));
            if (sc.lastStep)
              sc.stats.lurch = Math.max(sc.stats.lurch, Math.hypot(step[j] - sc.lastStep[j], step[j + 1] - sc.lastStep[j + 1]));
          }
          sc.lastStep = step;
        }
        sc.last = xy;
      }
  }
  for (const { stats } of screens) stats.resimPerSec = Math.round(stats.net.resteps / (ms / 1000));
  return screens.map((s) => s.stats);
}

describe("NetLevel on the real physics", () => {
  for (const scene of SCENES) {
    it(`${scene.name}: with every input known, every frame is what was predicted`, () => {
      for (const lag of [0, 80, 250]) {
        const [all] = playScene(scene, lag, [[0, 1]], lag ? 15 : 0);
        expect(all.net.frames).toBeGreaterThan(200);
        expect(all.net.matched).toBe(all.net.frames);
        expect(Math.max(...all.corrections)).toBe(0);
      }
    });

    it(`${scene.name}: with friends at 80 ms, corrections are few and drawn smoothly`, () => {
      const [natural] = playScene(scene, 80, [[0, 1]], 15);
      const screens = playScene(scene, 80, [[0], [1], []], 15);
      for (const sc of screens) {
        // Once a frame has put a misprediction right, the frames after it match again: what a
        // frame rounds doesn't make the prediction drift.
        expect(sc.net.matched / sc.net.frames).toBeGreaterThan(0.9);
        // A frame redoes at most the ticks the screen is ahead; most redo none.
        expect(sc.resimPerSec).toBeLessThan(60);
        // What's drawn never lurches much more than the characters do on their own (a jump, a
        // stop): no rubber-banding, however big the correction under it.
        expect(sc.lurch).toBeLessThan(natural.lurch + 6);
        expect(sc.step).toBeLessThan(natural.step * 2 + 4);
      }
    });
  }

  it("a stack standing still never stirs on any screen", () => {
    for (const lag of [0, 80, 250]) {
      for (const sc of playScene(STILL, lag, [[0], [1], []], lag ? 15 : 0)) {
        expect(sc.net.matched).toBe(sc.net.frames);
        expect(sc.step).toBeLessThan(0.01);
      }
    }
  });

  it("a teammate setting off, stopping and jumping is drawn smoothly 80 ms away", () => {
    const scene = SCENES[0];
    const [natural] = playScene(scene, 80, [[0, 1]], 15);
    // The friend plays slot 0 on their own screen; this one plays slot 1.
    const [, mine] = playScene(scene, 80, [[0], [1]], 15);
    // Their moves reach this screen late, so the world is put right by a long way...
    expect(Math.max(...mine.corrections)).toBeGreaterThan(20);
    // ...but they're drawn setting off a little late and catching up, never jumping.
    expect(mine.step).toBeLessThan(natural.step * 1.5 + 2);
    expect(mine.lurch).toBeLessThan(natural.lurch + 3);
  });

  it.skipIf(!process.env.PREDICT_TABLE)("prints the measurements (PREDICT_TABLE=1)", () => {
    for (const scene of [...SCENES, STILL])
      for (const lag of [0, 80, 250]) {
        const rows = playScene(scene, lag, [[0], [1], []], lag ? 15 : 0).map((sc) => {
          const c = sc.corrections.filter((x) => x > 0).sort((a, b) => a - b);
          return `${sc.slots.join(",") || "watch"}: match ${sc.net.matched}/${sc.net.frames}, resim ${sc.resimPerSec}/s, correction median ${(c[c.length >> 1] ?? 0).toFixed(2)} worst ${(c[c.length - 1] ?? 0).toFixed(1)}, drawn step ${sc.step.toFixed(1)} lurch ${sc.lurch.toFixed(1)}`;
        });
        console.log(`${scene.name}, ${lag} ms\n  ${rows.join("\n  ")}`);
      }
  });
});
