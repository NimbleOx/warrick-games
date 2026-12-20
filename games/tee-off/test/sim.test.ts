import { mulberry32 } from "@warrick/kit/shared/rng";
import { describe, expect, it } from "vitest";
import { BALL_RADIUS, PENALTY_STROKES, WORLD_H, WORLD_W } from "../src/shared/constants";
import { COURSE, holeAt } from "../src/shared/course";
import { circle, onGreen, rect } from "../src/shared/hole";
import {
  EV_BALL,
  EV_BUMPER,
  EV_HOLED,
  EV_JUMP,
  EV_LAND,
  EV_LIP,
  EV_MOVER,
  EV_OOB,
  EV_OUT,
  EV_SAND,
  EV_SPLASH,
  EV_TUNNEL_IN,
  EV_TUNNEL_OUT,
  FIN_AWAY,
  FIN_HOLED,
  FIN_STROKES,
  FIN_TIME,
  ST_HOLED,
  ST_OUT,
  ST_REST,
  ST_ROLL,
  ST_TEE,
  ST_TUNNEL,
  ST_WAIT,
  TUNE,
  anyMoving,
  canPutt,
  cloneWorld,
  copyWorld,
  holeScore,
  isOver,
  newWorld,
  putt,
  puttProblem,
  retire,
  stepWorld,
  timeUsed,
  type World,
} from "../src/shared/sim";
import { BOX, ofKind, place, run, settle, speed, started, testHole } from "./helpers";

const OPEN = testHole();

/** Putt from the tee on open felt: how far it went and how long it took. */
function roll(power: number, hole = OPEN): { dist: number; secs: number } {
  const w = started(hole);
  const b = w.balls[0]!;
  putt(w, 0, 0, power);
  const { ticks } = settle(w, b);
  return { dist: b.x - hole.tee.x, secs: ticks / 60 };
}

describe("rolling", () => {
  it("goes 1,500–1,800 units at full power and stops within 4 s", () => {
    const { dist, secs } = roll(1);
    expect(dist).toBeGreaterThan(1500);
    expect(dist).toBeLessThan(1800);
    expect(secs).toBeLessThan(4);
  });

  it("is controllable when soft: short, and further with every bit more power", () => {
    expect(roll(0.1).dist).toBeLessThan(80);
    expect(roll(TUNE.minPower / 2).dist).toBeCloseTo(roll(TUNE.minPower).dist, 5);
    let last = 0;
    for (let p = 0.05; p <= 1; p += 0.05) {
      const d = roll(p).dist;
      expect(d).toBeGreaterThan(last);
      last = d;
    }
  });

  it("is shortened by sand", () => {
    const sandy = testHole({ features: [{ kind: "sand", shape: rect(300, 300, 400, 120) }] });
    expect(roll(0.6, sandy).dist).toBeLessThan(roll(0.6).dist * 0.7);
    const w = started(sandy);
    putt(w, 0, 0, 0.6);
    expect(ofKind(settle(w, w.balls[0]!).events, EV_SAND)).toHaveLength(1);
  });

  it("bends down a slope, and a gentle one holds a ball where a steep one can't", () => {
    const sloped = (strength: number) =>
      testHole({ features: [{ kind: "slope", shape: rect(200, 0, 2000, 720), dir: 90, strength }] });
    const w = started(sloped(120));
    putt(w, 0, 0, 0.5);
    settle(w, w.balls[0]!);
    expect(w.balls[0]!.y).toBeGreaterThan(400);
    expect(w.balls[0]!.state).toBe(ST_REST);
    // At rest on the gentle slope, it stays.
    const y = w.balls[0]!.y;
    run(w, 120);
    expect(w.balls[0]!.y).toBe(y);
    // On a steep one, a ball tapped across it never rests while it's on it.
    const s = started(sloped(TUNE.rollDecel + 60));
    place(s, 0, 400, 100);
    putt(s, 0, 0, TUNE.minPower);
    for (let i = 0; i < 300; i++) {
      stepWorld(s);
      const b = s.balls[0]!;
      if (b.y < 720) expect(b.state === ST_ROLL || b.state === ST_WAIT || b.state === ST_OUT).toBe(true);
    }
    expect(s.balls[0]!.y).toBeGreaterThan(200);
  });
});

