// The rules of one round, headless: replaying people from their inputs, running late ones on,
// settling pickups, deciding the end and every tie-break, and playing a CPU-only remainder out.
// Hand-made courses and scripted buttons throughout; nothing assumes what a CPU does.
import { describe, expect, test } from "vitest";
import { LIVES, MAX_LAG_TICKS, REACT_TICKS, TICK_HZ } from "../src/shared/constants";
import { courseOf, makeCourse, type Course } from "../src/shared/course";
import { dropsFor, type Frame } from "../src/shared/protocol";
import { Race, runCpuRound, type Entrant } from "../src/shared/race";
import { E_CRASHED, E_PICKUP, hash, newRunner, unpackRunner } from "../src/shared/runner";
import { solve } from "../src/shared/solver";
import { Track } from "../src/shared/track";
import { planButton, press, runWith, scriptMsg } from "./helpers";

const humans = (...ids: string[]): Entrant[] => ids.map((id) => ({ id, cpu: null }));
const raceOn = (course: Course, entrants: Entrant[]) => new Race({ seed: 0, opts: course.opts, course, entrants });
const never = () => false;

/** Teeth at 300, 700, 1100 and 1500: a runner that never jumps goes out at the third. */
const teeth4 = courseOf(
  [300, 700, 1100, 1500].map((at) => ({ kind: "teeth", at, p: { n: 2, h: 10 } })),
  { ticks: 2000 },
);
const clean4 = planButton(solve(teeth4, []).plan!.held);

/** One pickup at 300, dropping teeth at 510. */
const pk1 = courseOf([], { ticks: 1200, pickups: [{ at: 300, drop: { kind: "teeth", p: { n: 2, h: 10 } } }] });
const pickup = pk1.pickups[0];
/** Long jumps from these ticks touch the pickup, on these ticks. */
const grabs: { press: number; touch: number }[] = [];
for (let t = 240; t < 300; t++) {
  const s = runWith(pk1, press(t, 40), 400).find((x) => x.ev & E_PICKUP);
  if (s) grabs.push({ press: t, touch: s.tick });
}

/** Feeds a whole scripted run at once. */
function feedAll(race: Race, id: string, button: (t: number) => boolean | number, upTo = race.course.ticks + 1) {
  expect(race.submit(id, scriptMsg(button, 0, upTo))).toBe(true);
}

