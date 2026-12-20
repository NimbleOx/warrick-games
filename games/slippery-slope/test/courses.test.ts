import { describe, expect, it } from "vitest";
import {
  buildCourse,
  COURSE_DEFS,
  COURSES,
  courseById,
  firstObstacle,
  gradeAt,
  gridAlong,
  heightAt,
  iceAt,
  inPowder,
  locate,
  pointAt,
  rampAt,
  runShare,
  sampleAt,
  WAY_GAP,
  WAY_SLOPE,
  type Course,
  type Located,
} from "../src/shared/courses";
import { TUNE, angleTo, forwardSpeed, newWorld, packInput, stepWorld } from "../src/shared/sim";
import { STRAIGHT } from "./helpers";

/** Two samples this far apart along the run (or more) are different stretches of it. */
const NEIGHBOURS = 2500;

describe.each(COURSES.map((c) => [c.name, c] as const))("%s", (_, c) => {
  it("runs 36,000 to 52,000 units from the gate to the line, with a run-out beyond", () => {
    expect(c.finish - c.start).toBeGreaterThanOrEqual(36_000);
    expect(c.finish - c.start).toBeLessThanOrEqual(52_000);
    expect(c.total - c.finish).toBe(c.def.runout);
    expect(c.n).toBe(c.px.length);
    expect(c.cum[0]).toBe(0);
    expect(c.cum[c.n - 1]).toBeCloseTo(c.total, 6);
  });

  it("never bends tighter than the bank's distance plus 260", () => {
    let minR = Infinity;
    for (let i = 0; i < c.n; i++) minR = Math.min(minR, 1 / Math.abs(c.curv[i]));
    expect(minR).toBeGreaterThanOrEqual(c.wall + 260);
  });

  it("keeps stretches that aren't neighbours apart, so the scenery either side never overlaps", () => {
    const min = 2 * (c.wall + 450);
    let worst = Infinity;
    for (let i = 0; i < c.n; i++) {
      for (let j = i + 1; j < c.n; j++) {
        if (c.cum[j] - c.cum[i] < NEIGHBOURS) continue;
        worst = Math.min(worst, Math.hypot(c.px[i] - c.px[j], c.py[i] - c.py[j]));
      }
    }
    expect(worst).toBeGreaterThanOrEqual(min);
  });

  it("heads broadly down the page, never back up it", () => {
    for (let i = 0; i < c.n; i++) expect(c.ty[i]).toBeGreaterThan(0.2);
  });

  it("has its grid behind the gate, on a straight, two rows of four on the piste", () => {
    for (let i = 0; i < c.n; i++) if (c.cum[i] <= c.start + 200) expect(Math.abs(c.curv[i])).toBeLessThan(1 / 3000);
    expect(c.grid).toHaveLength(8);
    for (const [g, sp] of c.grid.entries()) {
      const at = locate(c, sp.x, sp.y, -1);
      expect(at.along).toBeCloseTo(gridAlong(g), 3);
      expect(at.along).toBeLessThan(c.start);
      expect(at.along).toBeGreaterThan(TUNE.radius * 2);
      expect(Math.abs(at.d)).toBeLessThanOrEqual(c.half - TUNE.radius);
      expect(Math.cos(sp.a) * c.tx[at.seg] + Math.sin(sp.a) * c.ty[at.seg]).toBeGreaterThan(0.999);
    }
    for (let a = 0; a < 8; a++)
      for (let b = a + 1; b < 8; b++)
        expect(Math.hypot(c.grid[a].x - c.grid[b].x, c.grid[a].y - c.grid[b].y)).toBeGreaterThan(2 * TUNE.radius + 10);
  });

  it("is steep between 0.08 and 0.45 from the gate to the line, and level or rising in the run-out", () => {
    for (let i = 0; i < c.n; i++) {
      if (c.cum[i] >= c.start && c.cum[i] <= c.finish) {
        expect(c.grade[i]).toBeGreaterThanOrEqual(0.08);
        expect(c.grade[i]).toBeLessThanOrEqual(0.45);
      }
      if (c.cum[i] >= c.finish + 300) expect(c.grade[i]).toBeLessThanOrEqual(0);
    }
    expect(heightAt(c, c.start)).toBeCloseTo(0, 6);
    // Height falls all the way to the line, by the grade.
    for (let i = 1; i < c.n; i++) if (c.cum[i] <= c.finish) expect(c.h[i]).toBeLessThan(c.h[i - 1]);
    const mid = (c.start + c.finish) / 2;
    expect((heightAt(c, mid) - heightAt(c, mid + 100)) / 100).toBeCloseTo(gradeAt(c, mid + 50), 2);
  });

  it("keeps every feature inside the banks, and kickers, gates and ice on the piste", () => {
    for (const o of c.obstacles) {
      expect(Math.abs(o.d) + o.r).toBeLessThanOrEqual(c.wall);
      expect(o.along).toBeGreaterThan(c.start);
      expect(o.along).toBeLessThan(c.finish);
      const at = locate(c, o.x, o.y, -1);
      expect(at.d).toBeCloseTo(o.d, 0);
    }
    for (const k of c.kickers) {
      expect(Math.abs(k.d) + k.half).toBeLessThanOrEqual(c.half);
      expect(k.end).toBeGreaterThan(k.along);
      expect(k.end).toBeLessThan(c.finish);
    }
    for (const g of c.gates) expect(Math.abs(g.d) + g.half).toBeLessThanOrEqual(c.half);
    for (const i of c.ice) {
      expect(Math.abs(i.d) + i.half).toBeLessThanOrEqual(c.half);
      expect(i.to).toBeGreaterThan(i.from);
    }
    // In order along the run, as the sim's search needs.
    for (let i = 1; i < c.obstacles.length; i++) expect(c.obstacles[i].along).toBeGreaterThanOrEqual(c.obstacles[i - 1].along);
  });

  it("has a way through: a gap of 120 on the piste that no obstacle blocks, joined up from one stretch to the next", () => {
    const half = WAY_GAP / 2;
    for (let i = 0; i < c.n; i++) expect(Math.abs(c.way[i]) + half).toBeLessThanOrEqual(c.half + 1e-9);
    // Its sideways moves are ones a sled can make.
    for (let i = 0; i + 1 < c.n; i++) expect(Math.abs(c.way[i + 1] - c.way[i])).toBeLessThanOrEqual(WAY_SLOPE * c.len[i] + 1e-9);
    // No obstacle's circle comes into the gap, checked every few units along it.
    for (const o of c.obstacles) {
      for (let s = -o.r; s <= o.r; s += 2) {
        const chord = Math.sqrt(Math.max(0, o.r * o.r - s * s));
        const way = sampleAt(c, c.way, o.along + s);
        expect(Math.abs(o.d - way)).toBeGreaterThanOrEqual(chord + half);
      }
    }
  });

  it("has obstacles, kickers and gates to make it a race, more trees in the powder than on the piste", () => {
    const trees = c.obstacles.filter((o) => o.kind === "tree");
    expect(trees.length).toBeGreaterThan(20);
    expect(trees.filter((o) => inPowder(c, o.d)).length).toBeGreaterThan(trees.filter((o) => !inPowder(c, o.d)).length);
    expect(c.kickers.length).toBeGreaterThanOrEqual(2);
    expect(c.gates.length).toBeGreaterThanOrEqual(3);
  });

  it("gives the pilots a speed limit, a line and a way that stay sensible", () => {
    const reach = c.half - TUNE.radius;
    for (let i = 0; i < c.n; i++) {
      expect(Math.abs(c.line[i])).toBeLessThanOrEqual(reach);
      expect(c.vmax[i]).toBeGreaterThan(250);
      if (i + 1 < c.n) {
        // Room to brake: never more than the brakes can lose in a segment, against the slope's pull.
        const next = c.vmax[i + 1];
        expect(c.vmax[i] * c.vmax[i] - next * next).toBeLessThanOrEqual(2 * TUNE.brake * c.len[i] + 1e-6);
      }
    }
  });

  it("turns a distance along the run and an offset into a point and back", () => {
    const at: Located = { seg: 0, t: 0, along: 0, d: 0, x: 0, y: 0 };
    for (let s = 0; s < 400; s++) {
      const along = 50 + ((s * 7919.37) % (c.total - 100));
      const d = ((s * 37) % (2 * c.wall - 41)) - c.wall + 20;
      const p = pointAt(c, along, d);
      locate(c, p.x, p.y, p.seg, at);
      expect(Math.abs(at.along - along)).toBeLessThan(0.5 + Math.abs(d) * 0.15);
      expect(at.d).toBeCloseTo(d, 0);
    }
  });

  it("follows a sled the whole way down from its hint, at the banks and in the middle", () => {
    for (const d of [-c.wall + 20, -70, 0, 70, c.wall - 20]) {
      const at: Located = { seg: 0, t: 0, along: 0, d: 0, x: 0, y: 0 };
      locate(c, c.grid[0].x, c.grid[0].y, -1, at);
      let prev = at.along;
      for (let along = at.along; along < c.total - 50; along += 14) {
        const p = pointAt(c, along, d);
        locate(c, p.x, p.y, at.seg, at);
        const step = at.along - prev;
        expect(step).toBeGreaterThan(-5);
        expect(step).toBeLessThan(60);
        prev = at.along;
        expect(Math.abs(at.d - d)).toBeLessThan(2);
      }
    }
  });

  it("builds the same every time", () => {
    const again = buildCourse(c.def);
    expect(Array.from(again.px)).toEqual(Array.from(c.px));
    expect(Array.from(again.h)).toEqual(Array.from(c.h));
    expect(Array.from(again.way)).toEqual(Array.from(c.way));
    expect(Array.from(again.vmax)).toEqual(Array.from(c.vmax));
    expect(again.obstacles).toEqual(c.obstacles);
  });
});

