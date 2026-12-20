import { PI } from "@warrick/kit/shared/dmath";
import { mulberry32, type Rng } from "@warrick/kit/shared/rng";
import { describe, expect, test } from "vitest";
import { BALL_R, CUSHIONS, PHYS, POCKETS, TABLE_H, TABLE_W, TICK_HZ } from "../src/shared/constants";
import { ShotSim, ballsHash, outcomeHash, rackBalls, runShot, shotSpeed, traceAim, type SimEvent } from "../src/shared/sim";
import { BALL_COUNT, CUE, type Balls, type Shot } from "../src/shared/types";
import simSource from "../src/shared/sim.ts?raw";
import constantsSource from "../src/shared/constants.ts?raw";

const D = 2 * BALL_R;

/** A table with only the balls given, at the positions given. */
function table(at: Record<number, [number, number]>): Balls {
  const balls: Balls = [];
  for (let i = 0; i < BALL_COUNT; i++) {
    const p = at[i];
    balls.push(p ? { x: p[0], y: p[1], on: true } : { x: 0, y: 0, on: false });
  }
  return balls;
}

function shot(angle: number, power: number, spinY = 0, spinX = 0): Shot {
  return { angle, power, spinX, spinY };
}

/** Steps a sim to rest, handing each tick's events to `each`. */
function run(sim: ShotSim, each?: (sim: ShotSim, events: SimEvent[]) => void): ShotSim {
  while (sim.step()) each?.(sim, sim.events);
  each?.(sim, sim.events);
  return sim;
}

/** The angle of the way from (x0, y0) to (x1, y1). */
function toward(x0: number, y0: number, x1: number, y1: number): number {
  return Math.atan2(y1 - y0, x1 - x0);
}

function angleBetween(ax: number, ay: number, bx: number, by: number): number {
  const c = (ax * bx + ay * by) / Math.hypot(ax, ay) / Math.hypot(bx, by);
  return (Math.acos(Math.max(-1, Math.min(1, c))) * 180) / PI;
}

// The edge of the play area: the cushions in order, each pocket closed off across its throat.
const LOOP = CUSHIONS.flat();

function insideLoop(x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = LOOP.length - 1; i < LOOP.length; j = i++) {
    const a = LOOP[i];
    const b = LOOP[j];
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function distToSegment(x: number, y: number, a: { x: number; y: number }, b: { x: number; y: number }): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - a.x - t * dx, y - a.y - t * dy);
}

/** A ball centre that's on the table: inside the cushions, and no nearer any of them than a ball's radius. */
function inPlay(x: number, y: number, slack = 1e-6): boolean {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !insideLoop(x, y)) return false;
  for (const line of CUSHIONS) {
    for (let k = 0; k < line.length - 1; k++) if (distToSegment(x, y, line[k], line[k + 1]) < BALL_R - slack) return false;
  }
  return true;
}

/** Every ball on the table is in play, none overlaps another by more than a hair, and nothing is NaN. */
function sane(balls: { x: number; y: number; on: boolean }[]): string | null {
  for (let i = 0; i < balls.length; i++) {
    const b = balls[i];
    if (!Number.isFinite(b.x) || !Number.isFinite(b.y)) return `ball ${i} is NaN`;
    if (!b.on) continue;
    if (!inPlay(b.x, b.y)) return `ball ${i} is off the table at ${b.x}, ${b.y}`;
    for (let j = i + 1; j < balls.length; j++) {
      const o = balls[j];
      if (o.on && Math.hypot(o.x - b.x, o.y - b.y) < D - 1e-6) return `balls ${i} and ${j} overlap`;
    }
  }
  return null;
}

