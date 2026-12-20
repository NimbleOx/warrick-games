import { describe, expect, it } from "vitest";
import { BALL_RADIUS, CUP_RADIUS, TEE_PAD, TICK_HZ } from "../src/shared/constants";
import { COURSE, holeAt, holeById } from "../src/shared/course";
import {
  clearance,
  distToSegment,
  moverArms,
  onGreen,
  pointInShape,
  poseOf,
  rampAt,
  validateHole,
  ZONE_SLOPE,
  type Hole,
  type Pose,
} from "../src/shared/hole";
import {
  copyWorld,
  EV_BOOST,
  EV_JUMP,
  EV_TUNNEL_IN,
  isMoving,
  newWorld,
  putt,
  ST_HOLED,
  ST_REST,
  ST_TEE,
  stepWorld,
  type SimEvent,
  type World,
} from "../src/shared/sim";
import { after, canLie, distAt, distMap, holeOut, oneBall, POWERS, sweep, trial, type Trial } from "./courseTools";

// The course's own checks: what every hole must be (valid, holeable in par, no hopeless spot, fair
// movers) and that each shortcut built into a hole really pays. See CLAUDE.md ("The course").

const holes: Hole[] = COURSE.holes.map((_, i) => holeAt(i));
const DEG = Math.PI / 180;

describe("the course", () => {
  it("has nine valid holes with unique ids, three at each difficulty, gentlest first", () => {
    expect(holes.length).toBe(9);
    for (const h of COURSE.holes) expect(validateHole(h)).toEqual([]);
    expect(new Set(COURSE.holes.map((h) => h.id)).size).toBe(9);
    expect(new Set(COURSE.holes.map((h) => h.name)).size).toBe(9);
    // Each third stands on its own (a quick game plays one hole of each).
    expect(COURSE.holes.map((h) => h.difficulty)).toEqual([1, 1, 1, 2, 2, 2, 3, 3, 3]);
  });

  it("keeps limits in range", () => {
    for (const h of COURSE.holes) {
      expect(h.par, h.id).toBeGreaterThanOrEqual(2);
      expect(h.par, h.id).toBeLessThanOrEqual(4);
      expect(h.strokeLimit, h.id).toBeGreaterThanOrEqual(Math.max(6, h.par + 3));
      expect(h.strokeLimit, h.id).toBeLessThanOrEqual(9);
      expect(h.seconds, h.id).toBeGreaterThanOrEqual(60);
      expect(h.seconds, h.id).toBeLessThanOrEqual(90);
    }
  });

  it("leaves 40 units of margin inside the world, and room round the tee", () => {
    for (const hole of holes) {
      for (const g of hole.greens) {
        expect(g.minX >= 40 && g.minY >= 40 && g.maxX <= 1160 && g.maxY <= 680, hole.id).toBe(true);
      }
      // Clear of rails and hazards for a ball's width all round the tee pad.
      expect(clearance(hole, hole.tee.x, hole.tee.y), hole.id).toBeGreaterThanOrEqual(TEE_PAD + BALL_RADIUS * 2);
      for (let a = 0; a < 16; a++) {
        const x = hole.tee.x + Math.cos((a * Math.PI) / 8) * (TEE_PAD + BALL_RADIUS * 2);
        const y = hole.tee.y + Math.sin((a * Math.PI) / 8) * (TEE_PAD + BALL_RADIUS * 2);
        expect(canLie(hole, x, y), `${hole.id} round the tee`).toBe(true);
      }
    }
  });

  it("uses every feature somewhere, spinners both turning and swinging", () => {
    const all = COURSE.holes.flatMap((h) => h.features ?? []);
    const kinds = new Set(all.map((f) => f.kind));
    for (const k of ["bumper", "sand", "water", "slope", "boost", "tunnel", "ramp", "slider", "spinner"]) {
      expect(kinds.has(k as never), k).toBe(true);
    }
    expect(all.some((f) => f.kind === "spinner" && !f.swing)).toBe(true);
    expect(all.some((f) => f.kind === "spinner" && !!f.swing)).toBe(true);
    expect(COURSE.holes.some((h) => (h.blocks ?? []).length > 0)).toBe(true);
    expect(COURSE.holes.some((h) => (h.walls ?? []).length > 0)).toBe(true);
    expect(COURSE.holes.some((h) => h.green.length > 1)).toBe(true);
  });

  it("lets a ball reach the cup from everywhere it can lie", () => {
    for (const hole of holes) {
      const map = distMap(hole);
      expect(distAt(map, hole.tee.x, hole.tee.y), hole.id).toBeLessThan(Infinity);
      for (let y = 20; y < 720; y += 20) {
        for (let x = 20; x < 1200; x += 20) {
          if (canLie(hole, x, y)) expect(distAt(map, x, y), `${hole.id} at ${x},${y}`).toBeLessThan(Infinity);
        }
      }
    }
  });
});

