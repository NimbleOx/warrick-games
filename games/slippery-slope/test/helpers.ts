import { COURSES, buildCourse, legs, pointAt, type Course, type CourseDef } from "../src/shared/courses";
import { angleTo, newWorld, packInput, placeSled, stepWorld, type Sled, type World } from "../src/shared/sim";

/** A plain def to build test courses from: no features, no scatter. */
function def(id: string, over: Partial<CourseDef>): CourseDef {
  return {
    id,
    name: id,
    blurb: "",
    difficulty: "green",
    points: legs([[20_000]]),
    half: 170,
    powder: 70,
    profile: [[0, 0.25]],
    runout: 1500,
    runoutGrade: -0.04,
    kickers: [],
    gates: [],
    ice: [],
    obstacles: [],
    scatter: { seed: 1, trees: 0, rocks: 0, logs: 0 },
    theme: COURSES[0].theme,
    ...over,
  };
}

/** A straight slope 20,000 long of a constant grade, with the usual piste and powder. */
export function slope(grade: number, half = 170): Course {
  return buildCourse(def(`slope-${grade}-${half}`, { profile: [[0, grade]], half }));
}

/** A straight slope of 0.25: the usual test ground. */
export const STRAIGHT = slope(0.25);
/** A very wide straight slope of 0.25 (the piste 3000 wide): open snow to measure handling on, far from the banks. */
export const WIDE = slope(0.25, 1500);

/** A slope of 0.25 with one bend of radius 900 (turning right 90°), between straights. */
export const BEND = buildCourse(def("bend", { points: legs([[6000], [900, 90], [8000]]) }));

/** A straight slope of 0.25 with a kicker at 5000 along (kick 0.55, 100 either side of the centre line). */
export const KICKED = buildCourse(def("kicked", { kickers: [{ at: 4700 / 18_200, d: 0, half: 100, kick: 0.55 }] }));

/** A straight slope of 0.25 with a speed gate in the middle at 5000 along and a patch of ice from 8000 to 9000 across the whole piste. */
export const FEATURED = buildCourse(
  def("featured", {
    gates: [{ at: 4700 / 18_200, d: 0 }],
    ice: [{ from: 7700 / 18_200, to: 8700 / 18_200, d: 0, half: 170 }],
  }),
);

/** A straight slope of 0.25 with obstacles on the centre line: a tree at 4000 along, a rock at 7000, a log (from 100 left of it to 20 right) at 10,000. */
export const BLOCKED = buildCourse(
  def("blocked", {
    obstacles: [
      { kind: "tree", at: 3700 / 18_200, d: 0 },
      { kind: "rock", at: 6700 / 18_200, d: 0 },
      { kind: "log", at: 9700 / 18_200, d: -40, len: 120 },
    ],
  }),
);

/** A straight slope of 0.25 with a rock in the powder beside each bank (the left one first), too close to the bank to pass between. */
export const WEDGED = buildCourse(
  def("wedged", {
    obstacles: [
      { kind: "rock", at: 3700 / 18_200, d: -200 },
      { kind: "rock", at: 6700 / 18_200, d: 200 },
    ],
  }),
);

/** A world past its countdown, with sleds in `slots` on the grid. */
export function started(slots: number[], course: Course = STRAIGHT, seed = 1): World {
  const w = newWorld(course, slots, seed);
  w.tick = w.go + 1;
  return w;
}

/** Stand a sled at a distance along the run and offset, heading `a` off the run's way, moving at `speed` along its heading. */
export function place(w: World, slot: number, along: number, d = 0, speed = 0, a = 0): Sled {
  const s = placeSled(w, slot, along, 0);
  const p = pointAt(w.course, along, d);
  s.x = p.x;
  s.y = p.y;
  s.a = p.a + a;
  s.d = d;
  s.vx = Math.cos(s.a) * speed;
  s.vy = Math.sin(s.a) * speed;
  return s;
}

/** Step the world n times with these inputs (by slot), collecting the events. */
export function run(
  w: World,
  n: number,
  inputs: (number | undefined)[] | ((w: World) => (number | undefined)[]) = [],
): number[][] {
  const events: number[][] = [];
  for (let i = 0; i < n; i++) {
    stepWorld(w, typeof inputs === "function" ? inputs(w) : inputs);
    events.push(...w.events);
    w.events = [];
  }
  return events;
}

/** A simple rider for tests: steering for an offset a little ahead, tucked or not. */
export function follow(w: World, slot: number, d = 0, tuck = true): number {
  const s = w.sleds[slot];
  if (!s) return 0;
  const p = pointAt(w.course, s.along + 150, d);
  return packInput(Math.max(-1, Math.min(1, angleTo(s, p.x, p.y) * 2)), tuck, false, false);
}

export const ofKind = (events: number[][], kind: number): number[][] => events.filter((e) => e[0] === kind);
