// The game's rules over a fake GameIO: fillers, the round's phases, steering, placings and points,
// players going and coming back, a newcomer taking a filler's seat, and a round lost to a restart.
import { mulberry32 } from "@warrick/kit/shared/rng";
import { describe, expect, it, vi } from "vitest";
import { RESPAWN_SECONDS } from "../src/shared/constants";
import { SOLO_SNAKES, placeRound, type Settings } from "../src/shared/protocol";
import { Sim, lengthOf, type Dir } from "../src/shared/sim";
import { Game, newGameState } from "../src/worker/game";

function setup(seed = 7) {
  let now = 1_000_000;
  const s = newGameState("ABCDE", now);
  const io = { now: () => now, isConnected: (id: string) => !!s.players.find((p) => p.id === id)?.connected };
  const rng = mulberry32(seed);
  // Like the room: the sim outlives each Game wrapper.
  let sim: Sim | null = null;
  const act = (fn: (g: Game) => void) => {
    const g = new Game(s, io, sim, rng);
    fn(g);
    sim = g.sim;
    return g;
  };
  const t = {
    s,
    act,
    get sim() {
      return sim;
    },
    /** Forget the sim, as a restart would. */
    lose() {
      sim = null;
    },
    advance(ms: number) {
      now += ms;
    },
    human(name: string) {
      act((g) => g.addHuman(name));
      return s.players.at(-1)!;
    },
    settings(patch: Partial<Settings>) {
      act((g) => g.updateSettings(s.hostId, patch));
    },
    /** The next timer, as the alarm would run it. */
    timer() {
      now = Math.max(now, s.timer!.at);
      return act((g) => g.onTimer());
    },
    tick() {
      now += 100;
      return act((g) => g.tick());
    },
    /** Run timers and ticks until `until` holds (by default: the match is over). */
    run(until: () => boolean = () => s.phase === "gameover", max = 100_000) {
      for (let i = 0; i < max && !until(); i++) {
        if (s.phase === "playing") t.tick();
        else if (s.timer) t.timer();
        else return;
      }
    },
  };
  return t;
}

const fillers = (t: ReturnType<typeof setup>) => t.s.players.filter((p) => p.filler);

describe("starting", () => {
  it("fills the field with CPUs up to the fill setting", () => {
    const t = setup();
    const a = t.human("Ann");
    t.human("Bo");
    t.settings({ fill: 6, cpuLevel: "hard" });
    const g = t.act((g) => g.start(a.id));
    expect(t.s.players.filter((p) => !p.spectator)).toHaveLength(6);
    expect(fillers(t)).toHaveLength(4);
    expect(fillers(t).every((p) => p.cpu === "hard" && p.name.startsWith("CPU "))).toBe(true);
    expect(t.s.solo).toBe(false);
    expect(t.s.phase).toBe("countdown");
    expect(t.s.round).toBe(1);
    expect(t.sim!.snakes).toHaveLength(6);
    expect(g.outbox.some((m) => m.t === "snap")).toBe(true);
    // The lobby is closed while the match is on.
    expect(() => t.act((g) => g.addCpu(a.id, "easy"))).toThrow("Wait for the round to end");
  });

  it("gives one player rivals even with fill off", () => {
    const t = setup();
    const a = t.human("");
    expect(a.name).toBe("Snake 1");
    t.settings({ fill: 0 });
    t.act((g) => g.start(a.id));
    expect(t.sim!.snakes).toHaveLength(SOLO_SNAKES);
    expect(fillers(t)).toHaveLength(SOLO_SNAKES - 1);
    expect(t.s.solo).toBe(true);
  });

  it("adds nobody for two players with fill off", () => {
    const t = setup();
    const a = t.human("Ann");
    t.human("Bo");
    t.settings({ fill: 0 });
    t.act((g) => g.start(a.id));
    expect(t.sim!.snakes).toHaveLength(2);
    expect(fillers(t)).toHaveLength(0);
    expect(t.s.solo).toBe(false);
  });

  it("isn't solo with a CPU the host added", () => {
    const t = setup();
    const a = t.human("Ann");
    t.act((g) => g.addCpu(a.id, "easy"));
    t.settings({ fill: 4 });
    t.act((g) => g.start(a.id));
    expect(t.sim!.snakes).toHaveLength(4);
    expect(fillers(t)).toHaveLength(2);
    expect(t.s.solo).toBe(false);
  });

  it("sends the fillers away on the way back to the lobby", () => {
    const t = setup();
    const a = t.human("Ann");
    t.act((g) => g.addCpu(a.id, "easy"));
    t.settings({ rounds: 1, minutes: 1, speed: "quick" });
    t.act((g) => g.start(a.id));
    expect(fillers(t).length).toBeGreaterThan(0);
    t.run();
    expect(t.s.phase).toBe("gameover");
    t.act((g) => g.backToLobby(a.id));
    expect(t.s.phase).toBe("lobby");
    expect(fillers(t)).toHaveLength(0);
    // The host's own CPU stays.
    expect(t.s.players.map((p) => p.name)).toEqual(["Ann", "CPU Basil"]);
    expect(t.s.round).toBe(0);
    expect(t.s.result).toBeNull();
    expect(t.s.timer).toBeNull();
    expect(t.sim).toBeNull();
  });
});