describe("every hole", () => {
  it.each(holes.map((h) => [h.id, h] as const))("%s can be holed in par from the tee", (_, hole) => {
    const putts = holeOut(oneBall(hole), hole.par);
    expect(putts, hole.id).not.toBeNull();
    expect(putts!.length).toBeLessThanOrEqual(hole.par);
    expect(putts![putts!.length - 1].holed).toBe(true);
  });

  /** Spots across every green where a ball could come to rest. */
  function restingSpots(hole: Hole, step: number): [number, number][] {
    const out: [number, number][] = [];
    for (const g of hole.greens) {
      for (let y = g.minY + step / 2; y < g.maxY; y += step) {
        for (let x = g.minX + step / 2; x < g.maxX; x += step) {
          if (!canLie(hole, x, y) || rampAt(hole, x, y) >= 0) continue;
          // A slope too steep to rest on, the cup, a tunnel's mouth: a ball never lies there.
          if (hole.zones.some((z) => z.kind === ZONE_SLOPE && z.strength > 150 && pointInShape(z.shape, x, y))) continue;
          if (Math.hypot(x - hole.cup.x, y - hole.cup.y) < CUP_RADIUS + BALL_RADIUS) continue;
          if (hole.tunnels.some((t) => Math.hypot(x - t.ix, y - t.iy) < 24)) continue;
          out.push([x, y]);
        }
      }
    }
    return out;
  }

  it.each(holes.map((h) => [h.id, h] as const))("%s has no hopeless spot: from anywhere, some putt gets nearer", (_, hole) => {
    const map = distMap(hole);
    const hopeless: string[] = [];
    let spots = 0;
    for (const [x, y] of restingSpots(hole, 40)) {
      spots++;
      const w = oneBall(hole, x, y);
      const d0 = distAt(map, x, y);
      const gets = (t: Trial): boolean => t.holed || (t.strokes === 1 && t.dist < d0 - 5);
      // First the way the map points (downhill on it), then straight at the cup, then everything.
      let best = Infinity;
      let toward = 0;
      for (let a = 0; a < 32; a++) {
        const d = distAt(map, x + Math.cos((a * Math.PI) / 16) * 30, y + Math.sin((a * Math.PI) / 16) * 30);
        if (d < best) {
          best = d;
          toward = (a * Math.PI) / 16;
        }
      }
      const atCup = Math.atan2(hole.cup.y - y, hole.cup.x - x);
      const first = [toward, atCup].flatMap((a) => [0.12, 0.2, 0.3, 0.45, 0.6, 0.8, 1].map((p) => [a, p]));
      if (first.some(([a, p]) => gets(trial(w, a, p)))) continue;
      if (sweep(w, 72).some(gets)) continue;
      hopeless.push(`${x},${y}`);
    }
    expect(spots).toBeGreaterThan(20);
    expect(hopeless, `${hole.id}: no putt gets nearer from these spots`).toEqual([]);
  });

  it.each(holes.filter((h) => h.movers.length).map((h) => [h.id, h] as const))(
    "%s: no mover reaches the tee pad or the cup, or pins a resting ball",
    (_, hole) => {
      const pose: Pose = { x: 0, y: 0, a: 0, vx: 0, vy: 0, w: 0 };
      // Where every arm goes over a period.
      const swept: number[][] = [];
      hole.movers.forEach((m) => {
        const ticks = Math.abs(m.period) * TICK_HZ;
        for (let k = 0; k < 240; k++) {
          poseOf(m, (k / 240) * ticks, pose);
          for (const arm of moverArms(m, pose)) {
            swept.push([...arm, m.hw]);
            const [ax, ay, bx, by] = arm;
            expect(distToSegment(ax, ay, bx, by, hole.tee.x, hole.tee.y), `${hole.id} tee`).toBeGreaterThan(
              m.hw + BALL_RADIUS + TEE_PAD,
            );
            expect(distToSegment(ax, ay, bx, by, hole.cup.x, hole.cup.y), `${hole.id} cup`).toBeGreaterThan(
              m.hw + BALL_RADIUS + CUP_RADIUS,
            );
          }
        }
      });
      // A ball left at rest anywhere a mover reaches is knocked clear and comes to rest again, in play.
      const period = Math.max(...hole.movers.map((m) => Math.abs(m.period))) * TICK_HZ;
      let tried = 0;
      for (let y = 6; y < 720; y += 12) {
        for (let x = 6; x < 1200; x += 12) {
          if (!canLie(hole, x, y)) continue;
          if (!swept.some(([ax, ay, bx, by, hw]) => distToSegment(ax, ay, bx, by, x, y) < hw + BALL_RADIUS + 3)) continue;
          for (const phase of [0, 0.5]) {
            tried++;
            const w = oneBall(hole, x, y, Math.round(period * phase));
            const b = w.balls[0]!;
            b.state = ST_REST;
            let n = 0;
            while (n < period * 3 || (isMoving(b) && n < period * 3 + 900)) {
              stepWorld(w);
              n++;
            }
            const where = `${hole.id}: a ball left at ${x},${y}`;
            expect(Number.isFinite(b.x + b.y + b.vx + b.vy), where).toBe(true);
            // (Knocked into the cup counts: it's holed with the strokes it has.)
            expect(b.state === ST_REST || b.state === ST_TEE || b.state === ST_HOLED, `${where} is still moving`).toBe(true);
            expect(onGreen(hole, b.x, b.y), `${where} ends off the green`).toBe(true);
            expect(clearance(hole, b.x, b.y), `${where} ends in a rail`).toBeGreaterThan(BALL_RADIUS - 1);
            expect(b.strokes, where).toBe(0);
          }
        }
      }
      expect(tried).toBeGreaterThan(10);
    },
  );
});