/** A random layout: up to every ball, anywhere on the table that's clear of the others, the cushions and the pockets. */
function randomLayout(rng: Rng, count = BALL_COUNT): Balls {
  const balls = table({});
  for (let i = 0; i < count; i++) {
    for (let tries = 0; tries < 200; tries++) {
      const x = BALL_R + rng() * (TABLE_W - D);
      const y = BALL_R + rng() * (TABLE_H - D);
      if (!inPlay(x, y, -0.5)) continue;
      if (POCKETS.some((p) => Math.hypot(x - p.x, y - p.y) < p.r + 1)) continue;
      if (balls.some((b) => b.on && Math.hypot(b.x - x, b.y - y) < D + 0.5)) continue;
      balls[i] = { x, y, on: true };
      break;
    }
  }
  balls[CUE].on = true;
  if (balls[CUE].x === 0) balls[CUE] = { x: 250, y: 250, on: !balls.some((b) => b.on && Math.hypot(b.x - 250, b.y - 250) < D) };
  return balls;
}

function randomShot(rng: Rng): Shot {
  return { angle: rng() * 2 * PI - PI, power: rng(), spinX: rng() * 2 - 1, spinY: rng() * 2 - 1 };
}

describe("determinism", () => {
  test("the sim uses only arithmetic that every engine rounds the same", () => {
    for (const src of [simSource, constantsSource]) {
      const code = src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
      expect(code).not.toMatch(/Math\.(?!sqrt\b|abs\b|min\b|max\b|floor\b|round\b|imul\b)\w+/);
      expect(code).not.toMatch(/\*\*/);
      expect(code).not.toMatch(/\bDate\b|performance\.|crypto\./);
    }
  });

  test("the same shot gives the same bits twice, and stepping it gives what runShot gives", () => {
    const rng = mulberry32(5);
    for (let k = 0; k < 40; k++) {
      const balls = k % 4 === 0 ? rackBalls(rng) : randomLayout(rng);
      const s = randomShot(rng);
      const a = runShot(balls, s);
      const b = runShot(balls, s);
      expect(outcomeHash(a)).toBe(outcomeHash(b));
      const sim = run(new ShotSim(balls, s));
      expect(outcomeHash(sim.outcome())).toBe(outcomeHash(a));
      expect(sim.tick).toBe(a.ticks);
    }
  });

  test("the sim doesn't change the balls it's given", () => {
    const balls = rackBalls(mulberry32(1));
    const before = ballsHash(balls);
    runShot(balls, shot(0, 1));
    expect(ballsHash(balls)).toBe(before);
  });

  // If the physics, the table or the rack change on purpose, put the new hashes here; otherwise
  // this failing means the sim stopped being deterministic.
  test("recorded shots hash the same", () => {
    const rack = rackBalls(mulberry32(1));
    expect(ballsHash(rack)).toBe(GOLDEN.rack);
    expect(outcomeHash(runShot(rack, shot(0, 1)))).toBe(GOLDEN.break);
    expect(outcomeHash(runShot(rackBalls(mulberry32(2)), shot(0.03, 0.9, -0.4, 0.5)))).toBe(GOLDEN.spunBreak);
    const rng = mulberry32(77);
    const hashes: string[] = [];
    let balls = randomLayout(rng);
    for (let k = 0; k < 6; k++) {
      const o = runShot(balls, randomShot(rng));
      hashes.push(outcomeHash(o));
      balls = o.balls;
      if (!balls[CUE].on) balls[CUE] = { x: 250, y: 250, on: true };
    }
    expect(hashes.join(" ")).toBe(GOLDEN.layout);
  });
});

