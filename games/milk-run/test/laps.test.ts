import { describe, expect, it } from "vitest";
import { COUNTDOWN_TICKS, FINISH_WINDOW_TICKS, RACE_CAP_TICKS, SETTLE_TICKS, secs } from "../src/shared/constants";
import {
  EV_BUMP,
  EV_END,
  EV_FINISH,
  EV_GO,
  EV_LAP,
  IN_BRAKE,
  ITEM_SPILL,
  TUNE,
  hitKart,
  isOver,
  newWorld,
  packInput,
  progress,
  raceTick,
  speedOf,
  standings,
  type World,
} from "../src/shared/sim";
import { CRATED, OVAL, follow, ofKind, place, run, started } from "./helpers";

const GAS = packInput(0, true, false, false);

/** Set a float up as if it had raced: `lap` lines crossed, its lap begun at `lapAt`. */
function onLap(w: World, slot: number, lap: number, lapAt = 0): void {
  const k = w.karts[slot]!;
  k.lap = lap;
  k.top = lap;
  k.lapAt = lapAt;
}

describe("the countdown", () => {
  it("holds everyone on the grid until go, with the race clock at 0", () => {
    const w = newWorld(OVAL, [0, 1], 3, 3);
    const x = w.karts[0]!.x;
    const ev = run(w, COUNTDOWN_TICKS - 1, [GAS, GAS]);
    expect(w.karts[0]!.x).toBe(x);
    expect(raceTick(w)).toBe(0);
    expect(ofKind(ev, EV_GO)).toHaveLength(0);
    expect(ofKind(run(w, 1, [GAS, GAS]), EV_GO)).toHaveLength(1);
    run(w, 30, [GAS, GAS]);
    expect(w.karts[0]!.x).not.toBe(x);
    expect(raceTick(w)).toBe(30);
  });

  it("starts on the grid at lap 0, behind the line", () => {
    const w = newWorld(OVAL, [0, 1, 2], 3, 3);
    for (const k of w.karts) {
      if (!k) continue;
      expect(k.lap).toBe(0);
      expect(k.along).toBeGreaterThan(OVAL.total - 500);
    }
  });
});

describe("laps", () => {
  it("counts a lap when the float crosses the line having gone all the way round, and times it", () => {
    const w = newWorld(OVAL, [0], 1, 3);
    const k = w.karts[0]!;
    const ev: number[][] = [];
    while (k.lap < 2 && w.tick < 20_000) ev.push(...run(w, 1, (ww) => [follow(ww, 0)]));
    expect(k.lap).toBe(2);
    expect(k.top).toBe(2);
    const laps = ofKind(ev, EV_LAP);
    // Crossing off the grid isn't a lap; the first full lap is.
    expect(laps).toHaveLength(1);
    expect(laps[0][1]).toBe(0);
    expect(laps[0][2]).toBe(2);
    const time = laps[0][3];
    // A lap of the oval at about top speed.
    expect(time / 60).toBeGreaterThan(OVAL.total / TUNE.topSpeed);
    expect(time / 60).toBeLessThan((OVAL.total / TUNE.topSpeed) * 1.1);
    expect(k.best).toBe(time);
    expect(k.lapAt).toBe(raceTick(w));
  });

  it("gives nothing for backing over the line and driving over it again", () => {
    const w = started([0], OVAL, 1, 5);
    const k = place(w, 0, OVAL.total - 40, 0, 0);
    onLap(w, 0, 1, 0);
    run(w, 600); // let the clock run: lap 1 began at 0
    place(w, 0, OVAL.total - 40, 0, 300);
    const first = run(w, 30, [GAS]);
    expect(k.lap).toBe(2);
    expect(ofKind(first, EV_LAP)).toHaveLength(1);
    const best = k.best;
    const before = progress(k, OVAL);

    // Back over the line: a lap off, and progress goes back continuously.
    let ev = run(w, 240, [IN_BRAKE]);
    expect(k.lap).toBe(1);
    expect(progress(k, OVAL)).toBeLessThan(before);
    expect(progress(k, OVAL)).toBeGreaterThan(before - 1000);
    // Forwards over it again: the lap back, but no lap counted or timed.
    ev = run(w, 240, [GAS]);
    expect(k.lap).toBe(2);
    expect(k.top).toBe(2);
    expect(ofKind(ev, EV_LAP)).toHaveLength(0);
    expect(k.best).toBe(best);
  });

  it("backing over the line off the grid and back is no lap either", () => {
    const w = started([0], OVAL, 1, 3);
    const k = place(w, 0, 30, 0, 0);
    onLap(w, 0, 1, 0);
    run(w, 90, [IN_BRAKE]);
    expect(k.lap).toBe(0);
    const ev = run(w, 120, [GAS]);
    expect(k.lap).toBe(1);
    expect(ofKind(ev, EV_LAP)).toHaveLength(0);
    expect(k.best).toBe(0);
  });

  it("places floats by laps, then how far round", () => {
    const w = started([0, 1, 2], OVAL);
    place(w, 0, 1000);
    place(w, 1, 3000);
    place(w, 2, 500);
    onLap(w, 0, 2);
    onLap(w, 1, 1);
    onLap(w, 2, 2);
    expect(standings(w)).toEqual([0, 2, 1]);
  });
});