describe("the courses", () => {
  it("are three, easiest first, each with its own id, name, blurb and look", () => {
    expect(COURSES.map((c) => c.difficulty)).toEqual(["green", "blue", "black"]);
    expect(new Set(COURSE_DEFS.map((d) => d.id)).size).toBe(3);
    expect(new Set(COURSE_DEFS.map((d) => d.name)).size).toBe(3);
    expect(new Set(COURSE_DEFS.map((d) => d.theme.time)).size).toBe(3);
    for (const c of COURSES) expect(c.blurb.length).toBeGreaterThan(20);
    expect(courseById("owlwood").name).toBe("Owlwood");
    expect(courseById("nowhere")).toBe(COURSES[0]);
  });

  it("get harder: the black is steepest and needs the brake, the green can be ridden untucked without it", () => {
    const [green, blue, black] = COURSES;
    const mean = (c: (typeof COURSES)[number]): number => -heightAt(c, c.finish) / (c.finish - c.start);
    expect(mean(green)).toBeLessThan(mean(blue));
    expect(mean(blue)).toBeLessThan(mean(black));
    // Untucked on the green, the terminal speed on its steepest pitch is within the grip of every bend.
    const steepest = Math.max(...Array.from(green.grade));
    const untucked = Math.sqrt((TUNE.gravity * steepest - TUNE.friction) / TUNE.drag);
    let tightest = Infinity;
    for (let i = 0; i < green.n; i++) tightest = Math.min(tightest, 1 / Math.abs(green.curv[i]));
    expect(Math.sqrt(TUNE.grip * (tightest + green.half - 40))).toBeGreaterThan(untucked);
    expect(Math.min(...Array.from(black.vmax))).toBeLessThan(450);
    expect(black.ice.length).toBeGreaterThanOrEqual(3);
    expect(Math.max(...black.kickers.map((k) => k.kick))).toBeGreaterThan(Math.max(...green.kickers.map((k) => k.kick)));
    expect(blue.obstacles.filter((o) => o.kind === "log").length).toBeGreaterThan(
      green.obstacles.filter((o) => o.kind === "log").length,
    );
  });

  it("ride as they should: the green untucked down its way with no brake, cleanly; the black tucked with no brake, not", () => {
    const ride = (c: Course, tuck: boolean): { fin: boolean; falls: number; off: number } => {
      const w = newWorld(c, [0], 1);
      const s = w.sleds[0]!;
      let off = 0;
      while (w.tick < w.end && s.fin === 0) {
        const v = Math.max(0, forwardSpeed(s));
        const p = pointAt(c, s.along + 60 + 0.3 * v, sampleAt(c, c.way, s.along + 60 + 0.3 * v));
        stepWorld(w, [packInput(Math.max(-1, Math.min(1, angleTo(s, p.x, p.y) * 3)), tuck, false, false)]);
        if (inPowder(c, s.d)) off++;
      }
      return { fin: s.fin > 0, falls: s.falls, off };
    };
    const green = ride(COURSES[0], false);
    expect(green).toEqual({ fin: true, falls: 0, off: 0 });
    const black = ride(COURSES[2], true);
    expect(black.falls + black.off).toBeGreaterThan(0);
  });

  it("run on past the ends: before the top and beyond the bottom, along keeps counting", () => {
    const c = STRAIGHT;
    const before = pointAt(c, -100, 30);
    const at = locate(c, before.x, before.y, 0);
    expect(at.along).toBeCloseTo(-100, 6);
    expect(at.d).toBeCloseTo(30, 6);
    const beyond = pointAt(c, c.total + 80, -20);
    const at2 = locate(c, beyond.x, beyond.y, c.n - 2);
    expect(at2.along).toBeCloseTo(c.total + 80, 6);
  });

  it("find the features near a point", () => {
    const c = COURSES[1];
    const i = firstObstacle(c, c.obstacles[10].along);
    expect(c.obstacles[i].along).toBe(c.obstacles[10].along);
    expect(firstObstacle(c, c.total)).toBe(c.obstacles.length);
    const ice = COURSES[2].ice[0];
    expect(iceAt(COURSES[2], (ice.from + ice.to) / 2, ice.d)).toBe(0);
    expect(iceAt(COURSES[2], (ice.from + ice.to) / 2, ice.d + ice.half + 1)).toBe(-1);
    const k = c.kickers[0];
    expect(rampAt(c, k.end, k.d)).toBeCloseTo(k.height, 6);
    expect(rampAt(c, (k.along + k.end) / 2, k.d)).toBeCloseTo(k.height / 2, 6);
    expect(rampAt(c, k.end + 1, k.d)).toBe(0);
    expect(runShare(c, c.start)).toBe(0);
    expect(runShare(c, c.finish)).toBe(1);
    expect(runShare(c, (c.start + c.finish) / 2)).toBeCloseTo(0.5, 6);
  });
});