describe("ball on ball", () => {
  test("a head-on hit passes the speed on and the cue ball stops", () => {
    const sim = new ShotSim(table({ 0: [300, 250], 3: [400, 250] }), shot(0, 0.6));
    let before = 0;
    let after: { cue: number; obj: number } | null = null;
    run(sim, (s, events) => {
      const v = s.view();
      if (!after && events.some((e) => e.kind === "ball"))
        after = { cue: Math.hypot(v[0].vx, v[0].vy), obj: Math.hypot(v[3].vx, v[3].vy) };
      if (!after) before = v[0].vx;
    });
    expect(after).not.toBeNull();
    // The cue ball was still sliding, so it stops nearly dead (any roll it picked up comes later).
    expect(after!.obj).toBeGreaterThan(0.9 * before);
    expect(after!.obj).toBeLessThan(1.01 * before);
    expect(after!.cue).toBeLessThan(0.05 * before);
  });

  test("a cut sends the two balls off about 90° apart, the object ball along the line of centres", () => {
    for (const cutDeg of [20, 30, 45, 60, 75]) {
      const offset = D * Math.sin((cutDeg * PI) / 180);
      const balls = table({ 0: [300, 250], 5: [600, 250 + offset] });
      const aim = traceAim(balls, 0);
      expect(aim.ball).toBe(5);
      const sim = new ShotSim(balls, shot(0, 0.5));
      let seen = false;
      run(sim, (s, events) => {
        if (seen || !events.some((e) => e.kind === "ball")) return;
        seen = true;
        const v = s.view();
        // Not quite 90°: the hit isn't perfectly elastic, so the cue ball keeps a little of its
        // speed along the line of centres (most visible on a nearly full hit).
        expect(Math.abs(angleBetween(v[0].vx, v[0].vy, v[5].vx, v[5].vy) - 90)).toBeLessThan(4);
        expect(angleBetween(v[5].vx, v[5].vy, aim.objDir!.x, aim.objDir!.y)).toBeLessThan(0.01);
        expect(angleBetween(v[5].vx, v[5].vy, 1, 0)).toBeCloseTo(cutDeg, 1);
      });
      expect(seen).toBe(true);
    }
  });

  test("touching and frozen balls neither stick nor fly apart", () => {
    // The cue ball frozen to a ball that's frozen to a third, along the line of the shot: the
    // last one takes nearly all the speed (it's a chain of hits).
    const line = run(new ShotSim(table({ 0: [300, 250], 1: [300 + D, 250], 2: [300 + 2 * D, 250] }), shot(0, 0.2))).outcome();
    expect(sane(line.balls)).toBeNull();
    expect(line.balls[2].x).toBeGreaterThan(line.balls[1].x + 100);
    expect(line.balls[1].x - line.balls[0].x).toBeLessThan(80);
    // A ball resting against a cushion, hit into it.
    const rail = runShot(table({ 0: [300, 100], 4: [300, BALL_R] }), shot(-PI / 2, 0.5));
    expect(sane(rail.balls)).toBeNull();
    expect(rail.railAfterHit).toBe(true);
    // Balls a hair too close to start with are pushed apart, and the shot goes on.
    const hair = runShot(table({ 0: [300, 250], 6: [300 + D - 1e-4, 250] }), shot(0, 0.3));
    expect(sane(hair.balls)).toBeNull();
    expect(hair.firstHit).toBe(6);
    // A ball sitting still against two others and a cushion while something else moves.
    const corner = runShot(table({ 0: [200, 300], 1: [BALL_R, 250], 2: [BALL_R, 250 + D], 3: [BALL_R + D, 250] }), shot(PI, 0.8));
    expect(sane(corner.balls)).toBeNull();
  });
});

describe("cushions", () => {
  test("a ball comes off a cushion at about the mirrored angle, slower", () => {
    for (const deg of [20, 35, 45, 60, 75]) {
      const a = (-deg * PI) / 180;
      const sim = new ShotSim(table({ 0: [300, 250] }), shot(a, 0.5));
      let before = { x: 0, y: 0 };
      let after: { x: number; y: number } | null = null;
      run(sim, (s, events) => {
        const v = s.view()[0];
        if (!after && events.some((e) => e.kind === "cushion")) after = { x: v.vx, y: v.vy };
        if (!after) before = { x: v.vx, y: v.vy };
      });
      expect(after).not.toBeNull();
      // It hit the top cushion: the mirror image of its way in is (x, −y).
      expect(angleBetween(after!.x, after!.y, before.x, -before.y)).toBeLessThan(12);
      expect(after!.y).toBeGreaterThan(0);
      expect(Math.hypot(after!.x, after!.y)).toBeLessThan(Math.hypot(before.x, before.y));
      expect(Math.hypot(after!.x, after!.y)).toBeGreaterThan(0.7 * Math.hypot(before.x, before.y));
    }
  });

  test("side spin throws the cue ball to the shooter's side off a cushion", () => {
    const off = (spinX: number): number => {
      const sim = new ShotSim(table({ 0: [600, 250] }), shot(0, 0.5, 0, spinX));
      let vy: number | null = null;
      run(sim, (s, events) => {
        if (vy === null && events.some((e) => e.kind === "cushion")) {
          const v = s.view()[0];
          vy = v.vy / Math.abs(v.vx);
        }
      });
      return vy!;
    };
    // Shooting along +x on screen (y down), the shooter's right is +y.
    expect(off(1)).toBeGreaterThan(0.2);
    expect(off(-1)).toBeLessThan(-0.2);
    expect(Math.abs(off(0))).toBeLessThan(1e-9);
    expect(off(0.5)).toBeGreaterThan(0.08);
    expect(off(0.5)).toBeLessThan(off(1));
  });
});

