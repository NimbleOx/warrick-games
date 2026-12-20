import { describe, expect, test } from "vitest";
import { ClientRace, clockAt, type RaceEvent } from "../src/client/race";
import { DROP_TICKS, TICK_HZ } from "../src/shared/constants";
import { makeCourse } from "../src/shared/course";
import type { Frame, FrameRunner, RaceSnapshot, RunMsg, Settled } from "../src/shared/protocol";
import { E_JUMPED, copyRunner, hash, newRunner, packRunner, step, type RunnerState } from "../src/shared/runner";
import { solve } from "../src/shared/solver";
import { Track } from "../src/shared/track";
import { OBSTACLES } from "../src/shared/obstacles";
import spritesSource from "../src/client/sprites.ts?raw";

const SEED = 4242;
const OPTS = { pickups: true };
const course = makeCourse(SEED, OPTS);
const TICKS = 1500;

/** A button that runs the course clean with drops 0 and 1 on it. */
const button: number[] = Array.from(solve(course, [0, 1]).plan!.held);
/** Another runner's button: the same, with every fifth jump held 3 ticks longer. */
const theirs: number[] = (() => {
  const out = [...button];
  let n = 0;
  for (let t = 1; t < out.length; t++) if (out[t] && !out[t - 1] && ++n % 5 === 0) for (let u = t; u < t + 3; u++) out[u] = 1;
  return out;
})();
const at = (b: number[], t: number) => (b[t] ?? 0) === 1;

/** Every tick's state for a button and drops (the state at the start of tick t is out[t]). */
function reference(b: number[], drops: number[], ticks = TICKS): RunnerState[] {
  const r = newRunner();
  const out = [copyRunner(r)];
  for (let t = 0; t < ticks; t++) {
    step(course, r, at(b, t), drops);
    out.push(copyRunner(r));
  }
  return out;
}

const RUNNERS = ["me", "bob", "cpu1"];

function snapshot(over: Partial<RaceSnapshot> = {}): RaceSnapshot {
  return {
    run: 1,
    seed: SEED,
    opts: OPTS,
    startAt: 10_000,
    runners: RUNNERS,
    states: RUNNERS.map(() => packRunner(newRunner())),
    held: RUNNERS.map(() => 0 as const),
    settled: [],
    ...over,
  };
}

/** A fake room for one other runner: its own Track, stepped live, and the frame parts for it. */
class Other {
  readonly track: Track;
  last = 0;
  constructor(
    readonly b: number[],
    drops: number[] = [],
  ) {
    this.track = new Track(course, newRunner(), drops);
  }
  runTo(tick: number): void {
    while (this.track.runner.tick < tick) this.track.live(at(this.b, this.track.runner.tick));
  }
  part(): FrameRunner {
    const now = this.track.runner.tick;
    const seg = this.track.segment(this.last, now);
    const fr = { s: packRunner(this.track.runner), from: this.last, b: seg.held, tg: seg.ev };
    this.last = now;
    return fr;
  }
}

function frame(k: number, r: FrameRunner[], p?: Settled[]): Frame {
  return { t: "f", run: 1, k, r, ...(p ? { p } : {}) };
}

