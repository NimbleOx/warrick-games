// CPU drivers. The checks below run with the other tests, on pinned seeds. For the tables in the
// README, `MEASURE=1 npx vitest run test/ai.test.ts --silent=false` (in this folder) drives every
// stage 200 times per level (`MEASURE=500` for more; `STAGE=<id part>` for some), plays matches
// between the levels from those runs, and drops a car at rest every few hundred units along every
// stage to check nowhere traps it.
import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { mulberry32 } from "@warrick/kit/shared/rng";
import { describe, expect, test } from "vitest";
import { CpuPilot } from "../src/shared/ai";
import { FINISH_GRACE, POINTS, TICK_HZ } from "../src/shared/constants";
import { makePilot } from "../src/shared/pilot";
import { EV_CHECKPOINT, EV_FINISH, EV_WRECK, IN_BRAKE, IN_GAS, startCar, stepCar, type Car } from "../src/shared/sim";
import { STAGES, groundAt, type Stage } from "../src/shared/stages";
import { pickStages } from "../src/worker/game";

const LEVELS: CpuLevel[] = ["easy", "normal", "hard"];

/**
 * The driver who never lifts: gas on the ground, and in the air just enough lean to stay level.
 * Speed should be a decision, so this one should come to grief on nearly every stage.
 */
const flatOut = { decide: (c: Car) => ((c.touch & 3) === 0 ? (c.a > 0.12 ? IN_BRAKE : c.a < -0.12 ? IN_GAS : 0) : IN_GAS) };
const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};

interface Run {
  /** Finish tick, or -1. */
  time: number;
  wrecks: number;
  /** Ticks from each checkpoint (the start too) to the next one or the finish. */
  legs: number[];
  ms: number;
  steps: number;
  inputs: number[];
}

function driveStage(stage: Stage, level: CpuLevel | "flat-out", seed: number, from?: Car, maxTicks = stage.capTicks): Run {
  const c = from ?? startCar(stage);
  const p = level === "flat-out" ? { ...flatOut, stats: { steps: 0 } } : new CpuPilot(level, seed);
  const legs: number[] = [];
  const inputs: number[] = [];
  let legAt = c.tick;
  let wrecks = 0;
  const t0 = performance.now();
  while (c.tick < maxTicks && c.finish < 0) {
    const bits = p.decide(c, stage);
    inputs.push(bits);
    stepCar(c, bits, stage);
    for (const e of c.events) {
      if (e.k === EV_WRECK) wrecks++;
      if (e.k === EV_CHECKPOINT || e.k === EV_FINISH) {
        legs.push(c.tick - legAt);
        legAt = c.tick;
      }
    }
  }
  return { time: c.finish, wrecks, legs, ms: performance.now() - t0, steps: p.stats.steps, inputs };
}

/** A car at rest at x, level, wheels on the ground, with the checkpoints before x counted as crossed. */
function carAt(stage: Stage, x: number): Car {
  const c = startCar(stage);
  const ground = (at: number) => Math.max(groundAt(stage, at - 36), groundAt(stage, at + 36));
  const dx = x - c.x;
  const dy = ground(x) - ground(c.x);
  c.x += dx;
  c.y += dy;
  for (let i = 0; i < 2; i++) {
    c.wx[i] += dx;
    c.wy[i] += dy;
  }
  while (c.cp + 1 < stage.checkpoints.length && stage.checkpoints[c.cp + 1].x <= x) c.cp++;
  return c;
}

/** Spots along a stage where a car can sit: on solid ground, not on or by a mover, not in a pit. */
function spots(stage: Stage, every: number): number[] {
  const out: number[] = [];
  for (let x = stage.checkpoints[0].x + every; x < stage.finish - 100; x += every) {
    const g = [x - 60, x, x + 60].map((at) => groundAt(stage, at));
    if (g.some((y) => y < stage.floor + 1000)) continue;
    if (Math.max(...g) - Math.min(...g) > 80) continue;
    if (stage.movers.some((m) => Math.abs(m.px - x) < m.reach + 120)) continue;
    out.push(x);
  }
  return out;
}

