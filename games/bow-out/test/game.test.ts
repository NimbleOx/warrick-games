// The match rules, driven straight through `Game` with a fake room: seating (solo rivals, teams),
// rounds and how they're won, the match, leaving and joining, platforms, inputs and recovery.
import { describe, expect, it } from "vitest";
import { COUNTDOWN_TICKS, ROUND_END_TICKS, STEPS_PER_FRAME, ST_GONE, ST_OUT } from "../src/shared/constants";
import type { ServerMsg, Snapshot } from "../src/shared/protocol";
import { Game, GameError, newGameState, type Live } from "../src/worker/game";

function setup() {
  const now = 1_000_000;
  const connected = new Set<string>();
  const s = newGameState("ABCDE", now);
  let live: Live | null = null;
  const sent: ServerMsg[] = [];
  const logs: string[] = [];
  const io = { now: () => now, isConnected: (id: string) => connected.has(id) };
  /** Like the Durable Object: a fresh Game per action, with the live round carried over. */
  const act = <T>(fn: (g: Game) => T): T => {
    const g = new Game(s, io, live);
    const out = fn(g);
    live = g.live;
    sent.push(...g.outbox);
    logs.push(...g.logs.map((l) => l.text));
    return out;
  };
  const human = (name: string) => {
    const p = act((g) => g.addHuman(name));
    connected.add(p.id);
    return p;
  };
  const t = {
    s,
    act,
    human,
    connected,
    sent,
    logs,
    get live() {
      return live;
    },
    get round() {
      return live!.round;
    },
    forget() {
      live = null;
    },
    tick(n = 1) {
      for (let i = 0; i < n; i++) act((g) => g.tick());
    },
    tickUntil(done: () => boolean, max = 5000) {
      for (let i = 0; i < max && !done(); i++) act((g) => g.tick());
      expect(done()).toBe(true);
    },
    /** Run the countdown out. */
    play() {
      t.tickUntil(() => s.phase === "playing");
    },
    /** The latest round snapshot sent. */
    snap(): Snapshot {
      const m = sent.filter((m) => m.t === "round").at(-1) as { snap: Snapshot };
      return m.snap;
    },
    /** Take an archer out of the round (as the sim does for a player who goes). */
    out(slot: number) {
      live!.round.remove(slot);
    },
  };
  return t;
}

/** n humans in the lobby, the first the host. */
function humans(n: number) {
  const t = setup();
  const ps = ["Ann", "Bo", "Cy", "Di"].slice(0, n).map((name) => t.human(name));
  // Not a spread: that would read the getters now.
  return Object.assign(t, { ps, host: ps[0] });
}

