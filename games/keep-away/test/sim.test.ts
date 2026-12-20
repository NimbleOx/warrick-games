import { mulberry32 } from "@warrick/kit/shared/rng";
import { describe, expect, it } from "vitest";
import { COS, SIN, angleOf, awayFromAxes, wrap } from "../src/shared/angles";
import {
  ALL_BRICKS,
  ARENA,
  AXIS_MARGIN,
  BALL_EVERY,
  BALL_HOT,
  BALL_R,
  BRICKS,
  CATCH_COOL,
  CELL,
  CORE,
  HALF_TURN,
  HOLD_MAX,
  KEEP,
  PADDLE_HALF,
  PADDLE_R,
  PADDLE_SPEED,
  QUARTER,
  SHRINK_END,
  SHRINK_START,
  SPEED_UNIT,
  TURN,
} from "../src/shared/constants";
import { packWorld, unpackWorld } from "../src/shared/protocol";
import {
  World,
  addDueBalls,
  cornerHeading,
  cornerX,
  cornerY,
  countBricks,
  movePaddle,
  paddleHalf,
  speedFloor,
  startWorld,
  type Ball,
  type SimEvent,
} from "../src/shared/sim";

/** A world with keeps in the given seats and one ball, placed and aimed in `seat`'s own corner units. */
function worldWith(taken: boolean[], seat: number, lx: number, ly: number, lh: number, speed = 80) {
  const w = new World(startWorld(taken));
  const b = w.spawnBall(0, 0);
  b.x = cornerX(seat, lx);
  b.y = cornerY(seat, ly);
  b.h = cornerHeading(seat, wrap(lh));
  b.s = speed;
  return { w, b };
}

/** Step until an event of kind `k` (or `max` ticks), returning every event on the way. */
function runUntil(w: World, k: SimEvent["k"], max = 300): SimEvent[] {
  const all: SimEvent[] = [];
  for (let i = 0; i < max; i++) {
    const evs = w.step();
    all.push(...evs);
    if (evs.some((e) => e.k === k)) break;
  }
  return all;
}

const ALL = [true, true, true, true];
/** A heading straight at the corner along its diagonal, in corner units. */
const INWARD = HALF_TURN + QUARTER / 2;

describe("the keep", () => {
  it("is a ring of bricks round a core in the corner", () => {
    expect(BRICKS).toHaveLength(7);
    expect(ALL_BRICKS).toBe(127);
    for (const b of BRICKS) {
      // Every brick is outside the core and inside the keep.
      expect(b.x >= CORE || b.y >= CORE).toBe(true);
      expect(b.x + CELL).toBeLessThanOrEqual(KEEP);
      expect(b.y + CELL).toBeLessThanOrEqual(KEEP);
    }
    // The far corner of the bricks is inside the paddle's arc.
    expect(Math.hypot(KEEP, KEEP)).toBeLessThan(PADDLE_R);
  });

  it("starts whole in every taken corner, and absent from the others", () => {
    const w = new World(startWorld([true, false, true, false]));
    expect(w.seats.map((s) => s.alive)).toEqual([true, false, true, false]);
    expect(w.seats.map((s) => s.bricks)).toEqual([ALL_BRICKS, 0, ALL_BRICKS, 0]);
    expect(w.aliveCount).toBe(2);
  });
});

describe("angles", () => {
  it("keeps a heading off the walls' lines", () => {
    for (let h = 0; h < TURN; h += 7) {
      const m = awayFromAxes(h) % QUARTER;
      expect(m).toBeGreaterThanOrEqual(AXIS_MARGIN);
      expect(m).toBeLessThanOrEqual(QUARTER - AXIS_MARGIN);
    }
    expect(awayFromAxes(450)).toBe(450);
  });

  it("reads a vector's heading to the step", () => {
    for (const h of [0, 123, 450, 900, 1799, 1800, 2700, 3599]) {
      expect(angleOf(SIN[h], COS[h])).toBe(h);
    }
  });
});