describe("replaying people", () => {
  test("a person's runner is replayed from run messages as their own screen ran it", () => {
    const course = makeCourse(4242, { pickups: false });
    const plan = solve(course, []).plan!.held;
    // Every fifth jump left out: it crashes now and then.
    const button = (() => {
      const out = Array.from(plan);
      let n = 0;
      for (let t = 1; t < out.length; t++) if (out[t] && !out[t - 1] && ++n % 5 === 2) for (let u = t; out[u]; u++) out[u] = 0;
      return planButton(out);
    })();
    const mine = new Track(course, newRunner(), []);
    const race = new Race({ seed: 4242, opts: { pickups: false }, course, entrants: humans("a") });
    let from = 0;
    let crashes = 0;
    for (let clock = 6; clock <= 2400; clock += 6) {
      while (mine.runner.tick < clock) if (mine.live(button(mine.runner.tick)) & E_CRASHED) crashes++;
      if (clock % 12 === 0) {
        race.submit("a", { ...mine.segment(from, clock), from, upTo: clock });
        from = clock;
      }
      race.advance(clock);
      const r = race.runner("a")!.track.runner;
      expect(r.tick).toBeLessThanOrEqual(clock);
      expect(hash(r), `tick ${r.tick}`).toBe(hash(mine.stateAt(r.tick) ?? runTo(mine, r.tick)));
    }
    expect(crashes).toBeGreaterThan(0);
  });

  test("one more than a second behind is run on with the button let go, and corrected by later inputs", () => {
    const race = raceOn(teeth4, humans("a", "b"));
    feedAll(race, "b", clean4);
    race.advance(250);
    // Nothing from a: run on to MAX_LAG_TICKS behind, button up.
    expect(race.runner("a")!.track.runner.tick).toBe(250 - MAX_LAG_TICKS);
    expect(race.runner("a")!.lagging).toBe(true);
    // Its inputs turn up: the ticks already run stay as they were; the rest are taken.
    feedAll(race, "a", clean4, 600);
    race.advance(600);
    const a = race.runner("a")!;
    expect(a.lagging).toBe(false);
    expect(a.track.runner.tick).toBe(600);
    // It ran clean (the teeth at 300 are after where it was run on to), as b did.
    expect(a.crashes).toEqual([]);
    expect(hash(a.track.runner)).toBe(hash(race.runner("b")!.track.runner));
  });

  test("inputs for ticks already run are ignored", () => {
    const race = raceOn(teeth4, humans("a", "b"));
    feedAll(race, "b", clean4);
    race.submit("a", scriptMsg(never, 0, 330));
    race.advance(330);
    const crashed = race.runner("a")!.crashes.length;
    expect(crashed).toBe(1);
    // A different story for the ticks already run changes nothing.
    race.submit("a", scriptMsg(clean4, 0, 400));
    race.advance(400);
    expect(race.runner("a")!.crashes.length).toBe(crashed);
    expect(race.runner("a")!.track.runner.lives).toBe(LIVES - 1);
  });

  test("bad run messages are refused", () => {
    const race = raceOn(teeth4, [...humans("a"), { id: "c", cpu: "hard" }]);
    expect(race.submit("a", { from: 0, held: 0, ev: [5, 3], upTo: 10 })).toBe(false);
    expect(race.submit("a", { from: 0, held: 2 as 0, ev: [], upTo: 10 })).toBe(false);
    expect(race.submit("a", { from: 10, held: 0, ev: [], upTo: 10 })).toBe(false);
    expect(race.submit("a", { from: 0, held: 0, ev: [10], upTo: 10 })).toBe(false);
    expect(race.submit("c", { from: 0, held: 0, ev: [], upTo: 10 })).toBe(false);
    expect(race.submit("zz", { from: 0, held: 0, ev: [], upTo: 10 })).toBe(false);
    expect(race.submit("a", { from: 0, held: 1, ev: [4], upTo: 10 })).toBe(true);
  });
});

/** Runs a copy of a track's record to a tick (for a state no longer kept). */
function runTo(t: Track, tick: number) {
  const copy = new Track(t.course, newRunner(), []);
  const rec = t.record();
  copy.feed(rec.start, rec.base, rec.toggles, tick);
  copy.runTo(tick);
  return copy.runner;
}

