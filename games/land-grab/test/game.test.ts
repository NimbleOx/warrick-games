// The Game on its own, without the room: matches set up by hand, to check the results, the end
// of a match, the CPU minds being asked, and how long a tick takes (`MEASURE=1 npx vitest run
// test/game.test.ts -t speed --silent=false`, in this folder, prints it).
import { afterEach, describe, expect, it, vi } from "vitest";
import * as ai from "../src/shared/ai";
import { NONE } from "../src/shared/constants";
import type { GameState } from "../src/shared/protocol";
import { spawnError } from "../src/shared/rules";
import type { Match } from "../src/shared/sim";
import { Game, battleTicks, newGameState, restore } from "../src/worker/game";

// The real minds, watched.
vi.mock("../src/shared/ai", async (real) => {
  const mod = await real<typeof import("../src/shared/ai")>();
  return { ...mod, think: vi.fn(mod.think) };
});

const io = { now: () => Date.now(), isConnected: () => true };
const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};

/** A game with these players (a name, or a CPU level), started, and its match. */
function started(names: string[], settings: Partial<GameState["settings"]> = {}) {
  const s = newGameState("ABCDE", Date.now());
  s.settings = { ...s.settings, ...settings };
  const g = new Game(s, io);
  const host = g.addHuman(names[0]);
  for (const name of names.slice(1)) {
    if (name === "easy" || name === "normal" || name === "hard") g.addCpu(host.id, name);
    else g.addHuman(name);
  }
  g.start(host.id);
  return { g, s, match: g.live!.match, host };
}

/** Every nation picks a spot, and the match steps into its battle. */
function toBattle(g: Game, m: Match): void {
  for (let slot = 0; slot < m.nations.length; slot++) {
    for (let c = 0; c < m.map.size && m.nations[slot].spawn < 0; c++) if (!spawnError(m, slot, c)) m.pickSpawn(slot, c);
  }
  while (m.stage === "pick") g.tick();
}

afterEach(() => {
  vi.mocked(ai.think).mockClear();
});

describe("a match's seats", () => {
  it("gives CPU nations names and colours nobody has", () => {
    const { s } = started(["Tarn", "hard"], { nations: 8 });
    const names = s.seats.map((x) => x.name);
    expect(new Set(names).size).toBe(8);
    expect(names.filter((n) => n === "Tarn")).toHaveLength(1);
    expect(new Set(s.seats.map((x) => x.color)).size).toBe(8);
  });

  it("asks every CPU seat's mind each tick, and no player's", () => {
    const { g } = started(["Ann", "Bo", "easy"], { nations: 5 });
    g.tick();
    const slots = vi.mocked(ai.think).mock.calls.map((c) => c[1]);
    expect(slots).toEqual([2, 3, 4]);
  });

  it("keeps the match going when a CPU's mind fails", () => {
    const { g, match } = started(["Ann"], { nations: 3 });
    vi.mocked(ai.think).mockImplementationOnce(() => {
      throw new Error("oops");
    });
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    g.tick();
    expect(match.n).toBe(1);
    expect(quiet).toHaveBeenCalledOnce();
    quiet.mockRestore();
  });
});

