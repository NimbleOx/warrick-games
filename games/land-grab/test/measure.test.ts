// Measurements of the CPU nations and of how matches play out, over a few hundred CPU-only
// matches each. Skipped unless MEASURE is set; MEASURE=300 sets the number of matches (duels get
// two thirds as many). Each table is its own test, so they can run in parallel:
//
//   MEASURE=300 npx vitest run test/measure.test.ts --silent=false -t strength
//
// (`-t duels`, `-t spots`, `-t "flow normal"`, `-t "flow hard"` for the others; no `-t` for all).

import { mulberry32 } from "@warrick/kit/shared/rng";
import { describe, expect, test } from "vitest";
import { TICKS_PER_SEC, WIN_SHARE } from "../src/shared/constants";
import { getMap, MAP_DEFS } from "../src/shared/maps";
import type { CpuLevel, EndReason } from "../src/shared/protocol";
import { play, type Played } from "./cpu-match";

const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const measure = Number(env.MEASURE ?? 0);
const runs = measure > 1 ? Math.floor(measure) : 300;
const LEVELS: CpuLevel[] = ["easy", "normal", "hard"];
const MIN = 60 * TICKS_PER_SEC;
/** A long run takes minutes. */
const LONG = 4 * 60 * 60 * 1000;

const pct = (x: number, of: number) => (of ? `${Math.round((x / of) * 100)}%` : "—");
const share = (x: number) => `${(x * 100).toFixed(1)}%`;
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
function quantile(xs: number[], q: number): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
}
const minutes = (ticks: number) => (ticks / MIN).toFixed(1);

function table(head: string[], rows: (string | number)[][]): string {
  return [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map((r) => `| ${r.join(" | ")} |`)].join(
    "\n",
  );
}

