// How the CPU levels do, alone and against each other, over whole seeded matches:
// `npm run sim -w games/sweep-stakes`. SIM_MATCHES sets how many matches a line-up plays (300),
// SIM_ONLY picks line-ups by name (comma-separated substrings), SIM_MINES the density for the
// main line-ups (normal), SIM_STYLES other CPU numbers to try (see below). Each run on the same settings prints the same numbers.
import { it } from "vitest";
import type { DENSITY } from "../src/shared/constants";
import { CPU_STYLES } from "../src/shared/ai";
import type { Aim, CpuLevel } from "../src/shared/protocol";
import { median, playMatch, playRound } from "./sim";

// Node's, which the worker's types leave out.
declare const process: { env: Record<string, string | undefined>; stdout: { write(text: string): void } };

const MATCHES = Number(process.env.SIM_MATCHES ?? 300);
const ONLY = (process.env.SIM_ONLY ?? "").split(",").filter(Boolean);
const MINES = (process.env.SIM_MINES ?? "normal") as keyof typeof DENSITY;
const LEVELS: CpuLevel[] = ["easy", "normal", "hard"];

// SIM_STYLES tries other numbers without editing ai.ts: JSON such as {"hard":{"pace":600}}.
const tried = JSON.parse(process.env.SIM_STYLES ?? "{}") as Partial<Record<CpuLevel, object>>;
for (const level of LEVELS) Object.assign(CPU_STYLES[level], tried[level] ?? {});

interface LineUp {
  name: string;
  levels: CpuLevel[];
  mines: keyof typeof DENSITY;
  aim: Aim;
  /** Report each seat on its own (for seat balance) rather than by level. */
  bySeat?: boolean;
}

const LINEUPS: LineUp[] = [
  { name: "solo", levels: ["easy", "normal", "hard"], mines: MINES, aim: "random" },
  { name: "solo-leader", levels: ["easy", "normal", "hard"], mines: MINES, aim: "leader" },
  ...LEVELS.map((l): LineUp => ({ name: `4${l}`, levels: [l, l, l, l], mines: MINES, aim: "random", bySeat: true })),
  { name: "hard2-normal2", levels: ["hard", "normal", "hard", "normal"], mines: MINES, aim: "random" },
  { name: "normal2-easy2", levels: ["normal", "easy", "normal", "easy"], mines: MINES, aim: "random" },
  { name: "8mixed", levels: ["easy", "normal", "hard", "easy", "normal", "hard", "normal", "hard"], mines: MINES, aim: "random" },
  {
    name: "8mixed-leader",
    levels: ["easy", "normal", "hard", "easy", "normal", "hard", "normal", "hard"],
    mines: MINES,
    aim: "leader",
  },
  { name: "2normal", levels: ["normal", "normal"], mines: MINES, aim: "random", bySeat: true },
  { name: "solo-light", levels: ["easy", "normal", "hard"], mines: "light", aim: "random" },
  { name: "solo-heavy", levels: ["easy", "normal", "hard"], mines: "heavy", aim: "random" },
];

const f0 = (x: number) => (Number.isFinite(x) ? x.toFixed(0) : "-");
const f1 = (x: number) => (Number.isFinite(x) ? x.toFixed(1) : "-");
const f2 = (x: number) => (Number.isFinite(x) ? x.toFixed(2) : "-");
const pct = (n: number, d: number) => (d ? `${Math.round((100 * n) / d)}%` : "-");
const pad = (s: string, n: number) => s.padStart(n);
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);

/** Clear times with nobody else on the field: each level alone, so no trouble lands. */
function alone(mines: keyof typeof DENSITY): string {
  const lines = [`alone (${mines} mines, ${MATCHES} rounds each): median clear s, p10-p90, mines hit`];
  for (const level of LEVELS) {
    const cells: string[] = [];
    for (let round = 1; round <= 3; round++) {
      const at: number[] = [];
      const hits: number[] = [];
      for (let g = 0; g < MATCHES; g++) {
        const run = playRound({ round, levels: [level], mines, aim: "random", seed: 1_000_003 * round + g });
        if (run.seats[0].at !== null) at.push(run.seats[0].at / 1000);
        hits.push(run.seats[0].hits);
      }
      at.sort((a, b) => a - b);
      const q = (p: number) => at[Math.min(at.length - 1, Math.floor(p * at.length))];
      cells.push(`r${round} ${f0(median(at))} (${f0(q(0.1))}-${f0(q(0.9))}) ${f1(mean(hits))}x`);
    }
    lines.push(`  ${level.padEnd(7)} ${cells.join("   ")}`);
  }
  return lines.join("\n");
}

