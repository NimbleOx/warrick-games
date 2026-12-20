// Every level can be finished, by every number of players: each level's recorded solution for 2,
// 3, 4 and solo is replayed exactly and must finish it, its star times must fit the recording,
// and the script that made it must still finish the level fresh and when nudged (so it doesn't
// work by luck). The recordings are made by `npm run record -w games/leg-up` (record.test.ts).
//
// TRACE=1 (or TRACE=<level-id>) puts the whole trace of every script run in a failure's message,
// and logs it when the run succeeds too: `TRACE=first-steps npx vitest run test/solutions.test.ts`.
import { describe, expect, it } from "vitest";
import { IN_GRAB, IN_UP, INTRO_TICKS, TICK_HZ, secs } from "../src/shared/constants";
import { buildLevel } from "../src/shared/level";
import { LEVELS } from "../src/shared/levels";
import { TEST_LEVEL } from "../src/shared/levels/test-level";
import type { LevelDef } from "../src/shared/types";
import { EXAMPLE_LEVEL, exampleSolution } from "./solve/example";
import {
  WHOS,
  levelVersion,
  loadRecording,
  picture,
  replay,
  runSolution,
  toRecording,
  whereAll,
  when,
  type LevelSolution,
  type RunOpts,
  type Who,
} from "./solve/harness";
import { SOLUTIONS, solutionFor } from "./solve/index";

const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const traced = (id: string) => env.TRACE === "1" || (env.TRACE ?? "").split(",").includes(id);
const label = (who: Who) => (who === "solo" ? "solo" : `for ${who}`);
const s = (ticks: number) => `${(ticks / TICK_HZ).toFixed(2)} s`;

/** The nudges every script must survive: everyone starting 2 units right, 2 left, and the programs starting 3 ticks late. */
const NUDGES: { name: string; nudge: RunOpts["nudge"] }[] = [
  { name: "fresh", nudge: undefined },
  { name: "everyone 2 units right", nudge: { dx: 2 } },
  { name: "everyone 2 units left", nudge: { dx: -2 } },
  { name: "the first input 3 ticks late", nudge: { delay: 3 } },
];

/** Runs a script fresh and nudged; fails with the script's own report if any run doesn't finish. */
function checkScript(def: LevelDef, who: Who, sol: LevelSolution): void {
  for (const { name, nudge } of NUDGES) {
    const r = runSolution(def, who, sol, { nudge, fullTrace: traced(def.id) });
    if (traced(def.id) && r.done) console.log(`${def.id} ${label(who)}, ${name}: done in ${s(r.ticks)}\n${r.trace}`);
    if (!r.done) throw new Error(`The script didn't finish the level (${name}).\n${r.failure}`);
  }
}

const rerecord = (id: string) =>
  `Run \`npm run record -w games/leg-up -- ${id}\` to record it again (and fix the script if that fails).`;

describe("solutions", () => {
  it("every level has a script, and every script is for a level", () => {
    expect(LEVELS.filter((l) => !solutionFor(l.id)).map((l) => l.id)).toEqual([]);
    expect(SOLUTIONS.filter((sol) => !LEVELS.includes(sol.level)).map((sol) => sol.level.id)).toEqual([]);
  });

  for (const def of LEVELS) {
    const sol = solutionFor(def.id);
    if (!sol) continue;
    for (const who of WHOS) {
      const name = `${def.id} ${label(who)}`;
      if (who === "solo" && typeof sol.solo !== "function") {
        // Solo is optional per level for now: listed by name, as skipped.
        it.skip(`${name}: no solo solution yet (${sol.solo.none})`, () => {});
        continue;
      }
      describe(name, () => {
        it("has a recording, and replaying it finishes the level", () => {
          const rec = loadRecording(def.id, who);
          if (!rec) throw new Error(`${name} has no recording (test/solutions/${def.id}.${who}.json). ${rerecord(def.id)}`);
          expect(rec.level).toBe(def.id);
          expect(rec.count).toBe(who);
          const r = replay(def, rec);
          if (!r.done) {
            const why =
              rec.version !== levelVersion(def, who)
                ? "The level has changed since it was recorded."
                : "The level is as it was when recorded, so the physics must have changed.";
            throw new Error(
              `${name}: the recording no longer finishes the level. ${why} ${rerecord(def.id)}\n\nWhere everyone was when the replay gave up:\n${whereAll(r.world)}`,
            );
          }
        });

        if (who !== "solo") {
          it("its star times fit the recording", () => {
            const rec = loadRecording(def.id, who);
            if (!rec) return; // Said above.
            const ticks = replay(def, rec).ticks;
            const [three, two] = buildLevel(def, who).stars;
            const bad: string[] = [];
            if (three < 1.25 * ticks || three > 3 * ticks)
              bad.push(
                `three stars in ${s(three)}, but the recording takes ${s(ticks)}: three stars should be between ${s(1.25 * ticks)} and ${s(3 * ticks)}`,
              );
            if (two < 1.5 * three) bad.push(`two stars in ${s(two)}: at least 1.5 × three stars, ${s(1.5 * three)}`);
            if (bad.length) throw new Error(`${name}'s star times (in the level's stars[${who}]): ${bad.join("; ")}.`);
          });
        }

        it("its script finishes the level fresh, and nudged", () => checkScript(def, who, sol));
      });
    }
  }
});

describe("the worked example (test/solve/example.ts)", () => {
  for (const who of WHOS) it(`finishes ${label(who)}, fresh and nudged`, () => checkScript(EXAMPLE_LEVEL, who, exampleSolution));

  it("a recording of it replays the same, for a team and solo", () => {
    for (const who of [3, "solo"] as const) {
      const run = runSolution(EXAMPLE_LEVEL, who, exampleSolution);
      const r = replay(EXAMPLE_LEVEL, toRecording(EXAMPLE_LEVEL, who, run));
      expect(r.done).toBe(true);
      expect(r.ticks).toBe(run.ticks);
    }
  });
});