describe("CPU drivers", () => {
  test("every level is a pilot, and drives the same from the same seed", () => {
    for (const level of LEVELS) expect(makePilot(level, 1)).toBeInstanceOf(CpuPilot);
    const stage = STAGES.find((s) => s.id === "lift-off")!;
    const a = driveStage(stage, "easy", 42, undefined, 900);
    const b = driveStage(stage, "easy", 42, undefined, 900);
    expect(a.inputs).toEqual(b.inputs);
  });

  // Hard is a clean, quick driver: it finishes every stage on its first go with a pinned seed,
  // and no leg between checkpoints takes it more than 7 seconds, so a wreck never costs much
  // more than 8 (the leg, and the 1.25-second wreck).
  for (const stage of STAGES) {
    test(`hard finishes ${stage.name} cleanly, and its checkpoints are close enough together`, () => {
      const r = driveStage(stage, "hard", 7);
      expect(r.time).toBeGreaterThan(0);
      expect(r.time).toBeLessThan(stage.capTicks);
      expect(r.wrecks).toBe(0);
      expect(Math.max(...r.legs) / TICK_HZ).toBeLessThan(7);
      // Its inputs, played back on a fresh car, finish at the same tick: the room would agree.
      const again = startCar(stage);
      for (const bits of r.inputs) stepCar(again, bits, stage);
      expect(again.finish).toBe(r.time);
    }, 30_000);
  }

  // Holding gas isn't enough: the hazards (crests, doubles, low roofs, shut gates, drawbridges and
  // lifts) catch a car that never lifts on all but the gentlest stages, and catch it more than once
  // (or for good), so a lucky beat at one mover doesn't get it through.
  test("flat out, with the car kept level, finishes at most two stages cleanly and is caught twice on the rest", () => {
    const runs = STAGES.map((stage) => ({ id: stage.id, r: driveStage(stage, "flat-out", 0) }));
    const clean = runs.filter(({ r }) => r.time >= 0 && r.wrecks === 0).map(({ id }) => id);
    expect(clean.length).toBeLessThanOrEqual(2);
    const once = runs.filter(({ r }) => r.time >= 0 && r.wrecks === 1).map(({ id }) => id);
    expect(once).toEqual([]);
  }, 60_000);

  test("a CPU can't be trapped: dropped anywhere along a stage, it gets on or is put back", () => {
    // A sample here (every 1,500 units); the measurement scans every 300.
    for (const stage of STAGES) {
      for (const x of spots(stage, 1500)) {
        const c = carAt(stage, x);
        const cp = c.cp;
        const start = c.tick;
        const p = new CpuPilot("hard", 3);
        let ok = false;
        while (c.tick < start + 25 * TICK_HZ && !ok) {
          stepCar(c, p.decide(c, stage), stage);
          ok = c.cp > cp || c.finish >= 0 || c.events.some((e) => e.k === EV_WRECK);
        }
        expect({ stage: stage.id, x, ok }).toEqual({ stage: stage.id, x, ok: true });
      }
    }
  }, 120_000);

  const measure = Number(env.MEASURE ?? 0);
  test.skipIf(!measure)(
    "measure: every stage and level, matches between the levels, and traps",
    () => {
      const runs = measure > 1 ? measure : 200;
      const only = env.STAGE;
      const stages = STAGES.filter((s) => !only || s.id.includes(only));
      const results = new Map<string, Run[]>();
      const rows: string[] = [
        "| Stage | CPU | Finished | Median time | Wrecks / run | Longest leg (median) | ms per game-second |",
        "| --- | --- | --- | --- | --- | --- | --- |",
      ];
      // The flat-out driver has no luck in it: one run per stage.
      const flat: string[] = ["| Stage | Flat out | Wrecks |", "| --- | --- | --- |"];
      for (const stage of stages) {
        const r = driveStage(stage, "flat-out", 0);
        flat.push(`| ${stage.name} | ${r.time >= 0 ? `${(r.time / TICK_HZ).toFixed(1)} s` : "—"} | ${r.wrecks} |`);
      }
      console.log(`\nFlat out, the car kept level:\n${flat.join("\n")}\n`);
      let ms = 0;
      let ticks = 0;
      const cost: Record<string, [number, number]> = {};
      for (const stage of stages) {
        for (const level of LEVELS) {
          const rs: Run[] = [];
          for (let seed = 1; seed <= runs; seed++) rs.push(driveStage(stage, level, seed * 7919));
          results.set(`${stage.index}/${level}`, rs);
          const done = rs
            .filter((r) => r.time >= 0)
            .map((r) => r.time)
            .sort((a, b) => a - b);
          const med = done.length ? `${(done[done.length >> 1] / TICK_HZ).toFixed(1)} s` : "—";
          const wrecks = rs.reduce((a, r) => a + r.wrecks, 0) / runs;
          const legs = rs
            .filter((r) => r.wrecks === 0 && r.time >= 0)
            .map((r) => Math.max(...r.legs))
            .sort((a, b) => a - b);
          const leg = legs.length ? `${(legs[legs.length >> 1] / TICK_HZ).toFixed(1)} s` : "—";
          const t = rs.reduce((a, r) => a + (r.time >= 0 ? r.time : stage.capTicks), 0);
          const m = rs.reduce((a, r) => a + r.ms, 0);
          const c = (cost[level] ??= [0, 0]);
          c[0] += m;
          c[1] += t;
          ms += m;
          ticks += t;
          rows.push(
            `| ${stage.name} | ${level} | ${Math.round((done.length / runs) * 100)}% | ${med} | ${wrecks.toFixed(2)} | ${leg} | ${((m / t) * TICK_HZ).toFixed(1)} |`,
          );
        }
      }
      const costs = LEVELS.map((l) => `${l} ${((cost[l][0] / cost[l][1]) * TICK_HZ).toFixed(1)}`).join(", ");
      console.log(
        `\n${runs} runs per stage and level:\n${rows.join("\n")}\n\nms of CPU per game-second: ${costs} (all ${((ms / ticks) * TICK_HZ).toFixed(1)})\n`,
      );

      // Matches between one CPU of each level, from the runs above: the stages as a match picks
      // them, each car's time from a different run, the finish countdown and cap as the room has them.
      if (!only) {
        const out: string[] = [
          "| Stages | CPU | Points / match | Match wins | Stage wins | Stages not finished |",
          "| --- | --- | --- | --- | --- | --- |",
        ];
        for (const count of [3, 5, 7]) {
          const matches = runs * 2;
          const sum = Object.fromEntries(LEVELS.map((l) => [l, { points: 0, wins: 0, stageWins: 0, dnf: 0 }]));
          for (let mi = 0; mi < matches; mi++) {
            const rng = mulberry32(1000 + mi);
            const picks = pickStages(count, rng);
            const pts: Record<string, number> = { easy: 0, normal: 0, hard: 0 };
            for (const si of picks) {
              const stage = STAGES[si];
              const times = LEVELS.map((l) => results.get(`${si}/${l}`)![Math.floor(rng() * runs)].time);
              const first = Math.min(...times.filter((t) => t >= 0));
              const end = Math.min(stage.capTicks, first + FINISH_GRACE);
              const t = times.map((x) => (x >= 0 && x <= end ? x : -1));
              const order = LEVELS.map((l, i) => ({ l, t: t[i] }))
                .filter((x) => x.t >= 0)
                .sort((a, b) => a.t - b.t);
              order.forEach((x, i) => {
                const place = i > 0 && order[i - 1].t === x.t ? order.findIndex((y) => y.t === x.t) : i;
                pts[x.l] += POINTS[place];
                if (place === 0) sum[x.l].stageWins++;
              });
              LEVELS.forEach((l, i) => {
                if (t[i] < 0) sum[l].dnf++;
              });
            }
            const top = Math.max(...LEVELS.map((l) => pts[l]));
            for (const l of LEVELS) {
              sum[l].points += pts[l];
              if (pts[l] === top) sum[l].wins++;
            }
          }
          for (const l of LEVELS) {
            const x = sum[l];
            const pct = (v: number, of: number) => `${Math.round((v / of) * 100)}%`;
            out.push(
              `| ${count} | ${l} | ${(x.points / matches).toFixed(1)} | ${pct(x.wins, matches)} | ${pct(x.stageWins, matches * count)} | ${pct(x.dnf, matches * count)} |`,
            );
          }
        }
        console.log(
          `\nMatches of one CPU of each level (${runs * 2} per length; ties count as wins for each):\n${out.join("\n")}\n`,
        );
      }

      // Traps: a car dropped at rest every 300 units, driven by hard, gets past the next
      // checkpoint or is put back within 25 seconds.
      const traps: string[] = [];
      let tried = 0;
      for (const stage of stages) {
        for (const x of spots(stage, 300)) {
          tried++;
          const c = carAt(stage, x);
          const cp = c.cp;
          const p = new CpuPilot("hard", 11);
          let ok = false;
          while (c.tick < 25 * TICK_HZ && !ok) {
            stepCar(c, p.decide(c, stage), stage);
            ok = c.cp > cp || c.finish >= 0 || c.events.some((e) => e.k === EV_WRECK);
          }
          if (!ok) traps.push(`${stage.id} at ${x}`);
        }
      }
      console.log(`\nTraps: ${traps.length} of ${tried} spots${traps.length ? `: ${traps.join(", ")}` : ""}\n`);
    },
    3_600_000,
  );
});