describe("a round", () => {
  it("counts down, then plays", () => {
    const t = setup();
    const a = t.human("Ann");
    t.act((g) => g.start(a.id));
    expect(t.s.phase).toBe("countdown");
    // Nothing moves in the countdown.
    expect(t.tick().outbox).toHaveLength(0);
    const g = t.timer();
    expect(t.s.phase).toBe("playing");
    expect(g.dirty).toBe(true);
    const ticked = t.tick();
    expect(ticked.outbox.map((m) => m.t)).toEqual(["frame"]);
    // An ordinary tick leaves the state and the log alone.
    expect(ticked.dirty).toBe(false);
    expect(ticked.logs).toHaveLength(0);
    expect(t.sim!.tick).toBe(1);
  });

  it("steers only the sender's own snake, in the countdown and while playing", () => {
    const t = setup();
    const a = t.human("Ann");
    const b = t.human("Bo");
    t.settings({ fill: 0 });
    t.act((g) => g.start(a.id));
    const late = t.human("Late");
    expect(late.spectator).toBe(true);

    const sim = t.sim!;
    const turns = vi.spyOn(sim, "queueTurn");
    const sprints = vi.spyOn(sim, "setSprint");
    const ia = sim.index(a.id);
    const dir = ((sim.snakes[ia].dir + 1) % 4) as Dir;

    // A watcher steers nothing.
    t.act((g) => g.turn(late.id, dir));
    t.act((g) => g.sprint(late.id, true));
    expect(turns).not.toHaveBeenCalled();
    expect(sprints).not.toHaveBeenCalled();

    // In the countdown a turn waits for the first move.
    t.act((g) => g.turn(a.id, dir));
    t.act((g) => g.sprint(b.id, true));
    expect(turns).toHaveBeenCalledWith(ia, dir);
    expect(sprints).toHaveBeenCalledWith(sim.index(b.id), true);
    t.timer();
    t.tick();
    expect(sim.snakes[ia].dir).toBe(dir);

    // Once the round is over, nothing reaches the sim.
    t.run(() => t.s.phase === "roundover");
    turns.mockClear();
    sprints.mockClear();
    t.act((g) => g.turn(a.id, ((dir + 1) % 4) as Dir));
    t.act((g) => g.sprint(a.id, false));
    expect(turns).not.toHaveBeenCalled();
    expect(sprints).not.toHaveBeenCalled();
  });

  it("places the snakes when time runs out, and gives the points", () => {
    for (const seed of [1, 2, 3]) {
      const t = setup(seed);
      const a = t.human("Ann");
      t.settings({ fill: 5, minutes: 1, speed: "chill" });
      t.act((g) => g.start(a.id));
      t.run(() => t.s.phase === "playing");
      t.run(() => t.s.phase !== "playing");
      expect(t.s.phase).toBe("roundover");
      const sim = t.sim!;
      expect(sim.over).toBe(true);

      const expected = placeRound(
        1,
        sim.snakes.map((s) => ({ id: s.id, length: lengthOf(s), best: s.best })),
      );
      expect(t.s.result).toEqual(expected);
      for (const row of expected.rows) {
        const p = t.s.players.find((p) => p.id === row.id)!;
        expect(p.score).toBe(row.points);
        expect(p.best).toBe(row.best);
        const sole = row.place === 1 && expected.rows.filter((r) => r.place === 1).length === 1;
        expect(p.wins).toBe(sole ? 1 : 0);
      }
      expect(t.s.timer?.kind).toBe("roundover");
    }
  });

  it("ends the match after the last round", () => {
    const t = setup();
    const a = t.human("Ann");
    t.human("Bo");
    t.settings({ rounds: 3, minutes: 1, speed: "quick", fill: 4 });
    t.act((g) => g.start(a.id));
    const layouts: number[] = [];
    const points = new Map<string, number>();
    const best = new Map<string, number>();
    let wins = 0;
    for (let round = 1; round <= 3; round++) {
      t.run(() => t.s.phase === "playing");
      expect(t.s.round).toBe(round);
      layouts.push(t.sim!.cfg.layout);
      t.run(() => t.s.phase !== "playing");
      for (const row of t.s.result!.rows) {
        points.set(row.id, (points.get(row.id) ?? 0) + row.points);
        best.set(row.id, Math.max(best.get(row.id) ?? 0, row.best));
      }
      if (t.s.result!.rows.filter((r) => r.place === 1).length === 1) wins++;
    }
    t.run();
    expect(t.s.phase).toBe("gameover");
    expect(t.s.round).toBe(3);
    expect(t.s.timer).toBeNull();
    // Each round takes the next layout.
    expect(layouts.map((l) => (l - layouts[0] + 4) % 4)).toEqual([0, 1, 2]);
    for (const p of t.s.players) {
      expect(p.score).toBe(points.get(p.id));
      expect(p.best).toBe(best.get(p.id));
    }
    expect(t.s.players.reduce((n, p) => n + p.wins, 0)).toBe(wins);
    // The last round's results stay up under the game over.
    expect(t.s.result?.round).toBe(3);
  });

  it("words a solo match's end for one player against the CPUs", () => {
    const t = setup();
    const a = t.human("Ann");
    t.settings({ rounds: 1, minutes: 1, speed: "quick" });
    t.act((g) => g.start(a.id));
    const logs: string[] = [];
    for (let i = 0; i < 10_000 && t.s.phase !== "gameover"; i++) {
      const g = t.s.phase === "playing" ? t.tick() : t.timer();
      logs.push(...g.logs.map((l) => l.text ?? ""));
    }
    expect(logs.some((l) => /Ann (beats|finishes \w+ of 4 against) the normal CPUs/.test(l))).toBe(true);
  });
});

