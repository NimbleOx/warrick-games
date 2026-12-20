import type { GameIO } from "@warrick/kit/worker/lobby";
import { Room } from "@warrick/kit/worker/room";
import { ROOM_TICK_MS } from "../shared/constants";
import type { ClientMsg, GameState } from "../shared/protocol";
import { Game, newGameState, type Live } from "./game";

/**
 * One Durable Object per game code (the kit's Room does sockets, storage and cleanup). While a
 * round is on and someone is connected, the tick loop steps the world and sends everyone a frame
 * every `ROOM_TICK_MS`; it stops between rounds and when everyone goes, so idle games can
 * hibernate. The alarm starts the next round when the interval is over. The world lives in memory
 * only (it changes 60 times a second): a round lost to a restart or a hibernation starts over, on
 * the same course and grid, when someone says hello or sends an input.
 */
export class GameRoom extends Room<GameState, Game, Live> {
  protected readonly tickMs = ROOM_TICK_MS;

  protected newState(code: string, now: number): GameState {
    return newGameState(code, now);
  }

  protected makeGame(state: GameState, io: GameIO, live: Live | null): Game {
    return new Game(state, io, live);
  }

  protected wantsLoop(state: GameState): boolean {
    return state.phase === "racing" && !!this.live;
  }

  protected timerAt(state: GameState): number | null {
    return state.phase === "interval" ? (state.timer?.at ?? null) : null;
  }

  /** A round whose world was lost (the object restarted) starts over. */
  protected afterHello(game: Game): void {
    game.recover();
  }

  /** The newest frame, without its events (they were news when it was sent, not now). */
  protected welcome(game: Game): object {
    return { snap: game.snapshot() };
  }

  protected handle(_ws: WebSocket, game: Game, pid: string, raw: { t: string }): void {
    const msg = raw as ClientMsg;
    if (msg.t !== "in") return;
    // An object that woke from hibernation with its sockets still open hears no hello first.
    game.recover();
    game.input(pid, msg.run, msg.k, msg.b);
  }
}
