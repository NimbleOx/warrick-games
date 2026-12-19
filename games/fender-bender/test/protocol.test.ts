import { describe, expect, it } from "vitest";
import { drive, newPilot } from "../src/shared/ai";
import { ARENAS, arenaById } from "../src/shared/arenas";
import {
  DEFAULT_SETTINGS,
  KART_FIELDS,
  SETTING_CHOICES,
  frameOf,
  kartFromNumbers,
  kartToNumbers,
  newView,
  readFrame,
  type Frame,
} from "../src/shared/protocol";
import { ITEM_ROCKET, newWorld, packInput, removeKart, stepKart, stepWorld, type Kart } from "../src/shared/sim";
import { TOP_DECK, place, started } from "./helpers";

/** A busy round: CPU stubs for a while, then a rocket and a Banger in flight. */
function busyWorld() {
  const w = newWorld(TOP_DECK, [0, 1, 2, 3, 5], 11, 60 * 60);
  const pilots = w.karts.map((k, i) => (k ? newPilot("hard", 77 + i) : null));
  for (let t = 0; t < 900; t++) {
    stepWorld(
      w,
      pilots.map((p, i) => (p ? drive(p, w, i) : 0)),
    );
  }
  w.rockets.push({ id: 900, owner: 1, x: 333.33333, y: 444.44444, a: 0.123456789, life: 50 });
  w.mines.push({ id: 901, owner: 2, x: 555.55555, y: 666.66666, arm: 10, life: 500 });
  w.events.push([99, 1, 2]);
  return w;
}

describe("settings", () => {
  it("offer the round lengths, fills, levels and arenas, with defaults among them", () => {
    expect(SETTING_CHOICES.roundSeconds).toEqual([120, 180, 300]);
    expect(SETTING_CHOICES.fill).toEqual([0, 4, 6, 8]);
    expect(SETTING_CHOICES.cpuLevel).toEqual(["easy", "normal", "hard"]);
    expect(SETTING_CHOICES.arena).toEqual(ARENAS.map((a) => a.id));
    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
      expect(SETTING_CHOICES[key as keyof typeof SETTING_CHOICES] as unknown[]).toContain(value);
    }
    expect(arenaById("nowhere")).toBe(ARENAS[0]);
  });
});

describe("the frame", () => {
  it("packs a kart as numbers and back, rounded", () => {
    const w = started([3]);
    const k = place(w, 3, 123.456789, 987.654321, 1.23456789, 333.3333);
    k.w = -2.345678;
    k.item = ITEM_ROCKET;
    k.kos = 4;
    k.hitBy = 2;
    k.hitAt = 400;
    const n = kartToNumbers(k);
    expect(n.length).toBe(KART_FIELDS);
    const back = kartFromNumbers(n);
    expect(back.slot).toBe(3);
    expect(back.x).toBe(123.46);
    expect(back.y).toBe(987.65);
    expect(back.a).toBe(1.2346);
    expect(back.w).toBe(-2.3457);
    expect(back.item).toBe(ITEM_ROCKET);
    expect([back.kos, back.hitBy, back.hitAt]).toEqual([4, 2, 400]);
  });

  it("carries the whole round through JSON", () => {
    const w = busyWorld();
    const frame = JSON.parse(JSON.stringify(frameOf(w))) as Frame;
    expect(frame.t).toBe("f");
    expect(frame.k).toBe(w.tick);
    const view = readFrame(frame, newView(TOP_DECK));
    expect([view.tick, view.go, view.end]).toEqual([w.tick, w.go, w.end]);
    for (let s = 0; s < 8; s++) {
      const a = w.karts[s];
      const b = view.karts[s];
      if (!a) {
        expect(b).toBeNull();
        continue;
      }
      for (const key of Object.keys(a) as (keyof Kart)[]) expect(Math.abs(b![key] - a[key])).toBeLessThanOrEqual(0.005);
    }
    expect(view.rockets.length).toBe(w.rockets.length);
    const r = view.rockets[view.rockets.length - 1];
    expect(r).toEqual({ id: 900, owner: 1, x: 333.33, y: 444.44, a: 0.1235, life: 50 });
    const m = view.mines[view.mines.length - 1];
    expect(m).toEqual({ id: 901, owner: 2, x: 555.56, y: 666.67, arm: 10, life: 500 });
    expect(view.mines.every((o) => o.owner >= 0)).toBe(true);
    expect(view.pads.map((p) => [p.x, p.y, p.item, p.refill])).toEqual(w.pads.map((p) => [p.x, p.y, p.item, p.refill]));
    expect(view.events).toEqual(w.events);
    // Small enough to send 20 times a second.
    expect(JSON.stringify(frame).length).toBeLessThan(4000);
  });

  it("gives a kart that steps on like the room's", () => {
    const w = busyWorld();
    const view = readFrame(JSON.parse(JSON.stringify(frameOf(w))) as Frame, newView(TOP_DECK));
    const inputs = [packInput(1, true, false, false), packInput(-0.5, false, true, false), packInput(0, true, false, false)];
    for (const slot of [0, 1, 2, 3, 5]) {
      const room = w.karts[slot]!;
      const mine = view.karts[slot]!;
      for (let t = 0; t < 60; t++) {
        const bits = inputs[Math.floor(t / 20)];
        stepKart(room, bits, TOP_DECK);
        stepKart(mine, bits, TOP_DECK);
      }
      expect(Math.hypot(mine.x - room.x, mine.y - room.y)).toBeLessThan(1);
      expect(Math.abs(mine.a - room.a)).toBeLessThan(0.01);
    }
  });

  it("reuses the view's karts, and empties slots that left", () => {
    const w = busyWorld();
    const view = readFrame(frameOf(w), newView(TOP_DECK));
    const kept = view.karts[0];
    removeKart(w, 5);
    readFrame(frameOf(w), view);
    expect(view.karts[0]).toBe(kept);
    expect(view.karts[5]).toBeNull();
    expect(view.mines.some((m) => m.owner === 5)).toBe(false);
  });
});