describe("seating a match", () => {
  it("adds auto rivals to a solo match, keeps them for another, and drops them in the lobby", () => {
    const t = humans(1);
    t.act((g) => g.updateSettings(t.host.id, { rivals: 2, rivalLevel: "hard" }));
    t.act((g) => g.start(t.host.id));
    expect(t.s.phase).toBe("countdown");
    const cpus = t.s.players.filter((p) => p.cpu);
    expect(cpus).toHaveLength(2);
    expect(cpus.every((p) => p.auto && p.cpu === "hard")).toBe(true);
    expect(t.s.seats.map((seat) => seat.side)).toEqual([0, 1, 2]);
    expect(t.s.sides.map((side) => side.name)).toEqual(t.s.seats.map((seat) => seat.name));
    expect(t.s.tally).toHaveLength(3);
    expect(t.snap().on).toHaveLength(3);

    // Play the match out: Ann wins every round.
    t.play();
    for (let r = 0; r < 3; r++) {
      t.out(1);
      t.out(2);
      t.tickUntil(() => t.s.phase === "roundEnd" || t.s.phase === "results");
      t.tickUntil(() => t.s.phase !== "roundEnd");
      if (t.s.phase === "countdown") t.play();
    }
    expect(t.s.phase).toBe("results");
    expect(t.s.results).toMatchObject({ side: 0, solo: true, rounds: 3 });
    expect(t.s.players.find((p) => p.id === t.host.id)!.wins).toBe(1);

    // Play again: the same rivals, no more, and a fresh score.
    t.act((g) => g.start(t.host.id));
    expect(t.s.players.filter((p) => p.cpu)).toHaveLength(2);
    expect(t.s.round).toBe(1);
    expect(t.s.sides.every((side) => side.wins === 0)).toBe(true);
    // Mid-match there's no going back to the lobby.
    expect(() => t.act((g) => g.backToLobby(t.host.id))).toThrow(GameError);
  });

  it("goes back to the lobby from the results without the rivals", () => {
    const t = humans(1);
    t.act((g) => g.updateSettings(t.host.id, { rounds: 2 }));
    t.act((g) => g.start(t.host.id));
    for (let r = 0; r < 2; r++) {
      t.play();
      t.out(1);
      t.tickUntil(() => t.s.phase !== "playing");
      t.tickUntil(() => t.s.phase !== "roundEnd");
    }
    expect(t.s.phase).toBe("results");
    t.act((g) => g.backToLobby(t.host.id));
    expect(t.s.phase).toBe("lobby");
    expect(t.s.players.map((p) => p.name)).toEqual(["Ann"]);
    expect(t.s.seats).toEqual([]);
    expect(t.s.results).toBeNull();
    expect(t.live).toBeNull();
  });

  it("needs an archer on each team, and evens the teams with auto rivals", () => {
    const t = humans(2);
    const [ann, bo] = t.ps;
    expect([ann.team, bo.team]).toEqual([0, 1]);
    t.act((g) => g.updateSettings(ann.id, { mode: "teams" }));
    // Bo moves himself over to Ann's team: Team Moon is empty.
    t.act((g) => g.team(bo.id, bo.id));
    expect(() => t.act((g) => g.start(ann.id))).toThrow(/Team Moon has nobody/);
    // Only the host moves anyone else.
    expect(() => t.act((g) => g.team(bo.id, ann.id))).toThrow("Only the host");
    t.act((g) => g.team(ann.id, bo.id));
    t.act((g) => g.start(ann.id));
    expect(t.s.seats.map((seat) => seat.side)).toEqual([0, 1]);
    expect(t.s.sides.map((side) => side.name)).toEqual(["Team Sun", "Team Moon"]);
    // Not outside the lobby.
    expect(() => t.act((g) => g.team(ann.id, ann.id))).toThrow(GameError);

    // Solo in teams: three rivals make it two against two.
    const solo = humans(1);
    solo.act((g) => g.updateSettings(solo.host.id, { mode: "teams", rivals: 3 }));
    solo.act((g) => g.start(solo.host.id));
    const sides = solo.s.seats.map((seat) => seat.side);
    expect(sides.filter((x) => x === 0)).toHaveLength(2);
    expect(sides.filter((x) => x === 1)).toHaveLength(2);
  });

  it("puts newcomers on the smaller team", () => {
    const t = humans(3);
    expect(t.ps.map((p) => p.team)).toEqual([0, 1, 0]);
  });
});

