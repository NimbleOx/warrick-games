// The match around the race, with no room: rounds, scoring, the final ranking, solo, joining and
// leaving mid-match, stale inputs and a round run again after a restart. The match seed is pinned
// (the rng is given), and nothing assumes what a CPU does.
import { mulberry32 } from "@warrick/kit/shared/rng";
import { describe, expect, test } from "vitest";
import { LIVES, TICK_HZ } from "../src/shared/constants";
import { makeCourse } from "../src/shared/course";
import { courseOpts, pointsFor, rankPlayers, roundSeed, type GameState, type RunMsg } from "../src/shared/protocol";
import type { Race } from "../src/shared/race";
import { solve } from "../src/shared/solver";
import { Game, newGameState } from "../src/worker/game";
import { planButton, scriptMsg } from "./helpers";

/** A match driven by hand: one Game per action, as the room does, over the same state and race. */
function match(seed = 99) {
  const s: GameState = newGameState("ABCDE", 0);
  let now = 1_000_000;
  let live: Race | null = null;
  const here = new Set<string>();
  const rng = mulberry32(seed);
  const io = { now: () => now, isConnected: (id: string) => here.has(id) };
  const act = <T>(fn: (g: Game) => T): T => {
    const g = new Game(s, io, live, rng);
    const out = fn(g);
    live = g.live;
    return out;
  };
  const join = (name: string) => {
    const p = act((g) => g.addHuman(name));
    here.add(p.id);
    return p.id;
  };
  const m = {
    s,
    act,
    join,
    get race() {
      return live;
    },
    get now() {
      return now;
    },
    set now(t: number) {
      now = t;
    },
    here,
    /** The countdown ends. */
    go() {
      now = s.timer!.at;
      act((g) => g.onTimer());
      expect(s.phase).toBe("running");
    },
    /** One pass of the loop at `ms` into the round. */
    tickAt(ms: number) {
      now = s.startAt! + ms;
      act((g) => g.tick());
    },
    /** The results pause ends. */
    next() {
      now = s.timer!.at;
      act((g) => g.onTimer());
    },
    /** The round's course. */
    course() {
      return makeCourse(roundSeed(s.seed, s.round), courseOpts(s.settings));
    },
    send(id: string, msg: Omit<RunMsg, "t" | "run">, run = s.run) {
      act((g) => g.run(id, { t: "run", run, ...msg }));
    },
  };
  return m;
}

/** A clean run of the round's course (pickups are off in these matches, so it has no drops). */
function cleanRun(m: ReturnType<typeof match>) {
  const course = m.course();
  return scriptMsg(planButton(solve(course, []).plan!.held), 0, course.ticks + 1);
}