describe("rails", () => {
  const box = testHole({ green: [BOX], cup: [600, 60] });

  it("bounce at the right angle, losing a quarter of the speed into them", () => {
    const w = started(box);
    const b = place(w, 0, 1000, 300, 500, Math.PI / 4);
    let vx = b.vx;
    let vy = b.vy;
    while (b.vx > 0) {
      vx = b.vx;
      vy = b.vy;
      stepWorld(w);
    }
    // Friction shrinks both parts alike, so compare shares of the speed.
    const inN = vx / Math.hypot(vx, vy);
    const outN = -b.vx / Math.hypot(b.vx, b.vy);
    const outT = b.vy / Math.hypot(b.vx, b.vy);
    expect(outN / outT).toBeCloseTo((inN * TUNE.railBounce) / ((vy / Math.hypot(vx, vy)) * TUNE.railScrape), 1);
    expect(b.x).toBeLessThanOrEqual(1200 - 4 - BALL_RADIUS + 1e-9);
  });

  it("never trap a ball in a corner", () => {
    for (let a = 0; a < 90; a += 7) {
      const w = started(box);
      const b = place(w, 0, 1150, 670, 1400, (a * Math.PI) / 180);
      settle(w, b, 600);
      expect(b.state).toBe(ST_REST);
      expect(onGreen(box, b.x, b.y)).toBe(true);
      expect(b.x).toBeLessThan(1200 - BALL_RADIUS);
      expect(b.y).toBeLessThan(720 - BALL_RADIUS);
    }
  });

  it("never add energy: rails, blocks, posts and other balls only take it away", () => {
    const hole = testHole({
      green: [BOX],
      cup: [600, 360],
      blocks: [rect(560, 320, 80, 80), circle(300, 200, 30), rect(850, 450, 100, 60, 30)],
      walls: [
        {
          points: [
            [200, 500],
            [450, 620],
          ],
        },
      ],
    });
    const w = started(hole, [0, 1, 2]);
    place(w, 0, 100, 100, 1400, 0.3);
    place(w, 1, 1100, 600, 1300, 3.5);
    place(w, 2, 400, 400, 1000, 2);
    const energy = () => w.balls.reduce((e, b) => e + (b ? b.vx * b.vx + b.vy * b.vy : 0), 0);
    let last = energy();
    for (let i = 0; i < 600; i++) {
      stepWorld(w);
      const e = energy();
      expect(e).toBeLessThanOrEqual(last + 1e-6);
      last = e;
    }
  });
});

