import { describe, expect, it } from "vitest";
import { ROLL_MS } from "../../src/shared/constants";
import { clockLeft, seatNote, shownStage, type SeatFacts } from "../../src/client/view";

const AT = 10_000;
const scoring = { stage: "rolled" as const, roll: [1, 2, 3, 4], rollN: 2, rollAt: AT };
const bust = { stage: "bust" as const, roll: [2, 3, 4, 6], rollN: 2, rollAt: AT };

describe("a throw in the air", () => {
  it("looks the same for a bust as for a scoring throw until it lands", () => {
    for (const now of [AT, AT + ROLL_MS / 2, AT + ROLL_MS - 1]) {
      expect(shownStage(bust, now)).toBe("tumbling");
      expect(shownStage(scoring, now)).toBe("tumbling");
    }
    expect(shownStage(bust, AT + ROLL_MS)).toBe("bust");
    expect(shownStage(scoring, AT + ROLL_MS)).toBe("rolled");
  });

  it("isn't a throw before the first roll", () => {
    expect(shownStage({ stage: "ready", roll: [], rollN: 0, rollAt: AT }, AT)).toBe("ready");
  });

  it("hides the clock while the dice tumble, whatever the deadline", () => {
    const now = AT + 100;
    // A scoring throw restarts the clock; a bust stops it. Neither shows until the dice land.
    expect(clockLeft(AT + 30_000, shownStage(scoring, now), now)).toBeNull();
    expect(clockLeft(null, shownStage(bust, now), now)).toBeNull();
    const later = AT + ROLL_MS;
    expect(clockLeft(AT + 30_000, shownStage(scoring, later), later)).toBe(30_000 - ROLL_MS);
    expect(clockLeft(AT, "ready", AT + 5)).toBe(0);
  });

  it("gives the seat the same note for a bust as for a scoring throw while tumbling", () => {
    const facts = (shown: SeatFacts["shown"], risk: number): SeatFacts => ({
      turn: true,
      shown,
      risk,
      points: 450,
      opening: 0,
      score: 1000,
      out: false,
      last: { kind: "bust", points: 450 },
    });
    const now = AT + 200;
    expect(seatNote(facts(shownStage(bust, now), 450))).toEqual(seatNote(facts(shownStage(scoring, now), 450)));
    expect(seatNote(facts(shownStage(bust, now), 0))).toEqual({ kind: "rolling" });
    expect(seatNote(facts(shownStage(bust, AT + ROLL_MS), 0))).toEqual({ kind: "bust", points: 450 });
  });
});

describe("a seat's note", () => {
  const base: SeatFacts = {
    turn: false,
    shown: null,
    risk: 0,
    points: 0,
    opening: 0,
    score: 800,
    out: false,
    last: { kind: "bank", points: 150 },
  };

  it("shows last turn for a seat that isn't up", () => {
    expect(seatNote(base)).toEqual({ kind: "last-bank", points: 150 });
    expect(seatNote({ ...base, last: { kind: "bust", points: 300 } })).toEqual({ kind: "last-bust", points: 300 });
    expect(seatNote({ ...base, opening: 500, score: 0 })).toEqual({ kind: "board" });
  });

  it("never shows last turn's points during the seat's own turn", () => {
    const up = { ...base, turn: true };
    expect(seatNote({ ...up, shown: "ready" })).toEqual({ kind: "up" });
    expect(seatNote({ ...up, shown: "rolled" })).toEqual({ kind: "choosing" });
    expect(seatNote({ ...up, shown: "rolled", risk: 350 })).toEqual({ kind: "risk", points: 350 });
    expect(seatNote({ ...up, shown: "banked", points: 950 })).toEqual({ kind: "gain", points: 950 });
  });
});