describe("finishing", () => {
  it("finishes the float that completes the laps, opens the 30 s window, and ends the race then", () => {
    const w = started([0, 1], OVAL, 1, 2);
    const a = place(w, 0, OVAL.total - 40, 0, 0);
    place(w, 1, 5000);
    onLap(w, 0, 2, 0);
    onLap(w, 1, 1, 0);
    run(w, 600);
    place(w, 0, OVAL.total - 40, 0, 400);
    const ev: number[][] = [];
    while (!a.fin && w.tick < 2000) ev.push(...run(w, 1, [GAS]));
    expect(ofKind(ev, EV_FINISH)).toEqual([[EV_FINISH, 0, 1, a.fin]]);
    expect(a.fin).toBe(raceTick(w));
    expect(a.lap).toBe(3);
    expect(ofKind(ev, EV_LAP)).toHaveLength(1);
    expect(w.end).toBe(w.tick + FINISH_WINDOW_TICKS);

    const rest = run(w, FINISH_WINDOW_TICKS + 10);
    expect(isOver(w)).toBe(true);
    expect(ofKind(rest, EV_END)).toHaveLength(1);
    expect(w.karts[1]!.fin).toBe(0);
    expect(w.finished).toBe(1);
  });

  it("ends the race a second after the last float finishes", () => {
    const w = started([0, 1], OVAL, 1, 1);
    place(w, 0, OVAL.total - 30, -50, 400);
    place(w, 1, OVAL.total - 200, 50, 400);
    onLap(w, 0, 1);
    onLap(w, 1, 1);
    let ev: number[][] = [];
    while (w.finished < 2 && w.tick < 1000) ev = run(w, 1, [GAS, GAS]);
    expect(ofKind(ev, EV_FINISH)[0][2]).toBe(2);
    expect(w.end).toBe(w.tick + SETTLE_TICKS);
    expect(standings(w)).toEqual([0, 1]);
  });

  it("ends at 6 minutes of race time whatever happens", () => {
    const w = newWorld(OVAL, [0], 1, 3);
    const ev = run(w, COUNTDOWN_TICKS + RACE_CAP_TICKS + 100);
    expect(isOver(w)).toBe(true);
    expect(raceTick(w)).toBe(RACE_CAP_TICKS);
    expect(ofKind(ev, EV_END)).toHaveLength(1);
    // A recovered race counts the time it carried over.
    const later = newWorld(OVAL, [0], 1, 3, secs(100));
    run(later, COUNTDOWN_TICKS + RACE_CAP_TICKS);
    expect(raceTick(later)).toBe(RACE_CAP_TICKS);
  });

  it("makes a finished float a ghost that rolls to a stop: not solid, takes nothing, can't be hit", () => {
    const w = started([0, 1], CRATED, 1, 1);
    const a = place(w, 0, CRATED.total - 30, 0, 500);
    onLap(w, 0, 1);
    run(w, 10, [GAS]);
    expect(a.fin).toBeGreaterThan(0);
    // Gas held, but it ignores it and stops.
    run(w, 240, [GAS]);
    expect(speedOf(a)).toBe(0);
    // Not solid: another float right on top of it doesn't bump.
    const b = place(w, 1, a.along, a.d + 10, 0);
    expect(ofKind(run(w, 1), EV_BUMP)).toHaveLength(0);
    expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThan(2 * TUNE.radius);
    // Can't be hit.
    expect(hitKart(w, a, 1, ITEM_SPILL)).toBe(false);
    expect(a.spun).toBe(0);
    // Takes no crate.
    const c = CRATED.crates[0];
    place(w, 0, c.along, c.d);
    run(w, 2);
    expect(a.item).toBe(0);
  });
});