describe("hazards", () => {
  const pond = testHole({ features: [{ kind: "water", shape: rect(400, 300, 100, 120) }] });

  it("water: a stroke, then back to the putt's spot", () => {
    const w = started(pond);
    const b = w.balls[0]!;
    putt(w, 0, 0, 0.5);
    const { events } = settle(w, b);
    expect(ofKind(events, EV_SPLASH)).toEqual([[EV_SPLASH, 0, expect.any(Number), expect.any(Number), 1]]);
    expect(b.strokes).toBe(2);
    expect([b.x, b.y]).toEqual([100, 360]);
    expect(b.state).toBe(ST_TEE);
  });

  it("water: no stroke for a ball knocked in by another", () => {
    const w = started(pond, [0, 1]);
    const knocked = place(w, 1, 340, 360);
    putt(w, 0, 0, 0.4);
    const events = [...settle(w, w.balls[0]!).events, ...settle(w, knocked).events];
    expect(ofKind(events, EV_SPLASH)).toHaveLength(1);
    expect(ofKind(events, EV_SPLASH)[0][4]).toBe(0);
    expect(knocked.strokes).toBe(0);
    expect([knocked.x, knocked.y]).toEqual([340, 360]);
    expect(knocked.state).toBe(ST_REST);
  });

  it("out of bounds after a flight: a stroke, and back", () => {
    const hole = testHole({
      green: [
        [
          [0, 0],
          [700, 0],
          [700, 720],
          [0, 720],
        ],
      ],
      cup: [80, 80],
      features: [{ kind: "ramp", at: [600, 360], dir: 0, length: 90, width: 70 }],
    });
    const w = started(hole);
    const b = w.balls[0]!;
    putt(w, 0, 0, 1);
    const { events } = settle(w, b);
    expect(ofKind(events, EV_JUMP)).toHaveLength(1);
    expect(ofKind(events, EV_OOB)[0][4]).toBe(1);
    expect(b.strokes).toBe(2);
    expect([b.x, b.y, b.state]).toEqual([100, 360, ST_TEE]);
  });

  it("a tunnel brings the ball out of its other end, moving its way", () => {
    const hole = testHole({ features: [{ kind: "tunnel", in: [300, 360], out: [800, 200], dir: 90 }] });
    const w = started(hole);
    const b = w.balls[0]!;
    putt(w, 0, 0, 0.4);
    const events = run(w, 90);
    expect(ofKind(events, EV_TUNNEL_IN)).toEqual([[EV_TUNNEL_IN, 0, 0]]);
    expect(ofKind(events, EV_TUNNEL_OUT)).toEqual([[EV_TUNNEL_OUT, 0, 0]]);
    expect(b.state).toBe(ST_ROLL);
    expect(Math.abs(b.x - 800)).toBeLessThan(1);
    expect(b.y).toBeGreaterThan(200);
    expect(b.vy).toBeGreaterThan(100);
    expect(Math.abs(b.vx)).toBeLessThan(1);
  });

  it("a slow ball reaching a tunnel still comes out and rolls clear", () => {
    const hole = testHole({ features: [{ kind: "tunnel", in: [300, 360], out: [800, 200], dir: 0 }] });
    const w = started(hole);
    place(w, 0, 285, 360, 20);
    const b = w.balls[0]!;
    run(w, 1);
    expect(b.state).toBe(ST_TUNNEL);
    settle(w, b);
    expect(b.x).toBeGreaterThan(800 + 60);
  });
});

describe("ramps", () => {
  const island = testHole({
    green: [
      [
        [0, 0],
        [620, 0],
        [620, 720],
        [0, 720],
      ],
      [
        [800, 0],
        [1200, 0],
        [1200, 720],
        [800, 720],
      ],
    ],
    cup: [1150, 680],
    features: [
      { kind: "water", shape: rect(625, 0, 170, 720) },
      { kind: "ramp", at: [550, 360], dir: 0, length: 90, width: 70 },
    ],
  });

  it("send a fast ball over a rail and water, to land beyond", () => {
    const w = started(island);
    const b = w.balls[0]!;
    putt(w, 0, 0, 1);
    const { events } = settle(w, b);
    expect(ofKind(events, EV_JUMP)).toHaveLength(1);
    const land = ofKind(events, EV_LAND)[0];
    expect(land[2]).toBeGreaterThan(800);
    expect(ofKind(events, EV_SPLASH)).toHaveLength(0);
    expect(b.state).toBe(ST_REST);
    expect(b.x).toBeGreaterThan(800);
  });

  it("roll a slow ball back down", () => {
    const w = started(island);
    const b = place(w, 0, 480, 360, 330);
    const { events } = settle(w, b);
    expect(ofKind(events, EV_JUMP)).toHaveLength(0);
    expect(b.x).toBeLessThan(505);
  });

  it("are only a slope to a ball crossing from the side", () => {
    const w = started(island);
    const b = place(w, 0, 550, 200, 900, Math.PI / 2);
    const { events } = settle(w, b);
    expect(ofKind(events, EV_JUMP)).toHaveLength(0);
  });
});