// ---------------------------------------------------------------------------------------------
// The bold ways: each shortcut built into a hole saves a stroke when it comes off, and costs no
// more than the rules say when it doesn't.

/** Play a putt from `from` with events on; the trial and what happened. */
function played(from: ReturnType<typeof oneBall>, angle: number, power: number): { t: Trial; events: SimEvent[] } {
  const w = newWorld(from.hole, [0], { record: true });
  copyWorld(from, w);
  w.record = true;
  const b = w.balls[0]!;
  putt(w, 0, angle, power);
  let n = 0;
  while (isMoving(b) && n++ < 1500) stepWorld(w);
  return { t: trial(from, angle, power), events: w.events };
}

const has = (events: SimEvent[], kind: number): boolean => events.some((e) => e[0] === kind);

/** Trials from `from` (the tee by default) on a fine fan, best first (by the way left), that pass `pick`. */
function fanTrials(from: World, pick: (t: Trial, events: SimEvent[]) => boolean, max = 6): Trial[] {
  const all = sweep(
    from,
    360,
    POWERS.filter((p) => p >= 0.3),
  ).sort((a, b) => a.dist - b.dist);
  const out: Trial[] = [];
  for (const t of all) {
    if (t.holed) continue;
    const { events } = played(from, t.angle, t.power);
    if (pick(t, events)) out.push(t);
    if (out.length >= max) break;
  }
  return out;
}