describe("ClientRace", () => {
  test("your runner steps from a fake clock to the same states as a plain loop", () => {
    const race = new ClientRace(snapshot(), "me");
    const ref = reference(button, []);
    const events: RaceEvent[] = [];
    // A clock that moves in uneven steps, like animation frames and a timer.
    let now = 10_000;
    for (let i = 0; now < 10_000 + (TICKS * 1000) / TICK_HZ - 40; i++) {
      now += [16, 17, 33, 7, 250][i % 5];
      const target = Math.floor(clockAt(now, 10_000)) + 1;
      race.advance(
        Math.min(TICKS, target),
        (r) => at(button, r.tick),
        (e) => events.push(e),
      );
      const t = race.mine!.runner.tick;
      expect(hash(race.mine!.runner), `tick ${t}`).toBe(hash(ref[t]));
    }
    expect(events.some((e) => e.k === "step" && e.ev & E_JUMPED)).toBe(true);
  });

  test("catching up is capped per call, and goes on in the next", () => {
    const race = new ClientRace(snapshot(), "me");
    race.advance(5000, () => false);
    expect(race.mine!.runner.tick).toBe(900);
    race.advance(1200, () => false);
    expect(race.mine!.runner.tick).toBe(1200);
  });

  test("run messages cover every tick exactly once, and the room's replay matches", () => {
    const race = new ClientRace(snapshot(), "me");
    const room = new Track(course, newRunner(), []);
    const msgs: RunMsg[] = [];
    let tick = 0;
    for (let i = 0; tick < TICKS; i++) {
      tick = Math.min(TICKS, tick + 4 + (i % 4) * 3);
      race.advance(tick, (r) => at(button, r.tick));
      const msg = race.message();
      if (!msg) continue;
      // Every third message is lost: the next one covers it.
      if (i % 3 === 2) continue;
      race.sent(msg);
      msgs.push(msg);
      room.feed(msg.from, msg.held, msg.ev, msg.upTo);
      room.runTo(msg.upTo);
    }
    const last = race.message();
    if (last) {
      race.sent(last);
      msgs.push(last);
      room.feed(last.from, last.held, last.ev, last.upTo);
      room.runTo(last.upTo);
    }
    expect(msgs[0].from).toBe(0);
    for (let i = 1; i < msgs.length; i++) expect(msgs[i].from).toBe(msgs[i - 1].upTo);
    expect(msgs[msgs.length - 1].upTo).toBe(TICKS);
    expect(race.message()).toBeNull();
    expect(hash(room.runner)).toBe(hash(race.mine!.runner));
  });

  test("a frame that disagrees rewinds your runner and replays your inputs since", () => {
    const race = new ClientRace(snapshot(), "me");
    race.advance(800, (r) => at(button, r.tick));
    // The room missed one of your presses (it came late): its runner differs from tick ~300 on.
    const late = button.findIndex((v, t) => t > 300 && v === 1 && button[t - 1] === 0);
    const roomButton = [...button];
    for (let u = late; roomButton[u] === 1; u++) roomButton[u] = 0;
    const roomRef = reference(roomButton, [], 700);
    const ok = reference(button, [], 700);
    expect(hash(roomRef[700])).not.toBe(hash(ok[700]));

    // A frame that agrees changes nothing.
    race.frame(frame(600, [{ s: packRunner(ok[600]), from: 0, b: 0, tg: [] }]), 600);
    expect(race.mine!.runner.tick).toBe(800);

    const events: RaceEvent[] = [];
    race.frame(frame(700, [{ s: packRunner(roomRef[700]), from: 600, b: 0, tg: [] }]), 800, (e) => events.push(e));
    expect(events.map((e) => e.k)).toEqual(["corrected"]);
    // Expected: the room's state at 700, then your own button to 800.
    const expected = copyRunner(roomRef[700]);
    for (let t = 700; t < 800; t++) step(course, expected, at(button, t), []);
    expect(race.mine!.runner.tick).toBe(800);
    expect(hash(race.mine!.runner)).toBe(hash(expected));
  });

  test("a frame from past where this screen got takes the room's runner", () => {
    const race = new ClientRace(snapshot(), "me");
    race.advance(100, () => false);
    const room = reference([], [], 200);
    race.frame(frame(200, [{ s: packRunner(room[200]), from: 0, b: 0, tg: [] }]), 200);
    expect(race.mine!.runner.tick).toBe(200);
    expect(race.sentFrom).toBe(200);
    race.advance(260, () => false);
    expect(race.message()).toMatchObject({ from: 200, upTo: 260 });
  });

  test("ghosts fed from frames end up at the same states, and kept states match on every tick", () => {
    const race = new ClientRace(snapshot(), "me");
    const bob = new Other(theirs);
    const cpu = new Other(button);
    const bobRef = reference(theirs, []);
    for (let k = 6; k <= TICKS; k += 6) {
      // Bob's inputs reach the room a little behind the clock; the CPU is at it.
      bob.runTo(Math.max(0, k - 9 - (k % 4)));
      cpu.runTo(k);
      race.frame(frame(k, [{ s: packRunner(newRunner()), from: 0, b: 0, tg: [] }, bob.part(), cpu.part()]), k + 3);
      const g = race.ghosts.get("bob")!;
      expect(g.track.runner.tick).toBe(bob.track.runner.tick);
      expect(hash(g.track.runner)).toBe(hash(bob.track.runner));
      expect(hash(race.ghosts.get("cpu1")!.track.runner)).toBe(hash(cpu.track.runner));
    }
    const g = race.ghosts.get("bob")!;
    expect(g.resets).toBe(0);
    const into = newRunner();
    for (let t = bob.track.runner.tick - 200; t <= bob.track.runner.tick; t++)
      expect(hash(g.stateAt(t, into))).toBe(hash(bobRef[t]));
    // Its delay follows how late its data came, within bounds.
    expect(g.target).toBeGreaterThan(race.ghosts.get("cpu1")!.target);
  });

  test("a ghost whose replay is out of step is reset to the frame's state", () => {
    const race = new ClientRace(snapshot(), "me");
    const bob = new Other(theirs);
    bob.runTo(300);
    const fr = bob.part();
    fr.tg = []; // the button changes went missing
    race.frame(frame(300, [{ s: packRunner(newRunner()), from: 0, b: 0, tg: [] }, fr]), 300);
    const g = race.ghosts.get("bob")!;
    expect(g.resets).toBe(1);
    expect(hash(g.track.runner)).toBe(hash(bob.track.runner));
  });

  test("a settled pickup lands on everyone but its takers", () => {
    const race = new ClientRace(snapshot(), "me");
    const events: RaceEvent[] = [];
    const r0 = { s: packRunner(newRunner()), from: 0, b: 0 as const, tg: [] };
    race.frame(frame(6, [r0, r0, r0], [[0, ["bob"]]]), 6, (e) => events.push(e));
    expect(race.mine!.drops).toEqual([0]);
    expect(race.ghosts.get("bob")!.track.drops).toEqual([]);
    expect(race.ghosts.get("cpu1")!.track.drops).toEqual([0]);
    race.frame(frame(12, [r0, r0, r0], [[1, ["me", "cpu1"]]]), 12, (e) => events.push(e));
    expect(race.mine!.drops).toEqual([0]);
    expect(race.ghosts.get("bob")!.track.drops).toEqual([1]);
    expect(race.ghosts.get("cpu1")!.track.drops).toEqual([0]);
    // Nobody took the third: nothing drops.
    race.frame(frame(18, [r0, r0, r0], [[2, []]]), 18, (e) => events.push(e));
    expect(race.mine!.drops).toEqual([0]);
    // The same pickup again changes nothing.
    race.frame(frame(24, [r0, r0, r0], [[0, ["bob"]]]), 24, (e) => events.push(e));
    expect(events.map((e) => e.k)).toEqual(["drop", "took", "settled"]);
    expect(race.takersOf(1)).toEqual(["me", "cpu1"]);

    // The drop is on your course: run into it with a button that ignores it, and you crash.
    const drop = course.pickups[0].drop;
    expect(drop.at).toBe(course.pickups[0].slot);
    expect(drop.at - course.pickups[0].at).toBeGreaterThan(DROP_TICKS - 5);
    race.advance(drop.at + 30, () => false);
    expect(race.mine!.runner.lives).toBeLessThan(3);
  });

  test("a snapshot mid-round resumes on the clock", () => {
    const drops = [0];
    const ref = reference(button, drops);
    const states = [packRunner(ref[900]), packRunner(ref[900]), packRunner(ref[900])];
    const snap = snapshot({ states, held: [at(button, 900) ? 1 : 0, 0, 0], settled: [[0, ["bob"]]] });
    const race = new ClientRace(snap, "me");
    expect(race.mine!.drops).toEqual([0]);
    expect(race.sentFrom).toBe(900);
    race.advance(TICKS, (r) => at(button, r.tick));
    expect(hash(race.mine!.runner)).toBe(hash(ref[TICKS]));
    expect(race.message()).toMatchObject({ from: 900, upTo: TICKS });

    // The same run again (a reconnect) keeps your runner where it agrees, and resends from the snapshot's tick.
    race.sent(race.message()!);
    const again = new ClientRace(snapshot({ ...snap, states: [packRunner(ref[1250]), states[1], states[2]] }), "me", race);
    expect(again.mine).toBe(race.mine);
    expect(again.sentFrom).toBe(1250);
    // A new run starts afresh.
    const next = new ClientRace(snapshot({ run: 2 }), "me", again);
    expect(next.mine).not.toBe(race.mine);
    expect(next.mine!.runner.tick).toBe(0);
  });

  test("a spectator has no runner of its own, and sends nothing", () => {
    const race = new ClientRace(snapshot(), "watcher");
    expect(race.mine).toBeNull();
    expect(race.ghosts.size).toBe(3);
    race.advance(100, () => true);
    expect(race.message()).toBeNull();
  });
});

describe("sprites", () => {
  test("every obstacle in the registry has a drawing function, and nothing else does", () => {
    // Read from the source: sprites.ts draws on a canvas, which the tests' types don't have.
    const table = spritesSource.slice(spritesSource.indexOf("export const OBSTACLE_SPRITES"));
    const body = table.slice(0, table.indexOf("\n};\n"));
    const ids = [...body.matchAll(/^  (\w+): \(v, o\) =>/gm)].map((m) => m[1]);
    expect(ids.sort()).toEqual(OBSTACLES.map((d) => d.id).sort());
  });
});
