// The CPU archers. The checks below run with the other tests, on pinned seeds. For the tables in
// the report, `MEASURE=1 npx vitest run test/ai.test.ts --silent=false` (in this folder) plays CPU-only
// matches straight through `Game`, no sockets: 200 per table (`MEASURE=500` for more; `PART=ffa` and
// `ARENA=top-shelf` narrow it to some tables and one arena). It measures
// the levels against each other (1v1), three and four equal CPUs free-for-all (by slot, platform and arena)
// and two against two (by team and by side of the arena).
import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { describe, expect, test } from "vitest";
import { newBrain, think, type Brain } from "../src/shared/ai";
import { ARENAS } from "../src/shared/arenas";
import { SIM_HZ, STEPS_PER_FRAME } from "../src/shared/constants";
import type { GameState, Mode } from "../src/shared/protocol";
import { Round, isIn } from "../src/shared/sim";
import { Game, newGameState, type Live } from "../src/worker/game";

const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};

/** A round of CPUs (or idle dummies, for `null`), straight on `Round`: who's left, and how long it took. */
function duel(levels: (CpuLevel | null)[], seed: number, arena: number, maxSeconds = 75) {
  const round = new Round({ seed, arena, seats: levels.map((_, slot) => ({ slot, plat: slot, side: slot })) });
  round.open = true;
  const brains = levels.map((l, i) => (l ? newBrain(l, seed * 31 + i) : null));
  const shots = levels.map(() => 0);
  const hits = levels.map(() => 0);
  while (round.tick < maxSeconds * SIM_HZ && round.sidesStanding().length > 1) {
    brains.forEach((b, i) => b && isIn(round.archers[i]) && think(round, i, b));
    for (let i = 0; i < STEPS_PER_FRAME; i++) round.step();
    for (const e of round.frame().ev ?? []) {
      if (e.e === "shot") shots[e.by]++;
      if (e.e === "hit" && e.by !== e.on) hits[e.by]++;
    }
  }
  return { round, shots, hits, standing: round.standing() };
}

