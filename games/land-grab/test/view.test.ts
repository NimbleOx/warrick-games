import { describe, expect, it } from "vitest";
import { fnv1a } from "../src/shared/codec";
import { getMap } from "../src/shared/maps";
import type { Ev } from "../src/shared/protocol";
import { Match } from "../src/shared/sim";
import { MatchView } from "../src/shared/view";
import { fingerprint, randomDriver, wire } from "./helpers";

function expectSame(view: MatchView, m: Match): void {
  const mine = fingerprint(view);
  const theirs = fingerprint(m);
  if (mine !== theirs) expect(mine).toBe(theirs);
}

describe("replaying frames", () => {
  it("keeps a client's copy identical to the match through a busy one", () => {
    const m = new Match(getMap("brackwater"), 8, 3000, 7);
    const drive = randomDriver(m, 11, 2);
    let view = new MatchView(wire(m.snapshot()));
    let late = new MatchView(wire(m.snapshot()));
    expectSame(view, m);
    const seen = new Set<Ev["k"]>();
    let moved = 0;
    let lists = 0;

    while (m.stage !== "over") {
      drive();
      const frame = wire(m.step());
      const applied = view.apply(frame);
      expect(applied.ok).toBe(true);
      moved += applied.cells.length;
      if (frame.bo || frame.bu || frame.tr) lists++;
      for (const e of frame.e ?? []) seen.add(e.k);
      expectSame(view, m);
      if (frame.h !== undefined) expect(frame.h).toBe(fnv1a(view.owner));
      expect(late.apply(frame).ok).toBe(true);

      if (m.n % 400 === 0) {
        // A client that joins (or resyncs) in the middle picks up from a snapshot.
        late = new MatchView(wire(m.snapshot()));
        expectSame(late, m);
      }
      expect(m.n).toBeLessThan(4000);
    }
    expectSame(late, m);
    // The random orders should have exercised the interesting paths.
    expect(moved).toBeGreaterThan(2000);
    expect(lists).toBeGreaterThan(20);
    for (const k of ["war", "built", "sail", "landed", "truce"] as const) expect(seen).toContain(k);
    view = new MatchView(wire(m.snapshot()));
    expectSame(view, m);
  });

  it("refuses a frame that skips a tick, and one whose checksum is wrong", () => {
    const m = new Match(getMap("brackwater"), 2, 3000, 1);
    const view = new MatchView(m.snapshot());
    m.step();
    expect(view.apply(m.step()).ok).toBe(false);
    expect(view.n).toBe(0);

    const other = new MatchView(m.snapshot());
    while (m.n % 50 !== 49) other.apply(m.step());
    const frame = m.step();
    expect(frame.h).toBeDefined();
    other.owner[0] = 3;
    expect(other.apply(frame).ok).toBe(false);
  });
});
