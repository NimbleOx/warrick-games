// Self-play over the pure functions, no room: shared by the CPU's tests and its measurement.
import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { mulberry32 } from "@warrick/kit/shared/rng";
import { chooseCpuShot } from "../src/shared/ai";
import { applyShot, newRack, placeCue } from "../src/shared/rules";
import { rackBalls, runShot } from "../src/shared/sim";
import type { EndReason, Foul, Rack, Side } from "../src/shared/types";

/** A rack that takes this many shots is a bug. */
export const SHOT_CAP = 300;

export interface RackStats {
  winner: Side | null;
  reason: EndReason | null;
  shots: number;
  turns: number;
  /** Per side: shots, object balls potted on its own shots, fouls by kind, longest run of pots. */
  side: {
    shots: number;
    potShots: number;
    fouls: Partial<Record<Foul, number>>;
    run: number;
    runs: number[];
  }[];
  breakPot: boolean;
  /** The breaker cleared the rack without the opponent shooting. */
  runOut: boolean;
  capped: boolean;
  /** Milliseconds per decision, by side. */
  ms: number[][];
}

/** One rack of self-play over the pure functions. `levels[s]` plays side s; side `breaker` breaks. */
export function playRack(levels: [CpuLevel, CpuLevel], breaker: Side, seed: number): RackStats {
  const rng = mulberry32(seed);
  const rack: Rack = newRack(rackBalls(rng), breaker);
  const blank = () => ({ shots: 0, potShots: 0, fouls: {}, run: 0, runs: [] as number[] });
  const st: RackStats = {
    winner: null,
    reason: null,
    shots: 0,
    turns: 1,
    side: [blank(), blank()],
    breakPot: false,
    runOut: false,
    capped: false,
    ms: [[], []],
  };
  let opponentShot = false;
  let run = 0;
  while (rack.winner === null) {
    if (rack.shots >= SHOT_CAP) {
      st.capped = true;
      break;
    }
    const side = rack.turn;
    const t0 = performance.now();
    const { shot, cue } = chooseCpuShot(structuredClone(rack), levels[side], rng);
    st.ms[side].push(performance.now() - t0);
    if (![shot.angle, shot.power, shot.spinX, shot.spinY].every(Number.isFinite)) throw new Error("non-finite shot");
    if (rack.ballInHand && (!cue || !placeCue(rack, cue))) throw new Error("no legal cue place");
    const wasBreak = rack.breaking;
    const out = runShot(rack.balls, shot);
    const v = applyShot(rack, out);
    const s = st.side[side];
    s.shots++;
    if (side !== breaker) opponentShot = true;
    if (v.foul) s.fouls[v.foul] = (s.fouls[v.foul] ?? 0) + 1;
    const potted = out.potted.filter((id) => id !== 0).length;
    if (potted > 0 && !v.foul) s.potShots++;
    if (wasBreak && potted > 0 && !v.foul) st.breakPot = true;
    if (v.keepsTurn && !wasBreak) run++;
    if (!v.keepsTurn || rack.winner !== null) {
      if (run > 0) s.runs.push(run);
      s.run = Math.max(s.run, run);
      run = 0;
    }
    if (rack.winner === null && rack.turn !== side) st.turns++;
  }
  st.winner = rack.winner;
  st.reason = rack.reason;
  st.shots = rack.shots;
  st.runOut = rack.winner === breaker && !opponentShot;
  return st;
}