describe("follow, draw and stun", () => {
  /**
   * The cue ball sent straight up the table into a ball that drops in the top side pocket: how
   * far it ends up past the point of contact (forward is positive), and how far back it ever
   * came. A cue ball that follows the object ball in counts as far forward.
   */
  function after(spinY: number, power = 0.5, cueY = 420): { end: number; back: number } {
    const sim = new ShotSim(table({ 0: [500, cueY], 7: [500, 250] }), shot(-PI / 2, power, spinY));
    const contact = 250 + D;
    let back = 0;
    let hit = false;
    run(sim, (s, events) => {
      hit ||= events.some((e) => e.kind === "ball");
      if (hit) back = Math.max(back, s.view()[CUE].y - contact);
    });
    const o = sim.outcome();
    expect(o.potted[0]).toBe(7);
    return { end: o.balls[CUE].on ? contact - o.balls[CUE].y : 1000, back };
  }

  test("with no spin the cue ball roughly stops where it hit (a stun)", () => {
    const stun = after(0);
    expect(Math.abs(stun.end)).toBeLessThan(40);
    expect(stun.back).toBeLessThan(5);
  });

  test("follow rolls the cue ball on through", () => {
    expect(after(1).end).toBeGreaterThan(100);
    expect(after(0.5).end).toBeGreaterThan(after(0).end + 30);
  });

  test("draw brings it back", () => {
    expect(after(-1).back).toBeGreaterThan(150);
    expect(after(-0.5).back).toBeGreaterThan(60);
    expect(after(-0.5).back).toBeLessThan(after(-1).back);
  });

  test("a soft centre-ball shot from far away has rolled by the time it hits, so it follows a little", () => {
    expect(after(0, 0.35, TABLE_H - BALL_R - 5).end).toBeGreaterThan(15);
  });
});

