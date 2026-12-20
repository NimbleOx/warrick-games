import { PI } from "@warrick/kit/shared/dmath";
import { describe, expect, test } from "vitest";
import { placesFor, roundPlan } from "../src/shared/constants";
import {
  ballAge,
  ballAt,
  ballsAt,
  barAngle,
  barSpin,
  boxAt,
  buildCourse,
  checkpointAt,
  colAt,
  newestBall,
  planCourse,
  sectionAt,
  slide,
  type Bar,
  type Box,
} from "../src/shared/course";
import { SECTIONS } from "../src/shared/sections";
import { layout } from "./helpers";

describe("the match's shape", () => {
  test("8 runners go 5, 3, then a final", () => {
    expect(roundPlan(8)).toEqual([5, 3, 1]);
    expect(roundPlan(7)).toEqual([5, 3, 1]);
    expect(roundPlan(6)).toEqual([4, 2, 1]);
    expect(roundPlan(5)).toEqual([3, 1]);
    expect(roundPlan(4)).toEqual([2, 1]);
    expect(roundPlan(3)).toEqual([1]);
    expect(roundPlan(2)).toEqual([1]);
    expect(roundPlan(1)).toEqual([1]);
    // Every round sends fewer through than ran it.
    for (let n = 2; n <= 8; n++) expect(placesFor(n)).toBeLessThan(n);
  });
});

describe("planning a course", () => {
  test("a spec is the same from the same seed, and its sections are all different", () => {
    for (let seed = 1; seed < 60; seed++) {
      const spec = planCourse(seed, 1, 3);
      expect(planCourse(seed, 1, 3)).toEqual(spec);
      expect(new Set(spec.ids).size).toBe(spec.ids.length);
      for (const id of spec.ids) expect(SECTIONS.some((s) => s.id === id)).toBe(true);
    }
    expect(planCourse(1, 0, 3).ids).not.toEqual(planCourse(2, 0, 3).ids);
  });

  test("courses get longer and harder through a match, and the final is the hardest", () => {
    const rounds = [0, 1, 2].map((r) => planCourse(5, r, 3));
    expect(rounds.map((s) => s.ids.length)).toEqual([5, 6, 7]);
    expect(rounds.map((s) => s.d)).toEqual([0.2, 0.6, 1]);
    expect(planCourse(5, 0, 1).d).toBe(0.6);
    expect(planCourse(5, 1, 2).d).toBe(1);
  });

  test("over many seeds, every section comes up", () => {
    const seen = new Set<string>();
    for (let seed = 1; seed < 200; seed++) for (const id of planCourse(seed, 0, 3).ids) seen.add(id);
    expect(seen.size).toBe(SECTIONS.length);
  });
});

describe("building a course", () => {
  test("the same spec builds the same course", () => {
    const spec = planCourse(42, 2, 3);
    const a = buildCourse(spec);
    const b = buildCourse(JSON.parse(JSON.stringify(spec)));
    const { cols: _a, ...restA } = a;
    const { cols: _b, ...restB } = b;
    expect(JSON.stringify(restA)).toBe(JSON.stringify(restB));
  });

  test("it runs start, sections in order, finish, with a checkpoint on deck at each", () => {
    for (let seed = 1; seed <= 25; seed++) {
      const spec = planCourse(seed, seed % 3, 3);
      const c = buildCourse(spec);
      expect(c.sections.map((s) => s.id)).toEqual(spec.ids);
      let x = c.sections[0].x0;
      for (const s of c.sections) {
        expect(s.x0).toBe(x);
        expect(s.x1).toBeGreaterThan(s.x0 + 280);
        x = s.x1;
      }
      expect(c.finishX).toBeGreaterThan(x);
      expect(c.finishX).toBeLessThan(c.endX);
      expect(c.startX).toBeLessThan(c.sections[0].x0);
      // The start, one per section at least, and the finish; in order; each with deck under it.
      expect(c.checkpoints.length).toBeGreaterThanOrEqual(spec.ids.length + 2);
      for (let i = 0; i < c.checkpoints.length; i++) {
        const cp = c.checkpoints[i];
        if (i) expect(cp.x).toBeGreaterThan(c.checkpoints[i - 1].x);
        const deck = c.boxes.some((b) => !b.period && b.y === cp.y && cp.x >= b.x + 60 && cp.x <= b.x + b.w - 60);
        expect(deck, `checkpoint ${i} of seed ${seed}`).toBe(true);
      }
      // Each section starts with its checkpoint, before anything else of its own.
      for (const s of c.sections) expect(c.checkpoints.some((cp) => cp.x > s.x0 && cp.x < s.x0 + 280)).toBe(true);
    }
  });

  test("the lookup finds everything a runner could touch", () => {
    const c = buildCourse(planCourse(9, 2, 3));
    const boxAtV = { x: 0, y: 0 };
    for (let x = -40; x < c.endX + 40; x += 13) {
      const col = colAt(c, x);
      for (const b of c.boxes) {
        for (const t of [0, 37, 91]) {
          boxAt(b, t, boxAtV);
          if (x >= boxAtV.x - 30 && x <= boxAtV.x + b.w + 30) expect(col.boxes).toContain(b);
        }
      }
      for (const bar of c.bars) {
        const reach = Math.max(Math.abs(bar.from), Math.abs(bar.to)) + bar.head + 30;
        if (Math.abs(x - bar.px) <= reach) expect(col.bars).toContain(bar);
      }
      c.saws.forEach((s, i) => {
        if (Math.abs(x - s.px) <= s.half + 30) expect(col.saws).toContain(i);
      });
    }
    for (const cannon of c.cannons) {
      for (let age = 0; age < cannon.life; age += 7) {
        const p = ballAt(cannon, age, { x: 0, y: 0 });
        expect(colAt(c, p.x + 25).cannons).toContain(cannon);
        expect(colAt(c, p.x - 25).cannons).toContain(cannon);
      }
    }
  });

  test("checkpointAt and sectionAt say where a runner is", () => {
    const c = layout((b) => b.flat(1000));
    expect(checkpointAt(c, c.startX)).toBe(0);
    expect(checkpointAt(c, c.checkpoints[1].x - 1)).toBe(0);
    expect(checkpointAt(c, c.checkpoints[1].x)).toBe(1);
    expect(checkpointAt(c, c.endX)).toBe(c.checkpoints.length - 1);
    expect(sectionAt(c, c.startX)).toBeNull();
    expect(sectionAt(c, c.sections[0].x0 + 5)?.id).toBe("test");
    expect(sectionAt(c, c.finishX)).toBeNull();
  });

  test("an unknown section is left out, not a crash", () => {
    const c = buildCourse({ seed: 1, ids: ["nope", SECTIONS[0].id], d: 0.5 });
    expect(c.sections.map((s) => s.id)).toEqual([SECTIONS[0].id]);
  });
});