describe("movers", () => {
  it("a slider pushes a resting ball, which then rolls (not from its own putt)", () => {
    const hole = testHole({
      features: [{ kind: "slider", from: [400, 200], to: [400, 520], length: 100, angle: 0, period: 4 }],
    });
    const w = started(hole, [0, 1]);
    const b = place(w, 1, 400, 400);
    const events = run(w, 240);
    expect(ofKind(events, EV_MOVER).length).toBeGreaterThan(0);
    expect(b.y).toBeGreaterThan(420);
    expect(b.own).toBe(0);
  });

  it("a spinner bats a ball away", () => {
    const hole = testHole({ features: [{ kind: "spinner", at: [600, 360], reach: 80, period: 2 }] });
    const w = started(hole, [0, 1]);
    const b = place(w, 1, 650, 360);
    const events = run(w, 120);
    expect(ofKind(events, EV_MOVER).length).toBeGreaterThan(0);
    expect(Math.hypot(b.x - 600, b.y - 360)).toBeGreaterThan(80 + BALL_RADIUS);
  });

  it("survive a ball pinched against a rail", () => {
    const hole = testHole({
      green: [BOX],
      cup: [80, 80],
      features: [{ kind: "spinner", at: [1130, 360], reach: 66, period: 1.5 }],
    });
    const w = started(hole, [0, 1]);
    const b = place(w, 1, 1185, 360);
    for (let i = 0; i < 600; i++) {
      stepWorld(w);
      expect(Number.isFinite(b.x + b.y + b.vx + b.vy)).toBe(true);
      expect(speed(b)).toBeLessThanOrEqual(TUNE.maxSpeed + 1e-9);
    }
  });
});

describe("bumpers", () => {
  it("kick a slow ball away at no less than the kick speed", () => {
    const hole = testHole({ features: [{ kind: "bumper", at: [400, 360] }] });
    const w = started(hole);
    const b = place(w, 0, 300, 360, 250);
    for (let i = 0; i < 120; i++) {
      stepWorld(w);
      if (ofKind(w.events, EV_BUMPER).length) break;
    }
    expect(ofKind(w.events, EV_BUMPER)).toHaveLength(1);
    expect(b.vx).toBeLessThan(0);
    expect(speed(b)).toBeGreaterThan(TUNE.bumperKick - 10);
  });
});

describe("the cup", () => {
  const cupHole = testHole({ cup: [600, 360] });

  it("takes a slow ball", () => {
    const w = started(cupHole);
    const b = place(w, 0, 540, 360, 150);
    b.strokes = 1;
    const { events } = settle(w, b);
    expect(ofKind(events, EV_HOLED)).toEqual([[EV_HOLED, 0, 1]]);
    expect(b.state).toBe(ST_HOLED);
    expect(b.why).toBe(FIN_HOLED);
  });

  it("takes a slow ball from the rim, but lets a fast one lip out", () => {
    const w = started(cupHole);
    const b = place(w, 0, 540, 360 + 14, 200);
    settle(w, b);
    expect(b.state).toBe(ST_HOLED);
    const f = started(cupHole);
    const fast = place(f, 0, 400, 360, 1000);
    const { events } = settle(f, fast);
    expect(fast.state).toBe(ST_REST);
    expect(ofKind(events, EV_LIP)).toHaveLength(1);
  });

  it("counts a ball knocked in by another, with its own strokes", () => {
    const w = started(cupHole, [0, 1]);
    const k = place(w, 1, 570, 360);
    k.strokes = 2;
    const a = place(w, 0, 500, 360, 260);
    const events = [...settle(w, a).events, ...settle(w, k).events];
    expect(ofKind(events, EV_HOLED)).toEqual([[EV_HOLED, 1, 2]]);
  });
});

describe("ball on ball", () => {
  it("passes momentum on, with bumping on", () => {
    const w = started(OPEN, [0, 1]);
    const a = place(w, 0, 300, 360, 600);
    const b = place(w, 1, 400, 360);
    let before = 0;
    for (let i = 0; i < 60; i++) {
      before = a.vx;
      stepWorld(w);
      if (ofKind(w.events, EV_BALL).length) break;
    }
    expect(ofKind(w.events, EV_BALL)).toHaveLength(1);
    expect(b.state).toBe(ST_ROLL);
    expect(b.own).toBe(0);
    expect(b.vx).toBeGreaterThan(before * 0.85);
    expect(a.vx).toBeLessThan(before * 0.1);
    expect(a.vx + b.vx).toBeLessThanOrEqual(before + 1e-9);
    expect(a.vx + b.vx).toBeGreaterThan(before * 0.95);
  });

  it("passes through, with bumping off", () => {
    const w = started(OPEN, [0, 1], false);
    const a = place(w, 0, 300, 360, 600);
    const b = place(w, 1, 400, 360);
    const { events } = settle(w, a);
    expect(ofKind(events, EV_BALL)).toHaveLength(0);
    expect(a.x).toBeGreaterThan(450);
    expect([b.x, b.y, b.state]).toEqual([400, 360, ST_REST]);
  });

  it("never hits a ball on the tee pad", () => {
    const w = started(OPEN, [0, 1]);
    putt(w, 0, 0, 0.5);
    const { events } = settle(w, w.balls[0]!);
    expect(ofKind(events, EV_BALL)).toHaveLength(0);
    expect(w.balls[1]!.state).toBe(ST_TEE);
    expect([w.balls[1]!.x, w.balls[1]!.y]).toEqual([100, 360]);
  });

  it("eases resting balls apart", () => {
    const w = started(OPEN, [0, 1]);
    place(w, 0, 400, 360);
    place(w, 1, 405, 360);
    run(w, 60);
    expect(w.balls[1]!.x - w.balls[0]!.x).toBeGreaterThanOrEqual(2 * BALL_RADIUS - 1e-9);
  });
});

