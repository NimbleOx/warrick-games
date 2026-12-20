import type { GameIO } from "@warrick/kit/worker/lobby";
import { Room } from "@warrick/kit/worker/room";
import { FRAME_MS } from "../shared/constants";
import type { ClientMsg, GameState } from "../shared/protocol";
import { Game, newGameState, type Live } from "./game";

/**
 * One Durable Object per game code (the kit's Room does sockets, storage and cleanup). While a
 * round is on (its countdown, its play and the pause after it) and someone is connected, the tick
 * loop steps the round and sends a frame every 50 ms. The round (the kit's `live`) changes 60
 * times a second, far too often to save, so it lives in memory only: the state keeps the match,
 * and a hello after a restart plays the lost round again (`Game.recover`).
 */
export class GameRoom extends Room<GameState, Game, Live> {
  protected readonly tickMs = FRAME_MS;

  protected newState(code: string, now: number): GameState {
    return newGameState(code, now);
  }

  protected makeGame(state: GameState, io: GameIO, live: Live | null): Game {
    return new Game(state, io, live);
  }

  protected wantsLoop(state: GameState): boolean {
    return (state.phase === "countdown" || state.phase === "playing" || state.phase === "roundEnd") && !!this.live;
  }

  protected afterHello(game: Game): void {
    game.recover();
  }

  protected welcome(game: Game): object {
    // The welcome carries the round; a round that `recover` just began needn't go to this socket
    // twice. Anyone else here still needs it.
    if (this.connectedIds().size <= 1) game.outbox = game.outbox.filter((m) => m.t !== "round");
    return { snap: game.snapshot() };
  }

  protected handle(_ws: WebSocket, game: Game, pid: string, raw: { t: string }): void {
    const msg = raw as ClientMsg;
    switch (msg.t) {
      case "draw":
        return game.draw(pid, msg.a, msg.p);
      case "loose":
        return game.loose(pid, msg.a, msg.p);
      case "cancel":
        return game.cancel(pid);
      case "dodge":
        return game.dodge(pid, msg.k);
      case "team":
        return game.team(pid, msg.id);
    }
  }
}