describe("pockets", () => {
  /** The object ball, `back` from the pocket's mouth along a line `off` degrees from straight in, and the cue ball 150 behind it on the same line. */
  function intoPocket(k: number, off: number, back = 250, offset = 0, power = 0.35) {
    const p = POCKETS[k];
    const a = Math.atan2(p.uy, p.ux) + (off * PI) / 180;
    // The line ends at the middle of the mouth, shifted sideways by `offset`.
    const ex = p.mx - Math.sin(a) * offset;
    const ey = p.my + Math.cos(a) * offset;
    const ox = ex - Math.cos(a) * back;
    const oy = ey - Math.sin(a) * back;
    const cx = ox - Math.cos(a) * 150;
    const cy = oy - Math.sin(a) * 150;
    return runShot(table({ 0: [cx, cy], 9: [ox, oy] }), shot(a, power));
  }

  test("a ball sent cleanly at each pocket drops in it", () => {
    for (let k = 0; k < 6; k++) {
      const offs = k === 1 || k === 4 ? [-45, -30, 0, 30, 45] : [-30, -15, 0, 15, 30];
      for (const off of offs) {
        for (const power of [0.25, 0.5, 0.75, 1]) {
          const o = intoPocket(k, off, 250, 0, power);
          expect({ k, off, power, potted: o.potted, pockets: o.pockets }).toEqual({ k, off, power, potted: [9], pockets: [k] });
        }
      }
    }
  });

  test("a slightly off-line ball still drops; a badly off-line one doesn't", () => {
    for (const k of [0, 1, 2, 3, 4, 5]) {
      for (const offset of [-8, 8]) expect(intoPocket(k, 0, 250, offset).pockets).toEqual([k]);
      for (const offset of [-24, 24]) expect(intoPocket(k, 0, 250, offset).pockets).not.toContain(k);
    }
  });

  test("a side pocket takes a ball from a wide range of angles but not from along the rail", () => {
    for (const off of [-55, 55]) expect(intoPocket(1, off, 150).pockets).toEqual([1]);
    for (const off of [-75, 75]) expect(intoPocket(4, off, 150, 0, 0.5).pockets).not.toContain(4);
    // Rolling along the top rail past the middle pocket, it stays up (and runs on to the corner).
    const along = runShot(table({ 0: [200, BALL_R + 0.01], 9: [300, BALL_R + 0.01] }), shot(0, 0.5));
    expect(along.pockets).not.toContain(1);
  });

  test("a ball rolling along a cushion into a corner drops", () => {
    // [pocket, cue ball, object ball, angle]: the object ball touching the cushion, the cue ball behind it.
    for (const [k, cx, cy, ox, oy, angle] of [
      [0, 400, BALL_R, 300, BALL_R, PI],
      [2, 600, BALL_R, 700, BALL_R, 0],
      [3, BALL_R, 200, BALL_R, 300, PI / 2],
      [5, TABLE_W - BALL_R, 100, TABLE_W - BALL_R, 200, PI / 2],
      [5, 600, TABLE_H - BALL_R, 700, TABLE_H - BALL_R, 0],
    ] as const) {
      const o = runShot(table({ 0: [cx, cy], 9: [ox, oy] }), shot(angle, 0.4));
      expect({ k, potted: o.potted, pockets: o.pockets }).toEqual({ k, potted: [9], pockets: [k] });
    }
  });

  test("a potted cue ball is reported, in the order the balls dropped", () => {
    const scratch = runShot(table({ 0: [500, 250] }), shot(toward(500, 250, POCKETS[2].x, POCKETS[2].y), 0.5));
    expect(scratch.potted).toEqual([CUE]);
    expect(scratch.pockets).toEqual([2]);
    expect(scratch.balls[CUE].on).toBe(false);
    expect(scratch.firstHit).toBeNull();
    // A follow shot straight at a corner: the object ball drops, then the cue ball follows it in.
    const follow = runShot(table({ 0: [800, 300], 12: [880, 380] }), shot(PI / 4, 0.5, 1));
    expect(follow.firstHit).toBe(12);
    expect(follow.potted).toEqual([12, CUE]);
    expect(follow.pockets).toEqual([5, 5]);
    expect(follow.balls[12].on).toBe(false);
  });
});

