import type { GameIO } from "@warrick/kit/worker/lobby";
import { Room } from "@warrick/kit/worker/room";
import { ROOM_TICK_MS } from "../shared/constants";
import type { ClientMsg, GameState } from "../shared/protocol";
import { Game, newGameState, type Live } from "./game";

/**
 * One Durable Object per game code (the kit's Room does sockets, storage and cleanup). While a
 * race is on and someone is connected, the tick loop steps the world and sends everyone a frame
 * every `ROOM_TICK_MS`. The loop keeps the object awake; it stops when the race ends or everyone
 * goes, so idle games can hibernate. The world lives in memory only (it changes 60 times a
 * second); the state keeps a checkpoint of every sled's distance down the run, finish time, top
 * speed and wipeouts, and a race lost to a restart or a hibernation goes on from it when someone
 * says hello or sends an input.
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
    return state.phase === "playing" && !!this.live;
  }

  /** A race whose world was lost (the object restarted) goes on from its checkpoint. */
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
    game.input(pid, msg.k, msg.b);
  }
}