describe("rounds", () => {
  it("opens at the go tick, and ends when one side is left, scoring it", () => {
    const t = humans(3);
    t.act((g) => g.start(t.host.id));
    expect(t.s.goTick).toBe(COUNTDOWN_TICKS);
    expect(t.round.open).toBe(false);
    t.play();
    expect(t.round.open).toBe(true);
    expect(t.round.tick).toBeGreaterThanOrEqual(COUNTDOWN_TICKS);
    expect(t.round.tick).toBeLessThanOrEqual(COUNTDOWN_TICKS + STEPS_PER_FRAME);

    t.out(0);
    t.tick();
    expect(t.s.phase).toBe("playing");
    t.out(2);
    t.tick();
    expect(t.s.phase).toBe("roundEnd");
    expect(t.s.last).toEqual({ round: 1, side: 1, how: "last" });
    expect(t.s.sides.map((x) => x.wins)).toEqual([0, 1, 0]);
    expect(t.s.nextTick).toBe(t.round.tick + ROUND_END_TICKS);
    // The bodies keep falling through the pause; then the next round.
    const run = t.s.run;
    t.tickUntil(() => t.s.phase === "countdown");
    expect(t.s.round).toBe(2);
    expect(t.s.run).toBe(run + 1);
    expect(t.s.last).toBeNull();
    // Everyone is back for the next round.
    expect(t.round.standing().sort()).toEqual([0, 1, 2]);
  });

  it("goes to the side with the most health when the clock runs out", () => {
    const t = humans(2);
    t.act((g) => g.start(t.host.id));
    t.play();
    t.round.archers[0].hp = 40;
    t.round.archers[1].hp = 70;
    t.tickUntil(() => t.s.phase === "roundEnd", 2000);
    expect(t.round.tick).toBeGreaterThanOrEqual(t.s.capTick);
    expect(t.s.last).toEqual({ round: 1, side: 1, how: "time" });
    expect(t.s.sides.map((x) => x.wins)).toEqual([0, 1]);
  });

  it("scores nobody for a draw on the clock or everyone out at once", () => {
    const t = humans(2);
    t.act((g) => g.start(t.host.id));
    t.play();
    t.tickUntil(() => t.s.phase === "roundEnd", 2000);
    expect(t.s.last).toEqual({ round: 1, side: null, how: "draw" });
    t.tickUntil(() => t.s.phase === "countdown");
    t.play();
    t.out(0);
    t.out(1);
    t.tick();
    expect(t.s.last).toEqual({ round: 2, side: null, how: "draw" });
    expect(t.s.sides.map((x) => x.wins)).toEqual([0, 0]);
  });

  it("ends the match at the rounds setting, with the results and the winners' wins", () => {
    const t = humans(4);
    t.act((g) => g.updateSettings(t.host.id, { mode: "teams", rounds: 2 }));
    t.act((g) => g.start(t.host.id));
    const moon = t.s.seats.filter((seat) => seat.side === 1).map((seat) => seat.slot);
    const sun = t.s.seats.filter((seat) => seat.side === 0).map((seat) => seat.slot);
    for (let r = 1; r <= 2; r++) {
      t.play();
      for (const slot of sun) t.out(slot);
      t.tick();
      expect(t.s.last).toEqual({ round: r, side: 1, how: "last" });
      if (r === 1) expect(t.s.results).toBeNull();
      t.tickUntil(() => t.s.phase !== "roundEnd");
    }
    expect(t.s.phase).toBe("results");
    expect(t.s.results).toEqual({ side: 1, solo: false, rounds: 2 });
    expect(t.live).toBeNull();
    const moonIds = new Set(moon.map((slot) => t.s.seats[slot].id));
    for (const p of t.s.players) expect(p.wins).toBe(moonIds.has(p.id) ? 1 : 0);
  });

  it("doesn't count a leaver as anyone's out", () => {
    const t = humans(2);
    t.act((g) => g.start(t.host.id));
    t.play();
    t.tick();
    // Bo leaves: the kit says so, and the tally doesn't count it as anyone's out.
    t.act((g) => g.leave(t.ps[1].id));
    t.tick();
    expect([...t.s.tally, ...(t.live?.tally ?? [])].every((x) => x.outs === 0)).toBe(true);
    expect(t.logs.filter((l) => l.includes("Bo")).at(-1)).toBe("Bo left");
  });
});