describe("the outcome", () => {
  test("firstHit and railAfterHit", () => {
    // Straight into a ball that runs on into the end cushion.
    const a = runShot(table({ 0: [300, 250], 4: [500, 250], 11: [500, 400] }), shot(0, 0.5));
    expect(a.firstHit).toBe(4);
    expect(a.railAfterHit).toBe(true);
    expect(a.potted).toEqual([]);
    // A nudge: nothing reaches a cushion.
    const b = runShot(table({ 0: [460, 250], 4: [500, 250] }), shot(0, 0));
    expect(b.firstHit).toBe(4);
    expect(b.railAfterHit).toBe(false);
    // Off a cushion first, then into a ball: the first rail doesn't count, but the ball goes on to one.
    const c = runShot(table({ 0: [300, 250], 4: [500, 250] }), shot(toward(300, 250, 400, 0), 0.6));
    expect(c.firstHit).toBe(4);
    // Missing everything: a rail but no hit.
    const d = runShot(table({ 0: [300, 250], 4: [500, 400] }), shot(-PI / 2, 0.5));
    expect(d.firstHit).toBeNull();
    expect(d.railAfterHit).toBe(false);
    // The first ball the cue ball touches is the one nearer along its path, even if another is
    // nearer the cue ball.
    const e = runShot(table({ 0: [300, 250], 4: [600, 250], 5: [300, 300] }), shot(0, 0.5));
    expect(e.firstHit).toBe(4);
  });

  test("events: a strike first, then hits, cushions and pots on the ticks they happen", () => {
    const sim = new ShotSim(table({ 0: [800, 300], 12: [880, 380] }), shot(PI / 4, 0.5, 1));
    const events: SimEvent[] = [];
    run(sim, (_s, evs) => events.push(...evs));
    expect(events[0]).toMatchObject({ tick: 0, kind: "strike", a: 0, b: -1 });
    expect(events[0].speed).toBeCloseTo(shotSpeed(0.5));
    const kinds = events.map((e) => `${e.kind}:${e.a}:${e.b}`);
    expect(kinds).toContain("ball:0:12");
    expect(kinds.filter((k) => k.startsWith("pot"))).toEqual(["pot:12:5", "pot:0:5"]);
    for (let k = 1; k < events.length; k++) expect(events[k].tick).toBeGreaterThanOrEqual(events[k - 1].tick);
    const pot = events.find((e) => e.kind === "pot")!;
    const view = sim.view();
    expect(view[12].pocket).toBe(5);
    expect(view[12].potTick).toBe(pot.tick);
    expect(view[12].on).toBe(false);
  });
});

describe("the break", () => {
  test("spreads the rack and settles in time, for many racks", () => {
    let totalTicks = 0;
    let totalMoved = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const rack = rackBalls(mulberry32(seed));
      const o = runShot(rack, shot(((seed % 7) - 3) * 0.004, 1, 0, 0));
      expect(o.ticks).toBeLessThan(10 * TICK_HZ);
      expect(o.firstHit).not.toBeNull();
      expect(sane(o.balls)).toBeNull();
      // Most of the rack has moved well away from where it was.
      let moved = 0;
      for (let i = 1; i < BALL_COUNT; i++)
        if (!o.balls[i].on || Math.hypot(o.balls[i].x - rack[i].x, o.balls[i].y - rack[i].y) > 80) moved++;
      expect(moved).toBeGreaterThanOrEqual(3);
      totalMoved += moved;
      totalTicks += o.ticks;
    }
    expect(totalMoved / 60).toBeGreaterThan(9);
    expect(totalTicks / 60).toBeGreaterThan(2.5 * TICK_HZ);
  });

  test("the rack: the eight in the middle, a solid and a stripe on the back corners, neighbours touching", () => {
    for (let seed = 1; seed <= 20; seed++) {
      const r = rackBalls(mulberry32(seed));
      expect(r.length).toBe(BALL_COUNT);
      expect(r.every((b) => b.on)).toBe(true);
      expect(r[0]).toMatchObject({ x: 250, y: 250 });
      const third = 750 + 2 * D * (Math.sqrt(3) / 2);
      expect(r[8].x).toBeCloseTo(third, 9);
      expect(r[8].y).toBeCloseTo(250, 9);
      const back = r.map((b, i) => ({ b, i })).filter(({ b }) => Math.abs(b.x - (750 + 4 * D * (Math.sqrt(3) / 2))) < 1e-6);
      const corners = back.filter(({ b }) => Math.abs(b.y - 250) > 1.5 * D).map(({ i }) => i);
      expect(corners.length).toBe(2);
      expect(corners.filter((i) => i < 8).length).toBe(1);
      expect(corners.filter((i) => i > 8).length).toBe(1);
      const front = r.findIndex((b, i) => i > 0 && b.x === 750);
      expect(r[front].y).toBe(250);
      // Every ball touches its neighbours, none overlaps.
      for (let i = 1; i < BALL_COUNT; i++) {
        let touching = 0;
        for (let j = 1; j < BALL_COUNT; j++) {
          if (i === j) continue;
          const d = Math.hypot(r[i].x - r[j].x, r[i].y - r[j].y);
          expect(d).toBeGreaterThan(D - 1e-9);
          if (d < D + 1e-9) touching++;
        }
        expect(touching).toBeGreaterThanOrEqual(2);
      }
    }
    expect(ballsHash(rackBalls(mulberry32(3)))).not.toBe(ballsHash(rackBalls(mulberry32(4))));
  });
});

