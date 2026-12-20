/// <reference types="node" />
// The recorder: runs every level's script for 2, 3, 4 and solo and writes what came out to
// test/solutions/<level-id>.<2|3|4|solo>.json. Off unless RECORD is set, so `npm test` skips it.
//
//   npm run record -w games/leg-up                     every level
//   npm run record -w games/leg-up -- first-steps      just that level (several: separated by spaces)
//
// (The `record` script is `RECORD=<ids or "all"> vitest run test/record.test.ts`.) A script that
// fails stops that level's recording with its report, and leaves its old recordings as they were.
// TRACE=1 logs the trace of every run. The written files are formatted with the repo's oxfmt, so
// formatting the checkout never changes them.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { TICK_HZ } from "../src/shared/constants";
import { buildLevel } from "../src/shared/level";
import { LEVELS } from "../src/shared/levels";
import { WHOS, runSolution, saveRecording, toRecording, type Recording } from "./solve/harness";
import { solutionFor } from "./solve/index";

const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const want = (env.RECORD ?? "").trim();
const s = (ticks: number) => `${(ticks / TICK_HZ).toFixed(2)} s`;

describe.skipIf(!want)("record", () => {
  const ids = want === "all" || want === "1" ? LEVELS.map((l) => l.id) : want.split(/[\s,]+/);
  const written: string[] = [];

  it("is asked for levels that exist", () => {
    expect(ids.filter((id) => !LEVELS.some((l) => l.id === id))).toEqual([]);
  });

  for (const def of LEVELS.filter((l) => ids.includes(l.id))) {
    it(def.id, () => {
      const sol = solutionFor(def.id);
      if (!sol) throw new Error(`${def.id} has no script: write test/solve/${def.id}.ts and list it in test/solve/index.ts.`);
      const recs: Recording[] = [];
      const lines: string[] = [];
      for (const who of WHOS) {
        if (who === "solo" && typeof sol.solo !== "function") {
          lines.push(`  solo: no solo solution yet (${sol.solo.none})`);
          continue;
        }
        const r = runSolution(def, who, sol, { fullTrace: env.TRACE === "1" });
        if (env.TRACE === "1") console.log(`${def.id} ${who}:\n${r.trace}`);
        if (!r.done) throw new Error(`Not recorded: the script failed, so ${def.id}'s recordings are unchanged.\n${r.failure}`);
        recs.push(toRecording(def, who, r));
        if (who === "solo") lines.push(`  solo:  ${s(r.ticks)}`);
        else {
          const [three, two] = buildLevel(def, who).stars;
          const ok = three >= 1.25 * r.ticks && three <= 3 * r.ticks && two >= 1.5 * three;
          lines.push(
            `  for ${who}: ${s(r.ticks)}  (stars ${s(three)} / ${s(two)}${ok ? "" : `: three stars should be ${s(1.25 * r.ticks)} to ${s(3 * r.ticks)}, two at least 1.5 × three`})`,
          );
        }
      }
      // Only once every count has worked.
      for (const rec of recs) written.push(saveRecording(rec));
      console.log(`${def.id}\n${lines.join("\n")}`);
    });
  }

  afterAll(() => {
    if (!written.length) return;
    const root = `${join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..")}/`;
    const oxfmt = `${root}node_modules/.bin/oxfmt`;
    if (existsSync(oxfmt)) execFileSync(oxfmt, written, { cwd: root });
    console.log(`Wrote ${written.length} recordings.`);
  });
});