describe("leaving and joining", () => {
  it("takes a leaver out of the round and every round after", () => {
    const t = humans(3);
    t.act((g) => g.start(t.host.id));
    t.play();
    t.act((g) => g.leave(t.ps[2].id));
    expect(t.s.seats[2].left).toBe(true);
    const gone = t.round.archers[2];
    expect(gone.state === ST_OUT || gone.state === ST_GONE).toBe(true);
    // Their inputs do nothing now (they're no longer a player at all).
    t.out(1);
    t.tick();
    expect(t.s.last).toMatchObject({ side: 0, how: "last" });
    t.tickUntil(() => t.s.phase === "countdown");
    expect(t.round.standing().sort()).toEqual([0, 1]);
    // The layout is the one for two.
    expect(t.snap().plats).toHaveLength(2);
    // The scoreboard keeps them.
    expect(t.s.sides).toHaveLength(3);
  });

  it("ends the match when everyone else has left", () => {
    const t = humans(2);
    t.act((g) => g.start(t.host.id));
    t.play();
    t.act((g) => g.leave(t.ps[1].id));
    t.tick();
    expect(t.s.last).toMatchObject({ side: 0, how: "last" });
    t.tickUntil(() => t.s.phase !== "roundEnd");
    expect(t.s.phase).toBe("results");
    expect(t.s.results).toMatchObject({ side: 0 });
  });

  it("has someone who arrives mid-match watch, and play from the next match", () => {
    const t = humans(2);
    t.act((g) => g.updateSettings(t.host.id, { rounds: 2 }));
    t.act((g) => g.start(t.host.id));
    const cy = t.human("Cy");
    expect(cy.spectator).toBe(true);
    expect(t.s.seats).toHaveLength(2);
    t.play();
    // Watching, Cy can't shoot.
    t.act((g) => g.draw(cy.id, -300, 80));
    expect(t.round.archers.every((a) => !a.wantDraw)).toBe(true);
    for (let r = 0; r < 2; r++) {
      if (t.s.phase === "countdown") t.play();
      t.out(1);
      t.tickUntil(() => t.s.phase !== "playing");
      t.tickUntil(() => t.s.phase !== "roundEnd");
    }
    expect(t.s.phase).toBe("results");
    t.act((g) => g.start(t.host.id));
    expect(t.s.seats.map((seat) => seat.name)).toEqual(["Ann", "Bo", "Cy"]);
  });
});

describe("platforms", () => {
  it("shuffles every seat onto its own platform each round", () => {
    const t = humans(4);
    t.act((g) => g.updateSettings(t.host.id, { rounds: 5 }));
    t.act((g) => g.start(t.host.id));
    const seen = new Set<string>();
    for (let r = 0; r < 4; r++) {
      const on = t.snap().on;
      expect([...on].sort()).toEqual([0, 1, 2, 3]);
      seen.add(on.join());
      t.play();
      t.out(0);
      t.out(1);
      t.out(2);
      t.tickUntil(() => t.s.phase === "countdown");
    }
    // Four rounds of 24 orders each: almost surely not all the same (1 in 13824).
    expect(seen.size).toBeGreaterThan(1);
  });

  it("gives each team a side, and swaps them round by round", () => {
    for (const n of [3, 4]) {
      const t = humans(n);
      t.act((g) => g.updateSettings(t.host.id, { mode: "teams", rounds: 5 }));
      t.act((g) => g.start(t.host.id));
      const lefts: number[] = [];
      for (let r = 0; r < 3; r++) {
        const { on, plats } = t.snap();
        expect([...on].sort()).toEqual(plats.map((_, i) => i));
        const sideOf = (plat: number) => t.s.seats[on.indexOf(plat)].side;
        // The left-most platforms all go to one team, the rest to the other.
        const order = plats.map((_, i) => sideOf(i));
        const flips = order.filter((x, i) => i > 0 && x !== order[i - 1]).length;
        expect(flips).toBe(1);
        lefts.push(order[0]);
        t.play();
        t.out(on.indexOf(0));
        if (n === 4) t.out(on.indexOf(1));
        else if (sideOf(1) === sideOf(0)) t.out(on.indexOf(1));
        t.tickUntil(() => t.s.phase === "countdown");
      }
      expect(lefts).toEqual([lefts[0], 1 - lefts[0], lefts[0]]);
    }
  });

  it("shuffles the arenas without repeats until each has had a turn", () => {
    const t = humans(2);
    t.act((g) => g.updateSettings(t.host.id, { rounds: 5 }));
    t.act((g) => g.start(t.host.id));
    const arenas: number[] = [];
    for (let r = 0; r < 4; r++) {
      arenas.push(t.s.arena);
      t.play();
      t.out(r % 2);
      t.tickUntil(() => t.s.phase === "countdown");
    }
    expect([...arenas].sort()).toEqual([0, 1, 2, 3]);

    const fixed = humans(2);
    fixed.act((g) => g.updateSettings(fixed.host.id, { arena: "lintel" }));
    fixed.act((g) => g.start(fixed.host.id));
    expect(fixed.s.arena).toBe(2);
    expect(fixed.snap().arena).toBe(2);
  });
});