describe("the end of a match", () => {
  it("ends at the clock, with the whole battle's length and the winner first", () => {
    const { g, s, match, host } = started(["Ann", "Bo"], { nations: 4, minutes: 5 });
    toBattle(g, match);
    const start = match.n;
    expect(match.endTick).toBe(start + battleTicks(s.settings));
    // Jump to the last tick of the clock.
    match.n = match.endTick - 1;
    g.outbox = [];
    g.tick();
    expect(s.phase).toBe("results");
    expect(g.live).toBeNull();
    const res = s.results!;
    expect(res).toMatchObject({ round: 1, reason: "clock", ticks: 3000, land: match.map.landCells });
    expect(res.standings[0].slot).toBe(res.winner);
    expect(res.winner).toBe(match.winner);
    expect(res.winnerId).toBe(s.seats[res.winner].pid);
    const wins = s.players.map((p) => p.wins);
    expect(wins.reduce((a, b) => a + b, 0)).toBe(res.winnerId ? 1 : 0);
    expect(s.players.every((p) => p.slot === -1)).toBe(true);
    expect(g.outbox.at(-1)).toMatchObject({ t: "f", st: [2, expect.any(Number), match.endTick, res.winner, 1] });
    expect(g.logs.at(-1)?.text).toMatch(/^Time's up: /);
    expect(host.id).toBe(s.players[0].id);
  });

  it("ranks the knocked out by how long they lasted", () => {
    const { g, s, match } = started(["Ann"], { nations: 4 });
    toBattle(g, match);
    // Nations 2 and 3 are knocked out (3 first), and 1 takes their land.
    for (let c = 0; c < match.map.size; c++) if (match.owner[c] === 3) match.owner[c] = 1;
    match.nations[1].cells += match.nations[3].cells;
    match.nations[3].cells = 0;
    g.tick();
    for (let c = 0; c < match.map.size; c++) if (match.owner[c] === 2) match.owner[c] = 1;
    match.nations[1].cells += match.nations[2].cells;
    match.nations[2].cells = 0;
    g.tick();
    expect(match.nations[3].out).toBeLessThan(match.nations[2].out);
    match.n = match.endTick - 1;
    g.tick();
    const order = s.results!.standings.map((x) => x.slot);
    expect(order.slice(2)).toEqual([2, 3]);
    expect(s.results!.standings.slice(2).map((x) => x.cells)).toEqual([0, 0]);
  });

  it("ends at once, with nobody winning, when every player's nation is out", () => {
    const { g, s, match } = started(["Ann", "hard"], { nations: 4 });
    toBattle(g, match);
    for (let c = 0; c < match.map.size; c++) if (match.owner[c] === 0) match.owner[c] = NONE;
    match.nations[0].cells = 0;
    g.tick();
    // A lobby CPU isn't a player: its land doesn't keep the match going.
    expect(match.nations[1].cells).toBeGreaterThan(0);
    expect(s.phase).toBe("results");
    expect(s.results).toMatchObject({ reason: "abandoned", winner: -1, winnerId: null });
    expect(s.players.every((p) => p.wins === 0)).toBe(true);
  });

  it("ends when the last player leaves, once a tick comes", () => {
    const { g, s, match, host } = started(["Ann"], { nations: 3 });
    toBattle(g, match);
    g.leave(host.id);
    expect(s.seats[0]).toMatchObject({ pid: null, cpu: "normal" });
    g.tick();
    expect(s.results?.reason).toBe("abandoned");
  });
});

describe("restoring", () => {
  it("brings back nothing when no match is being played", () => {
    const s = newGameState("ABCDE", Date.now());
    expect(restore(s, null)).toBeNull();
  });

  it("starts over a match whose save is from another round", () => {
    const { g, s, match } = started(["Ann"], { nations: 3 });
    toBattle(g, match);
    const live = restore(s, { round: s.round - 1, snap: match.snapshot() })!;
    expect(live).toMatchObject({ back: "restarted" });
    expect(live.match).toMatchObject({ n: 0, stage: "pick" });
    expect(live.brains.map((b) => b?.level ?? null)).toEqual([null, "normal", "normal"]);
  });
});

describe("speed", () => {
  it("runs a tick of a player and seven CPU nations quickly", () => {
    const { g, match } = started(["Ann"], { nations: 8 });
    const time = (ticks: number) => {
      let total = 0;
      let worst = 0;
      for (let i = 0; i < ticks && match.stage !== "over"; i++) {
        const t0 = performance.now();
        g.tick();
        const dt = performance.now() - t0;
        total += dt;
        worst = Math.max(worst, dt);
      }
      return { mean: total / ticks, worst };
    };
    const pick = time(40);
    toBattle(g, match);
    const battle = time(1500);
    if (env.MEASURE) {
      const ms = (x: number) => `${x.toFixed(3)} ms`;
      console.info(
        `tick: picking ${ms(pick.mean)} (worst ${ms(pick.worst)}), battle ${ms(battle.mean)} (worst ${ms(battle.worst)})`,
      );
    }
    // Generous: a tick has 100 ms, and the object has other work.
    expect(battle.mean).toBeLessThan(20);
  });
});
