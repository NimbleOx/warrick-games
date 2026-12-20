import { describe, expect, it } from "vitest";
import { ALL_BRICKS, HALF_TURN, QUARTER, ROUND_MAX, TICK_MS } from "../src/shared/constants";
import { unpackWorld, type Frame, type ServerMsg } from "../src/shared/protocol";
import { cornerHeading, cornerX, cornerY, type World } from "../src/shared/sim";
import { COUNTDOWN_MS, Game, GameError, newGameState, newLive } from "../src/worker/game";

function setup() {
  let now = 1_000_000;
  const connected = new Set<string>();
  const s = newGameState("ABCDE", now);
  const live = newLive();
  const io = { now: () => now, isConnected: (id: string) => connected.has(id) };
  // The room makes a Game for each message and tick, and collects what each one logged.
  const made: Game[] = [];
  const game = () => {
    const g = new Game(s, io, live);
    made.push(g);
    return g;
  };
  const t = {
    s,
    live,
    game,
    get log() {
      return made.flatMap((g) => g.logs);
    },
    connected,
    get now() {
      return now;
    },
    advance(ms: number) {
      now += ms;
    },
    get world(): World {
      return live.round!.world;
    },
    /** Human joins and connects, as the room's hello does. */
    join(name: string) {
      const p = game().addHuman(name);
      connected.add(p.id);
      return p;
    },
    seatOf: (id: string) => s.setup!.seats.indexOf(id),
    /** One tick of the round, as the room's loop does. Returns what was sent. */
    tick(): ServerMsg[] {
      now += TICK_MS;
      const g = game();
      g.tick();
      return g.outbox;
    },
    /** Fire the timer that's waiting (the countdown, the pause after a round). */
    timer() {
      now = Math.max(now, s.timer!.at);
      game().onTimer();
    },
    /** Fire due timers and step the round, like the room's alarm and tick loop. Returns frames sent. */
    run(maxTicks: number, until: () => boolean = () => s.phase === "gameover") {
      const frames: Frame[] = [];
      for (let i = 0; i < maxTicks && !until(); i++) {
        if (s.phase === "playing") {
          for (const m of t.tick()) if (m.t === "f") frames.push(m);
        } else if (s.timer) {
          t.timer();
        } else {
          break;
        }
      }
      return frames;
    },
    /** Host and friends in a round that's being played. `names` are humans; `cpus` are added after them. */
    playing(names: string[], cpus: ("easy" | "normal" | "hard")[] = [], settings: Record<string, unknown> = {}) {
      const people = names.map((n) => t.join(n));
      const host = people[0];
      for (const level of cpus) game().addCpu(host.id, level);
      game().updateSettings(host.id, settings);
      game().start(host.id);
      t.timer();
      expect(s.phase).toBe("playing");
      return people;
    },
    /**
     * Put the round's first ball where it gets past `seat`'s paddle along the wall, last touched by
     * seat `by`. The paddle is sent to the far end of its arc, out of the way.
     */
    breach(seat: number, by: number) {
      const w = t.world;
      if (!w.balls.length) t.tick();
      const b = w.balls[0];
      b.x = cornerX(seat, 400);
      b.y = cornerY(seat, 25);
      b.h = cornerHeading(seat, HALF_TURN + 20);
      b.s = 80;
      b.wait = 0;
      b.held = -1;
      b.hot = false;
      b.o = by;
      w.seats[seat].a = w.seats[seat].tgt = 790;
      return b;
    },
  };
  return t;
}

