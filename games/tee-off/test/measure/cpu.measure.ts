import { it } from "vitest";
import { ROOM_BUDGET } from "../../src/shared/ai";
import { TICK_HZ } from "../../src/shared/constants";
import { FIN_HOLED, FIN_STROKES, FIN_TIME } from "../../src/shared/sim";
import { f1, f2, holes, LEVELS, mean, pct, play, quantile, RUNS, table, type Play } from "./cpuPlay";

/**
 * Tee Off's CPU measurement: solo holes per level, the room's cost and a par from the CPUs (the
 * matches of four are the `cpu-matches-*` files, run alongside). `npm run measure -w games/tee-off
 * -- cpu`; `RUNS=50` for fewer runs (default 300), `HOLE=<id or index>` for one hole (and no
 * matches). It prints tables and asserts nothing.
 */

const solo = new Map<string, Play[]>();

it("solo, per hole and level", () => {
  const t0 = performance.now();
  const rows: (string | number)[][] = [];
  for (const h of holes)
    for (const lv of LEVELS) {
      const ps: Play[] = [];
      for (let r = 0; r < RUNS; r++) ps.push(play(h, [lv], 1000 + r));
      solo.set(`${h.id}:${lv}`, ps);
      const sc = ps.map((p) => p.score[0]);
      const holed = ps.filter((p) => p.why[0] === FIN_HOLED);
      const hs = holed.map((p) => p.score[0]);
      const n = (k: number): string => pct(hs.filter((s) => (k < 5 ? s === k : s >= 5)).length, ps.length);
      const secs = ps.map((p) => p.secs[0]);
      const trials = ps.reduce((a, p) => a + p.trials[0], 0);
      const putts = ps.reduce((a, p) => a + p.putts[0], 0);
      const ms = ps.reduce((a, p) => a + p.ms[0], 0);
      rows.push([
        `${h.index + 1} ${h.name} (par ${h.par})`,
        lv,
        ps.length,
        f2(mean(sc)),
        quantile(sc, 0.5),
        n(1),
        n(2),
        n(3),
        n(4),
        n(5),
        pct(holed.length, ps.length),
        pct(ps.filter((p) => p.why[0] === FIN_STROKES).length, ps.length),
        pct(ps.filter((p) => p.why[0] === FIN_TIME).length, ps.length),
        f1(quantile(secs, 0.5)),
        f1(quantile(secs, 0.9)),
        f1(trials / putts),
        f1(ms / putts),
      ]);
    }
  table(
    `Solo, ${RUNS} runs per hole and level (${f1((performance.now() - t0) / 1000)} s)`,
    [
      "hole",
      "level",
      "runs",
      "mean",
      "median",
      "in 1",
      "2",
      "3",
      "4",
      "5+",
      "holed",
      "out: strokes",
      "out: time",
      "s median",
      "s p90",
      "trials/putt",
      "ms/putt",
    ],
    rows,
  );
});

it("room cost: seven hard golfers on one hole", () => {
  const rows: (string | number)[][] = [];
  const count = Math.max(3, Math.round(RUNS / 20));
  for (const h of holes) {
    const tick: number[] = [];
    const waits: number[] = [];
    for (let r = 0; r < count; r++) {
      const p = play(h, ["hard", "hard", "hard", "hard", "hard", "hard", "hard"], 9000 + r);
      tick.push(...p.tickMs);
      waits.push(...p.waits.map((t) => t / TICK_HZ));
    }
    rows.push([
      `${h.index + 1} ${h.name}`,
      count,
      f2(quantile(tick, 0.5)),
      f2(quantile(tick, 0.99)),
      f2(Math.max(...tick)),
      f2(quantile(waits, 0.5)),
      f2(quantile(waits, 0.9)),
      f2(Math.max(...waits)),
    ]);
  }
  table(
    `Room cost: seven hard golfers, ROOM_BUDGET ${ROOM_BUDGET}`,
    ["hole", "holes played", "ms/tick median", "p99", "worst", "wait s median", "p90", "worst"],
    rows,
  );
});

it("par from the CPUs", () => {
  const rows: (string | number)[][] = [];
  for (const h of holes) {
    const hard = (solo.get(`${h.id}:hard`) ?? []).map((p) => p.score[0]);
    const normal = (solo.get(`${h.id}:normal`) ?? []).map((p) => p.score[0]);
    if (!hard.length) continue;
    // Par: hard's typical score, leaning a little toward normal's.
    const par = Math.max(2, Math.round(0.7 * mean(hard) + 0.3 * mean(normal) - 0.15));
    rows.push([`${h.index + 1} ${h.name}`, h.par, f2(mean(hard)), quantile(hard, 0.5), f2(mean(normal)), par]);
  }
  table("Par from the CPUs", ["hole", "par now", "hard mean", "hard median", "normal mean", "suggested par"], rows);
});
