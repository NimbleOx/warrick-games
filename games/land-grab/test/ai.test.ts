// CPU nations: they pick legal spots, expand, build, sail, make and break truces, give orders the
// rules allow, replay the same from a seed, and think cheaply. Matches run on a random seed, so
// these check what holds whoever wins, or what happens over a batch of seeds; strength and balance
// are measured in measure.test.ts.

import { describe, expect, it } from "vitest";
import { newBrain, think, type Brain } from "../src/shared/ai";
import { MAX_NATIONS, NONE, TICKS_PER_SEC, TUNE } from "../src/shared/constants";
import { getMap, MAP_DEFS } from "../src/shared/maps";
import type { CpuLevel } from "../src/shared/protocol";
import { atPeace, spawnError } from "../src/shared/rules";
import { Match } from "../src/shared/sim";
import { play } from "./cpu-match";
import { fingerprint } from "./helpers";

const MIN = 60 * TICKS_PER_SEC;
const LEVELS: CpuLevel[] = ["easy", "normal", "hard"];
const map = () => getMap(MAP_DEFS[0].id);

// Shared CI machines are slower than a laptop. No Node types here, hence the cast.
const ci = !!(globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.CI;
const slack = ci ? 3 : 1;

/** Everything that must hold of a match at any moment. */
function invariants(m: Match): string | null {
  const cells = new Array<number>(m.nations.length).fill(0);
  for (let c = 0; c < m.map.size; c++) {
    const o = m.owner[c];
    if (o === NONE) continue;
    if (!m.map.terrain[c]) return `sea cell ${c} is held`;
    if (o >= m.nations.length) return `cell ${c} held by ${o}`;
    cells[o]++;
  }
  for (let i = 0; i < m.nations.length; i++) {
    const x = m.nations[i];
    if (x.cells !== cells[i]) return `nation ${i} counts ${x.cells} cells, holds ${cells[i]}`;
    if (!Number.isFinite(x.pop) || x.pop < 0) return `nation ${i} has ${x.pop} people`;
    if (m.stage === "battle" && x.alive !== x.cells > 0) return `nation ${i} alive ${x.alive} with ${x.cells} cells`;
  }
  for (const a of m.attacks) {
    if (!(a.troops >= 0) || !m.nations[a.from].alive) return `attack ${JSON.stringify(a)}`;
    if (a.to !== NONE && atPeace(m, a.from, a.to)) return `attack across a truce ${a.from}>${a.to}`;
  }
  const boats = new Array<number>(m.nations.length).fill(0);
  for (const b of m.boats) if (++boats[b.from] > TUNE.maxBoats) return `nation ${b.from} has too many boats`;
  for (const b of m.buildings) if (m.owner[b.cell] !== b.owner) return `a ${b.kind} at ${b.cell} isn't on its owner's land`;
  return null;
}

/** A match of CPUs on Brackwater, with its brains, for tests that drive it themselves. */
function cpuMatch(levels: CpuLevel[], seed: number, minutes = 8): { m: Match; brains: Brain[] } {
  const m = new Match(map(), levels.length, minutes * MIN, seed);
  return { m, brains: levels.map((l, i) => newBrain(l, seed * 977 + i)) };
}

function tick(m: Match, brains: Brain[]): void {
  for (let i = 0; i < brains.length; i++) think(m, i, brains[i]);
  m.step();
}

describe("CPU nations", () => {
  it("pick legal spots, a second or more into the pick, at every level", () => {
    for (const level of LEVELS) {
      for (const seed of [1, 2, 3]) {
        const { m, brains } = cpuMatch(new Array<CpuLevel>(8).fill(level), seed);
        let first = -1;
        while (m.stage === "pick") {
          tick(m, brains);
          if (first < 0 && m.nations.some((x) => x.spawn >= 0)) first = m.n;
        }
        expect(first).toBeGreaterThanOrEqual(TICKS_PER_SEC);
        // Every nation picked its own spot (none was handed one), and each is legal where it is.
        expect(brains.every((b) => b.orders > 0 && b.refused === 0)).toBe(true);
        m.nations.forEach((x, i) => {
          const others = m.nations.filter((_, j) => j !== i).map((y) => y.spawn);
          expect(x.spawn).toBeGreaterThanOrEqual(0);
          expect(m.map.regionSize[m.map.region[x.spawn]]).toBeGreaterThanOrEqual(TUNE.minSpawnRegion);
          for (const s of others) {
            const dx = (s % m.map.w) - (x.spawn % m.map.w);
            const dy = Math.floor(s / m.map.w) - Math.floor(x.spawn / m.map.w);
            expect(dx * dx + dy * dy).toBeGreaterThanOrEqual(TUNE.spawnGap * TUNE.spawnGap);
          }
        });
      }
    }
  });

  it("expand, and hold a healthy share of the land after two minutes, at every level", () => {
    // A fair share is an eighth (12.5%): normal and hard get about that or more among normal
    // nations, easy about half of it.
    const least: Record<CpuLevel, number> = { easy: 0.03, normal: 0.07, hard: 0.08 };
    for (const level of LEVELS) {
      for (const seed of [11, 12]) {
        // One of this level among seven normal nations.
        const levels = new Array<CpuLevel>(8).fill("normal");
        levels[seed % 8] = level;
        const r = play(levels, seed, { stopAt: 2 * MIN });
        const mine = r.shares[seed % 8];
        expect({ level, seed, mine: mine > least[level] }).toEqual({ level, seed, mine: true });
        // And together the eight have taken most of the map.
        expect(r.shares.reduce((a, b) => a + b, 0)).toBeGreaterThan(0.75);
      }
    }
  });

  it("give orders the rules allow, through a whole match, with every invariant holding", () => {
    for (const seed of [21, 22]) {
      const levels: CpuLevel[] = ["easy", "normal", "hard", "normal", "easy", "hard", "normal", "hard"];
      let broken: string | null = null;
      const r = play(levels, seed, {
        each: (m) => {
          if (!broken && m.n % 5 === 0) broken = invariants(m);
        },
      });
      expect(broken).toBeNull();
      expect(r.match.stage).toBe("over");
      const orders = r.brains.reduce((a, b) => a + b.orders, 0);
      const refused = r.brains.reduce((a, b) => a + b.refused, 0);
      expect(orders).toBeGreaterThan(500);
      expect(refused).toBe(0);
    }
  });

  it("build every kind of building, sail, attack each other, and make and break truces, over a batch", () => {
    const seen: Record<string, number> = {};
    for (let seed = 31; seed < 37; seed++) {
      const r = play(new Array<CpuLevel>(8).fill(seed % 2 ? "normal" : "hard"), seed);
      for (const [k, v] of Object.entries(r.events)) seen[k] = (seen[k] ?? 0) + v;
    }
    for (const k of [
      "built:city",
      "built:fort",
      "built:port",
      "sail",
      "landed:true",
      "war",
      "truce:offer",
      "truce:on",
      "truce:breaking",
    ])
      expect({ k, seen: (seen[k] ?? 0) > 0 }).toEqual({ k, seen: true });
  });

  it("sail from an island to other land", () => {
    // Slot 0 starts on the north-east island (a spot given before the CPUs think); the rest pick.
    let reached = 0;
    const seeds = [41, 42, 43, 44];
    for (const seed of seeds) {
      const { m, brains } = cpuMatch(new Array<CpuLevel>(8).fill("normal"), seed);
      const spot = 16 * m.map.w + 106;
      expect(spawnError(m, 0, spot)).toBeNull();
      m.pickSpawn(0, spot);
      const home = m.map.region[spot];
      let away = false;
      while (m.stage !== "over" && !away) {
        tick(m, brains);
        if (m.n % 50 === 0)
          for (let c = 0; c < m.map.size && !away; c++) if (m.owner[c] === 0 && m.map.region[c] !== home) away = true;
      }
      if (away) reached++;
      expect(brains[0].refused).toBe(0);
    }
    expect(reached).toBeGreaterThanOrEqual(seeds.length - 1);
  });

  it("don't pester anyone with truce offers", () => {
    for (const seed of [51, 52]) {
      const { m, brains } = cpuMatch(new Array<CpuLevel>(8).fill("hard"), seed);
      const last = new Map<string, number>();
      let gap = Infinity;
      while (m.stage !== "over") {
        for (let i = 0; i < brains.length; i++) think(m, i, brains[i]);
        for (const e of m.step().e ?? []) {
          if (e.k !== "truce" || e.op !== "offer") continue;
          const key = `${e.by}>${e.a === e.by ? e.b : e.a}`;
          const was = last.get(key);
          if (was !== undefined) gap = Math.min(gap, m.n - was);
          last.set(key, m.n);
        }
      }
      // Never the same nation twice within a minute.
      expect(gap).toBeGreaterThanOrEqual(MIN);
    }
  });

  it("replay a seeded match exactly", () => {
    const levels: CpuLevel[] = ["hard", "easy", "normal", "hard", "normal", "easy"];
    const a = play(levels, 61, { stopAt: 3 * MIN });
    const b = play(levels, 61, { stopAt: 3 * MIN });
    expect(fingerprint(b.match)).toBe(fingerprint(a.match));
  });

  it("pick up a match restored from a snapshot with fresh minds", () => {
    const { m, brains } = cpuMatch(new Array<CpuLevel>(8).fill("normal"), 71);
    while (m.stage === "pick" || m.n < 3 * MIN) tick(m, brains);
    const again = Match.fromSnapshot(m.snapshot(), 72);
    const fresh = brains.map((b, i) => newBrain(b.level, 900 + i));
    for (let i = 0; i < MIN; i++) tick(again, fresh);
    expect(invariants(again)).toBeNull();
    expect(fresh.reduce((a, b) => a + b.refused, 0)).toBe(0);
    expect(fresh.reduce((a, b) => a + b.orders, 0)).toBeGreaterThan(20);
  });

  it("think cheaply: seven CPUs add well under a millisecond to the average tick", () => {
    // Warm up (the map's own numbers are worked out once), then time a whole match.
    play(["hard", "normal"], 80, { stopAt: 10 });
    const r = play(["hard", "hard", "normal", "normal", "normal", "easy", "easy"], 81, { timed: true });
    const ticks = r.match.n;
    expect(r.thinkMs / ticks).toBeLessThan(0.4 * slack);
    expect(r.thinkMax).toBeLessThan(5 * slack);
  });

  it("still play with fewer nations, down to a duel", () => {
    for (const n of [2, 3, 5]) {
      const levels = new Array<CpuLevel>(n).fill("normal");
      const r = play(levels, 90 + n);
      expect(r.match.stage).toBe("over");
      expect(r.brains.reduce((a, b) => a + b.refused, 0)).toBe(0);
      expect(r.winner).toBeGreaterThanOrEqual(0);
      expect(r.winner).toBeLessThan(MAX_NATIONS);
    }
  });
});