describe("where the moving pieces are", () => {
  const box: Box = {
    x: 100,
    y: 0,
    w: 50,
    h: 20,
    mx: 200,
    my: -100,
    period: 200,
    phase: 0,
    dwell: 0.1,
    belt: 0,
    bounce: 0,
    look: "lift",
  };

  test("a slider waits at each end, eases between, and comes back", () => {
    expect(slide(box, 0)).toBe(0);
    expect(slide(box, 8)).toBe(0);
    expect(slide(box, 50)).toBeCloseTo(0.5, 6);
    expect(slide(box, 100)).toBe(1);
    expect(slide(box, 95)).toBe(1);
    expect(slide(box, 150)).toBeCloseTo(0.5, 6);
    expect(slide(box, 200)).toBe(0);
    expect(slide(box, 250)).toBe(slide(box, 50));
    expect(slide(box, 30)).toBeLessThan(slide(box, 31));
    expect(boxAt(box, 100, { x: 0, y: 0 })).toEqual({ x: 300, y: -100 });
    expect(slide({ ...box, phase: 50 }, 0)).toBeCloseTo(0.5, 6);
    // Fractions of a tick work too, for drawing.
    expect(slide(box, 50.5)).toBeGreaterThan(slide(box, 50));
    expect(boxAt({ ...box, period: 0 }, 77, { x: 0, y: 0 })).toEqual({ x: 100, y: 0 });
  });

  const bar: Bar = {
    px: 0,
    py: 0,
    from: 0,
    to: 100,
    r: 8,
    head: 0,
    a0: 0,
    amp: 0,
    period: 120,
    phase: 0,
    dir: 1,
    look: "sweeper",
  };

  test("a spinner turns once a period, either way; a hammer swings about its rest", () => {
    expect(barAngle(bar, 0)).toBe(0);
    expect(barAngle(bar, 30)).toBeCloseTo(PI / 2, 6);
    expect(barAngle({ ...bar, dir: -1 }, 30)).toBeCloseTo(-PI / 2, 6);
    expect(barAngle(bar, 120)).toBe(0);
    expect(barSpin(bar, 17)).toBeCloseTo(PI, 6);
    // Its spin is how fast its angle changes.
    const hammer: Bar = { ...bar, a0: PI / 2, amp: 1.15, period: 160 };
    expect(barAngle(hammer, 0)).toBeCloseTo(PI / 2, 6);
    expect(barAngle(hammer, 40)).toBeCloseTo(PI / 2 + 1.15, 3);
    expect(barAngle(hammer, 120)).toBeCloseTo(PI / 2 - 1.15, 3);
    for (const t of [3, 33, 77, 140]) {
      const perSec = (barAngle(hammer, t + 0.5) - barAngle(hammer, t - 0.5)) * 60;
      expect(barSpin(hammer, t)).toBeCloseTo(perSec, 2);
    }
  });

  test("a cannon's balls leave one a period and live their life", () => {
    const c = layout((b) => {
      b.cannon({ x: b.x + 700, y: -17, vx: -300, period: 100, phase: 20, life: 150 });
      b.flat(900);
    });
    const cannon = c.cannons[0];
    expect(newestBall(cannon, 19)).toBe(-1);
    expect(newestBall(cannon, 20)).toBe(0);
    expect(newestBall(cannon, 120)).toBe(1);
    expect(ballAge(cannon, 1, 130)).toBe(10);
    expect(ballsAt(c, 10)).toHaveLength(0);
    expect(ballsAt(c, 60)).toHaveLength(1);
    expect(ballsAt(c, 130)).toHaveLength(2);
    expect(ballsAt(c, 175)).toHaveLength(1);
    const [ball] = ballsAt(c, 80);
    expect(ball.x).toBeCloseTo(cannon.x - 300, 6);
    expect(ball.y).toBe(-17);
    // A lobbed one falls.
    expect(ballAt({ ...cannon, vy: -200, g: 800 }, 60, { x: 0, y: 0 }).y).toBeCloseTo(-17 - 200 + 400, 6);
  });
});