describe("pickups", () => {
  test("the course has long jumps that touch it on different ticks", () => {
    expect(new Set(grabs.map((g) => g.touch)).size).toBeGreaterThan(1);
  });

  test("the earliest touch takes it, and its drop lands only on the others", () => {
    const early = grabs[0];
    const late = grabs.find((g) => g.touch > early.touch)!;
    const race = raceOn(pk1, humans("a", "b", "c"));
    feedAll(race, "a", press(late.press, 40));
    feedAll(race, "b", press(early.press, 40));
    feedAll(race, "c", never);
    race.advance(1000);
    expect(race.settled).toEqual([[0, ["b"]]]);
    expect(race.runner("a")!.track.drops).toEqual([0]);
    expect(race.runner("b")!.track.drops).toEqual([]);
    expect(race.runner("c")!.track.drops).toEqual([0]);
    // a and c run into the teeth it dropped; b doesn't.
    const near = (id: string) => race.runner(id)!.crashes.filter((t) => Math.abs(t - pickup.slot) < 15).length;
    expect([near("a"), near("b"), near("c")]).toEqual([1, 0, 1]);
  });

  test("among touches on the same tick, whoever left the ground first takes it", () => {
    const pair = grabs.flatMap((g) => grabs.filter((h) => h.touch === g.touch && h.press > g.press).map((h) => [g, h]))[0];
    expect(pair).toBeDefined();
    const [early, late] = pair;
    const race = raceOn(pk1, humans("a", "b", "c"));
    feedAll(race, "a", press(late.press, 40));
    feedAll(race, "b", press(early.press, 40));
    feedAll(race, "c", never);
    race.advance(1000);
    const [a, b] = [race.runner("a")!, race.runner("b")!];
    expect(a.touched[0]).toBe(b.touched[0]);
    // Left the ground on the tick after the press (the state's tick after the jump's step).
    expect([b.touchLeft[0], a.touchLeft[0]]).toEqual([early.press + 1, late.press + 1]);
    expect(race.settled).toEqual([[0, ["b"]]]);
    expect(race.runner("a")!.track.drops).toEqual([0]);
    expect(race.runner("b")!.track.drops).toEqual([]);
  });

  test("on a real course, two runners who jump at different ticks into the same pickup don't share it", () => {
    const course = makeCourse(4242, { pickups: true });
    const p = course.pickups[0];
    const plan = solve(course, []).plan!.held;
    const cut = p.at - 45;
    // The clean run up to just before the pickup, then a long jump from `at`.
    const jumpAt = (at: number) => (t: number) => (t < cut ? plan[t] === 1 : t >= at && t < at + 40);
    const touchOf = (at: number) => runWith(course, jumpAt(at), p.until + 2).find((s) => s.ev & E_PICKUP)?.tick ?? -1;
    let pair: [number, number] | null = null;
    for (let x = cut; x < p.at && !pair; x++) {
      const tx = touchOf(x);
      for (let y = x + 1; y < p.at && tx >= 0 && !pair; y++) if (touchOf(y) === tx) pair = [x, y];
    }
    expect(pair).not.toBeNull();
    const [early, late] = pair!;
    const race = new Race({ seed: 4242, opts: { pickups: true }, course, entrants: humans("a", "b") });
    feedAll(race, "a", jumpAt(late), p.until + 200);
    feedAll(race, "b", jumpAt(early), p.until + 200);
    race.advance(p.until + 100);
    expect(race.runner("a")!.touched[0]).toBe(race.runner("b")!.touched[0]);
    expect(race.settled[0]).toEqual([0, ["b"]]);
  });

  test("two touches on the same tick, from jumps on the same tick, share it", () => {
    const g = grabs[0];
    const race = raceOn(pk1, humans("a", "b", "c"));
    feedAll(race, "a", press(g.press, 40));
    feedAll(race, "b", press(g.press, 40));
    feedAll(race, "c", never);
    race.advance(1000);
    expect(race.settled).toEqual([[0, ["a", "b"]]]);
    expect(race.runner("c")!.track.drops).toEqual([0]);
    expect(race.runner("a")!.track.drops).toEqual([]);
  });

  test("nobody touching it settles it with nobody, and drops nothing", () => {
    const race = raceOn(pk1, humans("a", "b"));
    feedAll(race, "a", never);
    feedAll(race, "b", never);
    race.advance(1000);
    expect(race.settled).toEqual([[0, []]]);
    expect(race.runner("a")!.crashes).toEqual([]);
  });

  test("it's settled only once the frontier is past it, and always well before anyone nears the slot", () => {
    const g = grabs[0];
    const race = raceOn(pk1, humans("a", "b"));
    feedAll(race, "a", press(g.press, 40));
    // b's inputs come in late: always a little under a second behind the clock.
    let settledAt = -1;
    for (let clock = 6; clock <= 1000; clock += 6) {
      const upTo = Math.max(1, clock - MAX_LAG_TICKS + 2);
      race.submit("b", scriptMsg(never, 0, upTo));
      race.advance(clock);
      if (race.settled.length > 0 && settledAt < 0) {
        settledAt = clock;
        expect(race.frontier).toBeGreaterThanOrEqual(pickup.until);
        const furthest = Math.max(...race.runners.map((r) => r.track.runner.tick));
        // Nobody is within a second of where the drop could first change a step.
        expect(furthest).toBeLessThanOrEqual(pickup.drop.t0 - REACT_TICKS - TICK_HZ);
      }
      if (settledAt < 0) expect(race.frontier).toBeLessThan(pickup.until);
    }
    expect(settledAt).toBeGreaterThan(pickup.until);
    expect(race.settled).toEqual([[0, ["a"]]]);
  });

  test("a big step of the clock still settles it before anyone reaches its drop", () => {
    const g = grabs[0];
    const race = raceOn(pk1, humans("a", "b"));
    feedAll(race, "a", press(g.press, 40));
    feedAll(race, "b", never);
    race.advance(1100);
    expect(race.settled).toEqual([[0, ["a"]]]);
    expect(race.runner("b")!.crashes.some((t) => Math.abs(t - pickup.slot) < 15)).toBe(true);
  });

  test("frames: each runner's button since the last frame takes the last state to this one, across crashes and drops", () => {
    const course = makeCourse(77, { pickups: true });
    const race = new Race({
      seed: 77,
      opts: { pickups: true },
      course,
      entrants: [
        { id: "e", cpu: "easy" },
        { id: "n", cpu: "normal" },
        { id: "h", cpu: "hard" },
      ],
    });
    const last = new Map<string, number[]>();
    for (const [i, id] of race.runners.map((r) => r.id).entries()) last.set(id, race.snapshot(1, 0).states[i]);
    const settled: [number, string[]][] = [];
    let frames = 0;
    for (let clock = 6; !race.result && clock < 5000; clock += 6) {
      race.advance(clock);
      const f: Frame = race.frame(1);
      frames++;
      if (f.p) settled.push(...f.p);
      f.r.forEach((fr, i) => {
        const id = race.runners[i].id;
        const prev = unpackRunner(last.get(id)!);
        expect(fr.from).toBe(prev.tick);
        const t = new Track(course, prev, dropsFor(id, settled), { held: fr.b });
        t.feed(fr.from, fr.b, fr.tg, fr.s[0]);
        t.runTo(fr.s[0]);
        expect(hash(t.runner), `${id} at ${fr.s[0]}`).toBe(hash(unpackRunner(fr.s)));
        last.set(id, fr.s);
      });
    }
    expect(race.result).not.toBeNull();
    expect(frames).toBeGreaterThan(100);
    expect(settled.length).toBe(course.pickups.filter((p) => p.until <= race.result!.endTick).length);
  });
});