describe("paddles", () => {
  it("move to their target at the paddle speed, and stay on the arc", () => {
    const p = { a: 450, tgt: 900 };
    movePaddle(p, PADDLE_HALF);
    expect(p.a).toBe(450 + PADDLE_SPEED);
    for (let i = 0; i < 40; i++) movePaddle(p, PADDLE_HALF);
    expect(p.a).toBe(QUARTER - PADDLE_HALF);
    p.tgt = 0;
    for (let i = 0; i < 40; i++) movePaddle(p, PADDLE_HALF);
    expect(p.a).toBe(PADDLE_HALF);
  });

  it("shrink from SHRINK_START to nothing at SHRINK_END", () => {
    expect(paddleHalf(0)).toBe(PADDLE_HALF);
    expect(paddleHalf(SHRINK_START)).toBe(PADDLE_HALF);
    expect(paddleHalf((SHRINK_START + SHRINK_END) / 2)).toBe(PADDLE_HALF / 2);
    expect(paddleHalf(SHRINK_END)).toBe(0);
    expect(paddleHalf(SHRINK_END + 500)).toBe(0);
  });

  it("turn a ball back out, and take the credit for it", () => {
    // Straight down the diagonal at a paddle in the middle of its arc.
    const { w, b } = worldWith(ALL, 0, 420, 420, INWARD);
    const evs = runUntil(w, "paddle");
    expect(evs.at(-1)).toMatchObject({ k: "paddle", seat: 0 });
    expect(b.o).toBe(0);
    // It comes straight back: a centre hit adds no english.
    expect(cornerHeading(0, b.h)).toBe(QUARTER / 2);
    expect(w.seats[0].bricks).toBe(ALL_BRICKS);
  });

  it("steer the ball by where it meets them", () => {
    const hitAt = (paddle: number) => {
      const { w, b } = worldWith(ALL, 0, 420, 420, INWARD);
      w.seats[0].a = w.seats[0].tgt = paddle;
      runUntil(w, "paddle");
      return cornerHeading(0, b.h);
    };
    // The ball arrives at 45°. A paddle centred below that meets it on its high side.
    expect(hitAt(400)).toBeGreaterThan(QUARTER / 2);
    expect(hitAt(500)).toBeLessThan(QUARTER / 2);
  });

  it("let a ball that's behind them fly out", () => {
    // Between the bricks and the paddle, heading out through it.
    const { w, b } = worldWith(ALL, 0, 180, 180, QUARTER / 2);
    for (let i = 0; i < 30; i++) expect(w.step().filter((e) => e.k === "paddle")).toEqual([]);
    expect(Math.hypot(b.x, b.y)).toBeGreaterThan(PADDLE_R);
  });
});

describe("a ball that gets past", () => {
  /** A ball coming in along the wall side of the arc, where a paddle at the far end can't reach it. */
  function breach(seat = 0) {
    const { w, b } = worldWith(ALL, seat, 400, 25, HALF_TURN + 20);
    w.seats[seat].a = w.seats[seat].tgt = QUARTER - PADDLE_HALF;
    return { w, b };
  }

  it("breaks one brick and bounces off it", () => {
    const { w, b } = breach();
    const evs = runUntil(w, "brick");
    const brick = evs.at(-1) as Extract<SimEvent, { k: "brick" }>;
    expect(brick).toMatchObject({ k: "brick", seat: 0, by: -1 });
    expect(countBricks(w.seats[0].bricks)).toBe(BRICKS.length - 1);
    expect(w.seats[0].bricks & (1 << brick.i)).toBe(0);
    // Back the way it came.
    expect(COS[b.h]).toBeGreaterThan(0);
  });

  it("brings the keep down when it reaches the core", () => {
    const { w } = breach();
    // The brick in its way is already gone.
    w.seats[0].bricks = 0;
    const evs = runUntil(w, "fall");
    expect(evs.at(-1)).toMatchObject({ k: "fall", seat: 0 });
    expect(w.seats[0].alive).toBe(false);
    expect(w.falls).toBe(1);
    expect(w.aliveCount).toBe(3);
  });

  it("passes through a corner whose keep has fallen, off its walls", () => {
    const { w, b } = breach();
    w.fell(0);
    for (let i = 0; i < 60; i++) w.step();
    expect(w.falls).toBe(1);
    expect(b.x).toBeGreaterThanOrEqual(BALL_R);
    expect(b.y).toBeGreaterThanOrEqual(BALL_R);
  });

  it("plays out the same in every corner, mirrored", () => {
    const runs = [0, 1, 2, 3].map((seat) => {
      const { w, b } = breach(seat);
      const path: string[] = [];
      for (let i = 0; i < 200; i++) {
        w.step();
        path.push(`${cornerX(seat, b.x)},${cornerY(seat, b.y)},${cornerHeading(seat, b.h)},${w.seats[seat].bricks}`);
      }
      return path;
    });
    expect(runs[1]).toEqual(runs[0]);
    expect(runs[2]).toEqual(runs[0]);
    expect(runs[3]).toEqual(runs[0]);
  });
});