describe("the lobby", () => {
  it("needs two keeps to start", () => {
    const t = setup();
    const host = t.join("Host");
    expect(() => t.game().start(host.id)).toThrow(GameError);
    t.game().addCpu(host.id, "easy");
    t.game().start(host.id);
    expect(t.s.phase).toBe("countdown");
    expect(t.s.round).toBe(1);
    expect(t.s.phaseDeadline).toBe(t.now + COUNTDOWN_MS);
  });

  it("holds four keeps, one a corner", () => {
    const t = setup();
    const host = t.join("Host");
    for (let i = 0; i < 3; i++) t.game().addCpu(host.id, "easy");
    expect(() => t.game().addCpu(host.id, "easy")).toThrow(GameError);
    t.game().start(host.id);
    expect(t.s.setup!.seats.every((id) => id !== null)).toBe(true);
    expect(new Set(t.s.setup!.seats).size).toBe(4);
    expect(t.world.seats.every((k) => k.alive && k.bricks === ALL_BRICKS)).toBe(true);
  });

  it("puts two players in opposite corners", () => {
    const t = setup();
    const host = t.join("Host");
    t.game().addCpu(host.id, "easy");
    t.game().start(host.id);
    const seats = t.s.setup!.seats;
    expect(seats[1]).toBeNull();
    expect(seats[3]).toBeNull();
    expect(new Set([seats[0], seats[2]])).toEqual(new Set(t.s.players.map((p) => p.id)));
    expect(t.world.seats.map((k) => k.alive)).toEqual([true, false, true, false]);
  });

  it("sends the state before the round's world, so the world's corners have owners", () => {
    const t = setup();
    const host = t.join("Host");
    t.game().addCpu(host.id, "easy");
    const g = t.game();
    g.start(host.id);
    const kinds = g.outbox.map((m) => m.t);
    expect(kinds.indexOf("state")).toBeGreaterThanOrEqual(0);
    expect(kinds.indexOf("round")).toBe(kinds.indexOf("state") + 1);
    const state = g.outbox[kinds.indexOf("state")] as Extract<ServerMsg, { t: "state" }>;
    expect(state.state.phase).toBe("countdown");
    expect(state.state.setup).not.toBeNull();
  });
});

describe("a round", () => {
  it("sends the whole world every tick", () => {
    const t = setup();
    t.playing(["Host"], ["normal"]);
    const frames = t.run(40, () => false);
    expect(frames).toHaveLength(40);
    expect(frames.map((f) => f.n)).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
    expect(unpackWorld(frames.at(-1)!)).toEqual(t.world.snapshot());
  });

  it("moves a player's paddle where their controls point, and no further than its arc", () => {
    const t = setup();
    const [host] = t.playing(["Host"], ["easy"]);
    const seat = t.seatOf(host.id);
    t.game().input(host.id, 99999, true);
    t.tick();
    expect(t.world.seats[seat].tgt).toBe(QUARTER);
    expect(t.world.seats[seat].catch).toBe(true);
    expect(t.world.seats[seat].a).toBeGreaterThan(QUARTER / 2);
    t.game().input(host.id, -50, false);
    t.game().input(host.id, Number.NaN, true);
    t.tick();
    expect(t.world.seats[seat].tgt).toBe(0);
    expect(t.world.seats[seat].catch).toBe(false);
  });

  it("lets go of the ball for someone whose connection drops", () => {
    const t = setup();
    const [host] = t.playing(["Host"], ["easy"]);
    t.game().input(host.id, 300, true);
    t.game().setConnected(host.id, false);
    t.tick();
    const seat = t.world.seats[t.seatOf(host.id)];
    expect(seat.catch).toBe(false);
    expect(seat.tgt).toBe(300);
  });

  it("credits a brick to whoever hit the ball last", () => {
    const t = setup();
    const [host, bo] = t.playing(["Host", "Bo"]);
    t.breach(t.seatOf(host.id), t.seatOf(bo.id));
    t.run(200, () => t.world.seats[t.seatOf(host.id)].bricks !== ALL_BRICKS);
    expect(bo.bricks).toBe(1);
    expect(host.bricks).toBe(0);
    expect(t.s.phase).toBe("playing");
  });

  it("credits nobody for a brick of your own", () => {
    const t = setup();
    const [host, bo] = t.playing(["Host", "Bo"]);
    t.breach(t.seatOf(host.id), t.seatOf(host.id));
    t.run(200, () => t.world.seats[t.seatOf(host.id)].bricks !== ALL_BRICKS);
    expect(host.bricks).toBe(0);
    expect(bo.bricks).toBe(0);
  });

  it("ends when one keep is left, and its owner takes the round", () => {
    const t = setup();
    const [host, bo] = t.playing(["Host", "Bo"]);
    const seat = t.seatOf(host.id);
    t.breach(seat, t.seatOf(bo.id));
    t.world.seats[seat].bricks = 0;
    t.run(200, () => t.s.phase !== "playing");
    expect(t.s.phase).toBe("roundover");
    expect(t.s.roundWinnerId).toBe(bo.id);
    expect(t.s.roundEnd).toBe("last");
    expect(bo.score).toBe(1);
    expect(bo.razed).toBe(1);
    expect(host.score).toBe(0);
    expect(t.log.some((e) => e.text.includes("Bo brought down Host's keep"))).toBe(true);
  });

  it("at the bell goes to the keep with the most bricks", () => {
    const t = setup();
    const [host, bo] = t.playing(["Host", "Bo"]);
    t.tick();
    // Nothing else happens on the last tick.
    for (const b of t.world.balls) b.wait = 50;
    t.world.seats[t.seatOf(host.id)].bricks = 0b0111111;
    t.world.tick = ROUND_MAX - 1;
    t.tick();
    expect(t.s.phase).toBe("roundover");
    expect(t.s.roundWinnerId).toBe(bo.id);
    expect(t.s.roundEnd).toBe("time");
    expect(bo.score).toBe(1);
  });

  it("is a draw at the bell if the best keeps are level, and nobody scores", () => {
    const t = setup();
    const [host, bo] = t.playing(["Host", "Bo"]);
    t.tick();
    for (const b of t.world.balls) b.wait = 50;
    t.world.tick = ROUND_MAX - 1;
    t.tick();
    expect(t.s.phase).toBe("roundover");
    expect(t.s.roundWinnerId).toBeNull();
    expect(t.s.roundEnd).toBe("draw");
    expect(host.score + bo.score).toBe(0);
    // And another round follows.
    t.timer();
    expect(t.s.phase).toBe("countdown");
    expect(t.s.round).toBe(2);
  });
});

