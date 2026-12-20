import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { mulberry32, shuffle } from "@warrick/kit/shared/rng";
import { describe, it } from "vitest";
import { steer } from "../src/shared/ai";
import { LAYOUTS, startSpots } from "../src/shared/layouts";
import { DEFAULT_SETTINGS, placeRound, simConfig, type Settings } from "../src/shared/protocol";
import { Sim, lengthOf } from "../src/shared/sim";

// CPU-only matches played headlessly, the way the room plays them, to measure the CPUs and the
// tuning. Slow, so skipped unless asked for:
//   MEASURE=1 npx vitest run test/measure.test.ts        (from games/tail-spin)
// MATCHES=n changes how many matches each table plays (default 300).

declare const process: { env: Record<string, string | undefined>; stdout: { write(text: string): void } };

const MATCHES = Number(process.env.MATCHES ?? 300);
const SETTINGS: Settings = { ...DEFAULT_SETTINGS, rounds: 3, minutes: 2, speed: "classic", pickups: true };

interface RoundRecord {
  layout: number;
  /** By start index: the player seated there, their length at the buzzer, place, points. */
  seat: { player: number; length: number; best: number; place: number; points: number; win: number }[];
  longest: number;
  crashes: Record<string, number>;
  takes: Record<string, number>;
  pickups: number;
  cuts: number;
  sprintTicks: number;
  snakeTicks: number;
}

interface MatchRecord {
  levels: CpuLevel[];
  points: number[];
  /** Share of the match win (1, or split on a full tie). */
  win: number[];
  rounds: RoundRecord[];
}

/** One match: `levels[p]` is player p's level. The seating is shuffled each round. */
function playMatch(levels: CpuLevel[], seed: number, ms: { ticks: number; ms: number; max: number } | null = null): MatchRecord {
  const rng = mulberry32(seed);
  const n = levels.length;
  const firstLayout = Math.floor(rng() * LAYOUTS.length);
  const points = levels.map(() => 0);
  const wins = levels.map(() => 0);
  const bests = levels.map(() => 0);
  const rounds: RoundRecord[] = [];
  for (let r = 0; r < SETTINGS.rounds; r++) {
    const layout = (firstLayout + r) % LAYOUTS.length;
    const cfg = simConfig(SETTINGS, n, layout);
    const starts = startSpots(n, cfg.w, cfg.h, rng);
    const seating = shuffle(
      rng,
      levels.map((_, p) => p),
    );
    const sim = Sim.create(
      cfg,
      starts.map((st, k) => ({ id: `p${seating[k]}`, ...st })),
      Math.floor(rng() * 2 ** 31),
    );
    const brainRng = mulberry32(Math.floor(rng() * 2 ** 31));
    const rec: RoundRecord = {
      layout,
      seat: [],
      longest: 0,
      crashes: {},
      takes: {},
      pickups: 0,
      cuts: 0,
      sprintTicks: 0,
      snakeTicks: 0,
    };
    while (!sim.over) {
      const t0 = ms ? performance.now() : 0;
      for (let k = 0; k < n; k++) {
        const move = steer(sim, k, levels[seating[k]], brainRng);
        if (move.dir !== null) sim.queueTurn(k, move.dir);
        sim.setSprint(k, move.sprint);
      }
      if (ms) {
        const took = performance.now() - t0;
        ms.ms += took;
        ms.max = Math.max(ms.max, took);
        ms.ticks++;
      }
      const f = sim.step();
      for (const op of f.e) {
        if (op.k === "crash") rec.crashes[op.why] = (rec.crashes[op.why] ?? 0) + 1;
        else if (op.k === "take") rec.takes[op.kind] = (rec.takes[op.kind] ?? 0) + 1;
        else if (op.k === "pickup") rec.pickups++;
        else if (op.k === "cut") rec.cuts++;
      }
      for (const s of sim.snakes) {
        if (!s.alive) continue;
        rec.snakeTicks++;
        if (s.sprint) rec.sprintTicks++;
      }
    }
    const result = placeRound(
      r + 1,
      sim.snakes.map((s) => ({ id: s.id, length: lengthOf(s), best: s.best })),
    );
    const firsts = result.rows.filter((row) => row.place === 1).length;
    for (let k = 0; k < n; k++) {
      const s = sim.snakes[k];
      const row = result.rows.find((x) => x.id === s.id)!;
      const p = seating[k];
      points[p] += row.points;
      if (row.place === 1 && firsts === 1) wins[p]++;
      bests[p] = Math.max(bests[p], s.best);
      rec.seat.push({
        player: p,
        length: row.length,
        best: s.best,
        place: row.place,
        points: row.points,
        win: row.place === 1 ? 1 / firsts : 0,
      });
      rec.longest = Math.max(rec.longest, s.best);
    }
    rounds.push(rec);
  }
  // The match: most points, then rounds won, then the longest snake; level on all three, shared.
  const key = (p: number) => points[p] * 1e6 + wins[p] * 1e3 + bests[p];
  const top = Math.max(...levels.map((_, p) => key(p)));
  const winners = levels.map((_, p) => key(p) === top);
  const nw = winners.filter(Boolean).length;
  return { levels, points, win: winners.map((x) => (x ? 1 / nw : 0)), rounds };
}