describe("catching", () => {
  function caught() {
    const { w, b } = worldWith(ALL, 0, 420, 420, INWARD);
    w.setInput(0, QUARTER / 2, true);
    runUntil(w, "catch");
    return { w, b };
  }

  it("holds the ball on the paddle while catch is held, and carries it along", () => {
    const { w, b } = caught();
    expect(b.held).toBe(0);
    w.setInput(0, 600, true);
    for (let i = 0; i < 10; i++) w.step();
    expect(b.held).toBe(0);
    expect(w.seats[0].a).toBe(600);
    expect(angleOf(b.y, b.x)).toBeCloseTo(600, -1);
    expect(Math.hypot(b.x, b.y)).toBeGreaterThan(PADDLE_R);
  });

  it("fires it straight out, hot, when catch is let go, and then has to recharge", () => {
    const { w, b } = caught();
    w.setInput(0, 600, true);
    for (let i = 0; i < 10; i++) w.step();
    w.setInput(0, 600, false);
    const evs = w.step();
    expect(evs).toContainEqual({ k: "launch", b: b.id, seat: 0 });
    expect(b.held).toBe(-1);
    expect(b.hot).toBe(true);
    expect(b.h).toBe(600);
    expect(b.s).toBeGreaterThanOrEqual(BALL_HOT);
    expect(w.seats[0].cool).toBe(CATCH_COOL);

    // While it recharges, a ball bounces off even with catch held.
    const again = worldWith(ALL, 0, 420, 420, INWARD);
    again.w.seats[0].cool = CATCH_COOL;
    again.w.setInput(0, QUARTER / 2, true);
    const hits = runUntil(again.w, "paddle");
    expect(hits.some((e) => e.k === "catch")).toBe(false);
  });

  it("lets go by itself after HOLD_MAX ticks", () => {
    const { w, b } = caught();
    let launched = -1;
    for (let i = 1; i <= HOLD_MAX + 2 && launched < 0; i++) {
      if (w.step().some((e) => e.k === "launch")) launched = i;
    }
    expect(launched).toBe(HOLD_MAX);
    expect(b.hot).toBe(true);
  });

  it("holds only one ball at a time", () => {
    const { w } = caught();
    const second = w.spawnBall(0, 0);
    second.x = 420;
    second.y = 420;
    second.h = INWARD;
    second.s = 80;
    const evs = runUntil(w, "paddle", 40);
    expect(evs.filter((e) => e.k === "catch")).toEqual([]);
    expect(second.held).toBe(-1);
  });

  it("a hot ball takes the bricks either side with the one it hits, then it's an ordinary ball", () => {
    const { w, b } = worldWith(ALL, 0, 400, 25, HALF_TURN + 20, BALL_HOT);
    w.seats[0].a = w.seats[0].tgt = QUARTER - PADDLE_HALF;
    b.hot = true;
    const evs = runUntil(w, "brick").filter((e) => e.k === "brick");
    // The end brick of the ring has one neighbour; one in the middle has two.
    expect(evs).toHaveLength(2);
    expect(countBricks(w.seats[0].bricks)).toBe(BRICKS.length - 2);
    expect(b.hot).toBe(false);
    // It still bounces off: it doesn't go on into the core.
    expect(COS[b.h]).toBeGreaterThan(0);
    expect(w.seats[0].alive).toBe(true);
  });

  it("drops off a paddle whose keep falls", () => {
    const { w, b } = caught();
    w.fell(0);
    expect(b.held).toBe(-1);
    expect(b.hot).toBe(false);
    w.step();
    expect(Math.hypot(b.x, b.y)).toBeGreaterThan(PADDLE_R);
  });
});