describe("a match", () => {
  it("moves everyone round a corner each round", () => {
    const t = setup();
    t.playing(["Host"], ["easy", "easy"]);
    const first = [...t.s.setup!.seats];
    expect(first[3]).toBeNull();
    // Two keeps fall; the third takes the round.
    t.world.fell(0);
    t.world.fell(1);
    t.tick();
    expect(t.s.roundWinnerId).toBe(first[2]);
    t.timer();
    expect(t.s.round).toBe(2);
    const second = t.s.setup!.seats;
    expect(second[3]).toBeNull();
    expect(new Set(second)).toEqual(new Set(first));
    for (let seat = 0; seat < 3; seat++) expect(second[seat]).not.toBe(first[seat]);
    // A new round is a new world, whole again.
    expect(t.world.tick).toBe(0);
    expect(t.world.seats.slice(0, 3).every((k) => k.alive && k.bricks === ALL_BRICKS)).toBe(true);
  });

  it("is won by the first to the target", () => {
    const t = setup();
    const [host, bo] = t.playing(["Host", "Bo"], [], { target: 2 });
    for (let round = 1; round <= 2; round++) {
      expect(t.s.round).toBe(round);
      t.world.fell(t.seatOf(host.id));
      t.tick();
      expect(bo.score).toBe(round);
      t.timer();
      if (round === 1) t.timer();
    }
    expect(t.s.phase).toBe("gameover");
    expect(t.live.round).toBeNull();
    expect(t.log.some((e) => e.text.includes("Bo wins the game"))).toBe(true);
    // The host takes everyone back, with the scores wiped for the next match.
    t.game().backToLobby(host.id);
    expect(t.s.phase).toBe("lobby");
    t.game().start(host.id);
    expect(bo.score).toBe(0);
    expect(bo.razed).toBe(0);
  });

  it("plays out between CPUs, whoever wins", () => {
    const t = setup();
    t.playing(["Host"], ["hard", "normal", "easy"], { target: 1 });
    // The idle host's keep falls early; the CPUs settle it. A drawn round is replayed.
    t.run(30 * 150 * 6);
    expect(t.s.phase).toBe("gameover");
    const winners = t.s.players.filter((p) => p.score >= 1);
    expect(winners).toHaveLength(1);
    expect(t.s.players.reduce((n, p) => n + p.razed, 0)).toBeGreaterThan(0);
  });
});