function report(u: LineUp): string {
  const labels = u.levels.map((l, i) => (u.bySeat ? `${l}#${i}` : l));
  const groups = [...new Set(labels)];
  const acc = new Map(
    groups.map((g) => [
      g,
      {
        seats: 0,
        wins: 0,
        points: [] as number[],
        place: [] as number[],
        at: [[], [], []] as number[][],
        ran: [0, 0, 0],
        done: [0, 0, 0],
        firsts: [0, 0, 0],
        hits: [] as number[],
        sent: [] as number[],
        fog: [] as number[],
        cave: [] as number[],
        magpie: [] as number[],
        caved: [] as number[],
      },
    ]),
  );
  for (const g of groups) acc.get(g)!.seats = labels.filter((l) => l === g).length;
  const lengths: number[][] = [[], [], []];
  const capped = [0, 0, 0];
  for (let m = 0; m < MATCHES; m++) {
    const run = playMatch(u.levels, u.mines, u.aim, 7919 * m + 17);
    const place = run.totals.map((t) => 1 + run.totals.filter((o) => o > t).length);
    labels.forEach((g, i) => {
      const a = acc.get(g)!;
      if (run.winner === i) a.wins++;
      a.points.push(run.totals[i]);
      a.place.push(place[i]);
      run.rounds.forEach((rd, r) => {
        const s = rd.seats[i];
        a.ran[r]++;
        if (s.at !== null) {
          a.done[r]++;
          a.at[r].push(s.at / 1000);
        }
        if (s.place === 1) a.firsts[r]++;
        a.hits.push(s.hits);
        a.sent.push(s.sent);
        a.fog.push(s.got.fog);
        a.cave.push(s.got.cave);
        a.magpie.push(s.got.magpie);
        a.caved.push(s.caved);
      });
    });
    run.rounds.forEach((rd, r) => {
      lengths[r].push(rd.length / 1000);
      if (!rd.finished) capped[r]++;
    });
  }
  const head =
    `${u.name}: ${u.levels.join(" ")}, ${u.mines} mines, aim ${u.aim}, ${MATCHES} matches. ` +
    `Round length median s r1/r2/r3 ${lengths.map((l) => f0(median(l))).join("/")}` +
    `, max ${lengths.map((l) => f0(Math.max(...l))).join("/")}, ended by cap ${capped.map((c) => pct(c, MATCHES)).join("/")}`;
  const cols =
    "            win   pts  place |  clear s (done%)  r1        r2        r3     | 1st% r1/r2/r3 | per round: hit  sent  fog  cave  mag  caved";
  const rows = groups.map((g) => {
    const a = acc.get(g)!;
    const clear = [0, 1, 2].map((r) => `${pad(f0(median(a.at[r])), 4)} (${pad(pct(a.done[r], a.ran[r]), 4)})`).join(" ");
    const firsts = [0, 1, 2].map((r) => pct(a.firsts[r], a.ran[r])).join("/");
    return (
      `  ${g.padEnd(9)} ${pad(pct(a.wins, MATCHES * a.seats), 4)} ${pad(f0(mean(a.points)), 5)} ${pad(f2(mean(a.place)), 6)} |` +
      `  ${clear}   | ${pad(firsts, 12)}  |            ${f2(mean(a.hits))}  ${f2(mean(a.sent))}  ${f2(mean(a.fog))}  ${f2(mean(a.cave))}  ${f2(mean(a.magpie))}  ${f1(mean(a.caved))}`
    );
  });
  return [head, cols, ...rows].join("\n");
}

const pick = (name: string) => !ONLY.length || ONLY.some((o) => name.includes(o));

if (pick("alone")) it("each level alone", () => void process.stdout.write(`\n${alone(MINES)}\n`));
for (const u of LINEUPS) {
  if (!pick(u.name)) continue;
  it(u.name, () => {
    const t0 = performance.now();
    const text = report(u);
    process.stdout.write(`\n${text}\n  (${((performance.now() - t0) / 1000).toFixed(1)} s)\n`);
  });
}