describe("a match", () => {
  test("scores every round and ranks the match: most points, then most round wins", () => {
    const m = match();
    const ann = m.join("Ann");
    const bo = m.join("Bo");
    m.act((g) => g.updateSettings(ann, { rounds: 3, pickups: false }));
    m.act((g) => g.start(ann));
    expect(m.s).toMatchObject({ phase: "countdown", round: 1, run: 1, runners: [ann, bo] });
    const expected = { [ann]: 0, [bo]: 0 };
    for (let round = 1; round <= 3; round++) {
      expect(m.s.round).toBe(round);
      m.go();
      // Ann runs clean; Bo sends nothing and is run on with the button up until he's out.
      m.send(ann, cleanRun(m));
      m.tickAt(80_000);
      expect(m.s.phase).toBe("roundover");
      expect(m.race).toBeNull();
      const pa = m.act((g) => g.player(ann))!;
      const pb = m.act((g) => g.player(bo))!;
      expect(m.s.winners).toEqual([ann]);
      expect(pa).toMatchObject({ won: true, livesLeft: LIVES, lasted: m.s.endTick });
      expect(pb).toMatchObject({ won: false, livesLeft: 0, lasted: m.s.endTick });
      expect(pa.gained).toBe(pointsFor(m.s.endTick!, true));
      expect(pb.gained).toBe(Math.floor(m.s.endTick! / TICK_HZ));
      expected[ann] += pa.gained;
      expected[bo] += pb.gained;
      expect(pa.score).toBe(expected[ann]);
      expect(pb.score).toBe(expected[bo]);
      expect(pa.wins).toBe(round);
      m.next();
    }
    expect(m.s.phase).toBe("gameover");
    const ranked = [...m.s.players].sort(rankPlayers).map((p) => p.id);
    expect(ranked).toEqual([ann, bo]);
    // Back to the lobby, and a new match starts from nothing.
    m.act((g) => g.backToLobby(ann));
    expect(m.s).toMatchObject({ phase: "lobby", round: 0, runners: [], winners: [] });
    m.act((g) => g.start(ann));
    expect(m.s.players.every((p) => p.score === 0 && p.wins === 0)).toBe(true);
  });

  test("ranking breaks a points tie on round wins", () => {
    const base = {
      id: "",
      name: "",
      color: "",
      cpu: null,
      connected: true,
      spectator: false,
      lasted: null,
      gained: 0,
      won: false,
      livesLeft: 0,
    };
    const a = { ...base, id: "a", score: 50, wins: 1 };
    const b = { ...base, id: "b", score: 50, wins: 2 };
    const c = { ...base, id: "c", score: 60, wins: 0 };
    expect([a, b, c].sort(rankPlayers).map((p) => p.id)).toEqual(["c", "b", "a"]);
  });

  test("solo: starting alone adds one CPU of each level, and they stay for the next match", () => {
    const m = match();
    const ann = m.join("Ann");
    m.act((g) => g.start(ann));
    const cpus = m.s.players.filter((p) => p.cpu);
    expect(cpus.map((p) => p.cpu)).toEqual(["easy", "normal", "hard"]);
    expect(m.s.runners).toEqual([ann, ...cpus.map((p) => p.id)]);
    expect(m.race!.runners.map((r) => r.cpu)).toEqual([null, "easy", "normal", "hard"]);
  });

  test("a CPU-only remainder is played out over a few passes, and the round ends", () => {
    const m = match();
    const ann = m.join("Ann");
    m.act((g) => g.start(ann));
    m.go();
    // Ann sends nothing: she's run on and goes out; then the CPUs' rest is played out.
    let ms = 0;
    while (m.s.phase === "running" && ms < 200_000) m.tickAt((ms += 100));
    expect(m.s.phase).toBe("roundover");
    expect(ms).toBeLessThan(75_000);
    expect(m.s.endTick).not.toBeNull();
  });

  test("someone arriving mid-match gets a seat, watches this round and runs the next with 0 points", () => {
    const m = match();
    const ann = m.join("Ann");
    const bo = m.join("Bo");
    m.act((g) => g.updateSettings(ann, { pickups: false }));
    m.act((g) => g.start(ann));
    m.go();
    m.tickAt(1000);
    const cy = m.join("Cy");
    const p = m.act((g) => g.player(cy))!;
    expect(p.spectator).toBe(false);
    expect(m.s.runners).toEqual([ann, bo]);
    expect(m.race!.runner(cy)).toBeUndefined();
    m.send(ann, cleanRun(m));
    m.tickAt(80_000);
    expect(m.act((g) => g.player(cy))).toMatchObject({ lasted: null, gained: 0, score: 0 });
    m.next();
    expect(m.s.runners).toEqual([ann, bo, cy]);
  });

  test("leaving mid-round takes the runner out of the round and the standings", () => {
    const m = match();
    const ann = m.join("Ann");
    const bo = m.join("Bo");
    m.act((g) => g.start(ann));
    m.go();
    m.tickAt(1000);
    m.act((g) => g.leave(bo));
    expect(m.s.runners).toEqual([ann]);
    expect(m.race!.runner(bo)).toBeUndefined();
    expect(m.s.players.map((p) => p.id)).toEqual([ann]);
    // Ann is the one left: the round is hers.
    m.tickAt(1100);
    expect(m.s.phase).toBe("roundover");
    expect(m.s.winners).toEqual([ann]);
  });

  test("stale inputs (another run's) are ignored", () => {
    const m = match();
    const ann = m.join("Ann");
    m.join("Bo");
    m.act((g) => g.start(ann));
    m.go();
    m.send(
      ann,
      scriptMsg(() => false, 0, 120),
      m.s.run - 1,
    );
    expect(m.race!.runner(ann)!.track.known).toBe(0);
    m.send(
      ann,
      scriptMsg(() => false, 0, 120),
    );
    expect(m.race!.runner(ann)!.track.known).toBe(120);
  });

  test("a round lost to a restart runs again from its countdown, and isn't paid twice", () => {
    const m = match();
    const ann = m.join("Ann");
    const bo = m.join("Bo");
    m.act((g) => g.updateSettings(ann, { rounds: 3, pickups: false }));
    m.act((g) => g.start(ann));
    m.go();
    m.send(ann, cleanRun(m));
    m.tickAt(80_000);
    m.next();
    const after1 = m.s.players.map((p) => [p.score, p.wins]);
    m.go();
    m.tickAt(2000);
    const run = m.s.run;
    const seedOf2 = m.course().seed;
    // A deploy: the race is gone. The next hello (or the alarm) runs round 2 again.
    m.act((g) => {
      g.live = null;
    });
    m.act((g) => g.recover());
    expect(m.s).toMatchObject({ phase: "countdown", round: 2, run: run + 1 });
    expect(m.course().seed).toBe(seedOf2);
    expect(m.s.players.map((p) => [p.score, p.wins])).toEqual(after1);
    m.go();
    m.send(ann, cleanRun(m));
    m.tickAt(80_000);
    const pa = m.act((g) => g.player(ann))!;
    expect(pa.score).toBe(after1[0][0] + pa.gained);
    expect(pa.wins).toBe(2);
    expect(m.act((g) => g.player(bo))!.wins).toBe(0);
  });
});
