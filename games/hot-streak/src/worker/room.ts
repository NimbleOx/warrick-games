import type { GameIO } from "@warrick/kit/worker/lobby";
import { Room } from "@warrick/kit/worker/room";
import type { ClientMsg, GameState, Live } from "../shared/protocol";
import { Game, newGameState } from "./game";

/**
 * One Durable Object per game code (the kit's Room does sockets, storage and cleanup). One alarm
 * drives everything timed: the turn clock and the away grace, CPU steps, and the pause after a
 * bust or a bank.
 *
 * The dice generator is the room's `live` state, which the kit doesn't save: a restart seeds a
 * new one. Nothing is lost by that, since every throw mixes in fresh randomness anyway (see
 * dice.ts), and the turn itself is all in the state.
 *
 * The kit's default rate limits are 200 messages in a burst and 100 a second per socket, and a
 * tap on a die (`pick`) isn't one of the lobby's messages, so quick tapping is never throttled.
 */
export class GameRoom extends Room<GameState, Game, Live> {
  protected newState(code: string, now: number): GameState {
    return newGameState(code, now);
  }

  protected makeGame(state: GameState, io: GameIO, live: Live | null): Game {
    return new Game(state, io, live);
  }

  protected timerAt(state: GameState): number | null {
    return state.timer?.at ?? null;
  }

  protected handle(_ws: WebSocket, game: Game, pid: string, raw: { t: string }): void {
    const msg = raw as ClientMsg;
    if (msg.t !== "pick" && msg.t !== "roll" && msg.t !== "bank") return;
    // Always a stamp: one the client left out is invalid, and the move is dropped.
    const stamp = { n: msg.n, rollN: msg.rollN };
    switch (msg.t) {
      case "pick":
        return game.pick(pid, msg.pick, stamp);
      case "roll":
        return game.roll(pid, msg.pick, stamp);
      case "bank":
        return game.bank(pid, msg.pick, stamp);
    }
  }
}