describe("the end of a round", () => {
  test("the last runner left wins; the end is the tick the others went out on", () => {
    const race = raceOn(teeth4, humans("a", "b"));
    feedAll(race, "a", clean4);
    feedAll(race, "b", never);
    race.advance(2000);
    const out = race.runner("b")!.track.runner.outAt;
    expect(out).toBeGreaterThan(1000);
    expect(race.result).toEqual({ endTick: out, winners: ["a"], lasted: { a: out, b: out }, lives: { a: LIVES, b: 0 } });
  });

  test("it's decided at the frontier: a lagging runner who might still go out holds it", () => {
    const race = raceOn(teeth4, humans("a", "b", "c"));
    feedAll(race, "a", clean4);
    feedAll(race, "b", never);
    // c's inputs reach only to 1000: it's run on, a second behind the clock.
    race.submit("c", scriptMsg(clean4, 0, 1000));
    race.advance(1140);
    expect(race.runner("b")!.track.runner.phase).toBe("out");
    expect(race.result).toBeNull();
    // c is run on with the button up: down at the teeth at 1100, not out.
    race.advance(1400);
    expect(race.result).toBeNull();
    expect(race.runner("c")!.track.runner.lives).toBe(LIVES - 1);
    feedAll(race, "c", never);
    race.advance(2000);
    // c is down at the teeth at 1500 too, and finishes on its last life: a has more.
    const bOut = race.runner("b")!.track.runner.outAt;
    expect(race.result).toEqual({
      endTick: 2000,
      winners: ["a"],
      lasted: { a: 2000, b: bOut, c: 2000 },
      lives: { a: 3, b: 0, c: 1 },
    });
  });

  test("several at the finish: the most lives wins", () => {
    const one = courseOf([{ kind: "teeth", at: 300, p: { n: 2, h: 10 } }], { ticks: 900 });
    const race = raceOn(one, humans("a", "b"));
    feedAll(race, "a", planButton(solve(one, []).plan!.held));
    feedAll(race, "b", never);
    race.advance(900);
    expect(race.result).toEqual({ endTick: 900, winners: ["a"], lasted: { a: 900, b: 900 }, lives: { a: 3, b: 2 } });
  });

  test("equal lives at the finish share it: a dead heat", () => {
    const race = raceOn(teeth4, humans("a", "b", "c"));
    feedAll(race, "a", clean4);
    feedAll(race, "b", clean4);
    feedAll(race, "c", never);
    race.advance(2000);
    expect(race.result!.endTick).toBe(2000);
    expect(race.result!.winners).toEqual(["a", "b"]);
  });

  test("the last ones going out on the same tick share it", () => {
    const race = raceOn(teeth4, humans("a", "b"));
    feedAll(race, "a", never);
    feedAll(race, "b", never);
    race.advance(2000);
    const out = race.runner("a")!.track.runner.outAt;
    expect(race.result).toEqual({ endTick: out, winners: ["a", "b"], lasted: { a: out, b: out }, lives: { a: 0, b: 0 } });
  });

  test("a lone runner who goes out wins nothing; one who finishes wins", () => {
    const out = raceOn(teeth4, humans("a"));
    feedAll(out, "a", never);
    out.advance(2000);
    expect(out.result!.winners).toEqual([]);
    expect(out.result!.endTick).toBe(out.runner("a")!.track.runner.outAt);
    const done = raceOn(teeth4, humans("a"));
    feedAll(done, "a", clean4);
    done.advance(2000);
    expect(done.result).toMatchObject({ endTick: 2000, winners: ["a"], lasted: { a: 2000 } });
  });

  test("a runner who leaves is out from where it was; the one left wins", () => {
    const race = raceOn(teeth4, humans("a", "b"));
    feedAll(race, "a", clean4);
    feedAll(race, "b", clean4);
    race.advance(500);
    expect(race.result).toBeNull();
    race.remove("b");
    race.advance(506);
    expect(race.result).toEqual({ endTick: 500, winners: ["a"], lasted: { a: 500 }, lives: { a: 3 } });
  });

  test("the frame that ends it says so, once", () => {
    const race = raceOn(teeth4, humans("a", "b"));
    feedAll(race, "a", clean4);
    feedAll(race, "b", never);
    race.advance(600);
    expect(race.frame(1).end).toBeUndefined();
    race.advance(2000);
    expect(race.frame(1).end).toBe(1);
    expect(race.frame(1).end).toBeUndefined();
  });
});