describe("the CPU archers", () => {
  test("hit a standing target on every arena, at every level", () => {
    for (const level of ["easy", "normal", "hard"] as const) {
      let shots = 0;
      let hits = 0;
      for (let arena = 0; arena < ARENAS.length; arena++) {
        for (const seed of [1, 2, 3]) {
          // The dummy goes down inside a minute (three for an easy CPU, which takes its time).
          const d = duel([level, null], seed, arena, level === "easy" ? 180 : 60);
          shots += d.shots[0];
          hits += d.hits[0];
          expect(d.standing).toEqual([0]);
        }
      }
      expect(hits / shots).toBeGreaterThan(level === "easy" ? 0.15 : 0.25);
    }
  });

  test("never aim at a team-mate", () => {
    for (const seed of [1, 2, 3, 4]) {
      const round = new Round({
        seed,
        arena: seed % ARENAS.length,
        seats: [0, 1, 2, 3].map((slot) => ({ slot, plat: slot, side: slot < 2 ? 0 : 1 })),
      });
      round.open = true;
      const brains: Brain[] = [0, 1, 2, 3].map((i) => newBrain("hard", seed * 10 + i));
      let aimed = 0;
      while (round.tick < 40 * SIM_HZ && round.sidesStanding().length > 1) {
        brains.forEach((b, i) => {
          if (!isIn(round.archers[i])) return;
          think(round, i, b);
          const aim = b.shot?.aim;
          if (aim?.at !== "archer") return;
          aimed++;
          expect(round.archers[aim.slot].side).not.toBe(round.archers[i].side);
        });
        for (let i = 0; i < STEPS_PER_FRAME; i++) round.step();
        for (const e of round.frame().ev ?? []) {
          if (e.e === "hit") expect(round.archers[e.by].side).not.toBe(round.archers[e.on].side);
        }
      }
      expect(aimed).toBeGreaterThan(0);
    }
  });

  test("hard beats easy more often than not (pinned seeds)", () => {
    let hard = 0;
    let easy = 0;
    for (let seed = 1; seed <= 24; seed++) {
      // Each side of the arena in turn.
      const flip = seed % 2 === 0;
      const d = duel(flip ? ["easy", "hard"] : ["hard", "easy"], seed, seed % ARENAS.length);
      if (d.standing.length !== 1) continue;
      if ((d.standing[0] === 0) !== flip) hard++;
      else easy++;
    }
    expect(hard).toBeGreaterThan(easy * 2);
  });

  // ---------------------------------------------------------------- measuring

  const measure = Number(env.MEASURE ?? 0);
  test.skipIf(!measure)(
    "measure: the levels, three and four in a free-for-all, and two against two",
    () => {
      const n = measure > 1 ? measure : 200;
      const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : "-");
      const secs = (rs: RoundStat[]) => (rs.reduce((t, r) => t + r.seconds, 0) / Math.max(1, rs.length)).toFixed(1);
      const clocked = (rs: RoundStat[]) => pct(rs.filter((r) => r.how !== "last").length, rs.length);

      const part = env.PART ?? "levels,plats,ffa,teams";
      // `ARENA=top-shelf` measures one arena only.
      const arenas = ARENAS.map((_, i) => i).filter((i) => !env.ARENA || ARENAS[i].id === env.ARENA);

      // The levels, one against one.
      if (part.includes("levels")) console.log(`\n1v1, ${n} matches each (first to 3, arenas shuffled)`);
      console.log("pairing            | matches A | rounds A | rounds B | draws | avg round | on the clock");
      for (const [a, b] of !part.includes("levels")
        ? []
        : ([
            ["hard", "normal"],
            ["normal", "easy"],
            ["hard", "easy"],
            ["hard", "hard"],
            ["normal", "normal"],
          ] as const)) {
        let wonA = 0;
        const rounds: RoundStat[] = [];
        let ra = 0;
        let rb = 0;
        let draws = 0;
        for (let i = 0; i < n; i++) {
          // A takes the first seat in every other match.
          const swap = i % 2 === 1;
          const m = cpuMatch(swap ? [b, a] : [a, b]);
          const sideA = swap ? 1 : 0;
          if (m.winner === sideA) wonA++;
          for (const r of m.rounds) {
            rounds.push(r);
            if (r.side === null) draws++;
            else if (r.side === sideA) ra++;
            else rb++;
          }
        }
        console.log(
          `${`${a} vs ${b}`.padEnd(18)} | ${pct(wonA, n).padStart(9)} | ${pct(ra, rounds.length).padStart(8)} | ${pct(rb, rounds.length).padStart(8)} | ${pct(draws, rounds.length).padStart(5)} | ${`${secs(rounds)} s`.padStart(9)} | ${clocked(rounds)}`,
        );
      }

      // Two equal CPUs: which platform wins, each arena.
      if (part.includes("plats")) {
        console.log(`\nTwo normal CPUs, ${n} matches per arena: share of rounds won`);
        console.log("arena       | plat 0 | plat 1 | draws | avg round | on the clock");
        for (const arena of arenas) {
          const rounds: RoundStat[] = [];
          for (let i = 0; i < n; i++) rounds.push(...cpuMatch(["normal", "normal"], { arena: ARENAS[arena].id }).rounds);
          const byPlat = [0, 1].map((plat) =>
            pct(rounds.filter((r) => r.side !== null && r.homes[r.side] === plat).length, rounds.length),
          );
          console.log(
            `${ARENAS[arena].name.padEnd(11)} | ${byPlat.map((x) => x.padStart(6)).join(" | ")} | ${pct(rounds.filter((r) => r.side === null).length, rounds.length).padStart(5)} | ${`${secs(rounds)} s`.padStart(9)} | ${clocked(rounds)}`,
          );
        }
      }

      // Three or four equal CPUs, each arena: by seat, and by platform (left to right).
      const ffa = [
        [3, "normal"],
        [4, "easy"],
        [4, "normal"],
        [4, "hard"],
      ] as const;
      for (const [count, level] of part.includes("ffa") ? ffa : []) {
        const seats = Array.from({ length: count }, (_, i) => i);
        console.log(`\n${count} ${level} CPUs, free-for-all, ${n} matches per arena: share of rounds won`);
        console.log(
          `arena       | ${seats.map((i) => `slot ${i}`).join(" | ")} | ${seats.map((i) => `plat ${i}`).join(" | ")} | draws | avg round | on the clock`,
        );
        for (const arena of arenas) {
          const rounds: RoundStat[] = [];
          for (let i = 0; i < n; i++) {
            rounds.push(
              ...cpuMatch(
                seats.map(() => level),
                { arena: ARENAS[arena].id },
              ).rounds,
            );
          }
          const bySlot = seats.map((slot) => pct(rounds.filter((r) => r.side === slot).length, rounds.length));
          const byPlat = seats.map((plat) =>
            pct(rounds.filter((r) => r.side !== null && r.homes[r.side] === plat).length, rounds.length),
          );
          const draws = pct(rounds.filter((r) => r.side === null).length, rounds.length);
          console.log(
            `${ARENAS[arena].name.padEnd(11)} | ${[...bySlot, ...byPlat].map((x) => x.padStart(6)).join(" | ")} | ${draws.padStart(5)} | ${`${secs(rounds)} s`.padStart(9)} | ${clocked(rounds)}`,
          );
        }
      }

      // Two against two.
      if (!part.includes("teams")) return;
      console.log(`\nTwo normal CPUs against two, ${n} matches per arena: share of rounds won`);
      console.log("arena       | Sun  | Moon | left side | right side | draws | avg round | on the clock");
      for (const arena of arenas) {
        const rounds: RoundStat[] = [];
        for (let i = 0; i < n; i++) {
          rounds.push(...cpuMatch(["normal", "normal", "normal", "normal"], { mode: "teams", arena: ARENAS[arena].id }).rounds);
        }
        const won = (f: (r: RoundStat) => boolean) => pct(rounds.filter((r) => r.side !== null && f(r)).length, rounds.length);
        // The left side is the team on the layout's first platform.
        const leftTeam = (r: RoundStat) => r.sides[r.homes.indexOf(0)];
        console.log(
          `${ARENAS[arena].name.padEnd(11)} | ${won((r) => r.side === 0).padStart(4)} | ${won((r) => r.side === 1).padStart(4)} | ${won((r) => r.side === leftTeam(r)).padStart(9)} | ${won((r) => r.side !== leftTeam(r)).padStart(10)} | ${pct(rounds.filter((r) => r.side === null).length, rounds.length).padStart(5)} | ${`${secs(rounds)} s`.padStart(9)} | ${clocked(rounds)}`,
        );
      }
    },
    3_600_000,
  );
});