describe("players going and coming", () => {
  it("takes a gone player's snake off the floor, and brings it back", () => {
    const t = setup();
    const a = t.human("Ann");
    const b = t.human("Bo");
    t.settings({ fill: 0 });
    t.act((g) => g.start(a.id));
    t.timer();
    t.tick();
    const i = t.sim!.index(b.id);

    t.act((g) => g.setConnected(b.id, false));
    t.tick();
    expect(t.sim!.snakes[i].away).toBe(true);
    expect(t.sim!.snakes[i].alive).toBe(false);

    t.act((g) => g.setConnected(b.id, true));
    t.tick();
    expect(t.sim!.snakes[i].away).toBe(false);
    for (let k = 0; k < RESPAWN_SECONDS * t.sim!.cfg.tps + 5 && !t.sim!.snakes[i].alive; k++) t.tick();
    expect(t.sim!.snakes[i].alive).toBe(true);
  });

  it("keeps a player who leaves mid-match in the standings", () => {
    const t = setup();
    const a = t.human("Ann");
    const b = t.human("Bo");
    t.act((g) => g.start(a.id));
    t.timer();
    t.act((g) => g.leave(b.id));
    const bo = t.s.players.find((p) => p.id === b.id)!;
    expect(bo.connected).toBe(false);
    t.tick();
    expect(t.sim!.snakes[t.sim!.index(b.id)].away).toBe(true);
  });

  it("sits out a player who is gone when a round starts", () => {
    const t = setup();
    const a = t.human("Ann");
    const b = t.human("Bo");
    t.settings({ minutes: 1, speed: "quick" });
    t.act((g) => g.start(a.id));
    t.act((g) => g.setConnected(b.id, false));
    t.run(() => t.s.round === 2);
    t.run(() => t.s.phase === "playing");
    t.tick();
    expect(t.sim!.snakes[t.sim!.index(b.id)].away).toBe(true);
    expect(t.sim!.snakes[t.sim!.index(a.id)].away).toBe(false);
  });

  it("seats a newcomer in a filler's place, with its points", () => {
    const t = setup();
    const a = t.human("Ann");
    t.settings({ fill: 4, minutes: 1, speed: "quick" });
    t.act((g) => g.start(a.id));
    t.run(() => t.s.round === 2 && t.s.phase === "playing");
    const before = fillers(t);
    const lowest = Math.min(...before.map((p) => p.score));
    const filler = before.find((p) => p.score === lowest)!;
    const i = t.sim!.index(filler.id);

    const g = t.act((g) => g.addHuman("Cy"));
    const cy = t.s.players.at(-1)!;
    expect(cy.name).toBe("Cy");
    expect(cy.spectator).toBe(false);
    expect([cy.score, cy.wins, cy.best]).toEqual([filler.score, filler.wins, filler.best]);
    expect(cy.color).toBe(filler.color);
    expect(t.s.players.some((p) => p.id === filler.id)).toBe(false);
    expect(t.sim!.snakes[i].id).toBe(cy.id);
    expect(t.s.solo).toBe(false);
    expect(g.outbox.some((m) => m.t === "snap")).toBe(true);
    expect(g.logs.some((l) => l.text === `Cy takes over ${filler.name}'s snake`)).toBe(true);

    // Cy steers it.
    const dir = ((t.sim!.snakes[i].dir + 1) % 4) as Dir;
    t.act((g) => g.turn(cy.id, dir));
    t.tick();
    if (t.sim!.snakes[i].alive) expect(t.sim!.snakes[i].dir).toBe(dir);
  });

  it("seats a newcomer in a filler's place when every seat is taken", () => {
    const t = setup();
    const a = t.human("Ann");
    t.settings({ fill: 8 });
    t.act((g) => g.start(a.id));
    expect(t.s.players).toHaveLength(8);
    const cy = t.human("Cy");
    expect(cy.spectator).toBe(false);
    expect(t.s.players.filter((p) => !p.spectator)).toHaveLength(8);
    expect(fillers(t)).toHaveLength(6);
    expect(t.sim!.index(cy.id)).toBeGreaterThanOrEqual(0);
  });

  it("has a newcomer watch when there's no filler", () => {
    const t = setup();
    const a = t.human("Ann");
    t.human("Bo");
    t.settings({ fill: 0 });
    t.act((g) => g.start(a.id));
    expect(t.human("Cy").spectator).toBe(true);
  });
});

