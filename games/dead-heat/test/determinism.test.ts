import { describe, expect, test } from "vitest";
import { makeCourse } from "../src/shared/course";
import { hash, newRunner } from "../src/shared/runner";
import { runPlan, solve } from "../src/shared/solver";
import aiSource from "../src/shared/ai.ts?raw";
import constantsSource from "../src/shared/constants.ts?raw";
import courseSource from "../src/shared/course.ts?raw";
import obstaclesSource from "../src/shared/obstacles.ts?raw";
import paceSource from "../src/shared/pace.ts?raw";
import protocolSource from "../src/shared/protocol.ts?raw";
import runnerSource from "../src/shared/runner.ts?raw";
import solverSource from "../src/shared/solver.ts?raw";
import trackSource from "../src/shared/track.ts?raw";

/** FNV-1a over numbers (each as 32 bits). */
function fnv(nums: Iterable<number>): number {
  let h = 0x811c9dc5;
  for (const n of nums) {
    let v = n | 0;
    for (let k = 0; k < 4; k++) {
      h = Math.imul(h ^ (v & 0xff), 0x01000193);
      v >>>= 8;
    }
  }
  return h >>> 0;
}

describe("determinism", () => {
  test("the shared code uses only arithmetic that every browser rounds the same", () => {
    const sources = {
      aiSource,
      constantsSource,
      courseSource,
      obstaclesSource,
      paceSource,
      protocolSource,
      runnerSource,
      solverSource,
      trackSource,
    };
    for (const [name, src] of Object.entries(sources)) {
      const code = src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
      expect(code, name).not.toMatch(/Math\.(?!sqrt|abs|min|max|floor|round|imul)\w+/);
      expect(code, name).not.toMatch(/\*\*/);
      expect(code, name).not.toMatch(/Date\.now|performance\.now|new Date/);
    }
  });

  test("a pinned seed gives the same course, the same solver run and the same hashes (golden)", () => {
    const course = makeCourse(20261220, { pickups: true });
    const drops = course.pickups.map((p) => p.i);
    const courseHash = fnv(course.byId.flatMap((o) => [o.id, Math.round(o.x * 1000), ...Object.values(o.p)]));
    const s = solve(course, drops);
    expect(s.ok).toBe(true);
    const plan = s.plan!;
    const states: number[] = [];
    const end = runPlan(course, drops, plan, newRunner(), (_, r) => states.push(hash(r)));
    expect(end.phase).toBe("done");
    expect({
      obstacles: course.obstacles.length,
      pickups: course.pickups.length,
      courseHash,
      planHash: fnv(plan.held),
      statesHash: fnv(states),
      end: hash(end),
      steps: s.steps,
    }).toEqual(GOLDEN);
  });
});

// From a run on Node; every browser and the worker must give the same.
const GOLDEN = {
  obstacles: 33,
  pickups: 7,
  courseHash: 2771687653,
  planHash: 759371413,
  statesHash: 714603461,
  end: 1616163661,
  steps: 5153,
};