describe("putting", () => {
  it("is refused before go, while moving, after the clock, after holing", () => {
    const w = newWorld(OPEN, [0, 1]);
    expect(puttProblem(w, 0)).toBe("The hole opens in a moment");
    expect(putt(w, 0, 0, 1)).toBe(false);
    expect(puttProblem(w, 5)).toBe("You're watching this hole");
    run(w, w.go);
    expect(canPutt(w, 0)).toBe(true);
    expect(putt(w, 0, 0, 0.3)).toBe(true);
    expect(puttProblem(w, 0)).toBe("Your ball is still moving");
    expect(putt(w, 0, 0, 0.3)).toBe(false);
    expect(putt(w, 1, Number.NaN, 0.3)).toBe(false);
    w.balls[1]!.state = ST_HOLED;
    expect(puttProblem(w, 1)).toBe("You've holed out");
    w.tick = w.end;
    settle(w, w.balls[0]!);
    expect(puttProblem(w, 0)).toBe("Time's up");
  });

  it("clamps power and counts the stroke", () => {
    const w = started(OPEN);
    putt(w, 0, 0, 5);
    expect(speed(w.balls[0]!)).toBeCloseTo(TUNE.puttSpeed, 6);
    expect(w.balls[0]!.strokes).toBe(1);
    expect(w.events).toEqual([[1, 0, 1]]);
  });
});

describe("limits", () => {
  it("the stroke limit puts a ball out, with the penalty score", () => {
    const hole = testHole({ strokeLimit: 2 });
    const w = started(hole);
    const b = w.balls[0]!;
    putt(w, 0, 0, 0.2);
    settle(w, b);
    expect(b.state).not.toBe(ST_OUT);
    putt(w, 0, 0, 0.2);
    const { events } = settle(w, b);
    expect(b.state).toBe(ST_OUT);
    expect(b.why).toBe(FIN_STROKES);
    expect(ofKind(events, EV_OUT)).toEqual([[EV_OUT, 0, FIN_STROKES]]);
    expect(holeScore(w, b)).toBe(2 + PENALTY_STROKES);
    expect(puttProblem(w, 0)).toBe("You're out of strokes");
  });

  it("the clock puts resting balls out at once, and a rolling one when it stops", () => {
    const cupHole = testHole({ cup: [1000, 360] });
    const w = started(cupHole, [0, 1, 2]);
    w.end = w.tick + 30;
    run(w, 25);
    putt(w, 1, Math.PI / 2, 0.8);
    place(w, 2, 900, 360, 320).own = 1;
    run(w, 5);
    expect(w.balls[0]!.state).toBe(ST_OUT);
    expect(w.balls[0]!.why).toBe(FIN_TIME);
    expect(w.balls[0]!.done).toBe(w.end);
    expect(w.balls[1]!.state).toBe(ST_ROLL);
    settle(w, w.balls[1]!);
    expect(w.balls[1]!.state).toBe(ST_OUT);
    expect(w.balls[1]!.done).toBeGreaterThan(w.end);
    settle(w, w.balls[2]!);
    // Rolling when time ran out, and it dropped: it counts.
    expect(w.balls[2]!.state).toBe(ST_HOLED);
    expect(isOver(w)).toBe(true);
    expect(timeUsed(w, w.balls[0]!)).toBe(w.end - w.go);
  });

  it("isOver waits for every ball; timeUsed counts from go", () => {
    const cupHole = testHole({ cup: [400, 360] });
    const w = started(cupHole, [0, 1]);
    run(w, 30);
    putt(w, 0, 0, 0.4);
    settle(w, w.balls[0]!);
    expect(w.balls[0]!.state).toBe(ST_HOLED);
    expect(isOver(w)).toBe(false);
    expect(timeUsed(w, w.balls[0]!)).toBe(w.balls[0]!.done - w.go);
    expect(timeUsed(w, w.balls[0]!)).toBeGreaterThan(30);
    retire(w, 1);
    expect(w.balls[1]!.why).toBe(FIN_AWAY);
    expect(holeScore(w, w.balls[1]!)).toBe(cupHole.strokeLimit + PENALTY_STROKES);
    expect(isOver(w)).toBe(true);
  });

  it("a ball waiting to be put back when time runs out is out", () => {
    const pond = testHole({ features: [{ kind: "water", shape: rect(400, 300, 100, 120) }] });
    const w = started(pond);
    putt(w, 0, 0, 0.5);
    while (w.balls[0]!.state !== ST_WAIT) stepWorld(w);
    w.end = w.tick + 1;
    stepWorld(w);
    expect(w.balls[0]!.why).toBe(FIN_TIME);
  });
});

