import { describe, expect, it } from "vitest";
import { TUNE } from "../src/shared/sim";
import {
  alongDelta,
  buildTrack,
  CRATE_LANES,
  gridAlong,
  locate,
  pointAt,
  TRACK_DEFS,
  TRACKS,
  trackById,
  type Located,
} from "../src/shared/tracks";

/** Two samples this far apart along the lap (or more) are different stretches of road. */
const NEIGHBOURS = 1200;

describe.each(TRACKS.map((t) => [t.name, t] as const))("%s", (_, t) => {
  it("is 12,000 to 20,000 units round", () => {
    expect(t.total).toBeGreaterThanOrEqual(12_000);
    expect(t.total).toBeLessThanOrEqual(20_000);
    expect(t.n).toBe(t.px.length);
    expect(t.cum[0]).toBe(0);
  });

  it("never bends tighter than the wall's distance plus 80, so the inside wall never folds", () => {
    let minR = Infinity;
    for (let i = 0; i < t.n; i++) minR = Math.min(minR, 1 / Math.abs(t.curv[i]));
    expect(minR).toBeGreaterThanOrEqual(t.wall + 80);
  });

  it("keeps stretches of road that aren't neighbours apart, so it never crosses itself", () => {
    const min = 2 * t.wall + 60;
    let worst = Infinity;
    for (let i = 0; i < t.n; i++) {
      for (let j = i + 1; j < t.n; j++) {
        if (Math.abs(alongDelta(t, t.cum[i], t.cum[j])) < NEIGHBOURS) continue;
        worst = Math.min(worst, Math.hypot(t.px[i] - t.px[j], t.py[i] - t.py[j]));
      }
    }
    expect(worst).toBeGreaterThanOrEqual(min);
  });

  it("has its grid behind the line, on a straight, two abreast on the road", () => {
    const back = gridAlong(t, 7) - 60;
    for (let i = 0; i < t.n; i++) if (t.cum[i] >= back) expect(Math.abs(t.curv[i])).toBeLessThan(1 / 3000);
    expect(t.grid).toHaveLength(8);
    for (const [g, sp] of t.grid.entries()) {
      const at = locate(t, sp.x, sp.y, -1);
      expect(at.along).toBeCloseTo(gridAlong(t, g), 3);
      expect(Math.abs(at.d)).toBeLessThanOrEqual(t.half - TUNE.radius);
      // Facing the way of the track.
      expect(Math.cos(sp.a) * t.tx[at.seg] + Math.sin(sp.a) * t.ty[at.seg]).toBeGreaterThan(0.999);
    }
    for (let a = 0; a < 8; a++)
      for (let b = a + 1; b < 8; b++)
        expect(Math.hypot(t.grid[a].x - t.grid[b].x, t.grid[a].y - t.grid[b].y)).toBeGreaterThan(2 * TUNE.radius + 10);
  });

  it("has its crate rows across the road", () => {
    expect(t.crates).toHaveLength(t.def.crates.length * CRATE_LANES.length);
    for (const c of t.crates) {
      const at = locate(t, c.x, c.y, -1);
      expect(Math.abs(at.d)).toBeLessThanOrEqual(t.half);
      expect(Math.abs(alongDelta(t, at.along, c.along))).toBeLessThan(1);
    }
  });

  it("gives the pilots a speed limit and a racing line that stay sensible", () => {
    const reach = t.half - TUNE.radius;
    let slow = Infinity;
    for (let i = 0; i < t.n; i++) {
      expect(t.vmax[i]).toBeLessThanOrEqual(TUNE.topSpeed);
      expect(Math.abs(t.line[i])).toBeLessThanOrEqual(reach);
      slow = Math.min(slow, t.vmax[i]);
      // Room to brake: never more than the brakes can lose in one segment.
      const next = t.vmax[(i + 1) % t.n];
      expect(t.vmax[i] * t.vmax[i] - next * next).toBeLessThanOrEqual(2 * TUNE.brake * t.len[i] + 1e-6);
    }
    expect(slow).toBeGreaterThan(250);
    // The racing line goes to the inside of a bend: right of the centre in a right-hander.
    for (let i = 0; i < t.n; i++) if (Math.abs(t.curv[i]) > 1 / 500) expect(Math.sign(t.line[i])).toBe(Math.sign(t.curv[i]));
  });

  it("turns a distance along the lap and an offset into a point and back", () => {
    const at: Located = { seg: 0, t: 0, along: 0, d: 0, x: 0, y: 0 };
    for (let s = 0; s < 400; s++) {
      const along = (s * 7919.37) % t.total;
      const d = ((s * 37) % 281) - 140;
      const p = pointAt(t, along, d);
      locate(t, p.x, p.y, p.seg, at);
      // Off the centre line a polyline's offsets bunch up inside a bend and spread outside it.
      expect(Math.abs(alongDelta(t, along, at.along))).toBeLessThan(0.5 + Math.abs(d) * 0.15);
      expect(at.d).toBeCloseTo(d, 0);
    }
  });

  it("follows a float the whole way round from its hint, at the walls and in the middle", () => {
    for (const d of [-140, -70, 0, 70, 140]) {
      const at: Located = { seg: 0, t: 0, along: 0, d: 0, x: 0, y: 0 };
      locate(t, t.grid[0].x, t.grid[0].y, -1, at);
      let gone = 0;
      const start = at.along;
      let prev = start;
      for (let along = start; along < start + t.total + 500; along += 14) {
        const p = pointAt(t, along, d);
        locate(t, p.x, p.y, at.seg, at);
        const step = alongDelta(t, prev, at.along);
        // On the inside of a bend a polyline's offsets bunch up: a step can go back a little.
        expect(step).toBeGreaterThan(-5);
        expect(step).toBeLessThan(60);
        gone += step;
        prev = at.along;
        expect(Math.abs(at.d - d)).toBeLessThan(2);
      }
      expect(Math.abs(gone - (t.total + 500))).toBeLessThan(20);
    }
  });

  it("builds the same every time", () => {
    const again = buildTrack(t.def);
    expect(Array.from(again.px)).toEqual(Array.from(t.px));
    expect(Array.from(again.vmax)).toEqual(Array.from(t.vmax));
    expect(Array.from(again.line)).toEqual(Array.from(t.line));
  });
});

describe("the tracks", () => {
  it("are three, each with its own id, and an unknown id gives the first", () => {
    expect(TRACKS.map((t) => t.name)).toEqual(["Village Green", "Dairy Lane", "Harbour Road"]);
    expect(new Set(TRACK_DEFS.map((d) => d.id)).size).toBe(3);
    expect(trackById("harbour-road").name).toBe("Harbour Road");
    expect(trackById("nowhere")).toBe(TRACKS[0]);
  });

  it("make corners matter: Village Green is flat out, Dairy Lane needs lifts, Harbour Road's hairpin the brake", () => {
    const slowest = (id: string): number => Math.min(...trackById(id).vmax);
    expect(slowest("village-green")).toBeGreaterThan(TUNE.topSpeed * 0.95);
    expect(slowest("dairy-lane")).toBeLessThan(TUNE.topSpeed * 0.85);
    expect(slowest("harbour-road")).toBeLessThan(TUNE.topSpeed * 0.65);
  });

  it("measures the shorter way round the lap", () => {
    const t = TRACKS[0];
    expect(alongDelta(t, 100, 300)).toBe(200);
    expect(alongDelta(t, 300, 100)).toBe(-200);
    expect(alongDelta(t, t.total - 50, 50)).toBeCloseTo(100, 6);
    expect(alongDelta(t, 50, t.total - 50)).toBeCloseTo(-100, 6);
  });
});
