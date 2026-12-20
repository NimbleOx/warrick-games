import { mulberry32 } from "@warrick/kit/shared/rng";
import { describe, expect, it } from "vitest";
import {
  applyBoard,
  applyDelta,
  applyHit,
  applyOp,
  canDig,
  chordTargets,
  fromSnap,
  isOpen,
  setFlag,
  type RoundModel,
} from "../src/client/model";
import { BOARDS, ROUND_CAP_MS, TICK_MS, mineCount } from "../src/shared/constants";
import { generate } from "../src/shared/gen";
import { FLAG } from "../src/shared/protocol";
import { Round } from "../src/worker/round";

// The browser never works a board out for itself: it shows what the server's answers add up to.
// So the two must agree after every message. Here a scripted player races three CPUs through a
// whole round, with the browser's model fed exactly what the room would send it, and the model's
// board is checked against the server's after every step.

const ME = 0;

function play(seed: number, round: number): { steps: number; hits: number; troubles: number } {
  const rng = mulberry32(seed);
  const { w, h } = BOARDS[round - 1];
  const field = generate(w, h, mineCount(round, "normal"), seed);
  const goAt = 1_000_000;
  const server = new Round({
    round,
    field,
    goAt,
    capAt: goAt + ROUND_CAP_MS[round - 1],
    aim: "random",
    slots: [
      { slot: ME, cpu: null },
      { slot: 1, cpu: "hard" },
      { slot: 2, cpu: "normal" },
      { slot: 3, cpu: "hard" },
    ],
    rng: mulberry32(seed ^ 0x9e3779b9),
  });
  const model: RoundModel = fromSnap(server.snapshot(["me", "a", "b", "c", null, null, null, null]), "me");
  const mines = new Set(field.mines);
  let troubles = 0;

  /** Deliver what the room would send this browser, in the order the kit sends it: the frame, then our own. */
  const deliver = (): void => {
    for (const op of server.ops) applyOp(model, op, 0);
    server.ops = [];
    for (const { slot, msg } of server.direct) {
      if (slot !== ME) continue;
      if (msg.t === "d") applyDelta(model, msg, 0);
      else if (msg.t === "hit") (applyHit(model, msg, 0), troubles++);
      else applyBoard(model, msg);
    }
    server.direct = [];
  };

  const agree = (what: string): void => {
    const truth = server.board(ME)!.cells;
    expect(model.mine!.cells.join(""), `${what} (seed ${seed}, round ${round})`).toBe(truth);
    const open = [...truth].filter(isOpen).length;
    expect(model.seats[ME]!.cl, `${what}: cleared count`).toBe(open);
    expect(model.seats[ME]!.fl, `${what}: flag count`).toBe([...truth].filter((ch) => ch === FLAG).length);
  };

  let now = goAt;
  let steps = 0;
  agree("the opening");
  while (!server.over && steps < 20_000) {
    now += TICK_MS;
    server.tick(now);
    deliver();
    agree("after a tick");
    if (server.over) break;
    // A move of ours about three ticks in four: whatever the model says is there to do.
    if (rng() < 0.75) {
      const cells = model.mine!.cells;
      const diggable = cells.map((ch, c) => (canDig(ch) && !mines.has(c) ? c : -1)).filter((c) => c >= 0);
      const chords = cells.map((_, c) => c).filter((c) => chordTargets(model, c).length > 0);
      const unflagged = field.mines.filter((c) => cells[c] === ".");
      const flagged = cells.map((ch, c) => (ch === FLAG ? c : -1)).filter((c) => c >= 0);
      const pick = <T>(list: T[]): T => list[Math.floor(rng() * list.length)];
      const roll = rng();
      if (roll < 0.03 && unflagged.length) {
        server.open(ME, pick(unflagged), now); // a slip onto a mine
      } else if (roll < 0.3 && unflagged.length) {
        const c = pick(unflagged);
        setFlag(model, c, true);
        server.flag(ME, c, true, now);
      } else if (roll < 0.34 && flagged.length) {
        const c = pick(flagged);
        setFlag(model, c, false);
        server.flag(ME, c, false, now);
      } else if (roll < 0.5 && chords.length) {
        server.chord(ME, pick(chords), now);
      } else if (diggable.length) {
        server.open(ME, pick(diggable), now);
      }
      deliver();
      steps++;
      // A flag put down while frozen is refused and put right by a "board", so they agree again here too.
      agree("after a move");
    }
  }
  expect(server.over, `the round ends (seed ${seed})`).toBe(true);
  expect(model.over).toBe(true);
  expect(model.reveal).toEqual(field.mines);
  return { steps, hits: model.seats[ME]!.hits, troubles };
}

describe("the browser's board and the server's", () => {
  it("agree after every message of a whole round, on each board", () => {
    let troubles = 0;
    let hits = 0;
    for (let round = 1; round <= BOARDS.length; round++) {
      for (let seed = 1; seed <= 12; seed++) {
        const r = play(seed * 7919 + round, round);
        troubles += r.troubles;
        hits += r.hits;
      }
    }
    // The script must actually have met trouble and mines for this to mean anything.
    expect(troubles).toBeGreaterThan(20);
    expect(hits).toBeGreaterThan(5);
  });
});