describe("the aiming guide", () => {
  test("agrees with the sim's first contact over many random layouts", () => {
    const rng = mulberry32(31);
    let balls = 0;
    let checked = 0;
    for (let k = 0; k < 1500; k++) {
      const layout = randomLayout(rng, 1 + Math.floor(rng() * BALL_COUNT));
      const angle = rng() * 2 * PI - PI;
      const aim = traceAim(layout, angle);
      // Skip a near miss that a hair's change of angle would turn into a hit (or the other way).
      const near = [traceAim(layout, angle - 1e-6), traceAim(layout, angle + 1e-6)];
      if (near.some((n) => n.hit !== aim.hit || n.ball !== aim.ball || n.pocket !== aim.pocket)) continue;
      const sim = new ShotSim(layout, shot(angle, 1));
      let first: SimEvent | undefined;
      let at = { x: 0, y: 0 };
      while (!first && !sim.done) {
        sim.step();
        first = sim.events.find((e) => e.kind !== "strike" && (e.a === CUE || e.b === CUE));
        if (first) at = sim.view()[CUE];
      }
      expect(first).toBeDefined();
      if (aim.hit === "ball") {
        balls++;
        expect(first).toMatchObject({ kind: "ball", a: CUE, b: aim.ball });
        expect(sim.outcome().firstHit).toBe(aim.ball);
      } else if (aim.hit === "pocket") {
        expect(first).toMatchObject({ kind: "pot", a: CUE, b: aim.pocket });
        expect(Math.hypot(at.x - aim.x, at.y - aim.y)).toBeLessThan(1e-6);
      } else expect(first!.kind).toBe("cushion");
      checked++;
    }
    expect(checked).toBeGreaterThan(1400);
    expect(balls).toBeGreaterThan(250);
  });

  test("gives the contact point, and the two balls' ways off on the tangent line", () => {
    const head = traceAim(table({ 0: [300, 250], 5: [600, 250] }), 0);
    expect(head).toMatchObject({ hit: "ball", ball: 5, pocket: -1, x: 600 - D, y: 250, cueDir: null });
    expect(head.objDir!.x).toBeCloseTo(1, 12);
    const cut = traceAim(table({ 0: [300, 250], 5: [600, 263] }), 0);
    expect(cut.ball).toBe(5);
    expect(Math.hypot(cut.x - 600, cut.y - 263)).toBeCloseTo(D, 9);
    expect(cut.objDir!.x * cut.cueDir!.x + cut.objDir!.y * cut.cueDir!.y).toBeCloseTo(0, 12);
    expect(cut.cueDir!.y).toBeLessThan(0);
    // From where the shooter holds the cue ball, with ball in hand.
    const inHand = traceAim(table({ 0: [100, 100], 5: [600, 250] }), PI, { x: 700, y: 250 });
    expect(inHand).toMatchObject({ hit: "ball", ball: 5, x: 600 + D });
    const rail = traceAim(table({ 0: [300, 250] }), -PI / 4);
    expect(rail.hit).toBe("cushion");
    expect(rail.y).toBeCloseTo(BALL_R, 9);
    expect(rail.cueDir!.y).toBeGreaterThan(0);
    const pocket = traceAim(table({ 0: [500, 250] }), -PI / 2);
    expect(pocket).toMatchObject({ hit: "pocket", pocket: 1, ball: null });
  });
});