describe("restarts and pauses", () => {
  it("plays a round lost to a restart again, keeping earlier rounds' points", () => {
    const t = setup();
    const a = t.human("Ann");
    t.settings({ minutes: 1, speed: "quick" });
    t.act((g) => g.start(a.id));
    t.run(() => t.s.round === 2 && t.s.phase === "playing");
    for (let k = 0; k < 50; k++) t.tick();
    const scores = t.s.players.map((p) => [p.id, p.score, p.wins, p.best]);
    const layout = t.sim!.cfg.layout;

    t.lose();
    const g = t.act((g) => g.recover());
    expect(t.s.round).toBe(2);
    expect(t.s.phase).toBe("countdown");
    expect(t.sim!.tick).toBe(0);
    expect(t.sim!.cfg.layout).toBe(layout);
    expect(g.outbox.some((m) => m.t === "snap")).toBe(true);
    expect(g.logs.some((l) => l.text?.includes("Round 2 was interrupted"))).toBe(true);
    expect(t.s.players.map((p) => [p.id, p.score, p.wins, p.best])).toEqual(scores);
  });

  it("resumes a paused round from where it stopped, after a countdown", () => {
    const t = setup();
    const a = t.human("Ann");
    t.act((g) => g.start(a.id));
    t.timer();
    for (let k = 0; k < 20; k++) t.tick();
    const tick = t.sim!.tick;
    const g = t.act((g) => g.recover());
    expect(t.s.phase).toBe("countdown");
    expect(t.sim!.tick).toBe(tick);
    expect(g.outbox.some((m) => m.t === "snap")).toBe(true);
    t.timer();
    expect(t.s.phase).toBe("playing");
  });

  it("plays the round again when the countdown ends with the sim gone", () => {
    const t = setup();
    const a = t.human("Ann");
    t.act((g) => g.start(a.id));
    t.lose();
    t.advance(5000);
    const g = t.act((g) => g.onTimer());
    expect(t.s.phase).toBe("countdown");
    expect(t.s.round).toBe(1);
    expect(t.sim!.tick).toBe(0);
    expect(g.outbox.some((m) => m.t === "snap")).toBe(true);
  });

  it("carries on from the results without the sim", () => {
    const t = setup();
    const a = t.human("Ann");
    t.settings({ rounds: 3, minutes: 1, speed: "quick" });
    t.act((g) => g.start(a.id));
    t.run(() => t.s.phase === "roundover");
    t.lose();
    t.timer();
    expect(t.s.round).toBe(2);
    expect(t.s.phase).toBe("countdown");
    expect(t.sim!.tick).toBe(0);
  });
});
