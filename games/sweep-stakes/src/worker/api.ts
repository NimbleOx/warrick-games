import type { Rng } from "@warrick/kit/shared/rng";
import type { Field } from "../shared/grid";
import type { Aim, BoardMsg, CpuLevel, DeltaMsg, HitMsg, Op, RoundSnap } from "../shared/protocol";
import type { SeatResult } from "../shared/scoring";

// What `Round` (round.ts) gives `Game` (game.ts). The round knows slots, never players; the game
// knows players and the match, and never looks inside a board.

export interface RoundOptions {
  /** 1 to ROUNDS. */
  round: number;
  /** The minefield, made by `generate` (src/shared/gen.ts). The round keeps it to itself. */
  field: Field;
  /** When the boards unlock, and when the round ends if nobody finishes. */
  goAt: number;
  capAt: number;
  aim: Aim;
  /** The players' slots, and their CPU level if they're a CPU. */
  slots: { slot: number; cpu: CpuLevel | null }[];
  /** For everything random in the round: who trouble goes to, which kind, where, the CPUs' pace. */
  rng: Rng;
}

/** A message for one slot's player only: it says which cells, so nobody else may see it. */
export interface Private {
  slot: number;
  msg: BoardMsg | DeltaMsg | HitMsg;
}

export interface RoundApi {
  /** The round has ended: someone's countdown ran out, everyone finished or left, or the cap came. */
  readonly over: boolean;
  /** For everyone, since the game last took them: the game sends them as one frame and empties this. */
  ops: Op[];
  /** For one player each, since the game last took them. */
  direct: Private[];

  /** A player's moves. Each open and chord queues exactly one "d" for that slot, whatever comes of it. */
  open(slot: number, c: number, now: number): void;
  chord(slot: number, c: number, now: number): void;
  flag(slot: number, c: number, on: boolean, now: number): void;

  /** The CPUs' moves and the round's clocks (the cap, the finish countdown). Called every TICK_MS. */
  tick(now: number): void;
  /** A player left the game mid-round: their board stops, and they keep what they cleared. */
  leave(slot: number, now: number): void;

  /** What everyone may know. `who` is the player id by slot. */
  snapshot(who: (string | null)[]): RoundSnap;
  /** One slot's own board in full, for its player; null if the slot isn't in the round. */
  board(slot: number): BoardMsg | null;
  /** How each board stands (at the end, how it ended), in slot order. */
  results(): SeatResult[];
  /** Safe cells on the board. */
  readonly safe: number;
}