describe("CPUs", () => {
  test("when only CPUs are left, the rest is played out at once (or spread over passes)", () => {
    const course = makeCourse(31, { pickups: true });
    const entrants: Entrant[] = [
      { id: "a", cpu: null },
      { id: "e", cpu: "easy" },
      { id: "h", cpu: "hard" },
    ];
    const all = new Race({ seed: 31, opts: { pickups: true }, course, entrants });
    // a never jumps, so goes out early.
    feedAll(all, "a", never);
    let clock = 0;
    while (all.runner("a")!.track.runner.phase !== "out") all.advance((clock += 60));
    // The pass a goes out on may have decided the round already (both CPUs out first); if not,
    // the next pass plays the rest out, well past the clock.
    all.advance(clock + 6);
    expect(all.result).not.toBeNull();
    expect(all.result!.endTick).toBeGreaterThanOrEqual(all.runner("a")!.track.runner.outAt);

    const spread = new Race({ seed: 31, opts: { pickups: true }, course, entrants });
    feedAll(spread, "a", never);
    clock = 0;
    while (spread.runner("a")!.track.runner.phase !== "out") spread.advance((clock += 60));
    let passes = 0;
    while (!spread.result && passes < 100) {
      const before = spread.frontier;
      spread.advance((clock += 6), { maxTicks: 300 });
      passes++;
      if (!spread.result) expect(spread.frontier - before).toBeLessThanOrEqual(300 + 60);
    }
    expect(spread.result).toEqual(all.result);
  });

  test("an all-CPU race goes by its clock, and a whole one plays the same every time", () => {
    const race = new Race({
      seed: 5,
      opts: { pickups: true },
      entrants: [
        { id: "x", cpu: "hard" },
        { id: "y", cpu: "easy" },
      ],
    });
    race.advance(300);
    expect(race.runners.map((r) => r.track.runner.tick)).toEqual([300, 300]);
    const one = runCpuRound(5, ["easy", "normal", "hard"]);
    const two = runCpuRound(5, ["easy", "normal", "hard"]);
    expect(one.result).toEqual(two.result);
    expect(one.result.winners.length).toBeGreaterThan(0);
    expect(Object.keys(one.result.lasted)).toEqual(["cpu0", "cpu1", "cpu2"]);
  });
});