describe("robustness", () => {
  test("nothing tunnels at full power: not through a ball, a cushion or a jaw", () => {
    const rng = mulberry32(11);
    // From all over the table, at every angle, with a ball or two in the way; each tick checked.
    for (let k = 0; k < 400; k++) {
      const layout = k % 2 ? randomLayout(rng, 4) : randomLayout(rng, 1);
      const angle = (k / 400) * 2 * PI + rng() * 0.01;
      const sim = new ShotSim(layout, shot(angle, 1, rng() * 2 - 1, rng() * 2 - 1));
      run(sim, (s) => expect(sane(s.view())).toBeNull());
    }
  });

  test("full-power shots straight at each pocket's points and jaws stay on the table or drop", () => {
    for (let k = 0; k < 6; k++) {
      const p = POCKETS[k];
      for (let s = -40; s <= 40; s += 2) {
        // Aim at a spot across the mouth, from two places on the table.
        const tx = p.mx - p.uy * s;
        const ty = p.my + p.ux * s;
        for (const [fx, fy] of [
          [500, 250],
          [p.mx - p.ux * 120 + p.uy * 60, p.my - p.uy * 120 - p.ux * 60],
        ]) {
          const sim = new ShotSim(table({ 0: [fx, fy] }), shot(toward(fx, fy, tx, ty), 1));
          run(sim, (s2) => expect(sane(s2.view())).toBeNull());
        }
      }
    }
  });

  test("thousands of random shots on random tables never give NaN, a ball off the table, or run on", () => {
    const rng = mulberry32(2024);
    let balls = randomLayout(rng);
    let maxTicks = 0;
    for (let k = 0; k < 3000; k++) {
      // Mostly a shot on what the last one left (balls resting against balls and cushions).
      if (k % 25 === 0) balls = k % 50 === 0 ? rackBalls(rng) : randomLayout(rng, 2 + Math.floor(rng() * 14));
      if (!balls[CUE].on) balls = randomLayout(rng, 2 + Math.floor(rng() * 14));
      const s =
        k % 5 === 0
          ? { angle: rng() * 1000 - 500, power: rng() * 3 - 1, spinX: rng() * 4 - 2, spinY: rng() * 4 - 2 }
          : randomShot(rng);
      const o = runShot(balls, s);
      expect(sane(o.balls)).toBeNull();
      expect(o.ticks).toBeLessThanOrEqual(PHYS.maxTicks);
      expect(o.potted.length).toBe(o.pockets.length);
      for (const id of o.potted) expect(o.balls[id].on).toBe(false);
      maxTicks = Math.max(maxTicks, o.ticks);
      balls = o.balls;
    }
    expect(maxTicks).toBeLessThan(PHYS.maxTicks);
  });

  test("bad shots are clamped, and a shot with the cue ball off the table does nothing", () => {
    const balls = table({ 0: [300, 250], 3: [600, 250] });
    const wild = runShot(balls, { angle: NaN, power: Infinity, spinX: NaN, spinY: -Infinity });
    expect(sane(wild.balls)).toBeNull();
    expect(wild.firstHit).toBe(3);
    const gone = runShot(table({ 3: [600, 250] }), shot(0, 1));
    expect(gone.ticks).toBe(0);
    expect(gone.balls[3]).toMatchObject({ x: 600, y: 250, on: true });
  });
});

describe("feel", () => {
  test("the softest shot still goes somewhere; an ordinary one settles in a few seconds", () => {
    const soft = runShot(table({ 0: [300, 250] }), shot(0, 0));
    expect(soft.balls[CUE].x - 300).toBeGreaterThan(80);
    expect(soft.balls[CUE].x - 300).toBeLessThan(250);
    for (const power of [0.3, 0.5, 0.7]) {
      const o = runShot(table({ 0: [300, 250], 3: [600, 270], 10: [700, 150] }), shot(0, power));
      expect(o.ticks / TICK_HZ).toBeGreaterThan(1.5);
      expect(o.ticks / TICK_HZ).toBeLessThan(6);
    }
    expect(shotSpeed(0)).toBe(PHYS.minShot);
    expect(shotSpeed(1)).toBe(PHYS.maxShot);
    expect(shotSpeed(0.5)).toBeLessThan((PHYS.minShot + PHYS.maxShot) / 2);
  });
});

const GOLDEN = {
  rack: "d132e81f",
  break: "c594b677",
  spunBreak: "16ce14ca",
  layout: "a8267461 e153502e 5c098f69 d7707c8c 22e72fdd 3bcc91a1",
};