describe("walls and pace", () => {
  it("bounces a ball off the arena's walls without losing speed", () => {
    const w = new World(startWorld([false, false, false, false]));
    const b = w.spawnBall(300, 0);
    const speed = b.s;
    let bounces = 0;
    for (let i = 0; i < 600; i++) {
      bounces += w.step().filter((e) => e.k === "wall").length;
      expect(b.x).toBeGreaterThanOrEqual(BALL_R);
      expect(b.x).toBeLessThanOrEqual(ARENA - BALL_R);
      expect(b.y).toBeGreaterThanOrEqual(BALL_R);
      expect(b.y).toBeLessThanOrEqual(ARENA - BALL_R);
    }
    expect(bounces).toBeGreaterThan(4);
    expect(b.s).toBeGreaterThanOrEqual(speed);
  });

  it("raises the slowest ball as the round goes on", () => {
    expect(speedFloor(0)).toBeLessThan(speedFloor(600));
    expect(speedFloor(600)).toBeLessThan(speedFloor(1500));
    expect(speedFloor(100_000)).toBe(speedFloor(200_000));
  });

  it("a waiting ball stays in the middle until its wait is up", () => {
    const w = new World(startWorld(ALL));
    const b = w.spawnBall(450, 5);
    for (let i = 0; i < 5; i++) w.step();
    expect([b.x, b.y]).toEqual([ARENA / 2, ARENA / 2]);
    w.step();
    expect(Math.hypot(b.x - ARENA / 2, b.y - ARENA / 2)).toBeCloseTo(b.s / SPEED_UNIT, 0);
  });
});

describe("new balls", () => {
  it("come one at a time on the clock, up to the limit, and one more for each keep that falls", () => {
    const rng = mulberry32(7);
    const w = new World(startWorld(ALL));
    // Nobody plays: only count what's added.
    const tickTo = (t: number) => {
      while (w.tick < t) {
        addDueBalls(w, rng, 3);
        w.tick++;
      }
      addDueBalls(w, rng, 3);
    };
    tickTo(0);
    expect(w.balls).toHaveLength(1);
    tickTo(BALL_EVERY - 1);
    expect(w.balls).toHaveLength(1);
    tickTo(BALL_EVERY);
    expect(w.balls).toHaveLength(2);
    tickTo(BALL_EVERY * 6);
    expect(w.balls).toHaveLength(3);
    w.fell(2);
    tickTo(BALL_EVERY * 6 + 1);
    expect(w.balls).toHaveLength(4);
  });

  it("head for a keep that's still standing", () => {
    const rng = mulberry32(11);
    for (let i = 0; i < 50; i++) {
      const w = new World(startWorld([false, true, false, false]));
      const b = addDueBalls(w, rng, 3) as Ball;
      // Up and to the right, towards the top right corner.
      expect(COS[b.h]).toBeGreaterThan(0);
      expect(SIN[b.h]).toBeLessThan(0);
    }
  });
});

describe("the world on the wire", () => {
  it("survives packing exactly, so a browser stepping a frame gets what the room gets", () => {
    const rng = mulberry32(99);
    const w = new World(startWorld(ALL));
    for (let i = 0; i < 900; i++) {
      // Paddles wander and sometimes catch, so every part of the state is exercised.
      if (i % 20 === 0) for (let s = 0; s < 4; s++) w.setInput(s, Math.floor(rng() * QUARTER), rng() < 0.3);
      addDueBalls(w, rng, 3);
      w.step();
      const copy = new World(unpackWorld(JSON.parse(JSON.stringify(packWorld(w.snapshot())))));
      expect(copy.snapshot()).toEqual(w.snapshot());
      if (i % 50 === 0) {
        const ahead = new World(w.snapshot());
        for (let k = 0; k < 8; k++) {
          ahead.step();
          copy.step();
        }
        expect(copy.snapshot()).toEqual(ahead.snapshot());
      }
    }
  });
});
