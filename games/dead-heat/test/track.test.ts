import { describe, expect, test } from "vitest";
import { makeCourse } from "../src/shared/course";
import { E_CRASHED, copyRunner, hash, newRunner, packRunner, step, unpackRunner, type RunnerState } from "../src/shared/runner";
import { solve } from "../src/shared/solver";
import { Track } from "../src/shared/track";

const course = makeCourse(4242, { pickups: true });
const drops = [0, 1];
const TICKS = 1500;

/**
 * A scripted button: the solver's run with every sixth jump left out, so it crashes now and then
 * (twice, as it happens) but lasts past the drops.
 */
const button: number[] = (() => {
  const out = Array.from(solve(course, drops).plan!.held);
  let n = 0;
  for (let t = 1; t < out.length; t++) if (out[t] && !out[t - 1] && ++n % 6 === 3) for (let u = t; out[u]; u++) out[u] = 0;
  return out;
})();

/** The reference: a plain loop, every tick's state (the state at the start of tick t is ref[t]). */
const ref: RunnerState[] = (() => {
  const r = newRunner();
  const out = [copyRunner(r)];
  let crashes = 0;
  for (let t = 0; t < TICKS; t++) {
    if (step(course, r, button[t], drops) & E_CRASHED) crashes++;
    out.push(copyRunner(r));
  }
  if (crashes < 2 || r.phase !== "run" || course.pickups[1].slot > TICKS)
    throw new Error("the script should crash and run on past the drops");
  return out;
})();