describe("the harness", () => {
  it("a step that times out says who, which step, when, and where everyone was, with pictures", () => {
    const stuck: LevelSolution = {
      level: EXAMPLE_LEVEL,
      team: function* (a) {
        if (a.slot === 1) {
          yield* a.runTo(500);
          yield* a.step("cross", a.waitFor(when.open(0), secs(2)));
        }
        yield* a.stay();
      },
      solo: { none: "a test" },
    };
    const r = runSolution(EXAMPLE_LEVEL, 2, stuck);
    expect(r.done).toBe(false);
    const f = r.failure!;
    expect(f).toContain("example for 2: p1 failed: timed out");
    expect(f).toContain("in: cross › waitFor(mover 0 open)");
    expect(f).toMatch(/at t +\d+/);
    expect(f).toContain("plate a (x 140–200, y 480): up, load 0/1");
    expect(f).toContain("mover 0 (door");
    expect(f).toContain("The level (");
    expect(f).toContain("Close up on p1");
  });

  it("an expect that fails says so, and a level left unfinished says who wasn't home", () => {
    const bad: LevelSolution = {
      level: EXAMPLE_LEVEL,
      team: function* (a) {
        a.expect(when.plateDown("a"), "plate a down at the start");
        yield* a.stay();
      },
      solo: { none: "a test" },
    };
    expect(runSolution(EXAMPLE_LEVEL, 2, bad).failure).toContain("p0 failed: expected plate a down at the start");
    const idle: LevelSolution = { ...bad, team: (a) => a.stay() };
    const r = runSolution(EXAMPLE_LEVEL, 2, idle, { maxTicks: INTRO_TICKS + 30 });
    expect(r.failure).toContain("not finished");
    expect(r.failure).toContain("doing: stay");
  });

  it("a picture shows the characters, the ground and the exit", () => {
    const r = runSolution(TEST_LEVEL, 2, { level: TEST_LEVEL, team: (a) => a.stay(), solo: { none: "" } }, { maxTicks: 10 });
    const pic = picture(r.world).join("\n");
    for (const ch of ["0", "1", "#", ":", "=", "P", "o", "!"]) expect(pic).toContain(ch);
  });

  it("in solo, swapping back to a character that holds keeps hold until the player presses and lets go", () => {
    const sol: LevelSolution = {
      level: TEST_LEVEL,
      team: (a) => a.stay(),
      solo: function* (p) {
        yield* p.holding(p.idle(5)); // the first holds grab
        p.swap();
        yield* p.idle(3);
        p.swap();
        yield* p.idle(3); // back on the first, the key up: still holding
        yield* p.letGo("throw");
        yield* p.stay();
      },
    };
    const r = runSolution(TEST_LEVEL, "solo", sol, { maxTicks: INTRO_TICKS + 30 });
    const first = r.inputs[0].slice(INTRO_TICKS);
    // Held from the first tick through both swaps, never dropped, until the release with up.
    const drop = first.findIndex((b) => !(b & IN_GRAB));
    expect(drop).toBeGreaterThan(11);
    expect(first.slice(0, drop).every((b) => b & IN_GRAB)).toBe(true);
    expect(first[drop]).toBe(IN_UP);
    expect(first[drop - 1]).toBe(IN_UP | IN_GRAB);
    // The player pressed grab again (a fresh press) before letting go.
    const key = r.player!.key.slice(INTRO_TICKS);
    expect(key.slice(11, drop + 1)).toContain(IN_GRAB);
  });
  // From the first-steps designer: p0 runs into p1 from behind as they hop the step, and the
  // shove (a gain in speed far past what the legs give) was once learned as the character's
  // acceleration. Steering then judged every press too big for the last few units, and p1 stood
  // 5 short of 1060 after jumping the pit until runJump timed out. The level is the start of
  // First Steps as it was then, kept here so a redesign of that level doesn't lose the case.
  it("runTo can't stall short of its target after a shove and a landing", () => {
    const level: LevelDef = {
      id: "runto-stall",
      name: "runTo stall",
      idea: "A step to hop, then a pit.",
      w: 1400,
      h: 800,
      spawn: { x: 160, y: 700 },
      parts: [
        { t: "solid", x: 0, y: 700, w: 820, h: 100 },
        { t: "solid", x: 960, y: 700, w: 440, h: 100 },
        { t: "solid", x: 0, y: 0, w: 40, h: 700, look: "stone" },
        { t: "solid", x: 400, y: 640, w: 160, h: 60, look: "stone" },
        { t: "checkpoint", x: 700, y: 700 },
        { t: "checkpoint", x: 1060, y: 700 },
        { t: "exit", x: 1200, y: 600, w: 160, h: 100 },
      ],
      stars: { 2: [18, 30], 3: [21, 35], 4: [25, 42] },
    };
    const sol: LevelSolution = {
      level,
      team: function* (a) {
        yield* a.runJump(330, 580, { timeout: secs(5) });
        if (a.slot === 1) {
          yield* a.runJump(800, 1060, { timeout: secs(5) });
          a.signal("stopped");
        }
        yield* a.stay();
      },
      solo: { none: "a test" },
    };
    const r = runSolution(level, 2, sol, { maxTicks: secs(12) });
    // Nobody goes home, so the level isn't finished; what matters is that no step timed out.
    expect(r.failure ?? "").not.toMatch(/timed out/);
    expect(r.trace).toContain('p1 signals "stopped"');
    expect(Math.abs(r.world.chars[1].x - 1060)).toBeLessThanOrEqual(3);
  });
});
