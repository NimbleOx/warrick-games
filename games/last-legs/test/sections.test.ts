import { describe, expect, test } from "vitest";
import { JOIN_LEN, buildCourse, type Course } from "../src/shared/course";
import { SECTIONS } from "../src/shared/sections";

const DS = [0.2, 0.6, 1];
const SEEDS = [1, 2, 3, 4, 5, 6];

/** Everything solid that a runner could stand on, where it is at rest: [x0, x1, top]. */
function surfaces(course: Course): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (const b of course.boxes) if (b.look !== "wall") out.push([b.x, b.x + b.w, b.y]);
  for (const s of course.saws) out.push([s.px - s.half, s.px + s.half, s.py]);
  return out.sort((a, b) => a[0] - b[0]);
}

describe("sections", () => {
  test("ids are unique and every section has a name", () => {
    const ids = SECTIONS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const s of SECTIONS) expect(s.name.length).toBeGreaterThan(0);
  });

  for (const s of SECTIONS) {
    test(`${s.id} is well formed at every difficulty`, () => {
      for (const d of DS) {
        for (const seed of SEEDS) {
          const course = buildCourse({ seed, ids: [s.id], d });
          const span = course.sections[0];
          const at = `${s.id} d=${d} seed=${seed}`;
          expect(span.id, at).toBe(s.id);
          // It moves `b.x` on, past its join.
          expect(span.x1 - (span.x0 + JOIN_LEN), at).toBeGreaterThan(150);
          // It starts on the join's deck at y = 0, with the section's checkpoint on it.
          const join = course.boxes.find((b) => b.x === span.x0 && b.look === "deck");
          expect(join?.y, at).toBe(0);
          expect(join!.w, at).toBe(JOIN_LEN);
          expect(
            course.checkpoints.some((c) => c.x > span.x0 && c.x < span.x0 + JOIN_LEN && c.y === 0),
            at,
          ).toBe(true);
          // It ends where the finish deck starts, at y = 0: on a pit's far edge, or on deck at y = 0.
          const after = course.boxes.find((b) => b.x === span.x1 && b.look === "deck");
          expect(after?.y, at).toBe(0);
          for (const b of course.boxes) {
            if (b.period || b.look === "wall" || b.y + b.h <= 0) continue;
            if (b.x < span.x1 && b.x + b.w > span.x1 - 1) expect(b.y, `${at}: what leads into the finish`).toBe(0);
          }
          // Everything it lays is inside it.
          for (const b of course.boxes) {
            if (b.look === "wall" || b.x + b.w <= span.x0 || b.x >= span.x1) continue;
            expect(Math.min(b.x, b.x + b.mx), at).toBeGreaterThanOrEqual(span.x0);
            expect(Math.max(b.x, b.x + b.mx) + b.w, at).toBeLessThanOrEqual(span.x1);
          }
          for (const bar of course.bars) expect(bar.px > span.x0 && bar.px < span.x1, at).toBe(true);
          for (const saw of course.saws) expect(saw.px > span.x0 && saw.px < span.x1, at).toBe(true);
          // Nothing to stand on lower than y = 60, at either end of its travel or tipped (the
          // CPUs take a runner falling past 120 as gone).
          for (const b of course.boxes) expect(b.y + Math.max(0, b.my), `${at} box at ${b.x}`).toBeLessThanOrEqual(60);
          for (const w of course.saws) expect(w.py + w.half * Math.sin(w.max), `${at} saw at ${w.px}`).toBeLessThanOrEqual(60);
        }
      }
    });

    test(`${s.id} leaves no gap a runner could lodge in`, () => {
      for (const d of DS) {
        for (const seed of SEEDS) {
          const parts = surfaces(buildCourse({ seed, ids: [s.id], d }));
          for (let i = 0; i < parts.length; i++) {
            // The nearest thing to its right at about the same height.
            let gap = Infinity;
            for (let j = 0; j < parts.length; j++) {
              if (j === i || Math.abs(parts[j][2] - parts[i][2]) >= 36 || parts[j][0] < parts[i][1]) continue;
              gap = Math.min(gap, parts[j][0] - parts[i][1]);
            }
            if (gap === Infinity || gap === 0) continue;
            expect(
              gap <= 25 || gap >= 36,
              `${s.id} d=${d} seed=${seed}: a gap of ${gap.toFixed(1)} at x=${parts[i][1].toFixed(0)}`,
            ).toBe(true);
          }
        }
      }
    });
  }

  test("the same spec builds the same course", () => {
    const spec = { seed: 42, ids: SECTIONS.map((s) => s.id), d: 0.6 };
    const a = buildCourse(spec);
    const b = buildCourse(spec);
    expect(JSON.stringify({ ...a, cols: [] })).toBe(JSON.stringify({ ...b, cols: [] }));
  });

  test("a section's layout depends only on its own seed and place, not on its neighbours", () => {
    const a = buildCourse({ seed: 9, ids: ["stones", "hammers"], d: 0.6 });
    const b = buildCourse({ seed: 9, ids: ["stones", "pelter"], d: 0.6 });
    const first = (c: Course) => c.boxes.filter((x) => x.x < c.sections[0].x1).map((x) => [x.x, x.y, x.w]);
    expect(first(a)).toEqual(first(b));
  });
});