interface RoundStat {
  side: number | null;
  how: string;
  seconds: number;
  arena: number;
  /** By slot: the platform each archer stood on, and their side. */
  homes: number[];
  sides: number[];
}

/** A whole match of CPUs, through `Game` as the room plays it. */
function cpuMatch(levels: CpuLevel[], opts: { mode?: Mode; arena?: string; rounds?: number } = {}) {
  const s: GameState = newGameState("CPUS", 0);
  const io = { now: () => 0, isConnected: () => false };
  let live: Live | null = null;
  const act = (fn: (g: Game) => void) => {
    const g = new Game(s, io, live);
    fn(g);
    live = g.live;
  };
  // A host to set the match up, who then goes and leaves it to the CPUs.
  act((g) => {
    const host = g.addHuman("Host");
    host.spectator = true;
    g.updateSettings(host.id, { mode: opts.mode ?? "ffa", arena: opts.arena ?? "shuffle", rounds: opts.rounds ?? 3 });
    for (const l of levels) g.addCpu(host.id, l);
    g.leave(host.id);
  });
  s.hostId = s.players[0].id;
  act((g) => g.start(s.hostId));
  const rounds: RoundStat[] = [];
  for (let i = 0; i < 100_000 && s.phase !== "results"; i++) {
    const before = s.phase;
    act((g) => g.tick());
    if (before === "playing" && s.phase === "roundEnd") {
      const round = (live as Live | null)!.round;
      rounds.push({
        side: s.last!.side,
        how: s.last!.how,
        seconds: (round.tick - s.goTick) / SIM_HZ,
        arena: s.arena,
        homes: round.archers.map((a) => a.home),
        sides: round.archers.map((a) => a.side),
      });
    }
  }
  return { winner: s.results?.side ?? null, rounds };
}