describe("inputs", () => {
  it("reach the round at once while playing, and nothing before or with bad values", () => {
    const t = humans(2);
    const [ann, bo] = t.ps;
    t.act((g) => g.start(ann.id));
    t.act((g) => g.draw(ann.id, -300, 80));
    expect(t.round.archers[0].wantDraw).toBe(false);
    t.play();
    t.act((g) => g.draw(ann.id, Number.NaN, 80));
    t.act((g) => g.draw(ann.id, "-300", 80));
    expect(t.round.archers[0].wantDraw).toBe(false);
    t.act((g) => g.draw(ann.id, -300, 80));
    expect(t.round.archers[0].wantDraw).toBe(true);
    expect(t.round.archers[0].aim).toBeCloseTo(-0.3, 5);
    expect(t.round.archers[0].power).toBeCloseTo(0.8, 5);
    t.act((g) => g.cancel(ann.id));
    expect(t.round.archers[0].wantDraw).toBe(false);

    t.act((g) => g.dodge(bo.id, "sideways"));
    expect(t.round.archers[1].cd).toBe(0);
    t.act((g) => g.dodge(bo.id, "hop"));
    expect(t.round.archers[1].cd).toBeGreaterThan(0);

    // A draw held, then loosed: an arrow flies.
    t.act((g) => g.draw(ann.id, -100, 100));
    t.tick(20);
    t.act((g) => g.loose(ann.id, -100, 100));
    t.tick(2);
    // The round's tally joins the match's when the round ends.
    expect(t.live!.tally[0].shots).toBe(1);
    expect(t.s.tally[0].shots).toBe(0);
    t.out(1);
    t.tick();
    expect(t.s.phase).toBe("roundEnd");
    expect(t.s.tally[0].shots).toBe(1);
  });
});

describe("recovering from a restart", () => {
  it("plays a round lost mid-play again from its countdown, keeping the score", () => {
    const t = humans(2);
    t.act((g) => g.start(t.host.id));
    t.play();
    t.out(1);
    t.tickUntil(() => t.s.phase === "countdown");
    t.play();
    t.act((g) => g.draw(t.host.id, -100, 100));
    t.tick(20);
    t.act((g) => g.loose(t.host.id, -100, 100));
    t.tick(20);
    expect(t.live!.tally[0].shots).toBe(1);
    const run = t.s.run;
    const arena = t.s.arena;
    t.forget();
    t.act((g) => g.recover());
    expect(t.s.phase).toBe("countdown");
    expect(t.s.round).toBe(2);
    expect(t.s.run).toBe(run + 1);
    expect(t.s.sides.map((x) => x.wins)).toEqual([1, 0]);
    expect(t.round.tick).toBe(0);
    expect(t.snap().run).toBe(run + 1);
    expect(t.s.arena).toBe(arena);
    expect(t.snap().arena).toBe(arena);
    expect(t.logs.at(-1)).toMatch(/restarted/);
    // The lost round's shots aren't in the match's tally: it's played again.
    expect(t.s.tally.every((x) => x.shots === 0)).toBe(true);
    // A second hello changes nothing.
    t.act((g) => g.recover());
    expect(t.s.run).toBe(run + 1);
  });

  it("goes straight on from a round's end: the next round, or the results", () => {
    const t = humans(2);
    t.act((g) => g.updateSettings(t.host.id, { rounds: 2 }));
    t.act((g) => g.start(t.host.id));
    t.play();
    t.out(1);
    t.tick();
    expect(t.s.phase).toBe("roundEnd");
    t.forget();
    t.act((g) => g.recover());
    expect(t.s.phase).toBe("countdown");
    expect(t.s.round).toBe(2);

    t.play();
    t.out(1);
    t.tick();
    expect(t.s.results).not.toBeNull();
    t.forget();
    t.act((g) => g.recover());
    expect(t.s.phase).toBe("results");
    expect(t.live).toBeNull();
  });
});