describe("Track", () => {
  test("live stepping matches the plain loop on every tick, crashes and drops and all", () => {
    const live = new Track(course, newRunner(), [...drops], { keep: 300 });
    for (let t = 0; t < TICKS; t++) {
      live.live(button[t]);
      expect(hash(live.runner), `tick ${t + 1}`).toBe(hash(ref[t + 1]));
    }
    expect(live.known).toBe(TICKS);
    expect(hash(live.stateAt(TICKS - 10)!)).toBe(hash(ref[TICKS - 10]));
    expect(live.stateAt(TICKS - 400)).toBeUndefined();
  });

  test("the room's replay from run messages gives the same hash on every tick", () => {
    const live = new Track(course, newRunner(), [...drops]);
    const room = new Track(course, newRunner(), [...drops]);
    let from = 0;
    const msgs: { from: number; held: 0 | 1; ev: number[]; upTo: number }[] = [];
    for (let t = 0; t < TICKS; t++) {
      live.live(button[t]);
      if (live.runner.tick % 6 === 0) {
        const seg = live.segment(from, live.runner.tick);
        msgs.push({ from, held: seg.held, ev: seg.ev, upTo: live.runner.tick });
        from = live.runner.tick;
      }
    }
    // Delivered in uneven batches, the room stepping to the clock (ahead of the inputs) in between.
    let i = 0;
    for (let clock = 0; clock <= TICKS; clock += 10) {
      while (i < msgs.length && msgs[i].upTo <= clock - 3) {
        const m = msgs[i++];
        room.feed(m.from, m.held, m.ev, m.upTo);
        room.feed(m.from, m.held, m.ev, m.upTo); // a repeat changes nothing
      }
      room.runTo(clock, (_, r) => expect(hash(r), `tick ${r.tick}`).toBe(hash(ref[r.tick])));
      expect(room.runner.tick).toBeLessThanOrEqual(clock);
    }
    // The room's record is the live one.
    expect(room.segment(0, room.known)).toEqual(live.segment(0, room.known));
  });

  test("other runners replayed from frames give the room's states", () => {
    const room = new Track(course, newRunner(), [...drops]);
    for (let t = 0; t < TICKS; t++) room.feed(t, button[t], [], t + 1);
    const ghost = new Track(course, newRunner(), [...drops]);
    let prev = 0;
    for (let k = 6; k <= TICKS; k += 6) {
      room.runTo(k);
      const seg = room.segment(prev, k);
      const frame = { s: packRunner(room.runner), from: prev, b: seg.held, tg: seg.ev };
      prev = k;
      ghost.feed(frame.from, frame.b, frame.tg, frame.s[0]);
      // Drawn a little behind, then caught up.
      ghost.runTo(k - 3);
      ghost.runTo(k);
      expect(packRunner(ghost.runner)).toEqual(frame.s);
    }
  });

  test("a ghost peeked past its frames doesn't change, and resets to a frame's state", () => {
    const ghost = new Track(course, newRunner(), [...drops]);
    ghost.feed(
      0,
      button[0],
      button.slice(1, 300).flatMap((b, i) => (b !== button[i] ? [i + 1] : [])),
      300,
    );
    ghost.runTo(300);
    const before = hash(ghost.runner);
    const ahead = ghost.peek(330);
    expect(ahead.tick).toBe(330);
    expect(hash(ghost.runner)).toBe(before);
    // Peeking runs on with the button as it was at the last known tick.
    const by = copyRunner(ghost.runner);
    for (let t = 300; t < 330; t++) step(course, by, button[299], drops);
    expect(hash(ahead)).toBe(hash(by));
    ghost.reset(ref[600]);
    expect(hash(ghost.runner)).toBe(hash(ref[600]));
    expect(ghost.known).toBe(600);
  });

  test("rewinding to an earlier state and replaying gives the same result", () => {
    const live = new Track(course, newRunner(), [...drops], { keep: 400 });
    for (let t = 0; t < 900; t++) live.live(button[t]);
    live.rewind(ref[700]);
    expect(live.runner.tick).toBe(900);
    expect(hash(live.runner)).toBe(hash(ref[900]));
    expect(hash(live.stateAt(800)!)).toBe(hash(ref[800]));
    for (let t = 900; t < TICKS; t++) live.live(button[t]);
    expect(hash(live.runner)).toBe(hash(ref[TICKS]));
  });

  test("a lagging runner the room let go of: the screen takes the room's state and both agree after", () => {
    const live = new Track(course, newRunner(), [...drops], { keep: 400 });
    const room = new Track(course, newRunner(), [...drops]);
    for (let t = 0; t < 900; t++) live.live(button[t]);
    let seg = live.segment(0, 600);
    room.feed(0, seg.held, seg.ev, 600);
    room.runTo(600);
    // Nothing more arrives in time: the room runs it on with the button let go.
    room.letGo(660);
    expect(room.runner.tick).toBe(660);
    expect(room.segment(600, 660)).toEqual({ held: 0, ev: [] });
    // Then the late inputs come; the room takes them only from 660 on.
    seg = live.segment(600, 900);
    room.feed(600, seg.held, seg.ev, 900);
    room.runTo(900);
    // The screen sees its state at 660 differs (unless the button happened to be up), takes it, and replays.
    live.rewind(copyRunner(room.stateAt(660) ?? replayTo(room, 660)));
    expect(hash(live.runner)).toBe(hash(room.runner));
  });

  test("a gap in the inputs keeps the button as it was", () => {
    const room = new Track(course, newRunner(), []);
    room.feed(0, 1, [20], 50); // down, up at 20, known to 50
    room.feed(80, 1, [], 100); // 50..79 lost: up as it was; down from 80
    expect(room.buttonAt(10)).toBe(1);
    expect(room.buttonAt(60)).toBe(0);
    expect(room.buttonAt(85)).toBe(1);
    expect(room.segment(0, 100)).toEqual({ held: 1, ev: [20, 80] });
  });

  test("a runner packs and unpacks exactly", () => {
    for (const r of [ref[0], ref[400], ref[TICKS]]) {
      const w = JSON.parse(JSON.stringify(packRunner(r)));
      expect(w.every(Number.isInteger)).toBe(true);
      expect(unpackRunner(w)).toEqual(r);
    }
  });
});

/** The room's state at a tick, by replaying its record from the start. */
function replayTo(room: Track, tick: number): RunnerState {
  const { toggles, base } = room.record();
  const r = newRunner();
  let b = base;
  let i = 0;
  while (r.tick < tick) {
    while (i < toggles.length && toggles[i] <= r.tick) {
      b ^= 1;
      i++;
    }
    step(course, r, b, drops);
  }
  return r;
}