describe("determinism", () => {
  function play(w: World, seed: number, ticks: number): void {
    const rng = mulberry32(seed);
    for (let i = 0; i < ticks; i++) {
      for (let s = 0; s < 4; s++) if (canPutt(w, s) && rng() < 0.03) putt(w, s, rng() * 6.283, rng());
      stepWorld(w);
      w.events.length = 0;
    }
  }

  it("the same putts give the same world, twice and through a clone", () => {
    for (let h = 0; h < COURSE.holes.length; h++) {
      const a = newWorld(holeAt(h), [0, 1, 2, 3]);
      const b = newWorld(holeAt(h), [0, 1, 2, 3]);
      play(a, 7 + h, 900);
      play(b, 7 + h, 900);
      expect(JSON.stringify(a.balls)).toBe(JSON.stringify(b.balls));
      const c = cloneWorld(a);
      const d = copyWorld(a, newWorld(holeAt(h), []));
      play(a, 99, 400);
      play(c, 99, 400);
      play(d, 99, 400);
      expect(JSON.stringify(c.balls)).toBe(JSON.stringify(a.balls));
      expect(JSON.stringify(d.balls)).toBe(JSON.stringify(a.balls));
    }
  });
});

describe("fuzz", () => {
  it("keeps every number finite and every ball in bounds, and every ball comes to rest", () => {
    for (let h = 0; h < COURSE.holes.length; h++) {
      for (const bump of [true, false]) {
        const hole = holeAt(h);
        const w = newWorld(hole, [0, 1, 2, 3, 4, 5], { bump, record: false });
        w.end = w.go + 100_000;
        const rng = mulberry32(1000 + h * 2 + (bump ? 1 : 0));
        for (let i = 0; i < 4000; i++) {
          if (i < 3000) {
            for (let s = 0; s < 6; s++) {
              // Keep them putting: no stroke limit here.
              const b = w.balls[s]!;
              if (b.strokes >= hole.strokeLimit - 1) b.strokes = 0;
              if (canPutt(w, s) && rng() < 0.05) putt(w, s, rng() * 6.283, rng());
            }
          }
          stepWorld(w);
          for (const b of w.balls) {
            if (!b) continue;
            for (const v of [b.x, b.y, b.z, b.vx, b.vy, b.vz]) expect(Number.isFinite(v)).toBe(true);
            if (b.state === ST_REST || b.state === ST_TEE || b.state === ST_ROLL) {
              expect(b.x >= 0 && b.x <= WORLD_W && b.y >= 0 && b.y <= WORLD_H).toBe(true);
              expect(onGreen(hole, b.x, b.y)).toBe(true);
            }
          }
        }
        expect(anyMoving(w)).toBe(false);
      }
    }
  });
});