function shuffle<T>(xs: T[], seed: number): T[] {
  const rng = mulberry32(seed);
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** The landmasses of Brackwater, named by a cell of each. */
function landmassOf(cell: number): string {
  const map = getMap(MAP_DEFS[0].id);
  const names: [string, number, number][] = [
    ["mainland", 24, 38],
    ["north island", 62, 15],
    ["north-east island", 106, 16],
    ["south-east island", 96, 68],
    ["south-west island", 14, 70],
    ["south isle", 51, 67],
    ["middle isle", 66, 31],
  ];
  const r = map.region[cell];
  for (const [name, x, y] of names) if (map.region[y * map.w + x] === r) return name;
  return `landmass ${r}`;
}

/** Where on the mainland: west, the neck or east, then north, middle or south. */
function mainlandArea(cell: number): string {
  const map = getMap(MAP_DEFS[0].id);
  const x = cell % map.w;
  const y = Math.floor(cell / map.w);
  const ew = x < 50 ? (x < 25 ? "far west" : "west") : x < 72 ? "neck" : x < 98 ? "east" : "far east";
  const ns = y < 30 ? "north" : y < 46 ? "middle" : "south";
  return `${ew}, ${ns}`;
}

describe.skipIf(!measure)("measure", () => {
  test(
    "strength: eight nations of mixed levels",
    () => {
      const t0 = performance.now();
      // Three easy, three normal and two hard, seats shuffled each match.
      const mix: CpuLevel[] = ["easy", "easy", "easy", "normal", "normal", "normal", "hard", "hard"];
      const wins: Record<string, number> = { easy: 0, normal: 0, hard: 0 };
      const shares: Record<string, number[]> = { easy: [], normal: [], hard: [] };
      const outs: Record<string, number> = { easy: 0, normal: 0, hard: 0 };
      for (let k = 0; k < runs; k++) {
        const levels = shuffle(mix, k + 1);
        const r = play(levels, 1000 + k);
        if (r.winner >= 0) wins[levels[r.winner]]++;
        levels.forEach((l, i) => {
          shares[l].push(r.shares[i]);
          if (!r.match.nations[i].alive) outs[l]++;
        });
      }
      const count = (l: CpuLevel) => mix.filter((x) => x === l).length;
      console.log(
        `\nStrength: ${runs} matches of 3 easy, 3 normal and 2 hard, seats shuffled (${((performance.now() - t0) / 1000).toFixed(0)} s)\n` +
          table(
            ["Level", "Nations", "Wins", "Wins per nation", "Mean final share", "Knocked out"],
            LEVELS.map((l) => [
              l,
              count(l),
              `${wins[l]} (${pct(wins[l], runs)})`,
              pct(wins[l], runs * count(l)),
              share(mean(shares[l])),
              pct(outs[l], runs * count(l)),
            ]),
          ),
      );
    },
    LONG,
  );

  test(
    "duels: two nations on the full map",
    () => {
      const t0 = performance.now();
      const n = Math.max(20, Math.round((runs * 2) / 3));
      const rows: string[][] = [];
      for (const [strong, weak] of [
        ["hard", "normal"],
        ["normal", "easy"],
        ["hard", "easy"],
      ] as [CpuLevel, CpuLevel][]) {
        let wins = 0;
        const ends: Record<string, number> = {};
        const len: number[] = [];
        for (let k = 0; k < n; k++) {
          // Seats swap every other match.
          const swap = k % 2 === 1;
          const r = play(swap ? [weak, strong] : [strong, weak], 5000 + k);
          if (r.winner === (swap ? 1 : 0)) wins++;
          ends[r.reason] = (ends[r.reason] ?? 0) + 1;
          len.push(r.ticks);
        }
        rows.push([
          `${strong} vs ${weak}`,
          `${wins} / ${n} (${pct(wins, n)})`,
          Object.entries(ends)
            .map(([k, v]) => `${k} ${pct(v, n)}`)
            .join(", "),
          `${minutes(quantile(len, 0.5))} min`,
        ]);
      }
      console.log(
        `\nDuels: ${n} each on Brackwater, seats swapped every other match (${((performance.now() - t0) / 1000).toFixed(0)} s)\n` +
          table(["Duel", "Stronger side wins", "Ended by", "Median length"], rows),
      );
    },
    LONG,
  );

  test(
    "spots: where eight normal nations start, and how they do",
    () => {
      const t0 = performance.now();
      const bySlot = Array.from({ length: 8 }, () => ({ n: 0, wins: 0, shares: [] as number[] }));
      const byPlace = new Map<string, { n: number; wins: number; shares: number[]; outs: number }>();
      const add = (key: string, won: boolean, s: number, out: boolean) => {
        let e = byPlace.get(key);
        if (!e) byPlace.set(key, (e = { n: 0, wins: 0, shares: [], outs: 0 }));
        e.n++;
        if (won) e.wins++;
        if (out) e.outs++;
        e.shares.push(s);
      };
      for (let k = 0; k < runs; k++) {
        const r = play(new Array<CpuLevel>(8).fill("normal"), 9000 + k);
        for (let i = 0; i < 8; i++) {
          const won = r.winner === i;
          bySlot[i].n++;
          if (won) bySlot[i].wins++;
          bySlot[i].shares.push(r.shares[i]);
          const land = landmassOf(r.spawns[i]);
          const out = !r.match.nations[i].alive;
          add(land, won, r.shares[i], out);
          if (land === "mainland") add(`mainland: ${mainlandArea(r.spawns[i])}`, won, r.shares[i], out);
        }
      }
      const fair = 1 / 8;
      console.log(
        `\nStarting spots: ${runs} matches of eight normal nations (${((performance.now() - t0) / 1000).toFixed(0)} s)\n` +
          table(
            ["Slot", "Wins", "Mean final share"],
            bySlot.map((s, i) => [i, `${s.wins} (${pct(s.wins, s.n)})`, share(mean(s.shares))]),
          ) +
          "\n\n" +
          table(
            ["Where it started", "Nations", "Wins (per nation)", "Mean final share", "vs fair (12.5%)", "Knocked out"],
            [...byPlace.entries()]
              .sort((a, b) => (a[0] < b[0] ? -1 : 1))
              .map(([k, e]) => [
                k,
                e.n,
                `${e.wins} (${pct(e.wins, e.n)})`,
                share(mean(e.shares)),
                `${(mean(e.shares) / fair).toFixed(2)}×`,
                pct(e.outs, e.n),
              ]),
          ),
      );
    },
    LONG,
  );

  for (const level of ["normal", "hard"] as CpuLevel[]) {
    test(
      `flow ${level}: how matches of eight ${level} nations go`,
      () => {
        const t0 = performance.now();
        const all: Played[] = [];
        for (let k = 0; k < runs; k++) all.push(play(new Array<CpuLevel>(8).fill(level), 20000 + k));
        expect(all.length).toBe(runs);
        const reasons: EndReason[] = ["domination", "clock", "last"];
        const byReason = reasons.map((why) => {
          const xs = all.filter((r) => r.reason === why);
          const t = xs.map((r) => r.ticks);
          return [
            why,
            pct(xs.length, runs),
            xs.length ? `${minutes(quantile(t, 0.1))} / ${minutes(quantile(t, 0.5))} / ${minutes(quantile(t, 0.9))}` : "—",
          ];
        });
        const early = all.filter((r) => r.reason === "domination" && r.ticks < 4 * MIN).length;
        const atLeast5 = all.filter((r) => r.ticks >= 5 * MIN).length;
        const leader = all.map((r) => Math.max(...r.shares));
        const atClock = all.filter((r) => r.reason === "clock").map((r) => Math.max(...r.shares));
        const band = atClock.filter((x) => x >= 0.3 && x <= 0.55).length;
        const alive = [2, 4, 6, 8].map((k) => [
          `${k} min`,
          mean(all.map((r) => r.alive[k])).toFixed(1),
          pct(all.filter((r) => r.alive[k] >= 4).length, runs),
        ]);
        const rush = all.map((r) => (r.rush < 0 ? r.ticks : r.rush));
        console.log(
          `\nHow matches go: ${runs} matches of eight ${level} nations, 8 minutes (${((performance.now() - t0) / 1000).toFixed(0)} s)\n` +
            table(["Ended by", "Matches", "When (10th / median / 90th percentile, min)"], byReason) +
            `\n\nAt least 5 minutes long: ${pct(atLeast5, runs)}. Won by holding ${WIN_SHARE * 100}% before minute 4: ${pct(early, runs)}.\n` +
            `Leader's final share: median ${share(quantile(leader, 0.5))} (10th ${share(quantile(leader, 0.1))}, 90th ${share(quantile(leader, 0.9))}); ` +
            `at the clock, 30–55% in ${pct(band, atClock.length)} of those matches.\n` +
            `Land rush (until under 5% is unclaimed): median ${minutes(quantile(rush, 0.5))} min (10th ${minutes(quantile(rush, 0.1))}, 90th ${minutes(quantile(rush, 0.9))}).\n\n` +
            table(["Minute", "Nations left (mean)", "Matches with half or more left"], alive),
        );
      },
      LONG,
    );
  }
});
