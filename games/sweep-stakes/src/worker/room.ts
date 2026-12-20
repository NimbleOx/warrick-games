import type { GameIO } from "@warrick/kit/worker/lobby";
import { Room } from "@warrick/kit/worker/room";
import { TICK_MS } from "../shared/constants";
import type { ClientMsg, GameState } from "../shared/protocol";
import { Game, newGameState, type Live } from "./game";

/**
 * One Durable Object per game code (the kit's Room does sockets, storage and cleanup). It holds
 * the round, and so the mines, in memory, and answers every open; while a match is on and someone
 * is connected, the tick loop moves the CPUs, runs the round's clocks and the gap between rounds.
 */
export class GameRoom extends Room<GameState, Game, Live> {
  protected readonly tickMs = TICK_MS;

  protected newState(code: string, now: number): GameState {
    return newGameState(code, now);
  }

  protected makeGame(state: GameState, io: GameIO, live: Live | null): Game {
    return new Game(state, io, live);
  }

  protected wantsLoop(state: GameState): boolean {
    return state.phase === "playing";
  }

  /**
   * A round lost to a restart starts over. Then the player's own board follows the welcome (the
   * welcome goes to everyone's view of the round; the board is theirs alone).
   */
  protected afterHello(game: Game, pid: string): void {
    game.recover();
    const board = game.boardFor(pid);
    if (board) game.direct.push({ pid, msg: board });
  }

  protected welcome(game: Game): object {
    // The welcome carries the round; don't send it twice.
    game.outbox = game.outbox.filter((m) => m.t !== "snap");
    return { snap: game.snapshot() };
  }

  protected handle(_ws: WebSocket, game: Game, pid: string, raw: { t: string }): void {
    const msg = raw as ClientMsg;
    if (msg.t === "open") game.open(pid, msg.r, msg.c);
    else if (msg.t === "chord") game.chord(pid, msg.r, msg.c);
    else if (msg.t === "flag") game.flag(pid, msg.r, msg.c, msg.on);
  }
}
