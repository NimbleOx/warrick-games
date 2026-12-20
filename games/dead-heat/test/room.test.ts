// The real room (the kit's Room and this game's GameRoom) with fake sockets, storage and timers,
// and fake screens that step their own runner and send `run` messages as a browser would. The
// match seed is pinned (the room's rng is seeded from crypto), and nothing assumes what a CPU does.
import { internals, openRoom, type FakeSocket, type TestRoom } from "@warrick/kit/testing/room";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TICK_HZ } from "../src/shared/constants";
import { makeCourse, type Course } from "../src/shared/course";
import { dropsFor, type Frame, type GameState, type RaceSnapshot, type Settled } from "../src/shared/protocol";
import type { Race } from "../src/shared/race";
import { AIR, copyRunner, hash, step, unpackRunner } from "../src/shared/runner";
import { planAhead, solve, type Plan } from "../src/shared/solver";
import { Track } from "../src/shared/track";
import { GameRoom } from "../src/worker/room";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000_000_000);
  // Pins the room's rng, and so the match's seed.
  vi.spyOn(crypto, "getRandomValues").mockImplementation(<T extends ArrayBufferView | null>(a: T): T => {
    (a as unknown as Uint32Array)[0] = 20261220;
    return a;
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const state = (r: TestRoom<GameRoom>) => internals<GameState, Race>(r.room).state!;
const race = (r: TestRoom<GameRoom>) => internals<GameState, Race>(r.room).live;
const logged = (r: TestRoom<GameRoom>, text: string) => internals(r.room).log.some((e) => e.text.includes(text));

type Button = (t: Track) => boolean;

/**
 * A player's screen: it takes the race from each snapshot, steps its own runner from the clock
 * with its button, sends `run` every 100 ms, adds drops as frames settle them, and checks every
 * frame's state for it against its own at that tick (taking the room's when they differ).
 */
class Screen {
  track: Track | null = null;
  course: Course | null = null;
  run = -1;
  startAt = 0;
  from = 0;
  phase = "lobby";
  settled: Settled[] = [];
  /** Frames whose state for this runner matched its own, and ticks where they didn't. */
  matched = 0;
  mismatched: number[] = [];
  /** Messages held back (a stalled network) instead of sent. */
  stalled = false;

  constructor(
    readonly r: TestRoom<GameRoom>,
    public ws: FakeSocket,
    readonly button: Button,
  ) {
    this.attach(ws);
  }

  attach(ws: FakeSocket): void {
    this.ws = ws;
    for (const m of ws.received) this.hear(m);
    ws.onSend = (m) => this.hear(m);
  }

  private hear(m: Record<string, unknown>): void {
    if (m.t === "welcome" || m.t === "state") this.phase = (m.state as GameState).phase;
    if (m.t === "welcome" && m.race) this.take(m.race as RaceSnapshot);
    if (m.t === "race") this.take(m.race as RaceSnapshot);
    if (m.t === "f") this.frame(m as unknown as Frame);
  }

  private take(snap: RaceSnapshot): void {
    this.run = snap.run;
    this.startAt = snap.startAt;
    this.settled = snap.settled.map(([i, t]) => [i, [...t]]);
    this.course = makeCourse(snap.seed, snap.opts);
    const i = snap.runners.indexOf(this.ws.you);
    if (i < 0) {
      this.track = null;
      return;
    }
    const start = unpackRunner(snap.states[i]);
    this.track = new Track(this.course, start, dropsFor(this.ws.you, this.settled), { keep: 600, held: snap.held[i] });
    this.from = start.tick;
  }

  private frame(f: Frame): void {
    if (f.run !== this.run || !this.track) return;
    if (f.p) {
      this.settled.push(...f.p);
      this.track.drops = dropsFor(this.ws.you, this.settled);
    }
    const i = state(this.r).runners.indexOf(this.ws.you);
    const fr = f.r[i];
    if (!fr) return;
    const room = unpackRunner(fr.s);
    const mine = this.track.stateAt(room.tick);
    if (mine && hash(mine) === hash(room)) this.matched++;
    else {
      this.mismatched.push(room.tick);
      if (room.tick <= this.track.runner.tick) this.track.rewind(room);
      else this.track.reset(room);
    }
  }

  /** The screen's 100 ms: step to the clock, and send what's new. */
  async pass(): Promise<void> {
    const t = this.track;
    if (!t || (this.phase !== "running" && this.phase !== "countdown")) return;
    const clock = Math.floor(((Date.now() - this.startAt) * TICK_HZ) / 1000);
    while (t.runner.tick < clock) t.live(this.button(t));
    if (this.stalled || t.runner.tick <= this.from) return;
    const upTo = t.runner.tick;
    await this.r.say(this.ws, { t: "run", run: this.run, from: this.from, ...t.segment(this.from, upTo), upTo });
    this.from = upTo;
  }
}

/** Every screen's 100 ms, `ms` worth, the room's loop running in between. */
async function play(r: TestRoom<GameRoom>, screens: Screen[], ms: number, until?: () => boolean) {
  for (let t = 0; t < ms && !until?.(); t += 100) {
    await vi.advanceTimersByTimeAsync(100);
    for (const s of screens) await s.pass();
  }
}

/** A button from the solver's clean run of a course, with every `skip`-th jump left out (0: none). */
function cleanButton(course: Course, skip = 0): Button {
  const held = Array.from(solve(course, []).plan!.held);
  let n = 0;
  if (skip > 0)
    for (let t = 1; t < held.length; t++)
      if (held[t] && !held[t - 1] && ++n % skip === 0) for (let u = t; held[u]; u++) held[u] = 0;
  return (t) => held[t.runner.tick] === 1;
}

/** A button that plans ahead from where its runner is, and goes for every pickup with a long jump. */
function grabber(course: Course): Button {
  let plan: Plan | null = null;
  return (t) => {
    const r = t.runner;
    if (r.phase !== "run") {
      plan = null;
      return false;
    }
    if (plan && r.tick >= plan.from && r.tick < plan.from + plan.held.length) return plan.held[r.tick - plan.from] === 1;
    const p = course.pickups.find((p) => !(r.got & (1 << p.i)) && p.at - r.tick >= 0 && p.at - r.tick < 40);
    if (p && r.on !== AIR) {
      const s = copyRunner(r);
      for (let k = 0; k < 40; k++) step(course, s, true, t.drops);
      if (s.got & (1 << p.i)) {
        plan = { from: r.tick, held: new Uint8Array(40).fill(1) };
        return true;
      }
    }
    const next = planAhead(course, r, t.drops, 90);
    plan = next ? { from: next.from, held: next.held.slice(0, 15) } : null;
    return plan ? plan.held[0] === 1 : false;
  };
}

/** Ann and Bo (two people, no CPUs) at the start of round 1, past the countdown. */
async function twoRunning(settings: Record<string, unknown> = { pickups: true }) {
  const r = await openRoom(GameRoom);
  const ann = await r.connect("Ann");
  const bo = await r.connect("Bo");
  await r.say(ann, { t: "settings", settings });
  await r.say(ann, { t: "start" });
  expect(state(r).phase).toBe("countdown");
  vi.setSystemTime(r.storage.alarm()!);
  await r.room.alarm();
  expect(state(r).phase).toBe("running");
  return { r, ann, bo };
}

describe("the room's replay", () => {
  it("matches each screen's own runner on every frame, across crashes, pickups and drops", async () => {
    const { r, ann, bo } = await twoRunning();
    const course = race(r)!.course;
    const a = new Screen(r, ann, grabber(course));
    const b = new Screen(r, bo, cleanButton(course, 8));
    await play(r, [a, b], 80_000, () => state(r).phase !== "running");
    expect(state(r).phase).toBe("roundover");
    expect(a.mismatched).toEqual([]);
    expect(b.mismatched).toEqual([]);
    expect(a.matched + b.matched).toBeGreaterThan(200);
    // It covered what it should: a pickup taken, a drop landing on someone, crashes.
    const taken = a.settled.filter(([, takers]) => takers.length > 0);
    expect(taken.length).toBeGreaterThan(0);
    expect(a.settled).toEqual(b.settled);
    const crashes = [a, b].map((s) => s.track!.runner.lives);
    expect(Math.min(...crashes)).toBeLessThan(3);
    // The results are in the state.
    const s = state(r);
    expect(s.endTick).not.toBeNull();
    expect(s.winners.length).toBeGreaterThan(0);
    for (const p of s.players) expect(p.lasted).not.toBeNull();
  });

  it("runs a late screen on with the button let go, and the screen takes the room's runner and goes on", async () => {
    const { r, ann, bo } = await twoRunning({ pickups: false });
    const course = race(r)!.course;
    const a = new Screen(r, ann, cleanButton(course));
    const b = new Screen(r, bo, cleanButton(course));
    await play(r, [a, b], 3000);
    expect(a.mismatched).toEqual([]);
    // Ann's network stalls for 2 s: the room runs her on, a second behind the clock.
    a.stalled = true;
    await play(r, [a, b], 2000);
    const runner = race(r)!.runner(ann.you)!;
    expect(runner.lagging).toBe(true);
    const clock = race(r)!.clock;
    expect(runner.track.runner.tick).toBeGreaterThanOrEqual(clock - 60);
    expect(a.mismatched.length).toBeGreaterThan(0);
    // Her messages get through again: from then on, every frame matches.
    a.stalled = false;
    const wrong = a.mismatched.length;
    const before = a.matched;
    await play(r, [a, b], 3000);
    expect(race(r)!.runner(ann.you)!.lagging).toBe(false);
    expect(a.matched).toBeGreaterThan(before + 20);
    // At most the frames already on their way when she caught up.
    expect(a.mismatched.length - wrong).toBeLessThanOrEqual(2);
    expect(b.mismatched).toEqual([]);
  });

  it("ignores run messages for another run", async () => {
    const { r, ann } = await twoRunning();
    const s = state(r);
    await r.say(ann, { t: "run", run: s.run - 1, from: 0, held: 1, ev: [], upTo: 30 });
    expect(race(r)!.runner(ann.you)!.track.known).toBe(0);
    await r.say(ann, { t: "run", run: s.run, from: 0, held: 0, ev: [], upTo: 30 });
    expect(race(r)!.runner(ann.you)!.track.known).toBe(30);
  });

  it("sends a reconnecting screen a snapshot it runs on from", async () => {
    const { r, ann, bo } = await twoRunning({ pickups: false });
    const course = race(r)!.course;
    const a = new Screen(r, ann, cleanButton(course));
    const b = new Screen(r, bo, cleanButton(course));
    await play(r, [a, b], 2000);
    await r.drop(bo);
    await play(r, [a], 1000);
    // Bo's page loads again: a new socket, the same browser.
    const bo2 = await r.connect("Bo");
    const welcome = bo2.last("welcome") as { race: RaceSnapshot };
    expect(welcome.race.runners).toContain(bo2.you);
    expect(welcome.race.run).toBe(state(r).run);
    const b2 = new Screen(r, bo2, cleanButton(course));
    // It steps from the snapshot to the clock at once, and sends its first message.
    await b2.pass();
    await play(r, [a, b2], 3000);
    expect(b2.mismatched).toEqual([]);
    expect(b2.matched).toBeGreaterThan(20);
    expect(a.mismatched).toEqual([]);
  });
});

describe("the match in the room", () => {
  it("solo: starting alone adds a CPU of each level, and everyone gets the race", async () => {
    const r = await openRoom(GameRoom);
    const ann = await r.connect("Ann");
    await r.say(ann, { t: "start" });
    const snap = (ann.last("race") as { race: RaceSnapshot }).race;
    expect(snap.runners).toHaveLength(4);
    expect(
      state(r)
        .players.filter((p) => p.cpu)
        .map((p) => p.cpu),
    ).toEqual(["easy", "normal", "hard"]);
    expect(snap.startAt).toBe(state(r).startAt);
    expect(snap.states.every((s) => s[0] === 0)).toBe(true);
  });

  it("someone arriving mid-round gets a seat and watches until the next round", async () => {
    const { r } = await twoRunning();
    await vi.advanceTimersByTimeAsync(1000);
    const cy = await r.connect("Cy");
    const welcome = cy.last("welcome") as { race: RaceSnapshot };
    expect(welcome.race.runners).not.toContain(cy.you);
    expect(state(r).players.find((p) => p.id === cy.you)!.spectator).toBe(false);
    expect(state(r).runners).not.toContain(cy.you);
  });

  it("leaving mid-round takes the runner out; the one left wins", async () => {
    const { r, bo } = await twoRunning();
    await vi.advanceTimersByTimeAsync(1000);
    await r.say(bo, { t: "leave" });
    expect(race(r)!.runner(bo.you)).toBeUndefined();
    await vi.advanceTimersByTimeAsync(200);
    expect(state(r).phase).toBe("roundover");
    expect(state(r).winners).toHaveLength(1);
    expect(state(r).players).toHaveLength(1);
  });

  it("counts down again for the first one back after everyone went, the clock going on from where it stopped", async () => {
    const { r, ann, bo } = await twoRunning();
    await vi.advanceTimersByTimeAsync(2000);
    await r.drop(ann);
    await r.drop(bo);
    const clock = race(r)!.clock;
    await vi.advanceTimersByTimeAsync(5000);
    expect(race(r)!.clock).toBe(clock);
    const ann2 = await r.connect("Ann");
    expect(state(r).phase).toBe("countdown");
    expect(logged(r, "Going on with round 1")).toBe(true);
    const snap =
      (ann2.last("race") as { race: RaceSnapshot } | undefined)?.race ?? (ann2.last("welcome") as { race: RaceSnapshot }).race;
    expect(snap.startAt).toBe(state(r).startAt);
    // At the end of the countdown the clock is where it stopped.
    expect(Math.floor(((state(r).timer!.at - state(r).startAt!) * TICK_HZ) / 1000)).toBe(clock);
    vi.setSystemTime(r.storage.alarm()!);
    await r.room.alarm();
    expect(state(r).phase).toBe("running");
    await vi.advanceTimersByTimeAsync(100);
    expect(race(r)!.clock).toBeGreaterThanOrEqual(clock);
    expect(race(r)!.clock).toBeLessThan(clock + 20);
  });

  it("runs the round again after a restart, scores as they were when it began", async () => {
    const { r } = await twoRunning();
    await vi.advanceTimersByTimeAsync(2000);
    const s0 = state(r);
    const run = s0.run;
    const base = s0.roundBase;
    const after = await r.restart();
    const ann = await after.connect("Ann");
    const s = state(after);
    expect(s).toMatchObject({ phase: "countdown", round: 1, run: run + 1 });
    expect(s.roundBase).toEqual(base);
    expect(logged(after, "Round 1 was interrupted")).toBe(true);
    const welcome = ann.last("welcome") as { race: RaceSnapshot };
    expect(welcome.race.run).toBe(run + 1);
    expect(welcome.race.states.every((st) => st[0] === 0)).toBe(true);
  });

  it("plays a whole match through to the end on its own", async () => {
    const r = await openRoom(GameRoom);
    const ann = await r.connect("Ann");
    await r.say(ann, { t: "settings", settings: { rounds: 3 } });
    await r.say(ann, { t: "start" });
    // Ann sends nothing: she's run on until she's out, and the CPUs' rest is played out.
    for (let i = 0; i < 600 && state(r).phase !== "gameover"; i++) {
      const at = r.storage.alarm();
      if (state(r).phase !== "running" && at !== null) {
        vi.setSystemTime(at);
        await r.room.alarm();
      } else await vi.advanceTimersByTimeAsync(500);
    }
    expect(state(r).phase).toBe("gameover");
    expect(state(r).round).toBe(3);
    const total = state(r).players.reduce((n, p) => n + p.wins, 0);
    expect(total).toBeGreaterThanOrEqual(3);
    expect(ann.all("f").length).toBeGreaterThan(10);
  });
});