/** The bold putt from `from`, then holing out in at most `more` putts after it. From the tee, `more` is par − 2: in all, at most par − 1. */
function boldSaves(
  hole: Hole,
  pick: (t: Trial, events: SimEvent[]) => boolean,
  from: World = oneBall(hole),
  more = hole.par - 2,
): void {
  const firsts = fanTrials(from, pick);
  expect(firsts.length, `${hole.id}: no putt takes the shortcut`).toBeGreaterThan(0);
  const saved = firsts.some((t) => t.strokes === 1 && holeOut(after(from, t), more) !== null);
  expect(saved, `${hole.id}: the shortcut doesn't pay`).toBe(true);
}

/** A shortcut that comes off short: a putt from `from` that splashes or goes out costs exactly one stroke, and the ball goes back where it lay. */
function failCostsOne(hole: Hole, angle: number, powers: number[], from: World = oneBall(hole)): void {
  const b = from.balls[0]!;
  const failed = powers.map((p) => trial(from, angle, p)).filter((t) => t.strokes === 2);
  expect(failed.length, `${hole.id}: no failed attempt found`).toBeGreaterThan(0);
  for (const t of failed) {
    expect(t.x).toBeCloseTo(b.x, 6);
    expect(t.y).toBeCloseTo(b.y, 6);
  }
}

describe("the bold ways", () => {
  it("Walk the Plank: the far bank in one sets up a two; a putt into the pond costs one", () => {
    const hole = holeById("walk-the-plank")!;
    boldSaves(hole, (t) => t.x > 880 && t.strokes === 1);
    // Down the fairway into the pond: a stroke, back on the tee.
    failCostsOne(hole, 3.5 * DEG, [0.6, 0.7, 0.8]);
  });

  it("Bumper Crop: the tunnel saves a stroke; a putt that misses its mouth costs nothing", () => {
    const hole = holeById("bumper-crop")!;
    boldSaves(hole, (_, events) => has(events, EV_TUNNEL_IN));
    const tee = oneBall(hole);
    const t = holeAt(4).tunnels[0];
    const at = Math.atan2(t.iy - hole.tee.y, t.ix - hole.tee.x);
    const miss = trial(tee, at + 6 * DEG, 0.45);
    expect(miss.strokes).toBe(1);
    expect(miss.y).toBeGreaterThan(430);
  });

  it("Fast Lane: the boost lane carries a putt past the block, and saves a stroke", () => {
    const hole = holeById("fast-lane")!;
    boldSaves(hole, (t, events) => has(events, EV_BOOST) && t.x > 860);
  });

  it("Mind the Gap: the jump saves a stroke; a jump that falls short costs one", () => {
    const hole = holeById("mind-the-gap")!;
    boldSaves(hole, (t, events) => has(events, EV_JUMP) && t.x > 680);
    failCostsOne(hole, 0, [0.62, 0.66, 0.7]);
  });

  it("Castaway: from the top of the arm, the jump and the tunnel each reach the island; a short jump costs one", () => {
    const hole = holeById("castaway")!;
    const island = (t: Trial): boolean => pointInShape(hole.greens[1], t.x, t.y);
    const top = oneBall(hole, 520, 300);
    boldSaves(hole, (t, events) => has(events, EV_JUMP) && island(t), top, 1);
    boldSaves(hole, (t, events) => has(events, EV_TUNNEL_IN) && island(t), top, 1);
    const foot = oneBall(hole, 515, 230);
    failCostsOne(hole, 0, [0.5, 0.55, 0.6, 0.65], foot);
  });

  it("Long Way Round: either way round holes out in par", () => {
    const hole = holeById("long-way-round")!;
    boldSaves(hole, (t) => t.x < 230 && t.y < 400, oneBall(hole), hole.par - 1);
    boldSaves(hole, (t) => t.x > 970 && t.y < 400, oneBall(hole), hole.par - 1);
  });
});