describe("coming and going", () => {
  it("takes the keep of someone who leaves, and the round goes on", () => {
    const t = setup();
    const [host, bo] = t.playing(["Host", "Bo"], ["easy"]);
    const seat = t.seatOf(bo.id);
    t.game().leave(bo.id);
    expect(t.world.seats[seat].alive).toBe(false);
    expect(t.s.players.some((p) => p.id === bo.id)).toBe(false);
    t.tick();
    expect(t.s.phase).toBe("playing");
    expect(t.s.players.some((p) => p.id === host.id)).toBe(true);
  });

  it("ends the match when only one player is left", () => {
    const t = setup();
    const [host, bo] = t.playing(["Host", "Bo"]);
    t.game().leave(bo.id);
    t.tick();
    expect(t.s.phase).toBe("roundover");
    expect(t.s.roundWinnerId).toBe(host.id);
    t.timer();
    expect(t.s.phase).toBe("gameover");
    expect(t.log.some((e) => e.text.includes("Not enough keeps left"))).toBe(true);
  });

  it("gives someone who arrives mid-match a keep from the next round", () => {
    const t = setup();
    const [host] = t.playing(["Host"], ["easy"]);
    const cy = t.join("Cy");
    expect(cy.spectator).toBe(true);
    expect(t.log.at(-1)!.text).toContain("in from the next round");
    expect(t.s.setup!.seats).not.toContain(cy.id);
    t.world.fell(t.seatOf(host.id));
    t.tick();
    t.timer();
    expect(cy.spectator).toBe(false);
    expect(t.s.setup!.seats).toContain(cy.id);
    expect(t.s.setup!.seats.filter(Boolean)).toHaveLength(3);
  });

  it("keeps a fifth player watching while all four corners are taken", () => {
    const t = setup();
    t.playing(["Host"], ["easy", "easy", "easy"]);
    const dee = t.join("Dee");
    expect(dee.spectator).toBe(true);
    expect(t.log.at(-1)!.text).not.toContain("next round");
    t.world.fell(0);
    t.world.fell(1);
    t.world.fell(2);
    t.tick();
    t.timer();
    expect(t.s.round).toBe(2);
    expect(dee.spectator).toBe(true);
    expect(t.s.setup!.seats).not.toContain(dee.id);
  });

  it("starts the round again if the room lost it (a deploy)", () => {
    const t = setup();
    t.playing(["Host"], ["easy"]);
    t.run(60, () => false);
    t.live.round = null;
    const g = t.game();
    g.wake(false);
    expect(t.s.phase).toBe("countdown");
    expect(t.s.round).toBe(1);
    expect(t.world.tick).toBe(0);
    expect(t.log.some((e) => e.text.includes("Round 1 restarted"))).toBe(true);
    expect(g.outbox.map((m) => m.t)).toEqual(["state", "round"]);
  });

  it("picks a paused round up where it stopped, after a countdown", () => {
    const t = setup();
    t.playing(["Host"], ["easy"]);
    t.run(60, () => false);
    const world = t.world;
    t.game().wake(false);
    expect(t.s.phase).toBe("countdown");
    expect(t.world).toBe(world);
    expect(world.tick).toBe(60);
    // While the loop is running, someone arriving changes nothing.
    t.timer();
    t.game().wake(true);
    expect(t.s.phase).toBe("playing");
  });
});
