import type { GameIO } from "@warrick/kit/worker/lobby";
import { Room, type RateLimit } from "@warrick/kit/worker/room";
import { ROOM_TICK_MS } from "../shared/constants";
import type { ClientMsg, GameState } from "../shared/protocol";
import { Game, newGameState, type Live } from "./game";

/**
 * One Durable Object per game code (the kit's Room does sockets, storage and cleanup). While a
 * hole is on and someone is connected, the tick loop steps the world and sends frames; the
 * scorecard's pause between holes runs off the alarm. The world lives in memory only (it changes
 * 60 times a second); the state keeps a checkpoint every 2 s, and a hole lost to a restart or a
 * hibernation goes on from it when someone says hello or putts.
 */
export class GameRoom extends Room<GameState, Game, Live> {
  protected readonly tickMs = ROOM_TICK_MS;
  /** A golfer putts about once a second at most (and pings now and then): a flood is dropped. */
  protected readonly rateLimits: { any: RateLimit; lobby: RateLimit } = {
    any: { burst: 30, perSec: 15 },
    lobby: { burst: 10, perSec: 2 },
  };

  protected newState(code: string, now: number): GameState {
    return newGameState(code, now);
  }

  protected makeGame(state: GameState, io: GameIO, live: Live | null): Game {
    return new Game(state, io, live);
  }

  protected timerAt(state: GameState): number | null {
    return state.timer?.at ?? null;
  }

  protected wantsLoop(state: GameState): boolean {
    return state.phase === "playing" && !!this.live;
  }

  /** A hole whose world was lost (the object restarted) goes on from its checkpoint. */
  protected afterHello(game: Game): void {
    game.recover();
  }

  /** The world now, without its events (they were news when they were sent). */
  protected welcome(game: Game): object {
    return { snap: game.snapshot() };
  }

  protected handle(_ws: WebSocket, game: Game, pid: string, raw: { t: string }): void {
    const msg = raw as ClientMsg;
    if (msg.t !== "putt") return;
    // An object that woke from hibernation with its sockets still open hears no hello first.
    game.recover();
    game.putt(pid, msg.k, msg.a, msg.p, msg.n);
  }
}