function pct(x: number): string {
  return `${(100 * x).toFixed(1)}%`;
}

/** Half-width of a rough 95% interval for a rate p over m tries. */
function ci(p: number, m: number): string {
  return `±${(100 * 1.96 * Math.sqrt((p * (1 - p)) / m)).toFixed(1)}%`;
}

function strength(name: string, levels: CpuLevel[]): void {
  const by = new Map<CpuLevel, { win: number; points: number; length: number; rounds: number; seats: number }>();
  for (let m = 0; m < MATCHES; m++) {
    const rec = playMatch(levels, 1000 + m * 7919);
    levels.forEach((lv, p) => {
      const b = by.get(lv) ?? { win: 0, points: 0, length: 0, rounds: 0, seats: 0 };
      b.win += rec.win[p];
      b.points += rec.points[p];
      b.seats++;
      for (const r of rec.rounds) {
        b.length += r.seat.find((x) => x.player === p)!.length;
        b.rounds++;
      }
      by.set(lv, b);
    });
  }
  const lines = [
    `${name}: ${MATCHES} matches of ${levels.length} (${levels.join(", ")}); a fair share of wins is ${pct(1 / levels.length)} a snake`,
  ];
  lines.push("level   match wins/snake  points/match  length at buzzer");
  for (const [lv, b] of by) {
    lines.push(
      `${lv.padEnd(7)} ${pct(b.win / b.seats).padStart(16)}  ${(b.points / b.seats).toFixed(2).padStart(12)}  ${(b.length / b.rounds).toFixed(1).padStart(16)}`,
    );
  }
  log(lines.join("\n"));
}

function balance(level: CpuLevel, n: number): void {
  const seatWin = new Array(n).fill(0);
  const seatPts = new Array(n).fill(0);
  const layWin = LAYOUTS.map(() => new Array(n).fill(0));
  const layRounds = LAYOUTS.map(() => 0);
  const layCrashes = LAYOUTS.map(() => 0);
  const layLength = LAYOUTS.map(() => 0);
  let rounds = 0;
  for (let m = 0; m < MATCHES; m++) {
    const rec = playMatch(new Array(n).fill(level), 50_000 + m * 104_729);
    for (const r of rec.rounds) {
      rounds++;
      layRounds[r.layout]++;
      for (const k in r.crashes) layCrashes[r.layout] += r.crashes[k];
      for (const s of r.seat) layLength[r.layout] += s.length;
      r.seat.forEach((s, k) => {
        seatWin[k] += s.win;
        seatPts[k] += s.points;
        layWin[r.layout][k] += s.win;
      });
    }
  }
  const p = 1 / n;
  const lines = [
    `balance, ${n} ${level} snakes: ${rounds} rounds. Expected round wins ${pct(p)} ${ci(p, rounds)} per start index (${ci(p, rounds / LAYOUTS.length)} within one layout)`,
  ];
  lines.push(`start index      ${Array.from({ length: n }, (_, k) => String(k).padStart(7)).join("")}`);
  lines.push(`round wins       ${seatWin.map((x) => pct(x / rounds).padStart(7)).join("")}`);
  lines.push(`points/round     ${seatPts.map((x) => (x / rounds).toFixed(2).padStart(7)).join("")}`);
  LAYOUTS.forEach((lay, l) => {
    const per = layRounds[l] * n;
    lines.push(
      `${lay.name.padEnd(16)} ${layWin[l].map((x) => pct(x / layRounds[l]).padStart(7)).join("")}  (${layRounds[l]} rounds; a snake crashes ${(layCrashes[l] / per).toFixed(2)} times a round, and is ${(layLength[l] / per).toFixed(1)} long at the buzzer)`,
    );
  });
  log(lines.join("\n"));
}

function feel(level: CpuLevel, sizes: number[]): void {
  const lines = [
    `feel, ${level} CPUs, ${MATCHES} matches (${MATCHES * 3} rounds) a field size; per snake per round unless it says`,
    "snakes  len@buzzer  max len@buzzer  best/snake  longest/round  crashes (wall self body head)   down@buzzer  sprinting  pickups taken (ghost freeze shears)  cuts/round",
  ];
  for (const n of sizes) {
    let rounds = 0;
    let len = 0;
    let maxLen = 0;
    let best = 0;
    let longest = 0;
    let down = 0;
    const crashes: Record<string, number> = { wall: 0, self: 0, body: 0, head: 0 };
    const takes: Record<string, number> = { ghost: 0, freeze: 0, shears: 0 };
    let pickups = 0;
    let cuts = 0;
    let sprint = 0;
    let snakeTicks = 0;
    for (let m = 0; m < MATCHES; m++) {
      const rec = playMatch(new Array(n).fill(level), 90_000 + m * 15_485_863);
      for (const r of rec.rounds) {
        rounds++;
        for (const s of r.seat) {
          len += s.length;
          maxLen = Math.max(maxLen, s.length);
          best += s.best;
          if (s.length === 0) down++;
        }
        longest += r.longest;
        for (const k in r.crashes) crashes[k] = (crashes[k] ?? 0) + r.crashes[k];
        for (const k in r.takes) takes[k] += r.takes[k];
        pickups += r.pickups;
        cuts += r.cuts;
        sprint += r.sprintTicks;
        snakeTicks += r.snakeTicks;
      }
    }
    const per = rounds * n;
    const taken = takes.ghost + takes.freeze + takes.shears;
    const cr = ["wall", "self", "body", "head"].map((k) => (crashes[k] / per).toFixed(2)).join(" ");
    const totalCr = ((crashes.wall + crashes.self + crashes.body + crashes.head) / per).toFixed(2);
    lines.push(
      `${String(n).padStart(6)}  ${(len / per).toFixed(1).padStart(10)}  ${String(maxLen).padStart(14)}  ${(best / per).toFixed(1).padStart(10)}  ${(longest / rounds).toFixed(1).padStart(13)}  ${totalCr.padStart(5)} (${cr})  ${pct(down / per).padStart(11)}  ${pct(sprint / snakeTicks).padStart(9)}  ${pct(taken / pickups).padStart(5)} of ${(pickups / rounds).toFixed(1)}/round (${["ghost", "freeze", "shears"].map((k) => (takes[k] / rounds).toFixed(2)).join(" ")})  ${(cuts / rounds).toFixed(2)}`,
    );
  }
  log(lines.join("\n"));
}

// A table takes minutes to play, so the usual five-second limit is lifted.
describe.skipIf(!process.env.MEASURE)("measure the CPUs", { timeout: 3_600_000 }, () => {
  const only = process.env.ONLY;
  const want = (name: string) => !only || only.split(",").includes(name);

  it.runIf(want("cost"))("cost: 8 CPUs on the big arena", () => {
    for (const level of ["easy", "normal", "hard"] as CpuLevel[]) {
      const ms = { ticks: 0, ms: 0, max: 0 };
      for (let m = 0; m < 4; m++) playMatch(new Array(8).fill(level), 7 + m, ms);
      log(
        `cost: 8 ${level} CPUs on 44 x 28, ${(ms.ms / ms.ticks).toFixed(3)} ms a tick for all 8 on average, ${ms.max.toFixed(2)} ms at worst (${ms.ticks} ticks)`,
      );
    }
  });

  it.runIf(want("strength"))("strength", () => {
    const fields: [string, CpuLevel[]][] = [
      ["hard v normal", ["hard", "normal"]],
      ["normal v easy", ["normal", "easy"]],
      ["hard v easy", ["hard", "easy"]],
      ["2 hard v 2 normal", ["hard", "hard", "normal", "normal"]],
      ["2 normal v 2 easy", ["normal", "normal", "easy", "easy"]],
      ["2 each", ["easy", "easy", "normal", "normal", "hard", "hard"]],
    ];
    // FIELDS=0,3 plays only those (to split the work over several processes).
    const pick = process.env.FIELDS?.split(",").map(Number);
    fields.forEach(([name, levels], k) => (!pick || pick.includes(k)) && strength(name, levels));
  });

  it.runIf(want("balance"))("starting-spot balance", () => {
    for (const n of (process.env.SIZES ?? "2,4,8").split(",").map(Number)) balance("normal", n);
  });

  it.runIf(want("feel"))("feel", () => {
    for (const level of (process.env.LEVELS ?? "normal,hard").split(",")) feel(level as CpuLevel, [2, 4, 6, 8]);
  });
});

/** Straight to the terminal: vitest holds back a passing test's console. */
function log(text: string): void {
  process.stdout.write(`${text}\n\n`);
}
